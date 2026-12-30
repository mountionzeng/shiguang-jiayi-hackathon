const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  mailboxBody,
  runMailbox,
} = require("../cloudfunctions/drinkingTimeBridge/mailbox");
const { subjectFor } = require("../cloudfunctions/drinkingTimeBridge/core");
const context = { APPID: "wxExample", OPENID: "owner" },
  id = "12345678-1234-1234-1234-123456789abc";
test("identity always comes from the verified context and no client fingerprint or subject is forwarded", () => {
  const b = mailboxBody(
    {
      action: "mailboxConfirm",
      code: "A".repeat(28),
      subject: "forged",
      userId: 99,
    },
    context,
  );
  assert.deepEqual(b, {
    subject: subjectFor(context.APPID, context.OPENID),
    action: "confirm",
    code: "A".repeat(28),
  });
  assert.throws(() =>
    mailboxBody({ action: "mailboxList" }, { APPID: "wxExample" }),
  );
});
test("sharing reads the owned immutable version and checks its exact text before publishing", async () => {
  const calls = [],
    checks = [];
  const result = await runMailbox(
    { action: "mailboxShare", id, fingerprint: "forged" },
    context,
    {
      post: async (path, body) => {
        calls.push(body);
        return body.action === "read"
          ? {
              document: {
                mine: true,
                title: "Paper boat",
                chapters: [{ title: "Chapter", text: "Chosen prose" }],
              },
              fingerprint: "a".repeat(64),
            }
          : { token: "link" };
      },
      moderate: async (text, openid) => {
        checks.push([text, openid]);
        return true;
      },
    },
  );
  assert.equal(result.token, "link");
  assert.equal(calls[1].fingerprint, "a".repeat(64));
  assert.deepEqual(checks, [["Paper boat\nChapter\nChosen prose", "owner"]]);
});
test("failed moderation and another person’s story never produce a friend link", async () => {
  for (const mine of [true, false]) {
    const calls = [];
    await assert.rejects(
      runMailbox({ action: "mailboxShare", id }, context, {
        post: async (_p, b) => {
          calls.push(b);
          return {
            document: { mine, title: "Title", chapters: [] },
            fingerprint: "a".repeat(64),
          };
        },
        moderate: async () => false,
      }),
    );
    assert.equal(calls.length, 1);
  }
});

test("malformed successful bridge responses do not masquerade as receipt or playable content", () => {
  const { shape } = require("../cloudfunctions/drinkingTimeBridge/mailbox");
  assert.equal(shape("confirm")("application/json", {}), "bridge_unavailable");
  assert.equal(
    shape("confirm")("text/html", { id, repeated: false }),
    "bridge_unavailable",
  );
  assert.equal(
    shape("confirm")("application/json", { id, repeated: false }),
    null,
  );
  const document = {
    id,
    title: "Story",
    mine: false,
    shared: true,
    chapters: [],
    images: [],
    media: [{ kind: "video", label: "Film", url: "javascript:bad" }],
  };
  assert.equal(
    shape("read")("application/json", { document }),
    "bridge_unavailable",
  );
  document.media[0].url = "https://www.drinkingtime.top/video.mp4";
  assert.equal(shape("read")("application/json", { document }), null);
});

test("the book film lookup and avatar upload use only the verified WeChat subject", () => {
  const { shape } = require("../cloudfunctions/drinkingTimeBridge/mailbox");
  const film = { url: "https://www.drinkingtime.top/book-film.mp4", shotRanges: [{ shotNo: 1, startMs: 0, endMs: 2000 }] };
  assert.deepEqual(mailboxBody({ action: "mailboxBookFilm", storyId: "story-paper", userId: 2 }, context),
    { storyId: "story-paper", action: "bookFilm", subject: subjectFor(context.APPID, context.OPENID) });
  assert.equal(shape("bookFilm")("application/json", { film }), null);
  assert.equal(shape("bookFilm")("application/json", { film: null }), null);
  assert.equal(shape("bookFilm")("application/json", { film: { ...film, shotRanges: [{ shotNo: 1, startMs: 20, endMs: 10 }] } }), "bridge_unavailable");
  assert.equal(mailboxBody({ action: "mailboxAvatar", id, base64: "A".repeat(24), token: "a".repeat(43) }, context).action, "avatar");
  assert.throws(() => mailboxBody({ action: "mailboxAvatar", id, base64: "A".repeat(50000) }, context));
});

test("native collaboration clip requests carry a receipt and a clip, with identity only from WeChat", () => {
  const { shape } = require("../cloudfunctions/drinkingTimeBridge/mailbox");
  const thread = "87654321-1234-4234-8234-123456789abc", token = "a".repeat(43), clip = "primary:paper";
  assert.deepEqual(mailboxBody({ action: "mailboxVideoClip", id, token, thread, clip, userId: 33, subject: "forged" }, context),
    { action: "videoClip", subject: subjectFor(context.APPID, context.OPENID), id, token, thread, clip });
  assert.throws(() => mailboxBody({ action: "mailboxVideoClip", id, token, thread: "other", clip }, context));
  const url = `https://www.drinkingtime.top/api/collaboration-clips/native/token.${"a".repeat(64)}`;
  assert.equal(shape("videoClip")("application/json", { url }), null);
  assert.equal(shape("videoClip")("application/json", { url: null }), null);
  assert.equal(shape("videoClip")("application/json", { url: "https://www.drinkingtime.top/api/videos/take-1.mp4" }), "bridge_unavailable");
  const tracks = [{ id: thread, authorName: "Friend", clips: [{ id: clip, change: "updated", startMs: 100, endMs: 200 }] }];
  assert.equal(shape("videoReview")("application/json", { joined: true, tracks }), null);
  tracks[0].clips[0].endMs = 0;
  assert.equal(shape("videoReview")("application/json", { joined: true, tracks }), "bridge_unavailable");
});

test("saved-book source versions are bound to the receipt and expose only the consented projection", async () => {
  const storyId = `story-received-${id}-${"a".repeat(44)}`;
  const baseline = "b".repeat(64), current = "c".repeat(64);
  const original = {
    id, title: "Story", mine: false, shared: true,
    chapters: [{ title: "Published chapter", text: "Visible text", secret: "Private text" }],
    images: [], media: [],
    sourceVersion: { baseline, current, secret: "Private source id" },
  };
  const request = { action: "mailboxSavedBook", storyId, view: "source", subject: "forged" };
  const post = (document) => async (_path, body, validate) => {
    assert.deepEqual(body, { action: "savedBook", storyId, view: "source", subject: subjectFor(context.APPID, context.OPENID) });
    const response = { document };
    if (validate("application/json", response)) throw new Error("invalid response");
    return response;
  };
  const result = await runMailbox(request, context, { post: post(original) });
  assert.deepEqual(result.document.sourceVersion, { baseline, current });
  assert.deepEqual(result.document.chapters, [{ title: "Published chapter", text: "Visible text" }]);
  assert.doesNotMatch(JSON.stringify(result), /Private/);
  for (const document of [
    { ...original, shared: false }, { ...original, sourceVersion: undefined },
    { ...original, id: "98765432-1234-4234-8234-123456789abc" },
  ]) await assert.rejects(runMailbox(request, context, { post: post(document) }));
});

test("sharing a video with its storyboard checks the exact proof's text before returning the card", async () => {
  const proof = "a".repeat(30) + "." + "b".repeat(64);
  const film = { url: "https://example.test/shared.mp4", storyboard: [{ title: "第 1 镜", text: "桥边的风。" }] };
  for (const card of [{ action: "mailboxShareFilm", id }, { action: "mailboxShareBookFilm", storyId: "story-one", exportedAt: 10 }]) {
    const calls = [], reviews = [];
    const post = async (_path, body, validate) => {
      calls.push(body);
      const result = body.action === "readSharedFilm" ? { film } : { proof };
      assert.equal(validate("application/json", result), null);
      return result;
    };
    assert.deepEqual(await runMailbox({ ...card, withStoryboard: true }, context, {
      post, moderate: async (...args) => { reviews.push(args); return true; },
    }), { proof });
    assert.equal(calls[0].withStoryboard, true);
    assert.deepEqual(calls[1], { action: "readSharedFilm", proof, subject: subjectFor(context.APPID, context.OPENID) });
    assert.deepEqual(reviews, [["第 1 镜\n桥边的风。", context.OPENID, "分享视频分镜", context]]);
    await assert.rejects(runMailbox({ ...card, withStoryboard: true }, context, { post, moderate: async () => false }), /CONTENT_REJECTED/);
  }
  assert.throws(() => mailboxBody({ action: "mailboxShareFilm", id, withStoryboard: "true" }, context));
  const emptyPost = async (_path, body) => body.action === "readSharedFilm" ? { film: { url: film.url } } : { proof };
  const moderate = async () => assert.fail("a film without storyboard text needs no additional review");
  for (const option of [undefined, true]) {
    assert.deepEqual(await runMailbox({ action: "mailboxShareFilm", id, withStoryboard: option }, context, { post: emptyPost, moderate }), { proof });
  }
});

test("the film proof exposes only storyboard titles and text and preserves separate save permission", async () => {
  const proof = "a".repeat(30) + "." + "b".repeat(64);
  const url = "https://example.test/shared.mp4";
  const storyboard = [{ title: "分镜", text: "跟随人物穿过树林。", privateNotes: "Private" }];
  const request = { action: "mailboxReadSharedFilm", proof, withStoryboard: true };
  const post = (snapshot) => async (_path, body, validate) => {
    assert.equal(body.withStoryboard, undefined);
    if (validate("application/json", snapshot)) throw new Error("bad film response");
    return snapshot;
  };
  const watch = await runMailbox(request, context, { post: post({ film: { url, storyboard, privateBook: "Private" } }) });
  assert.deepEqual(watch, { film: { url, storyboard: [{ title: "分镜", text: "跟随人物穿过树林。" }] } });
  assert.deepEqual(await runMailbox(request, context, { post: post({ film: { url }, saveSource: id }) }), { film: { url }, saveSource: id });
  assert.deepEqual(await runMailbox(request, context, { post: post({ film: { url } }) }), { film: { url } });
  await assert.rejects(runMailbox(request, context, { post: post({ film: { url, storyboard: [{ title: "分镜", text: 123 }] } }) }), /bad film response/);
});

test("the bridge keeps all 2,000 frozen storyboard entries within its response budget, including shot 31", async () => {
  const proof = "a".repeat(30) + "." + "b".repeat(64);
  const storyboard = Array.from({ length: 2000 }, (_, index) => ({
    title: index === 30 ? "晚风".repeat(65) : `第 ${index + 1} 镜`,
    text: `第 ${index + 1} 镜的冻结正文。`,
  }));
  const result = { film: { url: "https://example.test/shared.mp4", storyboard } };
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1024 * 1024);
  const read = async storyboard => runMailbox({ action: "mailboxReadSharedFilm", proof }, context, {
    post: async (_path, _body, validate) => {
      const response = { film: { ...result.film, storyboard } };
      const error = validate("application/json", response);
      if (error) throw new Error(error);
      return response;
    },
  });
  const received = await read(storyboard);
  assert.deepEqual(received.film.storyboard[30], storyboard[30]);
  assert.deepEqual(received.film.storyboard[1999], storyboard[1999]);
  await assert.rejects(read([...storyboard, storyboard[0]]), /bridge_unavailable/);
});

test("oversize moderation requests preserve complete Unicode text through WeChat segmentation", async () => {
  const { createTextModerator } = require("../cloudfunctions/storyBooks/moderation");
  const proof = "a".repeat(30) + "." + "b".repeat(64);
  const storyboard = [
    { title: "第 1 镜", text: "🌉".repeat(61000) },
    { title: "第 31 镜", text: "片尾正文" },
  ];
  const film = { url: "https://example.test/shared.mp4", storyboard };
  const request = { action: "mailboxShareFilm", id, withStoryboard: true };
  const post = async (_path, body, validate) => {
    const result = body.action === "readSharedFilm" ? { film } : { proof };
    assert.equal(validate("application/json", result), null);
    return result;
  };
  const checks = [], wechatSegments = [];
  const storyModerator = createTextModerator({ msgSecCheck: async ({ content }) => {
    wechatSegments.push(content);
    return { result: { suggest: "pass" } };
  } });
  const moderate = async (text, ...args) => {
    assert.ok(Buffer.byteLength(text) <= 240000);
    checks.push(text);
    return storyModerator(text, ...args);
  };
  assert.deepEqual(await runMailbox(request, context, { post, moderate }), { proof });
  assert.equal(checks.length, 2);
  assert.ok(wechatSegments.length > 24);
  assert.ok(wechatSegments.every(text => Array.from(text).length <= 2500));
  assert.equal(checks.join(""), storyboard.flatMap(({ title, text }) => [title, text]).join("\n"));
  assert.equal(wechatSegments.join(""), checks.join(""));
  let checked = 0;
  await assert.rejects(runMailbox(request, context, { post, moderate: async () => ++checked === 1 }), /CONTENT_REJECTED/);
  assert.equal(checked, 2);
});

test("film update actions forward only validated edits and job receipts", () => {
  const { shape } = require("../cloudfunctions/drinkingTimeBridge/mailbox");
  const edits = [{ shotId: "stable-1", field: "sound", value: "雨声" }];
  assert.deepEqual(
    mailboxBody({ action: "mailboxStartBookFilmUpdate", storyId: "story-paper", filmCreatedAt: 5,
      expectedStoryRevision: 2, edits, subject: "forged", userId: 9 }, context),
    { action: "startBookFilmUpdate", subject: subjectFor(context.APPID, context.OPENID),
      storyId: "story-paper", filmCreatedAt: 5, expectedStoryRevision: 2, edits });
  assert.throws(() => mailboxBody({ action: "mailboxStartBookFilmUpdate", storyId: "bad",
    filmCreatedAt: 5, expectedStoryRevision: 2, edits }, context));
  assert.throws(() => mailboxBody({ action: "mailboxStartBookFilmUpdate", storyId: "story-paper",
    filmCreatedAt: 5, expectedStoryRevision: 2, edits: [{ shotId: "stable-1", field: "unknown", value: "x" }] }, context));
  assert.deepEqual(mailboxBody({ action: "mailboxBookFilmUpdateStatus", storyId: "story-paper", jobId: id }, context),
    { action: "bookFilmUpdateStatus", subject: subjectFor(context.APPID, context.OPENID),
      storyId: "story-paper", jobId: id });
  assert.throws(() => mailboxBody({ action: "mailboxRetryBookFilmUpdate", storyId: "story-paper", jobId: "bad" }, context));
  const plan = { status: "ready", actions: [], changedShotIds: [], reusedShotIds: [],
    generatedMedia: [], renderRequired: true, requiresQuote: true };
  const job = { id, storyId: 1, baseFilmCreatedAt: 5, storyRevision: 3, fingerprint: "a".repeat(64),
    status: "awaiting_confirmation", attempt: 1, createdAt: 1, updatedAt: 2, plan };
  assert.equal(shape("startBookFilmUpdate")("application/json",
    { status: "quote_required", storyRevision: 3, plan, job }), null);
  assert.equal(shape("bookFilmUpdateStatus")("application/json", { job }), null);
  assert.equal(shape("bookFilmUpdateStatus")("application/json", { job: null }), null);
  assert.equal(shape("retryBookFilmUpdate")("application/json", { job }), null);
  assert.equal(shape("bookFilmUpdateStatus")("application/json", { job: { ...job, plan: null } }), "bridge_unavailable");
});

test("first-render state and actions accept a zero base film and stay author-scoped", () => {
  const { shape } = require("../cloudfunctions/drinkingTimeBridge/mailbox");
  assert.deepEqual(mailboxBody({ action: "mailboxStartBookFilmExport", storyId: "story-paper",
    expectedStoryRevision: 2, subject: "forged" }, context),
    { action: "startBookFilmExport", subject: subjectFor(context.APPID, context.OPENID),
      storyId: "story-paper", expectedStoryRevision: 2 });
  assert.throws(() => mailboxBody({ action: "mailboxStartBookFilmExport", storyId: "story-paper",
    expectedStoryRevision: -1 }, context));
  const plan = { status: "ready", actions: [{ kind: "timeline", shotIds: ["stable-1"] }],
    changedShotIds: ["stable-1"], reusedShotIds: [], generatedMedia: [],
    renderRequired: true, requiresQuote: false };
  const job = { id, storyId: 1, baseFilmCreatedAt: 0, storyRevision: 2, fingerprint: "a".repeat(64),
    status: "queued", stage: "queued", attempt: 1, createdAt: 1, updatedAt: 2, plan };
  assert.equal(shape("startBookFilmExport")("application/json",
    { status: "queued", storyRevision: 2, plan, job }), null);
  const draft = { storyId: 1, filmCreatedAt: 0, storyRevision: 2,
    shots: [{ shotId: "stable-1", shotNo: 1, scriptText: "说明" }] };
  assert.equal(shape("bookFilm")("application/json", { film: null, versions: [], draft,
    capabilities: { canPlay: false, canEdit: false, canGenerate: true, canShare: false } }), null);
});

test("creating a web invite requires an explicit mode and scope, and refuses to default them", () => {
  const ref = "story-web-12-" + "a".repeat(32);
  const base = { action: "mailboxWorkspace", command: { op: "createWebInvite", ref, mode: "edit", scopeKind: "full" } };
  assert.deepEqual(mailboxBody(base, context), {
    subject: subjectFor(context.APPID, context.OPENID),
    action: "workspace",
    command: { op: "createWebInvite", ref, mode: "edit", scopeKind: "full" },
  });
  // 缺 mode / 缺 scopeKind 必须整条拒绝：替调用方默认成 edit 或「全开放」都是越权。
  assert.throws(() => mailboxBody({ ...base, command: { op: "createWebInvite", ref, scopeKind: "full" } }, context));
  assert.throws(() => mailboxBody({ ...base, command: { op: "createWebInvite", ref, mode: "edit" } }, context));
  assert.throws(() => mailboxBody({ ...base, command: { op: "createWebInvite", ref, mode: "write", scopeKind: "full" } }, context));
  assert.throws(() => mailboxBody({ ...base, command: { op: "createWebInvite", ref, mode: "edit", scopeKind: "everything" } }, context));
});

test("web invite scope combinations must match the server's own rules", () => {
  const ref = "story-web-12-" + "a".repeat(32);
  const build = (command) => ({ action: "mailboxWorkspace", command: { op: "createWebInvite", ref, ...command } });
  const ok = (command) => mailboxBody(build(command), context);
  const bad = (command) => assert.throws(() => mailboxBody(build(command), context));
  // 合法组合
  ok({ mode: "view", scopeKind: "chapters", chapterIds: [31] });
  ok({ mode: "edit", scopeKind: "films", filmExportedAts: [1767000000000] });
  ok({ mode: "edit", scopeKind: "chapters_and_films", chapterIds: [0], filmExportedAts: [1767000000000] });
  // 平台发布稿 id 0 只能单独出现：B 端 selectionForScope 会判 invalid_chapter_scope。
  ok({ mode: "edit", scopeKind: "chapters", chapterIds: [0] });
  bad({ mode: "edit", scopeKind: "chapters", chapterIds: [0, 11, 12] });
  bad({ mode: "edit", scopeKind: "chapters_and_films", chapterIds: [0, 11], filmExportedAts: [1767000000000] });
  // 非法组合：full 不能带列表，chapters 不能带成片，films 不能带章节，chapters_and_films 两边都要有
  bad({ mode: "edit", scopeKind: "full", chapterIds: [31] });
  bad({ mode: "edit", scopeKind: "full", filmExportedAts: [1] });
  bad({ mode: "edit", scopeKind: "chapters", filmExportedAts: [1] });
  bad({ mode: "edit", scopeKind: "chapters", chapterIds: [] });
  bad({ mode: "edit", scopeKind: "films", chapterIds: [31] });
  bad({ mode: "edit", scopeKind: "films", filmExportedAts: [] });
  bad({ mode: "edit", scopeKind: "chapters_and_films", chapterIds: [31] });
  bad({ mode: "edit", scopeKind: "chapters_and_films", filmExportedAts: [1] });
  // 负数、非整数、超长列表一律不接受
  bad({ mode: "edit", scopeKind: "chapters", chapterIds: [-1] });
  bad({ mode: "edit", scopeKind: "chapters", chapterIds: [1.5] });
  bad({ mode: "edit", scopeKind: "chapters", chapterIds: Array.from({ length: 201 }, (_, i) => i + 1) });
  // 未声明的键不能夹带
  assert.throws(() => mailboxBody(build({ mode: "edit", scopeKind: "full", grantVersion: 9 }), context));
  // requestId 是可选的幂等号，但给了就必须是 UUID
  ok({ mode: "edit", scopeKind: "full", requestId: id });
  bad({ mode: "edit", scopeKind: "full", requestId: "not-a-uuid" });
});

test("public web invites may not ask for approval, and the bridge never downgrades the flag", () => {
  const ref = "story-web-12-" + "a".repeat(32);
  const command = { op: "createWebInvite", ref, mode: "edit", scopeKind: "films",
    filmExportedAts: [1767000000000], requireApproval: true };
  // requireApproval 会原样送到服务端，由服务端返回 approval_required_unsupported；
  // 桥接层不做任何降级改写，否则「必须审批」会被悄悄变成「无需审批」。
  assert.deepEqual(mailboxBody({ action: "mailboxWorkspace", command }, context).command, command);
  assert.throws(() => mailboxBody({ action: "mailboxWorkspace",
    command: { ...command, requireApproval: "yes" } }, context));
});

test("revoking a web invite needs a real invite id", () => {
  const ref = "story-web-12-" + "a".repeat(32);
  const command = { op: "revokeWebInvite", ref, inviteId: id };
  assert.deepEqual(mailboxBody({ action: "mailboxWorkspace", command }, context).command, command);
  assert.throws(() => mailboxBody({ action: "mailboxWorkspace",
    command: { op: "revokeWebInvite", ref } }, context));
  assert.throws(() => mailboxBody({ action: "mailboxWorkspace",
    command: { op: "revokeWebInvite", ref, inviteId: "abc" } }, context));
  // 撤销也只针对网页故事引用，不接受原生故事
  assert.throws(() => mailboxBody({ action: "mailboxWorkspace",
    command: { op: "revokeWebInvite", ref: "story-paper", inviteId: id } }, context));
});

test("a web invite receipt must carry a real on-site collaborate link", async () => {
  const ref = "story-web-12-" + "a".repeat(32);
  const command = { op: "createWebInvite", ref, mode: "edit", scopeKind: "films", filmExportedAts: [1767000000000] };
  const good = { status: "ok", id, url: `https://www.drinkingtime.top/collaborate/${id}/${"f".repeat(64)}`,
    path: `/collaborate/${id}/${"f".repeat(64)}`, title: "周末", mode: "edit", scopeKind: "films",
    grantedChapterIds: [], grantedFilmExportedAts: [1767000000000],
    hasVideoAccess: false, hasRawMaterialAccess: false };
  const run = (receipt) => runMailbox({ action: "mailboxWorkspace", command }, context, {
    post: async (_path, _body, check) => {
      const err = check("application/json", receipt);
      if (err) throw new Error(err);
      return receipt;
    },
    moderate: async () => true,
    origin: "https://www.drinkingtime.top",
  });
  // 形状合规才放行，并把可复制链接原样交给界面。
  assert.equal((await run(good)).url, good.url);
  for (const absent of [null, undefined]) {
    const empty = { ...good, scopeKind: 'full', grantedChapterIds: absent, grantedFilmExportedAts: absent };
    assert.equal((await run(empty)).url, good.url);
  }
  // 非本站域名、缺 id、章节列表类型不对、mode 不认识，都不能显示成可复制的链接。
  for (const bad of [
    { ...good, url: "https://evil.example/collaborate/" + id + "/" + "f".repeat(64) },
    { ...good, id: "nope" },
    { ...good, grantedChapterIds: "31" },
    { ...good, mode: "write" },
  ]) await assert.rejects(run(bad), /invalid_workspace/);
  // 非 ok 状态按状态码走，不需要 url：invalid/disabled 要如实回到界面，不能当成成功。
  assert.equal((await run({ status: "invalid", error: "mode_required" })).status, "invalid");
  assert.equal((await run({ status: "disabled", error: "web_invite_disabled" })).status, "disabled");
});

test("revoking a web invite returns the cleared invite id", async () => {
  const ref = "story-web-12-" + "a".repeat(32);
  const command = { op: "revokeWebInvite", ref, inviteId: id };
  const run = (receipt) => runMailbox({ action: "mailboxWorkspace", command }, context, {
    post: async (_path, _body, check) => {
      const err = check("application/json", receipt);
      if (err) throw new Error(err);
      return receipt;
    },
    moderate: async () => true,
    origin: "https://www.drinkingtime.top",
  });
  assert.equal((await run({ status: "ok", id })).id, id);
  await assert.rejects(run({ status: "ok", id: "abc" }), /invalid_workspace/);
});
