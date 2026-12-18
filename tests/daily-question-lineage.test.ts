import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import ts from "typescript";

/** 加载页面定义，桩掉不需要的原生能力（与 feedback-round1.test.ts 相同的 vm 方式）。 */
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
      getStorageSync: () => undefined,
      setStorageSync: () => undefined,
      removeStorageSync: () => undefined,
      getWindowInfo: () => ({ windowHeight: 800, windowWidth: 390, screenHeight: 800, statusBarHeight: 0 }),
      getMenuButtonBoundingClientRect: () => undefined,
      setNavigationBarTitle: () => undefined,
      enableAlertBeforeUnload: () => undefined,
      disableAlertBeforeUnload: () => undefined,
      onKeyboardHeightChange: () => undefined,
      offKeyboardHeightChange: () => undefined,
      onNetworkStatusChange: () => undefined,
      offNetworkStatusChange: () => undefined,
    },
    console, setTimeout, clearTimeout,
  }, { filename: absolute });
  assert.ok(definition, `${filename} should register a Page`);
  const page: any = { ...definition, data: { ...definition.data } };
  page.setData = (update: Record<string, unknown>) => Object.assign(page.data, update);
  return page;
}

/** 一本虚构的书，两章；每日一问锚定的记忆写在第二章。 */
function bookState() {
  return {
    stories: [{ id: "story-fictional", title: "虚构的书", currentRevisionId: "revision-fictional" }],
    manuscriptRevisions: [{ id: "revision-fictional", storyId: "story-fictional", draft: {
      title: "虚构的书",
      chapters: [
        { id: "chapter-one", title: "第一章", memoryIds: ["memory-one"], content: [] },
        { id: "chapter-two", title: "第二章", memoryIds: ["memory-two"], content: [] },
      ],
    } }],
  };
}

function setup() {
  const toasts: string[] = [];
  const navigations: string[] = [];
  return {
    toasts, navigations,
    index: () => pageDefinition("miniprogram/pages/index/index.ts", toasts, navigations),
    interview: () => pageDefinition("miniprogram/pages/interview/interview.ts", toasts, navigations),
    book: () => pageDefinition("miniprogram/pages/book/book.ts", toasts, navigations),
  };
}

test("每日一问的推荐追问带着锚定记忆所在的书和章进聊天", () => {
  const { index, navigations } = setup();
  const page = index();
  page.roomSnapshot = bookState();
  Object.assign(page.data, {
    storyId: "story-fictional", recommendedSourceId: "memory-two",
    recommendedStoryTitle: "虚构的书", recommendedQuestion: "那天后来呢？", recommendedDimension: "时间",
    dailyAi: true,
  });
  page.continueRecommendedQuestion();
  const url = navigations[0] ?? "";
  const query = new URLSearchParams(url.split("?")[1]);
  assert.equal(query.get("sourceId"), "memory-two");
  assert.equal(query.get("storyId"), "story-fictional");
  assert.equal(query.get("chapterId"), "chapter-two", "应定位到锚定记忆所在的那一章");
  assert.equal(query.get("chapterTitle"), "第二章");
});

test("没有锚定记忆时，首页的每日一问也带着当前书的最后一章", () => {
  const { index, navigations } = setup();
  const page = index();
  page.roomSnapshot = bookState();
  Object.assign(page.data, {
    storyId: "story-fictional", currentStoryTitle: "虚构的书", recommendedSourceId: "",
    dailyQuestion: "今天想聊点什么？",
  });
  page.startCurrentStory();
  const query = new URLSearchParams((navigations[0] ?? "").split("?")[1]);
  assert.equal(query.get("storyTitle"), "虚构的书");
  assert.equal(query.get("storyId"), "story-fictional");
  assert.equal(query.get("chapterId"), "chapter-two", "降级到这本书的最后一章，追加到章末");
});

test("找不到书时不塞入定位，保持原有跳转", () => {
  const { index, navigations } = setup();
  const page = index();
  page.roomSnapshot = { stories: [], manuscriptRevisions: [] };
  Object.assign(page.data, {
    storyId: "", currentStoryTitle: "", recommendedSourceId: "", dailyQuestion: "今天想聊点什么？",
  });
  page.startCurrentStory();
  assert.equal(navigations[0],
    "/pages/interview/interview?memoryType=memoir&question=" + encodeURIComponent("今天想聊点什么？"));
});

test("整理成文的第一去向是「放回原书原章，作为补充」，且直接打开那本书", async () => {
  const { interview, navigations } = setup();
  const page = interview();
  Object.assign(page, {
    sourceStoryId: "story-fictional", sourceStoryTitle: "虚构的书",
    sourceChapterId: "chapter-two", sourceChapterTitle: "第二章",
    writingSession: { rootMemoryId: "memory-fresh", canWrite: true },
  });
  page.data.draftText = "虚构的一段回忆";
  page.ensureSession = async () => undefined;
  page.persistSession = async () => undefined;
  await page.chooseArticleDestination();
  const url = navigations[0] ?? "";
  const query = new URLSearchParams(url.split("?")[1]);
  assert.equal(query.get("articleSession"), "memory-fresh");
  assert.equal(query.get("storyId"), "story-fictional");
  assert.equal(query.get("chapterId"), "chapter-two");
  assert.equal(query.get("chapterTitle"), "第二章");
  const source = readFileSync("miniprogram/pages/interview/interview.ts", "utf8");
  assert.match(source, /作为补充/, "去向文案要说明这是回到原处补充，而不是又新建内容");
});

test("书籍页把目标章的插入方式固定在「章节末尾」，原文与照片不重写", () => {
  const { book } = setup();
  const page = book();
  page.chapters = [{ id: "chapter-two", title: "第二章", content: [{ text: "原有正文。\n" }] }];
  page.updateOrganizeTarget("chapter-two");
  assert.equal(page.data.organizeTarget, "chapter-two");
  assert.equal(page.data.organizeMethod, "insert");
  assert.equal(page.data.insertionPoint, "end");
  assert.match(page.data.organizeOriginal, /原有正文/, "预览前保留原章节正文基线");
});
