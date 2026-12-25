import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
