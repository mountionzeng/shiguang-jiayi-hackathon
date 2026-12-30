// 网页作品书架：首页书架与「人生之书」读取同一份列表，按最近修改时间混排。
import { loadCurrentAccount } from "./accountService";
export interface WebShelfBook { ref: string; title: string; updatedAt: string }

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

/**
 * 统一发送卡片：向网页端核验这本书的来源、可选范围与可用动作。只读，不扩大权限。
 *
 * supportsPublicApproval 说明这条网页链接能不能承载「必须作者审批」的公开邀请。
 * 网页链接本身是持链即可加入的，服务端明确不支持审批，所以这个值恒为 false；
 * 界面据此决定「公开发布」只能给小程序码，绝不能退回成一条无需审批的网页链接。
 */
export interface SendContextAction { available: boolean; reason?: string; supportsPublicApproval?: boolean }
export interface SendContextCollaborator {
  threadId?: string; authorName: string; role: string; scopeKind: string;
  grantedChapterIds: number[] | null; grantedFilmExportedAts: number[] | null;
  hasVideoAccess: boolean; hasRawMaterialAccess: boolean; push: boolean; receive: boolean; hasUnreadUpdates?: boolean;
}
export interface SendContext {
  status: string; linked: boolean; sourceKind: string; ref?: string; title?: string;
  defaultScope?: "book" | "chapter" | "film"; selectedChapterId?: number; selectedFilmCreatedAt?: number;
  scopes?: { chapters: Array<{ id: number; key: string; title: string; version: number }>;
    films: Array<{ createdAt: number; key: string; durationSec: number; shotCount: number; editable: boolean }> };
  hasUnrenderedEdits?: boolean; collaborators?: SendContextCollaborator[];
  actions?: { inviteCollaborate?: SendContextAction; webInviteLink?: SendContextAction; shareFilm?: SendContextAction; showcaseCard?: SendContextAction };
}

const readAction = (value: unknown): SendContextAction | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const entry = value as Record<string, unknown>;
  if (typeof entry.available !== "boolean") return undefined;
  return { available: entry.available, ...(typeof entry.reason === "string" ? { reason: entry.reason } : {}),
    ...(typeof entry.supportsPublicApproval === "boolean" ? { supportsPublicApproval: entry.supportsPublicApproval } : {}) };
};

/** 网页邀请链接签发结果：url/path 由服务端给出，客户端只负责复制与画码，不自造地址。 */
export interface WebInviteLink { id: string; url: string; path: string; title?: string;
  mode: "edit" | "view"; scopeKind: string; hasVideoAccess: boolean; hasRawMaterialAccess: boolean }

/**
 * 签发一条网页邀请链接。
 *
 * mode 与 scopeKind 必须由调用方明确给出（服务端不做默认，缺一个就拒绝）：
 * 替用户默认成「可编辑」或「整本开放」都是越权。
 * requireApproval 只在公开场景需要说明——服务端会明确回 approval_required_unsupported，
 * 这里不做任何降级，调用方必须据此改走小程序码。
 */
export async function createWebInvite(ref: string, input: { mode: "edit" | "view"; scopeKind: string;
  chapterIds?: number[]; filmExportedAts?: number[]; requireApproval?: boolean; requestId?: string }):
  Promise<{ status: string; error?: string; message?: string } & Partial<WebInviteLink>> {
  const command = { op: "createWebInvite", ref, mode: input.mode, scopeKind: input.scopeKind,
    ...(input.chapterIds !== undefined ? { chapterIds: input.chapterIds } : {}),
    ...(input.filmExportedAts !== undefined ? { filmExportedAts: input.filmExportedAts } : {}),
    ...(input.requireApproval === true ? { requireApproval: true } : {}),
    ...(input.requestId ? { requestId: input.requestId } : {}) };
  try {
    const result = (await wx.cloud.callFunction({ name: "drinkingTimeBridge",
      data: { action: "mailboxWorkspace", command } })).result as Record<string, unknown> | undefined;
    if (!result || typeof result.status !== "string") return { status: "invalid", error: "invalid_response" };
    return result as { status: string };
  } catch (error) {
    return { status: "unavailable", error: error instanceof Error ? error.message : "unavailable" };
  }
}

/** 撤销已签发的网页邀请链接。重复撤销是幂等的，第二次只是同样返回成功。 */
export async function revokeWebInvite(ref: string, inviteId: string): Promise<{ status: string; error?: string }> {
  try {
    const result = (await wx.cloud.callFunction({ name: "drinkingTimeBridge",
      data: { action: "mailboxWorkspace", command: { op: "revokeWebInvite", ref, inviteId } } })).result as Record<string, unknown> | undefined;
    return { status: typeof result?.status === "string" ? result.status : "invalid" };
  } catch (error) {
    return { status: "unavailable", error: error instanceof Error ? error.message : "unavailable" };
  }
}

/**
 * 网页邀请未接通时，服务端会把 webInviteLink.available 置为 false 并给出中文原因。
 * 这里只认服务端回执，绝不在客户端自行放开网页二维码或链接。
 */
export async function readSendContext(ref: string, view?: "contents" | "chapter" | "film", ids: { chapterId?: number; exportedAt?: number } = {}): Promise<SendContext | null> {
  if (!/^story-[a-z0-9-]{1,100}$/.test(ref)) return null;
  let raw: unknown;
  try {
    const command = { op: "sendContext", ref, ...(view ? { view } : {}),
      ...(ids.chapterId !== undefined ? { chapterId: ids.chapterId } : {}),
      ...(ids.exportedAt !== undefined ? { exportedAt: ids.exportedAt } : {}) };
    raw = (await wx.cloud.callFunction({ name: "drinkingTimeBridge", data: { action: "mailboxWorkspace", command } })).result;
  } catch {
    return null;
  }
  const value = raw as Record<string, unknown> | undefined;
  if (!value || typeof value.linked !== "boolean" || typeof value.sourceKind !== "string") return null;
  const actions = value.actions && typeof value.actions === "object" ? value.actions as Record<string, unknown> : {};
  return {
    status: typeof value.status === "string" ? value.status : "invalid",
    linked: value.linked,
    sourceKind: value.sourceKind,
    // 服务端回的是它自己认可的网页引用（story-web-...）：建链要用这一条，
    // 不能用本地 id 自己拼——本地可能是 story-websync-...，服务端不认。
    ...(typeof value.ref === "string" && /^story-[a-z0-9-]{1,100}$/.test(value.ref) ? { ref: value.ref } : {}),
    ...(typeof value.title === "string" ? { title: value.title } : {}),
    ...(typeof value.defaultScope === "string" ? { defaultScope: value.defaultScope as SendContext["defaultScope"] } : {}),
    ...(value.scopes && typeof value.scopes === "object" ? { scopes: value.scopes as SendContext["scopes"] } : {}),
    ...(typeof value.hasUnrenderedEdits === "boolean" ? { hasUnrenderedEdits: value.hasUnrenderedEdits } : {}),
    ...(Array.isArray(value.collaborators) ? { collaborators: value.collaborators as SendContextCollaborator[] } : {}),
    actions: {
      inviteCollaborate: readAction(actions.inviteCollaborate),
      webInviteLink: readAction(actions.webInviteLink),
      shareFilm: readAction(actions.shareFilm),
      showcaseCard: readAction(actions.showcaseCard),
    },
  };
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
