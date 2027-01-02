import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { mailboxBody } = require("../cloudfunctions/drinkingTimeBridge/mailbox.js");

const WEB_REF = "story-web-42-" + "a".repeat(32);

test("drinkingTimeBridge allows workspace delete only for strict story-web refs and no extra fields", () => {
  const ctx = { APPID: "wxTest", OPENID: "user_1" };
  const body = mailboxBody({ action: "mailboxWorkspace", command: { op: "delete", ref: WEB_REF } }, ctx);
  assert.deepEqual(body.command, { op: "delete", ref: WEB_REF });

  assert.throws(() => mailboxBody({ action: "mailboxWorkspace", command: { op: "delete", ref: "story-native-1" } }, ctx), /invalid_input/);
  assert.throws(() => mailboxBody({ action: "mailboxWorkspace", command: { op: "delete", ref: WEB_REF, extra: true } }, ctx), /invalid_input/);
  assert.throws(() => mailboxBody({ action: "mailboxWorkspace", command: { op: "delete" } }, ctx), /invalid_input/);
});

test("stories and index templates wire long-press management with zero net new buttons", () => {
  const storiesWxml = readFileSync("miniprogram/pages/stories/stories.wxml", "utf8");
  const indexWxml = readFileSync("miniprogram/pages/index/index.wxml", "utf8");

  assert.match(storiesWxml, /bindlongpress="openBookMenu"/);
  assert.match(storiesWxml, /长按书脊管理/);
  assert.doesNotMatch(storiesWxml, /<button wx:if="\{\{!item\.web/);
  assert.match(storiesWxml, /<button wx:if="\{\{!item\.shared\}\}" class="story-delete" data-key="\{\{item\.key\}\}" bindtap="deleteSelectedStory"/);

  assert.match(indexWxml, /bindlongpress="openCoverMenu"/);
  assert.match(indexWxml, /长按管理/);

  // Count buttons stays unchanged (stories.wxml had 20, index.wxml stays at 13)
  const storiesButtons = (storiesWxml.match(/<button\b/g) || []).length;
  const indexButtons = (indexWxml.match(/<button\b/g) || []).length;
  assert.equal(storiesButtons, 20, `unexpected stories.wxml button count: ${storiesButtons}`);
  assert.equal(indexButtons, 13, `unexpected index.wxml button count: ${indexButtons}`);
});

async function loadPage(name: "stories" | "index") {
  let definition: Record<string, any> | undefined;
  const previous = (globalThis as any).Page;
  (globalThis as any).Page = (config: Record<string, any>) => { definition = config; };
  try {
    await import(`../miniprogram/pages/${name}/${name}.ts`);
  } finally {
    (globalThis as any).Page = previous;
  }
  assert.ok(definition);
  const page: Record<string, any> = { ...definition, data: structuredClone(definition.data) };
  page.setData = (patch: Record<string, unknown>, cb?: () => void) => {
    Object.assign(page.data, patch);
    cb?.();
  };
  return page;
}

test("stories long-press menu supports web story actions, permanent delete, and suppresses following tap", async () => {
  const prevWx = (globalThis as any).wx;
  const calls: Array<{ kind: string; payload: any }> = [];
  let sheetHandler: any;
  let modalHandler: any;
  (globalThis as any).wx = {
    getStorageSync: () => undefined,
    setStorageSync: () => {},
    removeStorageSync: () => {},
    showActionSheet: (opts: any) => { calls.push({ kind: "sheet", payload: opts.itemList }); sheetHandler = opts; },
    showModal: (opts: any) => { calls.push({ kind: "modal", payload: opts }); modalHandler = opts; },
    showToast: (opts: any) => { calls.push({ kind: "toast", payload: opts.title }); },
    navigateTo: (opts: any) => { calls.push({ kind: "nav", payload: opts.url }); },
    cloud: {
      callFunction: async (opts: any) => {
        calls.push({ kind: "cloud", payload: opts });
        return { result: { status: "ok" } };
      },
    },
  };
  try {
    const page = await loadPage("stories");
    page.roomSnapshot = { members: [], contributions: [], stories: [] };
    page.webSnapshot = { books: [{ ref: WEB_REF, title: "测试网页书", updatedAt: "2027-01-02T00:00:00.000Z" }] };
    page.webStale = false;
    page.data.stories = [{
      storyId: "", coverImageId: "", spineArtUrl: "", key: WEB_REF,
      title: "测试网页书", bookTitle: "测试网页书", label: "网页作品", excerpt: "",
      memoryCount: 0, writingMode: "objective", chapterCount: 0, manuscriptMemberId: "",
      web: true, updatedAt: "2027-01-02T00:00:00.000Z",
    }];

    page.openBookMenu({ currentTarget: { dataset: { key: WEB_REF } } });
    assert.deepEqual(calls.find(c => c.kind === "sheet")?.payload, ["打开本书", "查看成片", "删除网页作品"]);

    // Immediate tap after longpress is suppressed
    await page.openStory({ currentTarget: { dataset: { key: WEB_REF } } });
    assert.equal(calls.filter(c => c.kind === "nav").length, 0);

    // Choose "删除网页作品"
    sheetHandler.success({ tapIndex: 2 });
    await new Promise(resolve => setTimeout(resolve, 0));
    const modal = calls.find(c => c.kind === "modal")?.payload;
    assert.equal(modal.confirmText, "永久删除");
    assert.match(modal.content, /永久移除/);

    // Confirm delete
    await modalHandler.success({ confirm: true });
    assert.ok(calls.some(c => c.kind === "cloud" && c.payload.data.command.op === "delete" && c.payload.data.command.ref === WEB_REF));
    assert.equal(page.data.stories.length, 0);
    assert.ok(calls.some(c => c.kind === "toast" && c.payload === "已删除网页作品"));

    // Shared book shows only open action and cannot be deleted
    page.data.stories = [{
      storyId: "", coverImageId: "", spineArtUrl: "", key: "shared:fam-1:story-9",
      title: "亲友故事", bookTitle: "亲友故事", label: "Jane分享 · 2 章", excerpt: "",
      memoryCount: 0, writingMode: "objective", chapterCount: 2, manuscriptMemberId: "",
      shared: true, sharedFamilyId: "fam-1", sharedStoryId: "story-9", updatedAt: "2027-01-02T00:00:00.000Z",
    }];
    calls.length = 0;
    page.openBookMenu({ currentTarget: { dataset: { key: "shared:fam-1:story-9" } } });
    assert.deepEqual(calls.find(c => c.kind === "sheet")?.payload, ["打开亲友故事"]);
    await page.deleteSelectedStory({ currentTarget: { dataset: { key: "shared:fam-1:story-9" } } });
    assert.equal(calls.filter(c => c.kind === "modal").length, 0);
  } finally {
    (globalThis as any).wx = prevWx;
  }
});

test("home cover long-press menu ignores loose placeholder and handles web cover", async () => {
  const prevWx = (globalThis as any).wx;
  const sheets: string[][] = [];
  (globalThis as any).wx = {
    getStorageSync: () => undefined,
    setStorageSync: () => {},
    showActionSheet: (opts: any) => { sheets.push(opts.itemList); },
  };
  try {
    const page = await loadPage("index");
    page.data.bookSlides = [
      { key: "loose", title: "先随便聊聊", subtitle: "", storyTitle: "", storyKey: "", storyId: "", manuscriptMemberId: "", coverImageId: "", coverUrl: "", memoryCount: 0, chapterCount: 0, peopleCount: 0 },
      { key: WEB_REF, title: "网页书", subtitle: "", storyTitle: "", storyKey: "", storyId: WEB_REF, manuscriptMemberId: "", coverImageId: "", coverUrl: "", web: true, memoryCount: 0, chapterCount: 0, peopleCount: 0 },
    ];

    page.openCoverMenu({ currentTarget: { dataset: { key: "loose" } } });
    assert.equal(sheets.length, 0);

    page.openCoverMenu({ currentTarget: { dataset: { key: WEB_REF } } });
    assert.deepEqual(sheets[0], ["打开本书", "查看成片", "删除网页作品"]);
  } finally {
    (globalThis as any).wx = prevWx;
  }
});
