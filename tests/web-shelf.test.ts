import assert from "node:assert/strict";
import test from "node:test";
import { loadWebShelf, parseWebShelfPage, sortByRecent } from "../miniprogram/services/webShelf";

const ref = (n: number) => `story-web-${n}-${"a".repeat(32)}`;

test("parses ok pages and drops malformed refs", () => {
  const page = parseWebShelfPage({ status: "ok", nextOffset: null, books: [
    { ref: ref(1), title: "满城", updatedAt: "2026-12-27T01:00:00.000Z" },
    { ref: "bad", title: "x" }, { ref: ref(2) },
  ] });
  assert.deepEqual(page.books.map(b => [b.ref, b.title, b.updatedAt]), [
    [ref(1), "满城", "2026-12-27T01:00:00.000Z"], [ref(2), "未命名故事", ""]]);
});

test("separates unlinked, failed and genuinely empty shelves", async () => {
  assert.deepEqual(await loadWebShelf(async () => ({ status: "unlinked" })), { status: "unlinked", books: [] });
  assert.deepEqual(await loadWebShelf(async () => { throw new Error("offline"); }), { status: "error", books: [] });
  assert.deepEqual(await loadWebShelf(async () => ({ status: "disabled" })), { status: "error", books: [] });
  assert.deepEqual(await loadWebShelf(async () => ({ status: "ok", books: [], nextOffset: null })), { status: "ok", books: [] });
});

test("follows pages until the last page", async () => {
  const seen: number[] = [];
  const books = await loadWebShelf(async offset => {
    seen.push(offset);
    return offset === 0 ? { status: "ok", nextOffset: 2, books: [{ ref: ref(1), title: "a" }] }
      : { status: "ok", nextOffset: null, books: [{ ref: ref(2), title: "b" }] };
  });
  assert.deepEqual(seen, [0, 2]);
  assert.equal(books.status, "ok");
  assert.equal(books.books.length, 2);
});

test("a stalled cursor cannot replace the full shelf with a partial list", async () => {
  let calls = 0;
  const result = await loadWebShelf(async () => {
    calls++;
    return { status: "ok", nextOffset: 2, books: [{ref: ref(1)}] };
  });
  assert.equal(calls, 2);
  assert.equal(result.status, "error");
});

test("mixes sources by most recent edit, undated rows last in stable order", () => {
  const rows = [
    { id: "native-old", t: "2026-12-01T00:00:00Z" }, { id: "none-1", t: "" },
    { id: "web-new", t: "2026-12-27T00:00:00Z" }, { id: "none-2", t: "" },
    { id: "native-mid", t: "2026-12-10T00:00:00Z" },
  ];
  assert.deepEqual(sortByRecent(rows, r => r.t).map(r => r.id),
    ["web-new", "native-mid", "native-old", "none-1", "none-2"]);
});
