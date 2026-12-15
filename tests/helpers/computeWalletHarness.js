const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
function requireIfExists(id) { try { return require.resolve(id); } catch { return null; } }

const BILLING_MODULES = [
  "../../cloudfunctions/getOpenId/computeBilling",
  "../../cloudfunctions/chatInterview/computeBilling",
  "../../cloudfunctions/generateBiography/computeBilling",
  "../../cloudfunctions/organizeMemory/computeBilling",
  "../../cloudfunctions/personalMemory/computeBilling",
  "../../cloudfunctions/storyAudio/computeBilling",
  "../../cloudfunctions/storyImages/computeBilling",
  "../../services/story-media-worker/computeBilling",
];
const GATEWAY_MODULES = [
  "../../cloudfunctions/getOpenId/computeGateway",
  "../../cloudfunctions/chatInterview/computeGateway",
  "../../cloudfunctions/generateBiography/computeGateway",
  "../../cloudfunctions/organizeMemory/computeGateway",
  "../../cloudfunctions/personalMemory/computeGateway",
  "../../cloudfunctions/storyAudio/computeGateway",
  "../../cloudfunctions/storyImages/computeGateway",
  "../../services/story-media-worker/computeGateway",
];

function memoryLedger() {
  const posts = [];
  const reserved = new Map();
  let balance = 1_000_000_000;
  return {
    posts,
    reserved,
    async post(context, action, fields) {
      posts.push({ context, action, fields: { ...fields, ...(fields.outcome ? { outcome: { ...fields.outcome } } : {}) } });
      if (action === "reserve") {
        const key = `${(context && context.APPID) || ""}:${(context && context.OPENID) || ""}:${fields.operationId}`;
        const previous = reserved.get(key);
        if (previous && previous.requestHash !== fields.requestHash) return { outcome: "conflict" };
        if (previous) return { outcome: "replayed", status: previous.phase };
        if (balance < fields.maxCostMinor) return { outcome: "insufficient_balance", requiredMinor: fields.maxCostMinor };
        balance -= fields.maxCostMinor;
        reserved.set(key, { requestHash: fields.requestHash, phase: "reserved", maxCostMinor: fields.maxCostMinor });
        return { outcome: "reserved" };
      }
      if (action === "settle") {
        const key = `${(context && context.APPID) || ""}:${(context && context.OPENID) || ""}:${fields.operationId}`;
        const previous = reserved.get(key);
        if (!previous) return { outcome: "settled" };
        previous.phase = fields.outcome && fields.outcome.kind === "not_charged_failure" ? "released"
          : fields.outcome && fields.outcome.kind === "submission_unknown" ? "frozen"
          : "settled";
        return { outcome: previous.phase === "settled" ? "settled" : previous.phase };
      }
      throw new Error("unexpected " + action);
    },
    reset() {
      posts.length = 0;
      reserved.clear();
      balance = 1_000_000_000;
    },
  };
}

function nextRequestId() {
  return `testreq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

let uniqueBillingRunner = null;

async function withUniqueBillingId(fn) {
  if (!uniqueBillingRunner) throw new Error("compute wallet harness is not installed");
  return uniqueBillingRunner(fn);
}

function installComputeWalletForTests(options = {}) {
  process.env.SHIGUANG_COMPUTE_ENABLED = "true";
  if (!/^wx[0-9A-Za-z_-]{1,80}$/.test(String(process.env.WECHAT_APP_ID || ""))) {
    process.env.WECHAT_APP_ID = "wx1234testapp";
  }
  const operationType = options.operationType || "chatInterview";
  const ledger = memoryLedger();
  const billingMods = BILLING_MODULES.filter((id) => requireIfExists(id)).map((id) => require(id));
  const post = (context, action, fields) => ledger.post(context, action, fields);
  const defaultContext = () => ({ APPID: process.env.WECHAT_APP_ID, OPENID: "test_openid" });
  const defaultEnv = () => ({ ...process.env, SHIGUANG_COMPUTE_ENABLED: "true", WECHAT_APP_ID: process.env.WECHAT_APP_ID });
  for (const id of GATEWAY_MODULES) {
    if (!requireIfExists(id)) continue;
    require(id).postCompute = post;
  }
  for (const billing of billingMods) {
    const originalCreateScope = billing.createScope;
    billing.createScope = (seed = {}) => originalCreateScope({
      ...seed,
      operationType: seed.operationType || operationType,
      requestId: seed.requestId || seed.stableId || nextRequestId(),
      context: seed.context || defaultContext(),
      post: seed.post || post,
      holdStore: seed.holdStore || new Map(),
      env: seed.env || defaultEnv(),
    });
  }
  uniqueBillingRunner = async (fn) => {
    const env = defaultEnv();
    const requestId = nextRequestId();
    for (const billing of billingMods) {
      if (typeof billing.enterScopeForTests !== 'function') continue;
      billing.enterScopeForTests({
        operationType,
        requestId,
        stableId: requestId,
        context: defaultContext(),
        post,
        holdStore: new Map(),
        env,
      });
    }
    return fn();
  };
  test.beforeEach(() => {
    process.env.SHIGUANG_COMPUTE_ENABLED = "true";
    if (!/^wx[0-9A-Za-z_-]{1,80}$/.test(String(process.env.WECHAT_APP_ID || ""))) {
      process.env.WECHAT_APP_ID = "wx1234testapp";
    }
    ledger.reset();
    const env = defaultEnv();
    for (const billing of billingMods) {
      if (typeof billing.enterScopeForTests !== 'function') continue;
      billing.enterScopeForTests({
        operationType,
        requestId: nextRequestId(),
        context: defaultContext(),
        post,
        holdStore: new Map(),
        env,
      });
    }
  });
  test.afterEach(() => {
    for (const billing of billingMods) if (typeof billing.clearTestScopeForTests === 'function') billing.clearTestScopeForTests();
  });
  return ledger;
}

module.exports = { installComputeWalletForTests, memoryLedger, withUniqueBillingId };
