const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { installComputeWalletForTests, withUniqueBillingId } = require('./helpers/computeWalletHarness');
const wallet = installComputeWalletForTests({ operationType: 'chatInterview' });
const { createHash } = require('node:crypto');
const { createTextMeter, readRecentTextUsage, tokenUsage, estimate, peakAt } = require('../cloudfunctions/chatInterview/textComputeUsage');
const BASE = 'https://tokenhub.tencentmaas.com/v1', MODEL = 'deepseek/deepseek-flash';
const requestOptions = () => ({ body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'private prompt' }] }) });
const submit = (m, options = requestOptions()) => withUniqueBillingId(() => m.fetch(BASE + '/chat/completions', options));
const PEAK = Date.parse('2026-09-24T02:00:00Z');
const identity = { accountId: 'account_' + 'a'.repeat(24) };
const usage = { prompt_tokens: 1138, completion_tokens: 268, total_tokens: 1406,
  prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 205 } };
function fixture() {
  const records = new Map(); let writes = 0;
  const db = { failWrite: 0, collection(name) {
    return { doc(id) { return {
      async set({ data }) { if (++writes === db.failWrite) throw new Error('offline'); records.set(name + ':' + id, structuredClone(data)); },
      async get() { const data = records.get(name + ':' + id); if (!data) throw new Error('not found'); return { data: structuredClone(data) }; },
    }; }, where(filter) { return { orderBy(key, direction) {
      assert.equal(key, 'startedAt'); assert.equal(direction, 'desc');
      return { limit(n) { assert.equal(n, 10); return { async get() {
        return { data: [...records.entries()].filter(([k, v]) => k.startsWith(name + ':') && v.accountId === filter.accountId)
          .map(([, v]) => structuredClone(v)).sort((a, b) => b.startedAt - a.startedAt).slice(0, n) };
      } }; } };
    } }; } };
  } };
  return { db, records };
}
function response(content = 'private result', u = usage, status = 200) {
  return { ok: status === 200, status, headers: { get: () => 'provider-id' },
    json: async () => ({ id: 'completion-id', usage: u, choices: [{ message: { content } }] }) };
}
function meter(db, fetcher, extra = {}) {
  return createTextMeter({ db, identity, kind: 'chatInterview', model: MODEL, baseUrl: BASE,
    fetcher, now: () => PEAK, env: { TEXT_COMPUTE_USAGE_ENABLED: 'true' }, ...extra });
}

test('known real samples convert to compute, cache input is not counted twice, reasoning is not added', () => {
  assert.equal(estimate(tokenUsage({ usage }), MODEL, BASE, PEAK, PEAK), 8840);
  const cached = tokenUsage({ usage: { ...usage, prompt_tokens_details: { cached_tokens: 100 } } });
  assert.equal(estimate(cached, MODEL, BASE, PEAK, PEAK), 8448);
  const quiet = Date.parse('2026-09-26T02:00:00Z');
  assert.equal(estimate(tokenUsage({ usage }), MODEL, BASE, quiet, quiet), 4420);
  assert.equal(estimate({ input: 1, output: 0, cached: 1 }, MODEL, BASE, PEAK, PEAK), 1);
});
test('weekday Beijing boundaries, unknown models, invalid and missing usage never become free', () => {
  for (const [time, expected] of [['00:59:59', false], ['01:00:00', true], ['04:00:00', false], ['06:00:00', true], ['10:00:00', false]])
    assert.equal(peakAt(Date.parse('2026-09-24T' + time + 'Z')), expected);
  assert.equal(estimate(tokenUsage({ usage }), 'unknown', BASE, PEAK, PEAK), null);
  assert.equal(estimate(tokenUsage({ usage }), MODEL, BASE, PEAK, Date.parse('2026-09-24T04:00:00Z')), null);
  for (const u of [undefined, {}, { ...usage, prompt_tokens: -1 }, { ...usage, total_tokens: 1 },
    { ...usage, prompt_tokens_details: {} }, { ...usage, prompt_tokens_details: { cached_tokens: 2000 } }])
    assert.equal(tokenUsage({ usage: u }), null);
});
test('persists before provider submission; each retry has its own ID and both usages contribute', async () => {
  const { db, records } = fixture(); const ids = [];
  const m = meter(db, async (_url, options) => {
    const row = [...records.values()][0]; assert.equal(row.attempts.at(-1).estimatedMicros, null);
    ids.push(options.headers['X-Request-ID']); return response();
  });
  for (let i = 0; i < 2; i++) await submit(m, { ...requestOptions(), headers: { Authorization: 'secret-token' } });
  assert.notEqual(ids[0], ids[1]); assert.equal(m.snapshot().estimatedMicros, 17680);
  const serialized = JSON.stringify([...records.values()]);
  assert.doesNotMatch(serialized, /secret-token|private prompt|private result/);
  assert.equal(m.snapshot().status, 'tariff_estimate');
  await assert.rejects(submit(m), /ATTEMPT_LIMIT/);
});
test('network failures, missing usage and error responses remain pending, known subtotal is separate', async () => {
  const { db } = fixture(); let calls = 0;
  const m = meter(db, async () => ++calls === 1 ? response() : response('', null, 400));
  await submit(m); await submit(m);
  assert.equal(m.snapshot().estimatedMicros, null); assert.equal(m.snapshot().knownMicros, 8840);
  assert.equal(m.snapshot().unknownAttempts, 1);
  const n = meter(db, async () => { throw new Error('network'); });
  await assert.rejects(submit(n), /network/);
  assert.equal(n.snapshot().status, 'pending_reconciliation');
  assert.deepEqual(wallet.posts.filter(p => p.action === 'settle').map(p => p.fields.outcome.kind),
    ['succeeded', 'not_charged_failure', 'submission_unknown']);
  assert.deepEqual([...wallet.reserved.values()].map(r => r.phase), ['settled', 'released', 'frozen']);
});
test('pre-write failure prevents network; post-write failure leaves durable pending receipt', async () => {
  const first = fixture(); first.db.failWrite = 1;
  await assert.rejects(submit(meter(first.db, () => { assert.fail('must not call provider'); })), /offline/);
  assert.equal(wallet.posts.length, 0, 'failed usage pre-write must not reserve or call the provider');
  const second = fixture(); second.db.failWrite = 2;
  const m = meter(second.db, async () => response()); await submit(m);
  assert.equal([...second.records.values()][0].attempts[0].estimatedMicros, null);
  assert.equal(m.snapshot().recordingFailed, true);
  assert.deepEqual(wallet.posts.map(p => p.action), ['reserve', 'settle']);
  assert.equal(wallet.posts[1].fields.outcome.kind, 'succeeded');
});
test('disabled usage metering still reserves and settles the wallet without requiring a usage database', async (t) => {
  const providerResponse = response();
  const options = { headers: { Authorization: 'private-credential' }, body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'private-prompt' }] }) };
  const calls = [];
  const logs = [];
  t.mock.method(console, 'info', (...args) => logs.push(args));
  const fetcher = async (...args) => { calls.push(args); return providerResponse; };
  const m = createTextMeter({ fetcher, env: {} });
  const result = await submit(m, options);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], BASE + '/chat/completions');
  assert.equal(calls[0][1], options);
  assert.equal(result.ok, providerResponse.ok);
  assert.equal(result.status, providerResponse.status);
  assert.equal(result.headers, providerResponse.headers);
  assert.deepEqual(await result.json(), await providerResponse.json());
  assert.equal(m.snapshot(), null);
  assert.deepEqual(wallet.posts.map(p => p.action), ['reserve', 'settle']);
  assert.ok(wallet.posts.every(p => p.context.OPENID === 'test_openid'));
  assert.equal(wallet.posts[1].fields.outcome.kind, 'succeeded');
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], 'TEXT_AI_STAGE_TIMING');
  const timing = JSON.parse(logs[0][1]);
  assert.equal(timing.meteringEnabled, false);
  assert.equal(timing.pendingWriteMs, null);
  assert.equal(timing.receiptWriteMs, null);
  assert.ok(Number.isFinite(timing.providerMs) && timing.providerMs >= 0);
  assert.doesNotMatch(JSON.stringify(logs), /private-|provider-id|completion-id|tokenhub/);
  const failure = new Error('provider unavailable');
  const failed = createTextMeter({ fetcher: async () => { throw failure; }, env: {} });
  await assert.rejects(submit(failed, options), error => error === failure);
  assert.equal(wallet.posts.at(-1).fields.outcome.kind, 'submission_unknown');
  // Usage logging and the shared-wallet gate are independent switches.
  const billing = require('../cloudfunctions/chatInterview/computeBilling');
  for (const enabled of [false, true]) {
    for (const flag of [undefined, 'false']) {
      const before = wallet.posts.length;
      const closed = createTextMeter({ db: fixture().db, identity, kind: 'chatInterview', model: MODEL, baseUrl: BASE,
        env: { TEXT_COMPUTE_USAGE_ENABLED: String(enabled) },
        fetcher: async () => assert.fail('disabled wallet must never call provider') });
      const scope = billing.createScope({ env: { SHIGUANG_COMPUTE_ENABLED: flag } });
      await assert.rejects(billing.runScope(scope, () => closed.fetch(BASE + '/chat/completions', options)),
        error => error.code === 'COMPUTE_DISABLED');
      assert.equal(wallet.posts.length, before);
    }
  }
});
test('history reads only the server-resolved migrated account, strips internal fields and rejects other apps/revoked accounts', async () => {
  const { db, records } = fixture();
  const context = { APPID: 'wx123', OPENID: 'person_a' };
  const env = { TEXT_COMPUTE_USAGE_ENABLED: 'true', WECHAT_APP_ID: context.APPID };
  const key = 'user_accounts:account_' + createHash('sha256').update(context.OPENID).digest('hex').slice(0, 24);
  records.set(key, { status: 'active', wxOpenId: context.OPENID, accountId: identity.accountId });
  await submit(meter(db, async () => response()));
  await submit(meter(db, async () => response(), { identity: { accountId: 'account_' + 'b'.repeat(24) } }));
  const result = await readRecentTextUsage(db, context, env);
  assert.equal(result.operations.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /accountId|providerRequestId|priceVersion|CNY|model|prompt/);
  await assert.rejects(readRecentTextUsage(db, { ...context, APPID: 'wxWrong' }, env), /AUTH_REQUIRED/);
  records.get(key).status = 'revoked';
  await assert.rejects(readRecentTextUsage(db, context, env), /AUTH_REQUIRED/);
});
test('all deployable copies match and rules deny direct database access', () => {
  const canonical = fs.readFileSync(require.resolve('../cloudfunctions/chatInterview/textComputeUsage'), 'utf8');
  for (const name of ['organizeMemory', 'generateBiography', 'getOpenId'])
    assert.equal(fs.readFileSync(require.resolve(`../cloudfunctions/${name}/textComputeUsage`), 'utf8'), canonical);
  const rule = require('../deploy/text-compute/database.rules.json').collections.text_compute_operations;
  assert.deepEqual(rule, { read: false, write: false });
});

test('real cloud handlers record empty-response retry, timeout fallback and parsed-output failure before business handling', async () => {
  const names = ['AI_API_KEY', 'AI_MODEL', 'AI_BASE_URL', 'CHAT_AI_MODEL', 'CHAT_AI_BASE_URL', 'ORGANIZE_AI_MODEL', 'ORGANIZE_AI_BASE_URL', 'TEXT_COMPUTE_USAGE_ENABLED'];
  const previous = Object.fromEntries(names.map(n => [n, process.env[n]])); const originalFetch = global.fetch;
  try {
    for (const n of names) delete process.env[n];
    Object.assign(process.env, { AI_API_KEY: 'test-key', AI_MODEL: MODEL, AI_BASE_URL: BASE, TEXT_COMPUTE_USAGE_ENABLED: 'true' });
    const { db, records } = fixture(); const deps = { skipGuard: true, db, identity };
    let calls = 0;
    global.fetch = async () => response(++calls === 1 ? '' : JSON.stringify({ dimension: 'place', text: '当时在哪儿？' }));
    const chat = await require('../cloudfunctions/chatInterview').main({ answer: '小时候夏天会乘凉。' }, deps);
    assert.equal(calls, 2); assert.equal(chat.computeUsage.attempts, 2); assert.ok(chat.computeUsage.estimatedMicros > 0);
    global.fetch = async () => { const error = new Error('aborted'); error.name = 'AbortError'; throw error; };
    const organized = await require('../cloudfunctions/organizeMemory').main({ transcript: ['小时候夏天会乘凉。'], memoryType: 'note' }, deps);
    assert.equal(organized.computeUsage.status, 'pending_reconciliation');
    global.fetch = async () => response('');
    await assert.rejects(require('../cloudfunctions/generateBiography').main({ memories: [{ authorName: '甲', relation: '本人', text: '小时候夏天会乘凉。' }] }, deps), /EMPTY_MODEL_OUTPUT/);
    const row = [...records.values()].find(r => r.kind === 'generateBiography');
    assert.ok(row.attempts[0].estimatedMicros > 0);
    assert.equal([...records.keys()].filter(k => k.startsWith('text_compute_operations:')).length, 3);
    const holds = [...records.entries()].filter(([k]) => k.startsWith('compute_billing_holds:')).map(([, v]) => v);
    assert.equal(holds.length, 4, 'both chat retry attempts and the other two handlers keep separate holds');
    assert.deepEqual(holds.map(h => h.phase).sort(), ['frozen', 'settled', 'settled', 'settled']);
    assert.equal(wallet.posts.filter(p => p.action === 'reserve').length, 4);
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});


test('search usage stays pending reconciliation instead of pretending the text-only estimate includes search',async()=>{
  const f=fixture();const m=meter(f.db,async()=>response('资料',{...usage,tool_usage:{web_search_call:2}}));
  const res=await submit(m,{body:JSON.stringify({model:MODEL,messages:[{role:'user',content:'资料'}],web_search_options:{enable:true}})});await res.json();
  assert.equal(m.snapshot().status,'pending_reconciliation');
  assert.equal(m.snapshot().estimatedMicros,null);
  assert.equal([...f.records.values()][0].attempts[0].searchCalls,2);
});
