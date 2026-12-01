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
