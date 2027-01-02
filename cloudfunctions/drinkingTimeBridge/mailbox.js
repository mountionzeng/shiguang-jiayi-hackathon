const { subjectFor } = require("./core");
const actions = {
  mailboxWorkspace: "workspace",
  mailboxPreview: "preview",
  mailboxConfirm: "confirm",
  mailboxList: "list",
  mailboxRead: "read",
  mailboxReceiveBook: "receiveBook",
  mailboxSavedBook: "savedBook",
  mailboxShare: "share",
  mailboxRevoke: "revoke",
  mailboxUpdates: "updates",
  mailboxVideoReview: "videoReview",
  mailboxVideoClip: "videoClip",
  mailboxAvatar: "avatar",
  mailboxBookFilm: "bookFilm",
  mailboxSaveBookFilmEdits: "saveBookFilmEdits",
  mailboxStartBookFilmUpdate: "startBookFilmUpdate",
  mailboxStartBookFilmExport: "startBookFilmExport",
  mailboxBookFilmUpdateStatus: "bookFilmUpdateStatus",
  mailboxRetryBookFilmUpdate: "retryBookFilmUpdate",
  mailboxShareBookFilm: "shareBookFilm",
  mailboxShareFilm: "shareMailboxFilm",
  mailboxReadSharedFilm: "readSharedFilm",
};
const PATH = "/mailbox";
const savedBookPattern = /^story-received-([0-9a-f-]{36})-[0-9a-f]{44}$/;
function mailboxBody(event, context) {
  const action = actions[event.action];
  if (!action || !context.OPENID || !context.APPID)
    throw new Error("invalid_input");
  const subject = subjectFor(context.APPID, context.OPENID),
    body = { subject, action };
  if (action === "workspace") {
    const cmd = event.command;
    const op = cmd && typeof cmd === "object" && !Array.isArray(cmd) ? cmd.op : undefined;
    // sendContext 是唯一允许原生 story-... 引用的 op：它只做范围与动作核验，
    // 不读写任何正文，也不扩大权限；其余 op 仍只认服务端签发的 story-web-...。
    // createWebInvite 额外放行已关联的原生 story-...（服务端自己会判 unlinked/invalid）。
    const refOk = op === "shelf" ? true
      : op === "sendContext" ? /^story-[a-z0-9-]{1,100}$/.test((cmd || {}).ref || "")
        : op === "createWebInvite" ? /^(story-web-[1-9]\d{0,14}-[a-f0-9]{32}|story-[a-z0-9-]{1,100})$/.test((cmd || {}).ref || "")
          : /^story-web-[1-9]\d{0,14}-[a-f0-9]{32}$/.test((cmd || {}).ref || "");
    const WORKSPACE_OPS = ["shelf","read","chapter","write","subtitle","media","updates","unread","review","dismiss","adopt","place","prefs","sendContext","createWebInvite","revokeWebInvite","delete"];
    if (!cmd || typeof cmd !== "object" || Array.isArray(cmd) ||
        !WORKSPACE_OPS.includes(cmd.op) ||
        Object.keys(cmd).some(k => !(cmd.op==="prefs" ? ["op","ref","threadId","field","enabled"] :
          cmd.op==="sendContext" ? ["op","ref","view","chapterId","exportedAt"] :
          cmd.op==="createWebInvite" ? ["op","ref","mode","scopeKind","chapterIds","filmExportedAts","requireApproval","requestId"] :
          cmd.op==="revokeWebInvite" ? ["op","ref","inviteId"] :
          cmd.op==="delete" ? ["op","ref"] :
          ["op","ref","offset","scope","version","chapterId","text","cueId","textRevision","threadId","clipId","revision","entryId"]).includes(k)) ||
        Object.entries(cmd).some(([key,v]) =>
          (cmd.op === "createWebInvite" && ["chapterIds","filmExportedAts","requireApproval"].includes(key)) ? false
            : key==="enabled" ? typeof v!=="boolean" : typeof v !== "string" && !Number.isSafeInteger(v)) ||
        (cmd.op==="prefs" && (!["push","receive"].includes(cmd.field)||typeof cmd.enabled!=="boolean")) ||
        (cmd.op==="sendContext" && cmd.view !== undefined && !["contents","chapter","film"].includes(cmd.view)) ||
        (cmd.op==="sendContext" && cmd.chapterId !== undefined && !(Number.isSafeInteger(cmd.chapterId) && cmd.chapterId >= 0)) ||
        (cmd.op==="sendContext" && cmd.exportedAt !== undefined && !(Number.isSafeInteger(cmd.exportedAt) && cmd.exportedAt > 0)) ||
        !refOk ||
        !inviteCommandOk(cmd) ||
        Buffer.byteLength(JSON.stringify(cmd)) > 45000) throw new Error("invalid_input");
    body.command = cmd;
  }
  if (["preview", "confirm"].includes(action)) {
    if (!/^[A-F0-9]{28}$/.test(event.code || ""))
      throw new Error("invalid_input");
    body.code = event.code;
  }
  if (["read", "receiveBook", "share", "revoke", "updates", "videoReview", "videoClip", "avatar", "shareMailboxFilm"].includes(action)) {
    if (!/^[a-f0-9-]{36}$/.test(event.id || ""))
      throw new Error("invalid_input");
    body.id = event.id;
  }
  if (action === "share" && event.collaboration !== undefined) {
    if (typeof event.collaboration !== "boolean") throw new Error("invalid_input");
    body.collaboration = event.collaboration;
  }
  if (["shareBookFilm", "shareMailboxFilm"].includes(action) && event.withStoryboard !== undefined) {
    if (typeof event.withStoryboard !== "boolean") throw new Error("invalid_input");
    if (event.withStoryboard) body.withStoryboard = true;
  }
  if (["read", "receiveBook", "videoReview", "videoClip", "avatar", "shareMailboxFilm"].includes(action) && event.token !== undefined) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(event.token))
      throw new Error("invalid_input");
    body.token = event.token;
  }
  if (action === "videoClip") {
    if (!uuid(event.thread) || typeof event.clip !== "string" || !event.clip || event.clip.length > 200)
      throw new Error("invalid_input");
    body.thread = event.thread;
    body.clip = event.clip;
  }
  if (action === "bookFilm" || action === "shareBookFilm" || action === "savedBook") {
    if (!/^story-[a-z0-9-]{1,100}$/.test(event.storyId || "")) throw new Error("invalid_input");
    body.storyId = event.storyId;
    if (action === "savedBook") {
      if (!savedBookPattern.test(body.storyId)) throw new Error("invalid_input");
      if (event.view !== undefined) {
        if (event.view !== "source") throw new Error("invalid_input");
        body.view = event.view;
      }
    }
    if (event.exportedAt !== undefined || action === "shareBookFilm") {
      if (!Number.isSafeInteger(event.exportedAt) || event.exportedAt < 1) throw new Error("invalid_input");
      body.exportedAt = event.exportedAt;
    }
  }
  if (action === "saveBookFilmEdits" || action === "startBookFilmUpdate") {
    body.storyId = filmStoryId(event.storyId);
    body.filmCreatedAt = filmCreatedAt(event.filmCreatedAt);
    body.expectedStoryRevision = filmRevision(event.expectedStoryRevision);
    body.edits = filmEdits(event.edits);
  }
  if (action === "startBookFilmExport") {
    body.storyId = filmStoryId(event.storyId);
    body.expectedStoryRevision = filmRevision(event.expectedStoryRevision);
  }
  if (action === "bookFilmUpdateStatus" || action === "retryBookFilmUpdate") {
    body.storyId = filmStoryId(event.storyId);
    if (!uuid(event.jobId)) throw new Error("invalid_input");
    body.jobId = event.jobId;
  }
  if (action === "avatar") {
    if (typeof event.base64 !== "string" || event.base64.length > 44000 ||
        !/^[A-Za-z0-9+/]{16,}={0,2}$/.test(event.base64)) throw new Error("invalid_input");
    body.base64 = event.base64;
  }
  if (action === "readSharedFilm") {
    if (!filmProof(event.proof)) throw new Error("invalid_input");
    body.proof = event.proof;
  }
  return body;
}
const filmProof = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{12,220}\.[a-f0-9]{64}$/.test(value);
const uuid = (v) => typeof v === "string" && /^[a-f0-9-]{36}$/.test(v);
const filmStoryId = (value) => {
  if (typeof value !== "string" || !/^story-[a-z0-9-]{1,100}$/.test(value)) throw new Error("invalid_input");
  return value;
};
const filmCreatedAt = (value) => {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error("invalid_input");
  return value;
};
const filmRevision = (value) => {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("invalid_input");
  return value;
};
const filmEdits = (value) => {
  if (!Array.isArray(value) || value.length < 1 || value.length > 200) throw new Error("invalid_input");
  return value.map(edit => {
    if (!edit || typeof edit !== "object" ||
        !/^[A-Za-z0-9:_-]{1,96}$/.test(edit.shotId || "") ||
        !["scriptText", "videoPrompt", "promptDraft", "dialogue", "sound", "subtitle", "order", "durationMs"].includes(edit.field) ||
        (typeof edit.value !== "string" && !Number.isSafeInteger(edit.value)) ||
        (typeof edit.value === "string" && edit.value.length > 8000))
      throw new Error("invalid_input");
    return { shotId: edit.shotId, field: edit.field, value: edit.value };
  });
};
const revision = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const sourceVersion = (value) => value && revision(value.baseline) && revision(value.current);
const httpsUrl = (v) => {
  if (typeof v !== "string") return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password;
  } catch {
    return false;
  }
};
function validShotRanges(ranges) {
  if (ranges === undefined) return true; // Legacy exports can still play.
  if (!Array.isArray(ranges) || ranges.length > 2000) return false;
  let end = 0;
  return ranges.every(range => {
    if (!range || !Number.isSafeInteger(range.shotNo) || range.shotNo < 1 ||
        !Number.isFinite(range.startMs) || range.startMs < end ||
        !Number.isFinite(range.endMs) || range.endMs <= range.startMs ||
        (range.description !== undefined && (typeof range.description !== "string" || range.description.length > 180)) ||
        (range.shotId !== undefined && !/^[A-Za-z0-9:_-]{1,96}$/.test(range.shotId))) return false;
    end = range.endMs;
    return true;
  });
}
function validStoryboard(chapters) {
  if (chapters === undefined) return true;
  return Array.isArray(chapters) && chapters.length <= 2000 &&
    chapters.every(chapter => typeof chapter?.title === "string" && typeof chapter.text === "string");
}
async function approveStoryboard(chapters, context, moderate) {
  const text = chapters.flatMap(chapter => [chapter.title, chapter.text]).join("\n");
  const approve = async part => {
    if (part.trim() && (await moderate(part, context.OPENID, "分享视频分镜", context)) !== true)
      throw new Error("CONTENT_REJECTED");
  };
  if (Buffer.byteLength(text) <= 240000) return approve(text);

  // checkOutgoingText accepts 240,000 UTF-8 bytes. Each code point takes up to
  // four bytes. Within each request StoryBooks still splits text for WeChat.
  const codePoints = Array.from(text);
  const batchSize = 60000;
  for (let offset = 0; offset < codePoints.length; offset += batchSize)
    await approve(codePoints.slice(offset, offset + batchSize).join(""));
}
const publicChapters = (chapters) => chapters.map(({ title, text }) => ({ title, text }));
const publicShotRanges = (ranges) => ranges.map(({ shotNo, shotId, startMs, endMs, description }) => ({
  shotNo, ...(shotId !== undefined ? { shotId } : {}), startMs, endMs,
  ...(description !== undefined ? { description } : {}),
}));
function validFilmCapabilities(value) {
  return value === undefined || (value && typeof value === "object" &&
    typeof value.canPlay === "boolean" && typeof value.canEdit === "boolean" &&
    typeof value.canGenerate === "boolean" && typeof value.canShare === "boolean");
}
function validFilmVersions(value) {
  return value === undefined || (Array.isArray(value) && value.length <= 200 &&
    value.every(version => version && Number.isSafeInteger(version.createdAt) && version.createdAt > 0 &&
      Number.isFinite(version.durationSec) && version.durationSec >= 0 &&
      Number.isSafeInteger(version.shotCount) && version.shotCount >= 0 &&
      typeof version.editable === "boolean"));
}
const draftShotFields = ["title", "scriptText", "videoPrompt", "promptDraft", "dialogue", "sound"];
function validFilmDraft(value) {
  if (value === undefined || value === null) return true;
  return value && Number.isSafeInteger(value.storyId) && value.storyId > 0 &&
    Number.isSafeInteger(value.filmCreatedAt) && value.filmCreatedAt >= 0 &&
    Number.isSafeInteger(value.storyRevision) && value.storyRevision >= 0 &&
    Array.isArray(value.shots) && value.shots.length <= 2000 &&
    value.shots.every(shot => shot && /^[A-Za-z0-9:_-]{1,96}$/.test(shot.shotId || "") &&
      Number.isSafeInteger(shot.shotNo) && shot.shotNo > 0 &&
      draftShotFields.every(field => shot[field] === undefined ||
        (typeof shot[field] === "string" && shot[field].length <= 8000)) &&
      (shot.subtitle === undefined || (typeof shot.subtitle === "string" && shot.subtitle.length <= 8000)) &&
      (shot.startMs === undefined || (Number.isFinite(shot.startMs) && shot.startMs >= 0)) &&
      (shot.endMs === undefined || (Number.isFinite(shot.endMs) && shot.endMs >= 0)));
}
function validFilmPlan(value) {
  const shotIds = ids => Array.isArray(ids) && ids.length <= 2000 && ids.every(id => typeof id === "string");
  return value && ["empty", "ready", "clarify"].includes(value.status) &&
    Array.isArray(value.actions) && value.actions.length <= 16 &&
    value.actions.every(action => action && typeof action.kind === "string" && shotIds(action.shotIds)) &&
    shotIds(value.changedShotIds) && shotIds(value.reusedShotIds) &&
    Array.isArray(value.generatedMedia) && value.generatedMedia.every(item => ["image", "video"].includes(item)) &&
    typeof value.renderRequired === "boolean" && typeof value.requiresQuote === "boolean" &&
    (value.clarification === undefined || typeof value.clarification === "string");
}
function validFilmUpdateJob(value) {
  if (value === null) return true;
  return value && uuid(value.id) && Number.isSafeInteger(value.storyId) && value.storyId > 0 &&
    Number.isSafeInteger(value.baseFilmCreatedAt) && value.baseFilmCreatedAt >= 0 &&
    Number.isSafeInteger(value.storyRevision) && value.storyRevision >= 0 &&
    /^[a-f0-9]{64}$/.test(value.fingerprint || "") &&
    ["awaiting_confirmation", "queued", "running", "succeeded", "failed", "interrupted"].includes(value.status) &&
    (value.stage === undefined || ["queued", "preparing", "picture", "media", "file"].includes(value.stage)) &&
    (value.filmCreatedAt === undefined || (Number.isSafeInteger(value.filmCreatedAt) && value.filmCreatedAt > 0)) &&
    (value.error === undefined || typeof value.error === "string") &&
    Number.isSafeInteger(value.attempt) && value.attempt > 0 &&
    Number.isSafeInteger(value.createdAt) && Number.isSafeInteger(value.updatedAt) &&
    validFilmPlan(value.plan);
}
function validFilmUpdateStart(value) {
  return value && ["saved", "queued", "quote_required", "empty", "clarify", "conflict", "not_found"].includes(value.status) &&
    (value.storyRevision === undefined || (Number.isSafeInteger(value.storyRevision) && value.storyRevision >= 0)) &&
    (value.error === undefined || typeof value.error === "string") &&
    (value.plan === undefined || validFilmPlan(value.plan)) &&
    (value.job === undefined || validFilmUpdateJob(value.job));
}
function shape(action) {
  return (contentType, data) => {
    if (
      !/^application\/json\b/i.test(contentType || "") ||
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      data.error
    )
      return "bridge_unavailable";
    const doc = data.document;
    const valid = {
      preview: () =>
        uuid(data.id) &&
        typeof data.title === "string" &&
        data.inventory &&
        typeof data.inventory === "object",
      confirm: () => uuid(data.id) && typeof data.repeated === "boolean",
      receiveBook: () => /^story-received-[0-9a-f-]{36}-[0-9a-f]{44}$/.test(data.storyId) &&
        typeof data.title === "string" && Array.isArray(data.chapters) &&
        data.chapters.every(c => typeof c?.title === "string" && typeof c.text === "string") &&
        Array.isArray(data.shotRanges) && validShotRanges(data.shotRanges),
      savedBook: () => doc?.mine === false && shape("read")(contentType, data) === null &&
        (doc.sourceVersion === undefined || doc.shared && sourceVersion(doc.sourceVersion)),
      list: () =>
        Array.isArray(data.stories) &&
        data.stories.length <= 200 &&
        data.stories.every((s) => uuid(s.id) && typeof s.title === "string"),
      read: () =>
        doc &&
        uuid(doc.id) &&
        typeof doc.title === "string" &&
        typeof doc.mine === "boolean" &&
        typeof doc.shared === "boolean" &&
        (doc.coverUrl === undefined || (typeof doc.coverUrl === "string" && doc.coverUrl.length <= 2048 && httpsUrl(doc.coverUrl))) &&
        (doc.canSave === undefined || doc.canSave === true) &&
        (doc.desktopEditUrl === undefined ||
          (!doc.mine && httpsUrl(doc.desktopEditUrl) &&
            /^\/collaborate\/[0-9a-f-]{36}\/[a-f0-9]{64}$/.test(new URL(doc.desktopEditUrl).pathname) &&
            !new URL(doc.desktopEditUrl).search && !new URL(doc.desktopEditUrl).hash)) &&
        Array.isArray(doc.chapters) &&
        doc.chapters.every(
          (c) => typeof c?.title === "string" && typeof c.text === "string",
        ) &&
        Array.isArray(doc.images) &&
        doc.images.every(httpsUrl) &&
        Array.isArray(doc.media) &&
        doc.media.every(
          (m) =>
            ["video", "audio"].includes(m?.kind) &&
            typeof m.label === "string" &&
            (m.finished === undefined || (m.finished === true && m.kind === "video")) &&
            validShotRanges(m.shotRanges) && httpsUrl(m.url),
        ) &&
        (!doc.mine || /^[a-f0-9]{64}$/.test(data.fingerprint || "")),
      avatar: () => data.saved === true,
      shareBookFilm: () => filmProof(data.proof),
      shareMailboxFilm: () => filmProof(data.proof),
      readSharedFilm: () => httpsUrl(data.film?.url) && validShotRanges(data.film?.shotRanges) &&
        validStoryboard(data.film?.storyboard) && (data.saveSource === undefined || uuid(data.saveSource)),
      bookFilm: () => (data.film === null ||
        (httpsUrl(data.film?.url) && validShotRanges(data.film?.shotRanges) &&
          validStoryboard(data.film?.storyboard))) &&
        validFilmVersions(data.versions) && validFilmDraft(data.draft) &&
        validFilmCapabilities(data.capabilities) && validPeerFilms(data.peerFilms),
      startBookFilmUpdate: () => validFilmUpdateStart(data),
      startBookFilmExport: () => validFilmUpdateStart(data),
      bookFilmUpdateStatus: () => data.job === null || validFilmUpdateJob(data.job),
      retryBookFilmUpdate: () => data.job === null || validFilmUpdateJob(data.job),
      saveBookFilmEdits: () => ["ok", "empty", "clarify", "conflict", "not_found"].includes(data.status) &&
        (data.storyRevision === undefined || (Number.isSafeInteger(data.storyRevision) && data.storyRevision >= 0)) &&
        (data.error === undefined || typeof data.error === "string") &&
        (data.plan === undefined || validFilmPlan(data.plan)),
      share: () =>
        typeof data.token === "string" &&
        /^[A-Za-z0-9_-]{43}$/.test(data.token),
      revoke: () => data.token === null,
      updates: () => Array.isArray(data.updates) && data.updates.length <= 200 &&
        data.updates.every(update => typeof update?.authorName === "string" &&
          typeof update.savedAt === "string" && typeof update.joined === "boolean" &&
          optionalText(update.summary) && contentTypes(update.contentTypes) &&
          Array.isArray(update.changes) && update.changes.every(change => typeof change?.kind === "string")),
      videoReview: () => typeof data.joined === "boolean" && Array.isArray(data.tracks) &&
        data.tracks.every(track => uuid(track?.id) && typeof track.authorName === "string" &&
          Array.isArray(track.clips) && track.clips.every(clip =>
            typeof clip?.id === "string" && clip.id.length > 0 && clip.id.length <= 200 &&
            ["added", "updated", "removed"].includes(clip.change) &&
            optionalText(clip.summary) && optionalFlag(clip.canPreview) && optionalFlag(clip.canAdopt) &&
            optionalText(clip.adoptUnavailableReason) &&
            Number.isFinite(clip.startMs) && clip.startMs >= 0 &&
            Number.isFinite(clip.endMs) && clip.endMs > clip.startMs)),
      videoClip: () => data.url === null || (httpsUrl(data.url) &&
        /^\/api\/collaboration-clips\/native\/[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(new URL(data.url).pathname)),
    }[action];
    return valid && valid() ? null : "bridge_unavailable";
  };
}

// 增强字段可缺省（旧服务端没有），但一旦出现就必须是约定类型：摘要只能是文字，
// 可执行性只能是布尔，内容类型只能是已知几种。形状不对整条拒绝，不透给界面。
const optionalText = value => value === undefined || (typeof value === "string" && value.length <= 200);
const optionalFlag = value => value === undefined || typeof value === "boolean";
const CONTENT_TYPES = ["text", "video", "subtitle", "audio", "image"];
const contentTypes = value => value === undefined ||
  (Array.isArray(value) && value.length <= CONTENT_TYPES.length && value.every(item => CONTENT_TYPES.includes(item)));
const validPeerFilms = value => value === undefined ||
  (Array.isArray(value) && value.length <= 50 && value.every(item =>
    item && typeof item === "object" && !Array.isArray(item) &&
    uuid(item.threadId) &&
    typeof item.clipId === "string" && item.clipId.length > 0 && item.clipId.length <= 200 &&
    revision(item.revision) &&
    typeof item.authorName === "string" && item.authorName.length <= 80 &&
    typeof item.durationSec === "number" && Number.isFinite(item.durationSec) && item.durationSec > 0 &&
    Number.isSafeInteger(item.createdAt) && item.createdAt > 0 &&
    (item.note === undefined || (typeof item.note === "string" && item.note.length <= 300)) &&
    httpsUrl(item.url)));
// review.timeline：好友镜头对照。B 端 describe() 每个镜头给
// {number,start,duration,included,change}，removed 是此前镜头里被删掉的序号（1 起）。
// 形状不对就整条拒绝，不让界面把「改了什么」显示成错的。
const reviewShots = value => Array.isArray(value) && value.length <= 300 &&
  value.every(shot => shot && typeof shot === "object" && !Array.isArray(shot) &&
    Number.isFinite(shot.number) && Number.isFinite(shot.start) && Number.isFinite(shot.duration) &&
    optionalFlag(shot.included) && optionalFlag(shot.change));
const reviewTimeline = value => value && typeof value === "object" &&
  reviewShots(value.mine) && reviewShots(value.friend) &&
  Array.isArray(value.removed) && value.removed.length <= 300 &&
  value.removed.every(number => Number.isSafeInteger(number) && number >= 1);

// 网页邀请链接的四种范围：这四个值必须和服务端 validateScopeRequest 完全一致，
// 拼错一个就会在服务端被判成非法组合，而不是悄悄放行。
const SCOPE_KINDS = ["full", "chapters", "films", "chapters_and_films"];
const INVITE_MODES = ["edit", "view"];

// 章节 id / 成片导出时刻的列表：只收正整数，长度有上限。
const positiveIntList = value => Array.isArray(value) && value.length <= 200 &&
  value.every(item => Number.isSafeInteger(item) && item >= 0);

/**
 * 网页协作链接必须落在本站域名下。
 *
 * origin 来自云函数已经配置好的 DRINKING_TIME_BRIDGE_BASE_URL；只有拿不到时才退回
 * 站点默认域名（测试站会配成 test.drinkingtime.top，所以两种都要认）。
 * 这一步是防止把别的域名的链接显示成「可以复制的邀请链接」。
 */
function collaborateUrl(value, origin) {
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname;
  const allowed = new Set(["www.drinkingtime.top", "drinkingtime.top"]);
  if (origin) {
    try { allowed.add(new URL(origin).hostname); } catch { /* 配错时只认默认域名 */ }
  }
  if (!allowed.has(host)) return false;
  return /^\/collaborate\/[a-f0-9-]{36}\/[a-f0-9]{64}$/.test(url.pathname);
}

/**
 * createWebInvite / revokeWebInvite 的专有校验。
 *
 * 这两条不是普通读写：createWebInvite 会签发一条持链生效的网页协作链接，
 * 所以 mode 与 scopeKind 必须由调用方显式给出 —— 缺一个就拒绝，绝不能替它默认成
 * edit 或「全开放」。范围组合也在这里按服务端同一套规则先挡一道，
 * 免得把明显非法（例如 full 还带章节列表）的请求送出去。
 *
 * requireApproval 只接受 false：网页链接是 bearer 链接，不支持公开审批。
 * 传 true 时由服务端返回 approval_required_unsupported，这里不替它降级成 false。
 */
function inviteCommandOk(cmd) {
  if (cmd.op === "revokeWebInvite")
    return /^[a-f0-9-]{36}$/.test(cmd.inviteId || "");
  if (cmd.op !== "createWebInvite") return true;
  if (!INVITE_MODES.includes(cmd.mode)) return false;
  if (!SCOPE_KINDS.includes(cmd.scopeKind)) return false;
  if (cmd.requireApproval !== undefined && typeof cmd.requireApproval !== "boolean") return false;
  if (cmd.requestId !== undefined && !/^[a-f0-9-]{36}$/.test(cmd.requestId)) return false;
  const chapters = cmd.chapterIds, films = cmd.filmExportedAts;
  if (chapters !== undefined && !positiveIntList(chapters)) return false;
  if (films !== undefined && !positiveIntList(films)) return false;
  const hasChapters = Array.isArray(chapters) && chapters.length > 0;
  const hasFilms = Array.isArray(films) && films.length > 0;
  // B 端 selectionForScope：平台发布草稿 id 0 与正文章节是同一位置的两种形态，
  // 混传一律判 invalid_chapter_scope（当前故事已有正文章节，请按实际章节选择开放范围）。
  if (hasChapters && chapters.includes(0) && chapters.length > 1) return false;
  switch (cmd.scopeKind) {
    case "full": return chapters === undefined && films === undefined;
    case "chapters": return hasChapters && films === undefined;
    case "films": return hasFilms && chapters === undefined;
    default: return hasChapters && hasFilms;
  }
}

function mailboxDisplayDocument(doc) {
  return {
    id: doc.id,
    title: doc.title,
    mine: doc.mine,
    shared: doc.shared,
    ...(doc.coverUrl ? { coverUrl: doc.coverUrl } : {}),
    ...(doc.canSave === true ? { canSave: true } : {}),
    ...(doc.mine && doc.collaborationShared === true ? { collaborationShared: true } : {}),
    ...(doc.mine && doc.filmShared === true ? { filmShared: true } : {}),
    ...(!doc.mine && doc.desktopEditUrl ? { desktopEditUrl: doc.desktopEditUrl } : {}),
    chapters: publicChapters(doc.chapters),
    images: doc.images,
    media: doc.media.map(({ kind, label, url, finished, exportedAt, shotRanges }) => ({
      kind, label, url,
      ...(finished === true ? { finished: true } : {}),
      ...(Number.isSafeInteger(exportedAt) && exportedAt > 0 ? { exportedAt } : {}),
      ...(shotRanges ? { shotRanges: publicShotRanges(shotRanges) } : {}),
    })),
  };
}

async function runMailbox(event, context, { post, moderate, origin }) {
  const body = mailboxBody(event, context);
  if (body.action === "workspace") {
    const cmd = body.command;
    if (["write","subtitle"].includes(cmd.op)) {
      if (typeof cmd.text !== "string" || cmd.text.length > (cmd.op === "write" ? 12000 : 2000))
        throw new Error("invalid_input");
      if (cmd.text.trim() && (await moderate(cmd.text,context.OPENID,"保存故事",context)) !== true)
        return {status:"rejected"};
    }
    // sendContext 的回执会被发送卡片直接用来决定显示哪些动作，必须核对形状：
    // 只看 linked/sourceKind 与 actions 的 available 布尔，范围只透传 key 与 id，
    // 不信任任何返回到客户端的可写字段。
    if (cmd.op === "sendContext") {
      return post(PATH, body, (type, result) => {
        if (!/^application\/json/i.test(type || "") || !result || typeof result !== "object" ||
            typeof result.linked !== "boolean" || typeof result.sourceKind !== "string" ||
            !["ok","unlinked","invalid","disabled"].includes(result.status)) return "invalid_workspace";
        if (result.actions !== undefined) {
          const actions = result.actions;
          if (!actions || typeof actions !== "object" || Array.isArray(actions)) return "invalid_workspace";
          for (const key of ["inviteCollaborate", "webInviteLink", "shareFilm", "showcaseCard"]) {
            const entry = actions[key];
            if (entry === undefined) continue;
            if (!entry || typeof entry !== "object" || typeof entry.available !== "boolean" ||
                (entry.reason !== undefined && typeof entry.reason !== "string")) return "invalid_workspace";
          }
        }
        return "";
      });
    }
    // 「修改与采用」页的两个 op 各有一份必须核对的回执：
    //   updates 一次给全 preferences（谁能改什么）、letters（对方改了什么）、tracks（可预览/可采用的片段）；
    //   review  给这一封回信的逐章对比。
    // 增强字段（summary / contentTypes / canPreview / canAdopt / adoptUnavailableReason）可以缺省，
    // 兼容还没有这些字段的旧服务端；但一旦出现就必须是约定类型，形状不对整条拒绝，不透给界面。
    const workspaceShape = {
      // 三个集合都必须存在：少一个界面就会把「对方改了」当成「没人改」，
      // 静默地把更新藏掉比直接报错更危险。
      updates: (result) =>
        Array.isArray(result?.preferences) && result.preferences.length <= 200 &&
        result.preferences.every(person => person && typeof person === "object" && !Array.isArray(person) &&
          optionalText(person.authorName) && optionalText(person.scopeKind) &&
          optionalFlag(person.hasVideoAccess) && optionalFlag(person.hasRawMaterialAccess)) &&
        Array.isArray(result.letters) && result.letters.length <= 200 &&
        result.letters.every(letter => letter && typeof letter === "object" && !Array.isArray(letter) &&
          optionalText(letter.summary) && contentTypes(letter.contentTypes) &&
          (letter.changes === undefined || (Array.isArray(letter.changes) &&
            letter.changes.every(change => change && typeof change === "object" && typeof change.kind === "string")))) &&
        Array.isArray(result.tracks) && result.tracks.length <= 200 &&
        result.tracks.every(track => track && typeof track === "object" && typeof track.id === "string" &&
          Array.isArray(track.clips) && track.clips.every(clip => clip && typeof clip === "object" &&
            optionalText(clip.summary) && optionalFlag(clip.canPreview) && optionalFlag(clip.canAdopt) &&
            optionalText(clip.adoptUnavailableReason))),
      review: (result) =>
        Array.isArray(result?.chapters) && result.chapters.length <= 200 &&
        result.chapters.every(chapter => chapter && typeof chapter === "object" && !Array.isArray(chapter) &&
          Number.isSafeInteger(chapter.id) &&
          (chapter.before === undefined || typeof chapter.before === "string") &&
          (chapter.after === undefined || typeof chapter.after === "string")) &&
        // timeline 缺省兼容旧服务端；一旦出现就必须是约定形状。
        (result.timeline === undefined || reviewTimeline(result.timeline)),
      // 网页邀请链接的回执要照原样核对：url 必须是本站的 /collaborate/ 链接、
      // 接口自报的 mode/scopeKind 要落回已知取值。这两项会直接显示给用户去复制，
      // 形状不对宁可不显示，也不要给出一个复制了却打不开的链接。
      createWebInvite: (result) => {
        if (result.status !== "ok") return true; // invalid/disabled/unlinked 由上层按 status 处理
        return typeof result.id === "string" && /^[a-f0-9-]{36}$/.test(result.id) &&
          typeof result.url === "string" && collaborateUrl(result.url, origin) &&
          optionalText(result.title) && optionalFlag(result.hasVideoAccess) &&
          optionalFlag(result.hasRawMaterialAccess) &&
          (result.mode === undefined || INVITE_MODES.includes(result.mode)) &&
          (result.scopeKind === undefined || SCOPE_KINDS.includes(result.scopeKind)) &&
          (result.grantedChapterIds == null || positiveIntList(result.grantedChapterIds)) &&
          (result.grantedFilmExportedAts == null || positiveIntList(result.grantedFilmExportedAts));
      },
      revokeWebInvite: (result) =>
        result.status !== "ok" || (typeof result.id === "string" && /^[a-f0-9-]{36}$/.test(result.id)),
    }[cmd.op];
    return post(PATH, body, (type, result) => {
      if (!/^application\/json/i.test(type || "") ||
          !["ok","conflict","unlinked","invalid","disabled","layout"].includes(result?.status))
        return "invalid_workspace";
      // 增强字段的形状只对真正带这些字段的 op 生效；其余 op 保持原判据。
      return workspaceShape && workspaceShape(result) !== true ? "invalid_workspace" : "";
    });
  }
  if (body.action === "share") {
    const result = await post(
      PATH,
      { subject: body.subject, action: "read", id: body.id },
      shape("read"),
    );
    const doc = result.document;
    if (
      !doc?.mine ||
      !Array.isArray(doc.chapters) ||
      !/^[a-f0-9]{64}$/.test(result.fingerprint || "")
    )
      throw new Error("mailbox_unavailable");
    const text = [
      doc.title,
      ...doc.chapters.flatMap((c) => [c.title, c.text]),
    ].join("\n");
    if (
      (await moderate(text, context.OPENID, "分享网页故事", context)) !== true
    )
      throw new Error("CONTENT_REJECTED");
    body.fingerprint = result.fingerprint;
  }
  const result = await post(PATH, body, shape(body.action));
  if (body.withStoryboard) {
    const { film } = await post(PATH, { subject: body.subject, action: "readSharedFilm", proof: result.proof }, shape("readSharedFilm"));
    if (film.storyboard?.length) await approveStoryboard(film.storyboard, context, moderate);
    return { proof: result.proof };
  }
  if (body.action === "bookFilm") {
    const { film, versions, draft, capabilities, peerFilms } = result;
    const sanitizedPeers = Array.isArray(peerFilms)
      ? peerFilms.map(item => ({
          threadId: item.threadId,
          clipId: item.clipId,
          revision: item.revision,
          authorName: item.authorName,
          durationSec: item.durationSec,
          createdAt: item.createdAt,
          ...(item.note ? { note: item.note } : {}),
          url: item.url,
        }))
      : undefined;
    return {
      film: film
        ? { url: film.url,
            ...(Number.isSafeInteger(film.exportedAt) && film.exportedAt > 0 ? { exportedAt: film.exportedAt } : {}),
            ...(film.shotRanges ? { shotRanges: publicShotRanges(film.shotRanges) } : {}),
            ...(film.storyboard?.length ? { storyboard: publicChapters(film.storyboard) } : {}) }
        : null,
      ...(versions ? { versions } : {}),
      ...(draft ? { draft } : {}),
      ...(capabilities ? { capabilities } : {}),
      ...(sanitizedPeers?.length ? { peerFilms: sanitizedPeers } : {}),
    };
  }
  if (body.action === "readSharedFilm") {
    const { url, exportedAt, shotRanges, storyboard } = result.film;
    return {
      film: {
        url,
        ...(Number.isSafeInteger(exportedAt) && exportedAt > 0 ? { exportedAt } : {}),
        ...(shotRanges ? { shotRanges: publicShotRanges(shotRanges) } : {}),
        ...(storyboard?.length ? { storyboard: publicChapters(storyboard) } : {}),
      },
      ...(result.saveSource ? { saveSource: result.saveSource } : {}),
    };
  }
  if (body.action === "read" && result.document.id !== body.id) throw new Error("mailbox_unavailable");
  if (body.action === "savedBook") {
    const doc = result.document;
    if (doc.id !== savedBookPattern.exec(body.storyId)[1] || (body.view === "source" && !doc.sourceVersion))
      throw new Error("mailbox_unavailable");
    const document = mailboxDisplayDocument(doc);
    if (doc.sourceVersion) document.sourceVersion = {
      baseline: doc.sourceVersion.baseline, current: doc.sourceVersion.current,
    };
    return { document };
  }
  if (body.action === "read") return { document: mailboxDisplayDocument(result.document) };
  return result;
}
module.exports = { actions, mailboxBody, runMailbox, shape };
