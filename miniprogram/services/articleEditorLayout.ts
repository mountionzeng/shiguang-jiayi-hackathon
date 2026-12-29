import type { ArticleChapter } from './articleModules';

type TextHeights = Record<string, { key: string; height: number }>;

/** Editing is a continuous scroll surface. Keep the stored print canvas intact,
 * but give every paragraph its natural height, including manually moved text. */
export function articleEditorPages(chapter: ArticleChapter, scale: number, paths: Record<string, string>, measured: TextHeights = {}) {
  const textByBlock = new Map(chapter.content.map(block => [block.blockId, block.text || '']));
  const blockByPhotoId = new Map(chapter.content.filter(block => block.photoId).map(block => [block.photoId!, block.blockId]));
  const items = chapter.layout.pages.flatMap(page => page.modules);
  // A single column uses the native document flow, including old chapters
  // with empty sheets or resized paragraphs. Only free-form artwork needs XY.
  const flow = !items.some(m => m.kind === 'image' && m.positioned) &&
    Math.max(...items.map(m => m.rect.x)) < Math.min(...items.map(m => m.rect.x + m.rect.width));
  let bottom = 0;
  const anchorOf = (module: { kind: string; blockId?: string; assetId?: string }) => {
    if (module.kind === 'text') return module.blockId || '';
    if (module.kind === 'image' && module.assetId) {
      const photoId = chapter.packageAssets?.[module.assetId]?.photoId || '';
      return photoId ? (blockByPhotoId.get(photoId) || '') : '';
    }
    return '';
  };
  const modules = chapter.layout.pages.flatMap(page => {
    const modules = page.modules.map(module => {
      const text = module.kind === 'text' ? ('blockId' in module.bind
        ? textByBlock.get(module.bind.blockId) || ''
        : chapter.title) : '';
      const width = module.rect.width * scale;
      const fontSize = module.kind === 'text' ? Math.max(12, module.fontSize * scale) : 0;
      const measurementKey = module.kind === 'text' ? JSON.stringify([chapter.id, text, width, fontSize]) : '';
      const measurement = flow ? undefined : measured[module.id];
      // Safe first paint until native textarea reports its actual wrapped height.
      const columns = Math.max(1, Math.floor((width - 2) / (fontSize || 1)));
      const rows = text.split('\n').reduce((total, line) => total + Math.max(1, Math.ceil(Array.from(line).length / columns)), 0);
      const height = module.kind === 'text'
        ? Math.max(fontSize * 1.6, measurement?.key === measurementKey ? measurement.height : rows * fontSize * 1.6) + 8
        : module.rect.height * scale;
      return { ...module, text, width, height, top: module.rect.y * scale,
        blockId: module.kind === 'text' && 'blockId' in module.bind ? module.bind.blockId : '',
        path: module.kind === 'image' ? paths[chapter.packageAssets?.[module.assetId]?.photoId || ''] || '' : '',
        fontStyle: module.kind === 'text' ? `font-size:${fontSize}px;text-align:${module.alignment === 'center' ? 'center' : 'left'};` : '',
        measurementKey, style: '',
      };
    });
    const placed: typeof modules = [];
    const start = bottom ? bottom + 24 * scale : 48 * scale;
    for (const module of modules.sort((a,b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)) {
      if (flow) {
        module.top = bottom ? bottom + 24 * scale : start;
      } else {
        module.top = module.positioned ? Math.max(0, start + (module.rect.y - 48) * scale) : start;
        for (const before of placed) {
          if (before.rect.y >= module.rect.y || before.rect.x >= module.rect.x + module.rect.width ||
              module.rect.x >= before.rect.x + before.rect.width) continue;
          const gap = Math.max(24, module.rect.y - before.rect.y - before.rect.height);
          module.top = Math.max(module.top, before.top + before.height + gap * scale);
        }
      }
      bottom = Math.max(bottom, module.top + module.height);
      placed.push(module);
    }
    return placed;
  });
  const offset = bottom + 36 * scale;
  if (flow) {
    const audioHeight = Math.max(44, Math.round(108 * scale));
    const audios = chapter.audioModules || [];
    const usedAudio = new Set<string>();
    const makeAudio = (audio: (typeof audios)[number]) => ({
      id: audio.id, kind: 'audio' as const, audioKind: audio.kind, blockId: '', text: '', path: '', measurementKey: '', fontStyle: '',
      rect: { x: 48, y: 0, width: 804, height: 108 }, width: 804 * scale, height: audioHeight, top: 0, style: '',
    });
    const flowModules: Array<(typeof modules)[number] | ReturnType<typeof makeAudio>> = [];
    for (const module of modules) {
      flowModules.push(module);
      const anchor = anchorOf(module as { kind: string; blockId?: string; assetId?: string });
      if (!anchor) continue;
      for (const audio of audios) {
        if (audio.afterBlockId === anchor && !usedAudio.has(audio.id)) {
          usedAudio.add(audio.id);
          flowModules.push(makeAudio(audio));
        }
      }
    }
    for (const audio of audios) {
      if (!usedAudio.has(audio.id)) flowModules.push(makeAudio(audio));
    }
    let cursor = 0;
    flowModules.forEach((module, index) => {
      const gap = (index ? 24 : 48) * scale;
      module.top = cursor + gap;
      if (module.kind === 'audio') {
        module.style = `margin-left:${48 * scale}px;margin-top:${gap}px;width:${804 * scale}px;height:${audioHeight}px;`;
      } else {
        const height = module.kind === 'image' ? `height:${module.height}px;` : 'padding-bottom:6px;';
        module.style = `margin-left:${module.rect.x * scale}px;margin-top:${gap}px;width:${module.width}px;${height}`;
      }
      cursor = module.top + module.height;
    });
    return [{ id: chapter.id, flow: true, height: cursor + 36 * scale, modules: flowModules }];
  }
  const audioHeight = 130 * scale;
  const audioRows = (chapter.audioModules || []).map((audio,index) => {
    const anchor=modules.find(m=>m.blockId===audio.afterBlockId);
    const siblings=(chapter.audioModules || []).slice(0,index).filter(m=>m.afterBlockId===audio.afterBlockId).length;
    return {id:audio.id,kind:'audio' as const,audioKind:audio.kind,blockId:'',text:'',path:'',measurementKey:'',fontStyle:'',
      rect:{x:48,y:0,width:804,height:130},width:804*scale,height:audioHeight,
      anchorTop:anchor?anchor.top+anchor.height:offset,top:0,style:'',siblings};
  }).sort((a,b)=>a.anchorTop-b.anchorTop||a.siblings-b.siblings);
  audioRows.forEach((row,index)=>{row.top=row.anchorTop+24*scale+index*(audioHeight+24*scale);
    row.style=`left:${48*scale}px;top:${row.top}px;width:${row.width}px;height:${row.height}px;`;});
  const shifted=modules.map(module=>{
    const extra=audioRows.filter(row=>row.anchorTop<=module.top).length*(audioHeight+24*scale);
    return {...module,top:module.top+extra,style:`left:${module.rect.x*scale}px;top:${module.top+extra}px;width:${module.width}px;height:${module.height}px;`};
  });
  return [{ id: chapter.id, flow:false, height: offset+audioRows.length*(audioHeight+24*scale), modules: [...shifted,...audioRows] }];

}
