import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { invalidatePendingReturns, loadPendingReturns } from '../miniprogram/services/storyReturnsInbox';
type Def=Record<string,any>;
let definition:Def;
const person={id:'person-a',name:'岚',relation:'朋友',isOwner:false};
const invitation=(myPrefs:any)=>({invitationId:'i',memberId:'person-a',status:'approved',chapterIds:['chapter-one'],myPrefs,
  member:{active:true,chapterIds:['chapter-one'],permissions:{read:true,copy:false,edit:false}}});
const model=(myPrefs:any={push:'ask',receive:true})=>({bookPeople:true,familyId:'family_owner',copyAvailable:true,
  story:{id:'story-a',title:'测试书'},people:[person],availablePeople:[],chapters:[{id:'chapter-one',title:'第一章'}],invitations:[invitation(myPrefs)]});
async function setup(respond:(data:Def)=>any=()=>({ok:true,prefs:{push:'auto',receive:true}})) {
  const calls:Def[]=[];
  (globalThis as any).wx={hideShareMenu:()=>{},cloud:{callFunction:async({data}:Def)=>{calls.push(data);return {result:await respond(data)};}}};
  if(!definition){(globalThis as any).Component=(d:Def)=>definition=d;await import('../miniprogram/components/book-people/book-people');}
  const p:Def={...definition.methods,data:structuredClone(definition.data)};p.setData=(v:Def)=>Object.assign(p.data,v);p.onLoad({storyId:'story-a'});
  return {p,calls};
}
const row={currentTarget:{dataset:{key:'person:person-a'}}};

test('人物采用仅提交当前回传记录，不重写章节和时间线',async()=>{
  const book=model();
  Object.assign(book.invitations[0],{returnedFilm:'chosen'});
  const {p,calls}=await setup(input=>input.action==='inviteManage'?book:input.op==='preview'?{url:'https://test.invalid/film'}:{ok:true});
  const storyId='story-web-1-'+'a'.repeat(32);
  p.onLoad({storyId});
  await p.refresh();p.openPerson(row);
  const act=(key:string)=>p.reviewFilm({currentTarget:{dataset:{key}}});
  await act('preview');await Promise.all([act('adopt'),act('adopt')]);
  assert.deepEqual(calls.slice(2),[{action:'filmReturn',op:'adopt',familyId:'family_owner',storyId,invitationId:'i',offerId:'chosen'}]);
  assert.equal(p.data.offerId,'');
  assert.match(p.data.notice,/已加入本作品的视频素材/);
});

test('人物只预览当前收到的成片，未预览不提交，略过后清掉提示',async()=>{
  const book=model();
  Object.assign(book.invitations[0],{returnedFilm:'offer'});
  const {p,calls}=await setup(input=>input.action==='inviteManage'?book:input.op==='preview'?{url:'https://test.invalid/film'}:{ok:true});
  p.onLoad({storyId:'story-web-1-'+'a'.repeat(32)});
  await p.refresh();p.openPerson(row);
  const act=(key:string)=>p.reviewFilm({currentTarget:{dataset:{key}}});
  await act('adopt');
  assert.equal(calls.length,1);
  await act('preview');
  assert.equal(p.data.previewUrl,'https://test.invalid/film');
  await act('decline');
  assert.equal(p.data.offerId,'');
  assert.equal(p.data.previewUrl,'');
  assert.deepEqual(calls.slice(1).map(c=>[c.op,c.offerId]),[['preview','offer'],['decline','offer']]);
});

test('个人详情里两项偏好默认「推送关闭 / 接收开启」，服务端给什么就显示什么',async()=>{
  const {p,calls}=await setup(input=>input.action==='inviteManage'?model():{ok:true,prefs:{push:'auto',receive:true}});
  await p.refresh();p.openPerson(row);
  assert.equal(p.data.prefsReady,true);assert.equal(p.data.push,false);assert.equal(p.data.receive,true);
  assert.deepEqual(calls.map(c=>c.action),['inviteManage'],'打开详情不发额外请求');
});

test('推送开关选完即保存，只提交自己的偏好，绝不顺带提交章节授权',async()=>{
  const {p,calls}=await setup(input=>input.action==='inviteManage'?model():{ok:true,prefs:{push:'auto',receive:true}});
  await p.refresh();p.openPerson(row);
  await p.choosePush({detail:{value:true}});
  assert.equal(calls.length,2);assert.equal(calls[1].action,'inviteSetPrefs');
  assert.deepEqual(calls[1].prefs,{push:'auto'});
  assert.equal(calls[1].chapterIds,undefined);assert.equal(calls[1].permissions,undefined);
  assert.equal(p.data.push,true);assert.match(p.data.notice,/已开启/);
  await p.choosePush({detail:{value:false}});
  assert.deepEqual(calls[2].prefs,{push:'ask'});
  assert.equal(p.data.push,false);
  assert.equal(calls.filter(c=>c.action==='inviteSetAccess').length,0);
});

test('接收开关保存失败时回滚，不留下半开状态，也不重试章节授权',async()=>{
  const {p,calls}=await setup(input=>input.action==='inviteManage'?model():Promise.reject(new Error('网络断开')));
  await p.refresh();p.openPerson(row);
  await p.chooseReceive({detail:{value:false}});
  assert.equal(p.data.receive,true,'失败回滚到服务端原来的值');
  assert.match(p.data.notice,/已撤销刚才的选择/);
  assert.deepEqual(calls.map(c=>c.action),['inviteManage','inviteSetPrefs']);
});

test('没有偏好数据的旧关系不显示开关，pending 邀请也不显示',async()=>{
  const data:Def=model();delete data.invitations[0].myPrefs;data.invitations[0].status='pending';delete data.invitations[0].member;
  const {p}=await setup(()=>data);await p.refresh();p.openPerson(row);
  assert.equal(p.data.prefsReady,false);assert.equal(p.data.push,false);
  await p.choosePush({detail:{value:true}});assert.equal(p.data.push,false);
});

test('章节行与空态提示互斥，不再出现提示和勾选框同显',async()=>{
  const view=readFileSync('miniprogram/components/book-people/book-people.wxml','utf8');
  assert.match(view,/wx:for="\{\{emptyHint\}\}"/);
  assert.doesNotMatch(view,/wx:if="\{\{!chapters.length\}\}"/);
  assert.equal((view.match(/class="caption"/g)||[]).length>=1,true,'开关下方只留精简说明');
  const {p}=await setup(input=>input.action==='inviteManage'?model():{ok:true,prefs:{push:'auto',receive:true}});
  await p.refresh();p.openPerson(row);
  assert.equal(p.data.chapters.length,1);assert.deepEqual(p.data.emptyHint,[]);
  const empty:Def=model();empty.chapters=[];
  const q=await setup(()=>empty);await q.p.refresh();q.p.openPerson(row);
  assert.equal(q.p.data.chapters.length,0);
  assert.deepEqual(q.p.data.emptyHint,['先回到书里保存一个章节，再来邀请。']);
});

test('主人移除这位亲友仍走原来的撤销按钮，弹窗文案说明双方书稿不受影响',async()=>{
  const {p,calls}=await setup(input=>input.action==='inviteManage'?model():{ok:true,prefs:{push:'auto',receive:true}});
  let modal='';(globalThis as any).wx.showModal=(o:Def)=>{modal=o.title+o.content;o.success({confirm:true});};
  await p.refresh();p.openPerson(row);await p.revoke();
  assert.match(modal,/移除这位亲友/);assert.match(modal,/各自的故事与已保留的副本都不受影响/);
  assert.ok(calls.some(c=>c.action==='inviteRevoke'));
});

test('切换接收开关或移除亲友后，会立即清空待处理回信缓存',async(t)=>{
  t.after(()=>invalidatePendingReturns());
  invalidatePendingReturns();
  let returnCalls=0;
  const {p}=await setup(input=>{
    if(input.action==='copyReturns'){returnCalls+=1;return {returns:[]};}
    if(input.action==='inviteManage')return model();
    return {ok:true,prefs:{push:'ask',receive:false}};
  });
  await loadPendingReturns();
  await loadPendingReturns();
  assert.equal(returnCalls,1,'缓存期内不重复请求');
  await p.refresh();p.openPerson(row);
  await p.chooseReceive({detail:{value:false}});
  await loadPendingReturns();
  assert.equal(returnCalls,2,'切换接收开关后缓存失效');
  let confirmed=false;(globalThis as any).wx.showModal=(o:Def)=>{confirmed=true;o.success({confirm:true});};
  await p.revoke();
  assert.equal(confirmed,true);
  await loadPendingReturns();
  assert.equal(returnCalls,3,'移除亲友后缓存失效');
});

test('章节列表支持一键全选和取消全选，并与手动勾选同步',async()=>{
  const view=readFileSync('miniprogram/components/book-people/book-people.wxml','utf8');
  assert.match(view,/bindtap="toggleAllChapters"/);
  const data:Def=model();
  data.chapters=[{id:'chapter-one',title:'第一章'},{id:'chapter-two',title:'第二章'},{id:'chapter-three',title:'第三章'}];
  const {p}=await setup(()=>data);
  await p.refresh();p.openPerson(row);
  assert.equal(p.data.allChaptersChecked,false);
  p.toggleAllChapters();
  assert.equal(p.data.allChaptersChecked,true);
  assert.deepEqual(p.data.chapters.map((c:Def)=>c.checked),[true,true,true]);
  p.toggleAllChapters();
  assert.equal(p.data.allChaptersChecked,false);
  assert.deepEqual(p.data.chapters.map((c:Def)=>c.checked),[false,false,false]);
  p.chooseChapters({detail:{value:['chapter-one','chapter-two','chapter-three']}});
  assert.equal(p.data.allChaptersChecked,true,'手动勾满自动变为已全选');
  p.chooseChapters({detail:{value:['chapter-one','chapter-two']}});
  assert.equal(p.data.allChaptersChecked,false,'取消任一章自动变为未全选');
  // pending 态不可改勾选
  data.invitations[0].status='pending';delete data.invitations[0].member;
  await p.refresh();p.openPerson(row);
  const before=p.data.chapters.map((c:Def)=>c.checked);
  p.toggleAllChapters();
  assert.deepEqual(p.data.chapters.map((c:Def)=>c.checked),before);
});

test('免填称呼可直接生成邀请、手输同名自动关联、异常有弹窗提示且候选列表过滤非主笔自己',async()=>{
  const toasts:string[]=[];
  const data:Def={bookPeople:true,familyId:'family_owner',copyAvailable:true,story:{id:'story-a',title:'测试书'},
    people:[{id:'dup-self',name:'岱',relation:'自己',isOwner:false},{id:'owner',name:'岱',relation:'自己',isOwner:true}],
    availablePeople:[{id:'dup-self',name:'岱',relation:'自己',isOwner:false},{id:'owner',name:'岱',relation:'自己',isOwner:true},{id:'person-jane',name:'Jane',relation:'家人',isOwner:false,bound:true}],
    chapters:[{id:'chapter-one',title:'第一章'}],invitations:[]};
  const {p,calls}=await setup(input=>input.action==='inviteManage'?data:{invitationId:'inv-new',token:'secret',...(input.resolveUniqueByName?{memberId:'person-jane'}:{})});
  (globalThis as any).wx.showToast=(o:Def)=>{toasts.push(String(o.title));};
  await p.refresh();
  assert.deepEqual(p.data.people.map((r:Def)=>r.memberId),['owner'],'历史重复的非主笔「自己」被过滤');
  assert.equal(p.data.candidateRows,undefined,'主列表不再常驻其他亲友候选区');
  assert.deepEqual(p.data.candidates.map((r:Def)=>r.id),['person-jane']);

  // 未选章节直接点生成邀请：明确弹出提示
  p.addPerson();
  await p.saveAccess();
  assert.match(toasts[toasts.length-1],/请先勾选至少一个章节/);
  assert.equal(calls.filter(c=>c.action==='inviteCreate').length,0);

  // 不填称呼直接生成邀请：默认「亲友」占位，等待对方打开自动同步
  p.chooseChapters({detail:{value:['chapter-one']}});
  await p.saveAccess();
  const firstInvite=calls.filter(c=>c.action==='inviteCreate')[0];
  assert.equal(firstInvite.inviteeName,'亲友');
  assert.equal(p.data.shareReady,true);
  assert.match(toasts[toasts.length-1],/邀请已生成/);

  // 手输已有亲友同名：不再前端猜 targetMemberId，交由服务端按姓名唯一核对后返回权威 memberId
  p.addPerson();
  p.enterName({detail:{value:'Jane'}});
  p.chooseChapters({detail:{value:['chapter-one']}});
  await p.saveAccess();
  const secondInvite=calls.filter(c=>c.action==='inviteCreate')[1];
  assert.equal(secondInvite.targetMemberId,undefined);
  assert.equal(secondInvite.resolveUniqueByName,true);
  assert.equal(secondInvite.inviteeName,'Jane');
  assert.equal(p.data.memberId,'person-jane');
});

test('权限开关位于章节列表上方，且支持从好友头像直达对应详情',async()=>{
  const view=readFileSync('miniprogram/components/book-people/book-people.wxml','utf8');
  const chapterListIndex=view.indexOf('<checkbox-group');
  assert.ok(chapterListIndex>0);
  for(const handler of ['choosePush','chooseReceive','chooseCopy','bindtap="saveAccess"','bindtap="revoke"']){
    const idx=view.indexOf(handler);
    assert.ok(idx>=0 && idx<chapterListIndex,`${handler} should appear before the chapter list`);
  }
  const {p}=await setup(input=>input.action==='inviteManage'?model():{ok:true});
  p.properties={focusMemberId:'person-a'};
  await p.refresh();
  assert.equal(p.data.detail,true);
  assert.equal(p.data.memberId,'person-a');
  assert.equal(p.data.focusedOnce,true);
  p.back();
  await p.refresh();
  assert.equal(p.data.detail,false,'同一会话内手动返回后再次刷新不强行跳回');
});

test('作者和读者分组展示，新邀请默认设为作者，副本视角可调整开关和退出',async()=>{
  const data:Def={
    bookPeople:true,familyId:'family_owner',copyAvailable:true,
    story:{id:'story-a',title:'测试书'},
    people:[
      {id:'owner',name:'岱',relation:'自己',isOwner:true,avatarText:'岱'},
      {id:'person-a',name:'Jane',relation:'家人',isOwner:false,avatarText:'J',bound:true},
      {id:'person-r',name:'阿明',relation:'朋友',isOwner:false,avatarText:'明',bound:true},
      {id:'person-b',name:'老叔',relation:'家人',isOwner:false,avatarText:'老'},
    ],
    availablePeople:[],
    chapters:[{id:'chapter-one',title:'第一章'}],
    invitations:[{
      invitationId:'i-author',memberId:'person-a',status:'approved',chapterIds:['chapter-one'],
      permissions:{read:true,copy:true,edit:false},myPrefs:{push:'auto',receive:true},
      member:{active:true,chapterIds:['chapter-one'],permissions:{read:true,copy:true,edit:false}},
    },{
      invitationId:'i-reader',memberId:'person-r',status:'approved',chapterIds:['chapter-one'],
      permissions:{read:true,copy:false,edit:false},myPrefs:{push:'ask',receive:true},
      member:{active:true,chapterIds:['chapter-one'],permissions:{read:true,copy:false,edit:false}},
    }],
  };
  const {p}=await setup(()=>data);
  await p.refresh();
  assert.deepEqual(p.data.authorRows.map((r:Def)=>r.name),['岱','Jane']);
  assert.deepEqual(p.data.readerRows.map((r:Def)=>r.name),['阿明']);
  assert.deepEqual(p.data.storyRows.map((r:Def)=>r.name),['老叔']);
  p.addPerson();
  assert.equal(p.data.copy,true,'新建邀请默认设为作者');

  const copyModel:Def={
    isCopyView:true,bookPeople:true,familyId:'family_owner',sourceFamilyId:'family_owner',sourceStoryId:'story-original',
    copyAvailable:false,story:{id:'story-copy',title:'岱'},chapters:[],availablePeople:[],
    people:[
      {id:'owner',name:'Jane',relation:'自己',isOwner:true,avatarText:'J',roleType:'author'},
      {id:'source-owner',name:'岱',relation:'原作者',isOwner:false,avatarText:'岱',roleType:'author'},
    ],
    invitations:[{
      invitationId:'i-author',memberId:'source-owner',status:'approved',chapterIds:['chapter-one'],
      permissions:{read:true,copy:true,edit:false},myPrefs:{push:'ask',receive:true},
      member:{active:true,chapterIds:['chapter-one'],permissions:{read:true,copy:true,edit:false}},
    }],
  };
  const c=await setup(input=>input.action==='inviteManage'?copyModel:{ok:true,prefs:{push:'auto',receive:true}});
  await c.p.refresh();
  assert.equal(c.p.data.isCopyView,true);
  assert.deepEqual(c.p.data.authorRows.map((r:Def)=>r.name),['Jane','岱']);
  c.p.openPerson({currentTarget:{dataset:{key:'person:source-owner'}}});
  await c.p.choosePush({detail:{value:true}});
  assert.equal(c.calls[1].action,'inviteSetPrefs');
  assert.equal(c.calls[1].storyId,'story-original');
});
