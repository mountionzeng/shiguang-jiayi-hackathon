const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("local WeChat-cloud wallet no longer grants or backfills compute", () => {
  const account = read("cloudfunctions/getOpenId/account.js");
  assert.doesNotMatch(account, /WELCOME_COMPUTE_MICROS/);
  assert.doesNotMatch(account, /welcomeComputeGrantedAt =/);
  assert.doesNotMatch(account, /accountData\.computeBalanceMicros\s*=/);
  assert.match(account, /既有云文档中的 computeBalanceMicros/);
});

test("me page keeps mailbox entry, uses shared 5-gift copy, and does not promise a local 10 grant", () => {
  const wxml = read("miniprogram/pages/me/me.wxml");
  assert.match(wxml, /网页寄来的故事/);
  assert.match(wxml, /\/packages\/web-mailbox\/pages\/index\/index/);
  assert.match(wxml, /在电脑上继续/);
  assert.match(wxml, /新账号首次由网站账本赠送 5 算力/);
  assert.match(wxml, /已有账号不补发/);
  assert.match(wxml, /绑定也不会再领/);
  assert.match(wxml, /邮箱来稿码和故事电脑码不能授权钱包/);
  assert.doesNotMatch(wxml, /首次登录赠送 10 算力/);
});

test("web-login bind guidance distinguishes wallet QR from mailbox and story codes", async () => {
  const wxml = read("miniprogram/packages/web-login/pages/confirm/index.wxml");
  assert.match(wxml, /登录或绑定页/);
  assert.match(wxml, /邮箱来稿码或故事电脑码/);
  assert.match(wxml, /merge_required/);
  assert.match(wxml, /确认绑定并共用算力/);
  const ts = read("miniprogram/packages/web-login/pages/confirm/index.ts");
  assert.match(ts, /无法自动合并（merge_required）/);
  assert.match(ts, /原余额和预占都保持不变/);
  assert.match(ts, /这是邮箱来稿码，不能用来绑定或授权算力钱包/);

  let definition = {};
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Page");
  Object.defineProperty(globalThis, "Page", { configurable: true, value: (page) => { definition = page; } });
  try {
    await import("../miniprogram/packages/web-login/pages/confirm/index");
  } finally {
    if (previous) Object.defineProperty(globalThis, "Page", previous);
    else Reflect.deleteProperty(globalThis, "Page");
  }
  const page = { ...definition, data: { ...definition.data }, setData(update) { Object.assign(this.data, update); }, lookup() { throw new Error("mailbox tokens must not preview login"); }, decide() { throw new Error("mailbox tokens must not decide"); } };
  definition.onLoad.call(page, { scene: "wm_" + "A".repeat(28) });
  assert.match(page.data.error, /邮箱来稿码/);
  assert.equal(page.data.code, "");
  definition.onLoad.call(page, { scene: "wl_bad" });
  assert.match(page.data.error, /二维码无效/);
  assert.match(page.data.error, /故事电脑码不能用来绑定钱包/);
});

test("frontend billing helpers do not let the client choose subject, userId or amount", () => {
  const request = read("miniprogram/services/computeRequest.ts");
  assert.match(request, /newComputeRequestId/);
  assert.doesNotMatch(request, /subject|userId|amount/);
  const statement = read("miniprogram/services/computeStatementService.ts");
  assert.match(statement, /action: "computeStatement"/);
  assert.doesNotMatch(statement, /subject:|userId:|amountMicros:/);
  const prompt = read("miniprogram/services/computeBillingPrompt.ts");
  assert.doesNotMatch(prompt, /wx\.cloud\.callFunction/);
});
