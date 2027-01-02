import { deleteWebWork, webSyncStoryId, workPath, readAccountShelf, sortByRecent, type ShelfSnapshot } from "../../services/webShelf";
import { contributionStoryTitle, memoryAiLabel, MemoryContribution, memoryPool } from "../../domain/biography";
import {
  deleteStoryRemoteFirst,
  loadRoomStateRemoteFirst,
  purgeAllDeletedMemoriesRemoteFirst,
  purgeMemoryRemoteFirst,
  restoreMemoryRemoteFirst,
  restoreStoryRemoteFirst,
  saveCurrentMemberIdLocal,
  stageRoomStateForBook,
  stageRoomStateForRoom,
  takeStagedRoomStateForStories,
  usesCloudStorage,
} from "../../services/roomRepository";
import { recentlyDeletedItems } from "../../services/recentlyDeleted";
import { shelfStoryLabel, storyShelf } from "../../services/storyShelf";
import { loadCurrentStoryId, loadCurrentStoryTitle, saveCurrentStoryId, saveCurrentStoryTitle } from "../../services/storySelection";
import { logLoadError } from "../../services/loadErrorLog";
import { createStoryBook, ensureStoryBooks } from "../../services/storyBooks";
import { sharedReadPath, storySharing, visibleSharedBooks, type SharedBook } from "../../services/storySharing";

import { storyCoverApi } from "../../services/storyCoverService";
import { bookSpineKey, renderBookSpine } from "../../services/bookFrameColor";
import { cachedBookCover } from "../../services/bookCoverCache";

interface StoryRow {
  storyId: string;
  coverImageId: string;
  spineArtUrl: string;
  key: string;
  title: string;
  label: string;
  excerpt: string;
  memoryCount: number;
  bookTitle: string;
  writingMode: "objective" | "creative";
  chapterCount: number;
  manuscriptMemberId: string;
  web?: boolean;
  shared?: boolean;
  sharedFamilyId?: string;
  sharedStoryId?: string;
  updatedAt?: string;
}

interface DeletedStoryRow { key: string; title: string; deletedLabel: string; }
interface DeletedItemRow { type: "story" | "memory"; id: string; title: string; deletedLabel: string; }

function deletedLabel(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "已删除" : `${date.getMonth() + 1}月${date.getDate()}日删除`;
}

/**
 * 人生之书：你所有的故事。书就是故事——同名的记忆是一个故事，以前每个档案整理好的
 * 书稿也是一个故事。点击书籍直接打开书稿；专用记忆入口保留素材管理。
 */
Page({
  spineRefreshId: 0,
  longPressedAt: 0,
  webStale: true,
  webSnapshot: undefined as ShelfSnapshot | undefined,
  sharedStale: true,
  sharedBooks: [] as SharedBook[],
  onHide() {
    this.spineRefreshId++;
    this.webStale = true;
    this.sharedStale = true;
    this.sharedBooks = [];
    if (this.data.stories.some(row => row.web || row.shared)) {
      this.setData({ stories: this.data.stories.filter(row => !row.web && !row.shared) });
    }
  },
  onUnload() { this.spineRefreshId++; },
  roomSnapshot: undefined as Awaited<ReturnType<typeof loadRoomStateRemoteFirst>> | undefined,
  data: {
    webError: false,
    stories: [] as StoryRow[],
    deletedStories: [] as DeletedStoryRow[],
    managingBooks: false,
    deletingStoryKey: "",
    trashOpen: false,
    trashLoading: false,
    deletedItems: [] as DeletedItemRow[],
    deletedMemoryCount: 0,
    selectedKey: "", selectedTitle: "", selectedBookTitle: "", selectedWritingMode: "objective" as "objective" | "creative",
    memories: [] as Array<MemoryContribution & { aiLabel: string }>, ungroupedCount: 0, loadError: "",
    createOpen: false, createTitle: "", createMode: "objective" as "objective" | "creative",
    createMemories: [] as Array<MemoryContribution & { checked: boolean }>, creating: false, pendingMigrationCount: 0,
  },
  openCreateOnShow: false,
  /** 从首页书封点进来时，直接停在那个故事上。 */
  onLoad(options: { key?: string; create?: string } = {}) {
    this.openCreateOnShow = options.create === "1";
    if (options.key) try { this.setData({ selectedKey: decodeURIComponent(options.key) }); } catch { /* 显示全部故事 */ }
  },

  onShow() {
    this.webStale = true;
    this.sharedStale = true;
    const staged = takeStagedRoomStateForStories();
    // Keep the visible snapshot usable while a return visit refreshes it.
    void this.refresh(staged).then(() => { if (this.openCreateOnShow) { this.openCreateOnShow = false; this.openCreate(); } }).catch((error) => { logLoadError("stories", error); this.setData({ loadError: "故事暂时未加载成功，请重试。" }); });
  },
  async refresh(nextState?: Awaited<ReturnType<typeof loadRoomStateRemoteFirst>>) {
    const refreshId = ++this.spineRefreshId;
    const state = nextState ?? (this.data.trashOpen ? await loadRoomStateRemoteFirst() : usesCloudStorage() ? await ensureStoryBooks() : await loadRoomStateRemoteFirst());
    if (refreshId !== this.spineRefreshId) return;
    this.roomSnapshot = state;
    const pool = memoryPool(state.contributions);
    const byId = new Map(pool.map(memory => [memory.id, memory]));
    const shelf = storyShelf(state);
    const covers = new Map((state.stories ?? []).map(story => [story.id, story.coverImageId || ""]));
    const selected = shelf.find(story => story.key === this.data.selectedKey);
    // Read web works and accepted shared books concurrently once per visit.
    const tasks: Array<Promise<void>> = [];
    if (this.webStale) {
      tasks.push(readAccountShelf(this.webSnapshot).then(({ failed, snapshot }) => {
        if (refreshId !== this.spineRefreshId) return;
        this.webStale = false;
        this.webSnapshot = snapshot;
        this.setData({ webError: failed });
      }));
    }
    if (this.sharedStale) {
      tasks.push(storySharing.homeFeed().then((feed) => {
        if (refreshId !== this.spineRefreshId) return;
        this.sharedBooks = feed.sharedBooks;
        this.sharedStale = false;
      }).catch((error) => {
        if (refreshId !== this.spineRefreshId) return;
        this.sharedBooks = [];
        this.sharedStale = false;
        logLoadError("stories-shared", error);
      }));
    }
    if (tasks.length) {
      await Promise.all(tasks);
      if (refreshId !== this.spineRefreshId) return;
    }
    const web = this.webSnapshot?.books ?? [];
    const nativeRows = shelf.map(story => ({
        storyId: story.storyId || "",
        coverImageId: covers.get(story.storyId || "") || "",
        spineArtUrl: story.storyId && covers.get(story.storyId)
          ? cachedBookCover(bookSpineKey(story.storyId, covers.get(story.storyId)!)) : "",
        key: story.key, title: story.title, label: shelfStoryLabel(story), excerpt: story.excerpt,
        memoryCount: story.memoryIds.length, bookTitle: story.bookTitle || story.title,
        writingMode: story.writingMode || "objective", chapterCount: story.chapterCount,
        manuscriptMemberId: story.manuscriptMemberId ?? "",
        web: false, updatedAt: story.latestAt || "",
      }));
    const nativeIds = new Set(nativeRows.map(row => row.storyId).filter(Boolean));
    const webRows = web.filter(book => !nativeIds.has(webSyncStoryId(book.ref))).map(book => ({
        storyId: "", coverImageId: "", spineArtUrl: "", key: book.ref, title: book.title, label: "网页作品", excerpt: "",
        memoryCount: 0, bookTitle: book.title, writingMode: "objective" as const, chapterCount: 0,
        manuscriptMemberId: "", web: true, updatedAt: book.updatedAt,
      }));
    const sharedRows: StoryRow[] = visibleSharedBooks(this.sharedBooks, state.stories).map(book => ({
        storyId: "", coverImageId: "", spineArtUrl: "", key: `shared:${book.id}`, title: book.title,
        label: `${book.ownerName}分享 · ${book.chapterCount} 章`, excerpt: "",
        memoryCount: 0, bookTitle: book.title, writingMode: "objective" as const, chapterCount: book.chapterCount,
        manuscriptMemberId: "", shared: true, sharedFamilyId: book.familyId, sharedStoryId: book.storyId,
        updatedAt: book.updatedAt || "",
      }));
    this.setData({
      stories: sortByRecent([...nativeRows, ...webRows, ...sharedRows], row => row.updatedAt ?? ""),
      deletedStories: (state.deletedStories ?? []).map((story) => ({
        key: story.key, title: story.title, deletedLabel: deletedLabel(story.deletedAt),
      })),
      deletedItems: recentlyDeletedItems(state).map((item) => ({
        type: item.type, id: item.id, title: item.title,
        deletedLabel: `${item.type === "story" ? "故事" : "记忆"} · ${deletedLabel(item.deletedAt)}`,
      })),
      deletedMemoryCount: state.contributions.filter((memory) => memory.deletedAt).length,
      // 故事在别处被改名或删掉时，回到故事列表。
      selectedKey: selected?.key ?? "",
      selectedTitle: selected?.title ?? "",
      selectedBookTitle: selected?.bookTitle ?? "",
      selectedWritingMode: selected?.writingMode ?? "objective",
      memories: selected
        ? selected.memoryIds.map(id => byId.get(id)).filter((memory): memory is MemoryContribution => Boolean(memory))
          .map(memory => ({ ...memory, aiLabel: memoryAiLabel(memory) }))
        : [],
      ungroupedCount: pool.filter(memory => !contributionStoryTitle(memory)).length,
      pendingMigrationCount: (state.storyMigration?.pending ?? []).filter(item => !item.resolvedStoryId).length,
      loadError: "",
    }, () => { void this.loadSpineArt(refreshId); });
  },
  async loadSpineArt(refreshId: number) {
    // Paint the shelf immediately; fill derivatives in the background, with bounded I/O.
    for (const row of this.data.stories) {
      if (refreshId !== this.spineRefreshId) return;
      if (!row.storyId || !row.coverImageId || row.spineArtUrl) continue;
      try {
        const url = await storyCoverApi.resolveUrl(row.storyId, row.coverImageId);
        if (refreshId !== this.spineRefreshId) return;
        if (!url) continue;
        const spineArtUrl = await renderBookSpine(this, url, bookSpineKey(row.storyId, row.coverImageId));
        if (refreshId !== this.spineRefreshId) return;
        const index = this.data.stories.findIndex(item => item.key === row.key && item.coverImageId === row.coverImageId);
        if (index >= 0) this.setData({ [`stories[${index}].spineArtUrl`]: spineArtUrl });
      } catch (error) { logLoadError("stories-spine", error); }
    }
  },
  async openStoryByRow(row: StoryRow) {
    if (row.shared && row.sharedFamilyId && row.sharedStoryId) {
      wx.navigateTo({ url: sharedReadPath(row.sharedFamilyId, row.sharedStoryId) });
      return;
    }
    if (row.web) { wx.navigateTo({ url: workPath(row.key) }); return; }
    if (row.storyId) { this.openManuscript(row.storyId); return; }
    if (row.manuscriptMemberId) { this.openLegacyManuscript(row.manuscriptMemberId); return; }
    this.setData({ selectedKey: row.key });
    await this.refresh(this.roomSnapshot).catch((error) => { logLoadError("stories", error); this.setData({ loadError: "故事暂时未加载成功，请重试。" }); });
  },
  async openStory(event: { currentTarget: { dataset: { key: string } } }) {
    if (Date.now() - this.longPressedAt < 500) return;
    const row = this.data.stories.find(story => story.key === event.currentTarget.dataset.key);
    if (!row) return;
    await this.openStoryByRow(row);
  },
  openBookMenu(event: { currentTarget: { dataset: { key?: string } } }) {
    this.longPressedAt = Date.now();
    const key = event?.currentTarget?.dataset?.key;
    const row = key ? this.data.stories.find(story => story.key === key) : undefined;
    if (!row || this.data.deletingStoryKey) return;
    if (row.shared) {
      wx.showActionSheet({
        itemList: ["打开亲友故事"],
        success: ({ tapIndex }) => { if (tapIndex === 0) void this.openStoryByRow(row); },
      });
      return;
    }
    const itemList = row.web ? ["打开本书", "查看成片", "删除网页作品"] : ["打开本书", "删除这本书"];
    wx.showActionSheet({
      itemList,
      success: ({ tapIndex }) => {
        if (tapIndex === 0) { void this.openStoryByRow(row); return; }
        if (row.web && tapIndex === 1) { wx.navigateTo({ url: workPath(row.key, "media") }); return; }
        if ((row.web && tapIndex === 2) || (!row.web && tapIndex === 1)) {
          void this.deleteSelectedStory({ currentTarget: { dataset: { key: row.key } } });
        }
      },
    });
  },
  openManuscript(storyId: string) {
    saveCurrentStoryId(storyId);
    stageRoomStateForBook(this.roomSnapshot);
    wx.navigateTo({ url: "/pages/book/book?storyId=" + encodeURIComponent(storyId) });
  },
  openLegacyManuscript(memberId: string) {
    saveCurrentStoryId("");
    saveCurrentMemberIdLocal(memberId);
    stageRoomStateForBook(this.roomSnapshot);
    wx.navigateTo({ url: "/pages/book/book?memberId=" + encodeURIComponent(memberId) });
  },
  openSelectedManuscript() { this.openManuscript(this.data.selectedKey); },
  backToStories() { this.setData({ selectedKey: "", selectedTitle: "", selectedBookTitle: "", memories: [] }); },
  toggleBookManagement() {
    if (!this.data.deletingStoryKey) this.setData({ managingBooks: !this.data.managingBooks });
  },
  deleteSelectedStory(event?: { currentTarget: { dataset: { key?: string } } }) {
    const requestedKey = event?.currentTarget.dataset.key;
    const row = requestedKey ? this.data.stories.find(story => story.key === requestedKey) : undefined;
    if (requestedKey && !row) return Promise.resolve();
    if (row?.shared) return Promise.resolve();
    const key = row?.key || this.data.selectedKey;
    const title = row?.title || this.data.selectedTitle;
    const displayTitle = row?.bookTitle || this.data.selectedBookTitle || title;
    if (!key || !title || this.data.deletingStoryKey) return Promise.resolve();
    this.setData({ deletingStoryKey: key });
    const isWeb = Boolean(row?.web);
    return new Promise<void>((resolve) => wx.showModal({
      title: `删除「${displayTitle}」？`,
      content: isWeb
        ? "这是网页作品，删除后会从网页端和书架永久移除，无法从「最近删除」恢复。"
        : "故事会进入最近删除；原始记忆和书稿版本都会保留，恢复后原样回来。",
      confirmText: isWeb ? "永久删除" : "删除",
      confirmColor: "#c75245",
      success: async (result) => {
        if (!result.confirm) { this.setData({ deletingStoryKey: "" }); resolve(); return; }
        try {
          if (isWeb) {
            await deleteWebWork(key);
            if (this.webSnapshot) {
              this.webSnapshot = { ...this.webSnapshot, books: this.webSnapshot.books.filter(book => book.ref !== key) };
            }
            this.webStale = false;
            await this.refresh(this.roomSnapshot);
            this.webStale = true;
            wx.showToast({ title: "已删除网页作品", icon: "none" });
          } else {
            const state = await deleteStoryRemoteFirst(key, title);
            if (loadCurrentStoryId() === key) saveCurrentStoryId("");
            if (loadCurrentStoryTitle() === title) saveCurrentStoryTitle("");
            this.backToStories();
            await this.refresh(state);
            wx.showToast({ title: "已放进最近删除", icon: "none" });
          }
        } catch (error) {
          wx.showToast({ title: error instanceof Error ? error.message : "删除没有完成，请重试", icon: "none" });
        }
        this.setData({ deletingStoryKey: "" });
        resolve();
      },
      fail: () => { this.setData({ deletingStoryKey: "" }); resolve(); },
    }));
  },
  async restoreStory(event: { currentTarget: { dataset: { key: string } } }) {
    try {
      await restoreStoryRemoteFirst(event.currentTarget.dataset.key);
      await this.refresh();
      wx.showToast({ title: "已恢复", icon: "none" });
    } catch (error) {
      wx.showToast({ title: error instanceof Error ? error.message : "恢复没有完成，请重试", icon: "none" });
    }
  },
  async openTrash() {
    if (this.data.trashLoading) return;
    this.setData({ trashLoading: true });
    try {
      // Shelf projections exclude deleted records. Read them only on demand.
      await this.refresh(await loadRoomStateRemoteFirst());
      this.setData({ trashOpen: true });
    } catch (error) {
      wx.showToast({title: "最近删除暂未加载，请重试", icon: "none"});
    } finally { this.setData({trashLoading: false}); }
  },
  /** 最近删除里的一行：故事按 key 恢复，记忆按 id 恢复。 */
  async restoreItem(event: { currentTarget: { dataset: { type: "story" | "memory"; id: string } } }) {
    const { type, id } = event.currentTarget.dataset;
    try {
      if (type === "story") await restoreStoryRemoteFirst(id);
      else await restoreMemoryRemoteFirst(id);
      await this.refresh();
      wx.showToast({ title: "已恢复", icon: "none" });
    } catch (error) {
      wx.showToast({ title: error instanceof Error ? error.message : "恢复没有完成，请重试", icon: "none" });
    }
  },
  /** 永久删除一段记忆：真删，不能恢复，所以先问一句。故事没有永久删除。 */
  purgeItem(event: { currentTarget: { dataset: { id: string; title: string } } }) {
    const { id, title } = event.currentTarget.dataset;
    wx.showModal({
      title: "永久删除",
      content: `「${title}」会被永久删掉，不能再恢复。确定吗？`,
      confirmText: "永久删除",
      confirmColor: "#b4503c",
      success: async (result) => {
        if (!result.confirm) return;
        try {
          await purgeMemoryRemoteFirst(id);
          await this.refresh();
          wx.showToast({ title: "已永久删除", icon: "none" });
        } catch (error) {
          wx.showToast({ title: error instanceof Error ? error.message : "删除没有完成，请重试", icon: "none" });
        }
      },
    });
  },
  /** 一键清空：最近删除里的记忆全部永久删掉；删掉的故事留着，仍可恢复。 */
  purgeAll() {
    const count = this.data.deletedMemoryCount;
    if (!count) return;
    wx.showModal({
      title: "清空已删除的记忆",
      content: `最近删除里的 ${count} 段记忆会被永久删掉，不能再恢复。删掉的故事不受影响。`,
      confirmText: "全部清空",
      confirmColor: "#b4503c",
      success: async (result) => {
        if (!result.confirm) return;
        try {
          await purgeAllDeletedMemoriesRemoteFirst();
          await this.refresh();
          wx.showToast({ title: "已清空", icon: "none" });
        } catch (error) {
          wx.showToast({ title: error instanceof Error ? error.message : "清空没有完成，请重试", icon: "none" });
        }
      },
    });
  },
  closeTrash() { this.setData({ trashOpen: false }); },
  /** 点弹层里的内容不关，点弹层外的空白才关。 */
  keepTrashOpen() {},
  retryLoad() { this.onShow(); },
  editMemory(event: { currentTarget: { dataset: { id: string } } }) {
    wx.navigateTo({ url: "/pages/archive/archive?id=" + encodeURIComponent(event.currentTarget.dataset.id) });
  },
  continueStory() {
    const query = this.data.selectedKey.startsWith("story-")
      ? "storyId=" + encodeURIComponent(this.data.selectedKey)
      : "storyTitle=" + encodeURIComponent(this.data.selectedTitle);
    wx.navigateTo({ url: "/pages/interview/interview?memoryType=memoir&" + query });
  },
  openMemories() { wx.navigateTo({ url: "/pages/archive/archive" }); },
  openMigration() { wx.navigateTo({ url: "/pages/story-migration/story-migration" }); },
  async openCreate() {
    try {
      const state = this.roomSnapshot ?? await loadRoomStateRemoteFirst({ view: 'home' });
      const selected = new Set(this.data.createMemories.filter(memory => memory.checked).map(memory => memory.id));
      this.setData({
        createOpen: true,
        createMemories: memoryPool(state.contributions).map(memory => ({ ...memory, checked: selected.has(memory.id) })),
      });
    } catch (error) {
      wx.showToast({ title: error instanceof Error ? error.message : "新建故事暂时打不开，请重试", icon: "none" });
    }
  },
  closeCreate() { if (!this.data.creating) this.setData({ createOpen: false }); },
  keepCreateOpen() {},
  onCreateTitle(event: WechatMiniprogram.Input) { this.setData({ createTitle: event.detail.value }); },
  onCreateMode(event: { detail: { value: "objective" | "creative" } }) { this.setData({ createMode: event.detail.value }); },
  onCreateMemories(event: { detail: { value: string[] } }) {
    const selected = new Set(event.detail.value);
    this.setData({ createMemories: this.data.createMemories.map(memory => ({ ...memory, checked: selected.has(memory.id) })) });
  },
  async createBook() {
    const title = this.data.createTitle.trim();
    if (!title || this.data.creating) { if (!title) wx.showToast({ title: "请先给故事起个名字", icon: "none" }); return; }
    this.setData({ creating: true });
    try {
      const memoryIds = this.data.createMemories.filter(memory => memory.checked).map(memory => memory.id);
      const { story, state } = await createStoryBook({
        title, writingMode: this.data.createMode,
        memoryIds,
      });
      saveCurrentStoryId(story.id);
      stageRoomStateForBook(state);
      this.setData({ createOpen: false, createTitle: "", createMode: "objective", createMemories: [] });
      const organizeQuery = memoryIds.length ? "&memoryIds=" + memoryIds.map(encodeURIComponent).join(",") : "";
      wx.navigateTo({ url: "/pages/book/book?storyId=" + encodeURIComponent(story.id) + organizeQuery });
    } catch (error) {
      wx.showToast({ title: error instanceof Error ? error.message : "创建失败，请重试", icon: "none" });
    } finally { this.setData({ creating: false }); }
  },
  openMemoryHome() {
    stageRoomStateForRoom(this.roomSnapshot);
    wx.reLaunch({ url: "/pages/room/room" });
  },
  onShareAppMessage() { return { title: "拾光家忆｜把重要的故事慢慢写下来", path: "/pages/index/index" }; },
  onShareTimeline() { return { title: "拾光家忆｜把重要的故事慢慢写下来" }; },
});
