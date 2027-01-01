import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("网页故事人物页以当前作品进入共创回信，不另开人物管理", () => {
  const template = readFileSync("miniprogram/components/book-people/book-people.wxml", "utf8");
  assert.ok(template.includes('url="/packages/web-mailbox/pages/workspace/index?ref={{storyId}}&section=updates"'));
  assert.ok(template.includes("查看共创回信与成片"));
  assert.ok(template.includes("!people.length && !webRows.length"));
});

test("书和视频按协作关系归入人物，不凭同名授权或自动采用", async () => {
  const ref = "story-web-1-" + "a".repeat(32);
  let page: any;
  let grant = "";
  const calls: any[] = [];
  const visits: string[] = [];
  // B 端 review.timeline：describe() 逐镜给出的事实，friend 的 change 才代表这一版改过。
  const shot = (over: any = {}) => ({ number: 2, start: 1.5, duration: 2, included: true, change: true, ...over });
  let reviewTimeline: any = undefined;
  let scopeKind = "chapters";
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
      if (c.op === "review") return {result:{status:"ok",chapters:[], ...(reviewTimeline ? {timeline:reviewTimeline} : {})}};
      if (c.op === "dismiss" || c.op === "prefs") return {result:{status:"ok"}};
      assert.equal(c.op, "updates");
      // 真实 updates 回执的形状：根上是 preferences / letters / tracks。
      // 网页侧算好的摘要与可执行性由这里带回，界面优先采用它。
      return {result:{status:"ok",version:8,
        preferences:["a","b"].map(threadId=>({threadId,authorName:"小李",push:true,receive:true,scopeKind,hasVideoAccess:true,hasRawMaterialAccess:false})),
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
  scopeKind="films";
  await page.refresh();
  assert.equal(page.data.people[1].letter.types,"");
  scopeKind="chapters";
  await page.refresh();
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
  // 好友镜头新增/删除/缩短/移动：沿用文字回信同一块展开区，几句人话读完，不新增按钮。
  reviewTimeline = {
    mine: [shot({number:1,start:0,duration:3}), shot({number:2,start:3,duration:2}),
      shot({number:3,start:5,duration:2}), shot({number:4,start:7,duration:2})],
    friend: [shot({number:1,start:0,duration:1}), shot({number:2,start:3,duration:2}),
      shot({number:4,start:9,duration:2}), shot({number:5,start:11,duration:2})],
    removed: [3,3],
  };
  await page.review({currentTarget:{dataset:{thread:"b"}}});
  assert.deepEqual(page.data.reviewShots,[
    "删掉了第 3 镜","缩短了第 1 镜","调整了第 2 镜","移动了第 4 镜","新增了第 5 镜"]);
  const wxml = readFileSync("miniprogram/packages/web-mailbox/pages/workspace/index.wxml","utf8");
  const block = wxml.slice(wxml.indexOf('<block wx:if="{{reviewShots.length}}">'), wxml.indexOf("</block>", wxml.indexOf('<block wx:if="{{reviewShots.length}}">')));
  assert.ok(block.includes('wx:for="{{reviewShots}}"'), "镜头短句沿用文字回信的逐条列表");
  assert.equal(block.includes("<button"), false, "镜头对照不新增按钮");
  // 旧服务端没给 timeline 时不残留上一封回信的镜头短句。
  reviewTimeline = undefined;
  await page.review({currentTarget:{dataset:{thread:"b"}}});
  assert.deepEqual(page.data.reviewShots,[]);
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

