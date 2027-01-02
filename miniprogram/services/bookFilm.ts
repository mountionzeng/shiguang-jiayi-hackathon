export type FilmShot = {
  shotNo: number;
  startMs: number;
  endMs: number;
  description?: string;
  /** Stable story shot identity frozen with this export. */
  shotId?: string;
};
export type FilmCapabilities = { canPlay: boolean; canEdit: boolean; canGenerate: boolean; canShare: boolean };
export type FilmVersion = { createdAt: number; durationSec: number; shotCount: number; editable: boolean };
export type FilmDraftShot = {
  shotId: string;
  shotNo: number;
  title: string;
  scriptText: string;
  videoPrompt: string;
  promptDraft: string;
  dialogue: string;
  sound: string;
  subtitle?: string;
  startMs?: number;
  endMs?: number;
};
export type FilmDraft = { storyId: number; filmCreatedAt: number; storyRevision: number; shots: FilmDraftShot[] };
export type BookFilm = {
  url: string;
  exportedAt?: number;
  shotRanges?: FilmShot[];
  storyboard?: Array<{ title: string; text: string }>;
};
export type PeerFilm = {
  threadId: string;
  clipId: string;
  revision: string;
  authorName: string;
  durationSec: number;
  durationLabel: string;
  createdAt: number;
  note?: string;
  url: string;
};
export type BookFilmState = {
  film: BookFilm | null;
  versions: FilmVersion[];
  draft: FilmDraft | null;
  capabilities: FilmCapabilities;
  peerFilms?: PeerFilm[];
};
export type FilmEdit = { shotId: string; field: string; value: string | number };
export type FilmUpdatePlan = {
  status: "empty" | "ready" | "clarify";
  actions: Array<{ kind: string; shotIds: string[] }>;
  changedShotIds: string[];
  reusedShotIds: string[];
  generatedMedia: string[];
  renderRequired: boolean;
  requiresQuote: boolean;
  clarification?: string;
};
export type FilmEditResult = {
  status: "ok" | "empty" | "clarify" | "conflict" | "not_found";
  storyRevision?: number;
  plan?: FilmUpdatePlan;
  error?: string;
};
export type FilmUpdateJobStatus = "awaiting_confirmation" | "queued" | "running" | "succeeded" | "failed" | "interrupted";
export type FilmUpdateJob = {
  id: string;
  storyId: number;
  baseFilmCreatedAt: number;
  storyRevision: number;
  plan: FilmUpdatePlan;
  status: FilmUpdateJobStatus;
  stage?: string;
  filmCreatedAt?: number;
  error?: string;
  attempt: number;
  createdAt: number;
  updatedAt: number;
};
export type FilmUpdateStartResult = {
  status: "saved" | "queued" | "quote_required" | "empty" | "clarify" | "conflict" | "not_found";
  storyRevision?: number;
  plan?: FilmUpdatePlan;
  job?: FilmUpdateJob;
  error?: string;
};
export type BookSourceVersion = { baseline: string; current: string };
export type MailboxBook = {
  id: string;
  title: string;
  mine?: boolean;
  shared: boolean;
  coverUrl?: string;
  canSave?: boolean;
  chapters: Array<{ title: string; text: string }>;
  images?: string[];
  media: Array<BookFilm & { kind: string; finished?: boolean }>;
  sourceVersion?: BookSourceVersion;
};

export const FILM_EDIT_FIELDS = [
  { key: "scriptText", label: "说明", hint: "这一镜讲什么" },
  { key: "dialogue", label: "台词", hint: "这一镜的台词或旁白" },
  { key: "videoPrompt", label: "运镜", hint: "镜头怎么运动" },
  { key: "promptDraft", label: "画面", hint: "画面描述与主图" },
  { key: "sound", label: "声音", hint: "音效、配乐或静音" },
] as const;

export type FilmEditFieldKey = (typeof FILM_EDIT_FIELDS)[number]["key"];

/** Compact local timestamp for a version switcher; WeChat has no reliable Intl data. */
export function filmVersionLabel(createdAt: number): string {
  const date = new Date(createdAt);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** One sentence the film page can show after a checked save. */
export function filmUpdateNotice(result: FilmEditResult): string {
  if (result.status === "conflict") return result.error || "分镜已在别处更新，请重新读取后再改。";
  if (result.status === "clarify") return result.plan?.clarification || "这次修改还需要确认。";
  if (result.status === "not_found") return "这本书暂时无法读取。";
  if (result.status === "empty") return "没有需要保存的改动。";
  const plan = result.plan;
  if (!plan?.renderRequired) return "已保存；这版成片不需要重新生成。";
  const count = plan.changedShotIds.length;
  return plan.requiresQuote
    ? `已保存；${count} 个镜头需要重新生成，确认费用后才会开始。`
    : `已保存；${count} 个镜头需要重新生成。`;
}

export const bookStoryId = (value?: string): value is string => typeof value === "string" && /^story-[a-z0-9-]{1,100}$/.test(value);
export const mailboxReceiptId = (value?: string): value is string => typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
export const mailboxShareToken = (value?: string): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const receivedBookPattern = /^story-received-([0-9a-f-]{36})-[0-9a-f]{44}$/;
export const receivedBookId = (id: string) => receivedBookPattern.test(id);
export const ownedBookVideoPath = (storyId: string) => "/pages/book/book?storyId=" + encodeURIComponent(storyId) + "&view=film";
export const mailboxBookPath = (id: string, token = "") =>
  "/pages/book/book?mailboxId=" + encodeURIComponent(id) + (token ? "&mailboxToken=" + encodeURIComponent(token) : "");

// Only an explicit cover from the authorized receipt can decorate the book.
export const sharedBookCoverUrl = (value: unknown): string =>
  typeof value === "string" && value.length <= 2048 && /^https:\/\/[a-z0-9.-]+(?::\d+)?\/[^\s\\]*$/i.test(value) ? value : "";

const READ_ONLY: FilmCapabilities = { canPlay: false, canEdit: false, canGenerate: false, canShare: false };
const shotIdPattern = /^[A-Za-z0-9:_-]{1,96}$/;
const safeText = (value: unknown, limit = 8000) => typeof value === "string" ? value.slice(0, limit) : "";
const safeInt = (value: unknown, minimum = 0) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= minimum ? value : undefined;

export function readFilmCapabilities(value: unknown): FilmCapabilities {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    canPlay: raw.canPlay === true,
    canEdit: raw.canEdit === true,
    canGenerate: raw.canGenerate === true,
    canShare: raw.canShare === true,
  };
}

function readFilmShotRanges(value: unknown): FilmShot[] {
  if (!Array.isArray(value) || value.length > 2000) return [];
  const ranges: FilmShot[] = [];
  let previousEnd = 0;
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return [];
    const range = raw as Record<string, unknown>;
    const shotNo = safeInt(range.shotNo, 1);
    if (shotNo === undefined || typeof range.startMs !== "number" || typeof range.endMs !== "number" ||
        !Number.isFinite(range.startMs) || !Number.isFinite(range.endMs) ||
        range.startMs < previousEnd || range.endMs <= range.startMs) return [];
    const shotId = typeof range.shotId === "string" && shotIdPattern.test(range.shotId) ? range.shotId : undefined;
    const description = safeText(range.description, 180).trim();
    ranges.push({ shotNo, startMs: range.startMs, endMs: range.endMs,
      ...(description ? { description } : {}), ...(shotId ? { shotId } : {}) });
    previousEnd = range.endMs;
  }
  return ranges;
}

function readFilmStoryboard(value: unknown): BookFilm["storyboard"] {
  if (!Array.isArray(value)) return undefined;
  const pages = value.slice(0, 2000).flatMap(page => {
    if (!page || typeof page !== "object") return [];
    const raw = page as Record<string, unknown>;
    const title = safeText(raw.title, 200), text = safeText(raw.text);
    return text.trim() ? [{ title, text }] : [];
  });
  return pages.length ? pages : undefined;
}

export function readFilm(value: unknown): BookFilm | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const url = sharedBookCoverUrl(raw.url);
  if (!url) return null;
  const exportedAt = safeInt(raw.exportedAt, 1);
  const shotRanges = readFilmShotRanges(raw.shotRanges);
  const storyboard = readFilmStoryboard(raw.storyboard);
  return { url, ...(exportedAt !== undefined ? { exportedAt } : {}),
    ...(shotRanges.length ? { shotRanges } : {}), ...(storyboard ? { storyboard } : {}) };
}

export function readFilmVersions(value: unknown): FilmVersion[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 200).flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    const createdAt = safeInt(raw.createdAt, 1);
    const durationSec = typeof raw.durationSec === "number" && Number.isFinite(raw.durationSec) && raw.durationSec >= 0 ? raw.durationSec : undefined;
    const shotCount = safeInt(raw.shotCount);
    if (createdAt === undefined || durationSec === undefined || shotCount === undefined) return [];
    return [{ createdAt, durationSec, shotCount, editable: raw.editable === true }];
  });
}

export function readFilmDraft(value: unknown): FilmDraft | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const storyId = safeInt(raw.storyId);
  const filmCreatedAt = safeInt(raw.filmCreatedAt, 0);
  const storyRevision = safeInt(raw.storyRevision);
  if (storyId === undefined || filmCreatedAt === undefined || storyRevision === undefined ||
      !Array.isArray(raw.shots) || raw.shots.length > 2000) return null;
  const shots: FilmDraftShot[] = [];
  for (const item of raw.shots) {
    if (!item || typeof item !== "object") return null;
    const shot = item as Record<string, unknown>;
    if (typeof shot.shotId !== "string" || !shotIdPattern.test(shot.shotId)) return null;
    const shotNo = safeInt(shot.shotNo, 1);
    if (shotNo === undefined) return null;
    shots.push({
      shotId: shot.shotId,
      shotNo,
      title: safeText(shot.title, 200),
      scriptText: safeText(shot.scriptText),
      videoPrompt: safeText(shot.videoPrompt),
      promptDraft: safeText(shot.promptDraft),
      dialogue: safeText(shot.dialogue),
      sound: safeText(shot.sound),
      ...(typeof shot.subtitle === "string" ? { subtitle: safeText(shot.subtitle) } : {}),
      ...(safeInt(shot.startMs) !== undefined ? { startMs: safeInt(shot.startMs) } : {}),
      ...(safeInt(shot.endMs) !== undefined ? { endMs: safeInt(shot.endMs) } : {}),
    });
  }
  return { storyId, filmCreatedAt, storyRevision, shots };
}

export function readFilmPlan(value: unknown): FilmUpdatePlan | undefined {
  if (!value || typeof value !== "object") return;
  const plan = value as Record<string, unknown>;
  return {
    status: plan.status === "empty" || plan.status === "clarify" ? plan.status : "ready",
    actions: Array.isArray(plan.actions) ? plan.actions.flatMap(action => {
      if (!action || typeof action !== "object") return [];
      const entry = action as Record<string, unknown>;
      return [{ kind: safeText(entry.kind, 40), shotIds: Array.isArray(entry.shotIds) ? entry.shotIds.filter((id): id is string => typeof id === "string") : [] }];
    }) : [],
    changedShotIds: Array.isArray(plan.changedShotIds) ? plan.changedShotIds.filter((id): id is string => typeof id === "string") : [],
    reusedShotIds: Array.isArray(plan.reusedShotIds) ? plan.reusedShotIds.filter((id): id is string => typeof id === "string") : [],
    generatedMedia: Array.isArray(plan.generatedMedia) ? plan.generatedMedia.filter((id): id is string => typeof id === "string") : [],
    renderRequired: plan.renderRequired === true,
    requiresQuote: plan.requiresQuote === true,
    ...(typeof plan.clarification === "string" ? { clarification: plan.clarification } : {}),
  };
}

export function readFilmUpdateJob(value: unknown): FilmUpdateJob | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" && /^[a-f0-9-]{36}$/.test(raw.id) ? raw.id : "";
  const status = ["awaiting_confirmation", "queued", "running", "succeeded", "failed", "interrupted"].includes(String(raw.status))
    ? raw.status as FilmUpdateJobStatus : null;
  const plan = readFilmPlan(raw.plan);
  const storyId = safeInt(raw.storyId, 1);
  const baseFilmCreatedAt = safeInt(raw.baseFilmCreatedAt, 0);
  const storyRevision = safeInt(raw.storyRevision);
  const attempt = safeInt(raw.attempt, 1);
  const createdAt = safeInt(raw.createdAt, 1);
  const updatedAt = safeInt(raw.updatedAt, 1);
  if (!id || !status || !plan || storyId === undefined || baseFilmCreatedAt === undefined ||
      storyRevision === undefined || attempt === undefined || createdAt === undefined || updatedAt === undefined) return null;
  return {
    id, storyId, baseFilmCreatedAt, storyRevision, plan, status, attempt, createdAt, updatedAt,
    ...(typeof raw.stage === "string" ? { stage: safeText(raw.stage, 40) } : {}),
    ...(safeInt(raw.filmCreatedAt, 1) !== undefined ? { filmCreatedAt: safeInt(raw.filmCreatedAt, 1) } : {}),
    ...(typeof raw.error === "string" ? { error: safeText(raw.error, 500) } : {}),
  };
}

export function readFilmUpdateStart(value: unknown): FilmUpdateStartResult {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const status = ["saved", "queued", "quote_required", "empty", "clarify", "conflict", "not_found"].includes(String(raw.status))
    ? raw.status as FilmUpdateStartResult["status"] : "conflict";
  const job = readFilmUpdateJob(raw.job);
  if (raw.job !== undefined && !job) return { status: "conflict", error: "任务回执无效，请刷新后重试。" };
  return {
    status,
    ...(safeInt(raw.storyRevision) !== undefined ? { storyRevision: safeInt(raw.storyRevision) } : {}),
    ...(readFilmPlan(raw.plan) ? { plan: readFilmPlan(raw.plan) } : {}),
    ...(job ? { job } : {}),
    ...(typeof raw.error === "string" ? { error: safeText(raw.error, 500) } : {}),
  };
}

export function readFilmEditResult(value: unknown): FilmEditResult {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const status = raw.status === "ok" || raw.status === "empty" || raw.status === "clarify" || raw.status === "conflict" || raw.status === "not_found"
    ? raw.status : "conflict";
  const storyRevision = safeInt(raw.storyRevision);
  const plan = readFilmPlan(raw.plan);
  return {
    status,
    ...(storyRevision !== undefined ? { storyRevision } : {}),
    ...(typeof raw.error === "string" ? { error: raw.error } : {}),
    ...(plan ? { plan } : {}),
  };
}

export function readBookFilmUpdateStatus(value: unknown): FilmUpdateJob | null {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return readFilmUpdateJob(raw.job);
}

/**
 * Start the checked update. The server saves the edits first, then either
 * returns a saved plan or a durable render receipt; paid work stops at
 * `quote_required` until the existing quote flow confirms it.
 */
export async function startBookFilmUpdate(input: {
  storyId: string;
  filmCreatedAt: number;
  expectedStoryRevision: number;
  edits: FilmEdit[];
}): Promise<FilmUpdateStartResult> {
  const result = await readBridge("startBookFilmUpdate", {
    storyId: input.storyId,
    filmCreatedAt: input.filmCreatedAt,
    expectedStoryRevision: input.expectedStoryRevision,
    edits: input.edits,
  });
  return readFilmUpdateStart(result);
}

export async function startBookFilmExport(storyId: string, expectedStoryRevision: number): Promise<FilmUpdateStartResult> {
  const result = await readBridge("startBookFilmExport", { storyId, expectedStoryRevision });
  return readFilmUpdateStart(result);
}

export async function readBookFilmUpdateJob(storyId: string, jobId: string): Promise<FilmUpdateJob | null> {
  const result = await readBridge("bookFilmUpdateStatus", { storyId, jobId });
  return readBookFilmUpdateStatus(result);
}

export async function retryBookFilmUpdate(storyId: string, jobId: string): Promise<FilmUpdateJob | null> {
  const result = await readBridge("retryBookFilmUpdate", { storyId, jobId });
  return readBookFilmUpdateStatus(result);
}

/** One sentence for the checked update entry, before the job receipt exists. */
export function filmUpdateStartNotice(result: FilmUpdateStartResult): string {
  if (result.status === "conflict") return result.error || "分镜已在别处更新，请重新读取后再改。";
  if (result.status === "clarify") return result.plan?.clarification || "这次修改还需要确认。";
  if (result.status === "not_found") return "这本书暂时无法读取。";
  if (result.status === "empty") return "没有需要保存的改动。";
  if (result.status === "saved") return "已保存；这版成片不需要重新生成。";
  if (result.status === "quote_required") return "已保存；需要确认费用后才会生成新版。";
  return "已保存，正在更新成片…";
}

export function filmUpdateStageLabel(job: FilmUpdateJob): string {
  if (job.status === "awaiting_confirmation") return "等待确认费用";
  if (job.status === "succeeded") return "新版已生成";
  if (job.status === "failed" || job.status === "interrupted") return "这次更新没有完成";
  if (job.status === "queued" || job.stage === "queued") return "排队中";
  if (job.stage === "preparing") return "正在准备素材";
  if (job.stage === "picture") return "正在合成画面";
  if (job.stage === "media") return "正在处理字幕与声音";
  if (job.stage === "file") return "正在封装成片";
  return "正在更新";
}

export function readPeerFilms(value: unknown): PeerFilm[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 50).flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    const url = sharedBookCoverUrl(raw.url);
    const threadId = typeof raw.threadId === "string" && /^[a-f0-9-]{36}$/.test(raw.threadId) ? raw.threadId : "";
    const clipId = typeof raw.clipId === "string" && raw.clipId.length > 0 && raw.clipId.length <= 200 ? raw.clipId : "";
    const revision = typeof raw.revision === "string" && /^[a-f0-9]{64}$/.test(raw.revision) ? raw.revision : "";
    const authorName = safeText(raw.authorName, 80).trim() || "共同创作者";
    const durationSec = typeof raw.durationSec === "number" && Number.isFinite(raw.durationSec) && raw.durationSec > 0
      ? Math.round(raw.durationSec * 10) / 10 : undefined;
    const createdAt = safeInt(raw.createdAt, 1);
    if (!url || !threadId || !clipId || !revision || durationSec === undefined || createdAt === undefined) return [];
    const note = safeText(raw.note, 300).trim();
    return [{
      threadId, clipId, revision, authorName, durationSec,
      durationLabel: `${durationSec.toFixed(1)}s`,
      createdAt,
      ...(note ? { note } : {}),
      url,
    }];
  });
}

async function readBridge(action: string, input: Record<string, unknown>) {
  const response = await wx.cloud.callFunction({ name: "drinkingTimeBridge", data: { action, ...input } });
  const result = response.result as {
    error?: unknown; document?: MailboxBook; film?: unknown; proof?: string; saveSource?: string;
    versions?: unknown; draft?: unknown; capabilities?: unknown; peerFilms?: unknown;
  } | undefined;
  if (!result || result.error) throw new Error("暂时无法读取视频，请重试。");
  return result;
}

export async function readMailboxBook(id: string, token: string) {
  const { document } = await readBridge("mailboxRead", { id, ...(token ? { token } : {}) });
  if (!document || document.id !== id) throw new Error("暂时无法读取这本书，请重试。");
  return document;
}

export function matchesReceivedBook<T extends { id: string; mine?: boolean }>(storyId: string, document?: T | null): document is T {
  return document?.mine === false && receivedBookPattern.exec(storyId)?.[1] === document.id;
}

export async function readReceivedBook(storyId: string) {
  if (!receivedBookId(storyId)) return null;
  const { document } = await readBridge("mailboxSavedBook", { storyId });
  return matchesReceivedBook(storyId, document) ? document : null;
}

export function webDraftDiffers(document: MailboxBook, chapters: MailboxBook["chapters"]) {
  return Boolean(document.shared && document.sourceVersion &&
    (document.chapters.length !== chapters.length || document.chapters.some((chapter, i) =>
      chapter.title !== chapters[i].title || chapter.text.trim() !== chapters[i].text.trim())));
}

const sourceVersionKey = (storyId: string) => `shiguang-seen-source-v1:${storyId}`;

export function hasUnreadBookUpdate(storyId: string, version?: BookSourceVersion) {
  if (!version) return false;
  let seen = version.baseline;
  try { seen = wx.getStorageSync<string>(sourceVersionKey(storyId)) || seen; } catch {}
  return version.current !== seen;
}

export function markBookUpdateRead(storyId: string, version: BookSourceVersion) {
  try { wx.setStorageSync(sourceVersionKey(storyId), version.current); } catch {}
}

/** Owner read: film, older versions, editable draft and server-computed capabilities. */
export async function readBookFilmState(storyId: string, exportedAt?: number): Promise<BookFilmState> {
  const empty: BookFilmState = { film: null, versions: [], draft: null, capabilities: READ_ONLY };
  if (!bookStoryId(storyId)) return empty;
  const result = await readBridge("mailboxBookFilm", {
    storyId,
    ...(Number.isSafeInteger(exportedAt) && (exportedAt as number) > 0 ? { exportedAt } : {}),
  });
  const peerFilms = readPeerFilms(result.peerFilms);
  return {
    film: readFilm(result.film),
    versions: readFilmVersions(result.versions),
    draft: readFilmDraft(result.draft),
    capabilities: readFilmCapabilities(result.capabilities),
    ...(peerFilms.length ? { peerFilms } : {}),
  };
}

export async function readBookFilm(storyId: string) {
  if (!bookStoryId(storyId)) return null;
  return (await readBookFilmState(storyId)).film;
}

/** Save field edits against the exact film the author was looking at. */
export async function saveBookFilmEdits(input: {
  storyId: string;
  filmCreatedAt: number;
  expectedStoryRevision: number;
  edits: FilmEdit[];
}): Promise<FilmEditResult> {
  const result = await readBridge("saveBookFilmEdits", {
    storyId: input.storyId,
    filmCreatedAt: input.filmCreatedAt,
    expectedStoryRevision: input.expectedStoryRevision,
    edits: input.edits,
  });
  return readFilmEditResult(result);
}

export const bookFilmProof = (value?: string) => Boolean(value && /^[A-Za-z0-9_-]{12,220}\.[a-f0-9]{64}$/.test(value));

export async function prepareBookFilmShare(scope: { storyId: string; exportedAt: number } | { id: string; token: string }) {
  const result = "storyId" in scope
    ? await readBridge("mailboxShareBookFilm", scope)
    : await readBridge("mailboxShareFilm", { id: scope.id, ...(scope.token ? { token: scope.token } : {}) });
  if (!bookFilmProof(result.proof)) throw new Error("无法准备视频卡片。");
  return result.proof!;
}

export async function readForwardedBookFilm(proof: string) {
  if (!bookFilmProof(proof)) throw new Error("视频链接无效。");
  const { film, saveSource } = await readBridge("mailboxReadSharedFilm", { proof });
  const read = readFilm(film);
  if (!read) throw new Error("视频链接已失效。");
  return { ...read, saveSource };
}

export function filmShotAt(shots: readonly FilmShot[], seconds: number): FilmShot | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const ms = seconds * 1000;
  let low = 0, high = shots.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (shots[middle].endMs <= ms) low = middle + 1;
    else high = middle;
  }
  const shot = shots[low];
  return shot && shot.startMs <= ms ? shot : null;
}

export function leftSwipeFromCover(start: { x: number; y: number }, end: {x: number; y: number}) {
  const dx = start.x - end.x, dy = Math.abs(start.y - end.y);
  return dx >= 56 && dx > dy * 1.5;
}

export type FilmDialogueLine = { key: string; shotNo?: number; text: string };
export type FilmDetailSection = { key: string; title: string; dialogue: string; detail: string };
export type FilmReadingView = {
  activeDialogue: { shotNo?: number; text: string } | null;
  dialogueLines: FilmDialogueLine[];
  detailSections: FilmDetailSection[];
};

/** Compute full-width video height from native dimensions without pillarbox margins. */
export function filmPlayerHeightPx(
  videoWidth: number,
  videoHeight: number,
  containerWidthPx: number,
  viewportHeightPx: number,
): number {
  if (
    !Number.isFinite(videoWidth) || videoWidth <= 0 ||
    !Number.isFinite(videoHeight) || videoHeight <= 0 ||
    !Number.isFinite(containerWidthPx) || containerWidthPx <= 0 ||
    !Number.isFinite(viewportHeightPx) || viewportHeightPx <= 0
  ) {
    return 0;
  }
  const natural = Math.round(containerWidthPx * (videoHeight / videoWidth));
  const minHeight = Math.max(160, Math.round(containerWidthPx * 0.35));
  const maxHeight = Math.max(containerWidthPx, Math.round(viewportHeightPx * 0.72));
  return Math.min(maxHeight, Math.max(minHeight, natural));
}

const DIALOGUE_LINE_PATTERN = /^(?:台词|旁白|画外音)(?:\s*[（(][^）)]*[）)])?\s*[：:|｜]/;

/** Separate spoken dialogue lines from plain storyboard text without duplicating lines. */
export function splitFilmDialogueAndDetail(text: string): { dialogue: string; detail: string } {
  const lines = String(text ?? "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const dialogueLines: string[] = [];
  const detailLines: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (DIALOGUE_LINE_PATTERN.test(line)) {
      const stripped = line.replace(DIALOGUE_LINE_PATTERN, "").trim();
      if (stripped) {
        dialogueLines.push(stripped);
      } else if (lines[index + 1] && !DIALOGUE_LINE_PATTERN.test(lines[index + 1])) {
        dialogueLines.push(lines[index + 1]);
        index++;
      }
    } else {
      detailLines.push(line);
    }
  }
  return { dialogue: dialogueLines.join("\n"), detail: detailLines.join("\n") };
}

/** Order film reading hierarchy as spoken dialogue first, detailed shot content below. */
export function buildFilmReadingView(
  film: BookFilm | null,
  draft: FilmDraft | null,
  shot: FilmShot | null,
): FilmReadingView {
  const dialogueLines: FilmDialogueLine[] = [];
  const detailSections: FilmDetailSection[] = [];
  let activeDialogue: { shotNo?: number; text: string } | null = null;

  if (draft && draft.shots.length) {
    for (const item of draft.shots) {
      const spoken = (item.subtitle || item.dialogue || "").trim();
      const parsed = spoken ? { dialogue: spoken, detail: item.scriptText.trim() } : splitFilmDialogueAndDetail(item.scriptText);
      const dialogue = parsed.dialogue.trim();
      const detail = parsed.detail.trim();
      if (dialogue) {
        dialogueLines.push({ key: item.shotId, shotNo: item.shotNo, text: dialogue });
      }
      if (detail || dialogue) {
        const title = `第 ${item.shotNo} 镜${item.title ? " · " + item.title : ""}`;
        detailSections.push({ key: item.shotId, title, dialogue, detail });
      }
      if (
        shot &&
        dialogue &&
        (item.shotNo === shot.shotNo || (item.startMs !== undefined && item.startMs === shot.startMs))
      ) {
        activeDialogue = { shotNo: item.shotNo, text: dialogue };
      }
    }
  } else if (film?.storyboard?.length) {
    film.storyboard.forEach((page, index) => {
      const parsed = splitFilmDialogueAndDetail(page.text);
      const match = /第\s*(\d+)\s*镜/.exec(page.title || "");
      const shotNo = match ? Number(match[1]) : undefined;
      if (parsed.dialogue) {
        dialogueLines.push({ key: `sb-${index}`, ...(shotNo ? { shotNo } : {}), text: parsed.dialogue });
      }
      if (parsed.detail || parsed.dialogue) {
        detailSections.push({
          key: `sb-${index}`,
          title: page.title || `第 ${index + 1} 段`,
          dialogue: parsed.dialogue,
          detail: parsed.detail,
        });
      }
      if (shot && parsed.dialogue && shotNo !== undefined && shotNo === shot.shotNo) {
        activeDialogue = { shotNo, text: parsed.dialogue };
      }
    });
  }

  if (!activeDialogue && shot?.description) {
    const parsed = splitFilmDialogueAndDetail(shot.description);
    if (parsed.dialogue) {
      activeDialogue = { shotNo: shot.shotNo, text: parsed.dialogue };
    }
  }

  return { activeDialogue, dialogueLines, detailSections };
}
