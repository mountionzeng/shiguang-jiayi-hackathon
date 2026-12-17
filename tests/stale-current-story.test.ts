import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import ts from "typescript";

import { clearCurrentStoryId, loadCurrentStoryId, resolveAvailableStoryId, saveCurrentStoryId } from "../miniprogram/services/storySelection";

const STORY_ID_KEY = "shiguang-current-story-id-v1";

function installStorage(context: test.TestContext, currentStoryId = "") {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "wx");
  const stored = new Map<string, unknown>([[STORY_ID_KEY, currentStoryId]]);
  Object.defineProperty(globalThis, "wx", { configurable: true, value: {
    getStorageSync: (key: string) => stored.get(key),
    setStorageSync: (key: string, value: unknown) => stored.set(key, value),
  }});
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, "wx", previous);
    else delete (globalThis as any).wx;
  });
  return stored;
}

test("本地缓存指向仍存在的书时保持原书", context => {
  installStorage(context, "story-live-1");
  const result = resolveAvailableStoryId("story-live-1", [{ id: "story-live-1" }], false);
  assert.deepEqual(result, { storyId: "story-live-1", stale: false });
  assert.equal(loadCurrentStoryId(), "story-live-1");
});

test("本地缓存指向已删除或已迁移的书时回退并清缓存", context => {
  const stored = installStorage(context, "story-deleted-1");
  const deleted = resolveAvailableStoryId("story-deleted-1", [{ id: "story-deleted-1", deletedAt: "2026-11-14T04:03:12.330Z" }], false);
  const missing = resolveAvailableStoryId("story-deleted-1", [{ id: "story-other" }], false);
  assert.deepEqual(deleted, { storyId: "", stale: true });
  assert.deepEqual(missing, { storyId: "", stale: true });
  clearCurrentStoryId();
  assert.equal(loadCurrentStoryId(), "");
  assert.equal(stored.get(STORY_ID_KEY), "");
});

test("显式指定的书不可用时仍报错，不静默换书", context => {
  installStorage(context, "story-other");
  assert.throws(
    () => resolveAvailableStoryId("story-deleted-1", [{ id: "story-other" }], true),
    /这本故事书已不可用/,
  );
  assert.equal(loadCurrentStoryId(), "story-other", "explicit failure must not clear the local cache");
});

test("旧版 shelf key 不受故事书可用性校验影响", context => {
  installStorage(context, "");
  assert.deepEqual(resolveAvailableStoryId("story:壮", [], false), { storyId: "story:壮", stale: false });
  assert.deepEqual(resolveAvailableStoryId("", [], false), { storyId: "", stale: false });
});

test("清缓存后可重新保存一本新书", context => {
  installStorage(context, "story-deleted-1");
  clearCurrentStoryId();
  saveCurrentStoryId("story-new-1");
  assert.equal(loadCurrentStoryId(), "story-new-1");
  assert.deepEqual(resolveAvailableStoryId(loadCurrentStoryId(), [{ id: "story-new-1" }], false), { storyId: "story-new-1", stale: false });
});

// Load the real page definition so the regression covers refreshBook(), not just the helper.
const filename = resolve("miniprogram/pages/book/book.ts");
const nativeRequire = createRequire(filename);
const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function setupPage(context: test.TestContext, options: { currentStoryId?: string; explicit?: boolean; stories?: Array<{ id: string; deletedAt?: string }> } = {}) {
  // Real service modules loaded outside the vm read globalThis.wx; keep them on
  // the same storage map as the page definition running inside the vm.
  const stored = installStorage(context, options.currentStoryId ?? "");
  const state: any = {
    roomName: "", protagonistName: "",
    members: [{ id: "owner", name: "我", relation: "自己", avatarText: "我", role: "owner" }],
    contributions: [],
    stories: (options.stories ?? []).map(story => ({
      ...story, title: "书", bookTitle: "书", writingMode: "objective",
      memoryIds: [], updatedAt: "2026-01-01T00:00:00.000Z",
    })),
    deletedStories: [], manuscriptRevisions: [], personalDrafts: {}, legacyPersonalDrafts: {},
  };
  let definition: any;
  vm.runInNewContext(compiled, {
    exports: {},
    Page: (value: any) => { definition = value; },
    require: (name: string) => {
      const value = nativeRequire(name);
      if (name.endsWith("/services/roomRepository")) return { ...value, loadRoomStateRemoteFirst: async () => state };
      if (name.endsWith("/services/cloudRoomStorage")) return { ...value, cachedAccountScope: () => "account-a" };
      if (name.endsWith("/services/chapterDraft")) return { ...value, chapterDraftScope: async () => "account-a" };
      if (name.endsWith("/services/performanceLog")) return {
        ...value,
        measurePerformance: (_name: string, fn: unknown) => typeof fn === "function" ? (fn as () => unknown)() : fn,
        startPerformanceMeasure: () => () => undefined,
      };
      return value;
    },
    wx: {
      getStorageSync: (key: string) => stored.get(key),
      setStorageSync: (key: string, value: unknown) => stored.set(key, value),
      showToast: () => undefined,
      getWindowInfo: () => ({ windowWidth: 390, windowHeight: 753, screenHeight: 753 }),
    },
    console, setTimeout, clearTimeout,
  }, { filename });
  assert.ok(definition, "book page definition should be captured");
  const page: any = {
    ...definition,
    data: { ...definition.data },
    requestedStoryExplicit: options.explicit ?? false,
    requestedStoryKey: options.explicit ? (options.currentStoryId ?? "") : "",
    unloaded: false,
    refreshId: 0,
    activeChapterId: "",
    setData(patch: Record<string, unknown>) { Object.assign(this.data, patch); },
  };
  return { page, state, stored };
}

test("书页遇到被删掉的本地当前故事时清缓存并继续渲染，不再报书稿加载失败", async context => {
  const env = setupPage(context, { currentStoryId: "story-deleted-1", stories: [{ id: "story-live-1" }] });
  await env.page.refreshBook(env.state, true);
  assert.equal(env.stored.get(STORY_ID_KEY), "", "stale current-story cache must be cleared");
  assert.equal(env.page.requestedStoryKey, "");
  assert.equal(env.page.data.loadError, "", "successful refresh must clear the load error");
});

test("书页显式打开不存在的书时仍拒绝加载", async context => {
  const env = setupPage(context, { currentStoryId: "story-deleted-1", explicit: true, stories: [{ id: "story-live-1" }] });
  await assert.rejects(() => env.page.refreshBook(env.state, true), /这本故事书已不可用/);
  assert.equal(env.stored.get(STORY_ID_KEY), "story-deleted-1", "explicit failure must not touch the cache");
});
