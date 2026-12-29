import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
type Def=Record<string,any>;
let definition:Def|undefined;
const chapter={id:'chapter-1',title:'外婆的院子',content:[{text:'那年夏天，石榴树刚开花。'}],textBlocks:[{index:0,text:'那年夏天，石榴树刚开花。'}]};
const readResult=(prefs?:Def,canLeave=false)=>({story:{id:'story-a',title:'虚构预览·石榴小院',version:2},revisionId:'revision-a',draftScope:'scope-a',
  chapters:[chapter],media:{},memories:[],capabilities:{},...(prefs?{myPrefs:prefs}:{}),...(canLeave?{canLeave:true}:{})});

async function setup({read=readResult({push:'ask',receive:true},true),respond=(_data:Def)=>({ok:true,prefs:{push:'ask',receive:true}}),confirm=true}={} as any) {
  const calls:Def[]=[],launched:string[]=[],modals:Def[]=[];
  const prior=(globalThis as any).wx,priorPage=(globalThis as any).Page;
  (globalThis as any).Page=(d:Def)=>definition=d;
  (globalThis as any).wx={hideShareMenu:()=>{},cloud:{callFunction:async({data}:Def)=>{
    calls.push(data);
    if(data.action==='sharedRead')return {result:read};
    return {result:await respond(data)};
  }},showModal:(o:Def)=>{modals.push(o);o.success({confirm});},reLaunch:(o:Def)=>{launched.push(o.url);}};
  if(!definition)await import('../miniprogram/packages/story-sharing/pages/read/index');
  assert.ok(definition);
  const p:Def={...definition,data:structuredClone(definition.data)};
  p.setData=(v:Def)=>Object.assign(p.data,v);
  p.onLoad({familyId:'family_owner',storyId:'story-a',chapterId:'chapter-1'});
  p.hidden=false;
  await p.refresh();
  return {p,calls,launched,modals,restore:()=>{(globalThis as any).wx=prior;(globalThis as any).Page=priorPage;}};
}

test('回传只提交明确选中的版本，取消确认不发送', async () => {
  for(const confirm of [false,true]){
    const versions=[{createdAt:1800000000000,durationSec:20},{createdAt:1700000000000,durationSec:12}];
    const filmId='chapter-film-1798378191742';
    const read={...readResult(),chapters:[{...chapter,id:filmId,canKeepFilm:true,hasFilmCopy:true}]};
    const {p,calls,restore}=await setup({read,confirm,respond:(data:Def)=>data.op==='list'?{versions}:{ok:true}});
    try{
      (globalThis as any).wx.showActionSheet=(o:Def)=>o.success({tapIndex:1});
      await p.returnFilm({currentTarget:{dataset:{id:filmId}}});
      assert.deepEqual(calls.filter(c=>c.op==='send'),confirm?[{action:'filmReturn',op:'send',familyId:'family_owner',
        storyId:'story-a',filmId,exportedAt:versions[1].createdAt,confirmed:true}]:[]);
    }finally{restore();}
  }
});

test('阅读页只为已加入的被邀请方显示接收开关与退出入口，选完即保存', async () => {
  const {p,calls,restore}=await setup();
  try {
    assert.equal(p.data.canLeave,true);assert.equal(p.data.receive,true);
    assert.deepEqual(calls.map(c=>c.action),['sharedRead'],'进入阅读页不额外发请求');
    await p.chooseReceive({detail:{value:false}});
    assert.deepEqual(calls.map(c=>c.action),['sharedRead','inviteSetPrefs']);
    const sent=calls[1];
    assert.deepEqual(sent,{action:'inviteSetPrefs',familyId:'family_owner',storyId:'story-a',prefs:{receive:false}},'不传 token/邀请 ID，也不带章节授权');
    assert.equal(p.data.receive,false);assert.match(p.data.notice,/已暂停/);
    const view=readFileSync('miniprogram/packages/story-sharing/pages/read/index.wxml','utf8');
    assert.match(view,/wx:if="\{\{canLeave\}\}"/);
    assert.match(view,/bindchange="chooseReceive"/);
    assert.match(view,/bindtap="leaveStory"/);
    assert.match(view,/退出这本书的协作/);
  } finally {restore();}
});

test('接收开关失败回滚；取消确认不退出，确认后只发 inviteLeave 并回首页', async () => {
  let confirm=false;
  const {p,calls,launched,modals,restore}=await setup({respond:(data:Def)=>data.action==='inviteSetPrefs'?Promise.reject(new Error('网络断开')):{ok:true},confirm});
  try {
    await p.chooseReceive({detail:{value:false}});
    assert.equal(p.data.receive,true);assert.match(p.data.notice,/已撤销刚才的选择/);
    await p.leaveStory();
    assert.equal(calls.some(c=>c.action==='inviteLeave'),false);
    assert.equal(modals.length,1);assert.match(modals[0].title,/退出这本书的协作/);
    confirm=true;
    (globalThis as any).wx.showModal=(o:Def)=>{modals.push(o);o.success({confirm:true});};
    await p.leaveStory();
    const leave=calls.find(c=>c.action==='inviteLeave');
    assert.deepEqual(leave,{action:'inviteLeave',familyId:'family_owner',storyId:'story-a'});
    assert.deepEqual(launched,['/pages/index/index']);
  } finally {restore();}
});

test('主人或普通微信分享没有 myPrefs/canLeave，不出现开关与退出，也不发偏好请求', async () => {
  const {p,calls,restore}=await setup({read:readResult()});
  try {
    assert.equal(p.data.canLeave,false);assert.equal(p.data.receive,true);
    await p.chooseReceive({detail:{value:false}});
    await p.leaveStory();
    assert.deepEqual(calls.map(c=>c.action),['sharedRead']);
  } finally {restore();}
});
