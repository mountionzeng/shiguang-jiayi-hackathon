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
      return {result:{status:"ok",version:8,
        preferences:["a","b"].map(threadId=>({threadId,authorName:"小李",push:true,receive:true})),
        letters:[{threadId:"b",entryId:"entry-b",seen:false}],
        tracks:[{id:"b",clips:[{id:"b-video",startMs:1000}],assets:[]},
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
