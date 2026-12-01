export type FilmShot = { shotNo: number; startMs: number; endMs: number; description?: string };
export type BookFilm = {
  url: string; exportedAt?: number; shotRanges?: FilmShot[];
  storyboard?: Array<{ title: string; text: string }>;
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

async function readBridge(action: string, input: Record<string, string | number | boolean>) {
  const response = await wx.cloud.callFunction({ name: "drinkingTimeBridge", data: { action, ...input } });
  const result = response.result as { error?: unknown; document?: MailboxBook; film?: BookFilm | null; proof?: string; saveSource?: string } | undefined;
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

export async function readReceivedBookCover(storyId: string) {
  return sharedBookCoverUrl((await readReceivedBook(storyId))?.coverUrl);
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

export async function readBookFilm(storyId: string) {
  if (!bookStoryId(storyId)) return null;
  const { film } = await readBridge("mailboxBookFilm", { storyId });
  return film ?? null;
}

export const bookFilmProof = (value?: string) => Boolean(value && /^[A-Za-z0-9_-]{12,220}\.[a-f0-9]{64}$/.test(value));

export async function prepareBookFilmShare(scope: { storyId: string; exportedAt: number } | { id: string; token: string }) {
  const result = "storyId" in scope
    ? await readBridge("mailboxShareBookFilm", { ...scope, withStoryboard: true })
    : await readBridge("mailboxShareFilm", { id: scope.id, ...(scope.token ? { token: scope.token } : {}), withStoryboard: true });
  if (!bookFilmProof(result.proof)) throw new Error("无法准备视频卡片。");
  return result.proof!;
}

export async function readForwardedBookFilm(proof: string) {
  if (!bookFilmProof(proof)) throw new Error("视频链接无效。");
  const { film, saveSource } = await readBridge("mailboxReadSharedFilm", { proof });
  if (!film) throw new Error("视频链接已失效。");
  return { ...film, saveSource };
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
