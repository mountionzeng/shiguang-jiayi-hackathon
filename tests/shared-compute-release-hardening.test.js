const test = require("node:test");
const assert = require("node:assert/strict");
const asr = require("../cloudfunctions/organizeMemory/computeBilling");
const audio = require("../cloudfunctions/storyAudio/computeBilling");
const image = require("../cloudfunctions/storyImages/computeBilling");
const { createTencentTtsAdapter } = require("../cloudfunctions/storyAudio/tencentTts");
const { createVisionClient } = require("../cloudfunctions/storyImages/vision");
const { createCaptionHandler } = require("../cloudfunctions/storyImages/caption");

function wallet(billing, operationType, requestId, events = []) {
  const scope = billing.createScope({
    operationType, requestId,
    context: { APPID: "wxReview", OPENID: "synthetic_review" },
    env: { SHIGUANG_COMPUTE_ENABLED: "true" }, holdStore: new Map(),
    post: async (_context, action, data) => {
      events.push({ action, ...data });
      return { outcome: action === "reserve" ? "reserved" : data.outcome.kind === "succeeded" ? "settled" : "frozen" };
    },
  });
  return fn => billing.runScope(scope, fn);
}

const asrEndpoint = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/";
const asrInput = { method: "POST", body: "{}", headers: { "X-Api-Resource-Id": "volc.seedasr.auc" } };
const response = (payload, code = "20000000") => ({ ok: true, status: 200, headers: { get: () => code }, json: async () => payload });

test("standard ASR recovers a frozen submission with trusted completion exactly once", async () => {
  const posts = [];
  const run = wallet(asr, "organizeMemory", "release-asr-unknown", posts);
  let submits = 0, queries = 0;
  const fetcher = asr.instrumentFetch(async url => {
    if (url.endsWith("/submit")) {
      submits += 1;
      throw Object.assign(new Error("test only timeout"), { name: "AbortError" });
    }
    queries += 1;
    return response({ audio_info: { duration_ms: 500 } }, queries === 1 ? "20000001" : "20000000");
  });
  await run(async () => {
    await assert.rejects(fetcher(asrEndpoint + "submit", asrInput), { name: "AbortError" });
    await (await fetcher(asrEndpoint + "query", asrInput)).json();
    assert.equal(posts.length, 2);
    await Promise.all([1, 2].map(async () => {
      const result = await fetcher(asrEndpoint + "query", asrInput);
      await result.json();
      assert.equal(result.billingState.phase, "settled");
    }));
  });
  assert.equal(submits, 1);
  assert.equal(new Set(posts.map(p => p.operationId)).size, 1);
  assert.deepEqual(posts.map(p => p.outcome?.kind ?? p.action), ["reserve", "submission_unknown", "succeeded"]);
  assert.equal(posts[2].outcome.verifiedCostMinor, 113);
});

test("ASR uses field-specific units and always rounds positive costs up to a yuan micro", () => {
  for (const [payload, expected] of [
    [{ audio_info: { duration_ms: 1 } }, 1],
    [{ audio_info: { duration_ms: 500 } }, 113],
    [{ audio_info: { duration: 500 } }, 113],
    [{ result: { additions: { duration: "999" } } }, 225],
    [{ audio_info: { duration_seconds: "0.5" } }, 113],
    [{ duration_seconds: 60 }, 13_500],
    [{ forgedDuration: 1 }, null],
  ]) {
    const quote = asr.quoteCall({ url: asrEndpoint + "submit", body: "{}", model: "volc.seedasr.auc", env: {} });
    assert.equal(quote.verifiedMinor(null, 0, 0, payload), expected);
  }
});

test("invalid TTS WAV freezes instead of settling or resubmitting", async () => {
  const posts = [];
  let calls = 0;
  const run = wallet(audio, "storyAudio", "release-tts-format", posts);
  const adapter = createTencentTtsAdapter({ client: { async TextToVoice() { calls += 1; return { Audio: "YWJj" }; } } });
  const input = { text: "synthetic", sessionId: "release-tts-format", voiceType: 101001 };
  await assert.rejects(run(() => adapter.synthesize(input)), { code: "TTS_AUDIO_INVALID" });
  await assert.rejects(run(() => adapter.synthesize(input)), { code: "COMPUTE_REPLAY" });
  assert.equal(calls, 1);
  assert.deepEqual(posts.map(p => p.outcome?.kind ?? p.action), ["reserve", "submission_unknown"]);
});

test("a 503 caption stays unknown and the same request id does not call the provider again", async () => {
  const posts = [], receipts = new Map();
  let calls = 0;
  const run = wallet(image, "storyImages", "req-release-vision", posts);
  const vision = createVisionClient({ apiKey: "synthetic-only", fetchImpl: async () => {
    calls += 1; return { ok: false, status: 503 };
  } });
  const handler = createCaptionHandler({
    vision, repo: {
      async getCaptionLog(id) { return receipts.get(id); },
      async countCaptionLogs() { return 0; },
      async createCaptionLog(id, data) { receipts.set(id, data); },
      async updateCaptionLog(id, patch) { receipts.set(id, { ...receipts.get(id), ...patch }); },
    },
    readPhotos: async () => [{ photoId: "photo-mock", status: "ok", url: "https://asset.example.test/photo" }],
    checkText: async () => { throw new Error("unknown caption must not reach moderation"); },
  });
  const ctx = { openid: "synthetic_review" };
  const event = { familyId: "family_synthetic_review", photoIds: ["photo-mock"], requestId: "req-release-vision" };
  const first = await run(() => handler.caption(ctx, event));
  const retry = await run(() => handler.caption(ctx, event));
  assert.equal(first.billingState.phase, "unknown");
  assert.equal(retry.billingState.phase, "unknown");
  assert.equal(calls, 1);
  assert.deepEqual(posts.map(p => p.outcome?.kind ?? p.action), ["reserve", "submission_unknown"]);
});

test("image submit retries a timeout and unknown generation under the original id, then allocates a fresh id", async () => {
  const { submitPaidImage, storyImageApi } = require("../miniprogram/services/storyImageService");
  const previousWx = global.wx;
  const previousApp = global.getApp;
  const state = new Map(), ids = [];
  global.getApp = () => ({ globalData: { cloudReady: true, imageAiReady: true } });
  global.wx = {
    cloud: { async callFunction({ name, data }) {
      if (name === "getOpenId") return { result: { openid: "review_image_client" } };
      if (data.action === "status") return { result: { job: { jobId: data.jobId, status: "stored", message: "" } } };
      ids.push(data.requestId);
      if (ids.length === 1) throw { errCode: -504003 };
      const status = ids.length === 2 ? "unknown" : "queued";
      return { result: { job: { jobId: "family_review_image_client_" + data.requestId, message: "", status } } };
    } },
    getStorageSync: key => state.get(key),
    setStorageSync: (key, value) => state.set(key, value),
    removeStorageSync: key => state.delete(key),
  };
  try {
    const input = { storyId: "story-mock", chapterId: "mock", purpose: "illustration" };
    await assert.rejects(submitPaidImage(input), { code: "TIMEOUT" });
    const unknown = await submitPaidImage(input);
    assert.equal(unknown.job.status, "unknown");
    const acknowledged = await submitPaidImage(input);
    assert.equal(acknowledged.job.status, "queued");
    assert.equal(new Set(ids).size, 1);
    await storyImageApi.checkImageJob(acknowledged.job.jobId, input.storyId);
    await submitPaidImage(input);
    assert.notEqual(ids[3], ids[0]);
    await submitPaidImage({ ...input, chapterId: "another" });
    assert.notEqual(ids[4], ids[3]);
  } finally {
    global.wx = previousWx;
    global.getApp = previousApp;
  }
});

test("ASR reserve timeout does not dispatch and retries the same immutable asset and operation", async () => {
  const events = [];
  let calls = 0, dispatched = 0;
  const scope = asr.createScope({
    operationType: "organizeMemory", requestId: "reserve-unknown",
    context: { APPID: "wxReview", OPENID: "synthetic_review" },
    env: { SHIGUANG_COMPUTE_ENABLED: "true" }, holdStore: new Map(),
    post: async (_context, _action, fields) => {
      events.push(fields);
      if (events.length === 1) throw new Error("mock reserve response lost");
      return { outcome: "reserved" };
    },
  });
  const fetcher = asr.instrumentFetch(async () => { calls += 1; return response({}); });
  const options = suffix => ({
    ...asrInput, body: JSON.stringify({ audio: { url: `https://asset.example.test/immutable.wav?${suffix}` } }),
    beforeDispatch: async () => { dispatched += 1; },
  });
  await asr.runScope(scope, async () => {
    await assert.rejects(fetcher(asrEndpoint + "submit", options("first")), { code: "COMPUTE_UNAVAILABLE" });
    assert.equal(dispatched, 0);
    await fetcher(asrEndpoint + "submit", options("second"));
  });
  assert.equal(dispatched, 1);
  assert.equal(calls, 1);
  assert.equal(events[0].operationId, events[1].operationId);
  assert.equal(events[0].requestHash, events[1].requestHash);
});
