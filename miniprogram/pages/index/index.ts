import { deleteWebWork, webRefOf, webSyncStoryId, workPath, readAccountShelf, sortByRecent, type ShelfSnapshot } from "../../services/webShelf";
import { loadAccountActivity, type AccountActivity } from '../../services/accountActivity';
import { loadCurrentAccount } from '../../services/accountService';
import { sharedReadPath, storySharing, type FriendLetter, type SharedBook } from '../../services/storySharing';
import {dailyQuestionAvailable, dailyQuestionCache, dailyFailureText, generateDailyQuestion} from "../../services/dailyQuestion";
import {homeReturnNotice, loadPendingReturns} from "../../services/storyReturnsInbox";
import {hasAiConsent, requestAiConsent} from "../../services/aiConsent";
import { storyCoverApi } from "../../services/storyCoverService";
import { bookCoverKey, renderBookCover } from "../../services/bookFrameColor";
import { hasUnreadBookUpdate, ownedBookVideoPath, readReceivedBook, receivedBookId, sharedBookCoverUrl } from "../../services/bookFilm";
import { bookCoverExists, cachedBookCover } from "../../services/bookCoverCache";
import {
  accountOwner,
  contributionRelatedMemberIds,
  contributionStoryTitle,
  FamilyRoomState,
  isActiveMember,
  MemoryContribution,
  memoryPool,
} from "../../domain/biography";
import {
  FOLLOW_UP_LABEL,
  InterviewDimension,
  nextInterviewPrompt,
  pickInterviewQuestion,
  sharedQuestionSeed,
} from "../../domain/interview";
import {
  deleteStoryRemoteFirst,
  loadCurrentMemberRemoteFirst,
  loadRoomStateRemoteFirst,
  saveCurrentMemberIdLocal,
  stageRoomStateForBook,
  stageRoomStateForRoom,
  stageRoomStateForStories,
} from "../../services/roomRepository";
import { ShelfStory, shelfStoryLabel, storyShelf } from "../../services/storyShelf";
import { stageBookPeople } from "../../services/bookPeopleEntry";
import { bookmarkDateParts } from "../../services/memoryDates";
import { loadCurrentStoryId, loadCurrentStoryTitle, saveCurrentStoryId, saveCurrentStoryTitle } from "../../services/storySelection";
import { logLoadError } from "../../services/loadErrorLog";

interface RecentStoryView {
  id: string;
  title: string;
  excerpt: string;
  dateLabel: string;
  dateParts: string[];
  countLabel: string;
  storyTitle: string;
}

interface StoryOptionView {
  key: string;
  title: string;
  displayTitle: string;
  label: string;
  avatarText: string;
  selected: boolean;
}

interface BookSlideView {
  key: string;
  title: string;
  subtitle: string;
  storyTitle: string;
  storyKey: string;
  storyId: string;
  manuscriptMemberId: string;
  coverImageId: string;
  coverUrl: string;
  bookArtUrl?: string;
  sharedCoverUrl?: string;
  hasSourceUpdate?: boolean;
  sharedFamilyId?: string;
  sharedStoryId?: string;
  web?: boolean;
  updatedAt?: string;
  memoryCount: number;
  chapterCount: number;
  peopleCount: number;
}

interface RecommendedQuestionView {
  dimension: InterviewDimension;
  label: string;
  context: string;
  text: string;
  sourceId: string;
  storyTitle: string;
}

const RECOMMENDATION_DIMENSIONS: InterviewDimension[] = [
  "person",
  "time",
  "place",
  "event",
  "feeling",
];


function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/**
 * 首页只展示最近聊过的故事，不承担书稿、权限或成员管理。
 * 同名故事聚合成一项；未命名片段聚合成一个可以继续聊的入口。
 */
function recentStoriesFor(
  contributions: MemoryContribution[],
): RecentStoryView[] {
  const groups = new Map<string, RecentStoryView & { count: number }>();

  contributions
    .slice()
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .forEach((contribution) => {
      const storyTitle = contributionStoryTitle(contribution);
      const key = storyTitle ? `story:${storyTitle}` : "unorganized";
      const existing = groups.get(key);

      if (existing) {
        existing.count += 1;
        existing.countLabel = `已聊 ${existing.count} 段`;
        return;
      }

      groups.set(key, {
        id: contribution.id,
        title: storyTitle || "还没取名的片段",
        excerpt: contribution.text,
        dateLabel: formatDate(contribution.createdAt),
        dateParts: bookmarkDateParts(contribution.createdAt),
        countLabel: "已聊 1 段",
        storyTitle,
        count: 1,
      });
    });

  return Array.from(groups.values())
    .slice(0, 3)
    .map(({ count: _count, ...story }) => story);
}

/** 「换一个故事聊」的列表；刚起好名字、还没聊出记忆的故事也要能选回来。 */
function storyOptionsFor(shelf: ShelfStory[], currentTitle: string): StoryOptionView[] {
  const options = shelf.map((story) => ({
    key: story.key,
    title: story.title,
    displayTitle: story.bookTitle || story.title,
    label: shelfStoryLabel(story),
    avatarText: Array.from(story.bookTitle || story.title)[0] ?? "故",
    selected: story.title === currentTitle,
  }));
  if (currentTitle && !options.some((option) => option.selected)) {
    options.unshift({
      key: `new:${currentTitle}`,
      title: currentTitle,
      displayTitle: currentTitle,
      label: "还没开始聊",
      avatarText: Array.from(currentTitle)[0] ?? "故",
      selected: true,
    });
  }
  return options;
}

function peopleCountFor(memories: MemoryContribution[], activeMemberIds: Set<string>): number {
  const people = new Set<string>();
  memories.forEach((memory) => {
    contributionRelatedMemberIds(memory).forEach((memberId) => {
      if (activeMemberIds.has(memberId)) people.add(memberId);
    });
  });
  return people.size;
}

function bookSlidesFor(input: {
  shelf: ShelfStory[];
  pool: MemoryContribution[];
  currentTitle: string;
  activeMemberIds: Set<string>;
  stories: FamilyRoomState["stories"];
  looseMemories: MemoryContribution[];
}): BookSlideView[] {
  const memoriesById = new Map(input.pool.map((memory) => [memory.id, memory]));
  const storyRecords = new Map((input.stories ?? []).filter((story) => !story.deletedAt).map((story) => [story.id, story]));
  const slides = input.shelf.map((story): BookSlideView => {
    const memories = story.memoryIds.map((id) => memoriesById.get(id)).filter((memory): memory is MemoryContribution => Boolean(memory));
    const coverStory = story.storyId ? storyRecords.get(story.storyId) : undefined;
    return {
      key: story.key,
      title: story.bookTitle || story.title,
      subtitle: story.chapterCount ? `已整理 ${story.chapterCount} 章` : (story.memoryIds.length ? "还没整理成章节" : "还没开始聊"),
      storyTitle: story.title,
      storyKey: story.key,
      storyId: story.storyId ?? "",
      manuscriptMemberId: story.manuscriptMemberId ?? "",
      coverImageId: story.coverImageId ?? coverStory?.coverImageId ?? "",
      coverUrl: "",
      updatedAt: story.latestAt || "",
      memoryCount: story.memoryIds.length,
      chapterCount: story.chapterCount,
      peopleCount: coverStory?.participantCount ?? Math.max(peopleCountFor(memories, input.activeMemberIds), coverStory?.sourcePeopleCount ?? 0),
    };
  });

  if (input.currentTitle && !slides.some((slide) => slide.storyTitle === input.currentTitle)) {
    slides.unshift({
      key: `new:${input.currentTitle}`,
      title: input.currentTitle,
      subtitle: "还没开始聊",
      storyTitle: input.currentTitle,
      storyKey: "",
      storyId: "",
      manuscriptMemberId: "",
      coverImageId: "",
      coverUrl: "",
      memoryCount: 0,
      chapterCount: 0,
      peopleCount: 0,
    });
  }

  if (!slides.length || !input.currentTitle) {
    slides.unshift({
      key: "loose",
      title: "先随便聊聊",
      subtitle: input.looseMemories.length ? "还没放进故事的记忆" : "先说一句，聊完再放进故事",
      storyTitle: "",
      storyKey: "",
      storyId: "",
      manuscriptMemberId: "",
      coverImageId: "",
      coverUrl: "",
      memoryCount: input.looseMemories.length,
      chapterCount: 0,
      peopleCount: peopleCountFor(input.looseMemories, input.activeMemberIds),
    });
  }

  return slides;
}

function sharedBookSlides(books: SharedBook[]): BookSlideView[] {
  return books.map((book) => ({
    key: `shared:${book.id}`,
    title: book.title,
    subtitle: `${book.ownerName}分享 · ${book.chapterCount} 章`,
    storyTitle: "",
    storyKey: "",
    storyId: "",
    sharedFamilyId: book.familyId,
    sharedStoryId: book.storyId,
    manuscriptMemberId: "",
    coverImageId: "",
    coverUrl: "",
    memoryCount: 0,
    chapterCount: book.chapterCount,
    peopleCount: 0,
  }));
}

function mergeBookSlides(owned: BookSlideView[], shared: BookSlideView[]): BookSlideView[] {
  const onlyEmptyLoose = owned.length === 1 && owned[0].key === "loose" && owned[0].memoryCount === 0;
  if (shared.some(slide => slide.web)) {
    // 全部作品按最近修改时间混排，不区分来源；空的临时本子留在最后。
    const empty = onlyEmptyLoose ? owned : [];
    return [...sortByRecent([...(onlyEmptyLoose ? [] : owned), ...shared], slide => slide.updatedAt ?? ""), ...empty];
  }
  return onlyEmptyLoose && shared.length ? [...shared, ...owned] : [...owned, ...shared];
}

function receivedSourceKeys(stories?: FamilyRoomState["stories"]): Set<string> {
  const keys = new Set<string>();
  for (const story of stories ?? []) {
    if (story.deletedAt) continue;
    for (const src of story.receivedSources ?? []) {
      if (src.sourceFamilyId && src.sourceStoryId) keys.add(`${src.sourceFamilyId}:${src.sourceStoryId}`);
    }
  }
  return keys;
}

function visibleSharedBooks(books: SharedBook[], stories?: FamilyRoomState["stories"]): SharedBook[] {
  const copied = receivedSourceKeys(stories);
  return copied.size ? books.filter(book => !copied.has(book.id)) : books;
}

function prioritizeFriendLetters(letters: FriendLetter[], slide?: BookSlideView, stories?: FamilyRoomState["stories"]): FriendLetter[] {
  if (!slide || letters.length < 2) return letters;
  const matchedSources = new Set<string>();
  if (slide.sharedFamilyId && slide.sharedStoryId) matchedSources.add(`${slide.sharedFamilyId}:${slide.sharedStoryId}`);
  if (slide.storyId) {
    const owned = (stories ?? []).find(story => story.id === slide.storyId && !story.deletedAt);
    for (const src of owned?.receivedSources ?? []) {
      if (src.sourceFamilyId && src.sourceStoryId) matchedSources.add(`${src.sourceFamilyId}:${src.sourceStoryId}`);
    }
  }
  const matches = (letter: FriendLetter) => matchedSources.has(`${letter.familyId}:${letter.storyId}`)
    || (Boolean(slide.storyId) && letter.storyId === slide.storyId);
  return [...letters.filter(matches), ...letters.filter((letter) => !matches(letter))];
}

function isProtectedMemory(memory?: MemoryContribution): boolean {
  return Boolean(memory?.sourcePolicyRequired || memory?.id?.startsWith("memory-copy-"));
}

function latestContribution(
  contributions: MemoryContribution[],
): MemoryContribution | undefined {
  return contributions
    .slice()
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
}

function compactContext(contribution: MemoryContribution): string {
  const storyTitle = contributionStoryTitle(contribution);
  const seed = storyTitle || contribution.summary || contribution.title || contribution.text;
  const cleaned = seed.replace(/\s+/g, "");
  const clipped = cleaned.length > 16 ? `${cleaned.slice(0, 16)}...` : cleaned;
  return clipped ? `关于${clipped}` : "关于刚刚那段记忆";
}

function recommendedQuestionFor(
  contribution: MemoryContribution | undefined,
  offset: number,
): RecommendedQuestionView | undefined {
  if (!contribution) return undefined;

  const askedDimensions = RECOMMENDATION_DIMENSIONS.slice(
    0,
    offset % RECOMMENDATION_DIMENSIONS.length,
  );
  const prompt = nextInterviewPrompt({
    answer: contribution.text,
    askedDimensions,
    mode: "personal",
  });

  return {
    label: FOLLOW_UP_LABEL,
    context: compactContext(contribution),
    text: prompt.text,
    dimension: prompt.dimension,
    sourceId: contribution.id,
    storyTitle: contributionStoryTitle(contribution),
  };
}

/** 当天的共用题目；点「换一个问题」时换种子，挑一道和上一题不同的。 */
function dailyQuestionFor(offset: number): string {
  const seed = sharedQuestionSeed();
  return pickInterviewQuestion(offset ? `${seed}#${offset}` : seed, "personal").text;
}

function interviewUrl(
  sourceId: string,
  storyTitle: string,
  question?: { text: string; dimension: string },
): string {
  const query = [
    `sourceId=${encodeURIComponent(sourceId)}`,
    `storyTitle=${encodeURIComponent(storyTitle)}`,
  ];
  if (question?.text) {
    query.push(
      `question=${encodeURIComponent(question.text)}`,
      `dimension=${encodeURIComponent(question.dimension)}`,
    );
  }
  return `/pages/interview/interview?${query.join("&")}`;
}

/** 章节正文拼成连续文本，供「题目依据的那句原文」逐字反查。 */
function chapterPlainText(chapter: {content?: Array<{text?: string}>}): string {
  return (chapter.content ?? []).map(item => String(item.text ?? "")).join("\n");
}

/**
 * 每日一问是围着哪本书、哪一章问的。
 * 云端对章节正文出的题没有记忆 id，只给一段逐字原文（anchor），所以先用 anchor
 * 唯一命中的章节，再用记忆归属；两者都不确定时宁可不定位，绝不猜最后一章。
 */
function dailyQuestionPlacement(state: FamilyRoomState | undefined, storyId: string, storyTitle: string, sourceId: string, anchor = ""): string {
  const stories = (state?.stories ?? []).filter(story => !story.deletedAt);
  const story = stories.find(item => item.id === storyId) ?? stories.find(item => item.title === storyTitle);
  if (!story) return "";
  const draft = (state?.manuscriptRevisions ?? []).find(revision => revision.id === story.currentRevisionId)?.draft;
  const chapters = draft?.chapters ?? [];
  const byMemory = sourceId ? chapters.find(item => (item.memoryIds ?? []).includes(sourceId)) : undefined;
  const hits = anchor.length >= 4 ? chapters.filter(item => chapterPlainText(item).includes(anchor)) : [];
  // 题目依据某段记忆时，显式的章级归属最可靠；章节正文出的题没有记忆 id，才靠逐字原文唯一命中反查。
  const chapter = byMemory ?? (hits.length === 1 ? hits[0] : undefined);
  if (story.sourcePolicyRequired && !chapter) return "";
  const matchedBlock = chapter && anchor.length >= 4
    ? chapter.content.find(item => typeof item.text === "string" && item.text.includes(anchor))
    : undefined;
  const query = ["storyId=" + encodeURIComponent(story.id)];
  if (chapter) {
    query.push("chapterId=" + encodeURIComponent(chapter.id), "chapterTitle=" + encodeURIComponent(chapter.title || ""));
    if (matchedBlock?.blockId) query.push("blockId=" + encodeURIComponent(matchedBlock.blockId));
  }
  return query.join("&");
}

/**
 * 首页围绕「故事」：人生之书是你所有的故事，顶部换的是正在聊的故事，
 * 左上角头像只代表本账号的主人。人（家人和朋友）在记忆之家管理。
 */
Page({
  recommendationOffset: 0,
  dailyRequestId: 0,
  coverRefreshId: 0,
  // 云端每日一问依据的逐字原文；章节正文出的题没有记忆 id，靠它反查来自哪一章。
  dailyQuestionAnchor: "",
  roomSnapshot: undefined as FamilyRoomState | undefined,
  coverRequests: {} as Record<string, boolean>,

  data: {
    homeLoading: true,
    homeLoadError: false,
    hasProfile: false,
    ownerAvatarText: "",
    // 书封就是正在聊的那个故事；所有故事的目录在底部的「人生之书」。
    coverTitle: "",
    coverUrl: "",
    coverImageId: "",
    coverSubtitle: "",
    storyKey: "",
    storyId: "",
    storyMemoryCount: 0,
    storyChapterCount: 0,
    storyPeopleCount: 0,
    storyManuscriptMemberId: "",
    bookOpening: false,
    activeBookIndex: 0,
    bookSlides: [] as BookSlideView[],
    storyChooserOpen: false,
    storyOptions: [] as StoryOptionView[],
    currentStoryTitle: "",
    currentStoryLabel: "",
    dailyQuestion: "",
    dailyLoading: false,
    dailyAi: false,
    dailyStatus: "",
    recommendedQuestionLabel: "",
    recommendedQuestionContext: "",
    recommendedQuestion: "",
    recommendedSourceId: "",
    recommendedStoryTitle: "",
    recommendedDimension: "",
    hasRecommendedQuestion: false,
    returnNotice: "",
    returnNoticeChapterId: "",
    friendLetters: [] as FriendLetter[],
    sharedArticles: [] as AccountActivity[], sharesError: '',
    recentStories: [] as RecentStoryView[],
    hasRecentStories: false,
  },

  accountAvatarText: "",
  accountSequence: 0,
  ownedSlides: [] as BookSlideView[],
  sharedBooks: [] as SharedBook[],
  webSlides: [] as BookSlideView[],
  webSequence: 0,
  webKey: "",
  pickedKey: "",
  webErrorShown: false,
  webSnapshot: undefined as ShelfSnapshot | undefined,
  webRetry: undefined as ReturnType<typeof setTimeout> | undefined,
  async refreshWebShelf(retry = true) {
    clearTimeout(this.webRetry);
    const seq = ++this.webSequence;
    const { failed, snapshot } = await readAccountShelf(this.webSnapshot);
    if(seq!==this.webSequence)return;
    if (failed && retry) {
      if (!this.webErrorShown) wx.showToast({ title: "网页作品暂时没读到，稍后会自动重试", icon: "none" });
      this.webRetry = setTimeout(() => {
        if (seq === this.webSequence) void this.refreshWebShelf(false);
      }, 3000);
    }
    this.webErrorShown = failed;
    this.webSnapshot = snapshot;
    const books = snapshot.books;
    this.webSlides = books.map(({ref,title,updatedAt}): BookSlideView => ({web:true,key:ref,title,subtitle:"",storyTitle:"",storyKey:"",storyId:ref,
      manuscriptMemberId:"",coverImageId:"",coverUrl:"",updatedAt,memoryCount:0,chapterCount:0,peopleCount:0}));
    this.webPeerLetters = sortByRecent(
      books.flatMap(book => (book.peerUpdates ?? []).map((upd, idx) => ({
        id: `web-peer:${book.ref}:${idx}`,
        familyId: "",
        storyId: book.nativeStoryId || book.ref,
        chapterId: "",
        editorName: upd.authorName,
        storyTitle: book.title,
        chapterTitle: "好友回传",
        summary: upd.summary,
        savedAt: upd.savedAt,
        webTargetUrl: book.nativeStoryId ? ownedBookVideoPath(book.nativeStoryId) : workPath(book.ref, "media"),
      }))),
      item => item.savedAt
    );
    if(!this.webSlides.some(book=>book.key===this.webKey))this.webKey="";
    this.applyBooksAndLetters(this.webKey || undefined);
  },
  openWebBook(section: "read" | "updates" | "images" | "media" = "read", requested?: string) {
    const ref = requested || this.data.storyId;
    if(!ref?.startsWith("story-web-"))return false;
    if (!this.webSlides.some(book=>book.storyId===ref)) return true;
    wx.navigateTo({url:workPath(ref,section)});
    return true;
  },
  allFriendLetters: [] as FriendLetter[],
  webPeerLetters: [] as Array<FriendLetter & { savedAt: string; webTargetUrl: string }>,
  mergedFriendLetters(): FriendLetter[] {
    return [...this.webPeerLetters, ...this.allFriendLetters];
  },
  sharesSequence: 0,
  friendLettersSequence: 0,
  activeSharedSlide(): BookSlideView | undefined {
    const slide = (this.data.bookSlides as BookSlideView[])[this.data.activeBookIndex];
    return slide?.sharedFamilyId && slide.sharedStoryId ? slide : undefined;
  },
  applyBooksAndLetters(preferredKey?: string) {
    const owned = this.ownedSlides.length ? this.ownedSlides : (this.data.bookSlides as BookSlideView[]).filter(slide => !slide.sharedFamilyId && !slide.web);
    const ownedIds = new Set(owned.map(slide => slide.storyId).filter(Boolean));
    const webSlides = this.webSlides.filter(slide => !ownedIds.has(webSyncStoryId(slide.storyId)));
    const filteredShared = visibleSharedBooks(this.sharedBooks, this.roomSnapshot?.stories);
    const merged = mergeBookSlides(owned, [...sharedBookSlides(filteredShared), ...webSlides]);
    const currentKey = preferredKey ?? (this.data.bookSlides as BookSlideView[])[this.data.activeBookIndex]?.key;
    const onlyEmptyLoose = owned.length === 1 && owned[0].key === "loose" && owned[0].memoryCount === 0;
    const targetIndex = (onlyEmptyLoose && (filteredShared.length || webSlides.length) && (!currentKey || (currentKey === "loose" && !this.pickedKey)))
      ? 0
      : Math.max(0, currentKey ? merged.findIndex(slide => slide.key === currentKey) : 0);
    const active = merged[targetIndex] ?? merged[0];
    const patch: Record<string, unknown> = {
      friendLetters: prioritizeFriendLetters(this.mergedFriendLetters(), active, this.roomSnapshot?.stories),
    };
    if (filteredShared.length || webSlides.length || (this.data.bookSlides as BookSlideView[]).some(slide => slide.sharedFamilyId || slide.web)) {
      patch.bookSlides = merged;
      patch.activeBookIndex = targetIndex;
      if (!active) Object.assign(patch,{storyId:"",coverTitle:"",coverSubtitle:"",currentStoryLabel:""});
      if (active) {
        Object.assign(patch, {
          coverTitle: active.title,
          coverSubtitle: active.subtitle,
          coverUrl: active.coverUrl,
          coverImageId: active.coverImageId,
          storyKey: active.storyKey,
          storyId: active.storyId,
          storyMemoryCount: active.memoryCount,
          storyChapterCount: active.chapterCount,
          storyPeopleCount: active.peopleCount,
          storyManuscriptMemberId: active.manuscriptMemberId,
          currentStoryTitle: active.storyTitle,
          currentStoryLabel: active.title || "先随便聊聊",
        });
      }
    }
    this.setData(patch);
  },
  async refreshFriendLetters() {
    const sequence = ++this.friendLettersSequence;
    try {
      const feed = await storySharing.homeFeed();
      if (sequence !== this.friendLettersSequence) return;
      this.allFriendLetters = feed.letters;
      this.sharedBooks = feed.sharedBooks;
      this.applyBooksAndLetters();
    } catch (error) {
      if (sequence === this.friendLettersSequence) logLoadError("friend-letters", error);
    }
  },
  openFriendLetter(event: { currentTarget: { dataset: { id: string } } }) {
    const letter = this.data.friendLetters.find(item => item.id === event.currentTarget.dataset.id) as (FriendLetter & { webTargetUrl?: string }) | undefined;
    if (letter?.webTargetUrl) {
      wx.navigateTo({ url: letter.webTargetUrl });
      return;
    }
    if (letter) {
      wx.navigateTo({
        url: sharedReadPath(letter.familyId, letter.storyId, letter.chapterId, {
          direction: letter.direction,
          sourceFamilyId: letter.sourceFamilyId,
          sourceStoryId: letter.sourceStoryId,
          targetChapterId: letter.targetChapterId,
        }),
      });
    }
  },
  async refreshShares() {
    const sequence = ++this.sharesSequence;
    try { const events = await loadAccountActivity(); if (sequence === this.sharesSequence) this.setData({ sharedArticles: events.slice(0, 3), sharesError: '' }); }
    catch { if (sequence === this.sharesSequence) this.setData({ sharesError: '亲友分享暂时没加载出来' }); }
  },
  openSharedPerson(event: { currentTarget: { dataset: { account: string } } }) {
    wx.navigateTo({ url: '/pages/room/room?account=' + encodeURIComponent(event.currentTarget.dataset.account) });
  },
  async refreshAccountAvatar() {
    const sequence = ++this.accountSequence;
    try {
      const account = await loadCurrentAccount();
      if (sequence !== this.accountSequence) return;
      const avatar = account.avatarText || Array.from(account.displayName)[0] || "";
      if (avatar) {
        this.accountAvatarText = avatar;
        this.setData({ ownerAvatarText: avatar });
      }
    } catch { /* Offline or unlinked account falls back to local member avatar. */ }
  },
  onShow() {
    void this.refreshAccountAvatar();
    void this.refreshWebShelf();
    void this.refreshFriendLetters();
    void this.refreshShares();
    this.setData({ bookOpening: false });
    void this.refresh().catch(() => undefined);
  },

  onUnload() {
    clearTimeout(this.webRetry);
    this.webSequence++;
    this.webSnapshot = undefined;
  },
  onHide() {
    clearTimeout(this.webRetry);
    this.webSequence++;
    if(this.webSlides.length){
      this.webSlides=[];
      this.applyBooksAndLetters();
    }
    this.accountSequence++;
    this.friendLettersSequence++;
    this.sharesSequence++;
    this.dailyRequestId += 1;
  },

  async refresh(state?: FamilyRoomState) {
    this.dailyRequestId += 1;
    const coverRefreshId = ++this.coverRefreshId;
    this.setData({homeLoading:!this.roomSnapshot, homeLoadError:false});
    let currentState: FamilyRoomState;
    try {
      currentState = state ?? await loadRoomStateRemoteFirst({view:"home"});
    } catch (error) {
      if (coverRefreshId === this.coverRefreshId) this.setData({homeLoading:false,homeLoadError:true});
      logLoadError("index", error);
      throw error;
    }
    const current = await loadCurrentMemberRemoteFirst(currentState);
    const owner = accountOwner(currentState.members) ?? (current.id ? current : undefined);
    const pool = memoryPool(currentState.contributions);
    const shelf = storyShelf(currentState);
    const deletedStoryTitles = new Set((currentState.deletedStories ?? []).map((story) => story.title));
    const visiblePool = pool.filter((memory) => {
      const title = contributionStoryTitle(memory);
      return !title || !deletedStoryTitles.has(title);
    });
    const stored = loadCurrentStoryTitle();
    const storedId = loadCurrentStoryId();
    const latest = latestContribution(visiblePool);
    const storedStory = currentState.storyMigration?.status === "active" ? shelf.find(story => story.key === storedId) : undefined;
    const currentStoryTitle = storedStory?.title ?? (stored === "" || (stored && !deletedStoryTitles.has(stored))
      ? stored
      : (latest ? contributionStoryTitle(latest) : ""));
    // 「先随便聊聊」只接着还没放进故事的片段问，免得标题写着随便聊，问的却是别的故事。
    const inCurrentStory = storedStory
      ? pool.filter(memory => storedStory.memoryIds.includes(memory.id))
      : pool.filter((memory) => contributionStoryTitle(memory) === currentStoryTitle);
    const recommendedQuestion = recommendedQuestionFor(
      latestContribution(inCurrentStory.filter(memory => !isProtectedMemory(memory))),
      this.recommendationOffset,
    );
    const recentStories = recentStoriesFor(visiblePool);
    const currentStory = storedStory ?? shelf.find((story) => story.title === currentStoryTitle);
    // 这个故事里出现的人：只算名单上还在的人。
    const activeMemberIds = new Set(
      currentState.members.filter(isActiveMember).map((member) => member.id),
    );
    const bookSlides = bookSlidesFor({
      shelf,
      pool,
      currentTitle: currentStoryTitle,
      activeMemberIds,
      stories: currentState.stories,
      looseMemories: inCurrentStory,
    });
    const currentKey = currentStory?.key ?? (currentStoryTitle ? `new:${currentStoryTitle}` : "loose");
    this.ownedSlides = bookSlides;
    const filteredShared = visibleSharedBooks(this.sharedBooks, currentState.stories);
    const mergedSlides = mergeBookSlides(bookSlides, [...sharedBookSlides(filteredShared), ...this.webSlides]);
    const onlyEmptyLoose = bookSlides.length === 1 && bookSlides[0].key === "loose" && bookSlides[0].memoryCount === 0;
    const activeBookIndex = this.pickedKey && mergedSlides.some(s=>s.key===this.pickedKey)
      ? mergedSlides.findIndex(s=>s.key===this.pickedKey)
      : this.webKey && mergedSlides.some(s=>s.key===this.webKey)
      ? mergedSlides.findIndex(s=>s.key===this.webKey)
      : onlyEmptyLoose && (filteredShared.length || this.webSlides.length) && (!currentKey || currentKey === "loose")
      ? 0
      : Math.max(0, mergedSlides.findIndex((slide) => slide.key === currentKey));
    const activeBook = mergedSlides[activeBookIndex] ?? mergedSlides[0];

    if (coverRefreshId !== this.coverRefreshId) return;
    this.roomSnapshot = currentState;
    // 本地推荐问题没有云端 anchor；刷新后由 updateDailyQuestion 重新写入当前书的 anchor。
    this.dailyQuestionAnchor = "";
    this.coverRequests = {};
    const previousSlides = new Map((this.data.bookSlides as BookSlideView[]).map(slide => [slide.key, slide]));
    bookSlides.forEach(slide => {
      const previous = previousSlides.get(slide.key);
      if (slide.coverImageId && previous?.coverImageId === slide.coverImageId) {
        slide.coverUrl = previous.coverUrl;
        slide.bookArtUrl = previous.bookArtUrl;
      }
      const cached = slide.storyId && slide.coverImageId
        ? cachedBookCover(bookCoverKey(slide.storyId, slide.coverImageId)) : '';
      if (cached) slide.bookArtUrl = cached;
    });
    this.setData({
      homeLoading:false, homeLoadError:false,
      coverUrl: activeBook?.coverUrl || "", coverImageId: activeBook?.coverImageId || "",
      hasProfile: Boolean(owner),
      ownerAvatarText: this.accountAvatarText || owner?.avatarText || "",
      coverTitle: activeBook?.title || "先随便聊聊",
      coverSubtitle: activeBook?.subtitle || "先说一句，聊完再放进故事",
      storyKey: activeBook?.storyKey ?? "",
      storyId: activeBook?.storyId ?? "",
      storyMemoryCount: activeBook?.memoryCount ?? inCurrentStory.length,
      storyChapterCount: activeBook?.chapterCount ?? 0,
      storyPeopleCount: activeBook?.peopleCount ?? 0,
      storyManuscriptMemberId: activeBook?.manuscriptMemberId ?? "",
      activeBookIndex,
      bookSlides: mergedSlides,
      friendLetters: prioritizeFriendLetters(this.mergedFriendLetters(), activeBook, currentState.stories),
      storyOptions: storyOptionsFor(shelf, currentStoryTitle),
      currentStoryTitle,
      currentStoryLabel: activeBook?.title || "先随便聊聊",
      // 这个故事还没有记忆可接着问时，用当天的共用题目；聊天页开场用同一个种子，问的是同一题。
      dailyQuestion: dailyQuestionFor(this.recommendationOffset),
      recommendedQuestionLabel: recommendedQuestion?.label ?? "",
      recommendedQuestionContext: recommendedQuestion?.context ?? "",
      recommendedQuestion: recommendedQuestion?.text ?? "",
      recommendedSourceId: recommendedQuestion?.sourceId ?? "",
      recommendedStoryTitle: recommendedQuestion?.storyTitle ?? "",
      recommendedDimension: recommendedQuestion?.dimension ?? "",
      hasRecommendedQuestion: Boolean(recommendedQuestion),
      dailyAi: false, dailyLoading: false, dailyStatus: "",
      recentStories,
      hasRecentStories: recentStories.length > 0,
    });

    this.preloadBookCovers(activeBookIndex);
    void this.updateDailyQuestion();
    if(!activeBook?.web) void this.updateReturnNotice(coverRefreshId, activeBook?.storyId ?? "", activeBook?.storyTitle || currentStoryTitle);
    // 称呼由用户在“我的”中主动修改，首页浏览不要求完善账号资料。
  },

  /** 朋友的回信：只显示一行提示，失败或没有回信就什么都不显示。 */
  async updateReturnNotice(refreshId: number, storyId: string, storyTitle: string) {
    if (!storyId) { this.setData({returnNotice: "", returnNoticeChapterId: ""}); return; }
    const notice = homeReturnNotice(await loadPendingReturns(), storyId, storyTitle);
    if (refreshId !== this.coverRefreshId) return;
    this.setData({
      returnNotice: notice ? notice.text + (notice.extra > 0 ? `，还有 ${notice.extra} 封` : "") : "",
      returnNoticeChapterId: notice?.chapterId ?? "",
    });
  },

  openReturnNotice() {
    const storyId = this.data.storyId;
    if (!storyId) return;
    const chapter = this.data.returnNoticeChapterId;
    wx.navigateTo({url: "/pages/book/book?storyId=" + encodeURIComponent(storyId) + (chapter ? "&chapterId=" + encodeURIComponent(chapter) : "")});
  },

  retryHomeLoad() {
    if (!this.data.homeLoading) void this.refresh().catch(() => undefined);
  },

  preloadBookCovers(index: number) {
    const slides = this.data.bookSlides as BookSlideView[];
    if (!slides.length) return;
    const active = slides[index];
    if (active && receivedBookId(active.storyId) && !this.coverRequests[active.storyId]) {
      const refreshId = this.coverRefreshId;
      const storyId = active.storyId;
      this.coverRequests[storyId] = true;
      void readReceivedBook(storyId).then(document => {
        const slide = this.data.bookSlides[index];
        if (refreshId !== this.coverRefreshId || slide?.storyId !== storyId || !document) return;
        this.setData({
          [`bookSlides[${index}].hasSourceUpdate`]: hasUnreadBookUpdate(storyId, document.shared ? document.sourceVersion : undefined),
          ...(!slide.coverImageId ? { [`bookSlides[${index}].sharedCoverUrl`]: sharedBookCoverUrl(document.coverUrl) } : {}),
        });
      }).catch(() => { if (refreshId === this.coverRefreshId) delete this.coverRequests[storyId]; });
    }
    for (const offset of [0, -1, 1]) {
      const slideIndex = (index + offset + slides.length) % slides.length;
      const slide = slides[slideIndex];
      if (!slide?.storyId || !slide.coverImageId) continue;
      if (slide.bookArtUrl && bookCoverExists(slide.bookArtUrl)) continue;
      const key = `${slide.storyId}:${slide.coverImageId}`;
      if (slide.bookArtUrl) {
        // A bounded cache or the OS may evict a previously displayed derivative.
        delete this.coverRequests[key];
        this.setData({ [`bookSlides[${slideIndex}].bookArtUrl`]: '',
          ...(slide.coverUrl === slide.bookArtUrl ? { [`bookSlides[${slideIndex}].coverUrl`]: '' } : {}) });
      }
      if (this.coverRequests[key]) continue;
      this.coverRequests[key] = true;
      this.resolveActiveBookCover(this.coverRefreshId, slide.storyId, slide.coverImageId);
    }
  },

  onSharedCoverError(event: { currentTarget: { dataset: { cover?: string; story?: string } } }) {
    const { cover, story } = event.currentTarget.dataset;
    if (!cover || !story) return;
    const index = this.data.bookSlides.findIndex(item => item.storyId === story && item.sharedCoverUrl === cover);
    if (index >= 0) this.setData({ [`bookSlides[${index}].sharedCoverUrl`]: "" });
  },

  resolveActiveBookCover(coverRefreshId: number, storyId: string, coverImageId: string, attempt = 0) {
    if (coverRefreshId !== this.coverRefreshId) return;
    const cachedCover = (this.data.bookSlides as BookSlideView[]).find(slide =>
      slide.storyId === storyId && slide.coverImageId === coverImageId)?.coverUrl;
    void (cachedCover ? Promise.resolve(cachedCover) : storyCoverApi.resolveUrl(storyId, coverImageId)).then(url => {
      if (coverRefreshId !== this.coverRefreshId) return;
      if (!url && attempt < 2) {
        setTimeout(() => this.resolveActiveBookCover(coverRefreshId, storyId, coverImageId, attempt + 1), 700 * (attempt + 1));
        return;
      }
      if (!url) { delete this.coverRequests[`${storyId}:${coverImageId}`]; return; }
      const index = (this.data.bookSlides as BookSlideView[]).findIndex(slide =>
        slide.storyId === storyId && slide.coverImageId === coverImageId);
      if (index < 0) return;
      this.setData({
        [`bookSlides[${index}].coverUrl`]: url,
        ...(this.data.storyId === storyId ? { coverUrl: url } : {}),
      });
      void renderBookCover(this, url, bookCoverKey(storyId, coverImageId)).then(bookArtUrl => {
        if (coverRefreshId !== this.coverRefreshId) return;
        this.setData({ [`bookSlides[${index}].bookArtUrl`]: bookArtUrl });
      }).catch(error => {
        if (coverRefreshId === this.coverRefreshId) delete this.coverRequests[`${storyId}:${coverImageId}`];
        logLoadError("index-book-frame", error);
      });
    }).catch(() => {
      if (coverRefreshId !== this.coverRefreshId) return;
      if (attempt >= 2) { delete this.coverRequests[`${storyId}:${coverImageId}`]; return; }
      setTimeout(() => this.resolveActiveBookCover(coverRefreshId, storyId, coverImageId, attempt + 1), 700 * (attempt + 1));
    });
  },

  async onBookSlideChange(event: { detail: { current: number; source?: string } }) {
    // Controlled-current updates are not another user swipe.
    if (event.detail.source === "") return;
    const index = event.detail.current;
    const slide = (this.data.bookSlides as BookSlideView[])[index];
    if (!slide || index === this.data.activeBookIndex) return;
    this.dailyRequestId += 1;
    this.webKey = slide.web ? slide.key : "";
    this.pickedKey = slide.key;
    if (!slide.sharedFamilyId && !slide.web) {
      saveCurrentStoryTitle(slide.storyTitle);
      saveCurrentStoryId(slide.storyId || "");
    }
    this.recommendationOffset = 0;
    this.dailyQuestionAnchor = "";
    const state = this.roomSnapshot;
    const pool = state ? memoryPool(state.contributions) : [];
    const selectedStory = state?.storyMigration?.status === "active"
      ? storyShelf(state).find(story => story.key === slide.key) : undefined;
    const memories = selectedStory ? pool.filter(memory => selectedStory.memoryIds.includes(memory.id))
      : pool.filter(memory => contributionStoryTitle(memory) === slide.storyTitle);
    const recommended = recommendedQuestionFor(latestContribution(memories.filter(memory => !isProtectedMemory(memory))), this.recommendationOffset);
    this.setData({
      activeBookIndex: index,
      friendLetters: prioritizeFriendLetters(this.mergedFriendLetters(), slide, this.roomSnapshot?.stories),
      storyChooserOpen: false,
      coverTitle: slide.title,
      coverSubtitle: slide.subtitle,
      coverUrl: slide.coverUrl,
      coverImageId: slide.coverImageId,
      storyKey: slide.storyKey,
      storyId: slide.storyId,
      storyMemoryCount: slide.memoryCount,
      storyChapterCount: slide.chapterCount,
      storyPeopleCount: slide.peopleCount,
      storyManuscriptMemberId: slide.manuscriptMemberId,
      currentStoryTitle: slide.storyTitle,
      currentStoryLabel: slide.title || "先随便聊聊",
      storyOptions: this.data.storyOptions.map(option => ({ ...option, selected: option.key === slide.key })),
      dailyQuestion: dailyQuestionFor(this.recommendationOffset),
      recommendedQuestionLabel: recommended?.label ?? "",
      recommendedQuestionContext: recommended?.context ?? "",
      recommendedQuestion: recommended?.text ?? "",
      recommendedSourceId: recommended?.sourceId ?? "",
      recommendedStoryTitle: recommended?.storyTitle ?? "",
      recommendedDimension: recommended?.dimension ?? "",
      hasRecommendedQuestion: Boolean(recommended),
      dailyAi: false, dailyLoading: false, dailyStatus: "",
    });
    this.preloadBookCovers(index);
    void this.updateDailyQuestion();
  },

  startInterview() {
    if (this.openWebBook()) return;
    if (!this.data.hasProfile) {
      wx.showToast({ title: "先写下你的名字", icon: "none" });
      wx.navigateTo({ url: "/pages/profiles/profiles?mode=new-book" });
      return;
    }
    wx.navigateTo({ url: "/pages/interview/interview" });
  },

  createFirstProfile() {
    wx.navigateTo({ url: "/pages/profiles/profiles?mode=new-book" });
  },

  toggleStoryChooser() {
    this.setData({ storyChooserOpen: !this.data.storyChooserOpen });
  },

  async chooseStory(event: {
    currentTarget: { dataset: { title: string; key?: string } };
  }) {
    this.webKey = "";
    this.pickedKey = "";
    saveCurrentStoryTitle(event.currentTarget.dataset.title || "");
    if (event.currentTarget.dataset.key?.startsWith("story-")) saveCurrentStoryId(event.currentTarget.dataset.key);
    this.recommendationOffset = 0;
    this.setData({ storyChooserOpen: false });
    await this.refresh(this.roomSnapshot);
  },

  async chooseNoStory() {
    saveCurrentStoryTitle("");
    saveCurrentStoryId("");
    this.recommendationOffset = 0;
    this.setData({ storyChooserOpen: false });
    await this.refresh(this.roomSnapshot);
  },

  startNewStory() {
    this.setData({ storyChooserOpen: false });
    wx.navigateTo({ url: "/pages/stories/stories?create=1" });
  },

  /** 当前故事还没有可以追问的记忆时，直接开始聊它。 */
  startCurrentStory() {
    const title = this.data.currentStoryTitle;
    const base = title
      ? `/pages/interview/interview?storyTitle=${encodeURIComponent(title)}&question=${encodeURIComponent(this.data.dailyQuestion)}`
      : `/pages/interview/interview?memoryType=memoir&question=${encodeURIComponent(this.data.dailyQuestion)}`;
    // 把首页这道每日一问和它所属的书、章一起带过去，成文后可直接回到原处补充。
    const placement = dailyQuestionPlacement(this.roomSnapshot, this.data.storyId, title, this.data.recommendedSourceId, this.dailyQuestionAnchor);
    wx.navigateTo({ url: placement ? `${base}&${placement}` : base });
  },

  openMyHome() {
    wx.navigateTo({ url: "/pages/me/me" });
  },

  /** 书封就是正在聊的那个故事；还没选故事时，打开还没归类的记忆。 */
  storyUrl(): string {
    return this.data.storyKey
      ? `/pages/stories/stories?key=${encodeURIComponent(this.data.storyKey)}`
      : "/pages/archive/archive";
  },

  coverLongPressedAt: 0,
  openMemoryArchive() {
    if (Date.now() - this.coverLongPressedAt < 500) return;
    if (this.data.bookOpening) return;
    this.setData({ bookOpening: true });
    setTimeout(() => {
      this.openStoryChapters();
      setTimeout(() => this.setData({ bookOpening: false }), 240);
    }, 380);
  },

  openCoverMenu(event?: { currentTarget?: { dataset?: { key?: string } } }) {
    this.coverLongPressedAt = Date.now();
    if (this.data.bookOpening) return;
    const key = event?.currentTarget?.dataset?.key;
    const slides = this.data.bookSlides as BookSlideView[];
    const slide = key ? slides.find(item => item.key === key) : slides[this.data.activeBookIndex];
    if (!slide || slide.key === "loose") return;
    if (slide.sharedFamilyId && slide.sharedStoryId) {
      wx.showActionSheet({
        itemList: ["打开本书"],
        success: ({ tapIndex }) => { if (tapIndex === 0) this.openStoryChapters(); },
      });
      return;
    }
    if (slide.web) {
      wx.showActionSheet({
        itemList: ["打开本书", "查看成片", "删除网页作品"],
        success: ({ tapIndex }) => {
          if (tapIndex === 0) { wx.navigateTo({ url: workPath(slide.storyId) }); return; }
          if (tapIndex === 1) { wx.navigateTo({ url: workPath(slide.storyId, "media") }); return; }
          if (tapIndex !== 2) return;
          wx.showModal({
            title: `删除「${slide.title}」？`,
            content: "这是网页作品，删除后会从网页端和书架永久移除，无法从「最近删除」恢复。",
            confirmText: "永久删除",
            confirmColor: "#c75245",
            success: async ({ confirm }) => {
              if (!confirm) return;
              try {
                await deleteWebWork(slide.storyId);
                this.webSlides = this.webSlides.filter(item => item.storyId !== slide.storyId);
                if (this.webSnapshot) {
                  this.webSnapshot = { ...this.webSnapshot, books: this.webSnapshot.books.filter(book => book.ref !== slide.storyId) };
                }
                this.applyBooksAndLetters();
                wx.showToast({ title: "已删除网页作品", icon: "none" });
              } catch (error) {
                wx.showToast({ title: error instanceof Error ? error.message : "删除没有完成，请重试", icon: "none" });
              }
            },
          });
        },
      });
      return;
    }
    const nativeKey = slide.storyKey || slide.storyId;
    const nativeTitle = slide.storyTitle || slide.title;
    if (!nativeKey || !nativeTitle) return;
    wx.showActionSheet({
      itemList: ["打开本书", "删除这本书"],
      success: ({ tapIndex }) => {
        if (tapIndex === 0) { this.openStoryChapters(); return; }
        if (tapIndex !== 1) return;
        wx.showModal({
          title: `删除「${slide.title}」？`,
          content: "故事会进入最近删除；原始记忆和书稿版本都会保留，恢复后原样回来。",
          confirmText: "删除",
          confirmColor: "#c75245",
          success: async ({ confirm }) => {
            if (!confirm) return;
            try {
              const state = await deleteStoryRemoteFirst(nativeKey, nativeTitle);
              if (loadCurrentStoryId() === nativeKey) saveCurrentStoryId("");
              if (loadCurrentStoryTitle() === nativeTitle) saveCurrentStoryTitle("");
              await this.refresh(state);
              wx.showToast({ title: "已放进最近删除", icon: "none" });
            } catch (error) {
              wx.showToast({ title: error instanceof Error ? error.message : "删除没有完成，请重试", icon: "none" });
            }
          },
        });
      },
    });
  },

  openCoverVideo(event: { currentTarget: { dataset: { story?: string } } }) {
    const storyId = event.currentTarget.dataset.story;
    if (storyId && !this.data.bookOpening && this.data.bookSlides.some(slide => slide.storyId === storyId)) {
      const webRef = webRefOf(storyId);
      if (webRef) wx.navigateTo({ url: workPath(webRef, "media") });
      else wx.navigateTo({ url: ownedBookVideoPath(storyId) });
    }
  },

  openBookSourceUpdate(event: { currentTarget: { dataset: { story?: string } } }) {
    const storyId = event.currentTarget.dataset.story;
    if (storyId && !this.data.bookOpening && receivedBookId(storyId) &&
        this.data.bookSlides.some(slide => slide.storyId === storyId && slide.hasSourceUpdate)) {
      wx.navigateTo({ url: "/packages/web-mailbox/pages/index/index?savedBookId=" + encodeURIComponent(storyId) + "&view=source" });
    }
  },

  openStoryMemories() {
    if (this.openWebBook()) return;
    const shared = this.activeSharedSlide();
    if (shared) { wx.navigateTo({ url: sharedReadPath(shared.sharedFamilyId!, shared.sharedStoryId!) }); return; }
    wx.navigateTo({ url: this.storyUrl() });
  },

  /** 这个故事整理好的章节；还没整理过就先打开这个故事。 */
  openStoryChapters() {
    if (this.openWebBook()) return;
    const shared = this.activeSharedSlide();
    if (shared) { wx.navigateTo({ url: sharedReadPath(shared.sharedFamilyId!, shared.sharedStoryId!) }); return; }
    if (this.data.storyId) {
      saveCurrentStoryId(this.data.storyId);
      stageRoomStateForBook(this.roomSnapshot);
      wx.navigateTo({ url: "/pages/book/book?storyId=" + encodeURIComponent(this.data.storyId) });
      return;
    }
    const memberId = this.data.storyManuscriptMemberId;
    if (!memberId) {
      wx.navigateTo({ url: this.storyUrl() });
      return;
    }
    saveCurrentStoryId("");
    saveCurrentMemberIdLocal(memberId);
    stageRoomStateForBook(this.roomSnapshot);
    wx.navigateTo({ url: "/pages/book/book?memberId=" + encodeURIComponent(memberId) });
  },

  openStoryImages() {
    if (this.openWebBook("images")) return;
    const shared = this.activeSharedSlide();
    if (shared) { wx.navigateTo({ url: sharedReadPath(shared.sharedFamilyId!, shared.sharedStoryId!) }); return; }
    const query = this.data.storyId ? 'storyId=' + encodeURIComponent(this.data.storyId)
      : this.data.storyManuscriptMemberId ? 'memberId=' + encodeURIComponent(this.data.storyManuscriptMemberId) : '';
    if (!query) { wx.showToast({title:'先为这个故事整理一个章节，再添加图像',icon:'none'}); return; }
    wx.navigateTo({url:'/pages/story-images/story-images?' + query,
      fail:()=>wx.showToast({title:'图像页未能打开，请重试',icon:'none'})});
  },

  openPersonalStories() {
    stageRoomStateForStories(this.roomSnapshot);
    wx.reLaunch({ url: "/pages/stories/stories" });
  },

  /** 人物名单与正在查看的书绑定，授权由云端重新确认。 */
  openPeople() {
    if (this.openWebBook("updates")) return;
    const shared = this.activeSharedSlide();
    if (shared) { wx.navigateTo({ url: sharedReadPath(shared.sharedFamilyId!, shared.sharedStoryId!) }); return; }
    stageRoomStateForRoom(this.roomSnapshot);
    if (this.data.storyId) stageBookPeople(this.roomSnapshot,this.data.storyId);
    const url = "/pages/room/room" + (this.data.storyId ? "?storyId=" + encodeURIComponent(this.data.storyId) : "");
    wx.navigateTo({ url, fail: () => wx.redirectTo({ url, fail: () => wx.showToast({title:"人物页未能打开，请重试",icon:"none"}) }) });
  },

  openMemoryHome() {
    stageRoomStateForRoom(this.roomSnapshot);
    wx.navigateTo({ url: "/pages/room/room" });
  },

  async updateDailyQuestion(manual = false) {
    if (this.data.bookSlides[this.data.activeBookIndex]?.web) return;
    const state = this.roomSnapshot;
    if (!state || !this.data.hasProfile || !dailyQuestionAvailable()) return;
    if (!manual && !hasAiConsent()) {
      this.setData({dailyStatus: "点换一个问题，让小忆结合这本故事来问"});
      return;
    }
    // Ask for consent before starting the cloud call, so a declined dialog is
    // a clear status instead of another "没能生成新问题" (and no billed request).
    if (manual && !hasAiConsent() && !await requestAiConsent()) {
      this.setData({dailyStatus: "需要先允许在线 AI，才能生成新问题"});
      return;
    }
    const story = state.stories?.find(story => story.id === this.data.storyId && !story.deletedAt);
    const memoryId = this.data.recommendedSourceId;
    if (!story && !memoryId) {
      this.setData({dailyStatus: "留下一段记忆后，小忆会顺着你的故事来问"});
      return;
    }
    const memories = memoryPool(state.contributions).filter(memory => story ? story.memoryIds.includes(memory.id) : memory.id === memoryId);
    const version = JSON.stringify([story?.currentRevisionId, story?.version, story?.updatedAt, story?.sourcePolicyRequired ? 'v2-perspective' : '', memories.map(memory => [memory.id,memory.text]), state.manuscriptRevisions?.find(revision => revision.id === story?.currentRevisionId)?.draft]);
    const scope = story ? `${story.familyId}:${story.id}` : `memory:${memoryId}`;
    const requestId = ++this.dailyRequestId;
    this.setData({dailyLoading:true, dailyStatus:""});
    try {
      const question = await dailyQuestionCache.get(scope, version, sharedQuestionSeed(), manual, (previous,topics) =>
        generateDailyQuestion(story ? {storyId:story.id} : {memoryId}, previous, manual,topics));
      if (requestId !== this.dailyRequestId) return;
      this.dailyQuestionAnchor = question.anchor || "";
      const recommendedQuestionContext = question.sourceAuthor
        ? `从${question.sourceAuthor}写的「${question.anchor}」接着聊`
        : question.sourceAuthor === '' || !story?.sourcePolicyRequired
          ? `从你写的「${question.anchor}」接着聊`
          : `从故事里的「${question.anchor}」接着聊`;
      this.setData({dailyAi:true, hasRecommendedQuestion:true, recommendedQuestion:question.text,
        recommendedSourceId:question.sourceId, recommendedDimension:question.dimension,
        recommendedStoryTitle:this.data.currentStoryTitle, recommendedQuestionContext,
        dailyStatus:"已结合保存的故事更新"});
    } catch (error) {
      if (requestId !== this.dailyRequestId) return;
      const status=dailyFailureText(error);
      this.setData({dailyStatus:status});
      logLoadError("daily-question", error);
      // Any status that promises a replacement must actually replace the
      // question, whether the failed call was a manual tap or an auto refresh.
      // The status keeps the real reason visible for diagnosis.
      if (manual || /已为你换一个问题/.test(status)) this.rotateLocalQuestion();
    } finally {
      if (requestId === this.dailyRequestId) this.setData({dailyLoading:false});
    }
  },

  /** Local question bank: no cloud dependency, so a failed AI call is never a dead end. */
  rotateLocalQuestion() {
    this.dailyQuestionAnchor = "";
    const previous = this.data.dailyQuestion;
    this.recommendationOffset += 1;
    // 题库不大，换种子可能又挑到同一题；这个故事还没有记忆可追问时，多换几次直到换出新题。
    for (let tries = 0; !this.data.hasRecommendedQuestion && tries < 12 && dailyQuestionFor(this.recommendationOffset) === previous; tries += 1) {
      this.recommendationOffset += 1;
    }
    const state = this.roomSnapshot;
    const pool = state ? memoryPool(state.contributions) : [];
    const shelf = state?.storyMigration?.status === "active" ? storyShelf(state) : [];
    const storedStory = shelf.find(story => story.key === this.data.storyId);
    const inCurrentStory = storedStory
      ? pool.filter(memory => storedStory.memoryIds.includes(memory.id))
      : pool.filter(memory => contributionStoryTitle(memory) === this.data.currentStoryTitle);
    const recommended = recommendedQuestionFor(latestContribution(inCurrentStory.filter(memory => !isProtectedMemory(memory))), this.recommendationOffset);
    this.setData({
      dailyAi: false,
      dailyQuestion: dailyQuestionFor(this.recommendationOffset),
      recommendedQuestionLabel: recommended?.label ?? "",
      recommendedQuestionContext: recommended?.context ?? "",
      recommendedQuestion: recommended?.text ?? "",
      recommendedSourceId: recommended?.sourceId ?? "",
      recommendedStoryTitle: recommended?.storyTitle ?? "",
      recommendedDimension: recommended?.dimension ?? "",
      hasRecommendedQuestion: Boolean(recommended),
    });
  },

  changeRecommendedQuestion() {
    if (this.data.dailyLoading) return;
    if (dailyQuestionAvailable() && (this.data.storyId || this.data.recommendedSourceId)) {
      void this.updateDailyQuestion(true);
      return;
    }
    this.rotateLocalQuestion();
    void this.refresh(this.roomSnapshot).catch((error) => { logLoadError("index", error); wx.showToast({ title: "数据加载失败，请重新打开本页重试", icon: "none" }); });
  },

  continueRecommendedQuestion() {
    const sourceId = this.data.recommendedSourceId || "";
    const source = sourceId ? this.roomSnapshot?.contributions.find(memory => memory.id === sourceId) : undefined;
    const safeSourceId = isProtectedMemory(source) || sourceId.startsWith("memory-copy-") ? "" : sourceId;
    if (!safeSourceId && !this.data.dailyAi && !this.data.recommendedQuestion) {
      wx.showToast({ title: "还没有可追问的记忆", icon: "none" });
      return;
    }

    // 把用户点的这个问题、以及它所属的书和章一起带过去。
    const placement = dailyQuestionPlacement(this.roomSnapshot, this.data.storyId, this.data.recommendedStoryTitle, safeSourceId, this.dailyQuestionAnchor);
    wx.navigateTo({
      url: interviewUrl(safeSourceId, this.data.recommendedStoryTitle || "", {
        text: this.data.recommendedQuestion || "",
        dimension: this.data.recommendedDimension || "",
      }) + (placement ? `&${placement}` : ""),
    });
  },

  continueStory(event: {
    currentTarget: { dataset: { id: string; title: string } };
  }) {
    const storyTitle = event.currentTarget.dataset.title || "";
    const sourceId = event.currentTarget.dataset.id || "";
    const source = sourceId ? this.roomSnapshot?.contributions.find(memory => memory.id === sourceId) : undefined;
    // 接着聊哪个故事，首页回来时就停在哪个故事。
    saveCurrentStoryTitle(storyTitle);
    if (isProtectedMemory(source) || sourceId.startsWith("memory-copy-")) {
      wx.navigateTo({
        url: storyTitle
          ? `/pages/interview/interview?storyTitle=${encodeURIComponent(storyTitle)}`
          : "/pages/interview/interview?memoryType=memoir",
      });
      return;
    }
    wx.navigateTo({ url: interviewUrl(sourceId, storyTitle) });
  },
  onShareAppMessage() { return { title: "拾光家忆｜把重要的故事慢慢写下来", path: "/pages/index/index" }; },
  onShareTimeline() { return { title: "拾光家忆｜把重要的故事慢慢写下来" }; },
});
