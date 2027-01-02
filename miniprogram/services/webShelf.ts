// 网页作品书架：首页书架与「人生之书」读取同一份列表，按最近修改时间混排。
import { loadCurrentAccount } from "./accountService";
export interface WebShelfPeerUpdate {
  authorName: string;
  summary: string;
  savedAt: string;
  filmSec?: number;
}
export interface WebShelfBook {
  ref: string;
  title: string;
  updatedAt: string;
  nativeStoryId?: string;
  peerUpdates?: WebShelfPeerUpdate[];
}

const REF = /^story-web-[1-9]\d*-[a-f0-9]{32}$/;
const SYNCED_REF = /^story-websync-([1-9]\d*-[a-f0-9]{32})$/;
const MAX_PAGES = 20;

export const isWebWork = (ref: string) => REF.test(ref);
export const webSyncStoryId = (ref: string) => isWebWork(ref) ? "story-websync-" + ref.slice("story-web-".length) : "";
export const webRefOf = (storyId: string) => isWebWork(storyId) ? storyId : (SYNCED_REF.exec(storyId)?.[1] ? "story-web-" + SYNCED_REF.exec(storyId)![1] : "");

export function friendlyWebError(error: unknown, fallback = "暂时无法读取这部作品，请稍后重试"): string {
  const raw = error instanceof Error ? error.message : String(error || "");
  if (!raw || /errCode|cloud\.callFunction|FUNCTIONS_INVOCATION_FAILED|-501000|bridge_unavailable|docs\.cloudbase\.net|invalid_workspace/i.test(raw)) {
    return fallback;
  }
  return raw;
}

export function workPath(ref: string, target: "read" | "updates" | "images" | "media" = "read") {
  const id = encodeURIComponent(target === "media" ? (webRefOf(ref) || ref) : ref);
  if (target === "media") return "/packages/web-mailbox/pages/workspace/index?ref=" + id + "&section=media";
  const path = target === "images" ? "story-images" : target === "updates" ? "room" : "book";
  return "/pages/" + path + "/" + path + "?storyId=" + id;
}

type WebWorkData = {
  status: string; unread?: boolean; title: string; text: string; version: number; scope?: string;
  chapters: Array<{id: number; title: string; version: number; scope?: string}>;
  assets: Array<{id: string; kind: string; url?: string; label?: string}>;
};
const TRANSIENT_WEB_ERROR = /-501000|FUNCTIONS_INVOCATION_FAILED|bridge_timeout|bridge_unavailable|bridge_response_aborted|ECONNRESET|ETIMEDOUT|socket hang up/i;
const waitMs = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function readWebWork(ref: string, op: "read" | "media" | "chapter" | "unread", chapterId?: number) {
  if (!isWebWork(ref)) throw new Error("作品地址无效");
  const command = { ref, op, ...(op === "chapter" ? {chapterId} : {}) };
  let result: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      result = (await wx.cloud.callFunction({name:"drinkingTimeBridge",data:{action:"mailboxWorkspace", command}})).result;
      break;
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error || "");
      if (attempt === 0 && TRANSIENT_WEB_ERROR.test(raw)) {
        await waitMs(250);
        continue;
      }
      throw new Error(friendlyWebError(error));
    }
  }
  const work = result as WebWorkData;
  if (work?.status !== "ok") throw new Error("暂时无法读取这部作品，请重试");
  return work;
}

export async function writeWebWorkChapter(ref: string, input: { chapterId: number; version: number; scope?: string; text: string }) {
  if (!isWebWork(ref)) return { status: "invalid" };
  try {
    const command = { op: "write", ref, chapterId: input.chapterId, version: input.version, ...(input.scope ? { scope: input.scope } : {}), text: input.text };
    const result = (await wx.cloud.callFunction({ name: "drinkingTimeBridge", data: { action: "mailboxWorkspace", command } })).result as { status?: string } | undefined;
    return { status: typeof result?.status === "string" ? result.status : "error" };
  } catch {
    return { status: "error" };
  }
}

export async function deleteWebWork(ref: string): Promise<void> {
  if (!isWebWork(ref)) throw new Error("作品地址无效");
  let result: unknown;
  try {
    result = (await wx.cloud.callFunction({
      name: "drinkingTimeBridge",
      data: { action: "mailboxWorkspace", command: { op: "delete", ref } },
    })).result;
  } catch (error) {
    throw new Error(friendlyWebError(error, "删除网页作品失败，请重试"));
  }
  const reply = result as { status?: string } | undefined;
  if (reply?.status !== "ok") throw new Error("删除网页作品失败，请重试");
}

export function parseWebShelfPage(page: unknown): { unlinked: boolean; books: WebShelfBook[]; next: number | null } {
  const value = page as { status?: string; books?: unknown; nextOffset?: number | null } | undefined;
  if (value?.status === "unlinked") return { unlinked: true, books: [], next: null };
  if (value?.status !== "ok" || !Array.isArray(value.books)) throw new Error("shelf_unavailable");
  const books: WebShelfBook[] = [];
  for (const item of value.books as Array<{ ref?: unknown; title?: unknown; updatedAt?: unknown; nativeStoryId?: unknown; peerUpdates?: unknown }>) {
    if (typeof item?.ref !== "string" || !REF.test(item.ref)) continue;
    const nativeStoryId = typeof item.nativeStoryId === "string" && /^story-[a-z0-9-]{1,100}$/.test(item.nativeStoryId)
      ? item.nativeStoryId : undefined;
    const peerUpdates: WebShelfPeerUpdate[] = Array.isArray(item.peerUpdates)
      ? item.peerUpdates.slice(0, 5).flatMap(raw => {
          if (!raw || typeof raw !== "object") return [];
          const entry = raw as { authorName?: unknown; summary?: unknown; savedAt?: unknown; filmSec?: unknown };
          const summary = typeof entry.summary === "string" ? entry.summary.trim().slice(0, 200) : "";
          const savedAt = typeof entry.savedAt === "string" ? entry.savedAt : "";
          if (!summary || !savedAt) return [];
          const authorName = typeof entry.authorName === "string" && entry.authorName.trim()
            ? entry.authorName.trim().slice(0, 80) : "共同创作者";
          const filmSec = typeof entry.filmSec === "number" && Number.isFinite(entry.filmSec) && entry.filmSec > 0
            ? Math.round(entry.filmSec * 10) / 10 : undefined;
          return [{ authorName, summary, savedAt, ...(filmSec !== undefined ? { filmSec } : {}) }];
        })
      : [];
    books.push({
      ref: item.ref,
      title: typeof item.title === "string" && item.title ? item.title : "未命名故事",
      updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
      ...(nativeStoryId ? { nativeStoryId } : {}),
      ...(peerUpdates.length ? { peerUpdates } : {}),
    });
  }
  return { unlinked: false, books, next: typeof value.nextOffset === "number" ? value.nextOffset : null };
}

export type WebShelfResult =
  | { status: "ok"; books: WebShelfBook[] }
  | { status: "unlinked"; books: [] }
  | { status: "error"; books: [] };

/** Reads every page of the signed-in account's web works. "error" means the read failed, which is not the same as "ok" with no works. */
export async function loadWebShelf(call: (offset: number) => Promise<unknown>): Promise<WebShelfResult> {
  const books = new Map<string, WebShelfBook>();
  try {
    let offset = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = parseWebShelfPage(await call(offset));
      if (result.unlinked) return { status: "unlinked", books: [] };
      for (const book of result.books) books.set(book.ref, book);
      if (result.next === null) return { status: "ok", books: [...books.values()] };
      if (!Number.isSafeInteger(result.next) || result.next <= offset) break;
      offset = result.next;
    }
  } catch { return { status: "error", books: [] }; }
  return { status: "error", books: [] };
}

export interface ShelfSnapshot { owner: string; books: WebShelfBook[] }

// Page-local only. A failed shelf request must never reveal the last account's titles.
export async function readAccountShelf(previous?: ShelfSnapshot) {
  const [result, owner] = await Promise.all([
    loadWebShelf(async offset => (await wx.cloud.callFunction({
      name: "drinkingTimeBridge", data: { action: "mailboxWorkspace", command: { op: "shelf", offset } },
    })).result),
    loadCurrentAccount().then(account => account.accountId).catch(() => ""),
  ]);
  const failed = result.status === "error";
  const books = failed && owner && previous?.owner === owner ? previous.books : result.books;
  return { failed, snapshot: { owner, books } };
}

/** Newest first. Rows without a time keep their relative order after dated ones. */
export function sortByRecent<T>(rows: T[], timeOf: (row: T) => string): T[] {
  return rows.map((row, index) => ({ row, index, time: Date.parse(timeOf(row)) || 0 }))
    .sort((a, b) => b.time - a.time || a.index - b.index).map(item => item.row);
}
