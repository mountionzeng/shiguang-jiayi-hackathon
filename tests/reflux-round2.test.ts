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

function setup(contributions: any[] = []) {
  const navigations: string[] = [];
  const loadOptions: unknown[] = [];
  const actionSheets: string[][] = [];
  const toasts: string[] = [];
  const state: any = {
    members: [{ id: "owner", name: "我", relation: "自己", avatarText: "我", role: "owner" }],
    contributions,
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
      };
      return value;
    },
    wx: {
      showToast: ({ title }: { title: string }) => toasts.push(title),
      showActionSheet: ({ itemList, success }: { itemList: string[]; success?: (r: { tapIndex: number }) => void }) => {
        actionSheets.push(itemList); success?.({ tapIndex: 0 });
      },
      navigateTo: ({ url }: { url: string }) => navigations.push(url),
      hideKeyboard: () => undefined,
      setStorageSync: () => undefined,
      getStorageSync: () => undefined,
    },
    console, setTimeout, clearTimeout,
  }, { filename });
  assert.ok(definition, "book page definition should be captured");
  const page: any = { ...definition, data: { ...definition.data },
    setData(patch: Record<string, unknown>) { Object.assign(this.data, patch); } };
  return { page, state, navigations, loadOptions, actionSheets, toasts };
}

const memory = (id: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
  id, createdAt, text: "一段文字", title: "标题", scope: "personal", visibility: "private",
  authorMemberId: "owner", ...extra,
});

test("「加入记忆」按时间倒序，刚从文章拆出的记忆排在最前并带上出处标记", async () => {
  const { page, loadOptions } = setup([
    memory("memory-old", "2026-09-22T10:55:42.159Z"),
    memory("memory-excerpt", "2026-12-17T13:39:48.190Z", { sourceArticleId: "story-x", sourceChapterId: "ch-x" }),
    memory("memory-mid", "2026-12-16T06:41:13.542Z"),
  ]);
  page.data.article = { title: "章", content: [] };
  await page.openArticleMemories();
  assert.deepEqual(page.data.articleMemoryRows.map((row: any) => row.id),
    ["memory-excerpt", "memory-mid", "memory-old"], "新拆的摘录不再沉在列表末尾");
  assert.equal(page.data.articleMemoryRows[0].tag, "刚从文章拆出");
  assert.equal(page.data.articleMemoryRows[1].tag, "");
  assert.deepEqual(JSON.parse(JSON.stringify(loadOptions)), [{ view: "memory-sources" }]);
});

test("拆成新记忆后浮条变成「放进别的书的一章」，直达可选书/选章/新开一章的面板", () => {
  const { page, navigations } = setup();
  page.data.article = { title: "章", content: [] };
  page.data.excerptText = "一段文字";
  page.data.excerptSavedId = "memory-2475919452-14y3joc";
  page.onExcerptAction();
  assert.equal(navigations[0], "/pages/book/book?memoryIds=" + encodeURIComponent("memory-2475919452-14y3joc"));
  assert.equal(page.data.excerptSavedId, "", "跳走后不留滞留状态");
  assert.equal(page.data.excerptText, "");

  // 未拆之前仍是原来的「拆成新记忆」通道。
  let opened = 0;
  page.openMemorySelection = () => { opened += 1; };
  page.data.excerptText = "另一段";
  page.onExcerptAction();
  assert.equal(opened, 1);
});

test("正文页 ⋯ 里也能新建章节，只有一章的书不必先找到目录", () => {
  const { page } = setup();
  const actions: string[] = [];
  page.selectTool = (event: any) => { actions.push(event.currentTarget.dataset.action); };
  page.data.article = { title: "章", content: [] };
  page.data.view = "chapter";
  page.showMore();
  assert.equal(page.data.moreOpen, true, "打开自定义菜单而不是系统选项单");
  const labels = (page.data.moreActions as Array<{ label: string }>).map(item => item.label);
  assert.ok(labels.includes("新建章节"));
  page.runMoreMenu({ currentTarget: { dataset: { action: "new-chapter" } } });
  assert.equal(page.data.moreOpen, false, "选完就收起");
  assert.equal(actions[0], "new-chapter");
});

test("草稿与正文不匹配时，提示明确指向跨书放置的去路", async () => {
  const { page } = setup();
  page.data.article = { title: "章", content: [] };
  page.articleDraftBasis = "old";
  await page.useXiaoyiDraft();
  assert.match(page.data.xiaoyiStatus, /放进别的书的一章/);
});

test("放入书稿链路改用 home 窄视图，不再触发全量 state 超时", () => {
  const source = readFileSync("miniprogram/pages/book/book.ts", "utf8");
  assert.match(source, /let state = await loadRoomStateRemoteFirst\(\{view:"home"\}\)/);
  assert.match(source, /linkStoryMemories\(story, memoryIds, undefined, \{view:"home"\}\)/);
  assert.match(source, /const latest = await loadRoomStateRemoteFirst\(\{view:"home"\}\)/);
  assert.doesNotMatch(source, /const state = await loadRoomStateRemoteFirst\(\);\n\s*const currentFingerprint/);
  const wxml = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  assert.match(wxml, /放进别的书的一章/);
  assert.match(wxml, /class="memory-tag"/);
  const wxss = readFileSync("miniprogram/pages/book/book.wxss", "utf8");
  assert.match(wxss, /\.memory-tag/);
});
