import type { ManuscriptChapter, ManuscriptContent } from '../domain/biography';
import { chapterPackageBlockId, chapterPackageAssetId, type PackageLayout, type PackageLayoutModule, type Rect } from '../domain/chapterPackage';
export type ArticleBlock = ManuscriptContent & { blockId: string; parentBlockId?: string; mergeSourceBlockIds?: string[] };
export type ArticleChapter = Omit<ManuscriptChapter, 'content' | 'layout'> & { content: ArticleBlock[]; layout: PackageLayout };
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const freshId = () => chapterPackageBlockId(['article', Date.now(), Math.random()]);
export const textModule = (id: string, rect: Rect): PackageLayoutModule => ({ id: `text-${id.slice(6)}`, kind: 'text', bind: { blockId: id }, rect, fontSize: 48, contentWidth: rect.width, contentHeight: rect.height, alignment: 'start' });
function place(chapter: ArticleChapter, module: PackageLayoutModule) {
  let page = chapter.layout.pages[chapter.layout.pages.length - 1];
  let y = page.modules.reduce((bottom, item) => Math.max(bottom, item.rect.y + item.rect.height + 24), 48);
  if (y + module.rect.height > 1200) {
    page = { label: String(chapter.layout.pages.length + 1), modules: [] }; chapter.layout.pages.push(page); y = 48;
  }
  module.rect.y = y; page.modules.push(module);
}
/** Stable IDs and the same 900×1200 geometry used by the website. */
export function articleChapter(input: ManuscriptChapter): ArticleChapter {
  const copy = clone(input);
  // Only legacy unkeyed blocks used a trailing newline as a serialization delimiter.
  for (const block of copy.content) {
    if (typeof block.text === 'string' && !block.blockId) block.text = block.text.replace(/\n$/, '');
  }
  const chapter: ArticleChapter = { ...copy, content: copy.content.map((block, index) => ({ ...block,
    blockId: block.blockId || chapterPackageBlockId(['article-existing', input.id, index]),
  })), layout: clone(input.layout as PackageLayout || { canvas: { width: 900, height: 1200 }, settings: {
    fontId: 'default', style: 'plain', texture: 'none', textureSeed: 1, includeCover: false, bodyTextureAssetId: null,
  }, pages: [{ label: '1', modules: [] }] }) };
  const bound = new Set(chapter.layout.pages.flatMap(page => page.modules.flatMap(m => m.kind === 'text' && 'blockId' in m.bind ? [m.bind.blockId] : [])));
  const images = new Set(chapter.layout.pages.flatMap(page => page.modules.flatMap(m => m.kind === 'image' ? [m.assetId] : [])));
  for (const block of chapter.content) {
    if (typeof block.text === 'string' && !bound.has(block.blockId)) {
      const height = Math.min(1000, Math.max(110, Math.ceil(block.text.length / 18) * 66));
      place(chapter, textModule(block.blockId, { x: 48, y: 48, width: 804, height }));
    } else if (block.photoId) {
      const assetId = Object.keys(chapter.packageAssets || {}).find(key => chapter.packageAssets![key].photoId === block.photoId) || chapterPackageAssetId(block.photoId);
      chapter.packageAssets = { ...chapter.packageAssets, [assetId]: chapter.packageAssets?.[assetId] || { photoId: block.photoId, aiGenerated: false } };
      if (!images.has(assetId)) place(chapter, { id: `image-${block.blockId.slice(6)}`, kind: 'image', assetId,
        rect: { x: 48, y: 48, width: 804, height: 420 }, crop: { x: 0, y: 0, width: 1, height: 1 } });
    }
  }
  if (!chapter.content.some(block => typeof block.text === 'string')) { const id = chapterPackageBlockId(['article-empty',input.id]); chapter.content.push({ blockId: id, text: '' }); place(chapter, textModule(id, { x: 48, y: 48, width: 804, height: 130 })); }
  return chapter;
}
export function changeArticleText(input: ArticleChapter, blockId: string, value: string, cursor?: number) {
  const next = clone(input), index = next.content.findIndex(block => block.blockId === blockId);
  if (index < 0) throw new Error('找不到这段文字');
  const original = next.content[index];
  if (typeof original.text !== 'string') throw new Error('这不是文字模块');
  const normalized = value.replace(/\r\n?/g, '\n');
  // A single inserted Return (including replacement of a selection) splits here.
  // Pasted multiline text and existing line breaks stay in their original block.
  const at = cursor === undefined ? -1 : cursor - 1;
  const prefix = normalized.slice(0, at), suffix = normalized.slice(at + 1);
  if (at >= 0 && normalized[at] === '\n' && original.text.startsWith(prefix) &&
      original.text.endsWith(suffix) && prefix.length + suffix.length <= original.text.length) {
    const id = freshId();
    next.content.splice(index, 1, { ...original, text: prefix },
      { ...original, blockId: id, parentBlockId: original.parentBlockId || blockId, text: suffix });
    const page = next.layout.pages.find(p => p.modules.some(m => m.kind === 'text' && 'blockId' in m.bind && m.bind.blockId === blockId));
    if (!page) throw new Error('找不到这段文字的排版');
    page.modules.sort((a,b) => a.rect.y-b.rect.y || a.rect.x-b.rect.x);
    const position = page.modules.findIndex(m => m.kind === 'text' && 'blockId' in m.bind && m.bind.blockId === blockId);
    const source = page.modules[position];
    if (source.kind !== 'text') throw new Error('这不是文字模块');
    const rect = { ...source.rect, y: source.rect.y + source.rect.height + 24, height: 110 };
    // Insert beside the source in both content and layout order, never at book end.
    for (const item of page.modules.slice(position + 1)) {
      if (item.rect.y >= rect.y) item.rect.y += rect.height + 24;
    }
    page.modules.splice(position + 1, 0, { ...source, id: textModule(id, rect).id,
      bind: { blockId: id }, rect, contentHeight: rect.height });
    fitArticleText(next, blockId, id);
    // Positioned layouts do not auto-flow; carry overflow to an adjacent page.
    for (let i = 0; i < next.layout.pages.length; i++) {
      const current = next.layout.pages[i];
      const overflow = current.modules.findIndex(m => m.rect.y + m.rect.height > 1200);
      if (overflow < 0) continue;
      const tail = current.modules.splice(overflow);
      const top = Math.min(...tail.map(m => m.rect.y));
      for (const item of tail) item.rect.y = 48 + item.rect.y - top;
      next.layout.pages.splice(i + 1, 0, { label: '', modules: tail });
    }
    next.layout.pages.forEach((p, i) => { p.label = String(i + 1); });
    return { chapter: next, focused: id, split: true };
  }
  next.content[index] = { ...original, text: normalized };
  return { chapter: next, focused: blockId, split: false };
}
/** Confirm an exact edit without normalizing any surrounding text. */
export function replaceArticleBlockText(chapter: ArticleChapter, blockId: string, expected: string, value: string) {
  const index = chapter.content.findIndex(block => block.blockId === blockId && block.text === expected);
  if (index < 0) throw new Error('STALE_SENTENCE_EDIT');
  const next = clone(chapter);
  next.content[index].text = value;
  fitArticleText(next, blockId);
  return next;
}
/** Reparent any surviving blocks whose parentBlockId pointed at removed/merged blocks. */
function reparentBlocks(content: ArticleBlock[], redirect: Map<string, string | undefined>) {
  if (!redirect.size) return content;
  const resolve = (parentId: string | undefined): string | undefined => {
    let cursor = parentId;
    const seen = new Set<string>();
    while (cursor && redirect.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      cursor = redirect.get(cursor);
    }
    return cursor && !seen.has(cursor) ? cursor : undefined;
  };
  return content.map(block => {
    if (!block.parentBlockId || !redirect.has(block.parentBlockId)) return block;
    const nextParent = resolve(block.parentBlockId);
    if (nextParent) return { ...block, parentBlockId: nextParent };
    const { parentBlockId: _dropped, ...rest } = block;
    return rest;
  });
}

/** Combine text at its first reading position; retain media and server-resolved ancestry. */
export function mergeArticleTextModules(input: ArticleChapter, blockIds: string[]): ArticleChapter {
  const unique = [...new Set(blockIds)];
  if (unique.length < 2) throw new Error('请至少选择两个文字模块');
  const modules = input.layout.pages.flatMap(page => [...page.modules].sort((a,b) => a.rect.y-b.rect.y || a.rect.x-b.rect.x));
  const targets = modules.filter(m => m.kind === 'text' && 'blockId' in m.bind && unique.includes(m.bind.blockId));
  const blocks = targets.map(m => input.content.find(b => m.kind === 'text' && 'blockId' in m.bind && b.blockId === m.bind.blockId));
  if (blocks.length !== unique.length || blocks.some(b => typeof b?.text !== 'string')) throw new Error('所选文字已改变，请重新选择');
  // Layout order decides which block survives, so multi-select order never matters.
  const ordered = blocks as ArticleBlock[];
  const [first, ...rest] = ordered;
  const text = ordered.map(b => b.text!).join('\n');
  if (text.length > 20000) throw new Error('合并后超过两万字，请少选几块');
  const origins = [...new Set(ordered.flatMap(b => [b.blockId, ...(b.parentBlockId ? [b.parentBlockId] : []), ...(b.mergeSourceBlockIds || [])]))];
  if (origins.length > 512) throw new Error('请保存并重新打开后再合并');
  const sourceIds = [...new Set(ordered.flatMap(b => b.sourceIds || []))];
  const dropIds = new Set(rest.map(b => b.blockId));
  const dropModuleIds = new Set(targets.slice(1).map(m => m.id));
  const next = clone(input);
  next.content = next.content.filter(b => !dropIds.has(b.blockId)).map(b => b.blockId === first.blockId && typeof b.text === 'string' ? {
    ...b, text, mergeSourceBlockIds: origins,
    ...(sourceIds.length ? {sourceIds} : {}),
  } : b);
  next.content = reparentBlocks(next.content, new Map([...dropIds].map(id => [id, first.blockId])));
  for (const page of next.layout.pages) page.modules = page.modules.filter(m => !dropModuleIds.has(m.id));
  if (next.audioModules) next.audioModules = next.audioModules.map(m => dropIds.has(m.afterBlockId) ? {...m,afterBlockId:first.blockId} : m);
  next.layout.pages = next.layout.pages.filter(p => p.modules.length);
  fitArticleText(next, first.blockId);
  next.layout.pages.forEach((p,i) => {p.label=String(i+1);});
  return next;
}
export function moveArticleModule(input: ArticleChapter, id: string, dx: number, dy: number, resize = false): ArticleChapter {
  const next = clone(input);
  const module = next.layout.pages.flatMap(page => page.modules).find(item => item.id === id);
  if (!module) return next;
  const rect = module.rect;
  if (resize) {
    rect.width = Math.max(100, Math.min(900 - rect.x, rect.width + dx));
    rect.height = Math.max(80, Math.min(1200 - rect.y, rect.height + dy));
    if (module.kind === 'text') { module.contentWidth = rect.width; module.contentHeight = rect.height; }
  } else { rect.x = Math.max(0, Math.min(900 - rect.width, rect.x + dx)); rect.y = Math.max(0, Math.min(1200 - rect.height, rect.y + dy)); }
  module.positioned = true;
  return next;
}
export function removeArticleModule(input: ArticleChapter, id: string): ArticleChapter {
  const next = clone(input), module = next.layout.pages.flatMap(page => page.modules).find(item => item.id === id);
  if (!module) {
    next.audioModules = (next.audioModules || []).filter(m=>m.id!==id);
    return next;
  }
  next.layout.pages.forEach(page => { page.modules = page.modules.filter(item => item.id !== id); });
  if (module.kind === 'text' && 'blockId' in module.bind) {
    const blockId = module.bind.blockId;
    const stillUsed = next.layout.pages.some(page => page.modules.some(m => m.kind === 'text' && 'blockId' in m.bind && m.bind.blockId === blockId));
    if (!stillUsed) {
      const removed = next.content.find(block => block.blockId === blockId);
      next.content = reparentBlocks(next.content.filter(block => block.blockId !== blockId), new Map([[blockId, removed?.parentBlockId]]));
    }
  } else if (module.kind === 'image') {
    if (!next.layout.pages.some(page => page.modules.some(m => m.kind === 'image' && m.assetId === module.assetId))) {
      const photoId = next.packageAssets?.[module.assetId]?.photoId;
      next.content = next.content.filter(block => block.photoId !== photoId);
    }
  }
  return articleChapter(next);
}
/** Reorder one text, image, or audio module across the chapter while keeping every blockId and provenance intact. */
export function reorderArticleModule(input: ArticleChapter, moduleId: string, toIndex: number): ArticleChapter {
  const next = clone(input);
  const modules = next.layout.pages.flatMap(page => [...page.modules].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x));
  const fromIndex = modules.findIndex(item => item.id === moduleId);
  if (fromIndex < 0) {
    const audios = next.audioModules || [];
    if (!audios.some(item => item.id === moduleId)) return input;
    const blockByPhotoId = new Map(next.content.filter(block => block.photoId).map(block => [block.photoId!, block.blockId]));
    const used = new Set<string>();
    const list: Array<{ kind: 'content'; blockId: string } | { kind: 'audio'; audio: (typeof audios)[number] }> = [];
    for (const module of modules) {
      let blockId = '';
      if (module.kind === 'text' && 'blockId' in module.bind) blockId = module.bind.blockId;
      else if (module.kind === 'image') {
        const photoId = next.packageAssets?.[module.assetId]?.photoId || '';
        blockId = photoId ? (blockByPhotoId.get(photoId) || '') : '';
      }
      if (!blockId) continue;
      list.push({ kind: 'content', blockId });
      for (const audio of audios) {
        if (audio.afterBlockId === blockId && !used.has(audio.id)) {
          used.add(audio.id);
          list.push({ kind: 'audio', audio });
        }
      }
    }
    for (const audio of audios) {
      if (!used.has(audio.id)) list.push({ kind: 'audio', audio });
    }
    const audioFrom = list.findIndex(item => item.kind === 'audio' && item.audio.id === moduleId);
    if (list.length < 2 || audioFrom < 0) return input;
    const audioTarget = Math.max(0, Math.min(list.length - 1, Math.round(toIndex)));
    if (audioTarget === audioFrom) return input;
    const [moved] = list.splice(audioFrom, 1);
    if (moved.kind !== 'audio') return input;
    list.splice(audioTarget, 0, moved);
    let anchor = '';
    for (let i = audioTarget - 1; i >= 0; i--) {
      if (list[i].kind === 'content') { anchor = (list[i] as { kind: 'content'; blockId: string }).blockId; break; }
    }
    if (!anchor) {
      for (let i = audioTarget + 1; i < list.length; i++) {
        if (list[i].kind === 'content') { anchor = (list[i] as { kind: 'content'; blockId: string }).blockId; break; }
      }
    }
    if (!anchor) return input;
    moved.audio.afterBlockId = anchor;
    next.audioModules = list.filter((item): item is { kind: 'audio'; audio: (typeof audios)[number] } => item.kind === 'audio').map(item => item.audio);
    return next;
  }
  if (modules.length < 2) return input;
  const targetIndex = Math.max(0, Math.min(modules.length - 1, Math.round(toIndex)));
  if (targetIndex === fromIndex) return input;
  const [moved] = modules.splice(fromIndex, 1);
  if (moved.kind === 'image') delete moved.positioned;
  modules.splice(targetIndex, 0, moved);
  const remaining = new Map(next.content.map(block => [block.blockId, block]));
  const ordered: ArticleBlock[] = [];
  for (const module of modules) {
    let blockId = '';
    if (module.kind === 'text' && 'blockId' in module.bind) blockId = module.bind.blockId;
    else if (module.kind === 'image') {
      const photoId = next.packageAssets?.[module.assetId]?.photoId;
      blockId = photoId ? ([...remaining.values()].find(block => block.photoId === photoId)?.blockId || '') : '';
    }
    const block = blockId ? remaining.get(blockId) : undefined;
    if (!block) continue;
    ordered.push(block);
    remaining.delete(blockId);
  }
  next.content = [...ordered, ...remaining.values()];
  next.layout.pages = [{ label: '1', modules: [] }];
  for (const module of modules) place(next, module);
  next.layout.pages = next.layout.pages.filter(page => page.modules.length);
  next.layout.pages.forEach((page, index) => { page.label = String(index + 1); });
  return next;
}
/** Remove multiple text blocks at once; keeps an editable blank block if no text remains. */
export function removeArticleBlocks(input: ArticleChapter, blockIds: string[]): ArticleChapter {
  const drop = new Set(blockIds.filter(Boolean));
  if (!drop.size) return input;
  const next = clone(input);
  next.layout.pages.forEach(page => {
    page.modules = page.modules.filter(item => !(item.kind === 'text' && 'blockId' in item.bind && drop.has(item.bind.blockId)));
  });
  const redirect = new Map<string, string | undefined>();
  for (const block of next.content) if (drop.has(block.blockId)) redirect.set(block.blockId, block.parentBlockId);
  next.content = reparentBlocks(next.content.filter(block => !drop.has(block.blockId)), redirect);
  next.layout.pages = next.layout.pages.filter(page => page.modules.length);
  if (!next.layout.pages.length) next.layout.pages = [{ label: '1', modules: [] }];
  return articleChapter(next);
}
export function addArticlePhoto(input: ArticleChapter, photoId: string, aiGenerated = false): ArticleChapter {
  if (Object.keys(input.packageAssets || {}).length >= 12) throw new Error('一章最多十二张图片');
  const next = clone(input), id = freshId(), assetId = chapterPackageAssetId(photoId);
  next.content.push({ blockId: id, photoId });
  next.packageAssets = { ...next.packageAssets, [assetId]: { photoId, aiGenerated } };
  place(next, { id: `image-${id.slice(6)}`, kind: 'image', assetId, rect: { x: 48, y: 48, width: 804, height: 420 }, crop: { x: 0, y: 0, width: 1, height: 1 } });
  return next;
}

/** Insert a finished image against its original stable block, using the latest draft. */
export function insertArticlePhotoAfter(input: ArticleChapter, blockId: string, photoId: string): ArticleChapter {
  if (input.content.some(block => block.photoId === photoId)) return input;
  const index = input.content.findIndex(block => block.blockId === blockId);
  if (index < 0) throw new Error('原文字模块已删除，生成的图片保留在本章图片中');
  const next = addArticlePhoto(input, photoId, true);
  const block = next.content.pop()!;
  next.content.splice(index + 1, 0, block);
  const image = next.layout.pages.flatMap(page => page.modules).find(m => m.kind === 'image' && m.assetId === chapterPackageAssetId(photoId))!;
  for (const page of next.layout.pages) page.modules = page.modules.filter(m => m !== image);
  const modules = next.layout.pages.flatMap(page => [...page.modules].sort((a,b) => a.rect.y-b.rect.y || a.rect.x-b.rect.x));
  const position = modules.findIndex(m => m.kind === 'text' && 'blockId' in m.bind && m.bind.blockId === blockId);
  if (position < 0) throw new Error('找不到原文字模块，图片已保留');
  modules.splice(position + 1, 0, image);
  // Flow chapters can repaginate safely. Deliberately positioned modules retain their geometry.
  if (modules.some(m => m.positioned || m.rect.x !== 48 || m.rect.width !== 804)) {
    const page = next.layout.pages.find(p => p.modules.some(m => m === modules[position]))!;
    const source = modules[position];
    image.rect = {...image.rect, x:source.rect.x, width:source.rect.width, y:source.rect.y+source.rect.height+24};
    for (const item of page.modules) if (item.rect.y >= image.rect.y) item.rect.y += image.rect.height+24;
    page.modules.push(image); page.modules.sort((a,b)=>a.rect.y-b.rect.y || a.rect.x-b.rect.x);
    for (let i=0;i<next.layout.pages.length;i++) {
      const current=next.layout.pages[i], overflow=current.modules.findIndex(m=>m.rect.y+m.rect.height>1200);
      if(overflow<0)continue;
      const tail=current.modules.splice(overflow), top=Math.min(...tail.map(m=>m.rect.y));
      for(const item of tail)item.rect.y=48+item.rect.y-top;
      next.layout.pages.splice(i+1,0,{label:'',modules:tail});
    }
  } else {
    next.layout.pages=[{label:'1',modules:[]}];
    for(const module of modules)place(next,module);
  }
  next.layout.pages=next.layout.pages.filter(p=>p.modules.length);
  next.layout.pages.forEach((p,i)=>{p.label=String(i+1);});
  return next;
}

/** Grow ordinary text modules with their content; keep deliberately positioned layouts. */
// Only the stored chapter package needs 900×1200 sheets. A keystroke never
// moves an existing paragraph or changes the editing surface's parent.
export function prepareArticleForSave(chapter: ArticleChapter, previous: ArticleChapter | null) {
  if (!previous || previous.id !== chapter.id) return chapter;
  const original = new Map(previous.content.map(block => [block.blockId, block.text]));
  const changed = chapter.content.filter(block => typeof block.text === 'string' && original.has(block.blockId) && original.get(block.blockId) !== block.text);
  if (!changed.length) return chapter;
  const next = clone(chapter);
  return fitArticleText(next, ...changed.map(block => block.blockId)) ? next : chapter;
}

function fitArticleText(chapter: ArticleChapter, ...blockIds: string[]) {
  const modules = chapter.layout.pages.flatMap(page => [...page.modules].sort((a,b) => a.rect.y-b.rect.y || a.rect.x-b.rect.x));
  if (modules.some(m => m.positioned || m.rect.x !== 48 || m.rect.width !== 804)) return false;
  const ids = new Set(blockIds);
  const texts = new Map(chapter.content.map(block => [block.blockId, block.text]));
  for (const module of modules) {
    if (module.kind !== 'text' || !('blockId' in module.bind) || !ids.has(module.bind.blockId)) continue;
    const text = texts.get(module.bind.blockId) || '';
    const columns = Math.max(1, Math.floor(module.rect.width / module.fontSize));
    const rows = text.split('\n').reduce((total, line) => total + Math.max(1, Math.ceil(line.length / columns)), 0);
    module.rect.height = Math.min(1000, Math.max(110, Math.ceil(rows * module.fontSize * 1.6 + 16)));
    module.contentHeight = module.rect.height;
  }
  chapter.layout.pages = [{label:'1',modules:[]}];
  for (const item of modules) place(chapter,item);
  return true;
}
export function appendArticleText(input: ArticleChapter, text: string): ArticleChapter {
  let next = clone(input);
  for (const line of text.replace(/\r\n?/g,'\n').split('\n')) {
    const id=freshId();next.content.push({blockId:id,text:line});
    const height = Math.min(1000, Math.max(110, Math.ceil(line.length / 16) * 77 + 16));
    place(next,textModule(id,{x:48,y:48,width:804,height}));
  }
  return next;
}

/** 逐页把超出画布的模块顺延到下一页，与回车分块的重排规则一致。 */
function reflowArticlePages(chapter: ArticleChapter) {
  for (let i = 0; i < chapter.layout.pages.length; i++) {
    const current = chapter.layout.pages[i];
    const overflow = current.modules.findIndex(module => module.rect.y + module.rect.height > 1200);
    if (overflow < 0) continue;
    const tail = current.modules.splice(overflow);
    // 新页从顶部重新堆叠，不保留绝对 y；下一轮循环继续拆，直到每页都放得下。
    tail.sort((a, b) => a.rect.y - b.rect.y);
    let y = 48;
    for (const item of tail) { item.rect.y = y; y += item.rect.height + 24; }
    chapter.layout.pages.splice(i + 1, 0, { label: '', modules: tail });
  }
  chapter.layout.pages.forEach((page, index) => { page.label = String(index + 1); });
}

/**
 * 把新文字放到选中文字块的正后方、同一页里，原来的文字一字不改。
 * 小忆对话里产生的「新的感受」用这条回填，而不是追加到整章末尾。
 */
export function insertArticleTextAfter(input: ArticleChapter, blockId: string, text: string): ArticleChapter {
  const body = text.replace(/\r\n?/g, '\n').trim();
  if (!body) return input;
  const next = clone(input);
  const contentIndex = next.content.findIndex(block => block.blockId === blockId && typeof block.text === 'string');
  const pageIndex = next.layout.pages.findIndex(page => page.modules.some(
    module => module.kind === 'text' && 'blockId' in module.bind && module.bind.blockId === blockId));
  // 块已失效：如实退回章末，不假装放回了选中的那一页。
  if (contentIndex < 0 || pageIndex < 0) return appendArticleText(next, body);
  let anchor = blockId;
  for (const line of body.split('\n')) {
    const id = freshId();
    next.content.splice(next.content.findIndex(block => block.blockId === anchor) + 1, 0, { blockId: id, text: line });
    const page = next.layout.pages.find(item => item.modules.some(
      module => module.kind === 'text' && 'blockId' in module.bind && module.bind.blockId === anchor))!;
    const position = page.modules.findIndex(module => module.kind === 'text' && 'blockId' in module.bind && module.bind.blockId === anchor);
    const source = page.modules[position];
    const height = Math.min(1000, Math.max(110, Math.ceil(line.length / 16) * 77 + 16));
    const rect = { ...source.rect, y: source.rect.y + source.rect.height + 24, height };
    for (const item of page.modules.slice(position + 1)) if (item.rect.y >= rect.y) item.rect.y += height + 24;
    page.modules.splice(position + 1, 0, textModule(id, rect));
    anchor = id;
  }
  reflowArticlePages(next);
  return next;
}

export function insertArticleAudioAfter(input: ArticleChapter, blockId: string, operationId: string, kind: 'music'|'narration'): ArticleChapter {
  if(input.audioModules?.some(m=>m.operationId===operationId))return input;
  if(!input.content.some(b=>b.blockId===blockId))throw new Error('原文字模块已删除，生成结果已保留');
  if((input.audioModules?.length || 0)>=20)throw new Error('这一章最多二十个声音模块');
  return {...input,audioModules:[...(input.audioModules || []),{id:operationId.slice(operationId.lastIndexOf('_audio-')+1),afterBlockId:blockId,operationId,kind}]};
}
