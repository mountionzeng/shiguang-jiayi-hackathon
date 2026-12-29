import type { FamilyRoomState, ManuscriptRevision } from "../domain/biography";
import { current } from "../domain/storyBookCore";
import { cachedAccountScope } from "./cloudRoomStorage";
import { draftWithChapters, MAX_BOOK_TEXT, MAX_CHAPTERS } from "./chapters";
import { usesCloudStorage } from "./roomRepository";
import { ensureStoryBooks, storyCommand } from "./storyBooks";
import { friendlyWebError, isWebWork, readWebWork, webRefOf, webSyncStoryId, writeWebWorkChapter } from "./webShelf";

interface SyncedChapterCursor {
  webChapterId: number;
  version: number;
  scope?: string;
  syncedText: string;
}
interface WebWorkCursor {
  webRef: string;
  chapters: Record<string, SyncedChapterCursor>;
}
export interface SharedWebImage {
  id: string;
  url: string;
  label: string;
}

const cursorKey = (storyId: string) => `web-work-sync-v1:${cachedAccountScope() || "local"}:${storyId}`;

function readCursor(storyId: string): WebWorkCursor | undefined {
  try {
    const raw = wx.getStorageSync<WebWorkCursor>(cursorKey(storyId));
    return raw && typeof raw.webRef === "string" && raw.chapters && typeof raw.chapters === "object" ? raw : undefined;
  } catch { return undefined; }
}
function saveCursor(storyId: string, cursor: WebWorkCursor) {
  try { wx.setStorageSync(cursorKey(storyId), cursor); } catch { /* Local cursor is best-effort. */ }
}

function existingSynced(state: FamilyRoomState, storyId: string) {
  const story = state.stories?.find(item => item.id === storyId);
  if (story?.deletedAt) throw new Error("这部同步作品在最近删除中，可从书架恢复。");
  return story && current(state, storyId).draft ? story : undefined;
}

function blocksFromText(text: string) {
  const clean = text.replace(/\r\n?/g, "\n");
  if (!clean.trim()) return [{ text: "" }];
  const parts = clean.split(/\n{2,}/);
  return parts.map(part => ({ text: part }));
}

export function chapterPlainText(chapter: { content?: Array<{ text?: string }> }): string {
  return (chapter.content || [])
    .filter(item => typeof item.text === "string")
    .map(item => item.text!)
    .join("\n\n");
}

/**
 * Sync a web work (story-web-...) into a standard CloudBase story (story-websync-...)
 * so chapters, images, people, versions and AI writing reuse the exact original pages.
 */
export async function ensureWebWorkSynced(ref: string): Promise<{ storyId: string; created: boolean }> {
  if (!isWebWork(ref)) throw new Error("作品地址无效");
  if (!usesCloudStorage()) throw new Error("请先连接当前微信账号的云书架。");
  const storyId = webSyncStoryId(ref);
  const state = await ensureStoryBooks();
  if (existingSynced(state, storyId)) return { storyId, created: false };

  const work = await readWebWork(ref, "read");
  const remoteChapters = (work.chapters || []).slice(0, MAX_CHAPTERS);
  const chapters: Array<{ id: string; title: string; memoryIds: string[]; content: Array<{ text: string }>; handEdited: boolean }> = [];
  const cursors: Record<string, SyncedChapterCursor> = {};
  let totalChars = 0;

  if (!remoteChapters.length) {
    chapters.push({ id: "chapter-web-empty", title: "正文", memoryIds: [], content: [{ text: "" }], handEdited: true });
  } else {
    for (const remote of remoteChapters) {
      const detail = await readWebWork(ref, "chapter", remote.id);
      const text = typeof detail.text === "string" ? detail.text : "";
      totalChars += text.length;
      if (totalChars > MAX_BOOK_TEXT) throw new Error("作品内容超出小程序书稿容量，请在网页分章后再同步。");
      const chapterId = `chapter-web-${remote.id}`;
      const content = blocksFromText(text);
      chapters.push({ id: chapterId, title: String(remote.title || "未命名章节").slice(0, 40), memoryIds: [], content, handEdited: true });
      cursors[chapterId] = {
        webChapterId: remote.id,
        version: Number.isSafeInteger(detail.version) ? detail.version : remote.version,
        ...(detail.scope ? { scope: detail.scope } : {}),
        syncedText: chapterPlainText({ content }),
      };
    }
  }

  const names = new Set((state.stories || []).filter(s => !s.deletedAt).map(s => s.title));
  const rawTitle = (work.title || "网页作品").trim() || "网页作品";
  let title = rawTitle.slice(0, 40);
  for (let n = 1; names.has(title); n++) {
    const suffix = n === 1 ? "（网页）" : `（网页 ${n}）`;
    title = rawTitle.slice(0, 40 - suffix.length) + suffix;
  }

  const draft = draftWithChapters(
    { title: rawTitle.slice(0, 80), paragraphs: [], sourceCount: 0, generatedAt: "", generationMode: "local-demo" },
    chapters,
  );
  const revision: ManuscriptRevision = {
    id: "revision-" + storyId, memberId: "", storyId,
    kind: "version", label: "从网页作品同步", savedAt: "", sourceFingerprint: "", draft,
  };
  let saved: FamilyRoomState;
  try {
    saved = await storyCommand(
      { action: "create", storyId, title, writingMode: "creative", memoryIds: [], revision, requestId: storyId },
      { view: "home" },
    );
  } catch (error) {
    const latest = await ensureStoryBooks().catch(() => undefined);
    if (latest && existingSynced(latest, storyId)) {
      saveCursor(storyId, { webRef: ref, chapters: cursors });
      return { storyId, created: false };
    }
    throw new Error(friendlyWebError(error, "暂时无法同步这部作品，请稍后重试。"));
  }
  if (!existingSynced(saved, storyId)) throw new Error("还没有从云书架读回同步作品，请重试。");
  saveCursor(storyId, { webRef: ref, chapters: cursors });
  return { storyId, created: true };
}

export type PushWebResult = { status: "skip" | "ok" | "too_long" | "conflict" | "layout" | "rejected" | "error" };

/** Best-effort background push of a saved chapter body back to its linked web chapter. */
export async function pushChapterToWeb(storyId: string, chapter: { id: string; content?: Array<{ text?: string }> }): Promise<PushWebResult> {
  const webRef = webRefOf(storyId);
  if (!webRef) return { status: "skip" };
  const cursor = readCursor(storyId);
  const entry = cursor?.webRef === webRef ? cursor.chapters[chapter.id] : undefined;
  if (!entry) return { status: "skip" };
  const text = chapterPlainText(chapter);
  if (text === entry.syncedText) return { status: "skip" };
  if (text.length > 12000) return { status: "too_long" };
  const result = await writeWebWorkChapter(webRef, {
    chapterId: entry.webChapterId, version: entry.version,
    ...(entry.scope ? { scope: entry.scope } : {}), text,
  });
  if (result.status === "ok") {
    let nextVersion = entry.version + 1;
    let nextScope = entry.scope;
    try {
      const fresh = await readWebWork(webRef, "chapter", entry.webChapterId);
      if (Number.isSafeInteger(fresh.version)) nextVersion = fresh.version;
      if (fresh.scope !== undefined) nextScope = fresh.scope;
    } catch { /* Keep incremented local version until next explicit refresh. */ }
    cursor!.chapters[chapter.id] = { ...entry, version: nextVersion, ...(nextScope ? { scope: nextScope } : {}), syncedText: text };
    saveCursor(storyId, cursor!);
    return { status: "ok" };
  }
  if (result.status === "conflict" || result.status === "layout" || result.status === "rejected") {
    return { status: result.status };
  }
  return { status: "error" };
}

/** Read shared images from the linked video/web project without blocking native story-images. */
export async function readSharedWebImages(storyId: string): Promise<{ images: SharedWebImage[]; failed: boolean }> {
  const webRef = webRefOf(storyId);
  if (!webRef) return { images: [], failed: false };
  try {
    const media = await readWebWork(webRef, "media");
    const unique = new Map<string, SharedWebImage>();
    for (const asset of media.assets || []) {
      if (asset.kind !== "image" || !asset.url) continue;
      unique.set(asset.id, { id: asset.id, url: asset.url, label: asset.label || "" });
    }
    return { images: [...unique.values()], failed: false };
  } catch {
    return { images: [], failed: true };
  }
}
