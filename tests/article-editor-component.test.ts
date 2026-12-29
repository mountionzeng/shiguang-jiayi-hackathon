import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { articleChapter } from '../miniprogram/services/articleModules';
import { loadComponentDefinition } from './helpers/article-editor';

test('typing updates layout geometry without resetting the native textarea value or caret', async () => {
  const definition = await loadComponentDefinition();
  const chapter = articleChapter({ id: 'chapter-editor', title: '长文测试', memoryIds: [], content: [{ text: '第一句' }] });
  const patches: Array<Record<string, unknown>> = [];
  const context: any = {
    data: { current: chapter, pages: [], selected: '', focused: '', focusRequest: '', cursor: 0, scale: 0.4, note: '' },
    properties: { paths: {}, width: 360 },
    setData(patch: Record<string, unknown>) { patches.push(patch); Object.assign(this.data, patch); },
    triggerEvent() {},
  };
  Object.assign(context, definition.methods);
  definition.methods.render.call(context);
  patches.length = 0;

  definition.methods.change.call(context, {
    currentTarget: { dataset: { block: chapter.content[0].blockId } },
    detail: { value: '第二句' + '文字'.repeat(5), cursor: 12 },
  });

  assert.ok(!patches.some(patch => Object.prototype.hasOwnProperty.call(patch, 'pages') || Object.keys(patch).some(key => /\.text$/.test(key))),
    'ordinary input must not set the pages array or textarea value');
  assert.equal(context.data.current.content[0].blockId, chapter.content[0].blockId);
  assert.equal(context.data.current.content[0].text, '第二句' + '文字'.repeat(5));
});

test('Return inserts a new module immediately after the source and focuses its beginning', async () => {
  const definition=await loadComponentDefinition();
  const chapter=articleChapter({id:'chapter-return',title:'',memoryIds:[],content:[{text:'first\nlast'},{text:'next block'}]});
  const patches:Array<Record<string,unknown>>=[];
  const context:any={data:{current:chapter,pages:[],scale:.4,textHeights:{}},properties:{paths:{},width:360},
    setData(patch:Record<string,unknown>,callback?:()=>void){patches.push(patch);Object.assign(this.data,patch);callback?.();},triggerEvent(){}};
  Object.assign(context,definition.methods);context.render();patches.length=0;
  const block=chapter.content[0].blockId;
  const previous=(globalThis as any).wx;let focus:()=>void=()=>{};
  (globalThis as any).wx={nextTick:(callback:()=>void)=>{focus=callback;}};
  try {context.change({currentTarget:{dataset:{block}},detail:{value:'first\n\nlast',cursor:7}});}
  finally {(globalThis as any).wx=previous;}
  assert.equal(context.data.focusRequest,'');focus();
  assert.deepEqual(context.data.current.content.map((b:any)=>b.text),['first\n','last','next block']);
  const newBlock=context.data.current.content[1].blockId;
  assert.equal(context.data.editingBlock,newBlock);assert.equal(context.data.caretCursor,0);
  assert.equal(context.data.focusRequest,newBlock);assert.equal(context.data.selectionCursor,0);
  assert.equal(context.data.current.content[0].blockId,block);
  context.change({currentTarget:{dataset:{block:newBlock}},detail:{value:'新last',cursor:1}});
  assert.equal(context.data.current.content[1].text,'新last');
  assert.equal(context.data.selectionCursor,-1);
});

test('native height changes patch geometry without replacing input, and stale measurements are ignored', async () => {
  const definition = await loadComponentDefinition();
  const chapter = articleChapter({id:'native-height',title:'',memoryIds:[],content:[{text:'文字'.repeat(80)}]});
  chapter.layout.pages[0].modules.push({id:'image-test',kind:'image',assetId:'test',positioned:true,
    rect:{x:48,y:820,width:300,height:100},crop:{x:0,y:0,width:1,height:1}});
  const patches: Array<Record<string,unknown>> = [];
  const context:any = {data:{current:chapter,pages:[],scale:.4,textHeights:{}},properties:{paths:{}},
    setData(patch:Record<string,unknown>) {patches.push(patch);Object.assign(this.data,patch);}};
  Object.assign(context,definition.methods);
  context.render();patches.length=0;
  const module=context.data.pages[0].modules[0];
  context.textLineChange({currentTarget:{dataset:{id:module.id,measure:module.measurementKey}},detail:{height:400}});
  assert.ok(patches.length);
  assert.ok(!patches.some(patch => 'pages' in patch || Object.keys(patch).some(key=>/\.text$/.test(key))));
  const measurement=context.data.textHeights[module.id];
  context.textLineChange({currentTarget:{dataset:{id:module.id,measure:'old-width-or-text'}},detail:{height:10}});
  assert.equal(context.data.textHeights[module.id],measurement);
});


async function caretEditor() {
  const definition = await loadComponentDefinition();
  const chapter = articleChapter({id:'caret-scroll',title:'',memoryIds:[],content:[{text:'开头，中间，最后一行'}]});
  const queries:Array<{selectors:string[];callback:(results:any[])=>void}>=[];
  const events:any[]=[];
  const context:any={data:{...structuredClone(definition.data),current:chapter,scale:.4},
    properties:{paths:{},keyboardHeight:300},
    setData(patch:any,callback?:()=>void){Object.assign(this.data,patch);callback?.();},
    triggerEvent(name:string,detail:any){events.push({name,detail});},
    createSelectorQuery(){const selectors:string[]=[];return {select(selector:string){selectors.push(selector);return this;},boundingClientRect(){return this;},exec(callback:any){queries.push({selectors,callback});}};}};
  Object.assign(context,definition.methods);context.render();
  return {context,chapter,queries,events,definition};
}

test('typing or tapping mid-paragraph never measures or scrolls the page', async () => {
  const {context,chapter,queries,events}=await caretEditor();
  const previous=(globalThis as any).wx;
  (globalThis as any).wx={getSelectedTextRange:({success}:any)=>success({start:3,end:3})};
  try {context.beginEditing({currentTarget:{dataset:{block:chapter.content[0].blockId}}});}
  finally {(globalThis as any).wx=previous;}
  for (const cursor of [3, undefined, -1, 999]) {
    context.change({currentTarget:{dataset:{block:chapter.content[0].blockId}},detail:{value:'正文中间'+'长段落'.repeat(300),cursor}});
  }
  assert.equal(queries.length,0);
  assert.equal(events.filter(item=>item.name==='caret').length,0);
});

test('paragraph end follows the native auto-height textarea without a duplicate text measure', async () => {
  const {context,chapter,queries,events}=await caretEditor();
  const block=chapter.content[0].blockId;
  context.change({currentTarget:{dataset:{block}},detail:{value:'first\n\nlast',cursor:11}});
  assert.equal(context.data.editingBlock,block);
  assert.equal(queries.length,0,'unchanged native line count never scrolls on input');
  const previous=(globalThis as any).wx;
  (globalThis as any).wx={nextTick:(done:any)=>done()};
  try {
    for (const height of [60,60,90]) context.textLineChange({
      currentTarget:{dataset:{id:context.data.selected,measure:''}},detail:{height}});
  } finally {(globalThis as any).wx=previous;}
  assert.equal(queries.length,1);
  assert.equal(queries[queries.length-1].selectors.length,1);
  queries[queries.length-1].callback([{top:480,height:90}]);
  assert.equal(events.filter(e=>e.name==='caret').slice(-1)[0].detail.bottom,570);
});

test('outdated caret geometry cannot override newer typing or blur', async () => {
  const {context,chapter,queries,events}=await caretEditor();
  const block=chapter.content[0].blockId;
  const previous=(globalThis as any).wx;
  (globalThis as any).wx={getSelectedTextRange:()=>assert.fail('native focus owns its cursor')};
  try {context.beginEditing({currentTarget:{dataset:{block}}});}
  finally {(globalThis as any).wx=previous;}
  context.change({currentTarget:{dataset:{block}},detail:{value:'新输入的文字',cursor:6}});
  context.revealCaret();
  const first=queries[queries.length - 1];
  assert.equal(context.data.caretCursor,6);
  context.change({currentTarget:{dataset:{block}},detail:{value:'继续输入的文字',cursor:7}});
  first.callback([{top:500,height:60},{height:60}]);
  assert.equal(events.filter(item=>item.name==='caret').length,0);
  context.revealCaret();
  context.finishEditing({currentTarget:{dataset:{block}}});
  queries[queries.length - 1].callback([{top:500,height:60},{height:60}]);
  assert.equal(events.filter(item=>item.name==='caret').length,0);
});


test('dismissing the keyboard cancels delayed caret work without losing module selection',async()=>{
 const {context,chapter,queries,events}=await caretEditor();
 context.data.editingBlock=chapter.content[0].blockId;
 context.data.focusRequest=chapter.content[0].blockId;
 context.data.selected='selected-module';context.data.caretCursor=2;
 context.revealCaret();
 context.dismissKeyboard();
 assert.equal(context.data.focusRequest,'');assert.equal(context.data.editingBlock,'');
 assert.equal(context.data.selected,'selected-module');
 for(const query of queries)query.callback([{top:100,height:200},{height:100}]);
 assert.equal(events.length,0);
});

for (const blurFirst of [true, false]) {
  test(`switching from the lower text to the upper text keeps native focus (blur first: ${blurFirst})`, async () => {
    const {context} = await caretEditor();
    const chapter = articleChapter({id:'switch-focus',title:'',memoryIds:[],content:[{text:'上方文字'},{text:'下方文字'}]});
    context.data.current = chapter; context.render();
    const [upper, lower] = chapter.content;
    context.data.editingBlock = lower.blockId;
    context.data.focusRequest = lower.blockId;
    context.data.caretCursor = 4;
    const patches:any[] = [];
    context.setData = function(patch:any, callback?:()=>void) {patches.push(patch);Object.assign(this.data,patch);callback?.();};
    const previous = (globalThis as any).wx;
    (globalThis as any).wx = {getSelectedTextRange:({success}:any)=>success({start:1,end:1})};
    try {
      const blur = () => context.finishEditing({currentTarget:{dataset:{block:lower.blockId}}});
      if (blurFirst) blur();
      context.beginEditing({currentTarget:{dataset:{block:upper.blockId,id:context.data.pages[0].modules[0].id}}});
      if (!blurFirst) blur();
      assert.ok(!patches.some(patch=>'pages' in patch), 'blur must not rewrite every native textarea');
      assert.notEqual(context.data.focusRequest, lower.blockId, 'the old Return focus request must not remain active');
      assert.equal(context.data.editingBlock, upper.blockId);
      assert.equal(context.data.caretCursor, null);
      assert.equal(context.data.focused, upper.blockId);
    } finally {(globalThis as any).wx = previous;}
  });
}

test('keyboard Done cancels even a pending Return focus before it can reopen the keyboard', async () => {
  const {context,chapter} = await caretEditor();
  let pendingFocus = () => {};
  const previous = (globalThis as any).wx;
  (globalThis as any).wx = {nextTick:(callback:()=>void)=>{pendingFocus=callback;}};
  try {
    const block = chapter.content[0].blockId;
    context.change({currentTarget:{dataset:{block}},detail:{value:'开头，\n中间，最后一行',cursor:4}});
    const selected = context.data.selected;
    context.confirmEditing();
    pendingFocus();
    assert.equal(context.data.focusRequest,'');
    assert.equal(context.data.editingBlock,'');
    assert.equal(context.data.selected,selected,'Done closes input, without losing the module');
    assert.deepEqual(context.data.current.content.map((b:any)=>b.text),['开头，','中间，最后一行']);
  } finally {(globalThis as any).wx=previous;}
});


test('multi-select accumulates any number of blocks and merges them into one on demand',async()=>{
 const {context,events}=await caretEditor();
 context.data.current=articleChapter({id:'chapter-merge-ui',title:'',memoryIds:[],content:[{text:'甲'},{text:'乙'},{text:'丙'}]});context.render();
 const [a,b,c]=context.data.pages[0].modules;
 const previous=(globalThis as any).wx;(globalThis as any).wx={hideKeyboard(){}};
 try {
  context.beginMerge({currentTarget:{dataset:{id:a.id,block:a.blockId}}});
  assert.deepEqual(context.data.mergeIds,[a.blockId]);assert.equal(context.data.multiSelect,true);
  context.clear({preserveMerge:true});assert.deepEqual(context.data.mergeIds,[a.blockId]);
  context.select({currentTarget:{dataset:{id:b.id,block:b.blockId}}});
  context.select({currentTarget:{dataset:{id:c.id,block:c.blockId}}});
  assert.deepEqual(context.data.mergeIds,[a.blockId,b.blockId,c.blockId],'普通点击可累加任意几块');
  assert.equal(context.data.focusRequest,'');
  assert.ok(events.filter(e=>e.name==='multiselect').length>=2,'每次加选都报给页面');
  const result=context.mergeSelected();
  assert.equal(result.ok,true);assert.equal(result.blockId,a.blockId);assert.equal(result.merged,true);
  assert.deepEqual(context.data.current.content.map((x:any)=>x.text),['甲\n乙\n丙']);
  assert.deepEqual(context.data.mergeIds,[]);assert.equal(context.data.multiSelect,false);
  assert.equal(context.data.focusRequest,'');assert.equal(context.data.editingBlock,'');
  assert.equal(events.filter(e=>e.name==='change').length,1);
 } finally {(globalThis as any).wx=previous;}
});
test('deselecting, background tap and chapter switch cancel merge without modifying text',async()=>{
 const {context,definition,events}=await caretEditor();
 const chapter=articleChapter({id:'chapter-merge-ui',title:'',memoryIds:[],content:[{text:'甲'},{text:'乙'}]});
 context.data.current=chapter;context.render();const [a,b]=context.data.pages[0].modules;
 const previous=(globalThis as any).wx;(globalThis as any).wx={hideKeyboard(){}};
 try {
  context.beginMerge({currentTarget:{dataset:{id:a.id,block:a.blockId}}});
  context.select({currentTarget:{dataset:{id:b.id,block:b.blockId}}});
  assert.deepEqual(context.data.mergeIds,[a.blockId,b.blockId]);
  context.select({currentTarget:{dataset:{id:b.id,block:b.blockId}}});
  assert.equal(context.data.mergeMenu,'');
  assert.deepEqual(context.data.mergeIds,[],'从两块减到一块自动退出多选');
  assert.equal(context.data.multiSelect,false);
  assert.equal(context.data.selected,a.id,'回到留下的那一块单选态');
  context.clear();assert.deepEqual(context.data.mergeIds,[]);
  context.beginMerge({currentTarget:{dataset:{id:a.id,block:a.blockId}}});
  events.length=0;
  definition.observers['chapter, paths, width, audioAtTop'].call(context,{...chapter,id:'chapter-new'}, {},360);
  assert.equal(events.length,0,'chapter observer must not recursively notify its updating parent');
  assert.deepEqual(context.data.mergeIds,[]);assert.equal(events.filter(e=>e.name==='change').length,0);
  assert.deepEqual(chapter.content.map(b=>b.text),['甲','乙']);
 } finally {(globalThis as any).wx=previous;}
});

test('a focused paragraph unbinds catchlongpress and keeps a single mounted textarea', () => {
  const template = readFileSync('miniprogram/components/article-editor/article-editor.wxml', 'utf8');
  const binding = "catchlongpress=\"{{module.blockId && focused === module.blockId ? '' : 'beginMerge'}}\"";
  assert.equal((template.match(/catchlongpress=/g) || []).length, 2, 'only the module shell and textarea bind longpress');
  assert.equal(template.split(binding).length - 1, 2, 'both bindings unbind while a text paragraph is focused, while image blocks remain long-pressable');
  assert.doesNotMatch(template, /catchlongpress="beginMerge"/, 'a static longpress handler would swallow the system copy menu even when focused');
  const textareas = template.split('\n').filter(line => line.includes('<textarea'));
  assert.equal(textareas.length, 1, 'do not split focused/unfocused textareas with wx:if; remounting steals the native caret');
  assert.equal(textareas[0].includes(binding), true);
  assert.match(template, /class="move-handle"[^>]*catchtouchstart="start" catchtouchmove="move" catchtouchend="end" catchtouchcancel="end"/);
  assert.match(template, /class="resize-handle"[^>]*catchtouchstart="start" catchtouchmove="move" catchtouchend="end" catchtouchcancel="end"/);
  assert.match(template, /class="delete-handle"[^>]*catchtap="remove"/);
});

test('the paragraph input keeps its natural height (no min-height:100%) and no script re-focuses it', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync('miniprogram/components/article-editor/article-editor.wxss', 'utf8');
  const ts = readFileSync('miniprogram/components/article-editor/article-editor.ts', 'utf8');
  assert.ok(!css.includes('min-height:100%'), 'a textarea taller than its text makes iOS scroll its bottom into view on every keystroke');
  assert.ok(!ts.includes('requestFocus'), 'tapping a paragraph must not toggle focus from script');
  const { context } = await caretEditor();
  context.data.current = articleChapter({ id: 'chapter-tap-focus', title: '', memoryIds: [], content: [{ text: '甲' }] });
  context.render();
  const [a] = context.data.pages[0].modules;
  context.select({ currentTarget: { dataset: { id: a.id, block: a.blockId } } });
  assert.equal(context.data.focusRequest, '');
  assert.equal(context.data.selectionCursor, -1);
});

test('typing and the delayed save acknowledgement never rewrite a flowing textarea',async()=>{
  const {context,chapter,definition,events,queries}=await caretEditor();
  const {prepareArticleForSave}=await import('../miniprogram/services/articleModules');
  const block=chapter.content[0].blockId;
  const id=context.data.pages[0].modules[0].id;
  context.beginEditing({currentTarget:{dataset:{block,id}}});
  const patches:any[]=[];
  context.setData=(patch:any,done?:()=>void)=>{patches.push(patch);Object.assign(context.data,patch);done?.();};
  const value='首'+chapter.content[0].text+'段'.repeat(400);
  context.change({currentTarget:{dataset:{block,id}},detail:{value,cursor:1}});
  context.textLineChange({currentTarget:{dataset:{id,measure:''}},detail:{height:900}});
  const saved=prepareArticleForSave(context.data.current,chapter);
  definition.observers['chapter, paths, width, audioAtTop'].call(context,saved,{},360);
  assert.equal(context.data.current.content[0].text,value);
  assert.equal(events.find(e=>e.name==='change').detail.typingBlock,block);
  assert.deepEqual(patches,[]);
  assert.equal(queries.length,0);
  assert.equal(events.filter(e=>e.name==='selectmodule').length,1);
});

test('revealFocusedBlock measures the active textarea for keyboard occlusion and drops stale callbacks', async () => {
  const { context, chapter, queries, events } = await caretEditor();
  const block = chapter.content[0].blockId;
  context.data.editingBlock = block;
  assert.equal(context.revealFocusedBlock(), true);
  assert.equal(queries.length, 1);
  queries[0].callback([{ top: 610, height: 48 }]);
  const emitted = events.filter(item => item.name === 'keyboardreveal');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].detail.top, 610);
  assert.equal(emitted[0].detail.bottom, 658);
  assert.equal(emitted[0].detail.height, 48);

  // Dismissing the keyboard invalidates the pending measurement.
  assert.equal(context.revealFocusedBlock(), true);
  context.dismissKeyboard();
  queries[1].callback([{ top: 610, height: 48 }]);
  assert.equal(events.filter(item => item.name === 'keyboardreveal').length, 1);

  // Multi-select never asks to reveal a focused textarea.
  context.data.editingBlock = block;
  context.data.multiSelect = true;
  assert.equal(context.revealFocusedBlock(), false);
});

test('long-pressing a selected text or image block reorders vertically without keyboard interference', async () => {
  const { context, events } = await caretEditor();
  const { addArticlePhoto } = await import('../miniprogram/services/articleModules');
  const base = articleChapter({ id: 'chapter-reorder-ui', title: '', memoryIds: [], content: [{ text: '甲' }, { text: '乙' }] });
  context.data.current = addArticlePhoto(base, 'photo-mid');
  context.properties.keyboardHeight = 0;
  context.render();
  const [a, b, img] = context.data.pages[0].modules;
  const previous = (globalThis as any).wx;
  (globalThis as any).wx = { hideKeyboard() {}, vibrateShort() {} };
  try {
    // When keyboard is open, longpress on the selected block must not enter reorder.
    context.data.selected = a.id;
    context.data.focused = a.blockId;
    context.properties.keyboardHeight = 300;
    context.startReorder({ currentTarget: { dataset: { id: a.id, block: a.blockId } }, touches: [{ clientY: 100 }] });
    assert.equal(context.data.reorder, null);

    // Keyboard closed, selected text block drags down past the image.
    context.properties.keyboardHeight = 0;
    context.data.focused = '';
    const reorderQueries: Array<(results: any[]) => void> = [];
    context.createSelectorQuery = () => ({
      select() { return this; }, boundingClientRect() { return this; },
      exec(cb: any) { reorderQueries.push(cb); },
    });
    context.beginMerge({ currentTarget: { dataset: { id: a.id, block: a.blockId } }, touches: [{ clientY: 100 }] });
    assert.equal(context.data.reorderId, a.id);
    assert.equal(events.slice(-1)[0].name, 'reorderstate');
    assert.equal(events.slice(-1)[0].detail.active, true);
    reorderQueries[0]([{ top: 60, height: 80 }, { top: 160, height: 80 }, { top: 260, height: 120 }]);
    context.moveReorder({ touches: [{ clientY: 340 }] });
    assert.equal(context.data.reorderDropId, img.id);
    assert.equal(context.data.reorderDropEdge, 'after');
    context.endReorder();
    assert.equal(context.data.reorderId, '');
    assert.equal(context.data.selected, a.id);
    assert.deepEqual(context.data.current.content.map((item: any) => item.text || item.photoId), ['乙', 'photo-mid', '甲']);
    assert.equal(context.data.current.content[2].blockId, a.blockId, 'original blockId is preserved after reordering');
    assert.equal(events.filter(item => item.name === 'change').length, 1);

    // Cancelling an image reorder leaves order untouched.
    const movedImg = context.data.pages[0].modules.find((m: any) => m.kind === 'image');
    context.data.selected = movedImg.id;
    context.beginMerge({ currentTarget: { dataset: { id: movedImg.id, block: '' } }, touches: [{ clientY: 200 }] });
    assert.equal(context.data.reorderId, movedImg.id);
    context.cancelReorder();
    assert.equal(context.data.reorderId, '');
    assert.equal(events.filter(item => item.name === 'change').length, 1);

    // Long-pressing an unselected text block still enters multi-select with the current block.
    context.data.selected = a.id;
    context.beginMerge({ currentTarget: { dataset: { id: b.id, block: b.blockId } }, touches: [{ clientY: 100 }] });
    assert.equal(context.data.multiSelect, true);
    assert.deepEqual(context.data.mergeIds, [a.blockId, b.blockId]);
  } finally { (globalThis as any).wx = previous; }
});

test('mergeSelected keeps the merged block selected and removeSelected deletes after confirmation', async () => {
  const { context, events } = await caretEditor();
  context.data.current = articleChapter({ id: 'chapter-merge-select', title: '', memoryIds: [], content: [{ text: '甲' }, { text: '乙' }, { text: '丙' }] });
  context.render();
  const [a, b, c] = context.data.pages[0].modules;
  const previous = (globalThis as any).wx;
  let modalTitle = '';
  let confirm = false;
  (globalThis as any).wx = {
    hideKeyboard() {},
    showModal({ title, success }: any) { modalTitle = title; success({ confirm }); },
  };
  try {
    context.startMultiSelect(a.blockId, b.blockId);
    const result = context.mergeSelected();
    assert.equal(result.ok, true);
    assert.equal(context.data.multiSelect, false);
    assert.equal(context.data.selected, a.id, 'merged block remains selected for follow-up actions');
    assert.deepEqual(context.data.current.content.map((item: any) => item.text), ['甲\n乙', '丙']);

    context.startMultiSelect(a.blockId, c.blockId);
    confirm = false;
    assert.equal(await context.removeSelected(), false);
    assert.equal(modalTitle, '删除选中的 2 块？');
    assert.equal(context.data.current.content.length, 2);
    confirm = true;
    assert.equal(await context.removeSelected(), true);
    assert.deepEqual(context.data.current.content.map((item: any) => item.text), ['']);
    assert.ok(events.filter(item => item.name === 'change').length >= 2);
  } finally { (globalThis as any).wx = previous; }
});
