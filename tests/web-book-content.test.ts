import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("路线 A：网页作品复用原 book/story-images/room，视频页独立并过滤 -501000 堆栈", async () => {
  const ref = "story-web-22-" + "a".repeat(32);
  let page: any;
  const image = (id: string) => ({ id, kind: "image", url: "https://example.invalid/" + id });
  (globalThis as any).Page = (p: any) => { page = Object.assign(p, { setData(data: any) { Object.assign(p.data, data); } }); };
  let failMedia = false;
  (globalThis as any).wx = {
    hideShareMenu() {}, setNavigationBarTitle() {}, getStorageSync() {}, previewImage() {},
    cloud: { callFunction: async ({ data }: any) => {
      if (failMedia) throw new Error("cloud.callFunction:fail Error: errCode: -501000 | https://docs.cloudbase.net/error-code/basic/FUNCTIONS_INVOCATION_FAILED");
      if (data.action === "mailboxBookFilm") {
        assert.equal(data.storyId, ref);
        return { result: { capabilities: { canPlay: true }, film: {
          url: "https://example.invalid/film", exportedAt: 22,
          storyboard: [{ title: "已导出", text: "成片附稿" }],
          shotRanges: [{ shotNo: 1, startMs: 0, endMs: 2000, description: "已导出镜头" }],
        } } };
      }
      const { op } = data.command;
      const ok = { status: "ok" };
      if (op === "read") return { result: { ...ok, title: "满城", chapters: [{ id: 7, title: "开场", version: 2 }] } };
      if (op === "chapter") return { result: { ...ok, text: "书稿原文", version: 2 } };
      return { result: { ...ok, shots: [{ shotNo: 1, title: "草稿", scriptText: "当前镜头", dialogue: "台词" }],
        cuts: [{ id: "one", shot: 1 }], cues: [{ id: "c", text: "字幕", startMs: 50, durationMs: 800 }], version: 1,
        assets: [image("a"), { kind: "audio", id: "x", url: "https://example.invalid/audio" }, image("b")] } };
    } },
  };

  // Book & story-images no longer have simplified webWork branches.
  const bookWxml = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  const bookTs = readFileSync("miniprogram/pages/book/book.ts", "utf8");
  const imagesWxml = readFileSync("miniprogram/pages/story-images/story-images.wxml", "utf8");
  assert.ok(!bookWxml.includes("webWork"), "book.wxml must not render a simplified webWork view");
  assert.ok(!bookTs.includes("editWebChapter"), "book.ts must not jump to workspace single-textarea editor");
  assert.ok(!imagesWxml.includes("webWork"), "story-images.wxml must keep full original controls for synced web works");
  assert.ok(imagesWxml.includes("视频共用图像"), "story-images.wxml displays shared video images alongside native images");
  const imagesTs = readFileSync("miniprogram/pages/story-images/story-images.ts", "utf8");
  const sharedIdx = imagesTs.indexOf("readSharedWebImages(");
  const listIdx = imagesTs.indexOf("storyImageApi.listStoryImages(bookId)");
  assert.ok(sharedIdx > -1 && listIdx > -1 && sharedIdx < listIdx, "readSharedWebImages must start before storyImageApi.listStoryImages(bookId) so missing cloud function cannot block shared video images");

  // Video workspace keeps its single media view and hides raw -501000 stacks.
  await import("../miniprogram/packages/web-mailbox/pages/workspace/index");
  page.onLoad({ ref, section: "media" });
  await page.refresh();
  assert.equal(page.data.shots[0].scriptText, "当前镜头");
  assert.equal(page.data.shots[0].dialogue, "台词");
  assert.equal(page.data.filmPages[0].text, "成片附稿");
  assert.deepEqual(page.data.lines.map((l: any) => l.text), ["已导出镜头", "字幕"]);
  page.filmTime({ detail: { currentTime: 0.4 } });
  assert.equal(page.data.activeCue, 1);

  failMedia = true;
  await page.refresh();
  assert.equal(page.data.notice, "暂未同步，请下拉重试。");
  assert.doesNotMatch(page.data.notice, /-501000|cloudbase|FUNCTIONS_INVOCATION_FAILED/);
});

test("room.ts normalizes story-websync to story-web for unified film permissions and readWebWork retries transient -501000", async () => {
  const roomTs = readFileSync("miniprogram/pages/room/room.ts", "utf8");
  assert.ok(roomTs.includes("webRefOf(rawStoryId) || rawStoryId"), "room.ts must pass webRef to <book-people> so film grants stay enabled");
  assert.ok(!roomTs.includes("pendingWebRef"), "room.ts must drop dead pendingWebRef sync branch");
  const bookTs = readFileSync("miniprogram/pages/book/book.ts", "utf8");
  assert.ok(bookTs.includes("const peopleId = webRefOf(this.data.storyId) || this.data.storyId"), "book.ts must route people entry using webRefOf");

  const { readWebWork } = await import("../miniprogram/services/webShelf");
  const ref = "story-web-2-" + "b".repeat(32);
  let attempts = 0;
  (globalThis as any).wx = {
    cloud: {
      callFunction: async () => {
        attempts++;
        if (attempts === 1) throw new Error("errCode: -501000 FUNCTIONS_INVOCATION_FAILED");
        return { result: { status: "ok", title: "满城", chapters: [] } };
      },
    },
  };
  const result = await readWebWork(ref, "read");
  assert.equal(attempts, 2);
  assert.equal(result.title, "满城");
});
