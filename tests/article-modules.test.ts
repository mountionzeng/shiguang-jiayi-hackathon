import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareArticleForSave,articleChapter,appendArticleText,changeArticleText,moveArticleModule,removeArticleModule,removeArticleBlocks,reorderArticleModule,addArticlePhoto,insertArticlePhotoAfter,mergeArticleTextModules,insertArticleTextAfter} from '../miniprogram/services/articleModules';
import { articleEditorPages } from '../miniprogram/services/articleEditorLayout';
import {groupAccountActivity} from '../miniprogram/services/accountActivity';
const base=()=>articleChapter({id:'chapter-test',title:'纸船',memoryIds:[],content:[{text:'第一句'}]});
test('multiline updates without a Return cursor preserve existing line breaks',()=>{
 const before=base(),id=before.content[0].blockId;
 const value='first\nsecond\nsecond\n';
 const {chapter,focused}=changeArticleText(before,id,value);
 assert.equal(chapter.content.length,1);assert.equal(chapter.content[0].text,value);
 assert.equal(chapter.content[0].blockId,id);assert.equal(focused,id);
 assert.equal(before.content[0].text,'第一句');
 assert.equal(articleChapter(chapter).content[0].text,value,'reopening preserves trailing newlines');
});
test('typing leaves all sheets unchanged until the package is saved',()=>{
 const before=articleChapter({id:'chapter-many',title:'',memoryIds:[],content:[{text:'a'},{text:'b'},{text:'c'}]});
 const id=before.content[1].blockId;
 const positions=articleEditorPages(before,.4,{}).map(p=>({id:p.id,modules:p.modules.map(m=>m.id)}));
 const {chapter}=changeArticleText(before,id,'middle\n'+'long text '.repeat(300));
 assert.deepEqual(articleEditorPages(chapter,.4,{}).map(p=>({id:p.id,modules:p.modules.map(m=>m.id)})),positions);
 assert.deepEqual(chapter.layout,before.layout);
 const stored=prepareArticleForSave(chapter,before);
 assert.ok(stored.layout.pages.length>before.layout.pages.length);
 assert.deepEqual(stored.content,chapter.content);
 assert.deepEqual(chapter.layout,before.layout);
 assert.equal(chapter.content[2].text,'c');assert.equal(chapter.content.length,3);
});
test('move and resize preserve content and clamp geometry to the page',()=>{
 const before=base(),id=before.layout.pages[0].modules[0].id;
 const moved=moveArticleModule(before,id,10000,-10000);assert.equal(moved.layout.pages[0].modules[0].rect.x,96);assert.equal(moved.layout.pages[0].modules[0].rect.y,0);
 const resized=moveArticleModule(moved,id,-10000,10000,true);assert.equal(resized.layout.pages[0].modules[0].rect.width,100);assert.equal(resized.layout.pages[0].modules[0].rect.height,1200);
 assert.deepEqual(resized.content,before.content);
});
test('photo can be added, resized and removed without changing old versions',()=>{
 const before=base(),next=addArticlePhoto(before,'photo-example');
 const image=next.layout.pages[0].modules.find(m=>m.kind==='image')!;
 assert.equal(next.content.length,2);assert.equal(before.content.length,1);
 const removed=removeArticleModule(next,image.id);assert.equal(removed.content.length,1);assert.equal(next.content.length,2);
});
test('people with the same name remain separate accounts',()=>{
 const event={id:'1',accountKey:'one',name:'小满',verified:true,at:'',kind:'发来文章',title:'故事',text:'',imageCount:0,changes:[],comparisonAvailable:true,storyId:'',revisionId:''};
 assert.equal(groupAccountActivity([event,{...event,id:'2',accountKey:'two'}]).length,2);
});

test('removing the last text leaves an editable blank beside remaining photos',()=>{
 const chapter=addArticlePhoto(base(),'photo-keep');
 const removed=removeArticleModule(chapter,chapter.layout.pages[0].modules[0].id);
 assert.ok(removed.content.some(b=>b.photoId==='photo-keep'));
 assert.ok(removed.content.some(b=>b.text===''));
 assert.ok(removed.layout.pages.some(p=>p.modules.some(m=>m.kind==='text')));
});

test('generated image keeps AI attribution in the chapter package',()=>{
 const next=addArticlePhoto(base(),'photo-ai-example',true);
 assert.equal(Object.values(next.packageAssets!)[0].aiGenerated,true);
 assert.equal(base().content.length,1);
});

test('saving grows ordinary print space without mutating the previous version',()=>{
 const before=base();
 const after=changeArticleText(before,before.content[0].blockId,'纸船与灯塔'.repeat(35)).chapter;
 assert.ok(prepareArticleForSave(after,before).layout.pages[0].modules[0].rect.height>before.layout.pages[0].modules[0].rect.height);
 assert.equal(before.content[0].text,'第一句');
});
test('typing preserves manually arranged image and text geometry',()=>{
 const initial=addArticlePhoto(base(),'photo-layout');
 const positioned=moveArticleModule(initial,initial.layout.pages[0].modules[1].id,20,20);
 const after=changeArticleText(positioned,positioned.content[0].blockId,'很长的文字'.repeat(40)).chapter;
 assert.deepEqual(after.layout,positioned.layout);
});

 test('AI text appends without replacing original blocks or imported layout',()=>{
 const before=base();before.layout.pages[0].modules[0].rect.x=64;
 const after=appendArticleText(before,'新的故事'.repeat(30));
 assert.deepEqual(after.content[0],before.content[0]);
 assert.deepEqual(after.layout.pages[0].modules[0],before.layout.pages[0].modules[0]);
 const modules=after.layout.pages.flatMap(p=>p.modules);
 assert.ok(modules[modules.length-1].rect.height>110);
 assert.equal(before.content.length,1);
 });

for (const at of [0, 2, 4]) test(`Return at ${at} splits in place and survives reopening`,()=>{
 const before=articleChapter({id:'chapter-split',title:'',memoryIds:[],content:[{text:'前段后段'},{photoId:'photo-next'},{text:'末尾'}]});
 const id=before.content[0].blockId, original=before.content[0].text!;
 const value=original.slice(0,at)+'\n'+original.slice(at);
 const result=changeArticleText(before,id,value,at+1), after=result.chapter;
 assert.deepEqual(after.content.map(b=>b.text ?? b.photoId),[original.slice(0,at),original.slice(at),'photo-next','末尾']);
 assert.equal(after.content[0].blockId,id);assert.equal(result.focused,after.content[1].blockId);
 assert.equal(after.content[1].parentBlockId,id);
 assert.deepEqual(articleChapter(after).content,after.content);
 assert.deepEqual(articleEditorPages(after,.4,{}).flatMap(p=>p.modules).filter(m=>m.blockId).map(m=>m.blockId),[id,result.focused,after.content[3].blockId]);
 const again=changeArticleText(after,result.focused,'\n'+original.slice(at),1);
 assert.equal(again.chapter.content[2].parentBlockId,id);
 assert.equal(again.chapter.content[2].text,original.slice(at));
 assert.equal(before.content.length,3);
});
test('Return replaces a selection but multiline paste does not split modules',()=>{
 const before=articleChapter({id:'chapter-select',title:'',memoryIds:[],content:[{text:'abcdef'}]}),id=before.content[0].blockId;
 assert.deepEqual(changeArticleText(before,id,'ab\nef',3).chapter.content.map(b=>b.text),['ab','ef']);
 assert.equal(changeArticleText(before,id,'abX\nYcdef',5).split,false);
});

test('splitting near the bottom of positioned print layout stays inside the canvas',()=>{
 const before=base(),id=before.content[0].blockId;
 const module=before.layout.pages[0].modules[0];module.positioned=true;module.rect.y=1050;
 const after=changeArticleText(before,id,'第\n一句',2).chapter;
 assert.equal(after.layout.pages.length,2);
 for(const page of after.layout.pages)for(const m of page.modules)assert.ok(m.rect.y+m.rect.height<=1200);
 assert.equal(after.content[1].text,'一句');
});


test('Return preserves visual image order even when storage order differs',()=>{
 const before=articleChapter({id:'chapter-order',title:'',memoryIds:[],content:[{text:'前后'},{photoId:'photo-middle'},{text:'结尾'}]});
 const [first,image,last]=before.layout.pages[0].modules;
 before.layout.pages[0].modules=[first,last,image];
 const after=changeArticleText(before,before.content[0].blockId,'前\n后',2).chapter;
 const modules=after.layout.pages.flatMap(p=>p.modules);
 assert.deepEqual(modules.map(m=>m.kind==='image'?'image':('blockId' in m.bind ? m.bind.blockId : 'title')),[before.content[0].blockId,after.content[1].blockId,'image',before.content[2].blockId]);
 assert.equal(before.layout.pages[0].modules[2].id,image.id);
});

test('generated picture inserts below its source in the latest draft without moving surrounding images to the end',()=>{
 const before=articleChapter({id:'chapter-generated',title:'',memoryIds:[],content:[{text:'source'},{photoId:'photo-existing'},{text:'last'}]});
 const edited=changeArticleText(before,before.content[0].blockId,'source edited').chapter;
 const next=insertArticlePhotoAfter(edited,before.content[0].blockId,'photo-generated');
 assert.deepEqual(next.content.map(b=>b.text || b.photoId),['source edited','photo-generated','photo-existing','last']);
 assert.deepEqual(next.layout.pages.flatMap(p=>p.modules).map(m=>m.kind),['text','image','image','text']);
 assert.equal(insertArticlePhotoAfter(next,before.content[0].blockId,'photo-generated'),next);
 assert.throws(()=>insertArticlePhotoAfter(before,'missing','photo-new'),/已删除/);
 assert.equal(before.content.length,3);
});

test('audio modules retain order, do not change original text, and survive reopening',async()=>{
 const {insertArticleAudioAfter}=await import('../miniprogram/services/articleModules');
 const before=articleChapter({id:'chapter-audio',title:'',memoryIds:[],content:[{text:'first'},{photoId:'photo-next'},{text:'last'}]});
 const source=before.content[0].blockId;
 const next=insertArticleAudioAfter(before,source,'family_owner_audio-test123','music');
 assert.deepEqual(next.content,before.content);
 const reopened=articleChapter(JSON.parse(JSON.stringify(next)));
 assert.deepEqual(reopened.audioModules,next.audioModules);
 const page=articleEditorPages(reopened,.4,{})[0];
 const first=page.modules.find(m=>m.blockId===source)!;
 const audio=page.modules.find(m=>m.kind==='audio')!;
 const image=page.modules.find(m=>m.kind==='image')!;
 assert.ok(audio.top>=first.top+first.height);assert.ok(image.top>=audio.top+audio.height);
 const removed=removeArticleModule(reopened,audio.id);
 assert.equal(removed.audioModules?.length,0);assert.deepEqual(removed.content,before.content);
 assert.equal(insertArticleAudioAfter(next,source,'family_owner_audio-test123','music'),next);
});


test('merge follows reading order, retains paragraphs, images, audio and source ancestry',()=>{
 const before=articleChapter({id:'chapter-merge',title:'合并',memoryIds:['memory-a','memory-b'],content:[
  {text:'前段\n',sourceIds:['source-a']},{photoId:'photo-between'},{text:'后段',sourceIds:['source-b']},{text:'末尾'}]});
 before.content[0].text='前段\n';
 const [a,photo,b,last]=before.content;
 before.audioModules=[{id:'audio-one',afterBlockId:b.blockId,operationId:'operation-one',kind:'narration'}];
 const snapshot=structuredClone(before);
 const merged=mergeArticleTextModules(before,[b.blockId,a.blockId]);
 assert.deepEqual(merged.content.map(b=>b.text??b.photoId),['前段\n\n后段','photo-between','末尾']);
 assert.equal(merged.content[0].blockId,a.blockId);
 assert.deepEqual(merged.content[0].sourceIds,['source-a','source-b']);
 assert.deepEqual(merged.content[0].mergeSourceBlockIds,[a.blockId,b.blockId]);
 assert.deepEqual(merged.memoryIds,before.memoryIds);
 assert.deepEqual(merged.packageAssets,before.packageAssets);
 assert.deepEqual(merged.audioModules,[{...before.audioModules[0],afterBlockId:a.blockId}]);
 assert.deepEqual(articleChapter(merged).content,merged.content);
 assert.deepEqual(merged.layout.pages.flatMap(p=>p.modules).map(m=>m.kind==='text'&&'blockId'in m.bind?m.bind.blockId:m.kind),[a.blockId,'image',last.blockId]);
 assert.deepEqual(before,snapshot);
});
test('merge retains unsaved split and repeated merge ancestry, then Return still splits normally',()=>{
 const before=articleChapter({id:'chapter-merge',title:'',memoryIds:[],content:[{text:'甲乙'},{text:'丙'}]});
 const a=before.content[0].blockId,c=before.content[1].blockId;
 const split=changeArticleText(before,a,'甲\n乙',2).chapter,b=split.content[1].blockId;
 const once=mergeArticleTextModules(split,[b,c]);
 const twice=mergeArticleTextModules(once,[a,b]);
 assert.equal(twice.content[0].text,'甲\n乙\n丙');
 assert.ok(twice.content[0].mergeSourceBlockIds?.includes(a));
 assert.ok(twice.content[0].mergeSourceBlockIds?.includes(c));
 const again=changeArticleText(twice,a,'甲\n\n乙\n丙',2);
 assert.deepEqual(again.chapter.content.map(b=>b.text),['甲','\n乙\n丙']);
});
test('invalid or oversized merges leave the original untouched',()=>{
 const before=articleChapter({id:'chapter-merge',title:'',memoryIds:[],content:[{text:'甲'.repeat(15000)},{text:'乙'.repeat(6000)}]});
 const [a,b]=before.content.map(b=>b.blockId),snapshot=structuredClone(before);
 for(const ids of [[a],[a,a],[a,'missing'],[a,b]])assert.throws(()=>mergeArticleTextModules(before,ids));
 assert.deepEqual(before,snapshot);
});

test('a chapter is not capped at nine pages: appending and inserting keep going past page nine',()=>{
 let chapter=base();
 const long='很长的一段话。'.repeat(120);
 for(let i=0;i<14;i++)chapter=appendArticleText(chapter,long);
 assert.ok(chapter.layout.pages.length>9,'append never throws at the ninth page');
 const firstId=chapter.content[0].blockId;
 const inserted=insertArticleTextAfter(chapter,firstId,'新插入的一段');
 assert.ok(inserted.layout.pages.length>=chapter.layout.pages.length,'inserting into a full chapter pushes content to later pages');
 assert.equal(inserted.content[1].text,'新插入的一段');
 assert.equal(inserted.content[0].text,'第一句','original text is untouched');
});

test('reorderArticleModule moves text and image blocks while preserving blockId, provenance and audio anchors',()=>{
 const baseChapter=articleChapter({id:'chapter-reorder',title:'顺序',memoryIds:['m1'],content:[
  {text:'第一段',sourceIds:['s1']},{photoId:'photo-mid'},{text:'第三段',sourceIds:['s2']}]});
 const [first,img,third]=baseChapter.content;
 baseChapter.audioModules=[{id:'audio-1',afterBlockId:first.blockId,operationId:'op-1',kind:'music'}];
 const snapshot=structuredClone(baseChapter);
 const modules=baseChapter.layout.pages.flatMap(p=>p.modules);
 const afterText=reorderArticleModule(baseChapter,modules[2].id,0);
 assert.deepEqual(afterText.content.map(b=>b.blockId),[third.blockId,first.blockId,img.blockId]);
 assert.deepEqual(afterText.content[0].sourceIds,['s2']);
 assert.deepEqual(afterText.content[1].sourceIds,['s1']);
 assert.deepEqual(afterText.audioModules,baseChapter.audioModules,'audio stays anchored to its original blockId');
 assert.deepEqual(afterText.layout.pages.flatMap(p=>p.modules).map(m=>m.id),[modules[2].id,modules[0].id,modules[1].id]);
 const afterImg=reorderArticleModule(afterText,modules[1].id,0);
 assert.deepEqual(afterImg.content.map(b=>b.photoId||b.text),['photo-mid','第三段','第一段']);
 assert.equal(reorderArticleModule(baseChapter,modules[0].id,0),baseChapter);
 assert.equal(reorderArticleModule(baseChapter,'missing',1),baseChapter);
 assert.deepEqual(baseChapter,snapshot);
});

test('reorderArticleModule moves audio modules inline in flow layout with valid anchors',()=>{
 const baseChapter=articleChapter({id:'chapter-audio-reorder',title:'声音顺序',memoryIds:[],content:[
  {text:'第一段'},{photoId:'photo-mid'},{text:'第三段'}]});
 const [first,img,third]=baseChapter.content;
 baseChapter.audioModules=[
  {id:'audio-a',afterBlockId:first.blockId,operationId:'op-a',kind:'music'},
  {id:'audio-b',afterBlockId:first.blockId,operationId:'op-b',kind:'narration'},
 ];
 const flowPage=articleEditorPages(baseChapter,0.4,{})[0];
 assert.equal(flowPage.flow,true,'audio chapters stay in continuous flow layout');
 assert.deepEqual(flowPage.modules.map(m=>m.kind),['text','audio','audio','image','text']);
 for(let i=1;i<flowPage.modules.length;i++){
  assert.ok(flowPage.modules[i].top>=flowPage.modules[i-1].top+flowPage.modules[i-1].height,'monotonic non-overlapping tops');
 }
 // Move audio-a to the end (after third paragraph)
 const movedDown=reorderArticleModule(baseChapter,'audio-a',4);
 assert.equal(movedDown.audioModules?.find(m=>m.id==='audio-a')?.afterBlockId,third.blockId);
 assert.equal(movedDown.audioModules?.find(m=>m.id==='audio-b')?.afterBlockId,first.blockId);
 assert.deepEqual(movedDown.audioModules?.map(m=>m.id),['audio-b','audio-a']);
 // Move audio-a to index 0 (anchors to first content block so server validation always passes)
 const movedTop=reorderArticleModule(movedDown,'audio-a',0);
 assert.equal(movedTop.audioModules?.find(m=>m.id==='audio-a')?.afterBlockId,first.blockId);
 assert.match(movedTop.audioModules![0].afterBlockId,/^block-[a-f0-9]{64}$/);
 // Sibling image block remains a valid anchor
 const movedAfterImg=reorderArticleModule(baseChapter,'audio-b',3);
 assert.equal(movedAfterImg.audioModules?.find(m=>m.id==='audio-b')?.afterBlockId,img.blockId);
});

test('removeArticleBlocks removes multiple text blocks and keeps an editable blank if none remain',()=>{
 const chapter=addArticlePhoto(articleChapter({id:'chapter-batch-del',title:'',memoryIds:[],content:[{text:'甲'},{text:'乙'}]}),'photo-keep');
 const [a,b]=chapter.content.map(block=>block.blockId);
 const snapshot=structuredClone(chapter);
 const removedAllText=removeArticleBlocks(chapter,[a,b]);
 assert.ok(removedAllText.content.some(block=>block.photoId==='photo-keep'));
 assert.ok(removedAllText.content.some(block=>block.text===''));
 assert.equal(removedAllText.content.filter(block=>typeof block.text==='string').length,1);
 const removedOne=removeArticleBlocks(chapter,[a]);
 assert.deepEqual(removedOne.content.map(block=>block.text||block.photoId),['乙','photo-keep']);
 assert.deepEqual(chapter,snapshot);
});

test('removing or merging a parent block reparents child blocks so server never rejects with 新增段落的来源不存在',()=>{
 const baseCh=articleChapter({id:'chapter-reparent',title:'',memoryIds:[],content:[{text:'原段甲'},{text:'原段乙'}]});
 const rootId=baseCh.content[0].blockId;
 // Split from unsaved appended block N1 -> N2 (parentBlockId: N1), then delete N1.
 const withN1=appendArticleText(baseCh,'临时父段');
 const n1Id=withN1.content[2].blockId;
 const splitN=changeArticleText(withN1,n1Id,'临时父段\n',5).chapter;
 const n2Id=splitN.content[3].blockId;
 assert.equal(splitN.content[3].parentBlockId,n1Id);

 const afterRemoveSingle=removeArticleModule(splitN,splitN.layout.pages.flatMap(p=>p.modules).find(m=>m.kind==='text'&&'blockId' in m.bind&&m.bind.blockId===n1Id)!.id);
 assert.equal(afterRemoveSingle.content.find(b=>b.blockId===n2Id)?.parentBlockId,undefined);

 const afterRemoveBatch=removeArticleBlocks(splitN,[n1Id]);
 assert.equal(afterRemoveBatch.content.find(b=>b.blockId===n2Id)?.parentBlockId,undefined);

 // Merge N1 into rootId -> N2 reparents to surviving rootId.
 const afterMerge=mergeArticleTextModules(splitN,[rootId,n1Id]);
 assert.equal(afterMerge.content.find(b=>b.blockId===n2Id)?.parentBlockId,rootId);

 // Split from saved rootId -> C1 (parent: rootId) -> delete C1 keeps child anchored to rootId.
 const split1=changeArticleText(baseCh,rootId,'原段甲\n子段一',4).chapter;
 const c1Id=split1.content[1].blockId;
 const c1Child={...split1,content:split1.content.map((b,i)=>i===1?{...b,blockId:'block-'+'9'.repeat(64),parentBlockId:c1Id}:b)};
 const childId=c1Child.content[1].blockId;
 c1Child.content.splice(1,0,{blockId:c1Id,parentBlockId:rootId,text:'中间层'});
 const removedMiddle=removeArticleBlocks(c1Child,[c1Id]);
 assert.equal(removedMiddle.content.find(b=>b.blockId===childId)?.parentBlockId,rootId);
});
