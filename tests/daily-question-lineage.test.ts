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
    contributions: [],
    manuscriptRevisions: [{ id: "revision-fictional", storyId: "story-fictional", draft: {
      title: "虚构的书",
      chapters: [
        { id: "chapter-one", title: "第一章", memoryIds: ["memory-one"], content: [{ text: "壮壮是一只非常好的小猫。" }] },
        { id: "chapter-two", title: "第二章", memoryIds: ["memory-two"], content: [{ text: "那天下着雨，我们聊了很久。" }] },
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

test("没有锚点也没有记忆归属时，绝不猜最后一章", () => {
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
  assert.equal(query.get("chapterId"), null, "定位不确定时只带书，让用户自己选章");
});

test("题目出自第一章正文时定位到第一章，不再落到最后一章", () => {
  const { index, navigations } = setup();
  const page = index();
  page.roomSnapshot = bookState();
  // 云端对章节正文出的题：sourceId 为空、anchor 是该章里的逐字原文。
  Object.assign(page.data, {
    storyId: "story-fictional", currentStoryTitle: "虚构的书", recommendedSourceId: "",
    dailyQuestion: "壮壮除了有自己的性格又不烦人，这份好还有别的体现吗？", dailyAi: true,
  });
  page.dailyQuestionAnchor = "壮壮是一只非常好的小猫";
  page.startCurrentStory();
  const query = new URLSearchParams((navigations[0] ?? "").split("?")[1]);
  assert.equal(query.get("chapterId"), "chapter-one", "问题来自哪一章就回哪一章");
  assert.equal(query.get("chapterTitle"), "第一章");
});

test("章节正文出的题在追问入口也带着原章定位", () => {
  const { index, navigations } = setup();
  const page = index();
  page.roomSnapshot = bookState();
  Object.assign(page.data, {
    storyId: "story-fictional", recommendedSourceId: "", recommendedStoryTitle: "虚构的书",
    recommendedQuestion: "壮壮是怎么来到你身边的？", recommendedDimension: "event", dailyAi: true,
  });
  page.dailyQuestionAnchor = "壮壮是一只非常好的小猫";
  page.continueRecommendedQuestion();
  const query = new URLSearchParams((navigations[0] ?? "").split("?")[1]);
  assert.equal(query.get("chapterId"), "chapter-one");
});

test("锚点在多个章节都出现时不猜章节", () => {
  const { index, navigations } = setup();
  const page = index();
  const state = bookState();
  state.manuscriptRevisions[0].draft.chapters[1].content = [{ text: "壮壮是一只非常好的小猫，后来也很乖。" }];
  page.roomSnapshot = state;
  Object.assign(page.data, {
    storyId: "story-fictional", currentStoryTitle: "虚构的书", recommendedSourceId: "",
    dailyQuestion: "今天想聊点什么？", dailyAi: true,
  });
  page.dailyQuestionAnchor = "壮壮是一只非常好的小猫";
  page.startCurrentStory();
  const query = new URLSearchParams((navigations[0] ?? "").split("?")[1]);
  assert.equal(query.get("chapterId"), null, "多处命中说明不确定，交给用户选");
});

test("题目依据某段记忆时以该记忆的章级归属为准，不被同文他章带偏", () => {
  const { index, navigations } = setup();
  const page = index();
  const state = bookState();
  state.manuscriptRevisions[0].draft.chapters[0].content = [{ text: "那天下着雨，我们聊了很久。" }];
  page.roomSnapshot = state;
  Object.assign(page.data, {
    storyId: "story-fictional", recommendedSourceId: "memory-two", recommendedStoryTitle: "虚构的书",
    recommendedQuestion: "那天下雨之后呢？", recommendedDimension: "time", dailyAi: true,
  });
  page.dailyQuestionAnchor = "那天下着雨，我们聊了很久";
  page.continueRecommendedQuestion();
  const query = new URLSearchParams((navigations[0] ?? "").split("?")[1]);
  assert.equal(query.get("chapterId"), "chapter-two", "锚定记忆明确属于第二章，不能落到文字同样出现的第一章");
});

test("本地题库不沿用上一道 AI 题的锚点", () => {
  const { index, navigations } = setup();
  const page = index();
  page.roomSnapshot = bookState();
  Object.assign(page.data, {
    storyId: "story-fictional", currentStoryTitle: "虚构的书", recommendedSourceId: "",
    dailyQuestion: "今天想聊点什么？",
  });
  page.dailyQuestionAnchor = "壮壮是一只非常好的小猫";
  page.rotateLocalQuestion();
  assert.equal(page.dailyQuestionAnchor, "");
  page.startCurrentStory();
  const query = new URLSearchParams((navigations[0] ?? "").split("?")[1]);
  assert.equal(query.get("chapterId"), null);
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
