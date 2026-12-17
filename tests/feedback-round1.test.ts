import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import ts from "typescript";

/** 加载页面定义（与 article-memory-loop.test.ts 相同的 vm 方式），桩掉不需要的页面方法。 */
function pageDefinition(filename: string, toasts: string[], navigations: string[]) {
  const absolute = resolve(filename);
  const nativeRequire = createRequire(absolute);
  const compiled = ts.transpileModule(readFileSync(absolute, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  let definition: any;
  vm.runInNewContext(compiled, {
    exports: {},
    Page: (value: any) => { definition = value; },
    require: (name: string) => nativeRequire(name),
    wx: {
      showToast: ({ title }: { title: string }) => toasts.push(title),
      showActionSheet: ({ success }: { success?: (result: { tapIndex: number }) => void }) => success?.({ tapIndex: 0 }),
      navigateTo: ({ url }: { url: string }) => navigations.push(url),
      redirectTo: ({ url }: { url: string }) => navigations.push(url),
      getWindowInfo: () => ({ windowHeight: 800, windowWidth: 390, screenHeight: 800, statusBarHeight: 0 }),
      getMenuButtonBoundingClientRect: () => undefined,
      setStorageSync: () => undefined,
      getStorageSync: () => undefined,
    },
    console, setTimeout, clearTimeout,
  }, { filename: absolute });
  assert.ok(definition, `${filename} should register a Page`);
  const page: any = { ...definition, data: { ...definition.data } };
  page.setData = (update: Record<string, unknown>) => Object.assign(page.data, update);
  return page;
}

function setup() {
  const toasts: string[] = [];
  const navigations: string[] = [];
  return { toasts, navigations, book: () => pageDefinition("miniprogram/pages/book/book.ts", toasts, navigations),
    interview: () => pageDefinition("miniprogram/pages/interview/interview.ts", toasts, navigations) };
}

test("键盘收起：窗口高度回升和 0 值回调都会清掉滞留的 keyboardHeight 并恢复满屏高度", () => {
  const { book } = setup();
  const page = book();
  page.fullWindowHeight = 800;
  page.windowWidth = 390;
  page.lastWindowHeight = 500; // 键盘弹起时记录到的可用高度
  page.data.keyboardHeight = 300;
  page.data.viewportHeight = 500;

  page.onResize({ size: { windowWidth: 390, windowHeight: 800 } });
  assert.equal(page.data.keyboardHeight, 0, "收起键盘后不保留弹起时的高度");
  assert.equal(page.data.viewportHeight, 800, "视口高度回到完整窗口高度");

  // 另一条通道：onKeyboardHeightChange 正常回调 0 值。
  page.data.keyboardHeight = 300;
  page.data.viewportHeight = 500;
  page.onKeyboardHeight({ detail: { height: 0 } });
  assert.equal(page.data.keyboardHeight, 0);
  assert.equal(page.data.viewportHeight, 800);

  const wxml = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  assert.match(wxml, /keyboardHeight && viewportHeight \? viewportHeight \+ 'px' : '100%'/,
    "键盘收起时写作页用 100%，不再依赖可能滞后的 viewportHeight");
});

test("选段后「拆成新记忆」可见且有反馈：点选文字模块即浮出操作条，点击直接拆该段", async () => {
  const { book, toasts } = setup();
  const page = book();
  const chapter = {
    id: "chapter-1", title: "这一章",
    content: [{ blockId: "blk-1", text: "傍晚院子里有饭菜香。" }],
    layout: { pages: [{ modules: [{ id: "text-blk-1", kind: "text", bind: { blockId: "blk-1" } }] }] },
  };
  page.data.article = chapter;
  page.data.view = "chapter";
  page.closeArticleMediaPanel = () => undefined;
  page.captureXiaoyiContext = async () => undefined;
  const saved: string[] = [];
  page.saveExcerptAsMemory = async (text: string) => { saved.push(text); };

  await page.onArticleModuleSelected({ detail: { id: "text-blk-1" } });
  assert.equal(page.data.excerptText, "傍晚院子里有饭菜香。");
  assert.equal(page.data.excerptModuleId, "text-blk-1");

  await page.openMemorySelection();
  assert.deepEqual(saved, ["傍晚院子里有饭菜香。"], "浮出的操作条直接拆所选段落");

  // 没有选段且编辑器未就绪时给明确提示，不再静默返回。
  page.data.excerptText = "";
  page.editorContext = undefined;
  page.data.editorReady = false;
  await page.openMemorySelection();
  assert.ok(toasts.some(title => title.includes("编辑器还没准备好")), "静默失败改为有提示");

  page.data.saving = true;
  toasts.length = 0;
  await page.openMemorySelection();
  assert.ok(toasts.some(title => title.includes("正在保存")));

  const wxml = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  assert.match(wxml, /excerpt-action-bar/);
  assert.match(wxml, /catchtouchstart="openMemorySelection"/);
  const wxss = readFileSync("miniprogram/pages/book/book.wxss", "utf8");
  assert.match(wxss, /\.excerpt-action-bar/);
});

test("从某一章发起访谈会带上原书与原章，成文去向由用户选择", () => {
  const { book, navigations } = setup();
  const page = book();
  page.data.storyId = "story-origin";
  page.data.view = "chapter";
  page.activeChapterId = "chapter-origin";
  page.chapters = [{ id: "chapter-origin", title: "第一章" }];
  page.startInterview();
  assert.equal(navigations[0],
    "/pages/interview/interview?storyId=story-origin&chapterId=chapter-origin&chapterTitle=" + encodeURIComponent("第一章"));
});

test("访谈页完成按钮先问去向，草稿不再自动新建一本书", () => {
  const { interview } = setup();
  const page = interview();
  assert.equal(typeof page.chooseArticleDestination, "function");
  assert.equal(typeof page.publishAndFinish, "function");
  const source = readFileSync("miniprogram/pages/interview/interview.ts", "utf8");
  assert.match(source, /finishArticle\(\) \{ return this\.chooseArticleDestination\(\); \}/);
  assert.doesNotMatch(source, /try \{await this\.publishStory\(\);wx\.showToast\(\{title:"故事已保存到人生之书"/,
    "composeArticle 不再自动建书");
  const wxml = readFileSync("miniprogram/pages/interview/interview.wxml", "utf8");
  assert.match(wxml, /完成 · 选择去向/);
  assert.match(wxml, /再决定放进哪本书/);
});
