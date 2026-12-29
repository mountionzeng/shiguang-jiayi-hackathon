import type { FamilyRoomState, ManuscriptChapter, ManuscriptRevision } from "../domain/biography";
import { current } from "../domain/storyBookCore";
import { cachedAccountScope } from "./cloudRoomStorage";
import { copyChapter, draftWithChapters, MAX_BOOK_TEXT, MAX_CHAPTERS } from "./chapters";
import { usesCloudStorage } from "./roomRepository";
import { ensureStoryBooks, saveStoryRevision, storyCommand } from "./storyBooks";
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

export type PullWebResult = { status: "skip" | "ok" | "updated" | "conflict" | "offline" };

function replaceChapterText(chapter: ManuscriptChapter, remoteText: string): ManuscriptChapter {
  const next = copyChapter(chapter);
  const clean = remoteText.replace(/\r\n?/g, "\n");
  if (next.layout?.pages?.length) {
    const firstTextIndex = next.content.findIndex(item => typeof item.text === "string");
    if (firstTextIndex < 0) {
      next.content.unshift({ text: clean });
      return next;
    }
    const keepBlockId = next.content[firstTextIndex].blockId;
    const droppedIds = new Set<string>();
    next.content = next.content.filter((item, idx) => {
      if (typeof item.text !== "string") return true;
      if (idx === firstTextIndex) return true;
      if (item.blockId) droppedIds.add(item.blockId);
      return false;
    });
    const kept = next.content.find(item => typeof item.text === "string");
    if (kept) kept.text = clean;
    if (droppedIds.size) {
      next.layout.pages = next.layout.pages.map(page => ({
        ...page,
        modules: page.modules.filter(mod => !(mod.kind === "text" && "blockId" in mod.bind && droppedIds.has(mod.bind.blockId))),
      }));
      // Keep the retained block anchored even if a prior text module was split across pages.
      if (keepBlockId) {
        const hasKept = next.layout.pages.some(page =>
          page.modules.some(mod => mod.kind === "text" && "blockId" in mod.bind && mod.bind.blockId === keepBlockId));
        if (!hasKept && next.layout.pages.length) {
          next.layout.pages[0].modules.push({
            id: "text-" + keepBlockId.replace(/^block-/, ""),
            kind: "text",
            bind: { blockId: keepBlockId },
            rect: { x: 0, y: 0, width: 320, height: 110 },
            fontSize: 16,
            contentWidth: 320,
            contentHeight: 110,
            alignment: "start",
          });
        }
      }
    }
    return next;
  }
  const nonText = next.content.filter(item => typeof item.text !== "string");
  next.content = [...blocksFromText(clean), ...nonText];
  return next;
}

/**
 * Pull remote web chapter edits into the linked native story as a new revision.
 * Never overwrites conflicting local edits and silently returns "offline" on network errors.
 */
export async function pullWebWorkUpdates(storyId: string): Promise<PullWebResult> {
  const webRef = webRefOf(storyId);
  if (!webRef || !usesCloudStorage()) return { status: "skip" };
  let state: FamilyRoomState;
  try {
    state = await ensureStoryBooks();
  } catch {
    return { status: "offline" };
  }
  const story = state.stories?.find(item => item.id === storyId && !item.deletedAt);
  const currentInfo = story ? current(state, storyId) : undefined;
  const draft = currentInfo?.draft;
  if (!story || !draft || !Array.isArray(draft.chapters)) return { status: "skip" };

  let work: Awaited<ReturnType<typeof readWebWork>>;
  try {
    work = await readWebWork(webRef, "read");
  } catch {
    return { status: "offline" };
  }

  const remoteChapters = (work.chapters || []).slice(0, MAX_CHAPTERS);
  const prevCursor = readCursor(storyId);
  const nextChapters: Record<string, SyncedChapterCursor> = { ...(prevCursor?.webRef === webRef ? prevCursor.chapters : {}) };
  const updatedList = draft.chapters.map(copyChapter);
  let changed = false;
  let conflict = false;
  let cursorDirty = false;
  let totalChars = updatedList.reduce((sum, ch) => sum + chapterPlainText(ch).length, 0);

  for (const remote of remoteChapters) {
    const chapterId = `chapter-web-${remote.id}`;
    const idx = updatedList.findIndex(ch => ch.id === chapterId);
    const entry = nextChapters[chapterId];
    if (entry && entry.version === remote.version && (remote.scope || "") === (entry.scope || "")) continue;

    let detail: Awaited<ReturnType<typeof readWebWork>>;
    try {
      detail = await readWebWork(webRef, "chapter", remote.id);
    } catch {
      return { status: "offline" };
    }
    const remoteText = typeof detail.text === "string" ? detail.text.replace(/\r\n?/g, "\n") : "";
    const remoteVersion = Number.isSafeInteger(detail.version) ? detail.version : remote.version;
    const remoteScope = detail.scope;

    if (idx < 0) {
      if (updatedList.length >= MAX_CHAPTERS || totalChars + remoteText.length > MAX_BOOK_TEXT) continue;
      updatedList.push({
        id: chapterId,
        title: String(remote.title || "未命名章节").slice(0, 40),
        memoryIds: [],
        content: blocksFromText(remoteText),
        handEdited: true,
      });
      totalChars += remoteText.length;
      nextChapters[chapterId] = { webChapterId: remote.id, version: remoteVersion, ...(remoteScope ? { scope: remoteScope } : {}), syncedText: remoteText };
      changed = true;
      cursorDirty = true;
      continue;
    }

    const localText = chapterPlainText(updatedList[idx]).replace(/\r\n?/g, "\n");
    if (localText === remoteText) {
      nextChapters[chapterId] = { webChapterId: remote.id, version: remoteVersion, ...(remoteScope ? { scope: remoteScope } : {}), syncedText: remoteText };
      cursorDirty = true;
      continue;
    }
    const localChanged = entry ? localText !== entry.syncedText : Boolean(localText.trim());
    if (localChanged) {
      conflict = true;
      continue;
    }
    const delta = remoteText.length - localText.length;
    if (totalChars + delta > MAX_BOOK_TEXT) {
      conflict = true;
      continue;
    }
    updatedList[idx] = replaceChapterText(updatedList[idx], remoteText);
    totalChars += delta;
    nextChapters[chapterId] = { webChapterId: remote.id, version: remoteVersion, ...(remoteScope ? { scope: remoteScope } : {}), syncedText: remoteText };
    changed = true;
    cursorDirty = true;
  }

  if (changed) {
    const nextDraft = draftWithChapters(draft, updatedList);
    const revision: ManuscriptRevision = {
      id: `revision-webpull-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      memberId: "",
      storyId,
      kind: "version",
      label: "从网页端同步更新",
      savedAt: "",
      sourceFingerprint: currentInfo?.sourceFingerprint || "",
      expectedStoryVersion: story.version,
      draft: nextDraft,
    };
    try {
      await saveStoryRevision(revision, currentInfo?.revisionId || "");
    } catch {
      return { status: conflict ? "conflict" : "offline" };
    }
    saveCursor(storyId, { webRef, chapters: nextChapters });
    return { status: conflict ? "conflict" : "updated" };
  }
  if (cursorDirty) saveCursor(storyId, { webRef, chapters: nextChapters });
  return { status: conflict ? "conflict" : "ok" };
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
  if (existingSynced(state, storyId)) {
    await pullWebWorkUpdates(storyId);
    return { storyId, created: false };
  }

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
