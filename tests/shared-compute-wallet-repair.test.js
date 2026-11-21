const test = require("node:test");
const assert = require("node:assert/strict");
const billing = require("../cloudfunctions/getOpenId/computeBilling");
const audioBilling = require("../cloudfunctions/storyAudio/computeBilling");
const imageBilling = require("../cloudfunctions/storyImages/computeBilling");
const organizeBilling = require("../cloudfunctions/organizeMemory/computeBilling");
const personalBilling = require("../cloudfunctions/personalMemory/computeBilling");
const { createCaptureHandler } = require("../cloudfunctions/organizeMemory/materialCapture");
const { createTencentTtsAdapter } = require("../cloudfunctions/storyAudio/tencentTts");
const { createNarrationJobProcessor } = require("../cloudfunctions/storyAudio/narrationJobs");
const { inspectWav } = require("../services/story-media-worker/inspectWav");
const { createMusicService } = require("../cloudfunctions/storyAudio/music");
const { createStoryImageHandlers } = require("../cloudfunctions/storyImages/flow");
const personalMemory = require("../cloudfunctions/personalMemory/index");
const { newComputeRequestId } = require("../miniprogram/services/computeRequest");

const CONTEXT = { APPID: "wx1234", OPENID: "trusted_openid" };
const DEEPSEEK = "https://tokenhub.tencentmaas.com/v1/chat/completions";

function bridge(options = {}) {
  const posts = [];
  const reserved = new Map();
  let balance = options.balance ?? 1_000_000_000;
  return {
    posts,
    reserved,
    async post(context, action, fields) {
      posts.push({ context: { ...context }, action, fields: { ...fields, ...(fields.outcome ? { outcome: { ...fields.outcome } } : {}) } });
      assert.equal(fields.userId, undefined);
      assert.equal(fields.subject, undefined);
      if (action === "reserve") {
        const key = `${context.APPID}:${context.OPENID}:${fields.operationId}`;
        const previous = reserved.get(key);
        if (previous && previous.requestHash !== fields.requestHash) return { outcome: "conflict" };
        if (previous) return { outcome: "replayed", status: previous.phase };
        if (balance < fields.maxCostMinor) return { outcome: "insufficient_balance", requiredMinor: fields.maxCostMinor };
        balance -= fields.maxCostMinor;
        reserved.set(key, { requestHash: fields.requestHash, phase: "reserved", maxCostMinor: fields.maxCostMinor, context: { ...context } });
        return { outcome: "reserved" };
      }
      if (action === "settle") {
        const key = `${context.APPID}:${context.OPENID}:${fields.operationId}`;
        const previous = reserved.get(key);
        assert.ok(previous, "settle without reserve");
        previous.phase = fields.outcome.kind === "not_charged_failure" ? "released"
          : fields.outcome.kind === "submission_unknown" ? "frozen"
          : "settled";
        previous.outcome = fields.outcome;
        return { outcome: previous.phase === "settled" ? "settled" : previous.phase };
      }
      throw new Error("unexpected " + action);
    },
  };
}

function enabledEnv(extra = {}) {
  return { SHIGUANG_COMPUTE_ENABLED: "true", WECHAT_APP_ID: "wx1234", ...extra };
}

function boxFor(mod, post, holdStore, extra = {}) {
  return mod.createScope({
    operationType: extra.operationType || "chatInterview",
    requestId: extra.requestId || "request-12345678",
    context: extra.context || CONTEXT,
    post, holdStore, env: extra.env || enabledEnv(),
    db: extra.db,
    stableId: extra.stableId,
  });
}

function jsonResponse(payload, headers = {}) {
  return {
    ok: true, status: 200,
    headers: { get(name) { return headers[name] || headers[String(name).toLowerCase()] || null; } },
    json: async () => payload,
  };
}

function wav(durationMs = 1000) {
  const sampleRate = 16000, channels = 1, bits = 16, dataBytes = Math.round(sampleRate * channels * (bits / 8) * durationMs / 1000);
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0); buffer.writeUInt32LE(36 + dataBytes, 4); buffer.write("WAVE", 8);
  buffer.write("fmt ", 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22); buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * (bits / 8), 28);
  buffer.writeUInt16LE(channels * (bits / 8), 32); buffer.writeUInt16LE(bits, 34);
  buffer.write("data", 36); buffer.writeUInt32LE(dataBytes, 40);
  return buffer;
}

function usagePayload(content = "ok") {
  return { usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, prompt_tokens_details: { cached_tokens: 0 } }, choices: [{ message: { content } }] };
}

test("同一次朗读会话的两段都会真正合成，同段重试只结算一次", async () => {
  const ledger = bridge();
  const holdStore = new Map();
  const ttsCalls = [];
  const previous = process.env.SHIGUANG_COMPUTE_ENABLED;
  process.env.SHIGUANG_COMPUTE_ENABLED = "true";
  process.env.WECHAT_APP_ID = "wx1234";
  try {
    const adapter = createTencentTtsAdapter({
      client: {
        async TextToVoice(input) {
          ttsCalls.push(input.Text);
          return { Audio: wav(800).toString("base64"), Subtitles: [{ Text: input.Text, BeginTime: 0, EndTime: 700 }] };
        },
      },
    });
    let operation = {
      id: "family-a_audio-job", familyId: "family-a", requesterOpenid: "trusted_openid",
      status: "queued", generation: 1, snapshot: { text: `${"甲".repeat(99)}。${"乙".repeat(80)}。`, digest: "snapshot-a" },
      voice: { kind: "official", id: "101001" },
      billingIdentity: CONTEXT,
    };
    let segments = [];
    const files = new Map();
    const processor = createNarrationJobProcessor({
      repo: {
        async assertNarrationSource() {},
        async getOperation() { return structuredClone(operation); },
        async initializeNarration(_id, expected, patch, created) {
          if (operation.status !== expected.status || operation.generation !== expected.generation) return false;
          operation = { ...operation, ...structuredClone(patch) };
          segments = structuredClone(created);
          return true;
        },
        async listNarrationSegments() { return structuredClone(segments); },
        async updateNarrationSegment(_id, index, expected, patch) {
          const current = segments[index];
          if (!current || Object.entries(expected).some(([key, value]) => current[key] !== value)) return false;
          segments[index] = { ...current, ...structuredClone(patch) };
          return true;
        },
        async updateOperation(_id, expected, patch) {
          if (Object.entries(expected).some(([key, value]) => operation[key] !== value)) return false;
          operation = { ...operation, ...structuredClone(patch) };
          return true;
        },
        async getVoiceProfile() { return null; },
      },
      provider: { synthesize: (input) => adapter.synthesize(input) },
      storage: {
        async write(path, value) { files.set(path, Buffer.from(value)); return { fileID: `private://${path}` }; },
        async read(path) { if (!files.has(path)) throw new Error("not found"); return files.get(path); },
        async stat(path) { if (!files.has(path)) throw new Error("not found"); return { bytes: files.get(path).length, fileID: `private://${path}` }; },
      },
      inspectWav,
      now: () => "2026-11-16T12:00:00.000Z",
    });

    const runNarration = () => audioBilling.runScope(
      boxFor(audioBilling, ledger.post, holdStore, { operationType: "storyAudio", requestId: "narration-parent-1" }),
      () => processor.process({ operationId: "family-a_audio-job", generation: 1 }),
    );
    for (let step = 0; step < 6 && segments.filter((item) => item.status === "ready").length < 2; step += 1) {
      await runNarration();
    }
    assert.equal(segments.filter((item) => item.status === "ready").length, 2);
    assert.equal(ttsCalls.length, 2);
    assert.equal(ttsCalls[0], `${"甲".repeat(99)}。`);
    assert.equal(ttsCalls[1], `${"乙".repeat(80)}。`);
    const reserves = ledger.posts.filter((item) => item.action === "reserve");
    const settles = ledger.posts.filter((item) => item.action === "settle" && item.fields.outcome.kind === "succeeded");
    assert.equal(reserves.length, 2);
    assert.equal(new Set(reserves.map((item) => item.fields.operationId)).size, 2);
    assert.equal(settles.length, 2);

    const ttsAgain = ttsCalls.length;
    await runNarration();
    assert.equal(ttsCalls.length, ttsAgain);
    assert.equal(ledger.posts.filter((item) => item.action === "reserve").length, 2);
    assert.equal(settles.length, 2);
  } finally {
    if (previous === undefined) delete process.env.SHIGUANG_COMPUTE_ENABLED;
    else process.env.SHIGUANG_COMPUTE_ENABLED = previous;
  }
});

test("personalMemory extract 在计费开启时用真实模型路径完成并结算", async () => {
  const ledger = bridge();
  const holdStore = new Map();
  let providerCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    providerCalls += 1;
    return jsonResponse(usagePayload(JSON.stringify({
      statementType: "direct_statement",
      insights: [],
    })));
  };
  const env = { ...process.env };
  Object.assign(process.env, {
    SHIGUANG_COMPUTE_ENABLED: "true",
    WECHAT_APP_ID: "wx1234",
    PERSONAL_MEMORY_ENABLED: "true",
    PERSONAL_MEMORY_AI_BASE_URL: "https://tokenhub.tencentmaas.com/v1",
    PERSONAL_MEMORY_AI_API_KEY: "fixture",
    PERSONAL_MEMORY_AI_MODEL: billing.DEEPSEEK_MODEL,
  });
  Object.assign(process.env, { AI_SERVER_RELEASE_READY: "true" });
  const guardPath = require.resolve("../cloudfunctions/personalMemory/aiGuard");
  const extractPath = require.resolve("../cloudfunctions/personalMemory/extraction");
  delete require.cache[guardPath];
  delete require.cache[extractPath];
  const guard = require(guardPath);
  const previousGuard = {
    assertServerReady: guard.assertServerReady,
    moderateText: guard.moderateText,
    reserveAiRequest: guard.reserveAiRequest,
    resolveActiveIdentity: guard.resolveActiveIdentity,
  };
  guard.assertServerReady = () => {};
  guard.moderateText = async () => {};
  guard.reserveAiRequest = async () => {};
  guard.resolveActiveIdentity = async () => ({ openid: CONTEXT.OPENID, appId: CONTEXT.APPID, accountId: "account_aaaaaaaaaaaaaaaaaaaaaaaa", familyId: "family_trusted_openid" });
  try {
    const extractor = require(extractPath).createExtractor({}, {});
    const result = await personalBilling.runScope(
      boxFor(personalBilling, ledger.post, holdStore, { operationType: "personalMemory", requestId: "extract-abcdef12" }),
      () => extractor({ text: "我喜欢傍晚散步。", evidenceId: "ev-1" }, [], { openid: CONTEXT.OPENID, accountId: "account_aaaaaaaaaaaaaaaaaaaaaaaa" }),
    );
    assert.equal(result.statementType, "direct_statement");
    assert.equal(providerCalls, 1);
    assert.equal(ledger.posts.filter((item) => item.action === "reserve").length, 1);
    assert.equal(ledger.posts.filter((item) => item.action === "settle" && item.fields.outcome.kind === "succeeded").length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    Object.assign(guard, previousGuard);
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
  }
});

test("标准 ASR 提交后多次查询只按供应商完成时长结算一次", async () => {
  const ledger = bridge();
  const holdStore = new Map();
  const guard = require("../cloudfunctions/organizeMemory/aiGuard");
  const names = ["assertServerReady", "assertConsentVersion", "moderateText", "assertIdentityStillActive", "reserveAiRequest"];
  const old = Object.fromEntries(names.map((key) => [key, guard[key]]));
  const env = { ...process.env };
  names.forEach((key) => { guard[key] = async () => {}; });
  Object.assign(process.env, { DOUBAO_SPEECH_API_KEY: "fixture", DOUBAO_SPEECH_RESOURCE_ID: "volc.seedasr.auc", SHIGUANG_COMPUTE_ENABLED: "true", WECHAT_APP_ID: "wx1234" });
  try {
    const state = new Map();
    let tail = Promise.resolve();
    function reader(map) {
      return { collection: (name) => ({
        doc: (id) => ({
          get: async () => { const data = map.get(`${name}/${id}`); if (!data) throw new Error("DOCUMENT_NOT_FOUND"); return { data: structuredClone(data) }; },
          set: async ({ data }) => { map.set(`${name}/${id}`, structuredClone(data)); },
          update: async ({ data }) => { const oldRow = map.get(`${name}/${id}`); if (!oldRow) throw new Error("DOCUMENT_NOT_FOUND"); map.set(`${name}/${id}`, { ...oldRow, ...structuredClone(data) }); },
        }),
        where: (filter) => {
          let limit = 100;
          const query = { orderBy: () => query, limit: (n) => { limit = n; return query; }, get: async () => ({ data: [...map.entries()].filter(([key, row]) => key.startsWith(name + "/") && Object.entries(filter).every(([k, v]) => row[k] === v)).slice(0, limit).map(([, row]) => structuredClone(row)) }) };
          return query;
        },
      }) };
    }
    const db = { ...reader(state), runTransaction: async (action) => {
      let release;
      const prior = tail;
      tail = new Promise((resolve) => { release = resolve; });
      await prior;
      const copy = new Map(structuredClone([...state]));
      try {
        const result = await action(reader(copy));
        state.clear();
        for (const [key, value] of copy) state.set(key, value);
        return result;
      } finally { release(); }
    } };
    const identity = { accountId: "account_aaaaaaaaaaaaaaaaaaaaaaaa", familyId: "family_owner", openid: "owner", account: { aiConsent: { version: 1 } } };
    state.set("family_members/family_owner_owner", { familyId: identity.familyId, id: "owner", name: "测试作者", relation: "自己", role: "owner" });
    const audio = Buffer.alloc(30); audio.write("ID3");
    const cloud = { getTempFileURL: async () => ({ fileList: [{ tempFileURL: "https://example.invalid/private-audio" }] }), downloadFile: async () => ({ fileContent: audio }), uploadFile: async ({ cloudPath }) => ({ fileID: `cloud://env.bucket/${cloudPath}` }) };
    const calls = [];
    const handler = createCaptureHandler({ db, cloud, identity, fetcher: async (url) => {
      calls.push(url);
      if (url.endsWith("/submit")) return jsonResponse({}, { "X-Api-Status-Code": "20000000" });
      if (calls.filter((item) => item.endsWith("/query")).length < 2) {
        return jsonResponse({ result: { text: "" } }, { "X-Api-Status-Code": "20000001" });
      }
      return jsonResponse({ result: { text: "纸船。", additions: { duration: "2500" } } }, { "X-Api-Status-Code": "20000000" });
    } });
    const input = { id: "capture-test-12345678", text: "原话", photoIds: [], audio: [{ id: "audio-123456", extension: "mp3", bytes: 30 }] };
    const received = await handler.receive(input);
    await handler.register({ id: input.id, fileId: input.audio[0].id, fileID: `cloud://env.bucket/${received.uploads[0].cloudPath}` });
    const runNext = () => organizeBilling.runScope(
      boxFor(organizeBilling, ledger.post, holdStore, { operationType: "organizeMemory", requestId: "capture-asr-1", context: { APPID: "wx1234", OPENID: "owner" } }),
      () => handler.processNext({ ...input, audioConsent: true }),
    );
    assert.equal((await runNext()).status, "received");
    const row = [...state.values()].find((item) => item.id === input.id);
    row.status = "processing"; row.updatedAtMs = Date.now() - 130000;
    assert.equal((await runNext()).status, "received");
    const done = await runNext();
    assert.equal(done.evidence.find((item) => item.kind === "transcript").text, "纸船。");
    assert.equal(calls.filter((url) => url.endsWith("/submit")).length, 1);
    assert.ok(calls.filter((url) => url.endsWith("/query")).length >= 2);
    const settles = ledger.posts.filter((item) => item.action === "settle");
    assert.equal(ledger.posts.filter((item) => item.action === "reserve").length, 1);
    assert.equal(settles.length, 1);
    assert.equal(settles[0].fields.outcome.kind, "succeeded");
    assert.equal(settles[0].fields.outcome.verifiedCostMinor, billing.quoteCall({
      url: "https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit",
      model: "volc.seedasr.auc",
      body: JSON.stringify({ durationMs: 2500 }),
      env: {},
    }).verifiedMinor());
    assert.notEqual(settles[0].fields.outcome.kind, "submission_unknown");
  } finally {
    Object.assign(guard, old);
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
  }
});

test("出图在用户提交时冻结主体，timer 沿用同一主体，status 不再额外预占", async () => {
  const ledger = bridge();
  const holdStore = new Map();
  const nowMs = { value: 1_000 };
  const jobs = new Map();
  const images = new Map();
  const openid = "trusted_openid";
  const familyId = `family_${openid}`;
  const requestId = "req-wallet-0001";
  const jobId = `${familyId}_${requestId}`;
  const providerCalls = [];
  const repo = {
    async getJob(id) { return jobs.get(id) && structuredClone(jobs.get(id)); },
    async createJob(id, job) { if (jobs.has(id)) return false; jobs.set(id, structuredClone(job)); return true; },
    async updateJob(id, patch) { jobs.set(id, { ...jobs.get(id), ...structuredClone(patch) }); },
    async claimJob(id, fromStatuses, patch) {
      const current = jobs.get(id);
      if (!current || !fromStatuses.includes(current.status)) return false;
      jobs.set(id, { ...current, ...structuredClone(patch) });
      return true;
    },
    async getImage() { return null; },
    async createImage(id, doc) { images.set(id, structuredClone(doc)); },
    async getActiveStoryDraft() { return { story: { id: "story-a", title: "书" }, revision: { id: "rev-1" }, draft: { title: "书", chapters: [{ id: "chapter-a", title: "一", content: [{ blockId: "b1", text: "旧巷里的灯。" }] }] } }; },
    async listStoryMemories() { return []; },
    async isActiveStory() { return true; },
    async countJobs() { return 0; },
    async listRecentStoryJobs() { return []; },
    async listStoryImages() { return []; },
    async assertStoryImageSource() {},
  };
  const handlers = createStoryImageHandlers({
    repo,
    provider: {
      name: "tokenhub", model: "hy-image-v3",
      async generate(input) {
        providerCalls.push(input);
        return imageBilling.billCall({
          model: "hy-image-v3",
          url: "https://tokenhub.tencentmaas.com/v1/wand/hunyuan-image/v3-generation",
          body: JSON.stringify({ model: "hy-image-v3", prompt: input.prompt }),
          call: async () => ({ resultUrl: "https://tokenhub.example/image.png", providerJobId: "job-1", usageTokens: 0 }),
        });
      },
    },
    storage: { async write() { return { fileID: "cloud://img" }; }, async tempUrls() { return {}; } },
    now: () => nowMs.value,
    log: { error() {}, info() {} },
  });
  const submitCtx = { openid, appId: "wx1234" };
  // The real submit path is large; seed a queued job the same way submit persists after scene extraction.
  jobs.set(jobId, {
    _id: jobId, familyId, requesterOpenId: openid, requestId, memberId: "owner", storyId: "story-a",
    chapterId: "chapter-a", purpose: "illustration", provider: "tokenhub", model: "hy-image-v3",
    prompt: "旧巷里的灯。", width: 1024, height: 1024, seed: 1, status: "queued",
    source: { textHash: "abc" }, billingIdentity: { APPID: "wx1234", OPENID: openid },
  });
  const run = (ctxEnv) => imageBilling.runScope(
    boxFor(imageBilling, ledger.post, holdStore, { operationType: "storyImages", requestId, context: ctxEnv, env: enabledEnv({ WECHAT_APP_ID: "wx-WRONG" }) }),
    () => handlers.status({ openid }, { familyId, storyId: "story-a", jobId }),
  );
  // Timer-like empty context must still bill the frozen submitter.
  await run({ APPID: "", OPENID: "" });
  assert.equal(providerCalls.length, 1);
  assert.equal(ledger.posts.filter((item) => item.action === "reserve").length, 1);
  assert.deepEqual(ledger.posts[0].context, { APPID: "wx1234", OPENID: openid });
  const afterGenerate = jobs.get(jobId).status;
  assert.ok(["generated", "storing", "stored"].includes(afterGenerate));
  const reserves = ledger.posts.filter((item) => item.action === "reserve").length;
  nowMs.value += 10;
  await run({ APPID: "wx-WRONG", OPENID: "someone-else" });
  assert.equal(providerCalls.length, 1);
  assert.equal(ledger.posts.filter((item) => item.action === "reserve").length, reserves);
});

test("文字第二次 fetch 与并发 scope 使用各自稳定键，不会串号", async () => {
  const ledger = bridge();
  const holdStore = new Map();
  const fetcher = billing.instrumentFetch(async (_url, options) => jsonResponse(usagePayload(JSON.parse(options.body).messages[0].content)));
  await billing.runScope(boxFor(billing, ledger.post, holdStore, { requestId: "parent-request-1" }), async () => {
    await Promise.all([
      billing.withStableBillingId("stable-text-aaaa", () => fetcher(DEEPSEEK, { method: "POST", body: JSON.stringify({ model: billing.DEEPSEEK_MODEL, max_tokens: 8, messages: [{ role: "user", content: "A" }] }) }).then((res) => res.json())),
      billing.withStableBillingId("stable-text-bbbb", () => fetcher(DEEPSEEK, { method: "POST", body: JSON.stringify({ model: billing.DEEPSEEK_MODEL, max_tokens: 8, messages: [{ role: "user", content: "B" }] }) }).then((res) => res.json())),
    ]);
    await fetcher(DEEPSEEK, { method: "POST", body: JSON.stringify({ model: billing.DEEPSEEK_MODEL, max_tokens: 8, messages: [{ role: "user", content: "A-again" }] }) }).then((res) => res.json());
  });
  const reserves = ledger.posts.filter((item) => item.action === "reserve");
  assert.equal(reserves.length, 3);
  assert.equal(new Set(reserves.map((item) => item.fields.operationId)).size, 3);
  assert.ok(reserves.some((item) => item.fields.operationId.startsWith("stable-text-aaaa")));
  assert.ok(reserves.some((item) => item.fields.operationId.startsWith("stable-text-bbbb")));
});

test("配乐返回无效音频不得记为成功结算，且不在未确认时释放", async () => {
  const ledger = bridge();
  const holdStore = new Map();
  const records = new Map();
  const blockId = "block-" + "a".repeat(64);
  const input = { requestId: "audio-test123", storyId: "story-test", revisionId: "revision-test", chapterId: "chapter-test", blockId };
  const ctx = { familyId: "family-test", openid: "trusted_openid", appId: "wx1234" };
  const revision = { id: input.revisionId, storyId: input.storyId, draft: { title: "Title", chapters: [{ id: input.chapterId, title: "Chapter", content: [{ blockId, text: "Quiet rainy street" }] }] } };
  const service = createMusicService({
    repo: {
      getOperation: async (id) => records.get(id),
      getStory: async () => ({ id: input.storyId, currentRevisionId: input.revisionId }),
      getRevision: async () => revision,
      createOperation: async (id, op) => { if (records.has(id)) return false; records.set(id, structuredClone(op)); return true; },
    },
    workerRepo: {
      assertNarrationSource: async () => {},
      updateOperation: async (id, expected, patch) => {
        const current = records.get(id);
        if (Object.entries(expected).some(([k, v]) => current[k] !== v)) return false;
        records.set(id, { ...current, ...patch });
        return true;
      },
    },
    env: { STORY_MUSIC_ENABLED: "true", STORY_MUSIC_302_KEY: "test", SHIGUANG_COMPUTE_ENABLED: "true", WECHAT_APP_ID: "wx1234" },
    storage: { write: async () => ({ fileID: "cloud://env/music.mp3" }) },
    fetchBytes: async (_url, options) => {
      if (options.body) return Buffer.from(JSON.stringify({ data: { text: "not-audio", invalid: true } }));
      throw new Error("should not download");
    },
  });
  const { operation } = await service.create(ctx, input);
  const processed = await audioBilling.runScope(
    boxFor(audioBilling, ledger.post, holdStore, { operationType: "storyAudio", requestId: operation.id, context: CONTEXT, env: enabledEnv({ STORY_MUSIC_ENABLED: "true", STORY_MUSIC_302_KEY: "test" }) }),
    () => service.process(operation),
  );
  const reserved = ledger.posts.filter((item) => item.action === "reserve");
  const success = ledger.posts.filter((item) => item.action === "settle" && item.fields.outcome.kind === "succeeded");
  const released = ledger.posts.filter((item) => item.action === "settle" && item.fields.outcome.kind === "not_charged_failure");
  assert.equal(reserved.length, 1);
  assert.equal(success.length, 0);
  assert.equal(released.length, 0);
  const outcome = ledger.posts.find((item) => item.action === "settle");
  assert.ok(outcome);
  assert.equal(outcome.fields.outcome.kind, "submission_unknown");
  assert.ok(["unknown", "failed"].includes(processed.status));
});

const MODEL_ENTRIES = [
  { operationType: "chatInterview", url: DEEPSEEK, model: billing.DEEPSEEK_MODEL, body: JSON.stringify({ model: billing.DEEPSEEK_MODEL, max_tokens: 8, messages: [{ role: "user", content: "x" }] }) },
  { operationType: "organizeMemory", url: DEEPSEEK, model: billing.DEEPSEEK_MODEL, body: JSON.stringify({ model: billing.DEEPSEEK_MODEL, max_tokens: 8, messages: [{ role: "user", content: "x" }] }) },
  { operationType: "generateBiography", url: DEEPSEEK, model: billing.DEEPSEEK_MODEL, body: JSON.stringify({ model: billing.DEEPSEEK_MODEL, max_tokens: 8, messages: [{ role: "user", content: "x" }] }) },
  { operationType: "personalMemory", url: DEEPSEEK, model: billing.DEEPSEEK_MODEL, body: JSON.stringify({ model: billing.DEEPSEEK_MODEL, max_tokens: 8, messages: [{ role: "user", content: "x" }] }) },
  { operationType: "storyImages", url: "https://tokenhub.tencentmaas.com/v1/wand/hunyuan-image/v3-generation", model: "hy-image-v3", body: JSON.stringify({ model: "hy-image-v3", prompt: "灯" }) },
  { operationType: "storyImages", url: "https://tokenhub.tencentmaas.com/v1/chat/completions", model: "hy-vision-2.0-instruct", body: JSON.stringify({ model: "hy-vision-2.0-instruct", messages: [{ content: "x" }] }) },
  { operationType: "storyAudio", url: "https://api.302.ai/minimaxi/v1/music_generation", model: "music-2.5", body: JSON.stringify({ model: "music-2.5" }) },
  { operationType: "organizeMemory", url: "https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit", model: "volc.seedasr.auc", body: JSON.stringify({ durationMs: 60_000 }), headers: { "X-Api-Resource-Id": "volc.seedasr.auc" } },
  { operationType: "storyAudio", url: "https://tts.tencentcloudapi.com", model: "tencent-tts", body: JSON.stringify({ chars: 100, VoiceType: 101001, textDigest: "abc" }), via: "billCall" },
];

test("关闭开关时所有计费模型入口零供应商调用，不依赖额外守卫变量", async () => {
  const previous = process.env.SHIGUANG_COMPUTE_ENABLED;
  delete process.env.SHIGUANG_COMPUTE_ENABLED;
  delete process.env.SHIGUANG_COMPUTE_WALLET_GUARDED;
  try {
    for (const item of MODEL_ENTRIES) {
      let calls = 0;
      const fetcher = billing.instrumentFetch(async () => { calls += 1; return jsonResponse(usagePayload()); });
      const ledger = bridge();
      await assert.rejects(
        () => billing.runScope(
          boxFor(billing, ledger.post, new Map(), { operationType: item.operationType, requestId: `off-${item.operationType}`, env: { WECHAT_APP_ID: "wx1234" } }),
          () => item.via === "billCall"
            ? billing.billCall({ model: item.model, url: item.url, body: item.body, call: async () => { calls += 1; return {}; } })
            : fetcher(item.url, { method: "POST", body: item.body, headers: item.headers }),
        ),
        /算力账本尚未开通|暂不能使用在线模型/,
      );
      assert.equal(calls, 0, item.operationType + " " + item.model);
      assert.equal(ledger.posts.length, 0, item.operationType);
    }
    await assert.rejects(
      () => billing.billCall({ model: "music-2.5", url: "https://api.302.ai/minimaxi/v1/music_generation", body: "{}", call: async () => ({ ok: true }) }),
      /算力账本尚未开通|暂不能使用在线模型/,
    );
  } finally {
    if (previous === undefined) delete process.env.SHIGUANG_COMPUTE_ENABLED;
    else process.env.SHIGUANG_COMPUTE_ENABLED = previous;
  }
});

test("账本配置缺失且开关已开时所有计费模型入口零供应商调用", async () => {
  for (const item of MODEL_ENTRIES) {
    let calls = 0;
    const fetcher = billing.instrumentFetch(async () => { calls += 1; return jsonResponse(usagePayload()); });
    const broken = { async post() { throw new Error("COMPUTE_NOT_CONFIGURED"); } };
    await assert.rejects(
      () => billing.runScope(
        boxFor(billing, broken.post, new Map(), { operationType: item.operationType, requestId: `cfg-${item.model}`, env: enabledEnv() }),
        () => item.via === "billCall"
          ? billing.billCall({ model: item.model, url: item.url, body: item.body, call: async () => { calls += 1; return {}; } })
          : fetcher(item.url, { method: "POST", body: item.body, headers: item.headers }),
      ),
      /算力暂不可用|尚未开通|配置/,
    );
    assert.equal(calls, 0, item.model);
  }
});

test("低余额时每一类模型都在供应商前被阻断", async () => {
  const cases = [
    { operationType: "chatInterview", url: DEEPSEEK, model: billing.DEEPSEEK_MODEL, body: JSON.stringify({ model: billing.DEEPSEEK_MODEL, max_tokens: 8, messages: [{ role: "user", content: "x" }] }) },
    { operationType: "storyImages", url: "https://tokenhub.tencentmaas.com/v1/wand/hunyuan-image/v3-generation", model: "hy-image-v3", body: JSON.stringify({ model: "hy-image-v3", prompt: "灯" }) },
    { operationType: "storyAudio", url: "https://api.302.ai/minimaxi/v1/music_generation", model: "music-2.5", body: JSON.stringify({ model: "music-2.5" }) },
    { operationType: "organizeMemory", url: "https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit", model: "volc.seedasr.auc", body: JSON.stringify({ durationMs: 60_000 }), headers: { "X-Api-Resource-Id": "volc.seedasr.auc" } },
    { operationType: "storyAudio", url: "https://tts.tencentcloudapi.com", model: "tencent-tts", body: JSON.stringify({ chars: 100, VoiceType: 101001, textDigest: "abc" }) },
  ];
  for (const item of cases) {
    const ledger = bridge({ balance: 1 });
    let calls = 0;
    const fetcher = billing.instrumentFetch(async () => { calls += 1; return jsonResponse({}); });
    await assert.rejects(
      () => billing.runScope(
        boxFor(billing, ledger.post, new Map(), { operationType: item.operationType, requestId: `lowbal-${item.model || item.operationType}` }),
        () => item.model === "tencent-tts"
          ? billing.billCall({ model: item.model, url: item.url, body: item.body, call: async () => { calls += 1; return {}; } })
          : fetcher(item.url, { method: "POST", body: item.body, headers: item.headers }),
      ),
      /算力不足/,
    );
    assert.equal(calls, 0, item.operationType + " " + (item.model || item.url));
  }
});

test("未知计费失败重试复用同一逻辑操作 id，真正的新操作使用新 id", async () => {
  const { computeOperationId, noteComputeOperationOutcome } = require("../miniprogram/services/computeRequest");
  const first = computeOperationId("organize:memory-1");
  const retryUnknown = computeOperationId("organize:memory-1", { retry: true, lastError: Object.assign(new Error("算力结果尚未确认"), { code: "COMPUTE_REPLAY" }) });
  noteComputeOperationOutcome("organize:memory-1", Object.assign(new Error("算力结果尚未确认"), { code: "SUBMISSION_UNKNOWN" }));
  const retryStill = computeOperationId("organize:memory-1", { retry: true, lastError: { code: "SUBMISSION_UNKNOWN" } });
  noteComputeOperationOutcome("organize:memory-1", null);
  const fresh = computeOperationId("organize:memory-1");
  const other = computeOperationId("organize:memory-2");
  assert.equal(typeof first, "string");
  assert.equal(retryUnknown, first);
  assert.equal(retryStill, first);
  assert.notEqual(fresh, first);
  assert.notEqual(other, first);
  assert.notEqual(newComputeRequestId(), newComputeRequestId());
});

test("微信超时信封及本地回退重试保留操作号，并发同一操作共用一个号", async () => {
  const { withComputeRequest } = require("../miniprogram/services/computeRequest");
  const key = "organize:cloud-timeout";
  let requestId;
  await assert.rejects(withComputeRequest(key, async id => {
    requestId = id;
    throw { errMsg: "cloud.callFunction:fail -504003 Invoking task timed out" };
  }));
  const fallback = await withComputeRequest(key, async id => {
    assert.equal(id, requestId);
    return { result: { billingState: { phase: "unknown" } } };
  });
  assert.equal(fallback.result.billingState.phase, "unknown");
  let finish;
  const inFlight = withComputeRequest(key, id => {
    assert.equal(id, requestId);
    return new Promise(resolve => { finish = resolve; });
  });
  await withComputeRequest(key, async id => { assert.equal(id, requestId); });
  finish();
  await inFlight;
  await withComputeRequest(key, async id => { assert.notEqual(id, requestId); });
});

test("小程序重启后仍用同一未知请求号，设备存储不含正文", async () => {
  const saved = new Map();
  const previousWx = global.wx;
  const computeModule = require.resolve("../miniprogram/services/computeRequest");
  global.wx = {
    cloud: { callFunction: async () => ({ result: { openid: "wallet-restart-synthetic" } }) },
    getStorageSync: key => saved.get(key),
    setStorageSync: (key, value) => saved.set(key, value),
    removeStorageSync: key => saved.delete(key),
  };
  try {
    await require("../miniprogram/services/cloudRoomStorage").currentFamilyId();
    const action = "organize:synthetic-test-input";
    let reservedId;
    await assert.rejects(require(computeModule).withComputeRequest(action, async id => {
      reservedId = id;
      throw { errCode: -504003 };
    }));
    assert.equal(saved.size, 1);
    assert.match([...saved.keys()][0], /^compute-request:v1:[a-f0-9]{64}$/);
    assert.deepEqual([...saved.values()], [reservedId]);
    delete require.cache[computeModule];
    const reloaded = require(computeModule);
    await reloaded.withComputeRequest(action, async id => assert.equal(id, reservedId));
    assert.equal(saved.size, 0);
    await reloaded.withComputeRequest(action, async id => assert.notEqual(id, reservedId));
  } finally {
    global.wx = previousWx;
  }
});

test("flash ASR 与克隆音色缺价时明确阻断且不调用供应商", async () => {
  for (const item of [
    { url: "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash", model: "volc.bigasr.auc_turbo", body: "{}", headers: { "X-Api-Resource-Id": "volc.bigasr.auc_turbo" } },
    { url: "https://tts.tencentcloudapi.com", model: "tencent-tts", body: JSON.stringify({ chars: 100, VoiceType: 200000000, FastVoiceType: "fast-1", textDigest: "abc" }) },
  ]) {
    assert.equal(billing.quoteCall({ url: item.url, model: item.model, body: item.body, headers: item.headers, env: {} }), null);
    const ledger = bridge();
    let calls = 0;
    const fetcher = billing.instrumentFetch(async () => { calls += 1; return jsonResponse({}); });
    await assert.rejects(
      () => billing.runScope(
        boxFor(billing, ledger.post, new Map(), { operationType: "storyAudio", requestId: "unpriced-1" }),
        () => fetcher(item.url, { method: "POST", body: item.body, headers: item.headers }),
      ),
      /计费暂未配置|暂未配置/,
    );
    assert.equal(calls, 0);
    assert.equal(ledger.posts.length, 0);
  }
});

test("旧配图任务缺少冻结主体时隔离，不开图也不错扣", async () => {
  const ledger = bridge();
  const holdStore = new Map();
  const jobs = new Map();
  const jobId = "family_trusted_openid_req-old-0001";
  jobs.set(jobId, {
    _id: jobId, familyId: "family_trusted_openid", requesterOpenId: "trusted_openid", requestId: "req-old-0001",
    memberId: "owner", storyId: "story-a", chapterId: "chapter-a", purpose: "illustration",
    provider: "tokenhub", model: "hy-image-v3", prompt: "旧巷里的灯。", width: 1024, height: 1024, seed: 1,
    status: "queued", source: { textHash: "abc" },
  });
  let providerCalls = 0;
  const handlers = createStoryImageHandlers({
    repo: {
      async getJob(id) { return jobs.get(id) && structuredClone(jobs.get(id)); },
      async updateJob(id, patch) { jobs.set(id, { ...jobs.get(id), ...structuredClone(patch) }); },
      async claimJob(id, fromStatuses, patch) {
        const current = jobs.get(id);
        if (!current || !fromStatuses.includes(current.status)) return false;
        jobs.set(id, { ...current, ...structuredClone(patch) });
        return true;
      },
      async assertStoryImageSource() {},
    },
    provider: { name: "tokenhub", model: "hy-image-v3", async generate() { providerCalls += 1; return { resultUrl: "https://tokenhub.example/image.png" }; } },
    storage: { async write() { return { fileID: "cloud://img" }; }, async tempUrls() { return {}; } },
    now: () => 1_000,
    log: { error() {}, info() {} },
  });
  await imageBilling.runScope(
    boxFor(imageBilling, ledger.post, holdStore, { operationType: "storyImages", requestId: "req-old-0001" }),
    () => handlers.status({ openid: "trusted_openid" }, { familyId: "family_trusted_openid", storyId: "story-a", jobId }),
  );
  assert.equal(providerCalls, 0);
  assert.equal(jobs.get(jobId).status, "failed");
  assert.equal(jobs.get(jobId).errorCode, "BILLING_IDENTITY_REQUIRED");
  assert.equal(ledger.posts.length, 0);
});

test("ASR 查询在供应商未给出可信时长前不结算，随后按可信时长只结算一次，并忽略无关字段", async () => {
  const ledger = bridge();
  const holdStore = new Map();
  const postsAt = () => ledger.posts.filter((item) => item.action === "settle");
  let queries = 0;
  const fetcher = organizeBilling.instrumentFetch(async (url) => {
    if (String(url).endsWith("/submit")) return jsonResponse({}, { "X-Api-Status-Code": "20000000" });
    queries += 1;
    if (queries < 2) return jsonResponse({ result: { text: "", forgedDurationMs: 999999 }, durationHint: 999999 }, { "X-Api-Status-Code": "20000001" });
    return jsonResponse({ result: { text: "纸船。", additions: { duration: "2500" } } }, { "X-Api-Status-Code": "20000000" });
  });
  await organizeBilling.runScope(
    boxFor(organizeBilling, ledger.post, holdStore, { operationType: "organizeMemory", requestId: "asr-partial-1", context: CONTEXT }),
    async () => {
      const submit = await fetcher("https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit", { method: "POST", headers: { "X-Api-Resource-Id": "volc.seedasr.auc" }, body: "{}" });
      await submit.json();
      const first = await fetcher("https://openspeech.bytedance.com/api/v3/auc/bigmodel/query", { method: "POST", headers: { "X-Api-Resource-Id": "volc.seedasr.auc" }, body: "{}" });
      await first.json();
      assert.equal(postsAt().length, 0);
      const second = await fetcher("https://openspeech.bytedance.com/api/v3/auc/bigmodel/query", { method: "POST", headers: { "X-Api-Resource-Id": "volc.seedasr.auc" }, body: "{}" });
      await second.json();
    },
  );
  const settles = postsAt();
  assert.equal(ledger.posts.filter((item) => item.action === "reserve").length, 1);
  assert.equal(settles.length, 1);
  assert.equal(settles[0].fields.outcome.kind, "succeeded");
  assert.equal(settles[0].fields.outcome.verifiedCostMinor, billing.quoteCall({
    url: "https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit",
    model: "volc.seedasr.auc",
    body: JSON.stringify({ durationMs: 2500 }),
    env: {},
  }).verifiedMinor());
});

test("开关关闭时配图 list/status 仍可用且不会调用出图供应商", async () => {
  const previous = process.env.SHIGUANG_COMPUTE_ENABLED;
  delete process.env.SHIGUANG_COMPUTE_ENABLED;
  const openid = "trusted_openid";
  const familyId = `family_${openid}`;
  const requestId = "req-status-off-1";
  const jobId = `${familyId}_${requestId}`;
  const jobs = new Map();
  jobs.set(jobId, {
    _id: jobId, familyId, requesterOpenId: openid, requestId, memberId: "owner", storyId: "story-a",
    chapterId: "chapter-a", purpose: "illustration", provider: "tokenhub", model: "hy-image-v3",
    prompt: "旧巷里的灯。", width: 1024, height: 1024, seed: 1, status: "queued",
    source: { textHash: "abc" }, billingIdentity: { APPID: "wx1234", OPENID: openid },
  });
  let providerCalls = 0;
  const handlers = createStoryImageHandlers({
    repo: {
      async getJob(id) { return jobs.get(id) && structuredClone(jobs.get(id)); },
      async updateJob(id, patch) { jobs.set(id, { ...jobs.get(id), ...structuredClone(patch) }); },
      async claimJob(id, fromStatuses, patch) {
        const current = jobs.get(id);
        if (!current || !fromStatuses.includes(current.status)) return false;
        jobs.set(id, { ...current, ...structuredClone(patch) });
        return true;
      },
      async assertStoryImageSource() {},
      async isActiveStory() { return true; },
      async listStoryImages() { return []; },
      async listRecentStoryJobs() { return [...jobs.values()]; },
    },
    provider: { name: "tokenhub", model: "hy-image-v3", async generate() { providerCalls += 1; return { resultUrl: "https://tokenhub.example/image.png" }; } },
    storage: { async write() { return { fileID: "cloud://img" }; }, async tempUrls() { return {}; } },
    now: () => 1_000,
    log: { error() {}, info() {} },
  });
  try {
    const listed = await handlers.list({ openid }, { familyId, storyId: "story-a" });
    assert.ok(listed.pending.length >= 1);
    const viewed = await handlers.status({ openid }, { familyId, storyId: "story-a", jobId });
    assert.equal(providerCalls, 0);
    assert.equal(jobs.get(jobId).status, "queued");
    assert.equal(viewed.job.status, "queued");
  } finally {
    if (previous === undefined) delete process.env.SHIGUANG_COMPUTE_ENABLED;
    else process.env.SHIGUANG_COMPUTE_ENABLED = previous;
  }
});
