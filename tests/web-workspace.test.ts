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
