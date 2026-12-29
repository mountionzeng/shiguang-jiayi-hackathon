import { articleEditorPages } from '../../services/articleEditorLayout';
import type { ManuscriptChapter } from '../../domain/biography';
import type { SentenceReview } from '../../services/articleSentenceEdit';
import { articleChapter, changeArticleText, moveArticleModule, removeArticleModule, removeArticleBlocks, reorderArticleModule, mergeArticleTextModules, type ArticleChapter } from '../../services/articleModules';
Component({
  options: { multipleSlots: true },
  properties: { audioAtTop: {type:Boolean,value:false}, playingAudioId: {type:String,value:''}, playingAudioState: {type:String,value:'idle'}, compact: {type:Boolean,value:false}, keyboardHeight: {type:Number,value:0}, adjustPosition: {type:Boolean,value:true}, backdrop: {type:String,value:''}, chapter: { type: Object, value: {} }, paths: { type: Object, value: {} as Record<string,string> }, width: { type: Number, value: 320 }, sentenceReview: { type: Object, value: undefined as SentenceReview | undefined },
    /** 按 blockId 的一行版本小字「今天 · 第 5 版 ›」；只在选中块下方显示。 */ blockInfo: { type: Object, value: {} as Record<string,string> } },
  data: { mergeIds: [] as string[], mergeMenu: '', multiSelect: false, focusRequest: '', selectionCursor: -1, editingBlock: '', caretCursor: null as number | null, caretRequest: 0, textHeights: {} as Record<string, { key: string; height: number }>, imageSelection: undefined as Promise<{ start: number; end: number } | null> | undefined, current: null as ArticleChapter | null, gesture: null as {id:string;resize:boolean;x:number;y:number;chapter:ArticleChapter} | null, lastTouchY: null as number | null, pickedId: '', reorderFromIndex: -1, reorder: null as { id: string; kind: 'text' | 'image' | 'audio'; startY: number; lastY: number; offsetY: number; startScrollTop: number | null; currentScrollTop: number; moved: boolean; viaCover: boolean; fromIndex: number; targetIndex: number; displayItems: Array<{ id: string; kind: 'text' | 'image' | 'audio' }>; rects: Array<{ index: number; id: string; top: number; bottom: number; mid: number; height: number }>; chapter: ArticleChapter } | null, reorderId: '', reorderOffsetY: 0, reorderDropId: '', reorderDropEdge: '', reorderEndedAt: 0, pages: [] as any[], selected: '', flash: '', focused: '', scale: 1, note: '' },
  lifetimes: { detached() { this.data.editingBlock = ''; this.data.caretRequest++; if (this.data.reorder) this.cancelReorder(); } },
  observers: {
    sentenceReview(review: SentenceReview | null) {
      this.render(() => {
        if (!review || this.properties.sentenceReview?.id !== review.id) return;
        this.createSelectorQuery().select('#article-sentence-review').boundingClientRect(rect => {
          if (rect && !Array.isArray(rect) && this.properties.sentenceReview?.id === review.id) {
            this.triggerEvent('reviewposition', { id: review.id, top: rect.top });
          }
        }).exec();
      });
    },
    keyboardHeight() { this.data.caretRequest++; },
    /** 只补一行小字，不重绘 pages，连续输入时正文与光标不动。 */
    blockInfo(info: Record<string,string>) {
      const patch: Record<string,string> = {};
      this.data.pages.forEach((page: any, pageIndex: number) => page.modules.forEach((module: any, moduleIndex: number) => {
        const line = info?.[module.blockId] || '';
        if (module.versionLine !== line) patch[`pages[${pageIndex}].modules[${moduleIndex}].versionLine`] = line;
      }));
      if (Object.keys(patch).length) this.setData(patch);
    },
    'chapter, paths, width, audioAtTop': function(chapter: ManuscriptChapter, _paths: Record<string, string>, width: number) {
      if (!Array.isArray(chapter?.content)) return;
      try {
        // Saving the same chapter updates the parent property. Keep the native
        // textarea mounted so that this acknowledgement cannot steal its caret.
        const current = this.data.current as ArticleChapter | null;
        const scale = Math.max(0.1, width / 900);
        if (current?.id === chapter.id && JSON.stringify({...current, layout:undefined}) === JSON.stringify({...chapter, layout:undefined}) && this.data.scale === scale) {
          this.data.current = articleChapter(chapter);
          this.syncGeometry(); return;
        }
        if (current?.id !== chapter.id) {
          this.data.editingBlock = ''; this.data.caretCursor = null; this.data.caretRequest++;
          if (this.data.reorder || this.data.pickedId) { this.data.reorder = null; this.triggerEvent('reorderstate', { active: false, picked: false, lockScroll: false }); }
          // Do not emit back into the parent while its chapter update is running.
          this.setData({mergeIds:[],mergeMenu:'',multiSelect:false,selected:'',focused:'',focusRequest:'',selectionCursor:-1,pickedId:'',reorderFromIndex:-1,reorderId:'',reorderOffsetY:0,reorderDropId:'',reorderDropEdge:''});
        }
        this.data.textHeights = {};
        this.data.current = articleChapter(chapter);
        this.setData({ scale, note: '' }); this.render();
      }
      catch (error) { this.setData({ note: error instanceof Error ? error.message : '文章暂时无法打开' }); }
    },
  },
  methods: {
    pageModels() {
      const chapter = this.data.current as ArticleChapter | undefined; if (!chapter) return;
      const review = this.properties.sentenceReview;
      const content = review ? chapter.content.map(block => block.blockId === review.blockId && typeof block.text === 'string'
        ? { ...block, text: review.prefix + review.before + review.after + review.suffix } : block) : chapter.content;
      return articleEditorPages({
        ...chapter, content, audioModules: this.properties.audioAtTop ? [] : chapter.audioModules,
      }, this.data.scale, this.properties.paths, this.data.textHeights);
    },
    textLineChange(event: { currentTarget: { dataset: { id: string; measure: string } }; detail: { height: number } }) {
      const { id, measure } = event.currentTarget.dataset;
      const height = Number(event.detail.height);
      if (!Number.isFinite(height) || height <= 0) return;
      const flow = this.data.pages[0]?.flow;
      if (!flow) {
        const module = this.pageModels()?.flatMap(page => page.modules).find(item => item.id === id);
        if (!module || module.measurementKey !== measure) return;
      }
      this.data.textHeights ||= {};
      const previous = this.data.textHeights[id];
      if (previous?.key === measure && previous.height === height) return;
      this.data.textHeights[id] = { key: measure, height };
      if (!flow) this.syncGeometry();
      // linechange can precede input. Wait for the cursor from the same native
      // edit, and never scroll for a focus event, a deletion or an unchanged row.
      const active = this.data.editingBlock;
      if (active && this.data.selected === id && previous && height > previous.height + 1) {
        wx.nextTick(() => {
          if (active === this.data.editingBlock && this.data.selected === id) this.revealCaret();
        });
      }
    },
    render(afterRender?: () => void) {
      const pages = this.pageModels();
      if (pages) {
        const info = this.properties.blockInfo as Record<string,string>;
        const marked = pages.map((page: any) => ({ ...page,
          modules: page.modules.map((module: any) => ({ ...module, multiSelected: (this.data.mergeIds || []).includes(module.blockId),
            versionLine: info?.[module.blockId] || '' })) }));
        this.setData({ pages: marked }, afterRender);
      }
    },
    syncGeometry() {
      const pages = this.pageModels();
      if (!pages || pages.length !== this.data.pages.length || pages.some((page: any, index: number) =>
        page.flow !== this.data.pages[index].flow || page.modules.map((module: any) => module.id).join('|') !== this.data.pages[index].modules.map((module: any) => module.id).join('|'))) {
        this.render(); return false;
      }
      const patch: Record<string, number | string> = {};
      pages.forEach((page: any, pageIndex: number) => {
        if (!page.flow && page.height !== this.data.pages[pageIndex].height) patch[`pages[${pageIndex}].height`] = page.height;
        page.modules.forEach((module: any, moduleIndex: number) => {
          const previous = this.data.pages[pageIndex].modules[moduleIndex];
          if (module.style !== previous.style) patch[`pages[${pageIndex}].modules[${moduleIndex}].style`] = module.style;
          if (module.fontStyle !== previous.fontStyle) patch[`pages[${pageIndex}].modules[${moduleIndex}].fontStyle`] = module.fontStyle;
          if (!page.flow && module.measurementKey !== previous.measurementKey) patch[`pages[${pageIndex}].modules[${moduleIndex}].measurementKey`] = module.measurementKey;
          if (module.path !== previous.path) patch[`pages[${pageIndex}].modules[${moduleIndex}].path`] = module.path;
        });
      });
      if (Object.keys(patch).length) this.setData(patch);
      return true;
    },
    beginEditing(event: WechatMiniprogram.TextareaFocus) {
      if (this.data.multiSelect || this.data.reorder) {this.dismissKeyboard(); wx.hideKeyboard(); return;}
      if (this.data.focusRequest !== event.currentTarget.dataset.block) this.data.caretCursor = null;
      const { block, id } = event.currentTarget.dataset;
      this.data.editingBlock = block;
      this.data.caretRequest++;
      // A Return focus request belongs only to its target. Native taps own later focus.
      this.setData({ selected: id, focused: block,
        ...(this.data.focusRequest && this.data.focusRequest !== block ? {focusRequest: '', selectionCursor: -1} : {}) });
      this.triggerEvent('selectmodule', {id});
    },
    // Native text input owns the cursor. Only a confirmed end or the first
    // line of a newly split paragraph has a known vertical position.
    revealCaret(firstLine = false) {
      const blockId = this.data.editingBlock;
      const chapter = this.data.current;
      if (!this.properties.keyboardHeight || !blockId || !chapter) return;
      const text = chapter.content.find(item => item.blockId === blockId)?.text;
      if (text === undefined || this.data.caretCursor !== (firstLine ? 0 : text.length)) return;
      const module = this.data.pages[0]?.modules.find((item: any) => item.blockId === blockId);
      if (!module) return;
      const request = ++this.data.caretRequest;
      const query = this.createSelectorQuery();
      query.select(`#article-input-${module.id}`).boundingClientRect();
      query.exec(results => {
        if (request !== this.data.caretRequest || !this.properties.keyboardHeight || chapter.id !== this.data.current?.id || blockId !== this.data.editingBlock) return;
        const input = results[0] as {top:number;height:number} | null;
        if (!input || !Number.isFinite(input.top) || !Number.isFinite(input.height) || input.height <= 0) return;
        const lineHeight = Math.max(12, module.fontSize * this.data.scale) * 1.6;
        const bottom = input.top + (firstLine ? lineHeight : input.height);
        this.triggerEvent('caret', {chapterId:chapter.id, top:bottom-lineHeight, bottom, reason:'input'});
      });
    },
    // Measure the focused textarea after keyboard resize so an occluded block
    // (such as an empty box at the bottom of a long chapter) scrolls into view.
    revealFocusedBlock() {
      const blockId = this.data.editingBlock;
      const chapter = this.data.current;
      if (!this.properties.keyboardHeight || !blockId || !chapter || this.data.multiSelect) return false;
      const module = (this.data.pages as any[]).flatMap(page => page.modules).find((item: any) => item.blockId === blockId);
      if (!module) return false;
      const request = ++this.data.caretRequest;
      const query = this.createSelectorQuery();
      query.select(`#article-input-${module.id}`).boundingClientRect();
      query.exec(results => {
        if (request !== this.data.caretRequest || !this.properties.keyboardHeight || this.data.multiSelect || chapter.id !== this.data.current?.id || blockId !== this.data.editingBlock) return;
        const input = results[0] as { top: number; height: number } | null;
        if (!input || !Number.isFinite(input.top) || !Number.isFinite(input.height) || input.height <= 0) return;
        const lineHeight = Math.max(12, module.fontSize * this.data.scale) * 1.6;
        this.triggerEvent('keyboardreveal', { chapterId: chapter.id, top: input.top, bottom: input.top + input.height, height: input.height, lineHeight });
      });
      return true;
    },
    playAudio(event: WechatMiniprogram.TouchEvent) {
      if (this.data.reorderEndedAt && Date.now() - this.data.reorderEndedAt < 250) return;
      const id=event.currentTarget.dataset.id;this.setData({selected:id});this.triggerEvent('selectmodule',{id});this.triggerEvent('playaudio',{id});
    },
    /** 点版本号直接看这一块的历史，不停留在整本书的版本列表。 */
    tapVersion(event: WechatMiniprogram.TouchEvent) {
      const blockId = event.currentTarget.dataset.block;
      if (blockId) this.triggerEvent('versiontap', { blockId });
    },
    select(event: WechatMiniprogram.TouchEvent) {
      if (this.data.reorderEndedAt && Date.now() - this.data.reorderEndedAt < 250) return;
      const { id, block } = event.currentTarget.dataset;
      if (this.data.multiSelect) {
        if (block) {
          const before = this.data.mergeIds.length;
          const ids = this.data.mergeIds.includes(block)
            ? this.data.mergeIds.filter(value => value !== block)
            : [...this.data.mergeIds, block];
          if (!ids.length) { this.clear(); return; }
          if (ids.length === 1 && before > 1) { this.finishMultiSelect(ids[0]); return; }
          this.setData({ mergeIds: ids }, () => this.render());
          this.triggerEvent('multiselect', { blockIds: ids, active: true });
          return;
        }
        this.clear();
      }
      if (block && block === this.data.editingBlock && this.data.selected === id) return;
      this.setData({ selected: id });
      this.triggerEvent('selectmodule', { id });
    },
    clear(options?: {preserveMerge?: boolean}) {
      if (options?.preserveMerge && this.data.multiSelect) {this.dismissKeyboard();return;}
      this.data.reorder = null;
      this.triggerEvent('reorderstate', { active: false, picked: false, lockScroll: false });
      this.triggerEvent('selectmodule',{id:''});
      this.triggerEvent('multiselect',{blockIds:[],active:false});
      this.data.editingBlock = ''; this.data.caretCursor = null; this.data.caretRequest++;
      this.setData({ mergeIds: [], mergeMenu: '', multiSelect: false, selected: '', focused: '', focusRequest: '', selectionCursor: -1, pickedId: '', reorderFromIndex: -1, reorderId: '', reorderOffsetY: 0, reorderDropId: '', reorderDropEdge: '' });
    },
    /** 把某个文字块指给用户看：选中它、短暂高亮，并告诉页面它在哪，让正文滚过去。 */
    showBlock(blockId: string) {
      const module = (this.data.pages as any[]).flatMap(page => page.modules).find(item => item.blockId === blockId);
      if (!module) return;
      this.setData({ selected: module.id, flash: module.id });
      setTimeout(() => { if (this.data.flash === module.id) this.setData({ flash: '' }); }, 2400);
      this.createSelectorQuery().select(`#article-module-${module.id}`).boundingClientRect(rect => {
        if (rect && !Array.isArray(rect)) this.triggerEvent('blockposition', { blockId, top: rect.top });
      }).exec();
    },
    onModuleTouchStart(event: WechatMiniprogram.TouchEvent) {
      const y = event?.touches?.[0]?.clientY;
      if (Number.isFinite(y)) this.data.lastTouchY = y;
    },
    touchClientY(event: WechatMiniprogram.TouchEvent & { detail?: { y?: number } }): number | null {
      const candidates = [event?.touches?.[0]?.clientY, event?.changedTouches?.[0]?.clientY, event?.detail?.y, this.data.lastTouchY];
      for (const value of candidates) if (typeof value === 'number' && Number.isFinite(value)) return value;
      return null;
    },
    beginMerge(event: WechatMiniprogram.TouchEvent) {
      const { id, block } = event.currentTarget.dataset;
      const y = this.touchClientY(event as WechatMiniprogram.TouchEvent & { detail?: { y?: number } });
      if (!this.data.multiSelect && !this.properties.keyboardHeight && !this.properties.sentenceReview && !(block && this.data.focused === block) && y !== null) {
        if (id && this.data.selected !== id) {
          this.setData({ selected: id });
          this.triggerEvent('selectmodule', { id });
        }
        this.startReorder(event, y);
        return;
      }
      if (!block) {this.select(event);return;}
      const selected = this.data.selected
        ? (this.pageModels()?.flatMap(page => page.modules) || []).find(module => module.id === this.data.selected)
        : undefined;
      const also = selected?.kind === 'text' && selected.blockId ? selected.blockId as string : '';
      this.startMultiSelect(block, also === block ? '' : also);
    },
    startPickedDrag(event: WechatMiniprogram.TouchEvent) {
      this.startReorder(event, undefined, true);
    },
    startReorder(event: WechatMiniprogram.TouchEvent, forcedY?: number, viaCover = false) {
      const clientY = typeof forcedY === 'number' && Number.isFinite(forcedY)
        ? forcedY
        : this.touchClientY(event as WechatMiniprogram.TouchEvent & { detail?: { y?: number } });
      const id = event.currentTarget.dataset.id;
      const chapter = this.data.current;
      if (clientY === null || !id || !chapter || this.properties.keyboardHeight || this.data.multiSelect || this.properties.sentenceReview) return;
      const modules = (this.data.pages as any[]).flatMap(page => page.modules).filter((item: any) => item.kind === 'text' || item.kind === 'image' || item.kind === 'audio');
      const fromIndex = modules.findIndex((item: any) => item.id === id);
      if (modules.length < 2 || fromIndex < 0) return;
      const displayItems = modules.map((item: any) => ({ id: item.id as string, kind: item.kind as 'text' | 'image' | 'audio' }));
      const drag = { id, kind: displayItems[fromIndex].kind, startY: clientY, lastY: clientY, offsetY: 0, startScrollTop: null as number | null, currentScrollTop: 0, moved: false, viaCover, fromIndex, targetIndex: fromIndex, displayItems, rects: [] as Array<{ index: number; id: string; top: number; bottom: number; mid: number; height: number }>, chapter };
      this.data.reorder = drag;
      this.setData({ selected: id, pickedId: viaCover ? id : '', reorderFromIndex: fromIndex, reorderId: id, reorderOffsetY: 0, reorderDropId: '', reorderDropEdge: '', focused: '' });
      this.triggerEvent('reorderstate', { active: true, picked: false, lockScroll: !viaCover, clientY });
      try { wx.hideKeyboard?.(); } catch { /* Optional cleanup. */ }
      if (!viaCover) { try { wx.vibrateShort?.({ type: 'light' }); } catch { /* Optional tactile cue. */ } }
      const query = this.createSelectorQuery();
      modules.forEach((item: any) => query.select(`#article-module-${item.id}`).boundingClientRect());
      query.exec(results => {
        if (this.data.reorder !== drag) return;
        const rects = modules.map((item: any, index: number) => {
          const rect = results[index] as { top: number; height: number } | null;
          if (!rect || !Number.isFinite(rect.top) || !Number.isFinite(rect.height)) return null;
          return { index, id: item.id, top: rect.top, bottom: rect.top + rect.height, mid: rect.top + rect.height / 2, height: rect.height };
        }).filter((item): item is { index: number; id: string; top: number; bottom: number; mid: number; height: number } => !!item);
        if (!rects.length) return;
        drag.rects = rects;
        this.applyReorderPosition();
      });
    },
    applyReorderPosition() {
      const drag = this.data.reorder;
      if (!drag) return;
      const scrollDelta = drag.startScrollTop === null ? 0 : drag.currentScrollTop - drag.startScrollTop;
      const offsetY = (drag.lastY - drag.startY) + scrollDelta;
      drag.offsetY = offsetY;
      const drop = this.updateReorderTarget(drag.lastY + scrollDelta);
      this.setData({ reorderOffsetY: offsetY, ...drop });
    },
    syncReorderScroll(scrollTop: number) {
      const drag = this.data.reorder;
      if (!drag || !Number.isFinite(scrollTop)) return;
      if (drag.startScrollTop === null) {
        drag.startScrollTop = scrollTop;
        drag.currentScrollTop = scrollTop;
        return;
      }
      drag.currentScrollTop = scrollTop;
      this.applyReorderPosition();
    },
    updateReorderTarget(clientY: number) {
      const drag = this.data.reorder;
      if (!drag || !drag.rects.length) return { reorderDropId: '', reorderDropEdge: '' };
      const originPos = drag.rects.findIndex(item => item.index === drag.fromIndex);
      if (originPos < 0) return { reorderDropId: '', reorderDropEdge: '' };
      let target = drag.rects[originPos];
      if (clientY > drag.rects[originPos].mid) {
        for (let i = originPos + 1; i < drag.rects.length; i++) {
          if (clientY > drag.rects[i].mid) target = drag.rects[i];
          else break;
        }
      } else if (clientY < drag.rects[originPos].mid) {
        for (let i = originPos - 1; i >= 0; i--) {
          if (clientY < drag.rects[i].mid) target = drag.rects[i];
          else break;
        }
      }
      drag.targetIndex = target.index;
      return {
        reorderDropId: target.index !== drag.fromIndex ? target.id : '',
        reorderDropEdge: target.index > drag.fromIndex ? 'after' : target.index < drag.fromIndex ? 'before' : '',
      };
    },
    moveReorder(event: WechatMiniprogram.TouchEvent) {
      const drag = this.data.reorder;
      if (!drag) return;
      const clientY = event?.touches?.[0]?.clientY ?? event?.changedTouches?.[0]?.clientY;
      if (typeof clientY !== 'number' || !Number.isFinite(clientY)) return;
      drag.lastY = clientY;
      if (Math.abs(clientY - drag.startY) >= 10 || Math.abs(drag.offsetY) >= 10) drag.moved = true;
      this.applyReorderPosition();
      this.triggerEvent('reorderstate', { active: true, picked: false, lockScroll: !drag.viaCover, clientY });
    },
    enterPickup(id: string) {
      const modules = (this.data.pages as any[]).flatMap(page => page.modules);
      const found = modules.findIndex((item: any) => item.id === id);
      const fromIndex = found >= 0 ? found : this.data.reorderFromIndex;
      this.data.reorder = null;
      this.data.lastTouchY = null;
      this.setData({ pickedId: id, selected: id, reorderFromIndex: fromIndex, reorderId: id, reorderOffsetY: 0, reorderDropId: '', reorderDropEdge: '' });
      this.triggerEvent('reorderstate', { active: false, picked: true, lockScroll: false });
    },
    pauseReorderDrag() {
      const drag = this.data.reorder;
      if (!drag) return;
      if (drag.targetIndex !== drag.fromIndex) { this.endReorder(); return; }
      this.enterPickup(drag.id);
    },
    commitReorderMove(chapter: ArticleChapter, id: string, kind: 'text' | 'image' | 'audio', displayItems: Array<{ id: string; kind: 'text' | 'image' | 'audio' }>, fromIndex: number, toIndex: number) {
      let targetIndex = toIndex;
      if (kind !== 'audio') {
        const reordered = displayItems.slice();
        const [moved] = reordered.splice(fromIndex, 1);
        reordered.splice(toIndex, 0, moved);
        const contentOnly = reordered.filter(item => item.kind !== 'audio');
        targetIndex = contentOnly.findIndex(item => item.id === id);
      }
      this.data.current = reorderArticleModule(chapter, id, targetIndex);
      this.data.textHeights = {};
      this.setData({ pickedId: '', reorderFromIndex: -1, reorderId: '', reorderOffsetY: 0, reorderDropId: '', reorderDropEdge: '', selected: id, flash: id }, () => this.render());
      setTimeout(() => { if (this.data.flash === id) this.setData({ flash: '' }); }, 1400);
      this.publish();
    },
    placePickedAt(event: WechatMiniprogram.TouchEvent) {
      const targetId = String(event.currentTarget.dataset.id || '');
      const pickedId = this.data.pickedId;
      const chapter = this.data.current;
      if (!pickedId || !targetId || pickedId === targetId || !chapter) { this.cancelReorder(); return; }
      const modules = (this.data.pages as any[]).flatMap(page => page.modules).filter((item: any) => item.kind === 'text' || item.kind === 'image' || item.kind === 'audio');
      const displayItems = modules.map((item: any) => ({ id: item.id as string, kind: item.kind as 'text' | 'image' | 'audio' }));
      const fromIndex = displayItems.findIndex(item => item.id === pickedId);
      const toIndex = displayItems.findIndex(item => item.id === targetId);
      if (fromIndex < 0 || toIndex < 0) { this.cancelReorder(); return; }
      this.data.reorder = null;
      this.data.reorderEndedAt = Date.now();
      this.data.lastTouchY = null;
      this.triggerEvent('reorderstate', { active: false, picked: false, lockScroll: false });
      this.commitReorderMove(chapter, pickedId, displayItems[fromIndex].kind, displayItems, fromIndex, toIndex);
    },
    endReorder() {
      const drag = this.data.reorder;
      if (!drag) return;
      if (drag.targetIndex !== drag.fromIndex) {
        this.data.reorder = null;
        this.data.reorderEndedAt = Date.now();
        this.data.lastTouchY = null;
        this.triggerEvent('reorderstate', { active: false, picked: false, lockScroll: false });
        this.commitReorderMove(drag.chapter, drag.id, drag.kind, drag.displayItems, drag.fromIndex, drag.targetIndex);
        return;
      }
      if (!drag.moved && !drag.viaCover) {
        this.enterPickup(drag.id);
        return;
      }
      this.cancelReorder();
    },
    cancelReorder() {
      if (!this.data.reorder && !this.data.pickedId && !this.data.reorderId) return;
      this.data.reorder = null;
      this.data.lastTouchY = null;
      this.setData({ pickedId: '', reorderFromIndex: -1, reorderId: '', reorderOffsetY: 0, reorderDropId: '', reorderDropEdge: '' });
      this.triggerEvent('reorderstate', { active: false, picked: false, lockScroll: false });
    },
    /** Enter multi-select from the top bar; the current single block joins first so 单选→多选 is one tap. */
    startMultiSelect(block?: string, alsoBlock?: string) {
      this.dismissKeyboard();
      const ids = [alsoBlock, block].filter((value, index, all): value is string => !!value && all.indexOf(value) === index);
      this.setData({ mergeIds: ids, mergeMenu: '', multiSelect: true, selected: '', note: '' }, () => this.render());
      this.triggerEvent('multiselect', { blockIds: ids, active: true });
      wx.hideKeyboard();
    },
    /** Leave multi-select and return to single-select on the first picked block; no block means nothing stays selected. */
    finishMultiSelect(block?: string) {
      const target = block || this.data.mergeIds[0] || '';
      const module = target
        ? (this.pageModels()?.flatMap(page => page.modules) || []).find(item => item.blockId === target)
        : undefined;
      this.data.editingBlock = ''; this.data.caretCursor = null; this.data.caretRequest++;
      this.setData({ mergeIds: [], mergeMenu: '', multiSelect: false, selected: module?.id || '', focused: '' }, () => this.render());
      this.triggerEvent('multiselect', { blockIds: [], active: false });
      this.triggerEvent('selectmodule', { id: module?.id || '' });
    },
    /** Merge all selected blocks into one before the lower group acts; called by the page. */
    mergeSelected() {
      const ids = this.data.mergeIds;
      const ordered = (this.pageModels()?.flatMap(page => page.modules) || [])
        .filter(module => module.kind === 'text' && ids.includes(module.blockId))
        .map(module => module.blockId as string);
      const keep = ordered[0] || ids[0] || '';
      try {
        if (ids.length >= 2) {
          this.data.current = mergeArticleTextModules(this.data.current!, ordered);
          this.data.textHeights = {};
          this.publish();
        }
        const leave = () => {
          const kept = (this.pageModels()?.flatMap(page => page.modules) || []).find(module => module.kind === 'text' && module.blockId === keep);
          this.setData({ mergeIds: [], mergeMenu: '', multiSelect: false, selected: kept?.id || '', focused: '' }, () => this.render());
          this.triggerEvent('multiselect', { blockIds: [], active: false });
        };
        leave();
        return { ok: true, blockId: keep, merged: ids.length >= 2 };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : '没能把几块合在一起，请重试' };
      }
    },
    change(event: WechatMiniprogram.Input) {
      try {
        const before = this.data.current!;
        const changed = changeArticleText(before, event.currentTarget.dataset.block, event.detail.value, event.detail.cursor);
        this.data.current = changed.chapter;
        const module = changed.chapter.layout.pages.flatMap(page => page.modules).find(m => m.kind === 'text' && 'blockId' in m.bind && m.bind.blockId === changed.focused);
        const normalized = event.detail.value.replace(/\r\n?/g, '\n');
        const cursor = Number.isInteger(event.detail.cursor) && event.detail.cursor >= 0 && event.detail.cursor <= normalized.length ? event.detail.cursor : null;
        this.data.editingBlock = changed.focused;
        this.data.caretCursor = changed.split ? 0 : cursor;
        this.data.caretRequest++;
        const selectionChanged = this.data.focused !== changed.focused || this.data.selected !== module?.id;
        if (selectionChanged || this.data.note) this.setData({ focused: changed.focused, selected: module?.id || '', note: '' });
        if (changed.split) {
          const target = changed.focused;
          this.setData({ pages: this.pageModels(), focusRequest: '', selectionCursor: -1 }, () => {
            wx.nextTick(() => {
              if (this.data.current !== changed.chapter || this.data.editingBlock !== target) return;
              this.setData({ focusRequest: target, selectionCursor: 0 }, () => this.revealCaret(true));
            });
          });
        } else {
          if (this.data.selectionCursor !== -1) this.setData({ selectionCursor: -1 });
          if (!this.data.pages[0]?.flow) this.syncGeometry();
        }
        this.publish(changed.split ? '' : changed.focused);
        if (selectionChanged) this.triggerEvent('selectmodule',{id:module?.id || ''});
      } catch (error) { this.setData({ note: error instanceof Error ? error.message : '没有写入，请重试' }); }
    },
    dismissKeyboard() {
      this.data.editingBlock = ''; this.data.caretCursor = null; this.data.caretRequest++;
      this.setData({ focusRequest: '', selectionCursor: -1, focused: '' });
    },
    confirmEditing() {
      // Done may precede blur, including while Return is waiting for nextTick.
      // Cancel our focus intent immediately; the native Done action closes the IME.
      this.dismissKeyboard();
      this.triggerEvent('editingend');
    },
    finishEditing(event: WechatMiniprogram.TouchEvent) {
      const blockId = event.currentTarget.dataset.block;
      if (blockId === this.data.editingBlock) {
        this.dismissKeyboard();
        this.triggerEvent('editingend');
      }
      // A late blur from the previous block must not rewrite the newly focused input.
      const text = this.data.current?.content.find(item => item.blockId === blockId)?.text;
      if (text === undefined) return;
      const patch: Record<string, string> = {};
      this.data.pages.forEach((page: any, pageIndex: number) => {
        page.modules.forEach((module: any, moduleIndex: number) => {
          if (module.blockId === blockId && module.text !== text)
            patch[`pages[${pageIndex}].modules[${moduleIndex}].text`] = text;
        });
      });
      if (Object.keys(patch).length) this.setData(patch);
    },
    publish(typingBlock = '') { this.triggerEvent('change', { chapter: this.data.current!, typingBlock }); },
    start(event: WechatMiniprogram.TouchEvent) {
      const touch = event.touches[0]; if (!touch) return;
      this.data.editingBlock = ''; this.data.caretCursor = null; this.data.caretRequest++;
      this.data.gesture = { id: event.currentTarget.dataset.id, resize: event.currentTarget.dataset.resize === true || event.currentTarget.dataset.resize === 'true', x: touch.clientX, y: touch.clientY, chapter: this.data.current! };
      this.setData({ selected: event.currentTarget.dataset.id, focused: '' });
    },
    move(event: WechatMiniprogram.TouchEvent) {
      const touch = event.touches[0], gesture = this.data.gesture; if (!touch || !gesture) return;
      this.data.current = moveArticleModule(gesture.chapter, gesture.id, (touch.clientX - gesture.x) / this.data.scale, (touch.clientY - gesture.y) / this.data.scale, gesture.resize);
      this.render();
    },
    end() { if (!this.data.gesture) return; this.data.gesture = null; this.publish(); },
    async remove() {
      const result = await new Promise<WechatMiniprogram.ShowModalSuccessCallbackResult>(resolve => wx.showModal({ title: '删除这一块？', content: '保存后仍可在历史版本中找回。', confirmText: '删除', success: resolve }));
      if (!result.confirm) return;
      this.data.current = removeArticleModule(this.data.current!, this.data.selected); this.clear(); this.render(); this.publish();
    },
    async removeSelected() {
      const ids = (this.data.mergeIds || []).filter(Boolean);
      if (!ids.length || !this.data.current) return false;
      const result = await new Promise<WechatMiniprogram.ShowModalSuccessCallbackResult>(resolve => wx.showModal({ title: `删除选中的 ${ids.length} 块？`, content: '保存后仍可在历史版本中找回。', confirmText: '删除', success: resolve }));
      if (!result.confirm || !this.data.current) return false;
      this.data.current = removeArticleBlocks(this.data.current, ids);
      this.data.textHeights = {};
      this.clear();
      this.render();
      this.publish();
      return true;
    },
    captureImageSelection() {
      this.data.imageSelection = new Promise<{ start: number; end: number } | null>(resolve => {
        if (!this.data.focused || !wx.getSelectedTextRange) { resolve(null); return; }
        wx.getSelectedTextRange({ success: resolve, fail: () => resolve(null) });
      });
    },
    async addImage() {
      const chapter = this.data.current;
      const module = chapter?.layout.pages.flatMap(page => page.modules).find(item => item.id === this.data.selected);
      const blockId = module?.kind === 'text' && 'blockId' in module.bind ? module.bind.blockId : '';
      let text = chapter?.content.find(item => item.blockId === blockId)?.text || '';
      const range = await this.data.imageSelection;
      this.data.imageSelection = undefined;
      if (range && range.end > range.start) text = text.slice(range.start, range.end);
      this.triggerEvent('addimage', { blockId, text });
    },
    requestMusic() { this.triggerEvent('chapteraudio', { kind: 'music' }); },
    requestNarration() { this.triggerEvent('chapteraudio', { kind: 'narration' }); },
  },
});
