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
    webRead: async () => ({ status: "ok", title: "纯视频", chapters: [] }),
  });
  const managed = await call("owner", "inviteManage", { storyId, includePeople: true });
  assert.equal(managed.story.title, "纯视频");
  assert.deepEqual(managed.chapters.map((c) => c.id), [video]);
});

test("webBookClient retries idempotent read once on transient error and never retries write", async () => {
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
  await assert.rejects(
    clientWrite.webRead({ APPID: "wx", OPENID: "u" }, { op: "write" }),
    { code: "STORY_ACCESS_NOT_READY" },
  );
  assert.equal(writeAttempts, 1);
});
