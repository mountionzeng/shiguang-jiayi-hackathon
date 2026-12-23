import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import ts from "typescript";

const filename = resolve("miniprogram/pages/book/book.ts");
const nativeRequire = createRequire(filename);
const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function setup() {
  const navigations: string[] = [];
  const actionSheets: string[][] = [];
  const loadOptions: unknown[] = [];
  const appends: Array<{ memory: any; options: unknown }> = [];
  const storage = new Map<string, any>();
  const toasts: string[] = [];
  const state: any = {
    members: [{ id: "owner", name: "我", relation: "自己", avatarText: "我", role: "owner" }],
    contributions: [],
  };
  let definition: any;
  vm.runInNewContext(compiled, {
    exports: {},
    Page: (value: any) => { definition = value; },
    require: (name: string) => {
      const value = nativeRequire(name);
      if (name.endsWith("/services/roomRepository")) return {
        ...value,
        loadRoomStateRemoteFirst: async (options?: unknown) => { loadOptions.push(options); return state; },
        appendContributionRemoteFirst: async (memory: any, options?: unknown) => {
          appends.push({ memory, options });
          return { ...state, contributions: [memory] };
        },
      };
      return value;
    },
    wx: {
      showToast: ({ title }: { title: string }) => toasts.push(title),
      showActionSheet: ({ itemList, success }: { itemList: string[]; success?: (r: { tapIndex: number }) => void }) => {
        actionSheets.push(itemList); success?.({ tapIndex: 0 });
      },
      navigateTo: ({ url }: { url: string }) => navigations.push(url),
      getStorageSync: (key: string) => storage.get(key),
      setStorageSync: (key: string, value: any) => storage.set(key, value),
      hideKeyboard: () => undefined,
      getWindowInfo: () => ({ windowHeight: 800, screenHeight: 800, windowWidth: 400 }),
    },
    console, setTimeout, clearTimeout,
  }, { filename });
  assert.ok(definition, "book page definition should be captured");
  const page: any = { ...definition, data: { ...definition.data },
    setData(patch: Record<string, unknown>) { Object.assign(this.data, patch); } };
  return { page, state, navigations, actionSheets, loadOptions, appends, storage, toasts };
}

function article() {
  return {
    title: "萍", content: [{ blockId: "b1", text: "第一段" }, { blockId: "b2", text: "第二段" }],
    layout: { pages: [{ modules: [{ id: "m1", kind: "text", bind: { blockId: "b1" } }] }] },
  };
}
function basePage(page: any) {
  page.data.article = article();
  page.data.storyId = "story-dai";
  page.data.memberId = "owner";
  page.data.editTitle = "岱";
  page.activeChapterId = "chapter-ping";
  page.chapters = [{ id: "chapter-ping", title: "萍", content: [], memoryIds: [] }];
}

test("定位键带块 id：同一章换一段就是另一层对话", () => {
  const { page } = setup();
  basePage(page);
  page.articleChatModuleId = "m1";
  const key1 = page.xiaoyiContextKey(), chat1 = page.articleChatKey();
  page.articleChatModuleId = "m2";
  const key2 = page.xiaoyiContextKey(), chat2 = page.articleChatKey();
  assert.match(key1, /m1$/);
  assert.match(key2, /m2$/);
  assert.notEqual(key1, key2);
  assert.notEqual(chat1, chat2);
  page.data.article = undefined;
  assert.match(page.xiaoyiContextKey(), /:$/, "写作态不带块 id");
});

test("换段后旧聊天与旧草稿不再串到新段，切回去还在", () => {
  const { page } = setup();
  basePage(page);
  page.ensureArticleConversation = () => ({ items: [], running: false, paused: false });
  page.articleChatModuleId = "m1";
  page.articleChatLoadedKey = page.articleChatKey();
  page.data.xiaoyiMessages = [{ id: "x1", kind: "answer", text: "A 段的话" }];
  page.data.xiaoyiDraftText = "A 段的稿";
  assert.equal(page.saveArticleChat(), true);

  page.articleChatModuleId = "m2";
  page.restoreArticleChat();
  assert.equal(page.data.xiaoyiMessages.length, 0, "换段后聊天清空");
  assert.equal(page.data.xiaoyiDraftText, "", "换段后草稿清空");

  page.articleChatModuleId = "m1";
  page.restoreArticleChat();
  assert.equal(page.data.xiaoyiMessages[0].text, "A 段的话", "切回原段对话还在");
  assert.equal(page.data.xiaoyiDraftText, "A 段的稿");
});

test("选中的块已失效时如实写「没定位到」，并按整章正文聊", async () => {
  const { page } = setup();
  basePage(page);
  page.articleChatModuleId = "m-gone";
  assert.equal(page.xiaoyiContextText(), "第一段\n第二段", "不再把上下文变成空白");
  page.data.xiaoyiOpen = true;
  page.data.view = "chapter";
  await page.captureXiaoyiContext();
  assert.equal(page.data.xiaoyiSelectionLabel, "没定位到，会按整章聊");
  assert.equal(page.data.xiaoyiWelcome, '', '开场不写成面板上一行固定的字');
  const opening = page.data.xiaoyiMessages;
  assert.equal(opening.length, 1, '一句话说完，开场只有一条对话气泡');
  assert.equal(opening[0].label, '小忆');
  assert.equal(opening.some((item: any) => item.label === '每日一问'), false, '不挂与文本无关的标题');
  assert.doesNotMatch(opening.map((item: any) => item.text).join('\n'), /第一段/, '开场不再复读正文原句');
  assert.match(opening[0].text, /写到这里，/, '认不出主题时也贴着刚写下的这段');
  assert.equal((String(opening[0].text).match(/[？?]/g) || []).length, 1, '只问一句');
  assert.ok(opening[0].text.length > 0, '接着触发每日一问');
});

test("「存为记忆」补上精确溯源，且读写都走窄视图", async () => {
  const { page, loadOptions, appends } = setup();
  basePage(page);
  page.articleChatModuleId = "m1";
  page.xiaoyiConversation = [{ role: "user", text: "一段新回忆" }];
  await page.saveArticleChatMemory();
  assert.equal(appends.length, 1);
  const memory = appends[0].memory;
  assert.equal(memory.sourceArticleId, "story-dai");
  assert.equal(memory.sourceChapterId, "chapter-ping");
  assert.equal(memory.sourceBlockId, "m1");
  assert.deepEqual(JSON.parse(JSON.stringify(loadOptions)), [{ view: "memories" }]);
  assert.deepEqual(JSON.parse(JSON.stringify(appends[0].options)), { view: "memories" });
});

test("存成功后同一个菜单项变成「放回《…》· 章名」，菜单项数量不增加", async () => {
  const { page, actionSheets } = setup();
  basePage(page);
  page.ensureArticleConversation = () => ({ items: [], running: false, paused: false });
  page.organizeXiaoyiAnswer = () => undefined;
  await page.openXiaoyiActions();
  const firstState = actionSheets[0];
  assert.ok(firstState.includes("存为记忆"));
  page.xiaoyiSavedMemoryId = "memory-1";
  page.xiaoyiSavedStoryId = "story-dai";
  page.xiaoyiSavedChapterId = "chapter-ping";
  page.xiaoyiSavedLabel = "《岱》· 萍";
  await page.openXiaoyiActions();
  assert.equal(actionSheets.length, 2);
  assert.ok(actionSheets[1].includes("放回《岱》· 萍"));
  assert.ok(!actionSheets[1].includes("存为记忆"));
  assert.equal(actionSheets[1].length, firstState.length, "菜单项数量不增加");
});

test("放回原文带书、章、记忆 id 打开归纳面板，默认就是原章", () => {
  const { page, navigations } = setup();
  basePage(page);
  page.xiaoyiSavedMemoryId = "memory-1";
  page.xiaoyiSavedStoryId = "story-dai";
  page.xiaoyiSavedChapterId = "chapter-ping";
  page.placeXiaoyiMemoryBack();
  assert.equal(navigations[0],
    "/pages/book/book?memoryIds=memory-1&storyId=story-dai&chapterId=chapter-ping");
  assert.equal(page.xiaoyiSavedMemoryId, "", "跳走后不留滞留状态");
  const wxml = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  assert.doesNotMatch(wxml, /placeXiaoyiMemoryBack/, "没有为新功能新增按钮或绑定");
});

test("换一段就收起「放回」第二态，避免把上一段的回忆放回错位置", async () => {
  const { page } = setup();
  basePage(page);
  page.closeArticleMediaPanel = () => undefined;
  page.xiaoyiSavedMemoryId = "memory-1";
  await page.onArticleModuleSelected({ detail: { id: "m1" } });
  assert.equal(page.articleChatModuleId, "m1");
  assert.equal(page.xiaoyiSavedMemoryId, "");
  assert.equal(page.data.xiaoyiSelectionLabel, "已定位到当前文字");
});

test("归纳面板仍默认「保留原文插入 + 章末追加」", () => {
  const source = readFileSync("miniprogram/pages/book/book.ts", "utf8");
  assert.match(source, /organizeMethod: "insert", insertionPoint: "end"/);
  assert.match(source, /organizeTarget: requestedChapter\?\.id/);
});
