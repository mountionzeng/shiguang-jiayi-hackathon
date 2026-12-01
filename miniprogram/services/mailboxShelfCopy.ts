import type { FamilyRoomState, ManuscriptRevision } from "../domain/biography";
import { current } from "../domain/storyBookCore";
import { receivedBookId, type FilmShot } from "./bookFilm";
import { draftWithChapters, MAX_BOOK_TEXT, MAX_CHAPTERS } from "./chapters";
import { usesCloudStorage } from "./roomRepository";
import { ensureStoryBooks, storyCommand } from "./storyBooks";

type ReceivedBook = {
  storyId: string; title: string;
  chapters: Array<{ title: string; text: string }>;
  shotRanges: FilmShot[];
};
export { receivedBookId } from "./bookFilm";

function sectionsFor(book: ReceivedBook) {
  if (book.chapters.length) return book.chapters;
  if (!book.shotRanges.length) return [{ title: "正文", text: "" }];
  const text = book.shotRanges.map(shot => {
    const timing = `${shot.startMs / 1000}–${shot.endMs / 1000} 秒`;
    return `第 ${shot.shotNo} 镜（${timing}）${shot.description ? "　" + shot.description : ""}`;
  }).join("\n");
  return [{ title: "成片分镜", text }];
}

function existingBook(state: FamilyRoomState, storyId: string) {
  const story = state.stories?.find(item => item.id === storyId);
  if (story?.deletedAt) throw new Error("这份副本在最近删除中，可从书架恢复。");
  return story && current(state, storyId).draft ? story : undefined;
}

export async function saveMailboxBook(id: string, token: string) {
  if (!usesCloudStorage()) throw new Error("请先连接当前微信账号的云书架，再保存故事。");
  const reply = await wx.cloud.callFunction({ name: "drinkingTimeBridge",
    data: { action: "mailboxReceiveBook", id, ...(token ? { token } : {}) }
  }).catch(() => { throw new Error("无法读取这份邀请，请重试或请好友重新邀请。"); });
  const book = reply.result as ReceivedBook | undefined;
  if (!book || !receivedBookId(book.storyId) || !book.storyId.startsWith(`story-received-${id}-`) ||
      typeof book.title !== "string" || !Array.isArray(book.chapters) || !Array.isArray(book.shotRanges))
    throw new Error("当前邀请无法保存故事，请好友发送「邀请一起完成」。");
  const state = await ensureStoryBooks();
  if (existingBook(state, book.storyId)) return book.storyId;
  const sections = sectionsFor(book);
  if (sections.length > MAX_CHAPTERS || sections.some(c => c.title.length > 40) ||
      sections.reduce((n, c) => n + c.text.length, 0) > MAX_BOOK_TEXT)
    throw new Error("分享内容超出小程序书稿容量，请好友减少章节后再分享。");
  const names = new Set(state.stories?.filter(s => !s.deletedAt).map(s => s.title));
  const originalTitle = book.title.trim() || "好友的故事";
  let title = originalTitle.slice(0, 40);
  for (let n = 1; names.has(title); n++) {
    const suffix = n === 1 ? "（副本）" : `（副本 ${n}）`;
    title = originalTitle.slice(0, 40 - suffix.length) + suffix;
  }
  const draft = draftWithChapters({ title: originalTitle.slice(0, 80), paragraphs: [], sourceCount: 0, generatedAt: "", generationMode: "local-demo" },
    sections.map((section, index) => ({ id: `chapter-received-${index + 1}`, title: section.title,
      memoryIds: [], content: [{ text: section.text }], handEdited: true })));
  const revision: ManuscriptRevision = { id: "revision-" + book.storyId, memberId: "", storyId: book.storyId,
    kind: "version", label: "从好友分享保存", savedAt: "", sourceFingerprint: "", draft };
  let saved: FamilyRoomState;
  try {
    saved = await storyCommand({ action: "create", storyId: book.storyId, title, writingMode: "creative",
      memoryIds: [], revision, requestId: book.storyId }, { view: "home" });
  } catch (error) {
    // The first write may already have committed on another device or before a lost reply.
    const latest = await ensureStoryBooks().catch(() => undefined);
    if (latest && existingBook(latest, book.storyId)) return book.storyId;
    throw error;
  }
  if (!existingBook(saved, book.storyId)) throw new Error("还没有从你的书架读回副本，请重试。");
  return book.storyId;
}
