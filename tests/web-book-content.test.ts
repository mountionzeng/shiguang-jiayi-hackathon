import test from "node:test";
import assert from "node:assert/strict";

test("同一作品分开读取书稿、镜头、成片和共用图像，离开后清空临时链接", async () => {
  let page: any, preview: any, body = "书稿原文", chapterId = 7;
  const ref = "story-web-22-" + "a".repeat(32);
  const ops: string[] = [];
  const image = (id: string) => ({ id, kind:"image", url:"https://example.invalid/" + id });
  (globalThis as any).Page = (p: any) => { page = Object.assign(p, {setData(data: any) { Object.assign(p.data,data); }}); };
  (globalThis as any).wx = {
    hideShareMenu() {}, getStorageSync() {}, previewImage(input: any) { preview = input; },
    cloud: { callFunction: async ({data}: any) => {
      if (data.action === "mailboxBookFilm") {
        assert.equal(data.storyId, ref);
        ops.push("film");
        return {result:{capabilities:{canPlay:true},film:{url:"https://example.invalid/film", exportedAt:22,
          storyboard:[{title:"已导出",text:"成片附稿"}],shotRanges:[{shotNo:1,startMs:0,endMs:2000,description:"已导出镜头"}]}}};
      }
      const {op, ref:id} = data.command;
      assert.equal(id,ref);
      ops.push(op);
      const ok = {status:"ok"};
      if (op==="unread") return {result:{...ok,unread:true}};
      if (op==="read") return {result:{...ok,title:"满城",chapters:[{id:chapterId,title:"开场",version:2}]}};
      if (op==="chapter") return {result:{...ok,text:body,version:2}};
      assert.equal(op,"media");
      return {result:{...ok,shots:[{shotNo:1,title:"草稿",scriptText:"当前镜头",dialogue:"台词"}],
        cuts:[{id:"one",shot:1}],cues:[{id:"c",text:"字幕",startMs:50,durationMs:800}],version:1,
        assets:[image("a"),{kind:"audio",id:"x",url:"https://example.invalid/audio"},image("b"),image("a"),{kind:"image",id:"missing"}]}};
    }},
  };
  await import("../miniprogram/pages/story-images/story-images");
  page.onLoad({storyId:ref});
  await page.refresh();
  assert.deepEqual(page.data.otherImages.map((i:any)=>i.imageId),["a","b"]);
  assert.ok(!ops.includes("film"));
  page.previewImage({currentTarget:{dataset:{url:image("b").url}}});
  assert.deepEqual(preview,{current:image("b").url,urls:[image("a").url,image("b").url]});
  page.onHide();
  assert.equal(page.data.otherImages.length,0);
  await import("../miniprogram/pages/book/book");
  page.setData({storyId:ref,webWork:true,mailboxBookMode:true});
  await page.loadMailboxBook();
  assert.equal(page.data.mailboxBook.chapters[0].title,"开场");
  await page.openMailboxChapter({currentTarget:{dataset:{index:0}}});
  assert.equal(page.data.mailboxBook.chapters[0].text,body);
  assert.equal(page.data.mailboxChapterIndex,0);
  await import("../miniprogram/packages/web-mailbox/pages/workspace/index");
  page.onLoad({ref,section:"media"});
  await page.refresh();
  assert.equal(page.data.shots[0].scriptText,"当前镜头");
  assert.equal(page.data.shots[0].dialogue,"台词");
  assert.equal(page.data.filmPages[0].text,"成片附稿");
  assert.deepEqual(page.data.lines.map((l:any)=>l.text),["已导出镜头","字幕"]);
  page.filmTime({detail:{currentTime:0.4}});
  assert.equal(page.data.activeCue,1);
  page.clearView();
  page.setData({section:"read"});
  await page.refresh();
  assert.equal(page.data.body,"书稿原文");
  assert.equal(page.data.filmPages.length+page.data.lines.length,0);
  assert.equal(page.data.filmUrl,"");
  body = "";
  await page.refresh();
  assert.equal(page.data.body,"");
  assert.equal(page.data.shots.length,0);
  page.onLoad({ref,section:"read",chapterId:"99"});
  await page.refresh();
  assert.equal(page.data.editing,false);
  assert.match(page.data.notice,/章节已变更/);
  chapterId = 0;
  page.onLoad({ref,section:"read",chapterId:"0"});
  await page.refresh();
  assert.equal(page.data.editing,true);
  assert.equal(page.data.chapterId,0);
});
