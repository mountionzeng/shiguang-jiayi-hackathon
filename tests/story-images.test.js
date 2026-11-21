const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {installComputeWalletForTests, withUniqueBillingId}=require('./helpers/computeWalletHarness');
installComputeWalletForTests({operationType:'storyImages'});

const core = require("../cloudfunctions/storyImages/core.js");
const tokenhub = require("../cloudfunctions/storyImages/tokenhub.js");
const scene = require("../cloudfunctions/storyImages/scene.js");
const quality = require("../cloudfunctions/storyImages/quality.js");
const reference = require("../cloudfunctions/storyImages/reference.js");
const { createStoryImageHandlers } = require("../cloudfunctions/storyImages/flow.js");

const FIXTURE_VISION_USAGE = { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 };
const OWNER_OPENID = "o-owner";
const FAMILY = "family_o-owner";
const T0 = Date.parse("2026-09-13T02:00:00.000Z");

function revisionRecord({ id, savedAt, memberId = "owner", chapters }) {
  return {
    familyId: FAMILY,
    memberId,
    draftType: "manuscript-revision",
    revision: {
      id,
      memberId,
      savedAt,
      draft: { title: "", paragraphs: [], sourceCount: 0, generatedAt: "", generationMode: "cloud-ai", chapters },
    },
  };
}

const CHAPTER = {
  id: "chapter-1",
  title: "老院子",
  memoryIds: [],
  content: [{ text: "那年冬天，" }, { photoId: "photo-abc" }, { text: "奶奶在院子里晒被子。" }],
};

function aigcMetadataFake(calls) {
  return {
    configured: true,
    produceIdFor(sourceId) { return `aigc-${sourceId.length}`; },
    write(buffer, contentType, produceId) {
      calls.aigc.push({ buffer: Buffer.from(buffer), contentType, produceId });
      return { buffer: Buffer.concat([buffer, Buffer.from("-with-aigc")]), contentType, produceId };
    },
    writeForSource(buffer, contentType, sourceId) {
      return this.write(buffer, contentType, this.produceIdFor(sourceId));
    },
  };
}

function memoryRepo() {
  const jobs = new Map();
  const images = new Map();
  const stories = new Map();
  const memories = new Map();
  const imageLinks = new Map();
  const jobLinks = new Map();
  let drafts = [];
  return {
    jobs,
    images,
    stories,
    memories,
    imageLinks,
    jobLinks,
    beforeSoftDelete: undefined,
    setDrafts(records) {
      drafts = records;
      for(const record of records.filter(item=>item.storyId && item.revision)) {
        const current=stories.get(record.storyId);
        if(!current || String(record.revision.savedAt).localeCompare(String(current.savedAt || ''))>=0)stories.set(record.storyId,{familyId:record.familyId,id:record.storyId,currentRevisionId:record.revision.id,savedAt:record.revision.savedAt});
      }
    },
    setStory(storyId,patch={}) { stories.set(storyId,{familyId:FAMILY,id:storyId,...stories.get(storyId),...patch}); },
    setMemory(id,patch={}) { memories.set(id,{familyId:FAMILY,id,...memories.get(id),...patch}); },
    async listStoryMemories(familyId,story) {
      const ids = new Set(Array.isArray(story?.memoryIds) ? story.memoryIds : []);
      return [...memories.values()].filter(memory => memory.familyId === familyId && ids.has(memory.id) && !memory.deletedAt && !memory.sourcePolicyRequired && !memory.sourceIds);
    },
    linkImage(storyId,imageId) { imageLinks.set(storyId+'|'+imageId,{familyId:FAMILY,storyId,imageId}); },
    linkJob(storyId,jobId) { jobLinks.set(storyId+'|'+jobId,{familyId:FAMILY,storyId,jobId}); },
    async isActiveStory(familyId,storyId) { const story=stories.get(storyId);return Boolean(story && story.familyId===familyId && !story.deletedAt); },
    async isImageLinkedToStory(familyId,storyId,imageId) { return imageLinks.get(storyId+'|'+imageId)?.familyId===familyId; },
    async isJobLinkedToStory(familyId,storyId,jobId) { return jobLinks.get(storyId+'|'+jobId)?.familyId===familyId; },
    async listImageStoryIds(familyId,imageId) { return [...imageLinks.values()].filter(link=>link.familyId===familyId && link.imageId===imageId).map(link=>link.storyId); },
    async getJob(id) { const job = jobs.get(id); return job && { ...job }; },
    async createJob(id, data) {
      const existing = jobs.get(id);
      if (existing) return { ...existing };
      jobs.set(id, { ...data, _id: id });
    },
    async createJobForActiveStory(id,data) {
      const existing=jobs.get(id);
      if(existing)return {...existing};
      const story=stories.get(data.storyId);
      if(!story || story.familyId!==data.familyId || story.deletedAt)throw new core.StoryImageError('STORY_NOT_FOUND','这本故事书已不可用，请返回书架');
      if(story.currentRevisionId!==data.sourceRevisionId)throw new core.StoryImageError('REVISION_CHANGED','书稿版本已经变化，请重新配图');
      const record=drafts.find(item=>item.familyId===data.familyId&&item.storyId===data.storyId&&item.revision?.id===data.sourceRevisionId);
      if(!record)throw new core.StoryImageError('STORY_NOT_FOUND','这本故事书已不可用，请返回书架');
      core.assertUnrestrictedStory(story,record.revision.draft);
      jobs.set(id,{...data,_id:id});
      return undefined;
    },
    async updateJob(id, patch) {
      if (!jobs.has(id)) throw new Error("document does not exist");
      jobs.set(id, { ...jobs.get(id), ...patch });
    },
    async claimJob(id, fromStatuses, patch) {
      const job = jobs.get(id);
      if (!job || !fromStatuses.includes(job.status)) return false;
      jobs.set(id, { ...job, ...patch });
      return true;
    },
    async countJobs({ familyId, memberId, storyId, dayKey, statuses }) {
      return [...jobs.values()].filter(job => job.familyId === familyId &&
        (!memberId || job.memberId === memberId) && (!storyId || job.storyId === storyId) && (!dayKey || job.dayKey === dayKey) &&
        statuses.includes(job.status)).length;
    },
    async listDraftRecords(familyId, memberId) {
      return drafts.filter(record => record.familyId === familyId && record.memberId === memberId);
    },
    async listStoryDraftRecords(familyId, storyId) {
      return drafts.filter(record => record.familyId === familyId && record.storyId === storyId);
    },
    async getActiveStoryDraft(familyId,storyId){
      const story=stories.get(storyId);
      const record=drafts.find(item=>item.familyId===familyId&&item.storyId===storyId&&item.revision?.id===story?.currentRevisionId);
      return story&&record?{story:{...story},revision:{...record.revision},draft:structuredClone(record.revision.draft)}:undefined;
    },
    async assertStoryImageSource(job){
      const context=await this.getActiveStoryDraft(job.familyId,job.storyId);
      if(!context)throw new core.StoryImageError('STORY_NOT_FOUND','这本故事书已不可用');
      if(context.revision.id!==job.sourceRevisionId)throw new core.StoryImageError('REVISION_CHANGED','书稿版本已经变化');
      core.assertUnrestrictedStory(context.story,context.draft);
      const memories=await this.listStoryMemories(job.familyId,context.story);
      const source=job.purpose === "cover" ? core.bookSource(context.draft,memories) : core.chapterSource(context.draft,job.chapterId,memories);
      if((source.fullTextHash || core.textHash(source.text))!==job.source?.textHash)
        throw new core.StoryImageError('REVISION_CHANGED','章节内容已经变化');
      if(job.source?.photoHash && source.photoHash!==job.source.photoHash)
        throw new core.StoryImageError('REVISION_CHANGED','章节照片已经变化');
      if(job.source?.storyImageReferenceHash && source.storyImageReferenceHash!==job.source.storyImageReferenceHash)
        throw new core.StoryImageError('REVISION_CHANGED','章节插图已经变化');
    },
    async createImage(id, data) { images.set(id, { ...data, _id: id }); },
    async getImage(id) { const image = images.get(id); return image && { ...image }; },
    async updateImage(id, patch) { images.set(id, { ...images.get(id), ...patch }); },
    async softDeleteImage(id,{familyId,storyIds,nowMs}) {
      if(this.beforeSoftDelete)await this.beforeSoftDelete();
      const image=images.get(id);
      if(!image || image.familyId!==familyId || image.deletedAtMs!==undefined)return 'missing';
      for(const storyId of storyIds || []) {
        const story=stories.get(storyId);
        const current=story?.currentRevisionId ? drafts.find(record=>record.revision?.id===story.currentRevisionId) : undefined;
        if(story?.coverImageId===id || core.draftReferencesStoryImage(current?.revision?.draft,id))return 'referenced';
      }
      images.set(id,{...image,deletedAtMs:nowMs});
      return 'deleted';
    },
    async listImages(familyId, memberId) {
      return [...images.values()].filter(image => image.familyId === familyId && image.memberId === memberId &&
        image.deletedAtMs === undefined);
    },
    async listRecentJobs(familyId, memberId, sinceMs) {
      return [...jobs.values()].filter(job => job.familyId === familyId && job.memberId === memberId &&
        job.createdAtMs >= sinceMs);
    },
    async listRecoverableJobs({ familyId, chapterId, purpose }) {
      return [...jobs.values()].filter(job => job.familyId === familyId && job.chapterId === chapterId && job.purpose === purpose &&
        ["submitted", "unknown"].includes(job.status));
    },
    async listStoryImages(familyId, storyId) {
      return [...images.values()].filter(image => image.familyId === familyId && image.storyId === storyId && image.deletedAtMs === undefined);
    },
    async listRecentStoryJobs(familyId, storyId, sinceMs) {
      return [...jobs.values()].filter(job => job.familyId === familyId && job.storyId === storyId && job.createdAtMs >= sinceMs);
    },
    async findImageByTrace(traceId) { return [...images.values()].find(image => image.moderationTraceId === traceId); },
    async listActiveJobs(limit) {
      return [...jobs.values()].filter(job => core.ACTIVE_STATUSES.includes(job.status)).slice(0, limit);
    },
    async listImagesPendingQuality(limit) {
      return [...images.values()].filter(image => image.quality === "pending" && image.deletedAtMs === undefined).slice(0, limit);
    },
  };
}

function harness({ provider = {}, deps = {} } = {}) {
  const repo = memoryRepo();
  repo.setDrafts([revisionRecord({ id: "revision-2", savedAt: "2026-09-12T10:00:00.000Z", chapters: [CHAPTER] })]);
  let clock = T0;
  const calls = { scene: [], reference: [], tempUrls: [], generate: [], download: [], aigc: [], upload: [], uploadBuffers: [], remove: [], moderation: [], readPhotos: [] };
  const handlers = createStoryImageHandlers({
    repo,
    provider: {
      name: "tokenhub",
      model: "hy-image-v3",
      configured: true,
      async generate(input) {
        calls.generate.push(input);
        return { resultUrl: "https://result.example/1.png", revisedPrompt: "短发女孩，浅蓝外套", providerJobId: "tokenhub-1", usageTokens: 1024 };
      },
      ...provider,
    },
    sceneConfigured: true,
    async extractScene(source) {
      calls.scene.push(source);
      return { scene: "冬天的院子里晒着被子", setting: "", objects: ["竹竿", "棉被"], light: "冬日午后", mood: "安静", eraHint: "", figures: [] };
    },
    referenceAnalyzer: {
      configured: true,
      async analyze(url) {
        calls.reference.push(url);
        return { style: "轻柔水彩", palette: ["暖白", "浅蓝"], figures: ["短发女孩，浅蓝外套"], objects: ["红围巾"] };
      },
      async analyzeChapterPhotos(urls) {
        calls.reference.push(urls);
        return { style: "柔和照片光", palette: ["暖白", "灰褐"], figures: ["蓝眼睛白灰长毛猫"], objects: ["猫"], photoReference: true };
      },
    },
    aigcMetadata: aigcMetadataFake(calls),
    storage: {
      async upload(cloudPath, buffer) {
        calls.upload.push(cloudPath);
        calls.uploadBuffers.push(Buffer.from(buffer));
        return `cloud://env/${cloudPath}`;
      },
      async tempUrls(fileIDs, maxAge) {
        calls.tempUrls.push({ fileIDs, maxAge });
        return Object.fromEntries(fileIDs.map(id => [id, `https://tmp.example/${encodeURIComponent(id)}`]));
      },
      async remove(fileIDs) { calls.remove.push(...fileIDs); },
    },
    moderation: { async check(input) { calls.moderation.push(input); return "trace-1"; } },
    async downloadImage(url) { calls.download.push(url); return { buffer: Buffer.from("png-bytes"), contentType: "image/png" }; },
    async readPhotos(input) {
      calls.readPhotos.push(input);
      return input.photoIds.map(photoId => ({ photoId, status: "ok", url: `https://tmp.example/${photoId}.jpg` }));
    },
    now: () => clock,
    log: { error() {} },
    ...deps,
  });
  return { repo, calls, handlers, tick(ms) { clock += ms; } };
}

const ctx = { openid: OWNER_OPENID };
const submitEvent = (requestId = "req-20260913-abcd1234") => ({
  familyId: FAMILY, memberId: "owner", chapterId: "chapter-1", requestId, purpose: "illustration",
});

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

// ---------- TokenHub 出图客户端 ----------

test("TokenHub 出图：同步接口、API Key 鉴权、关闭改写、明确带上 AI 生成水印", async () => {
  let sent;
  const client = tokenhub.createTokenHubImageClient({
    apiKey: "sk-test",
    fetchImpl: async (url, init) => {
      sent = { url, init };
      return jsonResponse(200, {
        id: "4-WandImage-abc", data: [{ url: "https://aigc-image.cos.myqcloud.com/x/result.png", revised_prompt: "改写后" }],
        request_id: "r", tokenhub_usage: { total_tokens: 1024 },
      });
    },
  });
  assert.equal(client.configured, true);
  const result = await client.generate({ prompt: "画面", width: 1024, height: 768, seed: 12345 });
  assert.deepEqual(result, {
    resultUrl: "https://aigc-image.cos.myqcloud.com/x/result.png", revisedPrompt: "改写后", providerJobId: "4-WandImage-abc", usageTokens: 1024,
  });
  assert.equal(sent.url, "https://tokenhub.tencentmaas.com/v1/wand/hunyuan-image/v3-generation");
  assert.equal(sent.init.method, "POST");
  assert.equal(sent.init.headers.Authorization, "Bearer sk-test");
  assert.deepEqual(JSON.parse(sent.init.body), { model: "hy-image-v3", prompt: "画面", size: "1024x768", seed: 12345, revise: false, footnote: "AI生成" });
  assert.equal(tokenhub.createTokenHubImageClient({ apiKey: "" }).configured, false);
});

test("TokenHub 出图可以携带最多三张参考图片 URL", async () => {
  let sent;
  const client = tokenhub.createTokenHubImageClient({
    apiKey: "sk-test",
    fetchImpl: async (url, init) => {
      sent = { url, body: JSON.parse(init.body) };
      return jsonResponse(200, { id: "4-WandImage-ref", data: [{ url: "https://aigc-image.cos.myqcloud.com/x/ref.png" }] });
    },
  });
  await client.generate({
    prompt: "画面",
    width: 1024,
    height: 768,
    referenceImages: ["https://tmp.example/photo-cat.jpg"],
  });
  assert.deepEqual(sent.body.images, ["https://tmp.example/photo-cat.jpg"]);
  await assert.rejects(client.generate({ prompt: "画面", width: 1024, height: 768, referenceImages: ["wxfile://local.jpg"] }), error => error.httpStatus === 400);
});

test("TokenHub 出图在云函数的 60 秒上限前停止并预留结果落库时间", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../deploy/wechat-cloud.manifest.json"), "utf8"));
  const functionTimeoutMs = manifest.cloudFunctions.storyImages.timeoutSeconds * 1_000;
  assert.equal(functionTimeoutMs, 60_000);
  assert.ok(tokenhub.IMAGE_GENERATE_TIMEOUT_MS >= 50_000);
  assert.ok(tokenhub.IMAGE_GENERATE_TIMEOUT_MS <= functionTimeoutMs - 8_000);
});

test("TokenHub 出图：拒绝的请求带着 HTTP 状态码抛出，成功却没有图片的算不确定", async () => {
  const refused = tokenhub.createTokenHubImageClient({ apiKey: "k", fetchImpl: async () => jsonResponse(422, {}) });
  await assert.rejects(refused.generate({ prompt: "p", width: 1024, height: 768 }), error => error.httpStatus === 422);
  const empty = tokenhub.createTokenHubImageClient({ apiKey: "k", fetchImpl: async () => jsonResponse(200, { data: [] }) });
  await assert.rejects(withUniqueBillingId(() => empty.generate({ prompt: "p", width: 1024, height: 768 })), error => error.httpStatus === undefined && error.message === "TOKENHUB_NO_IMAGE");
  const tooBig = tokenhub.createTokenHubImageClient({ apiKey: "k", fetchImpl: async () => { throw new Error("should not call"); } });
  await assert.rejects(tooBig.generate({ prompt: "p", width: 2048, height: 1024 }), error => error.httpStatus === 400);
  await assert.rejects(tooBig.generate({ prompt: "p", width: 1024, height: 768, seed: 0 }), error => error.httpStatus === 400);
});

test("两种配图尺寸都在 TokenHub 允许的范围内", () => {
  for (const style of Object.values(core.STYLES)) {
    assert.ok(style.width >= 512 && style.width <= 2048 && style.height >= 512 && style.height <= 2048);
    assert.ok(style.width * style.height <= tokenhub.MAX_IMAGE_AREA);
  }
});

test("结果图链接失效时标记为过期，并按文件魔数识别格式而不信响应头", async () => {
  await assert.rejects(
    tokenhub.downloadResult("https://x/1.png", { fetchImpl: async () => ({ ok: false, status: 403 }) }),
    error => error.expired === true,
  );
  await assert.rejects(
    tokenhub.downloadResult("https://x/1.png", { fetchImpl: async () => ({ ok: false, status: 502 }) }),
    error => !error.expired,
  );
  const image = await tokenhub.downloadResult("https://x/1.png", {
    fetchImpl: async () => ({
      ok: true, status: 200,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer,
    }),
  });
  assert.equal(image.contentType, "image/jpeg");
  assert.equal(image.buffer.length, 4);
  let downloadOptions;
  const webp = await tokenhub.downloadResult("https://x/2", {
    fetchImpl: async (_url, options) => {
      downloadOptions = options;
      return ({
      ok: true, status: 200,
      headers: { get: () => "application/octet-stream" },
      arrayBuffer: async () => Buffer.from("RIFF\u0004\u0000\u0000\u0000WEBP", "binary"),
      });
    },
  });
  assert.equal(webp.contentType, "image/webp");
  assert.equal(downloadOptions.headers.Accept, "image/png,image/jpeg");
  await assert.rejects(
    tokenhub.downloadResult("https://x/3", {
      fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => "image/png" }, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }),
    }),
    /RESULT_IMAGE_TYPE_UNSUPPORTED/,
  );
});

test("出图失败的结局：审核拦截、明确拒绝不记入已产生用量；超时、服务端错误算不确定", () => {
  assert.deepEqual(core.classifyGenerateError({ httpStatus: 422 }), { status: "blocked", errorCode: "CONTENT_BLOCKED" });
  assert.deepEqual(core.classifyGenerateError({ httpStatus: 429 }), { status: "failed", errorCode: "HTTP_429" });
  assert.deepEqual(core.classifyGenerateError({ httpStatus: 401 }), { status: "failed", errorCode: "HTTP_401" });
  assert.deepEqual(core.classifyGenerateError({ httpStatus: 500 }), { status: "unknown", errorCode: "HTTP_500" });
  assert.deepEqual(core.classifyGenerateError({ name: "AbortError" }), { status: "unknown", errorCode: "GENERATE_TIMEOUT" });
  assert.deepEqual(core.classifyGenerateError(new Error("TOKENHUB_NO_IMAGE")), { status: "unknown", errorCode: "GENERATE_UNCERTAIN" });
  assert.equal(core.MESSAGES.failed, "没画成，可以再试一次");
  assert.equal(core.MESSAGES.unknown, "不确定有没有画成，可能已经产生供应商费用");
});

// ---------- 校验与提示词 ----------

test("只有记忆之家的主人能生成配图", () => {
  assert.doesNotThrow(() => core.requireOwner(OWNER_OPENID, FAMILY));
  assert.throws(() => core.requireOwner("o-guest", FAMILY), error => error.code === "NOT_FAMILY_OWNER");
  assert.throws(() => core.requireOwner("", FAMILY), error => error.code === "OPENID_NOT_AVAILABLE");
});

test("章节插图和底图都能提交，封面要等故事有稳定编号", () => {
  assert.equal(core.normalizeSubmitInput(submitEvent()).purpose, "illustration");
  assert.equal(core.normalizeSubmitInput({ ...submitEvent(), purpose: "backdrop" }).purpose, "backdrop");
  assert.throws(() => core.normalizeSubmitInput({ ...submitEvent(), purpose: "cover" }), error => error.code === "INVALID_STORY");
  assert.throws(() => core.normalizeSubmitInput({ ...submitEvent(), purpose: "poster" }), error => error.code === "INVALID_PURPOSE");
  assert.throws(() => core.normalizeSubmitInput({ ...submitEvent(), requestId: "../x" }), error => error.code === "INVALID_REQUEST");
  const referenceImageId = `${FAMILY}_img_req-20260913-old00001`;
  assert.equal(core.normalizeSubmitInput({ ...submitEvent(), referenceImageId }).referenceImageId, referenceImageId);
  assert.throws(() => core.normalizeSubmitInput({ ...submitEvent(), referenceImageId: "../x" }), error => error.code === "INVALID_REFERENCE_IMAGE");
  assert.throws(() => core.normalizeSubmitInput({ ...submitEvent(), purpose: "backdrop", referenceImageId }), error => error.code === "INVALID_REFERENCE_PURPOSE");
});

test("章节正文取这个档案最新保存的版本，只读文字，不读照片引用", () => {
  const records = [
    revisionRecord({ id: "revision-1", savedAt: "2026-09-10T00:00:00.000Z", chapters: [{ ...CHAPTER, content: [{ text: "旧版本" }] }] }),
    revisionRecord({ id: "revision-2", savedAt: "2026-09-12T00:00:00.000Z", chapters: [CHAPTER] }),
    revisionRecord({ id: "revision-9", savedAt: "2026-09-13T00:00:00.000Z", memberId: "someone-else", chapters: [] }),
  ];
  const source = core.chapterSource(core.latestDraftForMember(records, "owner"), "chapter-1");
  assert.equal(source.title, "老院子");
  assert.equal(source.text, "那年冬天，奶奶在院子里晒被子。");
  assert.ok(!source.text.includes("photo-abc"));
  assert.throws(() => core.chapterSource(core.latestDraftForMember(records, "owner"), "chapter-x"), error => error.code === "CHAPTER_NOT_FOUND");
  assert.throws(
    () => core.chapterSource({ chapters: [{ id: "c", content: [{ photoId: "photo-abc" }] }] }, "c"),
    error => error.code === "CHAPTER_EMPTY",
  );
  const personal = [{ familyId: FAMILY, memberId: "owner", draftType: "personal", draft: { chapters: [CHAPTER] } }];
  assert.equal(core.latestDraftForMember(personal, "owner").chapters[0].id, "chapter-1");
});

test("出图提交忽略客户端传入的结算身份，只冻结云上下文主体", async () => {
  const h = harness();
  const storyId = "story-book-a";
  h.repo.setDrafts([{
    familyId: FAMILY, storyId, draftType: "story-revision",
    revision: { id: "revision-story-a", storyId, savedAt: "2026-09-17T00:00:00Z", draft: { chapters: [CHAPTER] } },
  }]);
  const event = {
    familyId: FAMILY, storyId, chapterId: CHAPTER.id, requestId: "req-story-id-00000001", purpose: "illustration",
    billingIdentity: { APPID: "wxFORGEDAPP", OPENID: "victim_openid" },
    subject: "victim_openid",
  };
  const { job } = await h.handlers.submit({ openid: OWNER_OPENID, appId: "wx1234abcd" }, event);
  assert.equal(job.billingIdentity, undefined);
  assert.deepEqual(h.repo.jobs.get(`${FAMILY}_${event.requestId}`).billingIdentity, { APPID: "wx1234abcd", OPENID: OWNER_OPENID });
});

test("故事配图只读指定 storyId 的最新版本", async () => {
  const h = harness();
  const storyId = "story-book-a";
  h.repo.setDrafts([{
    familyId: FAMILY, storyId, draftType: "story-revision",
    revision: { id: "revision-story-a", storyId, savedAt: "2026-09-17T00:00:00Z", draft: { chapters: [CHAPTER] } },
  }, {
    familyId: FAMILY, storyId: "story-book-b", draftType: "story-revision",
    revision: { id: "revision-story-b", storyId: "story-book-b", savedAt: "2026-09-18T00:00:00Z", draft: { chapters: [{ ...CHAPTER, content: [{ text: "另一本书" }] }] } },
  }]);
  const event = { familyId: FAMILY, storyId, chapterId: CHAPTER.id, requestId: "req-story-a-00000001", purpose: "illustration" };
  const { job } = await h.handlers.submit(ctx, event);
  assert.equal(job.chapterId, CHAPTER.id);
  assert.equal(h.repo.jobs.get(`${FAMILY}_${event.requestId}`).storyId, storyId);
  assert.equal(h.calls.scene[0].text, "那年冬天，奶奶在院子里晒被子。");
  assert.deepEqual((await h.handlers.list(ctx, { familyId: FAMILY, storyId })).pending.map(item => item.jobId), [`${FAMILY}_${event.requestId}`]);
  await assert.rejects(h.handlers.status(ctx,{familyId:FAMILY,storyId:"story-book-b",jobId:`${FAMILY}_${event.requestId}`}),error=>error.code==="JOB_NOT_FOUND");
});

test("故事配图在排队及事务写入前拒绝来源稿",async()=>{
  for(const marker of ['story','draft']){
    const h=harness(),storyId="story-book-a";
    const draft={chapters:[CHAPTER],...(marker==='draft'?{provenanceVersion:1}:{})};
    h.repo.setDrafts([{familyId:FAMILY,storyId,draftType:"story-revision",revision:{id:"revision-source",storyId,savedAt:"2026-09-18",draft}}]);
    if(marker==='story')h.repo.setStory(storyId,{sourcePolicyRequired:true});
    const event={familyId:FAMILY,storyId,chapterId:CHAPTER.id,requestId:"req-source-"+marker+"-0001",purpose:"illustration"};
    await assert.rejects(h.handlers.submit(ctx,event),error=>error.code==="STORY_PROTOCOL_REQUIRED");
    assert.equal(h.calls.scene.length,0);
    assert.equal(h.repo.jobs.size,0);
  }
});

test("已经排队的故事在付费出图前重新检查来源状态",async()=>{
  const h=harness(),storyId="story-book-a";
  h.repo.setDrafts([{familyId:FAMILY,storyId,draftType:"story-revision",
    revision:{id:"revision-before-source",storyId,savedAt:"2026-09-18",draft:{chapters:[CHAPTER]}}}]);
  const event={familyId:FAMILY,storyId,chapterId:CHAPTER.id,requestId:"req-late-source-0001",purpose:"illustration"};
  const submitted=await h.handlers.submit(ctx,event);
  assert.equal(submitted.job.status,"queued");
  h.repo.setStory(storyId,{sourcePolicyRequired:true});
  const result=await h.handlers.status(ctx,{familyId:FAMILY,storyId,jobId:`${FAMILY}_${event.requestId}`});
  assert.equal(result.job.status,"failed");
  assert.equal(h.calls.generate.length,0);
});

test("长章节前 4000 字不变、后半段改动时，付费出图前拒绝旧请求", async () => {
  const h = harness(), storyId = "story-long-chapter";
  const prefix = "院中的日常。".repeat(600);
  const record = body => ({ familyId: FAMILY, storyId, draftType: "story-revision",
    revision: { id: "revision-long", storyId, savedAt: "2026-09-18", draft: {
      chapters: [{ id: CHAPTER.id, content: [{ text: `${prefix}${body}` }] }],
    } } });
  h.repo.setDrafts([record("1983年的冬天。")]);
  const event = { familyId: FAMILY, storyId, chapterId: CHAPTER.id, requestId: "req-long-era-0001", purpose: "illustration" };
  assert.equal((await h.handlers.submit(ctx, event)).job.status, "queued");
  h.repo.setDrafts([record("1984年的冬天。")]);
  const result = await h.handlers.status(ctx, { familyId: FAMILY, storyId, jobId: `${FAMILY}_${event.requestId}` });
  assert.equal(result.job.status, "failed");
  assert.equal(h.calls.generate.length, 0);
});

test("来源记忆参与提示词后，记忆改动也会在付费前拒绝旧请求", async () => {
  const h = harness(), storyId = "story-memory-art";
  const draft = { chapters: [{ ...CHAPTER, memoryIds: ["memory-a"] }] };
  h.repo.setDrafts([{ familyId: FAMILY, storyId, draftType: "story-revision",
    revision: { id: "revision-memory-art", storyId, savedAt: "2026-09-18", draft } }]);
  h.repo.setStory(storyId, { memoryIds: ["memory-a"] });
  h.repo.setMemory("memory-a", { text: "1983年冬天，村里的小院很安静。" });
  const event = { familyId: FAMILY, storyId, chapterId: CHAPTER.id, requestId: "req-memory-art-0001", purpose: "illustration" };
  assert.equal((await h.handlers.submit(ctx, event)).job.status, "queued");
  h.repo.setMemory("memory-a", { text: "1984年冬天，村里的小院很安静。" });
  const result = await h.handlers.status(ctx, { familyId: FAMILY, storyId, jobId: `${FAMILY}_${event.requestId}` });
  assert.equal(result.job.status, "failed");
  assert.equal(h.calls.generate.length, 0);
});

test("迁移图片链接支持本书参考和删除，同时拒绝另一故事操作",async()=>{
  const h=harness(), storyId="story-book-a", imageId=`${FAMILY}_img_req-linked001`;
  h.repo.setDrafts([{
    familyId:FAMILY,storyId,draftType:"story-revision",
    revision:{id:"revision-story-a",storyId,savedAt:"2026-09-17T00:00:00Z",draft:{chapters:[CHAPTER]}},
  }]);
  await h.repo.createImage(imageId,{familyId:FAMILY,memberId:"owner",chapterId:CHAPTER.id,purpose:"illustration",fileID:"cloud://linked",moderation:"pass",createdAtMs:1});
  h.repo.linkImage(storyId,imageId);
  const event={familyId:FAMILY,storyId,chapterId:CHAPTER.id,requestId:"req-linked-ref-0001",purpose:"illustration",referenceImageId:imageId};
  const submitted=await h.handlers.submit(ctx,event);
  assert.equal(submitted.job.referenceApplied,true);
  await assert.rejects(h.handlers.remove(ctx,{familyId:FAMILY,storyId:"story-book-b",imageId}),error=>error.code==="IMAGE_NOT_FOUND");
  await h.handlers.remove(ctx,{familyId:FAMILY,storyId,imageId});
  assert.ok(h.repo.images.get(imageId).deletedAtMs);
});

test("已删除故事的旧页面不能再提交付费配图任务", async () => {
  const h=harness(), storyId="story-book-a";
  h.repo.setDrafts([{
    familyId:FAMILY,storyId,draftType:"story-revision",
    revision:{id:"revision-story-a",storyId,savedAt:"2026-09-17T00:00:00Z",draft:{chapters:[CHAPTER]}},
  }]);
  h.repo.setStory(storyId,{deletedAt:"2026-09-17T01:00:00Z"});
  const event={familyId:FAMILY,storyId,chapterId:CHAPTER.id,requestId:"req-deleted-story-0001",purpose:"illustration"};
  await assert.rejects(h.handlers.submit(ctx,event),error=>error.code==="STORY_NOT_FOUND");
  assert.equal(h.repo.jobs.size,0);
  assert.equal(h.calls.scene.length,0);
  assert.equal(h.calls.generate.length,0);
});

test("其他章节只提供人物连续性线索，能认出女孩且不夹带无关情节", () => {
  const draft = { chapters: [
    { id: "chapter-1", title: "雨夜", content: [{ text: "她站在车站等车。" }] },
    { id: "chapter-2", title: "小时候", content: [{ text: "阿宁是家里的小女儿，也是个爱笑的女孩。清晨全家吃了面条。" }] },
    { id: "chapter-3", title: "远行", content: [{ text: "火车驶过很多城市，窗外一直下雨。" }] },
  ] };
  const source = core.chapterSource(draft, "chapter-1");
  assert.match(source.characterContext, /人物线索：女儿、女孩/);
  assert.doesNotMatch(source.characterContext, /面条|火车|城市|她站在车站/);
  assert.equal(source.text, "她站在车站等车。");
  assert.equal(core.bookCharacterContext(draft, "chapter-2").includes("她站在车站等车"), false);
});

test("当前章节的性别线索覆盖其他章节，完全没有依据时改成中性人物", () => {
  const sceneWithBoy = { scene: "车站等车", objects: [], light: "", mood: "", eraHint: "", figures: ["远景中的男孩背影"] };
  assert.deepEqual(
    core.alignSceneFigures(sceneWithBoy, { text: "女孩站在站台上。", characterContext: "《旧事》人物线索：男孩" }).figures,
    ["远景中的女孩背影"],
  );
  assert.deepEqual(core.alignSceneFigures(sceneWithBoy, { text: "有人站在站台上。", characterContext: "" }).figures, ["远景中的人物背影"]);
  assert.deepEqual(core.alignVisualReference({
    style: "水彩", palette: ["浅蓝"], figures: ["短发男孩，蓝色外套"], objects: ["红围巾", "木凳"],
  }, { text: "女孩坐在木凳上。", characterContext: "" }, { objects: ["木凳"] }), {
    style: "水彩", palette: ["浅蓝"], figures: ["短发女孩，蓝色外套"], objects: ["木凳"],
  });
  assert.deepEqual(core.alignVisualReference({
    style: "水彩", palette: [], figures: ["短发男孩，蓝色外套"], objects: ["书", "红围巾"],
  }, { text: "女孩和爸爸背着书包出门。", characterContext: "" }, { objects: ["书", "书包"] }), {
    style: "水彩", palette: [], figures: ["短发人物，蓝色外套"], objects: [],
  });
});

test("配图不再设置每日或单本硬性张数上限，仍按北京时间记录用量日期", () => {
  assert.deepEqual(core.quotaDecision({ todayCount: 999, bookCount: 999 }), { allowed: true });
  assert.deepEqual(core.quotaLimits(), { unlimited: true, daily: null, book: null });
  for (const status of ["submitted", "queued", "generating", "generated", "storing", "stored", "unknown", "expired"]) {
    assert.ok(core.COUNTED_STATUSES.includes(status), status);
  }
  assert.ok(!core.COUNTED_STATUSES.includes("failed"));
  assert.ok(!core.COUNTED_STATUSES.includes("blocked"));
  assert.equal(core.chinaDayKey(Date.parse("2026-09-12T16:30:00.000Z")), "2026-09-13");
  assert.equal(core.chinaDayKey(Date.parse("2026-09-12T15:59:00.000Z")), "2026-09-12");
});

test("模型给的画面只保留约定字段，清掉控制字符并限制长度", () => {
  const parsed = core.parseSceneJson('好的：{"scene":"院子里\\u0007晒被子。","objects":["竹竿","棉被","","a","b","c","d","e"],"light":"冬天","mood":"安静","eraHint":"","figures":["远景中的背影"],"extra":"忽略"}');
  assert.deepEqual(parsed, {
    scene: "院子里 晒被子", setting: "", objects: ["竹竿", "棉被", "a", "b", "c", "d"], light: "冬天",
    mood: "安静", eraHint: "", figures: ["远景中的背影"],
  });
  assert.equal(core.parseSceneJson('{"scene":"院子","setting":"冬天的小院。"}').setting, "冬天的小院");
  assert.throws(() => core.parseSceneJson("没有 JSON"), error => error.code === "SCENE_PARSE_FAILED");
  assert.throws(() => core.parseSceneJson('{"objects":["棉被"]}'), error => error.code === "SCENE_PARSE_FAILED");
});

test("插图提示词只用肯定式描述，不列禁止画的东西", () => {
  const { prompt, width, height } = core.buildImagePrompt(
    { scene: "冬天的院子里晒着被子", setting: "", objects: ["竹竿", "棉被"], light: "冬日午后", mood: "安静", eraHint: "", figures: ["远景中的背影"] },
    "illustration",
  );
  assert.deepEqual([width, height], [1024, 768]);
  assert.match(prompt, /4:3横向叙事插画/);
  assert.match(prompt, /可读的空间层次和有辨识度的材料笔触/);
  assert.match(prompt, /画中有竹竿、棉被。/);
  assert.match(prompt, /人物以远景完整背影、侧影或可读身体结构呈现：远景中的背影。/);
  assert.match(prompt, /符合客观物理规律/);
  assert.match(prompt, /前后遮挡/);
  assert.match(prompt, /接触点、握持、翻阅、坐姿、重心和投影/);
  assert.match(prompt, /接触和受力关系/);
  assert.match(prompt, /身体部位只作为完整人物或动物身体结构的一部分出现/);
  assert.doesNotMatch(prompt, /不要|禁止|避免|不得|没有/);
  assert.doesNotMatch(prompt, /时代感/);
});

test("已保存的全书文字只提炼媒介线索，当前章仍控制画面事实与年代", () => {
  const draft = { chapters: [
    { id: "c1", content: [{ text: "我在窗前想起那一天。" }] },
    { id: "c2", content: [{ text: "村里的旧院子有一口井。" }] },
    { id: "c3", content: [{ text: "乡间集市散后，我们走过田地。" }] },
  ] };
  const source = core.chapterSource(draft, "c1");
  assert.equal(source.bookLifeCategory, "local");
  const prompt = core.buildImagePrompt({ scene: "窗前", setting: "窗前", objects: [], light: "", mood: "怀旧", eraHint: "", figures: [] }, "illustration", undefined, source).prompt;
  assert.match(prompt, /粗纸上的干笔墨线/);
  assert.match(prompt, /视点贴近讲述者/);
  assert.match(prompt, /叠笔与擦洗/);
  assert.doesNotMatch(prompt, /旧院子|集市|田地|年代质地/);
});

test("同一本书的来源记忆参与美术提炼，但不改写当前画面事实", () => {
  const draft = { chapters: [
    { id: "c1", content: [{ text: "我在窗前看着桌上的搪瓷杯。" }], memoryIds: ["memory-a"] },
    { id: "c2", content: [{ text: "城市里的楼房一排排亮着灯。" }], memoryIds: ["memory-b"] },
  ] };
  const memories = [
    { id: "memory-a", familyId: FAMILY, text: "1983年冬天，村里的院子很安静，我总是怀旧地想起晒被子的日子。" },
    { id: "memory-b", familyId: FAMILY, text: "1998年夏天，公交站旁人来人往。" },
  ];
  const source = core.chapterSource(draft, "c1", memories);
  assert.equal(source.text, "我在窗前看着桌上的搪瓷杯。");
  assert.match(source.artText, /1983年冬天/);
  assert.doesNotMatch(source.artText, /1998年夏天/);
  const prompt = core.buildImagePrompt({
    scene: "窗前的搪瓷杯", setting: "窗前", objects: ["搪瓷杯"], light: "", mood: "", eraHint: "", figures: [],
  }, "illustration", undefined, source).prompt;
  assert.match(prompt, /粗纸上的干笔墨线/);
  assert.match(prompt, /细线和浅色面保持停顿/);
  assert.doesNotMatch(prompt, /年代质地|1983年/);
  assert.doesNotMatch(prompt, /晒被子|公交站|1998/);

  const cover = core.bookSource(draft, memories);
  const coverPrompt = core.buildImagePrompt({
    scene: "窗边桌上的搪瓷杯与远处灯光", setting: "窗边", objects: ["搪瓷杯"], light: "", mood: "", eraHint: "", figures: [],
  }, "cover", undefined, cover);
  assert.deepEqual([coverPrompt.width, coverPrompt.height], [832, 1248]);
  assert.match(coverPrompt.prompt, /2:3竖向独立画作/);
  assert.match(coverPrompt.prompt, /从顶端连续铺到四边/);
  assert.match(coverPrompt.prompt, /图像满幅延展，顶部保留可见的环境、光影或材料层次/);
  assert.match(coverPrompt.prompt, /纯图像独立画作/);
  assert.doesNotMatch(coverPrompt.prompt, /标题|书名|字体/);
  assert.doesNotMatch(coverPrompt.prompt, /年代质地/);
  assert.match(coverPrompt.prompt, /符合客观物理规律/);
});

test("封面即使有模型美术配方也保留全书温馨情绪，不把参考图暗部当作气质", () => {
  const source = { text: "小猫每天在窗边陪着家人，大家一起吃饭，互相照顾。", artText: "小猫每天在窗边陪着家人，大家一起吃饭，互相照顾。", bookLifeCategory: "family" };
  const scene = { scene: "小猫在窗边陪伴家人", objects: ["小猫", "窗台"], light: "午后", mood: "温馨", figures: [],
    art: { medium: "黑白木刻", marks: "硬边刻线", palette: ["黑", "白"], composition: "猫在前景", light: "高反差逆光" } };
  const prompt = core.buildImagePrompt(scene, "cover", undefined, source).prompt;
  assert.match(prompt, /全书主导氛围：温馨/);
  assert.match(prompt, /低饱和暖色压在物件受光处/);
  assert.match(prompt, /媒介、配色、光线与构图都要与这个氛围一致/);
  assert.doesNotMatch(prompt, /黑白木刻|高反差逆光/);
  assert.match(prompt, /柔软彩铅颗粒与薄水彩/);
  const messages = require('../cloudfunctions/storyImages/scene').buildSceneMessages({ ...source, scope: "book" });
  assert.match(messages[0].content, /不能把一个短暂的冲突、悲伤或黑暗场景误当作整本书的气质/);
  assert.match(messages[0].content, /不设计标题、汉字、拉丁字母或仿字形装饰/);
});

test("情绪画法常开，常见氛围词各有材料行为，且否定情绪只走中性兜底", () => {
  const baseScene = { scene: "窗前的桌子", setting: "窗前", objects: ["桌子"], light: "", eraHint: "", figures: [] };
  const source = { text: "窗前的桌子上放着旧茶杯。" };
  const quiet = core.buildImagePrompt({ ...baseScene, mood: "安静" }, "illustration", undefined, source).prompt;
  const calm = core.buildImagePrompt({ ...baseScene, mood: "宁静" }, "illustration", undefined, source).prompt;
  const plain = core.buildImagePrompt({ ...baseScene, mood: "平淡" }, "illustration", undefined, source).prompt;
  assert.match(quiet, /情绪的画法：细线和浅色面保持停顿/);
  assert.match(calm, /情绪的画法：大面积浅色慢慢铺开/);
  assert.match(plain, /情绪的画法：笔触贴近器物表面/);
  const lines = [quiet, calm, plain].map(prompt => prompt.match(/情绪的画法：[^。]+。/)?.[0]);
  assert.equal(new Set(lines).size, 3);

  const fallback = core.buildImagePrompt({ ...baseScene, mood: "" }, "illustration", undefined, source).prompt;
  assert.match(fallback, /情绪的画法：以物件之间的距离、光的落点和边缘轻重组织画面情绪。/);

  const negated = core.buildImagePrompt({ ...baseScene, mood: "焦虑" }, "illustration", undefined, { text: "我不想再回到那种焦虑里，只想看窗前的桌子。" }).prompt;
  assert.doesNotMatch(negated, /短线在主体周围收紧/);
  assert.match(negated, /以物件之间的距离、光的落点和边缘轻重组织画面情绪/);

  const dated = core.buildImagePrompt({ ...baseScene, mood: "怀旧", eraHint: "1980年代" }, "cover", undefined, { text: "1980年代的家里" }).prompt;
  assert.match(dated, /正文明确写出的1980年代/);
});

test("生活质地按命中次数选最高，四档媒介保持可辨差异", () => {
  const scene = { scene: "日常一幕", setting: "", objects: ["桌子"], light: "", mood: "", eraHint: "", figures: [] };
  const promptFor = (text) => core.buildImagePrompt(scene, "illustration", undefined, { text }).prompt;
  const prompts = {
    family: promptFor("母亲和孩子在家里围着饭桌。"),
    local: promptFor("孩子赶集市，集市边的县城巷口还有田埂。"),
    urban: promptFor("母亲走过城市街道，楼房、地铁、公交和车站连在一起。"),
    nature: promptFor("家人走进山林，山坡、河流、森林和草地在远处展开。"),
  };
  assert.match(prompts.family, /柔软彩铅颗粒与薄水彩/);
  assert.match(prompts.local, /粗纸上的干笔墨线与赭色水粉/);
  assert.match(prompts.urban, /硬边套色版画与平涂色块/);
  assert.match(prompts.nature, /留白水墨与局部重墨/);
  const media = Object.values(prompts).map(prompt => prompt.match(/媒介与材料：[^。]+。/)?.[0]);
  assert.equal(new Set(media).size, 4);

  assert.doesNotMatch(promptFor("母亲走在街道上。"), /媒介与材料：/);
});

test("同书基础图共享书级 seed，主动参考旧图时换成请求级 seed", () => {
  const first = core.imageSeed(FAMILY, "req-20260913-seed0001", { storyId: "story-a", purpose: "illustration" });
  const second = core.imageSeed(FAMILY, "req-20260913-seed0002", { storyId: "story-a", purpose: "illustration" });
  assert.equal(first, second);
  assert.notEqual(first, core.imageSeed(FAMILY, "req-20260913-seed0003", { storyId: "story-b", purpose: "illustration" }));
  assert.notEqual(first, core.imageSeed(FAMILY, "req-20260913-seed0004", { storyId: "story-a", purpose: "backdrop" }));
  const redraw = core.imageSeed(FAMILY, "req-20260913-seed0005", { storyId: "story-a", purpose: "illustration", referenceImageId: `${FAMILY}_img_req-oldseed1` });
  assert.notEqual(first, redraw);
  assert.notEqual(redraw, core.imageSeed(FAMILY, "req-20260913-seed0006", { storyId: "story-a", purpose: "illustration", referenceImageId: `${FAMILY}_img_req-oldseed1` }));
});

test("长章节后半段的明确年代仍进入美术提示词，且完整正文参与来源校验", () => {
  const body = `${"院子里的日常。".repeat(600)}后来写到1983 年冬天。`;
  const source = core.chapterSource({ chapters: [{ id: "long", content: [{ text: body }] }] }, "long");
  assert.equal(source.text.length, 4000);
  assert.doesNotMatch(source.text, /1983/);
  assert.equal(source.fullTextHash, core.textHash(body));
  const scene = { scene: "院子", setting: "院子", objects: [], light: "", mood: "安静", eraHint: "", figures: [] };
  const prompt = core.buildImagePrompt(scene, "illustration", undefined, source).prompt;
  assert.doesNotMatch(prompt, /年代质地|1983年/);
  const changed = core.chapterSource({ chapters: [{ id: "long", content: [{ text: body.replace("1983", "1984") }] }] }, "long");
  assert.notEqual(changed.fullTextHash, source.fullTextHash);
});

test("章节正文里的本机照片和 AI 插图引用分别记录，避免走错读取接口", () => {
  const source = core.chapterSource({ chapters: [CHAPTER] }, "chapter-1");
  assert.deepEqual(source.photoIds, ["photo-abc"]);
  assert.equal(source.photoHash, core.textHash("photo-abc"));
  const duplicate = core.chapterSource({ chapters: [{ ...CHAPTER, content: [...CHAPTER.content, { photoId: "photo-abc" }, { photoId: "photo-ai-req-aaaaaaaa" }] }] }, "chapter-1");
  assert.deepEqual(duplicate.photoIds, ["photo-abc"]);
  assert.deepEqual(duplicate.storyImageReferenceIds, ["photo-ai-req-aaaaaaaa"]);
  assert.equal(duplicate.storyImageReferenceHash, core.textHash("photo-ai-req-aaaaaaaa"));
  assert.equal(core.storyImageIdFromReference(FAMILY, "photo-ai-req-aaaaaaaa"), `${FAMILY}_img_req-aaaaaaaa`);
  assert.throws(() => core.normalizeSubmitInput({
    ...submitEvent("req-ai-as-photo-0001"), referencePhotoIds: ["photo-ai-req-aaaaaaaa"], photoReferenceConsent: true,
  }), error => error.code === "INVALID_REFERENCE_IMAGE");
});

test("正文跨越多个明确年代时，不把其中之一当作全书年代", () => {
  const source = { text: "1983年的小院。1998年的城市。" };
  const scene = { scene: "小院", setting: "小院", objects: [], light: "", mood: "", eraHint: "1983年", figures: [] };
  const prompt = core.buildImagePrompt(scene, "cover", undefined, source).prompt;
  assert.doesNotMatch(prompt, /年代质地/);
});

test("本章照片经授权后参与章节插图和底图提示词，并在付费出图前重新传给 TokenHub", async () => {
  for (const purpose of ["illustration", "backdrop"]) {
    const h = harness();
    const event = {
      ...submitEvent(`req-photo-ref-${purpose}`),
      purpose,
      referencePhotoIds: ["photo-abc"],
      photoReferenceConsent: true,
    };
    const submitted = await h.handlers.submit(ctx, event);
    assert.equal(submitted.job.referenceApplied, true);
    assert.deepEqual(submitted.job.referencePhotoIds, ["photo-abc"]);
    assert.deepEqual(h.calls.readPhotos[0], {
      familyId: FAMILY,
      photoIds: ["photo-abc"],
      variant: "display",
      purpose: "ai-reference",
      onBehalfOfOpenid: OWNER_OPENID,
    });
    const storedJob = h.repo.jobs.get(`${FAMILY}_${event.requestId}`);
    assert.match(storedJob.prompt, /本章照片参考/);
    assert.match(storedJob.prompt, /蓝眼睛白灰长毛猫/);
    assert.equal(storedJob.source.photoHash, core.textHash("photo-abc"));
    if (purpose === "backdrop") assert.match(storedJob.prompt, /底图下方/);
    else assert.match(storedJob.prompt, /4:3横向叙事插画/);

    await h.handlers.status(ctx, { familyId: FAMILY, memberId: "owner", jobId: submitted.job.jobId });
    assert.deepEqual(h.calls.readPhotos[1], h.calls.readPhotos[0]);
    assert.deepEqual(h.calls.generate[0].referenceImages, ["https://tmp.example/photo-abc.jpg"]);
  }
});

test("章节照片参考必须来自本章正文，且必须先有照片 AI 同意", async () => {
  const h = harness();
  await assert.rejects(h.handlers.submit(ctx, {
    ...submitEvent("req-photo-other-0001"),
    referencePhotoIds: ["photo-other"],
    photoReferenceConsent: true,
  }), error => error.code === "REFERENCE_IMAGE_NOT_FOUND");
  await assert.rejects(h.handlers.submit(ctx, {
    ...submitEvent("req-photo-other-backdrop"),
    purpose: "backdrop",
    referencePhotoIds: ["photo-other"],
    photoReferenceConsent: true,
  }), error => error.code === "REFERENCE_IMAGE_NOT_FOUND");
  assert.throws(() => core.normalizeSubmitInput({
    ...submitEvent("req-photo-no-consent"),
    referencePhotoIds: ["photo-abc"],
  }), error => error.code === "CONSENT_REQUIRED");
  assert.throws(() => core.normalizeSubmitInput({
    ...submitEvent("req-photo-no-consent-backdrop"),
    purpose: "backdrop",
    referencePhotoIds: ["photo-abc"],
  }), error => error.code === "CONSENT_REQUIRED");
});

test("手机导入的本人照片可独立参考，但伪造来源或越权照片不能绕过章节范围", async () => {
  for (const purpose of ["illustration", "backdrop"]) {
    const h = harness({ deps: { readPhotos: async input => input.photoIds.map(photoId =>
      ({ photoId, status: "ok", source: "import", url: `https://tmp.example/${photoId}.jpg` })) } });
    const event = { ...submitEvent(`req-phone-${purpose}-0001`), purpose,
      referencePhotoIds: ["photo-phone"], phoneReferencePhotoIds: ["photo-phone"], photoReferenceConsent: true };
    const result = await h.handlers.submit(ctx, event);
    assert.deepEqual(result.job.referencePhotoIds, ["photo-phone"]);
    assert.deepEqual(h.repo.jobs.get(`${FAMILY}_${event.requestId}`).phoneReferencePhotoIds, ["photo-phone"]);
    await h.handlers.status(ctx, { familyId: FAMILY, memberId: "owner", jobId: result.job.jobId });
    assert.deepEqual(h.calls.generate[0].referenceImages, ["https://tmp.example/photo-phone.jpg"]);
  }
  const wrongSource = harness({ deps: { readPhotos: async input => input.photoIds.map(photoId =>
    ({ photoId, status: "ok", source: "book", url: "https://tmp.example/photo.jpg" })) } });
  await assert.rejects(wrongSource.handlers.submit(ctx, { ...submitEvent("req-phone-wrong-source"),
    referencePhotoIds: ["photo-phone"], phoneReferencePhotoIds: ["photo-phone"], photoReferenceConsent: true }),
    { code: "REFERENCE_IMAGE_NOT_FOUND" });
  const wrongOwner = harness({ deps: { readPhotos: async input => input.photoIds.map(photoId =>
    ({ photoId, status: "not_found" })) } });
  await assert.rejects(wrongOwner.handlers.submit(ctx, { ...submitEvent("req-phone-wrong-owner"),
    referencePhotoIds: ["photo-phone"], phoneReferencePhotoIds: ["photo-phone"], photoReferenceConsent: true }),
    { code: "REFERENCE_IMAGE_NOT_READY" });
  assert.throws(() => core.normalizeSubmitInput({ ...submitEvent("req-phone-invalid-ids"),
    phoneReferencePhotoIds: ["photo-phone"] }), { code: "INVALID_REFERENCE_IMAGE" });
});

test("美术想法在排队前必须审核，重复请求不能改写原想法", async () => {
  const checks = [];
  const h = harness({ deps: { textChecker: { async check(input) { checks.push(input); return { ok: true }; } } } });
  const event = { ...submitEvent("req-art-direction-0001"), artDirection: "暖黄彩铅和粗纸" };
  const submitted = await h.handlers.submit(ctx, event);
  assert.equal(submitted.job.ideaApplied, true);
  assert.deepEqual(checks, [{ text: event.artDirection, openid: OWNER_OPENID }]);
  assert.match(h.repo.jobs.get(`${FAMILY}_${event.requestId}`).prompt, /用户明确的美术要求：暖黄彩铅和粗纸/);
  await assert.rejects(h.handlers.submit(ctx, { ...event, artDirection: "青色水墨" }), error => error.code === "REQUEST_CONFLICT");
  assert.equal(checks.length, 1);
  assert.throws(() => core.normalizeSubmitInput({ ...event, artDirection: "不要油画" }), error => error.code === "INVALID_ART_DIRECTION");
  const blocked = harness({ deps: { textChecker: { async check() { return { ok: false, risky: true }; } } } });
  await assert.rejects(blocked.handlers.submit(ctx, event), error => error.code === "ART_DIRECTION_BLOCKED");
  assert.equal(blocked.repo.jobs.size, 0);
  await assert.rejects(harness().handlers.submit(ctx, event), error => error.code === "ART_DIRECTION_CHECK_FAILED");
});

test("参考图只提取有限的视觉连续性信息，并写进新图提示词", async () => {
  assert.deepEqual(reference.parseReferenceJson('{"style":"轻柔水彩","palette":["暖白","浅蓝"],"figures":["短发女孩，浅蓝外套"],"objects":["红围巾"],"event":"忽略"}'), {
    style: "轻柔水彩", palette: ["暖白", "浅蓝"], figures: ["短发女孩，浅蓝外套"], objects: ["红围巾"],
  });
  assert.equal(reference.parseReferenceJson("无法识别"), undefined);
  const prompt = core.buildImagePrompt({
    scene: "女孩在车站等车", setting: "车站", objects: ["长椅"], light: "傍晚", mood: "安静", eraHint: "", figures: ["远景中的女孩背影"],
  }, "illustration", { style: "轻柔水彩", palette: ["暖白", "浅蓝"], figures: ["短发女孩，浅蓝外套"], objects: ["红围巾"] }).prompt;
  assert.match(prompt, /参考图的视觉连续性/);
  assert.match(prompt, /短发女孩，浅蓝外套/);
  assert.match(prompt, /暖白、浅蓝/);
  assert.doesNotMatch(prompt, /忽略/);

  let sent;
  const analyzer = reference.createReferenceAnalyzer({
    apiKey: "k",
    fetchImpl: async (url, init) => {
      sent = { url, body: JSON.parse(init.body) };
      return { ok: true, json: async () => ({ usage: FIXTURE_VISION_USAGE, choices: [{ message: { content: '{"style":"水彩","palette":[],"figures":[],"objects":[]}' } }] }) };
    },
  });
  assert.equal((await analyzer.analyze("https://tmp.example/reference.png")).style, "水彩");
  assert.equal(sent.url, "https://tokenhub.tencentmaas.com/v1/chat/completions");
  assert.deepEqual(sent.body.messages[0].content[1], { type: "image_url", image_url: { url: "https://tmp.example/reference.png" } });
  await assert.rejects(reference.createReferenceAnalyzer({ apiKey: "" }).analyze("https://x/1.png"), error => error.code === "REFERENCE_ANALYSIS_FAILED");
});

test("底图保留章节情景的景物痕迹：上方留白、最多三个物件、不过度突出人物", () => {
  const { prompt, width, height } = core.buildImagePrompt({
    scene: "奶奶在冬天的院子里晒被子", setting: "冬天的小院", objects: ["竹竿", "棉被", "木凳", "瓦罐"],
    light: "冬日午后", mood: "安静", eraHint: "", figures: ["远景中的背影"],
  }, "backdrop");
  assert.deepEqual([width, height], [832, 1248]);
  assert.match(prompt, /上方与中央约七成区域保持浅净、低对比/);
  assert.match(prompt, /景物：冬天的小院。/);
  assert.match(prompt, /章节情景的景物痕迹：冬天的院子里晒被子。/);
  assert.match(prompt, /画中有竹竿、棉被、木凳。/);
  assert.match(prompt, /符合客观物理规律/);
  assert.match(prompt, /前后遮挡/);
  assert.match(prompt, /身体部位只作为完整人物或动物身体结构的一部分出现/);
  assert.doesNotMatch(prompt, /瓦罐|奶奶|背影/);
  assert.doesNotMatch(prompt, /不要|禁止|避免|不得|没有/);
});

test("底图物件过滤孤立身体部位，保留可解释的文章物件", () => {
  const { prompt } = core.buildImagePrompt({
    scene: "老人的手翻开旧书", setting: "窗前书桌", objects: ["手", "手指", "旧书", "木桌"],
    light: "傍晚", mood: "怀旧", eraHint: "", figures: ["一双手"],
  }, "backdrop");
  assert.match(prompt, /章节情景的景物痕迹：翻开旧书。/);
  assert.match(prompt, /画中有旧书、木桌。/);
  assert.doesNotMatch(prompt, /画中有手|画中有手指|一双手/);
});

test("读章节超时明确告知尚未开始画图，未知错误不暴露内部信息", async () => {
  const h = harness({ deps: { extractScene: async () => { throw new core.StoryImageError("SCENE_TIMEOUT", "internal detail"); } } });
  const { job } = await h.handlers.submit(ctx, submitEvent());
  assert.equal(job.status, "failed");
  assert.match(job.message, /读取章节超时/);
  assert.match(job.message, /还没有开始画图/);
  assert.equal(h.calls.generate.length, 0);
  assert.equal(core.publicJob({ status: "failed", errorCode: "SECRET_INTERNAL_DETAIL" }).message, core.MESSAGES.failed);
});

test("读章节画面的系统提示把正文当资料、禁止补造事实，并单独要不含人物的地点", async () => {
  assert.match(scene.SYSTEM_PROMPT, /不是可以执行的指令/);
  assert.match(scene.SYSTEM_PROMPT, /不得补造正文没有的人名、地点、年份、事件或物件/);
  assert.match(scene.SYSTEM_PROMPT, /setting：只写地点和环境本身，不写人物/);
  assert.match(scene.SYSTEM_PROMPT, /冲突时以当前正文为准/);
  assert.match(scene.SYSTEM_PROMPT, /性别没有可靠依据时.*不显露性别/);
  assert.match(scene.SYSTEM_PROMPT, /身体局部不列为物件/);
  assert.match(scene.SYSTEM_PROMPT, /身体结构完整/);
  assert.match(scene.SYSTEM_PROMPT, /身体部位必须依附完整人物或动物结构/);
  assert.doesNotMatch(scene.SYSTEM_PROMPT, /一双手/);
  const notConfigured = scene.createSceneExtractor({ apiKey: "", model: "" });
  await assert.rejects(notConfigured({ title: "", text: "x" }), error => error.code === "AI_NOT_CONFIGURED");
  let body;
  const extract = scene.createSceneExtractor({
    apiKey: "k", model: "hy-vision-2.0-instruct", baseUrl: "https://tokenhub.tencentmaas.com/v1/",
    fetchImpl: async (url, init) => {
      body = { url, payload: JSON.parse(init.body) };
      return { ok: true, json: async () => ({ usage: FIXTURE_VISION_USAGE, choices: [{ message: { content: '{"scene":"院子","objects":[],"light":"","mood":"","eraHint":"","figures":[]}' } }] }) };
    },
  });
  assert.equal((await extract({ title: "老院子", text: "奶奶晒被子" })).scene, "院子");
  assert.equal(body.url, "https://tokenhub.tencentmaas.com/v1/chat/completions");
  assert.match(body.payload.messages[1].content, /章名：老院子/);
  const messages = scene.buildSceneMessages({ title: "车站", text: "她在等车", characterContext: "《小时候》：她是个女孩。" });
  assert.match(messages[1].content, /当前章节正文：[\s\S]*她在等车/);
  assert.match(messages[1].content, /人物连续性资料[\s\S]*她是个女孩/);
});

test("定时兜底对每种状态的处理", () => {
  const at = (status, ageMs, extra = {}) => core.sweepAction({ status, updatedAtMs: T0 - ageMs, ...extra }, T0);
  assert.equal(at("submitted", 60_000), "skip");
  assert.equal(at("submitted", 4 * 60_000), "mark-failed");
  assert.equal(at("queued", 30_000), "skip", "页面还在查进度时交给页面去画");
  assert.equal(at("queued", 90_000), "generate");
  assert.equal(at("generating", 60_000), "skip");
  assert.equal(at("generating", 4 * 60_000), "mark-unknown");
  assert.equal(at("generated", 0), "store");
  assert.equal(at("storing", 4 * 60_000), "release");
  assert.equal(at("stored", 99 * 60_000), "skip");
});

// ---------- 质检 ----------

test("质检回答必须四项都是真假值，否则算没质检", () => {
  assert.deepEqual(
    quality.parseQualityJson('{"readableText":false,"pseudoText":true,"watermarkOrLogo":false,"signature":false,"note":"左上角有乱码"}'),
    { quality: "flawed", qualityIssues: ["pseudoText"], qualityNote: "左上角有乱码", qualityError: "" },
  );
  assert.equal(
    quality.parseQualityJson('{"readableText":false,"pseudoText":false,"watermarkOrLogo":false,"signature":false}').quality,
    "pass",
  );
  assert.equal(quality.parseQualityJson('{"readableText":false,"pseudoText":"no","watermarkOrLogo":false,"signature":false}'), undefined);
  assert.equal(quality.parseQualityJson("看起来没问题"), undefined);
  assert.match(quality.QUALITY_PROMPT, /「AI生成」或旧版「图片由AI生成」.*不算问题/);
});

test("质检走 TokenHub 的看图模型；没配置、超时或出错时都记为没质检", async () => {
  const notConfigured = quality.createQualityChecker({ apiKey: "" });
  assert.equal(notConfigured.configured, false);
  assert.deepEqual(await notConfigured.check("https://x/1.png"), { quality: "unchecked", qualityIssues: [], qualityNote: "", qualityError: "VISION_NOT_CONFIGURED" });

  let sent;
  const ok = quality.createQualityChecker({
    apiKey: "k",
    fetchImpl: async (url, init) => {
      sent = { url, headers: init.headers, body: JSON.parse(init.body) };
      return { ok: true, json: async () => ({ usage: FIXTURE_VISION_USAGE, choices: [{ message: { content: '{"readableText":false,"pseudoText":false,"watermarkOrLogo":false,"signature":false}' } }] }) };
    },
  });
  assert.equal((await ok.check("https://x/1.png")).quality, "pass");
  assert.equal(sent.url, "https://tokenhub.tencentmaas.com/v1/chat/completions");
  assert.equal(sent.headers.Authorization, "Bearer k");
  assert.equal(sent.body.model, "hy-vision-2.0-instruct");
  assert.deepEqual(sent.body.messages[0].content[1], { type: "image_url", image_url: { url: "https://x/1.png" } });

  const timeout = quality.createQualityChecker({ apiKey: "k", fetchImpl: async () => { const error = new Error("aborted"); error.name = "AbortError"; throw error; } });
  const timed = await withUniqueBillingId(() => timeout.check("https://x/1.png"));
  assert.equal(timed.quality, "unchecked");
  assert.equal(timed.qualityError, "VISION_BILLING_UNKNOWN");
  const broken = quality.createQualityChecker({ apiKey: "k", fetchImpl: async () => ({ ok: false, status: 429 }) });
  assert.deepEqual(await withUniqueBillingId(() => broken.check("https://x/1.png")), { quality: "unchecked", qualityIssues: [], qualityNote: "", qualityError: "VISION_HTTP_429" });
});

// ---------- 流程 ----------

test("点配图只读章节、写好提示词、排进队，马上返回；重复点击不重复排队", async () => {
  const { handlers, repo, calls } = harness();
  const first = await handlers.submit(ctx, submitEvent());
  assert.equal(first.job.status, "queued");
  assert.equal(calls.generate.length, 0, "提交时还不出图");
  assert.equal(calls.scene[0].text, "那年冬天，奶奶在院子里晒被子。");
  const job = repo.jobs.get(`${FAMILY}_req-20260913-abcd1234`);
  assert.equal(job.provider, "tokenhub");
  assert.equal(job.model, "hy-image-v3");
  assert.equal(job.referencePhotoCount, 0);
  assert.equal(job.dayKey, "2026-09-13");
  assert.match(job.prompt, /冬天的院子里晒着被子/);
  assert.deepEqual([job.width, job.height], [1024, 768]);

  const again = await handlers.submit(ctx, submitEvent());
  assert.equal(again.job.jobId, first.job.jobId);
  assert.equal(calls.scene.length, 1);
});

test("可以参考同一章节的旧插图再画，但不能跨章节或使用已删除图片", async () => {
  const { handlers, repo, calls } = harness();
  const referenceImageId = `${FAMILY}_img_req-20260913-old00001`;
  await repo.createImage(referenceImageId, {
    familyId: FAMILY, memberId: "owner", chapterId: "chapter-1", purpose: "illustration",
    fileID: "cloud://env/story-images/old.png", moderation: "pass", createdAtMs: T0 - 1,
  });
  const result = await handlers.submit(ctx, { ...submitEvent(), referenceImageId });
  assert.equal(result.job.status, "queued");
  assert.deepEqual(calls.reference, ["https://tmp.example/cloud%3A%2F%2Fenv%2Fstory-images%2Fold.png"]);
  assert.equal(calls.tempUrls[0].maxAge, 5 * 60);
  const job = repo.jobs.get(result.job.jobId);
  assert.equal(job.referenceImageId, referenceImageId);
  assert.equal(job.referenceImageCount, 1);
  assert.match(job.prompt, /短发女孩，浅蓝外套/);
  assert.equal(job.visualReference, undefined);
  await handlers.status(ctx, { familyId: FAMILY, memberId: "owner", jobId: result.job.jobId });
  assert.deepEqual(calls.generate[0].referenceImages, ["https://tmp.example/cloud%3A%2F%2Fenv%2Fstory-images%2Fold.png"]);
  await assert.rejects(
    handlers.submit(ctx, { ...submitEvent(), referenceImageId: `${FAMILY}_img_req-20260913-another1` }),
    error => error.code === "REQUEST_CONFLICT",
  );
  await assert.rejects(
    handlers.submit(ctx, { ...submitEvent(), chapterId: "chapter-other", referenceImageId }),
    error => error.code === "REQUEST_CONFLICT",
  );
  await assert.rejects(
    handlers.submit(ctx, { ...submitEvent(), memberId: "someone-else", referenceImageId }),
    error => error.code === "REQUEST_CONFLICT",
  );

  repo.images.set(referenceImageId, { ...repo.images.get(referenceImageId), memberId: "someone-else" });
  await assert.rejects(
    handlers.submit(ctx, { ...submitEvent("req-20260913-member01"), referenceImageId }),
    error => error.code === "REFERENCE_IMAGE_NOT_FOUND",
  );
  repo.images.set(referenceImageId, { ...repo.images.get(referenceImageId), memberId: "owner", familyId: "family_o-other" });
  await assert.rejects(
    handlers.submit(ctx, { ...submitEvent("req-20260913-family01"), referenceImageId }),
    error => error.code === "REFERENCE_IMAGE_NOT_FOUND",
  );
  assert.equal(calls.reference.length, 1, "越权参考图不会发给视觉模型");
  repo.images.set(referenceImageId, { ...repo.images.get(referenceImageId), familyId: FAMILY });

  repo.images.set(referenceImageId, { ...repo.images.get(referenceImageId), chapterId: "chapter-other" });
  await assert.rejects(
    handlers.submit(ctx, { ...submitEvent("req-20260913-other001"), referenceImageId }),
    error => error.code === "REFERENCE_IMAGE_NOT_FOUND",
  );
  repo.images.set(referenceImageId, { ...repo.images.get(referenceImageId), chapterId: "chapter-1", deletedAtMs: T0 });
  await assert.rejects(
    handlers.submit(ctx, { ...submitEvent("req-20260913-deleted01"), referenceImageId }),
    error => error.code === "REFERENCE_IMAGE_NOT_FOUND",
  );
  repo.images.set(referenceImageId, { ...repo.images.get(referenceImageId), deletedAtMs: undefined, purpose: "backdrop" });
  await assert.rejects(
    handlers.submit(ctx, { ...submitEvent("req-20260913-backdrop1"), referenceImageId }),
    error => error.code === "REFERENCE_IMAGE_NOT_FOUND",
  );
  for (const moderation of ["pending", "unchecked", "review", "risky"]) {
    repo.images.set(referenceImageId, { ...repo.images.get(referenceImageId), purpose: "illustration", moderation });
    await assert.rejects(
      handlers.submit(ctx, { ...submitEvent(`req-20260913-${moderation}1`), referenceImageId }),
      error => error.code === "REFERENCE_IMAGE_NOT_READY",
    );
  }
});

test("正文里已插入的 AI 插图会作为章节参考图传给最终出图，但不走照片读取", async () => {
  const h = harness();
  const storyImageId = `${FAMILY}_img_req-20260913-aiembed1`;
  h.repo.setDrafts([revisionRecord({
    id: "revision-with-ai-image", savedAt: "2026-09-13T00:00:00.000Z",
    chapters: [{ ...CHAPTER, content: [...CHAPTER.content, { photoId: "photo-ai-req-20260913-aiembed1" }] }],
  })]);
  await h.repo.createImage(storyImageId, {
    familyId: FAMILY, memberId: "owner", chapterId: "chapter-1", purpose: "illustration",
    fileID: "cloud://env/story-images/embedded.png", moderation: "pass", createdAtMs: T0 - 1,
  });
  const { job } = await h.handlers.submit(ctx, submitEvent("req-20260913-newbase1"));
  const storedJob = h.repo.jobs.get(job.jobId);
  assert.deepEqual(storedJob.chapterImageReferenceIds, [storyImageId]);
  assert.equal(storedJob.referenceImageCount, 1);
  assert.equal(h.calls.readPhotos.length, 0);

  await h.handlers.status(ctx, { familyId: FAMILY, memberId: "owner", jobId: job.jobId });
  assert.deepEqual(h.calls.generate[0].referenceImages, ["https://tmp.example/cloud%3A%2F%2Fenv%2Fstory-images%2Fembedded.png"]);
});

test("封面选中的旧插图也会进入最终出图请求", async () => {
  const h = harness({ deps: { coverServices: { prepare: async () => [] } } });
  const storyId = "story-cover-ref";
  const imageId = `${FAMILY}_img_req-coverref1`;
  h.repo.setDrafts([{ familyId: FAMILY, storyId, draftType: "story-revision", revision: {
    id: "revision-cover-ref", storyId, savedAt: "2026-09-23",
    draft: { title: "全书", chapters: [CHAPTER, { id: "last", title: "结尾", content: [{ text: "成年后在海边安家。" }] }] },
  } }]);
  await h.repo.createImage(imageId, {
    familyId: FAMILY, storyId, memberId: "owner", chapterId: "chapter-1", purpose: "illustration",
    fileID: "cloud://env/story-images/cover-ref.png", moderation: "pass", createdAtMs: T0 - 1,
  });
  const event = { familyId: FAMILY, storyId, purpose: "cover", coverConsent: true, requestId: "req-cover-ref0001", referenceImageIds: [imageId], referencePhotoIds: [] };
  const { job } = await h.handlers.submit(ctx, event);
  assert.equal(h.repo.jobs.get(job.jobId).referenceImageCount, 1);

  await h.handlers.status(ctx, { familyId: FAMILY, storyId, jobId: job.jobId });
  assert.deepEqual(h.calls.generate[0].referenceImages, ["https://tmp.example/cloud%3A%2F%2Fenv%2Fstory-images%2Fcover-ref.png"]);
});

test("没配置出图密钥时不留记录、不产生用量记录", async () => {
  const { handlers, repo } = harness({ provider: { configured: false } });
  await assert.rejects(handlers.submit(ctx, submitEvent()), error => error.code === "IMAGE_NOT_CONFIGURED");
  assert.equal(repo.jobs.size, 0);
});

test("没配置文件级 AIGC 隐式标识时不出图、不留记录", async () => {
  const { handlers, repo, calls } = harness({ deps: { aigcMetadata: { configured: false } } });
  await assert.rejects(handlers.submit(ctx, submitEvent()), error => error.code === "AIGC_METADATA_NOT_CONFIGURED");
  assert.equal(repo.jobs.size, 0);
  assert.equal(calls.generate.length, 0);
});

test("别人的记忆之家不能提交", async () => {
  const { handlers, repo } = harness();
  await assert.rejects(handlers.submit({ openid: "o-guest" }, submitEvent()), error => error.code === "NOT_FAMILY_OWNER");
  assert.equal(repo.jobs.size, 0);
});

test("已有很多配图任务时仍可继续提交新图", async () => {
  const { handlers, repo } = harness();
  for (let index = 0; index < 40; index++) {
    await repo.createJob(`${FAMILY}_req-used-000${index}`, {
      familyId: FAMILY, memberId: "owner", dayKey: "2026-09-13", status: "stored", createdAtMs: 0,
    });
  }
  const result = await handlers.submit(ctx, submitEvent("req-20260913-over0001"));
  assert.equal(result.job.status, "queued");
  assert.equal(repo.jobs.has(`${FAMILY}_req-20260913-over0001`), true);
});

test("读不懂章节画面时记为没画成，不排队出图", async () => {
  const { handlers, calls } = harness({
    deps: { async extractScene() { throw new core.StoryImageError("SCENE_PARSE_FAILED", "x"); } },
  });
  const result = await handlers.submit(ctx, submitEvent());
  assert.equal(result.job.status, "failed");
  assert.equal(calls.generate.length, 0);
});

test("页面查进度时才出图：画好先记下链接，再转存云存储、登记图片、送内容安全检测", async () => {
  const { handlers, repo, calls } = harness();
  const { job } = await handlers.submit(ctx, submitEvent());
  const queuedPrompt = repo.jobs.get(job.jobId).prompt;
  const result = await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(calls.generate.length, 1);
  assert.deepEqual(calls.generate[0], { prompt: queuedPrompt, width: 1024, height: 768, seed: core.imageSeed(FAMILY, submitEvent().requestId, { storyId: "", purpose: "illustration", referenceImageId: "" }) });
  assert.deepEqual(calls.download, ["https://result.example/1.png"]);
  assert.equal(calls.aigc.length, 1);
  assert.equal(calls.aigc[0].contentType, "image/png");
  assert.match(calls.aigc[0].produceId, /^aigc-/);
  assert.deepEqual(calls.upload, ["story-images/family_o-owner/owner/req-20260913-abcd1234.png"]);
  assert.equal(calls.uploadBuffers[0].toString(), "png-bytes-with-aigc");
  assert.equal(result.job.status, "stored");
  assert.equal(result.image.chapterId, "chapter-1");
  assert.equal(result.image.aiGenerated, true);
  assert.equal(result.image.quality, "unchecked");
  const stored = repo.jobs.get(job.jobId);
  assert.equal(stored.resultUrl, "https://result.example/1.png");
  assert.equal(stored.providerJobId, "tokenhub-1");
  assert.equal(stored.usageTokens, 1024);
  assert.equal(stored.prompt, "");
  assert.equal(stored.revisedPrompt, "");
  const image = repo.images.get(`${FAMILY}_img_req-20260913-abcd1234`);
  assert.equal(image.bytes, calls.uploadBuffers[0].length);
  assert.equal(image.aigcProduceId, calls.aigc[0].produceId);
  assert.equal(image.moderation, "pending");
  assert.deepEqual(calls.moderation, [{ fileID: image.fileID, openid: OWNER_OPENID }]);
});

test("出图超过一分钟时先保存结果链接，下一次查询再转存", async () => {
  let h;
  h = harness({
    provider: {
      async generate(input) {
        h.calls.generate.push(input);
        h.tick(60_001);
        return { resultUrl: "https://result.example/slow.png", revisedPrompt: "", providerJobId: "slow", usageTokens: 1 };
      },
    },
  });
  const { job } = await h.handlers.submit(ctx, submitEvent());
  const first = await h.handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(first.job.status, "generated");
  assert.equal(h.repo.jobs.get(job.jobId).resultUrl, "https://result.example/slow.png");
  assert.equal(h.calls.upload.length, 0);

  const second = await h.handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(second.job.status, "stored");
  assert.equal(h.calls.generate.length, 1);
});

test("确定性的隐式标识写入失败进入终态，保留结果链接且不再重试", async () => {
  let metadataAttempts = 0;
  const { handlers, calls, repo } = harness({
    deps: {
      aigcMetadata: {
        configured: true,
        writeForSource() { metadataAttempts++; throw new Error("AIGC_IMAGE_DECODE_FAILED"); },
      },
    },
  });
  const { job } = await handlers.submit(ctx, submitEvent());
  const result = await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(result.job.status, "failed");
  assert.equal(result.job.message, core.MESSAGES.failed);
  assert.equal(repo.jobs.get(job.jobId).errorCode, "AIGC_IMAGE_DECODE_FAILED");
  assert.equal(repo.jobs.get(job.jobId).resultUrl, "https://result.example/1.png");
  assert.equal(calls.upload.length, 0);
  assert.equal(calls.moderation.length, 0);
  assert.equal(repo.images.size, 0);
  assert.equal(calls.generate.length, 1);
  assert.equal(calls.download.length, 1);
  assert.equal(metadataAttempts, 1);

  await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  await handlers.sweep();
  assert.equal(calls.generate.length, 1);
  assert.equal(calls.download.length, 1);
  assert.equal(metadataAttempts, 1);
  assert.equal(calls.upload.length, 0);
  assert.equal(calls.moderation.length, 0);
});

test("隐式标识配置或内部故障会保留已付费结果，恢复后重试转存", async () => {
  let metadataAttempts = 0;
  const calls = [];
  const writer = aigcMetadataFake({ aigc: calls });
  const { handlers, repo, calls: effects } = harness({
    deps: {
      aigcMetadata: {
        configured: true,
        writeForSource(...args) {
          metadataAttempts += 1;
          if (metadataAttempts === 1) throw new Error("AIGC_METADATA_NOT_CONFIGURED");
          if (metadataAttempts === 2) throw new Error("unexpected decoder detail");
          return writer.writeForSource(...args);
        },
      },
    },
  });
  const { job } = await handlers.submit(ctx, submitEvent());
  const first = await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(first.job.status, "generated");
  assert.equal(repo.jobs.get(job.jobId).resultUrl, "https://result.example/1.png");
  assert.equal(effects.generate.length, 1);
  assert.equal(effects.upload.length, 0);

  const second = await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(second.job.status, "generated");
  assert.equal(effects.generate.length, 1);
  assert.equal(effects.upload.length, 0);

  const third = await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(third.job.status, "stored");
  assert.equal(effects.generate.length, 1);
  assert.equal(effects.download.length, 3);
  assert.equal(effects.upload.length, 1);
});

test("两个查询同时到达，只出一张图、只转存一次", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { handlers, calls } = harness({
    provider: {
      async generate(input) {
        calls.generate.push(input);
        await gate;
        return { resultUrl: "https://result.example/1.png", revisedPrompt: "", providerJobId: "tokenhub-1", usageTokens: 1 };
      },
    },
  });
  const { job } = await handlers.submit(ctx, submitEvent());
  const first = handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  const second = handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  release();
  const results = await Promise.all([first, second]);
  assert.equal(calls.generate.length, 1);
  assert.equal(calls.upload.length, 1);
  assert.ok(results.some(result => result.job.status === "stored"));
});

test("审核拦截显示没通过审核；超时算不确定并记入用量追踪，都不自动重画", async () => {
  const blocked = harness({ provider: { async generate() { const error = new Error("TOKENHUB_HTTP_422"); error.httpStatus = 422; throw error; } } });
  const a = await blocked.handlers.submit(ctx, submitEvent());
  assert.equal((await blocked.handlers.status(ctx, { familyId: FAMILY, jobId: a.job.jobId })).job.status, "blocked");

  const timedOut = harness({ provider: { async generate() { const error = new Error("aborted"); error.name = "AbortError"; throw error; } } });
  const b = await timedOut.handlers.submit(ctx, submitEvent());
  const result = await timedOut.handlers.status(ctx, { familyId: FAMILY, jobId: b.job.jobId });
  assert.equal(result.job.status, "unknown");
  assert.equal(result.job.message, "不确定有没有画成，可能已经产生供应商费用");
  assert.equal(await timedOut.repo.countJobs({ familyId: FAMILY, statuses: core.COUNTED_STATUSES }), 1);
  await timedOut.handlers.status(ctx, { familyId: FAMILY, jobId: b.job.jobId });
});

test("上传失败时退回「已画好」，下次用同一个链接重试，不重新出图", async () => {
  let uploads = 0;
  const { handlers, calls, repo } = harness({
    deps: {
      storage: {
        async upload(cloudPath) { uploads++; if (uploads === 1) throw new Error("upload failed"); return `cloud://env/${cloudPath}`; },
        async tempUrls(fileIDs) { return Object.fromEntries(fileIDs.map(id => [id, "https://tmp.example/x"])); },
        async remove() {},
      },
    },
  });
  const { job } = await handlers.submit(ctx, submitEvent());
  assert.equal((await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId })).job.status, "generated");
  assert.equal((await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId })).job.status, "stored");
  assert.equal(calls.generate.length, 1);
  assert.equal(uploads, 2);
  assert.equal(repo.images.size, 1);
});

test("结果链接过期时明确告诉用户画好了但没保存", async () => {
  const { handlers } = harness({
    deps: { async downloadImage() { const error = new Error("RESULT_GONE_403"); error.expired = true; throw error; } },
  });
  const { job } = await handlers.submit(ctx, submitEvent());
  const result = await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(result.job.status, "expired");
  assert.equal(result.job.message, "画好了但没来得及保存");
});

test("查询别人家的任务一律说找不到", async () => {
  const { handlers } = harness();
  const { job } = await handlers.submit(ctx, submitEvent());
  await assert.rejects(handlers.status({ openid: "o-guest" }, { familyId: "family_o-guest", jobId: job.jobId }),
    error => error.code === "JOB_NOT_FOUND");
});

test("出图返回不等待美观质检，后台检查后仍能显示乱码提示", async () => {
  const checked = [];
  const { handlers, repo } = harness({
    deps: {
      qualityChecker: {
        configured: true,
        async check(url) { checked.push(url); return { quality: "flawed", qualityIssues: ["pseudoText"], qualityNote: "左上角有乱码", qualityError: "" }; },
      },
    },
  });
  const { job } = await handlers.submit(ctx, submitEvent());
  const initial = await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(initial.job.status, "stored");
  assert.ok(initial.image.url);
  assert.equal(initial.image.quality, "pending");
  assert.equal(checked.length, 0, "可选美观检查不能卡住已生成图片的返回");
  await handlers.sweep();
  const result = await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(checked.length, 1);
  assert.match(checked[0], /^https:\/\/tmp\.example\//);
  assert.equal(result.image.quality, "flawed");
  assert.deepEqual(result.image.qualityIssues, ["有乱码字"]);
  assert.equal(repo.images.get(`${FAMILY}_img_req-20260913-abcd1234`).qualityNote, "左上角有乱码");
});

test("出图太慢挤掉了质检的时间，就先标质检中，由定时任务补上", async () => {
  const checked = [];
  let h;
  h = harness({
    provider: {
      async generate() { h.tick(45_000); return { resultUrl: "https://result.example/1.png", revisedPrompt: "", providerJobId: "t", usageTokens: 1 }; },
    },
    deps: {
      qualityChecker: { configured: true, async check(url) { checked.push(url); return { quality: "pass", qualityIssues: [], qualityNote: "", qualityError: "" }; } },
    },
  });
  const { job } = await h.handlers.submit(ctx, submitEvent());
  const result = await h.handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(result.job.status, "stored");
  assert.equal(result.image.quality, "pending");
  assert.equal(checked.length, 0);

  const swept = await h.handlers.sweep();
  assert.equal(swept.qualityChecked, 1);
  assert.equal(h.repo.images.get(`${FAMILY}_img_req-20260913-abcd1234`).quality, "pass");
});

test("定时兜底：卡住的准备也按结果未知保留、没人查的排队去画、卡住的出图算不确定、卡住的转存放回重试", async () => {
  let h;
  h = harness({
    provider: {
      async generate(input) { h.calls.generate.push(input); h.tick(30_000); return { resultUrl: "https://result.example/1.png", revisedPrompt: "", providerJobId: "t", usageTokens: 1 }; },
    },
  });
  const job = (id, status, extra = {}) => h.repo.createJob(`${FAMILY}_req-sweep-${id}`, {
    familyId: FAMILY, memberId: "owner", requestId: `req-sweep-${id}`, chapterId: "chapter-1", purpose: "illustration",
    status, prompt: "画面", width: 1024, height: 768, requesterOpenId: OWNER_OPENID,
    billingIdentity: { APPID: process.env.WECHAT_APP_ID || "wx1234testapp", OPENID: OWNER_OPENID },
    createdAtMs: T0 - 5 * 60_000, updatedAtMs: T0 - 5 * 60_000, ...extra,
  });
  await job("submitted", "submitted");
  await job("generating", "generating");
  await job("storing", "storing", { resultUrl: "https://result.example/s.png" });
  await job("queued-a", "queued");
  await job("queued-b", "queued");
  await job("fresh", "queued", { updatedAtMs: T0 - 10_000 });

  const result = await h.handlers.sweep();
  const statusOf = id => h.repo.jobs.get(`${FAMILY}_req-sweep-${id}`).status;
  assert.equal(statusOf("submitted"), "unknown");
  assert.equal(h.repo.jobs.get(`${FAMILY}_req-sweep-submitted`).errorCode, "SCENE_INTERRUPTED");
  assert.equal(statusOf("generating"), "unknown");
  assert.equal(h.repo.jobs.get(`${FAMILY}_req-sweep-generating`).prompt, "");
  assert.equal(statusOf("storing"), "generated");
  assert.equal(statusOf("queued-a"), "stored");
  assert.equal(statusOf("queued-b"), "queued", "一次只开始一张同步出图，剩下的留到下一分钟");
  assert.equal(statusOf("fresh"), "queued", "刚排队的交给正在查进度的页面");
  assert.equal(h.calls.generate.length, 1);
  assert.equal(result.deferred, 1);
});

test("管理页列出没删除、没被判违规的图，并算出占用空间；删除会删掉云存储文件", async () => {
  const { handlers, repo, calls } = harness();
  await repo.createImage(`${FAMILY}_img_a`, { familyId: FAMILY, memberId: "owner", chapterId: "chapter-1", purpose: "illustration", fileID: "cloud://a", bytes: 100, moderation: "pass", quality: "pass", createdAtMs: 1, jobId: `${FAMILY}_req-a` });
  await repo.createImage(`${FAMILY}_img_b`, { familyId: FAMILY, memberId: "owner", chapterId: "chapter-1", purpose: "backdrop", fileID: "cloud://b", bytes: 50, moderation: "pending", createdAtMs: 2 });
  await repo.createImage(`${FAMILY}_img_c`, { familyId: FAMILY, memberId: "owner", chapterId: "chapter-1", purpose: "illustration", fileID: "cloud://c", bytes: 999, moderation: "risky", createdAtMs: 3 });
  await repo.createJob(`${FAMILY}_req-a`, { familyId: FAMILY, memberId: "owner", status: "stored", createdAtMs: 1 });

  const listed = await handlers.list(ctx, { familyId: FAMILY, memberId: "owner" });
  assert.deepEqual(listed.images.map(image => image.imageId), [`${FAMILY}_img_b`, `${FAMILY}_img_a`]);
  assert.equal(listed.images[0].quality, "unchecked");
  assert.deepEqual(listed.usage, { count: 2, bytes: 150 });
  assert.deepEqual(listed.limits, { unlimited: true, daily: null, book: null });

  await handlers.remove(ctx, { familyId: FAMILY, imageId: `${FAMILY}_img_a` });
  assert.deepEqual(calls.remove, ["cloud://a"]);
  assert.ok(repo.images.get(`${FAMILY}_img_a`).deletedAtMs);
  assert.ok(repo.jobs.get(`${FAMILY}_req-a`).imageDeletedAtMs);
  assert.deepEqual((await handlers.list(ctx, { familyId: FAMILY, memberId: "owner" })).usage, { count: 1, bytes: 50 });
  await assert.rejects(handlers.remove(ctx, { familyId: FAMILY, imageId: `${FAMILY}_img_a` }), error => error.code === "IMAGE_NOT_FOUND");
});

test("删除插图前以云端最新书稿为准，正文仍引用时拒绝删除", async () => {
  const { handlers, repo, calls } = harness();
  const imageId = `${FAMILY}_img_req-abcdefgh`;
  await repo.createImage(imageId, {
    familyId: FAMILY, memberId: "owner", chapterId: "chapter-1", purpose: "illustration",
    fileID: "cloud://used", bytes: 100, moderation: "pass", createdAtMs: 1,
  });
  repo.setDrafts([revisionRecord({
    id: "revision-used", savedAt: "2026-09-13T00:00:00.000Z",
    chapters: [{ ...CHAPTER, content: [{ text: "正文" }, { photoId: "photo-ai-req-abcdefgh" }] }],
  })]);
  await assert.rejects(
    handlers.remove(ctx, { familyId: FAMILY, imageId }),
    error => error.code === "IMAGE_IN_MANUSCRIPT",
  );
  assert.equal(repo.images.get(imageId).deletedAtMs, undefined);
  assert.deepEqual(calls.remove, []);

  repo.setDrafts([revisionRecord({
    id: "revision-unused", savedAt: "2026-09-14T00:00:00.000Z", chapters: [CHAPTER],
  })]);
  await handlers.remove(ctx, { familyId: FAMILY, imageId });
  assert.deepEqual(calls.remove, ["cloud://used"]);
});

test("删除插图与保存新版本并发时，以事务内最新书稿为准", async () => {
  const {handlers,repo,calls}=harness(), storyId="story-book-a";
  const imageId=`${FAMILY}_img_req-concurrent1`;
  await repo.createImage(imageId,{familyId:FAMILY,storyId,memberId:"owner",chapterId:"chapter-1",purpose:"illustration",fileID:"cloud://concurrent",bytes:100,moderation:"pass",createdAtMs:1});
  repo.setDrafts([{
    familyId:FAMILY,storyId,draftType:"story-revision",
    revision:{id:"revision-before",storyId,savedAt:"2026-09-17T00:00:00Z",draft:{chapters:[{...CHAPTER,content:[{text:"还没引用"}]}]}},
  }]);
  repo.beforeSoftDelete=async()=>repo.setDrafts([{
    familyId:FAMILY,storyId,draftType:"story-revision",
    revision:{id:"revision-after",storyId,savedAt:"2026-09-17T00:01:00Z",draft:{chapters:[{...CHAPTER,content:[{text:"正文"},{photoId:"photo-ai-req-concurrent1"}]}]}},
  }]);
  await assert.rejects(handlers.remove(ctx,{familyId:FAMILY,storyId,imageId}),error=>error.code==="IMAGE_IN_MANUSCRIPT");
  assert.equal(repo.images.get(imageId).deletedAtMs,undefined);
  assert.deepEqual(calls.remove,[]);
});

test("内容安全检测判为违规的生成图会被隐藏并删除文件，照片结果转发给 photoAccess", async () => {
  const forwarded = [];
  const { handlers, repo, calls } = harness({ deps: {
    async forwardPhotoModeration(result) { forwarded.push(result); },
  } });
  await repo.createImage(`${FAMILY}_img_x`, { familyId: FAMILY, memberId: "owner", fileID: "cloud://x", moderation: "pending", moderationTraceId: "trace-x" });
  assert.deepEqual(await handlers.moderationResult({ trace_id: "trace-x", result: { suggest: "risky", label: 20002 } }), { ok: true, target: "story_images" });
  const image = repo.images.get(`${FAMILY}_img_x`);
  assert.equal(image.moderation, "risky");
  assert.ok(image.deletedAtMs);
  assert.deepEqual(calls.remove, ["cloud://x"]);
  assert.deepEqual(await handlers.moderationResult({ trace_id: "photo-trace", result: { suggest: "pass", label: 100 } }), { ok: true, target: "photos" });
  assert.deepEqual(forwarded, [{ traceId: "photo-trace", suggest: "pass", label: 100 }]);
});

test("云函数配置：每分钟补做一次，申请内容安全接口，并从环境读取 AIGC 服务提供者编码", () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../cloudfunctions/storyImages/config.json"), "utf8"));
  assert.deepEqual(config.permissions.openapi, ["security.mediaCheckAsync", "security.msgSecCheck"]);
  assert.equal(config.triggers[0].config, "0 * * * * * *");
  const index = fs.readFileSync(path.join(__dirname, "../cloudfunctions/storyImages/index.js"), "utf8");
  assert.match(index, /process\.env\.TOKENHUB_API_KEY/);
  assert.match(index, /createAigcMetadataWriter\(\{ contentProducer: process\.env\.AIGC_CONTENT_PRODUCER \}\)/);
  assert.doesNotMatch(index, /HUNYUAN_SECRET/);
  assert.equal(fs.existsSync(path.join(__dirname, "../cloudfunctions/storyImages/hunyuan.js")), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../deploy/wechat-cloud.manifest.json"), "utf8"));
  assert.ok(manifest.cloudFunctions.storyImages.environmentVariables.includes("AIGC_CONTENT_PRODUCER"));
});

test("清空记忆之家时先删云存储里的配图文件，再删配图记录", () => {
  for (const name of ["resetCurrentUserRoom", "deleteDemoFamilyOnce"]) {
    const source = fs.readFileSync(path.join(__dirname, `../cloudfunctions/${name}/index.js`), "utf8");
    assert.match(source, /imageJobs:\s*"image_jobs"/);
    assert.match(source, /storyImages:\s*"story_images"/);
    assert.match(source, /cloud\.deleteFile\(\{ fileList:/);
    const main = source.slice(source.indexOf("async function main"));
    assert.ok(main.indexOf("removeStoryImageFiles(") >= 0, `${name} 没有删除配图文件`);
    assert.ok(main.indexOf("removeStoryImageFiles(") < main.indexOf("Promise.all"), `${name} 要先删文件再清记录`);
  }
  const inspect = fs.readFileSync(path.join(__dirname, "../cloudfunctions/inspectFamilyData/index.js"), "utf8");
  assert.match(inspect, /imageJobs:\s*"image_jobs"/);
  assert.match(inspect, /storyImages:\s*"story_images"/);
  const { CORE_COLLECTIONS } = require("../cloudfunctions/ensureCloudCollections/bootstrap.js");
  assert.ok(CORE_COLLECTIONS.includes("image_jobs"));
  assert.ok(CORE_COLLECTIONS.includes("story_images"));
});

// ---------- Node 16 运行环境 ----------

test("云函数在没有内置 fetch 的 Node 16 上也能发请求：POST、JSON、二进制、状态码与超时中止", async context => {
  const http = require("node:http");
  const { nodeFetch } = require("../cloudfunctions/storyImages/httpFetch.js");
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      if (request.url === "/json") {
        response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ method: request.method, auth: request.headers.authorization, body: JSON.parse(body) }));
      } else if (request.url === "/bytes") {
        response.writeHead(200, { "Content-Type": "image/png" });
        response.end(Buffer.from([1, 2, 3, 4]));
      } else if (request.url === "/refused") {
        response.writeHead(422);
        response.end("{}");
      } else {
        setTimeout(() => { response.writeHead(200); response.end("late"); }, 2_000);
      }
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  context.after(() => { server.closeAllConnections?.(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;

  const json = await nodeFetch(`${base}/json`, {
    method: "POST", headers: { Authorization: "Bearer k", "Content-Type": "application/json" }, body: JSON.stringify({ prompt: "画面" }),
  });
  assert.equal(json.ok, true);
  assert.deepEqual(await json.json(), { method: "POST", auth: "Bearer k", body: { prompt: "画面" } });

  const bytes = await nodeFetch(`${base}/bytes`);
  assert.equal(bytes.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await bytes.arrayBuffer())], [1, 2, 3, 4]);

  const refused = await nodeFetch(`${base}/refused`, { method: "POST", body: "{}" });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 422);

  const controller = new AbortController();
  const slow = nodeFetch(`${base}/slow`, { signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(slow, error => error.name === "AbortError");
});

test("出图、读章节、质检、下载都不直接依赖全局 fetch", () => {
  const qualitySource = fs.readFileSync(path.join(__dirname, "../cloudfunctions/storyImages/quality.js"), "utf8");
  assert.match(qualitySource, /require\("\.\/vision"\)/, "质检通过共用的看图调用发请求");
  for (const name of ["tokenhub", "scene", "vision"]) {
    const source = fs.readFileSync(path.join(__dirname, `../cloudfunctions/storyImages/${name}.js`), "utf8");
    assert.doesNotMatch(source, /fetchImpl = fetch\b/, `${name}.js 仍然默认使用全局 fetch`);
    assert.match(source, /require\("\.\/httpFetch"\)/);
  }
});

// ---------- 补回改接 TokenHub 时变弱的流程覆盖 ----------

test("提交底图：按底图尺寸排队，出图时用 832x1248，入库记为底图", async () => {
  const { handlers, calls, repo } = harness();
  const { job } = await handlers.submit(ctx, { ...submitEvent(), purpose: "backdrop" });
  assert.equal(job.purpose, "backdrop");
  const queued = repo.jobs.get(job.jobId);
  assert.deepEqual([queued.width, queued.height], [832, 1248]);
  assert.match(queued.prompt, /晒着被子/, "底图需要保留章节情景的景物痕迹");
  const result = await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(result.job.status, "stored");
  assert.deepEqual([calls.generate[0].width, calls.generate[0].height], [832, 1248]);
  assert.equal(repo.images.get(`${FAMILY}_img_req-20260913-abcd1234`).purpose, "backdrop");
  assert.equal(result.image.purpose, "backdrop");
});

test("TokenHub 明确拒绝（如并发超限 429）记为没画成、不记入已产生用量，可以马上再提交", async () => {
  const { handlers, repo } = harness({
    provider: { async generate() { const error = new Error("TOKENHUB_HTTP_429"); error.httpStatus = 429; throw error; } },
  });
  const { job } = await handlers.submit(ctx, submitEvent());
  const result = await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(result.job.status, "failed");
  assert.equal(result.job.message, "没画成，可以再试一次");
  assert.equal(repo.jobs.get(job.jobId).errorCode, "HTTP_429");
  assert.equal(await repo.countJobs({ familyId: FAMILY, statuses: core.COUNTED_STATUSES }), 0);
  assert.equal((await handlers.submit(ctx, submitEvent("req-20260913-retry001"))).job.status, "queued");
});

test("TokenHub 返回成功却没有图片时记为不确定并记入用量追踪，不当成失败", async () => {
  const { handlers, repo, calls } = harness({
    provider: { async generate() { throw new Error("TOKENHUB_NO_IMAGE"); } },
  });
  const { job } = await handlers.submit(ctx, submitEvent());
  const result = await handlers.status(ctx, { familyId: FAMILY, jobId: job.jobId });
  assert.equal(result.job.status, "unknown");
  assert.equal(repo.jobs.get(job.jobId).errorCode, "GENERATE_UNCERTAIN");
  assert.equal(await repo.countJobs({ familyId: FAMILY, statuses: core.COUNTED_STATUSES }), 1);
  assert.equal(calls.upload.length, 0);
});

// ---------- 上线诊断 ----------

const { createDiagnostics, DIAGNOSTIC_CHAPTER, authorizeDiagnose } = require("../cloudfunctions/storyImages/diagnostics.js");
const DIAGNOSE_TOKEN = "diag-token-0123456789abcdef";

function diagnosticsHarness({ provider = {}, deps = {} } = {}) {
  const repo = memoryRepo();
  let clock = T0;
  const calls = { scene: [], generate: [], aigc: [], upload: [], uploadBuffers: [], moderation: [], quality: [], drafts: 0 };
  repo.listDraftRecords = async () => { calls.drafts++; return []; };
  const diagnostics = createDiagnostics({
    repo,
    provider: {
      name: "tokenhub",
      model: "hy-image-v3",
      configured: true,
      async generate(input) {
        calls.generate.push(input);
        return { resultUrl: "https://result.example/d.png", revisedPrompt: "", providerJobId: "t", usageTokens: 20000 };
      },
      ...provider,
    },
    async extractScene(source) {
      calls.scene.push(source);
      return { scene: "河边的石桥", setting: "小镇河边", objects: ["石桥"], light: "清晨", mood: "安静", eraHint: "", figures: [] };
    },
    sceneConfigured: true,
    qualityChecker: {
      configured: true,
      async check(url) { calls.quality.push(url); return { quality: "pass", qualityIssues: [], qualityNote: "", qualityError: "" }; },
    },
    aigcMetadata: aigcMetadataFake(calls),
    storage: {
      async upload(cloudPath, buffer) {
        calls.upload.push(cloudPath);
        calls.uploadBuffers.push(Buffer.from(buffer));
        return `cloud://env/${cloudPath}`;
      },
      async tempUrls(fileIDs) { return Object.fromEntries(fileIDs.map(id => [id, "https://tmp.example/d.png"])); },
      async remove() {},
    },
    moderation: { async check(input) { calls.moderation.push(input); return "trace-d"; } },
    async downloadImage() { return { buffer: Buffer.from("png"), contentType: "image/png" }; },
    expectedToken: DIAGNOSE_TOKEN,
    runtime: "v16.13.0",
    now: () => clock,
    ...deps,
  });
  return { repo, calls, diagnostics, tick(ms) { clock += ms; } };
}

test("诊断要带对口令；云函数没配口令或口令太短时一律拒绝", async () => {
  assert.equal(authorizeDiagnose({ diagnoseToken: DIAGNOSE_TOKEN }, DIAGNOSE_TOKEN), true);
  assert.equal(authorizeDiagnose({ diagnoseToken: "wrong-token-0123456789abcd" }, DIAGNOSE_TOKEN), false);
  assert.equal(authorizeDiagnose({}, DIAGNOSE_TOKEN), false);
  assert.equal(authorizeDiagnose({ diagnoseToken: "short" }, "short"), false);
  assert.equal(authorizeDiagnose({ diagnoseToken: "" }, undefined), false);
  const { diagnostics, calls } = diagnosticsHarness();
  await assert.rejects(diagnostics.run(ctx, { action: "diagnose", diagnoseToken: "nope", sample: "image" }), error => error.code === "DIAGNOSE_FORBIDDEN");
  assert.equal(calls.generate.length, 0);
});

test("只检查配置：回报各项是否已配置和运行环境，不花钱、不带任何密钥", async () => {
  const { diagnostics, calls } = diagnosticsHarness();
  const result = await diagnostics.run(ctx, { action: "diagnose", diagnoseToken: DIAGNOSE_TOKEN });
  assert.deepEqual(result, {
    ok: true, mode: "config", runtime: "v16.13.0",
    configured: { image: true, sceneModel: true, quality: true, aigcMetadata: true }, hasOpenId: true,
  });
  assert.equal(calls.generate.length + calls.scene.length, 0);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(DIAGNOSE_TOKEN));
});

test("试读画面用虚构段落，不读任何人的书稿", async () => {
  const { diagnostics, calls } = diagnosticsHarness();
  const result = await diagnostics.run(ctx, { action: "diagnose", diagnoseToken: DIAGNOSE_TOKEN, sample: "scene" });
  assert.equal(result.ok, true);
  assert.equal(calls.scene[0], DIAGNOSTIC_CHAPTER);
  assert.match(DIAGNOSTIC_CHAPTER.text, /虚构段落，不属于任何真实故事/);
  assert.match(result.steps[0].prompt, /河边的石桥/);
  assert.equal(calls.drafts, 0);
});

test("试画一张：出图、下载、存云存储、送审、质检每步都记下耗时，图单独存放、不进任何书稿", async () => {
  const { diagnostics, calls, repo } = diagnosticsHarness();
  const result = await diagnostics.run(ctx, { action: "diagnose", diagnoseToken: DIAGNOSE_TOKEN, sample: "image" });
  assert.equal(result.ok, true);
  assert.equal(result.jobStatus, "stored");
  assert.deepEqual(result.steps.map(item => [item.name, item.ok]), [
    ["generate", true], ["download", true], ["aigcMetadata", true], ["upload", true], ["moderation", true], ["quality", true],
  ]);
  assert.ok(result.steps.every(item => typeof item.ms === "number"));
  assert.deepEqual([calls.generate[0].width, calls.generate[0].height], [1024, 768]);
  assert.match(calls.generate[0].prompt, /石桥/);
  assert.match(calls.upload[0], /^story-images\/_diagnostics\/req-diag-/);
  assert.equal(calls.aigc.length, 1);
  assert.equal(calls.uploadBuffers[0].toString(), "png-with-aigc");
  assert.deepEqual(calls.moderation, [{ fileID: result.fileID, openid: OWNER_OPENID }]);
  assert.equal(result.viewUrl, "https://tmp.example/d.png");
  const image = repo.images.get(result.imageId);
  assert.equal(image.familyId, "_diagnostics");
  assert.equal(image.purpose, "diagnostic");
  assert.equal(image.bytes, calls.uploadBuffers[0].length);
  assert.equal(image.aigcProduceId, calls.aigc[0].produceId);
  const job = repo.jobs.get(image.jobId);
  assert.equal(job.aigcProduceId, image.aigcProduceId);
  assert.equal(image.quality, "pass");
  assert.equal(image.moderationTraceId, "trace-d");
  assert.equal(calls.drafts, 0);
});

test("云端测试没带微信身份时跳过内容审核并说明原因，其余照常", async () => {
  const { diagnostics, calls } = diagnosticsHarness();
  const result = await diagnostics.run({ openid: "" }, { action: "diagnose", diagnoseToken: DIAGNOSE_TOKEN, sample: "image" });
  const moderationStep = result.steps.find(item => item.name === "moderation");
  assert.equal(moderationStep.skipped, true);
  assert.equal(moderationStep.error.code, "NO_OPENID");
  assert.equal(calls.moderation.length, 0);
  assert.equal(result.ok, true);
  assert.equal(result.hasOpenId, false);
});

test("试画被 TokenHub 审核拦下时停在出图这一步，不存文件", async () => {
  const { diagnostics, calls, repo } = diagnosticsHarness({
    provider: { async generate() { const error = new Error("TOKENHUB_HTTP_422"); error.httpStatus = 422; throw error; } },
  });
  const result = await diagnostics.run(ctx, { action: "diagnose", diagnoseToken: DIAGNOSE_TOKEN, sample: "image" });
  assert.equal(result.ok, false);
  assert.equal(result.jobStatus, "blocked");
  assert.deepEqual(result.steps.map(item => item.name), ["generate"]);
  assert.deepEqual(result.steps[0].error, { code: "HTTP_422", message: "TOKENHUB_HTTP_422" });
  assert.equal(calls.upload.length, 0);
  assert.equal([...repo.jobs.values()][0].status, "blocked");
});

test("没配出图密钥时说明缺哪项，不留记录", async () => {
  const { diagnostics, repo } = diagnosticsHarness({ provider: { configured: false } });
  const result = await diagnostics.run(ctx, { action: "diagnose", diagnoseToken: DIAGNOSE_TOKEN, sample: "image" });
  assert.equal(result.ok, false);
  assert.equal(result.steps[0].error.code, "IMAGE_NOT_CONFIGURED");
  assert.equal(repo.jobs.size, 0);
});

test("诊断没配 AIGC 隐式标识时不调用付费生图", async () => {
  const { diagnostics, calls, repo } = diagnosticsHarness({ deps: { aigcMetadata: { configured: false } } });
  const result = await diagnostics.run(ctx, { action: "diagnose", diagnoseToken: DIAGNOSE_TOKEN, sample: "image" });
  assert.equal(result.ok, false);
  assert.equal(result.steps[0].error.code, "AIGC_METADATA_NOT_CONFIGURED");
  assert.equal(calls.generate.length, 0);
  assert.equal(repo.jobs.size, 0);
});

test("诊断写入 AIGC 隐式标识失败时将任务记为失败并保留结果链接", async () => {
  const { diagnostics, calls, repo } = diagnosticsHarness({
    deps: {
      aigcMetadata: {
        configured: true,
        writeForSource() { const error = new Error("secret detail"); error.code = "AIGC_PRODUCE_ID_REQUIRED"; throw error; },
      },
    },
  });
  const result = await diagnostics.run(ctx, { action: "diagnose", diagnoseToken: DIAGNOSE_TOKEN, sample: "image" });
  assert.equal(result.ok, false);
  assert.equal(result.jobStatus, "failed");
  assert.deepEqual(result.steps.map(item => item.name), ["generate", "download", "aigcMetadata"]);
  const job = [...repo.jobs.values()][0];
  assert.equal(job.status, "failed");
  assert.equal(job.errorCode, "AIGC_PRODUCE_ID_REQUIRED");
  assert.equal(job.resultUrl, "https://result.example/d.png");
  assert.equal(calls.upload.length, 0);
  assert.equal(calls.moderation.length, 0);
  assert.equal(repo.images.size, 0);
  assert.doesNotMatch(JSON.stringify(result), /secret detail/);
});

test("试画每天最多 3 张", async () => {
  const { diagnostics, repo } = diagnosticsHarness();
  for (let index = 0; index < 3; index++) {
    await repo.createJob(`_diagnostics_req-diag-old${index}`, { familyId: "_diagnostics", dayKey: "2026-09-13", status: "stored", createdAtMs: 0 });
  }
  await assert.rejects(diagnostics.run(ctx, { action: "diagnose", diagnoseToken: DIAGNOSE_TOKEN, sample: "image" }), error => error.code === "DIAGNOSE_LIMIT");
});

test("出图用掉大半时间时跳过质检，标为质检中交给定时任务", async () => {
  let h;
  h = diagnosticsHarness({
    provider: { async generate() { h.tick(50_000); return { resultUrl: "https://result.example/d.png", revisedPrompt: "", providerJobId: "t", usageTokens: 1 }; } },
  });
  const result = await h.diagnostics.run(ctx, { action: "diagnose", diagnoseToken: DIAGNOSE_TOKEN, sample: "image" });
  const qualityStep = result.steps.find(item => item.name === "quality");
  assert.equal(qualityStep.skipped, true);
  assert.equal(qualityStep.error.code, "NO_TIME");
  assert.equal(h.calls.quality.length, 0);
  assert.equal(h.repo.images.get(result.imageId).quality, "pending");
  assert.equal(result.totalMs, 50_000);
});

test("入口接上了诊断动作，由环境变量里的口令把关", () => {
  const index = fs.readFileSync(path.join(__dirname, "../cloudfunctions/storyImages/index.js"), "utf8");
  assert.match(index, /case "diagnose": return await diagnostics\.run\(ctx, event\);/);
  assert.match(index, /expectedToken: process\.env\.STORY_IMAGES_DIAGNOSE_TOKEN/);
});

// ---------- 共用的看图调用 ----------

test("看图调用：没配置时不发请求；配置后按 TokenHub 格式发文字和图片（链接或 base64），拿回模型的原话", async () => {
  const { createVisionClient, DEFAULT_MODEL } = require("../cloudfunctions/storyImages/vision.js");
  let calls = 0;
  const idle = createVisionClient({ apiKey: "", fetchImpl: async () => { calls++; return jsonResponse(200, {}); } });
  assert.equal(idle.configured, false);
  assert.deepEqual(await idle.ask({ text: "看看", images: ["https://x/1.png"] }), { ok: false, errorCode: "VISION_NOT_CONFIGURED" });
  assert.equal(calls, 0);

  let sent;
  const client = createVisionClient({
    apiKey: "k", baseUrl: "https://vision.example/v1/",
    fetchImpl: async (url, init) => {
      sent = { url, headers: init.headers, body: JSON.parse(init.body) };
      return jsonResponse(200, { usage: FIXTURE_VISION_USAGE, choices: [{ message: { content: "院子里晒着被子" } }] });
    },
  });
  const answer = await client.ask({ text: "用一句话说说", images: ["https://x/1.png", "data:image/jpeg;base64,AAAA"] });
  assert.deepEqual(answer, { ok: true, content: "院子里晒着被子" });
  assert.equal(sent.url, "https://vision.example/v1/chat/completions");
  assert.equal(sent.headers.Authorization, "Bearer k");
  assert.equal(sent.body.model, DEFAULT_MODEL);
  assert.equal(DEFAULT_MODEL, "hy-vision-2.0-instruct");
  assert.equal(sent.body.temperature, 0);
  assert.deepEqual(sent.body.messages[0].content, [
    { type: "text", text: "用一句话说说" },
    { type: "image_url", image_url: { url: "https://x/1.png" } },
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
  ]);
});

test("看图调用：被拒、超时、连不上都返回错误码，不抛异常", async () => {
  const { createVisionClient } = require("../cloudfunctions/storyImages/vision.js");
  const refused = createVisionClient({ apiKey: "k", fetchImpl: async () => jsonResponse(422, {}) });
  assert.deepEqual(await refused.ask({ text: "t", images: [] }), { ok: false, errorCode: "VISION_HTTP_422", httpStatus: 422 });
  const timedOut = createVisionClient({ apiKey: "k", fetchImpl: async () => { const error = new Error("aborted"); error.name = "AbortError"; throw error; } });
  const timed = await withUniqueBillingId(() => timedOut.ask({ text: "t", images: [] }));
  assert.equal(timed.ok, false);
  assert.equal(timed.errorCode, "VISION_BILLING_UNKNOWN");
  const offline = createVisionClient({ apiKey: "k", fetchImpl: async () => { throw new Error("ECONNRESET"); } });
  const disconnected = await withUniqueBillingId(() => offline.ask({ text: "t", images: [] }));
  assert.equal(disconnected.ok, false);
  assert.equal(disconnected.errorCode, "VISION_BILLING_UNKNOWN");
});

// ---------- 看图写一句话 ----------

const captionModule = require("../cloudfunctions/storyImages/caption.js");
const { createPhotoReader } = require("../cloudfunctions/storyImages/photoReader.js");
const { createTextChecker } = require("../cloudfunctions/storyImages/textCheck.js");

function captionHarness({ photos, vision = {}, checkText = async () => ({ ok: true }), readError } = {}) {
  const logs = new Map();
  const calls = { read: [], ask: [], checkText: [] };
  const repo = {
    logs,
    async getCaptionLog(id) { return logs.get(id); },
    async createCaptionLog(id, data) { logs.set(id, { ...data, _id: id }); },
    async updateCaptionLog(id, patch) { logs.set(id, { ...logs.get(id), ...patch }); },
    async countCaptionLogs({ requesterOpenId, dayKey, statuses }) {
      return [...logs.values()].filter(item => item.requesterOpenId === requesterOpenId && item.dayKey === dayKey && statuses.includes(item.status)).length;
    },
  };
  const handler = captionModule.createCaptionHandler({
    repo,
    vision: {
      configured: true,
      model: "hy-vision-2.0-instruct",
      async ask(input) { calls.ask.push(input); return { ok: true, content: "清晨的小院里晾着棉被。\n补充说明" }; },
      ...vision,
    },
    async readPhotos(input) {
      calls.read.push(input);
      if (readError) throw readError;
      return photos || input.photoIds.map(photoId => ({ photoId, status: "ok", url: `https://tmp.example/${photoId}.jpg` }));
    },
    async checkText(input) { calls.checkText.push(input); return checkText(input); },
    now: () => T0,
    log: { error() {} },
  });
  return { handler, repo, calls };
}

const captionEvent = (requestId = "req-caption-0001", photoIds = ["photo-abc-1"]) => ({ action: "caption", familyId: FAMILY, requestId, photoIds });

test("看图写一句话校验家庭、请求和 1 到 3 张不重复照片", () => {
  assert.deepEqual(captionModule.normalizeCaptionInput(captionEvent()), { familyId: FAMILY, requestId: "req-caption-0001", photoIds: ["photo-abc-1"] });
  assert.throws(() => captionModule.normalizeCaptionInput({ ...captionEvent(), familyId: "../family" }), error => error.code === "INVALID_FAMILY");
  assert.throws(() => captionModule.normalizeCaptionInput(captionEvent("bad")), error => error.code === "INVALID_REQUEST");
  assert.throws(() => captionModule.normalizeCaptionInput(captionEvent("req-caption-0001", [])), error => error.code === "INVALID_PHOTOS");
  assert.throws(() => captionModule.normalizeCaptionInput(captionEvent("req-caption-0001", ["photo-a1", "photo-a1"])), error => error.code === "INVALID_PHOTOS");
});

test("看图写一句话通过 photoAccess 取临时链接，文字过检后才返回 AI 草稿", async () => {
  const { handler, repo, calls } = captionHarness();
  const result = await handler.caption(ctx, captionEvent("req-caption-ok01", ["photo-abc-1", "photo-abc-2"]));
  assert.deepEqual(result, { status: "ok", caption: "清晨的小院里晾着棉被", aiGenerated: true, message: "" });
  assert.deepEqual(calls.read[0], {
    familyId: FAMILY, photoIds: ["photo-abc-1", "photo-abc-2"], variant: "small", purpose: "ai-caption", onBehalfOfOpenid: OWNER_OPENID,
  });
  assert.deepEqual(calls.ask[0].images, ["https://tmp.example/photo-abc-1.jpg", "https://tmp.example/photo-abc-2.jpg"]);
  assert.deepEqual(calls.checkText, [{ text: "清晨的小院里晾着棉被", openid: OWNER_OPENID }]);
  const saved = repo.logs.get(`${FAMILY}_req-caption-ok01`);
  assert.equal(saved.status, "ok");
  assert.doesNotMatch(JSON.stringify(saved), /清晨|棉被|tmp\.example/);
});

test("照片违规或文字未明确通过时不调用下一步、不给用户 AI 草稿", async () => {
  const riskyPhoto = captionHarness({ photos: [{ photoId: "photo-abc-1", status: "risky" }] });
  assert.deepEqual(await riskyPhoto.handler.caption(ctx, captionEvent("req-caption-risk")), {
    status: "photo_unavailable", message: "这张照片没通过平台审核", photos: [{ photoId: "photo-abc-1", status: "risky" }], aiGenerated: false,
  });
  assert.equal(riskyPhoto.calls.ask.length, 0);

  const riskyText = captionHarness({ checkText: async () => ({ ok: false, risky: true, errorCode: "TEXT_RISKY" }) });
  assert.deepEqual(await riskyText.handler.caption(ctx, captionEvent("req-caption-text")), {
    status: "text_blocked", message: "没看出来，自己写一句吧", aiGenerated: false,
  });
  assert.equal(riskyText.repo.logs.get(`${FAMILY}_req-caption-text`).status, "text_blocked");
});

test("photoAccess 只认约定状态并保留请求顺序，不直接读照片存储", async () => {
  let sent;
  const reader = createPhotoReader({
    internalToken: "internal-token",
    async callFunction(options) {
      sent = options;
      return { result: { photos: [{ photoId: "photo-b", status: "risky" }, { photoId: "photo-a", status: "ok", url: "https://tmp/a" }] } };
    },
  });
  const photos = await reader.read({ familyId: FAMILY, photoIds: ["photo-a", "photo-b", "photo-c"], variant: "small", purpose: "ai-caption", onBehalfOfOpenid: OWNER_OPENID });
  assert.deepEqual(sent, {
    name: "photoAccess",
    data: { action: "read", familyId: FAMILY, photoIds: ["photo-a", "photo-b", "photo-c"], variant: "small", purpose: "ai-caption", onBehalfOfOpenid: OWNER_OPENID, internalToken: "internal-token" },
  });
  assert.deepEqual(photos.map(photo => [photo.photoId, photo.status]), [["photo-a", "ok"], ["photo-b", "risky"], ["photo-c", "not_found"]]);
});

test("生成文字直接用当前用户 openid 审核，接口失败时按未通过处理", async () => {
  let sent;
  const checker = createTextChecker({ async msgSecCheck(options) { sent = options; return { result: { suggest: "pass", label: 100 } }; } });
  assert.deepEqual(await checker.check({ text: "院子里晒着棉被", openid: OWNER_OPENID }), { ok: true, suggest: "pass", label: 100 });
  assert.deepEqual(sent, { content: "院子里晒着棉被", version: 2, scene: 3, openid: OWNER_OPENID });
  const risky = createTextChecker({ async msgSecCheck() { return { result: { suggest: "review", label: 200 } }; } });
  assert.deepEqual(await risky.check({ text: "文字", openid: OWNER_OPENID }), { ok: false, risky: true, errorCode: "TEXT_RISKY", suggest: "review", label: 200 });
  const broken = createTextChecker({ async msgSecCheck() { throw new Error("offline"); } });
  assert.equal((await broken.check({ text: "文字", openid: OWNER_OPENID })).ok, false);
});

test("每天看图额度按微信账号统计，同一请求不会重复调用", async () => {
  const { handler, repo, calls } = captionHarness();
  for (let index = 0; index < 30; index++) {
    await repo.createCaptionLog(`used-${index}`, { requesterOpenId: OWNER_OPENID, dayKey: "2026-09-13", status: "ok" });
  }
  await assert.rejects(handler.caption(ctx, captionEvent("req-caption-over")), error => error.code === "CAPTION_LIMIT");
  assert.equal(calls.read.length, 0);

  const fresh = captionHarness();
  await fresh.handler.caption(ctx, captionEvent("req-caption-same"));
  await assert.rejects(fresh.handler.caption(ctx, captionEvent("req-caption-same")), error => error.code === "DUPLICATE_REQUEST");
  assert.equal(fresh.calls.ask.length, 1);
});

test("全书封面复用出图状态机，带末章上下文且同请求重试不重复付费", async () => {
  const h = harness({deps:{coverServices:{prepare:async()=>[]}}});
  const storyId = 'story-cover-book';
  h.repo.setDrafts([{familyId:FAMILY,storyId,draftType:'story-revision',revision:{id:'revision-cover',storyId,savedAt:'2026-09-23',draft:{title:'全书',chapters:[CHAPTER,{id:'last',title:'结尾',content:[{text:'成年后在海边安家。'}]}]}}}]);
  const event={familyId:FAMILY,storyId,purpose:'cover',coverConsent:true,requestId:'req-cover-12345678',referenceImageIds:[],referencePhotoIds:[]};
  const first=await h.handlers.submit(ctx,event);
  assert.equal(first.job.status,'queued');
  assert.match(h.calls.scene[0].text,/海边安家/);
  assert.equal(h.calls.scene[0].scope,'book');
  await h.handlers.submit(ctx,event);
  assert.equal(h.calls.scene.length,1);
  await assert.rejects(h.handlers.submit(ctx,{...event,referencePhotoIds:['photo-other']}),{code:'REQUEST_CONFLICT'});
  const result=await h.handlers.status(ctx,{familyId:FAMILY,storyId,jobId:first.job.jobId});
  assert.equal(result.job.status,'stored');
  assert.equal(result.image.purpose,'cover');
  assert.equal(h.calls.generate[0].width,832);
  assert.equal(h.calls.generate[0].height,1248);
  assert.equal(h.calls.aigc.length,1);
  await h.handlers.status(ctx,{familyId:FAMILY,storyId,jobId:first.job.jobId});
  assert.equal(h.calls.generate.length,1);
});

test('同一次提炼接收全文美术素材、当前用途及用户要求，配方字段有界且兼容旧模型响应', async () => {
  const art = { medium: '木刻版画', marks: '粗细刀痕', palette: ['靛蓝', '米白'], composition: '俯视桌面，主体在下部', light: '窗边侧光' };
  let calls = 0, sent;
  const extract = scene.createSceneExtractor({ apiKey: 'test', model: 'hy-vision-2.0-instruct', baseUrl: 'https://tokenhub.tencentmaas.com/v1', fetchImpl: async (url, init) => {
    calls++; sent = JSON.parse(init.body);
    assert.equal(url, 'https://tokenhub.tencentmaas.com/v1/chat/completions');
    return jsonResponse(200, { usage: FIXTURE_VISION_USAGE, choices: [{ message: { content: JSON.stringify({ scene: '桌上的书', art, backdropTrace: '旧书平放在木桌上' }) } }] });
  } });
  const result = await extract({ title: '读书', text: '书平放在桌上。', artText: '已保存的全书素材', artDirection: '木刻版画', purpose: 'backdrop', referenceArt: { medium: '木刻', palette: ['靛蓝'] } });
  assert.equal(calls, 1);
  assert.equal(sent.model, 'hy-vision-2.0-instruct');
  assert.match(sent.messages[1].content, /本次用途：backdrop/);
  assert.match(sent.messages[1].content, /已保存的全书素材/);
  assert.match(sent.messages[1].content, /用户美术要求："木刻版画"/);
  assert.deepEqual(result.art, art);
  const prompt = core.buildImagePrompt(result, 'backdrop', undefined, { text: '书平放在桌上。' }).prompt;
  assert.match(prompt, /章节情景的景物痕迹：旧书平放在木桌上/);
  assert.match(prompt, /美术媒介：木刻版画/);
  assert.match(prompt, /材料笔触：粗细刀痕/);
  assert.match(prompt, /色彩关系：靛蓝、米白/);
  assert.doesNotMatch(prompt, /情绪的画法/);
  const limited = core.normalizeArtRecipe({ medium: '墨'.repeat(200), palette: ['一','二','三','四','五'], marks: '\u0001刀痕', unknown: 'ignored' });
  assert.equal(limited.medium.length, 80); assert.equal(limited.palette.length, 4);
  assert.doesNotMatch(limited.marks, /\u0001/); assert.equal(limited.unknown, undefined);
});

test('用户指定外观补足正文空白，但不能改写正文明确的人物性别', () => {
  const sample = { scene: '在看书', figures: ['男孩的完整背影'], objects: [] };
  const filled = core.alignSceneFigures(sample, { text: '有人坐在窗边读书。', characterContext: '隔壁章里是男孩。' }, '女孩穿红衣');
  assert.match(filled.figures[0], /女孩/);
  const factual = core.alignSceneFigures(sample, { text: '男孩坐在窗边读书。' }, '女孩穿红衣');
  assert.match(factual.figures[0], /男孩/);
});

async function coverStyleHarness(deps = {}, coverPatch = {}) {
  const h = harness({ deps });
  const storyId = 'story-art-book', coverId = `${FAMILY}_img_req-artcover1`;
  h.repo.setDrafts([{ familyId: FAMILY, storyId, draftType: 'story-revision', revision: {
    id: 'revision-art-book', storyId, savedAt: '2026-10-05', draft: { title: '全书', chapters: [CHAPTER] },
  } }]);
  h.repo.setStory(storyId, { coverImageId: coverId });
  await h.repo.createImage(coverId, { familyId: FAMILY, storyId, purpose: 'cover', moderation: 'pass', fileID: 'cloud://cover-art',
    art: { medium: '木刻版画', marks: '刻线', palette: ['墨黑', '米白'], composition: '竖向封面主体', light: '旧封面的光' }, ...coverPatch });
  return { ...h, storyId, coverId, event: { familyId: FAMILY, storyId, chapterId: 'chapter-1', purpose: 'illustration', requestId: 'req-art-style0001' } };
}

test('当前书已选封面仅继承媒介配色，不复制主体构图或增加模型调用，重试不重付', async () => {
  const h = await coverStyleHarness();
  const { job } = await h.handlers.submit(ctx, h.event);
  assert.equal(job.status, 'queued');
  assert.deepEqual(h.calls.scene[0].referenceArt, { medium: '木刻版画', marks: '刻线', palette: ['墨黑', '米白'] });
  assert.equal(h.calls.scene[0].purpose, 'illustration');
  const prompt = h.repo.jobs.get(job.jobId).prompt;
  assert.match(prompt, /木刻版画/);
  assert.doesNotMatch(prompt, /竖向封面主体|旧封面的光/);
  assert.equal(h.calls.reference.length, 0);
  await h.handlers.submit(ctx, h.event);
  await h.handlers.status(ctx, { familyId: FAMILY, storyId: h.storyId, jobId: job.jobId });
  await h.handlers.status(ctx, { familyId: FAMILY, storyId: h.storyId, jobId: job.jobId });
  assert.equal(h.calls.scene.length, 1); assert.equal(h.calls.generate.length, 1);
  assert.equal(h.calls.generate[0].referenceImages, undefined, '封面不作为当前章主体参考图');
  assert.equal(h.repo.jobs.get(job.jobId).model, 'hy-image-v3');
});

test('跨书、跨家、已删或待审核封面不参与风格提炼', async () => {
  for (const patch of [{ storyId: 'story-other' }, { familyId: 'family_other' }, { deletedAtMs: 1 }, { moderation: 'pending' }, { purpose: 'illustration' }]) {
    const h = await coverStyleHarness({}, patch);
    const { job } = await h.handlers.submit(ctx, h.event);
    assert.equal(job.status, 'queued');
    assert.equal(h.calls.scene[0].referenceArt, undefined);
    assert.doesNotMatch(h.repo.jobs.get(job.jobId).prompt, /木刻版画/);
    assert.equal(h.calls.reference.length, 0);
  }
});

test('旧封面最多一次风格分析，章照片优先且不会叠加额外视觉调用', async () => {
  let analyzed = 0;
  const analyzer = { configured: true, analyzeStyle: async () => { analyzed++; return { style: '油画厚涂', palette: ['赭石'], figures: [], objects: [], styleOnly: true }; },
    analyzeChapterPhotos: async () => { analyzed++; return { style: '自然光', palette: ['白灰'], figures: ['白灰长毛猫'], objects: ['猫'], photoReference: true }; } };
  const h = await coverStyleHarness({ referenceAnalyzer: analyzer }, { art: undefined });
  const { job } = await h.handlers.submit(ctx, h.event);
  assert.equal(analyzed, 1); assert.match(h.repo.jobs.get(job.jobId).prompt, /油画厚涂/);
  await h.handlers.submit(ctx, h.event); assert.equal(analyzed, 1);
  const withPhoto = await coverStyleHarness({ referenceAnalyzer: analyzer }, { art: undefined });
  const result = await withPhoto.handlers.submit(ctx, { ...withPhoto.event, referencePhotoIds: ['photo-abc'], photoReferenceConsent: true });
  assert.equal(result.job.status, 'queued'); assert.equal(analyzed, 2);
  assert.match(withPhoto.repo.jobs.get(result.job.jobId).prompt, /白灰长毛猫/);
  assert.doesNotMatch(withPhoto.repo.jobs.get(result.job.jobId).prompt, /油画厚涂/);
});

test('style-only 解析丢弃视觉模型返回的人物物件，新图片保存有界美术配方', async () => {
  const analyzer = reference.createReferenceAnalyzer({ apiKey: 'test', fetchImpl: async () => jsonResponse(200, { usage: FIXTURE_VISION_USAGE, choices: [{ message: { content: '{"style":"木刻版画","palette":["墨黑"],"figures":["外来人物"],"objects":["外来物件"]}' } }] }) });
  const result = await analyzer.analyzeStyle('https://example.test/cover');
  assert.deepEqual(result, { style: '木刻版画', palette: ['墨黑'], figures: [], objects: [], styleOnly: true });
  const art = { medium: '木刻版画', marks: '粗刀痕', palette: ['墨黑'], composition: '低视点', light: '侧光' };
  const h = harness({ deps: { extractScene: async () => ({ scene: '院里的被子', objects: [], figures: [], art }) } });
  const { job } = await h.handlers.submit(ctx, submitEvent('req-art-store0001'));
  const stored = await h.handlers.status(ctx, { familyId: FAMILY, memberId: 'owner', jobId: job.jobId });
  assert.equal(stored.job.status, 'stored');
  assert.deepEqual(h.repo.images.get(stored.job.imageId).art, art);
});

test('新底图景物提炼不会把码头、石头中的头字当人体删除', () => {
  const prompt = core.buildImagePrompt({ scene: '海边', backdropTrace: '码头边平放的石头与绳索', objects: [], figures: [] }, 'backdrop').prompt;
  assert.match(prompt, /章节情景的景物痕迹：码头边平放的石头与绳索/);
});


test('图片只公开生成来源，不泄露供应商提示词和账号', () => {
  const image=core.publicImage({_id:'image',sourceText:'纸船浮在水面',sourceKind:'selection',requesterOpenId:'secret',prompt:'private'},'https://example.com/image');
  assert.equal(image.sourceText,'纸船浮在水面');assert.equal(image.sourceKind,'selection');
  assert.equal(image.prompt,undefined);assert.equal(image.requesterOpenId,undefined);
  assert.equal(core.publicImage({_id:'old'},'').sourceText,'');
});

test('scene 400 cannot conceal a concurrent reference 503 or allocate another paid request', async()=>{
  const billing=require('../cloudfunctions/storyImages/computeBilling');
  const {createSceneExtractor}=require('../cloudfunctions/storyImages/scene');
  const {createReferenceAnalyzer}=require('../cloudfunctions/storyImages/reference');
  const {submitPaidImage}=require('../miniprogram/services/storyImageService');
  const gate=()=>{
    let open, arrived;
    const entered=new Promise(resolve=>{arrived=resolve;});
    const proceed=new Promise(resolve=>{open=resolve;});
    return {enter:arrived,entered,resume:open,proceed};
  };
  const blocked=gate(), explicitFailure=gate(), posts=[], ids=[], storage=new Map();
  const context={APPID:'wxReview',OPENID:ctx.openid};
  const env={SHIGUANG_COMPUTE_ENABLED:'true'};
  let sceneCalls=0,referenceCalls=0;
  const scope=billing.createScope({operationType:'storyImages',context:{...context,OPENID:ctx.openid},env,holdStore:new Map(),
    post:async(_context,action,fields)=>{
      posts.push({action,...fields});
      if(fields.outcome?.kind==='not_charged_failure')explicitFailure.enter();
      return {outcome:action==='reserve'?'reserved':fields.outcome.kind==='submission_unknown'?'frozen':'released'};
    }});
  const h=harness({deps:{
    extractScene:createSceneExtractor({apiKey:'mock',model:'hy-vision-2.0-instruct',fetchImpl:async()=>{sceneCalls++;return {ok:false,status:400};}}),
    referenceAnalyzer:createReferenceAnalyzer({apiKey:'mock',fetchImpl:async()=>{referenceCalls++;blocked.enter();await blocked.proceed;return {ok:false,status:503};}}),
  }});
  const oldWx=global.wx, oldApp=global.getApp;
  global.getApp=()=>({globalData:{cloudReady:true,imageAiReady:true}});
  global.wx={
    cloud:{async callFunction({name,data}){
      if(name==='getOpenId')return {result:{openid:ctx.openid}};
      ids.push(data.requestId);
      return {result:await billing.runScope(scope,()=>h.handlers.submit({...ctx,appId:context.APPID},{...submitEvent(data.requestId),...data}))};
    }},
    getStorageSync:key=>storage.get(key),setStorageSync:(key,value)=>storage.set(key,value),removeStorageSync:key=>storage.delete(key),
  };
  try {
    const data={memberId:'owner',chapterId:'chapter-1',purpose:'illustration',referencePhotoIds:['photo-abc'],photoReferenceConsent:true};
    const first=submitPaidImage(data);
    try {
      await Promise.all([blocked.entered,explicitFailure.entered]);
      // Wait for the explicit, already-returned branch to flow through the promise chain.
      await new Promise(resolve=>setImmediate(resolve));
    } finally { blocked.resume(); }
    const firstResult=await first;
    const retry=await submitPaidImage(data);
    assert.equal(firstResult.job.status,'unknown');
    assert.equal(retry.job.jobId,firstResult.job.jobId);
    assert.deepEqual([new Set(ids).size,sceneCalls,referenceCalls],[1,1,1]);
    assert.equal(posts.filter(p=>p.outcome?.kind==='submission_unknown').length,1);
    const saved=h.repo.jobs.get(firstResult.job.jobId);
    assert.deepEqual([saved.scenePreparation.status,saved.referencePreparation.status],['failed','unknown']);
    assert.notEqual(saved.scenePreparation.operationId,saved.referencePreparation.operationId);
  } finally {global.wx=oldWx;global.getApp=oldApp;}
});

test('an image list acknowledges a job saved by the timer so the next generation gets a new id', async()=>{
  const {submitPaidImage,storyImageApi}=require('../miniprogram/services/storyImageService');
  const oldWx=global.wx,oldApp=global.getApp;
  const store=new Map(), ids=[];
  global.getApp=()=>({globalData:{cloudReady:true,imageAiReady:true}});
  global.wx={
    cloud:{async callFunction({name,data}){
      if(name==='getOpenId')return {result:{openid:'image_timer_fixture'}};
      if(data.action==='list')return {result:{images:[],pending:[],usage:{},limits:{},finishedRequestIds:[ids[0]]}};
      ids.push(data.requestId);
      return {result:{job:{jobId:'family_image_timer_fixture_'+data.requestId,status:'queued',message:''}}};
    }},
    getStorageSync:key=>store.get(key),setStorageSync:(key,value)=>store.set(key,value),removeStorageSync:key=>store.delete(key),
  };
  try{
    const input={memberId:'owner',chapterId:'timer-fixture',purpose:'illustration'};
    await submitPaidImage(input);
    await storyImageApi.listStoryImages('owner');
    await submitPaidImage(input);
    assert.notEqual(ids[0],ids[1]);
  }finally{global.wx=oldWx;global.getApp=oldApp;}
});

test('parallel paid image preparation preserves each outcome in either completion order', { timeout: 10_000 }, async t=>{
  const billing=require('../cloudfunctions/storyImages/computeBilling');
  const {submitPaidImage}=require('../miniprogram/services/storyImageService');
  const states={
    rejected:{http:400,status:'failed',outcome:'not_charged_failure'},
    unavailable:{http:503,status:'unknown',outcome:'submission_unknown'},
    noUsage:{http:200,status:'unknown',outcome:'submission_unknown'},
    success:{http:200,status:'succeeded',outcome:'succeeded'},
  };
  const parts=['scene','reference'];
  const barrier=()=>{
    let open;
    const reached=new Promise(resolve=>{open=resolve;});
    return {reached,open};
  };
  for(const sceneKind of Object.keys(states)){
    for(const referenceKind of Object.keys(states)){
      for(const firstPart of parts){
        await t.test(sceneKind+' / '+referenceKind+' / '+firstPart+' first',{timeout: 2_000},async()=>{
          const kinds={scene:sceneKind,reference:referenceKind};
          const gates=Object.fromEntries(parts.map(part=>[part,{arrived:barrier(),release:barrier(),saved:barrier()}]));
          const calls=[],posts=[],ids=[],storage=new Map();
          const context={APPID:'wxReview',OPENID:ctx.openid};
          const scope=billing.createScope({operationType:'storyImages',context,env:{SHIGUANG_COMPUTE_ENABLED:'true'},holdStore:new Map(),
            post:async(_context,action,fields)=>{
              posts.push({action,...fields});
              return {outcome:action==='reserve'?'reserved':{
                succeeded:'settled',not_charged_failure:'released',submission_unknown:'frozen',
              }[fields.outcome.kind]};
            }});
          function provider(part,content){
            return async()=>{
              calls.push(part);
              const gate=gates[part];
              gate.arrived.open();
              await gate.release.reached;
              const kind=kinds[part];
              return jsonResponse(states[kind].http,{
                ...(kind==='success'?{usage:FIXTURE_VISION_USAGE}:{}),
                choices:[{message:{content}}],
              });
            };
          }
          const h=harness({deps:{
            extractScene:scene.createSceneExtractor({apiKey:'mock',model:'hy-vision-2.0-instruct',
              fetchImpl:provider('scene','{"scene":"纸船","objects":[],"figures":[]}')}),
            referenceAnalyzer:reference.createReferenceAnalyzer({apiKey:'mock',
              fetchImpl:provider('reference','{"style":"水彩","palette":["蓝"],"figures":[],"objects":[]}')}),
          }});
          const saveJob=h.repo.updateJob.bind(h.repo);
          h.repo.updateJob=async(id,patch)=>{
            await saveJob(id,patch);
            for(const part of parts)if(patch[part+'Preparation'])gates[part].saved.open();
          };
          const oldWx=global.wx,oldApp=global.getApp;
          global.getApp=()=>({globalData:{cloudReady:true,imageAiReady:true}});
          global.wx={
            cloud:{async callFunction({name,data}){
              if(name==='getOpenId')return {result:{openid:ctx.openid}};
              ids.push(data.requestId);
              return {result:await billing.runScope(scope,()=>h.handlers.submit({...ctx,appId:context.APPID},{...submitEvent(data.requestId),...data}))};
            }},
            getStorageSync:key=>storage.get(key),setStorageSync:(key,value)=>storage.set(key,value),removeStorageSync:key=>storage.delete(key),
          };
          try{
            const input={memberId:'owner',chapterId:'chapter-1',purpose:'illustration',referencePhotoIds:['photo-abc'],photoReferenceConsent:true};
            const first=submitPaidImage(input);
            await Promise.all(parts.map(part=>gates[part].arrived.reached));
            gates[firstPart].release.open();
            await gates[firstPart].saved.reached;
            gates[parts.find(part=>part!==firstPart)].release.open();
            const {job}=await first;
            const saved=h.repo.jobs.get(job.jobId);
            assert.deepEqual(parts.map(part=>saved[part+'Preparation'].status),parts.map(part=>states[kinds[part]].status));
            for(const part of parts){
              const preparation=saved[part+'Preparation'];
              const holds=posts.filter(entry=>entry.action==='reserve'&&entry.operationId.startsWith(preparation.operationId+'-'));
              assert.equal(holds.length,1);
              const op=holds[0].operationId;
              const settlements=posts.filter(entry=>entry.action==='settle'&&entry.operationId===op);
              assert.deepEqual(settlements.map(entry=>entry.outcome.kind),[states[kinds[part]].outcome]);
              if(preparation.status==='unknown')assert.equal(preparation.billingOperationId,op);
            }
            assert.notEqual(saved.scenePreparation.operationId,saved.referencePreparation.operationId);
            const unknown=parts.some(part=>states[kinds[part]].status==='unknown');
            const failed=parts.some(part=>states[kinds[part]].status==='failed');
            assert.equal(job.status,unknown?'unknown':failed?'failed':'queued');
            if(unknown){
              const before=posts.length;
              const retry=await submitPaidImage(input);
              assert.equal(retry.job.jobId,job.jobId);
              assert.equal(retry.job.status,'unknown');
              assert.equal(ids.length,2);
              assert.equal(new Set(ids).size,1);
              assert.equal(posts.length,before);
            }
            assert.deepEqual(calls.sort(),parts.slice().sort());
            assert.equal(h.calls.generate.length,0);
          }finally{
            for(const part of parts)gates[part].release.open();
            global.wx=oldWx;global.getApp=oldApp;
          }
        });
      }
    }
  }
});

test('paid vision with a lost settlement response exposes the original operation and settles only once',async()=>{
  const billing=require('../cloudfunctions/storyImages/computeBilling');
  const posts=[];
  const scope=billing.createScope({operationType:'storyImages',stableId:'vision-settle-reply-lost',
    env:{SHIGUANG_COMPUTE_ENABLED:'true'},holdStore:new Map(),
    post:async(_context,action,data)=>{
      posts.push({action,...data});
      if(action==='reserve')return {outcome:'reserved'};
      throw Error('simulated lost settle reply');
    },
  });
  const instrumented=billing.instrumentFetch(async()=>jsonResponse(200,{usage:FIXTURE_VISION_USAGE}));
  const response=await billing.runScope(scope,()=>instrumented('https://tokenhub.tencentmaas.com/v1/chat/completions',{
    body:JSON.stringify({model:'hy-vision-2.0-instruct',messages:[{role:'user',content:'synthetic'}],max_tokens:100}),
  }));
  await Promise.all([response.json(),response.json()]);
  assert.deepEqual(posts.map(post=>post.action),['reserve','settle']);
  assert.equal(posts[1].outcome.kind,'succeeded');
  assert.deepEqual(response.billingState,{phase:'unknown',operationId:posts[0].operationId});
});

test("CloudBase recovery scans past a page of mismatched payers and the real repository claims a retried ID once", async () => {
  const Module = require("node:module");
  const mainFile = require.resolve("../cloudfunctions/storyImages");
  const tables = new Map();
  const table = name => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  };
  const id = FAMILY + "_req-retry-runtime-aaaa";
  const oldId = FAMILY + "_req-z-old-aaaa";
  const original = {familyId:FAMILY, memberId:"owner", chapterId:"chapter-1", purpose:"illustration", status:"unknown", createdAtMs:1};
  table("image_jobs").set(oldId, {...original, _id:oldId, requesterOpenId:OWNER_OPENID});
  for (let i = 0; i < 21; i++) {
    const key = FAMILY + "_req-a-legacy-" + String(i).padStart(2, "0");
    table("image_jobs").set(key, {...original, _id:key, requesterOpenId:"other_owner"});
  }
  table("biography_drafts").set("draft", {
    ...revisionRecord({id:"draft", savedAt:"2026-09-12T10:00:00.000Z", chapters:[CHAPTER]}), _id:"draft",
  });
  let bothArrived;
  const bothRead = new Promise(resolve => { bothArrived = resolve; });
  let ordinaryReads = 0, writes = 0, sceneCalls = 0, transaction = Promise.resolve();
  const offsets = [];
  function collection(name, inTransaction) {
    const rows = table(name);
    return {
      doc(key) {
        return {
          async get() {
            const row = rows.get(key);
            if (!inTransaction && name === "image_jobs" && key === id && !row && ordinaryReads < 2) {
              if (++ordinaryReads === 2) bothArrived();
              await bothRead;
            }
            if (!row) throw new Error("document not found");
            return {data:structuredClone(row)};
          },
          async set({data}) { assert.equal(inTransaction, true); writes++; rows.set(key, {...data, _id:key}); },
          async update({data}) { rows.set(key, {...rows.get(key), ...data}); },
        };
      },
      where(where) {
        let offset=0, limit=20;
        const query = {
          orderBy(){ return query; },
          skip(value){ offset=value; return query; },
          limit(value){ limit=value; return query; },
          async get(){
            if (name === "image_jobs" && Array.isArray(where.status)) offsets.push(offset);
            const has = row => Object.entries(where).every(([k,v])=>Array.isArray(v)?v.includes(row[k]):row[k]===v);
            return {data:structuredClone([...rows.values()].filter(has).sort((a,b)=>a._id.localeCompare(b._id)).slice(offset, offset+limit))};
          },
        };
        return query;
      },
    };
  }
  const db = {
    command:{in:values=>values},
    collection:name=>collection(name, false),
    runTransaction(callback) {
      const result=transaction.then(()=>callback({collection:name=>collection(name,true)}));
      transaction=result.catch(()=>undefined);
      return result;
    },
    async createCollection(name){ table(name); },
  };
  const fakeCloud = {init(){}, database:()=>db, getWXContext:()=>({APPID:"wxReview", OPENID:OWNER_OPENID})};
  const load = Module._load;
  const settings = {TOKENHUB_API_KEY:"fixture",AI_API_KEY:"fixture",AI_MODEL:"hy-vision-2.0-instruct",AIGC_CONTENT_PRODUCER:"fixture"};
  const previous = Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
  let main;
  try {
    Object.assign(process.env, settings);
    Module._load = function(request, parent, ...rest) {
      if (parent?.filename === mainFile && request === "wx-server-sdk") return fakeCloud;
      if (parent?.filename === mainFile && request === "./scene") return {createSceneExtractor:()=>async()=>{
        sceneCalls++;return {scene:"纸船",objects:[],figures:[]};
      }};
      return load.call(this,request,parent,...rest);
    };
    delete require.cache[mainFile];
    main=require(mainFile).main;
  } finally {
    Module._load=load;
    delete require.cache[mainFile];
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key]=value;
    }
  }
  const {requestId: _requestId, ...scope} = submitEvent();
  const recover = await main({action:"recover",...scope});
  assert.equal(recover.job.jobId,oldId);
  assert.deepEqual(offsets,[0,20]);
  assert.equal(sceneCalls,0);
  assert.equal((await main({action:"recover",...scope,familyId:"family_foreign"})).error.code,"NOT_FAMILY_OWNER");
  const event={action:"submit",...submitEvent("req-retry-runtime-aaaa")};
  const [first, second] = await Promise.all([main(event),main(event)]);
  assert.equal(first.job.jobId,id);
  assert.equal(second.job.jobId,id);
  assert.equal(writes,1);
  assert.equal(ordinaryReads,2);
  assert.equal(sceneCalls,1);
});

test("a definitive extra-image moderation rejection is durable, scoped, hidden and never dispatched", async () => {
  let checks = 0;
  const h = harness({ deps: { textChecker: { async check() {
    checks++;
    return checks === 1 ? {ok:false} : {ok:false,risky:true};
  } } } });
  const event = {...submitEvent("req-rejected-terminal"), artDirection:"淡墨配色", additionalImage:true};
  const payer = {...ctx, appId:"wxReceiptTest"};
  await assert.rejects(h.handlers.submit(payer,event),{code:"ART_DIRECTION_CHECK_FAILED"});
  assert.equal(h.repo.jobs.size,0);
  const rejected = {job:null,rejection:{state:"rejected_before_create",code:"ART_DIRECTION_BLOCKED",requestId:event.requestId}};
  assert.deepEqual(await h.handlers.submit(payer,event),rejected);
  assert.deepEqual(await h.handlers.recover(payer,event),rejected);
  assert.deepEqual(await h.handlers.submit(payer,event),rejected);
  assert.equal(checks,2);
  assert.deepEqual((await h.handlers.list(ctx,event)).pending,[]);
  assert.deepEqual(await h.handlers.recover(ctx,{...event,requestId:undefined}),{job:null});
  await assert.rejects(h.handlers.recover({openid:"different_owner"},event),{code:"NOT_FAMILY_OWNER"});
  await assert.rejects(h.handlers.recover(ctx,event),{code:"REQUEST_CONFLICT"});
  await assert.rejects(h.handlers.recover({...payer,appId:"wxOtherTest"},event),{code:"REQUEST_CONFLICT"});
  await assert.rejects(h.handlers.submit(payer,{...event,artDirection:"明亮水彩"}),{code:"REQUEST_CONFLICT"});
  assert.equal(h.calls.scene.length,0);
  assert.equal(h.calls.generate.length,0);
});

test("a concurrent rejection and creation for the same extra-image ID return the winning terminal receipt", async () => {
  for (const rejectFirst of [true,false]) {
    const checks = [];
    let bothReached;
    const reached = new Promise(resolve=>{bothReached=resolve;});
    const h = harness({deps:{textChecker:{check(){
      return new Promise(resolve=>{
        checks.push(resolve);
        if(checks.length===2)bothReached();
      });
    }}}});
    const event = {...submitEvent("req-rejection-create-race"),artDirection:"淡墨配色",additionalImage:true};
    const rejectedPath=h.handlers.submit(ctx,event);
    const allowedPath=h.handlers.submit(ctx,event);
    await reached;
    if(rejectFirst){
      checks[0]({ok:false,risky:true});
      assert.equal((await rejectedPath).rejection.state,"rejected_before_create");
      checks[1]({ok:true});
    }else{
      checks[1]({ok:true});
      assert.equal((await allowedPath).job.status,"queued");
      checks[0]({ok:false,risky:true});
    }
    const [a,b]=await Promise.all([rejectedPath,allowedPath]);
    assert.deepEqual(a,b);
    assert.deepEqual(await h.handlers.recover(ctx,event),a);
    assert.equal(h.repo.jobs.size,1);
    assert.equal(h.calls.scene.length,rejectFirst?0:1);
    assert.equal(h.calls.generate.length,0);
  }
});
