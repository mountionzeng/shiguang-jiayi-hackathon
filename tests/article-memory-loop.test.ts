import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import ts from "typescript";

import { MAX_MEMORY_LENGTH, memoryPool, memorySegments, type MemoryContribution } from "../miniprogram/domain/biography";

const filename = resolve("miniprogram/pages/book/book.ts");
const nativeRequire = createRequire(filename);
const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

interface SetupOptions {
  selected?: string;
  accountScope?: string;
  migrationActive?: boolean;
  failAppend?: boolean;
}

function setup(options: SetupOptions = {}) {
  let selected = options.selected ?? "那一年院子里的桂花开了。";
  let accountScope = options.accountScope ?? "account-a";
  let failAppend = options.failAppend ?? false;
  const appends: MemoryContribution[] = [];
  const loadOptions: unknown[] = [];
  const appendOptions: unknown[] = [];
  const shares: unknown[] = [];
  const toasts: string[] = [];
  let resolveAppended: () => void = () => undefined;
  const appended = new Promise<void>(done => { resolveAppended = done; });

  // A room with only the owner: no family member is required for the loop to work.
  const state: any = {
    members: [{ id: "owner", name: "我", relation: "自己", avatarText: "我", role: "owner" }],
    contributions: [] as MemoryContribution[],
    ...(options.migrationActive ? { storyMigration: { status: "active" } } : {}),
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
        appendContributionRemoteFirst: async (memory: MemoryContribution, options?: unknown) => {
          appendOptions.push(options);
          appends.push(memory);
          resolveAppended();
          if (failAppend) throw new Error("云端暂时没连上");
          // Same idempotency as appendCloudContributions(): a stable id replaces, never duplicates.
          state.contributions = [...state.contributions.filter((item: MemoryContribution) => item.id !== memory.id), memory];
          return state;
        },
      };
      if (name.endsWith("/services/storySharing")) return {
        ...value,
        storySharing: { ...value.storySharing, shareExcerpt: (...args: unknown[]) => { shares.push(args); return Promise.resolve(); } },
      };
      if (name.endsWith("/services/cloudRoomStorage")) return {
        ...value,
        cachedAccountScope: () => accountScope,
      };
      return value;
    },
    wx: {
      showToast: ({ title }: { title: string }) => toasts.push(title),
      setStorageSync: () => undefined,
      getStorageSync: () => undefined,
    },
    console, setTimeout, clearTimeout,
  }, { filename });

  assert.ok(definition, "book page definition should be captured");
  const page: any = {
    ...definition,
    data: {
      ...definition.data,
      view: "chapter", editorReady: true, storyId: "story-1", editTitle: "我的第一本书",
      savedRevisionId: "rev-1", saveNotice: "", saving: false,
      protectedCopy: false, memorizingExcerpt: false,
    },
    activeChapterId: "ch-1",
    chapters: [{ id: "ch-1", title: "第一章" }],
    setData(patch: Record<string, unknown>) { Object.assign(this.data, patch); },
    editorContext: { getSelectionText({ success }: any) { success({ text: selected }); } },
  };
  return {
    page, state, appends, loadOptions, appendOptions, shares, toasts, appended,
    setSelected: (text: string) => { selected = text; },
    setAccountScope: (scope: string) => { accountScope = scope; },
    setFailAppend: (value: boolean) => { failAppend = value; },
  };
}

const plain = (text: string) => text.replace(/\s+/g, "");

test("选段入口在编辑器失焦前读选区，并落成自己的私有记忆", async () => {
  const env = setup();
  env.page.openMemorySelection();
  await env.appended;
  // openMemorySelection fires the async handler without awaiting it; let its tail settle.
  await new Promise(done => setTimeout(done, 0));
  assert.equal(env.appends.length, 1);
  const memory = env.appends[0];
  assert.equal(memory.text, "那一年院子里的桂花开了。");
  assert.equal(memory.scope, "personal");
  assert.equal(memory.visibility, "private");
  assert.equal(memory.reviewStatus, "confirmed");
  assert.equal(memory.sharedWithMemberIds, undefined, "must not name any reader");
  assert.equal(memory.relatedMemberIds, undefined, "must not name any related person");
  assert.equal(memory.authorMemberId, "owner");
  assert.match(memory.id, /^memory-[0-9]+-[0-9a-z]{4,12}$/i, "id must satisfy the cloud normalizeContributionInput contract");
  assert.equal(memory.title, "《我的第一本书·第一章》摘录");
  assert.equal(memory.storyTitle, "我的第一本书");
  assert.equal(memory.sourceArticleId, "story-1", "拆出的记忆要带上文章承载标识");
  assert.equal(memory.sourceChapterId, "ch-1", "拆出的记忆要带上章节标识");
  assert.match(String(memory.sourceBlockId), /^blk-[0-9]+-[0-9a-z]+$/, "块标识与选段稳定绑定");
  assert.equal(env.shares.length, 0, "no sharing or invitation is produced");
  assert.equal(env.toasts.some(title => title.includes("500 字")), false);
  assert.match(env.page.data.saveNotice, /已拆成自己的新记忆/);
  assert.equal(env.page.data.memorizingExcerpt, false);
  assert.ok(memoryPool(env.state.contributions).some(item => item.id === memory.id),
    "the new memory must appear in the pool used by 用选中的记忆写一段");
});

test("拆成新记忆只走 memories 视图，不拉无 view 的全量 state", async () => {
  const env = setup();
  await env.page.saveExcerptAsMemory("只读有界视图的一段。");
  assert.equal(env.appends.length, 1);
  assert.equal(JSON.stringify(env.loadOptions), JSON.stringify([{ view: "memories" }]), "读成员与记忆用有界 memories 视图");
  assert.equal(JSON.stringify(env.appendOptions), JSON.stringify([{ view: "memories" }]), "保存后回读同样用有界视图");
  assert.match(env.page.data.saveNotice, /已拆成自己的新记忆/);
});

test("没有家人、storyMigration 为 active 时仍落本地私有记忆，不误走云分享", async () => {
  const env = setup({ migrationActive: true });
  await env.page.saveExcerptAsMemory("母亲把桂花收进罐子里。");
  assert.equal(env.state.members.length, 1);
  assert.equal(env.appends.length, 1);
  assert.equal(env.appends[0].scope, "personal");
  assert.equal(env.shares.length, 0);
  assert.match(env.page.data.saveNotice, /已拆成自己的新记忆/);
});

test("同一选段重复点击不产生第二条记忆", async () => {
  const env = setup();
  await env.page.saveExcerptAsMemory("重复的一段话。");
  await env.page.saveExcerptAsMemory("重复的一段话。");
  assert.equal(env.appends.length, 2);
  assert.equal(env.appends[0].id, env.appends[1].id, "stable id for the same selection");
  assert.equal(env.state.contributions.length, 1);
});

test("超过 500 字的选段切成一条多段记忆，原文不丢字", async () => {
  const text = Array.from({ length: 60 }, (_, index) => `第${index + 1}句院子里的桂花开了，母亲在灶前忙着。`).join("");
  assert.ok(Array.from(text).length > MAX_MEMORY_LENGTH);
  const env = setup({ selected: text });
  const parts: string[] = env.page.excerptSegments(text);
  assert.ok(parts.length > 1);
  assert.ok(parts.every(part => Array.from(part).length <= MAX_MEMORY_LENGTH));
  assert.equal(plain(parts.join("")), plain(text), "no character is dropped when splitting");
  await env.page.saveExcerptAsMemory(text);
  assert.equal(env.appends.length, 1, "one memory, not many");
  const memory = env.appends[0];
  assert.equal(memorySegments(memory).length, parts.length);
  assert.ok(memorySegments(memory).every(segment => Array.from(segment.text).length <= MAX_MEMORY_LENGTH));
  assert.equal(plain(memory.text), plain(memorySegments(memory).map(segment => segment.text).join("")));
  assert.equal(plain(memory.text), plain(text), "the whole selection survives in text");
  assert.match(env.page.data.saveNotice, /已拆成自己的新记忆/);
});

test("云端未确认时保留待保存记忆、不显示成功，重试仍用同一条", async () => {
  const env = setup({ failAppend: true });
  await env.page.saveExcerptAsMemory("还没确认的一段。");
  assert.doesNotMatch(env.page.data.saveNotice, /已拆成/);
  assert.match(env.page.data.saveNotice, /仍在本机/);
  assert.ok(env.page.excerptMemoryPending, "the pending memory stays on the page");
  assert.equal(env.page.excerptMemoryPending.saved, false);
  env.setFailAppend(false);
  await env.page.saveExcerptAsMemory("还没确认的一段。");
  assert.match(env.page.data.saveNotice, /已拆成自己的新记忆/);
  assert.equal(env.page.excerptMemoryPending, undefined);
  assert.equal(env.appends[0].id, env.appends[1].id);
  assert.equal(env.state.contributions.length, 1);
});

test("稳定标识按账号、故事、章节与原文区分，且不随书稿版本变化", () => {
  const env = setup();
  const text = "同一段话。";
  const key = env.page.excerptMemoryKey(text);
  assert.equal(env.page.excerptMemoryId(key), env.page.excerptMemoryId(key));
  env.page.data.savedRevisionId = "rev-2";
  assert.equal(env.page.excerptMemoryKey(text), key);
  env.page.data.storyId = "story-2";
  assert.notEqual(env.page.excerptMemoryKey(text), key);
  env.page.data.storyId = "story-1";
  env.page.activeChapterId = "ch-2";
  assert.notEqual(env.page.excerptMemoryKey(text), key);
  env.page.activeChapterId = "ch-1";
  env.setAccountScope("account-b");
  assert.notEqual(env.page.excerptMemoryKey(text), key);
  env.setAccountScope("account-a");
  assert.notEqual(env.page.excerptMemoryKey("另一段话。"), key);
});

test("空选区给出提示，不会保存空记忆", async () => {
  const env = setup({ selected: "   " });
  env.page.openMemorySelection();
  await new Promise(done => setTimeout(done, 0));
  assert.equal(env.appends.length, 0);
  assert.ok(env.toasts.some(title => title.includes("请先在正文里选中一段文字")));
});

test("选段发送与拆记忆随发送浮条一起收进 ⋯，想用才出现，不新增常驻入口", () => {
  const wxml = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  const source = readFileSync("miniprogram/pages/book/book.ts", "utf8");
  assert.equal((wxml.match(/class="send-option"/g) ?? []).length, 0, "旧发送下拉已整块移除");
  assert.doesNotMatch(wxml, /class="send-menu"/);
  assert.match(source, /actions\.push\(\{label:"发送选中的文字",action:"excerpt"\}\)/);
  assert.match(source, /actions\.push\(\{label:"拆成新记忆",action:"memory-excerpt"\}\)/);
  assert.match(source, /if \(action === "excerpt"\) \{ this\.openShareSelection\(\); return; \}/);
  assert.match(source, /if \(action === "memory-excerpt"\) \{ this\.openMemorySelection\(\); return; \}/);
  assert.match(source, /openMemorySelection\(\)/);
  assert.match(source, /saveExcerptAsMemory\(text: string\)/);
});
