const CURRENT_STORY_KEY = "shiguang-current-story-v1";
const CURRENT_STORY_ID_KEY = 'shiguang-current-story-id-v1';
export function loadCurrentStoryId(): string { return wx.getStorageSync<string>(CURRENT_STORY_ID_KEY) || ''; }
export function saveCurrentStoryId(id:string): void { wx.setStorageSync(CURRENT_STORY_ID_KEY,id); }
export function clearCurrentStoryId(): void { wx.setStorageSync(CURRENT_STORY_ID_KEY, ''); }

/**
 * A locally cached "current story" can outlive its cloud book (deleted, or a
 * legacy book that the current state projection no longer returns). Only the
 * local cache is allowed to fall back: an explicit link/storyId must still fail
 * loudly so we never silently open a different book than the one requested.
 */
export function resolveAvailableStoryId(
  candidate: string,
  stories: ReadonlyArray<{ id: string; deletedAt?: string }>,
  explicit: boolean,
): { storyId: string; stale: boolean } {
  if (!candidate.startsWith('story-')) return { storyId: candidate, stale: false };
  if (stories.some(story => story.id === candidate && !story.deletedAt)) return { storyId: candidate, stale: false };
  if (explicit) throw new Error('这本故事书已不可用，请返回书架');
  return { storyId: '', stale: true };
}

/** "" means an ungrouped conversation; undefined means no explicit choice yet. */
export function loadCurrentStoryTitle(): string | undefined {
  try {
    const stored = wx.getStorageSync<{ title?: unknown }>(CURRENT_STORY_KEY);
    return stored && typeof stored.title === "string" ? stored.title : undefined;
  } catch {
    return undefined;
  }
}

export function saveCurrentStoryTitle(title: string): void {
  try {
    wx.setStorageSync(CURRENT_STORY_KEY, { title });
  } catch {
    // This only controls which story appears first next time.
  }
}
