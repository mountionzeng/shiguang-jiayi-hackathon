import { articleEditorPages } from '../../services/articleEditorLayout';
import type { ManuscriptChapter } from '../../domain/biography';
import type { SentenceReview } from '../../services/articleSentenceEdit';
import { articleChapter, changeArticleText, moveArticleModule, removeArticleModule, mergeArticleTextModules, type ArticleChapter } from '../../services/articleModules';
Component({
  options: { multipleSlots: true },
  properties: { audioAtTop: {type:Boolean,value:false}, compact: {type:Boolean,value:false}, keyboardHeight: {type:Number,value:0}, adjustPosition: {type:Boolean,value:true}, backdrop: {type:String,value:''}, chapter: { type: Object, value: {} }, paths: { type: Object, value: {} as Record<string,string> }, width: { type: Number, value: 320 }, sentenceReview: { type: Object, value: undefined as SentenceReview | undefined } },
  data: { mergeIds: [] as string[], mergeMenu: '', multiSelect: false, focusRequest: '', selectionCursor: -1, editingBlock: '', caretCursor: null as number | null, caretRequest: 0, caretMeasureText: '', caretMeasureStyle: '', textHeights: {} as Record<string, { key: string; height: number }>, imageSelection: undefined as Promise<{ start: number; end: number } | null> | undefined, current: null as ArticleChapter | null, gesture: null as {id:string;resize:boolean;x:number;y:number;chapter:ArticleChapter} | null, pages: [] as any[], selected: '', flash: '', focused: '', scale: 1, note: '' },
  lifetimes: { detached() { this.data.editingBlock = ''; this.data.caretRequest++; } },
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
    keyboardHeight(height: number) {
      // 键盘弹起只是布局变化，不是用户在打字：明确标注来源，页面不会因此接管滚动。
      if (height > 0) this.revealCaret('keyboard'); else this.data.caretRequest++;
    },
    'chapter, paths, width, audioAtTop': function(chapter: ManuscriptChapter, _paths: Record<string, string>, width: number) {
      if (!Array.isArray(chapter?.content)) return;
      try {
        // Saving the same chapter updates the parent property. Keep the native
        // textarea mounted so that this acknowledgement cannot steal its caret.
        const current = this.data.current as ArticleChapter | null;
        const scale = Math.max(0.1, width / 900);
        if (current?.id === chapter.id && JSON.stringify(current) === JSON.stringify(chapter) && this.data.scale === scale) {
          this.syncGeometry(); return;
        }
        if (current?.id !== chapter.id) {
          this.data.editingBlock = ''; this.data.caretCursor = null; this.data.caretRequest++;
          // Do not emit back into the parent while its chapter update is running.
          this.setData({mergeIds:[],mergeMenu:'',multiSelect:false,selected:'',focused:'',focusRequest:'',selectionCursor:-1});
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
      const module = this.pageModels()?.flatMap(page => page.modules).find(item => item.id === id);
      // Ignore measurements from an old chapter, width or text value.
      if (!module || module.measurementKey !== measure) return;
      this.data.textHeights ||= {};
      const previous = this.data.textHeights[id];
      if (previous?.key === measure && previous.height === height) return;
      this.data.textHeights[id] = { key: measure, height };
      this.syncGeometry();
    },
    render(afterRender?: () => void, reason: 'input'|'caret'|'keyboard'|'layout' = 'layout') {
      const pages = this.pageModels();
      if (pages) {
        const marked = pages.map((page: any) => ({ ...page,
          modules: page.modules.map((module: any) => ({ ...module, multiSelected: (this.data.mergeIds || []).includes(module.blockId) })) }));
        this.setData({ pages: marked }, () => {
          this.revealCaret(reason);
          afterRender?.();
        });
      }
    },
    syncGeometry(reason: 'input'|'caret'|'keyboard'|'layout' = 'layout') {
      const pages = this.pageModels();
      if (!pages || pages.length !== this.data.pages.length || pages.some((page: any, index: number) =>
        page.modules.map((module: any) => module.id).join('|') !== this.data.pages[index].modules.map((module: any) => module.id).join('|'))) {
        this.render(); return false;
      }
      const patch: Record<string, number | string> = {};
      pages.forEach((page: any, pageIndex: number) => {
        if (page.height !== this.data.pages[pageIndex].height) patch[`pages[${pageIndex}].height`] = page.height;
        page.modules.forEach((module: any, moduleIndex: number) => {
          const previous = this.data.pages[pageIndex].modules[moduleIndex];
          if (module.style !== previous.style) patch[`pages[${pageIndex}].modules[${moduleIndex}].style`] = module.style;
          if (module.fontStyle !== previous.fontStyle) patch[`pages[${pageIndex}].modules[${moduleIndex}].fontStyle`] = module.fontStyle;
          if (module.measurementKey !== previous.measurementKey) patch[`pages[${pageIndex}].modules[${moduleIndex}].measurementKey`] = module.measurementKey;
          if (module.path !== previous.path) patch[`pages[${pageIndex}].modules[${moduleIndex}].path`] = module.path;
        });
      });
      if (Object.keys(patch).length) this.setData(patch, () => this.revealCaret(reason));
      else this.revealCaret(reason);
      return true;
    },
    beginEditing(event: WechatMiniprogram.TextareaFocus) {
      if (this.data.multiSelect) {this.dismissKeyboard(); wx.hideKeyboard(); return;}
      if (this.data.editingBlock !== event.currentTarget.dataset.block) this.data.caretCursor = null;
      const { block, id } = event.currentTarget.dataset;
      this.data.editingBlock = block;
      this.data.caretRequest++;
      // A Return focus request belongs only to its target. Native taps own later focus.
      this.setData({ selected: id, focused: block,
        ...(this.data.focusRequest && this.data.focusRequest !== block ? {focusRequest: '', selectionCursor: -1} : {}) });
      this.triggerEvent('selectmodule', {id});
      this.readCaret();
    },
    readCaret() {
      const blockId = this.data.editingBlock;
      if (!blockId) return;
      const request = ++this.data.caretRequest;
      const apply = (cursor: number) => {
        if (request !== this.data.caretRequest || blockId !== this.data.editingBlock) return;
        this.data.caretCursor = cursor; this.revealCaret('caret');
      };
      // Reading the native range preserves a tap in the middle of a long paragraph.
      if (wx.getSelectedTextRange) wx.getSelectedTextRange({success: range => apply(range.end)});
    },
    /** 只有打字引起的光标移动才允许页面跟着滚；键盘弹起、点选、排版重算一律不抢用户视线。 */
    revealCaret(reason: 'input'|'caret'|'keyboard'|'layout' = 'input') {
      const blockId = this.data.editingBlock;
      if (!this.properties.keyboardHeight || !blockId || this.data.caretCursor === null) return;
      const chapter = this.data.current as ArticleChapter | null;
      const module = this.pageModels()?.flatMap(page => page.modules).find(item => item.blockId === blockId);
      if (!chapter || !module || module.kind !== 'text') return;
      const request = ++this.data.caretRequest;
      const cursor = Math.max(0, Math.min(module.text.length, this.data.caretCursor));
      this.setData({ caretMeasureText: module.text.slice(0, cursor) + '\u200b',
        caretMeasureStyle: `width:${module.width - 2}px;${module.fontStyle}` }, () => {
        if (request !== this.data.caretRequest) return;
        const query = this.createSelectorQuery();
        query.select(`#article-input-${module.id}`).boundingClientRect();
        query.select('#article-caret-measure').boundingClientRect();
        query.exec(results => {
          if (request !== this.data.caretRequest || !this.properties.keyboardHeight || chapter.id !== this.data.current?.id || blockId !== this.data.editingBlock) return;
          const [input, prefix] = results as Array<{top:number;height:number} | null>;
          if (!input || !prefix || !Number.isFinite(input.top) || !Number.isFinite(prefix.height)) return;
          const lineHeight = Math.max(12, module.fontSize * this.data.scale) * 1.6;
          const bottom = input.top + Math.max(lineHeight, prefix.height);
          this.triggerEvent('caret', {chapterId:chapter.id, top:bottom-lineHeight, bottom, reason});
        });
      });
    },
    playAudio(event: WechatMiniprogram.TouchEvent) { const id=event.currentTarget.dataset.id;this.setData({selected:id});this.triggerEvent('selectmodule',{id});this.triggerEvent('playaudio',{id}); },
    select(event: WechatMiniprogram.TouchEvent) {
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
      this.setData({ selected: id, focused: block || '' });
      if (block === this.data.editingBlock) this.readCaret();
      // 点在输入框上由原生负责聚焦和落光标；只有点到框里输入框之外的空白才代为聚焦。
      else if (block && !this.data.sentenceReview && !String((event as any).target?.id || '').startsWith('article-input-')) this.requestFocus(block);
      this.triggerEvent('selectmodule', { id });
    },
    clear(options?: {preserveMerge?: boolean}) {
      if (options?.preserveMerge && this.data.multiSelect) {this.dismissKeyboard();return;}
      this.triggerEvent('selectmodule',{id:''});
      this.triggerEvent('multiselect',{blockIds:[],active:false});
      this.data.editingBlock = ''; this.data.caretCursor = null; this.data.caretRequest++;
      this.setData({ mergeIds: [], mergeMenu: '', multiSelect: false, selected: '', focused: '', focusRequest: '', selectionCursor: -1 });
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
    beginMerge(event: WechatMiniprogram.TouchEvent) {
      const {block} = event.currentTarget.dataset;
      if (!block) {this.select(event);return;}
      const selected = this.data.selected
        ? (this.pageModels()?.flatMap(page => page.modules) || []).find(module => module.id === this.data.selected)
        : undefined;
      const also = selected?.kind === 'text' && selected.blockId ? selected.blockId as string : '';
      this.startMultiSelect(block, also === block ? '' : also);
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
          this.setData({ mergeIds: [], mergeMenu: '', multiSelect: false, selected: '', focused: '' }, () => this.render());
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
        const cursor = Math.max(0, Math.min(normalized.length, event.detail.cursor ?? normalized.length));
        this.data.editingBlock = changed.focused;
        this.data.caretCursor = changed.split ? 0 : cursor;
        this.data.caretRequest++;
        this.setData({ focused: changed.focused, selected: module?.id || '', note: '' });
        if (changed.split) {
          const target = changed.focused;
          this.setData({ pages: this.pageModels(), focusRequest: '', selectionCursor: -1 }, () => {
            wx.nextTick(() => {
              if (this.data.current !== changed.chapter || this.data.editingBlock !== target) return;
              this.setData({ focusRequest: target, selectionCursor: 0 }, () => this.revealCaret());
            });
          });
        } else {
          if (this.data.selectionCursor !== -1) this.setData({ selectionCursor: -1 });
          this.syncGeometry('input');
        }
        this.publish();
        this.triggerEvent('selectmodule',{id:module?.id || ''});
      } catch (error) { this.setData({ note: error instanceof Error ? error.message : '没有写入，请重试' }); }
    },
    /** 点到段落框里输入框之外的地方也要能写：先放下再给，保证 focus 属性发生一次真正的变化。 */
    requestFocus(block: string) {
      // 光标落在这一段末尾：从空白处点进来，接着往下写，而不是回到段首。
      const end = String(this.data.current?.content.find(item => item.blockId === block)?.text ?? '').length;
      this.setData({ focusRequest: '', selectionCursor: -1 }, () => {
        wx.nextTick(() => {
          if (this.data.focused !== block || this.data.multiSelect) return;
          this.setData({ focusRequest: block, selectionCursor: end });
        });
      });
    },
    dismissKeyboard() {
      this.data.editingBlock = ''; this.data.caretCursor = null; this.data.caretRequest++;
      this.setData({ focusRequest: '', selectionCursor: -1, focused: '' });
    },
    confirmEditing() {
      // Done may precede blur, including while Return is waiting for nextTick.
      // Cancel our focus intent immediately; the native Done action closes the IME.
      this.dismissKeyboard();
    },
    finishEditing(event: WechatMiniprogram.TouchEvent) {
      const blockId = event.currentTarget.dataset.block;
      if (blockId === this.data.editingBlock) this.dismissKeyboard();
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
    publish() { this.triggerEvent('change', { chapter: this.data.current! }); },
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
  },
});
