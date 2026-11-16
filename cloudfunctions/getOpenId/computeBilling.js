// Shared by every cloud function that calls a model. Keep copies byte-identical.
const crypto = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");
const { postCompute, getComputeStatement } = require("./computeGateway");

const store = new AsyncLocalStorage();
const moduleHolds = new Map();
const OPERATION_TYPES = new Set(["chatInterview", "organizeMemory", "generateBiography", "personalMemory", "storyImages", "storyAudio"]);
const COMPUTE_UNITS_PER_YUAN = 2;
const MINOR_PER_YUAN = 1_000_000;
const DEEPSEEK_MODEL = "deepseek/deepseek-flash";
const DEEPSEEK_BASE = "https://tokenhub.tencentmaas.com/v1";
const PRICE_VERSION = "tokenhub-console-2026-09-23-estimate-v1";
const MEDIA_PRICE_SOURCE = "user-confirmed 2026-11-06, rule = cost x2";
// 1 compute unit = 1_000_000 compute micros = CNY 0.50, because the ledger
// stores yuan micros and displays minor * COMPUTE_UNITS_PER_YUAN.
// user-confirmed 2026-11-06, rule = cost x2. CNY 0.20 per image. Offline 2026-11-12.
const HY_IMAGE_V3_PER_IMAGE_UNITS = 0.4;
const HY_IMAGE_V3_PER_IMAGE_ENV = "COMPUTE_PRICE_HY_IMAGE_V3_PER_IMAGE_UNITS";
// user-confirmed 2026-11-06, rule = cost x2. CNY 0.15 per image. Not the live model.
const HY_IMAGE_V3_5_PREVIEW_PER_IMAGE_UNITS = 0.3;
const HY_IMAGE_V3_5_PREVIEW_PER_IMAGE_ENV = "COMPUTE_PRICE_HY_IMAGE_V3_5_PREVIEW_PER_IMAGE_UNITS";
// user-confirmed 2026-11-06, rule = cost x2.
// Input CNY 7.5 / 1M tokens → 15 compute units / 1M. Output CNY 17.5 / 1M → 35.
// Reserve cap is 0.10 compute units per call. "1 unit = CNY 1" is not applied.
const HY_VISION_INPUT_PER_1M_UNITS = 15;
const HY_VISION_OUTPUT_PER_1M_UNITS = 35;
const HY_VISION_RESERVE_UNITS = 0.1;
const HY_VISION_INPUT_ENV = "COMPUTE_PRICE_HY_VISION_2_0_INSTRUCT_INPUT_PER_1M_UNITS";
const HY_VISION_OUTPUT_ENV = "COMPUTE_PRICE_HY_VISION_2_0_INSTRUCT_OUTPUT_PER_1M_UNITS";
const HY_VISION_RESERVE_ENV = "COMPUTE_PRICE_HY_VISION_2_0_INSTRUCT_RESERVE_UNITS";
// user-confirmed 2026-11-06, rule = cost x2. 2.0 compute units per song.
const MUSIC_2_5_PER_SONG_UNITS = 2;
const MUSIC_2_5_PER_SONG_ENV = "COMPUTE_PRICE_MUSIC_2_5_PER_SONG_UNITS";
// user-confirmed 2026-11-06, rule = cost x2. CNY 0.80/hour × 2 = 0.027 compute units per minute.
const SEEDASR_PER_MINUTE_UNITS = 0.027;
const SEEDASR_PER_MINUTE_ENV = "COMPUTE_PRICE_VOLC_SEEDASR_PER_MINUTE_UNITS";
// captureAudio.ts starts the recorder with duration:600000. That is the only duration cap in code.
const SEEDASR_UNKNOWN_RESERVE_MINUTES = 10;
const SEEDASR_UNKNOWN_RESERVE_MINUTES_ENV = "COMPUTE_PRICE_VOLC_SEEDASR_UNKNOWN_RESERVE_MINUTES";
// user-confirmed 2026-11-06, rule = cost x2. CNY 0.3 / 10k chars × 2 = 0.006 compute units per 100 chars.
const TTS_PREMIUM_PER_100_CHARS_UNITS = 0.006;
const TTS_PREMIUM_PER_100_CHARS_ENV = "COMPUTE_PRICE_TENCENT_TTS_PREMIUM_PER_100_CHARS_UNITS";
const STATEMENT_STATUSES = new Set(["reserved", "processing", "reconciliation", "settled", "released", "exception"]);

const KNOWN_MODELS = [
  { model: DEEPSEEK_MODEL, provider: "tokenhub", billing: "token", operationTypes: ["chatInterview", "organizeMemory", "generateBiography", "personalMemory"] },
  { model: "hy-image-v3", provider: "tokenhub", billing: "call", operationTypes: ["storyImages"] },
  { model: "hy-vision-2.0-instruct", provider: "tokenhub", billing: "token", operationTypes: ["storyImages", "organizeMemory"] },
  { model: "music-2.5", provider: "302", billing: "call", operationTypes: ["storyAudio"] },
  { model: "volc.seedasr.auc", provider: "volc", billing: "call", operationTypes: ["organizeMemory"] },
  { model: "volc.bigasr.auc_turbo", provider: "volc", billing: "call", operationTypes: ["organizeMemory"] },
  { model: "tencent-tts", provider: "tencent", billing: "call", operationTypes: ["storyAudio"] },
];

function billingError(code, message) {
  return Object.assign(new Error(message), { code, definitelyNotSubmitted: true });
}
function insufficientError() {
  return billingError("INSUFFICIENT_COMPUTE", "算力不足，请先充值");
}
function unpricedError() {
  return billingError("PRICE_NOT_CONFIGURED", "该模型计费暂未配置");
}
function billingEnabled(env = activeEnv()) {
  return env.SHIGUANG_COMPUTE_ENABLED === "true";
}
function requireBillingEnabled(env = activeEnv()) {
  if (billingEnabled(env)) return;
  throw billingError("COMPUTE_DISABLED", "算力账本尚未开通，暂不能使用在线模型");
}
function walletGuarded(env = activeEnv()) {
  // Model entry points are fail-closed: a disabled switch or missing ledger
  // must not passthrough to the provider. Non-model list/status handlers do
  // not go through billAs, billCall, or instrumentFetch.
  return true;
}
let testScopeFallback = null;
function currentScope() {
  return store.getStore() || testScopeFallback;
}
function activeEnv() {
  return currentScope()?.env || process.env;
}
function enterScopeForTests(seed = {}) {
  const box = createScope(seed);
  testScopeFallback = box;
  store.enterWith(box);
  return box;
}
function clearTestScopeForTests() {
  testScopeFallback = null;
}
function createScope(seed = {}) {
  return {
    operationType: seed.operationType || null,
    requestId: seed.requestId || null,
    stableId: seed.stableId || null,
    context: seed.context || null,
    db: seed.db || null,
    post: seed.post || null,
    env: seed.env || process.env,
    holdStore: seed.holdStore || null,
  };
}
function runScope(box, fn) {
  return store.run(box, fn);
}
function noteBillingIdentity(identity, db) {
  const box = currentScope();
  if (!box || !identity) return;
  const openid = String(identity.openid || "");
  const appId = String(identity.appId || box.env?.WECHAT_APP_ID || "");
  if (/^wx[0-9A-Za-z_-]{1,80}$/.test(appId) && /^[0-9A-Za-z_-]{1,128}$/.test(openid)) {
    box.context = { APPID: appId, OPENID: openid };
  }
  if (db) box.db = db;
}
async function withStableBillingId(stableId, fn) {
  const box = currentScope();
  if (!box) return fn();
  return runScope({ ...box, stableId }, fn);
}
function contextForOpenid(openid, env = process.env) {
  const appId = String(env.WECHAT_APP_ID || "");
  if (!/^wx[0-9A-Za-z_-]{1,80}$/.test(appId) || !/^[0-9A-Za-z_-]{1,128}$/.test(String(openid || ""))) return null;
  return { APPID: appId, OPENID: String(openid) };
}
async function billAs(seed, fn) {
  const parent = currentScope();
  const env = seed.env || parent?.env || process.env;
  requireBillingEnabled(env);
  if (parent && !seed.context) return withStableBillingId(seed.stableId, fn);
  return runScope(createScope({
    operationType: seed.operationType || parent?.operationType || null,
    requestId: seed.requestId || parent?.requestId || null,
    stableId: seed.stableId || parent?.stableId || null,
    context: seed.context || parent?.context || null,
    db: seed.db || parent?.db || null,
    post: seed.post || parent?.post || null,
    env, holdStore: seed.holdStore || parent?.holdStore || null,
  }), fn);
}

function envKeySegment(value) {
  return String(value || "").trim().replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
}
function readConfiguredYuan(env, provider, model) {
  if (!provider || !model) return null;
  const keys = [
    `TEXT_PRICE_${envKeySegment(provider)}_${envKeySegment(model)}_PER_1K_YUAN`,
    `TEXT_PRICE_${envKeySegment(provider)}_PER_1K_YUAN`,
  ];
  for (const key of keys) {
    if (env[key] === undefined) continue;
    const value = Number(env[key]);
    return Number.isFinite(value) && value > 0 ? { yuanPer1k: value, source: key } : { invalid: key };
  }
  return null;
}
function providerForUrl(url) {
  try {
    const host = new URL(url).hostname;
    if (host === "tokenhub.tencentmaas.com") return "tokenhub";
    if (host === "api.302.ai") return "302";
    if (host === "openspeech.bytedance.com") return "volc";
    if (host === "tts.tencentcloudapi.com") return "tencent";
  } catch { /* unrecognised endpoints have no price */ }
  return null;
}
function peakAt(ms) {
  const date = new Date(ms + 8 * 3600_000);
  const day = date.getUTCDay();
  const hour = date.getUTCHours();
  return day > 0 && day < 6 && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18));
}
function tariffMicros(usage, peak) {
  const numerator = BigInt(usage.input - usage.cached) * BigInt(peak ? 400 : 200)
    + BigInt(usage.output) * BigInt(peak ? 1600 : 800)
    + BigInt(usage.cached) * BigInt(peak ? 8 : 4);
  const micros = Number((numerator + 99n) / 100n);
  return Number.isSafeInteger(micros) ? micros : null;
}
function microsToMinor(micros) {
  return Math.max(1, Math.ceil(micros / COMPUTE_UNITS_PER_YUAN));
}
function ceilYuanToMinor(yuan) {
  const minor = Math.ceil(yuan * MINOR_PER_YUAN);
  return Number.isSafeInteger(minor) ? minor : null;
}
function roundYuanToMinor(yuan) {
  const minor = Math.round(yuan * MINOR_PER_YUAN);
  return Number.isSafeInteger(minor) ? minor : null;
}
function messageShape(body) {
  let parsed;
  try { parsed = JSON.parse(body || ""); }
  catch { return null; }
  if (!parsed || typeof parsed !== "object") return null;
  const model = typeof parsed.model === "string" ? parsed.model : null;
  let chars = 0;
  let sawMessage = false;
  if (Array.isArray(parsed.messages)) {
    sawMessage = true;
    for (const message of parsed.messages) {
      const content = message && message.content;
      if (typeof content === "string") chars += content.length;
      else if (Array.isArray(content)) {
        for (const part of content) {
          if (typeof part === "string") chars += part.length;
          else if (part && part.type === "text") chars += String(part.text || "").length;
          else if (part && part.type === "image_url") chars += 1500;
        }
      }
    }
  }
  const requested = parsed.max_tokens;
  const maxTokens = Number.isInteger(requested) && requested > 0 ? Math.min(requested, 32000) : 8192;
  return { model, chars, maxTokens, chat: sawMessage || /\/chat\/completions$/.test(String(parsed.url || "")) };
}
function isChatUrl(url) {
  return /\/chat\/completions(?:\?|$)/.test(String(url || ""));
}
function readPositiveOverride(env, key, fallback) {
  if (!env || env[key] === undefined || env[key] === "") return fallback;
  const value = Number(env[key]);
  return Number.isFinite(value) && value > 0 ? value : null;
}
function computeUnitsToMinor(units) {
  if (!Number.isFinite(units) || units <= 0) return null;
  const micros = Math.round(units * 1_000_000);
  if (!Number.isSafeInteger(micros) || micros <= 0) return null;
  const minor = Math.ceil(micros / COMPUTE_UNITS_PER_YUAN);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}
function fixedMediaQuote({ model, provider, units, env, envKey, fallback }) {
  const price = readPositiveOverride(env, envKey, fallback);
  if (price == null) return null;
  const minor = computeUnitsToMinor(units == null ? price : price);
  if (!minor) return null;
  return {
    model, provider, source: MEDIA_PRICE_SOURCE, chat: false, maxCostMinor: minor,
    verifiedMinor() { return minor; },
  };
}
function headerValue(headers, name) {
  if (!headers) return "";
  if (typeof headers.get === "function") return String(headers.get(name) || headers.get(name.toLowerCase()) || "");
  return String(headers[name] || headers[name.toLowerCase()] || "");
}
function quoteCall({ url, body, model, headers, env, now = Date.now() }) {
  const parsed = messageShape(body);
  const resource = headerValue(headers, "X-Api-Resource-Id");
  const resolvedModel = model || parsed?.model || resource || null;
  const provider = providerForUrl(url);
  if (/\/auc\/bigmodel\/query(?:\?|$)/.test(String(url || ""))) return { observe: true, model: resolvedModel || "volc.seedasr.auc", provider: "volc" };
  if (resolvedModel === "hy-image-v3") {
    return fixedMediaQuote({ model: resolvedModel, provider: provider || "tokenhub", env, envKey: HY_IMAGE_V3_PER_IMAGE_ENV, fallback: HY_IMAGE_V3_PER_IMAGE_UNITS });
  }
  if (resolvedModel === "hy-image-v3.5-preview") {
    return fixedMediaQuote({ model: resolvedModel, provider: provider || "tokenhub", env, envKey: HY_IMAGE_V3_5_PREVIEW_PER_IMAGE_ENV, fallback: HY_IMAGE_V3_5_PREVIEW_PER_IMAGE_UNITS });
  }
  if (resolvedModel === "hy-vision-2.0-instruct") {
    const inputPer1M = readPositiveOverride(env, HY_VISION_INPUT_ENV, HY_VISION_INPUT_PER_1M_UNITS);
    const outputPer1M = readPositiveOverride(env, HY_VISION_OUTPUT_ENV, HY_VISION_OUTPUT_PER_1M_UNITS);
    const reserveUnits = readPositiveOverride(env, HY_VISION_RESERVE_ENV, HY_VISION_RESERVE_UNITS);
    if (inputPer1M == null || outputPer1M == null || reserveUnits == null) return null;
    const maxCostMinor = computeUnitsToMinor(reserveUnits);
    if (!maxCostMinor) return null;
    return {
      model: resolvedModel, provider: provider || "tokenhub", source: MEDIA_PRICE_SOURCE, chat: true, maxCostMinor,
      verifiedMinor(usage) {
        if (!usage || !Number.isSafeInteger(usage.input) || !Number.isSafeInteger(usage.output)) return null;
        return computeUnitsToMinor((usage.input * inputPer1M + usage.output * outputPer1M) / 1_000_000);
      },
    };
  }
  if (resolvedModel === "music-2.5") {
    return fixedMediaQuote({ model: resolvedModel, provider: provider || "302", env, envKey: MUSIC_2_5_PER_SONG_ENV, fallback: MUSIC_2_5_PER_SONG_UNITS });
  }
  if (resolvedModel === "volc.seedasr.auc") {
    const perMinute = readPositiveOverride(env, SEEDASR_PER_MINUTE_ENV, SEEDASR_PER_MINUTE_UNITS);
    const reserveMinutes = readPositiveOverride(env, SEEDASR_UNKNOWN_RESERVE_MINUTES_ENV, SEEDASR_UNKNOWN_RESERVE_MINUTES);
    if (perMinute == null || reserveMinutes == null) return null;
    let durationMs = null;
    try { durationMs = JSON.parse(body || "{}").durationMs; } catch { durationMs = null; }
    const known = Number.isSafeInteger(durationMs) && durationMs > 0;
    const minutes = known ? durationMs / 60_000 : reserveMinutes;
    const minor = computeUnitsToMinor(minutes * perMinute);
    if (!minor) return null;
    return {
      model: resolvedModel, provider: "volc", source: MEDIA_PRICE_SOURCE, chat: false, maxCostMinor: minor,
      deferSettle: !known,
      verifiedMinor(usage, _started, _finished, payload) {
        const duration = known ? durationMs : asrDurationMs(payload || usage);
        if (!Number.isSafeInteger(duration) || duration <= 0) return null;
        return computeUnitsToMinor((duration / 60_000) * perMinute);
      },
    };
  }
  if (resolvedModel === "tencent-tts") {
    let fields = {};
    try { fields = JSON.parse(body || "{}"); } catch { return null; }
    if (fields.FastVoiceType || fields.VoiceType === 200000000) return null;
    const per100 = readPositiveOverride(env, TTS_PREMIUM_PER_100_CHARS_ENV, TTS_PREMIUM_PER_100_CHARS_UNITS);
    if (per100 == null || !Number.isSafeInteger(fields.chars) || fields.chars <= 0) return null;
    const minor = computeUnitsToMinor(fields.chars / 100 * per100);
    if (!minor) return null;
    return {
      model: resolvedModel, provider: "tencent", source: MEDIA_PRICE_SOURCE, chat: false, maxCostMinor: minor,
      verifiedMinor() { return minor; },
    };
  }
  const configured = readConfiguredYuan(env, provider, resolvedModel);
  if (configured && configured.invalid) return null;
  const chat = isChatUrl(url) || Boolean(parsed && parsed.chat);
  if (configured && chat) {
    const tokens = (parsed ? parsed.chars : 0) + (parsed ? parsed.maxTokens : 8192);
    const maxCostMinor = ceilYuanToMinor((tokens / 1000) * configured.yuanPer1k);
    if (!maxCostMinor || maxCostMinor <= 0) return null;
    return {
      model: resolvedModel, provider, source: configured.source, chat: true,
      maxCostMinor: Math.max(1, maxCostMinor),
      verifiedMinor(usage) {
        const total = usage && Number.isSafeInteger(usage.total) ? usage.total : null;
        if (total === null) return null;
        return roundYuanToMinor((total / 1000) * configured.yuanPer1k);
      },
    };
  }
  const base = String(url || "").replace(/\/chat\/completions$/, "");
  if (resolvedModel === DEEPSEEK_MODEL && (base === DEEPSEEK_BASE || String(url || "").startsWith(DEEPSEEK_BASE + "/chat/completions"))) {
    const input = parsed ? parsed.chars : 0;
    const output = parsed ? parsed.maxTokens : 8192;
    const hold = Math.max(tariffMicros({ input, output, cached: 0 }, true), tariffMicros({ input, output, cached: 0 }, false));
    if (!Number.isSafeInteger(hold)) return null;
    return {
      model: resolvedModel, provider: "tokenhub", source: PRICE_VERSION, chat: true,
      maxCostMinor: microsToMinor(hold),
      verifiedMinor(usage, startedAt, finishedAt) {
        if (!usage) return null;
        if (peakAt(startedAt) !== peakAt(finishedAt)) return null;
        const micros = tariffMicros(usage, peakAt(startedAt));
        return Number.isSafeInteger(micros) ? microsToMinor(micros) : null;
      },
    };
  }
  return null;
}
function priceCatalog(env = process.env) {
  return KNOWN_MODELS.map(item => {
    const sampleUrl = item.provider === "tokenhub"
      ? (item.billing === "token" ? DEEPSEEK_BASE + "/chat/completions" : "https://tokenhub.tencentmaas.com/v1/wand/hunyuan-image/v3-generation")
      : item.provider === "302" ? "https://api.302.ai/minimaxi/v1/music_generation"
      : item.provider === "volc" ? "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash"
      : "https://tts.tencentcloudapi.com";
    const body = item.billing === "token" ? JSON.stringify({ model: item.model, messages: [{ content: "x" }], max_tokens: 1 }) : JSON.stringify({ model: item.model });
    const quote = quoteCall({ url: sampleUrl, body, model: item.model, env });
    return {
      model: item.model, provider: item.provider, billing: item.billing,
      operationTypes: item.operationTypes,
      operationTypeSupported: item.operationTypes.every(type => OPERATION_TYPES.has(type)),
      priced: Boolean(quote),
      source: quote ? quote.source : null,
    };
  });
}

function cleanId(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[^A-Za-z0-9_-]/g, "");
  if (cleaned.length < 8) return null;
  if (cleaned.length <= 80) return cleaned;
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 32);
}
function canonicalBillingPath(url) {
  let path = String(url || "");
  try { path = new URL(url).pathname; } catch { /* keep the raw url */ }
  return path.replace(/\/auc\/bigmodel\/(submit|query)$/, "/auc/bigmodel/task");
}
function asrDurationMs(payload) {
  if (!payload || typeof payload !== "object") return null;
  const values = [
    payload.durationMs,
    payload.audio_info && payload.audio_info.duration_ms,
    payload.audio_info && payload.audio_info.duration,
    payload.result && payload.result.durationMs,
    payload.result && payload.result.additions && payload.result.additions.duration,
    payload.result && payload.result.duration,
    payload.data && payload.data.audio_info && payload.data.audio_info.duration,
  ];
  for (const value of values) {
    if (Number.isSafeInteger(value) && value > 0 && value <= 12 * 3600_000) {
      return value < 1000 ? Math.round(value * 1000) : value;
    }
    if (typeof value === "string" && value.trim()) {
      const numeric = Number(value);
      if (!Number.isFinite(numeric) || numeric <= 0) continue;
      if (numeric < 1000) return Math.round(numeric * 1000);
      if (numeric <= 12 * 3600_000) return Math.round(numeric);
    }
  }
  return null;
}
function operationIdFor(scope, url, model) {
  const prefix = cleanId(scope.stableId) || cleanId(scope.requestId);
  if (!prefix) throw billingError("IDEMPOTENCY_KEY_REQUIRED", "算力请求缺少幂等键，请更新后再试");
  const tag = crypto.createHash("sha256").update(canonicalBillingPath(url) + "\n" + String(model || "")).digest("hex").slice(0, 12);
  return `${prefix}-${tag}`;
}
function requestHashFor(operationType, model, url, body) {
  return crypto.createHash("sha256").update(JSON.stringify({
    operationType, model: model || "", url: String(url || ""), body: crypto.createHash("sha256").update(String(body ?? "")).digest("hex"),
  })).digest("hex");
}
function holdsOf(scope) {
  return scope.holdStore || moduleHolds;
}
function holdDocId(operationId) {
  return "hold_" + crypto.createHash("sha256").update(operationId).digest("hex").slice(0, 32);
}
async function saveHold(scope, record) {
  holdsOf(scope).set(record.operationId, record);
  if (!scope.db) return;
  try { await scope.db.collection("compute_billing_holds").doc(holdDocId(record.operationId)).set({ data: record }); }
  catch { /* The Drinking Time operation id remains the recoverable key. */ }
}
async function loadHold(scope, operationId) {
  const cached = holdsOf(scope).get(operationId);
  if (cached) return cached;
  if (!scope.db) return null;
  try {
    const data = (await scope.db.collection("compute_billing_holds").doc(holdDocId(operationId)).get()).data;
    if (data && data.operationId === operationId) {
      holdsOf(scope).set(operationId, data);
      return data;
    }
  } catch { /* missing local copy; the bridge reservation still decides */ }
  return null;
}
function poster(scope) {
  return scope.post || require("./computeGateway").postCompute;
}
async function postSettle(scope, operationId, outcome) {
  const result = await poster(scope)(scope.context, "settle", { operationId, outcome });
  return result;
}
function usageOf(payload) {
  const usage = payload && payload.usage;
  if (!usage || typeof usage !== "object") return null;
  const input = usage.prompt_tokens;
  const output = usage.completion_tokens;
  const cached = usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens !== undefined
    ? usage.prompt_tokens_details.cached_tokens : 0;
  const total = usage.total_tokens !== undefined ? usage.total_tokens : (Number.isSafeInteger(input) && Number.isSafeInteger(output) ? input + output : null);
  if (![input, output, cached].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000)) return null;
  if (cached > input || !Number.isSafeInteger(total) || total < 0) return null;
  return { input, output, cached, total };
}
async function finishHold(scope, record, outcome) {
  const pending = { ...record, phase: "settle_pending", outcome };
  await saveHold(scope, pending);
  try {
    const result = await postSettle(scope, record.operationId, outcome);
    const phase = outcome.kind === "succeeded" || outcome.kind === "charged_failure" ? "settled"
      : outcome.kind === "not_charged_failure" ? "released" : "frozen";
    await saveHold(scope, { ...pending, phase, bridgeOutcome: result && result.outcome || null });
    return result;
  } catch (error) {
    await saveHold(scope, pending);
    throw error;
  }
}
function replayError() {
  return billingError("COMPUTE_REPLAY", "这次请求已经提交，请勿重复发起");
}

async function prepareCall(scope, { url, body, model, headers }) {
  if (!scope || !scope.context) throw billingError("COMPUTE_CONTEXT_REQUIRED", "算力暂不可用，请稍后重试");
  if (!OPERATION_TYPES.has(scope.operationType)) throw unpricedError();
  const quote = quoteCall({ url, body, model, headers, env: scope.env || process.env });
  if (quote && quote.passthrough) return { passthrough: true };
  if (quote && quote.observe) {
    const operationId = operationIdFor(scope, url, quote.model);
    const existing = await loadHold(scope, operationId);
    return { observe: true, quote, record: existing, operationId };
  }
  if (!quote) throw unpricedError();
  const operationId = operationIdFor(scope, url, quote.model);
  const requestHash = requestHashFor(scope.operationType, quote.model, url, body);
  const existing = await loadHold(scope, operationId);
  if (existing && existing.requestHash !== requestHash) throw billingError("COMPUTE_CONFLICT", "这次请求和已有的算力预占不一致");
  if (existing && existing.phase === "settle_pending" && existing.outcome) {
    try { await finishHold(scope, existing, existing.outcome); } catch { /* still pending; do not call the model */ }
    throw replayError();
  }
  if (existing && ["settled", "released", "frozen"].includes(existing.phase)) throw replayError();
  let reservation;
  try {
    reservation = await poster(scope)(scope.context, "reserve", {
      operationId, operationType: scope.operationType, requestHash, maxCostMinor: quote.maxCostMinor,
    });
  } catch {
    throw billingError("COMPUTE_UNAVAILABLE", "算力暂不可用，请稍后重试");
  }
  if (reservation?.outcome === "insufficient_balance") throw insufficientError();
  if (reservation?.outcome === "conflict") throw billingError("COMPUTE_CONFLICT", "这次请求和已有的算力预占不一致");
  if (reservation?.outcome === "replayed") {
    if (existing?.phase === "settle_pending" && existing.outcome) {
      try { await finishHold(scope, existing, existing.outcome); } catch { /* keep the hold */ }
    } else if (!existing || existing.phase === "reserved") {
      try { await finishHold(scope, { operationId, requestHash, maxCostMinor: quote.maxCostMinor, phase: "reserved" }, { kind: "submission_unknown" }); }
      catch { /* unknown stays reserved at Drinking Time */ }
    }
    throw replayError();
  }
  if (reservation?.outcome !== "reserved") throw billingError("COMPUTE_UNAVAILABLE", "算力暂不可用，请稍后重试");
  const record = {
    operationId, requestHash, maxCostMinor: quote.maxCostMinor, phase: "reserved",
    model: quote.model, operationType: scope.operationType, startedAt: Date.now(),
  };
  await saveHold(scope, record);
  return {
    quote, record,
    settle(outcome) { return finishHold(scope, record, outcome); },
  };
}

function httpOutcome(status) {
  if (status >= 400 && status < 500) return { kind: "not_charged_failure" };
  return { kind: "submission_unknown" };
}
function successOutcome(payload, quote, startedAt) {
  const usage = usageOf(payload);
  const verified = quote.verifiedMinor(usage, startedAt, Date.now(), payload);
  if (!Number.isSafeInteger(verified) || verified < 0) {
    if (quote.deferSettle) return null;
    return { kind: "submission_unknown" };
  }
  return { kind: "succeeded", verifiedCostMinor: verified };
}

async function observeQuery(prepared, payload) {
  if (!prepared || !prepared.record || !["reserved", "settle_pending"].includes(prepared.record.phase)) return;
  const duration = asrDurationMs(payload);
  if (!Number.isSafeInteger(duration) || duration <= 0) return;
  const env = currentScope()?.env || process.env;
  const quote = quoteCall({
    url: "https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit",
    model: prepared.quote && prepared.quote.model || "volc.seedasr.auc",
    body: JSON.stringify({ durationMs: duration }),
    env,
  });
  const verified = quote && quote.verifiedMinor && quote.verifiedMinor(null, Date.now(), Date.now(), { durationMs: duration });
  if (!Number.isSafeInteger(verified) || verified < 0) return;
  await finishHold(currentScope(), prepared.record, { kind: "succeeded", verifiedCostMinor: verified });
}

function instrumentFetch(fetchImpl) {
  if (fetchImpl && fetchImpl.computeBilled) return fetchImpl;
  async function wrapped(url, options = {}) {
    requireBillingEnabled();
    const model = messageShape(options.body)?.model || headerValue(options.headers, "X-Api-Resource-Id") || null;
    const prepared = await prepareCall(currentScope(), { url, body: options.body, model, headers: options.headers });
    if (prepared && prepared.passthrough) return fetchImpl(url, options);
    let response;
    try { response = await fetchImpl(url, options); }
    catch (error) {
      if (prepared && prepared.observe) throw error;
      error.billingState = { phase: "unknown", operationId: prepared && prepared.record && prepared.record.operationId };
      try { await prepared.settle({ kind: "submission_unknown" }); } catch { /* hold remains */ }
      throw error;
    }
    if (prepared && prepared.observe) {
      if (response && typeof response.json === "function") {
        const original = response.json.bind(response);
        response.json = async () => {
          const payload = await original();
          try { await observeQuery(prepared, payload); } catch { /* hold remains reserved until a trusted duration arrives */ }
          return payload;
        };
      }
      return response;
    }
    if (!response || response.ok !== true) {
      try { await prepared.settle(httpOutcome(response && response.status)); } catch { /* hold remains on an ambiguous failure */ }
      return response;
    }
    if (typeof response.json === "function") {
      const original = response.json.bind(response);
      let settled = false;
      response.json = async () => {
        let payload;
        try { payload = await original(); }
        catch (error) {
          if (!settled) {
            settled = true;
            error.billingState = { phase: "unknown", operationId: prepared.record.operationId };
            try { await prepared.settle({ kind: "submission_unknown" }); } catch { /* hold remains */ }
          }
          throw error;
        }
        if (!settled) {
          const outcome = successOutcome(payload, prepared.quote, prepared.record.startedAt);
          if (!outcome) return payload;
          settled = true;
          try { await prepared.settle(outcome); }
          catch { /* the payload is still returned; the saved outcome can be settled again */ }
        }
        return payload;
      };
    }
    return response;
  }
  wrapped.computeBilled = true;
  return wrapped;
}

/**
 * Fetch billing settles non-2xx before returning. A 2xx body is settled when
 * the caller reads json(); until then the hold stays, which matches an unread
 * or crashed response. billCall is for SDKs that return the payload directly.
 */
async function billCall({ model, url, body, call }) {
  requireBillingEnabled();
  const prepared = await prepareCall(currentScope(), { url, body, model });
  let value;
  try { value = await call(); }
  catch (error) {
    try { await prepared.settle({ kind: "submission_unknown" }); } catch { /* hold remains */ }
    throw error;
  }
  try { await prepared.settle(successOutcome(value, prepared.quote, prepared.record.startedAt)); }
  catch { /* caller still receives the provider result */ }
  return value;
}

const STATEMENT_KINDS = new Set(["reserve", "settle", "release"]);
const STATEMENT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function statementItem(value) {
  if (!value || typeof value !== "object") return null;
  if (typeof value.occurredAt !== "string" || !STATEMENT_TIME.test(value.occurredAt) || Number.isNaN(Date.parse(value.occurredAt))) return null;
  if (!STATEMENT_KINDS.has(value.kind)) return null;
  if (typeof value.type !== "string" || !/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(value.type)) return null;
  if (!STATEMENT_STATUSES.has(value.status)) return null;
  if (!Number.isSafeInteger(value.amountMicros)) return null;
  if (value.kind === "settle" ? value.amountMicros > 0 : value.amountMicros < 0) return null;
  return {
    occurredAt: value.occurredAt, kind: value.kind, type: value.type,
    status: value.status, amountMicros: value.amountMicros,
  };
}
function parseStatement(value) {
  if (!value || value.available === false) {
    return { version: 1, available: false, reason: value && value.reason || "statement_unavailable" };
  }
  if (value.version !== 1 || value.unit !== "compute" || !Array.isArray(value.items) || value.items.length > 50) return null;
  const items = value.items.map(statementItem);
  if (items.some(item => !item)) return null;
  const nextCursor = value.nextCursor === null ? null
    : (typeof value.nextCursor === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value.nextCursor) ? value.nextCursor : undefined);
  if (nextCursor === undefined) return null;
  return { version: 1, available: true, unit: "compute", items, nextCursor };
}
async function loadComputeStatement(context, query, env = process.env, get = getComputeStatement) {
  const source = query && typeof query === "object" ? query : {};
  const raw = await get(context, { limit: source.limit, cursor: source.cursor }, env);
  const parsed = parseStatement(raw);
  if (!parsed) return { version: 1, available: false, reason: "statement_unavailable" };
  return parsed;
}
function resetBillingStateForTests() {
  moduleHolds.clear();
}

module.exports = {
  COMPUTE_UNITS_PER_YUAN, DEEPSEEK_MODEL, HY_IMAGE_V3_PER_IMAGE_UNITS, HY_IMAGE_V3_5_PREVIEW_PER_IMAGE_UNITS,
  HY_VISION_INPUT_PER_1M_UNITS, HY_VISION_OUTPUT_PER_1M_UNITS, HY_VISION_RESERVE_UNITS,
  KNOWN_MODELS, MEDIA_PRICE_SOURCE, MUSIC_2_5_PER_SONG_UNITS, OPERATION_TYPES, PRICE_VERSION,
  asrDurationMs, canonicalBillingPath, SEEDASR_PER_MINUTE_UNITS, SEEDASR_UNKNOWN_RESERVE_MINUTES, TTS_PREMIUM_PER_100_CHARS_UNITS,
  billAs, billCall, billingEnabled, clearTestScopeForTests, contextForOpenid, createScope, currentScope, enterScopeForTests, instrumentFetch, loadComputeStatement,
  noteBillingIdentity, parseStatement, priceCatalog, quoteCall, requestHashFor, resetBillingStateForTests,
  runScope, tariffMicros, withStableBillingId,
};
