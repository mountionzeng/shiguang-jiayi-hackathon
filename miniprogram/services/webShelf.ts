// 网页作品书架：首页书架与「人生之书」读取同一份列表，按最近修改时间混排。
import { loadCurrentAccount } from "./accountService";
export interface WebShelfBook { ref: string; title: string; updatedAt: string }

const REF = /^story-web-[1-9]\d*-[a-f0-9]{32}$/;
const MAX_PAGES = 20;

export const isWebWork = (ref: string) => REF.test(ref);
export function workPath(ref: string, target: "read" | "updates" | "images" | "media" = "read") {
  const id = encodeURIComponent(ref);
  if (target === "media") return "/packages/web-mailbox/pages/workspace/index?ref=" + id + "&section=media";
  const path = target === "images" ? "story-images" : target === "updates" ? "room" : "book";
  return "/pages/" + path + "/" + path + "?storyId=" + id;
}

type WebWorkData = {
  status: string; unread?: boolean; title: string; text: string;
  chapters: Array<{id: number; title: string; version: number}>;
  assets: Array<{id: string; kind: string; url?: string; label?: string}>;
};
export async function readWebWork(ref: string, op: "read" | "media" | "chapter" | "unread", chapterId?: number) {
  if (!isWebWork(ref)) throw new Error("作品地址无效");
  const command = { ref, op, ...(op === "chapter" ? {chapterId} : {}) };
  const response = await wx.cloud.callFunction({name:"drinkingTimeBridge",data:{action:"mailboxWorkspace", command}});
  const work = response.result as WebWorkData;
  if (work?.status !== "ok") throw new Error("暂时无法读取这部作品，请重试");
  return work;
}

export function parseWebShelfPage(page: unknown): { unlinked: boolean; books: WebShelfBook[]; next: number | null } {
  const value = page as { status?: string; books?: unknown; nextOffset?: number | null } | undefined;
  if (value?.status === "unlinked") return { unlinked: true, books: [], next: null };
  if (value?.status !== "ok" || !Array.isArray(value.books)) throw new Error("shelf_unavailable");
  const books: WebShelfBook[] = [];
  for (const item of value.books as Array<{ ref?: unknown; title?: unknown; updatedAt?: unknown }>) {
    if (typeof item?.ref !== "string" || !REF.test(item.ref)) continue;
    books.push({
      ref: item.ref,
      title: typeof item.title === "string" && item.title ? item.title : "未命名故事",
      updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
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
