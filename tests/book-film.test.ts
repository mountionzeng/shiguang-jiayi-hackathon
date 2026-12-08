import assert from "node:assert/strict";
import test from "node:test";
import { filmShotAt, leftSwipeFromCover, readBookFilm } from "../miniprogram/services/bookFilm";

test("switches the current shot after a seek, respects gaps, and supports films without timing", () => {
  const first = { shotNo: 3, startMs: 0, endMs: 1550 };
  const second = { shotNo: 7, startMs: 2200, endMs: 3900 };
  const third = { shotNo: 8, startMs: 3900, endMs: 5100 };
  const ranges = [first, second, third];
  assert.equal(filmShotAt(ranges, 1.549), first);
  assert.equal(filmShotAt(ranges, 1.55), null);
  assert.equal(filmShotAt(ranges, 2.2), second);
  assert.equal(filmShotAt(ranges, 3.9), third);
  assert.equal(filmShotAt(ranges, 0), first);
  assert.equal(filmShotAt([], 0), null);
});

test("uses a deliberate left swipe on the cover, rather than a tap or vertical scroll", () => {
  const start = { x: 210, y: 60 };
  assert.equal(leftSwipeFromCover(start, { x: 130, y: 72 }), true);
  assert.equal(leftSwipeFromCover(start, { x: 290, y: 72 }), false);
  assert.equal(leftSwipeFromCover(start, { x: 210, y: 72 }), false);
  assert.equal(leftSwipeFromCover(start, { x: 120, y: 160 }), false);
});

test("empty books never get a video source", async () => {
  const calls: unknown[] = [];
  Object.assign(globalThis, { wx: { cloud: { callFunction: async (call: unknown) => {
    calls.push(call);
    return { result: { film: null } };
  } } } });
  assert.equal(await readBookFilm("story-folded-plane"), null);
  assert.deepEqual(calls, [{ name: "drinkingTimeBridge", data: { action: "mailboxBookFilm", storyId: "story-folded-plane" } }]);
});

test("reads the editable state with stable shot ids, versions and capabilities", async () => {
  const calls: unknown[] = [];
  const payload = {
    film: { url: "https://film.example.com/book/1/2.mp4", exportedAt: 2, shotRanges: [
      { shotNo: 1, shotId: "stable-1", startMs: 0, endMs: 1500 },
      { shotNo: 2, shotId: "stable-2", startMs: 1500, endMs: 3000 },
    ] },
    versions: [{ createdAt: 2, durationSec: 3, shotCount: 2, editable: true },
      { createdAt: 1, durationSec: 3, shotCount: 2, editable: false }],
    draft: { storyId: 1, filmCreatedAt: 2, storyRevision: 4, shots: [
      { shotId: "stable-1", shotNo: 1, title: "开场", scriptText: "说明", videoPrompt: "推近",
        promptDraft: "画面", dialogue: "台词", sound: "风声", startMs: 0, endMs: 1500 },
    ] },
    capabilities: { canPlay: true, canEdit: true, canGenerate: true, canShare: true },
  };
  Object.assign(globalThis, { wx: { cloud: { callFunction: async (call: unknown) => { calls.push(call); return { result: payload }; } } } });
  const { readBookFilmState } = await import("../miniprogram/services/bookFilm");
  const state = await readBookFilmState("story-editable");
  assert.deepEqual(calls, [{ name: "drinkingTimeBridge", data: { action: "mailboxBookFilm", storyId: "story-editable" } }]);
  assert.deepEqual(state.capabilities, { canPlay: true, canEdit: true, canGenerate: true, canShare: true });
  assert.deepEqual(state.film?.shotRanges?.[1], { shotNo: 2, shotId: "stable-2", startMs: 1500, endMs: 3000 });
  assert.deepEqual(state.versions.map(version => version.createdAt), [2, 1]);
  assert.equal(state.draft?.shots[0]?.dialogue, "台词");
  assert.deepEqual([state.draft?.shots[0]?.startMs, state.draft?.shots[0]?.endMs], [0, 1500]);
});

test("saves edits against the exact film and revision, then reads back the checked plan", async () => {
  const calls: unknown[] = [];
  Object.assign(globalThis, { wx: { cloud: { callFunction: async (call: unknown) => {
    calls.push(call);
    return { result: { status: "ok", storyRevision: 5, plan: {
      status: "ready",
      actions: [{ kind: "picture", shotIds: ["stable-2"] }],
      changedShotIds: ["stable-2"], reusedShotIds: ["stable-1"],
      generatedMedia: ["video"], renderRequired: true, requiresQuote: true,
    } } };
  } } } });
  const { saveBookFilmEdits } = await import("../miniprogram/services/bookFilm");
  const result = await saveBookFilmEdits({ storyId: "story-editable", filmCreatedAt: 2, expectedStoryRevision: 4,
    edits: [{ shotId: "stable-2", field: "videoPrompt", value: "镜头拉远" }] });
  assert.deepEqual(calls, [{ name: "drinkingTimeBridge", data: { action: "saveBookFilmEdits", storyId: "story-editable",
    filmCreatedAt: 2, expectedStoryRevision: 4, edits: [{ shotId: "stable-2", field: "videoPrompt", value: "镜头拉远" }] } }]);
  assert.equal(result.status, "ok");
  assert.equal(result.storyRevision, 5);
  assert.equal(result.plan?.renderRequired, true);
  assert.equal(result.plan?.requiresQuote, true);
  assert.deepEqual(result.plan?.changedShotIds, ["stable-2"]);
  assert.deepEqual(result.plan?.reusedShotIds, ["stable-1"]);
});

test("never trusts a malformed draft or a non-https film source", async () => {
  Object.assign(globalThis, { wx: { cloud: { callFunction: async () => ({ result: {
    film: { url: "http://insecure.example.com/a.mp4" },
    draft: { storyId: 1, filmCreatedAt: 2, storyRevision: 4, shots: [{ shotNo: 1 }] },
    capabilities: { canPlay: true, canEdit: "yes" },
  } }) } } });
  const { readBookFilmState } = await import("../miniprogram/services/bookFilm");
  const state = await readBookFilmState("story-editable");
  assert.equal(state.film, null);
  assert.equal(state.draft, null);
  assert.deepEqual(state.capabilities, { canPlay: true, canEdit: false, canGenerate: false, canShare: false });
});

test("labels versions locally and turns a checked plan into one readable sentence", async () => {
  const { filmVersionLabel, filmUpdateNotice } = await import("../miniprogram/services/bookFilm");
  assert.match(filmVersionLabel(Date.UTC(2026, 11, 8, 3, 5)), /^\d{2}-\d{2} \d{2}:\d{2}$/);
  const base = { status: "ok" as const, storyRevision: 5 };
  assert.equal(filmUpdateNotice({ ...base, plan: {
    status: "ready", actions: [], changedShotIds: [], reusedShotIds: [], generatedMedia: [],
    renderRequired: false, requiresQuote: false } }), "已保存；这版成片不需要重新生成。");
  assert.match(filmUpdateNotice({ ...base, plan: {
    status: "ready", actions: [], changedShotIds: ["a", "b"], reusedShotIds: [], generatedMedia: ["video"],
    renderRequired: true, requiresQuote: true } }), /2 个镜头需要重新生成，确认费用后才会开始/);
  assert.equal(filmUpdateNotice({ status: "conflict", error: "分镜已在别处更新" }), "分镜已在别处更新");
  assert.equal(filmUpdateNotice({ status: "clarify", plan: {
    status: "clarify", actions: [], changedShotIds: [], reusedShotIds: [], generatedMedia: [],
    renderRequired: false, requiresQuote: false, clarification: "请先选择镜头" } }), "请先选择镜头");
});

test("asks the bridge for one named version when a version is selected", async () => {
  const calls: unknown[] = [];
  Object.assign(globalThis, { wx: { cloud: { callFunction: async (call: unknown) => {
    calls.push(call);
    return { result: { film: { url: "https://film.example.com/old.mp4", exportedAt: 125 },
      versions: [{ createdAt: 125, durationSec: 2, shotCount: 2, editable: true }],
      capabilities: { canPlay: true, canEdit: true, canGenerate: true, canShare: true } } };
  } } } });
  const { readBookFilmState } = await import("../miniprogram/services/bookFilm");
  const state = await readBookFilmState("story-demo", 125);
  assert.deepEqual(calls, [{ name: "drinkingTimeBridge", data: { action: "mailboxBookFilm", storyId: "story-demo", exportedAt: 125 } }]);
  assert.equal(state.film?.exportedAt, 125);
});
