const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { peerSubjectFor, subjectFor } = require("../cloudfunctions/storyBooks/peopleCollaboration");
const { fixture } = require("./helpers/story-access-fixture");

const sha = value => crypto.createHash("sha256").update(value).digest("hex");

function store(entries) {
  return { get: async (table, id) => entries.get(`${table}:${id}`), set: async () => {}, remove: async () => {} };
}

test("a peer subject is only derived from a verified principal, family and app chain", async () => {
  const principalId = "principal_" + "a".repeat(32);
  const familyId = "family_friend";
  const appId = "wx-original";
  const repo = store(new Map([
    [`story_principals:${principalId}`, { status: "active", familyId, accountId: "account_" + "b".repeat(24) }],
    [`families:${familyId}`, { _openid: "friend-openid", ownerAccountId: "account_" + "b".repeat(24) }],
  ]));
  const subject = await peerSubjectFor(repo, principalId, appId, appId);
  assert.equal(subject, "shiguang:" + sha("wx-original:friend-openid"));
  assert.match(subject, /^shiguang:[0-9a-f]{64}$/);
  assert.equal(subjectFor(appId, "friend-openid"), subject);

  // 换了 app 就不能折算旧身份，否则会把另一端的账号当成这位亲友。
  assert.equal(await peerSubjectFor(repo, principalId, "wx-other", appId), null);
  assert.equal(await peerSubjectFor(repo, principalId, appId, undefined), null);
});

test("an unusable identity chain returns null instead of guessing a peer", async () => {
  const principalId = "principal_" + "c".repeat(32);
  const appId = "wx-original";
  const active = { status: "active", familyId: "family_friend", accountId: "account_" + "d".repeat(24) };
  const family = { _openid: "friend-openid", ownerAccountId: "account_" + "d".repeat(24) };
  const build = (principal, fam) => store(new Map([
    [`story_principals:${principalId}`, principal], [`families:family_friend`, fam],
  ]));
  // 账号与家庭主人不一致：这条链已经不是一个可信身份。
  assert.equal(await peerSubjectFor(build(active, { ...family, ownerAccountId: "account_" + "e".repeat(24) }), principalId, appId, appId), null);
  // 家庭没有微信绑定（纯网页来的亲友）：小程序侧拿不到 subject，交给服务端待登录分支。
  assert.equal(await peerSubjectFor(build(active, { ownerAccountId: active.accountId }), principalId, appId, appId), null);
  assert.equal(await peerSubjectFor(build({ ...active, status: "revoked" }, family), principalId, appId, appId), null);
  assert.equal(await peerSubjectFor(build(undefined, family), principalId, appId, appId), null);
  assert.equal(await peerSubjectFor(build(active, family), "not-a-principal", appId, appId), null);
  assert.equal(await peerSubjectFor(build(active, family), principalId, "", appId), null);
});

test("the fixture family chain produces a stable subject for a real accepting account", async () => {
  const { repo, account } = fixture();
  const { accountId, familyId } = account("friend");
  const principalId = "principal_" + "f".repeat(32);
  await repo.set("story_principals", principalId, { status: "active", familyId, accountId });
  const subject = await peerSubjectFor(repo, principalId, "wx-original", "wx-original");
  assert.equal(subject, subjectFor("wx-original", "friend"));
  assert.equal(await peerSubjectFor(repo, principalId, "wx-original", "wx-other"), null);
});
