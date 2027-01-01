import test from "node:test";
import assert from "node:assert/strict";
let definition: any;
(globalThis as any).Page = (value: any) => {
  definition = value;
};
async function page() {
  await import("../miniprogram/packages/web-mailbox/pages/index/index");
  return {
    ...definition,
    data: structuredClone(definition.data),
    setData(value: any) {
      Object.assign(this.data, value);
    },
  };
}
test("a friend chooses to keep the book, edits their cloud copy and reopens it from their own shelf", async () => {
  const { fixture } = require("./helpers/story-access-fixture");
  const { createStoryService } = require("../cloudfunctions/storyBooks/service");
  const { repo, account } = fixture();
  account("author"); account("friend");
  const books = createStoryService(repo, { approveChapterText: async () => true });
  const { storyShelf } = await import("../miniprogram/services/storyShelf");
  const { ensureStoryBooks, saveStoryRevision } = await import("../miniprogram/services/storyBooks");
  const { current } = await import("../miniprogram/domain/storyBookCore");
  const { draftWithChapters } = await import("../miniprogram/services/chapters");
  const id = "12345678-1234-4234-8234-123456789abc", token = "i".repeat(43);
  const storyId = "story-received-" + id + "-" + "a".repeat(44);
  const filmId = "bc345678-1234-4234-8234-123456789abc";
  const filmBookId = "story-received-" + filmId + "-" + "c".repeat(44);
  const parent = { id, title: "纸飞机", mine: false, canSave: true, shared: true,
    chapters: [{ title: "放手", text: "纸飞机飞过窗台。\n第二段。" }], images: [], media: [] };
  await books({ OPENID: "friend" }, { action: "create", storyId: "story-earlier", title: "纸飞机",
    writingMode: "creative", memoryIds: [], requestId: "create-earlier" });
  const opens: string[] = [];
  let receipts = 0;
  Object.assign(globalThis, { getApp: () => ({ globalData: { cloudReady: true } }), wx: {
    navigateTo: ({ url }: { url: string }) => { opens.push(url); },
    getStorageSync: () => "", setStorageSync() {}, cloud: { callFunction: async ({ name, data }: any) => {
      if (name === "getOpenId") return { result: { openid: "friend", account: { primaryFamilyId: "family_friend" } } };
      if (name === "storyBooks") return { result: await books({ OPENID: "friend" }, data) };
      assert.equal(name, "drinkingTimeBridge"); assert.equal(data.token, token);
      if (data.id === filmId && data.action === "mailboxReceiveBook") return { result: {
        title: "没有正文的成片", storyId: filmBookId, chapters: [],
        shotRanges: [{ shotNo: 2, startMs: 1500, endMs: 3500, description: "纸飞机落在草地上。" }] } };
      assert.equal(data.id, id);
      if (data.action === "mailboxRead") return { result: { document: parent } };
      assert.equal(data.action, "mailboxReceiveBook"); receipts++;
      return { result: { storyId, title: parent.title, chapters: parent.chapters, shotRanges: [] } };
    } } } });
  const p = await page();
  p.data.sharedToken = token;
  await p.read(id);
  assert.equal(receipts, 0); assert.equal(storyShelf(await ensureStoryBooks()).length, 1);
  await p.saveToShelf();
  assert.equal(p.data.error, "");
  assert.deepEqual(opens, ["/pages/book/book?storyId=" + storyId]);
  const before = await ensureStoryBooks(), mine = before.stories!.find(s => s.id === storyId)!;
  assert.equal(mine.title, "纸飞机（副本）");
  const saved = current(before, storyId);
  assert.equal(saved.draft!.chapters![0].content[0].text, parent.chapters[0].text);
  const edited = draftWithChapters(saved.draft!, [{ ...saved.draft!.chapters![0], content: [{ text: "我补写了结尾。" }] }]);
  await saveStoryRevision({ id: "revision-friend-edit", storyId, memberId: "", kind: "version", label: "修改结尾",
    expectedStoryVersion: mine.version, savedAt: "", sourceFingerprint: "", draft: edited }, saved.revisionId);
  await p.saveToShelf();
  const reopened = await ensureStoryBooks();
  assert.equal(storyShelf(reopened).length, 2);
  assert.equal(current(reopened, storyId).draft!.chapters![0].content[0].text, "我补写了结尾。");
  assert.equal(parent.chapters[0].text, "纸飞机飞过窗台。\n第二段。");
  assert.equal((await books({ OPENID: "author" }, { action: "state" })).stories.length, 0);
  assert.equal(opens.length, 2);
  const { saveMailboxBook } = await import("../miniprogram/services/mailboxShelfCopy");
  assert.equal(await saveMailboxBook(filmId, token), filmBookId);
  const filmChapter = current(await ensureStoryBooks(), filmBookId).draft!.chapters![0];
  assert.equal(filmChapter.title, "成片分镜");
  assert.equal(filmChapter.content[0].text, "第 2 镜（1.5–3.5 秒）　纸飞机落在草地上。");
});
test("scan previews without accepting, and failed content read retains the private receipt id for retry", async () => {
  const calls: string[] = [];
  (globalThis as any).wx = {
    hideShareMenu() {},
    cloud: {
      callFunction: async ({ data }: any) => {
        calls.push(data.action);
        if (data.action === "mailboxPreview")
          return { result: { title: "Chosen story" } };
        if (data.action === "mailboxConfirm")
          return { result: { id: "12345678-1234-1234-1234-123456789abc" } };
        throw new Error("offline");
      },
    },
  };
  const p = await page();
  p.onLoad({ scene: "wm_" + "A".repeat(28) });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(calls, ["mailboxPreview"]);
  assert.equal(p.data.preview.title, "Chosen story");
  await p.confirm();
  assert.equal(p.data.code, "");
  assert.equal(p.data.document.id, "12345678-1234-1234-1234-123456789abc");
  await p.refresh();
  assert.equal(calls[calls.length - 1], "mailboxRead");
  assert.equal(calls.filter((c) => c === "mailboxConfirm").length, 1);
  assert.equal(p.onShareAppMessage().path, "/pages/index/index");
});
test("a friend cannot generate a new share link and an unmounted read cannot replace the page", async () => {
  let finish: any,
    calls = 0;
  (globalThis as any).wx = {
    hideShareMenu() {},
    showModal() {
      throw new Error("should not share");
    },
    cloud: {
      callFunction: () => {
        calls++;
        return new Promise((r) => (finish = r));
      },
    },
  };
  const p = await page();
  p.data.document = { id: "friend", mine: false };
  p.prepareShare();
  assert.equal(calls, 0);
  const pending = p.read("12345678-1234-1234-1234-123456789abc");
  p.onUnload();
  finish({ result: { document: { id: "late" } } });
  await pending;
  assert.equal(p.data.document.id, "friend");
});


test("cloud invocation failure ends loading and shows a retryable message without server internals", async () => {
  (globalThis as any).wx = {
    hideShareMenu() {},
    cloud: { callFunction: async () => { throw new Error("mailbox_disabled at /var/user/index.js with request-id private-trace"); } },
  };
  const p = await page();
  await p.refresh();
  assert.equal(p.data.busy, false);
  assert.equal(p.data.error, "网页故事暂时无法读取，请稍后重试。");
  (globalThis as any).wx.cloud.callFunction = async () => ({ result: { stories: [] } });
  await p.refresh();
  assert.equal(p.data.error, "");
  assert.deepEqual(p.data.stories, []);
});

test("opening the inbox after a QR visit ignores the stale launch scene, but a new scan still previews", async () => {
  let scene = "wm_" + "A".repeat(28);
  const calls: Array<{ action: string; code?: string }> = [];
  (globalThis as any).wx = {
    hideShareMenu() {},
    getEnterOptionsSync: () => ({ path: "packages/web-mailbox/pages/index/index", query: { scene } }),
    cloud: { callFunction: async ({ data }: any) => {
      calls.push(data);
      if (data.action === "mailboxList") return { result: { stories: [{ id: "receipt", title: "Paper stars" }] } };
      if (data.code === "A".repeat(28)) throw new Error("expired QR");
      return { result: { title: "New scan" } };
    } },
  };
  const p = await page();
  p.onLoad({});
  p.onShow();
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(calls.map(c => c.action), ["mailboxList"]);
  assert.equal(p.data.error, "");
  assert.equal(p.data.stories[0].title, "Paper stars");
  scene = "wm_" + "B".repeat(28);
  p.onShow();
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(calls.map(c => c.action), ["mailboxList", "mailboxPreview"]);
  assert.equal(p.data.preview.title, "New scan");
});

test("plays the marked finished film and lets the friend copy the desktop invitation", async () => {
  const id = "12345678-1234-4234-8234-123456789abc";
  const desktopEditUrl = `https://www.drinkingtime.top/collaborate/${id}/${"a".repeat(64)}`;
  const film = { kind: "video", label: "Paper plane", url: "https://www.drinkingtime.top/film.mp4", finished: true };
  const take = { kind: "video", label: "Shot 1", url: "https://www.drinkingtime.top/take.mp4" };
  const copied: string[] = [];
  (globalThis as any).wx = {
    setClipboardData: ({ data }: { data: string }) => copied.push(data),
    cloud: { callFunction: async () => ({ result: { document: {
      id, mine: false, title: "Paper plane", shared: true, chapters: [], images: [],
      media: [take, film], desktopEditUrl,
    } } }) },
  };
  const p = await page();
  await p.read(id);
  assert.deepEqual(p.data.film, film);
  assert.deepEqual(p.data.otherMedia, [take]);
  p.copyDesktopEditLink();
  assert.deepEqual(copied, [desktopEditUrl]);
  p.data.document.mine = true;
  p.copyDesktopEditLink();
  assert.deepEqual(copied, [desktopEditUrl]);
});

test("loads a saved collaboration notice after the author document becomes available", async () => {
  const id = "12345678-1234-4234-8234-123456789abc";
  let finish: (value: unknown) => void;
  (globalThis as any).wx = {
    cloud: { callFunction: async ({ data }: any) => {
      if (data.action === "mailboxUpdates") return new Promise(resolve => { finish = resolve; });
      return { result: { document: { id, title: "Paper plane", mine: true, shared: true, chapters: [], images: [], media: [] } } };
    } },
  };
  const p = await page();
  await p.read(id);
  assert.equal(p.data.busy, false);
  assert.equal(p.data.document.title, "Paper plane");
  finish!({ result: { updates: [{ authorName: "岱", savedAt: "2026-11-28", joined: false, changes: [{ kind: "timelineItems" }] }] } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(p.data.document.updates[0].summary, "更新了版本");
  assert.equal(p.data.document.updates[0].detail, "剪辑");
});

test("the friend sees saved video changes on return and can play a changed clip", async () => {
  const id = "12345678-1234-4234-8234-123456789abc";
  const thread = "87654321-1234-4234-8234-123456789abc", token = "a".repeat(43);
  const desktopEditUrl = `https://www.drinkingtime.top/collaborate/${id}/${"a".repeat(64)}`;
  const url = "https://www.drinkingtime.top/api/collaboration-clips/native/example";
  const primary = { id: "primary:paper", shotNo: 1, change: "updated", startMs: 500, endMs: 1500 };
  const removed = { ...primary, id: "primary:other", change: "removed" };
  let saved = false, offline = false;
  const calls: any[] = [];
  (globalThis as any).wx = { cloud: { callFunction: async ({ data }: any) => {
    calls.push(data);
    if (data.action === "mailboxVideoClip") return { result: { url } };
    if (data.action === "mailboxVideoReview") {
      if (offline) throw new Error("offline");
      return { result: { joined: saved, tracks: saved ? [{ id: thread, authorName: "Author", clips: [primary, removed] }] : [] } };
    }
    return { result: { document: { id, title: "Paper plane", mine: false, shared: true, chapters: [], images: [], media: [], desktopEditUrl } } };
  } } };
  const p = await page();
  p.data.sharedToken = token;
  await p.read(id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.videoReview.joined, false);
  saved = true;
  p.onShow();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.videoReview.tracks[0].clips[0].label, "修改第 1 镜");
  assert.equal(p.data.videoReview.tracks[0].clips[0].time, "0:00.5–0:01.5");
  await p.openCollaborationClip({ currentTarget: { dataset: { thread, clip: primary.id } } });
  assert.deepEqual(calls[calls.length - 1], { action: "mailboxVideoClip", id, token, thread, clip: primary.id });
  assert.equal(p.data.clipPlayer.url, url);
  const count = calls.length;
  await p.openCollaborationClip({ currentTarget: { dataset: { thread, clip: removed.id } } });
  assert.equal(calls.length, count);
  offline = true;
  await p.refresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.videoReviewSync, "failed");
  assert.equal(p.data.videoReview.tracks[0].clips.length, 2);
});

test("only a linked web draft with different text or headings prompts the reader", async () => {
  const { webDraftDiffers } = await import("../miniprogram/services/bookFilm");
  const chapters = [{ title: "开头", text: "我的原稿" }];
  const book = { id: "a", title: "故事", shared: true, chapters, media: [], sourceVersion: { baseline: "a", current: "b" } };
  assert.equal(webDraftDiffers(book, chapters), false);
  assert.equal(webDraftDiffers(book, [{ title: "开头", text: "我的改稿" }]), true);
  assert.equal(webDraftDiffers({ ...book, shared: false }, []), false);
  assert.equal(webDraftDiffers({ ...book, sourceVersion: undefined }, []), false);
});

test("opening a cover update reads the latest authorized source and acknowledges only a successful revision", async () => {
  const id = "12345678-1234-4234-8234-123456789abc";
  const storyId = `story-received-${id}-${"a".repeat(44)}`;
  const { hasUnreadBookUpdate } = await import("../miniprogram/services/bookFilm");
  const version = { baseline: "a".repeat(64), current: "b".repeat(64) };
  const seen = new Map();
  let revoked = false;
  const calls: unknown[] = [];
  (globalThis as any).wx = {
    hideShareMenu() {},
    getEnterOptionsSync: () => ({ path: "packages/web-mailbox/pages/index/index", query: { scene: "wm_" + "A".repeat(28) } }),
    getStorageSync: (key: string) => seen.get(key),
    setStorageSync: (key: string, value: string) => seen.set(key, value),
    cloud: { callFunction: async ({ data }: any) => {
      calls.push(data);
      return { result: { document: { id, title: "同名故事", mine: false, shared: !revoked,
        chapters: [{ title: "已分享的章节", text: "作者保存了新结尾。" }], images: [], media: [],
        ...(!revoked ? { sourceVersion: version } : {}) } } };
    } },
  };
  const p = await page();
  assert.equal(hasUnreadBookUpdate(storyId, version), true);
  p.onLoad({ savedBookId: storyId, view: "source" });
  p.onShow();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [{ action: "mailboxSavedBook", storyId, view: "source" }]);
  assert.equal(p.data.document.chapters[0].text, "作者保存了新结尾。");
  assert.equal(hasUnreadBookUpdate(storyId, version), false);
  revoked = true;
  await p.refresh();
  assert.match(p.data.error, /无法读取这份好友更新/);
  assert.equal(p.data.document, null);
  assert.equal(seen.size, 1);
  assert.equal(hasUnreadBookUpdate(storyId, { ...version, current: "c".repeat(64) }), true);
});

test("friend updates use the web facts when given and fall back safely when the server omits them", async () => {
  const id = "12345678-1234-4234-8234-123456789abc", token = "i".repeat(43);
  let useFacts = true;
  (globalThis as any).wx = { cloud: { callFunction: async ({ data }: any) => {
    if (data.action === "mailboxUpdates") return { result: { updates: [
      { authorName: "小陈", savedAt: "2026-12-30T10:00:00.000Z", joined: false,
        ...(useFacts ? { summary: "缩短了第 2 镜", contentTypes: ["video"] } : {}),
        changes: [{ kind: "videos" }] },
    ] } };
    return { result: { document: { id, title: "周末", mine: true, shared: true, collaborationShared: true,
      chapters: [], images: [], media: [] } } };
  } } };
  const p = await page();
  p.data.sharedToken = token;
  await p.read(id);
  await p.refreshUpdates(id, p.run);
  const update = p.data.document.updates[0];
  // 网页侧给了事实摘要就用它，并带上「改了视频」的分类说明。
  assert.equal(update.summary, "缩短了第 2 镜");
  assert.deepEqual(update.types, ["视频"]);
  assert.equal(update.detail, "视频");

  // 旧服务端不给增强字段时仍要能显示，不能出现 undefined。
  useFacts = false;
  await p.refreshUpdates(id, p.run);
  const fallback = p.data.document.updates[0];
  assert.equal(fallback.summary, "更新了版本");
  assert.deepEqual(fallback.types, []);
  assert.doesNotMatch(JSON.stringify(fallback), /undefined/);
});

test("video clips honour the server's adopt and preview availability without inventing one", async () => {
  const id = "12345678-1234-4234-8234-123456789abc", token = "i".repeat(43);
  const thread = "9f1c8e7a-1234-4234-8234-123456789abc";
  const mk = (over: any) => ({ id: "clip-" + (over.change || "a"), change: "updated", startMs: 100, endMs: 900, ...over });
  (globalThis as any).wx = { cloud: { callFunction: async ({ data }: any) => {
    if (data.action === "mailboxUpdates") return { result: { updates: [] } };
    if (data.action === "mailboxVideoReview") return { result: { joined: true, tracks: [
      { id: thread, authorName: "小陈", clips: [
        mk({ id: "clip-plain" }),
        mk({ id: "clip-fact", summary: "移动了第 2 镜", shotNo: 2, canPreview: true, canAdopt: true }),
        mk({ id: "clip-locked", shotNo: 3, canPreview: false, canAdopt: false, adoptUnavailableReason: "这段还在转码，稍后可在电脑上采用。" }),
      ] },
    ] } };
    return { result: { document: { id, title: "周末", mine: true, shared: true, collaborationShared: true,
      chapters: [], images: [], media: [] } } };
  } } };
  const p = await page();
  p.data.sharedToken = token;
  await p.read(id);
  await new Promise(resolve => setImmediate(resolve));
  const clips = p.data.videoReview.tracks[0].clips;
  // 有事实摘要就用它；没有就按原分类词加镜号，不凭空编。
  assert.equal(clips.find((c: any) => c.id === "clip-fact").label, "移动了第 2 镜");
  assert.equal(clips.find((c: any) => c.id === "clip-plain").label, "修改视频片段");
  // 服务端说不让预览/采用就照办，并显示它给的中文原因。
  const locked = clips.find((c: any) => c.id === "clip-locked");
  assert.equal(locked.canPreview, false);
  assert.equal(locked.canAdopt, false);
  assert.match(locked.adoptNote, /转码/);
  // 没给这两项时保持可点，绝不能凭空禁用。
  assert.equal(clips.find((c: any) => c.id === "clip-plain").canPreview, true);
  assert.equal(clips.find((c: any) => c.id === "clip-plain").adoptNote, "");
});
