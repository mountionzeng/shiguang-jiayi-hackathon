import assert from "node:assert/strict";
import test from "node:test";
import { friendlyWebError, isWebWork, webRefOf, webSyncStoryId, workPath } from "../miniprogram/services/webShelf";
import { chapterPlainText, ensureWebWorkSynced, pushChapterToWeb, readSharedWebImages } from "../miniprogram/services/webWorkSync";
import { createDemoRoomStateForTests as createInitialRoomState } from "./fixtures";

const webRef = `story-web-2-${"a".repeat(32)}`;
const syncedId = `story-websync-2-${"a".repeat(32)}`;

test("webSyncStoryId and webRefOf form a safe bijection and media route always targets webRef", () => {
  assert.equal(isWebWork(webRef), true);
  assert.equal(isWebWork(syncedId), false);
  assert.equal(webSyncStoryId(webRef), syncedId);
  assert.equal(webRefOf(syncedId), webRef);
  assert.equal(webRefOf(webRef), webRef);
  assert.equal(webRefOf("story-native-123"), "");
  assert.equal(workPath(syncedId, "media"), `/packages/web-mailbox/pages/workspace/index?ref=${encodeURIComponent(webRef)}&section=media`);
});

test("friendlyWebError hides raw CloudBase -501000 and URL stacks", () => {
  assert.equal(
    friendlyWebError(new Error("cloud.callFunction:fail Error: errCode: -501000 | https://docs.cloudbase.net/error-code/basic/FUNCTIONS_INVOCATION_FAILED")),
    "暂时无法读取这部作品，请稍后重试",
  );
  assert.equal(friendlyWebError(new Error("作品地址无效")), "作品地址无效");
});

test("ensureWebWorkSynced creates a native creative story once, deduplicates title, and pushes chapter updates", async context => {
  const room = createInitialRoomState();
  room.storyMigration = { status: "active", version: 1, pending: [] } as any;
  room.stories = [{ id: "story-existing", title: "满城", bookTitle: "满城", writingMode: "creative", memoryIds: [], version: 1, currentRevisionId: "" }] as any;
  const store = new Map<string, unknown>();
  const oldWx = (globalThis as any).wx;
  (globalThis as any).wx = {
    getStorageSync: (k: string) => store.get(k),
    setStorageSync: (k: string, v: unknown) => { store.set(k, v); },
    removeStorageSync: (k: string) => { store.delete(k); },
  };
  context.after(() => { (globalThis as any).wx = oldWx; });
  const oldApp = (globalThis as any).getApp;
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: true } });
  context.after(() => { (globalThis as any).getApp = oldApp; });

  const calls: any[] = [];
  let webVersion = 2;
  let webText = "第一段\n\n第二段";
  let writeResult: any = { status: "ok" };
  let storedState: any = structuredClone(room);
  (wx as any).cloud = {
    callFunction: async ({ name, data }: any) => {
      calls.push({ name, data });
      if (name === "getOpenId") return { result: { openid: "owner-openid", familyId: "family_owner-openid" } };
      if (name === "drinkingTimeBridge") {
        const cmd = data.command;
        if (cmd.op === "read") return { result: { status: "ok", title: "满城", chapters: [{ id: 2, title: "开场", version: webVersion }] } };
        if (cmd.op === "chapter") return { result: { status: "ok", text: webText, version: webVersion } };
        if (cmd.op === "write") {
          if (writeResult.status === "ok") { webVersion++; webText = cmd.text; }
          return { result: writeResult };
        }
        if (cmd.op === "media") return { result: { status: "ok", assets: [
          { id: "img-1", kind: "image", url: "https://example.invalid/1", label: "SH01" },
          { id: "aud-1", kind: "audio", url: "https://example.invalid/a" },
          { id: "img-1", kind: "image", url: "https://example.invalid/1", label: "SH01" },
        ] } };
      }
      if (name === "storyBooks") {
        const envelope = (s: any) => ({
          roomStateVersion: 1,
          roomName: s.roomName || "我的书房",
          protagonistName: s.protagonistName || "我",
          members: s.members || [],
          contributions: s.contributions || [],
          manuscriptRevisions: s.manuscriptRevisions || [],
          deletedStories: s.deletedStories || [],
          stories: s.stories || [],
          personalDrafts: s.personalDrafts || {},
          personalDraftSourceFingerprints: s.personalDraftSourceFingerprints || {},
          storyMigration: s.storyMigration,
        });
        if (data.action === "state") return { result: envelope(storedState) };
        if (data.action === "create") {
          assert.equal(data.storyId, syncedId);
          assert.equal(data.writingMode, "creative");
          assert.equal(data.title, "满城（网页）");
          assert.equal(data.revision.draft.chapters[0].id, "chapter-web-2");
          assert.deepEqual(data.revision.draft.chapters[0].content.map((b: any) => b.text), ["第一段", "第二段"]);
          storedState = {
            ...storedState,
            stories: [...storedState.stories, { id: data.storyId, title: data.title, bookTitle: data.revision.draft.title, writingMode: data.writingMode, memoryIds: [], version: 1, currentRevisionId: data.revision.id }],
            manuscriptRevisions: [...(storedState.manuscriptRevisions || []), data.revision],
          };
          return { result: { ok: true, storyId: data.storyId } };
        }
      }
      throw new Error(`unexpected ${name}:${data?.action}`);
    },
  };

  const first = await ensureWebWorkSynced(webRef);
  assert.deepEqual(first, { storyId: syncedId, created: true });
  const second = await ensureWebWorkSynced(webRef);
  assert.deepEqual(second, { storyId: syncedId, created: false });
  assert.equal(calls.filter(c => c.name === "storyBooks" && c.data?.action === "create").length, 1);

  assert.equal(chapterPlainText({ content: [{ text: "甲" }, { photoId: "p1" } as any, { text: "乙" }] }), "甲\n\n乙");
  // Unchanged chapter skips push.
  assert.deepEqual(await pushChapterToWeb(syncedId, { id: "chapter-web-2", content: [{ text: "第一段" }, { text: "第二段" }] }), { status: "skip" });
  // Changed chapter pushes back cleanly.
  assert.deepEqual(await pushChapterToWeb(syncedId, { id: "chapter-web-2", content: [{ text: "第一段修改" }, { text: "第二段" }] }), { status: "ok" });
  assert.equal(webText, "第一段修改\n\n第二段");
  // Conflict never throws.
  writeResult = { status: "conflict" };
  assert.deepEqual(await pushChapterToWeb(syncedId, { id: "chapter-web-2", content: [{ text: "另一处修改" }] }), { status: "conflict" });
  // Oversized text reports too_long without calling cloud.
  assert.deepEqual(await pushChapterToWeb(syncedId, { id: "chapter-web-2", content: [{ text: "字".repeat(12001) }] }), { status: "too_long" });

  // Shared web images dedupe and drop non-images.
  const shared = await readSharedWebImages(syncedId);
  assert.equal(shared.failed, false);
  assert.deepEqual(shared.images, [{ id: "img-1", url: "https://example.invalid/1", label: "SH01" }]);
});
