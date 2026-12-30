import test from "node:test";
import assert from "node:assert/strict";

test("书和视频按协作关系归入人物，不凭同名授权或自动采用", async () => {
  const ref = "story-web-1-" + "a".repeat(32);
  let page: any;
  let grant = "";
  const calls: any[] = [];
  const visits: string[] = [];
  (globalThis as any).Page = (p: any) => {
    page = p;
    p.setData = (d: any) => Object.assign(p.data, d);
  };
  (globalThis as any).wx = {
    hideShareMenu() {},
    navigateTo({url}: any) { visits.push(url); },
    cloud: { callFunction: async ({name, data}: any) => {
      if (name === "storyBooks") {
        assert.equal(data.action, "inviteManage");
        assert.equal(data.storyId, ref);
        assert.equal(data.includePeople, true);
        return { result: grant
          ? {bookPeople:true,story:{id:grant}}
          : {error:true,code:"STORY_ACCESS_DISABLED"} };
      }
      const c = data.command;
      calls.push(c);
      if (c.op === "read") return {result:{status:"ok",title:"满城"}};
      if (c.op === "review") return {result:{status:"ok",chapters:[]}};
      if (c.op === "dismiss" || c.op === "prefs") return {result:{status:"ok"}};
      assert.equal(c.op, "updates");
      // 真实 updates 回执的形状：根上是 preferences / letters / tracks。
      // 网页侧算好的摘要与可执行性由这里带回，界面优先采用它。
      return {result:{status:"ok",version:8,
        preferences:["a","b"].map(threadId=>({threadId,authorName:"小李",push:true,receive:true,scopeKind:"chapters",hasVideoAccess:true,hasRawMaterialAccess:false})),
        letters:[{threadId:"b",entryId:"entry-b",seen:false,joined:false,
          summary:"只改了正文",contentTypes:["text"]}],
        tracks:[{id:"b",clips:[
            {id:"b-video",startMs:1000,change:"updated",summary:"缩短了第 2 镜",canPreview:true,canAdopt:true},
            {id:"b-image",startMs:2000,change:"updated",kind:"image",canPreview:false,canAdopt:false,
              adoptUnavailableReason:"图片片段请在网页编辑器中处理。"}],assets:[]},
          {id:"a",clips:[],assets:[{id:"a-image"}]}],
      }};
    }},
  };
  await import("../miniprogram/packages/web-mailbox/pages/workspace/index");
  page.onLoad({ref, section:"updates"});
  await page.refresh();
  assert.equal(page.data.title,"满城");
  assert.equal(page.data.unread,true);
  assert.equal(page.data.people[0].letter,null);
  assert.equal(page.data.people[0].assets[0].id,"a-image");
  assert.equal(page.data.people[1].clips[0].time,"0:01");
  // 摘要优先用网页侧的事实（「缩短了第 2 镜」），而不是笼统的「视频片段」。
  assert.equal(page.data.people[1].clips[0].label,"缩短了第 2 镜");
  assert.equal(page.data.people[1].clips[0].adoptable,true);
  // 不能预览/采用的片段：不显示假按钮，给出中文原因。
  assert.equal(page.data.people[1].clips[1].url,"");
  assert.equal(page.data.people[1].clips[1].adoptable,false);
  assert.match(page.data.people[1].clips[1].adoptNote,/网页编辑器/);
  // 回信那行也用网页侧的摘要与内容类型，不再只说「正文修改」。
  assert.equal(page.data.people[1].letter.line,"只改了正文");
  assert.equal(page.data.people[1].letter.types,"正文");
  assert.match(page.data.accessNote,/未开放/);
  page.openPeople();
  grant="different-book";
  await page.refresh();
  page.openPeople();
  assert.deepEqual(visits,[]);
  grant=ref;
  await page.refresh();
  page.openPeople();
  assert.deepEqual(visits,["/pages/room/room?storyId="+ref]);
  await page.review({currentTarget:{dataset:{thread:"b"}}});
  assert.equal(page.data.entryId,"entry-b");
  await page.decide({currentTarget:{dataset:{}}});
  assert.equal(calls[calls.length - 1].op,"dismiss");
  assert.equal(calls[calls.length - 1].entryId,"entry-b");
  await page.preference({currentTarget:{dataset:{thread:"a",field:"push"}}, detail:{value:false}});
  assert.deepEqual(calls[calls.length - 1],{op:"prefs",ref,threadId:"a",field:"push",enabled:false});
  assert.equal(calls.some(c=>["adopt","place","write"].includes(c.op)),false);
  page.onHide();
  assert.equal(page.data.people.length,0);
  assert.equal(page.data.accessId,"");
});

