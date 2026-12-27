import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
type Definition=Record<string,any>;
let definition:Definition|undefined;

test('已加入的亲友在同一张邀请卡上主动退出，走 inviteLeave 而不是撤销', async () => {
  const prior=(globalThis as any).wx;
  const calls:Definition[]=[];
  const priorPage=(globalThis as any).Page;
  (globalThis as any).Page=(d:Definition)=>definition=d;
  (globalThis as any).wx={hideShareMenu:()=>{},cloud:{callFunction:async({data}:Definition)=>{
    calls.push(data);
    if(data.action==='inviteGet')return {result:{status:'approved',inviteeName:'小岚',expiresAtMs:Date.now()+86400000,familyId:'family_owner',storyId:'story-a'}};
    if(data.action==='inviteLeave')return {result:{ok:true}};
    return {result:{status:'revoked'}};
  }},showModal:(o:Definition)=>{assert.match(o.title,/退出这本书的协作/);o.success({confirm:true});}};
  try {
    await import('../miniprogram/packages/story-sharing/pages/invite/index');
    assert.ok(definition);
    assert.ok(definition);const d=definition;
    const p:Definition={...d,data:structuredClone(d.data)};p.setData=(v:Definition)=>Object.assign(p.data,v);
    p.onLoad({token:'a'.repeat(48)});p.hidden=false;await p.refresh();
    assert.equal(p.data.recipient,true);assert.equal(p.data.status.status,'approved');
    await p.leave();
    assert.ok(calls.some(c=>c.action==='inviteLeave'));
    assert.equal(calls.find(c=>c.action==='inviteLeave')?.token,'a'.repeat(48));
    assert.equal(calls.some(c=>c.action==='inviteRevoke'),false,'被邀请方不用主人侧的撤销动作');
    const view=readFileSync('miniprogram/packages/story-sharing/pages/invite/index.wxml','utf8');
    assert.match(view,/bindtap="leave"/);
    assert.match(view,/退出这本书的协作/);
  } finally {(globalThis as any).wx=prior;(globalThis as any).Page=priorPage;}
});

test('取消确认或退出失败时都不误报已退出', async () => {
  const prior=(globalThis as any).wx;
  const calls:Definition[]=[];
  const priorPage=(globalThis as any).Page;
  (globalThis as any).Page=(d:Definition)=>definition=d;
  let confirm=false;
  (globalThis as any).wx={hideShareMenu:()=>{},showModal:(o:Definition)=>o.success({confirm}),cloud:{callFunction:async({data}:Definition)=>{
    calls.push(data);
    if(data.action==='inviteGet')return {result:{status:'approved',expiresAtMs:Date.now()+86400000}};
    return {result:{error:'STORY_BOOK_ERROR',code:'STORY_FORBIDDEN',message:'暂时没能退出'}};
  }}};
  try {
    if(!definition)await import('../miniprogram/packages/story-sharing/pages/invite/index');
    assert.ok(definition);const d=definition;
    const p:Definition={...d,data:structuredClone(d.data)};p.setData=(v:Definition)=>Object.assign(p.data,v);
    p.onLoad({token:'b'.repeat(48)});p.hidden=false;await p.refresh();
    await p.leave();assert.equal(calls.some(c=>c.action==='inviteLeave'),false);assert.equal(p.data.notice,'');
    confirm=true;await p.leave();assert.ok(calls.some(c=>c.action==='inviteLeave'));
    assert.match(p.data.notice,/暂时没能退出/);
  } finally {(globalThis as any).wx=prior;(globalThis as any).Page=priorPage;}
});
