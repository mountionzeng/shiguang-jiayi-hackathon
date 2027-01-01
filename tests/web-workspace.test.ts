import test from "node:test";
import assert from "node:assert/strict";
const { runMailbox } = require("../cloudfunctions/drinkingTimeBridge/mailbox");
const { subjectFor } = require("../cloudfunctions/drinkingTimeBridge/core");
const ref = "story-web-52-" + "c".repeat(32);
const context = { APPID: "wxTest", OPENID: "owner" };
test("workspace only signs the cloud identity and rejects injected identity or rejected content", async () => {
  const sent: any[] = [];
  const bridge = {
    post: async (_: string, v: any, check: Function) => {
      sent.push(v);
      assert.equal(check("application/json", { status: "ok" }), "");
      return { status: "ok" };
    },
    moderate: async () => false,
  };
  const run = (command: any) =>
    runMailbox(
      { action: "mailboxWorkspace", command, subject: "stranger" },
      context,
      bridge,
    );
  await run({ op: "read", ref });
  assert.deepEqual(sent[0], {
    action: "workspace",
    subject: subjectFor(context.APPID, context.OPENID),
    command: { op: "read", ref },
  });
  await assert.rejects(run({ op: "read", ref, userId: 7 }));
  await assert.rejects(run({ op: "chapter", ref: "story-received-other" }));
  assert.equal(
    (await run({ op: "write", ref, text: "test", version: 1, chapterId: 5 }))
      .status,
    "rejected",
  );
  assert.equal(sent.length, 1);
  await assert.rejects(
    run({ op: "prefs", ref, field: "permissions", enabled: true }),
  );
  await assert.rejects(
    run({ op: "prefs", ref, field: "receive", enabled: "true" }),
  );
  await run({ op: "prefs", ref, threadId: "a", field: "push", enabled: false });
  assert.equal(sent[1].command.enabled, false);
});
test("sendContext is the only workspace op that may carry a native story ref and pins view fields", async () => {
  const sent: any[] = [];
  const bridge = {
    post: async (_: string, v: any, check: Function) => {
      sent.push(v);
      assert.equal(check("application/json", {
        status: "ok", linked: true, sourceKind: "native_unlinked",
        actions: { inviteCollaborate: { available: true }, webInviteLink: { available: false, reason: "网页邀请未接通" } },
      }), "");
      return { status: "ok" };
    },
    moderate: async () => true,
  };
  const run = (command: any) =>
    runMailbox({ action: "mailboxWorkspace", command }, context, bridge);
  const native = "story-demo";
  await run({ op: "sendContext", ref: native, view: "film", exportedAt: 1767000000000 });
  assert.deepEqual(sent[0].command, { op: "sendContext", ref: native, view: "film", exportedAt: 1767000000000 });
  await run({ op: "sendContext", ref: native, view: "chapter", chapterId: 10 });
  assert.deepEqual(sent[1].command, { op: "sendContext", ref: native, view: "chapter", chapterId: 10 });
  // 原生 ref 只对 sendContext 开放，其他 op 仍必须用服务端签发的 story-web-...
  await assert.rejects(run({ op: "read", ref: native }));
  await assert.rejects(run({ op: "sendContext", ref: "story-" }));
  await assert.rejects(run({ op: "sendContext", ref: native, view: "shelf" }));
  await run({ op: "sendContext", ref, view: "chapter", chapterId: 0 });
  assert.deepEqual(sent[2].command, { op: "sendContext", ref, view: "chapter", chapterId: 0 });
  for (const chapterId of [-1, 1.5, "0", Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(run({ op: "sendContext", ref, chapterId }));
  }
  await assert.rejects(run({ op: "sendContext", ref: native, exportedAt: -1 }));
  await assert.rejects(run({ op: "sendContext", ref: native, text: "正文" }));
  assert.equal(sent.length, 3);
});
test("sendContext rejects a receipt whose actions are not boolean availability", async () => {
  let checked: unknown;
  const bridge = {
    post: async (_: string, __: any, check: Function) => {
      checked = {
        bad: check("application/json", { status: "ok", linked: true, sourceKind: "web", actions: { webInviteLink: { available: "yes" } } }),
        missingLinked: check("application/json", { status: "ok", sourceKind: "web" }),
        good: check("application/json", { status: "ok", linked: true, sourceKind: "web", actions: { webInviteLink: { available: false, reason: "未接通" } } }),
      };
      return { status: "ok" };
    },
    moderate: async () => true,
  };
  await runMailbox({ action: "mailboxWorkspace", command: { op: "sendContext", ref: "story-demo" } }, context, bridge);
  assert.deepEqual(checked, { bad: "invalid_workspace", missingLinked: "invalid_workspace", good: "" });
});
test("enhanced update fields pass only in the agreed shape", async () => {
  let checked: any;
  // 真实 updates 回执的根上是 preferences / letters / tracks（不是 updates）。
  const person = (over: any = {}) => ({ threadId: "9f1c8e7a-1234-4234-8234-123456789abc", authorName: "小陈", scopeKind: "chapters", hasVideoAccess: false, hasRawMaterialAccess: false, ...over });
  const letter = (over: any = {}) => ({ threadId: "9f1c8e7a-1234-4234-8234-123456789abc", entryId: "entry-a", authorName: "小陈", savedAt: "2026-12-30T10:00:00.000Z", joined: false, changes: [{ kind: "videos" }], ...over });
  const body = (over: any = {}) => ({ status: "ok", preferences: [person()], letters: [letter(over)], tracks: [] });
  const bridge = {
    post: async (_: string, __: any, check: Function) => {
      checked = {
        // 增强字段可以缺省（旧服务端），但出现时必须是约定类型。
        plain: check("application/json", body()),
        withFacts: check("application/json", body({ summary: "缩短了第 2 镜", contentTypes: ["video", "text"] })),
        noChanges: check("application/json", body({ changes: undefined })),
        badSummary: check("application/json", body({ summary: 12 })),
        badType: check("application/json", body({ contentTypes: ["story"] })),
        badChanges: check("application/json", body({ changes: [{ kind: 1 }] })),
        // 少一个集合就等于把「对方改了」当成「没人改」，必须整条拒绝而不是静默显示成空。
        missingLetters: check("application/json", { status: "ok", preferences: [person()], tracks: [] }),
        missingPreferences: check("application/json", { status: "ok", letters: [letter()], tracks: [] }),
        softScope: check("application/json", { status: "ok", preferences: [person({ scopeKind: 1 })], letters: [letter()], tracks: [] }),
      };
      return { status: "ok" };
    },
    moderate: async () => true,
  };
  await runMailbox({ action: "mailboxWorkspace", command: { op: "updates", ref } }, context, bridge);
  assert.deepEqual(checked, {
    plain: "", withFacts: "", noChanges: "",
    badSummary: "invalid_workspace", badType: "invalid_workspace", badChanges: "invalid_workspace",
    missingLetters: "invalid_workspace", missingPreferences: "invalid_workspace", softScope: "invalid_workspace",
  });
});
test("enhanced video review fields pass only in the agreed shape", async () => {
  const track = "9f1c8e7a-1234-4234-8234-123456789abc";
  let checked: any;
  // 真实 review 回执给的是这一封回信的逐章对比。
  const chapter = (over: any = {}) => ({ id: 10, localId: 10, title: "周五傍晚", before: "旧", after: "新", ...over });
  // B 端 describe() 的逐镜事实：number/start/duration 必是有限数，included/change 可选布尔。
  const shot = (over: any = {}) => ({ number: 2, start: 1.5, duration: 2, included: true, change: true, ...over });
  const timeline = (over: any = {}) => ({ mine: [shot()], friend: [shot({ duration: 1 })], removed: [3], ...over });
  const body = (over: any = {}, timelineOver?: any) => ({ status: "ok", authorName: "小陈", savedAt: "2026-12-30T10:00:00.000Z", chapters: [chapter(over)], timeline: timeline(timelineOver) });
  const reviewShape = (result: any) =>
    Array.isArray(result?.chapters) && result.chapters.every((c: any) => c && Number.isSafeInteger(c.id) &&
      (c.before === undefined || typeof c.before === "string") && (c.after === undefined || typeof c.after === "string"));
  const bridge = {
    post: async (_: string, __: any, check: Function) => {
      checked = {
        plain: check("application/json", body()),
        removed: check("application/json", body({ after: undefined, removed: true })),
        badId: check("application/json", { status: "ok", chapters: [chapter({ id: "10" })] }),
        badText: check("application/json", { status: "ok", chapters: [chapter({ after: 7 })] }),
        badShape: check("application/json", { status: "ok", chapters: {} }),
        // 好友镜头对照：旧服务端可缺省；出现时必须是 B 端 describe() 的逐镜事实。
        noTimeline: check("application/json", { status: "ok", chapters: [chapter()] }),
        timelineFacts: check("application/json", body()),
        badShotNumber: check("application/json", body({}, { mine: [shot({ number: "2" })], friend: [], removed: [] })),
        badShotDuration: check("application/json", body({}, { mine: [], friend: [shot({ duration: null })], removed: [] })),
        missingFriendShots: check("application/json", body({}, { mine: [], friend: undefined, removed: [] })),
        badRemoved: check("application/json", body({}, { mine: [], friend: [], removed: [0] })),
      };
      return { status: "ok" };
    },
    moderate: async () => true,
  };
  await runMailbox({ action: "mailboxWorkspace", command: { op: "review", ref } }, context, bridge);
  assert.deepEqual(checked, {
    plain: "", removed: "", noTimeline: "", timelineFacts: "",
    badId: "invalid_workspace", badText: "invalid_workspace", badShape: "invalid_workspace",
    badShotNumber: "invalid_workspace", badShotDuration: "invalid_workspace",
    missingFriendShots: "invalid_workspace", badRemoved: "invalid_workspace",
  });
  // 同一份判据对 clips 的增强字段也成立（与上面 updates 的 tracks 同源）。
  assert.equal(reviewShape({ chapters: [chapter()] }), true);
  assert.equal(reviewShape({ chapters: [chapter({ id: 1.5 })] }), false);
});
test("local unsaved text survives a conflicting phone save and a reload", async () => {
  let page: any;
  const store = new Map();
  let version = 1,
    text = "窗边";
  (globalThis as any).Page = (definition: any) => {
    page = Object.assign(definition, {
      setData(this: any, d: any) {
        Object.assign(this.data, d);
      },
    });
  };
  (globalThis as any).wx = {
    hideShareMenu() {},
    showToast() {},
    showModal: async () => ({ confirm: true }),
    getStorageSync: (k: string) => store.get(k),
    setStorageSync: (k: string, v: any) => store.set(k, structuredClone(v)),
    removeStorageSync: (k: string) => store.delete(k),
    cloud: {
      callFunction: async ({ data: { command: c } }: any) => {
        if (c.op === "read")
          return {
            result: {
              status: "ok",
              title: "满城",
              chapters: [{ id: 4, version, title: "开场" }],
            },
          };
        if (c.op === "chapter")
          return { result: { status: "ok", text, version } };
        assert.equal(c.op, "write");
        assert.equal(c.ref, ref);
        if (c.version !== version) return { result: { status: "conflict" } };
        text = c.text;
        version++;
        return { result: { status: "ok", version } };
      },
    },
  };
  await import("../miniprogram/packages/web-mailbox/pages/workspace/index");
  page.onLoad({ ref });
  await page.refresh();
  assert.equal(page.data.body, "窗边");
  page.begin({});
  page.input({ detail: { value: "手机稿" } });
  text = "电脑修改";
  version++;
  await page.save();
  assert.equal(text, "电脑修改");
  assert.equal(page.data.latest, text);
  assert.equal(page.data.draft, "手机稿");
  assert.equal(page.data.conflict, true);
  page.setData({ editing: false, draft: "" });
  await page.refresh();
  assert.equal(page.data.draft, "手机稿");
  assert.equal(page.data.conflict, true);
  await page.save();
  assert.equal(text, "电脑修改");
  await page.reconcile();
  page.onHide();
  assert.equal(page.data.body, "");
  assert.equal(page.data.draft, "");
  await page.refresh();
  assert.equal(page.data.draft, "手机稿");
  assert.equal(page.data.conflict, false);
  page.input({ detail: { value: "手机稿和电脑修改" } });
  await page.save();
  assert.equal(store.size, 0);
  assert.equal(text, "手机稿和电脑修改");
  assert.equal(version, 3);
  await page.refresh();
  assert.equal(page.data.body, text);
  page.begin({});
  page.input({ detail: { value: "离开时仍在保存" } });
  let complete!: (value: unknown) => void;
  (globalThis as any).wx.cloud.callFunction = () =>
    new Promise((resolve) => { complete = resolve; });
  const pending = page.save();
  page.onHide();
  assert.equal(page.data.body, "");
  assert.equal(page.data.draft, "");
  assert.equal(page.data.editing, false);
  const draftKey = page.key("");
  store.set(draftKey, { text: "另一个页面的新草稿" });
  complete({ result: { status: "ok", version: 4 } });
  await pending;
  assert.equal(store.get(draftKey).text, "另一个页面的新草稿");
  (globalThis as any).wx.cloud.callFunction = async () => ({
    result: { status: "unlinked" },
  });
  await page.refresh(true);
  assert.equal(page.data.loaded, false);
  assert.equal(page.data.body, "");
  page.begin({});
  assert.equal(page.data.editing, false);
  let ended: () => void = () => {},
    destroyed = 0;
  (globalThis as any).wx.pageScrollTo = () => {};
  (globalThis as any).wx.createInnerAudioContext = () => ({
    onEnded(fn: () => void) {
      ended = fn;
    },
    onError() {},
    play() {},
    destroy() {
      destroyed++;
    },
  });
  const sound = { kind: "audio", url: "https://example.invalid/voice" };
  page.play({ currentTarget: { dataset: { file: sound } } });
  const oldEnded = ended;
  page.play({ currentTarget: { dataset: { file: sound } } });
  oldEnded();
  assert.equal(destroyed, 1);
  assert.equal(page.data.player.kind, "audio");
  page.onHide();
  assert.equal(destroyed, 2);
  assert.equal(page.data.player, null);
});
