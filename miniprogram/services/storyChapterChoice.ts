/** 目录页历史面板默认看「最近修改的章节」；进入具体章节时仍看当前章节。 */
export interface ChapterChoice { id: string; }
export interface ChapterChoiceRow extends ChapterChoice { label: string; title: string; localOnly?: boolean; }
export interface RecentChapterRecord { chapterId: string; savedAt?: string; }

export function recentChapterKey(scope: string, storyId: string): string {
  return `book-recent-chapter:${scope}:${storyId}`;
}

/**
 * Local signals only, ordered by how recently the chapter was edited:
 * the last chapter the cloud confirmed, then a chapter with an unsaved local
 * draft, then the first chapter as before. No server read and no new button.
 */
export function recentChapterId(chapters: ChapterChoice[], rows: ChapterChoiceRow[],
  saved: RecentChapterRecord | null, activeChapterId = ""): string {
  const exists = (id: string) => !!id && chapters.some(chapter => chapter.id === id);
  if (exists(activeChapterId)) return activeChapterId;
  if (saved && exists(saved.chapterId)) return saved.chapterId;
  const pending = rows.find(row => row.localOnly && exists(row.id));
  return pending?.id || chapters[0]?.id || "";
}

/** 「第 三 章　外婆的院子」— chapter name, never just a number. */
export function chapterChoiceText(row: ChapterChoiceRow | undefined, isCurrentChapter: boolean): string {
  if (!row) return "";
  const name = row.title.trim() || "还没起名字";
  return (isCurrentChapter ? "" : "最近修改 · ") + row.label + "　" + name;
}
