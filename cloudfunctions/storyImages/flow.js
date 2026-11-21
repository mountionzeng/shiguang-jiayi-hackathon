const core = require("./core");
const memory = require("./memory");
const { classifyAigcMetadataError } = require("./aigcMetadata");

const RECENT_JOB_WINDOW_MS = 24 * 60 * 60 * 1000;
const REJECTED_BEFORE_CREATE = "rejected_before_create";
const SWEEP_BATCH = 10;
/** The timer shares the function's 60-second timeout; stop starting new work well before it. */
const SWEEP_BUDGET_MS = 20_000;
/** A synchronous generation can take tens of seconds, so only start one while the invocation is fresh. */
const GENERATE_START_WINDOW_MS = 5_000;
/** Downloading and uploading need a few seconds of the remaining time. */
const STORE_START_WINDOW_MS = 48_000;
/** Quality checks run only in the sweep and must fit within its deadline. */
const QUALITY_START_WINDOW_MS = 40_000;
const QUALITY_BATCH = 3;

function trustedBillingIdentity(ctx) {
  const APPID = String((ctx && (ctx.appId || ctx.APPID)) || "").trim();
  const OPENID = String((ctx && (ctx.openid || ctx.OPENID)) || "").trim();
  if (!/^wx[0-9A-Za-z_-]{1,80}$/.test(APPID) || !/^[0-9A-Za-z_-]{1,128}$/.test(OPENID)) return null;
  return { APPID, OPENID };
}

function submissionResult(job) {
  if (job.status === REJECTED_BEFORE_CREATE) {
    return { job: null, rejection: { state: REJECTED_BEFORE_CREATE, code: "ART_DIRECTION_BLOCKED", requestId: job.requestId } };
  }
  return { job: core.publicJob(job) };
}

/**
 * Every outside effect (database, storage, TokenHub, the text model, WeChat
 * content checks, the clock) is passed in, so the whole flow runs in tests.
 *
 * Tapping 配图 only reads the chapter and queues a prompt, so it returns quickly.
 * The picture is drawn by the next status poll, or by the timer when nobody polls.
 */
function createStoryImageHandlers(deps) {
  const {
    repo,
    provider,
    extractScene,
    sceneConfigured,
    storage,
    moderation,
    forwardPhotoModeration,
    downloadImage,
    aigcMetadata,
    qualityChecker,
    referenceAnalyzer,
    coverServices,
    textChecker,
    readPhotos,
    now = () => Date.now(),
    log = console,
  } = deps;
  const qualityEnabled = Boolean(qualityChecker && qualityChecker.configured);
  const assertSameRequest = (existing,input) => {
    if (String(existing.memoryId || "") !== String(input.memoryId || "") || String(existing.storyId || "") !== input.storyId || existing.memberId !== input.memberId || existing.chapterId !== input.chapterId ||
      String(existing.selectedText || '') !== String(input.selectedText || '') || String(existing.selectedBlockId || '') !== String(input.selectedBlockId || '') ||
      existing.purpose !== input.purpose || String(existing.referenceImageId || "") !== input.referenceImageId ||
      String(existing.artDirectionHash || "") !== (input.artDirection ? core.textHash(input.artDirection) : "") ||
      JSON.stringify(existing.referenceImageIds || []) !== JSON.stringify(input.referenceImageIds || []) ||
      JSON.stringify(existing.referencePhotoIds || []) !== JSON.stringify(input.referencePhotoIds || []) ||
      JSON.stringify(existing.phoneReferencePhotoIds || []) !== JSON.stringify(input.phoneReferencePhotoIds || [])) {
      throw new core.StoryImageError("REQUEST_CONFLICT", "这次请求的章节或参考图已经变化，请重新操作");
    }
  };
  const replaySubmission = (existing, input, ctx) => {
    if (existing.status === REJECTED_BEFORE_CREATE) {
      if (existing.requestHash !== core.textHash(JSON.stringify(input)) || existing.requesterOpenId !== ctx.openid ||
          (existing.billingIdentity?.APPID && existing.billingIdentity.APPID !== trustedBillingIdentity(ctx)?.APPID)) {
        throw new core.StoryImageError("REQUEST_CONFLICT", "这次请求的章节或参考图已经变化，请重新操作");
      }
    } else {
      assertSameRequest(existing, input);
    }
    return submissionResult(existing);
  };
  async function assertStorySource(job) {
    if (job.memoryId) {
      try { await repo.assertMemoryImageSource(job); return ''; }
      catch (error) {
        if (!['MEMORY_NOT_FOUND', 'MEMORY_EMPTY', 'REVISION_CHANGED'].includes(error?.code)) throw error;
        await repo.updateJob(job._id, {status:'failed', errorCode:error.code, prompt:'', updatedAtMs:now()});
        return error.code;
      }
    }
    if(!job.storyId)return "";
    if(typeof repo.assertStoryImageSource!=='function')throw new core.StoryImageError("IMAGE_REPOSITORY_CONFIG_REQUIRED","故事配图服务尚未准备好");
    try{await repo.assertStoryImageSource(job);return "";}
    catch(error){
      if(!["STORY_PROTOCOL_REQUIRED","STORY_NOT_FOUND","REVISION_CHANGED","CHAPTER_NOT_FOUND","CHAPTER_EMPTY","BOOK_EMPTY","BOOK_TOO_LONG"].includes(error?.code))throw error;
      await repo.updateJob(job._id,{status:"failed",errorCode:error.code,prompt:"",updatedAtMs:now()});
      return error.code;
    }
  }

  async function storyArtMemories(familyId, storyContext) {
    if (!storyContext || typeof repo.listStoryMemories !== "function") return [];
    return await repo.listStoryMemories(familyId, storyContext.story);
  }

  function assertReferencePhotosInChapter(source, photoIds, phonePhotoIds = []) {
    if (!photoIds?.length) return;
    const allowed = new Set([...(source.photoIds || []), ...phonePhotoIds]);
    if (photoIds.some(id => !allowed.has(id))) {
      throw new core.StoryImageError("REFERENCE_IMAGE_NOT_FOUND", "只能参考本章正文里的照片");
    }
  }

  async function readReferencePhotoUrls(ctx, input, photoIds) {
    if (!photoIds?.length) return [];
    if (!readPhotos) throw new core.StoryImageError("REFERENCE_NOT_CONFIGURED", "参考照片服务还没配置好");
    const photos = await readPhotos({
      familyId: input.familyId, photoIds, variant: "display", purpose: "ai-reference", onBehalfOfOpenid: ctx.openid,
    });
    if (photos.length !== photoIds.length || photos.some(photo => photo.status !== "ok" || !photo.url)) {
      throw new core.StoryImageError("REFERENCE_IMAGE_NOT_READY", "本章照片尚未上传或暂时无法用于 AI，请稍后再试");
    }
    const imported = new Set(input.phoneReferencePhotoIds || []);
    if (photos.some(photo => imported.has(photo.photoId) && photo.source !== "import")) {
      throw new core.StoryImageError("REFERENCE_IMAGE_NOT_FOUND", "手机参考照片必须由本人从手机导入");
    }
    return photos.map(photo => photo.url);
  }

  function uniqueList(values) {
    return [...new Set((Array.isArray(values) ? values : []).map(value => String(value || "").trim()).filter(Boolean))];
  }

  async function readStoryImageReferenceUrls(job, imageIds, options = {}) {
    const ids = uniqueList(imageIds);
    if (!ids.length) return [];
    const urls = [];
    for (const imageId of ids) {
      const image = await repo.getImage(imageId);
      const linkedReference = !image?.storyId && job.storyId && repo.isImageLinkedToStory
        ? await repo.isImageLinkedToStory(job.familyId, job.storyId, imageId) : false;
      const storyMatches = !job.storyId || String(image?.storyId || "") === String(job.storyId || "") || linkedReference;
      const memberMatches = job.storyId || image?.memberId === job.memberId;
      const chapterMatches = !options.sameChapter || image?.chapterId === job.chapterId;
      const purposeMatches = !options.purpose || image?.purpose === options.purpose;
      if (!image || String(image.memoryId || "") !== String(job.memoryId || "") || image.familyId !== job.familyId || !storyMatches || !memberMatches || !chapterMatches || !purposeMatches ||
        image.deletedAtMs !== undefined || !image.fileID) {
        throw new core.StoryImageError("REFERENCE_IMAGE_NOT_FOUND", "这张参考图已不可用，请重新选择");
      }
      if (image.moderation !== "pass") {
        throw new core.StoryImageError("REFERENCE_IMAGE_NOT_READY", "这张插图还没通过平台审核，暂时不能作为参考");
      }
      const url = (await storage.tempUrls([image.fileID], 5 * 60))[image.fileID] || "";
      if (!url) throw new core.StoryImageError("REFERENCE_IMAGE_NOT_FOUND", "暂时读不到这张参考图，请稍后再试");
      urls.push(url);
    }
    return urls;
  }

  async function referenceImagesForJob(job) {
    const imageUrls = await readStoryImageReferenceUrls(job, [
      ...(job.referenceImageId ? [job.referenceImageId] : []),
      ...(job.purpose === "cover" ? uniqueList(job.referenceImageIds) : []),
    ], job.purpose === "cover" ? {} : { sameChapter: true, purpose: "illustration" });
    const photoUrls = await readReferencePhotoUrls({ openid: job.requesterOpenId }, job, uniqueList(job.referencePhotoIds));
    const chapterImageUrls = await readStoryImageReferenceUrls(job, uniqueList(job.chapterImageReferenceIds), { sameChapter: true, purpose: "illustration" });
    return [...new Set([...imageUrls, ...photoUrls, ...chapterImageUrls])].slice(0, 3);
  }

  async function submit(ctx, event) {
    const input = core.normalizeSubmitInput(event);
    core.requireOwner(ctx.openid, input.familyId);
    if (!provider.configured) throw new core.StoryImageError("IMAGE_NOT_CONFIGURED", "出图服务还没配置好");
    if (!sceneConfigured) throw new core.StoryImageError("AI_NOT_CONFIGURED", "在线 AI 还没配置好");
    if (!aigcMetadata || !aigcMetadata.configured) {
      throw new core.StoryImageError("AIGC_METADATA_NOT_CONFIGURED", "AI 图片的文件标识还没配置好");
    }

    const jobId = `${input.familyId}_${input.requestId}`;
    const existing = await repo.getJob(jobId);
    if (existing) return replaySubmission(existing, input, ctx);

    if (input.artDirection) {
      if (!textChecker) throw new core.StoryImageError("ART_DIRECTION_CHECK_FAILED", "美术想法暂时无法审核，请稍后重试");
      const verdict = await textChecker.check({ text: input.artDirection, openid: ctx.openid });
      if (!verdict.ok && verdict.risky === true && event.additionalImage === true && input.purpose !== "cover") {
        const { familyId, memberId, storyId, memoryId, chapterId, purpose, requestId } = input;
        const billingIdentity = trustedBillingIdentity(ctx);
        const rejection = {
          _id: jobId, familyId, requesterOpenId: ctx.openid, ...(billingIdentity ? { billingIdentity } : {}),
          memberId, storyId, ...(memoryId ? { memoryId } : {}), chapterId, purpose, requestId,
          requestHash: core.textHash(JSON.stringify(input)),
          status: REJECTED_BEFORE_CREATE, createdAtMs: now(),
        };
        // Rejection and creation contend for the same document in a transaction.
        // Only expose a definitive rejection once that terminal receipt exists.
        const raced = await repo.createJob(jobId, rejection);
        return raced ? replaySubmission(raced, input, ctx) : submissionResult(rejection);
      }
      if (!verdict.ok) throw new core.StoryImageError(
        verdict.risky ? "ART_DIRECTION_BLOCKED" : "ART_DIRECTION_CHECK_FAILED",
        verdict.risky ? "这段美术想法没通过平台审核，请改写后再试" : "美术想法暂时无法审核，请稍后重试",
      );
    }

    let storyContext;
    if(input.storyId){
      if(typeof repo.getActiveStoryDraft!=='function')throw new core.StoryImageError("IMAGE_REPOSITORY_CONFIG_REQUIRED","故事配图服务尚未准备好");
      storyContext=await repo.getActiveStoryDraft(input.familyId,input.storyId);
      if(!storyContext)throw new core.StoryImageError("STORY_NOT_FOUND","这本故事书已不可用，请返回书架");
      if (!input.selectedText) core.assertUnrestrictedStory(storyContext.story,storyContext.draft);
    }
    const draft = input.memoryId ? undefined : input.storyId?storyContext.draft:core.latestDraftForMember(await repo.listDraftRecords(input.familyId, input.memberId),input.memberId);
    const artMemories = await storyArtMemories(input.familyId, storyContext);
    const source = input.selectedText ? core.selectedTextSource(storyContext.story, draft, input.chapterId, input.selectedBlockId, input.selectedText) : input.memoryId ? await repo.getMemorySource(input.familyId, memory.memoryId(input.memoryId))
      : input.purpose === "cover" ? core.bookSource(draft, artMemories) : core.chapterSource(draft, input.chapterId, artMemories);
    if (input.memoryId || input.selectedText) {
      const verdict = textChecker && await textChecker.check({text: [source.title, source.text].join('\n'), openid: ctx.openid});
      if (!verdict?.ok) throw new core.StoryImageError('MEMORY_CHECK_FAILED', '这段回忆暂时未通过内容检查，请稍后再试');
    }
    const chapterImageReferenceIds = input.purpose === "cover" ? [] : (source.storyImageReferenceIds || [])
      .map(referenceId => core.storyImageIdFromReference(input.familyId, referenceId))
      .filter(Boolean);
    assertReferencePhotosInChapter(source, input.purpose === "cover" ? [] : input.referencePhotoIds, input.phoneReferencePhotoIds);
    let chapterReferenceUrls = [];
    if (["illustration", "backdrop"].includes(input.purpose) && input.referencePhotoIds.length) {
      if (!referenceAnalyzer?.configured) throw new core.StoryImageError("REFERENCE_NOT_CONFIGURED", "参考图服务还没配置好");
      chapterReferenceUrls = await readReferencePhotoUrls(ctx, input, input.referencePhotoIds);
    }
    let coverReferenceUrls = [];
    if (input.purpose === "cover") {
      if (!coverServices) throw new core.StoryImageError("COVER_NOT_CONFIGURED", "封面服务尚未准备好");
      if ((input.referenceImageIds.length || input.referencePhotoIds.length) && !referenceAnalyzer?.configured) {
        throw new core.StoryImageError("REFERENCE_NOT_CONFIGURED", "参考图服务还没配置好");
      }
      coverReferenceUrls = await coverServices.prepare(ctx, input, storyContext);
    }
    let referenceUrl = "";
    if (input.referenceImageId) {
      if (!referenceAnalyzer || !referenceAnalyzer.configured) {
        throw new core.StoryImageError("REFERENCE_NOT_CONFIGURED", "参考图服务还没配置好");
      }
      const referenceImage = await repo.getImage(input.referenceImageId);
      const linkedReference=!referenceImage?.storyId && input.storyId && repo.isImageLinkedToStory
        ? await repo.isImageLinkedToStory(input.familyId,input.storyId,input.referenceImageId) : false;
      if (!referenceImage || String(referenceImage.memoryId || "") !== String(input.memoryId || "") || referenceImage.familyId !== input.familyId || (String(referenceImage.storyId || "") !== input.storyId && !linkedReference) || (!input.storyId && referenceImage.memberId !== input.memberId) ||
        referenceImage.chapterId !== input.chapterId || referenceImage.purpose !== "illustration" ||
        referenceImage.deletedAtMs !== undefined || !referenceImage.fileID) {
        throw new core.StoryImageError("REFERENCE_IMAGE_NOT_FOUND", "这张参考图已不可用，请重新选择");
      }
      if (referenceImage.moderation !== "pass") {
        throw new core.StoryImageError("REFERENCE_IMAGE_NOT_READY", "这张插图还没通过平台审核，暂时不能作为参考");
      }
      referenceUrl = (await storage.tempUrls([referenceImage.fileID], 5 * 60))[referenceImage.fileID] || "";
      if (!referenceUrl) throw new core.StoryImageError("REFERENCE_IMAGE_NOT_FOUND", "暂时读不到这张参考图，请稍后再试");
    }
    // Reuse only the selected cover's art language. Its subjects never become chapter facts.
    let coverStyle, coverStyleUrl = "";
    const selectedCoverId = input.purpose !== "cover" && storyContext?.story.coverImageId;
    if (selectedCoverId && !input.referenceImageId) {
      const cover = await repo.getImage(selectedCoverId);
      if (cover && cover.familyId === input.familyId && cover.storyId === input.storyId && cover.purpose === "cover" &&
          cover.deletedAtMs === undefined && cover.moderation === "pass" && cover.fileID) {
        const recipe = core.normalizeArtRecipe(cover.art);
        if (recipe) {
          source.referenceArt = { medium: recipe.medium, marks: recipe.marks, palette: recipe.palette };
          coverStyle = { style: [recipe.medium, recipe.marks].filter(Boolean).join("，"), palette: recipe.palette, figures: [], objects: [], styleOnly: true };
        } else if (!chapterReferenceUrls.length && referenceAnalyzer?.configured && referenceAnalyzer.analyzeStyle) {
          coverStyleUrl = (await storage.tempUrls([cover.fileID], 5 * 60))[cover.fileID] || "";
        }
      }
    }
    const nowMs = now();
    const dayKey = core.chinaDayKey(nowMs);
    const sceneId = `${input.requestId}-scene`;
    const referenceId = `${input.requestId}-reference`;
    const hasReference = Boolean(coverReferenceUrls.length || chapterReferenceUrls.length || referenceUrl || coverStyleUrl);

    const billingIdentity = trustedBillingIdentity(ctx) || require("./computeBilling").contextForOpenid(ctx.openid);
    if (require("./computeBilling").billingEnabled() && !billingIdentity) {
      throw new core.StoryImageError("BILLING_IDENTITY_REQUIRED", "当前登录身份不足以结算算力，请重新进入后再试");
    }
    // The record is written before any model call, so an interrupted request still leaves a trace.
    const job = {
      _id: jobId,
      familyId: input.familyId,
      requesterOpenId: ctx.openid,
      billingIdentity,
      requestId: input.requestId,
      scenePreparation: { operationId: sceneId, status: "pending" },
      referencePreparation: { operationId: referenceId, status: hasReference ? "pending" : "skipped" },
      memberId: input.memberId,
      storyId: input.storyId,
      ...(input.memoryId ? {memoryId: input.memoryId} : {}),
      ...(input.selectedText ? { selectedText: input.selectedText, selectedBlockId: input.selectedBlockId } : {}),
      ...(storyContext?{sourceRevisionId:storyContext.revision.id}:{}),
      chapterId: input.chapterId,
      purpose: input.purpose,
      provider: provider.name,
      model: provider.model,
      seed: core.imageSeed(input.familyId, input.requestId, { storyId: input.storyId, purpose: input.purpose, referenceImageId: input.referenceImageId }),
      prompt: "",
      source: {
        chapterId: input.chapterId,
        textHash: source.fullTextHash || core.textHash(source.text),
        textLength: source.textLength,
        artTextLength: source.artTextLength || source.textLength,
        characterContextLength: source.characterContext.length,
        ...(source.photoIds?.length ? { photoHash: source.photoHash, photoCount: source.photoIds.length } : {}),
        ...(source.storyImageReferenceIds?.length ? { storyImageReferenceHash: source.storyImageReferenceHash, storyImageReferenceCount: source.storyImageReferenceIds.length } : {}),
      },
      referencePhotoCount: input.referencePhotoIds?.length || 0,
      referenceImageCount: (input.referenceImageIds?.length || 0) + (input.referenceImageId ? 1 : 0) + chapterImageReferenceIds.length,
      ...(input.artDirection ? { artDirectionHash: core.textHash(input.artDirection) } : {}),
      ...(input.referencePhotoIds?.length ? { referencePhotoIds: input.referencePhotoIds } : {}),
      ...(input.phoneReferencePhotoIds?.length ? { phoneReferencePhotoIds: input.phoneReferencePhotoIds } : {}),
      ...(input.purpose === "cover" ? { referenceImageIds: input.referenceImageIds, referencePhotoIds: input.referencePhotoIds } : {}),
      ...(input.referenceImageId ? { referenceImageId: input.referenceImageId } : {}),
      ...(chapterImageReferenceIds.length ? { chapterImageReferenceIds } : {}),
      status: "submitted",
      dayKey,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };
    const raced=input.memoryId ? await repo.createJobForMemory(jobId,job) : input.storyId && repo.createJobForActiveStory
      ? await repo.createJobForActiveStory(jobId,job)
      : await repo.createJob(jobId,job);
    if (raced) return replaySubmission(raced, input, ctx);
    const sourceError=await assertStorySource(job);
    if(sourceError)return {job:core.publicJob({...job,status:"failed",errorCode:sourceError})};

    const billing = require("./computeBilling");
    const uncertain = error => error?.billingState?.phase === "unknown" ||
      ["SCENE_BILLING_UNKNOWN", "VISION_BILLING_UNKNOWN", "COMPUTE_REPLAY", "COMPUTE_CONFLICT", "COMPUTE_UNAVAILABLE"].includes(error?.code);
    async function preparePart(field, operationId, work) {
      let value, failure;
      try { value = await billing.withStableBillingId(operationId, work); }
      catch (error) { failure = error; }
      try {
        await repo.updateJob(jobId, {
          [field]: {
            operationId,
            ...(failure?.billingState?.operationId ? { billingOperationId: failure.billingState.operationId } : {}),
            status: !failure ? "succeeded" : uncertain(failure) ? "unknown" : "failed",
            ...(failure ? { errorCode: failure.code || "SCENE_FAILED" } : {}),
          },
          updatedAtMs: now(),
        });
      } catch {
        throw new core.StoryImageError("SCENE_BILLING_UNKNOWN", "准备结果尚未保存，请继续查看原请求");
      }
      if (failure) throw failure;
      return value;
    }
    try {
      const [extracted, extractedReference] = await Promise.allSettled([
        preparePart("scenePreparation", sceneId,
          () => extractScene({ ...source, purpose: input.purpose, artDirection: input.artDirection })),
        hasReference ? preparePart("referencePreparation", referenceId, () =>
          coverReferenceUrls.length ? referenceAnalyzer.analyzeCover(coverReferenceUrls)
            : chapterReferenceUrls.length ? (referenceAnalyzer.analyzeChapterPhotos || referenceAnalyzer.analyzeCover)(chapterReferenceUrls)
            : referenceUrl ? referenceAnalyzer.analyze(referenceUrl)
            : referenceAnalyzer.analyzeStyle(coverStyleUrl)) : Promise.resolve(coverStyle),
      ]);
      const failures = [extracted, extractedReference].filter(part => part.status === "rejected");
      if (failures.length) throw (failures.find(part => uncertain(part.reason)) || failures[0]).reason;
      const scene = core.alignSceneFigures(extracted.value, source, input.artDirection);
      const visualReference = core.alignVisualReference(extractedReference.value, source, scene, {
        photoReference: chapterReferenceUrls.length > 0, trustedChapterPhoto: chapterReferenceUrls.length > 0, artDirection: input.artDirection,
      });
      const { prompt, width, height } = core.buildImagePrompt(scene, input.purpose, visualReference, source, input.artDirection);
      const patch = {
        status: "queued", prompt, scene, width, height, queuedAtMs: now(), updatedAtMs: now(),
      };
      await repo.updateJob(jobId, patch);
      return { job: core.publicJob({ ...job, ...patch }) };
    } catch (error) {
      const unknown = uncertain(error);
      const patch = { status: unknown ? "unknown" : "failed", errorCode: (error && error.code) || "SCENE_FAILED", updatedAtMs: now() };
      await repo.updateJob(jobId, patch);
      return { job: core.publicJob({ ...job, ...patch }) };
    }

  }

  async function requestModeration(imageId, image, openid) {
    try {
      const traceId = await moderation.check({ fileID: image.fileID, openid });
      await repo.updateImage(imageId, { moderation: "pending", moderationTraceId: traceId });
    } catch (error) {
      log.error("storyImages moderation", String((error && (error.errCode || error.message)) || error));
      await repo.updateImage(imageId, {
        moderation: "unchecked",
        moderationError: String((error && (error.errCode || error.message)) || error).slice(0, 80),
      });
    }
  }

  /** Looks for stray text, watermarks or logos. A missing link leaves it pending for the sweep. */
  async function runQualityCheck(imageId, image) {
    try {
      const url = (await storage.tempUrls([image.fileID]))[image.fileID];
      if (!url) return;
      const outcome = await qualityChecker.check(url);
      await repo.updateImage(imageId, {
        quality: outcome.quality,
        qualityIssues: outcome.qualityIssues || [],
        qualityNote: outcome.qualityNote || "",
        qualityError: outcome.qualityError || "",
      });
    } catch (error) {
      log.error("storyImages quality", String(error && error.message));
    }
  }

  async function generate(job) {
    const claimed = await repo.claimJob(job._id, ["queued"], { status: "generating", generatingAtMs: now(), updatedAtMs: now() });
    if (!claimed) return (await repo.getJob(job._id)) || job;
    try{
      const sourceError=await assertStorySource({...job,status:"generating"});
      if(sourceError)return {...job,status:"failed",errorCode:sourceError};
    }catch(error){
      await repo.updateJob(job._id,{status:"queued",updatedAtMs:now()});
      throw error;
    }
    let referenceImages;
    try {
      referenceImages = await referenceImagesForJob(job);
    } catch (error) {
      const patch = { status: "failed", errorCode: (error && error.code) || "REFERENCE_IMAGE_NOT_READY", prompt: "", updatedAtMs: now() };
      await repo.updateJob(job._id, patch);
      return { ...job, ...patch };
    }
    let result;
    try {
      const billing = require("./computeBilling");
      const context = job.billingIdentity || null;
      if (!billing.billingEnabled()) {
        const patch = { status: "queued", errorCode: "COMPUTE_DISABLED", errorMessage: "算力账本尚未开通，暂不能使用在线模型", updatedAtMs: now() };
        await repo.updateJob(job._id, patch);
        return { ...job, ...patch };
      }
      if (!context) {
        const patch = { status: "failed", errorCode: "BILLING_IDENTITY_REQUIRED", errorMessage: "这张配图缺少可信的结算身份，已隔离，不会出图也不会扣别人的算力", prompt: "", updatedAtMs: now() };
        await repo.updateJob(job._id, patch);
        return { ...job, ...patch };
      }
      result = await billing.billAs({
        operationType: "storyImages",
        stableId: job.requestId || job._id,
        context,
      }, () => provider.generate({
        prompt: job.prompt, width: job.width, height: job.height, seed: job.seed,
        ...(referenceImages.length ? { referenceImages } : {}),
      }));
    } catch (error) {
      if (["COMPUTE_DISABLED", "PRICE_NOT_CONFIGURED", "COMPUTE_UNAVAILABLE"].includes(error?.code)) {
        const patch = { status: "queued", errorCode: error.code, errorMessage: error.message, updatedAtMs: now() };
        await repo.updateJob(job._id, patch);
        return { ...job, ...patch };
      }
      const outcome = core.classifyGenerateError(error);
      log.error("storyImages generate", outcome.errorCode, String(error && error.message));
      const patch = { status: outcome.status, errorCode: outcome.errorCode, prompt: "", updatedAtMs: now() };
      await repo.updateJob(job._id, patch);
      return { ...job, ...patch };
    }
    // The link is saved first, so a failed upload retries from it instead of paying for a new picture.
    const patch = {
      status: "generated",
      resultUrl: result.resultUrl,
      revisedPrompt: "",
      providerJobId: result.providerJobId || "",
      usageTokens: result.usageTokens || 0,
      prompt: "",
      generatedAtMs: now(),
      updatedAtMs: now(),
    };
    await repo.updateJob(job._id, patch);
    return { ...job, ...patch };
  }

  async function store(job) {
    const release = async () => {
      const patch = { status: "generated", updatedAtMs: now() };
      await repo.updateJob(job._id, patch);
      return { ...job, ...patch };
    };
    let image;
    try {
      image = await downloadImage(job.resultUrl);
    } catch (error) {
      if (error && error.expired) {
        const patch = { status: "expired", errorCode: String(error.message).slice(0, 40), updatedAtMs: now() };
        await repo.updateJob(job._id, patch);
        return { ...job, ...patch };
      }
      log.error("storyImages download", String(error && error.message));
      return release();
    }

    let markedImage;
    let aigcProduceId;
    try {
      markedImage = aigcMetadata.writeForSource(image.buffer, image.contentType, job._id);
      aigcProduceId = markedImage.produceId;
    } catch (error) {
      const outcome = classifyAigcMetadataError(error);
      log.error("storyImages AIGC metadata", outcome.errorCode);
      if (!outcome.terminal) return release();
      const patch = { status: "failed", errorCode: outcome.errorCode, updatedAtMs: now() };
      await repo.updateJob(job._id, patch);
      return { ...job, ...patch };
    }

    const imageId = `${job.familyId}_img_${job.requestId}`;
    const cloudPath = `story-images/${job.familyId}/${job.memoryId ? "memory-" + job.memoryId : job.storyId || job.memberId}/${job.requestId}.${core.extensionFor(markedImage.contentType)}`;
    let fileID;
    try {
      fileID = await storage.upload(cloudPath, markedImage.buffer);
    } catch (error) {
      log.error("storyImages upload", String(error && error.message));
      return release();
    }

    const nowMs = now();
    const imageDoc = {
      familyId: job.familyId,
      memberId: job.memberId,
      storyId: job.storyId || "",
      ...(job.memoryId ? {memoryId: job.memoryId, requestId: job.requestId, sourceTextHash: job.source.textHash} : {}),
      chapterId: job.chapterId,
      purpose: job.purpose,
      fileID,
      width: job.width,
      height: job.height,
      bytes: markedImage.buffer.length,
      contentType: markedImage.contentType,
      aigcProduceId,
      moderation: "unchecked",
      quality: qualityEnabled ? "pending" : "unchecked",
      qualityIssues: [],
      aiGenerated: true,
      sourceText: typeof job.selectedText === 'string' ? job.selectedText : '',
      sourceKind: job.selectedText ? 'selection' : job.memoryId ? 'memory' : 'chapter',
      jobId: job._id,
      ...(core.normalizeArtRecipe(job.scene?.art) ? { art: core.normalizeArtRecipe(job.scene.art) } : {}),
      createdAtMs: nowMs,
    };
    await repo.createImage(imageId, imageDoc);
    const patch = { status: "stored", imageId, aigcProduceId, storedAtMs: nowMs, updatedAtMs: nowMs };
    await repo.updateJob(job._id, patch);
    await requestModeration(imageId, imageDoc, job.requesterOpenId);
    // Cosmetic checks are optional; the existing sweep updates their pending result.
    return { ...job, ...patch };
  }

  async function advance(job, startedMs) {
    let current = job;
    if (current.status === "queued") {
      if (now() - startedMs > GENERATE_START_WINDOW_MS) return current;
      current = await generate(current);
    }
    if (current.status === "generated") {
      if (now() - startedMs > STORE_START_WINDOW_MS) return current;
      // Two polls can see the same finished picture; only the one that claims it stores the file.
      const claimed = await repo.claimJob(current._id, ["generated"], { status: "storing", updatedAtMs: now() });
      if (!claimed) return (await repo.getJob(current._id)) || current;
      current = await store({ ...current, status: "storing" });
    }
    return current;
  }

  async function loadOwnedJob(ctx, event) {
    const familyId = String((event && event.familyId) || "").trim();
    core.requireOwner(ctx.openid, familyId);
    const storyId=String((event && event.storyId) || '').trim(), memberId=String((event && event.memberId) || '').trim();
    const jobId = String((event && event.jobId) || "");
    const job = jobId.startsWith(`${familyId}_`) ? await repo.getJob(jobId) : undefined;
    if (!job || job.familyId !== familyId || job.status === REJECTED_BEFORE_CREATE) {
      throw new core.StoryImageError("JOB_NOT_FOUND", "没找到这次配图");
    }
    if (job.memoryId || event.memoryId) {
      if (job.memoryId !== event.memoryId || storyId || memberId) throw new core.StoryImageError('JOB_NOT_FOUND', '没找到这次配图');
      await repo.getMemorySource(familyId, memory.memoryId(event.memoryId));
    }
    if(job.storyId) {
      if(storyId!==job.storyId)throw new core.StoryImageError("JOB_NOT_FOUND", "没找到这次配图");
    } else if(storyId) {
      if(!repo.isJobLinkedToStory || !await repo.isJobLinkedToStory(familyId,storyId,jobId))throw new core.StoryImageError("JOB_NOT_FOUND", "没找到这次配图");
    } else if(memberId && memberId!==job.memberId)throw new core.StoryImageError("JOB_NOT_FOUND", "没找到这次配图");
    if(storyId && repo.isActiveStory && !await repo.isActiveStory(familyId,storyId))throw new core.StoryImageError("STORY_NOT_FOUND", "这本故事书已不可用，请返回书架");
    return job;
  }

  async function status(ctx, event) {
    const startedMs = now();
    const job = await advance(await loadOwnedJob(ctx, event), startedMs);
    if (job.status !== "stored" || !job.imageId) return { job: core.publicJob(job) };
    const image = await repo.getImage(job.imageId);
    if (!image || image.deletedAtMs !== undefined) return { job: core.publicJob(job) };
    if (job.memoryId && (image.memoryId !== job.memoryId || image.familyId !== job.familyId || image.moderation === 'risky')) return { job: core.publicJob(job) };
    const urls = await storage.tempUrls([image.fileID]);
    if (job.memoryId) await repo.getMemorySource(job.familyId, job.memoryId);
    return { job: core.publicJob(job), image: core.publicImage(image, urls[image.fileID]) };
  }

  async function recover(ctx, event) {
    const input = core.normalizeRecoveryInput(event);
    core.requireOwner(ctx.openid, input.familyId);
    if (input.memoryId) await repo.getMemorySource(input.familyId, input.memoryId);
    if (input.storyId && repo.isActiveStory && !await repo.isActiveStory(input.familyId, input.storyId)) {
      throw new core.StoryImageError("STORY_NOT_FOUND", "这本故事书已不可用，请返回书架");
    }
    const matches = async job => {
      if (!job?._id?.startsWith(input.familyId + "_") || job.familyId !== input.familyId ||
          (job.requesterOpenId && job.requesterOpenId !== ctx.openid) ||
          (job.billingIdentity?.OPENID && job.billingIdentity.OPENID !== ctx.openid) ||
          (ctx.appId && job.billingIdentity?.APPID && job.billingIdentity.APPID !== ctx.appId) ||
          String(job.memoryId || "") !== input.memoryId || job.chapterId !== input.chapterId || job.purpose !== input.purpose) return false;
      if (input.memoryId) return true;
      if (!input.storyId) return !job.storyId && job.memberId === input.memberId;
      return job.storyId === input.storyId || (!job.storyId && Boolean(await repo.isJobLinkedToStory?.(input.familyId, input.storyId, job._id)));
    };
    if (input.requestId) {
      const existing = await repo.getJob(input.familyId + "_" + input.requestId);
      if (existing && (!await matches(existing) ||
          (existing.status === REJECTED_BEFORE_CREATE && existing.billingIdentity?.APPID &&
            existing.billingIdentity.APPID !== trustedBillingIdentity(ctx)?.APPID))) {
        throw new core.StoryImageError("REQUEST_CONFLICT", "这次配图对应的章节已经变化，请核对原任务");
      }
      return existing ? submissionResult(existing) : { job: null };
    }
    // The gallery's recent list is for presentation. A frozen operation has no
    // date cutoff and its original job must remain discoverable.
    const jobs = await repo.listRecoverableJobs(input);
    jobs.sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0) || String(b._id).localeCompare(String(a._id)));
    for (const job of jobs) {
      if (["submitted", "unknown"].includes(job.status) && await matches(job)) return { job: core.publicJob(job) };
    }
    return { job: null };
  }

  async function list(ctx, event) {
    const familyId = String((event && event.familyId) || "").trim();
    core.requireOwner(ctx.openid, familyId);
    const storyId = String((event && event.storyId) || "").trim();
    const memoryId = event.memoryId === undefined ? '' : memory.memoryId(event.memoryId);
    if (memoryId && (storyId || event.memberId)) throw new core.StoryImageError('INVALID_MEMORY', '记忆配图来源无效');
    if (memoryId) await repo.getMemorySource(familyId, memoryId);
    const memberId = storyId || memoryId ? "" : core.normalizeMemberInput(event);
    const [images, jobs] = await Promise.all([
      memoryId ? repo.listMemoryImages(familyId, memoryId) : storyId ? repo.listStoryImages(familyId, core.normalizeStoryInput(event)) : repo.listImages(familyId, memberId),
      memoryId ? repo.listMemoryJobs(familyId, memoryId, now() - RECENT_JOB_WINDOW_MS) : storyId ? repo.listRecentStoryJobs(familyId, storyId, now() - RECENT_JOB_WINDOW_MS) : repo.listRecentJobs(familyId, memberId, now() - RECENT_JOB_WINDOW_MS),
    ]);
    const visible = images.filter(image => image.deletedAtMs === undefined && image.moderation !== "risky");
    const urls = await storage.tempUrls(visible.map(image => image.fileID));
    if (memoryId) await repo.getMemorySource(familyId, memoryId);
    return {
      images: visible
        .sort((a, b) => Number(b.createdAtMs) - Number(a.createdAtMs))
        .map(image => core.publicImage(image, urls[image.fileID])),
      pending: jobs
        .filter(job => job.status !== "stored" && job.status !== REJECTED_BEFORE_CREATE)
        .sort((a, b) => Number(b.createdAtMs) - Number(a.createdAtMs))
        .map(core.publicJob),
      finishedRequestIds: jobs.filter(job => ["stored", "failed", "blocked", "expired"].includes(job.status)).map(job => job.requestId),
      usage: { count: visible.length, bytes: visible.reduce((sum, image) => sum + Number(image.bytes || 0), 0) },
      limits: core.quotaLimits(),
    };
  }

  async function remove(ctx, event) {
    const familyId = String((event && event.familyId) || "").trim();
    core.requireOwner(ctx.openid, familyId);
    const imageId = String((event && event.imageId) || "");
    const image = imageId.startsWith(`${familyId}_`) ? await repo.getImage(imageId) : undefined;
    if (!image || image.familyId !== familyId || image.deletedAtMs !== undefined) {
      throw new core.StoryImageError("IMAGE_NOT_FOUND", "没找到这张图");
    }
    if (image.memoryId) throw new core.StoryImageError('IMAGE_IN_MEMORY', '请从记忆中移除配图，原图会保留');
    const requestedStoryId=String((event && event.storyId) || '').trim(), requestedMemberId=String((event && event.memberId) || '').trim();
    const linkedStoryIds=repo.listImageStoryIds ? await repo.listImageStoryIds(familyId,imageId) : [];
    if(image.storyId) {
      if(requestedStoryId!==image.storyId)throw new core.StoryImageError("IMAGE_NOT_FOUND", "没找到这张图");
    } else if(requestedStoryId) {
      if(!linkedStoryIds.includes(requestedStoryId))throw new core.StoryImageError("IMAGE_NOT_FOUND", "没找到这张图");
    } else if(requestedMemberId && requestedMemberId!==image.memberId)throw new core.StoryImageError("IMAGE_NOT_FOUND", "没找到这张图");
    const records = image.storyId
      ? await repo.listStoryDraftRecords(familyId, image.storyId)
      : await repo.listDraftRecords(familyId, image.memberId);
    const referencedByHistory = records.some(record => core.draftReferencesStoryImage(
      record && record.revision ? record.revision.draft : record && record.draft,
      imageId,
    ));
    if (referencedByHistory) {
      throw new core.StoryImageError("IMAGE_IN_MANUSCRIPT", "这张插图仍被正文或历史版本使用，不能删除");
    }
    const nowMs = now();
    if(repo.softDeleteImage) {
      const outcome=await repo.softDeleteImage(imageId,{familyId,storyIds:[...new Set([String(image.storyId || ''),...linkedStoryIds].filter(Boolean))],nowMs});
      if(outcome==='missing')throw new core.StoryImageError("IMAGE_NOT_FOUND", "没找到这张图");
      if(outcome==='referenced')throw new core.StoryImageError("IMAGE_IN_MANUSCRIPT", "这张插图仍被正文、封面或历史版本使用，不能删除");
    } else await repo.updateImage(imageId, { deletedAtMs: nowMs });
    try {
      await storage.remove([image.fileID]);
    } catch (error) {
      log.error("storyImages remove file", String(error && error.message));
      await repo.updateImage(imageId, { fileDeleteFailed: true });
    }
    if (image.jobId) await repo.updateJob(image.jobId, { imageDeletedAtMs: nowMs, updatedAtMs: nowMs });
    return { ok: true };
  }

  async function sweep() {
    const startedMs = now();
    const results = [];
    for (const job of await repo.listActiveJobs(SWEEP_BATCH)) {
      const action = core.sweepAction(job, now());
      if (action === "skip") continue;
      const elapsed = now() - startedMs;
      if (elapsed > SWEEP_BUDGET_MS || (action === "generate" && elapsed > GENERATE_START_WINDOW_MS)) {
        results.push({ jobId: job._id, action: "deferred" });
        continue;
      }
      try {
        if (action === "mark-failed") {
          await repo.claimJob(job._id, ["submitted"], { status: "unknown", errorCode: "SCENE_INTERRUPTED", updatedAtMs: now() });
        } else if (action === "mark-unknown") {
          await repo.claimJob(job._id, ["generating"], { status: "unknown", errorCode: "GENERATE_INTERRUPTED", prompt: "", updatedAtMs: now() });
        } else if (action === "release") {
          await repo.claimJob(job._id, ["storing"], { status: "generated", updatedAtMs: now() });
        } else {
          await advance(job, startedMs);
        }
      } catch (error) {
        log.error("storyImages sweep", job._id, String(error && error.message));
      }
      results.push({ jobId: job._id, action });
    }

    // Persisted pending checks survive page closure and function restarts.
    let qualityChecked = 0;
    if (qualityEnabled) {
      for (const image of await repo.listImagesPendingQuality(QUALITY_BATCH)) {
        if (now() - startedMs > QUALITY_START_WINDOW_MS) break;
        await runQualityCheck(image._id, image);
        qualityChecked++;
      }
    }
    const deferred = results.filter(item => item.action === "deferred").length;
    return { swept: results.length - deferred, deferred, qualityChecked, results };
  }

  /**
   * WeChat pushes wxa_media_check within 30 minutes, and one event type can only reach
   * one cloud function, so this is also where photo checks land. Results that do not
   * belong to a generated story image are forwarded to photoAccess, the sole writer of
   * the photos collection. User photos are never deleted here.
   */
  async function moderationResult(event) {
    const traceId = String((event && event.trace_id) || "");
    if (!traceId) return { ok: false };
    const image = await repo.findImageByTrace(traceId);
    const result = (event && event.result) || {};
    if (!image) {
      if (!forwardPhotoModeration) return { ok: false };
      await forwardPhotoModeration({ traceId, suggest: result.suggest, label: result.label });
      return { ok: true, target: "photos" };
    }
    const nowMs = now();
    if (result.suggest === "pass") {
      await repo.updateImage(image._id, { moderation: "pass", moderationLabel: result.label, moderatedAtMs: nowMs });
    } else if (result.suggest === "risky") {
      await repo.updateImage(image._id, { moderation: "risky", moderationLabel: result.label, moderatedAtMs: nowMs, deletedAtMs: nowMs });
      try {
        await storage.remove([image.fileID]);
      } catch (error) {
        log.error("storyImages remove risky file", String(error && error.message));
        await repo.updateImage(image._id, { fileDeleteFailed: true });
      }
    } else {
      await repo.updateImage(image._id, { moderation: "review", moderationLabel: result.label, moderatedAtMs: nowMs });
    }
    return { ok: true, target: "story_images" };
  }

  return { submit, status, recover, list, remove, sweep, moderationResult };
}

module.exports = { createStoryImageHandlers };
