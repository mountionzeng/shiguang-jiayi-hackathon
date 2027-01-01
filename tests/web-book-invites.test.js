const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("./helpers/story-access-fixture");
const { createStoryService } = require("../cloudfunctions/storyBooks/service");
const storyId = "story-web-1-" + "a".repeat(32),
  base = { storyId, familyId: "family_owner" };
const text = "chapter-web-1",
  video = "chapter-film-1795935931786";
test("pilot restricts both invitation endpoints even with a valid token",async()=>{
  const {call,create}=setup({peoplePilot:true,sharedReadFamilyIds:["family_owner","family_friend"]});
  const {token}=await create([video]);
  await assert.rejects(call("other","inviteAccept",{token}),{code:"STORY_ACCESS_DISABLED"});
  assert.equal((await call("friend","inviteAccept",{token})).status,"pending");
  await assert.rejects(setup({peoplePilot:true,publicRollout:true}).create([video]),{code:"STORY_ACCESS_DISABLED"});
});
function setup(extra = {}) {
  const { repo, tables, account } = fixture();
  account("owner");
  account("other");
  const friend = account("friend");
  const versions = [{ createdAt: 1795935931786, durationSec: 20 }];
  const calls = [];
  const service = createStoryService(repo, {
    accessEnabled: true,
    rulesReady: true,
    invitationsEnabled: true,
    copyReceiveEnabled: true,
    bootstrapAppId: "wx-original",
    sharedReadFamilyIds: ["family_owner"],
    approveChapterText: async () => true,
    signMedia: async () => {
      throw Error("unexpected raw media");
    },
    webRead: async (ctx, cmd) => {
      assert.equal(ctx.OPENID, "owner");
      if (cmd.ref !== storyId) return { status: "invalid" };
      const row = { title: "一", id: 1, version: 3 };
      if (cmd.op === "sendContext") return { status: "ok", linked: true, ref: storyId, scopes: { films: versions } };
      calls.push(cmd.op);
      return cmd.op === "read"
        ? { status: "ok", title: "满城", chapters: [row] }
        : { status: "ok", ...row, text: "正文" };
    },
    webFilm: async (ctx, id, stamp = versions[0].createdAt) => ({
      versions,
      film: {
        exportedAt: stamp,
        url: "https://test.invalid/" + stamp,
        storyboard: ["private"],
      },
    }),
    ...extra,
  });
  const call = (who, action, data = {}) =>
    service({ APPID: "wx-original", OPENID: who }, { action, ...data });
  const create = (chapterIds, opts = {}) =>
    call("owner", "inviteCreate", {
      ...base,
      chapterIds,
      permissions: { read: true },
      ...opts,
    });
  return { call, create, versions, calls, tables, friend };
}
test("web invitation binds one verified applicant and only the selected export", async () => {
  const { call, create, versions, calls, tables } = setup();
  const manage = () =>
    call("owner", "inviteManage", { storyId, includePeople: true });
  assert.deepEqual(
    (await manage()).chapters.map((c) => c.id),
    [text, video],
  );
  const { token, invitationId } = await create([video]);
  const applicant = await call("friend", "inviteAccept", { token });
  assert.equal(applicant.status, "pending");
  assert.equal(
    (await manage()).invitations[0].applicants[0].verificationCode,
    "",
  );
  await call("other", "inviteAccept", { token });
  await assert.rejects(call("friend", "sharedRead", base));
  const approve = {
    ...base,
    invitationId,
    applicantId: applicant.applicantId,
    verificationCode: applicant.verificationCode,
    decision: "approve",
  };
  await assert.rejects(
    call("owner", "inviteDecide", { ...approve, verificationCode: "wrong" }),
  );
  await call("owner", "inviteDecide", approve);
  const shelf = async () =>
    (await call("friend", "friendLetters", { includeBooks: true })).sharedBooks;
  assert.equal((await shelf())[0].storyId, storyId);
  await assert.rejects(call("other", "inviteAccept", { token }));
  await assert.rejects(
    call("friend", "sharedRead", { ...base, chapterIds: [text] }),
  );
  versions.unshift({ createdAt: 1798378191742, durationSec: 20 });
  const result = await call("friend", "sharedRead", base);
  assert.deepEqual(
    result.chapters.map((c) => c.filmUrl),
    ["https://test.invalid/1795935931786"],
  );
  assert.equal(calls.includes("chapter"), false);
  assert.doesNotMatch(JSON.stringify(result), /private|1798378191742|正文/);
  await call("owner", "inviteSetAccess", {
    ...base,
    invitationId,
    chapterIds: [text],
    permissions: { read: true },
  });
  const read = await call("friend", "sharedRead", base);
  assert.equal(read.chapters[0].content[0].text, "正文");
  assert.equal(read.capabilities.copy, false);
  assert.doesNotMatch(JSON.stringify(read), /https:/);
  await call("owner", "inviteRevoke", { ...base, invitationId });
  assert.deepEqual(await shelf(), []);
  await assert.rejects(call("friend", "sharedRead", base));
  assert.equal(tables.has("stories:family_owner_" + storyId), false);
});
test("film returns bind the retained project, recipient, version, delivery settings and live grant",async()=>{
  const ref="story-web-2-"+"b".repeat(32);
  const stamp=1798378191742;
  const {call,create}=setup({
    sharedReadFamilyIds:["family_owner","family_friend"],
    keepFilm:async()=>({ref}),
    webFilm:async(ctx,id,at)=>{
      const original=ctx.OPENID==="owner";
      assert.equal(id,original?storyId:ref);
      const createdAt=original?1795935931786:stamp;
      return {versions:[{createdAt,durationSec:12}],film:{exportedAt:at??createdAt,url:"https://test.invalid/"+createdAt,storyboard:["private"]}};
    }
  });
  const {token,invitationId}=await create([video],{permissions:{read:true,copy:true}});
  const {applicantId,verificationCode}=await call("friend","inviteAccept",{token});
  await call("owner","inviteDecide",{...base,invitationId,applicantId,verificationCode,decision:"approve"});
  const send=(fields={})=>call("friend","filmReturn",{...base,filmId:video,op:"send",exportedAt:stamp,confirmed:true,...fields});
  const prefs=(who,patch)=>call(who,"inviteSetPrefs",{...base,invitationId,prefs:patch});
  const manage=async()=>(await call("owner","inviteManage",{...base,includePeople:true})).invitations[0];
  await assert.rejects(send({ref}));
  await call("friend","keepGrantedFilm",{...base,filmId:video});
  assert.equal((await call("friend","sharedRead",base)).chapters[0].hasFilmCopy,true);
  await assert.rejects(send({confirmed:false}));
  await assert.rejects(send({exportedAt:stamp+1}));
  await prefs("owner",{receive:false});
  await assert.rejects(send());
  await prefs("owner",{receive:true});
  await prefs("friend",{push:"off"});
  await assert.rejects(send());
  await prefs("friend",{push:"ask"});
  const concurrent=await Promise.allSettled([send(),send()]);
  assert.equal(concurrent.filter(v=>v.status==="fulfilled").length,1);
  const listed=await manage(),offerId=listed.returnedFilm;
  assert.ok(offerId);
  assert.doesNotMatch(JSON.stringify(listed),/story-web-2|https:|private/);
  const view=(who="owner",op="preview")=>call(who,"filmReturn",{...base,op,offerId,invitationId});
  await assert.rejects(view("friend"));
  await assert.rejects(view("other"));
  await prefs("owner",{receive:false});
  assert.equal((await manage()).returnedFilm,undefined);
  await assert.rejects(view());
  await prefs("owner",{receive:true});
  assert.deepEqual(await view(),{url:"https://test.invalid/"+stamp});
  await view("owner","decline");
  await send();
  await assert.rejects(view());
  const next=(await manage()).returnedFilm;
  await call("owner","inviteSetAccess",{...base,invitationId,chapterIds:[video],permissions:{read:true,copy:false}});
  await assert.rejects(send());
  await assert.rejects(call("owner","filmReturn",{...base,op:"preview",offerId:next,invitationId}));
  assert.equal((await manage()).returnedFilm,undefined);
});
test("bound person alone can accept and keep a separate text draft", async () => {
  const { call, create, tables, friend } = setup();
  tables.set("family_members:family_owner_person", {
    familyId: "family_owner",
    memberId: "person",
    accountId: friend.accountId,
    name: "小李",
    relation: "朋友",
  });
  const { token } = await create([text, video], {
    targetMemberId: "person",
    permissions: { read: true, copy: true },
  });
  await assert.rejects(call("other", "inviteAccept", { token }));
  assert.equal(
    (await call("friend", "inviteAccept", { token })).status,
    "approved",
  );
  const result = await call("friend", "sharedRead", base);
  assert.equal(result.capabilities.copy, true);
  const copy = {
    sourceFamilyId: base.familyId,
    sourceStoryId: storyId,
    sourceRevisionId: result.revisionId,
    chapterIds: [text],
    requestId: "copy-test-1234",
    target: { mode: "new", storyId: "story-copy", title: "我的满城" },
  };
  await assert.rejects(
    call("friend", "copyReceive", { ...copy, chapterIds: [video] }),
  );
  await call("friend", "copyReceive", copy);
  assert.ok(tables.has("stories:family_friend_story-copy"));
  assert.doesNotMatch(JSON.stringify([...tables.values()]), /https:/);
});
test("disabled, forged and cross-story access fail closed", async () => {
  await assert.rejects(setup({ invitationsEnabled: false }).create([text]), {
    code: "STORY_ACCESS_DISABLED",
  });
  await assert.rejects(setup({ webRead: undefined }).create([text]));
  const { create } = setup();
  await assert.rejects(create(["chapter-film-1"]));
  await assert.rejects(create([text], { storyId: storyId.replace("1", "2") }));
  await assert.rejects(
    create([text], { permissions: { read: true, edit: true } }),
  );
});
test("only an author can retain a selected export and a downgrade stops new copies", async () => {
  const receipts = [];
  const { call, create, tables, friend } = setup({
    keepFilm: async (...args) => {
      receipts.push(args);
      return { ref: "story-web-2-" + "b".repeat(32) };
    },
  });
  tables.set("family_members:family_owner_person", {
    familyId: "family_owner",
    memberId: "person",
    accountId: friend.accountId,
    name: "小李",
    relation: "朋友",
  });
  const { token, invitationId } = await create([video], {
    targetMemberId: "person",
    permissions: { read: true, copy: true },
  });
  await call("friend", "inviteAccept", { token });
  const keep = (filmId = video) =>
    call("friend", "keepGrantedFilm", {
      ...base,
      filmId,
      owner: "forged",
      OPENID: "wrong",
    });
  await assert.rejects(keep("chapter-film-1798378191742"));
  await assert.rejects(keep(text));
  const read = await call("friend", "sharedRead", base);
  assert.equal(read.chapters[0].canKeepFilm, true);
  assert.equal(read.capabilities.copy, false);
  assert.match((await keep()).ref, /story-web-2/);
  await call("owner", "inviteSetAccess", {
    ...base,
    invitationId,
    chapterIds: [video],
    permissions: { read: true, copy: false },
  });
  await assert.rejects(keep());
  assert.equal(
    (await call("friend", "sharedRead", base)).chapters[0].canKeepFilm,
    false,
  );
  assert.deepEqual(receipts, [
    [
      { APPID: "wx-original", OPENID: "friend" },
      { APPID: "wx-original", OPENID: "owner" },
      storyId,
      1795935931786,
    ],
  ]);
});

test("webBook allows zero-chapter video-only works in inviteManage", async () => {
  const { call } = setup({
    webRead: async (_ctx, cmd) => cmd.op === "sendContext"
      ? { status: "ok", linked: true, ref: storyId, scopes: { films: [{ createdAt: 1795935931786, durationSec: 20 }] } }
      : { status: "ok", title: "纯视频", chapters: [] },
  });
  const managed = await call("owner", "inviteManage", { storyId, includePeople: true });
  assert.equal(managed.story.title, "纯视频");
  assert.deepEqual(managed.chapters.map((c) => c.id), [video]);
});

test("webBookClient retries a read once and never sends workspace writes under the people signature", async () => {
  const { webBookClient } = require("../cloudfunctions/storyBooks/webBookClient");
  const env = {
    STORY_WEB_PEOPLE_ENABLED: "true",
    DRINKING_TIME_BRIDGE_BASE_URL: "https://example.invalid",
    STORY_WEB_PEOPLE_SECRET: "s".repeat(32),
  };
  let readAttempts = 0;
  const clientRead = webBookClient(env, async () => {
    readAttempts++;
    if (readAttempts === 1) throw new Error("bridge_timeout");
    return { status: "ok" };
  }, 0);
  assert.deepEqual(await clientRead.webRead({ APPID: "wx", OPENID: "u" }, { op: "read" }), { status: "ok" });
  assert.equal(readAttempts, 2);

  let writeAttempts = 0;
  const clientWrite = webBookClient(env, async () => {
    writeAttempts++;
    throw new Error("bridge_timeout");
  }, 0);
  for (const op of ['write', 'createWebInvite', 'revokeWebInvite']) {
    await assert.rejects(clientWrite.webRead({ APPID: 'wx', OPENID: 'u' }, { op }), { code: 'unsupported_people_operation' });
  }
  assert.equal(clientWrite.createWebInvite, undefined);
  assert.equal(clientWrite.revokeWebInvite, undefined);
  assert.equal(writeAttempts, 0);
});

test("collaboration calls carry only verified identity and never retry scope changes", async () => {
  const { webBookClient } = require("../cloudfunctions/storyBooks/webBookClient");
  const { subjectFor } = require("../cloudfunctions/drinkingTimeBridge/core");
  const env = {
    STORY_WEB_PEOPLE_ENABLED: "true",
    DRINKING_TIME_BRIDGE_BASE_URL: "https://example.invalid",
    STORY_WEB_PEOPLE_SECRET: "s".repeat(32),
  };
  const sent = [];
  const ctx = { APPID: "wxTest", OPENID: "owner" };
  const peer = subjectFor("wxTest", "friend");
  const client = webBookClient(env, async (_base, path, body) => {
    sent.push({ path, body });
    return { status: "ok" };
  }, 0);

  await client.inspectCollaboration(ctx, storyId);
  assert.deepEqual(sent[0], { path: "/mailbox", body: { subject: subjectFor("wxTest", "owner"), action: "inspectCollaboration", storyId } });
  await client.inspectCollaboration(ctx, storyId, peer);
  assert.deepEqual(sent[1].body, { subject: subjectFor("wxTest", "owner"), action: "inspectCollaboration", storyId, peerSubject: peer });

  await client.syncCollaboration(ctx, { storyId, peerSubject: peer, invitationId: "a".repeat(64), invitationStatus: "approved", role: "author", scopeKind: "chapters_and_films", chapterIds: [31], filmExportedAts: [1767000000000] });
  assert.deepEqual(sent[2].body, { subject: subjectFor("wxTest", "owner"), action: "syncCollaboration", storyId, peerSubject: peer,
    invitationId: "a".repeat(64), invitationStatus: "approved", role: "author", scopeKind: "chapters_and_films",
    chapterIds: [31], filmExportedAts: [1767000000000], allowScopeUpdate: false });
  // 未传 chapterIds/filmExportedAts 时不得凭空补空数组，否则服务端会判 invalid_scope_combination。
  await client.syncCollaboration(ctx, { storyId, peerSubject: peer, invitationId: "b".repeat(64), invitationStatus: "approved", role: "author", scopeKind: "full" });
  assert.ok(!("chapterIds" in sent[3].body) && !("filmExportedAts" in sent[3].body));

  await client.revokeCollaboration(ctx, storyId, peer);
  assert.deepEqual(sent[4].body, { subject: subjectFor("wxTest", "owner"), action: "revokeCollaboration", storyId, peerSubject: peer });

  // 只有 inspectCollaboration 是确定性只读；改权限的调用一次失败就停，绝不重试。
  let readAttempts = 0;
  const retrying = webBookClient(env, async (_base, _path, body) => {
    if (body.action === "inspectCollaboration") { readAttempts++; if (readAttempts === 1) throw new Error("bridge_timeout"); return { status: "ok" }; }
    throw new Error("bridge_timeout");
  }, 0);
  await retrying.inspectCollaboration(ctx, storyId);
  assert.equal(readAttempts, 2);
  let syncAttempts = 0;
  const noRetry = webBookClient(env, async () => { syncAttempts++; throw new Error("bridge_timeout"); }, 0);
  await assert.rejects(noRetry.syncCollaboration(ctx, { storyId, peerSubject: peer, invitationId: "c".repeat(64), invitationStatus: "approved", role: "author", scopeKind: "full" }), { code: "STORY_ACCESS_NOT_READY" });
  assert.equal(syncAttempts, 1);
});

// —— 跨端协作同步：本地先提交、网页后通知，网页失败绝不回滚本地 ——
function syncSetup(extra = {}) {
  const recorded = [];
  const harness = setup({
    syncCollaboration: async (ctx, input) => {
      recorded.push({ kind: "sync", ctx, input });
      return { status: "ok", state: "active" };
    },
    revokeCollaboration: async (ctx, id, peer, invitationId, options = {}) => {
      recorded.push({ kind: "revoke", ctx, storyId: id, peerSubject: peer, invitationId, options });
      return { status: "ok" };
    },
    ...extra,
  });
  return { ...harness, recorded };
}
// 网页书的邀请必须先被主人批准才生效：申请 -> 批准 -> 同步。
async function approvedBy(syncHarness, chapterIds, opts = {}) {
  const { call, create } = syncHarness;
  const { token, invitationId } = await create(chapterIds, { permissions: { read: true, copy: true }, ...opts });
  const applicant = await call("friend", "inviteAccept", { token });
  assert.equal(applicant.status, "pending");
  await call("owner", "inviteDecide", { ...base, invitationId, applicantId: applicant.applicantId, verificationCode: applicant.verificationCode, decision: "approve" });
  return { invitationId };
}

test("approving an applicant syncs the verified peer and the exact scope to the web", async () => {
  const harness = syncSetup();
  const { recorded } = harness;
  await approvedBy(harness, [text, video]);
  assert.equal(recorded.length, 1);
  const { ctx, input } = recorded[0];
  // 调用身份必须是主人：subject 由云函数从可信 APPID+OPENID 派生，不接受调用方指定。
  assert.deepEqual(ctx, { APPID: "wx-original", OPENID: "owner" });
  assert.equal(input.role, "author");
  // chapter-web-1 + chapter-film-* 必须换算成 chapters_and_films，两列都不为空。
  assert.equal(input.scopeKind, "chapters_and_films");
  assert.deepEqual(input.chapterIds, [1]);
  assert.deepEqual(input.filmExportedAts, [1795935931786]);
  assert.equal(input.invitationStatus, "approved");
  assert.equal(input.grantVersion, 1);
  assert.match(input.peerSubject, /^shiguang:[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(recorded), /friend|满城|正文/);
});

test("only chapters or only films map to the exact single-list scope", async () => {
  const chapters = syncSetup();
  await approvedBy(chapters, [text]);
  assert.deepEqual(chapters.recorded[0].input.chapterIds, [1]);
  assert.equal("filmExportedAts" in chapters.recorded[0].input, false);

  const films = syncSetup();
  await approvedBy(films, [video]);
  assert.equal("chapterIds" in films.recorded[0].input, false);
  assert.deepEqual(films.recorded[0].input.filmExportedAts, [1795935931786]);
  assert.equal(films.recorded[0].input.scopeKind, "films");
});

test("a read-only grant never enters the web collaboration API", async () => {
  const { call, create, recorded } = syncSetup();
  const { token, invitationId } = await create([text], { permissions: { read: true } });
  const applicant = await call("friend", "inviteAccept", { token });
  await call("owner", "inviteDecide", { ...base, invitationId, applicantId: applicant.applicantId, verificationCode: applicant.verificationCode, decision: "approve" });
  assert.deepEqual(recorded, []);
});

test("repeat approvals sync once and revocation stops the web collaborator", async () => {
  const harness = syncSetup();
  const { call, recorded } = harness;
  const { invitationId } = await approvedBy(harness, [text]);
  assert.equal(recorded.filter(r => r.kind === "sync").length, 1);
  // 重复批准走早返回，不再重复同步。
  await call("owner", "inviteRevoke", { ...base, invitationId });
  const revoke = recorded.filter(r => r.kind === "revoke");
  assert.equal(revoke.length, 1);
  assert.deepEqual(revoke[0].ctx, { APPID: "wx-original", OPENID: "owner" });
  assert.equal(revoke[0].storyId, storyId);
  assert.equal(revoke[0].invitationId, invitationId);
  assert.match(revoke[0].peerSubject, /^shiguang:[0-9a-f]{64}$/);
});

test("changing someone's access pushes the new scope to the web with a higher version", async () => {
  const harness = syncSetup();
  const { call, recorded } = harness;
  const { invitationId } = await approvedBy(harness, [text]);
  const created = recorded[0].input;
  recorded.length = 0;
  // 从「只读」放开成「可改写」并且多给一章：范围变了，必须显式允许覆盖才生效。
  await call("owner", "inviteSetAccess", { ...base, invitationId, chapterIds: [text, video], permissions: { read: true, copy: true } });
  assert.equal(recorded.length, 1);
  const { input } = recorded[0];
  assert.equal(recorded[0].kind, "sync");
  assert.equal(input.allowScopeUpdate, true);
  assert.equal(input.scopeKind, "chapters_and_films");
  assert.deepEqual(input.chapterIds, [1]);
  assert.deepEqual(input.filmExportedAts, [1795935931786]);
  // 版本号必须严格大于建档那次，否则网页侧会当成过期请求拒绝。
  assert.ok(Number.isSafeInteger(input.grantVersion) && input.grantVersion > 0);
  if (Number.isSafeInteger(created.grantVersion))
    assert.ok(input.grantVersion > created.grantVersion, "改权后的版本号必须比建档时更高");
});

test("every further access change keeps increasing the version, never reusing one", async () => {
  const harness = syncSetup();
  const { call, recorded } = harness;
  const { invitationId } = await approvedBy(harness, [text]);
  const versions = [];
  for (const chapterIds of [[text], [text, video], [video]]) {
    recorded.length = 0;
    await call("owner", "inviteSetAccess", { ...base, invitationId, chapterIds, permissions: { read: true, copy: true } });
    assert.equal(recorded.length, 1);
    versions.push(recorded[0].input.grantVersion);
  }
  assert.equal(versions.length, 3);
  for (const version of versions) assert.ok(Number.isSafeInteger(version) && version > 0);
  // 连续改权必须一路往上：同一个版本号被复用会被判 grant_version_conflict。
  assert.ok(versions[1] > versions[0], "第二次改权的版本号要更大");
  assert.ok(versions[2] > versions[1], "第三次改权的版本号要更大");
});

test("demoting an author to a reader revokes on the web instead of shrinking the scope", async () => {
  const harness = syncSetup();
  const { call, recorded } = harness;
  const { invitationId } = await approvedBy(harness, [text]);
  recorded.length = 0;
  // 只读关系在网页侧不是「范围变小」，而是取消作者资格：必须走撤权并说明原因。
  await call("owner", "inviteSetAccess", { ...base, invitationId, permissions: { read: true } });
  const revoke = recorded.filter(r => r.kind === "revoke");
  assert.equal(revoke.length, 1);
  assert.equal(revoke[0].options.reason, "demoted_to_reader");
  assert.ok(Number.isSafeInteger(revoke[0].options.grantVersion) && revoke[0].options.grantVersion > 0);
  // 降级不是同步范围，不能同时冒出一次 sync。
  assert.equal(recorded.filter(r => r.kind === "sync").length, 0);
});

test("revoking and leaving carry their own increasing version and an honest reason", async () => {
  const revoked = syncSetup();
  const first = await approvedBy(revoked, [text]);
  revoked.recorded.length = 0;
  await revoked.call("owner", "inviteRevoke", { ...base, invitationId: first.invitationId });
  assert.equal(revoked.recorded.length, 1);
  assert.equal(revoked.recorded[0].options.reason, "revoked");
  assert.ok(Number.isSafeInteger(revoked.recorded[0].options.grantVersion));

  const left = syncSetup();
  await approvedBy(left, [text]);
  left.recorded.length = 0;
  await left.call("friend", "inviteLeave", base);
  assert.equal(left.recorded.length, 1);
  assert.equal(left.recorded[0].options.reason, "left");
  assert.ok(Number.isSafeInteger(left.recorded[0].options.grantVersion));
  // 退出也要占掉一个版本号：否则之后重新授权会撞上旧版本被判过期。
  assert.ok(left.recorded[0].options.grantVersion > 0);
});

test("withdrawing an invitation nobody accepted never calls the web", async () => {
  const { call, create, recorded } = syncSetup();
  const { token, invitationId } = await create([text], { permissions: { read: true, copy: true } });
  await call("friend", "inviteAccept", { token });
  recorded.length = 0;
  // 还停在待批准状态：本地没有协作者，网页也不该收到撤权。
  await call("owner", "inviteRevoke", { ...base, invitationId });
  assert.deepEqual(recorded, []);
});

test("the recipient leaving stops their own collaborator entry under the owner identity", async () => {
  const harness = syncSetup();
  const { call, recorded } = harness;
  await approvedBy(harness, [text]);
  recorded.length = 0;
  // 阅读页退出不带票据：只凭自己的关系反查，服务端必须仍以主人身份去停网页协作者。
  await call("friend", "inviteLeave", base);
  const revoke = recorded.filter(r => r.kind === "revoke");
  assert.equal(revoke.length, 1);
  assert.deepEqual(revoke[0].ctx, { APPID: "wx-original", OPENID: "owner" });
  assert.equal(revoke[0].storyId, storyId);
  assert.match(revoke[0].peerSubject, /^shiguang:[0-9a-f]{64}$/);
});

test("a peer who has not logged in to the web yet is skipped and never retried", async () => {
  const recorded = [];
  const harness = syncSetup({
    syncCollaboration: async (ctx, input) => {
      recorded.push(input);
      return { status: "ok", state: "pending_web_login" };
    },
  });
  const { invitationId } = await approvedBy(harness, [text], { permissions: { read: true, copy: true } });
  assert.equal(recorded.length, 1);
  // 本地授权照常生效：对方还没登录网页只影响网页那一侧，不影响他自己的书。
  assert.equal((await harness.call("friend", "sharedRead", base)).capabilities.copy, true);
  await harness.call("owner", "inviteRevoke", { ...base, invitationId });
  assert.equal(recorded.length, 1);
});

test("a platform draft chapter maps to chapterId 0 instead of being refused", async () => {
  // 《满城》这类故事在网页端没有独立章节行，只有一条平台发布草稿。
  // 它必须映射成 chapterId 0 才能真正建起协作，而不是被当成非法范围整条跳过。
  const draft = "a".repeat(40);
  const recorded = [];
  const harness = setup({
    webRead: async (ctx, cmd) => {
      if (cmd.ref !== storyId) return { status: "invalid" };
      if (cmd.op === "sendContext") return { status: "ok", linked: true, ref: storyId, scopes: { films: [] } };
      if (cmd.op === "chapter") return { status: "ok", id: 0, scope: draft + "b".repeat(24), title: "草稿", version: 1, text: "正文" };
      return { status: "ok", title: "满城", chapters: [
        { id: 0, scope: draft + "b".repeat(24), title: "草稿", version: 1 },
        { id: 1, title: "一", version: 3 },
      ] };
    },
    syncCollaboration: async (ctx, input) => { recorded.push(input); return { status: "ok" }; },
  });
  const { token, invitationId } = await harness.create(["chapter-web-" + draft], { permissions: { read: true, copy: true } });
  const applicant = await harness.call("friend", "inviteAccept", { token });
  await harness.call("owner", "inviteDecide", { ...base, invitationId, applicantId: applicant.applicantId, verificationCode: applicant.verificationCode, decision: "approve" });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].scopeKind, "chapters");
  assert.deepEqual(recorded[0].chapterIds, [0]);
  assert.equal((await harness.call("friend", "sharedRead", base)).capabilities.copy, true);
});

test("a draft chapter never merges with numbered chapters into one scope", async () => {
  // 草稿章节和具体章节语义不同，混在一起会得到一个说不清范围的关系，必须整条拒绝。
  // 两种顺序都要挡住：只挡一种，换个勾选次序就能绕过去。
  const draft = "a".repeat(40);
  for (const keys of [["chapter-web-" + draft, "chapter-web-1"], ["chapter-web-1", "chapter-web-" + draft]]) {
    const recorded = [];
    const harness = setup({
      webRead: async (ctx, cmd) => {
        if (cmd.ref !== storyId) return { status: "invalid" };
        if (cmd.op === "sendContext") return { status: "ok", linked: true, ref: storyId, scopes: { films: [] } };
        // chapterId 0 是拿 40 位摘要寻址的平台草稿，其余按数字 id 回。
        if (cmd.op === "chapter")
          return cmd.chapterId === 0
            ? { status: "ok", id: 0, scope: draft + "b".repeat(24), title: "草稿", version: 1, text: "正文" }
            : { status: "ok", id: 1, title: "一", version: 3, text: "正文" };
        return { status: "ok", title: "满城", chapters: [
          { id: 0, scope: draft + "b".repeat(24), title: "草稿", version: 1 },
          { id: 1, title: "一", version: 3 },
        ] };
      },
      syncCollaboration: async (ctx, input) => { recorded.push(input); return { status: "ok" }; },
    });
    const { token, invitationId } = await harness.create(keys, { permissions: { read: true, copy: true } });
    const applicant = await harness.call("friend", "inviteAccept", { token });
    await harness.call("owner", "inviteDecide", { ...base, invitationId, applicantId: applicant.applicantId, verificationCode: applicant.verificationCode, decision: "approve" });
    // 本地授权照常生效，只是没有被推到网页端。
    assert.deepEqual(recorded, []);
    assert.equal((await harness.call("friend", "sharedRead", base)).capabilities.copy, true);
  }
});
test("without a web people channel invitations behave exactly as before", async () => {
  const { call, create } = setup();
  const { token, invitationId } = await create([text], { permissions: { read: true, copy: true } });
  const applicant = await call("friend", "inviteAccept", { token });
  assert.equal(applicant.status, "pending");
  await call("owner", "inviteDecide", { ...base, invitationId, applicantId: applicant.applicantId, verificationCode: applicant.verificationCode, decision: "approve" });
  assert.equal((await call("friend", "sharedRead", base)).capabilities.copy, true);
});

test("the people list marks a match to an existing web collaborator and never leaks its subject", async () => {
  const inspects = [];
  const harness = setup({
    inspectCollaboration: async (ctx, storyId2) => {
      inspects.push({ ctx, storyId: storyId2 });
      return { status: "ok", linked: true, collaborators: [
        { state: "active", peerSubject: "shiguang:" + "1".repeat(64), role: "author" },
        { state: "pending_web_login", peerSubject: "shiguang:" + "2".repeat(64) },
      ] };
    },
  });
  const { invitationId } = await approvedBy(harness, [text]);
  // 批准本身不必读网页；只有打开「人物」列表时才核验一次。
  assert.deepEqual(inspects, []);
  const listed = await harness.call("owner", "inviteManage", { storyId, includePeople: true });
  // 核验用的就是主人身份与同一个故事引用。
  assert.equal(inspects.length, 1);
  assert.deepEqual(inspects[0].ctx, { APPID: "wx-original", OPENID: "owner" });
  assert.equal(inspects[0].storyId, storyId);
  const row = listed.invitations.find(inv => inv.invitationId === invitationId);
  // friend 的 subject 与 collaborators 里任何一条都不相等，因此不该误标成已协作。
  assert.equal(row.webState, undefined);
  assert.doesNotMatch(JSON.stringify(listed), /shiguang:|peerSubject/);
});

test("a web collaborator match surfaces as a display-only state on the row", async () => {
  const { subjectFor } = require("../cloudfunctions/storyBooks/peopleCollaboration");
  const harness = setup({
    inspectCollaboration: async () => ({ status: "ok", collaborators: [
      { state: "active", peerSubject: subjectFor("wx-original", "friend"), role: "author" },
    ] }),
  });
  const { invitationId } = await approvedBy(harness, [text]);
  const listed = await harness.call("owner", "inviteManage", { storyId, includePeople: true });
  const row = listed.invitations.find(inv => inv.invitationId === invitationId);
  assert.equal(row.webState, "active");
  // 只带一个状态词，不带 subject、threadId、copyRef 等任何网页侧标识。
  assert.doesNotMatch(JSON.stringify(listed), /shiguang:|threadId|copyRef|handoffId/);
});

test("an unreadable or failed web roster leaves the people list intact", async () => {
  const harness = setup({ inspectCollaboration: async () => { throw new Error("bridge_unavailable"); } });
  const { invitationId } = await approvedBy(harness, [text]);
  const listed = await harness.call("owner", "inviteManage", { storyId, includePeople: true });
  const row = listed.invitations.find(inv => inv.invitationId === invitationId);
  assert.equal(row.status, "approved");
  assert.equal(row.webState, undefined);
  assert.equal(listed.bookPeople, true);
});

test("without an inspect channel the people list is byte-for-byte what it was before", async () => {
  const harness = setup();
  const { invitationId } = await approvedBy(harness, [text]);
  const listed = await harness.call("owner", "inviteManage", { storyId, includePeople: true });
  assert.equal(listed.invitations.find(inv => inv.invitationId === invitationId).webState, undefined);
  assert.doesNotMatch(JSON.stringify(listed), /webState/);
});

// —— 同步失败的收敛：可重试的重试，不可重试的如实留痕 ——
test("a busy web collaborator is retried with the same version, not a new one", async () => {
  const attempts = [];
  const harness = syncSetup({
    syncCollaboration: async (ctx, input) => {
      attempts.push(input.grantVersion);
      if (attempts.length < 3) throw Object.assign(new Error("对方也在改，请稍后重试。"), { code: "collaboration_busy" });
      return { status: "ok", state: "active" };
    },
  });
  const { invitationId } = await approvedBy(harness, [text]);
  // 建档那一次自己带的重试不算进来，这里只看改权这一次的重试行为。
  attempts.length = 0;
  await harness.call("owner", "inviteSetAccess", { ...base, invitationId, chapterIds: [text, video], permissions: { read: true, copy: true } });
  assert.ok(attempts.length >= 2, "碰到「对方也在改」应当自动重试");
  // 重试的是同一件事，版本号必须原样复用；换个新版本重发会覆盖对方的改动。
  assert.equal(new Set(attempts.map(v => String(v))).size, 1, "重试必须沿用同一个版本号");
});

test("a conflict on the same version is reported, never silently retried", async () => {
  let calls = 0;
  const harness = syncSetup({
    syncCollaboration: async () => {
      calls++;
      throw Object.assign(new Error("同样的版本号却带了不同的范围，已拒绝。"), { code: "grant_version_conflict" });
    },
  });
  const { invitationId } = await approvedBy(harness, [text]);
  calls = 0;
  await harness.call("owner", "inviteSetAccess", { ...base, invitationId, chapterIds: [text, video], permissions: { read: true, copy: true } });
  // 同版本内容冲突是两边理解不一致，重试只会反复撞墙：只发一次，并把失败留在邀请上。
  assert.equal(calls, 1, "grant_version_conflict 不应自动重试");
  const listed = await harness.call("owner", "inviteManage", { ...base, includePeople: true });
  const row = listed.invitations.find(inv => inv.invitationId === invitationId);
  assert.equal(row?.webSync?.state, "failed");
  assert.equal(row?.webSync?.code, "grant_version_conflict");
});

test("a stale version makes us read the server watermark first, then retry above it", async () => {
  // 模拟真实服务端：它有一个比本地高得多的水位（对方在网页端先改过好几次）。
  // 本地带着旧版本号过去会被判过期，此时只能先问它现在到几了，再踩到它上面去。
  let serverWatermark = 0;
  const versions = [];
  let watermarkReads = 0;
  const harness = syncSetup({
    syncCollaboration: async (ctx, input) => {
      versions.push(input.grantVersion);
      if (!Number.isSafeInteger(input.grantVersion) || input.grantVersion <= serverWatermark)
        throw Object.assign(new Error("本次授权请求版本已过期，已拒绝覆盖更新后的协作状态。"), { code: "stale_grant_version" });
      serverWatermark = input.grantVersion;
      return { status: "ok", state: "active" };
    },
    inspectCollaboration: async () => { watermarkReads++; return { status: "ok", linked: true, grantVersion: serverWatermark, grantState: "active" }; },
  });
  const { invitationId } = await approvedBy(harness, [text]);
  // 对方在网页端把这条关系一路改到第 99 版，本地完全不知道。
  serverWatermark = 99;
  versions.length = 0;
  watermarkReads = 0;
  await harness.call("owner", "inviteSetAccess", { ...base, invitationId, chapterIds: [text, video], permissions: { read: true, copy: true } });
  assert.equal(watermarkReads, 1, "收到过期提醒后应当先去读一次网页侧水位");
  assert.equal(versions.length, 2, "读回水位后应当带着更高的版本号再试一次");
  // 抬水位要踩在服务端水位之上，不能只是本地 +1：本地才第 2 版，+1 还是追不上 99。
  assert.ok(versions[0] <= 99, `第一次应当带着追不上的旧版本号，实际 ${versions[0]}`);
  assert.ok(versions[1] > 99, `重试版本号要高于网页侧水位 99，实际 ${versions[1]}`);
});

test("a failure that leaves the web unsynced is shown on the person row", async () => {
  const harness = syncSetup({ syncCollaboration: async () => { throw Object.assign(new Error("网页作品暂时无法读取，请稍后再试"), { code: "STORY_ACCESS_NOT_READY" }); } });
  const { invitationId } = await approvedBy(harness, [text, video]);
  const listed = await harness.call("owner", "inviteManage", { ...base, includePeople: true });
  const row = listed.invitations.find(inv => inv.invitationId === invitationId);
  // 本地授权照常生效，但界面上必须看得出网页那一侧没跟上。
  assert.equal(row?.webSync?.state, "failed");
  assert.equal(typeof row?.webSync?.reason, "string");
  assert.equal((await harness.call("friend", "sharedRead", base)).capabilities.copy, true);
});

test("a successful change records that the web is in sync", async () => {
  const harness = syncSetup();
  const { invitationId } = await approvedBy(harness, [text]);
  const listed = await harness.call("owner", "inviteManage", { ...base, includePeople: true });
  const row = listed.invitations.find(inv => inv.invitationId === invitationId);
  assert.equal(row?.webSync?.state, "synced");
});

// —— 网页上已经在协作、本地却没有邀请记录的人 ——
test("a web collaborator with no local invitation is listed, read-only", async () => {
  const { subjectFor } = require("../cloudfunctions/storyBooks/peopleCollaboration");
  const harness = setup({
    inspectCollaboration: async () => ({ status: "ok", collaborators: [
      { state: "active", peerSubject: subjectFor("wx-original", "friend"), role: "author",
        authorName: "小陈", scopeKind: "full",
        grantedChapterIds: null, grantedFilmExportedAts: null,
        hasVideoAccess: true, hasRawMaterialAccess: true },
      // 这条是「在电脑上直接拉的人」：本地没有任何邀请对应。
      { state: "active", peerSubject: subjectFor("wx-original", "other"), role: "author",
        authorName: "小林", scopeKind: "chapters",
        grantedChapterIds: [31], grantedFilmExportedAts: null,
        hasVideoAccess: false, hasRawMaterialAccess: false },
    ] }),
  });
  const { invitationId } = await approvedBy(harness, [text]);
  const listed = await harness.call("owner", "inviteManage", { ...base, includePeople: true });
  // 对得上本地邀请的那条：仍是原来的 webState 标注，不进 webCollaborators，不重复报一遍。
  assert.equal(listed.invitations.find(inv => inv.invitationId === invitationId).webState, "active");
  assert.equal(listed.webCollaborators.length, 1);
  const row = listed.webCollaborators[0];
  assert.equal(row.authorName, "小林");
  assert.equal(row.scopeKind, "chapters");
  assert.deepEqual(row.grantedChapterIds, [31]);
  // 只读：绝不给一个本地不存在的 invitationId 让界面去改。
  assert.equal(row.invitationId, undefined);
  assert.equal(row.pendingWebLogin, false);
  // 只给展示信息，网页侧的身份标识一律不带出来。
  assert.doesNotMatch(JSON.stringify(listed), /shiguang:|peerSubject|threadId|handoffId|copyRef/);
});

test("a web-only collaborator can be listed even when the book has no local invitations at all", async () => {
  const { subjectFor } = require("../cloudfunctions/storyBooks/peopleCollaboration");
  const harness = setup({
    inspectCollaboration: async () => ({ status: "ok", collaborators: [
      { state: "active", peerSubject: subjectFor("wx-original", "other"), authorName: "小林",
        scopeKind: "films", grantedChapterIds: null, grantedFilmExportedAts: [1795935931786],
        hasVideoAccess: true, hasRawMaterialAccess: false },
    ] }),
  });
  const listed = await harness.call("owner", "inviteManage", { ...base, includePeople: true });
  assert.equal(listed.invitations.length, 0);
  assert.equal(listed.webCollaborators.length, 1);
  assert.equal(listed.webCollaborators[0].authorName, "小林");
});

test("a collaborator still waiting to log in is flagged, not counted as collaborating", async () => {
  const harness = setup({
    inspectCollaboration: async () => ({ status: "ok", collaborators: [
      { state: "pending_web_login", peerSubject: null, authorName: "待登录协作者", scopeKind: "full" },
    ] }),
  });
  const listed = await harness.call("owner", "inviteManage", { ...base, includePeople: true });
  assert.equal(listed.webCollaborators.length, 1);
  assert.equal(listed.webCollaborators[0].pendingWebLogin, true);
});

test("opening the people list asks the web exactly once", async () => {
  // 同一趟要算「标已协作」和「列网页上的人」，两件事必须看同一份结果：
  // 问两次既慢，又可能在两次之间网页那边刚好变了，出现自相矛盾的一屏。
  let reads = 0;
  const harness = setup({
    inspectCollaboration: async () => { reads++; return { status: "ok", collaborators: [] }; },
  });
  await approvedBy(harness, [text]);
  assert.equal(reads, 0, "批准本身不该读网页");
  await harness.call("owner", "inviteManage", { ...base, includePeople: true });
  assert.equal(reads, 1);
});

test("an unreadable web roster adds no web-only rows and leaves the list working", async () => {
  const harness = setup({ inspectCollaboration: async () => { throw new Error("bridge_unavailable"); } });
  const { invitationId } = await approvedBy(harness, [text]);
  const listed = await harness.call("owner", "inviteManage", { ...base, includePeople: true });
  assert.equal(listed.webCollaborators, undefined);
  assert.equal(listed.invitations.find(inv => inv.invitationId === invitationId).status, "approved");
});

// —— 仅指定成片：不能连原始素材与时间线一起开放 ——
test("a films-only grant exposes no chapters, no raw material and no timeline", async () => {
  const { subjectFor } = require("../cloudfunctions/storyBooks/peopleCollaboration");
  // syncSetup 自带的记录器：记 {kind, ctx, input}，不要再用 extra 覆盖它。
  const harness = syncSetup({
    inspectCollaboration: async () => ({ status: "ok", collaborators: [
      // 换一个本地没有邀请的 subject，这样它才是「只在网页上协作」的那条。
      { state: "active", peerSubject: subjectFor("wx-original", "other"), authorName: "小林",
        scopeKind: "films", grantedChapterIds: null, grantedFilmExportedAts: [1795935931786],
        hasVideoAccess: false, hasRawMaterialAccess: false },
    ] }),
  });
  const { recorded } = harness;
  await approvedBy(harness, [video]);
  const sent = recorded[0].input;
  assert.equal(sent.scopeKind, "films");
  // 只传成片那一列；章节列绝不能跟着一起传，否则网页侧会当成「章节+成片」。
  assert.equal(sent.chapterIds, undefined);
  assert.deepEqual(sent.filmExportedAts, [1795935931786]);
  // 仅指定成片：素材与时间线都不该被判成已开放。
  assert.equal(sent.hasVideoAccess, undefined);
  assert.equal(sent.hasRawMaterialAccess, undefined);
  const listed = await harness.call("owner", "inviteManage", { ...base, includePeople: true });
  assert.equal(listed.webCollaborators[0].hasVideoAccess, false);
  assert.equal(listed.webCollaborators[0].hasRawMaterialAccess, false);
  assert.equal(listed.webCollaborators[0].grantedChapterIds, null);
});

test("a chapters-and-films grant keeps both columns and claims no raw material", async () => {
  const { subjectFor } = require("../cloudfunctions/storyBooks/peopleCollaboration");
  const harness = syncSetup({
    inspectCollaboration: async () => ({ status: "ok", collaborators: [
      { state: "active", peerSubject: subjectFor("wx-original", "other"), authorName: "小林",
        scopeKind: "chapters_and_films", grantedChapterIds: [1], grantedFilmExportedAts: [1795935931786],
        hasVideoAccess: false, hasRawMaterialAccess: false },
    ] }),
  });
  const { recorded } = harness;
  await approvedBy(harness, [text, video]);
  assert.equal(recorded[0].input.scopeKind, "chapters_and_films");
  assert.deepEqual(recorded[0].input.chapterIds, [1]);
  assert.deepEqual(recorded[0].input.filmExportedAts, [1795935931786]);
  // 章节+成片仍然不等于「完整共创」：原始素材与时间线保持关闭。
  assert.equal(recorded[0].input.hasRawMaterialAccess, undefined);
  const listed = await harness.call("owner", "inviteManage", { ...base, includePeople: true });
  assert.equal(listed.webCollaborators[0].hasRawMaterialAccess, false);
  assert.deepEqual(listed.webCollaborators[0].grantedChapterIds, [1]);
});

// —— 乱序授权 / 撤权 / 重试：过期请求绝不能把已撤销或缩小的权限恢复回去 ——
/** 模拟另一条操作（撤权、缩权、更新版本）已经先在本地提交。 */
function patchLocal(tables, invitationId, patchGrant, patchInvitation) {
  for (const [key, row] of tables) {
    if (key.startsWith("story_grants:") && row.invitationId === invitationId && patchGrant)
      tables.set(key, { ...row, ...patchGrant(row) });
    if (key === `story_invitations:${invitationId}` && patchInvitation)
      tables.set(key, { ...row, ...patchInvitation(row) });
  }
}
function rowOf(harness, invitationId) {
  return harness.call("owner", "inviteManage", { ...base, includePeople: true })
    .then(listed => listed.invitations.find(inv => inv.invitationId === invitationId));
}
/** 撤销后邀请会从目录索引里摘掉，直接读存储看它身上的 webSync 留痕。 */
function inviteRow(harness, invitationId) {
  return harness.tables.get(`story_invitations:${invitationId}`);
}

test("a stale sync never resends the old grant after a later local revoke", async () => {
  let armed = false, triggered = false, syncCalls = 0;
  const harness = syncSetup({
    syncCollaboration: async (ctx, input) => {
      syncCalls++;
      if (armed && !triggered) {
        triggered = true;
        // 这条请求到网页时已经过期；本地 meanwhile 已经完成撤权。
        patchLocal(harness.tables, input.invitationId,
          row => ({ status: "revoked", version: row.version + 1 }),
          row => ({ status: "revoked" }));
        throw Object.assign(new Error("本次授权请求版本已过期"), { code: "stale_grant_version" });
      }
      return { status: "ok", state: "active" };
    },
    inspectCollaboration: async () => ({ status: "ok", linked: true, grantVersion: 99, grantState: "active" }),
  });
  const { invitationId } = await approvedBy(harness, [text]);
  syncCalls = 0;
  armed = true;
  await harness.call("owner", "inviteSetAccess", { ...base, invitationId, chapterIds: [text, video], permissions: { read: true, copy: true } });
  assert.equal(syncCalls, 1, "本地已撤权，过期请求必须整次放弃");
  const row = await rowOf(harness, invitationId);
  assert.equal(row.webSync.state, "failed");
  assert.equal(row.webSync.code, "stale_grant_version");
  assert.match(row.webSync.reason, /旧请求不再重发/);
});

test("a stale sync never restores a narrowed local scope", async () => {
  let armed = false, triggered = false, syncCalls = 0;
  const harness = syncSetup({
    syncCollaboration: async (ctx, input) => {
      syncCalls++;
      if (armed && !triggered) {
        triggered = true;
        patchLocal(harness.tables, input.invitationId,
          row => ({ scope: { ...row.scope, chapterIds: [text] } }), null);
        throw Object.assign(new Error("本次授权请求版本已过期"), { code: "stale_grant_version" });
      }
      return { status: "ok", state: "active" };
    },
    inspectCollaboration: async () => ({ status: "ok", linked: true, grantVersion: 99, grantState: "active" }),
  });
  const { invitationId } = await approvedBy(harness, [text]);
  syncCalls = 0;
  armed = true;
  await harness.call("owner", "inviteSetAccess", { ...base, invitationId, chapterIds: [text, video], permissions: { read: true, copy: true } });
  assert.equal(syncCalls, 1);
  assert.match((await rowOf(harness, invitationId)).webSync.reason, /范围已经缩小或改变/);
});

test("a stale sync is dropped when a newer local grant version already won", async () => {
  let armed = false, triggered = false, syncCalls = 0;
  const harness = syncSetup({
    syncCollaboration: async (ctx, input) => {
      syncCalls++;
      if (armed && !triggered) {
        triggered = true;
        patchLocal(harness.tables, input.invitationId, row => ({ version: row.version + 5 }), null);
        throw Object.assign(new Error("本次授权请求版本已过期"), { code: "stale_grant_version" });
      }
      return { status: "ok", state: "active" };
    },
    inspectCollaboration: async () => ({ status: "ok", linked: true, grantVersion: 99, grantState: "active" }),
  });
  const { invitationId } = await approvedBy(harness, [text]);
  syncCalls = 0;
  armed = true;
  await harness.call("owner", "inviteSetAccess", { ...base, invitationId, chapterIds: [text, video], permissions: { read: true, copy: true } });
  assert.equal(syncCalls, 1);
  assert.match((await rowOf(harness, invitationId)).webSync.reason, /已有更新的授权变更/);
});

test("a stale revoke converges without resending when the web is already revoked", async () => {
  let calls = 0;
  const harness = syncSetup({
    revokeCollaboration: async () => {
      calls++;
      throw Object.assign(new Error("撤权版本已过期"), { code: "stale_grant_version" });
    },
    inspectCollaboration: async () => ({ status: "ok", linked: true, grantVersion: 42, grantState: "revoked" }),
  });
  const { invitationId } = await approvedBy(harness, [text]);
  await harness.call("owner", "inviteRevoke", { ...base, invitationId });
  assert.equal(calls, 1, "网页端已撤销，不必再发一次");
  const row = inviteRow(harness, invitationId);
  assert.equal(row.webSync.state, "synced", "收敛完成要写回成功，不能留一个假失败");
});

test("a stale revoke is retried above the watermark without ever widening the grant", async () => {
  const versions = [];
  const harness = syncSetup({
    revokeCollaboration: async (ctx, id, peer, invitationId, options = {}) => {
      versions.push(options.grantVersion);
      if (versions.length === 1) throw Object.assign(new Error("撤权版本已过期"), { code: "stale_grant_version" });
      return { status: "ok", alreadyRevoked: false };
    },
    inspectCollaboration: async () => ({ status: "ok", linked: true, grantVersion: 42, grantState: "active" }),
  });
  const { invitationId } = await approvedBy(harness, [text]);
  harness.recorded.length = 0;
  await harness.call("owner", "inviteRevoke", { ...base, invitationId });
  assert.equal(versions.length, 2, "网页仍是 active 时要把撤权补做完");
  assert.ok(versions[1] >= 42, "重试版本不能低于网页水位，否则又会被判过期");
  assert.equal(harness.recorded.filter(r => r.kind === "sync").length, 0, "撤权重试绝不能改走授权同步");
  assert.equal(inviteRow(harness, invitationId).webSync.state, "synced");
});

test("collaboration_busy retries still reuse the original version and intent", async () => {
  const versions = [];
  const harness = syncSetup({
    syncCollaboration: async (ctx, input) => {
      versions.push(input.grantVersion);
      if (versions.length < 3) throw Object.assign(new Error("对方也在改"), { code: "collaboration_busy" });
      return { status: "ok", state: "active" };
    },
  });
  const { invitationId } = await approvedBy(harness, [text]);
  versions.length = 0;
  await harness.call("owner", "inviteSetAccess", { ...base, invitationId, chapterIds: [text], permissions: { read: true, copy: true } });
  assert.ok(versions.length >= 2);
  assert.equal(new Set(versions.map(String)).size, 1, "忙等重试沿用同一个版本号");
  assert.equal((await rowOf(harness, invitationId)).webSync.state, "synced");
});

test("scoped webBookFamilyIds decouples native invites from story-web-* pilot gating", async () => {
  const { call, create, tables } = setup({
    peoplePilot: true,
    publicRollout: true,
    webBookFamilyIds: ["family_owner", "family_friend"],
  });
  const { token } = await create([video]);
  // Allowed friend can apply to story-web-* invite
  assert.equal((await call("friend", "inviteAccept", { token })).status, "pending");
  // Out-of-scope family is rejected on story-web-* invite even when publicRollout is true
  await assert.rejects(call("other", "inviteAccept", { token }), { code: "STORY_ACCESS_DISABLED" });
  await assert.rejects(call("other", "inviteManage", { storyId, includePeople: true }), { code: "STORY_ACCESS_DISABLED" });
  // Native story invites stay open for other accounts
  const nativeId = "story-native-open-1";
  tables.set(`stories:family_other_${nativeId}`, {
    familyId: "family_other", id: nativeId, currentRevisionId: "revision-native-1",
    memoryIds: [], writingMode: "objective",
  });
  tables.set("biography_drafts:family_other_revision-native-1", {
    familyId: "family_other", id: "revision-native-1", storyId: nativeId,
    revision: {
      id: "revision-native-1", storyId: nativeId,
      draft: { title: "原生故事", chapters: [{ id: "chapter-1", title: "一", content: [{ text: "正文" }] }] },
    },
  });
  const nativeCreated = await call("other", "inviteCreate", {
    familyId: "family_other", storyId: nativeId, chapterIds: ["chapter-1"], permissions: { read: true },
  });
  assert.ok(nativeCreated.token);
  const nativeAccepted = await call("friend", "inviteAccept", { token: nativeCreated.token });
  assert.equal(nativeAccepted.status, "approved");
});
