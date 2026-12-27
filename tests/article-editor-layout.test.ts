import test from 'node:test';
import assert from 'node:assert/strict';
import { articleChapter, changeArticleText, moveArticleModule } from '../miniprogram/services/articleModules';
import { articleEditorPages } from '../miniprogram/services/articleEditorLayout';

test('long manually narrowed text grows beyond the print page without clipping following content', () => {
  let chapter = articleChapter({ id: 'resize', title: '', memoryIds: [], content: [{text: '原文'}, {text: '后面的文字'}] });
  const module = chapter.layout.pages[0].modules[0];
  chapter = moveArticleModule(chapter, module.id, -500, 0, true);
  const text = '粘贴后的文字不能被裁掉。'.repeat(100);
  chapter = changeArticleText(chapter, chapter.content[0].blockId, text).chapter;
  const stored = JSON.stringify(chapter);
  const page = articleEditorPages(chapter, .32, {})[0];
  const first = page.modules[0], second = page.modules[1];
  assert.ok(first.height > 1200 * .32);
  assert.ok(second.top > first.top + first.height);
  assert.ok(page.height > second.top + second.height);
  assert.equal(first.text, text);
  assert.equal(first.width, 304 * .32);
  assert.equal(JSON.stringify(chapter), stored, 'responsive geometry does not invalidate the persisted print canvas');
  const reopened = articleEditorPages(articleChapter(JSON.parse(stored)), .32, {})[0];
  assert.equal(reopened.modules[0].height, first.height);
});

test('native wrap measurements size modules, shrink after deletion and expire when text or width changes', () => {
  const chapter = articleChapter({ id: 'native', title: '', memoryIds: [], content: [{text: 'A long English paragraph '.repeat(30)}] });
  chapter.layout.pages[0].modules.push({id:'art',kind:'image',assetId:'art',positioned:true,
    rect:{x:48,y:1050,width:100,height:100},crop:{x:0,y:0,width:1,height:1}});
  const first = articleEditorPages(chapter, .35, {})[0].modules[0];
  const measured = { [first.id]: {key: first.measurementKey, height: 350} };
  assert.equal(articleEditorPages(chapter, .35, {}, measured)[0].modules[0].height, 358);
  const smaller = changeArticleText(chapter, chapter.content[0].blockId, '短句').chapter;
  assert.ok(articleEditorPages(smaller, .35, {}, measured)[0].modules[0].height < 100);
  const narrower = articleEditorPages(chapter, .2, {}, measured)[0].modules[0];
  assert.notEqual(narrower.measurementKey, first.measurementKey);
  assert.notEqual(narrower.height, 358);
  assert.match(narrower.fontStyle, /font-size:12px/);
});


test('short text does not leave its old print-height as a blank gap before the image',()=>{
 const chapter=articleChapter({id:'gap',title:'',memoryIds:[],content:[{text:'短句'},{photoId:'photo-next'}]});
 const [text,image]=chapter.layout.pages[0].modules;
 text.rect.height=800;image.rect.y=text.rect.y+824;
 const page=articleEditorPages(chapter,.4,{})[0];
 const [a,b]=page.modules;
 assert.ok(b.top-a.top-a.height<=24*.4+1,'following image stays beside the actual text height');
});

test('a page break or a blank print sheet has no effect on editing styles or spacing', () => {
  const chapter = articleChapter({id:'continuous',title:'',memoryIds:[],content:[{text:'一'},{text:'二'},{text:'三'}]});
  const before = articleEditorPages(chapter,.4,{})[0];
  const moved = chapter.layout.pages[0].modules.splice(1);
  chapter.layout.pages.push({label:'2',modules:[]},{label:'3',modules:moved});
  const after = articleEditorPages(chapter,.4,{})[0];
  assert.equal(after.flow,true);
  assert.deepEqual(after.modules.map(m=>[m.id,m.top,m.style]),before.modules.map(m=>[m.id,m.top,m.style]));
  assert.ok(after.modules.every(m=>!m.style.includes('height:')));
});
