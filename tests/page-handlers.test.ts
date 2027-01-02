import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";

import {
  appendAiRevision,
  memoryAiRevisions,
  memoryOriginalSpokenText,
  memoryPool,
  createContribution,
  FamilyRoomState,
} from "../miniprogram/domain/biography";
import { makeRevision } from "../miniprogram/services/manuscript";
import { storyImageApi } from "../miniprogram/services/storyImageService";
import { storyCoverApi } from "../miniprogram/services/storyCoverService";
import { storySharing } from "../miniprogram/services/storySharing";
import { createDemoRoomStateForTests as createInitialRoomState } from "./fixtures";

const ROOM_KEY = "shiguang-family-room-v5";
const CURRENT_MEMBER_KEY = "shiguang-current-member-v1";

interface TestPageDefinition {
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

interface TestPageInstance extends TestPageDefinition {
  data: Record<string, unknown>;
  setData(update: Record<string, unknown>): void;
}

const definitions = new Map<string, TestPageDefinition>();

async function pageDefinition(name: "index" | "interview" | "room" | "book" | "profiles" | "archive" | "me" | "stories" | "recall" | "invite" | "personal-memory" | "web-mailbox"): Promise<TestPageDefinition> {
  const cached = definitions.get(name);
  if (cached) return cached;

  const previous = Object.getOwnPropertyDescriptor(globalThis, "Page");
  let captured: TestPageDefinition | undefined;
  Object.defineProperty(globalThis, "Page", {
    configurable: true,
    writable: true,
    value: (definition: TestPageDefinition) => {
      captured = definition;
    },
  });

  try {
    if (name === "personal-memory") {
      await import("../miniprogram/pages/personal-memory/personal-memory");
    } else if (name === "index") {
      await import("../miniprogram/pages/index/index");
    } else if (name === "interview") {
      await import("../miniprogram/pages/interview/interview");
    } else if (name === "room") {
      await import("../miniprogram/pages/room/room");
    } else if (name === "book") {
      await import("../miniprogram/pages/book/book");
    } else if (name === "web-mailbox") {
      await import("../miniprogram/packages/web-mailbox/pages/index/index");
    } else if (name === "profiles") {
      await import("../miniprogram/pages/profiles/profiles");
    } else if (name === "archive") {
      await import("../miniprogram/pages/archive/archive");
    } else if (name === "stories") {
      await import("../miniprogram/pages/stories/stories");
    } else if (name === "recall") {
      await import("../miniprogram/pages/recall/recall");
    } else if (name === "invite") {
      await import("../miniprogram/pages/invite/invite");
    } else {
      await import("../miniprogram/pages/me/me");
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, "Page", previous);
    else delete (globalThis as Record<string, unknown>).Page;
  }

  assert.ok(captured);
  definitions.set(name, captured);
  return captured;
}

function instantiate(definition: TestPageDefinition): TestPageInstance {
  const instance = {
    ...definition,
    data: structuredClone(definition.data ?? {}),
  } as TestPageInstance;
  instance.setData = (update) => {
    for (const [key, value] of Object.entries(update)) {
      const slideField = /^bookSlides\[(\d+)\]\.(coverUrl|bookArtUrl|sharedCoverUrl|hasSourceUpdate)$/.exec(key);
      if (slideField) (instance.data.bookSlides as Array<Record<string, unknown>>)[Number(slideField[1])][slideField[2]] = value;
      else instance.data[key] = value;
    }
  };
  return instance;
}

function callPage(
  page: TestPageInstance,
  methodName: string,
  ...args: unknown[]
): unknown {
  const method = page[methodName];
  assert.equal(typeof method, "function", `missing Page method ${methodName}`);
  return (method as (...methodArgs: unknown[]) => unknown).apply(page, args);
}

function installWxMock(initialState: FamilyRoomState, currentMemberId = "owner") {
  const stored = new Map<string, unknown>([
    [ROOM_KEY, initialState],
    [CURRENT_MEMBER_KEY, currentMemberId],
  ]);
  const toasts: string[] = [];
  const navigations: string[] = [];
  const relaunches: string[] = [];
  let backCount = 0;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "wx");

  Object.defineProperty(globalThis, "wx", {
    configurable: true,
    writable: true,
    value: {
      getStorageSync: (key: string) => stored.get(key),
      setStorageSync: (key: string, value: unknown) => stored.set(key, value),
      removeStorageSync: (key: string) => stored.delete(key),
      setNavigationBarTitle: () => undefined,
      enableAlertBeforeUnload: () => undefined,
      disableAlertBeforeUnload: () => undefined,
      showToast: ({ title }: { title: string }) => toasts.push(title),
      showLoading: () => undefined,
      hideLoading: () => undefined,
      showModal: ({ success }: { success?: (result: { confirm: boolean; cancel: boolean }) => void }) =>
        success?.({ confirm: true, cancel: false }),
      showActionSheet: ({ success }: { success?: (result: { tapIndex: number }) => void }) => success?.({ tapIndex: 0 }),
      navigateBack: () => {
        backCount += 1;
      },
      navigateTo: ({ url }: { url: string }) => navigations.push(url),
      redirectTo: ({ url }: { url: string }) => navigations.push(url),
      switchTab: () => undefined,
      reLaunch: ({ url }: { url: string }) => relaunches.push(url),
      getWindowInfo: () => ({ windowHeight: 800, windowWidth: 390 }),
      onKeyboardHeightChange: () => undefined,
      offKeyboardHeightChange: () => undefined,
      onNetworkStatusChange: () => undefined,
      offNetworkStatusChange: () => undefined,
    },
  });

  return {
    currentMemberId: () => stored.get(CURRENT_MEMBER_KEY),
    currentStoryTitle: () => (stored.get("shiguang-current-story-v1") as { title?: string } | undefined)?.title,
    roomState: () => stored.get(ROOM_KEY) as FamilyRoomState,
    toasts,
    navigations,
    relaunches,
    backCount: () => backCount,
    restore: () => {
      if (previous) Object.defineProperty(globalThis, "wx", previous);
      else delete (globalThis as Record<string, unknown>).wx;
    },
  };
}

async function withImmediateTimeouts(action: () => unknown | Promise<unknown>): Promise<void> {
  const previous = globalThis.setTimeout;
  globalThis.setTimeout = ((callback: (...args: unknown[]) => void) => {
    callback();
    return 0;
  }) as unknown as typeof setTimeout;
  try {
    await action();
  } finally {
    globalThis.setTimeout = previous;
  }
}

function last<T>(items: T[]): T | undefined {
  return items[items.length - 1];
}

test('普通页面首屏只读取当前内容，回忆正文与人物不等待书稿历史', async context => {
  const initial = createInitialRoomState();
  const storage = installWxMock(initial);
  context.after(storage.restore);
  const previousApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: true } });
  context.after(() => { (globalThis as any).getApp = previousApp; });
  const requests: any[] = [];
  (wx as any).cloud = { callFunction: async ({ name, data }: any) => {
    if (name === 'getOpenId') return { result: { openid: 'performance-owner' } };
    if (name !== 'storyBooks') throw new Error('Fixture has no photo or account details');
    requests.push(data);
    assert.equal(data.action, 'state');
    assert.equal(data.view, 'home', '首屏不得请求所有书稿历史');
    return { result: { ...initial, roomStateVersion: 1, personalDrafts: {}, personalDraftSourceFingerprints: {}, manuscriptRevisions: [], stories: [], deletedStories: [] } };
  } };
  for (const name of ['recall', 'profiles', 'me', 'interview'] as const) {
    requests.length = 0;
    const page = instantiate(await pageDefinition(name));
    if (name === 'profiles') page.pageActive = true;
    await callPage(page, name === 'interview' ? 'onLoad' : 'refresh');
    assert.equal(requests.length, 1, name + ' should need one current-state request');
    if (name === 'recall') assert.equal((page.data.items as any[]).length, memoryPool(initial.contributions).length);
    if (name === 'profiles') assert.ok((page.data.people as any[]).length > 0);
    if (name === 'me') assert.equal(page.data.memberName, initial.members.find(member => member.role === 'owner')?.name);
    if (name === 'interview') assert.ok((page.data.messages as any[]).length > 0);
  }
});

test("login opens directly from the main package and home preloads the two capture entry packages", () => {
  const app = JSON.parse(readFileSync("miniprogram/app.json", "utf8"));
  const login = "packages/web-login/pages/confirm/index";
  assert.equal(app.pages[0], "pages/index/index");
  assert.ok(app.pages.includes(login));
  assert.ok(!app.subPackages.some((group: { root: string }) => login.startsWith(group.root + "/")));
  const preload = app.preloadRule["pages/index/index"];
  assert.equal(preload.network, "all");
  for (const name of ["me", "interview"]) {
    assert.ok(preload.packages.includes(name));
    assert.ok(app.subPackages.some((group: { name: string; root: string }) => group.name === name && group.root === "pages/" + name));
  }
  assert.ok(!app.usingComponents?.["story-switcher"]);
  for (const route of app.pages) {
    const base = "miniprogram/" + route;
    const config = JSON.parse(readFileSync(base + ".json", "utf8"));
    assert.equal(config.usingComponents?.["story-switcher"],
      readFileSync(base + ".wxml", "utf8").includes("<story-switcher") ? "/components/story-switcher/story-switcher" : undefined);
  }
  assert.match(readFileSync("miniprogram/pages/interview/interview.wxml", "utf8"), /stage === 'loading'[\s\S]*正在读取回忆/);
});

test("login stays private and story pages enable WeChat friend sharing without exposing story text", () => {
  const app = JSON.parse(readFileSync("miniprogram/app.json", "utf8")) as {
    pages: string[];
    subPackages: Array<{ root: string; pages: string[] }>;
  };
  const subPages = app.subPackages
    .filter(group => group.root.startsWith("pages/"))
    .flatMap(group => group.pages.map(name => `${group.root}/${name}`));
  const all = [...app.pages, ...subPages];
  for (const name of ["interview", "invite", "me", "story-cover", "profiles", "story-migration", "review", "personal-memory", "account-link"]) {
    assert.ok(subPages.includes(`pages/${name}/${name}`), `${name} must stay registered in subPackages`);
    assert.ok(!app.pages.includes(`pages/${name}/${name}`), `${name} should not live in main package`);
  }
  all.forEach((pagePath) => {
    const source = readFileSync(`miniprogram/${pagePath}.ts`, "utf8");
    if (pagePath === "packages/web-login/pages/confirm/index") {
      assert.doesNotMatch(source, /onShareAppMessage|onShareTimeline|showShareMenu/);
      return;
    }
    assert.match(source, /onShareAppMessage\s*\(/, `${pagePath} must implement onShareAppMessage`);
    if (pagePath !== "pages/invite/invite") {
      assert.match(source, /path:\s*["']\/pages\/index\/index["']/, `${pagePath} must share the safe home path`);
    }
  });
});

test("the invitation poster draws packaged assets and exports a scannable-size code", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const drawImages: unknown[][] = [];
  const drawnText: string[] = [];
  const canvas = {
    setFillStyle: () => undefined,
    fillRect: () => undefined,
    drawImage: (...args: unknown[]) => drawImages.push(args),
    setGlobalAlpha: () => undefined,
    setStrokeStyle: () => undefined,
    setLineWidth: () => undefined,
    beginPath: () => undefined,
    moveTo: () => undefined,
    quadraticCurveTo: () => undefined,
    lineTo: () => undefined,
    closePath: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
    setTextAlign: () => undefined,
    setFontSize: () => undefined,
    fillText: (value: string) => drawnText.push(value),
    arc: () => undefined,
    draw: (_reserve: boolean, callback: () => void) => callback(),
  };
  let exportOptions: Record<string, unknown> | undefined;
  Object.assign(wx as any, {
    createCanvasContext: () => canvas,
    canvasToTempFilePath: (options: Record<string, unknown> & { success: (result: { tempFilePath: string }) => void }) => {
      exportOptions = options;
      options.success({ tempFilePath: "/tmp/invite.jpg" });
    },
  });
  const page = instantiate(await pageDefinition("invite"));
  const result = await callPage(page, "drawPoster", {
    token: "token", inviterName: "岱", inviteeName: "如", relation: "胎教朋友",
    headline: "一起写下我们的故事", message: "想听你说说记得的细节。", signature: "岱",
    illustrationStyle: "book",
    roomName: "我的拾光房间", familyId: "family", memberId: "member",
    status: "pending", acceptedByMe: false, expiresAt: "2026-09-20T00:00:00.000Z",
  }, "/tmp/code.png");

  assert.equal(result, "/tmp/invite.jpg");
  const packaged = drawImages.map(args => String(args[0])).filter(path => path.startsWith("/assets/"));
  packaged.forEach(path => assert.ok(existsSync("miniprogram" + path), `missing poster asset ${path}`));
  assert.ok(drawImages.some(args => args[0] === "/assets/illustrations/story-book-cover.png"));
  assert.ok(drawImages.some(args => args[0] === "/tmp/code.png" && args[3] === 240 && args[4] === 240));
  assert.ok(drawnText.some(value => value.includes("想听你说说")));
  assert.equal(exportOptions?.fileType, "jpg");
  assert.equal(exportOptions?.quality, 0.95);
});

test("the invitation creator moves through recipient, editable copy, and illustration pages", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("invite"));
  page.setData({ inviteeName: "妈", relation: "母女", signature: "小岱" });
  callPage(page, "continueToWords");
  assert.equal(page.data.step, "words");
  assert.match(String(page.data.message), /妈/);
  const first = page.data.message;
  callPage(page, "generateCopy");
  assert.notEqual(page.data.message, first);
  callPage(page, "onMessageInput", { detail: { value: "妈，想和你一起写下我们都记得的日子。" } });
  callPage(page, "continueToArt");
  assert.equal(page.data.step, "art");
  callPage(page, "chooseStyle", { currentTarget: { dataset: { style: "nest" } } });
  assert.equal(page.data.illustrationStyle, "nest");
});

test("automatic invitation copy follows a changed recipient", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("invite"));
  page.setData({ inviteeName: "妈", relation: "母女" });
  callPage(page, "continueToWords");
  assert.match(String(page.data.message), /妈/);

  callPage(page, "previousStep");
  page.setData({ inviteeName: "小岚", relation: "老朋友" });
  callPage(page, "continueToWords");

  assert.match(String(page.data.message), /小岚/);
  assert.doesNotMatch(String(page.data.message), /妈/);
});

test("handwritten invitation copy survives a changed recipient", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("invite"));
  page.setData({ inviteeName: "妈", relation: "母女" });
  callPage(page, "continueToWords");
  callPage(page, "onMessageInput", { detail: { value: "这是我自己写的邀请。" } });

  callPage(page, "previousStep");
  page.setData({ inviteeName: "小岚", relation: "老朋友" });
  callPage(page, "continueToWords");

  assert.equal(page.data.message, "这是我自己写的邀请。");
});

test("an invitation poster can be saved to the photo album after it is rendered", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const saved: string[] = [];
  Object.assign(wx as any, {
    saveImageToPhotosAlbum: ({ filePath, success }: { filePath: string; success: () => void }) => {
      saved.push(filePath); success();
    },
  });
  const page = instantiate(await pageDefinition("invite"));
  page.setData({ posterPath: "/tmp/invite.jpg" });
  await callPage(page, "savePoster");
  assert.deepEqual(saved, ["/tmp/invite.jpg"]);
  assert.equal(page.data.albumSaving, false);
  assert.deepEqual(storage.toasts, ["已保存到相册"]);
});

test("an invited WeChat member enters only the shared family room", async (context) => {
  const sharedState = createInitialRoomState();
  const storage = installWxMock(sharedState, "owner");
  context.after(storage.restore);
  const wxMock = wx as any;
  wxMock.cloud = {
    callFunction: async ({ name, data }: any) => {
      assert.equal(name, "familyInvite");
      assert.equal(data.action, "loadRoom");
      assert.equal(data.familyId, "family-shared");
      return { result: { familyId: "family-shared", viewerMemberId: "member-1", viewerRole: "contributor", state: sharedState } };
    },
  };

  const room = instantiate(await pageDefinition("room"));
  callPage(room, "onLoad", { familyId: encodeURIComponent("family-shared") });
  await callPage(room, "refresh");
  assert.equal(room.data.viewerId, "member-1");
  assert.equal(room.data.canInvite, false);
  callPage(room, "startInterview");
  assert.equal(last(storage.navigations), "/pages/interview/interview?familyId=family-shared");
});

test("a shared-room interview submits a pending family story as the invited member", async (context) => {
  const sharedState = createInitialRoomState();
  const storage = installWxMock(sharedState, "owner");
  context.after(storage.restore);
  let submitted: ReturnType<typeof createContribution> | undefined;
  const wxMock = wx as any;
  wxMock.cloud = {
    callFunction: async ({ name, data }: any) => {
      assert.equal(name, "familyInvite");
      if (data.action === "loadRoom") {
        return { result: { familyId: "family-shared", viewerMemberId: "member-1", viewerRole: "contributor", state: sharedState } };
      }
      assert.equal(data.action, "submitContribution");
      submitted = data.contribution;
      return { result: { ok: true, contributionId: submitted?.id, reviewStatus: "pending" } };
    },
  };

  const interview = instantiate(await pageDefinition("interview"));
  await callPage(interview, "onLoad", { familyId: "family-shared", memoryType: "note" });
  interview.setData({ stage: "save", answers: ["妈妈以前总在窗边等我回家。"], draftText: "妈妈以前总在窗边等我回家。", draftTitle: "窗边的灯", storyTitle: "回家的路" });
  await callPage(interview, "save");
  assert.equal(submitted?.authorMemberId, "member-1");
  assert.equal(submitted?.scope, "family");
  assert.equal(interview.data.saved, true);
  assert.match(String(interview.data.saveMessage), /主人确认/);
});

test("one interview can stay a fragment or join a named story with independent people and readers", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const definition = await pageDefinition("interview");
  const page = instantiate(definition);
  await callPage(page, "onLoad");

  page.setData({
    stage: "save",
    answers: ["今天忽然很想念小时候放学回家的路。"],
    draftText: "今天忽然很想念小时候放学回家的路。",
    draftTitle: "放学回家的路",
    storyTitle: "外公接我放学",
    relatedMemberIds: ["elder", "member-1"],
    audienceMemberIds: ["elder", "member-2"],
  });
  await withImmediateTimeouts(() => callPage(page, "save"));

  const savedPersonal = last(storage.roomState().contributions);
  assert.equal(savedPersonal?.scope, "personal");
  assert.equal(savedPersonal?.authorMemberId, "owner");
  assert.equal(savedPersonal?.storyTitle, "外公接我放学");
  assert.deepEqual(savedPersonal?.relatedMemberIds, ["elder", "member-1"]);
  assert.deepEqual(savedPersonal?.sharedWithMemberIds, ["elder", "member-2"]);
  const countAfterFirstSave = storage.roomState().contributions.length;
  await callPage(page, "save");
  assert.equal(storage.roomState().contributions.length, countAfterFirstSave);

  const fragmentPage = instantiate(definition);
  await callPage(fragmentPage, "onLoad");
  fragmentPage.setData({
    stage: "save",
    answers: ["只是突然想到一句话，还不知道属于哪个故事。"],
    draftText: "只是突然想到一句话，还不知道属于哪个故事。",
    draftTitle: "突然想到一句话",
    storyTitle: "",
    relatedMemberIds: [],
    audienceMemberIds: [],
  });
  await withImmediateTimeouts(() => callPage(fragmentPage, "save"));

  const savedFragment = last(storage.roomState().contributions);
  assert.equal(savedFragment?.scope, "personal");
  assert.equal(savedFragment?.storyTitle, undefined);
  assert.equal(savedFragment?.relatedMemberIds, undefined);
  assert.equal(savedFragment?.sharedWithMemberIds, undefined);
  assert.equal(savedFragment?.reviewStatus, "confirmed");
});

test("a story in recently deleted is not offered again while saving a new memory", async (context) => {
  const initial = createInitialRoomState();
  initial.deletedStories = [{
    key: "story:外公接我放学",
    title: "外公接我放学",
    deletedAt: "2026-09-13T00:00:00.000Z",
  }];
  const storage = installWxMock(initial);
  context.after(storage.restore);

  const interview = instantiate(await pageDefinition("interview"));
  await callPage(interview, "onLoad");

  assert.ok(!(interview.data.storyOptions as Array<{ title: string }>).some(option => option.title === "外公接我放学"));
});

test("a save with an uncertain acknowledgement retries the same record without unload duplicates", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");
  page.setData({ stage: "save", draftText: "测试保存回执丢失。", answers: ["测试保存回执丢失。"] });
  const before = storage.roomState().contributions.length;
  const originalSet = wx.setStorageSync;
  wx.setStorageSync = (key, value) => {
    originalSet(key, value);
    if (key === ROOM_KEY) throw new Error("测试回执中断");
  };
  await callPage(page, "save");
  assert.equal(page.data.saved, false);
  wx.setStorageSync = originalSet;
  await callPage(page, "save");
  assert.equal(page.data.saved, true);
  assert.equal(storage.roomState().contributions.length, before + 1);
  callPage(page, "onUnload");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(storage.roomState().contributions.length, before + 1);
});

test("continuing a recent story opens the interview with its existing context", async (context) => {
  const initial = createInitialRoomState();
  const storage = installWxMock(initial);
  context.after(storage.restore);

  const home = instantiate(await pageDefinition("index"));
  await callPage(home, "refresh", initial);
  const story = (home.data.recentStories as Array<{
    id: string;
    storyTitle: string;
  }>)[0];
  assert.ok(story);

  callPage(home, "continueStory", {
    currentTarget: { dataset: { id: story.id, title: story.storyTitle } },
  });
  const url = last(storage.navigations);
  assert.ok(url);
  assert.match(url, /sourceId=demo-personal-rain/);
  assert.match(url, /storyTitle=/);

  const interview = instantiate(await pageDefinition("interview"));
  const query = new URLSearchParams(url.split("?")[1]);
  await callPage(interview, "onLoad", {
    sourceId: query.get("sourceId") ?? "",
    storyTitle: query.get("storyTitle") ?? "",
  });
  assert.equal(interview.data.stage, "chat");
  assert.equal(interview.data.storyTitle, "外公接我放学");
  assert.equal(interview.sourceText, initial.contributions.find(item=>item.id===story.id)?.text);
  assert.match(
    (interview.data.messages as Array<{ text: string }>)[0]?.text ?? "",
    /继续聊「外公接我放学」/,
  );
});



test("interview continuation loads the complete requested memory outside the home projection", async (context) => {
  const initial = createInitialRoomState();
  const storage = installWxMock(initial);
  context.after(storage.restore);
  const priorApp = Object.getOwnPropertyDescriptor(globalThis, "getApp");
  Object.defineProperty(globalThis, "getApp", { configurable: true, value: () => ({ globalData: { cloudReady: true } }) });
  context.after(() => {
    if (priorApp) Object.defineProperty(globalThis, "getApp", priorApp);
    else delete (globalThis as any).getApp;
  });
  const source = initial.contributions.find(item => item.id === "demo-personal-rain")!;
  source.text = "【虚构】一段不在首页摘要中的记忆。" + "窗边有本蓝色的旧书。".repeat(30);
  const views: string[] = [];
  let captureItems: Array<Record<string, unknown>> = [];
  let captureError = false;
  (wx as any).cloud = { callFunction: async ({ name, data }: any) => {
    if (name === "getOpenId") return { result: { openid: "source-read-fixture" } };
    if (name === "organizeMemory") {
      assert.equal(data.action, "captureSessionRead");
      assert.equal(data.id, "source-capture");
      if (captureError) throw new Error("offline");
      return { result: { sessionId: "source-capture", items: captureItems } };
    }
    if(name === "chatInterview" && data.action === "writingSession") return {result:{memoryId:source.id,revision:data.operation === "get" ? 0 : 1,mutationId:data.mutationId || ""}};
    assert.equal(name, "storyBooks");
    views.push(data.view);
    return { result: { ...initial, roomStateVersion: 1, stories: [], manuscriptRevisions: [], deletedStories: [],
      personalDrafts: {}, personalDraftSourceFingerprints: {}, contributions: data.view === "memories" ? [source] : [] } };
  } };
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad", { sourceId: source.id });
  assert.equal(page.sourceText, source.text, "must use full remote source, not a missing or truncated home summary");
  assert.equal(page.data.stage, "chat");
  assert.deepEqual(views, ["memories"]);
  assert.equal(storage.backCount(), 0);

  source.materialCaptureId = "source-capture";
  const original = "【虚构原话】" + "蓝书翻页的声音。".repeat(100) + "最后补充：我更喜欢安静的画面。";
  captureItems = [
    { memoryId: source.id, text: original, photoIds: [], audio: [] },
    { memoryId: source.id, text: "补充：我想试试淡蓝水彩。", photoIds: ["photo-a"], audio: [{ id: "audio-a" }] },
  ];
  const captured = instantiate(await pageDefinition("interview"));
  await callPage(captured, "onLoad", { sourceId: source.id });
  assert.ok(String(captured.sourceText).includes(original));
  assert.match(String(captured.sourceText), /补充：我想试试淡蓝水彩/);
  assert.match(String(captured.sourceText), /未完成读取/);
  assert.ok(!String(captured.sourceText).includes(source.text), "do not present the short AI summary as original speech");
  assert.match(String((captured.data.messages as Array<{text:string}>)[0].text), /先读取材料/);

  captureError = true;
  const failed = instantiate(await pageDefinition("interview"));
  await callPage(failed, "onLoad", { sourceId: source.id });
  assert.deepEqual(failed.data.messages, [], "failed source read must not quietly fall back to the summary");
  assert.equal(storage.backCount(), 1);

  captureError = false;
  captureItems = [{ memoryId: "another-memory", text: "不应混入另一段记忆", photoIds: [], audio: [] }];
  const mismatched = instantiate(await pageDefinition("interview"));
  await callPage(mismatched, "onLoad", { sourceId: source.id });
  assert.deepEqual(mismatched.data.messages, []);
  assert.equal(storage.backCount(), 2);
});

test("interview refuses an unavailable source instead of silently starting another conversation", async (context) => {
  const initial = createInitialRoomState();
  const storage = installWxMock(initial);
  context.after(storage.restore);
  for (const sourceId of ["missing-memory", "demo-personal-rain"]) {
    if (sourceId === "demo-personal-rain") initial.contributions.find(item => item.id === sourceId)!.deletedAt = "2026-11-01T00:00:00Z";
    const page = instantiate(await pageDefinition("interview"));
    await callPage(page, "onLoad", { sourceId });
    assert.deepEqual(page.data.messages, []);
    assert.equal(page.sourceText, "");
  }
  assert.equal(storage.backCount(), 2);
});

test("home book cover swipes between books and opens the selected one", async (context) => {
  const initial = createInitialRoomState();
  initial.contributions.push(createContribution({
    id: "demo-personal-radio",
    authorMemberId: "owner",
    authorName: "林岚",
    relation: "外孙女",
    text: "母亲说小时候家里的收音机总放在窗边，晚饭后大家围着听天气预报。",
    storyTitle: "母亲的收音机",
    scope: "personal",
    visibility: "private",
    now: new Date("2026-09-01T08:00:00.000Z"),
  }));
  const storage = installWxMock(initial);
  context.after(storage.restore);

  const home = instantiate(await pageDefinition("index"));
  await callPage(home, "refresh", initial);
  const slides = home.data.bookSlides as Array<{ key: string; storyTitle: string }>;
  assert.ok(slides.length >= 2, "首页应把多本故事显示成可滑动封面");
  const nextIndex = slides.findIndex((slide, index) => index !== home.data.activeBookIndex && slide.storyTitle);
  assert.ok(nextIndex >= 0, "应能滑到另一本文书");
  const next = slides[nextIndex];

  await callPage(home, "onBookSlideChange", { detail: { current: nextIndex } });
  assert.equal(storage.currentStoryTitle(), next.storyTitle);
  assert.equal(home.data.currentStoryLabel, next.storyTitle);
  assert.equal(home.data.storyKey, next.key);

  await withImmediateTimeouts(async () => {
    callPage(home, "openMemoryArchive");
  });
  assert.equal(last(storage.navigations), "/pages/stories/stories?key=" + encodeURIComponent(next.key));
});

function swipeRoomState(): FamilyRoomState {
  const state = createInitialRoomState();
  state.contributions.push(createContribution({
    id: "swipe-radio", authorMemberId: "owner", authorName: "林岚", relation: "外孙女",
    text: "晚饭后一起听收音机。", storyTitle: "母亲的收音机", scope: "personal", visibility: "private",
    now: new Date("2026-09-01T08:00:00.000Z"),
  }));
  return state;
}

test("同名故事互不覆盖，返回后仅同一账号能复用书架，换号与解绑清空旧卡",async context=>{
  const initial=swipeRoomState(),storage=installWxMock(initial);
  context.after(storage.restore);
  const home=instantiate(await pageDefinition("index"));
  await callPage(home,"refresh",initial);
  const before=structuredClone(home.data.bookSlides);
  const ref="story-web-52-"+"c".repeat(32);
  let status="ok";
  let accountId="first";
  (globalThis as any).wx.cloud={callFunction:async({name}:{name:string})=>{
    if(name==="getOpenId")return {result:{accountLinked:true,account:{accountId,primaryFamilyId:"family"}}};
    if(status==="offline")throw Error("offline");
    return {result:{status,books:[{ref,title:"母亲的收音机"}]}};
  }};
  await callPage(home,"refreshWebShelf");
  const slides=home.data.bookSlides as Array<Record<string,any>>;
  const current=slides.findIndex(s=>s.storyId===ref);
  assert.equal(slides.length,(before as unknown[]).length+1);
  assert.ok(current>=0);
  await callPage(home,"onBookSlideChange",{detail:{current,source:"touch"}});
  await callPage(home,"openStoryChapters");
  assert.equal(last(storage.navigations),"/pages/book/book?storyId="+ref);
  await callPage(home,"openCoverVideo",{currentTarget:{dataset:{story:ref}}});
  assert.match(last(storage.navigations)!,/section=media$/);
  await callPage(home,"openStoryImages");
  assert.equal(last(storage.navigations),"/pages/story-images/story-images?storyId="+ref);
  await callPage(home,"openPeople");
  assert.equal(last(storage.navigations),"/pages/room/room?storyId="+ref);
  await callPage(home,"onHide");
  assert.deepEqual(home.data.bookSlides,before);
  status="offline";
  await callPage(home,"refreshWebShelf");
  assert.ok((home.data.bookSlides as Array<Record<string,any>>).some(s=>s.storyId===ref),"a failed read is not an empty shelf: keep the last good web work");
  assert.equal(storage.toasts.filter(t=>/网页作品/.test(JSON.stringify(t))).length,1,"tell the reader once that the read failed");
  await callPage(home,"refreshWebShelf");
  assert.equal(storage.toasts.filter(t=>/网页作品/.test(JSON.stringify(t))).length,1,"no repeated notices while it keeps failing");
  await callPage(home,"onHide");
  accountId="second";
  await callPage(home,"refreshWebShelf");
  assert.deepEqual(home.data.bookSlides,before);
  status="ok";
  await callPage(home,"refreshWebShelf");
  status="unlinked";
  await callPage(home,"refreshWebShelf");
  assert.deepEqual(home.data.bookSlides,before);
  assert.notEqual(home.data.storyId,ref);
  status="ok";await callPage(home,"refreshWebShelf");
  await callPage(home,"onHide");
  assert.deepEqual(home.data.bookSlides,before);
});

test("人生之书返回时重验账号，失败只复用本人列表，成功空列表清空缓存", async context => {
  const state = swipeRoomState(), storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("stories"));
  const ref = "story-web-42-" + "a".repeat(32);
  let accountId = "owner", offline = false, empty = false;
  (globalThis as any).wx.cloud = { callFunction: async ({name}: {name:string}) => {
    if (name === "getOpenId") return {result:{accountLinked:true,account:{accountId,primaryFamilyId:"family"}}};
    if (offline) throw Error("offline");
    return {result:{status:"ok",books:empty ? [] : [{ref,title:"测试书"}]}};
  }};
  const visible = () => (page.data.stories as Array<{key:string}>).some(row => row.key === ref);
  const visit = async () => {
    await callPage(page,"onHide");
    assert.equal(visible(), false);
    await callPage(page,"refresh",state);
  };
  await visit();
  assert.ok(visible());
  offline = true;
  await visit();
  assert.ok(visible() && page.data.webError);
  accountId = "another";
  await visit();
  assert.ok(!visible() && page.data.webError);
  offline = false;
  await visit();
  assert.ok(visible());
  empty = true;
  await visit();
  assert.ok(!visible() && !page.data.webError);
});

test("swiping loaded books offline preserves covers without reloading room data", async context => {
  const initial = swipeRoomState();
  const storage = installWxMock(initial);
  context.after(storage.restore);
  const home = instantiate(await pageDefinition("index"));
  await callPage(home, "refresh", initial);
  const slides = home.data.bookSlides as Array<Record<string, any>>;
  assert.ok(slides.length > 1);
  slides.forEach((slide, i) => { slide.coverUrl = `cached-cover-${i}`; slide.bookArtUrl = `cached-frame-${i}`; });
  const snapshot = structuredClone(slides);
  let networkReads = 0;
  Object.defineProperty((globalThis as any).wx, 'cloud', { get() { networkReads++; throw new Error('offline'); } });
  const first = home.data.activeBookIndex as number;
  const next = (first + 1) % slides.length;
  await callPage(home, "onBookSlideChange", { detail: { current: next, source: 'touch' } });
  await callPage(home, "onBookSlideChange", { detail: { current: first, source: 'touch' } });
  assert.equal(networkReads, 0, 'swiping must not request the full room again');
  assert.deepEqual(storage.toasts, [], 'offline browsing must not raise a page-load error');
  assert.deepEqual(home.data.bookSlides, snapshot, 'retain both covers and colour-matched frames');
  assert.equal(home.data.coverUrl, slides[first].coverUrl);
});

test("programmatic swiper changes do not override the selected story", async context => {
  const initial = swipeRoomState();
  const storage = installWxMock(initial);
  context.after(storage.restore);
  const home = instantiate(await pageDefinition("index"));
  await callPage(home, "refresh", initial);
  const selected = home.data.activeBookIndex as number;
  const next = (selected + 1) % (home.data.bookSlides as unknown[]).length;
  await callPage(home, "onBookSlideChange", { detail: { current: next, source: '' } });
  assert.equal(home.data.activeBookIndex, selected);
});

test("home book swiper resolves cover art for the active story after changing books", async (context) => {
  const initial = createInitialRoomState();
  initial.contributions.push(createContribution({
    id: "demo-personal-radio",
    authorMemberId: "owner",
    authorName: "林岚",
    relation: "外孙女",
    text: "母亲说小时候家里的收音机总放在窗边，晚饭后大家围着听天气预报。",
    storyTitle: "母亲的收音机",
    scope: "personal",
    visibility: "private",
    now: new Date("2026-09-01T08:00:00.000Z"),
  }));
  initial.stories = [
    {
      id: "story-rain",
      familyId: "family-demo",
      title: "外公接我放学",
      bookTitle: "外公接我放学",
      writingMode: "objective",
      version: 1,
      protagonistMemberIds: ["elder"],
      memoryIds: ["demo-personal-rain"],
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
      coverImageId: "cover-rain",
    },
    {
      id: "story-radio",
      familyId: "family-demo",
      title: "母亲的收音机",
      bookTitle: "母亲的收音机",
      writingMode: "objective",
      version: 1,
      protagonistMemberIds: ["member-1"],
      memoryIds: ["demo-personal-radio"],
      createdAt: "2026-09-02T00:00:00.000Z",
      updatedAt: "2026-09-02T00:00:00.000Z",
      coverImageId: "cover-radio",
    },
  ];
  const storage = installWxMock(initial);
  context.after(storage.restore);
  const previousResolveUrl = storyCoverApi.resolveUrl;
  const resolved: Array<{ storyId: string; imageId?: string }> = [];
  context.after(() => {
    storyCoverApi.resolveUrl = previousResolveUrl;
  });

  const home = instantiate(await pageDefinition("index"));
  let radioAttempts = 0;
  storyCoverApi.resolveUrl = async (storyId, imageId) => {
    resolved.push({ storyId, imageId });
    if (storyId === "story-radio" && radioAttempts++ === 0) return "";
    return `https://img.example/${storyId}/${imageId}.jpg`;
  };

  await withImmediateTimeouts(async () => {
    await callPage(home, "refresh", initial);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(home.data.storyId, "story-radio");
  assert.equal(home.data.coverUrl, "https://img.example/story-radio/cover-radio.jpg");
  assert.ok((home.data.bookSlides as Array<{ storyId: string; coverUrl: string }>).some(
    slide => slide.storyId === "story-radio" && slide.coverUrl === "https://img.example/story-radio/cover-radio.jpg",
  ));

  const rainIndex = (home.data.bookSlides as Array<{ storyId: string }>).findIndex(slide => slide.storyId === "story-rain");
  assert.ok(rainIndex >= 0, "the second story should be available as another book cover");
  await withImmediateTimeouts(async () => {
    await callPage(home, "onBookSlideChange", { detail: { current: rainIndex } });
    await Promise.resolve();
  });
  assert.equal(home.data.storyId, "story-rain");
  assert.equal(home.data.coverUrl, "https://img.example/story-rain/cover-rain.jpg");


  assert.deepEqual(resolved.map(item => `${item.storyId}:${item.imageId}`).sort(), [
    "story-radio:cover-radio",
    "story-radio:cover-radio",
    "story-rain:cover-rain",
  ]);
});

test("a new conversation chooses a telling style before chat", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);

  const interview = instantiate(await pageDefinition("interview"));
  await callPage(interview, "onLoad");
  assert.equal(interview.data.stage, "choose");
  assert.equal(interview.data.memoryType, "note");

  callPage(interview, "chooseType", {
    currentTarget: { dataset: { type: "memoir" } },
  });
  assert.equal(interview.data.memoryType, "memoir");

  callPage(interview, "beginInterview");
  assert.equal(interview.data.stage, "chat");

  const selectedInterview = instantiate(await pageDefinition("interview"));
  await callPage(selectedInterview, "onLoad", { memoryType: "memoir" });
  assert.equal(selectedInterview.data.stage, "chat");
  assert.equal(selectedInterview.data.memoryType, "memoir");
});

test("each content branch exits back home", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);

  const book = instantiate(await pageDefinition("book"));
  callPage(book, "goHome");
  const room = instantiate(await pageDefinition("room"));
  callPage(room, "goHome");
  assert.deepEqual(storage.relaunches, [
    "/pages/index/index",
    "/pages/index/index",
  ]);
});

test("interview rejects related people or readers removed before save", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const definition = await pageDefinition("interview");
  const page = instantiate(definition);
  await callPage(page, "onLoad");

  const beforeCount = storage.roomState().contributions.length;
  page.setData({
    stage: "save",
    answers: ["这段不能分享给已经离开空间的成员。"],
    draftText: "这段不能分享给已经离开空间的成员。",
    draftTitle: "权限校验",
    audienceMemberIds: ["removed-member"],
  });
  await callPage(page, "save");

  assert.equal(storage.roomState().contributions.length, beforeCount);
  assert.equal(page.data.saving, false);
  assert.match(last(storage.toasts) ?? "", /选的人有变动/);
});

test("leaving chat preserves unsent text as a private unorganized fragment", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");

  callPage(page, "onInput", {
    detail: { value: "这句话还没有按发送，但也不应该丢失。" },
  });
  await callPage(page, "saveRecoverableAnswers", ["这句话还没有按发送，但也不应该丢失。"]);

  const saved = last(storage.roomState().contributions);
  assert.equal(saved?.text, "这句话还没有按发送，但也不应该丢失。");
  assert.equal(saved?.scope, "personal");
  assert.equal(saved?.storyTitle, undefined);
  assert.equal(saved?.sharedWithMemberIds, undefined);
});

test("tidying includes text still sitting in the composer", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");
  page.setData({
    writingMode: "objective",
    answers: ["我已经发送了第一句话。"],
    inputText: "这一句还在输入框里。",
  });

  await callPage(page, "finish");
  assert.equal(page.data.stage, "save");
  assert.equal(page.data.inputText, "");
  assert.equal(page.data.draftText, "我已经发送了第一句话。 这一句还在输入框里。");
  await withImmediateTimeouts(() => callPage(page, "save"));
  assert.equal(
    last(storage.roomState().contributions)?.text,
    "我已经发送了第一句话。 这一句还在输入框里。",
  );
});

test("returning from organize and continuing chat unloads the newest transcript", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");
  page.setData({ answers: ["第一段已经讲完。"], writingMode:"objective" });
  await callPage(page, "finish");
  callPage(page, "backToChat");
  page.setData({ inputText: "回到聊天后又想起的一句。" });
  await callPage(page, "saveRecoverableAnswers", ["第一段已经讲完。", "回到聊天后又想起的一句。"]);

  assert.equal(
    last(storage.roomState().contributions)?.text,
    "第一段已经讲完。 回到聊天后又想起的一句。",
  );
});

test("unload splits a long transcript into private fragments without truncation", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");
  const longText = "光".repeat(620);
  page.setData({ inputText: longText });
  const beforeCount = storage.roomState().contributions.length;
  await callPage(page, "saveRecoverableAnswers", [longText]);

  const saved = storage.roomState().contributions.slice(beforeCount);
  assert.equal(saved.length, 2);
  assert.equal(saved.map((memory) => memory.text).join(""), longText);
  assert.ok(saved.every((memory) => memory.scope === "personal"));
  assert.ok(saved.every((memory) => memory.sharedWithMemberIds === undefined));
});

test("unload never cuts an emoji into invalid surrogate fragments", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");
  const longText = `${"光".repeat(499)}🌧️雨天`;
  page.setData({ inputText: longText });
  const beforeCount = storage.roomState().contributions.length;
  await callPage(page, "saveRecoverableAnswers", [longText]);

  const saved = storage.roomState().contributions.slice(beforeCount);
  assert.equal(saved.map((memory) => memory.text).join(""), longText);
  assert.ok(saved.every((memory) => memory.text.length <= 500));
  assert.ok(saved.every((memory) => !/[\uD800-\uDFFF]/u.test(
    memory.text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/gu, ""),
  )));
});

test("unload preserves a normalized space that lands on a fragment boundary", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");
  const longText = `${"光".repeat(499)} 雨天`;
  page.setData({ inputText: longText });
  const beforeCount = storage.roomState().contributions.length;
  await callPage(page, "saveRecoverableAnswers", [longText]);

  const saved = storage.roomState().contributions.slice(beforeCount);
  assert.equal(saved.map((memory) => memory.text).join(""), longText);
  assert.equal(saved[0]?.text.endsWith(" "), true);
});

test("malformed cached story names do not block the home or interview", async (context) => {
  const initial = createInitialRoomState();
  const corrupted = {
    ...initial,
    contributions: initial.contributions.map((memory, index) =>
      index === 0
        ? { ...memory, storyTitle: { broken: true } }
        : memory,
    ),
  } as unknown as FamilyRoomState;
  const storage = installWxMock(corrupted);
  context.after(storage.restore);

  const interview = instantiate(await pageDefinition("interview"));
  await assert.doesNotReject(async () => callPage(interview, "onLoad"));
  const home = instantiate(await pageDefinition("index"));
  await assert.doesNotReject(async () => callPage(home, "refresh", corrupted));
  assert.equal((home.data.recentStories as unknown[]).length, 1);
  assert.equal(
    (home.data.recentStories as Array<{ title: string }>)[0]?.title,
    "还没取名的片段",
  );
});

test("home groups a story into one recent row and keeps the newest excerpt", async (context) => {
  const initial = createInitialRoomState();
  const laterMemory = createContribution({
    id: "demo-personal-rain-later",
    authorMemberId: "owner",
    authorName: "林岚",
    relation: "外孙女",
    text: "后来我才知道，外公总会提前十分钟出门。",
    storyTitle: "外公接我放学",
    scope: "personal",
    visibility: "private",
    now: new Date("2026-08-28T08:00:00.000Z"),
  });
  const state = {
    ...initial,
    contributions: initial.contributions.concat(laterMemory),
  };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("index"));
  await callPage(page, "refresh", state);

  const stories = page.data.recentStories as Array<{
    id: string;
    excerpt: string;
    countLabel: string;
  }>;
  assert.equal(stories.length, 1);
  assert.equal(stories[0]?.id, laterMemory.id);
  assert.equal(stories[0]?.excerpt, laterMemory.text);
  assert.equal(stories[0]?.countLabel, "已聊 2 段");
});

test("an incomplete account can browse home and start recording without filling a name", async (context) => {
  const initial = createInitialRoomState();
  initial.contributions = [];
  const storage = installWxMock(initial);
  context.after(storage.restore);
  (wx as any).cloud = {
    callFunction: async () => ({ result: {
      accountLinked: true,
      account: { accountId: "new-account", primaryFamilyId: "new-family", displayName: "", profileComplete: false },
    } }),
  };
  const page = instantiate(await pageDefinition("index"));
  await callPage(page, "refresh", initial);
  assert.notEqual(page.data.accountPromptOpen, true, "first visit must not block browsing with a name prompt");
  assert.equal(page.data.hasRecentStories, false);
  callPage(page, "startInterview");
  assert.equal(last(storage.navigations), "/pages/interview/interview");
  await callPage(page, "refresh", initial);
  assert.notEqual(page.data.accountPromptOpen, true, "returning home must not reopen a profile prompt");

  delete (wx as any).cloud;
  const me = instantiate(await pageDefinition("me"));
  await callPage(me, "refresh", initial);
  assert.equal(me.data.editingAccount, false);
  callPage(me, "editAccountProfile");
  assert.equal(last(storage.navigations), "/pages/room/room?edit=me");
  assert.equal(me.data.editingAccount, false);
  callPage(me, "cancelAccountProfile");
  assert.equal(me.data.editingAccount, false);
});

test("home is about the story you are on: the cover is that story, and the avatar is the account owner", async (context) => {
  const initial = createInitialRoomState();
  const ownerStory = initial.contributions.find(
    (memory) => memory.id === "demo-personal-rain",
  );
  assert.ok(ownerStory);
  const memberStory = createContribution({
    id: "member-one-personal",
    authorMemberId: "member-1",
    authorName: "林秋",
    relation: "母亲",
    text: "这是林秋自己亲历的一段故事。",
    scope: "personal",
    visibility: "private",
    now: new Date("2026-08-28T06:00:00.000Z"),
  });
  const state = {
    ...initial,
    contributions: initial.contributions.map((memory) =>
      memory.id === ownerStory.id
        ? { ...memory, sharedWithMemberIds: ["member-1"] }
        : memory,
    ).concat(memberStory),
  };
  const storage = installWxMock(state, "member-1");
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("index"));
  await callPage(page, "refresh", state);

  // Everyone's memories are in one pool, so home shows them all, whoever told them.
  assert.deepEqual(
    (page.data.recentStories as Array<{ id: string }>).map((story) => story.id),
    [memberStory.id, ownerStory.id],
  );
  // The newest memory is an unfiled one, so the cover shows that, not the whole shelf.
  assert.equal(page.data.coverTitle, "先随便聊聊");
  assert.equal(page.data.coverSubtitle, "还没放进故事的记忆");
  assert.equal(page.data.storyMemoryCount, 1);
  assert.equal(page.data.storyChapterCount, 0);
  assert.equal(page.data.ownerAvatarText, "岚", "the avatar is the owner even when another profile is current");
  assert.equal(storage.currentMemberId(), "member-1", "home never switches profiles");
});

test("switching the story on home changes what it asks next, and a new story opens chat", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("index"));
  const titles = () => (page.data.storyOptions as Array<{ title: string }>).map((option) => option.title);

  await callPage(page, "refresh");
  assert.equal(page.data.currentStoryTitle, "外公接我放学", "starts at the story told most recently");
  assert.equal(page.data.recommendedSourceId, "demo-personal-rain");
  callPage(page, "toggleStoryChooser");
  assert.equal(page.data.storyChooserOpen, true);
  assert.deepEqual(titles(), ["外公接我放学"]);

  await callPage(page, "chooseNoStory");
  assert.equal(page.data.storyChooserOpen, false);
  assert.equal(page.data.currentStoryLabel, "先随便聊聊");
  assert.equal(page.data.hasRecommendedQuestion, false, "no untitled memory to follow up on");
  callPage(page, "startCurrentStory");
  assert.equal(
    last(storage.navigations),
    `/pages/interview/interview?memoryType=memoir&question=${encodeURIComponent(String(page.data.dailyQuestion))}`,
    "the daily question on home is the first thing chat asks",
  );

  callPage(page, "startNewStory");
  assert.equal(last(storage.navigations), "/pages/stories/stories?create=1");

  await callPage(page, "chooseStory", { currentTarget: { dataset: { title: "外公接我放学" } } });
  assert.equal(page.data.recommendedSourceId, "demo-personal-rain");
  assert.deepEqual(titles(), ["外公接我放学"]);
});

test("the home my entry opens the personal home page", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("index"));

  callPage(page, "openMyHome");

  assert.equal(last(storage.navigations), "/pages/me/me");
});

test("the home page recommends a follow-up from the latest memory", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("index"));

  await callPage(page, "refresh");

  assert.equal(page.data.hasRecommendedQuestion, true);
  assert.equal(page.data.recommendedSourceId, "demo-personal-rain");
  assert.match(String(page.data.recommendedQuestionContext), /^关于/);
  assert.ok(String(page.data.recommendedQuestionContext).length <= 21);
  assert.match(String(page.data.recommendedQuestion), /[？?]$/);

  callPage(page, "continueRecommendedQuestion");

  const url = last(storage.navigations);
  assert.ok(url);
  const query = new URLSearchParams(url.split("?")[1]);
  assert.equal(query.get("sourceId"), "demo-personal-rain");
  assert.equal(query.get("storyTitle"), String(page.data.recommendedStoryTitle));
  assert.equal(query.get("question"), String(page.data.recommendedQuestion));

  // 点推荐问进来：不先闪一下「选择讲述方式」，小忆第一句就是刚才点的那个问题。
  const interview = instantiate(await pageDefinition("interview"));
  assert.equal(interview.data.stage, "loading");
  await callPage(interview, "onLoad", {
    sourceId: query.get("sourceId") ?? "",
    storyTitle: query.get("storyTitle") ?? "",
    question: query.get("question") ?? "",
    dimension: query.get("dimension") ?? "",
  });
  assert.equal(interview.data.stage, "chat");
  const opening = (interview.data.messages as Array<{ text: string }>)[0]?.text ?? "";
  assert.ok(opening.endsWith(String(page.data.recommendedQuestion)), opening);
  assert.deepEqual(interview.data.askedDimensions, [query.get("dimension")]);
});

test("a recommended question from a quick note opens chat with that exact question", async (context) => {
  const initial = createInitialRoomState();
  const note = createContribution({
    id: "quick-note-dress",
    authorMemberId: "owner",
    authorName: "林岚",
    relation: "外孙女",
    text: "我喜欢和一样喜欢漂亮衣服的小姑娘在一起。当然有啦。 已经是很小的时候的事情了 学校。",
    scope: "personal",
    visibility: "private",
    now: new Date("2026-09-11T08:00:00.000Z"),
  });
  const storage = installWxMock({
    ...initial,
    contributions: initial.contributions.concat(note),
  });
  context.after(storage.restore);

  const home = instantiate(await pageDefinition("index"));
  await callPage(home, "refresh");
  assert.equal(home.data.recommendedSourceId, "quick-note-dress");
  const question = String(home.data.recommendedQuestion);
  assert.doesNotMatch(question, /哪一年|多大/, "已经说过“很小的时候”，不该再问时间");

  callPage(home, "continueRecommendedQuestion");
  const url = last(storage.navigations);
  assert.ok(url);
  // 真机上 onLoad 拿到的可能还是编码过的原始值，这里不先解码。
  const rawOptions = Object.fromEntries(
    url.split("?")[1].split("&").map((pair) => pair.split("=") as [string, string]),
  );

  const interview = instantiate(await pageDefinition("interview"));
  await callPage(interview, "onLoad", rawOptions);
  assert.equal(interview.data.stage, "chat");
  const opening = (interview.data.messages as Array<{ text: string }>)[0]?.text ?? "";
  assert.ok(opening.endsWith(question), opening);
});

test("the personal home page summarizes the active profile", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("me"));

  await callPage(page, "refresh");

  assert.equal(page.data.memberName, "林岚");
  assert.equal(page.data.memoryCount, 1);
  assert.equal(page.data.familyCount, 2);
});

test("聊天页导入文字先保留原素材，不覆盖当前对话或提前创建记忆", async context => {
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const mock=wx as any;mock.cloud={callFunction:async()=>({result:{openid:'capture-test-owner'}})};
  mock.getFileSystemManager=()=>({readFile:({success}:any)=>success({data:'第一自然段。\n第二自然段。'})});
  const page=instantiate(await pageDefinition('interview'));
  const before=structuredClone(storage.roomState());page.setData({inputText:'补充的话'});
  await callPage(page,'saveImportedFiles',[{name:'故事.txt',path:'wxfile://memory.txt',size:80}]);
  const draft=page.data.captureDraft as any;
  assert.equal(draft.text,'第一自然段。\n第二自然段。');assert.equal(draft.composerText,'补充的话');
  assert.deepEqual(storage.roomState(),before);assert.equal(page.data.saved,false);assert.equal(page.data.importing,false);
  callPage(page,'onInput',{detail:{value:'补充一句新想法'}});
  assert.equal(mock.getStorageSync('memory-capture:v1:'+draft.familyId).composerText,'补充一句新想法');
});

test("聊天页照片收集保留原图和上传队列，发送前不另开编辑页",async context=>{
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const mock=wx as any;mock.cloud={callFunction:async()=>({result:{openid:'capture-test-owner'}})};mock.env={USER_DATA_PATH:'/user'};
  mock.getFileSystemManager=()=>({saveFile:({filePath,success}:any)=>success({savedFilePath:filePath}),accessSync:()=>{}});
  const page=instantiate(await pageDefinition('interview')),before=storage.roomState().contributions.length;
  await callPage(page,'saveImportedFiles',[{name:'合影.jpg',path:'wxfile://photo.jpg',size:1200,type:'image'}]);
  const draft=page.data.captureDraft as any;
  assert.equal(draft.photoIds.length,1);assert.ok(draft.photoPaths[0].startsWith('/user/photo-'));
  assert.equal(mock.getStorageSync('shiguang-photo-upload-queue-v1').length,1);assert.equal(storage.roomState().contributions.length,before);
  assert.doesNotMatch(readFileSync('miniprogram/pages/interview/interview.wxml','utf8'),/import-mask|bindtap="generateImportCaption"/);
});

test("the home cover and its three counts are about the story you are on", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("index"));
  await callPage(page, "refresh");

  assert.equal(page.data.coverTitle, "外公接我放学");
  assert.equal(page.data.coverSubtitle, "还没整理成章节");
  assert.equal(page.data.storyMemoryCount, 1, "only this story's memories");
  assert.equal(page.data.storyChapterCount, 0);
  assert.equal(page.data.storyPeopleCount, 0);

  const storyUrl = `/pages/stories/stories?key=${encodeURIComponent("story:外公接我放学")}`;
  await withImmediateTimeouts(() => callPage(page, "openMemoryArchive"));
  assert.equal(page.data.bookOpening, false);
  assert.equal(last(storage.navigations), storyUrl, "the cover opens that story, not the whole shelf");

  const navigationCount = storage.navigations.length;
  callPage(page, "openStoryMemories");
  assert.equal(storage.navigations.length, navigationCount + 1, "the memory count opens the story once");
  assert.equal(last(storage.navigations), storyUrl);
  callPage(page, "openStoryChapters");
  callPage(page, "openPeople");
  assert.deepEqual(storage.navigations.slice(-3), [
    storyUrl,
    storyUrl, // nothing organized yet, so chapters open the story itself
    "/pages/room/room",
  ]);

  // 先随便聊聊: the counts and the taps fall back to the unfiled memories.
  await callPage(page, "chooseNoStory");
  assert.equal(page.data.coverTitle, "先随便聊聊");
  assert.equal(page.data.storyMemoryCount, 0);
  callPage(page, "openStoryMemories");
  assert.equal(last(storage.navigations), "/pages/archive/archive");
});

test("a story with chapters opens them from the cover, for the profile that holds them", async (context) => {
  const initial = createInitialRoomState();
  const state = {
    ...initial,
    manuscriptRevisions: [makeRevision("member-1", {
      title: "林秋的书", paragraphs: ["虚构正文"], sourceCount: 1, generatedAt: "", generationMode: "local-demo",
    }, "", "version", "第一版")],
  };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("index"));
  await callPage(page, "refresh");
  await callPage(page, "chooseStory", { currentTarget: { dataset: { title: "林秋的书" } } });

  assert.equal(page.data.coverTitle, "林秋的书");
  assert.equal(page.data.coverSubtitle, "已整理 1 章");
  assert.equal(page.data.storyChapterCount, 1);

  callPage(page, "openStoryChapters");
  assert.equal(storage.currentMemberId(), "member-1");
  assert.equal(last(storage.navigations), "/pages/book/book?memberId=member-1");
});

test("opening 人生之书 with a story key lands on that story", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("stories"));

  callPage(page, "onLoad", { key: encodeURIComponent("story:外公接我放学") });
  await callPage(page, "refresh");

  assert.equal(page.data.selectedTitle, "外公接我放学");
  assert.deepEqual((page.data.memories as Array<{ id: string }>).map((memory) => memory.id), ["demo-personal-rain"]);

  const broken = instantiate(await pageDefinition("stories"));
  callPage(broken, "onLoad", { key: "%E0%A4%A" });
  await callPage(broken, "refresh");
  assert.equal(broken.data.selectedTitle, "", "a broken link just shows every story");
});

test("人生之书 exposes delete and restore controls while keeping original memories", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  (wx as any).setStorageSync("shiguang-current-story-v1", { title: "外公接我放学" });
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("stories"));
  callPage(page, "onLoad", { key: encodeURIComponent("story:外公接我放学") });
  await callPage(page, "refresh");

  await callPage(page, "deleteSelectedStory");
  assert.equal(page.data.selectedKey, "");
  assert.ok(!(page.data.stories as Array<{ key: string }>).some((story) => story.key === "story:外公接我放学"));
  assert.equal(storage.roomState().contributions.some((memory) => memory.id === "demo-personal-rain"), true);
  assert.equal(storage.currentStoryTitle(), "", "home no longer points at the deleted story");
  assert.equal((page.data.deletedStories as Array<{ key: string }>)[0]?.key, "story:外公接我放学");

  const home = instantiate(await pageDefinition("index"));
  await callPage(home, "refresh");
  assert.ok(!(home.data.recentStories as Array<{ title: string }>).some((story) => story.title === "外公接我放学"));

  await callPage(page, "restoreStory", { currentTarget: { dataset: { key: "story:外公接我放学" } } });
  assert.ok((page.data.stories as Array<{ key: string }>).some((story) => story.key === "story:外公接我放学"));
});

test("人生之书 lists every story; a book-only story opens its chapters for that profile", async (context) => {
  const initial = createInitialRoomState();
  const state = {
    ...initial,
    manuscriptRevisions: [makeRevision("member-1", {
      title: "林秋的书", paragraphs: ["虚构正文"], sourceCount: 1, generatedAt: "", generationMode: "local-demo",
    }, "", "version", "第一版")],
  };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("stories"));
  await callPage(page, "refresh");

  const rows = page.data.stories as Array<{ key: string; title: string; label: string }>;
  assert.deepEqual(rows.map((row) => row.title).sort(), ["外公接我放学", "林秋的书"].sort());
  assert.equal(rows.find((row) => row.key === "manuscript:member-1")?.label, "已整理 1 章");

  await callPage(page, "openStory", { currentTarget: { dataset: { key: "story:外公接我放学" } } });
  assert.equal(page.data.selectedTitle, "外公接我放学");
  assert.deepEqual((page.data.memories as Array<{ id: string }>).map((memory) => memory.id), ["demo-personal-rain"]);
  callPage(page, "continueStory");
  assert.match(String(last(storage.navigations)), new RegExp(`storyTitle=${encodeURIComponent("外公接我放学")}`));

  callPage(page, "backToStories");
  await callPage(page, "openStory", { currentTarget: { dataset: { key: "manuscript:member-1" } } });
  assert.equal(storage.currentMemberId(), "member-1", "the book page still reads the profile it belongs to");
  assert.equal(last(storage.navigations), "/pages/book/book?memberId=member-1");
  assert.equal(storage.roomState().manuscriptRevisions?.length, 1, "opening the list writes nothing");
});

test("人生之书 creates an empty book or opens selected memories in the new book organizer", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("stories"));
  page.setData({
    createTitle: "雨天的新讲法",
    createMode: "creative",
    createMemories: [{ ...createInitialRoomState().contributions[0], checked: true }],
  });

  await callPage(page, "createBook");
  const created = storage.roomState().stories?.find(story => story.title === "雨天的新讲法");
  assert.ok(created);
  assert.equal(created.writingMode, "creative");
  assert.deepEqual(created.memoryIds, ["demo-personal-rain"]);
  const url = String(last(storage.navigations));
  const query = new URLSearchParams(url.split("?")[1]);
  assert.equal(query.get("storyId"), created.id);
  assert.equal(query.get("memoryIds"), "demo-personal-rain");
});

test("chat always saves under the account owner, whichever book was open last", async (context) => {
  const storage = installWxMock(createInitialRoomState(), "member-1");
  context.after(storage.restore);
  const interview = instantiate(await pageDefinition("interview"));
  await callPage(interview, "onLoad", { storyTitle: "外公接我放学" });

  assert.equal(interview.data.memberName, "林岚");
  assert.ok(!("narratorOptions" in interview.data), "there is no narrator to pick");
  const related = (interview.data.relatedOptions as Array<{ id: string }>).map((option) => option.id);
  assert.ok(!related.includes("owner"));
  assert.ok(related.includes("member-1"), "every other person can be picked, whatever kind of record they were");

  interview.setData({ stage: "save", draftTitle: "测试", draftText: "在这台手机上讲的一段虚构记忆。" });
  await callPage(interview, "save");
  const saved = storage.roomState().contributions.find((memory) => memory.text === "在这台手机上讲的一段虚构记忆。");
  assert.equal(saved?.authorMemberId, "owner");
  assert.equal(saved?.storyTitle, "外公接我放学");
  assert.equal(storage.currentMemberId(), "member-1", "chatting switches nothing else");
});

test("objective story keeps asking local follow-ups when online AI is unavailable", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const previousApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: true } });
  context.after(() => { (globalThis as any).getApp = previousApp; });
  let aiCalls = 0;
  (wx as any).cloud = { callFunction: async () => { aiCalls += 1; throw new Error("AI must not run"); } };
  const page = instantiate(await pageDefinition("interview"));
  page.ensureSession=async()=>undefined; // This test isolates the AI path; session persistence is covered separately.
  page.setData({ inputText: "只记录这句事实。", writingMode: "objective", storyId: "story-a", answers: [], messages: [] });

  await callPage(page, "send");
  assert.equal(aiCalls, 0);
  assert.deepEqual(page.data.answers, ["只记录这句事实。"]);
  assert.equal(page.data.asking, false);
  assert.equal((page.data.messages as Array<{ kind: string }>).filter(message => message.kind === "followup").length, 1);
});

test("daily question keeps guiding the next two answers even in an objective book", async context => {
  const state = createInitialRoomState();
  state.stories = [{ id: "story-daily", familyId: "local", title: "日常", writingMode: "objective", memoryIds: [], protagonistMemberIds: [], createdAt: "2026-09-23T00:00:00Z", updatedAt: "2026-09-23T00:00:00Z", version: 0 }];
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  page.ensureSession=async()=>undefined; // This test isolates the AI path; session persistence is covered separately.
  await callPage(page, "onLoad", { storyId: "story-daily", question: "最近哪个小瞬间让你放松下来？" });
  const previousApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: true, aiReady: true } });
  context.after(() => { (globalThis as any).getApp = previousApp; });
  const calls: any[] = [];
  (wx as any).cloud = { callFunction: async ({ name, data }: any) => {
    if (name === "recordAiConsent") return { result: { success: true } };
    assert.equal(name, "chatInterview"); calls.push(data);
    return { result: { dimension: "feeling", text: calls.length === 1 ? "阳台上的哪一点让你放松？" : "这份自在和以前有什么不同？" } };
  } };
  page.setData({ inputText: "傍晚坐在阳台上，终于能歇一会儿。" });
  await callPage(page, "send");
  page.setData({ inputText: "我不用赶着去做下一件事。" });
  await callPage(page, "send");
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => !call.storyId), "objective book text is not used for AI rewriting");
  assert.ok(calls[1].conversation.some((turn: any) => turn.text === "阳台上的哪一点让你放松？"));
  assert.equal((page.data.messages as any[]).filter(message => message.kind === "followup").length, 2);
  assert.equal(page.data.writingMode, "objective");
});

test("interview explains exhausted content-check quota beside its local template", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  page.ensureSession=async()=>undefined; // This test isolates the AI path; session persistence is covered separately.
  const previousApp = (globalThis as any).getApp;
  const previousWarn = console.warn;
  console.warn = () => undefined;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: true, aiReady: true } });
  context.after(() => { (globalThis as any).getApp = previousApp; console.warn = previousWarn; });
  (wx as any).cloud = { callFunction: async ({ name }: any) => {
    if (name === "recordAiConsent") return { result: { success: true } };
    throw { errMsg: "cloud.callFunction:fail Error: 今日内容安全检查额度已用完，请稍后再试" };
  } };
  page.setData({ inputText: "我想把这句话留下。", answers: [], messages: [], askedDimensions: [] });
  await callPage(page, "send");
  const messages = page.data.messages as Array<{ kind: string; text: string; label: string }>;
  assert.equal(messages.find(message => message.kind === "answer")?.text, "我想把这句话留下。");
  assert.equal(messages.find(message => message.kind === "followup")?.label, "小忆今天有点迟钝，先按常问的陪你说");
  assert.equal(page.data.asking, false);
});

test("continue chatting in an objective book keeps all three turns without modifying the book", async context => {
  const state = createInitialRoomState();
  state.stories = [{ id: "story-daily", familyId: "local", title: "日常", writingMode: "objective", memoryIds: [], protagonistMemberIds: [], createdAt: "2026-09-23T00:00:00Z", updatedAt: "2026-09-23T00:00:00Z", version: 0 }];
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  page.ensureSession=async()=>undefined; // This test isolates the AI path; session persistence is covered separately.
  await callPage(page, "onLoad", { storyId: "story-daily" });
  const previousApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: true, aiReady: true } });
  context.after(() => { (globalThis as any).getApp = previousApp; });
  const calls: any[] = [];
  (wx as any).cloud = { callFunction: async ({ name, data }: any) => {
    if (name === "recordAiConsent") return { result: { success: true } };
    assert.equal(name, "chatInterview"); calls.push(data);
    return { result: { dimension: "feeling", text: calls.length === 1 ? "阳台上的哪一点让你放松？" : "这份自在和以前有什么不同？" } };
  } };
  page.setData({ inputText: "傍晚坐在阳台上，终于能歇一会儿。" });
  await callPage(page, "send");
  page.setData({ inputText: "我不用赶着去做下一件事。" });
  await callPage(page, "send");
  page.setData({ inputText: "我想给自己留一点慢下来的时间。" });
  await callPage(page, "send");
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => !call.storyId), "objective book text is not used for AI rewriting");
  assert.ok(calls[1].conversation.some((turn: any) => turn.text === "阳台上的哪一点让你放松？"));
  assert.equal((page.data.messages as any[]).filter(message => message.kind === "followup").length, 3);
  assert.equal(page.data.writingMode, "objective");
  assert.equal(page.data.asking, false);
  assert.equal(calls[2].previousAnswers.length, 2);
  assert.equal(calls[2].conversation.filter((turn: any) => turn.role === "user").length, 2);
  assert.deepEqual(storage.roomState(), state, "chatting must not rewrite or save the existing book");
});

test("organizing an unlinked memory survives choosing an empty story and writes only after preview confirmation", async context => {
  const state = createInitialRoomState();
  state.storyMigration = { version: 1, status: "active", pending: [] };
  state.stories = ["a", "b"].map(id => ({ id: `story-${id}`, familyId: "local", title: id === "a" ? "旧篇" : "新篇", writingMode: "objective" as const, memoryIds: id === "a" ? ["demo-personal-rain"] : [], protagonistMemberIds: [], createdAt: "2026-09-23T00:00:00Z", updatedAt: "2026-09-23T00:00:00Z", version: 0 }));
  state.contributions.push(createContribution({ id: "new-fragment", authorMemberId: "owner", authorName: "林岚", relation: "自己", text: "我在阳台上坐了一会儿，终于不用赶时间。", scope: "personal", visibility: "private" }));
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  page.requestedStoryKey = "story-a";
  page.requestedMemoryIds = ["new-fragment"];
  page.openOrganizeOnLoad = true;
  await callPage(page, "refresh");
  assert.equal(page.data.panel, "organize");
  assert.deepEqual(page.organizeSelection, ["new-fragment"]);
  await callPage(page, "onOrganizeBook", { detail: { value: "story-b" } });
  assert.equal(page.data.storyId, "story-b");
  assert.equal(page.data.organizeBookKey, "story-b");
  assert.equal(page.data.panel, "organize");
  assert.deepEqual(page.organizeSelection, ["new-fragment"]);
  assert.deepEqual((page.data.organizeRows as any[]).filter(row => row.checked).map(row => row.id), ["new-fragment"]);
  assert.equal(storage.roomState().manuscriptRevisions, undefined);
  await callPage(page, "runOrganize");
  assert.equal(page.data.panel, "organize-preview", String(page.data.saveNotice));
  assert.match(String(page.data.previewText), /阳台/);
  assert.equal(storage.roomState().manuscriptRevisions, undefined, "preview never writes chapter text");
  await callPage(page, "confirmOrganize");
  assert.equal(page.data.panel, "", String(page.data.saveNotice));
  const saved = storage.roomState();
  const revision = saved.manuscriptRevisions?.find(item => item.storyId === "story-b");
  assert.deepEqual(revision?.draft.chapters?.[0].memoryIds, ["new-fragment"]);
  assert.match(JSON.stringify(revision?.draft.chapters?.[0].content), /阳台/);
  assert.deepEqual(saved.stories?.find(story => story.id === "story-a")?.memoryIds, ["demo-personal-rain"]);
  assert.equal(saved.contributions.find(memory => memory.id === "new-fragment")?.text, "我在阳台上坐了一会儿，终于不用赶时间。");
});

test("全部回忆 lists every memory and opens its full saved text before chat", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("recall"));
  await callPage(page, "refresh");

  const items = page.data.items as Array<{ id: string; title: string; storyLabel: string; storyTitle: string }>;
  assert.deepEqual(items.map((item) => item.id), ["demo-personal-rain"], "family-review posts are not memories to continue");
  assert.equal(items[0].storyLabel, "外公接我放学");

  callPage(page, "continueMemory", { currentTarget: { dataset: { id: items[0].id, title: items[0].storyTitle } } });
  const url = String(last(storage.navigations));
  assert.match(url, /^\/pages\/archive\/archive\?/);
  const query = new URLSearchParams(url.split("?")[1]);
  assert.equal(query.get("id"), "demo-personal-rain");
  assert.equal(storage.roomState().contributions.length, createInitialRoomState().contributions.length, "picking one changes nothing");
});

test("全部回忆 opens a chosen memory regardless of placement ambiguity", async (context) => {
  const state = createInitialRoomState();
  state.storyMigration = { version: 1, status: "active", pending: [] };
  state.stories = [
    { id: "story-rain-a", familyId: "local", title: "雨天 A", bookTitle: "雨天 A", writingMode: "objective", memoryIds: ["demo-personal-rain"], protagonistMemberIds: [], createdAt: "2026-09-17T00:00:00.000Z", updatedAt: "2026-09-17T00:00:00.000Z", version: 0, currentRevisionId: "" },
    { id: "story-rain-b", familyId: "local", title: "雨天 B", bookTitle: "雨天 B", writingMode: "creative", memoryIds: ["demo-personal-rain"], protagonistMemberIds: [], createdAt: "2026-09-17T00:00:00.000Z", updatedAt: "2026-09-17T00:00:00.000Z", version: 0, currentRevisionId: "" },
  ];
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("recall"));

  await callPage(page, "refresh");
  let item = (page.data.items as Array<{ id: string; storyId: string; needsStoryChoice: boolean }>).find(row => row.id === "demo-personal-rain")!;
  assert.equal(item.needsStoryChoice, true);
  callPage(page, "continueMemory", { currentTarget: { dataset: { id: item.id, title: "外公接我放学", story: "", choice: true } } });
  let query = new URLSearchParams(String(last(storage.navigations)).split("?")[1]);
  assert.equal(query.get("id"), "demo-personal-rain");

  wx.setStorageSync("shiguang-current-story-id-v1", "story-rain-b");
  await callPage(page, "refresh");
  item = (page.data.items as Array<{ id: string; storyId: string; needsStoryChoice: boolean }>).find(row => row.id === "demo-personal-rain")!;
  assert.equal(item.storyId, "story-rain-b");
  assert.equal(item.needsStoryChoice, false);
  callPage(page, "continueMemory", { currentTarget: { dataset: { id: item.id, title: "外公接我放学", story: item.storyId, choice: false } } });
  query = new URLSearchParams(String(last(storage.navigations)).split("?")[1]);
  assert.equal(query.get("id"), "demo-personal-rain");
});

test("the memory archive lists quick notes from the shared memory pool", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("archive"));

  await callPage(page, "refresh");

  assert.equal(page.data.memberName, "林岚");
  assert.deepEqual(
    (page.data.notes as Array<{ id: string }>).map((note) => note.id),
    ["demo-personal-rain"],
  );
  assert.equal(page.data.hasNotes, true);
});

test("the memory archive never offers a deleted story while editing a memory", async (context) => {
  const state = createInitialRoomState();
  state.deletedStories = [{
    key: "story:外公接我放学",
    title: "外公接我放学",
    deletedAt: "2026-09-16T00:00:00.000Z",
  }];
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("archive"));

  await callPage(page, "refresh");

  assert.deepEqual(page.data.storyOptions, []);
});

test("the memory archive filters story names and confirms a new story before organizing", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("archive"));

  await callPage(page, "refresh");
  await callPage(page, "openMemory", { currentTarget: { dataset: { id: "demo-personal-rain" } } });
  callPage(page, "startDocumentEdit");

  callPage(page, "onEditStory", { detail: { value: "外公" } });
  assert.deepEqual(page.data.storySuggestions, ["外公接我放学"]);
  assert.equal(page.data.storyCreateTitle, "外公");

  callPage(page, "onEditStory", { detail: { value: "新的故事" } });
  assert.deepEqual(page.data.storySuggestions, []);
  assert.equal(page.data.storyCreateTitle, "新的故事");

  callPage(page, "createEditStory");
  assert.equal(page.data.editStory, "新的故事");
  assert.equal(page.data.storyCreateTitle, "");

  await callPage(page, "createDocumentPreview");
  await callPage(page, "savePreview", { currentTarget: { dataset: { mode: "update-current" } } });
  assert.equal(storage.roomState().contributions.find(item => item.id === "demo-personal-rain")?.storyTitle, "新的故事");

  callPage(page, "organizeIntoBook");
  const query = new URLSearchParams(String(last(storage.navigations)).split("?")[1]);
  assert.equal(query.get("storyId"), "story:新的故事");
  assert.equal(query.get("memoryIds"), "demo-personal-rain");
});

test("the memory archive requires confirming a typed new story before previewing or saving", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const modals: string[] = [];
  const page = instantiate(await pageDefinition("archive"));

  await callPage(page, "refresh");
  await callPage(page, "openMemory", { currentTarget: { dataset: { id: "demo-personal-rain" } } });
  callPage(page, "startDocumentEdit");

  (wx as any).showModal = ({ title, success }: { title: string; success?: (result: { confirm: boolean; cancel: boolean }) => void }) => {
    modals.push(title);
    success?.({ confirm: false, cancel: true });
  };
  callPage(page, "onEditStory", { detail: { value: "未确认故事" } });
  await callPage(page, "createDocumentPreview");
  assert.deepEqual(modals, ["新建故事？"]);
  assert.equal(page.data.previewOpen, false);
  assert.equal(page.data.storyCreateTitle, "未确认故事");

  callPage(page, "chooseEditStory", { currentTarget: { dataset: { title: "" } } });
  await callPage(page, "createDocumentPreview");
  assert.equal(page.data.previewOpen, true);

  (wx as any).showModal = ({ title, success }: { title: string; success?: (result: { confirm: boolean; cancel: boolean }) => void }) => {
    modals.push(title);
    success?.({ confirm: true, cancel: false });
  };
  callPage(page, "onEditStory", { detail: { value: "保存前确认" } });
  await callPage(page, "savePreview", { currentTarget: { dataset: { mode: "update-current" } } });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(page.data.storyCreateTitle, "");
  assert.equal(storage.roomState().contributions.find(item => item.id === "demo-personal-rain")?.storyTitle, "保存前确认");
  assert.deepEqual(modals, ["新建故事？", "新建故事？"]);
});

test("the memory archive supports swipe reveal and deleting a quick note", async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("archive"));

  await callPage(page, "refresh");
  callPage(page, "onNoteTouchStart", {
    currentTarget: { dataset: { id: "demo-personal-rain" } },
    touches: [{ clientX: 260, clientY: 120 }],
  });
  callPage(page, "onNoteTouchEnd", {
    currentTarget: { dataset: { id: "demo-personal-rain" } },
    changedTouches: [{ clientX: 170, clientY: 124 }],
  });

  assert.equal(page.data.swipedItemId, "demo-personal-rain");

  await callPage(page, "confirmDeleteMemory", "demo-personal-rain");

  assert.ok(
    storage.roomState().contributions.some((memory) => memory.id === "demo-personal-rain" && memory.deletedAt),
    "everyday delete moves the memory into recently deleted instead of erasing it",
  );
  assert.equal(page.data.noteCount, 0);
  assert.equal(page.data.hasItems, false);
  assert.equal(last(storage.toasts), "已放进最近删除");

  const shelf = instantiate(await pageDefinition("stories"));
  await callPage(shelf, "refresh");
  const deleted = shelf.data.deletedItems as Array<{ type: string; id: string }>;
  assert.deepEqual(deleted.map((item) => [item.type, item.id]), [["memory", "demo-personal-rain"]]);
  assert.equal(shelf.data.deletedMemoryCount, 1);
  await callPage(shelf, "restoreItem", { currentTarget: { dataset: { type: "memory", id: "demo-personal-rain" } } });
  assert.equal((shelf.data.deletedItems as unknown[]).length, 0);
  assert.ok(storage.roomState().contributions.some((memory) => memory.id === "demo-personal-rain" && !memory.deletedAt));
});

test("the memory archive retains both telling styles as original records", async (context) => {
  const state = createInitialRoomState();
  state.contributions.push(createContribution({
    authorMemberId: "owner",
    authorName: "林岚",
    relation: "自己",
    text: "我慢慢讲起那年夏天的故事。",
    memoryType: "memoir",
    scope: "personal",
    visibility: "private",
  }));
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("archive"));

  callPage(page, "onLoad", { tab: "memoir" });
  await callPage(page, "refresh", state);

  assert.equal(page.data.activeTab, "memoir");
  assert.equal(page.data.memoirCount, 1);
  assert.equal((page.data.archiveItems as Array<{ text: string }>).length, 2);
});

test("memory edits and story assignment preserve originals and independent readership", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("archive"));
  await callPage(page, "refresh");
  await callPage(page, "openMemory", { currentTarget: { dataset: { id: "demo-personal-rain" } } });
  const original = storage.roomState().contributions.find(item => item.id === "demo-personal-rain")!;
  const count = storage.roomState().contributions.length;
  page.setData({ editTitle: "测试修改", editText: "这是修改后的虚构记忆。", editStory: "新的故事" });
  await callPage(page, "createDocumentPreview");
  await callPage(page, "savePreview", { currentTarget: { dataset: { mode: "update-current" } } });
  assert.equal(storage.roomState().contributions.length, count);
  const updated = storage.roomState().contributions.find(item => item.id === original.id)!;
  assert.equal(updated.storyTitle, "新的故事");
  assert.deepEqual(updated.sharedWithMemberIds, original.sharedWithMemberIds);
  const stories = instantiate(await pageDefinition("stories"));
  await callPage(stories, "refresh");
  assert.ok((stories.data.stories as Array<{ title: string }>).some(item => item.title === "新的故事"));
  page.setData({ editStory: "" });
  await callPage(page, "createDocumentPreview");
  await callPage(page, "savePreview", { currentTarget: { dataset: { mode: "update-current" } } });
  assert.equal(storage.roomState().contributions.find(item => item.id === original.id)?.storyTitle, undefined);
});

test("creating a book and adding a person are separate operations", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const books = instantiate(await pageDefinition("profiles"));
  callPage(books, "onLoad", { mode: "new-book" });
  books.setData({ nameInput: "新的记录档案" });
  await callPage(books, "createBook");
  const profileId = storage.currentMemberId();
  assert.equal(storage.roomState().members.find(item => item.id === profileId)?.kind, "recording-profile");
  const people = instantiate(await pageDefinition("profiles"));
  callPage(people, "onLoad", { mode: "people" });
  people.setData({ nameInput: "测试朋友", relationInput: "朋友" });
  await callPage(people, "addPerson");
  assert.equal(storage.currentMemberId(), profileId);
  const person = storage.roomState().members.find(item => item.name === "测试朋友")!;
  assert.equal(person.kind, "person");
  await callPage(people, "refresh");
  assert.ok((people.data.people as Array<{id: string}>).some(item => item.id === person.id));
  assert.ok(!(people.data.people as Array<{id: string}>).some(item => item.id === profileId), "the author's own book is not a listed person");
  const home = instantiate(await pageDefinition("index"));
  await callPage(home, "refresh");
  assert.ok(!(home.data.storyOptions as Array<{title: string}>).some(item => item.title === person.name), "people are not stories");
});

test("AI organizing starts a book; edits, saved versions and source changes preserve history", async context => {
  const previousApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: false } });
  context.after(() => { (globalThis as any).getApp = previousApp; });
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  callPage(page, "selectTool", { currentTarget: { dataset: { action: "generate" } } });
  assert.equal(page.data.panel, "organize");
  assert.equal(page.data.organizeTarget, "new");
  assert.deepEqual((page.data.organizeRows as any[]).map(row => [row.id, row.checked, row.where]), [["demo-personal-rain", true, "还没放进"]]);
  assert.equal(storage.roomState().manuscriptRevisions, undefined);
  const beforePreview = JSON.stringify(storage.roomState().manuscriptRevisions);
  await callPage(page, "runOrganize");
  assert.equal(page.data.panel, "organize-preview");
  assert.equal(JSON.stringify(storage.roomState().manuscriptRevisions), beforePreview, "preview must not save");
  await callPage(page, "confirmOrganize");
  const organized = page.data.draft as any;
  assert.equal(organized.title, "林岚的人生之书", "the AI never names the book");
  assert.equal(organized.chapters[0].title, "外公接我放学");
  assert.deepEqual(organized.chapters[0].memoryIds, ["demo-personal-rain"]);
  assert.doesNotMatch(JSON.stringify(organized.chapters[0].content), /认真地收在这里|“/, "no template filler or quotes");
  assert.equal(page.data.view, "chapter");
  assert.equal(page.data.panel, "");
  assert.equal(page.data.canUndo, false, "nothing to undo into for a brand-new book");
  const first = (page.data.history as Array<{ id: string }>)[0].id;
  callPage(page, "onEditTitle", { detail: { value: "我亲手改的标题" } });
  callPage(page, "onEditorInput", { detail: { delta: { ops: [{ insert: "我自己改写的正文。" }] }, text: "我自己改写的正文。" } });
  await callPage(page, "saveEdits");
  assert.equal((page.data.draft as { title: string }).title, "我亲手改的标题");
  await callPage(page, "saveVersion");
  assert.ok((page.data.history as Array<{ id: string }>).some(item => item.id === first));
  const count = storage.roomState().manuscriptRevisions!.length;
  const revision = storage.roomState().manuscriptRevisions!.find(item => item.id === first)!;
  const fullRefresh = page.refresh as (...args: unknown[]) => Promise<void>;
  page.setData({panel: 'history'});
  page.refresh = async (...args: unknown[]) => {
    await fullRefresh.apply(page, args);
    // Cloud save responses can contain only the new current revision.
    page.setData({history: (page.data.history as Array<{ id: string }>).slice(0, 1)});
  };
  await callPage(page, "persist", revision.draft, revision.sourceFingerprint, "restore", "恢复测试版");
  assert.equal(storage.roomState().manuscriptRevisions!.length, count + 1);
  assert.ok(storage.roomState().manuscriptRevisions!.some(item => item.draft.title === "我亲手改的标题"));
  assert.ok((page.data.history as Array<{ id: string }>).some(item => item.id === first), 'restoring reloads old history even when the save response contains only the current revision');
  page.refresh = fullRefresh;
  page.setData({panel: ''});
  const { appendContribution } = await import("../miniprogram/services/roomStorage");
  appendContribution(createContribution({ authorMemberId: "owner", authorName: "测试者", relation: "自己", text: "新增的虚构记忆。", scope: "personal", visibility: "private" }));
  await callPage(page, "refresh");
  assert.ok(page.data.draft);
  assert.equal(page.data.stale, true);
  const refresh = page.refresh;
  page.refresh = async () => { throw new Error('页面绘制失败'); };
  const beforeFailure = storage.roomState().manuscriptRevisions!.length;
  assert.equal(await callPage(page, 'persist', revision.draft, revision.sourceFingerprint, 'version', '刷新故障验收'), false);
  assert.match(String(page.data.saveNotice), /已保存.*暂未刷新/);
  assert.equal(storage.roomState().manuscriptRevisions!.length, beforeFailure + 1);
  assert.ok(page.pendingSave, 'retain the acknowledged request ID until read-back succeeds');
  page.refresh = refresh;
  assert.equal(await callPage(page, 'persist', revision.draft, revision.sourceFingerprint, 'version', '刷新故障验收'), true);
  assert.equal(storage.roomState().manuscriptRevisions!.length, beforeFailure + 1, 'retry never creates a second version');
});

test("book candidates hide memories from deleted stories and include a newly saved fragment", async context => {
  const state = createInitialRoomState();
  state.deletedStories = [{
    key: "story:外公接我放学",
    title: "外公接我放学",
    deletedAt: "2026-09-13T00:00:00.000Z",
  }];
  state.contributions.push(createContribution({
    id: "just-saved",
    authorMemberId: "owner",
    authorName: "林岚",
    relation: "自己",
    text: "这是刚刚保存、还没有放进故事的新记忆。",
    scope: "personal",
    visibility: "private",
    now: new Date("2026-09-13T02:39:00.000Z"),
  }));
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));

  await callPage(page, "refresh");

  assert.deepEqual((page.data.unassigned as Array<{ id: string }>).map(item => item.id), ["just-saved"]);
  assert.equal(page.data.sourceCount, 1);
});

test("AI organizing lists every story instead of treating recording profiles as books", async context => {
  const state = createInitialRoomState();
  state.members = state.members.map(member => member.id === "owner"
    ? { ...member, kind: "recording-profile" as const }
    : { ...member, kind: "person" as const });
  state.contributions.push(createContribution({
    id: "another-story",
    authorMemberId: "owner",
    authorName: "林岚",
    relation: "自己",
    text: "后来我又想起了第一次离开家去远方的那一天。",
    storyTitle: "第一次去远方",
    scope: "personal",
    visibility: "private",
    now: new Date("2026-09-12T00:00:00.000Z"),
  }));
  state.manuscriptRevisions = [makeRevision("owner", {
    title: "我",
    paragraphs: ["已经整理好的正文。"],
    sourceCount: 1,
    generatedAt: "2026-09-10T00:00:00.000Z",
    generationMode: "local-demo",
  }, "", "draft", "当前稿")];
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));

  await callPage(page, "refresh");
  callPage(page, "showOrganize");

  assert.deepEqual(
    (page.data.organizeBooks as Array<{ title: string }>).map(item => item.title),
    ["我", "第一次去远方", "外公接我放学"],
  );
  const other = (page.data.organizeBooks as Array<{ id: string; title: string; memberId: string }>).find(item => item.title === "第一次去远方")!;
  assert.equal(other.memberId, "owner", "a story without chapters can still be selected in the current life book");

  callPage(page, "onOrganizeMemories", { detail: { value: ["demo-personal-rain"] } });
  await callPage(page, "onOrganizeBook", { detail: { value: other.id } });
  assert.equal(page.data.organizeBookKey, other.id);
  assert.equal(page.data.organizeTarget, "new");
  assert.deepEqual(
    (page.data.organizeRows as Array<{ id: string; checked: boolean }>).filter(item => item.checked).map(item => item.id),
    ["demo-personal-rain"],
    "choosing a destination preserves the memories the user selected",
  );
});

test("choosing a story only shows chapters associated with that story", async context => {
  const state = createInitialRoomState();
  state.contributions.push(createContribution({
    id: "another-story",
    authorMemberId: "owner",
    authorName: "林岚",
    relation: "自己",
    text: "第一次离开家去远方。",
    storyTitle: "第一次去远方",
    scope: "personal",
    visibility: "private",
    now: new Date("2026-09-12T00:00:00.000Z"),
  }));
  state.manuscriptRevisions = [makeRevision("owner", {
    title: "林岚的人生之书",
    paragraphs: [],
    sourceCount: 2,
    generatedAt: "2026-09-12T00:00:00.000Z",
    generationMode: "local-demo",
    chapters: [
      { id: "chapter-old", title: "外公接我放学", memoryIds: ["demo-personal-rain"], content: [{ text: "外公的故事。\n" }] },
      { id: "chapter-away", title: "第一次去远方", memoryIds: ["another-story"], content: [{ text: "远方的故事。\n" }] },
    ],
  }, "", "draft", "当前稿")];
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));

  await callPage(page, "refresh");
  const story = (page.data.organizeBooks as Array<{ id: string; title: string }>).find(item => item.title === "第一次去远方")!;
  await callPage(page, "onOrganizeBook", { detail: { value: story.id } });

  assert.deepEqual(
    (page.data.chapterRows as Array<{ id: string }>).map(item => item.id),
    ["chapter-away"],
  );
  assert.deepEqual(
    (page.data.organizeRows as Array<{ id: string }>).map(item => item.id),
    ["demo-personal-rain", "another-story"],
    "source picker offers the whole personal library while chapter targets remain scoped",
  );
});

test("AI organizing a chapter keeps the book title and every photo, and can be undone", async context => {
  const previousApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: false } });
  context.after(() => { (globalThis as any).getApp = previousApp; });
  const state = createInitialRoomState();
  const original = {
    title: "外公和雨天", paragraphs: ["前文", "中段"], sourceCount: 1, generatedAt: "", generationMode: "local-demo" as const,
    content: [{ text: "前文\n" }, { photoId: "photo-first" }, { text: "中段\n" }, { photoId: "photo-second" }],
  };
  state.personalDrafts = { owner: original };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  callPage(page, "showOrganize");
  assert.equal(page.data.organizeTarget, "chapter-1", "organizing from a chapter targets that chapter");
  callPage(page, "onOrganizeMethod", { detail: { value: "blend" } });
  const beforePreview = JSON.stringify(storage.roomState().manuscriptRevisions);
  await callPage(page, "runOrganize");
  assert.equal(page.data.panel, "organize-preview");
  assert.equal(JSON.stringify(storage.roomState().manuscriptRevisions), beforePreview, "preview must not save");
  await callPage(page, "confirmOrganize");
  const organized = page.data.draft as any;
  assert.equal(organized.title, "外公和雨天");
  const content = organized.chapters[0].content;
  assert.deepEqual(content.filter((item: any) => item.photoId).map((item: any) => item.photoId), ["photo-first", "photo-second"]);
  assert.match(content[0].text, /前文/, "the local fallback keeps the chapter's existing text");
  assert.match(content[0].text, /外公带着两把伞/);
  assert.match(page.data.saveNotice as string, /微信云开发还没连上/);
  assert.match(page.data.saveNotice as string, /2 张照片/);
  assert.equal(page.data.canUndo, true);
  await callPage(page, "undoOrganize");
  assert.deepEqual((page.data.draft as any).content, original.content, "undo restores the book as it was");
  assert.equal(page.data.canUndo, false);
  const revisions = storage.roomState().manuscriptRevisions!;
  assert.ok(revisions.some(item => item.label === "AI 整理第一章"), "the organized version stays in history");
  assert.deepEqual(revisions.find(item => item.id === "legacy-owner")!.draft, original);
});

test("chapters: an older book becomes chapter one and chapter changes leave other chapters untouched", async context => {
  const state = createInitialRoomState();
  const original = { title: "外公和雨天", paragraphs: ["原文"], content: [{ text: "原文\n" }, { photoId: "photo-keep" }], sourceCount: 1, generatedAt: "", generationMode: "local-demo" as const };
  state.personalDrafts = { owner: original };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  assert.equal(page.data.view, "chapter", "a single-chapter book opens straight into its text");
  assert.equal(page.data.chapterLabelText, "第一章");
  assert.deepEqual((page.data.unassigned as any[]).map(item => item.id), ["demo-personal-rain"]);
  callPage(page, "onBack");
  assert.equal(page.data.view, "contents");

  await callPage(page, "createChapter", { currentTarget: { dataset: { story: "外公接我放学" } } });
  let draft = page.data.draft as any;
  assert.equal(draft.chapters.length, 2);
  assert.equal(page.data.view, "chapter");
  assert.equal(page.data.chapterLabelText, "第二章");
  assert.deepEqual(draft.chapters[1].memoryIds, ["demo-personal-rain"]);
  assert.match(draft.chapters[1].content.map((item: any) => item.text || "").join(""), /我小时候最喜欢下雨天/,
    "starting a chapter from a story also writes its memory into the chapter body");
  assert.equal((page.data.unassigned as any[]).length, 0);
  const firstChapter = structuredClone(draft.chapters[0]);
  assert.ok(firstChapter.content.some((item: any) => item.photoId === "photo-keep"));

  callPage(page, "onEditChapterTitle", { detail: { value: "雨天的巷口" } });
  callPage(page, "onEditorInput", { detail: { delta: { ops: [{ insert: "新的一章正文\n" }] }, text: "新的一章正文\n" } });
  await callPage(page, "saveEdits");
  draft = page.data.draft as any;
  assert.equal(draft.title, "外公和雨天", "the book title is separate from chapter titles");
  assert.equal(draft.chapters[1].title, "雨天的巷口");
  assert.equal(draft.chapters[1].handEdited, true);
  assert.deepEqual(draft.chapters[0], firstChapter, "editing chapter two leaves chapter one and its photo untouched");
  assert.equal(draft.paragraphs[0], "第一章");

  await callPage(page, "removeFromChapter", { currentTarget: { dataset: { id: "demo-personal-rain" } } });
  await callPage(page, "addToChapter", { currentTarget: { dataset: { id: "demo-personal-rain" } } });
  draft = page.data.draft as any;
  assert.deepEqual(draft.chapters[1].memoryIds, ["demo-personal-rain"]);
  assert.match(draft.chapters[1].content.map((item: any) => item.text || "").join(""), /新的一章正文[\s\S]*我小时候最喜欢下雨天/,
    "placing a memory from inside a chapter updates that chapter body");
  await callPage(page, "removeFromChapter", { currentTarget: { dataset: { id: "demo-personal-rain" } } });
  callPage(page, "backToContents");
  callPage(page, "chooseChapterFor", { currentTarget: { dataset: { id: "demo-personal-rain" } } });
  assert.equal(page.data.panel, "assign");
  await callPage(page, "assignTo", { currentTarget: { dataset: { id: "chapter-1" } } });
  draft = page.data.draft as any;
  assert.deepEqual(draft.chapters[0].memoryIds, ["demo-personal-rain"]);
  assert.match(draft.chapters[0].content.map((item: any) => item.text || "").join(""), /我小时候最喜欢下雨天/,
    "placing a memory appends its original text to the selected chapter");
  assert.deepEqual(draft.chapters[0].content.filter((item: any) => item.photoId), firstChapter.content.filter((item: any) => item.photoId),
    "placing a memory preserves existing photos");

  callPage(page, "openChapter", { currentTarget: { dataset: { id: draft.chapters[1].id } } });
  await callPage(page, "deleteActiveChapter");
  draft = page.data.draft as any;
  assert.equal(draft.chapters.length, 1);
  assert.equal(page.data.view, "contents");
  const revisions = storage.roomState().manuscriptRevisions!;
  assert.ok(revisions.some(item => item.draft.chapters?.some(chapter => chapter.title === "雨天的巷口")), "the deleted chapter stays in history");
  assert.deepEqual(revisions.find(item => item.id === "legacy-owner")!.draft, original, "the older book version is never rewritten");
});

test("an empty book can start with a first chapter from a story", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  assert.equal(page.data.draft, null);
  assert.deepEqual(page.data.storyOptions, [{ title: "外公接我放学", count: 1 }]);
  await callPage(page, "createChapter", { currentTarget: { dataset: { story: "外公接我放学" } } });
  const draft = page.data.draft as any;
  assert.equal(draft.title, "林岚的人生之书");
  assert.equal(draft.chapters[0].title, "外公接我放学");
  assert.match(draft.chapters[0].content.map((item: any) => item.text || "").join(""), /我小时候最喜欢下雨天/);
  assert.equal(page.data.view, "chapter");
});

test("manuscript typing keeps native text and cursor ownership instead of echoing the document", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  page.setData({ draft: { title: "测试", paragraphs: ["原文"] }, editTitle: "测试", editBody: "原文" });
  const updates: Record<string, unknown>[] = [];
  page.setData = update => { updates.push(update); Object.assign(page.data, update); };
  const text = "开头的修改\n\n" + "长文中段。".repeat(600);
  callPage(page, "onEditorInput", { detail: { delta: { ops: [{ insert: text }] }, text } });
  callPage(page, "onEditorInput", { detail: { delta: { ops: [{ insert: text + "结尾" }] }, text: text + "结尾" } });
  callPage(page, "onEditTitle", { detail: { value: "新标题" } });
  assert.equal(page.data.editing, true);
  assert.equal(page.bodyBuffer, text + "结尾");
  assert.equal(page.titleBuffer, "新标题");
  assert.ok(updates.every(update => !("editBody" in update) && !("editTitle" in update)));
  assert.equal(updates.length, 1, "only the first edit changes the dirty indicator");
});

test("keyboard resizes only the editor area and dirty manuscripts cannot be replaced by history", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  callPage(page, "onKeyboardHeight", { detail: { height: 300 } });
  assert.equal(page.data.keyboardHeight, 300);
  callPage(page, "onKeyboardHeight", { detail: { height: 0 } });
  assert.equal(page.data.keyboardHeight, 0);
  page.setData({ editing: true, showHistory: false });
  callPage(page, "toggleHistory");
  assert.equal(page.data.showHistory, false);
  assert.ok(storage.toasts.some(text => text.includes("保存")));
});

test("keyboard layout subtracts height once even when Android shrinks its window", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const wxMock = (globalThis as any).wx;
  let height = 760;
  wxMock.getWindowInfo = () => ({ windowHeight: height, windowWidth: 390 });
  wxMock.onKeyboardHeightChange = () => {};
  wxMock.offKeyboardHeightChange = () => {};
  const page = instantiate(await pageDefinition("book"));
  callPage(page, "onLoad");
  height = 460;
  callPage(page, "onResize", { size: { windowHeight: height, windowWidth: 390 } });
  callPage(page, "onKeyboardHeight", { detail: { height: 300 } });
  assert.equal(page.data.viewportHeight, 460, "760 - 300, not shrunk viewport 460 - 300");
  callPage(page, "onResize", { size: { windowHeight: height, windowWidth: 390 } });
  assert.equal(page.data.viewportHeight, 460);
  callPage(page, "onKeyboardHeight", { detail: { height: 0 } });
  assert.equal(page.data.viewportHeight, 760);
  callPage(page, "onUnload");
});



test("home book cover is a horizontal swiper with direct-open affordance", () => {
  const home = readFileSync("miniprogram/pages/index/index.wxml", "utf8");
  const template = home + readFileSync("miniprogram/templates/story-book-cover.wxml", "utf8");
  const styles = readFileSync("miniprogram/pages/index/index.wxss", "utf8") + readFileSync("miniprogram/styles/story-book-cover.wxss", "utf8");
  assert.match(home, /<template is="story-book-cover"/);
  assert.match(template, /class="book-stat-action book-stat-video"[^>]*bindtap="openCoverVideo"/);
  assert.match(template, /<swiper[\s\S]*class="book-swiper"[\s\S]*bindchange="onBookSlideChange"/);
  assert.doesNotMatch(template, /<swiper[\s\S]*class="book-swiper"[\s\S]*vertical/);
  assert.match(template, /wx:for="{{bookSlides}}"/);
  assert.match(template, /左右滑动换书 · 轻触打开 · 长按管理/);
  assert.match(template, /class="book-cover-picture" wx:if="{{item.bookArtUrl}}"/);
  assert.match(template, /class="book-cover-picture-art"[\s\S]*src="{{item.bookArtUrl}}"[\s\S]*mode="scaleToFill"/);
  assert.doesNotMatch(template, /class="book-cover-frame/);
  assert.match(template, /wx:else[\s\S]*class="ancient-book-art"[\s\S]*story-book-cover\.png[\s\S]*mode="aspectFill"/);
  assert.match(template, /class="book-cover-copy {{item.bookArtUrl \|\| item.sharedCoverUrl \? 'book-cover-copy-printed' : ''}}/);
  assert.doesNotMatch(template, /book-cover-dominant|book-cover-paper-texture|book-cover-material(?:\s|"|-color)|book-cover-picture-wash|ancient-book-art-overlay|story-book-spine|story-switcher-book-edges|capture-memoir-book|onBookCoverLoad|story-book-cover-material-texture\.png/);
  assert.match(styles, /\.book-swiper[^{]*{[^}]*height: 850rpx/);
  assert.doesNotMatch(styles, /\.book-cover-leaf::before|\.book-cover-leaf::after|repeating-linear-gradient\(90deg|book-cover-dominant|book-cover-paper-texture|book-custom-cover|ancient-book-art-overlay|book-cover-picture-wash|background-image: url\("\/assets\/illustrations\/story-book-cover\.png"\)/);
  assert.match(styles, /\.book-cover-picture[^{]*{[^}]*inset: 0/);
  assert.match(styles, /\.book-cover-picture-art[^{]*{[^}]*inset: 0/);
  assert.match(styles, /\.book-cover-picture-art[^{]*{[^}]*width: 100%/);
  assert.match(styles, /\.book-cover-picture-art[^{]*{[^}]*height: 100%/);
  assert.doesNotMatch(styles, /\.book-cover-picture-art[^{]*{[^}]*opacity:/);
  assert.match(styles, /\.book-stat-action[^{]*{[^}]*background: transparent/);
  assert.match(styles, /\.book-stat-action[^{]*{[^}]*border: 0/);
  assert.match(styles, /\.book-stat-action \+ \.book-stat-action::before[^{]*{[^}]*content: "•"/);
  assert.doesNotMatch(template, /class="book-rail/);
});

test("the home cover Video action opens the tapped story without changing the active book or firing the directory route", async () => {
  const wxMock = installWxMock(createInitialRoomState());
  const home = instantiate(await pageDefinition("index"));
  home.setData({ storyId: "story-current", activeBookIndex: 0, bookSlides: [{ storyId: "story-current" }, { storyId: "story-tapped" }] });
  callPage(home, "openCoverVideo", { currentTarget: { dataset: { story: "story-tapped" } } });
  callPage(home, "openCoverVideo", { currentTarget: { dataset: { story: "story-unlisted" } } });
  assert.deepEqual(wxMock.navigations, ["/pages/book/book?storyId=story-tapped&view=film"]);
  assert.equal(home.data.activeBookIndex, 0);
  assert.equal(home.data.storyId, "story-current");
  assert.equal(home.data.bookOpening, false);

  const calls: unknown[] = [];
  (wx as any).cloud = { callFunction: async ({ data }: any) => { calls.push(data); return { result: { film: null } }; } };
  const video = instantiate(await pageDefinition("book"));
  callPage(video, "onLoad", { storyId: "story-tapped", view: "film" });
  callPage(video, "onShow");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [{ action: "mailboxBookFilm", storyId: "story-tapped" }]);
  assert.equal(video.data.bookFilmOpen, true);
  assert.equal(video.data.bookFilm, null);
  assert.equal(video.data.bookFilmError, "");
  callPage(video, "mailboxBookBack");
  assert.equal(wxMock.backCount(), 1);
});

test("a received cover flags a new source revision on that copy and clears it after reading", async context => {
  const wxMock = installWxMock(createInitialRoomState());
  context.after(wxMock.restore);
  const home = instantiate(await pageDefinition("index"));
  const { markBookUpdateRead } = await import("../miniprogram/services/bookFilm");
  const id = "12345678-1234-4234-8234-123456789abc";
  const storyId = `story-received-${id}-${"a".repeat(44)}`;
  const baseline = "a".repeat(64);
  let current = baseline;
  let live = true;
  const cover = { storyId, coverImageId: "", title: "同名故事" };
  const own = { storyId: "story-own", coverImageId: "", title: "同名故事" };
  (wx as any).cloud = { callFunction: async ({ data }: any) => {
    assert.deepEqual(data, { action: "mailboxSavedBook", storyId });
    return { result: { document: { id, mine: false, shared: live, ...(live ? { sourceVersion: { baseline, current } } : {}) } } };
  } };
  async function refreshCover() {
    home.coverRequests = {};
    home.setData({ storyId, activeBookIndex: 0, bookSlides: [{ ...cover }, { ...own }] });
    callPage(home, "preloadBookCovers", 0);
    await new Promise(resolve => setImmediate(resolve));
    return home.data.bookSlides as Array<{ hasSourceUpdate?: boolean }>;
  }
  assert.equal((await refreshCover())[0].hasSourceUpdate, false);
  current = "b".repeat(64);
  const slides = await refreshCover();
  assert.equal(slides[0].hasSourceUpdate, true);
  assert.equal(slides[1].hasSourceUpdate, undefined);
  for (const id of [own.storyId, storyId]) callPage(home, "openBookSourceUpdate", { currentTarget: { dataset: { story: id } } });
  assert.deepEqual(wxMock.navigations, [`/packages/web-mailbox/pages/index/index?savedBookId=${storyId}&view=source`]);
  assert.equal(home.data.bookOpening, false);
  assert.equal(home.data.storyId, storyId);
  markBookUpdateRead(storyId, { baseline, current });
  assert.equal((await refreshCover())[0].hasSourceUpdate, false);
  current = "c".repeat(64);
  assert.equal((await refreshCover())[0].hasSourceUpdate, true);
  live = false;
  assert.equal((await refreshCover())[0].hasSourceUpdate, false);
});

test("writing UI uses native fields without an expanding textarea or bottom navigation", () => {
  const template = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  assert.match(template, /<input[^>]*bindinput="onEditTitle"/);
  assert.match(template, /<editor[^>]*bindinput="onEditorInput"/);
  assert.doesNotMatch(template, /writing-heading|writing-status/);
  assert.match(template, /bindtap="showMore"/);
  assert.match(template, /data-action="import"[^>]*bindtap="choosePhotoAction"/);
  assert.match(template, /viewportHeight/);
  assert.doesNotMatch(template, /100vh\s*-/, "do not subtract a keyboard from a shrinking CSS viewport");
  const styles = readFileSync("miniprogram/pages/book/book.wxss", "utf8");
  assert.match(styles, /\.writing-toolbar > \.tool-button[^}]*width: 20%/);
  assert.match(styles, /\.tool-button[^}]*white-space: nowrap/);
  assert.ok(template.indexOf('bindtap="saveCurrentArticle"') < template.indexOf('class="writing-fields"'));
  assert.doesNotMatch(template, /<story-switcher|bindtap="editManuscript"/);
});

test("a selected manuscript excerpt is shared only with the chosen family members", async context => {
  const state = createInitialRoomState();
  state.personalDrafts = { owner: { title: "林岚的人生之书", paragraphs: ["外公撑着伞在巷口等我。"], sourceCount: 1, generatedAt: "", generationMode: "local-demo" } };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  page.editorContext = {
    getSelectionText: ({ success }: any) => success({ text: "外公撑着伞在巷口等我。" }),
    setContents: ({ success }: any) => success(),
  };
  page.setData({ editorReady: true });

  callPage(page, "openShareSelection");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.panel, "share-excerpt");
  assert.equal(page.data.shareText, "外公撑着伞在巷口等我。");
  callPage(page, "onShareRecipients", { detail: { value: ["member-1"] } });
  await callPage(page, "sendExcerpt");

  const excerpt = storage.roomState().contributions.find(item => item.title?.includes("摘录"));
  assert.ok(excerpt);
  assert.equal(excerpt.text, "外公撑着伞在巷口等我。");
  assert.deepEqual(excerpt.relatedMemberIds, ["member-1"]);
  assert.deepEqual(excerpt.sharedWithMemberIds, ["member-1"]);
  assert.equal(page.data.panel, "");
  assert.match(String(page.data.saveNotice), /已发送给林秋/);
});

test("a migrated story sends only its saved revision reference through the trusted excerpt service",async context=>{
  const state=createInitialRoomState();
  const chapter={id:"chapter-a",title:"巷口",memoryIds:[],content:[{text:"外公撑着伞在巷口等我。"}]};
  state.storyMigration={version:1,status:"active",pending:[]};
  state.stories=[{id:"story-a",familyId:"family_owner",title:"旧城",bookTitle:"旧城",writingMode:"objective",version:2,
    currentRevisionId:"revision-a",protagonistMemberIds:[],memoryIds:[],createdAt:"2026-09-18T00:00:00Z",updatedAt:"2026-09-18T00:00:00Z"}];
  state.manuscriptRevisions=[{id:"revision-a",storyId:"story-a",memberId:"owner",kind:"version",label:"保存",savedAt:"2026-09-18T00:00:00Z",
    sourceFingerprint:"",draft:{title:"旧城",chapters:[chapter],content:[{text:"第一章　巷口\n\n"},{text:chapter.content[0].text},{text:"\n"}],
      paragraphs:["第一章　巷口","外公撑着伞在巷口等我。"],sourceCount:0,generatedAt:"2026-09-18T00:00:00Z",generationMode:"local-demo"}}];
  const storage=installWxMock(state);context.after(storage.restore);
  const original=storySharing.shareExcerpt,calls:any[]=[];
  storySharing.shareExcerpt=async input=>{calls.push(input);return {ok:true,contributionId:"excerpt-one",recipientMemberIds:input.recipientMemberIds};};
  context.after(()=>{storySharing.shareExcerpt=original;});
  const page=instantiate(await pageDefinition("book"));
  page.requestedStoryKey="story-a";page.activeChapterId="chapter-a";page.data.view="chapter";
  await callPage(page,"refresh");
  await callPage(page,"prepareExcerptShare","外公撑着伞在巷口等我。");
  callPage(page,"onShareRecipients",{detail:{value:["member-1"]}});
  await callPage(page,"sendExcerpt");
  assert.equal(calls.length,1);
  assert.deepEqual({...calls[0],requestId:"stable"},{
    storyId:"story-a",revisionId:"revision-a",expectedVersion:2,chapterId:"chapter-a",text:"外公撑着伞在巷口等我。",
    recipientMemberIds:["member-1"],requestId:"stable",
  });
  assert.equal(storage.roomState().contributions.some(item=>item.title?.includes("摘录")),false);
  assert.match(String(page.data.saveNotice),/已发送给林秋/);
});

test("sharing a manuscript excerpt requires an actual selection and a recipient", async context => {
  const state = createInitialRoomState();
  state.personalDrafts = { owner: { title: "书", paragraphs: ["正文"], sourceCount: 1, generatedAt: "", generationMode: "local-demo" } };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  page.editorContext = { getSelectionText: ({ success }: any) => success({ text: "" }) };
  page.setData({ editorReady: true });
  callPage(page, "openShareSelection");
  assert.equal(last(storage.toasts), "请先在正文里选中一段文字");
  await callPage(page, "prepareExcerptShare", "正文");
  await callPage(page, "sendExcerpt");
  assert.equal(last(storage.toasts), "请选择要发送给谁");
  assert.equal(storage.roomState().contributions.filter(item => item.title?.includes("摘录")).length, 0);
});

test("discard restores native field seeds while a failed validation retains the typed draft", async context => {
  const state = createInitialRoomState();
  state.personalDrafts = { owner: { title: "原稿", paragraphs: ["原文"], sourceCount: 1, generatedAt: "", generationMode: "local-demo" } };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  callPage(page, "onEditorInput", { detail: { delta: { ops: [{ insert: "还没保存的正文" }] }, text: "还没保存的正文" } });
  callPage(page, "onEditTitle", { detail: { value: "" } });
  await callPage(page, "saveEdits");
  assert.equal(page.data.editing, true);
  assert.equal(page.bodyBuffer, "还没保存的正文");
  const editorKey = (page.data.editorKeys as number[])[0];
  callPage(page, "cancelEdit");
  assert.equal(page.data.editing, false);
  assert.equal(page.bodyBuffer, "原文");
  assert.equal(page.data.editTitle, "原稿");
  assert.equal((page.data.editorKeys as number[])[0], editorKey + 1);
});

test("native photo picker inserts into the manuscript and saved local photo ordering survives reopen", async context => {
  const state = createInitialRoomState();
  state.personalDrafts = { owner: { title: "图文测试", paragraphs: ["前文", "后文"], sourceCount: 1, generatedAt: "", generationMode: "local-demo" } };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const photoRecords = new Map<string, unknown>();
  const wxMock = (globalThis as any).wx;
  const getStorage = wxMock.getStorageSync;
  const setStorage = wxMock.setStorageSync;
  wxMock.env = { USER_DATA_PATH: "wxfile://usr" };
  wxMock.getStorageSync = (key: string) => photoRecords.has(key) ? photoRecords.get(key) : getStorage(key);
  wxMock.setStorageSync = (key: string, value: unknown) => key.startsWith("shiguang-local-photo-") ? photoRecords.set(key, value) : setStorage(key, value);
  wxMock.chooseMedia = ({ success, mediaType }: any) => {
    assert.deepEqual(mediaType, ["image"]);
    success({ tempFiles: [{ tempFilePath: "wxfile://tmp/photo.jpg", size: 123 }] });
  };
  wxMock.getFileSystemManager = () => ({ saveFile: ({ success }: any) => success({ savedFilePath: "wxfile://usr/photo.jpg" }), accessSync: () => {} });
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  let delta: any = { ops: [{ insert: "前文\n" }, { insert: "后文\n" }] };
  page.editorContext = {
    getContents: ({ success }: any) => success({ delta, text: "前文\n后文\n" }),
    insertImage: ({ src, success }: any) => { delta.ops.splice(1, 0, { insert: { image: src } }); success(); },
    setContents: ({ delta: next, success }: any) => { delta = next; success(); },
  };
  page.setData({ editorReady: true });
  await callPage(page, "addPhoto");
  assert.equal(page.data.editing, true);
  assert.equal(page.data.pickingPhoto, false);
  await callPage(page, "saveEdits");
  assert.equal(page.data.saveNotice, "修改已保存");
  const saved = (page.data.draft as any).chapters[0].content;
  assert.ok(saved[1].photoId);
  assert.ok(!JSON.stringify(page.data.draft).includes("wxfile"));
  const reopened = instantiate(await pageDefinition("book"));
  await callPage(reopened, "refresh");
  assert.deepEqual((reopened.data.draft as any).chapters[0].content, saved);
  assert.equal((reopened.photoPaths as any)[saved[1].photoId], "wxfile://usr/photo.jpg");
});

test("reopening an old cached photo seeds an actual editor image, not its identifier", async context => {
  const state = createInitialRoomState();
  const id = "photo-old-cache";
  const path = "wxfile://store_existing.jpg";
  state.personalDrafts = { owner: { title: "旧照片", paragraphs: ["前文【本机照片：photo-old-cache】后文"], sourceCount: 1, generatedAt: "", generationMode: "local-demo" } };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const wxMock = (globalThis as any).wx;
  wxMock.env = { USER_DATA_PATH: "wxfile://usr" };
  wxMock.setStorageSync("shiguang-local-" + id, path);
  wxMock.getFileSystemManager = () => ({
    getSavedFileList: ({ success }: any) => success({ fileList: [{ filePath: path }] }),
    accessSync: (value: string) => assert.equal(value, path),
  });
  const page = instantiate(await pageDefinition("book"));
  let shown: any;
  page.editorContext = { setContents: ({ delta, success }: any) => { shown = delta; success(); } };
  await callPage(page, "refresh");
  assert.deepEqual(shown.ops[1].insert, { image: path });
  assert.ok(!JSON.stringify(shown).includes(id));
  assert.equal(page.data.editorReady, true);
  assert.equal(page.data.editing, false);
});

test("slow photo lookup never replaces text typed while a refresh was loading", async context => {
  const state = createInitialRoomState();
  state.personalDrafts = { owner: { title: "图文测试", paragraphs: ["原文"], content: [{ text: "原文" }, { photoId: "photo-old-cache" }], sourceCount: 1, generatedAt: "", generationMode: "local-demo" } };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const wxMock = (globalThis as any).wx;
  wxMock.env = { USER_DATA_PATH: "wxfile://usr" };
  wxMock.setStorageSync("shiguang-local-photo-old-cache", "wxfile://store_existing.jpg");
  let finishLookup: any;
  let started: () => void;
  const lookupStarted = new Promise<void>(resolve => { started = resolve; });
  wxMock.getFileSystemManager = () => ({ getSavedFileList: ({ success }: any) => { finishLookup = success; started(); }, accessSync: () => {} });
  const page = instantiate(await pageDefinition("book"));
  page.setData({ draft: state.personalDrafts.owner });
  const loading = callPage(page, "refresh");
  await lookupStarted;
  callPage(page, "onEditorInput", { detail: { delta: { ops: [{ insert: "新输入的正文" }] }, text: "新输入的正文" } });
  finishLookup({ fileList: [{ filePath: "wxfile://store_existing.jpg" }] });
  await loading;
  assert.equal(page.bodyBuffer, "新输入的正文");
  assert.deepEqual(page.contentBuffer, [{ text: "新输入的正文" }]);
  assert.equal(page.data.editing, true);
});

test("organize preview can be cancelled without writing and rejects changed sources", async context => {
  const previousApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: false } });
  context.after(() => { (globalThis as any).getApp = previousApp; });
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  callPage(page, "showOrganize");
  await callPage(page, "runOrganize");
  callPage(page, "closePanel");
  await callPage(page, "confirmOrganize");
  assert.equal(storage.roomState().manuscriptRevisions, undefined);
  callPage(page, "showOrganize");
  await callPage(page, "runOrganize");
  const { appendContribution } = await import("../miniprogram/services/roomStorage");
  appendContribution(createContribution({ authorMemberId: "owner", authorName: "测试", relation: "自己", text: "素材发生了变化", scope: "personal", visibility: "private" }));
  await callPage(page, "confirmOrganize");
  assert.match(String(page.data.saveNotice), /已有更新/);
  assert.equal(page.data.confirmingOrganize, false, "a failed validation must allow another attempt");
  assert.equal(storage.roomState().manuscriptRevisions, undefined);
});

test("memory entry preselects its source and preview edits become the saved chapter", async context => {
  const previousApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: false } });
  context.after(() => { (globalThis as any).getApp = previousApp; });
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  page.requestedMemoryIds = ["demo-personal-rain"];
  await callPage(page, "refresh");
  assert.equal(page.data.panel, "organize");
  assert.deepEqual(page.organizeSelection, ["demo-personal-rain"]);
  await callPage(page, "runOrganize");
  callPage(page, "onPreviewText", { detail: { value: "我确认的正文。" } });
  callPage(page, "onPreviewTitle", { detail: { value: "雨中的陪伴" } });
  await callPage(page, "confirmOrganize");
  assert.equal((page.data.draft as any).chapters[0].title, "雨中的陪伴");
  assert.equal((page.data.draft as any).chapters[0].content[0].text, "我确认的正文。\n");
  assert.equal(storage.roomState().contributions[0].text, createInitialRoomState().contributions[0].text);
});

test("editing only an AI organize-preview title updates the disclosure immediately", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  page.setData({ previewAiLabel: "文字 AI 生成", previewTitle: "AI 原标题" });
  callPage(page, "onPreviewTitle", { detail: { value: "我改过的标题" } });
  assert.equal(page.data.previewAiLabel, "文字 AI 生成 · 已由你修改");

  page.setData({ previewAiLabel: "", previewTitle: "普通标题" });
  callPage(page, "onPreviewTitle", { detail: { value: "普通标题改过了" } });
  assert.equal(page.data.previewAiLabel, "", "non-AI previews are never mislabeled");
});


test("interview persist-first, manual save and archive restore keep the same memory and original speech", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");
  page.setData({ answers: ["小时候我喜欢在院子里听雨。"], writingMode: "objective" });
  await callPage(page, "finish");
  const spoken = page.pendingContribution as import("../miniprogram/domain/biography").MemoryContribution;
  assert.equal(storage.roomState().contributions.find(item => item.id === spoken.id)?.text, spoken.text);
  const count = storage.roomState().contributions.length;
  // Model output enters through the same revision boundary as finish().
  page.pendingContribution = appendAiRevision(spoken, "ai", "童年的院子里，我常静静听雨。", "听雨", "cloud-ai");
  page.setData({ draftText: "童年的院子里，我常静静听雨。", draftOrganizationMode: "cloud-ai" });
  callPage(page, "onDraftInput", { detail: { value: "我和外婆在院子里听雨。" } });
  await callPage(page, "save");
  assert.equal(page.data.saved, true);
  assert.equal(storage.roomState().contributions.length, count);
  const saved = storage.roomState().contributions.find(item => item.id === spoken.id)!;
  assert.deepEqual(memoryAiRevisions(saved).map(item => item.kind), ["spoken", "ai", "manual"]);
  assert.equal(memoryOriginalSpokenText(saved), spoken.text);

  const archive = instantiate(await pageDefinition("archive"));
  await callPage(archive, "openMemory", { currentTarget: { dataset: { id: spoken.id } } });
  assert.equal(archive.data.originalText, spoken.text);
  assert.equal(archive.data.canRevertToSpoken, true);
  callPage(archive, "onEditText", { detail: { value: "我和外婆坐在门边听雨。" } });
  await callPage(archive, "createDocumentPreview");
  await callPage(archive, "savePreview", { currentTarget: { dataset: { mode: "update-current" } } });
  assert.equal((archive.data.historyItems as unknown[]).length, 4);
  await callPage(archive, "confirmRevertToSpoken");
  const restored = storage.roomState().contributions.find(item => item.id === spoken.id)!;
  assert.equal(restored.text, spoken.text);
  assert.deepEqual(memoryAiRevisions(restored).map(item => item.kind), ["spoken", "ai", "manual", "manual", "restore"]);
  assert.equal(archive.data.canRevertToSpoken, false);
  assert.equal(archive.data.reverting, false);
});

test("回忆录打开旧记忆先显示全文，整理预览取消后保留手改且不写回原文", async context => {
  const state = createInitialRoomState();
  const memory = createContribution({ id: "coedit-preview", authorMemberId: "owner", authorName: "林岚", relation: "自己",
    text: "原来保存的院子里听雨。", scope: "personal", visibility: "private" });
  state.contributions.push(memory);
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("archive"));
  callPage(page, "showEditor", memory);
  assert.equal(page.data.editText, memory.text);
  assert.equal(page.data.isEditingDocument, false, "阅读是初始状态");
  callPage(page, "startDocumentEdit");
  callPage(page, "onEditText", { detail: { value: "我和外婆坐在院子里听雨。" } });
  page.setData({ chatMessages: [...page.data.chatMessages as any[], { id: "user-one", role: "user", text: "还记得雨点落在瓦片上。", label: "" }] });

  await callPage(page, "createDocumentPreview");

  assert.equal(page.data.previewOpen, true);
  assert.match(page.data.previewText as string, /我和外婆坐在院子里听雨/);
  assert.match(page.data.previewText as string, /雨点落在瓦片上/);
  assert.match(page.data.previewNotice as string, /未完成|未获得/);
  assert.equal(page.data.previewAiLabel, "", "本地回退不冒充 AI 整理");
  assert.equal(storage.roomState().contributions.find(item => item.id === memory.id)?.text, memory.text, "预览不改已保存内容");

  callPage(page, "closeDocumentPreview");
  assert.equal(page.data.editText, "我和外婆坐在院子里听雨。", "取消预览仍保留文档草稿");
});

test("更新当前和另存日期版本都保留可重新打开的旧版本", async context => {
  const state = createInitialRoomState();
  const memory = createContribution({ id: "coedit-save", authorMemberId: "owner", authorName: "林岚", relation: "自己",
    text: "屋檐下听雨。", scope: "personal", visibility: "private" });
  state.contributions.push(memory);
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("archive"));
  callPage(page, "showEditor", memory);
  callPage(page, "startDocumentEdit");
  callPage(page, "onEditText", { detail: { value: "我和外婆在屋檐下听雨。" } });
  await callPage(page, "createDocumentPreview");
  await callPage(page, "savePreview", { currentTarget: { dataset: { mode: "update-current" } } });

  const afterUpdate = storage.roomState().contributions.find(item => item.id === memory.id)!;
  assert.equal(afterUpdate.text, "我和外婆在屋檐下听雨。");
  assert.equal(memoryAiRevisions(afterUpdate)[0].text, "屋檐下听雨。", "更新当前仍保留保存前原文");
  assert.equal(page.data.previewOpen, false, "重新读取已保存的更新结果后关闭预览");

  callPage(page, "startDocumentEdit");
  callPage(page, "onEditText", { detail: { value: "我和外婆坐在旧屋檐下，听雨落在青瓦上。" } });
  await callPage(page, "createDocumentPreview");
  await callPage(page, "savePreview", { currentTarget: { dataset: { mode: "dated-version" } } });

  const dated = storage.roomState().contributions.find(item => item.id === memory.id)!;
  const revisions = memoryAiRevisions(dated);
  assert.equal(dated.text, "我和外婆坐在旧屋檐下，听雨落在青瓦上。");
  const savedOn = new Date();
  const datePrefix = `${savedOn.getFullYear()}年${savedOn.getMonth()+1}月${savedOn.getDate()}日版本`;
  assert.ok(revisions.some(revision => revision.versionLabel?.startsWith(datePrefix)), "日期版本有可见标签");
  assert.equal(revisions[0].text, "屋檐下听雨。", "最初原版仍保留");

  const reopened = instantiate(await pageDefinition("archive"));
  await callPage(reopened, "openMemory", { currentTarget: { dataset: { id: memory.id } } });
  assert.equal(reopened.data.editText, dated.text, "重新打开默认显示已保存的当前版本");
  callPage(reopened, "toggleHistory");
  callPage(reopened, "selectMemoryRevision", { currentTarget: { dataset: { id: revisions[0].id } } });
  assert.equal(reopened.data.editText, "屋檐下听雨。", "可从历史选择并重新打开原版本");
  callPage(reopened, "selectCurrentMemoryRevision");
  assert.equal(reopened.data.editText, dated.text, "可返回当前日期版本");
});

test("interview local fallback preserves persisted speech without inventing AI revisions", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");
  callPage(page, "onInput", { detail: { value: "今天想起了老家的院子。" } });
  await callPage(page, "finish");
  const id = (page.pendingContribution as { id: string }).id;
  assert.notEqual(page.data.stage,"save","unavailable AI must not pretend a requested article was composed");
  const saved = storage.roomState().contributions.find(item => item.id === id)!;
  assert.equal(saved.text, "今天想起了老家的院子。");
  assert.equal(memoryAiRevisions(saved).some(item => item.kind === "ai"), false);
  assert.equal(page.data.draftAiLabel, "");
});

test("finish() persists the spoken answer as a real memory before asking organizeMemory to organize it, and organizeMemory is called with that memory's id", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const { clearAiConsent } = await import("../miniprogram/services/aiConsent");
  clearAiConsent();
  context.after(clearAiConsent);
  wx.setStorageSync("aiConsentDecision", { granted: true, version: 1, decidedAt: "2026-09-28T00:00:00.000Z" });
  const previousApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: true, aiReady: true } });
  context.after(() => { (globalThis as any).getApp = previousApp; });
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");
  page.setData({ answers: ["今天在巷口等了很久，外公才骑车过来。"], writingMode: "creative" });

  const calls: Array<{ name: string; data: any }> = [];
  const cloudTables = new Map<string, Map<string, any>>();
  const records = (name: string) => {
    if (!cloudTables.has(name)) cloudTables.set(name, new Map());
    return cloudTables.get(name)!;
  };
  const persistedMemory = (id: string) => [...records("memories").values()].find(item => item.frontendContributionId === id);
  (wx as any).cloud = { callFunction: async ({ name, data }: any) => {
    calls.push({ name, data });
    if (name === "getOpenId") return { result: { openid: "fixture-user" } };
    if (name === "storyBooks" && data?.action === "state") return {
      result: {
        ...storage.roomState(),
        roomStateVersion: 1,
        roomName: storage.roomState().roomName || "测试房间",
        protagonistName: storage.roomState().protagonistName || "测试者",
        members: storage.roomState().members ?? [],
        contributions: [...(storage.roomState().contributions ?? []), ...[...records("memories").values()].map(item => ({...item,id:item.frontendContributionId}))],
        manuscriptRevisions: storage.roomState().manuscriptRevisions ?? [],
        deletedStories: storage.roomState().deletedStories ?? [],
        stories: storage.roomState().stories ?? [],
        personalDrafts: storage.roomState().personalDrafts ?? {},
        draftSourceFingerprint: "",
        personalDraftSourceFingerprints: Object.fromEntries(Object.keys(storage.roomState().personalDrafts ?? {}).map(memberId => [memberId, ""])),
      },
    };
    if (name === "chatInterview" && data.action === "writingSession") return {result:{memoryId:data.memoryId,revision:data.operation === "get" ? 0 : 1,mutationId:data.mutationId || ""}};
    if (name === "recordAiConsent") return { result: { success: true } };
    if (name === "organizeMemory") {
      // organizeMemory must see the memory that was just persisted, proving finish()
      // saved the spoken answer first and only then asked the cloud to organize it.
      const persisted = persistedMemory(data.memoryId);
      assert.ok(persisted, "organizeMemory must be called with an id that already exists in storage");
      assert.equal(persisted!.text, "今天在巷口等了很久，外公才骑车过来。");
      return { result: { title: "巷口", summary: "等外公", body: "那天在巷口等了很久，外公才骑车过来。", memoryType: "memoir", generationMode: "cloud-ai" } };
    }
    throw new Error(`unexpected cloud function ${name}`);
  }, database: () => ({
    serverDate: () => new Date(),
    collection: (name: string) => ({
      doc: (id: string) => ({
        set: async ({ data }: any) => { records(name).set(id, structuredClone(data)); },
        get: async () => ({ data: records(name).get(id) }),
        update: async ({ data }: any) => { records(name).set(id, { ...structuredClone(records(name).get(id) ?? {}), ...structuredClone(data) }); },
        remove: async () => { records(name).delete(id); return { stats: { removed: 1 } }; },
      }),
    }),
  }) };

  await callPage(page, "finish");

  const organizeCall = calls.find(call => call.name === "organizeMemory");
  assert.ok(organizeCall, "organizeMemory must be called");
  const spoken = page.pendingContribution as import("../miniprogram/domain/biography").MemoryContribution;
  assert.equal(organizeCall!.data.memoryId, spoken.id);
  assert.equal(organizeCall!.data.writingInstruction,"");
  assert.equal(organizeCall!.data.articleGuidance,true,"the system applies its writing guide without a user instruction");
  assert.doesNotMatch(spoken.text,/叙事短文/);
  // The memory existed in storage before organizeMemory was ever called, not just before finish() returned.
  const organizeCallIndex = calls.findIndex(call => call.name === "organizeMemory");
  const callsBeforeOrganize = calls.slice(0, organizeCallIndex);
  assert.ok(
    persistedMemory(spoken.id),
    "the spoken answer must already be in storage by the time organizeMemory is called",
  );
  assert.equal(callsBeforeOrganize.every(call => call.name !== "organizeMemory"), true);
  const stateReads = callsBeforeOrganize.filter(call => call.name === "storyBooks" && call.data.action === "state");
  assert.equal(stateReads.length, 2);
  assert.ok(stateReads.every(call => call.data.view === "memories"), "organizing a fragment must not download historical manuscripts");
  calls.length = 0;
  await callPage(page, "save", {stayOnPage:true});
  assert.equal(page.data.saved, true);
  assert.equal(persistedMemory(spoken.id)?.text, page.data.draftText);
  const saveReads = calls.filter(call => call.name === "storyBooks" && call.data.action === "state");
  assert.equal(saveReads.length, 2);
  assert.ok(saveReads.every(call => call.data.view === "memories"), "saving the preview must also avoid historical manuscripts");
});

test("save() appends a manual revision only when the draft actually changed from the last saved version", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");
  page.setData({ answers: ["外公在灶台前忙了一整个下午。"], writingMode: "objective" });
  await callPage(page, "finish");
  const spoken = page.pendingContribution as import("../miniprogram/domain/biography").MemoryContribution;
  const countAfterFinish = storage.roomState().contributions.length;

  // First save: draft text is identical to what finish() already persisted. No manual revision, no new memory.
  await callPage(page, "save");
  let saved = storage.roomState().contributions.find(item => item.id === spoken.id)!;
  assert.equal(storage.roomState().contributions.length, countAfterFinish, "save must update the same memory, not create another one");
  assert.deepEqual(memoryAiRevisions(saved).map(item => item.kind), [], "no aiRevisions were ever started, so an unchanged save must not invent one");
  assert.equal(saved.text, "外公在灶台前忙了一整个下午。");

  // Second save: user actually edited the draft text. This must append exactly one manual revision.
  page.pendingContribution = saved;
  page.setData({ saved: false, draftText: "外公在灶台前忙了一下午，我在旁边帮着添柴。" });
  await callPage(page, "save");
  saved = storage.roomState().contributions.find(item => item.id === spoken.id)!;
  assert.equal(storage.roomState().contributions.length, countAfterFinish, "editing and saving again must still update the same memory");
  assert.equal(saved.text, "外公在灶台前忙了一下午，我在旁边帮着添柴。");
  assert.deepEqual(memoryAiRevisions(saved).map(item => item.kind), ["spoken", "manual"]);

  // Third save: draft is unchanged from what the previous save just wrote. Must not append a second manual revision.
  page.pendingContribution = saved;
  page.setData({ saved: false, draftText: saved.text });
  await callPage(page, "save");
  const savedAgain = storage.roomState().contributions.find(item => item.id === spoken.id)!;
  assert.deepEqual(memoryAiRevisions(savedAgain).map(item => item.kind), ["spoken", "manual"], "re-saving the same text must not duplicate the manual revision");
});

test("continuous keyboard input never echoes bound values; send clears once and preserves intentional repetition", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  page.setData({ storyId: "story-keyboard", writingMode: "objective" });
  const updates: Record<string, unknown>[] = [];
  page.setData = update => { updates.push(update); Object.assign(page.data, update); };
  const values = ["今天", "今天阳光很好。", "今天阳光很好。准备去公园散步。", "删改后：慢慢来，慢慢来。" + "很长的文字。".repeat(200)];
  for (const value of values) callPage(page, "onInput", { detail: { value } });
  callPage(page, "onKeyboardHeightChange", { detail: { height: 300 } });
  callPage(page, "onKeyboardHeightChange", { detail: { height: 0 } });
  assert.equal(page.data.inputText, values[values.length - 1]);
  assert.ok(updates.every(update => !("inputText" in update)));
  await callPage(page, "send");
  assert.deepEqual(page.data.answers, [values[values.length - 1]]);
  assert.equal((page.data.messages as Array<{ text: string }>)[0].text, values[values.length - 1]);
  assert.deepEqual(updates.filter(update => "inputText" in update).map(update => update.inputText), [""]);
  assert.equal(page.data.inputText, "");
  for (const [handler, field] of [["onTitleInput", "draftTitle"], ["onDraftInput", "draftText"], ["onStoryTitleInput", "storyTitle"]]) {
    updates.length = 0;
    callPage(page, handler, { detail: { value: "新的" } });
    callPage(page, handler, { detail: { value: "新的文字" } });
    assert.equal(page.data[field], "新的文字");
    assert.ok(updates.every(update => !(field in update)), handler + " must not echo native input");
  }
});


test("personal memory is reachable from Me, forget waits for success, and failed settings remain unchanged", async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const { personalMemory } = await import("../miniprogram/services/personalMemory");
  const original = { ...personalMemory }; context.after(() => Object.assign(personalMemory, original));
  const item = { lineageKey: "lineage-one", text: "喜欢安静地阅读。", origin: "inferred" as const, allowProactiveMention: true,
    evidence: [{ id: "e1", occurredOn: "2026-09-01", excerpt: "我喜欢安静地读书。" }] };
  let forgotten = false;
  personalMemory.list = async () => ({ enabled: true, insights: forgotten ? [] : [item] });
  personalMemory.forget = async key => { assert.equal(key, item.lineageKey); forgotten = true; };
  personalMemory.confirm = async key => { assert.equal(key, item.lineageKey); };
  personalMemory.correct = async (key,text) => { assert.equal(key, item.lineageKey); assert.equal(text, "我更愿意从自己的感受讲起。"); };
  personalMemory.configure = async () => { throw new Error("offline"); };
  const me = instantiate(await pageDefinition("me")); callPage(me, "openPersonalMemory");
  assert.equal(storage.navigations[0], "/pages/personal-memory/personal-memory");
  const page = instantiate(await pageDefinition("personal-memory")); await callPage(page, "refresh");
  assert.equal((page.data.insights as Array<{ originLabel: string }>)[0].originLabel, "小忆的暂定理解");
  assert.deepEqual((page.data.insights as Array<{ evidence: unknown[] }>)[0].evidence, item.evidence);
  await callPage(page, "confirmInsight", { currentTarget: { dataset: { key: item.lineageKey } } });
  await callPage(page, "confirmCorrection", item.lineageKey, "我更愿意从自己的感受讲起。");
  await callPage(page, "confirmEnabled", false);
  assert.equal(page.data.enabled, true); assert.equal(page.data.busy, false);
  await callPage(page, "confirmForget", item.lineageKey);
  assert.deepEqual(page.data.insights, []); assert.equal(page.data.busy, false);
});

test("personal memory consent uses modal buttons within WeChat's four-character limit", async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const dialogs: WechatMiniprogram.ShowModalOption[] = [];
  wx.showModal = ((options: WechatMiniprogram.ShowModalOption) => { dialogs.push(options); }) as typeof wx.showModal;
  const page = instantiate(await pageDefinition("personal-memory"));
  page.setData({ loading: false, enabled: false });
  callPage(page, "toggleEnabled");
  page.setData({ enabled: true });
  callPage(page, "toggleEnabled");
  assert.equal(dialogs.length, 2);
  for (const dialog of dialogs) {
    assert.ok(Array.from(dialog.confirmText || "确定").length <= 4, dialog.confirmText);
    assert.ok(Array.from(dialog.cancelText || "取消").length <= 4, dialog.cancelText);
  }
  assert.match(dialogs[0].content || "", /本人原话.*在线 AI/);
});

test("personal memory correction starts empty instead of saving instruction text", async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  let dialog: WechatMiniprogram.ShowModalOption | undefined;
  wx.showModal = ((options: WechatMiniprogram.ShowModalOption) => { dialog = options; }) as typeof wx.showModal;
  const page = instantiate(await pageDefinition("personal-memory"));
  page.setData({ insights: [{ lineageKey: "lineage-one", text: "更愿意从自己的感受讲起。" }] });
  callPage(page, "correct", { currentTarget: { dataset: { key: "lineage-one" } } });
  assert.equal(dialog?.editable, true);
  assert.equal(dialog?.content || "", "");
  assert.match(dialog?.placeholderText || "", /留空.*停用/);
});

test("saved-memory learning is nonblocking, sends only an id and respects local consent denial", async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const previousApp = Object.getOwnPropertyDescriptor(globalThis, "getApp");
  Object.defineProperty(globalThis, "getApp", {configurable:true,value:()=>({globalData:{cloudReady:true,aiReady:true}})});
  context.after(()=>{if(previousApp)Object.defineProperty(globalThis,"getApp",previousApp);else delete (globalThis as any).getApp;});
  const calls: unknown[] = []; let finish: ((value: unknown) => void) | undefined;
  (globalThis as any).wx.cloud = {callFunction:(value: unknown)=>{calls.push(value);return new Promise(resolve=>{finish=resolve;});}};
  const { learnFromSavedMemory } = await import("../miniprogram/services/personalMemory");
  const memory = createContribution({authorMemberId:"owner",authorName:"我",relation:"自己",text:"私密原话",scope:"personal",visibility:"private"});
  learnFromSavedMemory(memory); assert.equal(calls.length,0);
  wx.setStorageSync("aiConsentDecision",{granted:true,version:1});
  assert.equal(learnFromSavedMemory(memory),undefined);
  assert.equal(calls.length,1);
  const sent = calls[0] as { name: string; data: { action: string; memoryId: string; computeRequestId?: string } };
  assert.equal(sent.name, "personalMemory");
  assert.equal(sent.data.action, "extract");
  assert.equal(sent.data.memoryId, memory.id);
  assert.match(sent.data.computeRequestId || "", /^cmp-[A-Za-z0-9_-]{8,}$/);
  finish?.({result:{status:"complete"}});
});

test("saving memory offers empty existing books and saved legacy manuscripts, and carries its stable id to chapters", async context => {
  const state = createInitialRoomState();
  state.stories = [{ id: "story-existing", familyId: "local", title: "既有故事", writingMode: "objective", memoryIds: [], protagonistMemberIds: [], createdAt: "2026-09-23T00:00:00Z", updatedAt: "2026-09-23T00:00:00Z", version: 0 }];
  state.personalDrafts = { owner: { title: "旧书稿", paragraphs: ["原文"], sourceCount: 0, generatedAt: "", generationMode: "local-demo" } };
  const storage = installWxMock(state); context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad");
  assert.ok((page.data.storyOptions as any[]).some(item => item.key === "story-existing" && item.count === 0));
  assert.ok((page.data.storyOptions as any[]).some(item => item.key === "manuscript:owner"));
  wx.setStorageSync(ROOM_KEY, { ...storage.roomState(), storyMigration: { version: 1, status: "active", pending: [] } });
  callPage(page, "chooseStory", { currentTarget: { dataset: { key: "story-existing" } } });
  page.setData({ stage: "save", draftText: "新的虚构记忆。", draftTitle: "午后" });
  const before = storage.roomState().contributions.length;
  await callPage(page, "save");
  const memory = storage.roomState().contributions.find(item => item.text === "新的虚构记忆。");
  assert.ok(memory);
  assert.equal(page.data.saved, true, String(page.data.saveError) + storage.toasts.join(";"));
  assert.deepEqual(storage.roomState().stories![0].memoryIds, [memory.id]);
  const query = new URLSearchParams(last(storage.navigations)!.split("?")[1]);
  assert.equal(query.get("storyId"), "story-existing");
  assert.equal(query.get("memoryIds"), memory.id);
  assert.equal(storage.roomState().manuscriptRevisions, undefined, "save does not write chapter contents");
  await callPage(page, "save");
  callPage(page, "continueToChapter");
  assert.equal(storage.roomState().contributions.length, before + 1, "retry navigation must not duplicate the memory");
});

test("changing the destination to fragment or a typed title clears the previously selected story id", async context => {
  const state = createInitialRoomState();
  state.stories = [{ id: "story-existing", familyId: "local", title: "同名故事", writingMode: "objective", memoryIds: [], protagonistMemberIds: [], createdAt: "2026-09-23T00:00:00Z", updatedAt: "2026-09-23T00:00:00Z", version: 0 }];
  const storage = installWxMock(state); context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  await callPage(page, "onLoad", { storyId: "story-existing" });
  callPage(page, "chooseFragment");
  assert.equal(page.data.storyId, "");
  assert.equal(page.data.selectedStoryKey, "");
  callPage(page, "chooseStory", { currentTarget: { dataset: { key: "story-existing" } } });
  callPage(page, "onStoryTitleInput", { detail: { value: "新的故事名" } });
  assert.equal(page.data.storyId, "");
  assert.equal(page.data.selectedStoryKey, "");
  page.setData({ stage: "save", draftText: "新记忆。" });
  await callPage(page, "save");
  assert.deepEqual(storage.roomState().stories![0].memoryIds, []);
  assert.equal(storage.navigations.length, 0);
});

test("chapter insertion previews original context, edits only added text, and preserves old memory links and photos", async context => {
  const state = createInitialRoomState();
  const original = [{ text: "第一段。\n\n第二段。\n" }, { photoId: "photo-middle" }, { text: "第三段。" }];
  state.personalDrafts = { owner: { title: "已有文章", paragraphs: ["第一段。", "第二段。", "第三段。"], sourceCount: 1, generatedAt: "", generationMode: "local-demo", chapters: [
    { id: "chapter-kept", title: "已有章节", memoryIds: ["old-source"], content: original, handEdited: true },
    { id: "chapter-other", title: "其他章节", memoryIds: ["demo-personal-rain"], content: [{ text: "另一章保留。" }] },
  ] } };
  const storage = installWxMock(state); context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  callPage(page, "showOrganize");
  callPage(page, "onOrganizeTarget", { detail: { value: "chapter-kept" } });
  assert.match(String(page.data.organizeOriginal), /第一段。[\s\S]*第二段。[\s\S]*第三段。/);
  assert.equal(page.data.organizeMethod, "insert");
  callPage(page, "onOrganizeMemories", { detail: { value: ["demo-personal-rain"] } });
  callPage(page, "onInsertionPoint", { detail: { value: "1" } });
  await callPage(page, "runOrganize");
  assert.equal(page.data.panel, "organize-preview", String(page.data.saveNotice));
  assert.equal(page.data.previewInsertion, true);
  assert.equal(storage.roomState().manuscriptRevisions, undefined);
  callPage(page, "onInsertionText", { detail: { value: "由我确认的新增记忆。" } });
  assert.match(String(page.data.previewText), /第一段。[\s\S]*由我确认的新增记忆。[\s\S]*第二段。/);
  await callPage(page, "confirmOrganize");
  const chapters = (page.data.draft as any).chapters;
  assert.deepEqual(chapters[0].content, [{ text: "第一段。\n\n" }, { text: "由我确认的新增记忆。\n\n" }, { text: "第二段。\n" }, { photoId: "photo-middle" }, { text: "第三段。" }]);
  assert.deepEqual(chapters[0].memoryIds, ["old-source", "demo-personal-rain"]);
  assert.deepEqual(chapters[1], state.personalDrafts.owner.chapters![1]);
  assert.equal(storage.roomState().contributions[0].text, createInitialRoomState().contributions[0].text);
});

test("insertion refuses a changed saved chapter instead of overwriting newer text", async context => {
  const state = createInitialRoomState();
  state.personalDrafts = { owner: { title: "旧稿", paragraphs: ["原文"], sourceCount: 0, generatedAt: "", generationMode: "local-demo" } };
  const storage = installWxMock(state); context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  callPage(page, "showOrganize");
  await callPage(page, "runOrganize");
  assert.equal(page.data.previewInsertion, true);
  const updated = makeRevision("owner", { ...state.personalDrafts.owner, paragraphs: ["别处已修改"] }, "", "version", "更新");
  const { saveManuscriptRevision } = await import("../miniprogram/services/manuscript");
  await saveManuscriptRevision(updated, String(page.revisionId));
  await callPage(page, "confirmOrganize");
  assert.match(String(page.data.saveNotice), /已有更新/);
  const { currentManuscript } = await import("../miniprogram/services/manuscript");
  assert.equal(currentManuscript(storage.roomState(), "owner").revisionId, updated.id);
});

test("opening insertion does not preselect memories already written into a chapter", async context => {
  const state = createInitialRoomState();
  state.personalDrafts = { owner: { title: "已有书", paragraphs: ["已写入的文字"], sourceCount: 1, generatedAt: "", generationMode: "local-demo", chapters: [
    { id: "chapter-existing", title: "已有章", memoryIds: ["demo-personal-rain"], content: [{ text: "已写入的文字" }] },
  ] } };
  const storage = installWxMock(state); context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  callPage(page, "showOrganize");
  assert.equal(page.data.organizeMethod, "insert");
  assert.deepEqual(page.organizeSelection, []);
  assert.equal(page.data.organizeCount, 0);
});

test("an independent story shows every saved chapter even when some have no linked memory", async context => {
  const state = createInitialRoomState();
  const chapters = [
    { id: "chapter-linked", title: "有记忆", memoryIds: ["demo-personal-rain"], content: [{ text: "已关联的章节。" }] },
    { id: "chapter-unlinked", title: "亲手写的章节", memoryIds: [], content: [{ text: "没有关联记忆的正文。" }] },
    { id: "chapter-other", title: "原有章节", memoryIds: ["old-source"], content: [{ text: "迁移前留下的正文。" }] },
  ];
  const draft = { title: "完整的书", paragraphs: [], sourceCount: 1, generatedAt: "2026-09-24T00:00:00Z", generationMode: "local-demo" as const, chapters };
  state.storyMigration = { version: 1, status: "active", pending: [] };
  state.stories = [{ id: "story-complete", familyId: "local", title: "完整的书", writingMode: "objective", memoryIds: ["demo-personal-rain"], protagonistMemberIds: [], createdAt: "2026-09-24T00:00:00Z", updatedAt: "2026-09-24T00:00:00Z", version: 1, currentRevisionId: "revision-complete" }];
  state.manuscriptRevisions = [{ ...makeRevision("owner", draft, "", "draft", "原稿"), id: "revision-complete", storyId: "story-complete" }];
  const storage = installWxMock(state); context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  page.requestedStoryKey = "story-complete";
  await callPage(page, "refresh");
  assert.deepEqual((page.data.chapterRows as any[]).map(row => [row.id, row.label]), [
    ["chapter-linked", "第一章"], ["chapter-unlinked", "第二章"], ["chapter-other", "第三章"],
  ]);
  await callPage(page, "openChapter", {currentTarget:{dataset:{id:"chapter-unlinked"}}});
  assert.equal(page.data.view, "chapter");
  assert.equal(page.bodyBuffer, "没有关联记忆的正文。");
  assert.equal(storage.roomState().manuscriptRevisions?.[0].draft.chapters?.length, 3, "opening is read-only");
  state.stories![0].sourcePolicyRequired = true;
  await callPage(page, "refresh");
  assert.equal(page.data.protectedCopy, true);
  assert.equal((page.data.chapterRows as any[]).length, 3, "protected copies also show every chapter in their own revision");
});

test("inserting into a scoped chapter uses the chapter number displayed in its picker", async context => {
  const state = createInitialRoomState();
  state.personalDrafts = { owner: { title: "测试书", paragraphs: ["另一故事", "目标章节"], sourceCount: 1, generatedAt: "", generationMode: "local-demo", chapters: [
    { id: "chapter-hidden", title: "其他故事", memoryIds: [], content: [{ text: "不属于当前故事的原文。" }] },
    { id: "chapter-target", title: "目标章节", memoryIds: ["demo-personal-rain"], content: [{ text: "当前故事的原文。" }] },
  ] } };
  const storage = installWxMock(state); context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  page.requestedStoryKey = "story:外公接我放学";
  await callPage(page, "refresh");
  assert.deepEqual((page.data.chapterRows as any[]).map(row => [row.id, row.label]), [["chapter-target", "第一章"]]);
  callPage(page, "showOrganize");
  callPage(page, "onOrganizeTarget", { detail: { value: "chapter-target" } });
  callPage(page, "onOrganizeMemories", { detail: { value: ["demo-personal-rain"] } });
  await callPage(page, "runOrganize");
  assert.equal((page.organizeCandidate as any).label, "第一章");
  await callPage(page, "confirmOrganize");
  assert.match(String(page.data.saveNotice), /^已写入第一章/);
  assert.equal(page.data.chapterLabelText, "第一章");
  assert.deepEqual((page.data.draft as any).chapters[0], state.personalDrafts.owner.chapters![0]);
});

test("inline xiaoyi entry is embedded in chapter editor and hidden for protected copies", () => {
  const template = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  assert.match(template, /class="xiaoyi-entry"[^>]*catchtouchstart="openXiaoyi"/);
  assert.match(template, /wx:if="\{\{!protectedCopy && writingMode === \'creative\'\}\}"[^>]*class="xiaoyi-entry"/);
  assert.match(template, /class="xiaoyi-panel"/);
  assert.match(template, /看看这一章的记忆/);
  assert.match(template, /就用我的原话/);
  assert.match(template, /整理成文/);
  assert.match(template, /整理原话/);
  assert.match(template, /class="pending-edits"/);
  assert.doesNotMatch(template, /xiaoyi-entry[\s\S]{0,240}navigateTo/, "inline xiaoyi must not jump to interview page");
});

test("inline xiaoyi in a chapter reads selected text and creates a pending insert before final acceptance", async context => {
  const state = createInitialRoomState();
  state.personalDrafts = { owner: { title: "灶台", paragraphs: ["那天屋里很冷，我妈在灶台前忙着。"], sourceCount: 0, generatedAt: "", generationMode: "local-demo", chapters: [
    { id: "chapter-1", title: "灶台", memoryIds: [], content: [{ text: "那天屋里很冷，我妈在灶台前忙着。" }] },
  ] } };
  const storage = installWxMock(state); context.after(storage.restore);
  wx.setStorageSync("aiConsentDecision", { granted: true, version: 1, decidedAt: "2026-09-28T00:00:00.000Z" });
  const previousApp = Object.getOwnPropertyDescriptor(globalThis, "getApp");
  Object.defineProperty(globalThis, "getApp", { configurable: true, value: () => ({ globalData: { cloudReady: true, aiReady: true } }) });
  context.after(() => { if (previousApp) Object.defineProperty(globalThis, "getApp", previousApp); else delete (globalThis as any).getApp; });
  const calls: any[] = [];
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  (wx as any).cloud = { callFunction: async ({ name, data }: any) => {
    calls.push({ name, data });
    if (name === "chatInterview") return { result: { dimension: "event", text: "灶台前忙着的时候，你最先注意到的是火光、声音，还是妈妈手上的动作？" } };
    return { result: { status: "ok" } };
  } };
  page.editorContext = {
    getSelectionText: ({ success }: any) => success({ text: "我妈在灶台前忙着" }),
    getContents: ({ success }: any) => success({ delta: { ops: [{ insert: "那天屋里很冷，我妈在灶台前忙着。" }] } }),
    setContents: ({ success }: any) => success(),
  };
  page.setData({ editorReady: true, view: "chapter" });

  await callPage(page, "openXiaoyi");
  assert.equal((page as any).xiaoyiContextCapturedText, "我妈在灶台前忙着");
  await callPage(page, "askXiaoyiQuestion", { currentTarget: { dataset: { mode: "ask" } } });
  assert.equal(calls.find(call => call.name === "chatInterview")?.data.answer, "我妈在灶台前忙着");
  assert.match(JSON.stringify(page.data.xiaoyiMessages), /灶台前/);
  callPage(page, "onXiaoyiAnswerInput", { detail: { value: "她在烙饼，我想讲那口旧锅。" } });
  await callPage(page, "askXiaoyiQuestion", { currentTarget: { dataset: { mode: "ask" } } });
  const nextQuestion = calls.filter(call => call.name === "chatInterview")[1];
  assert.equal(nextQuestion.data.answer, "她在烙饼，我想讲那口旧锅。", "继续追问必须读取当前回答");
  assert.equal(nextQuestion.data.sourceText, "我妈在灶台前忙着", "仍保留选区上下文");
  assert.equal(nextQuestion.data.conversation[0].role, "assistant");
  assert.equal(page.data.xiaoyiAnswer, "", "sent input is cleared; original speech remains in conversation history");
  assert.match(JSON.stringify(page.data.xiaoyiMessages), /那口旧锅/);
  assert.equal((page.data.draft as any).chapters[0].pendingRevision, undefined, "只聊天不会写正文");
  (wx as any).cloud = undefined;

  callPage(page, "onXiaoyiAnswerInput", { detail: { value: "我妈那天在灶台前烙饼，我在旁边烧火。" } });
  page.setData({ editing: true });
  assert.equal(page.data.editing, true, "用户可能先打字，再让小忆把回答放进待确认修改");
  await callPage(page, "useXiaoyiOriginal");
  let draft = (page.data.draft as any);
  let chapter = draft.chapters[0];
  assert.equal(chapter.content.map((item: any) => item.text || "").join(""), "那天屋里很冷，我妈在灶台前忙着。", "正文尚未直接改变");
  assert.equal(chapter.pendingRevision.edits[0].source, "ai");
  assert.match(chapter.pendingRevision.edits[0].text, /烙饼/);

  await callPage(page, "decidePendingEdit", { currentTarget: { dataset: { id: chapter.pendingRevision.edits[0].id, decision: "accept" } } });
  await callPage(page, "finishPendingEdits");
  draft = (page.data.draft as any);
  chapter = draft.chapters[0];
  assert.match(chapter.content.map((item: any) => item.text || "").join(""), /烙饼/);
  assert.equal(chapter.containsAiText, true);
  assert.equal(chapter.pendingRevision, undefined);
});

test("inline xiaoyi compose mode organizes only the answer, then creates a pending insert", async context => {
  const state = createInitialRoomState();
  state.personalDrafts = { owner: { title: "灶台", paragraphs: ["那天屋里很冷，我妈在灶台前忙着。"], sourceCount: 0, generatedAt: "", generationMode: "local-demo", chapters: [
    { id: "chapter-1", title: "灶台", memoryIds: [], content: [{ text: "那天屋里很冷，我妈在灶台前忙着。" }] },
  ] } };
  const storage = installWxMock(state); context.after(storage.restore);
  wx.setStorageSync("aiConsentDecision", { granted: true, version: 1, decidedAt: "2026-09-28T00:00:00.000Z" });
  const previousApp = Object.getOwnPropertyDescriptor(globalThis, "getApp");
  Object.defineProperty(globalThis, "getApp", { configurable: true, value: () => ({ globalData: { cloudReady: true, aiReady: true } }) });
  context.after(() => { if (previousApp) Object.defineProperty(globalThis, "getApp", previousApp); else delete (globalThis as any).getApp; });
  const calls: any[] = [];
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  (wx as any).cloud = { callFunction: async ({ name, data }: any) => {
    calls.push({ name, data });
    if (name === "chatInterview") return { result: { dimension: "event", text: "灶台前忙着的时候，你想补哪一个细节？" } };
    if (name === "organizeMemory") return { result: { title: "灶台前", summary: "烙饼和烧火", body: "我妈那天在灶台前烙饼，我在旁边烧火。", memoryType: "memoir", generationMode: "cloud-ai" } };
    return { result: { status: "ok" } };
  } };
  page.editorContext = {
    getSelectionText: ({ success }: any) => success({ text: "" }),
    getContents: ({ success }: any) => success({ delta: { ops: [{ insert: "那天屋里很冷，我妈在灶台前忙着。" }] } }),
    setContents: ({ success }: any) => success(),
  };
  page.setData({ editorReady: true, view: "chapter" });

  callPage(page, "openXiaoyi");
  callPage(page, "onXiaoyiAnswerInput", { detail: { value: "我妈那天在灶台前烙饼，我在旁边烧火。" } });
  await callPage(page, "organizeXiaoyiAnswer", { currentTarget: { dataset: { mode: "compose" } } });
  const organizeCall = calls.find(call => call.name === "organizeMemory");
  assert.equal(organizeCall?.data.inlineAnswer, true);
  assert.deepEqual(organizeCall?.data.transcript, ["我妈那天在灶台前烙饼，我在旁边烧火。"]);
  assert.equal(organizeCall?.data.writingMode, "compose");
  assert.match(String(organizeCall?.data.basisText), /灶台前忙着/);
  assert.equal(page.data.xiaoyiDraftText, "我妈那天在灶台前烙饼，我在旁边烧火。");
  assert.match(JSON.stringify(page.data.xiaoyiMessages), /小忆成文 · 文字 AI 生成/);
  (wx as any).cloud = undefined;

  await callPage(page, "useXiaoyiDraft");
  let draft = (page.data.draft as any);
  let chapter = draft.chapters[0];
  assert.equal(chapter.content.map((item: any) => item.text || "").join(""), "那天屋里很冷，我妈在灶台前忙着。", "整理稿不会直接写入正文");
  assert.equal(chapter.pendingRevision.edits[0].source, "ai");
  assert.match(chapter.pendingRevision.edits[0].text, /烙饼/);

  await callPage(page, "decidePendingEdit", { currentTarget: { dataset: { id: chapter.pendingRevision.edits[0].id, decision: "accept" } } });
  await callPage(page, "finishPendingEdits");
  draft = (page.data.draft as any);
  chapter = draft.chapters[0];
  assert.match(chapter.content.map((item: any) => item.text || "").join(""), /烙饼/);
  assert.equal(chapter.containsAiText, true);
});

test("inline xiaoyi in memory save appends the user's original answer to the draft", async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const page = instantiate(await pageDefinition("interview"));
  page.setData({ stage: "save", draftText: "那天屋里很冷。", draftLength: 7, memoryType: "note", storyTitle: "灶台" });
  callPage(page, "openXiaoyi");
  callPage(page, "onXiaoyiAnswerInput", { detail: { value: "我妈在灶台前烙饼。" } });
  callPage(page, "useXiaoyiOriginal");
  assert.match(String(page.data.draftText), /那天屋里很冷。[\s\S]*我妈在灶台前烙饼。/);
  assert.equal(page.data.xiaoyiAnswer, "");
});



test("archive page preserves its safe-area bottom padding when adding keyboard padding", () => {
  const template = readFileSync("miniprogram/pages/archive/archive.wxml", "utf8");
  assert.match(template, /padding-bottom:\s*calc\(72rpx \+ env\(safe-area-inset-bottom\) \+ /);
  assert.doesNotMatch(template, /style="padding-bottom: \{\{keyboardHeight \? keyboardHeight \+ 48 : 0\}\}px"/);
});

test("inline xiaoyi in archive resets panel state when switching edited memories", async context => {
  const state = createInitialRoomState();
  state.contributions.push(createContribution({
    id: "demo-personal-bicycle",
    authorMemberId: "owner",
    authorName: "林岚",
    relation: "外孙女",
    text: "外公后来教我骑自行车，他扶着后座跑了很久。",
    storyTitle: "学骑车",
    scope: "personal",
    visibility: "private",
    now: new Date("2026-08-29T02:05:00.000Z"),
  }));
  const storage = installWxMock(state); context.after(storage.restore);
  const page = instantiate(await pageDefinition("archive"));
  await callPage(page, "refresh");
  await callPage(page, "openMemory", { currentTarget: { dataset: { id: "demo-personal-rain" } } });

  callPage(page, "openXiaoyi");
  callPage(page, "onXiaoyiAnswerInput", { detail: { value: "第一条记忆里的回答" } });
  callPage(page, "xiaoyiMessagesAppend", { kind: "question", text: "第一条记忆的问题" });
  (page as any).xiaoyiAskedDimensions = ["event"];
  (page as any).xiaoyiConversation = [{ role: "assistant", text: "第一条记忆的问题" }];

  await callPage(page, "openMemory", { currentTarget: { dataset: { id: "demo-personal-bicycle" } } });

  assert.equal(page.data.editingId, "demo-personal-bicycle");
  assert.equal(page.data.xiaoyiOpen, false);
  assert.equal(page.data.xiaoyiAnswer, "");
  assert.deepEqual(page.data.xiaoyiMessages, []);
  assert.deepEqual((page as any).xiaoyiAskedDimensions, []);
  assert.deepEqual((page as any).xiaoyiConversation, []);
});

test("inline xiaoyi entry is embedded in the archive memory editor", () => {
  const template = readFileSync("miniprogram/pages/archive/archive.wxml", "utf8");
  assert.match(template, /class="xiaoyi-entry"[^>]*bindtap="openXiaoyi"/);
  assert.match(template, /class="xiaoyi-panel"/);
  assert.match(template, /就用我的原话/);
  assert.match(template, /写成一段/);
  assert.match(template, /整理原话/);
  assert.doesNotMatch(template, /xiaoyi-entry[\s\S]{0,240}navigateTo/, "inline xiaoyi must not jump to interview page");
});

test("inline xiaoyi in archive only asks a question when the user does not answer", async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  wx.setStorageSync("aiConsentDecision", { granted: true, version: 1, decidedAt: "2026-09-28T00:00:00.000Z" });
  const previousApp = Object.getOwnPropertyDescriptor(globalThis, "getApp");
  Object.defineProperty(globalThis, "getApp", { configurable: true, value: () => ({ globalData: { cloudReady: true, aiReady: true } }) });
  context.after(() => { if (previousApp) Object.defineProperty(globalThis, "getApp", previousApp); else delete (globalThis as any).getApp; });
  const page = instantiate(await pageDefinition("archive"));
  await callPage(page, "refresh");
  await callPage(page, "openMemory", { currentTarget: { dataset: { id: "demo-personal-rain" } } });
  (wx as any).cloud = { callFunction: async ({ name }: any) => {
    if (name === "chatInterview") return { result: { dimension: "event", text: "巷口等你的时候，外公手里的伞是什么颜色？" } };
    return { result: { status: "ok" } };
  } };
  const originalText = page.data.editText;

  callPage(page, "openXiaoyi");
  assert.match(String(page.data.xiaoyiContextPreview), /下雨天/);
  await callPage(page, "askXiaoyiQuestion", { currentTarget: { dataset: { mode: "ask" } } });
  assert.match(JSON.stringify(page.data.xiaoyiMessages), /伞/);

  callPage(page, "closeXiaoyi");
  assert.equal(page.data.editText, originalText, "not answering must not change the memory");
});

test("inline xiaoyi in archive lands the user's original answer into editText, saved only after saveEdit", async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const page = instantiate(await pageDefinition("archive"));
  await callPage(page, "refresh");
  await callPage(page, "openMemory", { currentTarget: { dataset: { id: "demo-personal-rain" } } });

  callPage(page, "openXiaoyi");
  callPage(page, "onXiaoyiAnswerInput", { detail: { value: "外公的伞是深绿色的，边上有点掉漆。" } });
  await callPage(page, "useXiaoyiOriginal");
  assert.match(String(page.data.editText), /下雨天[\s\S]*深绿色的，边上有点掉漆/);
  assert.equal(page.data.xiaoyiAnswer, "");
  assert.equal(storage.roomState().contributions.find(item => item.id === "demo-personal-rain")?.text.includes("深绿色"), false, "landing does not persist until saveEdit");

  await callPage(page, "saveEdit");
  assert.match(String(storage.roomState().contributions.find(item => item.id === "demo-personal-rain")?.text), /深绿色的，边上有点掉漆/);
  assert.match(String(last(storage.toasts)), /修改已保存/);
});



test("inline xiaoyi organized draft saved from archive keeps AI provenance even for a raw memory", async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  wx.setStorageSync("aiConsentDecision", { granted: true, version: 1, decidedAt: "2026-09-28T00:00:00.000Z" });
  const previousApp = Object.getOwnPropertyDescriptor(globalThis, "getApp");
  Object.defineProperty(globalThis, "getApp", { configurable: true, value: () => ({ globalData: { cloudReady: true, aiReady: true } }) });
  context.after(() => { if (previousApp) Object.defineProperty(globalThis, "getApp", previousApp); else delete (globalThis as any).getApp; });
  const page = instantiate(await pageDefinition("archive"));
  await callPage(page, "refresh");
  await callPage(page, "openMemory", { currentTarget: { dataset: { id: "demo-personal-rain" } } });
  (wx as any).cloud = { callFunction: async ({ name }: any) => {
    if (name === "organizeMemory") return { result: { title: "巷口的伞", summary: "深绿色的伞", body: "外公的伞是深绿色的，边上有点掉漆。", memoryType: "note", generationMode: "cloud-ai" } };
    return { result: { status: "ok" } };
  } };

  callPage(page, "openXiaoyi");
  callPage(page, "onXiaoyiAnswerInput", { detail: { value: "外公的伞是深绿色的，边上有点掉漆。" } });
  await callPage(page, "organizeXiaoyiAnswer");
  callPage(page, "onXiaoyiDraftInput", { detail: { value: "外公的伞是深绿色的，边上有点掉漆。" } });
  await callPage(page, "useXiaoyiDraft");
  (wx as any).cloud = undefined;
  await callPage(page, "saveEdit");

  const saved = storage.roomState().contributions.find(item => item.id === "demo-personal-rain")!;
  assert.match(saved.text, /深绿色的，边上有点掉漆/);
  assert.equal(saved.organizationMode, "cloud-ai");
  assert.deepEqual(memoryAiRevisions(saved).map(item => item.kind), ["spoken", "ai"]);
  assert.match(memoryAiRevisions(saved)[1].text, /深绿色的，边上有点掉漆/);
});

test("inline xiaoyi organized draft followed by user edits records AI then manual history", async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  wx.setStorageSync("aiConsentDecision", { granted: true, version: 1, decidedAt: "2026-09-28T00:00:00.000Z" });
  const previousApp = Object.getOwnPropertyDescriptor(globalThis, "getApp");
  Object.defineProperty(globalThis, "getApp", { configurable: true, value: () => ({ globalData: { cloudReady: true, aiReady: true } }) });
  context.after(() => { if (previousApp) Object.defineProperty(globalThis, "getApp", previousApp); else delete (globalThis as any).getApp; });
  const page = instantiate(await pageDefinition("archive"));
  await callPage(page, "refresh");
  await callPage(page, "openMemory", { currentTarget: { dataset: { id: "demo-personal-rain" } } });
  (wx as any).cloud = { callFunction: async ({ name }: any) => {
    if (name === "organizeMemory") return { result: { title: "巷口的伞", summary: "深绿色的伞", body: "外公的伞是深绿色的，边上有点掉漆。", memoryType: "note", generationMode: "cloud-ai" } };
    return { result: { status: "ok" } };
  } };

  callPage(page, "openXiaoyi");
  callPage(page, "onXiaoyiAnswerInput", { detail: { value: "外公的伞是深绿色的，边上有点掉漆。" } });
  await callPage(page, "organizeXiaoyiAnswer");
  callPage(page, "onXiaoyiDraftInput", { detail: { value: "外公的伞是深绿色的，边上有点掉漆。" } });
  await callPage(page, "useXiaoyiDraft");
  (wx as any).cloud = undefined;
  callPage(page, "onEditText", { detail: { value: `${page.data.editText} 我又补了一句自己的话。` } });
  await callPage(page, "saveEdit");

  const saved = storage.roomState().contributions.find(item => item.id === "demo-personal-rain")!;
  assert.deepEqual(memoryAiRevisions(saved).map(item => item.kind), ["spoken", "ai", "manual"]);
  assert.match(memoryAiRevisions(saved)[1].text, /深绿色的，边上有点掉漆/);
  assert.match(memoryAiRevisions(saved)[2].text, /我又补了一句自己的话/);
});

test("inline xiaoyi in archive compose mode organizes only the answer, then can be landed", async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  wx.setStorageSync("aiConsentDecision", { granted: true, version: 1, decidedAt: "2026-09-28T00:00:00.000Z" });
  const previousApp = Object.getOwnPropertyDescriptor(globalThis, "getApp");
  Object.defineProperty(globalThis, "getApp", { configurable: true, value: () => ({ globalData: { cloudReady: true, aiReady: true } }) });
  context.after(() => { if (previousApp) Object.defineProperty(globalThis, "getApp", previousApp); else delete (globalThis as any).getApp; });
  const page = instantiate(await pageDefinition("archive"));
  await callPage(page, "refresh");
  await callPage(page, "openMemory", { currentTarget: { dataset: { id: "demo-personal-rain" } } });
  const originalText = page.data.editText;
  const calls: any[] = [];
  (wx as any).cloud = { callFunction: async ({ name, data }: any) => {
    calls.push({ name, data });
    if (name === "chatInterview") return { result: { dimension: "event", text: "外公的伞，你还记得是什么颜色吗？" } };
    if (name === "organizeMemory") return { result: { title: "巷口的伞", summary: "深绿色的伞", body: "外公的伞是深绿色的，边上有点掉漆。", memoryType: "note", generationMode: "cloud-ai" } };
    return { result: { status: "ok" } };
  } };

  callPage(page, "openXiaoyi");
  callPage(page, "onXiaoyiAnswerInput", { detail: { value: "外公的伞是深绿色的，边上有点掉漆。" } });
  await callPage(page, "organizeXiaoyiAnswer", { currentTarget: { dataset: { mode: "compose" } } });
  const organizeCall = calls.find(call => call.name === "organizeMemory");
  assert.equal(organizeCall?.data.inlineAnswer, true);
  assert.deepEqual(organizeCall?.data.transcript, ["外公的伞是深绿色的，边上有点掉漆。"]);
  assert.equal(organizeCall?.data.writingMode, "compose");
  assert.match(String(organizeCall?.data.basisText), /下雨天/);
  assert.equal(page.data.editText, originalText, "organizing does not touch editText before landing");

  await callPage(page, "useXiaoyiDraft");
  assert.match(String(page.data.editText), /深绿色的，边上有点掉漆/);
});

test("loaded home questions and story choices remain usable without another room request", async context => {
  const initial = swipeRoomState();
  const storage = installWxMock(initial);
  context.after(storage.restore);
  const home = instantiate(await pageDefinition("index"));
  await callPage(home, "refresh", initial);
  let networkReads = 0;
  Object.defineProperty((globalThis as any).wx, "cloud", { get() {
    networkReads++;
    throw new Error("offline after homepage loaded");
  } });

  const next = (home.data.bookSlides as Array<{ key: string; storyTitle: string }>).find(
    slide => slide.storyTitle && slide.storyTitle !== home.data.currentStoryTitle,
  );
  assert.ok(next);
  await callPage(home, "chooseStory", { currentTarget: { dataset: { key: next.key, title: next.storyTitle } } });
  assert.equal(home.data.currentStoryTitle, next.storyTitle);
  await callPage(home, "chooseNoStory");
  assert.equal(home.data.currentStoryTitle, "");
  assert.equal(home.data.hasRecommendedQuestion, false);
  const before = home.data.dailyQuestion;
  callPage(home, "changeRecommendedQuestion");
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(home.data.dailyQuestion, before, "the button must actually show a different question");
  assert.equal(networkReads, 0, "local choices must not reload the room");
  assert.deepEqual(storage.toasts, []);
});

test('filtering an already loaded personal room uses its visible snapshot offline', async context => {
  const initial = createInitialRoomState();
  const storage = installWxMock(initial);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition('room'));
  await callPage(page, 'refresh', initial);
  const all = structuredClone(page.data.memories);
  const person = (page.data.people as Array<{ id: string; count: number }>).find(p => p.id !== 'me');
  assert.ok(person);
  let reads = 0;
  Object.defineProperty((globalThis as any).wx, 'cloud', { get() { reads++; throw new Error('offline'); } });
  callPage(page, 'choosePerson', { currentTarget: { dataset: { id: person.id } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((page.data.memories as unknown[]).length, person.count);
  callPage(page, 'choosePerson', { currentTarget: { dataset: { id: 'me' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(page.data.memories, all);
  assert.equal(reads, 0);
  assert.equal(page.data.loadError, '');
});

test('incomplete family invitations report missing fields without making a cloud request', async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition('invite'));
  let requests = 0;
  (wx as any).cloud = { callFunction: async () => { requests++; throw new Error('must not call cloud'); } };
  await callPage(page, 'createInvitation');
  assert.match(String(page.data.errorMessage), /称呼/);
  page.setData({ inviteeName: '虚构测试亲友', relation: '  ' });
  await callPage(page, 'createInvitation');
  assert.match(String(page.data.errorMessage), /关系/);
  assert.equal(requests, 0);
  assert.equal(page.data.creating, false);
});

test('opening an already listed memory needs no second room request, while save still detects changes', async context => {
  const initial = createInitialRoomState();
  const storage = installWxMock(initial);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition('archive'));
  await callPage(page, 'refresh');
  const original = initial.contributions.find(item => item.id === 'demo-personal-rain')!;
  let reads = 0;
  Object.defineProperty((globalThis as any).wx, 'cloud', { configurable: true, get() {
    reads++;
    throw new Error('offline after list loaded');
  } });
  await callPage(page, 'openMemory', { currentTarget: { dataset: { id: original.id } } });
  assert.equal(page.data.editText, original.text);
  assert.equal(reads, 0, 'opening the visible record must not reload the whole room');

  delete (wx as any).cloud;
  const changed = structuredClone(initial);
  changed.contributions.find(item => item.id === original.id)!.text = '另一个页面刚刚保存的内容';
  wx.setStorageSync(ROOM_KEY, changed);
  callPage(page, 'onEditText', { detail: { value: '本页尚未保存的内容' } });
  await callPage(page, 'saveEdit');
  assert.match(String(last(storage.toasts)), /已有新修改/);
  assert.equal((wx.getStorageSync(ROOM_KEY) as FamilyRoomState).contributions.find(item => item.id === original.id)!.text,
    '另一个页面刚刚保存的内容');
});

test('confirming an organized chapter locks the preview before validation and ignores a second tap', async context => {
  const previousApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: false } });
  context.after(() => { (globalThis as any).getApp = previousApp; });
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition('book'));
  await callPage(page, 'refresh');
  callPage(page, 'showOrganize');
  await callPage(page, 'runOrganize');
  const title = page.data.previewTitle;
  const body = page.data.previewText;
  let writes = 0;
  const persist = page.persist as (...args: unknown[]) => Promise<boolean>;
  page.persist = function (...args: unknown[]) { writes++; return persist.apply(page, args); };
  const first = callPage(page, 'confirmOrganize');
  const second = callPage(page, 'confirmOrganize');
  callPage(page, 'closePanel');
  assert.equal(page.data.panel, 'organize-preview', 'validation must lock cancellation immediately');
  callPage(page, 'onPreviewTitle', { detail: { value: 'late native input' } });
  callPage(page, 'onPreviewText', { detail: { value: 'late native input' } });
  assert.equal(page.data.previewTitle, title);
  assert.equal(page.data.previewText, body);
  await Promise.all([first, second]);
  assert.equal(writes, 1, 'a double tap must not start two persistence attempts');
  assert.equal(page.data.confirmingOrganize, false);
  assert.equal(page.data.panel, '');
});


test('loaded story choices and the new-story form reuse the visible snapshot, including an empty memory pool', async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition('stories'));
  await callPage(page, 'refresh');
  let reads = 0;
  Object.defineProperty((globalThis as any).wx, 'cloud', { configurable: true, get() { reads++; return undefined; } });
  await callPage(page, 'openCreate');
  assert.equal(page.data.createOpen, true);
  assert.ok((page.data.createMemories as unknown[]).length > 0);
  callPage(page, 'closeCreate');
  const story = (page.data.stories as Array<{ key: string }>).find(item => !item.key.startsWith('manuscript:'))!;
  assert.ok(story);
  await callPage(page, 'openStory', { currentTarget: { dataset: { key: story.key } } });
  assert.equal(page.data.selectedKey, story.key);
  assert.equal(reads, 0, 'opening existing views must not reload an already displayed room');

  delete (wx as any).cloud;
  const empty = createInitialRoomState();
  empty.contributions = [];
  wx.setStorageSync(ROOM_KEY, empty);
  await callPage(page, 'refresh');
  reads = 0;
  Object.defineProperty((globalThis as any).wx, 'cloud', { get() { reads++; return undefined; } });
  await callPage(page, 'openCreate');
  assert.equal(page.data.createOpen, true);
  assert.deepEqual(page.data.createMemories, [], 'a refreshed empty pool must not reuse stale choices');
  assert.equal(reads, 0);
});

test('new-story form reports a failed initial read and can be retried', async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition('stories'));
  Object.defineProperty((globalThis as any).wx, 'cloud', { configurable: true, get() { throw new Error('initial read unavailable'); } });
  await callPage(page, 'openCreate');
  assert.equal(page.data.createOpen, false);
  assert.match(String(last(storage.toasts)), /initial read unavailable/);
  delete (wx as any).cloud;
  await callPage(page, 'openCreate');
  assert.equal(page.data.createOpen, true);
});

test('daily question ignores late response after switching sources and carries the displayed question into chat',async context=>{
 const initial=createInitialRoomState();const storage=installWxMock(initial);context.after(storage.restore);
 const priorApp=Object.getOwnPropertyDescriptor(globalThis,'getApp');
 Object.defineProperty(globalThis,'getApp',{configurable:true,value:()=>({globalData:{cloudReady:true,aiReady:true}})});
 context.after(()=>{if(priorApp)Object.defineProperty(globalThis,'getApp',priorApp);else delete (globalThis as any).getApp});
 const wxMock=(globalThis as any).wx;const get=wxMock.getStorageSync;
 wxMock.getStorageSync=(key:string)=>key==='aiConsentDecision'?{granted:true,version:1}:get(key);
 const resolvers=new Map<string,(value:unknown)=>void>();
 wxMock.cloud={callFunction:({data}:any)=>new Promise(resolve=>resolvers.set(data.memoryId,resolve))};
 const home=instantiate(await pageDefinition('index'));home.roomSnapshot=initial;
 home.setData({hasProfile:true,recommendedSourceId:'daily-race-a',currentStoryTitle:'测试'});
 const first=callPage(home,'updateDailyQuestion') as Promise<void>;
 home.setData({recommendedSourceId:'daily-race-b'});
 const second=callPage(home,'updateDailyQuestion') as Promise<void>;
 await new Promise(resolve=>setImmediate(resolve));
 const result=(sourceId:string,text:string)=>({result:{generationMode:'cloud-ai',dimension:'feeling',text,sourceId,anchor:'蓝色旧书'}});
 resolvers.get('daily-race-b')!(result('daily-race-b','蓝色旧书对你意味着什么？'));await second;
 resolvers.get('daily-race-a')!(result('daily-race-a','旧问题为什么还在这里？'));await first;
 assert.equal(home.data.recommendedQuestion,'蓝色旧书对你意味着什么？');assert.equal(home.data.dailyLoading,false);
 callPage(home,'continueRecommendedQuestion');assert.match(last(storage.navigations)!,/sourceId=daily-race-b/);
 const query=new URLSearchParams(last(storage.navigations)!.split('?')[1]);assert.equal(query.get('question'),home.data.recommendedQuestion);
});

test('home shows loading and recoverable errors instead of first-profile setup during a slow cloud read', async context => {
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const previousApp=(globalThis as any).getApp;
  context.after(()=>{(globalThis as any).getApp=previousApp;});
  (globalThis as any).getApp=()=>({globalData:{cloudReady:true}});
  let fail:(error:Error)=>void=()=>{};
  (globalThis as any).wx.cloud={callFunction:({name}:any)=>name==='getOpenId' ? Promise.resolve({result:{openid:'fixture-user'}})
    :new Promise((_resolve,reject)=>{fail=reject})};
  const home=instantiate(await pageDefinition('index'));
  const pending=callPage(home,'refresh') as Promise<void>;
  const rejected=assert.rejects(pending,/offline/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(home.data.homeLoading,true);
  assert.equal(home.data.homeLoadError,false);
  fail(new Error('offline'));await rejected;
  assert.equal(home.data.homeLoading,false);
  assert.equal(home.data.homeLoadError,true);
  await callPage(home,'refresh',createInitialRoomState());
  assert.equal(home.data.homeLoadError,false);
  assert.equal(home.data.homeLoading,false);
  assert.ok((home.data.bookSlides as unknown[]).length);
});


test('home keeps the book the reader swiped to when the page refreshes after returning', async (context) => {
  const empty = createInitialRoomState();
  empty.contributions = [];
  const storage = installWxMock(empty);
  context.after(storage.restore);
  const home = instantiate(await pageDefinition('index'));
  const webRef = 'story-web-1-' + 'a'.repeat(32);
  (globalThis as any).wx.cloud = { callFunction: async () => ({ result: { status: 'ok', nextOffset: null,
    books: [{ ref: webRef, title: '满城', updatedAt: '2026-12-27T00:00:00Z' }] } }) };
  await callPage(home, 'refresh', empty);
  await callPage(home, 'refreshWebShelf');
  const slides = home.data.bookSlides as Array<{ key: string; web?: boolean }>;
  const nativeIndex = slides.findIndex(slide => !slide.web);
  assert.ok(nativeIndex >= 0 && slides.some(slide => slide.web));
  // The reader swipes to the empty native book, opens a page, and onShow refreshes on return.
  await callPage(home, 'onBookSlideChange', { detail: { current: nativeIndex, source: 'touch' } });
  await callPage(home, 'refresh', empty);
  const active = (home.data.bookSlides as Array<{ key: string; web?: boolean }>)[home.data.activeBookIndex as number];
  assert.equal(Boolean(active.web), false, 'refresh must not move the reader back to the web book');
  assert.equal(active.key, slides[nativeIndex].key);
});

test('shelf spine colour follows the selected cover after reordering and skips books without covers', async (context) => {
  const state = createInitialRoomState();
  state.stories = ['a', 'b', 'c'].map((id, index) => ({
    id, familyId: 'local', title: id, writingMode: 'objective' as const,
    memoryIds: [], protagonistMemberIds: [], createdAt: '2026-10-04T00:00:00Z',
    updatedAt: `2026-10-04T0${index}:00:00Z`, version: 0,
    coverImageId: id === 'c' ? '' : `cover-${id}`,
  }));
  state.storyMigration = { version: 1, status: 'active', pending: [] };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const original = storyCoverApi.resolveUrl;
  context.after(() => { storyCoverApi.resolveUrl = original; });
  const requests: string[] = [];
  storyCoverApi.resolveUrl = async (id, cover) => { requests.push(`${id}:${cover}`); return ''; };
  const page = instantiate(await pageDefinition('stories'));
  await callPage(page, 'refresh', state);
  await callPage(page, 'loadSpineArt', page.spineRefreshId);
  assert.deepEqual(requests, ['b:cover-b', 'a:cover-a']);
  state.stories[0].updatedAt = '2026-10-05T00:00:00Z';
  state.stories[0].coverImageId = 'cover-a-new';
  requests.length = 0;
  await callPage(page, 'refresh', state);
  await callPage(page, 'loadSpineArt', page.spineRefreshId);
  assert.deepEqual(requests, ['a:cover-a-new', 'b:cover-b']);
});

test('leaving the shelf cancels pending spine rendering before it touches a destroyed canvas', async (context) => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const original = storyCoverApi.resolveUrl;
  context.after(() => { storyCoverApi.resolveUrl = original; });
  let complete!: (url: string) => void;
  storyCoverApi.resolveUrl = () => new Promise(resolve => { complete = resolve; });
  const page = instantiate(await pageDefinition('stories'));
  page.setData({ stories: [{ key: 'a', storyId: 'a', coverImageId: 'cover-a', spineArtUrl: '' }] });
  let canvasTouched = false;
  page.createSelectorQuery = () => { canvasTouched = true; throw new Error('destroyed page'); };
  const pending = callPage(page, 'loadSpineArt', page.spineRefreshId);
  callPage(page, 'onUnload');
  complete('https://img.example/cover-a.png');
  await pending;
  assert.equal(canvasTouched, false);
  assert.equal((page.data.stories as Array<{ spineArtUrl: string }>)[0].spineArtUrl, '');
});


test("首页书封和书架直接打开已保存或空白的独立故事书，记忆入口仍可单独打开", async context => {
  const state = createInitialRoomState();
  state.stories = [{ id: "story-direct", title: "直接读书", bookTitle: "直接读书", writingMode: "objective",
    memoryIds: [], imageIds: [], ownerMemberId: "owner", version: 1, createdAt: "2026-10-05", updatedAt: "2026-10-05" } as any];
  state.storyMigration = { status: "active", pending: [] } as any;
  const storage = installWxMock(state);
  context.after(storage.restore);
  const home = instantiate(await pageDefinition("index"));
  await callPage(home, "refresh", state);
  const index = (home.data.bookSlides as Array<{storyId:string}>).findIndex(slide => slide.storyId === "story-direct");
  assert.ok(index >= 0);
  await callPage(home, "onBookSlideChange", { detail: { current: index } });
  await withImmediateTimeouts(() => callPage(home, "openMemoryArchive"));
  assert.equal(last(storage.navigations), "/pages/book/book?storyId=story-direct");
  callPage(home, "openStoryMemories");
  assert.equal(last(storage.navigations), "/pages/stories/stories?key=story-direct");
  const shelf = instantiate(await pageDefinition("stories"));
  await callPage(shelf, "refresh", state);
  await callPage(shelf, "openStory", { currentTarget: { dataset: { key: "story-direct" } } });
  assert.equal(last(storage.navigations), "/pages/book/book?storyId=story-direct");
  assert.equal(shelf.data.selectedKey, "");
});


test("returning from a book reuses the existing shelf instead of rebuilding home", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'getCurrentPages');
  let backCount = 0;
  Object.defineProperty(globalThis, 'getCurrentPages', { configurable: true, value: () => [{ route: 'pages/stories/stories' }, { route: 'pages/book/book' }] });
  (wx as any).navigateBack = () => { backCount++; };
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, 'getCurrentPages', previous);
    else delete (globalThis as any).getCurrentPages;
  });
  const book = instantiate(await pageDefinition('book'));
  await callPage(book, 'goHome');
  assert.equal(backCount, 1);
  assert.deepEqual(storage.relaunches, []);
});

test("已保存的自有故事可从书稿菜单移入最近删除，原始记忆保留", async context => {
  const state = createInitialRoomState();
  const story = { id: "fixture-story-trash", title: "虚构验收故事", bookTitle: "虚构验收故事", writingMode: "objective",
    memoryIds: [], imageIds: [], ownerMemberId: "owner", version: 1, createdAt: "2026-10-05", updatedAt: "2026-10-05" } as any;
  state.stories = [story];
  state.storyMigration = { status: "active", pending: [] } as any;
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  page.story = story;
  page.setData({ storyId: story.id, savedRevisionId: "revision-test", editing: false, protectedCopy: false, saving: false, generating: false });

  await callPage(page, "deleteCurrentStory");

  assert.equal(storage.roomState().deletedStories?.some(item => item.key === story.id), true);
  assert.deepEqual(storage.relaunches, ["/pages/stories/stories"]);
  assert.ok(storage.toasts.includes("已放进最近删除"));
  assert.equal(page.data.saving, false);
});

test('connection reflection is independently saved only explicitly, and never copies AI interpretation',async context=>{
 const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
 const page=instantiate(await pageDefinition('book'));
 page.organizeMemories=[];page.organizeSelection=[];
 page.setData({panel:'organize',connection:{observation:'AI 的猜测',question:'AI 问题？',evidence:[]},connectionReflection:'这是我自己想到的新记忆。'});
 const before=storage.roomState().contributions.length;
 await callPage(page,'runOrganize');assert.equal(storage.roomState().contributions.length,before);assert.match(String(page.data.connectionNotice),/没保存/);
 await callPage(page,'saveConnectionReflection');
 const added=storage.roomState().contributions.filter(memory=>memory.text==='这是我自己想到的新记忆。');
 assert.equal(added.length,1);assert.equal(added[0].scope,'personal');assert.equal(added[0].visibility,'private');assert.equal(("storyId" in added[0]),false);
 assert.equal(page.data.connectionReflection,'');assert.ok((page.organizeSelection as string[]).includes(added[0].id));assert.equal(JSON.stringify(added).includes('AI 的猜测'),false);
 await callPage(page,'saveConnectionReflection');assert.equal(storage.roomState().contributions.length,before+1);
});
test('changing memory selection invalidates connection output but keeps the user reflection',async context=>{
 const storage=installWxMock(createInitialRoomState());context.after(storage.restore);const page=instantiate(await pageDefinition('book'));
 page.setData({connectionReflection:'尚未保存的想法',connection:{observation:'旧线索'},connectionBusy:true});const epoch=Number(page.connectionEpoch);
 callPage(page,'onOrganizeMemories',{detail:{value:['new-memory']}});
 assert.equal(page.data.connection,null);assert.equal(page.data.connectionBusy,false);assert.equal(page.data.connectionReflection,'尚未保存的想法');assert.ok(Number(page.connectionEpoch)>epoch);
});
test('archive photo writes block conflicting text edits, closing and preview generation',async context=>{
 const storage=installWxMock(createInitialRoomState());context.after(storage.restore);const page=instantiate(await pageDefinition('archive'));
 page.setData({savingPhotos:true,editText:'原话',editingId:'memory-one'});
 callPage(page,'onEditText',{detail:{value:'冲突输入'}});callPage(page,'closeEditor');await callPage(page,'createDocumentPreview');
 assert.equal(page.data.editText,'原话');assert.equal(page.data.editingId,'memory-one');assert.equal(page.data.previewOpen,false);
});

test('unsaved connection reflections prevent navigation and survive closing the panel',async context=>{
 const storage=installWxMock(createInitialRoomState());context.after(storage.restore);const page=instantiate(await pageDefinition('book'));
 callPage(page,'onConnectionReflection',{detail:{value:'不要丢掉这段新想法'}});assert.equal(callPage(page,'canLeaveEditor'),false);
 callPage(page,'closePanel');assert.equal(page.data.connectionReflection,'不要丢掉这段新想法');
 callPage(page,'onConnectionReflection',{detail:{value:''}});assert.equal(callPage(page,'canLeaveEditor'),true);
});

function returnLetter(overrides: Record<string, unknown> = {}) {
  return {
    returnId: "return-" + "a".repeat(64), status: "pending", sourceStoryId: "story-a", sourceChapterId: "chapter-three",
    senderName: "小岚", blocks: [{ blockId: "block-" + "b".repeat(64), text: "我记得你当时还带着一把蓝伞" }],
    createdAt: "2026-10-15T08:00:00.000Z", decidedAt: "", resultRevisionId: "", ...overrides,
  };
}

async function bookWithChapters(context: { after: (fn: () => void) => void }, sourcePolicyRequired = false) {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  (page as any).story = { id: "story-a", title: "外婆家的夏天", version: 3, currentRevisionId: "revision-a", sourcePolicyRequired };
  (page as any).chapters = [
    { id: "chapter-one", title: "不公开", memoryIds: [], content: [{ text: "没有分享的秘密" }] },
    { id: "chapter-three", title: "井水西瓜", memoryIds: [], content: [{ text: "井水里的西瓜很凉。" }] },
  ];
  (page as any).memories = [];
  (page as any).activeChapterId = "chapter-three";
  return { page, storage };
}

test("目录只在有回信的章节上加极简标注，章节里列出回信和署名", async context => {
  const { page } = await bookWithChapters(context);
  (page as any).pendingReturns = [returnLetter()];
  const data = (page as any).chapterData();
  assert.deepEqual(data.chapterRows.map((row: any) => [row.id, row.hasReturn]), [["chapter-one", false], ["chapter-three", true]]);
  assert.deepEqual(data.chapterReturns.map((item: any) => [item.senderName, item.text]), [["小岚", "我记得你当时还带着一把蓝伞"]]);
  (page as any).activeChapterId = "chapter-one";
  assert.deepEqual((page as any).chapterData().chapterReturns, [], "别的章节不显示这封回信");
});

test("没有回信时目录和章节与原来完全一样", async context => {
  const { page } = await bookWithChapters(context);
  const data = (page as any).chapterData();
  assert.equal(data.chapterRows.some((row: any) => row.hasReturn), false);
  assert.deepEqual(data.chapterReturns, []);
});

test("亲友的副本不读取回信，也不显示回信标注", async context => {
  const { page } = await bookWithChapters(context, true);
  (page as any).pendingReturns = [returnLetter()];
  let cloudCalls = 0;
  (globalThis as any).wx.cloud = { callFunction: async () => { cloudCalls++; return { result: { returns: [returnLetter()] } }; } };
  await (page as any).loadReturns((page as any).refreshId);
  assert.equal(cloudCalls, 0, "副本里没有「回信」这回事，不打云函数");
  assert.deepEqual((page as any).pendingReturns, []);
});

test("不采用一封回信：只发出决定，书稿不重新读取，回信从本章消失", async context => {
  const { page } = await bookWithChapters(context);
  (page as any).pendingReturns = [returnLetter()];
  const calls: any[] = [];
  (globalThis as any).wx.cloud = { callFunction: async ({ data }: any) => { calls.push(data); return { result: { ok: true, status: "rejected", revisionId: "", alreadyDecided: false } }; } };
  let refreshes = 0;
  (page as any).refresh = async () => { refreshes++; };
  await callPage(page, "decideChapterReturn", { currentTarget: { dataset: { id: returnLetter().returnId, decision: "reject" } } });
  assert.equal(calls[0].action, "copyReturnDecision");
  assert.equal(calls[0].decision, "reject");
  assert.equal(refreshes, 0);
  assert.deepEqual((page as any).pendingReturns, []);
  assert.deepEqual(page.data.chapterReturns, []);
  assert.equal(page.data.decidingReturn, false);
});

test("采用一封回信：写入后重新读取书稿，署名出现在提示里；失败时回信保留可重试", async context => {
  const { page } = await bookWithChapters(context);
  (page as any).pendingReturns = [returnLetter()];
  let fail = true;
  const requestIds: string[] = [];
  (globalThis as any).wx.cloud = { callFunction: async ({ data }: any) => {
    requestIds.push(data.requestId);
    if (fail) throw new Error("网络断了");
    return { result: { ok: true, status: "accepted", revisionId: "revision-new", alreadyDecided: false } };
  } };
  let refreshes = 0;
  (page as any).refresh = async () => { refreshes++; };
  const event = { currentTarget: { dataset: { id: returnLetter().returnId, decision: "accept" } } };

  await callPage(page, "decideChapterReturn", event);
  assert.equal((page as any).pendingReturns.length, 1, "失败时回信还在");
  assert.match(String(page.data.saveNotice), /网络断了.*重试/);
  assert.equal(page.data.decidingReturn, false);

  fail = false;
  await callPage(page, "decideChapterReturn", event);
  assert.equal(requestIds[0], requestIds[1], "重试沿用同一个请求号，不会重复收录");
  assert.equal(refreshes, 1, "采用后重新读取书稿");
  assert.match(String(page.data.saveNotice), /小岚的回信已收进本章末尾/);
  assert.deepEqual((page as any).pendingReturns, []);
});

test("首页点开回信提示，直接进入有回信的那一章", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("index"));
  page.setData({ storyId: "story-a", returnNoticeChapterId: "chapter-three" });
  callPage(page, "openReturnNotice");
  assert.equal(last(storage.navigations), "/pages/book/book?storyId=story-a&chapterId=chapter-three");
  page.setData({ returnNoticeChapterId: "" });
  callPage(page, "openReturnNotice");
  assert.equal(last(storage.navigations), "/pages/book/book?storyId=story-a");
});

test("章节里能看到家人改了哪几段，只在自己的书里读，副本和失败都不显示", async context => {
  const { page } = await bookWithChapters(context);
  const calls: any[] = [];
  const change = { revisionId: "revision-collab-1", by: "小岚", savedAt: "2026-10-15T09:30:00.000Z", blocks: [{ index: 0, before: "井水里的西瓜很凉。", after: "井水里的西瓜很凉，很甜。" }] };
  (globalThis as any).wx.cloud = { callFunction: async ({ data }: any) => {
    calls.push(data.action);
    if (data.action === "capabilities") return { result: { familyId: "family_owner" } };
    return { result: { changes: [change] } };
  } };
  await callPage(page, "loadChapterChanges");
  assert.deepEqual(calls, ["capabilities", "chapterChanges"]);
  assert.deepEqual((page.data.chapterChanges as any[]).map(item => [item.by, item.when]), [["小岚", "2026-10-15"]]);
  assert.equal(page.data.changesOpen, false, "默认收起，不抢正文");
  callPage(page, "toggleChanges");
  assert.equal(page.data.changesOpen, true);

  await callPage(page, "loadChapterChanges");
  assert.equal(calls.length, 2, "同一章同一版本只读一次");

  (page as any).story = { id: "story-a", title: "x", version: 3, currentRevisionId: "revision-a", sourcePolicyRequired: true };
  await callPage(page, "loadChapterChanges");
  assert.deepEqual(page.data.chapterChanges, [], "亲友副本里没有这回事");
  assert.equal(calls.length, 2);
});

test("读取章节改动失败时安静地什么都不显示", async context => {
  const { page } = await bookWithChapters(context);
  callPage(page, "onLoad", {});
  (globalThis as any).wx.cloud = { callFunction: async () => { throw new Error("网络断了"); } };
  await callPage(page, "loadChapterChanges");
  assert.deepEqual(page.data.chapterChanges, []);
});

function roomLetter(overrides: Record<string, unknown> = {}) {
  return { ...returnLetter(), senderMemberId: "wx_" + "a".repeat(24), ...overrides };
}

test("记忆之家：家人的回信归到 ta 名下，点「你」不混入回信，没有回信时什么都不显示", async context => {
  const state = createInitialRoomState();
  state.members = [...state.members, { id: "wx_" + "a".repeat(24), name: "小岚", relation: "家人", avatarText: "小", role: "contributor", kind: "person" } as any];
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("room"));
  (globalThis as any).wx.cloud = { callFunction: async () => ({ result: { returns: [roomLetter()] } }) };
  const { invalidatePendingReturns } = await import("../miniprogram/services/storyReturnsInbox");
  invalidatePendingReturns();
  await callPage(page, "refresh", state);
  const people = page.data.people as any[];
  assert.equal(people.find(person => person.name === "小岚").letters, 1);
  assert.equal(people.find(person => person.id === "me").letters, 0);
  assert.deepEqual(page.data.letters, []);

  page.setData({ activeId: "wx_" + "a".repeat(24) });
  await callPage(page, "refresh", state);
  assert.deepEqual((page.data.letters as any[]).map(item => item.text), ["我记得你当时还带着一把蓝伞"]);
  assert.equal((page.data.letters as any[])[0].where, "回信给你的书");

  callPage(page, "openLetter", { currentTarget: { dataset: { id: returnLetter().returnId } } });
  assert.equal(last(storage.navigations), "/pages/book/book?storyId=story-a&chapterId=chapter-three");

  invalidatePendingReturns();
  (globalThis as any).wx.cloud = { callFunction: async () => { throw new Error("网络断了"); } };
  await callPage(page, "refresh", state);
  assert.deepEqual(page.data.letters, []);
  invalidatePendingReturns();
});

test("记忆之家：被邀请的家人自己看房间时不读回信", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("room"));
  let calls = 0;
  (globalThis as any).wx.cloud = { callFunction: async () => { calls++; return { result: { returns: [roomLetter()] } }; } };
  page.setData({ sharedFamilyId: "family_shared" });
  await callPage(page, "refresh", storage.roomState());
  assert.equal(calls, 0);
  assert.deepEqual(page.data.letters, []);
});

test("整合后记忆之家缓存首屏不等待回信，权威刷新再显示回信", async context => {
  const state = createInitialRoomState();
  const storage = installWxMock(state);
  context.after(storage.restore);
  const { invalidatePendingReturns } = await import("../miniprogram/services/storyReturnsInbox");
  invalidatePendingReturns();
  context.after(invalidatePendingReturns);
  const page = instantiate(await pageDefinition("room"));
  let calls = 0;
  (wx as any).cloud = { callFunction: async () => {
    calls++;
    return { result: { returns: [roomLetter()] } };
  } };
  await callPage(page, "refresh", state, true);
  assert.equal(calls, 0, "缓存首屏不发出回信请求");
  assert.equal(page.data.loading, false);
  assert.equal(page.data.loadingDetails, true);
  assert.equal((page.data.people as any[])[0].count, memoryPool(state.contributions).filter(m => m.authorMemberId === "owner").length);
  await callPage(page, "refresh", state);
  assert.equal(calls, 1);
  assert.equal(page.data.loadingDetails, false);
  assert.equal((page.data.letters as any[]).length, 0);
});

test("整合后回信迟到不能在记忆之家卸载后改写页面或快照", async context => {
  const state = createInitialRoomState();
  const storage = installWxMock(state);
  context.after(storage.restore);
  const { invalidatePendingReturns } = await import("../miniprogram/services/storyReturnsInbox");
  invalidatePendingReturns();
  context.after(invalidatePendingReturns);
  const page = instantiate(await pageDefinition("room"));
  let resolve!: (value: unknown) => void;
  (wx as any).cloud = { callFunction: () => new Promise(done => { resolve = done; }) };
  const pending = callPage(page, "refresh", state);
  assert.equal(typeof resolve, "function");
  callPage(page, "onUnload");
  resolve({ result: { returns: [roomLetter()] } });
  await pending;
  assert.deepEqual(page.data.people, []);
  assert.deepEqual(page.data.letters, []);
  assert.equal(page.roomSnapshot, undefined);
});

test("目录切换章节会读取本章改动，等待期间不显示上一章历史", async context => {
  const { page } = await bookWithChapters(context);
  page.setData({ chapterChanges: [{ revisionId: "old", by: "旧作者" }], changesOpen: true });
  const chapters: string[] = [];
  page.loadChapterChanges = async () => { chapters.push(String(page.activeChapterId)); };
  await callPage(page, "openChapter", { currentTarget: { dataset: { id: "chapter-one" } } });
  assert.deepEqual(chapters, ["chapter-one"]);
  assert.deepEqual(page.data.chapterChanges, []);
  assert.equal(page.data.changesOpen, false);
});

test('人物入口在导航栈已满时仍打开同一记忆之家，失败也明确提示', async context => {
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const page=instantiate(await pageDefinition('index'));page.setData({storyId:'story-with-no-people'});
  let requested='',replaced='',toast='';
  const wxMock=(globalThis as any).wx;
  wxMock.navigateTo=({url,fail}:any)=>{requested=url;fail({errMsg:'page limit'});};
  wxMock.redirectTo=({url,fail}:any)=>{replaced=url;fail({errMsg:'offline'});};
  wxMock.showToast=({title}:any)=>{toast=title;};
  callPage(page,'openPeople');
  assert.equal(requested,'/pages/room/room?storyId=story-with-no-people');
  assert.equal(replaced,requested);assert.match(toast,/人物页未能打开/);
  const template=readFileSync('miniprogram/pages/index/index.wxml','utf8');
  assert.match(template, /<swiper-item[\s\S]*?<template is="story-book-tools"[\s\S]*?<\/swiper-item>/);
  assert.match(readFileSync('miniprogram/templates/story-book-cover.wxml','utf8'), /item.peopleCount/);
});

test('article bird keeps unsent thoughts and photos isolated across chapters and reopening', async context => {
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const page=instantiate(await pageDefinition('book'));
  page.data.storyId='test-story';page.activeChapterId='chapter-a';
  callPage(page,'restoreArticleChat');
  callPage(page,'onXiaoyiAnswerInput',{detail:{value:'纸船的想法，还没有发送'}});
  page.data.articleChatPhotos=[{id:'photo-a',path:'/saved/a.jpg'}];
  callPage(page,'releaseArticleChat');
  page.activeChapterId='chapter-b';callPage(page,'restoreArticleChat');
  assert.equal(page.data.xiaoyiAnswer,'');assert.deepEqual(page.data.articleChatPhotos,[]);
  callPage(page,'onXiaoyiAnswerInput',{detail:{value:'另一个章节'}});
  callPage(page,'releaseArticleChat');page.activeChapterId='chapter-a';callPage(page,'restoreArticleChat');
  assert.equal(page.data.xiaoyiAnswer,'纸船的想法，还没有发送');
  assert.deepEqual(page.data.articleChatPhotos,[{id:'photo-a',path:'/saved/a.jpg'}]);
  page.data.article={content:[{text:'来源受限的文字'}]};page.data.protectedCopy=true;
  assert.equal(callPage(page,'xiaoyiContextText'),'');
  assert.equal((callPage(page,'xiaoyiConfig') as any).storyId,undefined);
  page.data.view='chapter';page.data.panel='';
  await callPage(page,'openXiaoyi');
  assert.equal(page.data.xiaoyiAnswer,'纸船的想法，还没有发送');
});


test("new chapter action appends a blank chapter and opens it without a chooser", async context => {
  const state = createInitialRoomState();
  state.personalDrafts = { owner: { title: "测试书", paragraphs: ["保留原文"], content: [{ text: "保留原文" }], sourceCount: 0, generatedAt: "", generationMode: "local-demo" } };
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("book"));
  await callPage(page, "refresh");
  callPage(page, "onBack");
  const first = structuredClone((page.data.draft as any).chapters?.[0] || (page as any).chapters[0]);
  await callPage(page, "selectTool", { currentTarget: { dataset: { action: "new-chapter" } } });
  const chapters = (page.data.draft as any).chapters;
  assert.equal(chapters.length, 2);
  assert.deepEqual(chapters[0], first);
  assert.deepEqual(chapters[1].memoryIds, []);
  assert.equal(page.data.view, "chapter");
  assert.equal(page.data.chapterLabelText, "第二章");
  assert.notEqual(page.data.panel, "new-chapter");
});

test('article opening is local, reads live selection and clears cancelled targets', async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const page = instantiate(await pageDefinition('book'));
  page.data.storyId = 'fictional-selection'; page.activeChapterId = 'a'; page.data.writingMode = 'creative';
  page.data.view = 'chapter'; page.data.panel = '';
  page.data.article = { title: '纸船', content: [{blockId:'b1',text:'灯塔下放纸船'}, {blockId:'b2',text:'未保存的第二段'}], layout: {pages:[{modules:[
    {id:'t1',kind:'text',bind:{blockId:'b1'}}, {id:'i1',kind:'image',assetId:'image'}
  ]}]} };
  callPage(page, 'restoreArticleChat');
  callPage(page, 'onXiaoyiAnswerInput', {detail:{value:'未发送的想法'}});
  await callPage(page, 'onArticleModuleSelected', {detail:{id:'t1'}});
  await callPage(page, 'openXiaoyi');
  // 开场是一条对话气泡、一句话，题面贴着这段文字，不是面板上一行写死的字，也不联网造一轮对话。
  assert.equal(page.data.xiaoyiWelcome, '');
  const opening = page.data.xiaoyiMessages as any[];
  assert.equal(opening.length, 1, '一句话说完，不再分共情+题目两句');
  assert.equal(opening[0].label, '小忆');
  assert.equal(opening.some((item: any) => item.label === '每日一问'), false, '不挂与文本无关的标题');
  assert.ok(opening[0].text.includes('灯塔下放纸船'), '题面引用这段文字里的原话，和文本有关');
  assert.notEqual(opening[0].text, '灯塔下放纸船', '不是把整段原文照搬一遍');
  assert.equal((String(opening[0].text).match(/[？?]/g) || []).length, 1, '只问一句');
  assert.equal(opening.some((item: any) => /这段文字已带进来了|能写下来就不容易/.test(item.text)), false);
  assert.equal(callPage(page, 'xiaoyiContextText'), '灯塔下放纸船');
  assert.equal(page.data.xiaoyiAnswer, '未发送的想法');
  (page.data.article as any).content[0].text = '新写的灯塔';
  assert.equal(callPage(page, 'xiaoyiContextText'), '新写的灯塔');
  await callPage(page, 'onArticleModuleSelected', {detail:{id:''}});
  assert.equal(page.data.xiaoyiSelectionLabel, '已定位到当前文章');
  assert.equal(callPage(page, 'xiaoyiContextText'), '新写的灯塔\n未保存的第二段');
  page.data.protectedCopy = true;
  assert.equal(callPage(page, 'xiaoyiContextText'), '');
});

test('save as memory creates one private reusable memory and preserves the article and chat', async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const page = instantiate(await pageDefinition('book'));
  page.data.storyId='fictional-chat'; page.activeChapterId='chapter';
  callPage(page,'restoreArticleChat');
  page.xiaoyiConversation=[{role:'user',text:'【虚构】我折了一只蓝色纸船。'},{role:'assistant',text:'你和外婆一起吗？'}];
  page.data.xiaoyiAnswer='灯塔是黄色的。';
  page.data.article={content:[{text:'保持原文章'}]};
  await callPage(page,'rememberXiaoyiAnswer');
  const saved = page.articleChatMemory as any;
  assert.equal(saved.saved,true);
  assert.equal(saved.memory.scope,'personal');
  assert.equal(saved.memory.visibility,'private');
  assert.match(saved.memory.text,/蓝色纸船/);
  assert.match(saved.memory.text,/灯塔/);
  assert.doesNotMatch(saved.memory.text,/外婆/);
  assert.deepEqual(page.data.article,{content:[{text:'保持原文章'}]});
  assert.equal(page.data.xiaoyiAnswer,'灯塔是黄色的。');
  await callPage(page,'rememberXiaoyiAnswer');
  assert.equal((page.articleChatMemory as any).memory.id,saved.memory.id);
  callPage(page,'releaseArticleChat'); callPage(page,'restoreArticleChat');
  await callPage(page,'rememberXiaoyiAnswer');
  assert.equal((page.articleChatMemory as any).memory.id,saved.memory.id);
});

test('a new empty book opens a writable first chapter and reopening does not add chapters', async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const { createStoryBook, ensureStoryBooks } = await import('../miniprogram/services/storyBooks');
  await ensureStoryBooks();
  const created = await createStoryBook({title:'【虚构】直接写作验收',writingMode:'objective'});
  const page = instantiate(await pageDefinition('book'));
  page.requestedStoryKey=created.story.id;
  await callPage(page,'refresh',created.state);
  assert.equal(page.data.view,'chapter', String(page.data.saveNotice));
  assert.equal((page.chapters as any[]).length,1);
  assert.equal(page.data.writingMode,'objective');
  assert.ok(page.data.article, 'blank chapter exposes the article editor');
  await callPage(page,'openXiaoyi');
  assert.equal(page.data.xiaoyiOpen,true, 'self-writing still offers the bird on demand');
  await callPage(page,'closeXiaoyi');
  await callPage(page,'refresh');
  assert.equal((page.chapters as any[]).length,1);
});

test('AI writing leaves the editor undisturbed until the bird is opened', async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const page = instantiate(await pageDefinition('book'));
  page.data.writingMode='creative';page.data.view='chapter';page.data.panel='';
  page.data.article={title:'虚构',content:[{blockId:'a',text:'纸船'}],layout:{pages:[{modules:[{id:'a',kind:'text',bind:{blockId:'a'}}]}]}};
  await callPage(page,'onArticleModuleSelected',{detail:{id:'a'}});
  assert.equal(page.data.xiaoyiOpen,false);
  assert.deepEqual(page.data.xiaoyiMessages,[]);
  await callPage(page,'openXiaoyi');
  assert.equal(page.data.xiaoyiOpen,true);
  assert.equal(callPage(page,'xiaoyiContextText'),'纸船');
});


test('article memory picker uses explicit own sources, keeps draft intact and supports empty chapters', async context => {
  const state = createInitialRoomState();
  const mine = createContribution({authorMemberId:'owner',authorName:'我',relation:'自己',text:'【虚构】蓝纸船在河边。',memoryType:'note',scope:'personal',visibility:'private',sharedWithMemberIds:[]});
  const other = {...mine,id:'someone-elses',authorMemberId:'other',text:'别人的私人文字'};
  state.contributions.push(mine,other);
  const storage = installWxMock(state);context.after(storage.restore);
  const page = instantiate(await pageDefinition('book'));
  page.data.storyId='test'; page.activeChapterId='first'; page.data.view='chapter';
  page.data.article={title:'空白第一章',content:[]};
  await callPage(page,'openArticleMemories');
  const rows = page.data.articleMemoryRows as any[];
  assert.ok(rows.some(row=>row.id===mine.id));
  assert.ok(!rows.some(row=>row.id===other.id));
  assert.ok(rows.every(row=>!row.checked),'never automatically opt in memories');
  let generated=0;
  page.organizeXiaoyiAnswer=async()=>{generated++;page.setData({xiaoyiDraftText:'一段待修改的草稿'});};
  await callPage(page,'composeArticleMemories');
  assert.equal(generated,0);
  callPage(page,'onArticleMemories',{detail:{value:[mine.id]}});
  await callPage(page,'composeArticleMemories');
  assert.equal(generated,1);
  assert.equal(page.data.xiaoyiOpen,true);
  assert.equal(page.data.articleMemoryOpen,false);
  assert.deepEqual(page.data.article,{title:'空白第一章',content:[]},'preview does not write into chapter');
  assert.match(JSON.stringify(page.xiaoyiConversation),/蓝纸船/);
  assert.doesNotMatch(JSON.stringify(page.xiaoyiConversation),/别人的私人文字/);
  await callPage(page,'openArticleMemories');
  callPage(page,'onArticleMemories',{detail:{value:[mine.id]}});
  await callPage(page,'composeArticleMemories');
  assert.equal((page.xiaoyiConversation as any[]).length,1,'retry does not duplicate sources');
  callPage(page,'releaseArticleChat');
  assert.equal(page.data.articleMemoryOpen,false);
});

test('article memory picker refuses stale selection before generating', async context => {
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const page=instantiate(await pageDefinition('book'));
  page.data.article={content:[{text:'保留原文'}]};
  page.data.articleMemoryRows=[{id:'removed-memory',text:'过去的记忆',checked:true}];
  let generated=false;page.organizeXiaoyiAnswer=async()=>{generated=true;};
  await callPage(page,'composeArticleMemories');
  assert.equal(generated,false);
  assert.match(String(page.data.articleMemoryNotice),/已变化/);
  assert.deepEqual(page.data.article,{content:[{text:'保留原文'}]});
});

test('memory composition uses live article context and edited draft without overwriting text', async context => {
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  wx.setStorageSync('aiConsentDecision',{granted:true,version:1,decidedAt:'2026-10-25T00:00:00.000Z'});
  const previous=Object.getOwnPropertyDescriptor(globalThis,'getApp');
  Object.defineProperty(globalThis,'getApp',{configurable:true,value:()=>({globalData:{cloudReady:true,aiReady:true}})});
  context.after(()=>{if(previous)Object.defineProperty(globalThis,'getApp',previous);else delete (globalThis as any).getApp;});
  let request:any;
  (wx as any).cloud={callFunction:async({data}:any)=>{request=data;return {result:{body:'【虚构】纸船顺水漂向灯塔。',generationMode:'cloud-ai'}};}};
  const page=instantiate(await pageDefinition('book'));
  page.data.article={content:[{text:'原稿'}]};page.articlePending={content:[{text:'刚刚改过的正文'}]};
  page.data.xiaoyiDraftText='用户手动改过的草稿';
  page.xiaoyiConversation=[{role:'user',text:'〔选入的记忆〕【虚构】纸船和灯塔。'}];
  page.data.xiaoyiAnswer='写得简短一点';
  await callPage(page,'organizeXiaoyiAnswer');
  assert.equal(request.basisText,'刚刚改过的正文');
  assert.deepEqual(request.conversation,[{role:'assistant',content:'用户手动改过的草稿'}]);
  assert.match(request.transcript.join(''),/纸船和灯塔/);
  assert.match(request.transcript.join(''),/简短一点/);
  assert.deepEqual(page.articlePending,{content:[{text:'刚刚改过的正文'}]});
  assert.equal(page.data.xiaoyiDraftText,'【虚构】纸船顺水漂向灯塔。');
});


test('chat send does not depend on native input being replayed through setData', () => {
  const wxml=readFileSync('miniprogram/pages/book/book.wxml','utf8');
  assert.match(wxml,/<button[^>]*bindtap="askXiaoyiQuestion"[^>]*aria-label="发送"/);
});


test('article chat uses live source-only context instead of the legacy saved-book protocol', async context => {
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const page=instantiate(await pageDefinition('book'));
  page.data.writingMode='creative';page.data.storyId='modern-book';
  page.data.article={content:[{blockId:'block',text:'实时文字'}]};
  assert.equal((callPage(page,'xiaoyiConfig') as any).storyId,undefined);
  assert.equal(callPage(page,'xiaoyiContextText'),'实时文字');
  page.data.protectedCopy=true;
  assert.equal(callPage(page,'xiaoyiContextText'),'');
});

 test("own avatar excludes other authors and received shares even after switching and refreshing", async context => {
  const state = createInitialRoomState();
  const storage = installWxMock(state);
  context.after(storage.restore);
  const page = instantiate(await pageDefinition("room"));
  page.allActivity = [{id:"share-test",accountKey:"friend-key",name:"朋友",kind:"发来文章",at:"2026-10-26",title:"朋友的文章",text:"朋友的内容",changes:[],imageCount:0}];
  await callPage(page,"refresh",state);
  const ownIds=memoryPool(state.contributions).filter(m=>m.authorMemberId==="owner").map(m=>m.id).sort();
  assert.deepEqual((page.data.memories as any[]).map(m=>m.id).sort(),ownIds);
  assert.equal((page.data.people as any[])[0].count,ownIds.length);
  assert.deepEqual(page.data.sharedArticles,[]);
  callPage(page,"choosePerson",{currentTarget:{dataset:{id:"account:friend-key"}}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((page.data.sharedArticles as any[])[0].id,"share-test");
  callPage(page,"choosePerson",{currentTarget:{dataset:{id:"me"}}});
  await new Promise(resolve=>setImmediate(resolve));
  await callPage(page,"refresh",state);
  assert.deepEqual(page.data.sharedArticles,[]);
  assert.deepEqual((page.data.memories as any[]).map(m=>m.id).sort(),ownIds);
});


test("随手记入口直接收集素材，连续发送留在同一会话", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition('interview'));
  const stageCapture = page.stageCapture as (files: any) => Promise<void>;
  page.stageCapture = async function(files: any) {
    (wx as any).cloud = {callFunction: async () => ({result: {openid: 'capture-test-owner'}})};
    return stageCapture.call(this, files);
  };
  await callPage(page, 'onLoad', {memoryType: 'note', capture: '1'});
  assert.equal(page.data.stage, 'chat');
  assert.equal(page.data.captureEntry, true);
  assert.ok(page.data.captureDraft);
  let sent = 0;
  page.sendCapture = async function() {sent++; this.setData({captureDraft: null, inputText: ''});};
  page.setData({inputText: '第一段虚构记忆'});
  await callPage(page, 'send');
  page.setData({inputText: '第二段虚构记忆'});
  await callPage(page, 'send');
  assert.equal(sent, 2);
  assert.deepEqual(page.data.answers, []);
});


test("随手记误点空发送不会锁住输入框，随后仍可添加文字", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  (wx as any).cloud = {callFunction: async () => ({result: {openid: 'capture-test-owner'}})};
  const page = instantiate(await pageDefinition('interview'));
  page.setData({captureEntry: true});
  await callPage(page, 'stageCapture', []);
  await callPage(page, 'send');
  assert.match(String(page.data.captureError), /先添加/);
  assert.equal((page.data.captureDraft as any).submitted, undefined);
  callPage(page, 'onInput', {detail: {value: '误点之后写下的虚构故事'}});
  assert.equal(page.data.inputText, '误点之后写下的虚构故事');
});

test('随手记进入空白会话，旧草稿仅显式恢复，普通聊天不加载素材历史',async context=>{
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const mock=wx as any,calls:string[]=[];
  mock.cloud={callFunction:async({data}:any)=>{if(data?.action)calls.push(data.action);return {result:{openid:'capture-test-owner'}};}};
  const {stageCaptureFiles,storeCaptureDraft}=await import('../miniprogram/services/memoryCapture');
  const old=await stageCaptureFiles([],undefined,'');old.composerText='上次没有发出的想法';await storeCaptureDraft(old);
  const page=instantiate(await pageDefinition('interview'));
  const cloud=mock.cloud;delete mock.cloud;
  const stage=page.stageCapture as (files:any[])=>Promise<void>;
  page.stageCapture=async function(files:any[]){mock.cloud=cloud;await stage.call(this,files);};
  await callPage(page,'onLoad',{capture:'1'});
  assert.deepEqual(page.data.captureReceipts,[]);assert.equal(page.data.inputText,'');
  assert.notEqual(page.data.captureSessionId,old.sessionId);
  assert.equal((page.data.capturePending as any[])[0].id,old.id);
  assert.equal(calls.includes('captureList'),false);
  await callPage(page,'recoverCaptureDraft',{currentTarget:{dataset:{id:old.id,session:old.sessionId}}});
  assert.equal(page.data.inputText,old.composerText);assert.equal(page.data.captureSessionId,old.sessionId);
  const chat=instantiate(await pageDefinition('interview'));
  delete mock.cloud;
  await callPage(chat,'onLoad',{memoryType:'memoir'});
  assert.equal(chat.data.captureDraft,null);assert.deepEqual(chat.data.captureReceipts,[]);
});

test('随手记保存两条原话不调用AI，重试保持同一消息，续聊只传本次memoryId',async context=>{
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const mock=wx as any,calls:string[]=[],receipts=new Map<string,any>();let failSave=true;
  mock.cloud={callFunction:async({data}:any)=>{
    if(!data?.action)return {result:{openid:'capture-test-owner'}};
    calls.push(data.action);
    if(data.action==='captureCapabilities')return {result:{sessionVersion:1}};
    if(data.action==='captureReceive'){
      if(!receipts.has(data.id))receipts.set(data.id,{...data,familyId:data.expectedFamilyId,status:'received',evidence:[],memoryId:'',message:'',createdAtMs:Date.now(),uploads:[]});
      return {result:receipts.get(data.id)};
    }
    if(data.action==='captureOriginal'){
      if(failSave){failSave=false;throw new Error('网络中断');}
      const row=receipts.get(data.id);row.status='saved';row.memoryId='memory-'+row.sessionId;return {result:{...row}};
    }
    throw new Error('Unexpected '+data.action);
  }};
  const page=instantiate(await pageDefinition('interview'));page.setData({captureEntry:true});
  await callPage(page,'stageCapture',[]);const session=page.data.captureSessionId;
  callPage(page,'onInput',{detail:{value:'第一条原话'}});await callPage(page,'send');
  const id=(page.data.captureDraft as any).id;
  assert.equal((page.data.captureReceipts as any[])[0].localStatus,'failed');
  await callPage(page,'send');
  assert.equal((page.data.captureReceipts as any[]).length,1);
  assert.equal((page.data.captureReceipts as any[])[0].id,id);
  callPage(page,'onInput',{detail:{value:'第二条原话'}});await callPage(page,'send');
  assert.equal(page.data.captureSessionId,session);
  assert.deepEqual((page.data.captureReceipts as any[]).map(row=>row.text),['第一条原话','第二条原话']);
  assert.equal(calls.includes('captureProcess'),false);
  assert.equal((page.data.captureDraft as any).sessionId,session,'发送后仍保存下一条未发草稿');
  callPage(page,'chatAboutCapture');
  assert.equal(storage.navigations[storage.navigations.length-1],'/pages/interview/interview?sourceId='+encodeURIComponent('memory-'+session));
  callPage(page,'onInput',{detail:{value:'离开前没发完的第三句'}});
  const {pendingCaptureDrafts}=await import('../miniprogram/services/memoryCapture');
  assert.equal((await pendingCaptureDrafts())[0].composerText,'离开前没发完的第三句');
});

test('旧云端没有会话协议时保留本地草稿，不提交成另一段记忆',async context=>{
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const mock=wx as any,calls:string[]=[];
  mock.cloud={callFunction:async({data}:any)=>{if(data?.action){calls.push(data.action);return {result:{}};}return {result:{openid:'capture-test-owner'}};}};
  const page=instantiate(await pageDefinition('interview'));page.setData({captureEntry:true});
  await callPage(page,'stageCapture',[]);callPage(page,'onInput',{detail:{value:'不能落入旧接口'}});
  await callPage(page,'send');
  assert.match(String(page.data.captureError),/尚未更新/);assert.equal(calls.includes('captureReceive'),false);
  assert.equal((page.data.captureDraft as any).submitted,undefined);
});


test('article Logo never calls AI on open, reopen, selection or edited text', async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  let calls = 0;
  (wx as any).cloud = {callFunction: async () => { calls++; throw new Error('opening must be free'); }};
  const page = instantiate(await pageDefinition('book'));
  page.data.storyId='starter-fixture'; page.activeChapterId='chapter'; page.data.view='chapter';
  page.data.article={title:'Boat',content:[{blockId:'b',text:'Fictional blue paper boat'}],layout:{pages:[{modules:[{id:'t',kind:'text',bind:{blockId:'b'}}]}]}};
  await callPage(page,'openXiaoyi');
  callPage(page,'onXiaoyiAnswerInput',{detail:{value:'unsent thought'}});
  callPage(page,'closeXiaoyi');
  await callPage(page,'openXiaoyi');
  await callPage(page,'onArticleModuleSelected',{detail:{id:'t'}});
  (page.data.article as any).content[0].text='Fictional red paper boat';
  await callPage(page,'openXiaoyi');
  assert.equal(calls,0);
  assert.equal(page.data.xiaoyiWelcome,'','开场不写死一行欢迎语');
  const opening=page.data.xiaoyiMessages as any[];
  assert.equal(opening.length,1,'反复打开也只留一条开场气泡，一句话说完');
  assert.equal(opening[0].label,'小忆');
  assert.equal(opening.some((item:any)=>item.label==='每日一问'),false,'不挂与文本无关的标题');
  assert.equal(opening.some((item:any)=>/Fictional red paper boat|这段文字已带进来了/.test(item.text)),false,'打开面板不再复述选中原文');
  assert.equal(opening.some((item:any)=>/小忆在这儿听着|小忆陪你慢慢说|小忆听着|能写下来就不容易/.test(item.text)),false,'不说空泛共情套话');
  assert.match(opening[0].text,/写到这里，/, '认不出中文意象时也贴着刚写下的这段');
  assert.equal((String(opening[0].text).match(/[？?]/g)||[]).length,1,'只问一句');
  assert.ok(opening[0].text.length>0,'接着触发每日一问');
  assert.equal(opening.some((item:any)=>/每日一问 · /.test(item.text)),false,'不把标签写成字冒充对话');
  assert.equal(page.data.xiaoyiAnswer,'unsent thought');
  assert.equal(callPage(page,'xiaoyiContextText'),'Fictional red paper boat');
});

test('book management deletes the chosen shelf row and cancel keeps all books and memories', async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const page = instantiate(await pageDefinition('stories')); await callPage(page, 'refresh');
  const event = {currentTarget:{dataset:{key:'story:外公接我放学'}}};
  callPage(page, 'toggleBookManagement'); assert.equal(page.data.managingBooks, true);
  let confirmation: any;
  (wx as any).showModal = (options: any) => { confirmation = options; };
  const canceled = callPage(page, 'deleteSelectedStory', event);
  assert.match(confirmation.title, /外公接我放学/);
  assert.equal(page.data.deletingStoryKey, 'story:外公接我放学');
  await callPage(page, 'deleteSelectedStory', event);
  confirmation.success({confirm:false}); await canceled;
  assert.equal(page.data.deletingStoryKey, '');
  assert.equal(storage.roomState().deletedStories?.length || 0, 0);
  const deleted = callPage(page, 'deleteSelectedStory', event);
  await confirmation.success({confirm:true}); await deleted;
  assert.ok(storage.roomState().deletedStories?.some(item => item.key === event.currentTarget.dataset.key));
  assert.ok(storage.roomState().contributions.some(item => item.id === 'demo-personal-rain' && !item.deletedAt));
  assert.equal(page.data.deletingStoryKey, '');
});

test('visible memory deletion closes the removed document and blocks deletion during a write', async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const page = instantiate(await pageDefinition('archive')); await callPage(page, 'refresh');
  const memory = storage.roomState().contributions.find(item => item.id === 'demo-personal-rain')!;
  callPage(page, 'showEditor', memory);
  let modals = 0;
  (wx as any).showModal = () => { modals++; };
  page.setData({savingEdit:true});
  callPage(page, 'deleteMemory', {currentTarget:{dataset:{id:memory.id,title:memory.text}}});
  assert.equal(modals, 0);
  page.setData({savingEdit:false});
  await callPage(page, 'confirmDeleteMemory', memory.id);
  assert.equal(page.data.editingId, '');
  assert.ok(storage.roomState().contributions.find(item => item.id === memory.id)?.deletedAt);
});


test('writing search cancellation preserves input and search results never become autobiographical answers',async context=>{
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const page=instantiate(await pageDefinition('interview'));page.setData({stage:'chat',inputText:'请帮我搜一下满城'});
  const mock=wx as any;let confirm=false,calls=0;
  mock.showModal=(options:any)=>options.success({confirm,content:'河北满城街道'});
  mock.cloud={callFunction:async()=>{calls++;return {result:{text:'公开参考[1]',query:'河北满城街道',searchedAt:'today',sources:[{index:1,title:'档案',url:'https://example.org'}]}};}};
  await callPage(page,'send');assert.equal(page.data.inputText,'请帮我搜一下满城');assert.equal(calls,0);assert.equal(page.data.asking,false);
  const {clearAiConsent}=await import('../miniprogram/services/aiConsent');clearAiConsent();context.after(clearAiConsent);
  confirm=true;await callPage(page,'send');
  assert.deepEqual(page.data.answers,[]);assert.equal(page.data.inputText,'');
  assert.equal((page.data.messages as any[])[(page.data.messages as any[]).length - 1].kind,'research');
  assert.match(page.researchText as string,/不是用户亲历/);
});
test('a delayed research result after leaving the interview does not mutate the closed page',async context=>{
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const page=instantiate(await pageDefinition('interview'));page.setData({stage:'chat',inputText:'请搜一下满城'});
  const {clearAiConsent}=await import('../miniprogram/services/aiConsent');clearAiConsent();context.after(clearAiConsent);
  let resolve:any;const pending=new Promise(r=>resolve=r);
  (wx as any).showModal=(options:any)=>options.success({confirm:true,content:'满城公开资料'});
  (wx as any).cloud={callFunction:()=>pending};
  const request=callPage(page,'send');await new Promise(r=>setTimeout(r,0));
  page.interviewUnloaded=true;resolve({result:{text:'资料',query:'满城',sources:[{index:1,title:'资料',url:'https://example.org'}]}});
  await request;assert.deepEqual(page.data.messages,[]);assert.equal(page.data.inputText,'请搜一下满城');
});


test('详情成文先使用全部五张照片的OCR，不再请求短图像概述，失败不显示预览',async context=>{
  const state=createInitialRoomState();const memory=state.contributions.find(item=>item.id==='demo-personal-rain')!;
  memory.photoIds=[1,2,3,4,5].map(n=>'photo-page-'+n);
  const storage=installWxMock(state);context.after(storage.restore);
  const oldApp=(globalThis as any).getApp;(globalThis as any).getApp=()=>({globalData:{cloudReady:true,aiReady:true}});context.after(()=>(globalThis as any).getApp=oldApp);
  const page=instantiate(await pageDefinition('archive'));await callPage(page,'refresh');callPage(page,'showEditor',memory);
  const {clearAiConsent}=await import('../miniprogram/services/aiConsent');clearAiConsent();context.after(clearAiConsent);
  const requests:any[]=[];let applied=true;
  (wx as any).cloud={callFunction:async(request:any)=>{
    requests.push(request);
    if(request.name==='getOpenId')return {result:{openid:'fixture-user'}};
    if(request.name==='recordAiConsent')return {result:{}};
    if(request.name==='organizeMemory' && request.data.action==='capturePrepareMemory')return {result:{id:'capture-material-12345678',status:'saved',familyId:request.data.expectedFamilyId,text:'',memoryId:memory.id,audio:[],photoIds:memory.photoIds,evidence:memory.photoIds!.map((id,i)=>({sourceId:id,kind:'image-reading',text:`【可见文字】第${i+1}页的正文。\n【画面内容】书上有黑色字。`}))}};
    if(request.name==='organizeMemory')return {result:{title:'往事',body:'我读到书中记载的往事。',generationMode:'cloud-ai',materialReadingApplied:applied}};
    throw new Error('unexpected '+request.name);
  }};
  await callPage(page,'createDocumentPreview');
  assert.equal(page.data.previewOpen,true);
  assert.match(page.data.materialReadText as string,/第5页的正文/);
  assert.doesNotMatch(page.data.materialReadText as string,/黑色字/);
  const compose=requests.find(request=>request.name==='organizeMemory' && !request.data.action);
  assert.equal(compose.data.materialSourceId,memory.id);assert.equal(compose.data.photoReference,undefined);
  callPage(page,'closeDocumentPreview');applied=false;
  await callPage(page,'createDocumentPreview');assert.equal(page.data.previewOpen,false);
  assert.match(page.data.previewNotice as string,/尚未完成/);
});

test('reopened interview restores all turns and draft, and retains source context when opened from output',async context=>{
  const state=createInitialRoomState(),storage=installWxMock(state);context.after(storage.restore);
  const {WritingSession}=await import('../miniprogram/services/writingSession');
  const oldOpen=WritingSession.open,oldApp=(globalThis as any).getApp;
  context.after(()=>{WritingSession.open=oldOpen;(globalThis as any).getApp=oldApp;});
  (globalThis as any).getApp=()=>({globalData:{cloudReady:true}});
  const root=state.contributions.find(m=>m.id==='demo-personal-rain')!;
  const output={...root,id:'session-output',text:'整理的正文',title:'整理稿'};state.contributions.push(output);
  const messages=[{id:'msg-3',kind:'opening',text:'为什么留下？',label:''},{id:'msg-4',kind:'answer',text:'值得传承',label:''},{id:'msg-5',kind:'followup',text:'想让谁读到？',label:'小忆'},{id:'msg-6',kind:'request',text:'写给孩子看的读后感',label:'本次写法'}];
  let saved:any;
  WritingSession.open=async()=>({session:{rootMemoryId:root.id,canWrite:true,save:async(value:any)=>{saved=value;}} as any,snapshot:{messages,answers:['值得传承'],askedDimensions:['feeling'],inputText:'未发送',draftTitle:'整理稿',draftText:'整理的正文',draftSummary:'摘要',draftOrganizationMode:'cloud-ai',outputMemoryId:output.id,saved:true} as any});
  (wx as any).cloud={callFunction:async({name}:any)=>({result:name==='getOpenId'?{openid:'restore-session'}:{...state,roomStateVersion:1,stories:[],manuscriptRevisions:[],deletedStories:[],personalDrafts:{},personalDraftSourceFingerprints:{}}})};
  const page=instantiate(await pageDefinition('interview'));await callPage(page,'onLoad',{sourceId:output.id});
  assert.deepEqual(page.data.messages,messages.slice(0,-1));assert.equal(saved.writingInstruction,"写给孩子看的读后感");assert.deepEqual(saved.messages,messages.slice(0,-1));assert.equal(page.sourceText,root.text);assert.equal(page.messageSeq,6);assert.equal(page.data.writingInstruction,"写给孩子看的读后感");
  assert.equal(page.data.draftText,'整理的正文');assert.equal(page.data.stage,'chat');assert.equal(page.data.inputText,'未发送');
  await callPage(page,'persistSession');assert.equal(saved.outputMemoryId,output.id);
  page.publishStory=async()=>{await callPage(page,'persistSession');}; // This test isolates restored-session navigation.
  await callPage(page,'organizeDraftIntoBook');
  assert.equal(last(storage.navigations),'/pages/book/book?articleSession='+root.id);
  WritingSession.open=async()=>({session:{rootMemoryId:root.id,canWrite:true,save:async(value:any)=>{saved=value;}} as any,snapshot:{messages,answers:['值得传承'],askedDimensions:['feeling'],inputText:'',draftTitle:'整理稿',draftText:'手动核正后的正文',draftAiText:'AI原来的正文',draftAiTitle:'原稿',draftSummary:'摘要',draftOrganizationMode:'cloud-ai',outputMemoryId:output.id,saved:false} as any});
  const edited=instantiate(await pageDefinition('interview'));await callPage(edited,'onLoad',{sourceId:root.id});
  assert.match(String(edited.data.draftAiLabel),/已由你修改/);
  await callPage(edited,'persistSession');assert.equal(saved.draftAiText,'AI原来的正文');assert.equal(saved.draftText,'手动核正后的正文');
});
test('material reader opens independently of last-message scroll position and closes without resetting chat',async context=>{
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const page=instantiate(await pageDefinition('interview'));page.setData({sourceTranscript:'第267页\n第268页',scrollIntoView:'msg-20',messages:[{id:'msg-20',text:'原来的聊天'}]});
  callPage(page,'toggleSourceTranscript');assert.equal(page.data.sourceTranscriptOpen,true);assert.equal(page.data.scrollIntoView,'msg-20');
  callPage(page,'toggleSourceTranscript');assert.equal(page.data.sourceTranscriptOpen,false);assert.equal((page.data.messages as any[])[0].text,'原来的聊天');
});
test('leaving a persisted interview flushes full session instead of creating a duplicate memory',async context=>{
  const state=createInitialRoomState(),storage=installWxMock(state);context.after(storage.restore);
  const page=instantiate(await pageDefinition('interview'));let snapshot:any;
  page.writingSession={save:async(value:any)=>{snapshot=value;}};
  page.setData({answers:['未整理的原话'],inputText:'打了一半',messages:[{id:'msg-1',kind:'answer',text:'未整理的原话',label:''}]});
  callPage(page,'onUnload');await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(snapshot.inputText,'打了一半');assert.equal(snapshot.messages.length,1);assert.equal(storage.roomState().contributions.length,state.contributions.length);
});


test('failed article composition keeps previous draft and does not duplicate an unsent supplement on retry',async context=>{
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const page=instantiate(await pageDefinition('interview'));
  page.setData({stage:'chat',answers:['原来的话'],inputText:'新补充',draftText:'已经保存的文章',saved:true,writingInstruction:'写一篇随笔'});
  const spoken=createContribution({authorMemberId:'me',authorName:'我',relation:'本人',visibility:'private',text:'原来的话 新补充'});
  page.persistSpokenAnswers=async()=>spoken;page.ensureSession=async()=>{};
  await callPage(page,'composeArticle');
  assert.equal(page.data.draftText,'已经保存的文章');assert.equal(page.data.saved,true);assert.equal(page.data.inputText,'');
  assert.deepEqual(page.data.answers,['原来的话','新补充']);
  await callPage(page,'composeArticle');assert.deepEqual(page.data.answers,['原来的话','新补充']);
});


test('article action directly reads known intent, and only the clarification reply resumes composition',async context=>{
 const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
 const page=instantiate(await pageDefinition('interview'));let calls=0;
 page.composeArticle=async()=>{calls++;};
 await callPage(page,'finish');assert.equal(calls,1);assert.equal(page.data.compositionOpen,undefined);
 page.setData({messages:[{id:'msg-1',kind:'followup',text:'想突出哪一面？',label:'写作方向'}],inputText:'突出传承'});
 await callPage(page,'send');assert.equal(calls,2);assert.equal(page.data.inputText,'突出传承');
});


test('reorganizing an existing source preserves all original memory data on model failure',async context=>{
 const state=createInitialRoomState(),storage=installWxMock(state);context.after(storage.restore);
 const page=instantiate(await pageDefinition('interview'));await callPage(page,'onLoad');
 const original=state.contributions.find(item=>item.id==='demo-personal-rain')!;
 page.pendingContribution=original;page.persistedContributionId=original.id;
 page.setData({stage:'chat',answers:['我的新感受'],draftText:original.text,draftTitle:original.title || '',saved:true});
 await callPage(page,'finish');
 const saved=storage.roomState().contributions.find(item=>item.id===original.id)!;
 assert.equal(saved.text,original.text);assert.equal(page.data.draftText,original.text);assert.equal(page.data.saved,true);
 assert.deepEqual(saved,original);
});


test('saving publishes native editor values to the saved-view bindings before async work',async context=>{
 const state=createInitialRoomState(),storage=installWxMock(state);context.after(storage.restore);
 const page=instantiate(await pageDefinition('interview'));await callPage(page,'onLoad');
 const original=state.contributions.find(item=>item.id==='demo-personal-rain')!;
 page.pendingContribution=original;page.persistedContributionId=original.id;page.setData({draftText:'旧稿',draftTitle:'旧题',saved:false});
 callPage(page,'onDraftInput',{detail:{value:'手动改好的新稿'}});callPage(page,'onTitleInput',{detail:{value:'新题'}});
 const updates:any[]=[];const apply=page.setData;page.setData=update=>{updates.push(update);apply(update);};
 await callPage(page,'save',{stayOnPage:true});
 const frame=updates.find(update=>update.saving===true);assert.equal(frame.draftText,'手动改好的新稿');assert.equal(frame.draftTitle,'新题');
 assert.equal(storage.roomState().contributions.find(item=>item.id===original.id)!.text,'手动改好的新稿');
});


test('interview writing guide is automatic and has no writing-form controls or synthetic instruction sender',async()=>{
 const page=instantiate(await pageDefinition('interview'));
 assert.equal(page.chooseArticleDirection,undefined);assert.equal(page.confirmComposition,undefined);
 const template=readFileSync('miniprogram/pages/interview/interview.wxml','utf8');
 assert.doesNotMatch(template,/调整写法|compositionOpen|按这个写法整理|选择文章写法/);
 const snapshot=callPage(page,'sessionSnapshot') as any;
 assert.equal(snapshot.writingInstruction,undefined);assert.deepEqual(snapshot.messages,[]);
});


test('article completion asks where the draft goes, creates no book before the choice, and blocks on sync failure',async context=>{
 const state=createInitialRoomState(),storage=installWxMock(state);context.after(storage.restore);
 const page=instantiate(await pageDefinition('interview'));let snapshot:any;let canWrite=true;
 page.writingSession={rootMemoryId:'demo-personal-rain',get canWrite(){return canWrite;},save:async(value:any)=>{snapshot=value;}};
 page.setData({stage:'save',draftTitle:'读后感',draftText:'我改好的文章。',answers:['材料原话'],messages:[{id:'msg-1',kind:'answer',text:'写成读后感',label:''}]});
 page.save=async()=>{throw new Error('must not save a memory');};
 let destinations:string[]=[];let choice='先不放，稍后再说';
 (wx as any).showActionSheet=({itemList,success}:any)=>{
   destinations=itemList;
   success({tapIndex:itemList.findIndex((item:string)=>item.includes(choice))});
 };
 // 完成先问去向，不先斩后奏自动新建一本书。
 await callPage(page,'finishArticle');
 assert.ok(destinations.some(item=>item.includes('放进已有的一本书')));
 assert.ok(destinations.some(item=>item.includes('单独生成一本新书')));
 assert.equal(storage.roomState().stories?.length ?? 0,0);
 assert.equal(page.data.stage,'save');
 assert.equal(storage.navigations.length,0);
 // 选「单独生成一本新书」才落书，且保存的是改过的草稿，不新增记忆。
 choice='单独生成一本新书';await callPage(page,'finishArticle');
 assert.equal(snapshot.draftText,'我改好的文章。');assert.equal(snapshot.messages.length,1);
 assert.equal(page.data.stage,'chat');assert.equal(JSON.stringify(storage.roomState().contributions),JSON.stringify(state.contributions));
 const published=storage.roomState().stories!.find(story=>story.id===page.outputStoryId)!;
 assert.ok(published.currentRevisionId,'explicit new-book choice creates a shelf story with a complete manuscript');
 const bookCount=storage.roomState().stories!.length;
 // 选「放进已有的一本书」只打开书籍页的预览面板，不再新建第二本书。
 choice='放进已有的一本书';page.setData({stage:'save'});
 await callPage(page,'finishArticle');
 assert.equal(storage.roomState().stories!.length,bookCount);
 assert.equal(last(storage.navigations),'/pages/book/book?articleSession=demo-personal-rain');
 canWrite=false;await callPage(page,'organizeDraftIntoBook');
 assert.equal(storage.navigations.length,1);assert.equal(page.data.stage,'save');assert.match(String(page.data.saveError),/同步/);
 canWrite=true;await callPage(page,'organizeDraftIntoBook');assert.equal(last(storage.navigations),'/pages/book/book?articleSession=demo-personal-rain');
 assert.equal(JSON.stringify(storage.roomState().contributions),JSON.stringify(state.contributions));
 // 从某本书某一章聊出来的：默认提供「放回这一章」并带原书原章参数。
 page.sourceStoryId='story-origin';page.sourceChapterId='chapter-origin';page.sourceChapterTitle='第一章';
 destinations=[];choice='放回';await callPage(page,'finishArticle');
 assert.ok(destinations[0].includes('放回《原来的书》· 第一章，作为补充'));
 const back=last(storage.navigations) as string;
 assert.match(back,/articleSession=demo-personal-rain/);assert.match(back,/storyId=story-origin/);
 assert.match(back,/chapterId=chapter-origin/);assert.match(back,/chapterTitle=/);
 assert.equal(storage.roomState().stories!.length,bookCount,'returning to the source chapter never creates a new book');
});

test('an existing material session uses its source without creating or overwriting a memory',async context=>{
 const state=createInitialRoomState(),storage=installWxMock(state);context.after(storage.restore);
 const page=instantiate(await pageDefinition('interview'));page.writingSession={rootMemoryId:'demo-personal-rain'};
 const source=await callPage(page,'persistSpokenAnswers',['新的对话回答']);
 assert.equal((source as any).id,'demo-personal-rain');assert.deepEqual(storage.roomState().contributions,state.contributions);
});

for(const insert of [false,true])test(`article handoff ${insert?'inserts into existing text':'creates a chapter'} using the completed draft, retains sources and survives reopen`,async context=>{
 const state=createInitialRoomState();
 if(insert)state.personalDrafts={owner:{title:'原书',paragraphs:['原段落'],sourceCount:0,generatedAt:'',generationMode:'local-demo',chapters:[{id:'chapter-kept',title:'原章',memoryIds:[],content:[{text:'原段落。'},{photoId:'photo-kept'}]}]}};
 const baseline=structuredClone(state.contributions),storage=installWxMock(state);context.after(storage.restore);
 const {WritingSession}=await import('../miniprogram/services/writingSession');const old=WritingSession.open;context.after(()=>{WritingSession.open=old;});
 WritingSession.open=async()=>({session:{rootMemoryId:'demo-personal-rain',canWrite:true,flush:async()=>{}} as any,snapshot:{draftTitle:'完成的读后感',draftText:'准确保留的文章。',draftOrganizationMode:'cloud-ai'} as any});
 const page=instantiate(await pageDefinition('book'));
 page.setData({articleSessionId:'demo-personal-rain'});page.requestedMemoryIds=['demo-personal-rain'];await callPage(page,'refresh');
 callPage(page,'onOrganizeTarget',{detail:{value:insert?'chapter-kept':'new'}});
 await callPage(page,'runOrganize');assert.equal(page.data.panel,'organize-preview',String(page.data.saveNotice));
 assert.match(String(page.data.previewText),/准确保留的文章/);assert.doesNotMatch(String(page.data.previewText),/雨伞/);
 await callPage(page,'confirmOrganize');assert.equal(page.data.articleSessionId,'',String(page.data.saveNotice));await callPage(page,'confirmOrganize');
 assert.deepEqual(storage.roomState().contributions,baseline);
 const reopened=instantiate(await pageDefinition('book'));await callPage(reopened,'refresh');
 const chapters=(reopened.data.draft as any).chapters;assert.equal(chapters.length,1);
 assert.match(JSON.stringify(chapters[0].content),/准确保留的文章/);assert.deepEqual(chapters[0].memoryIds,['demo-personal-rain']);
 if(insert){assert.match(JSON.stringify(chapters[0].content),/原段落/);assert.match(JSON.stringify(chapters[0].content),/photo-kept/);}
 assert.equal(page.data.articleSessionId,'');
});

test('article handoff refuses unavailable or conflicting drafts instead of falling back to source text',async context=>{
 const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
 const {WritingSession}=await import('../miniprogram/services/writingSession');const old=WritingSession.open;context.after(()=>{WritingSession.open=old;});
 WritingSession.open=async()=>({session:{rootMemoryId:'demo-personal-rain',canWrite:false,flush:async()=>{}} as any,snapshot:{draftText:'未同步文章'} as any});
 const page=instantiate(await pageDefinition('book'));page.setData({articleSessionId:'demo-personal-rain'});page.requestedMemoryIds=['demo-personal-rain'];await callPage(page,'refresh');
 await callPage(page,'runOrganize');assert.equal(page.data.panel,'organize');assert.match(String(page.data.saveNotice),/尚未同步/);
 assert.equal(page.organizeCandidate,undefined);assert.equal(storage.roomState().manuscriptRevisions,undefined);
});


test('cancelling article placement clears the handoff so later memory organization is independent',async context=>{
 const state=createInitialRoomState(),storage=installWxMock(state);context.after(storage.restore);
 const page=instantiate(await pageDefinition('book'));page.setData({panel:'organize',articleSessionId:'demo-personal-rain'});
 callPage(page,'closePanel');assert.equal(page.data.articleSessionId,'');assert.equal(page.data.panel,'');
 assert.deepEqual(storage.roomState().contributions,state.contributions);
});

test('removing a source from one article preserves other articles, source memory and body text',async context=>{
 const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
 const page=instantiate(await pageDefinition('book'));
 page.activeChapterId='chapter-two';page.chapters=[
  {id:'chapter-one',title:'第一篇',memoryIds:['m1'],content:[{text:'第一篇正文'}]},
  {id:'chapter-two',title:'第二篇',memoryIds:['m1','m2'],content:[{text:'第二篇正文'}]},
 ];
 const before=structuredClone(page.chapters) as any[];let saved:any;
 page.saveChapters=async(chapters:any)=>{saved=chapters;return true;};
 await callPage(page,'removeFromChapter',{currentTarget:{dataset:{id:'m1'}}});
 assert.deepEqual(saved[0],before[0]);assert.deepEqual(saved[1].memoryIds,['m2']);assert.deepEqual(saved[1].content,before[1].content);
 assert.deepEqual(page.chapters,before);
});
test('selected article sources survive chat reopening and are attached only when the draft is accepted',async context=>{
 const state=createInitialRoomState(),storage=installWxMock(state);context.after(storage.restore);
 const {articleChapter}=await import('../miniprogram/services/articleModules');
 const page=instantiate(await pageDefinition('book'));page.data.storyId='story-reuse';page.activeChapterId='chapter-two';
 page.data.article=articleChapter({id:'chapter-two',title:'第二篇',memoryIds:['earlier'],content:[{text:'已有正文'}]});
 page.organizeXiaoyiAnswer=async()=>{page.articleDraftSourceIds=[...(page.articleChatSourceIds as string[])];page.setData({xiaoyiDraftText:'合写的一段。'});};
 page.data.articleMemoryRows=[{id:'demo-personal-rain',checked:true}];
 await callPage(page,'composeArticleMemories');
 assert.deepEqual((page.data.article as any).memoryIds,['earlier']);
 callPage(page,'releaseArticleChat');callPage(page,'restoreArticleChat');
 assert.deepEqual(page.articleChatSourceIds,['demo-personal-rain']);
 let pending:any;page.onArticleChange=({detail}:any)=>{pending=detail.chapter;};page.flushArticle=async()=>true;
 await callPage(page,'xiaoyiLand','合写的一段。','organized');
 assert.deepEqual(pending.memoryIds,['earlier','demo-personal-rain']);assert.match(JSON.stringify(pending.content),/已有正文/);
 assert.deepEqual(storage.roomState().contributions,state.contributions);
 callPage(page,'releaseArticleChat');page.activeChapterId='chapter-three';callPage(page,'restoreArticleChat');
 assert.deepEqual(page.articleChatSourceIds,[],'another article does not inherit the selection');
});

test('reusing a completed memory session writes a second independent article and preserves the first on reopen',async context=>{
 const state=createInitialRoomState(),storage=installWxMock(state);context.after(storage.restore);
 const baseline=structuredClone(state.contributions);
 const {WritingSession}=await import('../miniprogram/services/writingSession');const old=WritingSession.open;context.after(()=>{WritingSession.open=old;});
 let body='第一篇完成文章。';
 WritingSession.open=async()=>({session:{rootMemoryId:'demo-personal-rain',canWrite:true,flush:async()=>{}} as any,
  snapshot:{draftTitle:body,draftText:body,draftOrganizationMode:'cloud-ai'} as any});
 for(let i=0;i<2;i++){
  const page=instantiate(await pageDefinition('book'));page.setData({articleSessionId:'demo-personal-rain'});page.requestedMemoryIds=['demo-personal-rain'];
  await callPage(page,'refresh');callPage(page,'onOrganizeTarget',{detail:{value:'new'}});
  await callPage(page,'runOrganize');assert.equal(page.data.panel,'organize-preview',String(page.data.saveNotice));
  await callPage(page,'confirmOrganize');assert.equal(page.data.articleSessionId,'',String(page.data.saveNotice));
  body='同一材料的另一篇文章。';
 }
 const reopened=instantiate(await pageDefinition('book'));await callPage(reopened,'refresh');
 const chapters=(reopened.data.draft as any).chapters;
 assert.equal(chapters.length,2);assert.deepEqual(chapters.map((c:any)=>c.memoryIds),[['demo-personal-rain'],['demo-personal-rain']]);
 assert.equal(chapters[0].content[0].text,'第一篇完成文章。\n');assert.equal(chapters[1].content[0].text,'同一材料的另一篇文章。\n');
 assert.deepEqual(storage.roomState().contributions,baseline);
});

test('failed composition keeps the earlier draft sources instead of linking newly selected material',async context=>{
 const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
 const page=instantiate(await pageDefinition('book'));page.data.article={content:[{text:'已有文章'}]};
 page.data.xiaoyiDraftText='此前的成稿';page.articleDraftSourceIds=['memory-earlier'];page.articleChatSourceIds=['memory-earlier','memory-new'];
 page.articleChatMaterial=()=>{throw new Error('材料暂不可用');};
 await callPage(page,'organizeXiaoyiAnswer');
 assert.deepEqual(page.articleDraftSourceIds,['memory-earlier']);assert.equal(page.data.xiaoyiDraftText,'此前的成稿');
 assert.match(String(page.data.xiaoyiStatus),/材料暂不可用/);
});

test('enter chapter memory opens its own source, preserves unsaved text and supports multiple sources', async context => {
  const storage = installWxMock(createInitialRoomState()); context.after(storage.restore);
  const page = instantiate(await pageDefinition('book')) as any;
  page.activeChapterId='first';page.data.storyId='story-test';page.data.article={id:'first',content:[]};
  page.data.chapterMemories=[{id:'source/a',title:'材料甲'}];
  page.saveArticleChat=()=>{};
  await page.enterChapterMemory();
  assert.equal(storage.navigations[storage.navigations.length - 1],'/pages/archive/archive?id=source%2Fa');
  page.articlePending={id:'first'};page.flushArticle=async()=>false;
  await page.enterChapterMemory();
  assert.equal(storage.navigations.length,1,'failed save retains the editor');
  page.articlePending=null;page.data.chapterMemories.push({id:'source-b',title:'材料乙'});
  let panel='';page.selectTool=async(event:any)=>{panel=event.currentTarget.dataset.action;};
  await page.enterChapterMemory();assert.equal(panel,'memories');
  await page.enterChapterMemory({currentTarget:{dataset:{id:'source-b'}}});
  assert.equal(storage.navigations[storage.navigations.length - 1],'/pages/archive/archive?id=source-b');
  await page.enterChapterMemory({currentTarget:{dataset:{id:'unrelated'}}});
  assert.equal(storage.navigations.length,2);
  page.data.protectedCopy=true;
  await page.enterChapterMemory({currentTarget:{dataset:{id:'source-b'}}});
  assert.equal(storage.navigations.length,2,'received copies do not expose private source navigation');
});

test('renamed book displays consistently on shelf and home while keeping original story identity', async context => {
  const state=createInitialRoomState();
  state.storyMigration={version:1,status:'active',pending:[]};
  state.stories=[{id:'story-renamed',familyId:'family-demo',title:'创建时的故事名',bookTitle:'手机修改后的书名',writingMode:'creative',version:2,
    memoryIds:[],protagonistMemberIds:[],createdAt:'2026-11-04',updatedAt:'2026-11-04'}];
  const storage=installWxMock(state);context.after(storage.restore);
  const home=instantiate(await pageDefinition('index'));
  await callPage(home,'refresh',state);
  const option=(home.data.storyOptions as any[]).find(row=>row.key==='story-renamed');
  assert.equal(option.displayTitle,'手机修改后的书名');
  assert.equal(option.title,'创建时的故事名','legacy association must not be renamed by a display fix');
  await callPage(home,'chooseStory',{currentTarget:{dataset:{key:option.key,title:option.title}}});
  assert.equal(home.data.currentStoryLabel,'手机修改后的书名');
  assert.equal(home.data.storyId,'story-renamed');
  const shelf=instantiate(await pageDefinition('stories'));
  await callPage(shelf,'refresh',state);
  assert.equal((shelf.data.stories as any[])[0].bookTitle,'手机修改后的书名');
  let confirmationTitle='';
  (wx as any).showModal=({title,success}:any)=>{confirmationTitle=title;success({confirm:false,cancel:true});};
  await callPage(shelf,'deleteSelectedStory',{currentTarget:{dataset:{key:'story-renamed'}}});
  assert.equal(confirmationTitle,'删除「手机修改后的书名」？');
  assert.equal((storage.roomState().stories || [])[0].title,'创建时的故事名');
  const template=readFileSync('miniprogram/pages/stories/stories.wxml','utf8');
  assert.match(template,/class="spine-title serif">\{\{item.bookTitle \|\| item.title\}\}/);
});


test('article more menu exposes recoverable whole-book deletion and cancel preserves it', async context => {
  const state=createInitialRoomState();
  const story={id:'fixture-delete-menu',title:'旧关联名称',bookTitle:'新书名',writingMode:'objective',memoryIds:[],version:1} as any;
  state.stories=[story];
  const storage=installWxMock(state);context.after(storage.restore);
  const page=instantiate(await pageDefinition('book'));
  page.story=story;
  page.setData({storyId:story.id,savedRevisionId:'r1',draft:{title:'新书名'},view:'chapter',article:{title:'这一章'},protectedCopy:false});
  let dialog:any;
  const labels=()=>((page.data.moreActions as Array<{label:string}>|undefined)||[]).map(item=>item.label);
  (wx as any).hideKeyboard=()=>{};
  (wx as any).showModal=(options:any)=>{dialog=options;};
  callPage(page,'showMore');
  assert.equal(page.data.moreOpen,true,'⋯ 打开自定义菜单');
  assert.ok(labels().includes('删除本书'));
  const first=callPage(page,'selectTool',{currentTarget:{dataset:{action:'delete-story'}}});
  assert.equal(dialog.title,'删除「新书名」？');
  assert.match(dialog.content,/整本书（包括所有章节）/);
  assert.equal(page.data.saving,true);
  let duplicate=false;(wx as any).showModal=()=>{duplicate=true;};
  await callPage(page,'deleteCurrentStory');assert.equal(duplicate,false);
  await dialog.success({confirm:false});await first;
  assert.equal(page.data.saving,false);
  assert.equal(storage.roomState().stories?.length,1);
  assert.deepEqual(storage.relaunches,[]);
  for (const protectedCopy of [false,true]) {
    page.setData({protectedCopy,savedRevisionId:''});callPage(page,'showMore');
    assert.ok(labels().includes('删除本书'),'empty books and received copies both offer deletion');
  }
  page.story=undefined;page.setData({storyId:''});callPage(page,'showMore');
  assert.equal(labels().includes('删除本书'),false);
});

test('whole-book delete waits for article save and refuses an unsaved failure', async context => {
  const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
  const page=instantiate(await pageDefinition('book'));
  page.articlePending={title:'尚未保存'};
  let deleted=0;page.deleteCurrentStory=()=>{deleted++;};
  page.flushArticle=async()=>false;
  await callPage(page,'selectTool',{currentTarget:{dataset:{action:'delete-story'}}});
  assert.equal(deleted,0);
  page.flushArticle=async()=>{page.articlePending=null;return true;};
  await callPage(page,'selectTool',{currentTarget:{dataset:{action:'delete-story'}}});
  assert.equal(deleted,1);
});


test('deleting a received copy keeps sources and hands confirmed state to the shelf', async context => {
  const state=createInitialRoomState();
  const story={id:'story-received-delete',title:'收到的书',sourcePolicyRequired:true,writingMode:'objective',memoryIds:[],version:1} as any;
  state.stories=[story,{...story,id:'story-other-kept',title:'保留的书',sourcePolicyRequired:false}];
  state.storyMigration={status:'active',pending:[]} as any;
  const storage=installWxMock(state);context.after(storage.restore);
  const page=instantiate(await pageDefinition('book'));page.story=story;
  page.setData({storyId:story.id,savedRevisionId:'',protectedCopy:true});
  await callPage(page,'deleteCurrentStory');
  assert.ok(storage.roomState().stories?.find(s=>s.id===story.id)?.deletedAt);
  assert.equal(storage.roomState().stories?.find(s=>s.id==='story-other-kept')?.deletedAt,undefined);
  assert.deepEqual(storage.roomState().contributions,JSON.parse(JSON.stringify(state.contributions)));
  const {takeStagedRoomStateForStories}=await import('../miniprogram/services/roomRepository');
  assert.ok(takeStagedRoomStateForStories()?.stories?.find(s=>s.id===story.id)?.deletedAt);
  assert.deepEqual(storage.relaunches,['/pages/stories/stories']);
});


test("article caret clears the floating bird without scrolling text that is already visible", async () => {
  const page = instantiate(await pageDefinition("book"));
  page.unloaded = false;
  page.setData({keyboardHeight:300, view:"chapter", panel:"", article:{id:"chapter-caret"}, articleScrollTop:100});
  let dock: {top:number} | null = {top:340};
  const query = {
    select() { return this; }, fields() { return this; }, boundingClientRect() { return this; },
    exec(callback: (values: unknown[]) => void) { callback([{top:60,bottom:460,scrollTop:100},dock]); },
  };
  page.createSelectorQuery = () => query;
  callPage(page,"onArticleCaret",{detail:{chapterId:"chapter-caret",top:345,bottom:375}});
  assert.equal(page.data.articleScrollTop,151,"move the edited line above the overlay, with a readable gap");
  page.setData({articleScrollTop:100});
  callPage(page,"onArticleCaret",{detail:{chapterId:"chapter-caret",top:220,bottom:250}});
  assert.equal(page.data.articleScrollTop,100,"keep the reading position when the caret is visible");
  dock = null;
  callPage(page,"onArticleCaret",{detail:{chapterId:"chapter-caret",top:345,bottom:375}});
  assert.equal(page.data.articleScrollTop,100,"no hidden overlay clearance in the writing conversation");
});

test('switching text modules cancels the previous module pending scroll position', async () => {
  const page = instantiate(await pageDefinition('book'));
  page.unloaded = false;
  page.articlePending = null;
  page.xiaoyiContextKey = () => 'focus-test';
  page.setData({keyboardHeight:300, view:'chapter', panel:'', articleScrollTop:100,
    mediaSelectedBlock:'lower', article:{id:'focus-test',layout:{pages:[{modules:[{id:'upper-module',kind:'text',bind:{blockId:'upper'}}]}]}}});
  let complete: (values:unknown[])=>void = () => {};
  page.createSelectorQuery = () => ({select(){return this;},fields(){return this;},boundingClientRect(){return this;},exec(callback:any){complete=callback;}});
  callPage(page,'onArticleCaret',{detail:{chapterId:'focus-test',top:800,bottom:830}});
  await callPage(page,'onArticleModuleSelected',{detail:{id:'upper-module'}});
  complete([{top:60,bottom:460,scrollTop:100},{top:340}]);
  assert.equal(page.data.articleScrollTop,100,'a delayed lower-module measurement must not pull the upper module off screen');
});


test('article candidate keeps its origin across reopen and refuses adoption after scope or draft changes',async context=>{
 const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
 const page=instantiate(await pageDefinition('book'));page.data.storyId='candidate';page.activeChapterId='chapter';
 page.data.article={content:[{blockId:'b',text:'原稿'}],layout:{pages:[{modules:[{id:'m',kind:'text',bind:{blockId:'b'}}]}]}};
 callPage(page,'restoreArticleChat');page.articleDraftBasis=callPage(page,'articleConversationBasis');page.data.xiaoyiDraftText='候选';
 callPage(page,'saveArticleChat');callPage(page,'releaseArticleChat');callPage(page,'restoreArticleChat');
 assert.equal(page.articleDraftBasis,callPage(page,'articleConversationBasis'));
 let applied=0;page.xiaoyiLand=async()=>{applied++;return true;};
 page.articleChatModuleId='m';await callPage(page,'useXiaoyiDraft');assert.equal(applied,0);assert.equal(page.data.xiaoyiDraftText,'候选');
 page.articleChatModuleId='';(page.data.article as any).content[0].text='用户刚改的新稿';
 await callPage(page,'useXiaoyiDraft');assert.equal(applied,0);assert.equal(page.data.xiaoyiDraftText,'候选');assert.match(String(page.data.xiaoyiStatus),/正文或选中范围已变化/);
});
test('article sends consume input immediately and keep typing during a reply',async context=>{
 const storage=installWxMock(createInitialRoomState());context.after(storage.restore);
 const {clearAiConsent}=await import('../miniprogram/services/aiConsent');clearAiConsent();context.after(clearAiConsent);
 const old=(globalThis as any).getApp;context.after(()=>{(globalThis as any).getApp=old;});
 (globalThis as any).getApp=()=>({globalData:{aiReady:true,cloudReady:true}});
 wx.setStorageSync('aiConsentDecision',{granted:true,version:1});
 let finish:(value:any)=>void=()=>{},sent:any;
 (wx as any).cloud={callFunction:({data}:any)=>{sent=data;return new Promise(resolve=>{finish=resolve;});}};
 const page=instantiate(await pageDefinition('book'));page.data.storyId='input';page.activeChapterId='chapter';page.data.article={content:[{text:'未保存全文'}]};
 callPage(page,'restoreArticleChat');page.data.xiaoyiAnswer='第一条';const pending=callPage(page,'askXiaoyiQuestion');
 assert.equal(page.data.xiaoyiAnswer,'');
 while(!sent)await new Promise(resolve=>setImmediate(resolve));
 callPage(page,'onXiaoyiAnswerInput',{detail:{value:'新输入'}});
 assert.equal(sent.input.sourceText,'未保存全文');assert.equal(sent.input.replyIntent,undefined);
 finish({result:{turnId:sent.turnId,status:'ready',reply:'直接给出表达提议'}});await pending;
 assert.equal(page.data.xiaoyiAnswer,'新输入');assert.equal(page.data.xiaoyiLoading,false);
 assert.deepEqual((page.xiaoyiConversation as any[]).map(t=>t.text),['第一条','直接给出表达提议']);
});

test("the book cover opens a film without consuming chapter swipes and playback advances the shot card", async () => {
  installWxMock(createInitialRoomState());
  const ranges = [{ shotNo: 1, startMs: 0, endMs: 1500 }, { shotNo: 2, startMs: 1500, endMs: 3000 }];
  let film: { url: string; shotRanges: typeof ranges } | null = { url: "https://example.test/film.mp4", shotRanges: ranges };
  const wxMock = (globalThis as any).wx;
  wxMock.cloud = { callFunction: async ({ data }: any) => {
    assert.equal(data.action, "mailboxBookFilm");
    assert.equal(data.storyId, "story-demo");
    return { result: { film } };
  } };
  const page = instantiate(await pageDefinition("book"));
  page.data.storyId = "story-demo";
  callPage(page, "startChapterSwipe", { touches: [{ clientX: 240, clientY: 40 }], currentTarget: { dataset: { id: "chapter-one" } } });
  callPage(page, "moveChapterSwipe", { touches: [{ clientX: 130, clientY: 42 }] });
  callPage(page, "endChapterSwipe");
  assert.equal(page.data.swipeOpenChapterId, "chapter-one");
  assert.equal(page.data.bookFilmOpen, false);
  callPage(page, "startBookFilmSwipe", { touches: [{ clientX: 240, clientY: 40 }] });
  callPage(page, "endBookFilmSwipe", { changedTouches: [{ clientX: 130, clientY: 42 }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.bookFilmOpen, true);
  assert.equal((page.data.bookFilmShot as { shotNo: number }).shotNo, 1);
  callPage(page, "onBookFilmTime", { detail: { currentTime: 1.5 } });
  assert.equal((page.data.bookFilmShot as { shotNo: number }).shotNo, 2);
  callPage(page, "closeBookFilm");
  film = null;
  await callPage(page, "openBookFilm");
  assert.equal(page.data.bookFilm, null);
  assert.equal(page.data.bookFilmError, "");
});

test("an editable film updates one shot, shows progress, then plays the new version", async () => {
  installWxMock(createInitialRoomState());
  const calls: Array<Record<string, unknown>> = [];
  let started: Record<string, unknown> | undefined;
  let latestAt = 200;
  const plan = { status: "ready", actions: [{ kind: "audio", shotIds: ["stable-2"] }],
    changedShotIds: ["stable-2"], reusedShotIds: ["stable-1"],
    generatedMedia: [], renderRequired: true, requiresQuote: false };
  const stateFor = (at: number) => ({
    film: { url: "https://example.test/film.mp4", exportedAt: at, shotRanges: [
      { shotNo: 1, shotId: "stable-1", startMs: 0, endMs: 1000 },
      { shotNo: 2, shotId: "stable-2", startMs: 1000, endMs: 2000 },
    ] },
    versions: [at, ...([300, 200, 100].filter(item => item < at))]
      .map(createdAt => ({ createdAt, durationSec: 2, shotCount: 2, editable: true })),
    draft: { storyId: 1, filmCreatedAt: at, storyRevision: at === 300 ? 5 : 4, shots: [
      { shotId: "stable-1", shotNo: 1, title: "一", scriptText: "说明一", videoPrompt: "运镜一",
        promptDraft: "画面一", dialogue: "台词一", sound: "声音一", startMs: 0, endMs: 1000 },
      { shotId: "stable-2", shotNo: 2, title: "二", scriptText: "说明二", videoPrompt: "运镜二",
        promptDraft: "画面二", dialogue: "台词二", sound: "声音二", startMs: 1000, endMs: 2000 },
    ] },
    capabilities: { canPlay: true, canEdit: true, canGenerate: true, canShare: true },
  });
  const job = (status: string, extra: Record<string, unknown> = {}) => ({
    id: "12345678-1234-4234-8234-123456789abc", storyId: 1, baseFilmCreatedAt: 200,
    storyRevision: 5, plan, status, attempt: 1, createdAt: 1, updatedAt: 2, ...extra,
  });
  (globalThis as any).wx.cloud = { callFunction: async ({ data }: any) => {
    calls.push(data);
    if (data.action === "mailboxBookFilm") return { result: stateFor(data.exportedAt ?? latestAt) };
    if (data.action === "startBookFilmUpdate") {
      started = data;
      return { result: { status: "queued", storyRevision: 5, plan, job: job("queued", { stage: "queued" }) } };
    }
    if (data.action === "bookFilmUpdateStatus") {
      latestAt = 300;
      return { result: { job: job("succeeded", { stage: undefined, filmCreatedAt: 300, updatedAt: 3 }) } };
    }
    throw new Error("unexpected bridge action");
  } };
  const page = instantiate(await pageDefinition("book"));
  page.data.storyId = "story-demo";
  await callPage(page, "openBookFilm");
  assert.equal(page.data.bookFilmCanEdit, true);
  assert.equal((page.data.bookFilmVersions as unknown[]).length, 2);
  assert.equal((page.data.bookFilmVersions as Array<{ latest: boolean }>)[0].latest, true);

  callPage(page, "selectFilmShot", { currentTarget: { dataset: { index: 1 } } });
  assert.equal(page.data.filmEditShotId, "stable-2");
  assert.equal((page.data.filmEditValues as Record<string, string>).sound, "声音二");
  callPage(page, "onFilmFieldInput", { currentTarget: { dataset: { field: "sound" } }, detail: { value: "雨声渐强" } });
  assert.equal(page.data.filmEditDirty, true);
  await callPage(page, "updateFilm");
  assert.deepEqual(started, { action: "startBookFilmUpdate", storyId: "story-demo", filmCreatedAt: 200,
    expectedStoryRevision: 4, edits: [{ shotId: "stable-2", field: "sound", value: "雨声渐强" }] });
  assert.equal(page.data.filmEditDirty, false);
  assert.equal(page.data.filmUpdateRunning, true);
  assert.equal((page.data.filmUpdateJob as { status: string }).status, "queued");
  assert.equal((page.data.bookFilmDraft as { storyRevision: number }).storyRevision, 5);

  await callPage(page, "pollFilmUpdate", (page.data.filmUpdateJob as { id: string }).id);
  assert.equal(page.data.filmUpdateRunning, false);
  assert.equal((page.data.bookFilm as unknown as { exportedAt: number }).exportedAt, 300);
  assert.match(String(page.data.filmEditNotice), /新版/);

  await callPage(page, "selectBookFilmVersion", { currentTarget: { dataset: { exportedAt: 100 } } });
  assert.equal((page.data.bookFilm as { exportedAt: number }).exportedAt, 100);
  callPage(page, "selectFilmShot", { currentTarget: { dataset: { index: 0 } } });
  callPage(page, "onFilmFieldInput", { currentTarget: { dataset: { field: "dialogue" } }, detail: { value: "没保存" } });
  const beforeBlocked = calls.length;
  await callPage(page, "selectBookFilmVersion", { currentTarget: { dataset: { exportedAt: 300 } } });
  assert.equal(calls.length, beforeBlocked);
  assert.match(String(page.data.filmEditNotice), /先保存/);
  callPage(page, "clearFilmPoll");
});

test("a storyboard-only story generates its first film from the page", async () => {
  installWxMock(createInitialRoomState());
  const calls: Array<Record<string, unknown>> = [];
  let generated = false;
  const shots = [
    { shotId: "stable-1", shotNo: 1, title: "一", scriptText: "说明一", videoPrompt: "运镜一",
      promptDraft: "画面一", dialogue: "台词一", sound: "声音一" },
    { shotId: "stable-2", shotNo: 2, title: "二", scriptText: "说明二", videoPrompt: "运镜二",
      promptDraft: "画面二", dialogue: "台词二", sound: "声音二" },
  ];
  const plan = { status: "ready", actions: [{ kind: "timeline", shotIds: ["stable-1", "stable-2"] }],
    changedShotIds: ["stable-1", "stable-2"], reusedShotIds: [], generatedMedia: [],
    renderRequired: true, requiresQuote: false };
  const job = { id: "12345678-1234-4234-8234-123456789abc", storyId: 1, baseFilmCreatedAt: 0,
    storyRevision: 2, plan, status: "queued", stage: "queued", attempt: 1, createdAt: 1, updatedAt: 2 };
  const state = () => generated
    ? { film: { url: "https://example.test/new.mp4", exportedAt: 300, shotRanges: [
        { shotNo: 1, shotId: "stable-1", startMs: 0, endMs: 1000 },
        { shotNo: 2, shotId: "stable-2", startMs: 1000, endMs: 2000 }] },
      versions: [{ createdAt: 300, durationSec: 2, shotCount: 2, editable: true }],
      draft: { storyId: 1, filmCreatedAt: 300, storyRevision: 2, shots },
      capabilities: { canPlay: true, canEdit: true, canGenerate: true, canShare: true } }
    : { film: null, versions: [],
      draft: { storyId: 1, filmCreatedAt: 0, storyRevision: 2, shots },
      capabilities: { canPlay: false, canEdit: false, canGenerate: true, canShare: false } };
  (globalThis as any).wx.cloud = { callFunction: async ({ data }: any) => {
    calls.push(data);
    if (data.action === "mailboxBookFilm") return { result: state() };
    if (data.action === "startBookFilmExport") {
      return { result: { status: "queued", storyRevision: 2, plan, job } };
    }
    if (data.action === "bookFilmUpdateStatus") {
      generated = true;
      return { result: { job: { ...job, status: "succeeded", stage: undefined, filmCreatedAt: 300, updatedAt: 3 } } };
    }
    throw new Error("unexpected bridge action");
  } };
  const page = instantiate(await pageDefinition("book"));
  page.data.storyId = "story-demo";
  await callPage(page, "openBookFilm");
  assert.equal(page.data.bookFilm, null);
  assert.equal(page.data.bookFilmCanGenerate, true);
  assert.equal((page.data.bookFilmDraft as { filmCreatedAt: number }).filmCreatedAt, 0);
  await callPage(page, "generateBookFilm");
  assert.deepEqual(calls.find(call => call.action === "startBookFilmExport"),
    { action: "startBookFilmExport", storyId: "story-demo", expectedStoryRevision: 2 });
  assert.equal(page.data.filmUpdateRunning, true);
  await callPage(page, "pollFilmUpdate", job.id);
  assert.equal((page.data.bookFilm as unknown as { exportedAt: number }).exportedAt, 300);
  assert.equal(page.data.filmUpdateRunning, false);
  callPage(page, "clearFilmPoll");
});

test("a forwarded video opens in the book player with no separate film-forward channel", async () => {
  installWxMock(createInitialRoomState());
  const proof = "a".repeat(30) + "." + "b".repeat(64);
  const wxMock = (globalThis as any).wx;
  const calls: unknown[] = [];
  wxMock.cloud = { callFunction: async ({ data }: any) => {
    calls.push(data);
    if (data.action === "mailboxBookFilm") return { result: { film: { url: "https://example.test/film.mp4", exportedAt: 125 } } };
    if (data.action === "mailboxReadSharedFilm") return { result: { film: { url: "https://example.test/forwarded.mp4" } } };
    throw new Error("unexpected bridge action");
  } };
  const author = instantiate(await pageDefinition("book"));
  author.data.storyId = "story-demo";
  await callPage(author, "openBookFilm");
  // 文章与成片共用右上角「发送」：旧的「准备转发视频」入口与成片分享链都已删除。
  assert.equal((author as any).prepareFilmForward, undefined);
  assert.equal(typeof (author as any).openSendCard, "function");
  const shareEvent = { from: "button", target: { dataset: { filmShare: true } } };
  assert.deepEqual(callPage(author, "onShareAppMessage", shareEvent),
    { title: "拾光家忆｜把重要的故事慢慢写下来", path: "/pages/index/index" });
  assert.equal(calls.some((call: any) => call.action === "mailboxShareBookFilm"), false);

  const friend = instantiate(await pageDefinition("book"));
  callPage(friend, "onLoad", { filmShare: proof });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(friend.data.forwardedFilm, true);
  assert.equal(friend.data.bookFilmOpen, true);
  assert.equal((friend.data.bookFilm as { url: string }).url, "https://example.test/forwarded.mp4");
  assert.equal((friend.data.bookFilm as { storyboard?: unknown }).storyboard, undefined);
  assert.deepEqual(calls[1], { action: "mailboxReadSharedFilm", proof });
});

test("a forwarded video can show its storyboard without creating shelf rights", async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const proof = "a".repeat(30) + "." + "b".repeat(64);
  const storyboard = [{ title: "分镜 · 第 2 镜", text: "走过窗前。" }];
  const saveSource = "12345678-1234-4234-8234-123456789abc";
  let maySave = false;
  (wx as any).cloud = { callFunction: async ({ data }: any) => {
    assert.deepEqual(data, { action: "mailboxReadSharedFilm", proof });
    return { result: { film: { url: "https://example.test/forwarded.mp4", storyboard }, ...(maySave ? { saveSource } : {}) } };
  } };
  const definition = await pageDefinition("book");
  const watch = instantiate(definition);
  callPage(watch, "onLoad", { filmShare: proof });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((watch.data.bookFilm as { storyboard: unknown }).storyboard, storyboard);
  assert.equal(watch.data.filmSaveSource, "");
  await callPage(watch, "saveReceivedBook");
  assert.deepEqual(storage.relaunches, []);
  maySave = true;
  const authorized = instantiate(definition);
  callPage(authorized, "onLoad", { filmShare: proof });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(authorized.data.filmSaveSource, saveSource);
  assert.deepEqual((authorized.data.bookFilm as { storyboard: unknown }).storyboard, storyboard);
});

test("a native story card opens only its authorized receipt and an editable share selects one independent shelf story", async context => {
  const wxMock = installWxMock(createInitialRoomState());
  const { runMailbox } = require("../cloudfunctions/drinkingTimeBridge/mailbox");
  const { subjectFor } = require("../cloudfunctions/drinkingTimeBridge/core");
  const { fixture } = require("./helpers/story-access-fixture");
  const { createStoryService } = require("../cloudfunctions/storyBooks/service");
  const { repo, account } = fixture();
  const accounts = { author: account("author"), friend: account("friend") };
  const books = createStoryService(repo, { approveChapterText: async () => true });
  const { current } = await import("../miniprogram/domain/storyBookCore");
  const { loadCurrentStoryId } = await import("../miniprogram/services/storySelection");
  const oldApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: true } });
  context.after(() => { (globalThis as any).getApp = oldApp; wxMock.restore(); });
  const id = "12345678-1234-4234-8234-123456789abc", token = "i".repeat(43);
  const copiedId = `story-received-${id}-${"a".repeat(44)}`;
  const appId = "wx-test", coverUrl = "https://fixture.test/selected-cover.png";
  const wxApi = wx as any;
  let openid: "author" | "friend" = "author", active = false, canSave = false;
  const chapters = [{ title: "选中的章节", text: "选中的正文" }];
  const creations: string[] = [];
  await books({ OPENID: "friend" }, { action: "create", storyId: "story-earlier", title: "同名故事",
    writingMode: "creative", memoryIds: [], requestId: "create-earlier" });
  let media = [{ kind: "video", label: "已分享成片", url: "https://fixture.test/selected.mp4", finished: true,
    shotRanges: [{ shotNo: 1, startMs: 0, endMs: 10000 }, { shotNo: 2, startMs: 10000, endMs: 20000 }] }];
  const seen: Array<{ id: string; subject: string; token?: string }> = [];
  wxApi.cloud = { callFunction: async ({ name, data }: any) => {
    if (name === "getOpenId") return { result: { openid, account: accounts[openid] } };
    if (name === "storyBooks") {
      if (data.action === "create") creations.push(data.storyId);
      return { result: await books({ OPENID: openid }, data) };
    }
    assert.equal(name, "drinkingTimeBridge");
    const result = await runMailbox(data, { APPID: appId, OPENID: openid }, {
      moderate: async () => true,
      post: async (_path: string, input: any, validate: (type: string, data: unknown) => string | null) => {
        const mine = input.subject === subjectFor(appId, "author");
        assert.equal(input.id, id);
        let response;
        if (input.action === "share") {
          assert.equal(mine, true);
          assert.equal(input.fingerprint, "b".repeat(64));
          active = true;
          response = { token };
        } else if (input.action === "updates") {
          response = { updates: [] };
        } else {
          seen.push(input);
          if (!mine && (!active || input.token !== token)) throw new Error("not shared");
          if (input.action === "receiveBook") {
            assert.ok(canSave && !mine);
            response = { title: "同名故事", storyId: copiedId, chapters, shotRanges: [] };
          } else {
            response = { document: { id, title: "同名故事", coverUrl, mine, shared: active,
              ...(canSave ? { canSave: true } : {}),
              privateNotes: "私有资料", chapters: [{ ...chapters[0], raw: "没选的正文" }],
              images: [], media }, fingerprint: "b".repeat(64) };
          }
        }
        assert.equal(validate("application/json", response), null);
        return response;
      },
    });
    return { result };
  } };
  const author = instantiate(await pageDefinition("web-mailbox"));
  await callPage(author, "read", id);
  await callPage(author, "prepareShare", { currentTarget: { dataset: {} } });
  await new Promise(resolve => setImmediate(resolve));
  const card = callPage(author, "onShareAppMessage") as { title: string; path: string; imageUrl: string };
  assert.deepEqual(card, { title: "同名故事", path: `/pages/book/book?mailboxId=${id}&mailboxToken=${token}`, imageUrl: coverUrl });
  const route = Object.fromEntries(new URL(card.path, "https://fixture.test").searchParams);

  openid = "friend";
  const recipient = instantiate(await pageDefinition("book"));
  callPage(recipient, "onLoad", route);
  callPage(recipient, "onShow");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen[seen.length - 1], { action: "read", id, token, subject: subjectFor(appId, "friend") });
  const displayed = recipient.data.mailboxBook as { coverUrl: string; chapters: unknown[] };
  assert.equal(displayed.coverUrl, coverUrl);
  assert.deepEqual(displayed.chapters, [{ title: "选中的章节", text: "选中的正文" }]);
  assert.doesNotMatch(JSON.stringify(displayed), /私有资料|没选的正文|fingerprint/);
  assert.equal(recipient.data.directVideo, false);
  assert.equal(recipient.data.storyId, "");
  callPage(recipient, "openMailboxChapter", { currentTarget: { dataset: { index: 0 } } });
  assert.equal(recipient.data.mailboxChapterIndex, 0);
  callPage(recipient, "mailboxBookBack");
  assert.equal(recipient.data.mailboxChapterIndex, -1);
  await callPage(recipient, "openCoverVideo");
  callPage(recipient, "onBookFilmTime", { detail: { currentTime: 10.1 } });
  assert.equal((recipient.data.bookFilmShot as { shotNo: number }).shotNo, 2);
  callPage(recipient, "mailboxBookBack");
  media = [];
  await callPage(recipient, "openCoverVideo");
  assert.equal(recipient.data.bookFilm, null);
  assert.equal(recipient.data.bookFilmError, "");
  callPage(recipient, "mailboxBookBack");
  callPage(recipient, "openMailboxDetails");
  assert.equal(wxMock.navigations[wxMock.navigations.length - 1], `/packages/web-mailbox/pages/index/index?id=${id}&token=${token}`);
  active = false;
  callPage(recipient, "onHide");
  callPage(recipient, "onShow");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(recipient.data.mailboxBook, null);
  assert.equal(recipient.data.mailboxCover, null);
  assert.match(String(recipient.data.mailboxBookError), /暂时无法读取/);
  const broken = instantiate(await pageDefinition("book"));
  const count = seen.length;
  callPage(broken, "onLoad", { mailboxId: "bad-link" });
  callPage(broken, "onShow");
  assert.equal(seen.length, count);
  assert.equal(broken.data.mailboxBookMode, true);
  assert.match(String(broken.data.mailboxBookError), /链接无效/);
  assert.deepEqual(creations, [], "view-only, denied and wrong-ID paths never create a story");
  assert.deepEqual(wxMock.relaunches, []);

  active = canSave = true;
  const definition = await pageDefinition("book");
  async function openEditableCard() {
    const page = instantiate(definition);
    const load = page.loadMailboxBook as () => Promise<void>;
    let opened: Promise<void> | undefined;
    page.loadMailboxBook = () => opened = load.call(page);
    callPage(page, "onLoad", route);
    assert.ok(opened);
    await opened;
    return page;
  }
  const editable = await openEditableCard();
  assert.equal(editable.data.shelfError, "");
  assert.deepEqual(wxMock.relaunches, ["/pages/index/index"]);
  assert.equal(loadCurrentStoryId(), copiedId);
  const afterReceive = await books({ OPENID: "friend" }, { action: "state" });
  assert.deepEqual(afterReceive.stories.map((story: { id: string }) => story.id).sort(), ["story-earlier", copiedId].sort());
  const draft = current(afterReceive, copiedId).draft!;
  assert.equal(draft.title, "同名故事");
  assert.equal(draft.chapters?.[0].content[0].text, chapters[0].text);

  const again = await openEditableCard();
  assert.equal(again.data.shelfError, "");
  assert.deepEqual(creations, [copiedId], "opening the same card again reuses the copy");
  assert.deepEqual(wxMock.relaunches, ["/pages/index/index", "/pages/index/index"]);
  openid = "author";
  await openEditableCard();
  assert.equal(wxMock.relaunches.length, 2);
  assert.equal((await books({ OPENID: "author" }, { action: "state" })).stories.length, 0);
});

test('touching or swiping the article never clears the selection or hides the keyboard', async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition('book'));
  let hidden = 0;
  let cleared = 0;
  (wx as any).hideKeyboard = () => { hidden += 1; };
  page.selectComponent = () => ({ data: { editingBlock: '', focused: '' }, clear() { cleared += 1; } });
  for (const keyboardHeight of [0, 300]) {
    page.setData({ keyboardHeight });
    callPage(page, 'onArticleTouchStart', { touches: [{ clientX: 10, clientY: 20 }] });
    assert.equal(typeof page.onArticleTouchMove, 'undefined', 'no swipe handler remains to clear focus on a jittery tap');
  }
  assert.equal(hidden, 0);
  assert.equal(cleared, 0);
});

test('a hidden floating dock (keyboard open) is not treated as covering the whole article, so typing never jumps to the bottom', async context => {
  const storage = installWxMock(createInitialRoomState());
  context.after(storage.restore);
  const page = instantiate(await pageDefinition('book'));
  page.setData({ keyboardHeight: 360, view: 'chapter', article: { id: 'c1', content: [], layout: { pages: [] } } });
  let scrollTop: number | undefined;
  page.setArticleScrollTop = (value: number) => { scrollTop = value; };
  (page as any).createSelectorQuery = () => ({
    select() { return this; }, fields() { return this; }, boundingClientRect() { return this; },
    exec(callback: (results: unknown[]) => void) {
      callback([{ top: 100, bottom: 500, scrollTop: 300 }, { top: 0, bottom: 0, height: 0, width: 0 }]);
    },
  });
  callPage(page, 'onArticleCaret', { detail: { chapterId: 'c1', top: 250, bottom: 280, reason: 'input' } });
  assert.equal(scrollTop, undefined, 'a caret already inside the visible article is left alone');
});

test('declining the daily AI consent dialog shows a clear status and makes no billed cloud request',async context=>{
 const initial=createInitialRoomState();const storage=installWxMock(initial);context.after(storage.restore);
 const priorApp=Object.getOwnPropertyDescriptor(globalThis,'getApp');
 Object.defineProperty(globalThis,'getApp',{configurable:true,value:()=>({globalData:{cloudReady:true,aiReady:true}})});
 context.after(()=>{if(priorApp)Object.defineProperty(globalThis,'getApp',priorApp);else delete (globalThis as any).getApp});
 const {clearAiConsent}=await import('../miniprogram/services/aiConsent');
 clearAiConsent();context.after(clearAiConsent);
 let dialogs=0,cloudCalls=0;
 (wx as any).showModal=({success}:any)=>{dialogs++;success({confirm:false,cancel:true});};
 (wx as any).cloud={callFunction:async()=>{cloudCalls++;throw new Error('must not call cloud');}};
 const home=instantiate(await pageDefinition('index'));home.roomSnapshot=initial;
 home.setData({hasProfile:true,recommendedSourceId:'daily-race-a',currentStoryTitle:'测试'});
 await callPage(home,'updateDailyQuestion',true);
 assert.equal(dialogs,1,'the consent dialog must be asked once before the cloud call');
 assert.equal(cloudCalls,0,'a declined consent must not start a model request');
 assert.match(String(home.data.dailyStatus),/需要先允许在线 AI/);
 assert.equal(home.data.dailyLoading,false);
});

test('a cloud consent rejection rewrites the receipt and surfaces a safe reason code',async context=>{
 const initial=createInitialRoomState();const storage=installWxMock(initial);context.after(storage.restore);
 const priorApp=Object.getOwnPropertyDescriptor(globalThis,'getApp');
 Object.defineProperty(globalThis,'getApp',{configurable:true,value:()=>({globalData:{cloudReady:true,aiReady:true}})});
 context.after(()=>{if(priorApp)Object.defineProperty(globalThis,'getApp',priorApp);else delete (globalThis as any).getApp});
 const wxMock=(globalThis as any).wx;const get=wxMock.getStorageSync;
 wxMock.getStorageSync=(key:string)=>key==='aiConsentDecision'?{granted:true,version:1}:get(key);
 const names:string[]=[];
 wxMock.cloud={callFunction:async({name}:any)=>{
  names.push(name);
  throw Object.assign(new Error('cloud.callFunction:fail'),{errMsg:'Error: AI_CONSENT_REQUIRED 请先同意在线 AI 使用授权'});
 }};
 const home=instantiate(await pageDefinition('index'));home.roomSnapshot=initial;
 home.setData({hasProfile:true,recommendedSourceId:'daily-race-a',currentStoryTitle:'测试'});
 await callPage(home,'updateDailyQuestion',true);
 assert.ok(names.includes('chatInterview'));
 assert.ok(names.includes('recordAiConsent'),'the guard rejection must trigger one receipt rewrite');
 assert.match(String(home.data.dailyStatus),/AI_CONSENT_REQUIRED/);
 assert.equal(home.data.dailyLoading,false);
});

test('a manual tap whose AI call fails still rotates the local question and shows the true reason',async context=>{
 const initial=createInitialRoomState();const storage=installWxMock(initial);context.after(storage.restore);
 const priorApp=Object.getOwnPropertyDescriptor(globalThis,'getApp');
 Object.defineProperty(globalThis,'getApp',{configurable:true,value:()=>({globalData:{cloudReady:true,aiReady:true}})});
 context.after(()=>{if(priorApp)Object.defineProperty(globalThis,'getApp',priorApp);else delete (globalThis as any).getApp});
 const wxMock=(globalThis as any).wx;const get=wxMock.getStorageSync;
 wxMock.getStorageSync=(key:string)=>key==='aiConsentDecision'?{granted:true,version:1}:get(key);
 let calls=0;
 wxMock.cloud={callFunction:async()=>{calls++;throw Object.assign(new Error('cloud.callFunction:fail'),{errMsg:'Error: STORY_PROTOCOL_REQUIRED'});}};
 const home=instantiate(await pageDefinition('index'));home.roomSnapshot=initial;
 home.setData({hasProfile:true,recommendedSourceId:'daily-race-a',currentStoryTitle:'测试',recommendedQuestion:'原来的问题'});
 const offsetBefore=(home as any).recommendationOffset;
 await callPage(home,'updateDailyQuestion',true);
 assert.equal(calls,1,'a data/protocol failure must not be retried blindly');
 assert.match(String(home.data.dailyStatus),/STORY_PROTOCOL_REQUIRED/);
 assert.match(String(home.data.dailyStatus),/已为你换一个问题/);
 assert.notEqual((home as any).recommendationOffset,offsetBefore,'the local bank must have rotated');
 assert.notEqual(home.data.recommendedQuestion,'原来的问题');
 assert.equal(home.data.dailyAi,false);
 assert.equal(home.data.dailyLoading,false);
});

test('an auto refresh promising a replacement actually rotates on a phone-side SyntaxError',async context=>{
 const initial=createInitialRoomState();const storage=installWxMock(initial);context.after(storage.restore);
 const priorApp=Object.getOwnPropertyDescriptor(globalThis,'getApp');
 Object.defineProperty(globalThis,'getApp',{configurable:true,value:()=>({globalData:{cloudReady:true,aiReady:true}})});
 context.after(()=>{if(priorApp)Object.defineProperty(globalThis,'getApp',priorApp);else delete (globalThis as any).getApp});
 const wxMock=(globalThis as any).wx;const get=wxMock.getStorageSync;
 wxMock.getStorageSync=(key:string)=>key==='aiConsentDecision'?{granted:true,version:1}:get(key);
 wxMock.cloud={callFunction:async()=>{throw {name:'SyntaxError'};}};
 const home=instantiate(await pageDefinition('index'));home.roomSnapshot=initial;
 // A fresh scope keeps the shared cache singleton from short-circuiting generate.
 home.setData({hasProfile:true,recommendedSourceId:'daily-auto-syntax-'+Date.now(),currentStoryTitle:'测试',recommendedQuestion:'原来的问题'});
 const offsetBefore=(home as any).recommendationOffset;
 await callPage(home,'updateDailyQuestion');
 assert.match(String(home.data.dailyStatus),/已为你换一个问题/);
 assert.match(String(home.data.dailyStatus),/SYNTAX/);
 assert.notEqual((home as any).recommendationOffset,offsetBefore,'the promise in the status must be kept');
 assert.notEqual(home.data.recommendedQuestion,'原来的问题');
 assert.equal(home.data.dailyLoading,false);
});

test('daily question context names the source author on retained copies instead of saying you wrote it', async context => {
 const initial=createInitialRoomState();
 const storyId='story-copy-perspective';
 initial.stories=[{
  id:storyId,familyId:'family_reader',title:'岱',memoryIds:[],version:1,
  currentRevisionId:'rev-1',updatedAt:'2026-12-26T00:00:00Z',
  sourcePolicyRequired:true,
 } as any];
 const storage=installWxMock(initial);context.after(storage.restore);
 const priorApp=Object.getOwnPropertyDescriptor(globalThis,'getApp');
 Object.defineProperty(globalThis,'getApp',{configurable:true,value:()=>({globalData:{cloudReady:true,aiReady:true}})});
 context.after(()=>{if(priorApp)Object.defineProperty(globalThis,'getApp',priorApp);else delete (globalThis as any).getApp});
 const wxMock=(globalThis as any).wx;const get=wxMock.getStorageSync;
 wxMock.getStorageSync=(key:string)=>key==='aiConsentDecision'?{granted:true,version:1}:get(key);
 wxMock.cloud={callFunction:async()=>({result:{
  generationMode:'cloud-ai',dimension:'event',sourceId:'',
  sourceAuthor:'岱',
  anchor:'我养了两只猫',
  text:'读到岱写养过两只猫时，你记得什么相关片段吗？',
 }})};
 const home=instantiate(await pageDefinition('index'));home.roomSnapshot=initial;
 home.setData({hasProfile:true,storyId,currentStoryTitle:'岱'});
 await callPage(home,'updateDailyQuestion',true);
 assert.equal(home.data.recommendedQuestionContext,'从岱写的「我养了两只猫」接着聊');
});

test('home shows shared books before an empty loose card, prioritizes matching friend letters, and opens shared read directly', async context => {
 const initial = createInitialRoomState();
 initial.members = [{ id: 'owner', name: 'Jane', relation: '自己', avatarText: 'J', role: 'owner', kind: 'person' }];
 initial.contributions = [];
 const storage = installWxMock(initial);
 context.after(storage.restore);

 const originalFeed = storySharing.homeFeed;
 const letters = [
  { id: 'fam-a:story-other', familyId: 'fam-a', storyId: 'story-other', chapterId: 'chapter-1', editorName: '阿远', storyTitle: '另一本书', chapterTitle: '开篇', summary: '修改 1 段文字' },
  { id: 'fam-dai:story-dai', familyId: 'fam-dai', storyId: 'story-dai', chapterId: 'chapter-2', editorName: '岱', storyTitle: '岱', chapterTitle: '冉', summary: '修改 1 段文字' },
 ];
 const sharedBooks = [
  { id: 'fam-dai:story-dai', familyId: 'fam-dai', storyId: 'story-dai', title: '岱', ownerName: '岱', chapterCount: 15, updatedAt: '2026-12-26T04:00:00Z', canCopy: true, canEdit: false },
 ];
 storySharing.homeFeed = async () => ({ letters, sharedBooks });
 context.after(() => { storySharing.homeFeed = originalFeed; });

 const home = instantiate(await pageDefinition('index'));
 home.setData({
  bookSlides: [{
   key: 'loose', title: '先随便聊聊', subtitle: '先说一句，聊完再放进故事', storyTitle: '',
   storyKey: '', storyId: '', manuscriptMemberId: '', coverImageId: '', coverUrl: '',
   memoryCount: 0, chapterCount: 0, peopleCount: 0,
  }],
  activeBookIndex: 0,
 });
 await callPage(home, 'refreshFriendLetters');

 const slides = home.data.bookSlides as any[];
 assert.equal(slides[0].key, 'shared:fam-dai:story-dai');
 assert.equal(slides[0].title, '岱');
 assert.equal(slides[0].subtitle, '岱分享 · 15 章');
 assert.equal(slides[0].storyId, '');
 assert.equal(home.data.activeBookIndex, 0);
 assert.equal((home.data.friendLetters as any[])[0].storyId, 'story-dai');

 storage.navigations.length = 0;
 callPage(home, 'openStoryChapters');
 callPage(home, 'openStoryMemories');
 callPage(home, 'openPeople');
 callPage(home, 'openStoryImages');
 assert.deepEqual(storage.navigations, [
  '/packages/story-sharing/pages/read/index?familyId=fam-dai&storyId=story-dai',
  '/packages/story-sharing/pages/read/index?familyId=fam-dai&storyId=story-dai',
  '/packages/story-sharing/pages/read/index?familyId=fam-dai&storyId=story-dai',
  '/packages/story-sharing/pages/read/index?familyId=fam-dai&storyId=story-dai',
 ]);

 const writes: string[] = [];
 const wxMock = (globalThis as any).wx;
 const originalSet = wxMock.setStorageSync;
 wxMock.setStorageSync = (key: string, value: unknown) => { writes.push(key); return originalSet(key, value); };
 home.setData({ activeBookIndex: 1 });
 await callPage(home, 'onBookSlideChange', { detail: { current: 0, source: 'touch' } });
 assert.equal(writes.some(key => /story-?title/i.test(key)), false, '切到分享书不把别人书名写入本地当前书');
 assert.equal((home.data.friendLetters as any[])[0].storyId, 'story-dai');
});

test('home hides duplicate read-only shared card when an active copy exists and prioritizes matching friend letters', async context => {
 const initial = createInitialRoomState();
 initial.members = [{ id: 'owner', name: 'Jane', relation: '自己', avatarText: 'J', role: 'owner', kind: 'person' }];
 initial.contributions = [];
 initial.stories = [{
  id: 'story-copy-dai', familyId: 'family_jane', title: '岱', bookTitle: '岱',
  sourcePolicyRequired: true,
  receivedSources: [{ sourceFamilyId: 'fam-dai', sourceStoryId: 'story-dai' }],
  writingMode: 'objective', protagonistMemberIds: [], memoryIds: [],
  version: 2, currentRevisionId: 'rev-copy', createdAt: '2026-12-26T04:00:00Z', updatedAt: '2026-12-26T04:00:00Z',
 }];
 initial.storyMigration = { status: 'active', pending: [] } as any;
 const storage = installWxMock(initial);
 context.after(storage.restore);

 const originalFeed = storySharing.homeFeed;
 storySharing.homeFeed = async () => ({
  letters: [
   { id: 'fam-a:story-other', familyId: 'fam-a', storyId: 'story-other', chapterId: 'chapter-1', editorName: '阿远', storyTitle: '另一本书', chapterTitle: '开篇', summary: '修改 1 段文字' },
   { id: 'fam-dai:story-dai', familyId: 'fam-dai', storyId: 'story-dai', chapterId: 'chapter-2', editorName: '岱', storyTitle: '岱', chapterTitle: '冉', summary: '修改 1 段文字' },
  ],
  sharedBooks: [
   { id: 'fam-dai:story-dai', familyId: 'fam-dai', storyId: 'story-dai', title: '岱', ownerName: '岱', chapterCount: 15, updatedAt: '2026-12-26T04:00:00Z', canCopy: true, canEdit: false },
  ],
 });
 context.after(() => { storySharing.homeFeed = originalFeed; });

 const home = instantiate(await pageDefinition('index'));
 home.roomSnapshot = initial;
 home.setData({
  bookSlides: [{
   key: 'story-copy-dai', title: '岱', subtitle: '已整理 15 章', storyTitle: '岱',
   storyKey: 'story-copy-dai', storyId: 'story-copy-dai', manuscriptMemberId: '', coverImageId: '', coverUrl: '',
   memoryCount: 0, chapterCount: 15, peopleCount: 0,
  }],
  activeBookIndex: 0,
 });
 await callPage(home, 'refreshFriendLetters');
 assert.equal((home.data.bookSlides as any[]).some(s => s.sharedFamilyId === 'fam-dai'), false, '已有自有副本时隐藏重复只读卡');
 assert.equal((home.data.friendLetters as any[])[0].storyId, 'story-dai', '自有副本也置顶原作者的好友来信');
});

test('protected copy allows creating a new chapter via articleAddChapter', async context => {
 const bookWxml = readFileSync('miniprogram/pages/book/book.wxml', 'utf8');
 assert.doesNotMatch(bookWxml, /wx:if="\{\{!protectedCopy\}\}"[^>]*data-action="new-chapter"/);

 const state = createInitialRoomState();
 const storage = installWxMock(state);
 context.after(storage.restore);
 const calls: any[] = [];
 (globalThis as any).wx.cloud = {
  callFunction: async ({ data }: any) => {
   calls.push(data);
   return { result: { ok: true, storyId: data.storyId, chapterId: data.chapterId, revisionId: 'revision-added', version: 4 } };
  },
 };
 const page = instantiate(await pageDefinition('book'));
 (page as any).story = { id: 'story-copy-1', title: '保留的书', version: 3, currentRevisionId: 'revision-3', sourcePolicyRequired: true };
 (page as any).chapters = [{ id: 'chapter-existing', title: '旧章', memoryIds: [], content: [{ text: '原文' }] }];
 (page as any).prepareChapterManagement = async () => true;
 (page as any).refresh = async () => {};
 let openedId = '';
 (page as any).openChapter = async (e: any) => { openedId = e.currentTarget.dataset.id; };
 page.setData({ protectedCopy: true, saving: false, generating: false });
 await callPage(page, 'createChapter', { currentTarget: { dataset: {} } });

 const addCall = calls.find(c => c.action === 'articleAddChapter');
 assert.ok(addCall, '受保护副本新建章节应调用 articleAddChapter');
 assert.equal(addCall.storyId, 'story-copy-1');
 assert.equal(addCall.expectedVersion, 3);
 assert.equal(addCall.revisionId, 'revision-3');
 assert.equal(openedId, addCall.chapterId);
});

test('home prefers logged-in account avatar and routes protected-copy daily question without protected memory id', async context => {
 const state = createInitialRoomState();
 state.members = [{ id: 'owner', name: '岱', relation: '自己', avatarText: '岱', role: 'owner', kind: 'recording-profile' }];
 state.stories = [{
  id: 'story-copy-dai', familyId: 'family_jane', title: '岱', bookTitle: '岱',
  sourcePolicyRequired: true, sourcePeopleCount: 2, sourcePeople: [{ name: '妈妈', relation: '母亲', avatarText: '妈' }, { name: '爸爸', relation: '父亲', avatarText: '爸' }],
  writingMode: 'creative', protagonistMemberIds: [], memoryIds: ['memory-copy-1'],
  version: 1, currentRevisionId: 'rev-copy', createdAt: '2026-12-26T04:00:00Z', updatedAt: '2026-12-26T04:00:00Z',
 }];
 state.manuscriptRevisions = [{
  id: 'rev-copy', storyId: 'story-copy-dai', memberId: 'owner', kind: 'version', label: '收入亲友章节',
  savedAt: '2026-12-26T04:00:00Z', sourceFingerprint: '',
  draft: { title: '岱', chapters: [{ id: 'ch-1', title: '我', memoryIds: ['memory-copy-1'], content: [{ text: '原文' }] }], paragraphs: ['原文'], sourceCount: 1, generatedAt: '', generationMode: 'local-demo' },
 } as any];
 state.contributions = [{
  id: 'memory-copy-1', authorMemberId: 'owner', authorName: '亲友分享', relation: '亲友',
  text: '来自亲友的受保护记忆', sourcePolicyRequired: true, createdAt: '2026-12-26T04:00:00Z', storyTitle: '岱',
 } as any];
 state.storyMigration = { status: 'active', pending: [] } as any;
 const storage = installWxMock(state);
 context.after(storage.restore);
 const aiCalls: any[] = [];
 const oldGetApp = (globalThis as any).getApp;
 context.after(() => { (globalThis as any).getApp = oldGetApp; });
 (globalThis as any).getApp = () => ({ globalData: { cloudReady: true, aiReady: true } });
 const oldGetStorage = (globalThis as any).wx.getStorageSync;
 (globalThis as any).wx.getStorageSync = (key: string) => key === 'aiConsentDecision'
  ? { granted: true, version: 1, decidedAt: '2026-12-26T05:00:00Z' }
  : oldGetStorage(key);
 (globalThis as any).wx.cloud = {
  callFunction: async ({ name, data }: any) => {
   if (name === 'getOpenId' && data?.action === 'get') {
    return { result: { accountLinked: true, account: { accountId: 'acc-jane', primaryFamilyId: 'family_jane', displayName: 'Jane', avatarText: 'J', profileComplete: true } } };
   }
   if (name === 'chatInterview' && data?.action === 'dailyQuestion') {
    aiCalls.push(data);
    return { result: { dimension: 'feeling', text: '读完这段，你最想追问哪个瞬间？', sourceId: '', anchor: '原文', generationMode: 'cloud-ai' } };
   }
   return { result: {} };
  },
 };

 const home = instantiate(await pageDefinition('index'));
 await callPage(home, 'refreshAccountAvatar');
 assert.equal(home.data.ownerAvatarText, 'J');
 await callPage(home, 'refresh', state);
 assert.equal(home.data.ownerAvatarText, 'J', 'refresh 不应把本人账号头像覆盖成旧档案字');
 assert.equal(home.data.recommendedSourceId, '', '受来源保护的复制记忆不应进入每日一问 sourceId');
 const daiSlide = (home.data.bookSlides as Array<{ storyId: string; peopleCount: number }>).find(slide => slide.storyId === 'story-copy-dai');
 assert.equal(daiSlide?.peopleCount, 2, '书封人物数应反映原书关联人物');

 home.setData({ storyId: 'story-copy-dai' });
 callPage(home, 'changeRecommendedQuestion');
 await new Promise(resolve => setTimeout(resolve, 20));
 assert.equal(aiCalls.length, 1, '受保护副本点换一个问题应触发在线 AI 每日一问');
 assert.equal(aiCalls[0].storyId, 'story-copy-dai');
 assert.equal(home.data.recommendedQuestion, '读完这段，你最想追问哪个瞬间？');

 storage.navigations.length = 0;
 home.setData({ recommendedSourceId: 'memory-copy-1', recommendedQuestion: '读完这段，你最想追问哪个瞬间？', recommendedDimension: 'feeling' });
 callPage(home, 'continueRecommendedQuestion');
 assert.equal(storage.navigations.length, 1);
 assert.match(storage.navigations[0], /^\/pages\/interview\/interview/);
 assert.doesNotMatch(storage.navigations[0], /memory-copy-1/, '不得带受保护记忆 id 进入对话页');
 assert.match(storage.navigations[0], /%E8%AF%BB%E5%AE%8C%E8%BF%99%E6%AE%B5/, '应保留用户刚点击的 AI 问题');

 // Even if sourcePolicyRequired is omitted on a memory-copy-* item, guard all entry points.
 const legacyCopyState = {
  ...state,
  contributions: [{
   id: 'memory-copy-legacy-1', authorMemberId: 'owner', authorName: '亲友分享', relation: '亲友',
   text: '旧复制记忆', createdAt: '2026-12-26T04:00:00Z', storyTitle: '岱',
  } as any],
 };
 await callPage(home, 'refresh', legacyCopyState);
 assert.equal(home.data.recommendedSourceId, '');
 callPage(home, 'rotateLocalQuestion');
 assert.equal(home.data.recommendedSourceId, '');
 storage.navigations.length = 0;
 callPage(home, 'startCurrentStory');
 assert.equal(storage.navigations.length, 1);
 assert.doesNotMatch(storage.navigations[0], /storyId=story-copy-dai/, '受保护书不应把 storyId 传给旧每日一问保存链路');
 storage.navigations.length = 0;
 callPage(home, 'continueStory', { currentTarget: { dataset: { id: 'memory-copy-legacy-1', title: '岱' } } });
 assert.equal(storage.navigations.length, 1);
 assert.doesNotMatch(storage.navigations[0], /sourceId=memory-copy-legacy-1/);

 delete (globalThis as any).wx.cloud;
 const interview = instantiate(await pageDefinition('interview'));
 await callPage(interview, 'onLoad', { storyId: 'story-copy-dai', storyTitle: '岱', question: '当时你心里是什么感受？' });
 assert.equal(interview.data.storyTitle, '岱');
 assert.equal(interview.data.storyId, '', '受保护书进入对话页不应绑定 storyId');
 assert.equal(interview.data.selectedStoryKey, '', '受保护书进入对话页不应绑定 selectedStoryKey');
});

test('retained-copy daily question carries storyId, chapterId, chapterTitle and blockId through interview back to book', async context => {
 const blockA = 'block-' + 'a'.repeat(64);
 const blockB = 'block-' + 'b'.repeat(64);
 const state = createInitialRoomState();
 state.stories = [{
  id: 'story-copy-dai', familyId: 'family_reader', title: '岱', writingMode: 'objective',
  protagonistMemberIds: [], memoryIds: [], version: 1, currentRevisionId: 'rev-copy-1',
  updatedAt: '2026-12-26T05:00:00Z', sourcePolicyRequired: true,
 } as any];
 state.manuscriptRevisions = [{
  id: 'rev-copy-1', storyId: 'story-copy-dai', memberId: '', kind: 'version', label: '接收',
  savedAt: '2026-12-26T05:00:00Z', sourceFingerprint: '',
  draft: {
   title: '岱', paragraphs: [], sourceCount: 0, generatedAt: '', generationMode: 'local-demo',
   provenanceVersion: 1,
   chapters: [
    { id: 'chapter-1', title: '珂', memoryIds: [], content: [{ blockId: blockA, text: '珂是从小到大的朋友。', sourceIds: [] }, { blockId: blockB, text: '后来的生活各自不同。', sourceIds: [] }] },
   ],
  },
 } as any];
 const storage = installWxMock(state);
 context.after(storage.restore);

 // 1) Home daily question passes exact chapter + blockId to interview
 const home = instantiate(await pageDefinition('index'));
 home.roomSnapshot = state;
 (home as any).dailyQuestionAnchor = '珂是从小到大的朋友';
 home.setData({
  hasProfile: true, storyId: 'story-copy-dai', currentStoryTitle: '岱',
  dailyAi: true, recommendedStoryTitle: '岱', recommendedSourceId: '',
  recommendedQuestion: '作为一起写的人，你想补上哪一个片段？', recommendedDimension: 'event',
 });
 callPage(home, 'continueRecommendedQuestion');
 assert.equal(storage.navigations.length, 1);
 assert.match(storage.navigations[0], /storyId=story-copy-dai/);
 assert.match(storage.navigations[0], /chapterId=chapter-1/);
 assert.match(storage.navigations[0], new RegExp('blockId=' + blockA));

 // 2) Interview keeps blockId and forwards it when choosing 放回
 const { WritingSession } = await import('../miniprogram/services/writingSession');
 const origOpen = WritingSession.open;
 context.after(() => { WritingSession.open = origOpen; });
 WritingSession.open = async () => ({
  session: { rootMemoryId: 'mem-reply-1', canWrite: true, flush: async () => {}, save: async () => {}, checkpoint: () => {} } as any,
  snapshot: { draftTitle: '岱', draftText: '我想补上她们一起放学的下午。', draftOrganizationMode: 'cloud-ai' } as any,
 });
 const origSheet = (wx as any).showActionSheet;
 context.after(() => { (wx as any).showActionSheet = origSheet; });
 let sheetItems: string[] = [];
 (wx as any).showActionSheet = ({ itemList, success }: any) => { sheetItems = itemList; success({ tapIndex: 0 }); };
 storage.navigations.length = 0;
 const interview = instantiate(await pageDefinition('interview'));
 await callPage(interview, 'onLoad', {
  storyId: 'story-copy-dai', storyTitle: '岱', chapterId: 'chapter-1', chapterTitle: '珂', blockId: blockA,
 });
 interview.writingSession = { rootMemoryId: 'mem-reply-1', canWrite: true, save: async () => {}, flush: async () => {} } as any;
 interview.setData({ stage: 'save', draftTitle: '岱', draftText: '我想补上她们一起放学的下午。' });
 await callPage(interview, 'finishArticle');
 assert.ok(sheetItems[0].includes('放回《岱》· 珂，作为补充'));
 assert.equal(storage.navigations.length, 1);
 assert.match(storage.navigations[0], /articleSession=mem-reply-1/);
 assert.match(storage.navigations[0], /storyId=story-copy-dai/);
 assert.match(storage.navigations[0], /chapterId=chapter-1/);
 assert.match(storage.navigations[0], new RegExp('blockId=' + blockA));

 // 3) Book inserts the draft right after blockA on the retained copy and saves via articleSave
 const savedCalls: any[] = [];
 const priorApp = Object.getOwnPropertyDescriptor(globalThis, 'getApp');
 Object.defineProperty(globalThis, 'getApp', { configurable: true, value: () => ({ globalData: { cloudReady: true, aiReady: true } }) });
 context.after(() => { if (priorApp) Object.defineProperty(globalThis, 'getApp', priorApp); else delete (globalThis as any).getApp; });
 (wx as any).cloud = {
  callFunction: async ({ name, data }: any) => {
   if (name === 'storyBooks' && data.action === 'articleSave') {
    savedCalls.push(data);
    return { result: { ok: true, storyId: data.storyId, revisionId: 'rev-copy-2', version: 2, notifyStatus: 'delivered' } };
   }
   return { result: { fields: [], hasMore: false, nextBefore: '' } };
  },
 };
 const book = instantiate(await pageDefinition('book'));
 await callPage(book, 'onLoad', {
  articleSession: 'mem-reply-1', storyId: 'story-copy-dai', chapterId: 'chapter-1', chapterTitle: '珂', blockId: blockA,
 });
 assert.equal(book.requestedBlockId, blockA);
 book.story = state.stories![0];
 book.revisionId = 'rev-copy-1';
 book.chapters = state.manuscriptRevisions![0].draft.chapters!;
 book.setData({ protectedCopy: true, storyId: 'story-copy-dai' });
 await callPage(book, 'placeArticleSessionIntoCopy', (book.chapters as any[])[0], blockA);
 assert.equal(savedCalls.length, 1, '应自动通过 articleSave 保存到副本');
 const savedContent = savedCalls[0].chapter.content;
 assert.equal(savedContent.length, 3);
 assert.equal(savedContent[0].blockId, blockA);
 assert.equal(savedContent[0].text, '珂是从小到大的朋友。', '原作者原句保持不变');
 assert.equal(savedContent[1].text, '我想补上她们一起放学的下午。', '补充内容紧跟在原句下方');
 assert.equal(savedContent[2].blockId, blockB);
 assert.equal(book.data.articleSessionId, '');
 assert.equal(book.data.articleStatus, '已保存到云端 · 已通知原作者');
});

test('stories shelf displays accepted shared books, deduplicates local copies, blocks deletion, clears on hide, and degrades on feed failure', async context => {
 const state = createInitialRoomState();
 state.contributions = [];
 state.stories = [];
 const storage = installWxMock(state);
 context.after(storage.restore);

 const { storySharing, sharedReadPath } = await import('../miniprogram/services/storySharing');
 const originalFeed = storySharing.homeFeed;
 let feedResult: () => Promise<{ letters: any[]; sharedBooks: any[] }> = async () => ({
  letters: [],
  sharedBooks: [
   { id: 'fam-owner:story-alpha', familyId: 'fam-owner', storyId: 'story-alpha', title: '验收甲书73', ownerName: '岱', chapterCount: 1, updatedAt: '2027-01-02T15:00:00.000Z', canCopy: false, canEdit: false },
   { id: 'fam-owner:story-beta', familyId: 'fam-owner', storyId: 'story-beta', title: '验收乙书73', ownerName: '岱', chapterCount: 1, updatedAt: '2027-01-02T14:00:00.000Z', canCopy: false, canEdit: false },
  ],
 });
 storySharing.homeFeed = () => feedResult();
 context.after(() => { storySharing.homeFeed = originalFeed; });

 const shelf = instantiate(await pageDefinition('stories'));
 await callPage(shelf, 'refresh');

 const shown = shelf.data.stories as any[];
 assert.equal(shown.length, 2);
 assert.equal(shown[0].title, '验收甲书73');
 assert.equal(shown[0].shared, true);
 assert.equal(shown[0].label, '岱分享 · 1 章');
 assert.equal(shown[1].title, '验收乙书73');

 // Opening a shared book navigates to the shared reading page
 await callPage(shelf, 'openStory', { currentTarget: { dataset: { key: 'shared:fam-owner:story-alpha' } } });
 assert.equal(last(storage.navigations), sharedReadPath('fam-owner', 'story-alpha'));

 // Shared books cannot be deleted from shelf management, and template hides delete button
 let modalCalled = false;
 (wx as any).showModal = () => { modalCalled = true; };
 await callPage(shelf, 'deleteSelectedStory', { currentTarget: { dataset: { key: 'shared:fam-owner:story-alpha' } } });
 assert.equal(modalCalled, false);
 const template = readFileSync('miniprogram/pages/stories/stories.wxml', 'utf8');
 assert.match(template, /wx:if="\{\{!item\.web && !item\.shared\}\}"/);

 // onHide clears shared rows so stale books never flash across accounts or revocations
 callPage(shelf, 'onHide');
 assert.equal((shelf.data.stories as any[]).length, 0);
 assert.equal(shelf.sharedStale, true);

 // Deduplicate shared book when a non-deleted local copy already references it
 const withCopy = createInitialRoomState();
 withCopy.contributions = [];
 withCopy.stories = [{
  id: 'story-copy-alpha', title: '验收甲书73（副本）', writingMode: 'objective', memoryIds: [], version: 1,
  receivedSources: [{ sourceFamilyId: 'fam-owner', sourceStoryId: 'story-alpha', sourceChapterId: 'chapter-1', sourceRevisionId: 'r1' }],
 }] as any;
 await callPage(shelf, 'refresh', withCopy);
 const afterCopy = shelf.data.stories as any[];
 assert.equal(afterCopy.some(row => row.key === 'shared:fam-owner:story-alpha'), false);
 assert.equal(afterCopy.some(row => row.key === 'shared:fam-owner:story-beta'), true);

 // Revocation on subsequent visit removes the revoked book
 callPage(shelf, 'onHide');
 feedResult = async () => ({
  letters: [],
  sharedBooks: [
   { id: 'fam-owner:story-alpha', familyId: 'fam-owner', storyId: 'story-alpha', title: '验收甲书73', ownerName: '岱', chapterCount: 1, updatedAt: '2027-01-02T15:00:00.000Z', canCopy: false, canEdit: false },
  ],
 });
 await callPage(shelf, 'refresh', state);
 assert.deepEqual((shelf.data.stories as any[]).map(row => row.key), ['shared:fam-owner:story-alpha']);

 // Feed failure degrades gracefully without breaking own stories
 callPage(shelf, 'onHide');
 feedResult = async () => { throw new Error('network down'); };
 await callPage(shelf, 'refresh', withCopy);
 assert.equal((shelf.data.stories as any[]).some(row => row.storyId === 'story-copy-alpha'), true);
 assert.equal((shelf.data.stories as any[]).some(row => row.shared), false);
 assert.equal(shelf.data.loadError, '');
});
