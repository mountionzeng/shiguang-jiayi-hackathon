const assert = require("node:assert/strict");
const test = require("node:test");

const cloud = require("../cloudfunctions/organizeMemory/index.js");
const { articleLengthOf, applyArticleLength, ARTICLE_LENGTHS, parseOrganizedMemory, validateTranscript, organizationBrief } = cloud._test;
const main = (event, dependencies = {}) => cloud.main(event, { skipGuard: true, ...dependencies });

function withModel(run) {
  const old = { ...process.env };
  const fetch = global.fetch;
  process.env.ORGANIZE_AI_API_KEY = "test";
  process.env.ORGANIZE_AI_MODEL = "test";
  let payload;
  global.fetch = async (_url, options) => {
    payload = JSON.parse(options.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      title: "长文", body: "桂".repeat(900), summary: "长文", emotions: [], people: [], places: [],
    }) } }] }) };
  };
  return Promise.resolve().then(() => run(() => payload)).finally(() => {
    global.fetch = fetch;
    for (const key of ["ORGANIZE_AI_API_KEY", "ORGANIZE_AI_MODEL"]) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  });
}

test("档位解析只接受短/中/长，不传或非法值保持旧契约", () => {
  assert.deepEqual(ARTICLE_LENGTHS, {
    short: { chars: 300, maxTokens: 1200 },
    medium: { chars: 800, maxTokens: 2600 },
    long: { chars: 1500, maxTokens: 4500 },
  });
  assert.deepEqual(articleLengthOf({ articleLength: "long" }), { key: "long", chars: 1500, maxTokens: 4500 });
  assert.equal(articleLengthOf({}), null);
  assert.equal(articleLengthOf({ articleLength: "unlimited" }), null);
  assert.equal(articleLengthOf({ articleLength: " LONG " }), null, "不放松为大小写不敏感，避免悄悄开启档位");
});

test("档位说明覆盖所有旧 500 字措辞并保留不凑字", () => {
  const brief = organizationBrief("memoir");
  const plain = applyArticleLength(brief, null);
  assert.equal(plain, brief, "不传档位时零变化");
  assert.match(brief.rule, /不超过 500 字/);

  const long = applyArticleLength(brief, articleLengthOf({ articleLength: "long" }));
  assert.match(long.rule, /不超过 1500 字/);
  assert.doesNotMatch(long.rule, /不超过 500 字|最多 500 字/);
  assert.match(long.rule, /不设最低字数、不凑字、事实不足时宁可短/);
  assert.match(long.system, /文章篇幅档位：约 1500 字/);

  const guide = require("../cloudfunctions/organizeMemory/articleWritingGuide.js").ARTICLE_WRITING_GUIDE;
  const withGuide = applyArticleLength({ system: brief.system + "\n" + guide, rule: brief.rule },
    articleLengthOf({ articleLength: "medium" }));
  assert.doesNotMatch(withGuide.system, /最多\s*500\s*个字符/);
  assert.match(withGuide.system, /最多 800 个字符/);
  assert.match(withGuide.rule, /不超过 800 字/);

  const note = applyArticleLength(organizationBrief("note"), articleLengthOf({ articleLength: "short" }));
  assert.match(note.rule, /不超过 260 字/, "随手记的 260 字上限保留，不被短档 300 字抬高");
});

test("长档正文可超过 500 字，超过档位上限仍抛错；默认档位维持 500", () => {
  const content = JSON.stringify({ title: "长文", body: "桂".repeat(900), summary: "长文" });
  assert.throws(() => parseOrganizedMemory(content, ["素材"], "note"), /MEMORY_BODY_TOO_LONG/);
  assert.equal(parseOrganizedMemory(content, ["素材"], "note", false, 1500).body.length, 900);
  assert.throws(() => parseOrganizedMemory(content, ["素材"], "note", false, 800), /MEMORY_BODY_TOO_LONG/);
  // 默认标题/摘要的种子截断不能把正文截断。
  const parsed = parseOrganizedMemory(content, ["素材"], "note", false, 1500);
  assert.equal(parsed.body, "桂".repeat(900));
});

test("输入窗口随档位放宽，段数与 8 段上限不放松", () => {
  assert.throws(() => validateTranscript(["桂".repeat(501)]), /TRANSCRIPT_TOO_LONG/);
  assert.equal(validateTranscript(["桂".repeat(900)], 1500)[0].length, 900);
  assert.throws(() => validateTranscript(["桂".repeat(1600)], 1500), /TRANSCRIPT_TOO_LONG/);
  assert.throws(() => validateTranscript(Array.from({ length: 9 }, () => "一段"), 1500), /TRANSCRIPT_TOO_LONG/);
});

test("成文请求：长档带 max_tokens 与档位 prompt，旧调用零变化", async () => withModel(async getPayload => {
  const event = { transcript: ["一段回忆素材"], memoryType: "note", articleLength: "long" };
  const result = await main(event);
  const payload = getPayload();
  assert.equal(payload.max_tokens, 4500);
  assert.match(payload.messages[0].content, /文章篇幅档位：约 1500 字/);
  assert.doesNotMatch(payload.messages[0].content, /最多 500 字|不超过 500 字|不得超过500个字符/);
  assert.match(payload.messages[1].content, /约 1500 字/);
  assert.equal(result.body.length, 900, "长档正文不能被 500 字上限丢掉");
  assert.equal(result.generationMode, "cloud-ai");

  // 旧调用面对同样 900 字输出仍按 500 字契约拒绝，证明档位没有悄悄改变旧行为。
  await assert.rejects(main({ transcript: ["一段回忆素材"], memoryType: "note" }), /MEMORY_BODY_TOO_LONG/);
  const legacyPayload = getPayload();
  assert.equal(legacyPayload.max_tokens, undefined, "旧调用不带 max_tokens");
  assert.match(legacyPayload.messages[1].content, /500 字|260 字/, "旧调用的 userMessage 仍是旧字数契约");
}));

test("档位不放松 articleGuidance 一轮 clarification 与不凑字策略", async () => withModel(async getPayload => {
  await main({
    transcript: ["一段回忆素材"], memoryType: "note", articleGuidance: true,
    writingMode: "compose", sourceOnly: true, articleLength: "long",
    conversation: [{ role: "user", content: "想留点什么" }],
  });
  const payload = getPayload();
  assert.equal(payload.max_tokens, 4500);
  assert.match(payload.messages[0].content, /必须仅返回 clarification/);
  assert.match(payload.messages[0].content, /不设最低字数、不凑字/);
}));
