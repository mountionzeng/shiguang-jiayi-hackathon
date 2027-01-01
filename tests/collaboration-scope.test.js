const test = require("node:test");
const assert = require("node:assert/strict");
const { scopeForKeys, roleForPermissions, webSyncPlan } = require("../cloudfunctions/storyBooks/collaborationScope");

test("invitation keys map to the exact web scope kind and id lists", () => {
  assert.deepEqual(scopeForKeys(["chapter-web-31"]), { scopeKind: "chapters", chapterIds: [31], filmExportedAts: [] });
  assert.deepEqual(scopeForKeys(["chapter-film-1767000000000"]), { scopeKind: "films", chapterIds: [], filmExportedAts: [1767000000000] });
  assert.deepEqual(scopeForKeys(["chapter-film-1767000000000", "chapter-web-31"]),
    { scopeKind: "chapters_and_films", chapterIds: [31], filmExportedAts: [1767000000000] });
  // 顺序无关，去重后升序，和 B 端 normalizeIdList 的排序一致。
  assert.deepEqual(scopeForKeys(["chapter-web-9", "chapter-web-31", "chapter-web-9"]).chapterIds, [9, 31]);
  assert.deepEqual(scopeForKeys([31, 32].map(id => "chapter-film-" + id)).filmExportedAts, [31, 32]);
});

/* 《满城》这类没有独立章节行的故事只有一份平台发布草稿，网页侧用 40 位摘要标识，
   数字身份是 chapterId: 0。B 端 validateScopeRequest 接受 chapterIds: [0]，因此这里
   必须映射成 0 而不是当历史存档拒绝，否则这类故事永远开不了共创。 */
test("a platform draft chapter maps to chapterId 0 instead of being rejected", () => {
  const draft = "chapter-web-" + "a".repeat(40);
  assert.deepEqual(scopeForKeys([draft]), { scopeKind: "chapters", chapterIds: [0], filmExportedAts: [] });
  assert.deepEqual(scopeForKeys([draft, "chapter-film-1767000000000"]),
    { scopeKind: "chapters_and_films", chapterIds: [0], filmExportedAts: [1767000000000] });
  assert.deepEqual(scopeForKeys([draft, draft]).chapterIds, [0]);
  // 只有一份草稿的故事也能算出可同步的范围，不再是空范围。
  assert.deepEqual(webSyncPlan({ syncCollaboration: () => {} }, { copy: true }, [draft]), { ok: true, role: "author" });
});

test("keys that cannot be honestly converted are rejected instead of guessed", () => {
  assert.throws(() => scopeForKeys([]), { code: "INVALID_SCOPE", reason: "empty_scope" });
  assert.throws(() => scopeForKeys(["chapter-web-0"]), { code: "INVALID_SCOPE" });
  assert.throws(() => scopeForKeys(["chapter-film-0"]), { code: "INVALID_SCOPE" });
  assert.throws(() => scopeForKeys(["story-1"]), { code: "INVALID_SCOPE", reason: "invalid_key" });
  assert.throws(() => scopeForKeys(["chapter-web-1", 7]), { code: "INVALID_SCOPE" });
  assert.throws(() => scopeForKeys(["chapter-web-" + "d".repeat(39)]), { code: "INVALID_SCOPE", reason: "invalid_key" });
  assert.throws(() => scopeForKeys(["chapter-web-" + "e".repeat(41)]), { code: "INVALID_SCOPE", reason: "invalid_key" });
  assert.throws(() => scopeForKeys(null), { code: "INVALID_SCOPE" });
});

test("a draft chapter and numbered chapters never merge into one scope", () => {
  const draft = "chapter-web-" + "a".repeat(40);
  const mixed = () => scopeForKeys([draft, "chapter-web-31"]);
  assert.throws(mixed, { code: "INVALID_SCOPE", reason: "draft_with_chapters" });
  // 反序也一样拒绝：判据看的是组合，不是顺序。
  assert.throws(() => scopeForKeys(["chapter-web-31", draft]), { code: "INVALID_SCOPE", reason: "draft_with_chapters" });
  const plan = webSyncPlan({ syncCollaboration: () => {} }, { copy: true }, [draft, "chapter-web-31"]);
  assert.equal(plan.ok, false);
  assert.match(plan.reason, /整篇草稿/);
});

test("only author grants sync to the web, and never with an unmappable scope", () => {
  const options = { syncCollaboration: () => {} };
  assert.deepEqual(webSyncPlan(options, { copy: true }, ["chapter-web-31"]), { ok: true, role: "author" });
  assert.equal(roleForPermissions({ copy: false }), "reader");
  assert.equal(roleForPermissions(undefined), "reader");
  // 只读授权不进协作接口：否则会拿 403 read_only_grant 当流程用。
  assert.deepEqual(webSyncPlan(options, { copy: false }, ["chapter-web-31"]), { ok: false, reason: "只读授权不在网页协作范围内" });
  assert.deepEqual(webSyncPlan({}, { copy: true }, ["chapter-web-31"]), { ok: false, reason: "网页协作尚未接通" });
  const unmappable = webSyncPlan(options, { copy: true }, ["chapter-web-not-a-chapter"]);
  assert.equal(unmappable.ok, false);
  assert.match(unmappable.reason, /无法识别/);
});
