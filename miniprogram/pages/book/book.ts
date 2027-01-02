import { friendlyWebError, isWebWork, webRefOf, workPath } from "../../services/webShelf";
import { ensureWebWorkSynced, pullWebWorkUpdates, pushChapterToWeb } from "../../services/webWorkSync";
import { FILM_EDIT_FIELDS, bookFilmProof, bookStoryId, buildFilmReadingView, filmPlayerHeightPx, filmShotAt, filmUpdateStageLabel, filmUpdateStartNotice, filmVersionLabel, leftSwipeFromCover, mailboxReceiptId, mailboxShareToken, readBookFilmState, readBookFilmUpdateJob, readForwardedBookFilm, readMailboxBook, readReceivedBook, webDraftDiffers, retryBookFilmUpdate, sharedBookCoverUrl, startBookFilmExport, startBookFilmUpdate, type BookFilm, type BookFilmState, type FilmDetailSection, type FilmDialogueLine, type FilmDraft, type FilmEdit, type FilmShot, type FilmUpdateJob, type MailboxBook, type PeerFilm } from "../../services/bookFilm";
import { receivedBookId, saveMailboxBook } from "../../services/mailboxShelfCopy";
import { choosePhoneReferencePhotos, isPhotoPickerCancel, type PhoneReferencePhoto } from '../../services/phoneReferencePhotos';
import { ARTICLE_CHAT_INPUT_LIMIT, ArticleConversation, ArticleTurn, articleConversationErrorMessage, requestArticleDraft } from "../../services/articleConversation";
import {createArticleMediaTask,pendingArticleMedia,storeArticleMedia,finishArticleMedia,runArticleMedia,mediaDefinitelyNotSubmitted,type ArticleMediaKind,type ArticleMediaTask} from '../../services/articleMediaGeneration';
import { loadBookMedia } from '../../services/bookMedia';
import { WritingSession } from '../../services/writingSession';
import { bookCoverSource } from "../../services/bookCoverSource";
import { articleChatMaterial } from '../../services/articleChatMaterial';
import { applySentenceReview, proposeSentenceEdit, sentenceEditLabels, sentenceReview, type SentenceEdit, type SentenceReview } from '../../services/articleSentenceEdit';
import { articleWritingResult, articleWritingSnapshot, recentArticleEdit } from '../../services/articleWriting';
import { articleDocumentRequest, articleDocumentSections } from '../../services/articleFinalDocument';
import { saveWritingDocument } from '../../services/writingStory';
import { newStoryId } from '../../services/storyRecords';
import { organizeInlineAnswer } from '../../services/memoryOrganizerService';
import { articleChapter, prepareArticleForSave, addArticlePhoto, appendArticleText, insertArticleTextAfter, insertArticlePhotoAfter, insertArticleAudioAfter, type ArticleChapter } from '../../services/articleModules';
import { dailyCompanionOpening, dailyOpeningMessages, dailyAnswerKind, organizeFeeling } from '../../services/xiaoyiDailyCompanion';
import { saveArticle, addArticleChapter, isArticleRejected, type ArticleSaveRequest } from '../../services/articleService';
import { mergeArticleChanges, mergeBookChanges, sameArticleContent, sameDraftValue, DraftMergeConflict } from '../../services/draftMerge';
import { loadDraftRecovery, syncStoredArticle, syncRetainedDraft } from '../../services/draftRecovery';
import { ensurePhotoUploads } from '../../services/photoCloud';
import { linePosition, splitLines, type LinePosition } from "../../domain/lineModules";
import { exploreMemoryConnection, MemoryConnection } from "../../services/memoryConnections";
import { chapterDraftScope, chapterDraftKey, readChapterDraft, writeChapterDraft, clearChapterDraft, retainChapterDraft, readRetainedChapterDrafts, type ChapterDraft } from "../../services/chapterDraft";
import { sendCardPath, SendSnapshot, snapshotFromState, stageSendSnapshot } from "../../services/bookSend";
import { LINE_CONTEXT_CHAT_ENABLED } from "../../config/runtime";
import { displayLines, lineContextText, lineIndexFromRange, lineIndexFromSelection } from "../../services/lineContext";
import { storyCoverApi } from "../../services/storyCoverService";
import { logServiceFailure, SavedRefreshError } from '../../services/serviceFailure';
import {
  accountOwner, BiographyDraft, boundedSourceId, buildLocalChapterDraft, contributionStoryTitle, createContribution, createContributionFromSegments, CreateContributionInput, FamilyRoomState, isActiveMember, isRecordingProfile, ManuscriptChapter, ManuscriptContent, ManuscriptRevision, MAX_MEMORY_LENGTH, MemoryContribution, Story,
  memoryAiLabel, memorySegmentCount, memoryPool, personalBookSourceFingerprint,
} from "../../domain/biography";
import {
  InterviewDimension,
  InterviewTurn,
} from "../../domain/interview";
import { BiographyFallbackReason, generateBiographyWithStatus } from "../../services/biographyService";
import { appendContributionRemoteFirst, deleteStoryRemoteFirst, loadCurrentMemberRemoteFirst, loadRoomStateRemoteFirst, roomDataModeLabel, stageRoomStateForStories, takeStagedRoomStateForBook, usesCloudStorage } from "../../services/roomRepository";
import { cachedAccountScope } from "../../services/cloudRoomStorage";
import { chapterChoiceText, recentChapterId, recentChapterKey, type RecentChapterRecord } from "../../services/storyChapterChoice";
import { currentManuscript, makeRevision, manuscriptHistory, saveManuscriptRevision } from "../../services/manuscript";
import {
  contentFromDelta, contentToDelta, isStoryImageId, isStoryImageReference, readLocalPhoto, readLocalPhotos, saveLocalPhoto, discardLocalPhotos,
  STORY_ILLUSTRATION_WIDTH, storyImageReferenceId, validateContent,
} from "../../services/bookImages";
import { newImageRequestId, storyImageApi } from "../../services/storyImageService";
import { shelfStoryLabel, storyShelf } from "../../services/storyShelf";
import {
  addChapter, applyOrganized, removeMemoryFromChapter, chapterAiLabel, chapterLabel, chaptersOf, draftWithChapters, finalizePendingRevision, moveChapter, pendingRevisionResolved, placeMemoryInChapter, proposeInlineXiaoyiInsert, removeChapter, resolvePendingEdit, unassignedMemoryIds, updateChapter,
} from "../../services/chapters";
import { chapterInsertionPoints, ChapterInsertionPoint, insertChapterText } from "../../services/chapterInsertion";
import { logLoadError } from "../../services/loadErrorLog";
import { measurePerformance, startPerformanceMeasure } from '../../services/performanceLog';
import { activeStory, linkStoryMemories, loadStoryFieldHistory, loadStoryHistory, loadStoryRevision, mergeFieldHistory, StoryFieldHistory, StoryHistoryEntry, storyAiContext, storySourceFingerprint, updateStoryBook } from "../../services/storyBooks";
import { clearCurrentStoryId, loadCurrentStoryId, resolveAvailableStoryId, saveCurrentStoryId } from "../../services/storySelection";
import { audioCreatePath } from "../../services/storyAudioService";
import { storySharing, ChapterChange } from "../../services/storySharing";
import { copyRequestId, storyCopies } from "../../services/storyCopies";
import { CHAPTER_PACKAGE_ENABLED, envIsDevelop } from "../../services/chapterPackageGate";
import { exportChapterToCloud, importLastExport } from "../../services/chapterPackageFlow";
import { PackageLayout } from "../../domain/chapterPackage";
import { chapterPackageRequestId, chapterPackages, type ImportTarget } from "../../services/chapterPackageService";
import { chapterClaimToken, claimChapterDelivery, createChapterClaimLink, declineChapterDelivery, importChapterDelivery, listChapterDeliveryContacts, listChapterDeliveryInbox, readChapterDelivery, returnChapter as returnChapterDelivery, sendChapter as sendChapterDelivery } from "../../services/chapterDelivery";
import { CHAPTER_DELIVERY_ENABLED } from "../../config/runtime";
import { chapterPhotoIds, chapterLayoutView, ChapterLayoutViewPage } from "../../services/chapterLayoutView";
import { chapterIdsWithReturns, invalidatePendingReturns, loadPendingReturns, PendingReturn, returnsForChapter, senderLabel } from "../../services/storyReturnsInbox";
import {
  askXiaoyiQuestion, initialXiaoyiPanelData, onXiaoyiAnswerInput, onXiaoyiDraftInput, onXiaoyiWritingInstruction, organizeXiaoyiAnswer, pickArticleLength,
  resetXiaoyiPanel, useXiaoyiDraft, useXiaoyiOriginal, XiaoyiConfig, XiaoyiLandKind, XiaoyiMessage, xiaoyiMessagesAppend,
} from "../../services/xiaoyiCompanion";
import { cancelCaptureAudio, recordCaptureAudio, stopCaptureAudio } from "../../services/captureAudio";
import { classifyImportFiles, readImportTextFile, type ImportFileLike } from "../../services/memoryImport";
import { readCaptureMaterials, sendMemoryCapture, stageCaptureFiles, type MemoryCaptureReceipt } from "../../services/memoryCapture";
import {
  boundedBasisText, buildExternalMaterialTranscript, EXTERNAL_MATERIAL_INSTRUCTION,
  extractReadableEvidence, makeExternalAudioMaterial, makeExternalTextMaterial, MAX_EXTERNAL_MATERIALS,
  readOrPromptExternalText, type XiaoyiExternalMaterial,
} from "../../services/xiaoyiExternalMaterial";

const FALLBACK_REASONS: Record<BiographyFallbackReason, string> = {
  "cloud-disabled": "这个版本关闭了在线 AI",
  "cloud-not-ready": "微信云开发还没连上",
  "consent-declined": "已选择「暂不使用」在线 AI，可到「我的 → 在线 AI 授权」重新选择",
  "ai-not-configured": "整理书稿的云函数还没配置模型",
  "function-missing": "整理书稿的云函数还没部署",
  timeout: "在线 AI 响应超时",
  "cloud-failed": "在线 AI 暂时出错",
  malformed: "在线 AI 返回的内容不完整",
};

type MemoryRow = { id: string; text: string; title: string; excerpt: string; dateLabel: string; createdAt: string; aiLabel: string };
type PendingEditRow = { id: string; kind: string; text: string; label: string; status: string };
type ChapterDrag = { id: string; startIndex: number; startY: number; rowHeight: number; changed: boolean; lastY: number; original: ManuscriptChapter[] };
const imageCount = (content: ManuscriptContent[]) => content.filter(item => item.photoId).length;
const plainText = (content: ManuscriptContent[]) => content.map(item => item.text ?? "").join("");
const memoryDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : `${date.getMonth() + 1}月${date.getDate()}日`;
};
const memoryRow = (memory: MemoryContribution): MemoryRow => ({
  id: memory.id,
  text: (memory.title ? memory.title + "：" : "") + memory.text.slice(0, 60),
  title: memory.title?.trim() || memory.text.slice(0, 16),
  excerpt: memory.text.slice(0, 60),
  dateLabel: memoryDate(memory.createdAt),
  createdAt: memory.createdAt,
  aiLabel: memoryAiLabel(memory),
});

Page({
  data: {
    mailboxBookMode: false, mailboxBook: null as MailboxBook | null, mailboxBookError: "",
    mailboxChapterIndex: -1, bookFilmOpen: false, bookFilmLoading: false, bookFilmError: "",
    bookFilmShareProof: "", forwardedFilm: false, directVideo: false,
    mailboxCover: null as { title: string; subtitle: string; sharedCoverUrl: string; memoryCount: number; chapterCount: number; peopleCount: number; hasImages: boolean } | null,
    mailboxScrollTarget: "",
    filmSaveSource: "", shelfSaving: false, shelfError: "", isReceivedBook: false, differentWebDraft: false,
    bookFilm: null as BookFilm | null, bookFilmShot: null as FilmShot | null,
    bookFilmVideoHeight: 0,
    bookFilmActiveDialogue: null as { shotNo?: number; text: string } | null,
    bookFilmDialogueLines: [] as FilmDialogueLine[],
    bookFilmDetailSections: [] as FilmDetailSection[],
    bookFilmVersions: [] as Array<{ key: string; createdAt?: number; clipId?: string; label: string; latest: boolean; current: boolean; peer?: boolean }>,
    bookFilmPeerFilms: [] as PeerFilm[], activeBookPeerFilm: null as PeerFilm | null,
    bookFilmDraft: null as FilmDraft | null, bookFilmCanEdit: false, bookFilmCanGenerate: false,
    filmEditShotId: "", filmEditValues: {} as Record<string, string>,
    filmEditDirty: false, filmEditBusy: false, filmEditNotice: "",
    filmUpdateJob: null as FilmUpdateJob | null, filmUpdateStage: "", filmUpdateRunning: false, filmUpdateNotice: "",
    retainedDrafts: [] as ChapterDraft[],
    articleSessionId: "",
    articleChatPhotos: [] as Array<{id:string;path:string}>,
    xiaoyiLengthPrompt: false,
    xiaoyiRecording: false,
    xiaoyiExternalMaterials: [] as XiaoyiExternalMaterial[],
    xiaoyiReviewText: "",
    xiaoyiReviewSource: "",
    articleChatInputLimit: ARTICLE_CHAT_INPUT_LIMIT,
    sentenceReview: null as SentenceReview | null,
    sentenceLabels: sentenceEditLabels(),
    mediaSelectedBlock: '', companionToolsOpen: false, birdHintActive: false, mediaBusy: false, mediaStatus: '', mediaAudioId:'', mediaAudioState:'idle' as 'idle'|'loading'|'playing'|'paused',
    mediaPanelKind: '' as ArticleMediaKind | '', mediaPanelText: '', mediaArtDirection: '', mediaReferences: [] as PhoneReferencePhoto[], mediaPickingReference:false, mediaPanelNotice:'',
    article: null as ArticleChapter | null, articleScrollTop: 0, articleScrollTarget: 0, articleWidth: 320, articlePaths: {} as Record<string,string>, articleStatus: "", articleDirty: false,
    openingChapter: null as { title: string; text: string } | null,
    photoMenu: "", photoAction: "", preparingPhoto: false, bookIntroduction: "", editIntroduction: "",
    coverUrl: "", coverImageId: "", preparingSend: false,
    organizeMethod: "insert" as "insert" | "blend", organizeOriginal: "", insertionPoint: "end",
    insertionPoints: [] as ChapterInsertionPoint[], insertionIndex: 0,
    previewInsertion: false, insertionText: "",
    memoryPreviewPhotos: [] as Array<{ id: string; path: string; ai: boolean }>,
    organizeWritingInstruction: "",
    connection: null as MemoryConnection | null, connectionBusy: false, connectionSaving: false, connectionNotice: "", connectionReflection: "",
    organizeCount: 0, organizeBookTitle: "", switchingBook: false,
    organizeBooks: [] as Array<{ id: string; title: string; memberId: string; detail: string; memoryIds: string[] }>, organizeBookKey: "", previewText: "", previewTitle: "", previewAiLabel: "",
    protagonistName: "", memberId: "", storyId: "", savedRevisionId: "", writingMode: "objective" as "objective" | "creative", sources: [] as Array<{ id: string; text: string; byline: string }>,
    sourceCount: 0, draft: null as BiographyDraft | null,
    loading: true, generating: false, saving: false, confirmingOrganize: false, isCloudDraft: false, modeLabel: "", modeNote: "",
    stale: false, showSources: false, editing: false, editTitle: "", editBody: "",
    history: [] as Array<StoryHistoryEntry | ManuscriptRevision>, historyLoading: false, revisionLoading: false, showHistory: false,
    fieldHistory: [] as StoryFieldHistory[], fieldHistoryLoading: false, fieldsOpen: false,
    fieldOpenKey: "", fieldHasMore: false, fieldCursor: "", fieldLoadingMore: false, fieldBlockFilter: "",
    blockInfo: {} as Record<string, string>,
    previewVersion: null as ManuscriptRevision | null,
    loadError: "", storageLabel: "", versionName: "", saveNotice: "",
    keyboardHeight: 0, viewportHeight: 0, navTop: 0, navHeight: 44, navRight: 96, panel: "", moreOpen: false, moreSection: "", editorKeys: [0], pickingPhoto: false, editorReady: false,
    excerptText: "", excerptModuleId: "", excerptSavedId: "", moreActionsOpen: false, multiSelect: false, multiSelectIds: [] as string[], reorderingModule: false, reorderingPicked: false, moreActions: [] as Array<{label:string;action:string;danger?:boolean}>,
    storyImageSelected: false, refreshingStoryImage: false,
    previewBlocks: [] as Array<{ text?: string; path?: string }>,
    previewLayoutPages: [] as ChapterLayoutViewPage[],
    currentLayoutPages: [] as ChapterLayoutViewPage[],
    // "contents" lists the chapters; "chapter" edits one of them. Empty until the first load.
    view: "" as "" | "contents" | "chapter",
    chapterRows: [] as Array<{ id: string; label: string; title: string; localOnly: boolean; memoryCount: number; photoCount: number; hasReturn: boolean }>,
    swipeOpenChapterId: "", draggingChapterId: "",
    chapterLabelText: "", chapterAiLabelText: "", editChapterTitle: "", historyChapterText: "",
    unassigned: [] as MemoryRow[], chapterMemories: [] as MemoryRow[],
    storyOptions: [] as Array<{ title: string; count: number }>, assignMemoryId: "",
    // AI organizing: choose memories, choose a chapter, write it in directly; undo restores the version before.
    articleMemoryOpen: false, articleMemoryLoading: false, articleMemoryNotice: '',
    articleMemoryRows: [] as Array<{id:string; text:string; checked:boolean}>,
    organizeRows: [] as Array<{ id: string; text: string; where: string; checked: boolean }>, organizeTarget: "", canUndo: false,
    // The active chapter's backdrop picture, when it has one and the cloud can serve it.
    backdropUrl: "",
    shareText: "", shareRecipientIds: [] as string[], sharingExcerpt: false, memorizingExcerpt: false,
    shareRecipients: [] as Array<{ id: string; name: string; relation: string; checked: boolean }>,
    articleSending: false,
    protectedCopy: false, chapterPackageOn: CHAPTER_PACKAGE_ENABLED, chapterDeliveryOn: CHAPTER_PACKAGE_ENABLED && CHAPTER_DELIVERY_ENABLED, chapterPackageDev: CHAPTER_PACKAGE_ENABLED && envIsDevelop(), appendOwnText: "", appendingOwn: false, returningOwn: false,
    protectedCanRevise: false, protectedHasDeliveryLineage: false, protectedRevisionRows: [] as Array<{blockId:string;text:string}>, protectedRevisionLayout: null as PackageLayout | null,
    protectedLayoutRows: [] as Array<{pageIndex:number;moduleIndex:number;id:string;kind:string;x:number;y:number}>, protectedRevisionSaving: false,
    chapterReturns: [] as Array<{ returnId: string; senderName: string; text: string }>, decidingReturn: false,
    chapterChanges: [] as Array<{ revisionId: string; by: string; when: string; titleChange: string; blocks: Array<{ index: number; before: string; after: string }> }>, changesOpen: false,
    ...initialXiaoyiPanelData(),
    xiaoyiSelectionLabel: "已定位到当前文章",
    xiaoyiWelcome: "",
    chapterPendingEdits: [] as PendingEditRow[], chapterPendingCount: 0,
  },
  // Native inputs own their live value/cursor. Do not echo the document on each keystroke.
  localDraftKey: "",
  localDraftToken: "",
  editSequence: 0,
  sendEpoch: 0,
  photoEpoch: 0,
  pendingPhotoImportChapter: "",
  editorError: "",
  editSave: undefined as Promise<boolean> | undefined,
  editTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  retryBufferedSave: false,
  titleBuffer: "",
  chapterTitleBuffer: "",
  introductionBuffer: "",
  bodyBuffer: "",
  contentBuffer: [] as ManuscriptContent[],
  chapters: [] as ManuscriptChapter[],
  chapterSwipe: undefined as { id: string; startX: number; startY: number; moved: boolean } | undefined,
  chapterDrag: undefined as ChapterDrag | undefined,
  suppressChapterOpen: false,
  activeChapterId: "",
  bookImagesReady: undefined as Promise<void> | undefined,
  chapterOpenId: 0,
  excerptRequestId: "",
  excerptMemoryPending: undefined as { key: string; memory: MemoryContribution; saved: boolean } | undefined,
  appendOwnRequestId: "",
  pendingReturns: [] as PendingReturn[],
  chapterChangeCache: {} as Record<string, ChapterChange[]>,
  ownFamilyId: "",
  returnDecisionRequests: {} as Record<string, string>,
  returnOwnRequestId: "",
  protectedRevisionAttempt: undefined as { fingerprint: string; requestId: string } | undefined,
  memories: [] as MemoryContribution[],
  photoPaths: {} as Record<string, string>,
  imageIds: {} as Record<string, string>,
  backdropUrls: {} as Record<string, string>,
  editorContext: undefined as WechatMiniprogram.EditorContext | undefined,
  editorLoading: false,
  collecting: false,
  unloaded: false,
  fullWindowHeight: 0,
  lastWindowHeight: 0,
  keyboardOpenAwaitingReveal: false,
  articleCaretEpoch: 0,
  typingPosition: null as { block: string; top: number; node?: WechatMiniprogram.ScrollViewContext } | null,
  selectionEpoch: 0,
  windowWidth: 0,
  refreshId: 0,
  historyRequestId: 0,
  fieldRequestId: 0,
  blockInfoRequestId: 0,
  blockInfoChapter: "",
  revisionRequestId: 0,
  loadingId: 0,
  keyboardListener: undefined as ((event: { height: number }) => void) | undefined,
  revisionId: "",
  sourceFingerprint: "",
  story: undefined as Story | undefined,
  sendSnapshot: undefined as SendSnapshot | undefined,
  sendAccountScope: "",
  pendingSave: undefined as ManuscriptRevision | undefined,
  connectionEpoch: 0,
  connectionDraft: undefined as MemoryContribution | undefined,
  organizeSelection: [] as string[],
  organizeMemories: [] as MemoryContribution[],
  undoState: undefined as { draft: BiographyDraft; fingerprint: string } | undefined,
  pendingStoryImage: undefined as { imageId: string; chapterId: string; url: string } | undefined,

  openOrganizeOnLoad: false,
  requestedMemberId: "",
  requestedStoryKey: "",
  requestedChapterId: "",
  requestedBlockId: "",
  requestedStoryExplicit: false,
  requestedStoryTitle: "",
  requestedMemoryIds: [] as string[],
  storyScopeMemoryIds: undefined as Set<string> | undefined,
  organizeCandidate: undefined as { draft: BiographyDraft; fingerprint: string; chapterId: string; label: string; notice: string; revisionId: string; insertion?: { original: ManuscriptContent[]; pointId: string; photoIds: string[] } } | undefined,
  xiaoyiAskedDimensions: [] as InterviewDimension[],
  xiaoyiConversation: [] as InterviewTurn[],
  xiaoyiContextCapturedText: "",
  xiaoyiLineContext: "",
  xiaoyiLinePosition: null as LinePosition | null,
  xiaoyiCapturedKey: "",
  xiaoyiCapturedSequence: -1,
  xiaoyiCaptureId: 0,
  xiaoyiCapturePending: undefined as Promise<void> | undefined,
  /** 本次「AI 帮我写」贴着选中文字出的那一句问话；开场作为一条对话气泡进聊天流。 */
  xiaoyiDailyQuestion: '',
  /** 这一轮在线 AI 接话成功后要放回正文的新感受，只有真的说了新感受才有值。 */
  xiaoyiDailyPendingFeeling: '',
  /** 上一次回填的新块：连续几轮新感受按说话顺序往后排，不倒插、也不换对话层。 */
  xiaoyiDailyLastBlockId: '',
  xiaoyiDailyFeelings: [] as string[],
  articleConflict: false,
  chapterBaselineStale: false,
  chapterManaging: false,
  articleBase: null as { revisionId: string; version?: number } | null,
  pendingChapterClaim: '',
  articlePending: null as ArticleChapter | null,
  articleAttempt: null as ArticleSaveRequest | null,
  articleSaving: null as Promise<boolean> | null,
  articleTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  bookSyncing: null as Promise<boolean> | null,
  networkListener: undefined as ((event: {isConnected?:boolean; errMsg?:string})=>void) | undefined,
  async loadArticleRecovery(revisionId: string) {
    return loadDraftRecovery(this.story!.id,revisionId);
  },
  syncBookDrafts(): Promise<boolean> {
    if (this.bookSyncing) return this.bookSyncing;
    const task=this.syncBookDraftsNow();
    this.bookSyncing=task;
    void task.finally(()=>{if(this.bookSyncing===task)this.bookSyncing=null;});
    return task;
  },
  async syncBookDraftsNow(): Promise<boolean> {
    const previousNotice = this.data.saveNotice;
    let ok=await this.flushArticle(), changed=false;
    if (this.data.editing && !await this.saveEdits(true)) ok=false;
    const story=this.story;
    if (!story) return ok;
    try {
      if (this.localDraftKey && !story.sourcePolicyRequired) {
        for (const draft of readRetainedChapterDrafts(this.localDraftKey)) {
          try { await syncRetainedDraft(this.localDraftKey,draft.token,story.id); changed=true; }
          catch(error) { ok=false; this.setData({saveNotice:error instanceof Error?error.message:'本机草稿等待自动同步'}); }
        }
        this.setData({retainedDrafts:readRetainedChapterDrafts(this.localDraftKey)});
      }
      for (const chapter of this.chapters) {
        if (chapter.id===this.activeChapterId || !wx.getStorageSync(this.articleKey(chapter.id))?.chapter) continue;
        try {
          await syncStoredArticle(this.articleKey(chapter.id),story.id,id=>this.loadArticleRecovery(id));
          changed=true;
        } catch(error) { ok=false; this.setData({saveNotice:error instanceof Error?error.message:'本机草稿等待自动同步'}); }
      }
      // Saving another chapter can advance the same book while the user keeps typing.
      // Let the active editor reconcile that baseline before any sharing snapshot is used.
      if (changed) {
        if (!await this.flushArticle()) ok=false;
        if (this.data.editing && !await this.saveEdits(true)) ok=false;
        if (!this.unloaded && !this.articlePending && !this.data.editing) await this.refresh();
        else this.chapterBaselineStale=true;
        if (ok && this.data.saveNotice === previousNotice) this.setData({saveNotice:''});
      }
    } catch(error) { ok=false; this.setData({saveNotice:error instanceof Error?error.message:'暂时无法同步，修改已留在本机'}); }
    return ok;
  },
  async recoverArticle(acknowledgedRevisionId?:string): Promise<boolean> {
    const attempt=this.articleAttempt;
    if (!attempt || !this.articlePending) return false;
    const recovery=await this.loadArticleRecovery(acknowledgedRevisionId || attempt.revisionId);
    const base=recovery.base.chapters?.find(c=>c.id===attempt.chapter.id);
    const remote=recovery.draft.chapters?.find(c=>c.id===attempt.chapter.id);
    if (!base || !remote) throw new DraftMergeConflict('章节已被移动或删除');
    // Read pending AFTER the network, so keystrokes made during recovery survive.
    const chapter=mergeArticleChanges(base,acknowledgedRevisionId && this.articlePending===attempt.chapter ? base : this.articlePending,remote);
    this.story=recovery.story;
    this.revisionId=recovery.story.currentRevisionId!;
    this.articleBase={revisionId:this.revisionId,version:this.story.version};
    this.chapters=recovery.draft.chapters!;
    this.articleAttempt=null;
    this.articleConflict=false;
    this.chapterBaselineStale=false;
    this.articlePending=sameArticleContent(chapter,remote) ? null : chapter;
    if (this.articlePending) { if (!this.backupArticle()) throw new Error('本机备份失败，请保持页面打开'); }
    else wx.removeStorageSync(this.articleKey());
    if (!this.data.editing) { this.titleBuffer=recovery.draft.title; this.loadActiveChapter(); }
    this.setData({draft:recovery.draft, editTitle:this.titleBuffer, savedRevisionId:this.revisionId,
      ...this.chapterData(), articleStatus:this.articlePending?'正在保存到云端…':'已保存到云端'});
    this.sendSnapshot=undefined;
    return true;
  },
  articleKey(chapterId?: string) { return `article-draft:${cachedAccountScope()}:${this.story?.id || this.data.storyId}:${chapterId ?? this.activeChapterId}`; },
  onArticleChange(event: { detail: { chapter: ArticleChapter; titleChanged?: boolean; typingBlock?: string } }) {
    const typingBlock = event.detail.typingBlock;
    if (typingBlock && this.data.keyboardHeight && this.data.article?.id === event.detail.chapter.id) {
      this.keepTypingPosition(typingBlock);
    } else this.releaseTypingPosition();
    this.setData({ ...(this.data.sentenceReview ? { sentenceReview: null } : {}) });
    const incoming = event.detail.chapter;
    const latest = this.articlePending || this.data.article;
    const active = this.data.mediaSelectedBlock;
    if (active && !event.detail.titleChanged && !this.data.multiSelect) {
      const block = incoming.content.find(item => item.blockId === active);
      const excerptText = block?.text?.trim() || '';
      if (block && excerptText !== this.data.excerptText) {
        this.setSelection('module', {excerptText, excerptModuleId: excerptText ? this.articleChatModuleId : '', excerptSavedId: ''});
      }
    }
    // The child edits body/layout; its title may predate a still-debounced title input.
    this.articlePending = !event.detail.titleChanged && latest?.id === incoming.id && latest.title !== incoming.title
      ? { ...incoming, title: latest.title } : incoming;
    this.setData({ articleDirty: true, saveNotice: '', articleStatus: this.articleConflict
      ? '修改已留在本机，正在核对最新版本…' : '正在保存到云端…' });
    this.backupArticle();
    if (this.articleTimer) clearTimeout(this.articleTimer);
    this.articleTimer = setTimeout(() => { void this.flushArticle(); }, 1200);
  },
  backupArticle(): boolean {
    const chapter = this.articlePending || this.articleAttempt?.chapter;
    if (!chapter) return true;
    try {
      wx.setStorageSync(this.articleKey(), {
        revisionId: this.articleBase?.revisionId ?? this.revisionId,
        storyVersion: this.articleBase?.version ?? this.story?.version,
        chapter, attempt: this.articleAttempt, conflict: this.articleConflict,
      });
      return true;
    } catch {
      this.setData({ articleStatus: '本机草稿保存失败，请保持本页打开，复制正文后重试' });
      return false;
    }
  },
  async finishArticleNavigation(): Promise<boolean> {
    if (!this.articlePending && !this.articleSaving && !this.articleAttempt) return true;
    if (await this.flushArticle()) return true;
    if (!this.backupArticle()) return false;
    this.setData({ saveNotice: this.data.articleStatus || '修改仅保存在本机，尚未同步到云端。' });
    return true;
  },
  async flushArticle(recoveries = 0): Promise<boolean> {
    if (this.articleTimer) clearTimeout(this.articleTimer);
    if (this.articleSaving) {
      if (!await this.articleSaving) return false;
      // Another waiter may already be saving newer input. Re-enter the guard.
      return this.flushArticle();
    }
    if (!this.articlePending && !this.articleAttempt) return true;
    const story = this.story;
    if (!story?.currentRevisionId || !story.version) return false;
    if (!this.articleAttempt && this.articlePending) {
      this.articlePending = prepareArticleForSave(this.articlePending, this.data.article);
    }
    const snapshot = this.articlePending!;
    if (!this.articleAttempt) this.articleAttempt = { requestId: `request-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`,
      storyId: story.id, revisionId: this.articleBase?.revisionId ?? story.currentRevisionId,
      expectedVersion: this.articleBase?.version ?? story.version, chapter: snapshot, sourceMemoryIds:[...(snapshot.memoryIds || [])] };
    if (!this.backupArticle()) return false;
    const attempt = this.articleAttempt;
    this.articleSaving = (async () => {
      try {
        if (this.articleConflict) {
          if (recoveries >= 3) throw new Error('书稿正在更新，修改已保留，稍后自动重试');
          recoveries++;
          return await this.recoverArticle();
        }
        await ensurePhotoUploads(chapterPhotoIds(attempt.chapter));
        const result = await saveArticle(attempt);
        if (result.version < (this.story?.version || 0)) return await this.recoverArticle(result.revisionId);
        this.story = { ...this.story!, version: result.version, currentRevisionId: result.revisionId,
          memoryIds: [...new Set([...(this.story!.memoryIds || []), ...(attempt.chapter.memoryIds || [])])] };
        this.revisionId = result.revisionId;
        this.articleBase = { revisionId: result.revisionId, version: result.version };
        this.chapters = this.chapters.map(c => c.id === attempt.chapter.id ? attempt.chapter : c);
        this.articleAttempt = null;
        this.markRecentChapter(attempt.chapter.id);
        this.refreshBlockInfo();
        if (this.articlePending === attempt.chapter) {
          this.articlePending = null;
          const stored=wx.getStorageSync(this.articleKey());
          if (stored?.attempt?.requestId===attempt.requestId && sameDraftValue(stored.chapter,attempt.chapter)) wx.removeStorageSync(this.articleKey());
          if (this.activeChapterId === attempt.chapter.id) {
            this.chapterTitleBuffer = attempt.chapter.title;
            this.contentBuffer = attempt.chapter.content.map(block => ({...block}));
            this.bodyBuffer = plainText(this.contentBuffer).replace(/\n+$/, "");
          }
          const articleStatus = result.notifyStatus === 'delivered'
            ? '已保存到云端 · 已通知原作者'
            : result.notifyStatus === 'sender-ask'
              ? '已保存到云端 · 未自动推送（可在「人物」开启）'
              : '已保存到云端';
          this.setData({ article: attempt.chapter, articleDirty: false, articleStatus, savedRevisionId: result.revisionId });
        } else {
          this.backupArticle();
        }
        // The article and the book must advance to the same confirmed revision.
        // Keeping the old manuscript here can restore old titles in later book edits.
        this.setData({
          ...(this.data.draft ? {draft: draftWithChapters(this.data.draft, this.chapters)} : {}),
          chapterRows: this.data.chapterRows.map(row => row.id === attempt.chapter.id
            ? {...row, title: this.articlePending?.title ?? attempt.chapter.title, localOnly: Boolean(this.articlePending)} : row),
        });
        if (webRefOf(story.id)) {
          void pushChapterToWeb(story.id, attempt.chapter).then(sync => {
            if (this.unloaded || this.activeChapterId !== attempt.chapter.id || this.articlePending) return;
            if (sync.status === "conflict") this.setData({ articleStatus: "已保存到云端；网页端已有新版，未覆盖" });
            else if (sync.status === "too_long") this.setData({ articleStatus: "已保存到云端；超出网页单章上限未回写" });
          });
        }
        return true;
      } catch (error) {
        if (isArticleRejected(error)) {
          this.articleAttempt = null;
          this.backupArticle();
          // Input entered while checking must be submitted as a new request.
          if (this.articlePending && !sameDraftValue(this.articlePending, attempt.chapter)) return true;
        }
        if ((error as { code?: string })?.code === 'VERSION_CONFLICT') {
          this.articleConflict = true;
          this.chapterBaselineStale = true;
          this.backupArticle();
          if (recoveries < 3) {
            try { recoveries++; return await this.recoverArticle(); }
            catch (recoveryError) { error=recoveryError; }
          }
        }
        this.setData({ articleStatus: error instanceof Error ? error.message : '保存失败，点这里重试' });
        this.backupArticle();
        return false;
      }
      finally { this.articleSaving = null; }
    })();
    if (!await this.articleSaving) return false;
    return this.articlePending ? this.flushArticle(recoveries) : true;
  },
  onArticleTitle(event: WechatMiniprogram.Input) {
    const base=this.articlePending || this.data.article;
    if(base)this.onArticleChange({detail:{chapter:{...base,title:event.detail.value},titleChanged:true}});
  },
  onArticleTitleBlur(event: WechatMiniprogram.Input) {
    const latest = this.articlePending || this.data.article;
    if (latest && typeof event.detail.value === 'string' && latest.title !== event.detail.value) this.onArticleTitle(event);
    return this.flushArticle();
  },
  async addArticleImage(event: { detail?: { blockId?: string; text?: string } } = {}) {
    if (this.data.pickingPhoto || !this.data.article) return;
    const action = await new Promise<number>(resolve => wx.showActionSheet({
      itemList: ['上传图片', '根据选中文字生成 AI 图片'],
      success: result => resolve(result.tapIndex), fail: () => resolve(-1),
    }));
    if (action < 0 || this.unloaded) return;
    if (action === 1) {
      const text = event.detail?.text?.trim();
      if (!text || !event.detail?.blockId) { wx.showToast({ title: '先点选一块文字，再添加图片', icon: 'none' }); return; }
      // Older chapters receive stable editor IDs on opening; persist those IDs before
      // asking the server to verify the selected block, even when no text was edited.
      const saved = this.chapters.find(chapter => chapter.id === this.activeChapterId);
      if (!saved?.content.some(block => block.blockId === event.detail!.blockId) && !this.articlePending)
        this.onArticleChange({detail:{chapter:this.data.article}});
      if (!await this.flushArticle()) return;
      this.openImages('illustration', { blockId: event.detail.blockId, text });
      return;
    }
    await this.uploadArticleImage();
  },
  async uploadArticleImage() {
    if (this.data.pickingPhoto || !this.data.article) return;
    this.setData({ pickingPhoto: true });
    try {
      const picked = await new Promise<WechatMiniprogram.ChooseMediaSuccessCallbackResult>((resolve,reject) => wx.chooseMedia({ count:1, mediaType:['image'], sizeType:['compressed'], success:resolve, fail:reject }));
      if (!picked.tempFiles[0] || this.unloaded) return;
      const photo = await saveLocalPhoto(picked.tempFiles[0].tempFilePath);
      this.photoPaths[photo.id] = photo.path;
      const chapter = addArticlePhoto(this.articlePending || this.data.article, photo.id);
      this.setData({ article:chapter, articlePaths:{...this.photoPaths} });
      this.onArticleChange({ detail:{chapter} });
    } catch (error) { this.setData({ articleStatus:error instanceof Error?error.message:'没有添加图片' }); }
    finally { this.setData({ pickingPhoto:false }); }
  },
  onArticleChapterAudio(event: { detail?: { kind?: 'music' | 'narration' } }) {
    const kind = event.detail?.kind;
    if (kind === 'music' || kind === 'narration') this.openMediaKind(kind);
  },
  saveCurrentArticle() { return this.data.view === 'chapter' && this.data.article ? this.flushArticle() : this.saveEdits(); },
  /** 顶栏「发送」的唯一职责：打开分包里的统一发送卡片页。 */
  sendCurrentArticle() { void this.openSendCard(); },
  /** 章节页原有的投递子动作（发回原作者 / 网页 / 微信）改成页内选项，不再走系统菜单。 */
  async sendArticle() {
    if (this.data.articleSending) return;
    const chapterId = this.activeChapterId, epoch = this.sendEpoch;
    this.setData({ articleSending: true });
    try {
      if (!await this.finishEditing()) return;
      if (!this.data.chapterDeliveryOn) { this.setData({ articleStatus: '发送功能暂未开放' }); return; }
      const choices = [...(this.data.protectedHasDeliveryLineage ? ['发回原作者'] : []), '发给网页用户'];
      const index = await new Promise<number>(resolve => wx.showActionSheet({ itemList: choices,
        success: result => resolve(result.tapIndex), fail: () => resolve(-1) }));
      const choice = choices[index];
      if (!choice || this.unloaded || epoch !== this.sendEpoch || chapterId !== this.activeChapterId || this.data.view !== 'chapter') return;
      if (choice === '发回原作者') await this.returnChapterDelivery();
      else await this.openChapterDeliveryClaimLink();
    } finally { if (!this.unloaded) this.setData({ articleSending: false }); }
  },
  /**
   * 目录页、章节页与成片页共用的唯一入口：先保存与同步，再带上下文跳发送卡片。
   * 成片是这本书的另一个版本，所以看的是哪一版只决定发送页的默认范围，
   * 绝不因为「在看视频」就另开一条转发通道。书架直接打开的视频也走这里。
   */
  async openSendCard() {
    if (this.data.preparingSend || this.data.panel) return;
    // 收到的成片是别人的独立副本，不能从这里再发起共创（网页侧同样会拒）。
    if (this.data.forwardedFilm) { this.setData({ saveNotice: '这是好友分享的视频，不能从这里发起共创邀请。' }); return; }
    const filmMode = this.data.bookFilmOpen;
    if (filmMode && !this.data.bookFilm) return;
    if (!filmMode && (this.data.protectedCopy || !this.data.draft || !['contents', 'chapter'].includes(this.data.view))) return;
    const view = filmMode ? 'film' : this.data.view, chapterId = this.activeChapterId;
    const epoch = ++this.sendEpoch;
    this.setData({ preparingSend: true, moreOpen: false, moreSection: '' });
    try {
      // 成片是已经导出的版本，不牵涉正在编辑的正文，不需要先收尾正文草稿。
      if (!filmMode) {
        if (!await this.finishEditing() || this.unloaded || epoch !== this.sendEpoch || this.data.view !== view || (view === 'chapter' && this.activeChapterId !== chapterId) || this.data.panel) return;
        if (!await this.allArticlesSynced()) return;
        if (this.unloaded || epoch !== this.sendEpoch || this.data.view !== view || (view === 'chapter' && this.activeChapterId !== chapterId) || this.data.panel) return;
      }
      const story = this.story;
      const hasManuscript = !!story && !story.sourcePolicyRequired && !!this.data.savedRevisionId &&
        Number.isSafeInteger(story.version) && (story.version || 0) >= 1;
      if (!filmMode && !hasManuscript) { this.setData({ saveNotice: '请从书架打开已保存的自有故事，再准备发送' }); return; }
      // 书架直接打开的视频只有 storyId，没有当前书稿版本；发送页改用网页端核验出的范围。
      const mailboxFilm = filmMode && this.data.mailboxBookMode && !this.data.directVideo;
      const storyId = filmMode ? this.data.storyId : story!.id;
      if (!(mailboxFilm ? this.mailboxBookId : storyId)) { this.setData({ saveNotice: '请从书架打开已保存的故事，再准备发送' }); return; }
      // 正文里选中的文字只作摘录候选；正文默认当前章，目录默认整书，成片默认该版成片。
      const excerpt = !filmMode && view === 'chapter' ? (this.data.excerptText || '').trim() : '';
      const exportedAt = filmMode && Number.isSafeInteger(this.data.bookFilm?.exportedAt) ? this.data.bookFilm!.exportedAt : undefined;
      const url = sendCardPath(storyId, view, exportedAt,
        hasManuscript ? { revisionId: this.data.savedRevisionId, version: story!.version! } : undefined)
        + (!filmMode && view === 'chapter' && chapterId ? '&chapterId=' + encodeURIComponent(chapterId) : '')
        + (mailboxFilm ? '&mailboxId=' + encodeURIComponent(this.mailboxBookId) + '&mailboxToken=' + encodeURIComponent(this.mailboxBookToken) : '')
        + (excerpt ? '&excerpt=' + encodeURIComponent(excerpt) : '');
      stageSendSnapshot(this.sendSnapshot);
      await new Promise<void>((resolve, reject) => wx.navigateTo({ url, success: () => resolve(), fail: reject }));
    } catch {
      stageSendSnapshot(undefined);
      if (!this.unloaded && epoch === this.sendEpoch) this.setData({ saveNotice: '发送页面暂未打开，请重试。已有书稿不受影响。' });
    } finally {
      if (!this.unloaded) this.setData({ preparingSend: false });
    }
  },

  pendingWebRef: "",
  webSyncedStoryIds: new Set<string>(),
  mailboxBookId: "", mailboxBookToken: "", bookFilmEpoch: 0, mailboxBookEpoch: 0, mailboxBookHidden: false, mailboxReceiveAttempted: false,
  filmPollTimer: 0 as unknown as ReturnType<typeof setTimeout>,
  filmTouch: null as { x: number; y: number } | null,
  async loadMailboxBook() {
    const epoch = ++this.mailboxBookEpoch;
    this.setData({ mailboxBookError: "", mailboxBook: null, mailboxCover: null });
    try {
      const document = await readMailboxBook(this.mailboxBookId, this.mailboxBookToken);
      if (epoch !== this.mailboxBookEpoch || this.unloaded) return;
      const cover = { title: document.title, subtitle: document.chapters.length ? `已分享 ${document.chapters.length} 章` : "",
        sharedCoverUrl: sharedBookCoverUrl(document.coverUrl), chapterCount: document.chapters.length, memoryCount: 0, peopleCount: 0,
        hasImages: Boolean(document.images?.length) };
      this.setData({ mailboxBook: document, mailboxCover: cover });
      if (document.mine === false && document.canSave === true && !this.mailboxReceiveAttempted) {
        this.mailboxReceiveAttempted = true;
        await this.saveReceivedBook();
      }
    } catch {
      if (epoch === this.mailboxBookEpoch && !this.unloaded) {
        if (this.data.bookFilmOpen) this.closeBookFilm();
        this.setData({ mailboxBookError: "暂时无法读取这本书，请重试。" });
      }
    }
  },
  openStoryChapters() {
    this.setData({ mailboxScrollTarget: "" }, () => this.setData({ mailboxScrollTarget: "mailbox-chapters" }));
  },
  openStoryImages() { this.openMailboxDetails(); },
  onSharedCoverError(event: { currentTarget: { dataset: { cover?: string } } }) {
    const cover = this.data.mailboxCover;
    if (cover?.sharedCoverUrl && cover.sharedCoverUrl === event.currentTarget.dataset.cover)
      this.setData({ mailboxCover: { ...cover, sharedCoverUrl: "" } });
  },
  openMailboxDetails() {
    if (!this.data.mailboxBook) return;
    const id = encodeURIComponent(this.mailboxBookId);
    const token = this.mailboxBookToken;
    wx.navigateTo({ url: `/packages/web-mailbox/pages/index/index?id=${id}${token ? "&token=" + encodeURIComponent(token) : ""}` });
  },
  openMailboxChapter(event: WechatMiniprogram.TouchEvent) {
    this.setData({ mailboxChapterIndex: Number(event.currentTarget.dataset.index) });
  },
  mailboxBookBack() {
    if (this.data.forwardedFilm || this.data.directVideo) { wx.navigateBack({ fail: () => wx.reLaunch({ url: "/pages/index/index" }) }); return; }
    if (this.data.bookFilmOpen) this.closeBookFilm();
    else if (this.data.mailboxChapterIndex !== -1) this.setData({ mailboxChapterIndex: -1 });
    else wx.navigateBack({ fail: () => wx.reLaunch({ url: "/pages/index/index" }) });
  },
  startBookFilmSwipe(event: WechatMiniprogram.TouchEvent) {
    const touch = event.touches[0];
    this.filmTouch = touch && event.touches.length === 1 && !this.data.keyboardHeight ? { x: touch.clientX, y: touch.clientY } : null;
  },
  cancelBookFilmSwipe() { this.filmTouch = null; },
  endBookFilmSwipe(event: WechatMiniprogram.TouchEvent) {
    const start = this.filmTouch;
    this.filmTouch = null;
    const touch = event.changedTouches[0];
    if (start && touch && leftSwipeFromCover(start, { x: touch.clientX, y: touch.clientY })) void this.openCoverVideo();
  },
  openCoverVideo() {
    const webRef = webRefOf(this.data.storyId);
    if (webRef) return wx.navigateTo({ url: workPath(webRef, "media") });
    return this.openBookFilm();
  },
  syncBookFilmReading(film: BookFilm | null, draft: FilmDraft | null, shot: FilmShot | null) {
    const view = buildFilmReadingView(film, draft, shot);
    this.setData({
      bookFilmActiveDialogue: view.activeDialogue,
      bookFilmDialogueLines: view.dialogueLines,
      bookFilmDetailSections: view.detailSections,
    });
  },
  applyBookFilm(film: BookFilm | null, state?: BookFilmState | null) {
    const peerFilms = state?.peerFilms ?? [];
    const draft = state?.draft ?? null;
    const shot = filmShotAt(film?.shotRanges ?? [], 0);
    const reading = buildFilmReadingView(film, draft, shot);
    const versions = [
      ...(state?.versions ?? []).map((version, index) => ({
        key: `v:${version.createdAt}`,
        createdAt: version.createdAt,
        label: filmVersionLabel(version.createdAt),
        latest: index === 0,
        current: version.createdAt === film?.exportedAt,
      })),
      ...peerFilms.map(peer => ({
        key: `p:${peer.clipId}`,
        clipId: peer.clipId,
        label: `${peer.authorName} · ${peer.durationLabel} · 好友回传`,
        latest: false,
        current: false,
        peer: true,
      })),
    ];
    this.setData({
      bookFilm: film, bookFilmShot: shot,
      bookFilmVideoHeight: 0,
      bookFilmActiveDialogue: reading.activeDialogue,
      bookFilmDialogueLines: reading.dialogueLines,
      bookFilmDetailSections: reading.detailSections,
      bookFilmVersions: versions, bookFilmDraft: draft,
      bookFilmPeerFilms: peerFilms, activeBookPeerFilm: null,
      bookFilmCanEdit: Boolean(state?.capabilities.canEdit && state.draft),
      bookFilmCanGenerate: Boolean(state?.capabilities.canGenerate && state.draft),
      filmEditShotId: "", filmEditValues: {}, filmEditDirty: false, filmEditNotice: "",
    });
  },
  async openBookFilm() {
    if (this.data.editing || this.data.saving || this.data.generating || this.data.bookFilmLoading) return;
    const epoch = ++this.bookFilmEpoch, storyId = this.data.storyId;
    this.setData({ bookFilmOpen: true, bookFilm: null, bookFilmLoading: true, bookFilmError: "", bookFilmShot: null, filmSaveSource: "",
      bookFilmVideoHeight: 0, bookFilmActiveDialogue: null, bookFilmDialogueLines: [], bookFilmDetailSections: [],
      bookFilmVersions: [], bookFilmPeerFilms: [], activeBookPeerFilm: null, bookFilmDraft: null, bookFilmCanEdit: false, bookFilmCanGenerate: false, filmEditShotId: "", filmEditValues: {}, filmEditDirty: false, filmEditNotice: "",
      filmUpdateJob: null, filmUpdateStage: "", filmUpdateRunning: false, filmUpdateNotice: "",
      ...(!this.data.forwardedFilm ? { bookFilmShareProof: "" } : {}) });
    this.clearFilmPoll();
    try {
      if (this.data.forwardedFilm) {
        const film = await readForwardedBookFilm(this.data.bookFilmShareProof);
        if (!this.unloaded && epoch === this.bookFilmEpoch && storyId === this.data.storyId) {
          this.setData({ filmSaveSource: typeof film.saveSource === "string" ? film.saveSource : "" });
          this.applyBookFilm(film);
        }
      } else if (this.data.mailboxBookMode && !this.data.directVideo) {
        const document = await readMailboxBook(this.mailboxBookId, this.mailboxBookToken);
        const film = document.media.find(item => item.kind === "video" && item.finished) ?? null;
        if (!this.unloaded && epoch === this.bookFilmEpoch && storyId === this.data.storyId) this.applyBookFilm(film);
      } else {
        const state = await readBookFilmState(storyId);
        if (!this.unloaded && epoch === this.bookFilmEpoch && storyId === this.data.storyId) this.applyBookFilm(state.film, state);
      }
    } catch {
      if (!this.unloaded && epoch === this.bookFilmEpoch)
        this.setData({ bookFilmError: this.data.forwardedFilm ? "视频暂时无法打开，链接可能已过期或被撤销。" : "成片暂时无法读取，请重试。" });
    } finally {
      if (!this.unloaded && epoch === this.bookFilmEpoch) this.setData({ bookFilmLoading: false });
    }
  },
  async reloadBookFilm(exportedAt?: number) {
    if (this.data.filmEditDirty) {
      this.setData({ filmEditNotice: "先保存当前修改，再切换到其他版本。" });
      return;
    }
    const epoch = ++this.bookFilmEpoch, storyId = this.data.storyId;
    this.setData({ bookFilmLoading: true, bookFilmError: "" });
    try {
      const state = await readBookFilmState(storyId, exportedAt);
      if (this.unloaded || epoch !== this.bookFilmEpoch || storyId !== this.data.storyId) return;
      if (!state.film) {
        this.setData({ bookFilmError: "找不到这个版本，请重新打开视频页。" });
        return;
      }
      this.applyBookFilm(state.film, state);
    } catch {
      if (!this.unloaded && epoch === this.bookFilmEpoch) this.setData({ bookFilmError: "视频暂时无法打开，请重试。" });
    } finally {
      if (!this.unloaded && epoch === this.bookFilmEpoch) this.setData({ bookFilmLoading: false });
    }
  },
  async selectBookFilmVersion(event: { currentTarget: { dataset: { exportedAt?: number; clipId?: string } } }) {
    const clipId = String(event.currentTarget.dataset.clipId || "");
    if (clipId) {
      if (this.data.bookFilmLoading) return;
      const found = (this.data.bookFilmPeerFilms as PeerFilm[]).find(item => item.clipId === clipId);
      if (!found) return;
      this.setData({ activeBookPeerFilm: found, bookFilmVideoHeight: 0, filmEditShotId: "", filmEditDirty: false, filmEditNotice: "" });
      return;
    }
    const exportedAt = Number(event.currentTarget.dataset.exportedAt);
    if (!Number.isSafeInteger(exportedAt) || exportedAt < 1 || this.data.bookFilmLoading) return;
    if (this.data.activeBookPeerFilm) {
      this.setData({ activeBookPeerFilm: null, bookFilmVideoHeight: 0 });
      this.syncBookFilmReading(this.data.bookFilm, this.data.bookFilmDraft, this.data.bookFilmShot);
      if (exportedAt === this.data.bookFilm?.exportedAt) return;
    }
    if (exportedAt === this.data.bookFilm?.exportedAt) return;
    await this.reloadBookFilm(exportedAt);
  },
  selectFilmShot(event: { currentTarget: { dataset: { index?: number } } }) {
    if (!this.data.bookFilmCanEdit || !this.data.bookFilmDraft) return;
    const index = Number(event.currentTarget.dataset.index);
    const shot = this.data.bookFilmDraft.shots[index];
    if (!shot) return;
    if (typeof wx.createVideoContext === "function" && shot.startMs !== undefined) {
      wx.createVideoContext("book-film-player").seek(shot.startMs / 1000);
    }
    const nextShot = filmShotAt(this.data.bookFilm?.shotRanges ?? [], (shot.startMs ?? 0) / 1000) ?? this.data.bookFilmShot;
    this.setData({
      filmEditShotId: shot.shotId,
      filmEditValues: {
        scriptText: shot.scriptText, dialogue: shot.dialogue,
        videoPrompt: shot.videoPrompt, promptDraft: shot.promptDraft, sound: shot.sound,
      },
      bookFilmShot: nextShot,
      filmEditDirty: false, filmEditNotice: "",
    });
    this.syncBookFilmReading(this.data.bookFilm, this.data.bookFilmDraft, nextShot);
  },
  onFilmFieldInput(event: { currentTarget: { dataset: { field?: string } }; detail: { value?: string } }) {
    const field = event.currentTarget.dataset.field;
    const draft = this.data.bookFilmDraft;
    if (!field || !draft || !this.data.filmEditShotId) return;
    const shot = draft.shots.find(item => item.shotId === this.data.filmEditShotId);
    if (!shot) return;
    const values = { ...this.data.filmEditValues, [field]: String(event.detail.value ?? "") };
    const original = shot as unknown as Record<string, unknown>;
    const dirty = FILM_EDIT_FIELDS.some(item => (values[item.key] ?? "") !== (typeof original[item.key] === "string" ? original[item.key] : ""));
    this.setData({ filmEditValues: values, filmEditDirty: dirty, filmEditNotice: "" });
  },
  async updateFilm() {
    const draft = this.data.bookFilmDraft, film = this.data.bookFilm;
    if (!draft || !film?.exportedAt || !this.data.filmEditShotId || !this.data.filmEditDirty ||
        this.data.filmEditBusy || this.data.filmUpdateRunning) return;
    const shot = draft.shots.find(item => item.shotId === this.data.filmEditShotId);
    if (!shot) return;
    const original = shot as unknown as Record<string, unknown>;
    const edits: FilmEdit[] = FILM_EDIT_FIELDS.flatMap(item => {
      const value = this.data.filmEditValues[item.key] ?? "";
      return value !== (typeof original[item.key] === "string" ? original[item.key] : "")
        ? [{ shotId: shot.shotId, field: item.key, value }] : [];
    });
    if (!edits.length) {
      this.setData({ filmEditDirty: false, filmEditNotice: "没有需要保存的改动。" });
      return;
    }
    this.setData({ filmEditBusy: true, filmEditNotice: "" });
    try {
      const result = await startBookFilmUpdate({
        storyId: this.data.storyId, filmCreatedAt: film.exportedAt,
        expectedStoryRevision: draft.storyRevision, edits,
      });
      if (this.unloaded) return;
      const notice = filmUpdateStartNotice(result);
      if (result.status === "saved" || result.status === "queued" || result.status === "quote_required" || result.status === "empty") {
        this.mergeSavedFilmEdits(result.storyRevision);
      }
      this.setData({ filmEditNotice: notice, filmUpdateNotice: "" });
      const job = result.job;
      if (job) {
        this.setData({
          filmUpdateJob: job, filmUpdateStage: filmUpdateStageLabel(job),
          filmUpdateRunning: job.status === "queued" || job.status === "running",
        });
        if (job.status === "queued" || job.status === "running") this.scheduleFilmPoll(job.id);
      }
    } catch {
      if (!this.unloaded) this.setData({ filmEditNotice: "暂时无法更新，请重试。" });
    } finally {
      if (!this.unloaded) this.setData({ filmEditBusy: false });
    }
  },
  mergeSavedFilmEdits(storyRevision?: number) {
    const draft = this.data.bookFilmDraft, shotId = this.data.filmEditShotId;
    if (!draft || !shotId) return;
    const values = this.data.filmEditValues;
    const shots = draft.shots.map(item => item.shotId === shotId
      ? { ...item, ...Object.fromEntries(FILM_EDIT_FIELDS.map(field => [field.key, values[field.key] ?? ""])) }
      : item);
    this.setData({
      bookFilmDraft: { ...draft, storyRevision: storyRevision ?? draft.storyRevision, shots },
      filmEditDirty: false,
    });
  },
  clearFilmPoll() {
    if (this.filmPollTimer) {
      clearTimeout(this.filmPollTimer);
      this.filmPollTimer = 0 as unknown as ReturnType<typeof setTimeout>;
    }
  },
  scheduleFilmPoll(jobId: string) {
    this.clearFilmPoll();
    this.filmPollTimer = setTimeout(() => { void this.pollFilmUpdate(jobId); }, 2000) as unknown as ReturnType<typeof setTimeout>;
  },
  async pollFilmUpdate(jobId: string) {
    if (this.unloaded || !this.data.bookFilmOpen) return;
    try {
      const job = await readBookFilmUpdateJob(this.data.storyId, jobId);
      if (this.unloaded || !job || job.id !== jobId) return;
      this.setData({ filmUpdateJob: job, filmUpdateStage: filmUpdateStageLabel(job) });
      if (job.status === "succeeded") {
        const viewingBase = !this.data.bookFilm || this.data.bookFilm.exportedAt === job.baseFilmCreatedAt;
        this.setData({ filmUpdateRunning: false });
        if (viewingBase) {
          await this.reloadBookFilm();
          if (!this.unloaded) this.setData({ filmEditNotice: "新版已生成，正在播放新版；原片仍可从版本里回看。" });
        } else {
          this.setData({ filmEditNotice: "新版已生成，可在版本里打开。" });
        }
        return;
      }
      if (job.status === "failed" || job.status === "interrupted") {
        this.setData({ filmUpdateRunning: false, filmEditNotice: job.error || "这次更新没有完成，可重试。" });
        return;
      }
      this.scheduleFilmPoll(jobId);
    } catch {
      this.scheduleFilmPoll(jobId);
    }
  },
  async generateBookFilm() {
    const draft = this.data.bookFilmDraft;
    if (!draft || !this.data.bookFilmCanGenerate || this.data.filmUpdateRunning || this.data.filmEditBusy) return;
    this.setData({ filmEditBusy: true, filmEditNotice: "" });
    try {
      const result = await startBookFilmExport(this.data.storyId, draft.storyRevision);
      if (this.unloaded) return;
      const notice = result.status === "conflict" || result.status === "empty"
        ? (result.error || filmUpdateStartNotice(result)) : filmUpdateStartNotice(result);
      this.setData({ filmEditNotice: notice, filmUpdateNotice: "" });
      if (result.job) {
        this.setData({
          filmUpdateJob: result.job, filmUpdateStage: filmUpdateStageLabel(result.job),
          filmUpdateRunning: result.job.status === "queued" || result.job.status === "running",
        });
        if (result.job.status === "queued" || result.job.status === "running") this.scheduleFilmPoll(result.job.id);
      }
    } catch {
      if (!this.unloaded) this.setData({ filmEditNotice: "暂时无法生成成片，请重试。" });
    } finally {
      if (!this.unloaded) this.setData({ filmEditBusy: false });
    }
  },
  async retryFilmUpdate() {
    const job = this.data.filmUpdateJob;
    if (!job || this.data.filmEditBusy) return;
    this.setData({ filmEditBusy: true, filmEditNotice: "" });
    try {
      const next = await retryBookFilmUpdate(this.data.storyId, job.id);
      if (this.unloaded) return;
      if (!next) {
        this.setData({ filmEditNotice: "任务已失效，请重新选择镜头后再更新。" });
        return;
      }
      this.setData({
        filmUpdateJob: next, filmUpdateStage: filmUpdateStageLabel(next),
        filmUpdateRunning: next.status === "queued" || next.status === "running",
      });
      if (next.status === "queued" || next.status === "running") this.scheduleFilmPoll(next.id);
    } catch {
      if (!this.unloaded) this.setData({ filmEditNotice: "暂时无法重试，请稍后再试。" });
    } finally {
      if (!this.unloaded) this.setData({ filmEditBusy: false });
    }
  },
  async saveReceivedBook() {
    const document = this.data.mailboxBook;
    const id = this.data.forwardedFilm ? this.data.filmSaveSource
      : document?.canSave === true && document.mine === false && this.mailboxBookId;
    if (!id || this.data.shelfSaving) return;
    this.setData({ shelfSaving: true, shelfError: "" });
    try {
      const storyId = await saveMailboxBook(id, this.mailboxBookToken);
      if (!this.unloaded) {
        saveCurrentStoryId(storyId);
        await wx.reLaunch({ url: "/pages/index/index" });
      }
    } catch (error) {
      if (!this.unloaded) this.setData({ shelfError: error instanceof Error ? error.message : "暂时无法打开副本，请重试。" });
    } finally {
      if (!this.unloaded) this.setData({ shelfSaving: false });
    }
  },
  openReceivedMaterials() {
    if (receivedBookId(this.data.storyId))
      wx.navigateTo({ url: "/packages/web-mailbox/pages/index/index?savedBookId=" + this.data.storyId });
  },
  closeBookFilm() {
    ++this.bookFilmEpoch;
    this.setData({ bookFilmOpen: false, bookFilm: null, bookFilmLoading: false, bookFilmError: "", bookFilmShot: null, bookFilmShareProof: "",
      bookFilmVideoHeight: 0, bookFilmActiveDialogue: null, bookFilmDialogueLines: [], bookFilmDetailSections: [],
      bookFilmVersions: [], bookFilmDraft: null, bookFilmCanEdit: false, bookFilmCanGenerate: false, filmEditShotId: "", filmEditValues: {}, filmEditDirty: false, filmEditBusy: false, filmEditNotice: "",
      filmUpdateJob: null, filmUpdateStage: "", filmUpdateRunning: false, filmUpdateNotice: "" });
    this.clearFilmPoll();
  },
  onBookFilmMeta(event: { detail?: { width?: number; height?: number } }) {
    if (!this.data.bookFilmOpen) return;
    const width = Number(event?.detail?.width);
    const height = Number(event?.detail?.height);
    const info = typeof wx.getWindowInfo === "function" ? wx.getWindowInfo() : { windowWidth: 375, windowHeight: 812 };
    const nextHeight = filmPlayerHeightPx(width, height, info.windowWidth, info.windowHeight);
    if (nextHeight > 0 && nextHeight !== this.data.bookFilmVideoHeight) {
      this.setData({ bookFilmVideoHeight: nextHeight });
    }
  },
  onBookFilmTime(event: { detail: { currentTime: number } }) {
    if (!this.data.bookFilmOpen || !this.data.bookFilm) return;
    const next = filmShotAt(this.data.bookFilm?.shotRanges ?? [], event.detail.currentTime);
    if (next?.startMs !== this.data.bookFilmShot?.startMs) {
      this.setData({ bookFilmShot: next });
      this.syncBookFilmReading(this.data.bookFilm, this.data.bookFilmDraft, next);
    }
  },
  onBookFilmError() {
    if (this.data.bookFilmOpen) {
      this.setData({
        bookFilm: null, bookFilmShot: null,
        bookFilmVideoHeight: 0, bookFilmActiveDialogue: null, bookFilmDialogueLines: [], bookFilmDetailSections: [],
        bookFilmError: "成片暂时无法播放，请重新读取。",
      });
    }
  },

  onLoad(options: { storyId?: string; memberId?: string; chapterId?: string; chapterTitle?: string; blockId?: string; memoryIds?: string; chapterClaim?: string; articleSession?: string; mailboxId?: string; mailboxToken?: string; filmShare?: string; view?: string } = {}) {
    if (options.filmShare) {
      this.unloaded = false;
      this.setData({ mailboxBookMode: true, forwardedFilm: true, bookFilmOpen: true,
        bookFilmShareProof: options.filmShare,
        viewportHeight: wx.getWindowInfo().windowHeight });
      this.updateBookNavigation();
      if (bookFilmProof(options.filmShare)) void this.openBookFilm();
      else this.setData({ bookFilmError: "视频链接无效。" });
      return;
    }
    if (options.mailboxId !== undefined) {
      this.mailboxBookId = mailboxReceiptId(options.mailboxId) ? options.mailboxId : "";
      this.mailboxBookToken = mailboxShareToken(options.mailboxToken) ? options.mailboxToken : "";
      this.unloaded = false;
      wx.hideShareMenu?.({ menus: ["shareAppMessage", "shareTimeline"] });
      this.setData({ mailboxBookMode: true, viewportHeight: wx.getWindowInfo().windowHeight });
      this.updateBookNavigation();
      if (this.mailboxBookId) void this.loadMailboxBook();
      else this.setData({ mailboxBookError: "这份故事分享链接无效。" });
      return;
    }
    if (options.view === "film") {
      this.unloaded = false;
      this.setData({ mailboxBookMode: true, directVideo: true, bookFilmOpen: true,
        storyId: bookStoryId(options.storyId) ? options.storyId : "", viewportHeight: wx.getWindowInfo().windowHeight });
      this.updateBookNavigation();
      void this.openBookFilm();
      return;
    }
    this.webSyncedStoryIds = new Set<string>();
    if (isWebWork(options.storyId || "")) {
      this.pendingWebRef = options.storyId!;
    }
    this.pendingChapterClaim = /^[A-Za-z0-9_-]{43}$/.test(options.chapterClaim || '') ? options.chapterClaim! : '';
    this.sendSnapshot = undefined;
    this.sendAccountScope = "";
    this.setData({articleSessionId:options.articleSession || "", sentenceLabels: sentenceEditLabels(wx.getAppBaseInfo?.().language)});
    this.openOrganizeOnLoad = options.memoryIds !== undefined || !!options.articleSession;
    this.requestedMemberId = options.memberId || "";
    this.requestedStoryExplicit = Boolean(options.storyId);
    this.requestedStoryKey = options.storyId || loadCurrentStoryId();
    this.requestedChapterId = options.chapterId || "";
    this.requestedBlockId = (() => {
      if (!options.blockId) return "";
      try { return decodeURIComponent(options.blockId); } catch { return options.blockId; }
    })();
    if (options.articleSession && options.chapterTitle) this.requestedStoryTitle = options.chapterTitle;
    this.requestedMemoryIds = options.articleSession ? [options.articleSession] : (options.memoryIds || "").split(",").filter(Boolean);
    if (options.chapterId) { this.activeChapterId = options.chapterId; this.setData({ view: "chapter" }); }
    this.unloaded = false;
    // 非 data 字段挂在页面定义上，每次打开都从干净状态开始，避免串到上一次的书。
    this.chapterChangeCache = {};
    this.ownFamilyId = "";
    const window = wx.getWindowInfo();
    this.fullWindowHeight = window.screenHeight || window.windowHeight;
    this.windowWidth = window.windowWidth;
    this.lastWindowHeight = window.windowHeight || this.fullWindowHeight;
    this.setData({ viewportHeight: this.fullWindowHeight });
    this.updateBookNavigation();
    this.keyboardListener = event => this.onKeyboardHeight({ detail: event });
    wx.onKeyboardHeightChange(this.keyboardListener);
    this.networkListener=event=>{if(event.isConnected && !this.unloaded)void this.syncBookDrafts();};
    wx.onNetworkStatusChange(this.networkListener);
  },
  onResize(event: { size: { windowHeight: number; windowWidth: number } }) {
    const size = event.size;
    // 部分机型收起键盘不回调 0 值；窗口高度回升时清掉滞留的键盘高度，避免底部留白。
    const closed = this.data.keyboardHeight && size.windowHeight > this.lastWindowHeight + 2 &&
      size.windowHeight >= this.fullWindowHeight - 2;
    this.lastWindowHeight = size.windowHeight;
    // Keyboard resize events may arrive before the height event. Never adopt the
    // shrunken same-width viewport as the next baseline, or subtract the IME twice.
    if (size.windowWidth !== this.windowWidth || size.windowHeight > this.fullWindowHeight) {
      this.windowWidth = size.windowWidth;
      this.fullWindowHeight = wx.getWindowInfo().screenHeight || size.windowHeight + this.data.keyboardHeight;
      this.updateBookNavigation();
    }
    this.updateViewport(closed ? 0 : this.data.keyboardHeight);
  },
  updateBookNavigation() {
    const window = wx.getWindowInfo();
    const navTop = window.statusBarHeight || 0;
    const capsule = wx.getMenuButtonBoundingClientRect?.();
    const valid = capsule && capsule.left > 0 && capsule.height > 0 && capsule.top >= navTop;
    this.setData({navTop, navHeight:valid ? Math.max(44, capsule.height + 2 * (capsule.top - navTop)) : 44,
      navRight:valid ? window.windowWidth - capsule.left + 8 : 96});
  },
  onBookBack() { if (this.data.bookFilmOpen) return this.closeBookFilm(); return this.data.panel ? this.closePanel() : this.onBack(); },
  showBookStatus() {
    const retryLoad = Boolean(this.data.loadError);
    const retrySave = !this.data.saving && (this.data.articleDirty || this.data.editing);
    const openPrefs = !retryLoad && !retrySave && Boolean(this.data.storyId) && this.data.articleStatus.includes('未自动推送');
    wx.showModal({title:retryLoad ? '加载状态' : '保存状态',
      content:this.data.loadError || this.data.articleStatus || this.data.saveNotice || '修改会自动保存。',
      showCancel:retryLoad || retrySave || openPrefs,
      confirmText:retryLoad ? '重新加载' : retrySave ? '重试保存' : openPrefs ? '去开启' : '知道了',
      success:result=>{if(result.confirm && !this.unloaded) {
        if(retryLoad) this.retryLoad();
        else if(retrySave) void this.saveCurrentArticle();
        else if(openPrefs) {
          const peopleId = webRefOf(this.data.storyId) || this.data.storyId;
          wx.navigateTo({ url: `/pages/room/room?storyId=${encodeURIComponent(peopleId)}` });
        }
      }}});
  },
  updateViewport(height?: number) {
    const keyboardHeight = height ?? this.data.keyboardHeight;
    const prevKeyboardHeight = this.data.keyboardHeight;
    // Apply the viewport and the keyboard CSS class together. Removing the
    // bottom clearance before shrinking the viewport clamps the scroll offset.
    const viewportHeight = this.fullWindowHeight
      ? Math.max(180, this.fullWindowHeight - keyboardHeight) : this.data.viewportHeight;
    if (keyboardHeight === prevKeyboardHeight && viewportHeight === this.data.viewportHeight) return;
    this.articleCaretEpoch++;
    if (!keyboardHeight) { this.releaseTypingPosition(); this.keyboardOpenAwaitingReveal = false; }
    else if (keyboardHeight > prevKeyboardHeight) this.keyboardOpenAwaitingReveal = true;
    const revealAfterResize = keyboardHeight > prevKeyboardHeight;
    this.setData({keyboardHeight, viewportHeight}, () => {
      if (!revealAfterResize || !this.keyboardOpenAwaitingReveal || keyboardHeight !== this.data.keyboardHeight ||
          this.unloaded || this.data.panel || this.data.xiaoyiOpen || this.data.view !== 'chapter') return;
      const editor = this.selectComponent?.('#article-editor') as { revealFocusedBlock?: () => boolean } | undefined;
      if (editor?.revealFocusedBlock?.()) this.keyboardOpenAwaitingReveal = false;
    });
  },
  /** 选中态的唯一写入口：手势、键盘、面板都不许顺手改选区；改一次就作废挂起的自动滚动。 */
  setSelection(source: 'module'|'multiselect'|'cancel'|'action'|'chapter', patch: Record<string, unknown>) {
    if (!['module','multiselect','cancel','action','chapter'].includes(source)) return;
    this.selectionEpoch++;
    this.articleCaretEpoch++;
    this.setData(patch);
  },
  resetChapterSelection() {
    this.stopReorderAutoScroll(false);
    if (!this.data.excerptText && !this.data.excerptModuleId && !this.data.excerptSavedId &&
        !this.data.moreActionsOpen && !this.data.multiSelect && !this.data.multiSelectIds.length &&
        !this.data.reorderingModule && !this.data.reorderingPicked) return;
    this.setSelection('chapter', {
      excerptText: "", excerptModuleId: "", excerptSavedId: "",
      moreActionsOpen: false, multiSelect: false, multiSelectIds: [],
      reorderingModule: false, reorderingPicked: false,
    });
  },
  // A programmatic jump (review, title or a new line) supersedes the old line.
  setArticleScrollTop(value: number) {
    this.releaseTypingPosition();
    const next = Math.max(0, value);
    this.setData({ articleScrollTop: next, articleScrollTarget: next });
  },
  releaseTypingPosition() { this.typingPosition = null; },
  keepTypingPosition(block: string) {
    if (this.typingPosition?.block === block) return;
    const position = {block, top: Math.max(0, this.data.articleScrollTop)};
    this.typingPosition = position;
    this.createSelectorQuery().select('.article-scroll').node().exec(results => {
      if (this.typingPosition !== position) return;
      const node = results[0]?.node;
      if (!node?.scrollTo) { this.releaseTypingPosition(); return; }
      this.typingPosition.node = node;
      this.correctTypingScroll();
    });
  },
  correctTypingScroll() {
    const position = this.typingPosition;
    if (!position?.node || this.data.articleScrollTop <= position.top + 2 ||
        this.unloaded || this.data.panel || this.data.xiaoyiOpen || this.data.view !== 'chapter') return;
    // The native textarea may pan again after the save acknowledgement.
    // scrollTo also works when the last requested scroll-top has not changed.
    position.node.scrollTo({top:position.top, animated:false});
    // An enhanced scrollTo does not always echo bindscroll (including DevTools).
    this.data.articleScrollTop = position.top;
  },
  onArticleTouchStart() {
    this.releaseTypingPosition();
    this.articleCaretEpoch++;
    this.closeArticleMediaPanel();
  },
  onArticleScroll(event: WechatMiniprogram.ScrollViewScroll) {
    this.keyboardOpenAwaitingReveal = false;
    this.articleCaretEpoch++;
    this.data.articleScrollTop = event.detail.scrollTop;
    this.correctTypingScroll();
  },
  onArticleTitleFocus() { this.keyboardOpenAwaitingReveal = false; this.articleCaretEpoch++; this.setArticleScrollTop(0); },
  onArticleCaret(event: { detail: { chapterId: string; top: number; bottom: number; reason?: 'input'|'caret'|'keyboard'|'layout' } }) {
    const caret = event.detail;
    // 滚动归属不靠时间猜：只有打字引起的光标移动能接管视线，点选/键盘弹起/排版重算都不行。
    if (caret.reason && caret.reason !== 'input') return;
    if (this.unloaded || !this.data.keyboardHeight || this.data.panel || this.data.view !== 'chapter' || caret.chapterId !== this.data.article?.id) return;
    const selectionEpoch = this.selectionEpoch;
    const epoch = ++this.articleCaretEpoch;
    this.createSelectorQuery().select('.article-scroll').fields({ rect: true, scrollOffset: true })
      .select('.article-companion-dock').boundingClientRect().exec(results => {
      if (this.unloaded || epoch !== this.articleCaretEpoch || selectionEpoch !== this.selectionEpoch || !this.data.keyboardHeight || this.data.panel || this.data.view !== 'chapter' || caret.chapterId !== this.data.article?.id) return;
      const viewport = results[0] as { top: number; bottom: number; scrollTop: number } | null;
      if (!viewport || ![viewport.top, viewport.bottom, viewport.scrollTop, caret.top, caret.bottom].every(Number.isFinite)) return;
      // 浮条被隐藏时（键盘弹起）量到的是 top=0、高度 0；把它当成遮挡会把可见区域算成零，打字就被一路拉到页面最底。只认真正显示出来的浮条。
      const dock = results[1] as {top:number;height?:number} | null;
      const dockShown = !!dock && Number.isFinite(dock.top) && (dock.height === undefined || dock.height > 0);
      const visibleBottom = dockShown ? Math.min(viewport.bottom, dock!.top) : viewport.bottom;
      const gap = 16;
      // 输入只跟随视口边缘的一行换行。离屏段尾或过期坐标不能触发跨屏定位。
      const line = caret.bottom - caret.top;
      if (line <= 0 || visibleBottom <= viewport.top + 2 * gap ||
          caret.top > visibleBottom + line || caret.bottom < viewport.top - line) return;
      const delta = caret.bottom > visibleBottom - gap ? caret.bottom - (visibleBottom - gap)
        : caret.top < viewport.top + gap ? caret.top - (viewport.top + gap) : 0;
      if (Math.abs(delta) > 1) this.setArticleScrollTop(viewport.scrollTop + delta);
    });
  },
  onArticleKeyboardReveal(event: { detail: { chapterId: string; top: number; bottom: number; height: number; lineHeight: number } }) {
    const block = event.detail;
    this.keyboardOpenAwaitingReveal = false;
    if (this.unloaded || !this.data.keyboardHeight || this.data.panel || this.data.xiaoyiOpen || this.data.view !== 'chapter' || block.chapterId !== this.data.article?.id) return;
    const selectionEpoch = this.selectionEpoch;
    const epoch = ++this.articleCaretEpoch;
    this.createSelectorQuery().select('.article-scroll').fields({ rect: true, scrollOffset: true }).exec(results => {
      if (this.unloaded || epoch !== this.articleCaretEpoch || selectionEpoch !== this.selectionEpoch || !this.data.keyboardHeight || this.data.panel || this.data.xiaoyiOpen || this.data.view !== 'chapter' || block.chapterId !== this.data.article?.id) return;
      const viewport = results[0] as { top: number; bottom: number; scrollTop: number } | null;
      if (!viewport || ![viewport.top, viewport.bottom, viewport.scrollTop, block.top, block.bottom, block.height].every(Number.isFinite)) return;
      const gap = 24;
      const available = viewport.bottom - viewport.top;
      if (available <= 2 * gap) return;
      const line = Math.max(16, Number.isFinite(block.lineHeight) ? block.lineHeight : 24);
      const fits = block.height <= available - 2 * gap;
      let delta = 0;
      // 只有真正被键盘挡住的编辑栏才滚入可见区；可见长段落不跳到段尾。
      if (block.top >= viewport.bottom - gap) delta = (fits ? block.bottom : block.top + line) - (viewport.bottom - gap);
      else if (block.bottom > viewport.bottom - gap && fits) delta = block.bottom - (viewport.bottom - gap);
      else if (block.top < viewport.top + gap && fits) delta = block.top - (viewport.top + gap);
      if (Math.abs(delta) > 1) this.setArticleScrollTop(viewport.scrollTop + delta);
    });
  },
  reorderScroll: null as { top: number; bottom: number; maxScroll: number; scrollTop: number; clientY: number; node?: { scrollTo?: (opts: { top: number; animated?: boolean }) => void }; timer: ReturnType<typeof setInterval> | null } | null,
  onArticleReorderState(event: { detail?: { active?: boolean; picked?: boolean; lockScroll?: boolean; clientY?: number } }) {
    const picked = !!event.detail?.picked;
    const lockScroll = event.detail?.lockScroll !== false;
    if (!event.detail?.active) { this.stopReorderAutoScroll(picked); return; }
    const clientY = typeof event.detail.clientY === 'number' && Number.isFinite(event.detail.clientY) ? event.detail.clientY : null;
    if (this.reorderScroll) {
      if (clientY !== null) this.reorderScroll.clientY = clientY;
      if (this.data.reorderingModule !== lockScroll || this.data.reorderingPicked) {
        this.setData({ reorderingModule: lockScroll, reorderingPicked: false });
      }
      return;
    }
    this.setData({ reorderingModule: lockScroll, reorderingPicked: false });
    this.startReorderAutoScroll(clientY);
  },
  startReorderAutoScroll(initialClientY: number | null) {
    const state = {
      top: 0,
      bottom: 0,
      maxScroll: 0,
      scrollTop: Math.max(0, this.data.articleScrollTop || 0),
      clientY: initialClientY ?? 0,
      node: undefined as { scrollTo?: (opts: { top: number; animated?: boolean }) => void } | undefined,
      timer: null as ReturnType<typeof setInterval> | null,
    };
    this.reorderScroll = state;
    this.createSelectorQuery()
      .select('.article-scroll').fields({ rect: true, scrollOffset: true, size: true })
      .select('.article-scroll').node()
      .exec(results => {
      if (this.unloaded || this.reorderScroll !== state) return;
      const viewport = results[0] as { top?: number; bottom?: number; scrollTop?: number; scrollHeight?: number; height?: number } | null;
      const nodeResult = results[1] as { node?: { scrollTo?: (opts: { top: number; animated?: boolean }) => void } } | null;
      if (!viewport || !Number.isFinite(viewport.top) || !Number.isFinite(viewport.bottom)) return;
      state.top = viewport.top!;
      state.bottom = viewport.bottom!;
      state.scrollTop = Math.max(0, Number.isFinite(viewport.scrollTop) ? viewport.scrollTop! : state.scrollTop);
      state.maxScroll = Number.isFinite(viewport.scrollHeight) && Number.isFinite(viewport.height)
        ? Math.max(0, viewport.scrollHeight! - viewport.height!)
        : Infinity;
      state.node = nodeResult?.node;
      this.selectComponent?.('#article-editor')?.syncReorderScroll?.(state.scrollTop);
      state.timer = setInterval(() => this.stepReorderAutoScroll(), 32);
    });
  },
  stepReorderAutoScroll() {
    const state = this.reorderScroll;
    if (!state || this.unloaded || state.bottom <= state.top) return;
    const effectiveTop = state.top + 12;
    const effectiveBottom = Math.max(effectiveTop + 40, state.bottom - 64);
    const edge = Math.min(96, Math.max(56, (effectiveBottom - effectiveTop) * 0.2));
    let step = 0;
    if (state.clientY < effectiveTop + edge) {
      const ratio = Math.min(1, Math.max(0.15, (effectiveTop + edge - state.clientY) / edge));
      step = -Math.round(8 + ratio * 22);
    } else if (state.clientY > effectiveBottom - edge) {
      const ratio = Math.min(1, Math.max(0.15, (state.clientY - (effectiveBottom - edge)) / edge));
      step = Math.round(8 + ratio * 22);
    } else {
      return;
    }
    const nextTop = Math.max(0, Math.min(state.maxScroll, state.scrollTop + step));
    if (Math.abs(nextTop - state.scrollTop) < 1) return;
    state.scrollTop = nextTop;
    if (typeof state.node?.scrollTo === 'function') state.node.scrollTo({ top: nextTop, animated: false });
    this.setArticleScrollTop(nextTop);
    this.selectComponent?.('#article-editor')?.syncReorderScroll?.(nextTop);
  },
  stopReorderAutoScroll(picked = false) {
    if (this.reorderScroll?.timer) clearInterval(this.reorderScroll.timer);
    this.reorderScroll = null;
    if (this.data.reorderingModule || this.data.reorderingPicked !== picked) {
      this.setData({ reorderingModule: false, reorderingPicked: picked });
    }
  },
  onHide() {
    this.stopReorderAutoScroll();
    this.webSyncedStoryIds.clear();
    this.releaseTypingPosition();
    if (this.data.xiaoyiRecording) cancelCaptureAudio();
    this.clearFilmPoll();
    if (this.data.bookFilmOpen && this.data.bookFilm) wx.createVideoContext("book-film-player").pause();
    if (this.data.mailboxBookMode) {
      this.mailboxBookHidden = Boolean(this.mailboxBookId);
      return;
    }
    if (!this.data.mediaPickingReference) this.closeArticleMediaPanel();
    this.mediaHidden=true; this.releaseArticleAudio();
    this.articleCaretEpoch++;
    this.saveArticleChat();
    if (this.articlePending) void this.flushArticle();
    this.connectionEpoch++;
    this.setData({ connectionBusy: false });
    this.photoEpoch++;
    this.pendingPhotoImportChapter = "";
    this.setData({ photoMenu: "", preparingPhoto: false });
    this.sendEpoch++;
    this.setData({ moreOpen: false, moreSection: "" });
    if (this.data.editing) {
      this.backupEdits();
      void this.saveEdits(true);
    }
  },
  onUnload() {
    this.stopReorderAutoScroll();
    this.releaseTypingPosition();
    if (this.data.xiaoyiRecording) cancelCaptureAudio();
    this.clearFilmPoll();
    ++this.bookFilmEpoch;
    ++this.mailboxBookEpoch;
    if (this.data.mailboxBookMode) { this.unloaded = true; return; }
    this.mediaHidden=true; this.releaseArticleAudio(false);
    this.articleCaretEpoch++;
    this.saveArticleChat();
    if (this.articleTimer) clearTimeout(this.articleTimer);
    if (this.editTimer) clearTimeout(this.editTimer);
    if (this.articlePending) void this.flushArticle();
    // onUnload cannot await the network. The synchronous input backup is the guarantee.
    if (this.data.editing) { this.backupEdits(); void this.saveEdits(true); }
    this.unloaded = true;
    this.connectionEpoch++;
    if (this.keyboardListener) wx.offKeyboardHeightChange(this.keyboardListener);
    if (this.networkListener) wx.offNetworkStatusChange(this.networkListener);
    this.editorContext = undefined;
  },
  onShow() {
    if (this.data.bookFilmOpen && this.data.filmUpdateRunning && this.data.filmUpdateJob)
      this.scheduleFilmPoll(this.data.filmUpdateJob.id);
    if (this.data.mailboxBookMode) {
      if (this.mailboxBookHidden) {
        this.mailboxBookHidden = false;
        this.closeBookFilm();
        void this.loadMailboxBook();
      }
      return;
    }
    this.mediaHidden=false; void this.resumeArticleMedia();
    // A staged snapshot belongs to this navigation attempt only. Consume it
    // even if another return path (for example image selection) does not
    // refresh the manuscript right now.
    const staged = takeStagedRoomStateForBook();
    if (this.pendingStoryImage) {
      if (this.data.article) { void this.placeSelectedStoryImage(); return; }
      this.setData({ storyImageSelected: true, refreshingStoryImage: true, saveNotice: "插图已选好。请点正文中的位置，再点顶部「插入插图」。" });
      void this.refreshSelectedStoryImageUrl();
      return;
    }
    if (!this.data.xiaoyiOpen && !this.articlePending && !this.articleSaving && !this.organizeCandidate && !this.data.editing && !this.data.generating && !this.data.saving && !this.data.pickingPhoto && !this.data.mediaPickingReference) {
      void this.refresh(staged, { projection: Boolean(staged) }).then(async () => {
        await this.syncBookDrafts();
        await this.receiveSharedArticle();
      }).catch((error) => { logLoadError("book", error); this.setData({ loadError: "书稿暂时加载失败，请重试。已有内容不会被清空。" }); });
    } else if (!this.data.pickingPhoto && !this.organizeCandidate) {
      void this.syncBookDrafts();
    }
  },
  creatingFirstChapter: false,
  async refresh(nextState?: Awaited<ReturnType<typeof loadRoomStateRemoteFirst>>, options: { projection?: boolean } = {}) {
    const loadingId = ++this.loadingId;
    this.setData({loading:true});
    const finish = startPerformanceMeasure('book.refresh');
    let outcome: 'ok' | 'error' = 'error';
    try {
      await this.refreshBook(nextState, options.projection ?? !nextState);
      outcome = 'ok';
    } finally {
      if (!this.unloaded && loadingId === this.loadingId) this.setData({loading:false});
      finish(outcome);
    }
  },
  async refreshBook(nextState?: Awaited<ReturnType<typeof loadRoomStateRemoteFirst>>, projection = false) {
    const refreshId = ++this.refreshId;
    if (this.pendingWebRef) {
      let syncedId = "";
      try {
        syncedId = (await ensureWebWorkSynced(this.pendingWebRef)).storyId;
      } catch (error) {
        throw new Error(friendlyWebError(error, "暂时无法同步这部网页作品，请重试。"));
      }
      this.pendingWebRef = "";
      this.webSyncedStoryIds.add(syncedId);
      this.requestedStoryKey = syncedId;
      this.requestedStoryExplicit = true;
      nextState = undefined;
      saveCurrentStoryId(syncedId);
    }
    const candidateStoryId = this.requestedStoryKey || loadCurrentStoryId();
    let webPullConflict = false;
    if (candidateStoryId && webRefOf(candidateStoryId) && !this.articlePending && !this.webSyncedStoryIds.has(candidateStoryId)) {
      this.webSyncedStoryIds.add(candidateStoryId);
      const pulled = await pullWebWorkUpdates(candidateStoryId);
      if (pulled.status === "updated") nextState = undefined;
      else if (pulled.status === "conflict") webPullConflict = true;
    }
    // The preceding shelf read already authenticated this exact one-time
    // navigation. Reuse its account scope for the local-draft key; direct
    // links still revalidate before they access any locally stored draft.
    const stagedDraftScope = nextState && projection ? cachedAccountScope() : undefined;
    const [state, draftScope] = await Promise.all([
      // A current-version projection is enough to paint this book. Historical
      // revisions load only if the reader explicitly opens that panel.
      nextState ? Promise.resolve(nextState) : loadRoomStateRemoteFirst({view:"home"}),
      stagedDraftScope ? Promise.resolve(stagedDraftScope) : measurePerformance('book.identity', chapterDraftScope),
    ]);
    // A deleted or migrated-away book can remain in the local "current story"
    // cache. Clear that stale pointer and open the default book instead of
    // trapping the reader on a load error; explicit story links still fail.
    const { storyId, stale } = resolveAvailableStoryId(candidateStoryId, state.stories ?? [], this.requestedStoryExplicit);
    if (stale) {
      clearCurrentStoryId();
      this.requestedStoryKey = "";
      this.requestedStoryExplicit = false;
    }
    const story = storyId && (state.stories ?? []).some(item => item.id === storyId)
      ? activeStory(state, storyId)
      : undefined;
    if (story) saveCurrentStoryId(story.id);
    const member = (story?.legacy?.memberId
      ? state.members.find(item => item.id === story.legacy!.memberId && isRecordingProfile(item))
      : this.requestedMemberId ? state.members.find(item => item.id === this.requestedMemberId && isRecordingProfile(item)) : undefined)
      ?? accountOwner(state.members) ?? await loadCurrentMemberRemoteFirst(state);
    if (!member) throw new Error("这本书已不可用，请重新选择");
    const shelf = storyShelf(state);
    const selectedStory = shelf.find(item => item.key === (story?.id || this.requestedStoryKey));
    this.storyScopeMemoryIds = story
      ? new Set(story.memoryIds)
      : selectedStory?.key.startsWith("story:") ? new Set(selectedStory.memoryIds) : undefined;
    const deletedStoryTitles = new Set((state.deletedStories ?? []).map(item => item.title));
    const available = memoryPool(state.contributions)
      .filter(memory => !deletedStoryTitles.has(contributionStoryTitle(memory)));
    const qualified = available
      .filter(memory => !this.storyScopeMemoryIds || this.storyScopeMemoryIds.has(memory.id));
    const bookId = story?.id || member.id;
    let current = currentManuscript(state, bookId);
    if (this.data.editing || this.data.pickingPhoto || this.unloaded || refreshId !== this.refreshId) return;
    // A recipient can open a share before creating any story or profile.
    // There is no local book draft to restore until an owned book exists.
    const localDraftKey = bookId ? chapterDraftKey(draftScope, bookId) : "";
    let backup = !localDraftKey || story?.sourcePolicyRequired ? undefined : readChapterDraft(localDraftKey);
    const acknowledged = backup?.pendingSave?.id === current.revisionId;
    if (backup && acknowledged && JSON.stringify(backup.draft) === JSON.stringify(backup.pendingSave?.draft)) {
      clearChapterDraft(localDraftKey, backup.token);
      backup = undefined;
    }
    const conflict = !!backup && !acknowledged && (
      backup.revisionId !== current.revisionId ||
      (story && backup.storyVersion !== story.version)
    );
    if (conflict && backup) {
      retainChapterDraft(localDraftKey, backup);
      backup = undefined;
    }
    if (backup) {
      current = {draft:backup.draft, sourceFingerprint:backup.fingerprint, revisionId:acknowledged ? current.revisionId : backup.revisionId};
    }
    if (this.data.editing || this.data.pickingPhoto || this.unloaded) return;
    const chapters = current.draft ? chaptersOf(current.draft, current.sourceFingerprint) : [];
    const visibleChapters = this.visibleChapters(chapters, story);
    const derivedIntroduction = visibleChapters.map(chapter => plainText(chapter.content).trim()).filter(Boolean).join(" ").replace(/\s+/g, " ");
    this.introductionBuffer = current.draft?.introduction ?? (Array.from(derivedIntroduction).slice(0, 160).join("") + (Array.from(derivedIntroduction).length > 160 ? "…" : ""));
    let activeChapterId = backup?.chapterId || this.activeChapterId;
    // A stale local draft remains recoverable, but must not trap a shelf visit
    // in its last chapter. Let the owner choose from the retained book's contents.
    let view = conflict ? "contents" : backup?.view || this.data.view;
    if (!visibleChapters.length) view = "contents";
    else if (!view) {
      view = visibleChapters.length === 1 ? "chapter" : "contents";
      if (visibleChapters.length === 1) activeChapterId = visibleChapters[0].id;
    }
    if (view === "chapter" && !visibleChapters.some(chapter => chapter.id === activeChapterId)) view = "contents";
    const { images, cloudImages } = loadBookMedia(bookId, chapters, story?.coverImageId);
    // Only an editor opening with inline photos needs their URL-to-ID mappings.
    // Contents and plain text can render while decoration/unopened photos load.
    const opening = chapters.find(chapter => chapter.id === activeChapterId);
    const needsInlineImages = view === "chapter" && opening && chapterPhotoIds(opening).length > 0;
    if (needsInlineImages) {
      const chapter = chapters.find(item => item.id === activeChapterId)!;
      this.setData({ openingChapter: { title: chapter.title, text: plainText(chapter.content) } });
    }
    const { photoPaths, imageIds, backdropUrls } = needsInlineImages
      ? await images : { photoPaths: {}, imageIds: {}, backdropUrls: {} };
    if (this.unloaded || refreshId !== this.refreshId || this.data.editing || this.data.pickingPhoto) return;
    this.localDraftKey = localDraftKey;
    this.localDraftToken = backup?.token || "";
    this.editorError = backup?.editorError || "";
    if (backup) this.pendingSave = acknowledged ? undefined : backup.pendingSave;
    else if (conflict) this.pendingSave = undefined;
    if (this.activeChapterId !== activeChapterId || this.data.storyId !== (story?.id ?? "")) {
      this.releaseArticleChat();
      resetXiaoyiPanel.call(this);
      this.resetChapterSelection();
      this.xiaoyiContextCapturedText = "";
    }
    this.activeChapterId = activeChapterId;
    this.revisionId = current.revisionId;
    this.sourceFingerprint = current.sourceFingerprint;
    this.story = backup && !acknowledged && story ? {...story, version:backup.storyVersion} : story;
    this.sendAccountScope = draftScope;
    this.rememberSendSnapshot(state);
    this.chapters = chapters;
    this.memories = qualified;
    this.organizeMemories = available;
    this.titleBuffer = current.draft?.title ?? "";
    this.photoPaths = photoPaths;
    this.imageIds = imageIds;
    this.backdropUrls = backdropUrls;
    this.loadActiveChapter();
    const organizeBooks = shelf.map(story => ({
      id: story.key,
      title: story.title,
      // A named memory story without a manuscript still belongs in the current
      // life book: choosing it creates (or reuses) a chapter in that book.
      memberId: this.story ? (story.storyId ?? story.key) : (story.manuscriptMemberId ?? member.id),
      detail: shelfStoryLabel(story) || "可整理为新章节",
      memoryIds: [...story.memoryIds],
    }));
    let organizeBookKey = story?.id || (shelf.some(story => story.key === this.requestedStoryKey)
      ? this.requestedStoryKey
      : shelf.find(story => story.manuscriptMemberId === member.id)?.key ?? "");
    if (!organizeBookKey) {
      organizeBookKey = `profile:${member.id}`;
      organizeBooks.unshift({
        id: organizeBookKey,
        title: current.draft?.title || member.name + "的人生之书",
        memberId: member.id,
        detail: "还没开始整理",
        memoryIds: [],
      });
    }
    this.setData({
      openingChapter: null,
      retainedDrafts: localDraftKey ? readRetainedChapterDrafts(localDraftKey) : [],
      coverImageId: bookCoverSource(story?.coverImageId, current.draft), coverUrl: "",
      editTitle: this.titleBuffer, editBody: this.bodyBuffer, editChapterTitle: this.chapterTitleBuffer, view,
      organizeBooks, organizeBookKey, organizeBookTitle: organizeBooks.find(item => item.id === organizeBookKey)?.title || "",
      protagonistName: member.name, memberId: member.id, storyId: story?.id || "", savedRevisionId: current.revisionId || "", writingMode: story?.writingMode || "creative",
      isReceivedBook: receivedBookId(story?.id || ""), differentWebDraft: false,
      sources: qualified.map(item => ({ id: item.id, text: item.text, byline: item.authorName + " · 讲述" })),
      sourceCount: qualified.length, draft: current.draft ?? null,
      editIntroduction: this.introductionBuffer,
      protectedCopy: story?.sourcePolicyRequired === true,
      isCloudDraft: current.draft?.generationMode === "cloud-ai",
      modeLabel: story?.sourcePolicyRequired ? "亲友故事副本" : story ? (story.writingMode === "creative" ? "AI 创作" : "自己写") : "当前书稿",
      modeNote: story?.sourcePolicyRequired ? "你收到的故事，修改会保存在这份副本中。" : story ? (story.writingMode === "creative" ? "直接写，没思路时点小鸟。" : "点击正文就能写。") : "可以直接编辑。",
      stale: !!current.draft && current.sourceFingerprint !== (story ? storySourceFingerprint(state, story.id) : personalBookSourceFingerprint(state, member.id)),
      history: projection ? [] : manuscriptHistory(state, bookId), historyLoading: false, storageLabel: roomDataModeLabel(), loadError: "",
      ...(webPullConflict ? { articleStatus: "网页端有更新，已保留你的本地正文，可对照后再保存" } : {}),
      ...this.chapterData(),
    });
    this.bookImagesReady = images.then(result => {
      if (this.unloaded || refreshId !== this.refreshId) return;
      // Preserve any newly inserted photo mappings. Never re-seed the editor
      // or replace its buffers when a background request finishes.
      this.photoPaths = { ...result.photoPaths, ...this.photoPaths };
      this.imageIds = { ...result.imageIds, ...this.imageIds };
      this.backdropUrls = { ...result.backdropUrls, ...this.backdropUrls };
      const backdropUrl = this.activeBackdropUrl();
      if (backdropUrl !== this.data.backdropUrl) this.setData({ backdropUrl });
    }).catch(error => logLoadError('book.images', error));
    const coverSource = bookCoverSource(story?.coverImageId, current.draft);
    if (coverSource) {
      const coverUrl = story?.coverImageId ? cloudImages.then(images =>
        images.find(image => image.imageId === story.coverImageId && image.purpose === 'cover' && image.moderation === 'pass')?.url || '')
        : storyCoverApi.resolveUrl(bookId, coverSource);
      void coverUrl.then(url => {
        if (!this.unloaded && refreshId === this.refreshId) this.setData({coverUrl:url});
      }).catch(() => undefined);
    }
    if (story && receivedBookId(story.id)) {
      void readReceivedBook(story.id).then(document => {
        if (!document || this.unloaded || refreshId !== this.refreshId || story.id !== this.data.storyId) return;
        const differentWebDraft = webDraftDiffers(document, visibleChapters.map(c => ({ title: c.title, text: plainText(c.content) })));
        this.setData({ differentWebDraft, ...(!coverSource ? { coverUrl: sharedBookCoverUrl(document.coverUrl) } : {}) });
      }).catch(() => undefined);
    }
    if (backup) {
      this.bodyBuffer = plainText(this.contentBuffer);
      this.setData({editing:true, saveNotice:conflict
        ? "已找回本机草稿，但故事另有新版。草稿不会自动覆盖新版；可先复制正文保留。"
        : "已恢复上次未保存的草稿，退出编辑时会再次保存。"});
      wx.enableAlertBeforeUnload({message:"本机草稿已保留，尚未确认同步到故事。"});
    } else if (conflict) {
      this.setData({ editing: false, saveNotice: '已打开云端新版，可以新增和排序章节；冲突草稿单独保留，可随时查看。' });
      wx.disableAlertBeforeUnload();
    }
    this.seedEditor();
    void this.loadReturns(refreshId);
    void this.loadChapterChanges();
    if (story && !story.sourcePolicyRequired && !current.draft && !chapters.length
      && !this.creatingFirstChapter && !this.requestedMemoryIds.length && !this.openOrganizeOnLoad) {
      this.creatingFirstChapter = true;
      this.setData({saveNotice:'正在打开第一章…'});
      try { await this.createChapter({currentTarget:{dataset:{}}}); }
      finally { this.creatingFirstChapter = false; }
    }
    if (this.openOrganizeOnLoad || this.requestedMemoryIds.length) {
      this.openOrganizeOnLoad = false;
      const requestedChapter = this.requestedChapterId
        ? this.chapters.find(chapter => chapter.id === this.requestedChapterId)
        : undefined;
      const requestedBlockId = this.requestedBlockId;
      this.requestedBlockId = "";
      if (this.data.protectedCopy && this.data.articleSessionId) {
        this.requestedMemoryIds = [];
        this.requestedChapterId = "";
        this.requestedStoryTitle = "";
        await this.placeArticleSessionIntoCopy(requestedChapter, requestedBlockId);
        return;
      }
      this.showOrganize();
      if (this.requestedMemoryIds.length) this.organizeSelection = this.requestedMemoryIds.filter(id => available.some(item => item.id === id));
      this.requestedMemoryIds = [];
      const matchingChapter = this.requestedStoryTitle
        ? this.chapters.find(chapter => chapter.title.trim() === this.requestedStoryTitle)
        : undefined;
      this.requestedChapterId = "";
      const requestedStoryHasManuscript = shelf.some(story =>
        story.key === this.requestedStoryKey && Boolean(story.manuscriptMemberId));
      this.requestedStoryTitle = "";
      this.setData({
        organizeTarget: requestedChapter?.id ?? matchingChapter?.id
          ?? (this.requestedStoryKey && !requestedStoryHasManuscript ? "new" : this.data.organizeTarget),
        organizeRows: this.data.organizeRows.map(row => ({ ...row, checked: this.organizeSelection.includes(row.id) })),
        organizeCount: this.organizeSelection.length,
      });
      this.updateOrganizeTarget(this.data.organizeTarget, requestedBlockId);
    }
  },
  openCover() {
    if (this.data.protectedCopy || this.data.saving || this.data.generating) return;
    if (this.data.editing) { this.setData({saveNotice:"请先保存书稿，再制作封面"}); return; }
    if (!this.data.storyId || !this.data.savedRevisionId) { this.setData({saveNotice:"请先保存这本书，再制作封面"}); return; }
    wx.navigateTo({url:"/pages/story-cover/story-cover?storyId=" + encodeURIComponent(this.data.storyId)});
  },
  onCoverError() { this.setData({ coverUrl: "" }); },
  togglePhotoMenu() {
    if (this.data.protectedCopy || !this.data.draft || this.data.panel || this.data.saving || this.data.generating || this.data.pickingPhoto || this.data.preparingPhoto) return;
    wx.hideKeyboard();
    this.setData({ photoMenu: this.data.photoMenu === "main" ? "" : "main", moreOpen: false });
  },
  closePhotoMenu() { this.setData({ photoMenu: "", photoAction: "" }); },
  showPhotoGeneration() {
    if (this.data.protectedCopy || !this.data.draft || this.data.panel || this.data.saving || this.data.generating || this.data.pickingPhoto || this.data.preparingPhoto) return;
    this.setData({ photoMenu: "generate" });
  },
  async choosePhotoAction(event: { currentTarget: { dataset: { action: string } } }) {
    const action = event.currentTarget.dataset.action;
    if (!["import", "illustration", "backdrop", "cover"].includes(action) || this.data.protectedCopy || this.data.preparingPhoto || !this.data.draft || this.data.panel || this.data.generating || this.data.pickingPhoto) return;
    if (action !== "cover" && this.data.view === "contents") {
      this.setData({ photoAction: action, photoMenu: "chapters" });
      return;
    }
    await this.runPhotoAction(action, this.activeChapterId);
  },
  async choosePhotoChapter(event: { currentTarget: { dataset: { id: string } } }) {
    const id = event.currentTarget.dataset.id;
    if (!this.data.chapterRows.some(chapter => chapter.id === id)) return;
    await this.runPhotoAction(this.data.photoAction, id);
  },
  async runPhotoAction(action: string, chapterId: string) {
    if (!["import", "illustration", "backdrop", "cover"].includes(action) || this.data.protectedCopy || this.data.preparingPhoto || !this.data.draft || this.data.panel || this.data.generating || this.data.pickingPhoto) return;
    const epoch = ++this.photoEpoch;
    this.setData({ preparingPhoto: true, photoMenu: "", photoAction: "" });
    try {
      if (!await this.finishEditing() || this.unloaded || epoch !== this.photoEpoch) return;
      if (action === "cover") { this.openCover(); return; }
      if (!this.visibleChapters().some(chapter => chapter.id === chapterId)) return;
      if (this.data.view !== "chapter" || this.activeChapterId !== chapterId) {
        await this.openChapter({ currentTarget: { dataset: { id: chapterId } } });
      }
      if (this.unloaded || epoch !== this.photoEpoch || this.data.view !== "chapter" || this.activeChapterId !== chapterId) return;
      if (action === "import") {
        if (this.data.editorReady && !this.editorLoading) await this.addPhoto();
        else {
          this.pendingPhotoImportChapter = chapterId;
          this.setData({ saveNotice: "正在打开这一章，编辑器准备好后会继续导入图片。" });
        }
      } else this.openImages(action as "illustration" | "backdrop");
    } finally {
      if (!this.unloaded && epoch === this.photoEpoch) this.setData({ preparingPhoto: false });
    }
  },
  /** Point the editing buffers at the active chapter's saved text and name. */
  loadActiveChapter() {
    this.xiaoyiCaptureId++;
    this.xiaoyiContextCapturedText = "";
    this.xiaoyiCapturedKey = "";
    this.xiaoyiLineContext = "";
    this.xiaoyiLinePosition = null;
    const active = this.chapters.find(chapter => chapter.id === this.activeChapterId);
    this.contentBuffer = active ? active.content.map(item => ({ ...item })) : [];
    this.chapterTitleBuffer = active?.title ?? "";
    this.bodyBuffer = plainText(this.contentBuffer).replace(/\n+$/, "");
  },
  /** Independent story revisions already contain only their own chapters; virtual legacy stories still need filtering. */
  visibleChapters(chapters?: ManuscriptChapter[], story?: Story): ManuscriptChapter[] {
    const source = chapters ?? this.chapters;
    const scope = this.storyScopeMemoryIds;
    if ((chapters ? story : this.story) || !scope) return source;
    return source.filter((chapter: ManuscriptChapter) => (
      chapter.title.trim() === this.requestedStoryTitle
      || chapter.memoryIds.some(memoryId => scope.has(memoryId))
    ));
  },
  chapterData() {
    const known = new Map(this.memories.map(memory => [memory.id, memory]));
    const visibleChapters = this.visibleChapters();
    const active = visibleChapters.find(chapter => chapter.id === this.activeChapterId);
    const returned = this.story ? chapterIdsWithReturns(this.pendingReturns, this.story.id) : new Set<string>();
    const stories = new Map<string, number>();
    this.memories.forEach(memory => {
      const title = contributionStoryTitle(memory);
      if (title) stories.set(title, (stories.get(title) ?? 0) + 1);
    });
    let article = active && this.story && CHAPTER_PACKAGE_ENABLED ? articleChapter(active) : null;
    if (this.articlePending?.id !== active?.id) {
      this.articlePending = null;
      this.articleAttempt = null;
      this.articleConflict = false;
      this.articleBase = null;
    }
    if (article && !this.articlePending) {
      const saved = wx.getStorageSync(this.articleKey());
      this.articleBase = { revisionId: this.revisionId, version: this.story?.version };
      if (saved?.chapter?.id === active!.id) {
        this.articleAttempt = saved.attempt || null;
        this.articlePending = this.articleAttempt && JSON.stringify(saved.chapter) === JSON.stringify(this.articleAttempt.chapter)
          ? this.articleAttempt.chapter : saved.chapter;
        this.articleBase = { revisionId: saved.revisionId, version: saved.storyVersion };
        // An unknown outcome may already have succeeded: retry its original id before
        // treating a newer server revision as a conflict. Explicit conflicts stay blocked.
        this.articleConflict = Boolean(saved.conflict || (!this.articleAttempt && (saved.revisionId !== this.revisionId ||
          (saved.storyVersion !== undefined && saved.storyVersion !== this.story?.version))));
      }
    }
    if (this.articleConflict) this.chapterBaselineStale = true;
    if (article && this.articlePending) article = this.articlePending;
    // 切章是显式定位：作废挂起的自动跟随，并记下这次滚动的来源。
    if (article?.id !== this.data.article?.id) {
      this.releaseTypingPosition();
      this.selectionEpoch++;
      this.articleCaretEpoch++;
    }
    const rows = visibleChapters.map((chapter, index) => {
      let local = this.articlePending?.id === chapter.id ? this.articlePending : undefined;
      if (!local && this.story) {
        try { local = wx.getStorageSync(this.articleKey(chapter.id))?.chapter; }
        catch { /* A failed local read must not hide the confirmed directory. */ }
      }
      return {
        id: chapter.id, label: chapterLabel(index + 1), title: local?.id === chapter.id ? local.title : chapter.title,
        localOnly: local?.id === chapter.id,
        memoryCount: chapter.memoryIds.filter(id => known.has(id)).length, photoCount: chapterPhotoIds(chapter).length,
        hasReturn: returned.has(chapter.id),
      };
    });
    const recentId = recentChapterId(visibleChapters, rows, this.recentChapterRecord(), this.activeChapterId);
    return {
      historyChapterText: chapterChoiceText(rows.find(row => row.id === recentId), !!this.activeChapterId),
      ...(article?.id !== this.data.article?.id ? { articleScrollTop: 0, articleScrollTarget: 0 } : {}),
      ...(article?.id !== this.data.article?.id ? {mediaSelectedBlock:'',companionToolsOpen:false,birdHintActive:!!article,mediaStatus:'',mediaPanelKind:'' as const,mediaPanelText:''} : {}),
      article, articleWidth: Math.max(180, (this.windowWidth || 375) - 32), articlePaths: {...this.photoPaths},
      articleDirty: Boolean(this.articlePending), articleStatus:this.articleConflict?'已恢复本机修改，正在核对最新版本…':this.articlePending?'已恢复本机修改，正在自动保存…':'',
      currentLayoutPages: this.story?.sourcePolicyRequired && active?.layout
        ? chapterLayoutView(active, Math.max(1, (this.windowWidth || 375) - 56), this.photoPaths) : [],
      bookIntroduction: this.introductionBuffer,
      protectedCanRevise: Boolean(this.story?.sourcePolicyRequired === true && active?.content.some(item => typeof item.text === "string" && item.sourceIds?.length && item.blockId)),
      protectedHasDeliveryLineage: Boolean(active?.packageLineage?.rootPackageId && active.packageLineage.receivedPackageId),
      chapterRows: rows,
      chapterReturns: this.story && active
        ? returnsForChapter(this.pendingReturns, this.story.id, active.id).map(item => ({
          returnId: item.returnId, senderName: senderLabel(item), text: [
            ...(item.sourceEdits ?? []).map(edit => "原文修改建议：\n" + edit.text),
            ...item.blocks.map(block => block.text),
          ].join("\n\n"),
        }))
        : [],
      // 最近讲的记忆排在最前面。
      unassigned: unassignedMemoryIds(visibleChapters, this.memories.map(memory => memory.id)).map(id => memoryRow(known.get(id)!))
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
      chapterMemories: active ? active.memoryIds.flatMap(id => known.has(id) ? [memoryRow(known.get(id)!)] : []) : [],
      chapterPendingEdits: active?.pendingRevision?.edits.map(edit => ({
        id: edit.id,
        kind: edit.kind,
        text: edit.text,
        label: edit.kind === "insert" ? (edit.source === "ai" ? "待确认新增 · 小忆协助" : "待确认新增") : "待确认删除",
        status: edit.status,
      })) ?? [],
      chapterPendingCount: active?.pendingRevision?.edits.filter(edit => edit.status === "pending").length ?? 0,
      chapterLabelText: active ? chapterLabel(visibleChapters.indexOf(active) + 1) : "",
      chapterAiLabelText: active ? chapterAiLabel(active) : "",
      storyOptions: Array.from(stories, ([title, count]) => ({ title, count })),
      backdropUrl: this.activeBackdropUrl(),
    };
  },
  activeBackdropUrl() {
    const active = this.chapters.find(chapter => chapter.id === this.activeChapterId);
    if (active?.backdropImageId) return this.backdropUrls[active.backdropImageId] ?? "";
    const assetId = active?.layout?.settings.bodyTextureAssetId;
    const photoId = assetId ? active?.packageAssets?.[assetId]?.photoId : undefined;
    return photoId ? this.photoPaths[photoId] ?? '' : '';
  },
  onEditorReady() {
    wx.createSelectorQuery().in(this).select("#manuscript-editor").context(result => {
      if (this.unloaded || !result?.context) return;
      this.editorContext = result.context as WechatMiniprogram.EditorContext;
      this.seedEditor();
    }).exec();
  },
  seedEditor() {
    if (!this.editorContext || !this.data.draft) return;
    this.editorLoading = true;
    const delta = contentToDelta(this.contentBuffer, this.photoPaths);
    this.contentBuffer = contentFromDelta(delta, this.imageIds);
    this.editorContext.setContents({
      delta,
      success: () => {
        this.editorLoading = false; this.setData({ editorReady: true });
        if (this.pendingPhotoImportChapter === this.activeChapterId && this.data.view === "chapter") {
          this.pendingPhotoImportChapter = "";
          void this.addPhoto();
        }
      },
      fail: () => {
        this.editorLoading = false;
        if (this.pendingPhotoImportChapter === this.activeChapterId) this.pendingPhotoImportChapter = "";
        this.setData({ editorReady: false, saveNotice: "图文编辑器加载失败，请重新打开书稿" });
      },
    });
  },
  onEditorInput(event: { detail: { delta: unknown; text: string } }) {
    if (this.editorLoading || this.data.protectedCopy) return;
    try {
      const next = contentFromDelta(event.detail.delta, this.imageIds);
      if (JSON.stringify(next) === JSON.stringify(this.contentBuffer)) return;
      this.editorError = "";
      this.contentBuffer = next;
      this.bodyBuffer = this.contentBuffer.map(item => item.text ?? "").join("");
      this.editManuscript();
    } catch (error) {
      // Preserve all readable text even for an unsupported pasted image. Never save the stale buffer.
      this.contentBuffer = [{text:event.detail.text}];
      this.bodyBuffer = event.detail.text;
      this.editorError = error instanceof Error ? error.message : "正文读取失败";
      this.editManuscript();
      this.setData({ saveNotice: error instanceof Error ? error.message : "正文读取失败" });
    }
  },
  async collectEditor() {
    if (!this.editorContext) return;
    const sequence = this.editSequence;
    const result = await new Promise<WechatMiniprogram.GetContentsSuccessCallbackResult>((resolve, reject) =>
      this.editorContext!.getContents({ success: resolve, fail: reject }));
    if (sequence !== this.editSequence) return;
    this.contentBuffer = contentFromDelta(result.delta, this.imageIds);
    this.editorError = "";
    this.bodyBuffer = this.contentBuffer.map(item => item.text ?? "").join("");
  },
  async addPhoto() {
    if (this.data.protectedCopy || !this.data.draft || this.data.view !== "chapter" || this.data.panel || this.data.saving || this.data.generating || this.data.pickingPhoto) return;
    if (!this.editorContext || !this.data.editorReady) { wx.showToast({ title: "编辑器还没准备好，请稍候", icon: "none" }); return; }
    this.setData({ pickingPhoto: true, saveNotice: "" });
    try {
      await this.collectEditor();
      const otherPhotos = this.chapters.filter(chapter => chapter.id !== this.activeChapterId).reduce((total, chapter) => total + imageCount(chapter.content), 0);
      if (otherPhotos + imageCount(this.contentBuffer) >= 9) throw new Error("一本书稿最多放 9 张照片（含 AI 插图）");
      const picked = await new Promise<WechatMiniprogram.ChooseMediaSuccessCallbackResult>((resolve, reject) =>
        wx.chooseMedia({ count: 1, mediaType: ["image"], sourceType: ["album", "camera"], sizeType: ["compressed"], success: resolve, fail: reject }));
      if (this.unloaded) return;
      const file = picked.tempFiles[0];
      if (!file) return;
      if (file.size > 10 * 1024 * 1024) throw new Error("照片超过 10MB，请选小一些的照片");
      const photo = await saveLocalPhoto(file.tempFilePath);
      if (this.unloaded) return;
      this.photoPaths[photo.id] = photo.path;
      this.imageIds[photo.path] = photo.id;
      await new Promise<void>((resolve, reject) => this.editorContext!.insertImage({
        src: photo.path, alt: "本机照片", width: "100%", success: () => resolve(), fail: reject,
      }));
      await this.collectEditor();
      this.editManuscript();
      this.setData({ saveNotice: "照片已放进书稿，会自动存到云端；请点保存。" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String((error as { errMsg?: string })?.errMsg ?? "");
      if (!/cancel/i.test(message)) this.setData({ saveNotice: error instanceof Error ? error.message : "无法添加照片，请检查相册权限或本机存储空间后重试" });
    } finally { if (!this.unloaded) this.setData({ pickingPhoto: false }); }
  },
  /** Insert a generated illustration at the native editor's current caret. */
  async insertStoryImage(input: { imageId: string; chapterId: string; url: string }): Promise<boolean> {
    if (!this.data.draft || this.data.view !== "chapter" || input.chapterId !== this.activeChapterId) {
      wx.showToast({ title: "请回到对应章节再插入", icon: "none" });
      return false;
    }
    if (!isStoryImageId(input.imageId) || !/^https:\/\//.test(input.url)) {
      wx.showToast({ title: "这张插图暂时不可用", icon: "none" });
      return false;
    }
    if (this.data.article) {
      try {
        const referenceId = storyImageReferenceId(input.imageId);
        const base = this.articlePending || this.data.article;
        if (base.content.some(item => item.photoId === referenceId)) return true;
        const chapter = addArticlePhoto(base, referenceId, true);
        this.photoPaths[referenceId] = input.url;
        this.setData({ article: chapter, articlePaths: { ...this.photoPaths } });
        this.onArticleChange({ detail: { chapter } });
        return await this.flushArticle();
      } catch (error) { this.setData({ articleStatus: error instanceof Error ? error.message : '图片没有加入，请重试' }); return false; }
    }
    if (!this.editorContext || !this.data.editorReady) {
      wx.showToast({ title: "编辑器还没准备好，请稍候", icon: "none" });
      return false;
    }
    try {
      await this.collectEditor();
      const referenceId = storyImageReferenceId(input.imageId);
      if (this.contentBuffer.some(item => item.photoId === referenceId)) throw new Error("这张插图已经在本章正文里了");
      const otherImages = this.chapters.filter(chapter => chapter.id !== this.activeChapterId)
        .reduce((total, chapter) => total + imageCount(chapter.content), 0);
      if (otherImages + imageCount(this.contentBuffer) >= 9) throw new Error("一本书稿最多放 9 张照片（含 AI 插图）");
      this.photoPaths[referenceId] = input.url;
      this.imageIds[input.url] = referenceId;
      await new Promise<void>((resolve, reject) => this.editorContext!.insertImage({
        src: input.url, alt: "AI 插图", width: STORY_ILLUSTRATION_WIDTH, success: () => resolve(), fail: reject,
      }));
      await this.collectEditor();
      this.editManuscript();
      this.setData({ saveNotice: "插图已放进正文，请点保存。" });
      return true;
    } catch (error) {
      this.setData({ saveNotice: error instanceof Error ? error.message : "插图没有放进去，请重试" });
      return false;
    }
  },
  /** Runs on touchstart so the native editor keeps the caret the user just chose. */
  async placeSelectedStoryImage() {
    const pending = this.pendingStoryImage;
    if (!pending || this.data.refreshingStoryImage || this.data.saving || this.data.generating || this.data.pickingPhoto) return;
    if (await this.insertStoryImage(pending)) {
      this.pendingStoryImage = undefined;
      this.setData({ storyImageSelected: false });
    } else {
      this.setData({ refreshingStoryImage: true });
      void this.refreshSelectedStoryImageUrl();
    }
  },
  async refreshSelectedStoryImageUrl() {
    const selected = this.pendingStoryImage;
    if (!selected) { this.setData({ refreshingStoryImage: false }); return; }
    try {
      const list = await storyImageApi.listStoryImages(this.data.storyId || this.data.memberId);
      const current = list.images.find(image => image.imageId === selected.imageId && image.url);
      if (current && this.pendingStoryImage?.imageId === selected.imageId) {
        this.pendingStoryImage = { ...selected, url: current.url };
      } else if (!current && this.pendingStoryImage?.imageId === selected.imageId) {
        this.pendingStoryImage = undefined;
        this.setData({ storyImageSelected: false, refreshingStoryImage: false, saveNotice: "这张插图已经不在了，请重新选择。" });
      }
    } catch {
      // The URL chosen moments ago is usually still valid; insertion itself will report if it is not.
    } finally {
      if (this.pendingStoryImage?.imageId === selected.imageId) this.setData({ refreshingStoryImage: false });
    }
  },
  retryLoad() { this.onShow(); },
  canLeaveEditor(allowLocalDraft = false) {
    if (this.data.connectionReflection.trim()) { wx.showToast({ title: "还有未保存的想法，请先保存或清空", icon: "none" }); return false; }
    if (this.data.connectionSaving || (this.data.editing && !allowLocalDraft) || this.data.saving || this.data.generating || this.data.pickingPhoto || this.data.appendingOwn || this.collecting) {
      wx.showToast({ title: this.data.editing ? "请先保存正文，或放弃修改" : "请稍等片刻", icon: "none" });
      return false;
    }
    return true;
  },
  async onBack() {
    if (this.data.openingChapter) {
      if (!this.data.draft) {
        this.refreshId++;
        this.setData({ openingChapter: null });
        await this.goHome();
      } else await this.backToContents();
      return;
    }
    if (this.data.view === "chapter") await this.backToContents();
    else await this.goHome();
  },
  async finishEditing(allowLocalDraft = false) {
    if (this.bookSyncing) await this.bookSyncing;
    if (!allowLocalDraft && !await this.flushArticle()) {
      this.setData({ saveNotice: this.data.articleStatus || '最新修改暂未同步，已留在本机；联网后会自动重试。' });
      wx.showToast({ title: '暂未同步，修改已保留', icon: 'none' });
      return false;
    }
    if (this.editSave) await this.editSave;
    if (this.data.editing && !await this.saveEdits()) {
      if (!allowLocalDraft || !this.canLeaveEditor(true)) return false;
      // Navigation may retain an unsynced draft, but it may not discard unread
      // native input or bypass storage failure. Publishing still requires saving.
      this.collecting = true;
      try {
        if (this.data.view === "chapter") await this.collectEditor();
        if (this.editorError || !this.backupEdits()) return false;
        this.chapters = chaptersOf(this.bufferedDraft()!, this.sourceFingerprint);
      } catch {
        this.setData({saveNotice:"无法读取完整正文，请留在本页重试保存或复制正文备份。"});
        return false;
      } finally { this.collecting = false; }
    }
    return this.canLeaveEditor(allowLocalDraft);
  },
  async backToContents() {
    if (this.bookSyncing) await this.bookSyncing;
    if ((this.articlePending || this.articleSaving || this.articleAttempt) && !await this.finishArticleNavigation()) return;
    if (this.data.openingChapter && this.data.loading) this.refreshId++;
    this.chapterOpenId++;
    this.pendingPhotoImportChapter = "";
    if ((this.data.editing || this.editSave) && !await this.finishEditing(true)) return;
    if (!this.canLeaveEditor(true)) return;
    if (this.data.editing && !this.backupEdits("contents")) return;
    this.releaseArticleChat();
    resetXiaoyiPanel.call(this);
    this.resetChapterSelection();
    this.releaseArticleAudio();
    this.setData({ openingChapter: null, view: "contents", moreOpen: false, panel: "", ...this.chapterData() });
  },
  async openChapter(event: { currentTarget: { dataset: { id: string } } }) {
    if (this.bookSyncing) await this.bookSyncing;
    if ((this.articlePending || this.articleSaving || this.articleAttempt) && !await this.finishArticleNavigation()) return;
    if (this.suppressChapterOpen) { this.suppressChapterOpen = false; return; }
    const openId = ++this.chapterOpenId;
    if ((this.data.editing || this.editSave) && !await this.finishEditing(true)) return;
    if (openId !== this.chapterOpenId || !this.canLeaveEditor(true)) return;
    const id = event.currentTarget.dataset.id;
    if (this.pendingPhotoImportChapter && this.pendingPhotoImportChapter !== id) this.pendingPhotoImportChapter = "";
    const chapter = this.chapters.find(chapter => chapter.id === id);
    if (!chapter) return;
    if (chapter.content.some(item => item.photoId) && this.bookImagesReady) {
      this.setData({ openingChapter: { title: chapter.title, text: plainText(chapter.content) } });
      const refreshId = this.refreshId;
      const sequence = this.editSequence;
      const panel = this.data.panel;
      await this.bookImagesReady;
      if (this.unloaded || refreshId !== this.refreshId || openId !== this.chapterOpenId ||
          sequence !== this.editSequence || panel !== this.data.panel || !this.canLeaveEditor(true)) return;
    }
    this.releaseArticleChat();
    this.activeChapterId = id;
    resetXiaoyiPanel.call(this);
    this.resetChapterSelection();
    this.xiaoyiContextCapturedText = "";
    this.loadActiveChapter();
    this.setData({ openingChapter: null, view: "chapter", panel: "", moreOpen: false, editChapterTitle: this.chapterTitleBuffer, ...this.chapterData(), chapterChanges: [], changesOpen: false });
    this.seedEditor();
    void this.resumeArticleMedia();
    void this.loadChapterChanges();
    this.ensureBlockInfo();
  },
  startChapterSwipe(event: WechatMiniprogram.TouchEvent) {
    if (this.data.protectedCopy || this.chapterDrag) return;
    const touch = event.touches[0];
    if (!touch) return;
    this.chapterSwipe = { id: String(event.currentTarget.dataset.id || ""), startX: touch.clientX, startY: touch.clientY, moved: false };
  },
  moveChapterSwipe(event: WechatMiniprogram.TouchEvent) {
    if (!this.chapterSwipe || this.chapterDrag) return;
    const touch = event.touches[0];
    if (!touch) return;
    const dx = touch.clientX - this.chapterSwipe.startX;
    const dy = touch.clientY - this.chapterSwipe.startY;
    if (Math.abs(dx) < 36 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
    this.chapterSwipe.moved = true;
    if (dx < 0) this.setData({ swipeOpenChapterId: this.chapterSwipe.id });
    else if (this.data.swipeOpenChapterId) this.setData({ swipeOpenChapterId: "" });
  },
  endChapterSwipe() {
    if (this.chapterSwipe?.moved) this.suppressNextChapterTap();
    this.chapterSwipe = undefined;
  },
  suppressNextChapterTap() {
    this.suppressChapterOpen = true;
    setTimeout(() => { this.suppressChapterOpen = false; }, 400);
  },
  startChapterDrag(event: WechatMiniprogram.TouchEvent) {
    if (this.data.protectedCopy || this.data.saving || this.data.generating || this.data.chapterRows.length < 2 || this.chapterDrag || this.chapterManaging) return;
    if (this.data.editing) {
      this.setData({ saveNotice: '正在保存当前编辑，请稍后重新拖动。' });
      void this.prepareChapterManagement();
      return;
    }
    const touch = event.touches[0];
    const id = String(event.currentTarget.dataset.id || "");
    const startIndex = this.chapters.findIndex(chapter => chapter.id === id);
    if (!touch || startIndex < 0) return;
    const drag: ChapterDrag = {
      id, startIndex, startY: touch.clientY, rowHeight: Math.max(1, 124 * this.windowWidth / 750), changed: false, lastY: touch.clientY,
      original: this.chapters.map(chapter => ({ ...chapter, memoryIds: [...chapter.memoryIds], content: chapter.content.map(item => ({ ...item })) })),
    };
    this.chapterDrag = drag;
    this.setData({ draggingChapterId: id, swipeOpenChapterId: "" });
  },
  moveChapterDrag(event: WechatMiniprogram.TouchEvent) {
    const drag = this.chapterDrag, touch = event.touches[0];
    if (!drag || !touch) return;
    drag.lastY = touch.clientY;
    this.applyChapterDrag(drag.lastY);
  },
  applyChapterDrag(y: number) {
    const drag = this.chapterDrag;
    if (!drag) return;
    const offset = Math.round((y - drag.startY) / drag.rowHeight);
    const target = Math.max(0, Math.min(this.chapters.length - 1, drag.startIndex + offset));
    const current = this.chapters.findIndex(chapter => chapter.id === drag.id);
    if (current < 0 || target === current) return;
    this.chapters = moveChapter(this.chapters, drag.id, target - current);
    drag.changed = true;
    this.setData({ ...this.chapterData(), draggingChapterId: drag.id, swipeOpenChapterId: "" });
  },
  async endChapterDrag() {
    const drag = this.chapterDrag;
    if (!drag) return;
    this.chapterDrag = undefined;
    this.suppressNextChapterTap();
    this.setData({ draggingChapterId: "" });
    const before = drag.original.map(chapter => chapter.id), after = this.chapters.map(chapter => chapter.id);
    if (!drag.changed || JSON.stringify(before) === JSON.stringify(after)) {
      this.setData({ saveNotice: "按住右侧把手并上下移动，即可调整章节顺序。" });
      return;
    }
    // Keep the gesture as IDs, not a stale snapshot of all chapter text.
    this.chapters = drag.original;
    this.chapterManaging = true;
    try {
      if (!await this.prepareChapterManagement()) {
        this.setData(this.chapterData());
        return;
      }
      if (JSON.stringify(before) !== JSON.stringify(this.chapters.map(chapter => chapter.id))) {
        this.setData({ ...this.chapterData(), saveNotice: "云端章节顺序已有变化，已显示最新版，请重新拖动。" });
        return;
      }
      const current = new Map(this.chapters.map(chapter => [chapter.id, chapter]));
      if (await this.saveChapters(after.map(id => current.get(id)!), "调整章节顺序")) {
        this.setData({ saveNotice: "章节顺序已保存。" });
      } else {
        this.setData({ ...this.chapterData(), saveNotice: this.data.saveNotice || "顺序没有保存，请重试。" });
      }
    } finally { this.chapterManaging = false; }
  },
  cancelChapterDrag() {
    if (!this.chapterDrag) return;
    this.chapters = this.chapterDrag.original;
    this.chapterDrag = undefined;
    this.suppressNextChapterTap();
    this.setData({ ...this.chapterData(), draggingChapterId: '' });
  },
  copyRetainedDraft(event: { currentTarget: { dataset: { token: string } } }) {
    const retained = this.data.retainedDrafts.find(item => item.token === event.currentTarget.dataset.token);
    if (!retained) return;
    const draft = retained.draft;
    const text = [draft.title, draft.introduction || '', ...(draft.chapters || []).map(chapter =>
      [chapter.title, ...chapter.content.map(block => block.text ?? '〔原稿图片已保留〕')].join('\n'))].join('\n\n');
    wx.setClipboardData({ data: text });
  },
  toggleSources() {
    if (this.canLeaveEditor()) this.setData({ panel: "sources", showSources: true });
  },
  toggleHistory() {
    if (!this.canLeaveEditor()) return;
    this.setData({ panel: "history", showHistory: true, previewVersion: null, revisionLoading: false });
    void this.loadHistory();
    void this.loadFieldHistory();
  },
  /** 目录页默认看最近修改的章节；进了某章就看当前这章。 */
  fieldChapterId() {
    if (this.activeChapterId) return this.activeChapterId;
    return recentChapterId(this.chapters || [], this.data.chapterRows || [], this.recentChapterRecord(), "");
  },
  recentChapterRecord(): RecentChapterRecord | null {
    try {
      const saved = wx.getStorageSync(recentChapterKey(cachedAccountScope() || "", this.data.storyId));
      return saved && typeof saved.chapterId === "string" ? saved as RecentChapterRecord : null;
    } catch { return null; }
  },
  /** 云端已确认保存的章节，留作下次目录页的默认章节；写本地失败不影响保存结果。 */
  markRecentChapter(chapterId: string) {
    try {
      wx.setStorageSync(recentChapterKey(cachedAccountScope() || "", this.data.storyId),
        { chapterId, savedAt: new Date().toISOString() });
      this.setData({ historyChapterText: chapterChoiceText(this.data.chapterRows.find(row => row.id === chapterId), !!this.activeChapterId) });
    } catch { /* A failed local note must not discard the confirmed save. */ }
  },
  /** 面板里的「修改记录」：按入口过滤内容，blockId 有值时只读这一块的历史。 */
  async loadFieldHistory(focusKey = "", blockId = "") {
    const requestId = ++this.fieldRequestId;
    const storyId = this.data.storyId, chapterId = this.fieldChapterId(), startedInPanel = this.data.panel === "history";
    // 面板按入口显示：空为整本书历史，非空只显示这一块，WXML 也据此收起整本书的版本信息。
    this.setData({ fieldBlockFilter: blockId });
    if (!storyId || !chapterId) { this.setData({ fieldHistory: [], fieldsOpen: false }); return; }
    this.setData({ fieldHistoryLoading: true });
    try {
      const page = await loadStoryFieldHistory(storyId, chapterId, "", blockId ? { blockId } : {});
      // 面板打开期间发起的读取，若面板已被关掉就丢弃；块信息由另一路读取，互不覆盖。
      if (this.unloaded || requestId !== this.fieldRequestId || (startedInPanel && this.data.panel !== "history") ||
          this.data.storyId !== storyId || this.fieldChapterId() !== chapterId) return;
      const target = focusKey && page.fields.some(field => field.key === focusKey) ? focusKey : "";
      this.setData({ fieldHistory: page.fields, fieldHasMore: page.hasMore, fieldCursor: page.nextBefore,
        fieldOpenKey: target, fieldHistoryLoading: false, fieldsOpen: !!target });
    } catch {
      // 旧云端没有逐栏记录时，历史版本面板照常可用，不额外打扰；不反复重试同一章。
      if (this.unloaded || requestId !== this.fieldRequestId || (startedInPanel && this.data.panel !== "history")) return;
      this.setData({ fieldHistory: [], fieldHasMore: false, fieldCursor: "", fieldOpenKey: "",
        fieldHistoryLoading: false, fieldsOpen: false });
    }
  },
  /** 块信息只读回执元数据：整章各块（含 40 条窗口之外）都有准确的一行版本小字。 */
  async loadBlockInfo() {
    const requestId = ++this.blockInfoRequestId;
    const storyId = this.data.storyId, chapterId = this.fieldChapterId();
    if (!storyId || !chapterId) { this.setData({ blockInfo: {} }); return; }
    this.blockInfoChapter = chapterId;
    try {
      const page = await loadStoryFieldHistory(storyId, chapterId, "", { blocksOnly: true });
      if (this.unloaded || requestId !== this.blockInfoRequestId || this.data.storyId !== storyId ||
          this.fieldChapterId() !== chapterId) return;
      this.setData({ blockInfo: Object.fromEntries(page.fields.map(field => [field.key, field.selfLine || ""])) });
    } catch {
      if (this.unloaded || requestId !== this.blockInfoRequestId) return;
      this.setData({ blockInfo: {} });
    }
  },
  /** 首次选中这一章的编辑块时才读一次，整章各块共用，连续点选不再发请求。 */
  ensureBlockInfo() {
    const chapterId = this.fieldChapterId();
    if (!this.data.storyId || !chapterId || this.blockInfoChapter === chapterId) return;
    if (Object.keys(this.data.blockInfo).length) this.setData({ blockInfo: {} });
    void this.loadBlockInfo();
  },
  /** 保存成功后刷新当前章的一行小字，不用等下次重新选块。 */
  refreshBlockInfo() {
    if (this.blockInfoChapter === this.fieldChapterId()) void this.loadBlockInfo();
  },
  /** 点版本号直接展开这一块的完整修改记录，面板里只显示这一块。 */
  async openBlockHistory(event: { detail?: { blockId?: string } }) {
    const blockId = event.detail?.blockId || "";
    if (!blockId) return;
    if (this.data.editing && !await this.finishEditing()) return;
    if (!this.canLeaveEditor()) return;
    this.setData({ panel: "history", showHistory: true, previewVersion: null, revisionLoading: false,
      history: [], historyLoading: false, fieldHistory: [], fieldsOpen: false, fieldOpenKey: "" });
    void this.loadFieldHistory(blockId, blockId);
  },
  /** 按游标再看一窗更早的回执，不一次把整章历史都拉回来。 */
  async loadMoreFieldHistory() {
    if (this.data.fieldLoadingMore || !this.data.fieldHasMore || !this.data.fieldCursor) return;
    const requestId = ++this.fieldRequestId;
    const storyId = this.data.storyId, chapterId = this.fieldChapterId(), cursor = this.data.fieldCursor;
    this.setData({ fieldLoadingMore: true });
    try {
      const page = await loadStoryFieldHistory(storyId, chapterId, cursor,
        this.data.fieldBlockFilter ? { blockId: this.data.fieldBlockFilter } : {});
      if (this.unloaded || requestId !== this.fieldRequestId || this.data.panel !== "history" ||
          this.data.storyId !== storyId || this.fieldChapterId() !== chapterId || this.data.fieldCursor !== cursor) return;
      this.setData({ fieldHistory: mergeFieldHistory(this.data.fieldHistory, page.fields),
        fieldHasMore: page.hasMore, fieldCursor: page.nextBefore, fieldLoadingMore: false });
    } catch {
      if (this.unloaded || requestId !== this.fieldRequestId || this.data.panel !== "history") return;
      this.setData({ fieldLoadingMore: false });
    }
  },
  toggleFields() { this.setData({ fieldsOpen: !this.data.fieldsOpen, fieldOpenKey: "" }); },
  toggleFieldDetail(event: { currentTarget: { dataset: { key: string } } }) {
    const key = event.currentTarget.dataset.key;
    this.setData({ fieldOpenKey: this.data.fieldOpenKey === key ? "" : key });
  },
  async loadHistory() {
    const requestId = ++this.historyRequestId;
    this.setData({ historyLoading: true });
    try {
      const history = this.data.storyId ? await loadStoryHistory(this.data.storyId)
        : manuscriptHistory(await loadRoomStateRemoteFirst(), this.data.memberId);
      if (this.unloaded || requestId !== this.historyRequestId || this.data.panel !== "history") return;
      this.setData({ history, historyLoading: false });
    } catch (error) {
      if (this.unloaded || requestId !== this.historyRequestId) return;
      this.setData({ historyLoading: false, saveNotice: error instanceof Error ? error.message : "历史版本暂时加载失败，请重试" });
    }
  },
  closePanel() { if (this.data.generating || this.data.saving || this.data.confirmingOrganize || this.data.appendingOwn || this.data.connectionSaving) return; this.connectionEpoch++; this.setData({ connectionBusy: false }); this.organizeCandidate = undefined; if (!this.data.saving) this.setData({ panel: "", articleSessionId:"", showHistory: false, showSources: false, previewVersion: null, assignMemoryId: "" }); },
  showMore() {
    if (this.data.saving || this.data.generating || this.data.pickingPhoto) return;
    wx.hideKeyboard();
    this.closePhotoMenu();
    this.setData({ moreOpen: false, moreSection: "" });
    const chapter = this.data.view === "chapter" && !!this.data.article;
    const actions: Array<{label:string;action:string;danger?:boolean}> = [];
    if (chapter && !this.data.protectedCopy) {
      actions.push({label:"加入记忆",action:"memories"});
      actions.push({label:"进入记忆",action:"enter-memory"});
    }
    if (!this.data.protectedCopy) {
      if (this.data.writingMode === "creative") actions.push({label:"AI 帮我写",action:"generate"});
      if (!this.data.article && this.data.view !== "contents") actions.push({label:"添加图片",action:"photo-menu"});
    }
    if (this.data.view === "contents" || this.data.article) actions.push({label:"新建章节",action:"new-chapter"});
    if (this.data.draft) actions.push({label:"历史版本",action:"history"});
    if (!this.data.protectedCopy && this.data.storyId) actions.push({label:this.data.writingMode === "creative" ? "切换为自己写" : "切换为 AI 创作",action:"mode"});
    if (this.data.view === "contents" && this.data.isReceivedBook && !this.data.differentWebDraft)
      actions.push({label:"网页稿与收到的素材",action:"received-materials"});
    // 「发送」浮条收起后，这几项改为想用才出现，不再常驻顶栏。
    if (this.data.draft && !this.data.protectedCopy && this.data.storyId) {
      actions.push({label:"邀请与分享",action:"send"});
      if (this.data.view === "chapter") {
        // 章节整篇投递与独立领取：不放进发送卡片，避免和共创授权混在一起。
        if (this.data.chapterDeliveryOn && !this.data.editing) {
          actions.push({label:"投递本章",action:"chapter-delivery-send"});
          actions.push({label:"复制本章领取链接",action:"chapter-delivery-link"});
        }
        actions.push({label:"发送选中的文字",action:"excerpt"});
        actions.push({label:"拆成新记忆",action:"memory-excerpt"});
      }
    }
    if (this.story && this.data.storyId)
      actions.push({label:"删除本书",action:"delete-story",danger:true});
    if (!actions.length) { wx.showToast({title:"先写下你的故事",icon:"none"});return; }
    this.setData({ moreOpen: true, moreActions: actions });
  },
  closeMore() { this.setData({ moreOpen: false, moreSection: "" }); },
  /** 顶栏 ⋯ 的自定义菜单：整章级动作走原入口，「操作」原有的项目继续走 selectTool。 */
  runMoreMenu(event: { currentTarget: { dataset: { action?: string } } }) {
    const action = String(event.currentTarget.dataset.action || "");
    this.setData({ moreOpen: false, moreSection: "" });
    if (!action || this.unloaded) return;
    if (action === "memories") { void this.openArticleMemories(); return; }
    if (action === "enter-memory") { void this.enterChapterMemory(); return; }
    if (action === "send") { void this.openSendCard(); return; }
    if (action === "excerpt") { this.openShareSelection(); return; }
    if (action === "memory-excerpt") { this.openMemorySelection(); return; }
    void this.selectTool({ currentTarget: { dataset: { action } } });
  },
  deleteCurrentStory() {
    const story = this.story;
    if (!story || !this.data.storyId || this.data.editing || this.data.saving || this.data.generating) return;
    this.setData({ saving: true });
    return new Promise<void>(resolve => wx.showModal({
      title: `删除「${this.data.draft?.title || story.bookTitle || story.title}」？`,
      content: this.data.protectedCopy
        ? "这本书在你书架中的副本会进入最近删除，可在书架恢复，不影响原作者的书。"
        : "整本书（包括所有章节）会进入最近删除；原始记忆和书稿版本都会保留，可在书架恢复。",
      confirmText: "删除",
      confirmColor: "#c75245",
      success: async (result) => {
        if (!result.confirm) { this.setData({ saving: false }); resolve(); return; }
        wx.showLoading({ title: "正在删除", mask: true });
        try {
          const state = await deleteStoryRemoteFirst(story.id, story.title);
          stageRoomStateForStories(state);
          saveCurrentStoryId("");
          wx.hideLoading();
          wx.showToast({ title: "已放进最近删除", icon: "none" });
          wx.reLaunch({ url: "/pages/stories/stories" });
        } catch (error) {
          wx.hideLoading();
          wx.showToast({ title: error instanceof Error ? error.message : "删除没有完成，请重试", icon: "none" });
        } finally {
          if (!this.unloaded) this.setData({ saving: false });
          resolve();
        }
      },
      fail: () => { this.setData({ saving: false }); resolve(); },
    }));
  },
  rememberSendSnapshot(state: FamilyRoomState) {
    this.sendSnapshot = undefined;
    const story = this.story;
    if (!story || !Number.isSafeInteger(story.version) || !story.currentRevisionId || !this.sendAccountScope) return;
    try {
      this.sendSnapshot = snapshotFromState(state, { storyId: story.id, revisionId: story.currentRevisionId, version: story.version! }, this.sendAccountScope);
    } catch { /* Unsaved, protected or mismatched manuscripts use the normal fresh read. */ }
  },
  async allArticlesSynced(): Promise<boolean> {
    const synced=await this.syncBookDrafts();
    try {
      for (const chapter of this.chapters) {
        const local = wx.getStorageSync(this.articleKey(chapter.id));
        if (local?.chapter?.id === chapter.id) {
          const notice = `“${local.chapter.title || chapter.title || '未命名章节'}”暂未同步：${this.data.articleStatus || this.data.saveNotice || '请检查网络，恢复联网后会自动保存'}。`;
          this.setData({ saveNotice: notice });
          wx.showToast({ title: notice, icon: 'none' });
          return false;
        }
      }
      return synced;
    } catch {
      this.setData({ saveNotice: '暂时无法核对本机草稿，请重新打开后再分享。' });
      return false;
    }
  },
  async selectTool(event: { currentTarget: { dataset: { action: string } } }) {
    if (event.currentTarget.dataset.action === 'new-chapter') {
      this.closeMore(); this.closePhotoMenu();
      await this.createChapter({ currentTarget: { dataset: {} } });
      return;
    }
    if ((this.articlePending || this.articleSaving || this.articleAttempt) && !await this.flushArticle()) return;
    if (this.data.saving || this.data.generating) return;
    this.closeMore();
    this.closePhotoMenu();
    const action = event.currentTarget.dataset.action;
    if (action === "copy-draft") { this.copyCurrentDraft(); return; }
    if (action === "discard") { this.cancelEdit(); return; }
    if (this.data.editing && !await this.finishEditing()) return;
    if (!this.canLeaveEditor()) return;
    switch (action) {
      case "delete-story": await this.deleteCurrentStory(); break;
      case "photo-menu": this.togglePhotoMenu(); break;
      case "history": this.toggleHistory(); break;
      case "version": this.setData({ panel: "version" }); break;
      case "generate": this.showOrganize(); break;
      case "sources": this.toggleSources(); break;
      case "record": this.startInterview(); break;
      case "memories": this.setData({ panel: "memories" }); break;
      case "up": void this.moveActiveChapter(-1); break;
      case "down": void this.moveActiveChapter(1); break;
      case "delete-chapter": void this.deleteActiveChapter(); break;
      case "images": this.openImages(); break;
      case "received-materials": this.openReceivedMaterials(); break;
      case "audio": this.openAudioStory(); break;
      case "invite": if(this.data.storyId)wx.navigateTo({url:'/packages/story-sharing/pages/invite/index?storyId='+encodeURIComponent(this.data.storyId)}); break;
      case "people": if(this.data.storyId) {
        const peopleId = webRefOf(this.data.storyId) || this.data.storyId;
        wx.navigateTo({url:'/pages/room/room?storyId='+encodeURIComponent(peopleId)});
      } break;
      case "share-card":
        if (!await this.allArticlesSynced()) return;
        if(this.data.storyId)wx.navigateTo({url:'/packages/story-sharing/pages/card/index?storyId='+encodeURIComponent(this.data.storyId)}); break;
      case "mode": void this.switchWritingMode(); break;
      case "package-chapter": void this.packageActiveChapter(); break;
      case "import-package": void this.importLastPackage(); break;
      case "chapter-delivery-send": void this.openChapterDeliverySend(); break;
      case "chapter-delivery-link": void this.openChapterDeliveryClaimLink(); break;
      case "chapter-delivery-claim": void this.openChapterDeliveryClaim(); break;
      case "chapter-delivery-inbox": void this.openChapterDeliveryInbox(); break;
    }
  },
  /** Read the native editor selection before the button press makes it lose focus. */
  openShareSelection() {
    if (!this.editorContext || !this.data.editorReady || this.data.saving || this.data.sharingExcerpt) return;
    this.editorContext.getSelectionText({
      success: result => {
        const text = String(result.text ?? "").trim();
        if (!text) {
          wx.showToast({ title: "请先在正文里选中一段文字", icon: "none" });
          return;
        }
        if (text.length > 500) {
          wx.showToast({ title: "一次最多发送 500 字，请少选一些", icon: "none" });
          return;
        }
        void this.prepareExcerptShare(text);
      },
      fail: () => wx.showToast({ title: "没有读到选中的文字，请重新选择", icon: "none" }),
    });
  },
  /**
   * 「拆成新记忆」：把正文选段存成自己的私有记忆，之后能被别的文章选中。
   * 与「发送选中的文字」分开——不需要家人、不产生分享、不判断 storyMigration。
   * 读选区必须在按钮让编辑器失焦之前，所以同样用 catchtouchstart。
   */
  openMemorySelection() {
    if (this.data.saving || this.data.memorizingExcerpt) {
      wx.showToast({ title: this.data.saving ? "正在保存，请稍候再拆" : "正在拆成新记忆，请稍候", icon: "none" });
      return;
    }
    const selected = (this.data.excerptText || "").trim();
    if (selected) { void this.saveExcerptAsMemory(selected); return; }
    if (!this.editorContext || !this.data.editorReady) {
      wx.showToast({ title: "编辑器还没准备好，请先点选正文里的一段文字", icon: "none" });
      return;
    }
    this.editorContext.getSelectionText({
      success: result => {
        const text = String(result.text ?? "").trim();
        if (!text) {
          wx.showToast({ title: "请先在正文里选中一段文字", icon: "none" });
          return;
        }
        void this.saveExcerptAsMemory(text);
      },
      fail: () => wx.showToast({ title: "没有读到选中的文字，请重新选择", icon: "none" }),
    });
  },
  clearExcerptSelection() {
    if (this.data.reorderingPicked || this.data.reorderingModule) {
      this.selectComponent?.('#article-editor')?.cancelReorder?.();
      this.stopReorderAutoScroll(false);
    }
    this.selectComponent?.('#article-editor')?.clear();
    this.setSelection('cancel', { excerptText: "", excerptModuleId: "", excerptSavedId: "", moreActionsOpen: false, multiSelect: false, multiSelectIds: [] });
  },
  /** 拆出的新记忆直接去「把记忆写进故事」面板：可选书、选章或新开一章，确认后才写入。 */
  placeExcerptInBook() {
    const id = this.data.excerptSavedId;
    if (!id) return;
    this.clearExcerptSelection();
    wx.navigateTo({ url: "/pages/book/book?memoryIds=" + encodeURIComponent(id),
      fail: () => wx.showToast({ title: "打开书籍失败，请重试", icon: "none" }) });
  },
  onExcerptAction() {
    if (this.data.excerptSavedId) { this.placeExcerptInBook(); return; }
    if (this.data.multiSelect && !this.data.multiSelectIds.length) {
      wx.showToast({ title: "先点选要一起处理的文字块", icon: "none" });
      return;
    }
    if (this.data.multiSelect && this.data.multiSelectIds.length > 1) {
      this.mergeSelectedBlocks();
      return;
    }
    if (!this.prepareSelectedBlocks()) return;
    this.openMemorySelection();
  },
  /** 多选 ≥ 2 块时点主按钮「合并（N 块）」：合成 1 块并保持单选，无缝衔接后续操作。 */
  mergeSelectedBlocks() {
    if (this.data.multiSelectIds.length < 2) return false;
    if (!this.prepareSelectedBlocks()) return false;
    this.ensureBlockInfo();
    wx.showToast({ title: '已合并为一块', icon: 'none' });
    return true;
  },
  /** 单选浮条的「转图片」快捷入口。 */
  openExcerptImage() {
    if (!this.prepareSelectedBlocks()) return;
    this.openMediaKind('image');
  },
  /** 浮条第二态：上组对整章，下组对选中的这一块或几块。 */
  openMoreActions() { this.setData({ moreActionsOpen: !this.data.moreActionsOpen }); },
  keepMoreActionsOpen() {},
  /** 浮条上的手指位移属于浮条，不冒泡成正文的阅读手势。 */
  keepDockTouch() {},
  /** 编辑器报告多选态，页面只记状态，不清掉浮条与选段文字。 */
  onMultiSelectChange(event: { detail: { blockIds?: string[]; active?: boolean } }) {
    const ids = (event.detail.blockIds || []).filter(Boolean);
    this.setSelection('multiselect', { multiSelect: !!event.detail.active, multiSelectIds: ids });
  },
  /** 下组三项执行前，把多选的几块自动合成一个文字模块，不用再点「合并」。 */
  prepareSelectedBlocks(): boolean {
    const ids = this.data.multiSelectIds;
    if (!ids.length) return true;
    const editor = this.selectComponent?.('#article-editor') as { mergeSelected?: () => { ok: boolean; blockId?: string; error?: string } } | undefined;
    const result = editor?.mergeSelected?.();
    if (!result?.ok) { wx.showToast({ title: result?.error || '没能把几块合在一起，请重试', icon: 'none', duration: 2500 }); return false; }
    const chapter = this.articlePending || this.data.article;
    const text = chapter?.content.find(block => block.blockId === result.blockId)?.text || '';
    // 合成后的那块就是后续动作（含小忆聊天）的作用范围，别让上下文还停在旧的某一块或整章。
    const mergedModule = chapter?.layout?.pages?.flatMap(page => page.modules)
      .find(item => item.kind === 'text' && 'blockId' in item.bind && item.bind.blockId === result.blockId);
    if (mergedModule) this.articleChatModuleId = mergedModule.id;
    this.setSelection('action', { mediaSelectedBlock: result.blockId || '', excerptText: String(text).trim(), excerptModuleId: mergedModule?.id || '', excerptSavedId: '', moreActionsOpen: false, multiSelect: false, multiSelectIds: [] });
    return true;
  },
  /** 顶栏「多选／完成(n)」：单选态点一下带着当前块进多选，多选态点一下回到第一块单选。 */
  toggleMultiSelect() {
    if (this.data.multiSelect) {
      const editor = this.selectComponent?.('#article-editor') as { finishMultiSelect?: (block?: string) => void } | undefined;
      editor?.finishMultiSelect?.();
      return;
    }
    this.beginMultiSelect();
  },
  beginMultiSelect() {
    this.setData({ moreActionsOpen: false, moreOpen: false, moreSection: "", photoMenu: "" });
    const editor = this.selectComponent?.('#article-editor') as { startMultiSelect?: (block?: string) => void } | undefined;
    editor?.startMultiSelect?.(this.data.mediaSelectedBlock);
  },
  /** 浮条 ⋯ 第二态：多选时提供拆成新记忆、转图片、批量删除；单选时放＋添加图片。 */
  runMoreAction(event: { currentTarget: { dataset: { index?: string | number } } }) {
    const index = Number(event.currentTarget.dataset.index);
    this.setData({ moreActionsOpen: false });
    if (index === 3) {
      const editor = this.selectComponent?.('#article-editor') as { removeSelected?: () => Promise<boolean> } | undefined;
      void editor?.removeSelected?.();
      return;
    }
    if (index !== 0 && index !== 1 && index !== 2) return;
    if (!this.prepareSelectedBlocks()) return;
    if (index === 0) this.openMediaKind('image');
    else if (index === 2) this.openMemorySelection();
    else void this.addArticleImage({ detail: { blockId: this.data.mediaSelectedBlock, text: this.data.excerptText } });
  },
  /** 账号 + 故事 + 章节 + 选段文本的稳定标识；不含书稿版本，避免自动保存后重复记忆。 */
  excerptMemoryKey(text: string): string {
    return JSON.stringify([cachedAccountScope() ?? "", this.data.storyId || "", this.activeChapterId || "", text]);
  },
  /** 稳定且符合云端 normalizeContributionInput 的 memory-<数字>-<4~12位> 契约。 */
  excerptMemoryId(key: string): string {
    let hash = 2166136261;
    for (const symbol of key) {
      hash ^= symbol.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    const numeric = hash >>> 0;
    return `memory-${numeric}-${numeric.toString(36)}`;
  },
  /** 按码点切成不超过 MAX_MEMORY_LENGTH 的段，尽量在句末断，不丢字。 */
  excerptSegments(text: string): string[] {
    const symbols = Array.from(text);
    const segments: string[] = [];
    let start = 0;
    while (start < symbols.length) {
      const hardEnd = Math.min(start + MAX_MEMORY_LENGTH, symbols.length);
      if (hardEnd === symbols.length) {
        segments.push(symbols.slice(start).join(""));
        break;
      }
      let end = hardEnd;
      for (let index = hardEnd - 1; index > start; index -= 1) {
        if (/[。！？；!?;\n]/.test(symbols[index])) { end = index + 1; break; }
      }
      segments.push(symbols.slice(start, end).join(""));
      start = end;
    }
    return segments.filter(segment => segment.trim());
  },
  async saveExcerptAsMemory(text: string) {
    if (this.data.memorizingExcerpt || this.data.protectedCopy) return;
    this.setData({ memorizingExcerpt: true, saveNotice: "" });
    const key = this.excerptMemoryKey(text);
    try {
      let pending = this.excerptMemoryPending;
      if (!pending || pending.key !== key) {
        // 只读 memories 视图（含 members）；无 view 的全量 state 在数据增长后会超过响应上限。
        const state = await loadRoomStateRemoteFirst({view:"memories"});
        const author = accountOwner(state.members);
        if (!author) throw new Error("请先创建自己的记录档案");
        const active = this.chapters.find(chapter => chapter.id === this.activeChapterId);
        const titleParts = [this.data.editTitle.trim(), active?.title.trim()].filter(Boolean);
        const input: CreateContributionInput = {
          id: this.excerptMemoryId(key),
          authorMemberId: author.id,
          authorName: author.name,
          relation: author.relation,
          text,
          title: `${titleParts.length ? `《${titleParts.join("·")}》` : "人生之书"}摘录`,
          storyTitle: this.data.editTitle.trim() || undefined,
          // 精确溯源：文章按章节保存在书稿下，用书稿 id 作文章承载标识；块 id 与选段文本稳定绑定。
          sourceArticleId: boundedSourceId(this.data.storyId || this.requestedStoryKey),
          sourceChapterId: boundedSourceId(this.activeChapterId),
          sourceBlockId: boundedSourceId(this.excerptMemoryId(key).replace(/^memory-/, "blk-")),
          relatedMemberIds: [],
          sharedWithMemberIds: [],
          scope: "personal",
          visibility: "private",
        };
        const segments = this.excerptSegments(text);
        // 超 500 字：切成一条多段记忆，text 拼接、segments 保留边界，不静默截断、不丢字。
        const memory = segments.length > 1
          ? createContributionFromSegments(input, segments, "note")
          : createContribution(input);
        pending = { key, memory, saved: false };
        this.excerptMemoryPending = pending;
      }
      if (!pending) throw new Error("没能保存，请再点一次；选中的文字仍在本机。");
      if (!pending.saved) {
        // 不查询 storyMigration：拆成记忆永远是本地私有写入，不走云分享。
        const saved = await appendContributionRemoteFirst(pending.memory, {view:"memories"});
        const stored = saved.contributions.find(item => item.id === pending.memory.id);
        if (!stored || stored.text !== pending.memory.text) throw new Error("还没确认保存成功，请再点一次；选中的文字仍在本机。");
        pending.saved = true;
      }
      this.excerptMemoryPending = undefined;
      this.setSelection('action', { excerptSavedId: pending.memory.id,
        saveNotice: "已拆成自己的新记忆；点「放进别的书的一章」可选书、选章或新开一章，也能在「＋ 加入记忆」里选它写进当前文章。" });
    } catch (error) {
      this.setData({ saveNotice: error instanceof Error ? error.message : "没能保存，请再点一次；选中的文字仍在本机。" });
    } finally {
      this.setData({ memorizingExcerpt: false });
    }
  },
  async enterChapterMemory(event?: { currentTarget: { dataset: { id?: string } } }) {
    if (this.data.protectedCopy || this.data.saving || this.data.generating || this.data.xiaoyiLoading) return;
    const key = this.articleChatKey();
    if ((this.articlePending || this.articleSaving || this.articleAttempt) && !await this.flushArticle()) return;
    if (this.unloaded || key !== this.articleChatKey()) return;
    const sources = this.data.chapterMemories;
    const id = event?.currentTarget.dataset.id || (sources.length === 1 ? sources[0].id : '');
    if (!id) {
      await this.selectTool({currentTarget:{dataset:{action:'memories'}}});
      return;
    }
    if (!sources.some(memory => memory.id === id)) return;
    this.saveArticleChat();
    wx.navigateTo({url:'/pages/archive/archive?id=' + encodeURIComponent(id),
      fail: () => wx.showToast({title:'记忆暂时没打开，请重试',icon:'none'})});
  },
  async openArticleMemories() {
    if (!this.data.article || this.data.protectedCopy || this.data.xiaoyiLoading || this.data.articleMemoryLoading) return;
    const key = this.articleChatKey();
    this.setData({articleMemoryOpen:true, articleMemoryLoading:true, articleMemoryNotice:'', articleMemoryRows:[]});
    try {
      const state = await loadRoomStateRemoteFirst({view:"memory-sources"});
      if (this.unloaded || key !== this.articleChatKey() || !this.data.articleMemoryOpen) return;
      const owner = accountOwner(state.members);
      // 云端按 id 排序，刚拆出的记忆会沉在几十条后面；按时间倒序并标出来自文章的摘录。
      const memories = memoryPool(state.contributions)
        .filter(memory => memory.authorMemberId === owner?.id && memory.text.trim())
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
      this.setData({articleMemoryRows:memories.map(memory => ({id:memory.id, text:memoryRow(memory).text,
        checked:false, tag:memory.sourceArticleId ? '刚从文章拆出' : ''})),
        articleMemoryNotice:memories.length ? '' : '还没有自己的文字记忆，可以先直接写。'});
    } catch (error) {
      if (!this.unloaded && key === this.articleChatKey()) this.setData({articleMemoryNotice:error instanceof Error ? error.message : '记忆暂时没加载出来，请重试。'});
    } finally { if (!this.unloaded && key === this.articleChatKey()) this.setData({articleMemoryLoading:false}); }
  },
  closeArticleMemories() {
    if (!this.data.articleMemoryLoading) this.setData({articleMemoryOpen:false});
  },
  onArticleMemories(event: {detail:{value:string[]}}) {
    if (this.data.articleMemoryLoading) return;
    this.setData({articleMemoryRows:this.data.articleMemoryRows.map(row => ({...row, checked:event.detail.value.includes(row.id)}))});
  },
  async composeArticleMemories() {
    if (this.data.articleMemoryLoading || this.data.xiaoyiLoading || this.data.protectedCopy || !this.data.article) return;
    const ids = this.data.articleMemoryRows.filter(row => row.checked).map(row => row.id);
    if (!ids.length) {this.setData({articleMemoryNotice:'先选几段想加入的记忆。'});return;}
    const key = this.articleChatKey();
    this.setData({articleMemoryLoading:true, articleMemoryNotice:''});
    try {
      // Re-read before using sources: removed or unavailable memories must not be sent to AI.
      const state = await loadRoomStateRemoteFirst({view:"memory-sources"});
      if (this.unloaded || key !== this.articleChatKey()) return;
      const owner = accountOwner(state.members);
      const memories = memoryPool(state.contributions).filter(memory => ids.includes(memory.id) && memory.authorMemberId === owner?.id && memory.text.trim());
      if (memories.length !== ids.length) throw new Error('所选记忆已变化，请重新打开选择。');
      this.restoreArticleChat();
      const added = memories.map(memory => ({role:'user' as const, text:'〔选入的记忆〕' + memory.text}))
        .filter(turn => !this.xiaoyiConversation.some(previous => previous.role === 'user' && previous.text === turn.text));
      articleChatMaterial([...this.xiaoyiConversation, ...added], this.data.xiaoyiAnswer);
      this.xiaoyiConversation = [...this.xiaoyiConversation, ...added];
      this.articleChatSourceIds = [...new Set([...this.articleChatSourceIds, ...ids])];
      for (const turn of added) xiaoyiMessagesAppend.call(this,{kind:'answer',text:turn.text,label:'加入的记忆'});
      this.setData({articleMemoryOpen:false, xiaoyiOpen:true});
      this.saveArticleChat();
      await this.organizeXiaoyiAnswer();
    } catch (error) {
      if (!this.unloaded && key === this.articleChatKey()) this.setData({articleMemoryNotice:error instanceof Error ? error.message : '暂时没能加入，请重试。'});
    } finally {if (!this.unloaded && key === this.articleChatKey()) this.setData({articleMemoryLoading:false});}
  },
  mediaHidden: false,
  mediaRunning: false,
  mediaPlayer: undefined as WechatMiniprogram.InnerAudioContext | undefined,
  mediaPlayingId: '',
  mediaPlaybackEpoch: 0,
  releaseArticleAudio(update=true) {
    this.mediaPlaybackEpoch++; this.mediaPlayer?.destroy(); this.mediaPlayer=undefined; this.mediaPlayingId='';
    if(update&&!this.unloaded)this.setData({mediaAudioId:'',mediaAudioState:'idle'});
  },
  mediaTaskKey() { return this.articleKey()+':media'; },
  mediaPanelScope: '',
  mediaPanelEpoch: 0,
  onMediaArtDirection(event:WechatMiniprogram.Input) { this.setData({mediaArtDirection:event.detail.value.slice(0,80)}); },
  async addMediaReference() {
    if(this.data.mediaPickingReference || this.data.mediaBusy || this.data.mediaPanelKind!=='image')return;
    const epoch=this.mediaPanelEpoch, scope=this.mediaPanelScope, key=this.articleKey(), existing=this.data.mediaReferences;
    if(existing.length>=3)return;
    this.setData({mediaPickingReference:true,mediaPanelNotice:''});
    try {
      const photos=await choosePhoneReferencePhotos(3-existing.length);
      if(this.unloaded || epoch!==this.mediaPanelEpoch || scope!==this.mediaPanelScope || key!==this.articleKey() || this.data.mediaPanelKind!=='image') {await discardLocalPhotos(photos);return;}
      this.setData({mediaReferences:[...existing,...photos]});
    } catch(error) {
      if(!this.unloaded && epoch===this.mediaPanelEpoch && !isPhotoPickerCancel(error))this.setData({mediaPanelNotice:error instanceof Error?error.message:'暂时无法选择参考图'});
    } finally {if(!this.unloaded)this.setData({mediaPickingReference:false});}
  },
  removeMediaReference(event:WechatMiniprogram.TouchEvent) {
    if(this.data.mediaPickingReference || this.data.mediaBusy)return;
    this.setData({mediaReferences:this.data.mediaReferences.filter(photo=>photo.id!==event.currentTarget.dataset.id)});
  },
  openArticleMediaPanel(event:WechatMiniprogram.TouchEvent) {
    this.openMediaKind(event.currentTarget.dataset.kind as ArticleMediaKind);
  },
  openMediaKind(kind:ArticleMediaKind) {
    if(this.data.mediaBusy){ wx.showToast({title:'上一次生成还没完成，请稍等一下',icon:'none',duration:2500}); return; }
    if(!['image','music','narration'].includes(kind))return;
    const chapter=this.articlePending || this.data.article;
    const text=kind==='image' ? chapter?.content.find(block=>block.blockId===this.data.mediaSelectedBlock)?.text
      : chapter?.content.filter(block=>typeof block.text==='string').map(block=>block.text).join('\n\n');
    if(!text?.trim()) { wx.showToast({title:kind==='image'?'请先选中一段文字，再转图片':'当前文章还没有正文',icon:'none',duration:2500}); return; }
    this.selectComponent?.('#article-editor')?.dismissKeyboard();
    if(this.data.keyboardHeight)wx.hideKeyboard();
    const scope=[this.articleKey(),kind,kind==='image'?this.data.mediaSelectedBlock:'chapter'].join(':');
    if(scope!==this.mediaPanelScope)this.setData({mediaArtDirection:'',mediaReferences:[]});
    this.mediaPanelScope=scope;this.mediaPanelEpoch++;
    this.setData({mediaPanelKind:kind,mediaPanelText:text,mediaPanelNotice:''});
  },
  closeArticleMediaPanel() {
    this.mediaPanelEpoch++;
    if(this.data.mediaPanelKind)this.setData({mediaPanelKind:'',mediaPanelText:''});
  },
  keepArticleMediaPanelOpen() {},
  async generateArticleMedia(event:WechatMiniprogram.TouchEvent) {
    const kind=event.currentTarget.dataset.kind as ArticleMediaKind;
    if(!['image','music','narration'].includes(kind)||this.data.mediaBusy||this.mediaRunning||this.data.mediaPickingReference)return;
    const chapter=this.articlePending || this.data.article;
    const blockId=kind==='image'?this.data.mediaSelectedBlock:chapter?.content.find(b=>b.text?.trim())?.blockId || '';
    const imageOptions=kind==='image'?{artDirection:this.data.mediaArtDirection.trim(),referencePhotoIds:this.data.mediaReferences.map(p=>p.id),phoneReferencePhotoIds:this.data.mediaReferences.map(p=>p.id)}:{};
    const text=chapter?.content.find(b=>b.blockId===blockId)?.text;
    if(!chapter||!text?.trim()||!this.story)return;
    this.closeArticleMediaPanel();
    this.setData({mediaBusy:true,mediaStatus:'正在保存文字…'});
    try {
      const storyId=this.story.id,chapterId=chapter.id;
      if(!await this.flushArticle())throw new Error(this.data.articleStatus || '当前修改尚未同步，原文已保留，请稍后重试');
      if(this.unloaded||this.data.article?.id!==chapterId||this.story.id!==storyId)return;
      const key=this.mediaTaskKey();
      const pending=pendingArticleMedia(key).find(t=>t.kind===kind&&(kind==='image'?t.blockId===blockId:t.scope==='chapter'));
      const savedText=(this.articlePending || this.data.article)?.content.find(b=>b.blockId===blockId)?.text;
      if(!savedText?.trim())throw new Error('原文字模块已删除或没有文字');
      const task=pending || createArticleMediaTask({kind,storyId,chapterId,blockId,text:kind==='image'?savedText:(this.articlePending || this.data.article)!.content.filter(b=>typeof b.text==='string').map(b=>b.text).join('\n\n'),revisionId:this.revisionId,...imageOptions,...(kind!=='image'?{scope:'chapter' as const}:{})});
      storeArticleMedia(key,task);
      await this.processArticleMedia(task,key);
    } catch(error) {if(!this.unloaded)this.setData({mediaStatus:error instanceof Error?error.message:'暂时没有生成，请重试'});}
    finally {if(!this.unloaded)this.setData({mediaBusy:false});}
  },
  async processArticleMedia(task:ArticleMediaTask,key:string) {
    if(this.mediaRunning)return;
    this.mediaRunning=true;
    const active=()=>!this.unloaded&&!this.mediaHidden&&this.data.view==='chapter'&&this.data.article?.id===task.chapterId&&this.data.storyId===task.storyId;
    this.setData({mediaBusy:true,mediaStatus:task.kind==='image'?'正在生成图片…':task.kind==='music'?'正在根据全文生成音乐…':task.scope==='chapter'?'正在朗读全文…':'正在朗读这段文字…'});
    try {
      const result=await runArticleMedia(task,()=>storeArticleMedia(key,task),active);
      if(!result||!active())return;
      const latest=this.articlePending || this.data.article!;
      const chapter=result.kind==='image'?insertArticlePhotoAfter(latest,task.blockId,result.photoId):insertArticleAudioAfter(latest,task.blockId,result.operationId,result.kind);
      if(result.kind==='image')this.photoPaths[result.photoId]=result.url;
      this.setData({article:chapter,articlePaths:{...this.photoPaths}});
      this.onArticleChange({detail:{chapter}});
      if(await this.flushArticle()) {finishArticleMedia(key,task.requestId);this.setData({mediaStatus:''});}
      else this.setData({mediaStatus:'生成结果已保留，正在等待保存'});
    } catch(error) {
      if(mediaDefinitelyNotSubmitted(error))finishArticleMedia(key,task.requestId);
      throw error;
    } finally {this.mediaRunning=false;if(!this.unloaded)this.setData({mediaBusy:false});}
  },
  async resumeArticleMedia() {
    if(this.mediaRunning||this.data.mediaBusy||!this.data.article||this.data.view!=='chapter'||this.mediaHidden)return;
    const key=this.mediaTaskKey();
    for(const task of pendingArticleMedia(key)) {
      if(this.mediaHidden||this.unloaded||key!==this.mediaTaskKey())break;
      try {await this.processArticleMedia(task,key);}
      catch(error){if(!this.unloaded)this.setData({mediaStatus:error instanceof Error?error.message:'暂时无法读取生成结果'});break;}
    }
  },
  async playArticleAudio(event:{detail?:{id?:string};currentTarget?:{dataset:{id?:string}}}) {
    const id=event.detail?.id || event.currentTarget?.dataset.id || '',chapterId=this.data.article?.id,storyId=this.data.storyId;
    if(!id||!chapterId||!storyId||this.data.mediaAudioState==='loading')return;
    if(this.mediaPlayingId===id&&this.mediaPlayer){
      if(this.mediaPlayer.paused)this.mediaPlayer.play();else this.mediaPlayer.pause();
      return;
    }
    this.releaseArticleAudio();
    const epoch=this.mediaPlaybackEpoch;
    const active=()=>!this.unloaded&&!this.mediaHidden&&this.data.view==='chapter'&&this.data.article?.id===chapterId&&this.data.storyId===storyId&&epoch===this.mediaPlaybackEpoch;
    this.setData({mediaAudioId:id,mediaAudioState:'loading',mediaStatus:''});
    try {
      if(!await this.flushArticle())throw new Error('声音模块尚未保存，请稍后重试');
      if(!active())return;
      const response=await wx.cloud.callFunction({name:'storyBooks',data:{action:'audioPlayback',storyId,chapterId,moduleId:id}});
      const result=response.result as {url?:string;error?:unknown;message?:string};
      if(!result?.url||result.error)throw new Error('暂时无法播放，请再点一次');
      if(!active())return;
      const player=wx.createInnerAudioContext();this.mediaPlayer=player;this.mediaPlayingId=id;
      const update=(mediaAudioState:'idle'|'playing'|'paused')=>{if(active()&&this.mediaPlayer===player)this.setData({mediaAudioState});};
      player.onPlay(()=>update('playing'));player.onPause(()=>update('paused'));player.onEnded(()=>{update('idle');if(this.mediaPlayer===player){this.mediaPlayer=undefined;this.mediaPlayingId='';player.destroy();}});
      player.onError(()=>{if(active()&&this.mediaPlayer===player){this.releaseArticleAudio();this.setData({mediaStatus:'播放没有成功，请再点一次'});}});
      player.src=result.url;player.play();
    } catch {if(active())this.setData({mediaAudioState:'idle',mediaStatus:'暂时无法播放，请再点一次'});}
  },
  articleChatLoadedKey: '',
  documentWrites: undefined as Set<string> | undefined,
  articleChatModuleId: '',
  xiaoyiSavedMemoryId: '',
  xiaoyiSavedStoryId: '',
  xiaoyiSavedChapterId: '',
  xiaoyiSavedLabel: '',
  async onArticleModuleSelected(event: { detail: { id: string } }) {
    const chapter = this.articlePending || this.data.article;
    if (!chapter || this.unloaded) return;
    const module = chapter.layout.pages.flatMap(page => page.modules).find(item => item.id === event.detail.id);
    this.closeArticleMediaPanel();
    const textBlock = module?.kind === 'text' && 'blockId' in module.bind ? module.bind.blockId : '';
    if (textBlock !== this.data.mediaSelectedBlock) this.articleCaretEpoch++;
    const blocks = (chapter.content || []) as Array<{ blockId: string; text?: string }>;
    const excerptText = textBlock
      ? String(blocks.find(block => block.blockId === textBlock)?.text ?? "").trim()
      : "";
    this.setSelection('module', {companionToolsOpen:!!module, mediaSelectedBlock:textBlock,
      excerptText, excerptModuleId: excerptText ? module!.id : "", excerptSavedId: "", moreActionsOpen: false, multiSelect: false, multiSelectIds: []});
    // 换一段就换一层对话：key 带块 id，openXiaoyi 会按新 key 清旧聊天与草稿。
    if (!module) {
      this.articleChatModuleId = '';
      this.xiaoyiSavedMemoryId = '';
      this.setData({xiaoyiSelectionLabel:'已定位到当前文章'});
      if (this.data.xiaoyiOpen) await this.openXiaoyi();
      return;
    }
    this.ensureBlockInfo();
    this.articleChatModuleId = module.id;
    this.xiaoyiSavedMemoryId = '';
    this.setData({ xiaoyiSelectionLabel: module.kind === 'image' ? '已定位到当前图片' : '已定位到当前文字' });
    if (textBlock && this.keyboardOpenAwaitingReveal && this.data.keyboardHeight && !this.data.panel && !this.data.xiaoyiOpen && this.data.view === 'chapter') {
      this.keyboardOpenAwaitingReveal = false;
      (this.selectComponent?.('#article-editor') as { revealFocusedBlock?: () => boolean } | undefined)?.revealFocusedBlock?.();
    }
    if (this.data.xiaoyiOpen) await this.openXiaoyi();
  },
  articleChatKey() { return `article-chat:${cachedAccountScope()}:${this.xiaoyiContextKey()}`; },
  saveArticleChat() {
    if(!this.articleChatLoadedKey) return;
    try { wx.setStorageSync(this.articleChatLoadedKey, {messages:this.data.xiaoyiMessages,answer:this.data.xiaoyiAnswer,
      draft:this.data.xiaoyiDraftText,instruction:this.data.xiaoyiWritingInstruction,conversation:this.xiaoyiConversation,
      dimensions:this.xiaoyiAskedDimensions,photos:this.data.articleChatPhotos,
      externalMaterials:this.data.xiaoyiExternalMaterials.filter(item => item.kind === 'text'),
      reviewText:this.data.xiaoyiReviewText,
      reviewSource:this.data.xiaoyiReviewSource,
      memory:this.articleChatMemory,
      sourceMemoryIds:this.articleChatSourceIds,draftSourceMemoryIds:this.articleDraftSourceIds,draftBasis:this.articleDraftBasis}); return true; }
    catch { this.setData({xiaoyiStatus:'本机空间不足，对话还在当前页面，请先复制保存。'}); return false; }
  },
  releaseArticleChat() {
    this.saveArticleChat();
    this.articleChatQueue = undefined;
    this.articleDraftBasis = '';
    this.articleChatLoadedKey = '';
    this.articleChatMemory = undefined;
    this.articleChatSourceIds = [];
    this.articleDraftSourceIds = [];
    this.articleChatModuleId = '';
    this.xiaoyiSavedMemoryId = '';
    this.xiaoyiDailyQuestion = '';
    this.xiaoyiDailyPendingFeeling = '';
    this.xiaoyiDailyLastBlockId = '';
    this.xiaoyiDailyFeelings = [];
    this.setData({xiaoyiSelectionLabel: '已定位到当前文章', sentenceReview: null});
    this.setData({articleChatPhotos: [], xiaoyiExternalMaterials: [], xiaoyiReviewText: '', xiaoyiReviewSource: '', xiaoyiLengthPrompt: false, xiaoyiRecording: false, articleMemoryOpen:false, articleMemoryLoading:false, articleMemoryRows:[]});
  },
  restoreArticleChat() {
    const key=this.articleChatKey();if(key===this.articleChatLoadedKey)return;
    const previousKey=this.articleChatLoadedKey;
    this.saveArticleChat();
    // 同一章里「整章 ↔ 某一段」不算换段：没发出去的想法和聊天接着用。
    // 只有从一段切到另一段才各自独立，避免上一段的稿子串到下一段。
    const before=previousKey.split(':').slice(-4), after=key.split(':').slice(-4);
    if (previousKey && before[0]===after[0] && before[1]===after[1] && before[2]===after[2]
        && (!before[3] || !after[3]) && !wx.getStorageSync(key)) {
      wx.setStorageSync(key, wx.getStorageSync(previousKey));
    }
    const saved=wx.getStorageSync(key);
    resetXiaoyiPanel.call(this);
    this.articleChatLoadedKey=key;
    this.articleChatQueue = undefined;
    this.articleDraftBasis = typeof saved?.draftBasis === 'string' ? saved.draftBasis : '';
    this.articleChatMemory=saved?.memory;
    this.articleChatSourceIds=Array.isArray(saved?.sourceMemoryIds) ? saved.sourceMemoryIds.filter((id: unknown) => typeof id === 'string') : [];
    this.articleDraftSourceIds=Array.isArray(saved?.draftSourceMemoryIds) ? saved.draftSourceMemoryIds.filter((id: unknown) => typeof id === 'string') : [];
    this.setData({xiaoyiMessages:saved?.messages || [],xiaoyiAnswer:saved?.answer || '',xiaoyiDraftText:saved?.draft || '',
      xiaoyiWritingInstruction:saved?.instruction || '',articleChatPhotos:saved?.photos || [],
      xiaoyiExternalMaterials:Array.isArray(saved?.externalMaterials) ? saved.externalMaterials.filter((item: XiaoyiExternalMaterial) => item?.kind === 'text') : [],
      xiaoyiReviewText:typeof saved?.reviewText === 'string' ? saved.reviewText : '',
      xiaoyiReviewSource:typeof saved?.reviewSource === 'string' ? saved.reviewSource : '',
      xiaoyiLengthPrompt:false,xiaoyiRecording:false});
    this.xiaoyiConversation=saved?.conversation || [];this.xiaoyiAskedDimensions=saved?.dimensions || [];
    this.ensureArticleConversation();
  },
  articleChatMemory: undefined as { key: string; memory: MemoryContribution; saved: boolean; imageRequestId?: string } | undefined,
  articleChatSourceIds: [] as string[],
  articleDraftSourceIds: [] as string[],
  articleChatMaterial() { return articleChatMaterial(this.xiaoyiConversation, this.data.xiaoyiAnswer); },
  recordArticleChatInput() {
    const text = this.data.xiaoyiAnswer.trim();
    const last = this.xiaoyiConversation.filter(turn => turn.role === 'user').slice(-1)[0];
    if (text && last?.text !== text) {
      this.xiaoyiConversation = [...this.xiaoyiConversation, {role:'user', text}];
      xiaoyiMessagesAppend.call(this, {kind:'answer', text});
    }
    this.saveArticleChat();
  },
  async saveArticleChatMemory() {
    const transcript = this.articleChatMaterial();
    const photoIds = this.data.articleChatPhotos.map(photo => photo.id);
    if (!transcript.length && !photoIds.length) throw new Error('先和小忆说点什么，或添加一张照片。');
    const key = JSON.stringify([this.articleChatKey(), transcript, photoIds]);
    const chatKey = this.articleChatKey();
    let pending = this.articleChatMemory;
    if (!pending || pending.key !== key) {
      const state = await loadRoomStateRemoteFirst({view:'memories'});
      if (this.unloaded || this.articleChatKey() !== chatKey) throw new Error('已切换章节，素材仍保留。');
      const author = accountOwner(state.members);
      if (!author) throw new Error('请先创建自己的记录档案');
      const input = {authorMemberId:author.id, authorName:author.name, relation:author.relation,
        text:transcript[0] || '', title:transcript[0]?.slice(0,20) || '对话中的照片',
        storyTitle:this.data.editTitle.trim() || undefined,
        // 与「拆成新记忆」同口径的精确溯源：之后才能默认放回这本书的这一章。
        sourceArticleId:boundedSourceId(this.data.storyId || this.requestedStoryKey),
        sourceChapterId:boundedSourceId(this.activeChapterId),
        sourceBlockId:boundedSourceId(this.articleChatModuleId),
        memoryType:'note' as const, scope:'personal' as const, visibility:'private' as const,
        sharedWithMemberIds:[], photoIds};
      const memory = transcript.length ? createContributionFromSegments(input, transcript, 'note') : createContribution(input);
      pending = {key, memory, saved:false};
      this.articleChatMemory = pending;
      this.saveArticleChat();
    }
    if (!pending.saved) {
      if (photoIds.length) await ensurePhotoUploads(photoIds);
      await appendContributionRemoteFirst(pending.memory, {view:'memories'});
      pending.saved = true;
      if (!this.unloaded && this.articleChatKey() === chatKey) this.saveArticleChat();
    }
    return pending.memory;
  },
  async rememberXiaoyiAnswer() {
    if (this.data.xiaoyiLoading) return;
    const key = this.articleChatKey();
    this.setData({xiaoyiLoading:true, xiaoyiStatus:'正在存为记忆…'});
    try {
      this.recordArticleChatInput();
      const memory = await this.saveArticleChatMemory();
      this.xiaoyiSavedMemoryId = memory.id;
      this.xiaoyiSavedStoryId = this.data.storyId || this.requestedStoryKey;
      this.xiaoyiSavedChapterId = this.activeChapterId;
      const chapterName = (this.chapters || []).find(chapter => chapter.id === this.activeChapterId)?.title || '';
      this.xiaoyiSavedLabel = `《${this.data.editTitle.trim() || '这本书'}》· ${chapterName || '这一章'}`;
      if (!this.unloaded && key === this.articleChatKey()) this.setData({xiaoyiStatus:`已存为记忆。点小忆菜单里的「放回${this.xiaoyiSavedLabel}」就能写回原文；也能到记忆里再看。`});
    } catch(error) {
      if (!this.unloaded && key === this.articleChatKey()) this.setData({xiaoyiStatus:error instanceof Error ? error.message : '没有保存成功，素材仍保留。'});
    } finally { if (!this.unloaded && key === this.articleChatKey()) { this.setData({xiaoyiLoading:false}); this.saveArticleChat(); } }
  },
  /** 存为记忆后的同一入口第二态：带书、章、记忆 id 打开归纳面板，默认落回原章、章末追加、原文保留。 */
  placeXiaoyiMemoryBack() {
    const id = this.xiaoyiSavedMemoryId;
    if (!id) return;
    const query = ['memoryIds=' + encodeURIComponent(id)];
    if (this.xiaoyiSavedStoryId) query.push('storyId=' + encodeURIComponent(this.xiaoyiSavedStoryId));
    if (this.xiaoyiSavedChapterId) query.push('chapterId=' + encodeURIComponent(this.xiaoyiSavedChapterId));
    this.xiaoyiSavedMemoryId = '';
    wx.navigateTo({ url: '/pages/book/book?' + query.join('&'),
      fail: () => wx.showToast({ title: '打开书籍失败，请重试', icon: 'none' }) });
  },
  async addXiaoyiPhoto() {
    if(this.data.xiaoyiLoading)return;
    const remain = MAX_EXTERNAL_MATERIALS - this.data.articleChatPhotos.length;
    if (remain <= 0) { this.setData({ xiaoyiStatus: `最多添加 ${MAX_EXTERNAL_MATERIALS} 张图片，先整理或移除几张。` }); return; }
    const key=this.articleChatLoadedKey;
    this.setData({ pickingPhoto: true });
    try {
      const result=await new Promise<WechatMiniprogram.ChooseMediaSuccessCallbackResult>((resolve,reject)=>wx.chooseMedia({count:Math.min(3, remain),mediaType:['image'],sizeType:['compressed'],success:resolve,fail:reject}));
      if(!result.tempFiles.length || this.unloaded || key!==this.articleChatLoadedKey)return;
      const saved: Array<{id:string;path:string}> = [];
      for (const file of result.tempFiles) {
        if (this.unloaded || key !== this.articleChatLoadedKey) return;
        saved.push(await saveLocalPhoto(file.tempFilePath));
      }
      if (this.unloaded || key !== this.articleChatLoadedKey) return;
      this.setData({articleChatPhotos:[...this.data.articleChatPhotos,...saved].slice(-MAX_EXTERNAL_MATERIALS),
        xiaoyiLengthPrompt:false,xiaoyiStatus:'已添加图片，点「读图并帮我写」或 ↑ 即可读取图片内容。'});
      this.saveArticleChat();
    } catch(error) {
      const msg = String((error as { errMsg?: string; message?: string })?.errMsg || (error as Error)?.message || '');
      if (/cancel/i.test(msg)) return;
      if (!this.unloaded && key === this.articleChatLoadedKey) this.setData({xiaoyiStatus:error instanceof Error?error.message:'这次没有添加图片'});
    } finally {
      if (!this.unloaded) this.setData({ pickingPhoto: false });
    }
  },
  removeXiaoyiPhoto(event: { currentTarget?: { dataset?: { id?: string } } }) {
    const id = event?.currentTarget?.dataset?.id;
    if (!id || this.data.xiaoyiLoading) return;
    this.setData({ articleChatPhotos: this.data.articleChatPhotos.filter(photo => photo.id !== id) });
    this.saveArticleChat();
  },
  removeXiaoyiExternalMaterial(event: { currentTarget?: { dataset?: { id?: string } } }) {
    const id = event?.currentTarget?.dataset?.id;
    if (!id || this.data.xiaoyiLoading) return;
    this.setData({ xiaoyiExternalMaterials: this.data.xiaoyiExternalMaterials.filter(item => item.id !== id) });
    this.saveArticleChat();
  },
  async pasteXiaoyiMaterial() {
    if (this.data.xiaoyiLoading) return;
    const key = this.articleChatLoadedKey;
    try {
      const raw = await readOrPromptExternalText();
      if (raw === null || this.unloaded || key !== this.articleChatLoadedKey) return;
      if (!raw) {
        this.setData({ xiaoyiStatus: '还没有输入或粘贴文字。' });
        return;
      }
      const item = makeExternalTextMaterial(raw);
      this.setData({
        xiaoyiExternalMaterials: [...this.data.xiaoyiExternalMaterials, item].slice(-MAX_EXTERNAL_MATERIALS),
        xiaoyiLengthPrompt: false,
        xiaoyiStatus: '已添加外部文字，点「结合全文整理成一句」即可提炼。',
      });
      this.saveArticleChat();
    } catch (error) {
      if (!this.unloaded && key === this.articleChatLoadedKey) {
        this.setData({ xiaoyiStatus: error instanceof Error ? error.message : '暂时无法添加这段文字，也可以直接粘贴到输入框。' });
      }
    }
  },
  async persistXiaoyiAudioFile(file: ImportFileLike): Promise<ImportFileLike> {
    try {
      const fs = wx.getFileSystemManager?.();
      if (fs && typeof fs.saveFile === 'function') {
        const saved = await new Promise<{ savedFilePath: string }>((resolve, reject) =>
          fs.saveFile({ tempFilePath: file.path, success: resolve, fail: reject }));
        if (saved?.savedFilePath) return { ...file, path: saved.savedFilePath };
      }
    } catch { /* fall back to original path when saving is unavailable */ }
    return file;
  },
  async toggleXiaoyiAudio() {
    if (this.data.xiaoyiRecording) { stopCaptureAudio(); return; }
    if (this.data.xiaoyiLoading) return;
    const key = this.articleChatLoadedKey;
    const startedAt = Date.now();
    this.setData({ xiaoyiRecording: true, xiaoyiLengthPrompt: false, xiaoyiStatus: '正在录音，说完点「停止录音」…' });
    try {
      const recorded = await recordCaptureAudio();
      if (this.unloaded || key !== this.articleChatLoadedKey) return;
      const stored = await this.persistXiaoyiAudioFile(recorded);
      if (this.unloaded || key !== this.articleChatLoadedKey) return;
      const item = makeExternalAudioMaterial(stored, (Date.now() - startedAt) / 1000);
      this.setData({
        xiaoyiExternalMaterials: [...this.data.xiaoyiExternalMaterials, item].slice(-MAX_EXTERNAL_MATERIALS),
        xiaoyiStatus: '已录好语音，点「结合全文整理成一句」转写整理。',
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : '录音没有完成';
      if (!this.unloaded && key === this.articleChatLoadedKey && !/已取消/.test(msg)) {
        this.setData({ xiaoyiStatus: msg });
      }
    } finally {
      if (!this.unloaded) this.setData({ xiaoyiRecording: false });
    }
  },
  async pickXiaoyiMessageFile() {
    if (this.data.xiaoyiLoading) return;
    const key = this.articleChatLoadedKey;
    try {
      const response = await new Promise<WechatMiniprogram.ChooseMessageFileSuccessCallbackResult>((resolve, reject) =>
        wx.chooseMessageFile({ count: 3, type: 'all', success: resolve, fail: reject }));
      if (this.unloaded || key !== this.articleChatLoadedKey) return;
      const files = (response.tempFiles || []).map(file => ({
        name: file.name, path: file.path, size: file.size, type: file.type,
      }));
      if (!files.length) return;
      const classified = classifyImportFiles(files);
      const nextMaterials = [...this.data.xiaoyiExternalMaterials];
      const nextPhotos = [...this.data.articleChatPhotos];
      if (classified.text) {
        const imported = await readImportTextFile(classified.text);
        if (this.unloaded || key !== this.articleChatLoadedKey) return;
        nextMaterials.push(makeExternalTextMaterial(imported.segments.join('\n'), imported.title));
      }
      for (const image of classified.images) {
        if (this.unloaded || key !== this.articleChatLoadedKey) return;
        nextPhotos.push(await saveLocalPhoto(image.path));
      }
      for (const audio of classified.audio) {
        if (this.unloaded || key !== this.articleChatLoadedKey) return;
        const stored = await this.persistXiaoyiAudioFile(audio);
        nextMaterials.push(makeExternalAudioMaterial(stored));
      }
      if (this.unloaded || key !== this.articleChatLoadedKey) return;
      const unsupportedNote = classified.unsupportedNames.length
        ? `暂支持文字(TXT/MD)、图片和音频(MP3/M4A/WAV/OGG)；其他文档可复制文字后点「粘贴文字」。`
        : '';
      this.setData({
        xiaoyiExternalMaterials: nextMaterials.slice(-MAX_EXTERNAL_MATERIALS),
        articleChatPhotos: nextPhotos.slice(-MAX_EXTERNAL_MATERIALS),
        xiaoyiLengthPrompt: false,
        xiaoyiStatus: unsupportedNote || '已添加外部文件，点「结合全文整理成一句」即可提炼。',
      });
      this.saveArticleChat();
    } catch (error) {
      const msg = String((error as { errMsg?: string; message?: string })?.errMsg || (error as Error)?.message || '');
      if (/cancel/i.test(msg)) return;
      if (!this.unloaded && key === this.articleChatLoadedKey) {
        this.setData({ xiaoyiStatus: error instanceof Error ? error.message : '这次没有添加文件' });
      }
    }
  },
  async organizeXiaoyiMaterials() {
    if (this.data.xiaoyiLoading || this.data.xiaoyiRecording) return;
    const external = this.data.xiaoyiExternalMaterials;
    const photos = this.data.articleChatPhotos;
    const note = this.data.xiaoyiAnswer.trim();
    if (!external.length && !photos.length && !note) {
      this.setData({ xiaoyiStatus: '先粘贴文字、录语音、选图片或文件，再让小忆整理。' });
      return;
    }
    const key = this.articleChatKey();
    const basis = this.articleConversationBasis();
    const active = () => !this.unloaded && key === this.articleChatKey();
    this.setData({ xiaoyiLoading: true, xiaoyiLengthPrompt: false, xiaoyiStatus: '正在读取外部素材…' });
    try {
      const textItems = external
        .filter(item => item.kind === 'text' && item.text)
        .map(item => ({ label: item.label, text: item.text! }));
      const audioItems = external.filter(item => item.kind === 'audio' && item.audioFile);

      // Voice and image inputs ALWAYS stop at an editable review step so the user
      // verifies extracted transcript / OCR text before AI summarizes or rewrites.
      if (audioItems.length || photos.length) {
        let sourceLabel = '外部素材';
        let extractedText = '';
        this.setData({
          xiaoyiStatus: photos.length && audioItems.length
            ? '正在读取图片文字与转写语音…'
            : photos.length ? '正在读取图片里的文字…' : '正在上传并转写语音…',
        });
        const chosenPhotos = photos.slice(-3);
        try {
          const captureDraft = await stageCaptureFiles(audioItems.map(item => item.audioFile!));
          if (chosenPhotos.length) {
            const room = Math.max(0, 6 - captureDraft.photoIds.length);
            for (const photo of chosenPhotos.slice(0, room)) {
              if (!captureDraft.photoIds.includes(photo.id)) {
                captureDraft.photoIds.push(photo.id);
                captureDraft.photoPaths.push(photo.path);
              }
            }
          }
          let receipt: MemoryCaptureReceipt | undefined;
          await sendMemoryCapture(captureDraft, '', updated => { receipt = updated; });
          if (!active()) return;
          if (!receipt) throw new Error('素材暂未上传成功，原素材仍保留。');
          const savedReceipt = receipt;
          const readOk = await readCaptureMaterials([savedReceipt], updated => { receipt = updated; }, active);
          if (!active()) return;
          if (!readOk) {
            throw Object.assign(
              new Error('尚未授权读取图片或语音，请在弹窗中点「允许」，或到「我的 → 在线 AI 授权」开启后重试。'),
              { code: 'CONSENT_DECLINED' },
            );
          }
          const extracted = extractReadableEvidence(receipt as MemoryCaptureReceipt);
          if (!extracted.text) {
            throw new Error(audioItems.length
              ? '语音或图片暂未完成读取，原素材仍保留，请确认授权后重试。'
              : '图片文字暂未完成读取，原图片仍保留，请确认授权后重试。');
          }
          sourceLabel = extracted.sourceLabel;
          extractedText = extracted.text;
        } catch (mediaError) {
          const code = String((mediaError as { code?: string })?.code || '');
          // Fall back to vision captioning for any non-consent OCR/capture failure on photos
          // (e.g., CAPTURE_NOT_READY, READ_TEXT_MISSING on scene photos, or uncertain status).
          if (code !== 'CONSENT_DECLINED' && chosenPhotos.length && !audioItems.length) {
            const ids = chosenPhotos.map(photo => photo.id);
            await ensurePhotoUploads(ids);
            const fallback = await storyImageApi.captionPhotos({ photoIds: ids });
            if (!active()) return;
            if (!fallback.aiGenerated || !fallback.caption) {
              throw new Error(fallback.message || '这次没有读出图片内容，图片仍保留。');
            }
            sourceLabel = '图片内容识别';
            extractedText = fallback.caption;
          } else {
            throw mediaError;
          }
        }
        const reviewSections = [
          ...textItems.map(item => item.text.trim()),
          extractedText.trim(),
          note,
        ].filter(Boolean);
        const reviewBody = reviewSections.join('\n\n').slice(0, 4000);
        if (!reviewBody) throw new Error('没有读取到可用文字，原素材仍保留。');
        xiaoyiMessagesAppend.call(this, {
          kind: 'status',
          label: sourceLabel,
          text: '已提取原文，请在下方核对或修改后再点「确认并结合全文整理」。',
        });
        this.setData({
          xiaoyiExternalMaterials: [],
          articleChatPhotos: [],
          xiaoyiAnswer: '',
          xiaoyiReviewText: reviewBody,
          xiaoyiReviewSource: sourceLabel,
          xiaoyiStatus: '请先核对上面的提取原文，改好后点「确认并结合全文整理」。',
        });
        return;
      }

      const transcript = buildExternalMaterialTranscript({ texts: textItems, note });
      if (!transcript.length) throw new Error('没有可整理的外部素材，原素材仍保留。');
      this.setData({ xiaoyiStatus: '正在结合全文整理成一行文字…' });
      const draft = await organizeInlineAnswer({
        answer: '',
        transcript,
        memoryType: 'note',
        writingMode: 'compose',
        articleContext: true,
        articleLength: 'medium',
        basisText: boundedBasisText(this.xiaoyiContextText(), 500),
        writingInstruction: EXTERNAL_MATERIAL_INSTRUCTION,
      });
      if (!active()) return;
      if (!draft) throw new Error('这次没有整理成功，外部素材仍保留，可以重试。');
      this.articleDraftBasis = basis;
      this.xiaoyiConversation = [...this.xiaoyiConversation, { role: 'assistant', text: '外部素材整理（AI生成）：' + draft.body }];
      xiaoyiMessagesAppend.call(this, { kind: 'draft', text: draft.body, label: '外部素材整理 · AI生成' });
      this.setData({
        xiaoyiExternalMaterials: [],
        articleChatPhotos: [],
        xiaoyiAnswer: '',
        xiaoyiDraftText: draft.body,
        xiaoyiStatus: '已结合全文整理好一行文字，可直接修改后点「把这段放进文章」。',
      });
    } catch (error) {
      if (active()) {
        this.setData({ xiaoyiStatus: error instanceof Error ? error.message : '外部素材整理失败，原素材仍保留。' });
      }
    } finally {
      if (active()) { this.setData({ xiaoyiLoading: false }); this.saveArticleChat(); }
    }
  },
  onXiaoyiReviewInput(event: { detail: { value: string } }) {
    this.data.xiaoyiReviewText = event.detail.value;
    this.saveArticleChat();
  },
  async confirmXiaoyiMaterialsOrganize() {
    if (this.data.xiaoyiLoading) return;
    const confirmed = this.data.xiaoyiReviewText.trim();
    if (!confirmed) {
      this.setData({ xiaoyiStatus: '先保留或输入要整理的文字' });
      return;
    }
    const key = this.articleChatKey();
    const basis = this.articleConversationBasis();
    const active = () => !this.unloaded && key === this.articleChatKey();
    this.setData({ xiaoyiLoading: true, xiaoyiStatus: '正在结合全文整理成一行文字…' });
    try {
      const transcript = buildExternalMaterialTranscript({ texts: [{ text: confirmed }] });
      const draft = await organizeInlineAnswer({
        answer: '',
        transcript,
        memoryType: 'note',
        writingMode: 'compose',
        articleContext: true,
        articleLength: 'medium',
        basisText: boundedBasisText(this.xiaoyiContextText(), 500),
        writingInstruction: EXTERNAL_MATERIAL_INSTRUCTION,
      });
      if (!active()) return;
      if (!draft) throw new Error('这次没有整理成功，你核对过的原文仍在上方，可以重试。');
      this.articleDraftBasis = basis;
      this.xiaoyiConversation = [...this.xiaoyiConversation, { role: 'assistant', text: '外部素材整理（AI生成）：' + draft.body }];
      xiaoyiMessagesAppend.call(this, { kind: 'draft', text: draft.body, label: '外部素材整理 · AI生成' });
      this.setData({
        xiaoyiReviewText: '',
        xiaoyiReviewSource: '',
        xiaoyiDraftText: draft.body,
        xiaoyiStatus: '已结合全文整理好一行文字，可直接修改后点「把这段放进文章」。',
      });
    } catch (error) {
      if (active()) {
        this.setData({ xiaoyiStatus: error instanceof Error ? error.message : '这次没有整理成功，你核对过的原文仍在上方，可以重试。' });
      }
    } finally {
      if (active()) { this.setData({ xiaoyiLoading: false }); this.saveArticleChat(); }
    }
  },
  useXiaoyiReviewOriginal() {
    if (this.data.xiaoyiLoading) return;
    const confirmed = this.data.xiaoyiReviewText.trim();
    if (!confirmed) return;
    this.articleDraftBasis = this.articleConversationBasis();
    this.setData({
      xiaoyiDraftText: confirmed.slice(0, 800),
      xiaoyiReviewText: '',
      xiaoyiReviewSource: '',
      xiaoyiStatus: '已保留你核对后的原文，确认后点「把这段放进文章」。',
    });
    this.saveArticleChat();
  },
  discardXiaoyiReview() {
    if (this.data.xiaoyiLoading) return;
    this.setData({ xiaoyiReviewText: '', xiaoyiReviewSource: '', xiaoyiStatus: '' });
    this.saveArticleChat();
  },
  async illustrateXiaoyiText() {
    if (this.data.xiaoyiLoading) return;
    const key = this.articleChatKey();
    this.setData({xiaoyiLoading:true, xiaoyiStatus:'正在保留对话素材并生成配图…'});
    try {
      this.recordArticleChatInput();
      const memory = await this.saveArticleChatMemory();
      if (this.unloaded || key !== this.articleChatKey()) return;
      if (memory.text.length > 500) throw new Error('这段对话已完整存为记忆。当前配图服务最多读取 500 字，暂未开始生成。');
      const source = this.articleChatMemory!;
      source.imageRequestId ||= newImageRequestId();
      this.saveArticleChat();
      await storyImageApi.submitChapterImage({memoryId:memory.id, chapterId:'memory', purpose:'illustration', requestId:source.imageRequestId});
      if (this.unloaded || key !== this.articleChatKey()) return;
      this.setData({xiaoyiStatus:'配图已开始，原始对话已保留为私有记忆。'});
      await new Promise<void>((resolve,reject) => wx.navigateTo({url:'/pages/story-images/story-images?memoryId='+encodeURIComponent(memory.id),success:()=>resolve(),fail:reject}));
    } catch(error) {
      if (!this.unloaded && key === this.articleChatKey()) this.setData({xiaoyiStatus:error instanceof Error ? error.message : '配图暂未完成，对话素材仍保留。'});
    } finally { if (!this.unloaded && key === this.articleChatKey()) { this.setData({xiaoyiLoading:false}); this.saveArticleChat(); } }
  },
  articleChatQueue: undefined as ArticleConversation | undefined,
  articleDraftBasis: '',
  articleConversationBasis() {
    const chapter = this.articlePending || this.data.article;
    return JSON.stringify([this.articleChatKey(),this.articleChatModuleId,this.data.protectedCopy,chapter]);
  },
  ensureArticleConversation() {
    const key = this.articleChatKey();
    if (this.articleChatQueue?.key === key + ':turns') return this.articleChatQueue;
    const queue = ArticleConversation.open(key + ':turns', () => {
      if (this.unloaded || this.articleChatKey() !== key || this.articleChatQueue !== queue) return;
      this.setData({xiaoyiLoading:queue.running, xiaoyiStatus:queue.paused
        ? '有尚未完成的对话，点小忆菜单核对后继续。' : queue.running ? '收到，正在结合当前文字回应你…' : ''});
    });
    this.articleChatQueue = queue;
    return queue;
  },
  async sendArticleConversation(resume = false) {
    const key = this.articleChatKey(), queue = this.ensureArticleConversation();
    const current = () => !this.unloaded && key === this.articleChatKey() && this.articleChatQueue === queue;
    try {
      await queue.drain(() => this.xiaoyiConversation, (turn: ArticleTurn) => {
        if (!current()) return false;
        const replyId = turn.id + '-reply';
        if (!this.data.xiaoyiMessages.some(item => item.id === replyId)) {
          this.xiaoyiConversation = [...this.xiaoyiConversation,{role:'user',text:turn.text},{role:'assistant',text:turn.reply!}];
          const messages = [...this.data.xiaoyiMessages];
          let index = messages.findIndex(item => item.id === turn.id);
          if (index < 0) {messages.push({id:turn.id,kind:'answer',text:turn.text});index=messages.length-1;}
          const suggestion = turn.articleWriting && !this.data.protectedCopy
            ? articleWritingResult(turn.source, turn.articleWriting, turn.text, turn.decision) : undefined;
          const draftLabel = turn.decision?.kind === 'draft' && typeof turn.decision.label === 'string'
            ? turn.decision.label.trim().slice(0,40) : '';
          messages.splice(index+1,0,{id:replyId,kind:draftLabel ? 'draft' : 'question',text:turn.reply!,
            label:draftLabel || '小忆 · AI生成', ...(draftLabel ? {articleDraftLabel:draftLabel} : {}), ...suggestion});
          this.setData({xiaoyiMessages:messages});
        }
        // 这一轮在线 AI 真的接上话之后，才把用户说出的新感受放回选中的那一页。
        // 没接上就不写正文，也不说「接住了」。
        if (this.xiaoyiDailyQuestion && !this.data.protectedCopy && this.xiaoyiDailyPendingFeeling) {
          const feeling = this.xiaoyiDailyPendingFeeling;
          this.xiaoyiDailyPendingFeeling = '';
          void this.prepareDailyDraft(feeling);
        }
        return this.saveArticleChat() === true;
      }, current, resume, turn => {
        if (!turn.articleWriting) return;
        const lastEdit = [...this.data.xiaoyiMessages].reverse().find(message => message.sentenceEdit)?.sentenceEdit;
        return recentArticleEdit(turn.source, turn.articleWriting, lastEdit);
      });
    } catch(error) {
      logServiceFailure('chatInterview', 'ai', error);
      if (!current()) return;
      // 在线服务没接上：如实说没接上，不伪造 AI 回复、不说「接住了」。
      // 原话仍留在对话里；真说了新感受才按原话整理放回，这是真做事不是空话。
      if (this.xiaoyiDailyQuestion && !this.data.protectedCopy) {
        const failed = queue.skip();
        if (!queue.items.length) queue.paused = false;
        const feeling = this.xiaoyiDailyPendingFeeling || failed?.text || '';
        this.xiaoyiDailyPendingFeeling = '';
        if (failed && !this.data.xiaoyiMessages.some(item => item.kind === 'answer' && item.text === failed.text)) {
          this.xiaoyiConversation = [...this.xiaoyiConversation,{role:'user',text:failed.text}];
          this.setData({xiaoyiMessages:[...this.data.xiaoyiMessages,{id:failed.id,kind:'answer',text:failed.text}]});
        }
        const landed = dailyAnswerKind(feeling) === 'feeling';
        if (landed) await this.prepareDailyDraft(feeling);
        // 失败原因直接写进对话气泡，不只放在容易被忽略的状态栏里。
        const reason = articleConversationErrorMessage(error);
        xiaoyiMessagesAppend.call(this, {kind:'question', label:'小忆',
          text: landed ? `${reason}你这句话已经按原话整理放回选中的那一页了。` : `${reason}再发一次就行。`});
        this.setData({xiaoyiStatus: ''});
        this.saveArticleChat();
        return;
      }
      this.setData({xiaoyiStatus:articleConversationErrorMessage(error)});
    }
  },
  async resolveArticleConversation() {
    const key=this.articleChatKey(), queue=this.ensureArticleConversation();
    const choice=await new Promise<number>(resolve => wx.showActionSheet({itemList:['核对结果并继续','跳过这轮，保留原话'],
      success:result=>resolve(result.tapIndex),fail:()=>resolve(-1)}));
    if (this.unloaded || key!==this.articleChatKey() || queue.running) return;
    if(choice===0) return this.sendArticleConversation(true);
    if(choice===1) {
      const turn=queue.skip();
      if(turn) {this.xiaoyiConversation=[...this.xiaoyiConversation,{role:'user',text:turn.text}];this.saveArticleChat();}
      this.setData({xiaoyiStatus:queue.items.length?'原话已保留，其余消息等待你在小忆菜单继续发送。':'已跳过这轮，原话保留在对话中。'});
    }
  },
  async openXiaoyiActions() {
    if (this.data.xiaoyiLoading) return;
    const key = this.articleChatKey();
    const queue = this.ensureArticleConversation();
    if (queue.items.length) return this.resolveArticleConversation();
    const actions: Array<[string, () => unknown]> = [
      ['整理成文', () => this.requestOrganizeXiaoyi()],
      ['添加照片', () => this.addXiaoyiPhoto()],
      ...(this.data.articleChatPhotos.length ? [['看图整理文字', () => this.organizeXiaoyiMaterials()] as [string, () => unknown]] : []),
      ['生成配图', () => this.illustrateXiaoyiText()],
      // 同一个入口的第二态：存成功后不再多一个按钮，直接给出算准的放回位置。
      ...(this.xiaoyiSavedMemoryId
        ? [[`放回${this.xiaoyiSavedLabel}`, () => this.placeXiaoyiMemoryBack()] as [string, () => unknown]]
        : [['存为记忆', () => this.rememberXiaoyiAnswer()] as [string, () => unknown]]),
    ];
    const index = await new Promise<number>(resolve => wx.showActionSheet({
      itemList: actions.map(item => item[0]), success: result => resolve(result.tapIndex), fail: () => resolve(-1),
    }));
    if (!this.unloaded && key === this.articleChatKey() && actions[index]) await actions[index][1]();
  },
  openXiaoyi() {
    if (!this.data.article && this.data.writingMode !== "creative") return;
    if ((this.data.protectedCopy && !this.data.article) || this.data.view !== "chapter" || this.data.panel || this.data.saving || this.data.generating) return;
    // 多选态点小忆：先把选中的几块合成一块，聊天就落在合成后的那块上，与单选同一套功能。
    if (this.data.multiSelect && !this.prepareSelectedBlocks()) return;
    if (this.data.article) this.restoreArticleChat();
    this.setData({ xiaoyiOpen: true, xiaoyiLengthPrompt: false, sentenceReview:null, birdHintActive:false, xiaoyiAnswer: this.data.xiaoyiAnswer, xiaoyiDraftText: this.data.xiaoyiDraftText, xiaoyiWritingInstruction: this.data.xiaoyiWritingInstruction, moreOpen: false, xiaoyiStatus: this.articleChatQueue?.paused ? "有尚未完成的对话，点小忆菜单核对后继续。" : "", xiaoyiContextPreview: "正在读取当前正文…" });
    this.updateViewport();
    this.xiaoyiCapturePending = this.captureXiaoyiContext();
    return this.xiaoyiCapturePending;
  },
  closeXiaoyi() {
    if (this.data.xiaoyiRecording) cancelCaptureAudio();
    if (this.data.article) { this.saveArticleChat(); this.setData({xiaoyiOpen:false,xiaoyiLengthPrompt:false,xiaoyiRecording:false}); this.updateViewport(); return; }
    this.xiaoyiCaptureId++;
    this.xiaoyiContextCapturedText = "";
    this.xiaoyiLineContext = "";
    this.xiaoyiLinePosition = null;
    resetXiaoyiPanel.call(this);
  },
  async captureXiaoyiContext() {
    const captureId = ++this.xiaoyiCaptureId;
    const key = this.xiaoyiContextKey();
    this.xiaoyiCapturedKey = key;
    const sequence = this.editSequence;
    this.xiaoyiCapturedSequence = sequence;
    const ctx = this.editorContext;
    this.xiaoyiContextCapturedText = "";
    this.xiaoyiLineContext = "";
    this.xiaoyiLinePosition = null;
    const current = () => captureId === this.xiaoyiCaptureId && key === this.xiaoyiContextKey()
      && sequence === this.editSequence && ctx === this.editorContext
      && !this.unloaded && this.data.xiaoyiOpen && this.data.view === "chapter";
    let plain = this.data.article ? this.xiaoyiContextText() : this.bodyBuffer || plainText(this.contentBuffer);
    let selected = "";
    let index: number | null = null;
    if (!this.data.article && ctx && this.data.editorReady) {
      // Snapshot native text/selection together. Never collect into a different chapter's buffers.
      const [contents, selection, range] = await Promise.all([
        new Promise<WechatMiniprogram.GetContentsSuccessCallbackResult | null>(resolve =>
          typeof ctx.getContents === "function" ? ctx.getContents({ success: resolve, fail: () => resolve(null) }) : resolve(null)).catch(() => null),
        new Promise<string>(resolve => ctx.getSelectionText({
          success: result => resolve(String(result.text ?? "")), fail: () => resolve(""),
        })).catch(() => ""),
        LINE_CONTEXT_CHAT_ENABLED && typeof ctx.getSelection === "function"
          ? new Promise<number | null>(resolve => ctx.getSelection({
              success: result => resolve(result.range?.index ?? null), fail: () => resolve(null),
            })).catch(() => null) : Promise.resolve(null),
      ]);
      if (!current()) return;
      selected = selection.trim();
      if (contents) {
        // Use native text rather than concatenated text blocks: image offsets and newline offsets differ.
        if (typeof contents.text === "string") plain = contents.text;
        const ops = (contents.delta as { ops?: Array<{ insert?: unknown }> })?.ops;
        const hasEmbed = !Array.isArray(ops) || ops.some(op => typeof op.insert !== "string");
        if (LINE_CONTEXT_CHAT_ENABLED) {
          if (typeof contents.text === "string" && !hasEmbed && range !== null && (!selected || plain.slice(range, range + selection.length) === selection)) {
            index = lineIndexFromRange(plain, range);
          } else if (selected) index = lineIndexFromSelection(plain, selected);
        }
      }
    }
    if (!current()) return;
    if (selected.length > 1000) {
      wx.showToast({ title: "选中的内容有点长，请少选一些", icon: "none" });
      this.setData({ xiaoyiContextPreview: "请少选一些，再点小忆。" });
      return;
    }
    const text = selected || plain.trim();
    this.xiaoyiContextCapturedText = text;
    if (LINE_CONTEXT_CHAT_ENABLED) {
      this.xiaoyiLineContext = lineContextText(plain, index, this.chapters.map(chapter => chapter.title));
      const lines = splitLines(plain);
      const saved = this.chapters.find(chapter => chapter.id === this.activeChapterId)?.content.filter(item => item.text?.trim()) ?? [];
      // Consume existing ids only when canonical one-line blocks exactly match the native snapshot.
      // Unsaved/legacy positions are explicitly ephemeral; 04 owns persistence and reconciliation.
      const matches = saved.length === lines.length && saved.every((item, i) => item.blockId && item.text === lines[i]);
      this.xiaoyiLinePosition = linePosition(this.activeChapterId, lines.map((text, i) => ({ id: matches ? saved[i].blockId! : `snapshot-line-${i}`, text })), index);
    }
    const chapter = this.articlePending || this.data.article;
    const module = chapter?.layout?.pages.flatMap(page => page.modules).find(item => item.id === this.articleChatModuleId);
    if (this.data.article && this.articleChatModuleId && !module) {
      this.setData({ xiaoyiSelectionLabel: "没定位到，会按整章聊" });
    }
    // 打开「AI 帮我写」不复述选中原文：一句话贴着这段文字接住情绪并往下问。
    // 出题只读当前文字、纯本地，不联网、不花在线额度，也不会问一段无关的经历。
    const opening = text && !this.data.protectedCopy && module?.kind !== 'image'
      ? dailyCompanionOpening(text) : undefined;
    this.xiaoyiDailyQuestion = opening?.question || '';
    if (opening) {
      // 开场就是一条对话气泡、一句话，跟「每日一问」的一问一答同一个格式：
      // 题面带着这段文字的原话，不挂「每日一问」标题，不分成共情+题目两句。
      const existing = this.data.xiaoyiMessages;
      // 开场气泡每次按当前文字重出：旧版本留在本机的开场（共情套话、带标题的那句）与原文无关，同 id 还会挡住新开场。
      const isOpening = (message: XiaoyiMessage) => message.id.startsWith('daily-opening-');
      const merged: XiaoyiMessage[] = existing.filter(message => !isOpening(message));
      const fresh = dailyOpeningMessages(opening).map(item => ({ id: item.id, kind: 'question' as const, text: item.text, label: item.label }));
      merged.unshift(...fresh);
      const previous = existing.filter(isOpening);
      const changed = previous.length !== fresh.length || previous.some((message, i) => message.id !== fresh[i].id || message.text !== fresh[i].text || message.label !== fresh[i].label);
      if (changed) {
        this.setData({ xiaoyiMessages: merged, xiaoyiWelcome: '' });
        this.saveArticleChat();
      } else this.setData({ xiaoyiWelcome: '' });
    } else {
      const welcome = this.data.protectedCopy
        ? '原文会保留。你可以说说自己的想法，我可以帮你理清思路、把补充的话写顺。'
        : module?.kind === 'image'
          ? '这里带入的是图片附近的文字，还没有读取画面。你可以说说照片里的事，我可以帮你整理成一段。'
          : '想到一点就说一点，不用先想好怎么写。我可以陪你理清思路，或者先试写一小段，再一起改。';
      this.setData({xiaoyiWelcome:welcome});
    }
    this.setData({ xiaoyiContextPreview: this.data.article && this.data.protectedCopy ? "只整理你接下来提供的想法和图片，保留原文。" : text ? (text.length > 120 ? text.slice(0, 120) + "…" : text) : "这一章还没有正文，小忆会先从你接下来要说的话问起。" });
  },
  /** 就地小忆共享机制要读的场景参数：故事名与是否走客观记录模式。 */
  xiaoyiConfig(): XiaoyiConfig {
    return {
      memoryType: "memoir",
      storyTitle: [this.data.editTitle, this.data.editChapterTitle].filter(Boolean).join(" · "),
      // Article chat already sends its explicit live sourceText. The legacy saved-book
      // context reader rejects modern blockIds and must not reload this manuscript.
      storyId: this.data.writingMode === "objective" || this.data.article ? undefined : this.data.storyId,
      mode: "personal",
    };
  },
  /** 就地小忆共享机制要读的当前文本：选区优先，否则当前章节正文。 */
  xiaoyiContextText() {
    if (this.data.article && this.data.protectedCopy) return "";
    if (this.data.article && this.articleChatModuleId) {
      const chapter = this.articlePending || this.data.article;
      const modules = chapter.layout.pages.flatMap(page => page.modules);
      const index = modules.findIndex(module => module.id === this.articleChatModuleId);
      const module = modules[index];
      // 块已失效时如实按整章聊，不假装定位、也不把上下文变成空白。
      if (!module) return chapter.content.map(block => block.text || "").join("\n");
      // Resolve live text on each action, including edits made after the initial tap.
      if (module.kind === 'text') return 'blockId' in module.bind
        ? chapter.content.find(block => block.blockId === ('blockId' in module.bind ? module.bind.blockId : ''))?.text || '' : chapter.title;
      // Nearby text gives an image a conversation anchor; it is not a vision description.
      const nearby = [...modules.slice(0, index).reverse(), ...modules.slice(index + 1)]
        .find(item => item.kind === 'text' && 'blockId' in item.bind);
      return nearby?.kind === 'text' && 'blockId' in nearby.bind
        ? chapter.content.find(block => block.blockId === ('blockId' in nearby.bind ? nearby.bind.blockId : ''))?.text || '' : '';
    }
    if(this.data.article) return (this.articlePending || this.data.article).content.map(block=>block.text || "").join("\n");
    if (this.xiaoyiCapturedKey !== this.xiaoyiContextKey() || this.xiaoyiCapturedSequence !== this.editSequence) {
      this.xiaoyiLineContext = "";
      this.xiaoyiLinePosition = null;
      return this.bodyBuffer || plainText(this.contentBuffer);
    }
    const base = this.xiaoyiContextCapturedText || this.bodyBuffer || plainText(this.contentBuffer);
    return LINE_CONTEXT_CHAT_ENABLED && this.xiaoyiLineContext ? this.xiaoyiLineContext : base;
  },
  /** 定位到块：对话缓存、上下文快照、异步 stale 校验全部跟着块走，换段不再串上一段。 */
  xiaoyiContextKey() {
    return [this.data.storyId, this.data.memberId, this.activeChapterId,
      this.data.article ? this.articleChatModuleId : ""].join(":");
  },
  xiaoyiMessagesAppend,
  articleWritingContext() {
    const chapter = this.articlePending || this.data.article;
    if (!chapter?.layout || this.data.protectedCopy) return;
    const selected = chapter.layout.pages.flatMap(page => page.modules).find(module => module.id === this.articleChatModuleId);
    const blockId = selected?.kind === 'text' && 'blockId' in selected.bind ? selected.bind.blockId : '';
    return articleWritingSnapshot(chapter, this.articleBase?.revisionId || this.revisionId,
      this.articleBase?.version ?? this.story?.version ?? 0, blockId);
  },
  async chooseArticleWritingPassage(event: {currentTarget:{dataset:{id:string;choice:number}}}) {
    const {id, choice} = event.currentTarget.dataset;
    const index = Number(choice);
    const group = this.data.xiaoyiMessages.find(message => message.id === id)?.writingChoices;
    const item = group?.items[index];
    if (!group || !item || group.chosen !== undefined || this.data.protectedCopy ||
        this.articleChatLoadedKey !== this.articleChatKey() || this.data.view !== 'chapter') return;
    try {
      const snapshot = this.articleWritingContext();
      const target = snapshot?.context.paragraphs.findIndex(p => p.editable && p.blockId === item.blockId &&
        p.start - p.blockStart === item.offset && snapshot.source.slice(p.start, p.end) === item.paragraph) ?? -1;
      if (!snapshot || group.chapterId !== snapshot.context.chapterId ||
          group.revisionId !== snapshot.context.revisionId || target < 0) {
        this.setData({xiaoyiStatus:this.data.sentenceLabels.choiceStale});
        return;
      }
      const queue = this.ensureArticleConversation();
      if (this.data.xiaoyiLoading && !queue.running) return;
      const turn = queue.enqueue(group.request, snapshot.source, this.articleChatKey(), this.xiaoyiConfig(),
        {...snapshot.context, chosen:target});
      if (!turn) return;
      const messages = this.data.xiaoyiMessages.map(message => message.id === id
        ? {...message, writingChoices:{...group, chosen:index}} : message);
      this.setData({xiaoyiMessages:[...messages,{id:turn.id,kind:'answer',text:item.excerpt}]});
      this.saveArticleChat();
      await this.sendArticleConversation();
    } catch (error) { this.setData({xiaoyiStatus:articleConversationErrorMessage(error)}); }
  },
  proposeArticleSentence(text: string): boolean {
    const chapter = this.articlePending || this.data.article;
    if (!chapter) return false;
    const selected = chapter.layout?.pages.flatMap(page => page.modules).find(module => module.id === this.articleChatModuleId);
    const blockId = selected?.kind === 'text' && 'blockId' in selected.bind ? selected.bind.blockId : '';
    const edit = proposeSentenceEdit(text, chapter, this.articleBase?.revisionId || this.revisionId, blockId);
    if (!edit || (edit === 'unresolved' && !this.data.protectedCopy)) return false;

    const labels = this.data.sentenceLabels;
    const reply = this.data.protectedCopy ? labels.protected : labels.pending;
    const id = `sentence-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`;
    this.setData({ xiaoyiAnswer: '', xiaoyiStatus: '', xiaoyiMessages: [...this.data.xiaoyiMessages,
      { id, kind: 'answer', text: text.trim() },
      { id: id + '-reply', kind: 'question', text: reply,
        ...(!this.data.protectedCopy && edit !== 'unresolved' ? { sentenceEdit: edit } : {}) },
    ] });
    this.saveArticleChat();
    return true;
  },
  setSentenceEditStatus(id: string, status: SentenceEdit['status']) {
    this.setData({ xiaoyiMessages: this.data.xiaoyiMessages.map(message => message.id === id && message.sentenceEdit
      ? { ...message, text: this.data.sentenceLabels[status], sentenceEdit: { ...message.sentenceEdit, status } }
      : message) });
    this.saveArticleChat();
  },
  currentSentenceReview(id: string) {
    const edit = this.data.xiaoyiMessages.find(message => message.id === id)?.sentenceEdit;
    const chapter = this.articlePending || this.data.article;
    if (!chapter || !edit || edit.status !== 'pending' || this.data.protectedCopy || this.data.view !== 'chapter' ||
        this.articleChatLoadedKey !== this.articleChatKey()) return;
    const review = sentenceReview(chapter, this.articleBase?.revisionId || this.revisionId, id, edit);
    if (!review) this.setSentenceEditStatus(id, 'stale');
    return review;
  },
  openSentenceReview(event: { currentTarget: { dataset: { id: string } } }) {
    const review = this.currentSentenceReview(event.currentTarget.dataset.id);
    if (!review) return;
    this.selectComponent('#article-editor')?.clear();
    wx.hideKeyboard();
    this.setData({ xiaoyiOpen: false, sentenceReview: review });
    this.updateViewport();
  },
  /** 放进文章的新内容：滚到它所在的位置，让用户直接在文章里看见放进去了什么。 */
  onArticleBlockPosition(event: { detail: { blockId: string; top: number } }) {
    const { blockId, top } = event.detail;
    if (!Number.isFinite(top) || blockId !== this.xiaoyiDailyLastBlockId) return;
    this.createSelectorQuery().select('.article-scroll').fields({ rect: true, scrollOffset: true }).exec(([viewport]) => {
      if (this.unloaded || !viewport) return;
      this.setArticleScrollTop(viewport.scrollTop + top - viewport.top - 24);
    });
  },
  onSentenceReviewPosition(event: { detail: { id: string; top: number } }) {
    const { id, top } = event.detail;
    if (this.data.sentenceReview?.id !== id || !Number.isFinite(top)) return;
    this.createSelectorQuery().select('.article-scroll').fields({ rect: true, scrollOffset: true }).exec(([viewport]) => {
      if (this.unloaded || this.data.sentenceReview?.id !== id || !viewport) return;
      this.setArticleScrollTop(viewport.scrollTop + top - viewport.top - 24);
    });
  },
  rejectSentenceEdit() {
    const id = this.data.sentenceReview?.id;
    if (!id) return;
    this.setSentenceEditStatus(id, 'rejected');
    return this.openXiaoyi();
  },
  async acceptSentenceEdit() {
    const id = this.data.sentenceReview?.id;
    const chapter = this.articlePending || this.data.article;
    if (!id || !chapter) return;
    const review = this.currentSentenceReview(id);
    if (!review) return this.openXiaoyi();
    let updated;
    try { updated = applySentenceReview(chapter, review); }
    catch {
      return wx.showToast({ title: this.data.sentenceLabels.limit, icon: 'none' });
    }
    const key = this.articleChatKey();
    this.onArticleChange({ detail: { chapter: updated } });
    this.setData({ article: updated });
    await this.openXiaoyi();
    const saved = await this.flushArticle();
    if (this.unloaded || this.articleChatKey() !== key) return;
    if (saved || this.backupArticle()) this.setSentenceEditStatus(id, 'accepted');
    if (!saved) this.setData({ xiaoyiStatus: this.data.articleStatus || this.data.sentenceLabels.saveFailed });
  },
  async finalizeArticleDocument(text: string, request: NonNullable<ReturnType<typeof articleDocumentRequest>>) {
    const key = this.articleChatKey();
    if (this.articleChatLoadedKey !== key || this.data.view !== 'chapter') return;
    const messages = this.data.xiaoyiMessages;
    let write = [...messages].reverse().find(item => item.documentWrite && item.text === text);
    if (write && messages.some(item => item.id === write!.id + '-saved')) {
      this.setData({xiaoyiAnswer:'',xiaoyiStatus:''});
      this.saveArticleChat();
      return this.openArticleDocument({currentTarget:{dataset:{id:write.id+'-saved'}}});
    }
    if (!write) {
      if (this.articleChatQueue?.items.length || this.data.xiaoyiLoading) {
        this.setData({xiaoyiStatus:'还有一条回复没完成。等你看到要保存的版本，再发送这条消息。'});
        return;
      }
      if (!request.title || request.title.length > 40) {
        this.setData({xiaoyiStatus:'新文档叫什么？在保存要求里写上标题，例如《书名》。'});
        return;
      }
      const sections = articleDocumentSections(messages, request);
      if (!Array.isArray(sections)) {
        this.setData({xiaoyiStatus:sections === 'draft' ? '这段对话还没有可保存的稿子。先请小忆写出正文。'
          : sections === 'ambiguous' ? '找到不止一份原话。请贴出要保存的那份，并标上它的标题和「定稿」。'
          : '还没找到已定下来的原话。请贴出原话，并标上它的标题和「定稿」。'});
        return;
      }
      const storyId = newStoryId();
      write = {id:'document-'+storyId,kind:'answer',text,documentWrite:{storyId,title:request.title,sections}};
      this.setData({xiaoyiMessages:[...messages,write]});
      if (this.saveArticleChat() !== true) { this.setData({xiaoyiMessages:messages}); return; }
    }
    const plan = write.documentWrite!;
    const replyId = write.id+'-saved';
    const writes = this.documentWrites ??= new Set();
    if (writes.has(plan.storyId)) return;
    writes.add(plan.storyId);
    this.setData({xiaoyiAnswer:'',xiaoyiStatus:'正在保存定稿…'});
    this.saveArticleChat();
    const current = () => !this.unloaded && key === this.articleChatKey() && this.articleChatLoadedKey === key;
    try {
      const link = await saveWritingDocument(plan);
      const reply: XiaoyiMessage = {id:replyId,kind:'status',text:link.title,writingDocument:link};
      if (current()) {
        const latest = this.data.xiaoyiMessages;
        this.setData({xiaoyiStatus:'',xiaoyiMessages:latest.some(item => item.id === replyId) ? latest : [...latest,reply]});
        this.saveArticleChat();
      } else {
        const saved = wx.getStorageSync(key);
        if (Array.isArray(saved?.messages) && !saved.messages.some((item: XiaoyiMessage) => item.id === replyId)) {
          try { wx.setStorageSync(key,{...saved,messages:[...saved.messages,reply]}); }
          catch { /* The saved document remains in the story shelf. */ }
        }
      }
    } catch (error) {
      if (current()) {
        this.setData({xiaoyiAnswer:this.data.xiaoyiAnswer || text,
          xiaoyiStatus:(error instanceof Error ? error.message : '暂未确认保存结果。') + ' 定稿已保留，可以再次发送保存要求。'});
        this.saveArticleChat();
      }
    } finally { writes.delete(plan.storyId); }
  },
  openArticleDocument(event: {currentTarget:{dataset:{id:string}}}) {
    const document = this.data.xiaoyiMessages.find(item => item.id === event.currentTarget.dataset.id)?.writingDocument;
    if (document && this.articleChatLoadedKey === this.articleChatKey()) {
      wx.navigateTo({url:'/pages/book/book?storyId='+encodeURIComponent(document.storyId)});
    }
  },
  /** 聊天里说出的新感受：整理成文字放回选中文字块所在页；不在对话里伪造「接住了」回复。 */
  async prepareDailyDraft(text: string) {
    const chapter = this.articlePending || this.data.article;
    const spoken = String(text || '').trim();
    if (!chapter || !spoken) return;
    const squash = (value: string) => value.replace(/[\s，。！？、；：,.!?;:“”"'‘’（）()]/g, '');
    const key = squash(organizeFeeling(spoken));
    // 这句话文章里已经有了：不再出稿、不会插第二份，只在对话里说清楚。
    const existing = key.length >= 6 ? chapter.content.findIndex(block => squash(String(block.text || '')).includes(key)) : -1;
    if (existing >= 0) {
      xiaoyiMessagesAppend.call(this, { kind: 'question', label: '小忆',
        text: `这句话文章里已经有了，在第 ${existing + 1} 段，就不再重复放一份了。想往下写的话，再说说它背后的一件小事或一个画面。` });
      this.saveArticleChat();
      return;
    }
    // 还没放进文章的几句新感受合在一起写，不因为又说了一句就丢掉前面那句。
    this.xiaoyiDailyFeelings = [...this.xiaoyiDailyFeelings, spoken].slice(-8);
    const queue = this.ensureArticleConversation();
    const key2 = this.articleChatKey();
    const snapshot = this.articleWritingContext();
    let organized = '';
    if (snapshot) {
      // 让在线 AI 结合选中的这段文字，把这些新感受写成一小段能接在后面的文字，不是照抄原话。
      organized = await requestArticleDraft(
        `请把我刚才说的这些话，结合这段文字，写成可以接在它后面的一小段。沿用原文的口吻，只用我说到的内容，不补造事实，不重复原文已有的句子，两三句话就好，直接给正文：${this.xiaoyiDailyFeelings.join('；')}`,
        snapshot.source, key2, this.xiaoyiConfig(), this.xiaoyiConversation,
        { ...snapshot.context, chosen: snapshot.context.paragraphs.findIndex(p => p.selected) >= 0
          ? snapshot.context.paragraphs.findIndex(p => p.selected) : undefined },
        () => !this.unloaded && key2 === this.articleChatKey() && this.articleChatQueue === queue) || '';
    }
    if (this.unloaded || key2 !== this.articleChatKey()) return;
    if (!organized) organized = this.xiaoyiDailyFeelings.map(organizeFeeling).join('');
    // 先给你看稿子，确认后才放进选中的那一页：稿子放在草稿框里，可以直接改。
    this.articleDraftBasis = this.articleConversationBasis();
    this.setData({ xiaoyiDraftText: organized.slice(0, 800),
      xiaoyiStatus: '写好一段了，看看合不合适，可以直接改，再点「把这段放进文章」。' });
    this.saveArticleChat();
  },
  /** 确认草稿后：新的一段插在选中文字块正后方、同一页内，原文一字不改。 */
  async landDailyDraft(text: string) {
    const chapter = this.articlePending || this.data.article;
    const organized = String(text || '').trim();
    if (!chapter || !organized) return;
    const selected = chapter.layout?.pages.flatMap(page => page.modules)
      .find(module => module.id === this.articleChatModuleId);
    const blockId = selected?.kind === 'text' && 'blockId' in selected.bind ? selected.bind.blockId : '';
    try {
      // 原来的文字一字不改，新感受作为新的一段插在选中块正后方、同一页内。
      // 连着说几句时接着上一次回填的块往后排，不倒插、也不改对话层的定位 key。
      const anchor = chapter.content.some(block => block.blockId === this.xiaoyiDailyLastBlockId)
        ? this.xiaoyiDailyLastBlockId : blockId;
      const updated = insertArticleTextAfter(chapter, anchor, organized);
      const added = updated.content.find(block => block.text === organized
        && !chapter.content.some(previous => previous.blockId === block.blockId));
      if (added) this.xiaoyiDailyLastBlockId = added.blockId;
      this.onArticleChange({ detail: { chapter: updated } });
      this.setData({ article: updated });
      const saved = await this.flushArticle();
      if (saved) {
        this.xiaoyiDailyFeelings = []; this.articleDraftBasis = ''; this.setData({ xiaoyiDraftText: '' });
        // 在上面的文章里直接显示放进去的内容：滚到新那一段并短暂高亮。
        const shown = this.xiaoyiDailyLastBlockId;
        if (shown) setTimeout(() => { if (!this.unloaded) this.selectComponent('#article-editor')?.showBlock?.(shown); }, 120);
      }
      // 只在真的写进正文之后给一句如实反馈，且不与对话气泡重复。
      this.setData({ xiaoyiStatus: saved
        ? blockId ? '已把这句放到选中的那一页。' : '已把这句放到这一章。'
        : '文字已保存在本机草稿，请处理保存提示。' });
    } catch (error) {
      this.setData({ xiaoyiStatus: error instanceof Error ? error.message : '暂时没放进去，原话还在对话里。' });
    }
    this.saveArticleChat();
  },
  async askXiaoyiQuestion() {
    if (this.data.article) {
      if (this.data.xiaoyiExternalMaterials.length || this.data.articleChatPhotos.length) {
        return await this.organizeXiaoyiMaterials();
      }
      const text = this.data.xiaoyiAnswer;
      if (!text.trim()) return;
      try {
        const document = articleDocumentRequest(text);
        if (document) return await this.finalizeArticleDocument(text.trim(), document);
        // 每日一问开场后，一律走在线 AI 对话，和「每日一问」同一个一问一答格式，
        // 由 AI 接话追问，不再用本地模板回一句「接住了」冒充回复。
        // 只有真的说了新感受，才在这轮 AI 回应之后把内容放回选中的那一页。
        // 要写要改、长笔记、定稿指令仍走原有链路，不因为新行为丢掉旧入口。
        const daily = this.xiaoyiDailyQuestion && !this.data.protectedCopy ? dailyAnswerKind(text) : 'writing';
        this.xiaoyiDailyPendingFeeling = daily === 'feeling' ? text.trim() : '';
        if (this.proposeArticleSentence(text)) return;
        const queue = this.ensureArticleConversation();
        // 之前失败卡在队列里的旧轮次会让新消息一直排队不发。每日一问里直接放掉它们，
        // 原话已在对话里，新这一句马上发出去。
        if (this.xiaoyiDailyQuestion && !this.data.protectedCopy && !queue.running) {
          while (queue.items.length) {
            const stuck = queue.skip();
            if (!stuck) break;
            if (!this.data.xiaoyiMessages.some(item => item.kind === 'answer' && item.text === stuck.text)) {
              this.xiaoyiConversation = [...this.xiaoyiConversation, {role:'user', text: stuck.text}];
              xiaoyiMessagesAppend.call(this, {kind:'answer', text: stuck.text});
            }
          }
          queue.paused = false;
          this.setData({xiaoyiLoading:false, xiaoyiStatus:''});
        }
        if (this.data.xiaoyiLoading && !queue.running) return;
        const snapshot = this.articleWritingContext();
        const turn = queue.enqueue(text,snapshot?.source ?? this.xiaoyiContextText(),
          JSON.stringify([this.articleChatKey(),this.articleChatModuleId,this.articleBase?.revisionId,this.articleBase?.version]),
          this.xiaoyiConfig(), snapshot?.context);
        if (!turn) return;
        this.setData({xiaoyiAnswer:'',xiaoyiMessages:[...this.data.xiaoyiMessages,{id:turn.id,kind:'answer',text:turn.text}]});
        this.saveArticleChat();
        return await this.sendArticleConversation();
      } catch(error) { this.setData({xiaoyiStatus:error instanceof Error ? error.message : '暂时无法保存这条消息，原话仍保留，请稍后再试。'}); }
      return;
    }
    const key = this.xiaoyiContextKey();
    const captureId = this.xiaoyiCaptureId;
    await this.xiaoyiCapturePending;
    if (this.unloaded || !this.data.xiaoyiOpen || key !== this.xiaoyiContextKey() || captureId !== this.xiaoyiCaptureId) return;
    try { return await askXiaoyiQuestion.call(this); } finally { this.saveArticleChat(); }
  },
  onXiaoyiAnswerInput(event: {detail:{value:string}}) { onXiaoyiAnswerInput.call(this,event); this.saveArticleChat(); },
  onXiaoyiDraftInput(event: {detail:{value:string}}) { onXiaoyiDraftInput.call(this,event); this.saveArticleChat(); },
  onXiaoyiWritingInstruction(event: {detail:{value:string}}) { onXiaoyiWritingInstruction.call(this,event); this.saveArticleChat(); },
  requestOrganizeXiaoyi() {
    if (this.data.xiaoyiLoading) return;
    if (this.articleChatQueue?.items.length) {
      this.setData({ xiaoyiStatus: '先在小忆菜单核对未完成的对话，再整理成文。' });
      return;
    }
    try {
      if (!this.articleChatMaterial().length) {
        this.setData({ xiaoyiStatus: '先和小忆说点什么，再整理成文。' });
        return;
      }
    } catch (error) {
      this.setData({ xiaoyiStatus: error instanceof Error ? error.message : '先和小忆说点什么，再整理成文。' });
      return;
    }
    this.setData({ xiaoyiLengthPrompt: true, xiaoyiStatus: '' });
  },
  cancelXiaoyiLengthPrompt() {
    this.setData({ xiaoyiLengthPrompt: false, xiaoyiStatus: '' });
  },
  pickArticleLength(event?: { detail?: { length?: unknown } }) {
    pickArticleLength.call(this, event);
    const length = event?.detail?.length;
    if ((length === 'short' || length === 'medium' || length === 'long') && this.data.article && this.data.xiaoyiLengthPrompt) {
      this.setData({ xiaoyiLengthPrompt: false });
      void this.organizeXiaoyiAnswer();
    }
  },
  async useXiaoyiOriginal() { await useXiaoyiOriginal.call(this); this.saveArticleChat(); },
  async organizeXiaoyiAnswer(event?: Parameters<typeof organizeXiaoyiAnswer>[0]) {
    if (this.data.article) {
      if (this.data.xiaoyiLoading) return;
      if (this.articleChatQueue?.items.length) {this.setData({xiaoyiStatus:'先在小忆菜单核对未完成的对话，再整理成文。'});return;}
      const key = this.articleChatKey(), basis = this.articleConversationBasis();
      this.setData({xiaoyiLoading:true, xiaoyiStatus:'正在把你的对话整理成文…'});
      try {
        const transcript = this.articleChatMaterial();
        const sourceMemoryIds = [...this.articleChatSourceIds];
        if (!transcript.length) throw new Error('先和小忆说点什么，再整理成文。');
        this.recordArticleChatInput();
        this.setData({xiaoyiAnswer:''});
        this.saveArticleChat();
        const draft = await organizeInlineAnswer({answer:'', transcript, memoryType:'note', writingMode:'compose',
          articleLength: this.data.articleLength,
          articleContext:true,basisText:boundedBasisText(this.xiaoyiContextText(), 500),
          conversation:(this.data.xiaoyiDraftText.match(/[\s\S]{1,500}/g) || []).map(content => ({role:'assistant' as const,content})),
          writingInstruction:'根据所选记忆和对话生成一段文字，结合已有正文自然衔接。已有草稿时按用户最新要求修改草稿。修改要求是指令，不写进故事。不重复或改写正文，保留虚构标记，不补造事实。'});
        if (this.unloaded || key !== this.articleChatKey()) return;
        if (!draft) throw new Error('这次没有整理成功，对话还在，可以重试。');
        this.articleDraftBasis = basis;
        this.articleDraftSourceIds = sourceMemoryIds;
        this.setData({xiaoyiDraftText:draft.body, xiaoyiStatus:'整理好了，可以修改，满意后放进文章。'});
        xiaoyiMessagesAppend.call(this,{kind:'draft',text:draft.body,label:'对话整理 · AI生成'});
      } catch(error) {
        if (!this.unloaded && key === this.articleChatKey()) this.setData({xiaoyiStatus:error instanceof Error ? error.message : '整理失败，对话仍保留。'});
      } finally { if (!this.unloaded && key === this.articleChatKey()) {this.setData({xiaoyiLoading:false});this.saveArticleChat();} }
      return;
    }
    const key = this.xiaoyiContextKey();
    const captureId = this.xiaoyiCaptureId;
    await this.xiaoyiCapturePending;
    if (this.unloaded || !this.data.xiaoyiOpen || key !== this.xiaoyiContextKey() || captureId !== this.xiaoyiCaptureId) return;
    try { return await organizeXiaoyiAnswer.call(this, event); } finally { this.saveArticleChat(); }
  },
  async useXiaoyiDraft() {
    if(this.data.article) {
      if (this.articleDraftBasis !== this.articleConversationBasis()) {this.setData({xiaoyiStatus:'正文或选中范围已变化，草稿仍保留；请核对后重新整理，或把这段文字拆成新记忆再「放进别的书的一章」。'});return;}
      if (this.data.xiaoyiLoading || !this.data.xiaoyiDraftText.trim()) return;
      // 每日一问里回答出来的稿子：放在选中文字那一页的正下方，其余的草稿仍追加到章末。
      if (this.xiaoyiDailyQuestion && !this.data.protectedCopy && this.xiaoyiDailyFeelings.length) {
        await this.landDailyDraft(this.data.xiaoyiDraftText);
      } else await this.xiaoyiLand(this.data.xiaoyiDraftText,'organized');
    }
    else await useXiaoyiDraft.call(this);
    this.saveArticleChat();
  },
  /** 就地小忆共享机制的落回目标：本章的待确认新增，接受后才写入正文。 */
  async xiaoyiLand(text: string, kind: XiaoyiLandKind): Promise<boolean> {
    if (this.data.article) {
      if (this.data.xiaoyiLoading || !text.trim()) return false;
      const chapter=appendArticleText(this.articlePending || this.data.article,text);
      const sourceMemoryIds = kind === 'organized' ? this.articleDraftSourceIds : this.articleChatSourceIds;
      chapter.memoryIds = [...new Set([...(chapter.memoryIds || []), ...sourceMemoryIds])];
      this.onArticleChange({detail:{chapter}});
      const ok=await this.flushArticle();
      this.setData({xiaoyiStatus:ok?'已放进文章，原来的文字保留。':'文字已保存在本机草稿，请处理保存提示。'});
      if (ok && kind === 'organized') {this.articleDraftBasis='';this.setData({xiaoyiDraftText:''});}
      this.saveArticleChat();return ok;
    }
    const label = kind === "spoken" ? "小忆：原话待确认" : "小忆：整理稿待确认";
    if (!this.activeChapterId || this.data.protectedCopy || this.data.saving) return false;
    try {
      await this.collectEditor();
      const liveChapters = updateChapter(this.chapters, this.activeChapterId, { title: this.chapterTitleBuffer, content: this.contentBuffer });
      const chapters = proposeInlineXiaoyiInsert(liveChapters, this.activeChapterId, text);
      const draft = draftWithChapters({ ...(this.data.draft ?? this.newBookBase()), title: this.titleBuffer }, chapters);
      const ok = await this.persist(draft, this.sourceFingerprint, "draft", label);
      if (ok) {
        this.setData({ xiaoyiAnswer: "", xiaoyiDraftText: "", xiaoyiStatus: "已放到本章的待确认修改里，点“收下”才会写入正文。", ...this.chapterData() });
      }
      return ok;
    } catch (error) {
      this.setData({ xiaoyiStatus: error instanceof Error ? error.message : "暂时没放进去，请重试" });
      return false;
    }
  },
  openXiaoyiMemories() {
    if (this.data.xiaoyiLoading) return;
    this.setData({ xiaoyiOpen: false });
    this.selectTool({ currentTarget: { dataset: { action: "memories" } } });
  },
  async decidePendingEdit(event: { currentTarget: { dataset: { id: string; decision: string } } }) {
    const id = event.currentTarget.dataset.id;
    const decision = event.currentTarget.dataset.decision === "accept" ? "accept" : "reject";
    if (!id || !this.activeChapterId || this.data.saving) return;
    const chapters = resolvePendingEdit(this.chapters, this.activeChapterId, id, decision);
    if (await this.persist(draftWithChapters(this.data.draft ?? this.newBookBase(), chapters), this.sourceFingerprint, "draft", decision === "accept" ? "收下小忆待确认文字" : "不要小忆待确认文字")) {
      this.setData({ ...this.chapterData() });
    }
  },
  async finishPendingEdits() {
    const active = this.chapters.find(chapter => chapter.id === this.activeChapterId);
    if (!active || !pendingRevisionResolved(active) || this.data.saving) return;
    try {
      const chapters = finalizePendingRevision(this.chapters, this.activeChapterId);
      if (await this.persist(draftWithChapters(this.data.draft ?? this.newBookBase(), chapters), this.sourceFingerprint, "draft", "确认小忆写入正文")) {
        this.setData({ saveNotice: "已按你的选择写入正文。", ...this.chapterData() });
      }
    } catch (error) {
      this.setData({ saveNotice: error instanceof Error ? error.message : "还有没确认的修改" });
    }
  },

  async prepareExcerptShare(text: string) {
    try {
      const state = await loadRoomStateRemoteFirst();
      const author = accountOwner(state.members);
      if (!author) throw new Error("请先创建自己的记录档案");
      const recipients = state.members.filter(member => isActiveMember(member) && member.id !== author.id);
      if (!recipients.length) {
        wx.showModal({
          title: "还没有可以发送的家人",
          content: "先在“家人和朋友”里添加并邀请对方。对方接受邀请后，才能在记忆之家看到选段。",
          confirmText: "去添加",
          success: result => { if (result.confirm) wx.navigateTo({ url: "/pages/room/room" }); },
        });
        return;
      }
      this.setData({
        panel: "share-excerpt", moreOpen: false, shareText: text, shareRecipientIds: [],
        shareRecipients: recipients.map(member => ({ id: member.id, name: member.name, relation: member.relation, checked: false })),
      });
      this.excerptRequestId = "";
    } catch (error) {
      wx.showToast({ title: error instanceof Error ? error.message : "家人名单加载失败", icon: "none" });
    }
  },
  onShareRecipients(event: { detail: { value: string[] } }) {
    const selected = new Set(event.detail.value);
    this.setData({
      shareRecipientIds: [...selected],
      shareRecipients: this.data.shareRecipients.map(item => ({ ...item, checked: selected.has(item.id) })),
    });
  },
  async sendExcerpt() {
    if (this.data.sharingExcerpt) return;
    if (!this.data.shareRecipientIds.length) {
      wx.showToast({ title: "请选择要发送给谁", icon: "none" });
      return;
    }
    const names = this.data.shareRecipients.filter(item => this.data.shareRecipientIds.includes(item.id)).map(item => item.name);
    const confirmed = await this.confirm(
      `发送给${names.join("、")}？`,
      `“${this.data.shareText.slice(0, 80)}${this.data.shareText.length > 80 ? "…" : ""}”\n\n对方接受邀请后，可在记忆之家查看。`,
    );
    if (!confirmed) return;
    this.setData({ sharingExcerpt: true });
    try {
      const state = await loadRoomStateRemoteFirst();
      const author = accountOwner(state.members);
      if (!author) throw new Error("请先创建自己的记录档案");
      const active = this.chapters.find(chapter => chapter.id === this.activeChapterId);
      const titleParts = [this.data.editTitle.trim(), active?.title.trim()].filter(Boolean);
      if(state.storyMigration?.status==='active'){
        const story=state.stories?.find(item=>item.id===this.data.storyId&&!item.deletedAt);
        const version=story?.version;
        if(!story||!active||!story.currentRevisionId||!Number.isSafeInteger(version))throw new Error("请先保存当前书稿，再发送选段");
        if(!this.excerptRequestId)this.excerptRequestId='excerpt-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);
        await storySharing.shareExcerpt({storyId:story.id,revisionId:story.currentRevisionId,expectedVersion:version as number,
          chapterId:active.id,text:this.data.shareText,recipientMemberIds:this.data.shareRecipientIds,requestId:this.excerptRequestId});
        this.excerptRequestId="";
        this.setData({panel:"",shareText:"",shareRecipientIds:[],saveNotice:`已发送给${names.join("、")}；尚未接受邀请的人会在加入后看到。`});
        return;
      }
      const excerpt = createContribution({
        authorMemberId: author.id,
        authorName: author.name,
        relation: author.relation,
        text: this.data.shareText,
        title: `${titleParts.length ? `《${titleParts.join("·")}》` : "人生之书"}摘录`,
        relatedMemberIds: this.data.shareRecipientIds,
        sharedWithMemberIds: this.data.shareRecipientIds,
        scope: "personal",
        visibility: "private",
      });
      const saved = await appendContributionRemoteFirst(excerpt);
      const stored = saved.contributions.find(item => item.id === excerpt.id);
      const delivered = new Set(stored?.sharedWithMemberIds ?? []);
      if (!this.data.shareRecipientIds.every(id => delivered.has(id))) {
        this.setData({ panel: "", shareText: "", shareRecipientIds: [], saveNotice: "内容安全检查未通过，选段已仅自己保存，没有发送给家人。" });
        return;
      }
      this.setData({ panel: "", shareText: "", shareRecipientIds: [], saveNotice: `已发送给${names.join("、")}；尚未接受邀请的人会在加入后看到。` });
    } catch (error) {
      this.setData({ saveNotice: error instanceof Error ? error.message : "发送失败，请重试" });
    } finally {
      this.setData({ sharingExcerpt: false });
    }
  },
  onKeyboardHeight(event: { detail: { height: number } }) {
    const keyboardHeight = Math.max(0, event.detail.height || 0);
    this.updateViewport(keyboardHeight);
  },
  onVersionName(event: WechatMiniprogram.Input) { this.setData({ versionName: event.detail.value }); },
  bufferedDraft(): BiographyDraft | undefined {
    if (!this.data.draft) return undefined;
    const chapters = this.data.view === "chapter" && this.activeChapterId
      ? updateChapter(this.chapters, this.activeChapterId, {title:this.chapterTitleBuffer, content:this.contentBuffer})
      : this.chapters;
    return draftWithChapters({...this.data.draft, title:this.titleBuffer, introduction:this.introductionBuffer}, chapters);
  },
  backupEdits(view?: "chapter" | "contents"): boolean {
    if (this.data.protectedCopy) return false;
    try {
      const existing = this.localDraftKey ? readChapterDraft(this.localDraftKey) : undefined;
      if (existing && existing.token !== this.localDraftToken) throw new Error("另一编辑页已有更新草稿");
      const draft = this.bufferedDraft();
      if (!draft) return false;
      const backup = writeChapterDraft(this.localDraftKey, {
        draft, chapterId:this.activeChapterId, view:view ?? (this.data.view === "chapter" ? "chapter" : "contents"),
        revisionId:this.revisionId, storyVersion:this.story?.version, fingerprint:this.sourceFingerprint,
        ...(this.pendingSave ? {pendingSave:this.pendingSave} : {}),
        ...(this.editorError ? {editorError:this.editorError} : {}),
      });
      this.localDraftToken = backup.token;
      return true;
    } catch {
      this.setData({saveNotice:"本机草稿保存失败，请勿退出；请点保存重试或复制正文备份。"});
      return false;
    }
  },
  editManuscript() {
    if (this.data.protectedCopy || !this.data.draft || this.data.generating) return;
    this.editSequence++;
    const backedUp = this.backupEdits();
    const saveNotice = backedUp ? "草稿已留在本机，退出编辑时自动保存到故事。" : this.data.saveNotice;
    if (!this.data.editing || this.data.saveNotice !== saveNotice) this.setData({editing:true,saveNotice});
    wx.enableAlertBeforeUnload({message:backedUp ? "草稿已留在本机，尚未确认保存到故事。" : "草稿备份失败，请取消退出，先保存或复制正文。"});
    if (this.editTimer) clearTimeout(this.editTimer);
    if (this.story && usesCloudStorage()) this.editTimer=setTimeout(()=>{void this.saveEdits(true);},1200);
  },
  onEditTitle(event: WechatMiniprogram.Input) { this.titleBuffer = event.detail.value; this.editManuscript(); },
  onBookTitleBlur(event: WechatMiniprogram.Input) {
    if (typeof event.detail.value === 'string' && this.titleBuffer !== event.detail.value) this.onEditTitle(event);
    // Commit the native input value after composition ends, not on each keystroke.
    this.setData({editTitle:this.titleBuffer});
    return this.saveEdits(true);
  },
  editIntroduction() {
    if (this.data.protectedCopy || this.data.view !== "contents" || !this.data.draft) return;
    this.introductionBuffer = this.data.bookIntroduction;
    this.setData({ editIntroduction: this.introductionBuffer });
    this.editManuscript();
  },
  onEditIntroduction(event: WechatMiniprogram.Input) {
    this.introductionBuffer = event.detail.value;
    this.editSequence++;
    this.setData({ editIntroduction: event.detail.value });
    this.editManuscript();
  },
  onEditChapterTitle(event: WechatMiniprogram.Input) { this.chapterTitleBuffer = event.detail.value; this.editManuscript(); },
  copyCurrentDraft() {
    wx.setClipboardData({data:this.chapterTitleBuffer + "\n\n" + this.bodyBuffer});
  },
  cancelEdit() {
    if (this.data.saving) return;
    wx.showModal({ title: "放弃未保存的修改？", content: "已保存的书稿和历史版本不会改变。", success: result => {
      if (result.confirm) {
        try { if (this.localDraftKey) clearChapterDraft(this.localDraftKey, this.localDraftToken); }
        catch { this.setData({saveNotice:"无法清除本次草稿，已保留，请稍后重试。"}); return; }
        this.localDraftToken = "";
        this.editorError = "";
        this.pendingSave = undefined;
        this.titleBuffer = this.data.draft?.title ?? "";
        this.introductionBuffer = this.data.draft?.introduction ?? this.data.bookIntroduction;
        this.loadActiveChapter();
        this.editorContext = undefined;
        // Explicit discard remounts native fields, even if the original bound value is unchanged.
        this.setData({
          editing: false, editTitle: this.titleBuffer, editIntroduction: this.introductionBuffer, editBody: this.bodyBuffer, editChapterTitle: this.chapterTitleBuffer,
          editorKeys: [this.data.editorKeys[0] + 1], editorReady: false, saveNotice: "本次修改已放弃",
        });
        wx.disableAlertBeforeUnload();
        this.onShow();
      }
    } });
  },
  async persist(draft: BiographyDraft, fingerprint: string, kind: ManuscriptRevision["kind"], label: string) {
    if (this.data.protectedCopy) { this.setData({ saveNotice: "亲友原文不能整篇改写，请使用“补充我的经历”。" }); return false; }
    if (this.data.saving) return false;
    this.setData({ saving: true, saveNotice: "" });
    try {
      if (!this.pendingSave || JSON.stringify(this.pendingSave.draft) !== JSON.stringify(draft) || this.pendingSave.kind !== kind || this.pendingSave.label !== label) {
        const revision = makeRevision(this.data.memberId, draft, fingerprint, kind, label);
        revision.storyId = this.data.storyId;
        revision.expectedStoryVersion = this.story?.version;
        revision.sourceRevisionId = this.revisionId || undefined;
        this.pendingSave = revision;
      }
      const state = await saveManuscriptRevision(this.pendingSave, this.revisionId);
      this.setData({ editing: false });
      try { await this.refresh(state); }
      catch (error) {
        logServiceFailure('storyBooks', 'refresh', error);
        throw new SavedRefreshError(this.pendingSave.id);
      }
      this.pendingSave = undefined;
      this.setData({ editing: false, canUndo: false, saveNotice: kind === "draft" ? "修改已保存" : "版本已保存，旧版仍然保留" });
      wx.disableAlertBeforeUnload();
      // A save response may contain only the current revision. Reload the
      // authoritative list when the history panel is still open.
      if (this.data.panel === "history") await this.loadHistory();
      return true;
    } catch (error) {
      this.setData({ saveNotice: error instanceof Error ? error.message : "暂未确认保存，请重试；当前文字仍保留" });
      return false;
    } finally { this.setData({ saving: false }); }
  },
  /** Saves a structural change (new chapter, order, memory placement) as its own version. */
  async saveChapters(chapters: ManuscriptChapter[], label: string) {
    if (!this.canLeaveEditor()) return false;
    return this.persist(draftWithChapters(this.data.draft ?? this.newBookBase(), chapters), this.sourceFingerprint, "draft", label);
  },
  /** A first book gets a default title the user can change; never an AI chapter title. */
  newBookBase(): BiographyDraft {
    return {
      title: this.story?.bookTitle || this.story?.title || (this.data.protagonistName || "我") + "的人生之书", paragraphs: [], sourceCount: 0,
      generatedAt: new Date().toISOString(), generationMode: "local-demo",
    };
  },
  switchWritingMode() {
    const story = this.story;
    if (!story || !this.canLeaveEditor()) return;
    const next = story.writingMode === "creative" ? "objective" : "creative";
    wx.showModal({
      title: next === "creative" ? "切换为 AI 创作？" : "切换为自己写？",
      content: this.data.article ? "切换写作方式后，已有文字保留，仍可随时点小鸟寻求帮助。" : "AI 创作会显示小鸟，自己写会收起小鸟。已有文字保留。",
      success: async result => {
        if (!result.confirm) return;
        try {
          const state = await updateStoryBook(story, { writingMode: next });
          if (next === "objective") this.closeXiaoyi();
          await this.refresh(state);
          this.setData({ saveNotice: next === "creative" ? "已切换为 AI 创作" : "已切换为自己写" });
        } catch (error) { this.setData({ saveNotice: error instanceof Error ? error.message : "切换失败，请重试" }); }
      },
    });
  },
  confirm(title: string, content: string) {
    return new Promise<boolean>(resolve => wx.showModal({ title, content, success: result => resolve(result.confirm), fail: () => resolve(false) }));
  },
  saveEdits(bufferOnly: unknown = false): Promise<boolean> {
    if (this.editTimer) clearTimeout(this.editTimer);
    if (this.editSave) return this.editSave;
    const task = (async()=>{
      for(let tries=0;tries<4;tries++) {
        this.retryBufferedSave=false;
        if(await this.saveBufferedEdits(bufferOnly === true))return true;
        if(!this.retryBufferedSave)return false;
      }
      return false;
    })();
    this.editSave = task;
    void task.finally(() => { if (this.editSave === task) this.editSave = undefined; });
    return task;
  },
  async saveBufferedEdits(bufferOnly: boolean): Promise<boolean> {
    if (this.data.protectedCopy || !this.data.draft || this.data.saving || this.data.pickingPhoto || this.collecting) return false;
    if (!this.data.editing) return true;
    this.collecting = true;
    try {
      if (!bufferOnly && this.data.view === "chapter") await this.collectEditor();
      this.backupEdits();
      if (this.editorError) throw new Error(this.editorError);
      validateContent(this.contentBuffer);
      if (!this.titleBuffer.trim()) throw new Error("请填写书稿标题；正文草稿已保留");
    } catch (error) {
      this.setData({saveNotice:error instanceof Error ? error.message : "无法读取正文；草稿已保留"});
      return false;
    } finally { this.collecting = false; }
    const sequence = this.editSequence;
    const draft = this.bufferedDraft()!;
    const key = this.localDraftKey;
    this.setData({saving:true});
    try {
      // Retry an uncertain previous write with its original id before saving newer input.
      if (!this.pendingSave) {
        this.pendingSave = makeRevision(this.data.memberId, draft, this.sourceFingerprint, "draft", "编辑存档");
        this.pendingSave.storyId = this.data.storyId;
        this.pendingSave.expectedStoryVersion = this.story?.version;
        this.pendingSave.sourceRevisionId = this.revisionId || undefined;
      }
      this.backupEdits();
      const pending = this.pendingSave;
      const state = await saveManuscriptRevision(pending, this.revisionId);
      const current = currentManuscript(state, this.data.storyId || this.data.memberId);
      if (current.revisionId !== pending.id && current.draft) {
        // A retried request can be acknowledged after another revision has been
        // saved. Apply only input added after that acknowledged payload.
        const merged=mergeBookChanges(pending.draft,this.bufferedDraft()!,current.draft);
        this.revisionId=current.revisionId;
        this.story=this.data.storyId?activeStory(state,this.data.storyId):undefined;
        this.pendingSave=undefined;
        this.chapters=merged.chapters!;this.titleBuffer=merged.title;
        this.introductionBuffer=merged.introduction ?? this.introductionBuffer;
        this.loadActiveChapter();this.rememberSendSnapshot(state);
        this.setData({draft:current.draft,savedRevisionId:current.revisionId,editTitle:this.titleBuffer});
        if(sameDraftValue(merged,current.draft)) {
          clearChapterDraft(key,this.localDraftToken);this.localDraftToken='';
          this.setData({editing:false,saveNotice:'修改已保存',...this.chapterData()});
          wx.disableAlertBeforeUnload();return true;
        }
        if(!this.backupEdits())return false;
        this.retryBufferedSave=true;return false;
      }
      this.revisionId = current.revisionId;
      this.story = this.data.storyId ? activeStory(state,this.data.storyId) : undefined;
      this.rememberSendSnapshot(state);
      this.pendingSave = undefined;
      const unchanged = sequence === this.editSequence && JSON.stringify(draft) === JSON.stringify(pending.draft);
      // A retried request can acknowledge an older snapshot. Keep the working
      // book (including edits in other chapters) until the newer draft is saved.
      this.chapters = chaptersOf(unchanged ? current.draft! : draft, current.sourceFingerprint);
      this.setData({draft:current.draft!, savedRevisionId:current.revisionId, history:manuscriptHistory(state,this.data.storyId || this.data.memberId), canUndo:false});
      if (unchanged) {
        clearChapterDraft(key,this.localDraftToken);
        this.localDraftToken = "";
        this.setData({editing:false,editTitle:this.titleBuffer,saveNotice:"修改已保存", ...this.chapterData()});
        wx.disableAlertBeforeUnload();
      } else {
        this.backupEdits();
        this.retryBufferedSave=true;
        this.setData({saveNotice:"正在保存最新修改…"});
      }
      return unchanged;
    } catch (error) {
      if ((error as {code?:string})?.code==='VERSION_CONFLICT' && this.story && this.pendingSave) {
        try {
          const recovery=await this.loadArticleRecovery(this.pendingSave.sourceRevisionId || this.revisionId);
          const merged=mergeBookChanges(recovery.base,this.bufferedDraft()!,recovery.draft);
          this.story=recovery.story; this.revisionId=recovery.story.currentRevisionId!;
          this.pendingSave=undefined;
          this.chapters=merged.chapters!; this.titleBuffer=merged.title;
          this.introductionBuffer=merged.introduction ?? this.introductionBuffer;
          this.loadActiveChapter();
          this.setData({draft:recovery.draft,editTitle:this.titleBuffer,savedRevisionId:this.revisionId});
          if(!this.backupEdits())return false;
          this.retryBufferedSave=true;
          this.setData({saveNotice:'正在保存最新修改…'});
          return false;
        } catch(recoveryError) { error=recoveryError; }
      }
      const retained = this.backupEdits();
      this.setData({saveNotice:(error instanceof Error ? error.message : "暂未确认保存") + (retained
        ? (error instanceof SavedRefreshError ? "本机草稿也已保留。" : "；草稿已保留在本机，请重试。")
        : "；本机备份也失败，请勿退出，先复制正文。")});
      return false;
    } finally { this.setData({saving:false}); }
  },
  /** 朋友的回信：后台读取，失败当作没有；读到后只补一次目录标注和本章回信。 */
  async loadReturns(refreshId: number) {
    const story = this.story;
    if (!story || story.sourcePolicyRequired === true) { if (this.pendingReturns.length) { this.pendingReturns = []; this.setData(this.chapterData()); } return; }
    const returns = await loadPendingReturns();
    if (this.unloaded || refreshId !== this.refreshId || this.story?.id !== story.id) return;
    const changed = returns.length !== this.pendingReturns.length || returns.some((item, index) => item.returnId !== this.pendingReturns[index]?.returnId);
    this.pendingReturns = returns;
    if (changed) this.setData(this.chapterData());
  },
  /** 谁改了本章的哪几段：只有自己的书、且本章有人改过时才去读，失败就不显示。 */
  async loadChapterChanges() {
    const story = this.story, chapterId = this.activeChapterId;
    if (!story || story.sourcePolicyRequired === true || !chapterId) { this.setData({ chapterChanges: [], changesOpen: false }); return; }
    const key = story.id + ":" + chapterId + ":" + story.currentRevisionId;
    let changes = this.chapterChangeCache[key];
    if (!changes) {
      try {
        const familyId = this.ownFamilyId || (await storySharing.capabilities()).familyId || "";
        if (!familyId) return;
        this.ownFamilyId = familyId;
        changes = (await storySharing.chapterChanges(familyId, story.id, chapterId)).changes;
      } catch { changes = []; }
      this.chapterChangeCache[key] = changes;
    }
    if (this.unloaded || this.activeChapterId !== chapterId || this.story?.id !== story.id ||
        this.story?.currentRevisionId !== story.currentRevisionId) return;
    this.setData({ changesOpen: false, chapterChanges: changes.map(change => ({
      revisionId: change.revisionId, by: change.by, when: change.savedAt.slice(0, 10),
      titleChange: change.title ? "标题：" + change.title.before + " → " + change.title.after : "", blocks: change.blocks,
    })) });
  },
  toggleChanges() { this.setData({ changesOpen: !this.data.changesOpen }); },
  /** 收下或不要一封回信。收下会在本章末尾生成新版本，旧版本仍保留。 */
  async decideChapterReturn(event: { currentTarget: { dataset: { id: string; decision: string } } }) {
    const { id, decision } = event.currentTarget.dataset;
    if (this.data.decidingReturn || (decision !== "accept" && decision !== "reject")) return;
    const item = this.pendingReturns.find(value => value.returnId === id);
    if (!item) return;
    const key = id + ":" + decision;
    if (!this.returnDecisionRequests[key]) this.returnDecisionRequests[key] = copyRequestId().replace(/^receive-/, "decision-");
    this.setData({ decidingReturn: true, saveNotice: "" });
    try {
      await storyCopies.decideReturn({ returnId: id, decision, requestId: this.returnDecisionRequests[key] });
      delete this.returnDecisionRequests[key];
      invalidatePendingReturns();
      this.pendingReturns = this.pendingReturns.filter(value => value.returnId !== id);
      const acceptedNotice = item.sourceEdits?.length
        ? `${senderLabel(item)}的原文修改已采用${item.blocks.length ? "，新增经历也已收进本章" : ""}`
        : senderLabel(item) + "的回信已收进本章末尾";
      this.setData({ saveNotice: decision === "accept" ? acceptedNotice : "已选择不收这封回信" });
      if (decision === "accept") await this.refresh();
      else this.setData(this.chapterData());
    } catch (error) {
      this.setData({ saveNotice: (error instanceof Error ? error.message : "操作没有完成") + "，可以直接重试" });
    } finally { this.setData({ decidingReturn: false }); }
  },
  openAppendOwn() {
    if (!this.data.protectedCopy || this.data.view !== "chapter" || !this.activeChapterId) return;
    this.setData({ panel: "append-own", moreOpen: false, saveNotice: "" });
  },
  openProtectedRevision() {
    if (!CHAPTER_PACKAGE_ENABLED || !this.data.protectedCopy || this.data.view !== "chapter") return;
    const chapter = this.chapters.find(item => item.id === this.activeChapterId);
    if (!chapter) return;
    const rows = chapter.content.flatMap(item => typeof item.text === "string" && item.sourceIds?.length && item.blockId
      ? [{ blockId: item.blockId, text: item.text.replace(/\n$/, "") }] : []);
    if (!rows.length) { this.setData({ saveNotice: "这章没有可修订的来源原文" }); return; }
    const layout = chapter.layout ? JSON.parse(JSON.stringify(chapter.layout)) as PackageLayout : null;
    this.protectedRevisionAttempt = undefined;
    this.setData({ panel: "source-revision", moreOpen: false, saveNotice: "", protectedRevisionRows: rows,
      protectedRevisionLayout: layout,
      protectedLayoutRows: (layout?.pages ?? []).flatMap((page, pageIndex) => page.modules.map((module, moduleIndex) => ({
        pageIndex, moduleIndex, id: module.id, kind: module.kind === "image" ? "图片" : "文字", x: module.rect.x, y: module.rect.y,
      }))) });
  },
  onProtectedRevisionInput(event: WechatMiniprogram.Input) {
    const index = Number(event.currentTarget.dataset.index);
    if (!Number.isSafeInteger(index) || !this.data.protectedRevisionRows[index]) return;
    const rows = this.data.protectedRevisionRows.map((row, rowIndex) => rowIndex === index ? { ...row, text: event.detail.value } : row);
    this.setData({ protectedRevisionRows: rows });
  },
  nudgeProtectedLayout(event: WechatMiniprogram.TouchEvent) {
    const { page, module, dx, dy } = event.currentTarget.dataset;
    const pageIndex = Number(page), moduleIndex = Number(module), offsetX = Number(dx) || 0, offsetY = Number(dy) || 0;
    const layout = this.data.protectedRevisionLayout;
    const target = layout?.pages[pageIndex]?.modules[moduleIndex];
    if (!layout || !target) return;
    target.rect.x = Math.max(0, Math.min(900 - target.rect.width, target.rect.x + offsetX));
    target.rect.y = Math.max(0, Math.min(1200 - target.rect.height, target.rect.y + offsetY));
    this.setData({ protectedRevisionLayout: layout, protectedLayoutRows: layout.pages.flatMap((pageItem, pageNo) => pageItem.modules.map((item, moduleNo) => ({
      pageIndex: pageNo, moduleIndex: moduleNo, id: item.id, kind: item.kind === "image" ? "图片" : "文字", x: item.rect.x, y: item.rect.y,
    }))) });
  },
  async saveProtectedRevision() {
    const story = this.story, chapter = this.chapters.find(item => item.id === this.activeChapterId);
    if (!CHAPTER_PACKAGE_ENABLED || !this.data.protectedCopy || !story || !chapter || this.data.protectedRevisionSaving) return;
    if (!story.currentRevisionId || !Number.isSafeInteger(story.version)) { this.setData({ saveNotice: "故事版本信息不完整，请重新打开后再试" }); return; }
    const before = new Map(chapter.content.filter(item => typeof item.text === "string" && item.blockId).map(item => [item.blockId!, item.text as string]));
    const edits = this.data.protectedRevisionRows.flatMap(row => before.get(row.blockId)?.replace(/\n$/, "") === row.text ? [] : [{ blockId: row.blockId, text: row.text }]);
    const layout = this.data.protectedRevisionLayout;
    if (!edits.length && JSON.stringify(layout) === JSON.stringify(chapter.layout ?? null)) {
      this.setData({ panel: "", saveNotice: "没有需要保存的改动" }); return;
    }
    const request = { storyId: story.id, revisionId: story.currentRevisionId, expectedVersion: story.version as number,
      chapterId: chapter.id, edits, layout };
    const fingerprint = JSON.stringify(request);
    if (this.protectedRevisionAttempt?.fingerprint !== fingerprint)
      this.protectedRevisionAttempt = { fingerprint, requestId: chapterPackageRequestId() };
    this.setData({ protectedRevisionSaving: true, saveNotice: "" });
    try {
      const result = await chapterPackages.revise({ ...request, requestId: this.protectedRevisionAttempt.requestId });
      if (!result || result.ok !== true || result.storyId !== story.id || result.chapterId !== chapter.id || !result.revisionId ||
          (!result.alreadySaved && result.version !== story.version! + 1)) throw new Error("章节修订回执不完整，请刷新后确认结果");
      this.protectedRevisionAttempt = undefined;
      this.setData({ panel: "", saveNotice: "原文修改已保存，旧版本仍保留" });
      await this.refresh();
    } catch (error) {
      this.setData({ saveNotice: (error instanceof Error ? error.message : "原文修改未完成") + "；内容仍保留在当前编辑面板，可重试" });
    } finally { this.setData({ protectedRevisionSaving: false }); }
  },
  onAppendOwnText(event: WechatMiniprogram.Input) { this.setData({ appendOwnText: event.detail.value }); },
  async appendOwnExperience() {
    const text = this.data.appendOwnText.trim(), story = this.story;
    if (!this.data.protectedCopy || !story || !this.activeChapterId || this.data.appendingOwn) return;
    if (!text) { this.setData({ saveNotice: "请先写下想补充的经历" }); return; }
    if (!story.currentRevisionId || !Number.isSafeInteger(story.version)) { this.setData({ saveNotice: "故事版本信息不完整，请重新打开后再试" }); return; }
    if (!this.appendOwnRequestId) this.appendOwnRequestId = copyRequestId().replace(/^receive-/, "append-");
    this.setData({ appendingOwn: true, saveNotice: "" });
    try {
      await storyCopies.appendOwn({storyId:story.id,revisionId:story.currentRevisionId,expectedVersion:story.version as number,
        chapterId:this.activeChapterId,text,requestId:this.appendOwnRequestId});
      this.appendOwnRequestId = "";
      this.setData({ panel: "", appendOwnText: "", saveNotice: "你的经历已补充在本章末尾" });
      await this.refresh();
    } catch (error) {
      this.setData({ saveNotice: error instanceof Error ? error.message : "暂未确认保存，请重试；当前文字仍保留" });
    } finally { this.setData({ appendingOwn: false }); }
  },
  async packageActiveChapter() {
    const chapter = this.chapters.find(item => item.id === this.activeChapterId);
    if (!CHAPTER_PACKAGE_ENABLED || !chapter) return;
    try {
      const result = await exportChapterToCloud(chapter, this.data.protagonistName, this.story?.title || "", this.data.storyId || undefined);
      this.setData({ saveNotice: "这一章已打包，章节包编号 " + result.packageId });
    } catch (error) { this.setData({ saveNotice: error instanceof Error ? error.message : "打包没有成功，请重试" }); }
  },
  activeChapterForDelivery() {
    return this.chapters.find(item => item.id === this.activeChapterId);
  },
  async openChapterDeliverySend() {
    if (!this.data.chapterDeliveryOn || (this.data.protectedCopy && !this.data.protectedHasDeliveryLineage) || this.data.view !== "chapter" || this.data.editing || this.data.panel) return;
    const chapterId = this.activeChapterId, epoch = this.sendEpoch;
    try {
      if (!await this.finishEditing() || this.unloaded || epoch !== this.sendEpoch || chapterId !== this.activeChapterId || this.data.view !== "chapter") return;
      const { contacts } = await listChapterDeliveryContacts();
      if (!contacts.length) { this.setData({ saveNotice: "还没有可投递的已连接亲友" }); return; }
      const choice = await new Promise<number>((resolve, reject) => wx.showActionSheet({
        itemList: contacts.map(item => item.displayName), success: result => resolve(result.tapIndex), fail: reject,
      }));
      const recipient = contacts[choice];
      if (!recipient || !this.data.chapterDeliveryOn) return;
      if (!await this.finishEditing() || this.unloaded || epoch !== this.sendEpoch || chapterId !== this.activeChapterId || this.data.view !== "chapter") return;
      const chapter = this.activeChapterForDelivery();
      if (!chapter) return;
      wx.showLoading({ title: "准备章节…", mask: true });
      await sendChapterDelivery(chapter, this.data.protagonistName || "我", this.story?.title || "", this.data.storyId || undefined, recipient.contactId);
      wx.hideLoading();
      this.setData({ articleStatus: `已发送给${recipient.displayName}`, saveNotice: `已投递给${recipient.displayName}` });
    } catch (error) {
      wx.hideLoading();
      const message = error instanceof Error ? error.message : String((error as { errMsg?: string })?.errMsg || "投递没有完成，请重试");
      if (!/cancel/i.test(message)) this.setData({ saveNotice: message });
    }
  },
  /** 领取链接只交付图文：小程序里一律复制链接，不再另开一个微信分享弹层。 */
  async openChapterDeliveryClaimLink() {
    if (!this.data.chapterDeliveryOn || (this.data.protectedCopy && !this.data.protectedHasDeliveryLineage) || this.data.view !== "chapter" || this.data.editing || this.data.panel) return;
    const chapterId = this.activeChapterId, epoch = this.sendEpoch;
    try {
      if (!await this.finishEditing() || this.unloaded || epoch !== this.sendEpoch || chapterId !== this.activeChapterId || this.data.view !== "chapter") return;
      const chapter = this.activeChapterForDelivery();
      if (!chapter) return;
      const revisionId = this.revisionId;
      wx.showLoading({ title: "准备领取链接…", mask: true });
      const result = await createChapterClaimLink(chapter, this.data.protagonistName || "我", this.story?.title || "", this.data.storyId || undefined);
      wx.hideLoading();
      if (this.unloaded || epoch !== this.sendEpoch || chapterId !== this.activeChapterId || revisionId !== this.revisionId || this.articlePending || this.articleSaving) return;
      if (!result.claimUrl) throw new Error("这条领取链接已被使用，或已失效");
      await new Promise<void>((resolve, reject) => wx.setClipboardData({ data: result.claimUrl!, success: () => resolve(), fail: reject }));
      this.setData({ articleStatus: '网页领取链接已复制', saveNotice: '链接已复制。发给对方，登录网页后即可领取文字和图片；每条链接限一个账号。' });
      await this.confirm('网页领取链接已复制', '发给对方后，对方登录网页即可领取这篇文章的文字和图片。每条链接限一个账号。');
    } catch (error) {
      wx.hideLoading();
      const message = error instanceof Error ? error.message : String((error as { errMsg?: string })?.errMsg || "领取链接没有创建成功，请重试");
      if (!/cancel/i.test(message)) this.setData({ saveNotice: message });
    }
  },
  async receiveSharedArticle() {
    const token = this.pendingChapterClaim;
    if (!token || this.unloaded || !this.data.chapterDeliveryOn) return;
    this.pendingChapterClaim = '';
    if (!await this.confirm('接收这篇文章？', '接收后会放进你的收件箱，原稿不会被覆盖。')) return;
    try {
      const result = await claimChapterDelivery(token, true);
      if (result.senderPreview) {
        await this.confirm("这是你发出的分享", "请让好友在自己的微信中打开卡片。你不会接收自己的文章，领取名额会为对方保留。");
        return;
      }
      await this.openChapterDeliveryInbox(result.deliveryId);
    } catch (error) { this.setData({ loadError: error instanceof Error ? error.message : '暂时无法接收，请重新打开分享卡片' }); }
  },
  async openChapterDeliveryClaim() {
    if (!this.data.chapterDeliveryOn || this.data.panel || this.data.saving || this.data.generating) return;
    try {
      const input = await new Promise<string | null>((resolve, reject) => wx.showModal({
        title: "接收网页故事", editable: true, placeholderText: "粘贴网页的领取链接",
        confirmText: "接收", success: result => resolve(result.confirm ? result.content || "" : null), fail: reject,
      }));
      if (input === null || !this.data.chapterDeliveryOn) return;
      const token = chapterClaimToken(input);
      wx.showLoading({ title: "接收故事…", mask: true });
      const result = await claimChapterDelivery(token);
      wx.hideLoading();
      await this.openChapterDeliveryInbox(result.deliveryId);
    } catch (error) {
      wx.hideLoading();
      const message = error instanceof Error ? error.message : "接收没有完成，请重试";
      if (!/cancel/i.test(message)) this.setData({ saveNotice: message });
    }
  },
  async openChapterDeliveryInbox(claimedDeliveryId?: string) {
    if (!this.data.chapterDeliveryOn || this.data.panel || this.data.saving || this.data.generating) return;
    try {
      const { items } = await listChapterDeliveryInbox();
      const pending = items.filter(item => item.status === "pending");
      if (!pending.length) { this.setData({ saveNotice: "收件箱里还没有待处理的章节" }); return; }
      const selected = claimedDeliveryId ? pending.findIndex(item => item.deliveryId === claimedDeliveryId) : await new Promise<number>((resolve, reject) => wx.showActionSheet({
        itemList: pending.map(item => `${item.kind === "return" ? "发回" : "章节"} · ${new Date(item.createdAt).toLocaleDateString()} · ${item.deliveryId.slice(0, 8)}`),
        success: result => resolve(result.tapIndex), fail: reject,
      }));
      const delivery = pending[selected];
      if (!delivery) return;
      const read = await readChapterDelivery(delivery.deliveryId);
      const chapter = read.package.chapters[0];
      const preview = chapter.blocks.flatMap(block => block.type === "text" ? [block.text] : []).join("").slice(0, 120);
      const accepted = await new Promise<boolean>((resolve, reject) => wx.showModal({
        title: `${read.package.sender.displayName} 发来的${delivery.kind === "return" ? "修改稿" : "章节"}`,
        content: `${chapter.title || read.package.storyTitle}${preview ? `\n${preview}${preview.length >= 120 ? "…" : ""}` : ""}\n\n先通过审核再导入。原稿不会被覆盖。`,
        confirmText: "选择处理", cancelText: "稍后处理", success: result => resolve(result.confirm), fail: reject,
      }));
      if (!accepted) return;
      const canAppend = Boolean(this.story && this.data.storyId && this.story.currentRevisionId && Number.isSafeInteger(this.story.version));
      const choices = ["留下成新故事", ...(canAppend ? ["加入当前故事"] : []), "不要这份"];
      const mode = await new Promise<number>((resolve, reject) => wx.showActionSheet({ itemList: choices, success: result => resolve(result.tapIndex), fail: reject }));
      if (mode === choices.length - 1) {
        await declineChapterDelivery(delivery.deliveryId);
        this.setData({ saveNotice: "已拒绝这份章节，原稿没有变化" });
        return;
      }
      const target: ImportTarget = mode === 1 && canAppend ? {
        mode: "append", storyId: this.data.storyId, expectedVersion: this.story!.version!, expectedRevisionId: this.story!.currentRevisionId!,
      } : {
        mode: "new", storyId: `story-delivery-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        title: chapter.title || "收到的章节",
      };
      wx.showLoading({ title: "审核并导入…", mask: true });
      const result = await importChapterDelivery(delivery.deliveryId, target);
      wx.hideLoading();
      this.setData({ saveNotice: target.mode === "append" ? "章节已加入当前故事" : "章节已留下，正在打开新故事" });
      if (target.mode === "append") await this.refresh();
      else if (result.storyId) wx.redirectTo({ url: "/pages/book/book?storyId=" + encodeURIComponent(result.storyId) });
    } catch (error) {
      wx.hideLoading();
      const message = error instanceof Error ? error.message : String((error as { errMsg?: string })?.errMsg || "收件操作没有完成，请重试");
      if (!/cancel/i.test(message)) this.setData({ saveNotice: message });
    }
  },
  async returnChapterDelivery() {
    if ((this.articlePending || this.articleSaving || this.articleAttempt) && !await this.flushArticle()) return;
    this.closeMore();
    if (!this.data.chapterDeliveryOn || !this.data.protectedCopy || !this.data.protectedHasDeliveryLineage || this.data.protectedRevisionSaving) return;
    const chapterId = this.activeChapterId, epoch = this.sendEpoch;
    const confirmed = await this.confirm("把修改后的章节发回原作者？", "把这版文字和图片发回原作者。对方确认采用后才会更新原稿，之前的版本仍会保留。");
    if (!confirmed || !await this.finishEditing() || this.unloaded || epoch !== this.sendEpoch || chapterId !== this.activeChapterId) return;
    const chapter = this.activeChapterForDelivery();
    if (!chapter) return;
    try {
      wx.showLoading({ title: "发送修改稿…", mask: true });
      await returnChapterDelivery(chapter, this.data.protagonistName || "我", this.story?.title || "", this.data.storyId || undefined);
      wx.hideLoading();
      this.setData({ saveNotice: "修改稿已发回原作者" });
    } catch (error) {
      wx.hideLoading();
      this.setData({ saveNotice: error instanceof Error ? error.message : "修改稿没有发回，请重试" });
    }
  },
  async importLastPackage() {
    if (!CHAPTER_PACKAGE_ENABLED || this.data.saving || this.data.generating || this.data.appendingOwn) return;
    try {
      if ((this.data.editing || this.editSave) && !await this.finishEditing()) return;
      const currentStory = this.story;
      const appendStory = currentStory && typeof currentStory.version === "number" && this.data.storyId && this.revisionId ? currentStory : undefined;
      const canAppend = Boolean(appendStory);
      const choice = canAppend ? await new Promise<number>((resolve, reject) => wx.showActionSheet({
        itemList: ["导入为新故事", "加入当前书稿"], success: result => resolve(result.tapIndex), fail: reject,
      })) : 0;
      const target = choice === 1 && appendStory ? {
        mode: "append" as const, storyId: appendStory.id, expectedVersion: Number(appendStory.version), expectedRevisionId: this.revisionId,
      } : undefined;
      const result = await importLastExport({ target });
      if (target) {
        await this.refresh();
        this.setData({ saveNotice: "章节已加入当前书稿" });
      } else {
        this.setData({ saveNotice: "章节包已导入，正在打开新故事" });
        wx.redirectTo({ url: "/pages/book/book?storyId=" + encodeURIComponent(result.storyId) });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String((error as { errMsg?: string })?.errMsg || "导入没有成功，请重试");
      if (!/cancel/i.test(message)) this.setData({ saveNotice: message });
    }
  },
  async returnOwnExperience() {
    this.closeMore();
    const story=this.story;
    if(!this.data.protectedCopy || !story || !this.activeChapterId || this.data.returningOwn)return;
    if(!story.currentRevisionId || !Number.isSafeInteger(story.version)){this.setData({saveNotice:"故事版本信息不完整，请重新打开后再试"});return;}
    const confirmed=await this.confirm("把我的补充发回给原作者？","只发送你在本章新增的文字。亲友原文和图片不会重复发送；原作者可以选择收下或拒绝。");
    if(!confirmed)return;
    if(!this.returnOwnRequestId)this.returnOwnRequestId=copyRequestId().replace(/^receive-/,"return-");
    this.setData({returningOwn:true,saveNotice:""});
    try{
      await storyCopies.returnOwn({storyId:story.id,revisionId:story.currentRevisionId,expectedVersion:story.version as number,
        chapterId:this.activeChapterId,requestId:this.returnOwnRequestId});
      this.returnOwnRequestId="";this.setData({saveNotice:"你的补充已发回，等待原作者决定是否收进故事"});
      await this.refresh();
    }catch(error){this.setData({saveNotice:error instanceof Error?error.message:"暂未确认发送，请重试"});}
    finally{this.setData({returningOwn:false});}
  },
  async createChapter(event: { currentTarget: { dataset: { story?: string } } }) {
    if (this.data.saving || this.data.generating || this.chapterManaging || this.chapterDrag) return;
    this.chapterManaging = true;
    try { await this.createPreparedChapter(event); }
    finally { this.chapterManaging = false; }
  },
  async createPreparedChapter(event: { currentTarget: { dataset: { story?: string } } }) {
    if (!await this.prepareChapterManagement()) return;
    const story = event.currentTarget.dataset.story || "";
    const memories = this.data.protectedCopy || !story ? [] : this.memories.filter(memory => contributionStoryTitle(memory) === story);
    const memoryIds = memories.map(memory => memory.id);
    let chapters: ManuscriptChapter[];
    try {
      chapters = addChapter(this.chapters, this.data.protectedCopy ? "" : story);
      const chapterId = chapters[chapters.length - 1].id;
      for (const memory of memories) chapters = placeMemoryInChapter(chapters, memory, chapterId);
    } catch (error) {
      this.setData({ saveNotice: error instanceof Error ? error.message : "无法新开一章" });
      return;
    }
    const id = chapters[chapters.length - 1].id;
    const label = chapterLabel(chapters.length);
    if (this.data.protectedCopy) {
      const targetStory = this.story;
      if (!targetStory?.currentRevisionId || !Number.isSafeInteger(targetStory.version)) {
        this.setData({ saveNotice: "故事版本信息不完整，请刷新后重试" });
        return;
      }
      this.setData({ saving: true, saveNotice: "" });
      try {
        await addArticleChapter({
          requestId: `request-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
          storyId: targetStory.id,
          revisionId: targetStory.currentRevisionId,
          expectedVersion: targetStory.version as number,
          chapterId: id,
          title: "",
        });
        this.setData({ saving: false });
        await this.refresh();
        await this.openChapter({ currentTarget: { dataset: { id } } });
        this.setData({ saveNotice: "已新开" + label + "，可以直接写下你的内容。" });
      } catch (error) {
        this.setData({ saving: false, saveNotice: error instanceof Error ? error.message : "新建章节失败，请重试" });
      }
      return;
    }
    if (await this.saveChapters(chapters, "新开" + label)) {
      await this.openChapter({ currentTarget: { dataset: { id } } });
      this.setData({ saveNotice: "已新开" + label + (memoryIds.length ? "，已把 " + memoryIds.length + " 条记忆图文加入正文" : "") + "。" });
    }
  },
  async prepareChapterManagement(): Promise<boolean> {
    if (!this.canLeaveEditor(true)) return false;
    if ((this.articlePending || this.articleSaving || this.articleAttempt) && !await this.finishArticleNavigation()) return false;
    if ((this.data.editing || this.editSave) && !await this.finishEditing()) {
      if (!this.backupEdits()) return false;
      this.setData({ editing: false });
      try { await this.refresh(); }
      catch (error) {
        this.setData({ editing: true, saveNotice: error instanceof Error ? error.message : '无法读取新版，草稿仍保留，请重试' });
        return false;
      }
    }
    if (this.chapterBaselineStale) {
      try {
        await this.refresh();
        if (this.unloaded) return false;
        this.chapterBaselineStale = false;
      } catch (error) {
        this.setData({ saveNotice: error instanceof Error ? error.message : '无法读取新版，草稿仍保留，请重试' });
        return false;
      }
    }
    return this.canLeaveEditor();
  },
  chooseChapterFor(event: { currentTarget: { dataset: { id: string } } }) {
    if (this.canLeaveEditor()) this.setData({ panel: "assign", assignMemoryId: event.currentTarget.dataset.id });
  },
  async assignTo(event: { currentTarget: { dataset: { id: string } } }) {
    const memoryId = this.data.assignMemoryId;
    const target = event.currentTarget.dataset.id;
    if (!memoryId) return;
    const memory = this.memories.find(item => item.id === memoryId);
    if (!memory) { this.setData({ saveNotice: "这段记忆已经不存在，请重新打开书稿" }); return; }
    let chapters: ManuscriptChapter[];
    try {
      chapters = target === "new" ? addChapter(this.chapters) : this.chapters;
      const chapterId = target === "new" ? chapters[chapters.length - 1].id : target;
      chapters = placeMemoryInChapter(chapters, memory, chapterId);
    } catch (error) {
      this.setData({ saveNotice: error instanceof Error ? error.message : "无法调整章节" });
      return;
    }
    const index = target === "new" ? chapters.length - 1 : chapters.findIndex(chapter => chapter.id === target);
    if (await this.saveChapters(chapters, "调整章节")) {
      this.setData({ panel: "", assignMemoryId: "", saveNotice: "已放进" + chapterLabel(index + 1) + "，图文已加入正文，可以继续编辑。" });
    }
  },
  async addToChapter(event: { currentTarget: { dataset: { id: string } } }) {
    const memory = this.memories.find(item => item.id === event.currentTarget.dataset.id);
    if (!memory) { this.setData({ saveNotice: "这段记忆已经不存在，请重新打开书稿" }); return; }
    if (await this.saveChapters(placeMemoryInChapter(this.chapters, memory, this.activeChapterId), "调整章节")) {
      this.setData({ saveNotice: "图文已加入本章，可以继续编辑；点图片可移除。" });
    }
  },
  async removeFromChapter(event: { currentTarget: { dataset: { id: string } } }) {
    if (!this.activeChapterId) return;
    await this.saveChapters(removeMemoryFromChapter(this.chapters, event.currentTarget.dataset.id, this.activeChapterId), "调整章节");
  },
  async moveActiveChapter(offset: number) {
    const chapters = moveChapter(this.chapters, this.activeChapterId, offset);
    if (JSON.stringify(chapters.map(chapter => chapter.id)) === JSON.stringify(this.chapters.map(chapter => chapter.id))) return;
    await this.saveChapters(chapters, "调整章节顺序");
  },
  deleteChapterFromContents(event: WechatMiniprogram.TouchEvent) {
    const id = String(event.currentTarget.dataset.id || "");
    this.suppressChapterOpen = false;
    if (id) void this.deleteChapterById(id);
  },
  deleteActiveChapter() { return this.deleteChapterById(this.activeChapterId); },
  deleteChapterById(chapterId: string) {
    return new Promise<void>(resolve => {
      let chapters: ManuscriptChapter[];
      const index = this.chapters.findIndex(chapter => chapter.id === chapterId);
      if (index < 0) { resolve(); return; }
      const label = chapterLabel(index + 1);
      try { chapters = removeChapter(this.chapters, chapterId); } catch (error) {
        this.setData({ saveNotice: error instanceof Error ? error.message : "无法删除这一章" });
        resolve();
        return;
      }
      wx.showModal({
        title: "删除" + label + "？",
        content: "会保存为一个新版本。这一章可以从历史版本恢复，里面的记忆会回到「还没放进书稿」；原始记忆和其他章节都不会删除。",
        success: async result => {
          if (result.confirm && await this.saveChapters(chapters, "删除" + label)) {
            this.setData({ view: "contents", swipeOpenChapterId: "", saveNotice: "这一章已从新版本移除，历史版本仍可恢复。" });
          }
          resolve();
        },
        fail: () => resolve(),
      });
    });
  },
  async saveVersion() {
    if (!this.data.draft || this.data.editing) return;
    const name = this.data.versionName.trim() || "第 " + (this.data.history.filter(item => item.kind !== "draft").length + 1) + " 版";
    if (await this.persist(this.data.draft, this.sourceFingerprint, "version", name)) this.setData({ versionName: "", panel: "" });
  },
  async previewHistory(event: { currentTarget: { dataset: { id: string } } }) {
    const entry = this.data.history.find(item => item.id === event.currentTarget.dataset.id);
    if (!entry) return;
    const requestId=++this.revisionRequestId, historyRequestId=this.historyRequestId, storyId=this.data.storyId;
    this.setData({previewVersion:null,previewBlocks:[],previewLayoutPages:[],revisionLoading:true});
    let version: ManuscriptRevision;
    try {
      version = 'draft' in entry ? entry : await loadStoryRevision(storyId,entry.id);
    } catch (error) {
      if (!this.unloaded && requestId===this.revisionRequestId && historyRequestId===this.historyRequestId && this.data.panel==='history')
        this.setData({revisionLoading:false,saveNotice:error instanceof Error ? error.message : '这一版暂时加载失败，请重试'});
      return;
    }
    if (this.unloaded || requestId!==this.revisionRequestId || historyRequestId!==this.historyRequestId || this.data.panel!=='history' || storyId!==this.data.storyId) return;
    this.setData({revisionLoading:false});
    this.setData({ previewVersion: version, previewBlocks: [], previewLayoutPages: [] });
    const previewBlocks = await Promise.all((version.draft.content ?? version.draft.paragraphs.map(text => ({ text }))).map(async item => {
      if (typeof item.text === "string") return displayLines([item]);
      if (item.photoId && isStoryImageReference(item.photoId)) {
        const path = this.photoPaths[item.photoId];
        return [path ? { path } : { text: "〔AI 插图暂时无法读取〕" }];
      }
      const path = await readLocalPhoto(item.photoId!);
      return [path ? { path } : { text: "〔照片仅保存在原设备，本机不可用〕" }];
    })).then(groups => groups.flat());
    const previewChapters = version.draft.chapters || [];
    const layoutPhotoPaths: Record<string, string> = {};
    let canUseLayout = previewChapters.length > 0 && previewChapters.every(chapter => Boolean(chapter.layout));
    for (const chapter of previewChapters) {
      for (const modulePhotoId of chapterPhotoIds(chapter)) {
        const path = isStoryImageReference(modulePhotoId) ? this.photoPaths[modulePhotoId] : await readLocalPhoto(modulePhotoId);
        if (path) layoutPhotoPaths[modulePhotoId] = path;
        else canUseLayout = false;
      }
    }
    if (previewChapters.some(chapter => chapter.layout?.pages.some(page => page.modules.some(module => module.kind === "image")))) {
      for (const chapter of previewChapters) {
        for (const page of chapter.layout?.pages || []) for (const module of page.modules) {
          if (module.kind !== "image") continue;
          const photoId = chapter.packageAssets?.[module.assetId]?.photoId ?? chapter.content.find(item => item.photoId?.endsWith(module.assetId.slice(6)))?.photoId;
          if (!photoId || !layoutPhotoPaths[photoId]) canUseLayout = false;
        }
      }
    }
    const previewLayoutPages = canUseLayout ? previewChapters.flatMap(chapter => chapterLayoutView(chapter, Math.max(1, (this.windowWidth || 375) - 32), layoutPhotoPaths)) : [];
    if (!this.unloaded && requestId === this.revisionRequestId && historyRequestId === this.historyRequestId &&
        this.data.panel === "history" && storyId === this.data.storyId && this.data.previewVersion?.id === version.id) {
      this.setData({ previewBlocks, previewLayoutPages });
    }
  },
  restoreVersion() {
    const version = this.data.previewVersion;
    if (!version || !this.canLeaveEditor()) return;
    wx.showModal({ title: "恢复这一版？", content: "会另存为一个新版本，当前稿和其他历史都保留。", success: result => {
      if (result.confirm) void this.persist(version.draft, version.sourceFingerprint, "restore", "恢复：" + version.label);
    } });
  },
  /** AI organizing: step 1 choose memories, step 2 choose a chapter. Defaults follow where the user is. */
  showOrganize() {
    this.clearMemoryConnection();
    if (this.data.protectedCopy) { this.setData({ saveNotice: "亲友原文不能整篇改写，请使用“补充我的经历”。" }); return; }
    const visibleChapters = this.visibleChapters();
    const active = this.data.view === "chapter" ? visibleChapters.find(chapter => chapter.id === this.activeChapterId) : undefined;
    const known = new Set(this.memories.map(memory => memory.id));
    this.organizeSelection = unassignedMemoryIds(this.chapters, [...known]);
    const where = new Map<string, string>();
    visibleChapters.forEach((chapter, index) => chapter.memoryIds.forEach(id => where.set(id,
      [where.get(id), chapterLabel(index + 1)].filter(Boolean).join("、"))));
    this.setData({
      panel: "organize", organizeTarget: active ? active.id : "new",
      organizeCount: this.organizeSelection.length,
      organizeRows: this.organizeMemories.map(memory => ({ ...memoryRow(memory), where: where.has(memory.id) ? "已用于" + where.get(memory.id) : "还没放进", checked: this.organizeSelection.includes(memory.id) })),
    });
    this.updateOrganizeTarget(this.data.organizeTarget);
  },
  async onOrganizeBook(event: { detail: { value: string } }) {
    if (this.data.connectionSaving || this.data.generating || this.data.saving || this.data.switchingBook) return;
    const selected = this.data.organizeBooks.find(item => item.id === event.detail.value);
    if (!selected) return;
    this.clearMemoryConnection();
    const previous = { key: this.requestedStoryKey, title: this.requestedStoryTitle, memberId: this.requestedMemberId };
    this.setData({ switchingBook: true, saveNotice: "" });
    this.openOrganizeOnLoad = true;
    this.requestedStoryExplicit = true;
    this.requestedStoryKey = selected.id;
    this.requestedStoryTitle = selected.title;
    this.requestedMemberId = selected.memberId;
    this.requestedMemoryIds = this.organizeSelection.length ? [...this.organizeSelection] : [...selected.memoryIds];
    this.organizeCandidate = undefined;
    try { await this.refresh(); } catch (error) {
      this.requestedStoryKey = previous.key;
      this.requestedStoryTitle = previous.title;
      this.requestedMemberId = previous.memberId;
      this.requestedMemoryIds = [];
      this.openOrganizeOnLoad = false;
      this.setData({ saveNotice: error instanceof Error ? error.message : "加载失败" });
    } finally { this.setData({ switchingBook: false }); }
  },
  onPreviewText(event: WechatMiniprogram.Input) {
    if (this.data.saving || this.data.confirmingOrganize) return;
    this.setData({
      previewText: event.detail.value,
      previewAiLabel: this.data.previewAiLabel ? "文字 AI 生成 · 已由你修改" : "",
    });
  },
  onPreviewTitle(event: WechatMiniprogram.Input) {
    if (this.data.saving || this.data.confirmingOrganize) return;
    this.setData({
      previewTitle: event.detail.value,
      previewAiLabel: this.data.previewAiLabel ? "文字 AI 生成 · 已由你修改" : "",
    });
  },
  onOrganizeMemories(event: { detail: { value: string[] } }) {
    if (this.data.connectionSaving || this.data.generating || this.data.saving || this.data.switchingBook) return;
    this.clearMemoryConnection();
    this.organizeSelection = event.detail.value;
    this.setData({ organizeCount: this.organizeSelection.length, organizeRows: this.data.organizeRows.map(row => ({ ...row, checked: this.organizeSelection.includes(row.id) })) });
  },
  async placeArticleSessionIntoCopy(preferredChapter?: ManuscriptChapter, preferredBlockId = "") {
    const sessionId = this.data.articleSessionId;
    if (!sessionId || !this.data.protectedCopy) return;
    let target = preferredChapter;
    if (!target && this.chapters.length === 1) target = this.chapters[0];
    if (!target && this.chapters.length > 1 && this.chapters.length <= 6) {
      const index = await new Promise<number>(resolve => wx.showActionSheet({
        itemList: this.chapters.map((chapter, i) => `${chapterLabel(i + 1)}${chapter.title ? " · " + chapter.title : ""}`),
        success: result => resolve(result.tapIndex),
        fail: () => resolve(-1),
      }));
      if (index < 0 || this.unloaded) return;
      target = this.chapters[index];
    }
    if (!target) {
      this.setData({ saveNotice: "请先点开要补充的章节，再继续写入" });
      return;
    }
    await this.openChapter({ currentTarget: { dataset: { id: target.id } } });
    if (this.unloaded || !this.data.article || this.data.article.id !== target.id) return;
    const loaded = await WritingSession.open(sessionId, () => {});
    await loaded.session.flush();
    const text = loaded.snapshot?.draftText?.trim() || "";
    if (!loaded.session.canWrite || !text) {
      this.setData({ saveNotice: "文章尚未同步，请回到聊天核对后重试" });
      return;
    }
    const base = this.articlePending || this.data.article!;
    const beforeIds = new Set(base.content.map(block => block.blockId));
    const updated = preferredBlockId
      ? insertArticleTextAfter(base, preferredBlockId, text)
      : appendArticleText(base, text);
    const inserted = updated.content.find(block => !beforeIds.has(block.blockId));
    this.onArticleChange({ detail: { chapter: updated } });
    const ok = await this.flushArticle();
    if (!this.unloaded) {
      if (ok) {
        this.setData({ articleSessionId: "", saveNotice: preferredBlockId ? "已补充在对应段落下方" : "已补充在本章末尾" });
        if (inserted?.blockId) {
          wx.nextTick?.(() => {
            const editor = this.selectComponent?.("#article-editor") as { showBlock?: (id: string) => void } | null;
            editor?.showBlock?.(inserted.blockId);
          });
        }
      } else {
        this.setData({ saveNotice: this.data.articleStatus || "修改已留在本机，请稍后重试保存" });
      }
    }
  },
  updateOrganizeTarget(id: string, preferredBlockId = "") {
    const target = this.chapters.find(chapter => chapter.id === id);
    const points = target ? chapterInsertionPoints(target.content) : [];
    let insertionIndex = Math.max(0, points.length - 1);
    let insertionPoint = "end";
    if (preferredBlockId && target) {
      const blockIndex = target.content.findIndex(item => item.blockId === preferredBlockId);
      if (blockIndex >= 0) {
        let matched = -1;
        points.forEach((point, index) => { if (point.contentIndex === blockIndex) matched = index; });
        if (matched >= 0) {
          insertionIndex = matched;
          insertionPoint = points[matched].id;
        }
      }
    }
    this.setData({ organizeTarget: id, organizeMethod: "insert", insertionPoint: "end", organizeWritingInstruction: "",
      insertionPoints: points, insertionIndex: Math.max(0, points.length - 1),
      ...(insertionPoint !== "end" ? { insertionPoint, insertionIndex } : {}),
      organizeOriginal: target ? target.content.map(item => item.text ?? "\n〔照片或插图，原位置保留〕\n").join("") : "",
    });
  },
  onOrganizeTarget(event: { detail: { value: string } }) {
    if (this.data.connectionSaving || this.data.generating || this.data.saving || this.data.switchingBook) return;
    this.updateOrganizeTarget(event.detail.value);
  },
  onOrganizeMethod(event: { detail: { value: string } }) {
    if (this.data.connectionSaving || this.data.generating || this.data.saving || this.data.switchingBook) return;
    this.setData({ organizeMethod: event.detail.value === "blend" && this.data.writingMode === "creative" ? "blend" : "insert" });
  },
  onOrganizeWritingInstruction(event: WechatMiniprogram.Input) {
    if (this.data.connectionSaving || this.data.generating || this.data.saving || this.data.switchingBook) return;
    this.data.organizeWritingInstruction = event.detail.value;
  },
  onInsertionPoint(event: { detail: { value: string } }) {
    if (this.data.connectionSaving || this.data.generating || this.data.saving || this.data.switchingBook) return;
    const index = Number(event.detail.value);
    const point = this.data.insertionPoints[index];
    if (point) this.setData({ insertionPoint: point.id, insertionIndex: index });
  },
  onInsertionText(event: WechatMiniprogram.Input) {
    if (this.data.saving || this.data.confirmingOrganize) return;
    const insertion = this.organizeCandidate?.insertion;
    if (!insertion) return;
    const text = event.detail.value;
    this.setData({ insertionText: text,
      previewText: text.trim() || insertion.photoIds.length ? insertChapterText(insertion.original, insertion.pointId, text, insertion.photoIds).map(item => item.text ?? "\n〔照片或插图，原位置保留〕\n").join("") : "",
      previewAiLabel: this.data.previewAiLabel ? "含 AI 文字 · 已由你修改" : "",
    });
  },
  clearMemoryConnection() {
    this.connectionEpoch++;
    this.setData({ connection: null, connectionBusy: false, connectionNotice: "" });
  },
  async exploreConnections() {
    if (this.data.connectionBusy || this.data.connectionSaving || this.data.generating || this.data.switchingBook || this.data.writingMode !== "creative") return;
    const epoch = ++this.connectionEpoch;
    const selected = [...this.organizeSelection];
    this.setData({ connectionBusy: true, connection: null, connectionNotice: "正在一起看你选中的记忆…" });
    try {
      const connection = await exploreMemoryConnection(selected);
      if (this.unloaded || epoch !== this.connectionEpoch || this.data.panel !== "organize") return;
      this.setData({ connection, connectionNotice: connection.evidence.length ? "这只是一个可能的线索，由你判断；不会自动写进故事。" : "这几段还没有足够明确的联系，你也可以按自己的想法组合。" });
    } catch (error) {
      if (!this.unloaded && epoch === this.connectionEpoch) this.setData({ connectionNotice: error instanceof Error ? error.message : "暂时没能找到线索，可以直接组合。" });
    } finally { if (!this.unloaded && epoch === this.connectionEpoch) this.setData({ connectionBusy: false }); }
  },
  dismissConnection() {
    this.clearMemoryConnection();
    this.setData({ connectionNotice: "这条线索不会采用。你写下的想法仍保留，也可以直接组合记忆。" });
  },
  onConnectionReflection(event: WechatMiniprogram.Input) {
    if (this.data.connectionSaving) return;
    this.setData({ connectionReflection: event.detail.value });
    if (event.detail.value.trim()) wx.enableAlertBeforeUnload({ message: "你刚写的想法还没保存为记忆。" });
    else if (!this.data.editing) wx.disableAlertBeforeUnload();
  },
  async saveConnectionReflection() {
    if (this.data.connectionSaving || this.data.generating || this.data.switchingBook) return;
    const text = this.data.connectionReflection.trim();
    const storyKey = this.requestedStoryKey;
    this.clearMemoryConnection();
    if (!text || text.length > 500) { this.setData({ connectionNotice: "写下 1—500 字自己的想法，再保存。" }); return; }
    this.setData({ connectionSaving: true });
    try {
      const state = await loadRoomStateRemoteFirst();
      const author = accountOwner(state.members);
      if (!author) throw new Error("暂时无法确认记忆的主人，请重新打开。");
      if (!this.connectionDraft) this.connectionDraft = createContribution({authorMemberId:author.id, authorName:author.name, relation:author.relation,
        text, title:"看着几段记忆想到的事", memoryType:"note", scope:"personal", visibility:"private", sharedWithMemberIds:[], relatedMemberIds:[]});
      if (this.connectionDraft.authorMemberId !== author.id) throw new Error("记忆主人已经变化，请重新打开后核对保存结果。");
      if (this.connectionDraft.text !== text) throw new Error("上次补充尚未确认保存，请先保留原输入并重试核对，避免重复保存。");
      const draft = this.connectionDraft;
      const existing = state.contributions.find(memory => memory.id === draft.id);
      if (existing && (existing.deletedAt || existing.text !== draft.text || existing.authorMemberId !== draft.authorMemberId)) throw new Error("这段补充已有变化，请在记忆列表核对。");
      const saved = existing ? state : await appendContributionRemoteFirst(draft);
      const confirmed = memoryPool(saved.contributions).find(memory => memory.id === draft.id);
      if (!confirmed || confirmed.text !== draft.text) throw new Error("补充尚未确认保存，可以保留原输入再试一次。");
      this.connectionDraft = undefined;
      if (!this.data.editing) wx.disableAlertBeforeUnload();
      if (this.unloaded) return;
      if (storyKey !== this.requestedStoryKey) { this.setData({ connectionReflection: "", connectionNotice: "已存为独立记忆，可在记忆列表查看。" }); return; }
      this.organizeMemories = [...this.organizeMemories.filter(memory => memory.id !== confirmed.id), confirmed];
      this.organizeSelection = [...new Set([...this.organizeSelection, confirmed.id])];
      this.setData({ connectionReflection: "", connection: null, connectionNotice: "已存为一段独立记忆，并勾选到这次组合中。下一步预览后才会写进故事。",
        organizeCount:this.organizeSelection.length,
        organizeRows:[...this.data.organizeRows.filter(row => row.id !== confirmed.id), {...memoryRow(confirmed), where:"独立记忆", checked:true}] });
    } catch (error) {
      if (!this.unloaded) this.setData({ connectionNotice: error instanceof Error ? error.message : "补充未确认保存，请保留输入重试。" });
    } finally { if (!this.unloaded) this.setData({ connectionSaving:false }); }
  },
  async showMemoryPreviewPhotos(photoIds: string[]) {
    const ids = [...new Set(photoIds)];
    const photos = await readLocalPhotos(ids);
    if (this.unloaded) return;
    this.setData({ memoryPreviewPhotos: ids.map(id => ({ id, path: photos.photoPaths[id] || "", ai: isStoryImageReference(id) })) });
  },
  async runOrganize() {
    if (this.data.connectionSaving) return;
    if (this.data.connectionReflection.trim()) { this.setData({ connectionNotice: "你还有没保存的想法。先存为独立记忆，或清空输入后继续。" }); return; }
    this.connectionEpoch++;
    if (this.data.generating || this.data.saving || this.data.editing || this.data.switchingBook) return;
    if (this.data.protectedCopy) return;
    const memoryIds = this.organizeSelection.filter(id => this.organizeMemories.some(memory => memory.id === id));
    if (!memoryIds.length) { this.setData({ saveNotice: "先勾选要整理的记忆" }); return; }
    const target = this.chapters.find(chapter => chapter.id === this.data.organizeTarget);
    const inserting = Boolean(target && (this.data.articleSessionId || this.data.organizeMethod === "insert"));
    if (target && !inserting && plainText(target.content).length > 4000) { this.setData({ saveNotice: "这一章较长，请新开一章整理，避免遗漏已有正文" }); return; }
    if (!inserting && target?.handEdited && plainText(target.content).trim() && !await this.confirm("这一章你亲手改过",
      "AI 会重写这一章的正文，照片保留。原来的文字在历史版本里能找回，整理完也可以马上撤回。继续吗？")) return;
    this.setData({ generating: true, memoryPreviewPhotos: [], saveNotice: "正在整理，请稍候…" });
    try {
      const loadedArticle = this.data.articleSessionId ? await WritingSession.open(this.data.articleSessionId,()=>{}) : undefined;
      if (loadedArticle) await loadedArticle.session.flush();
      if (loadedArticle && (!loadedArticle.session.canWrite || !loadedArticle.snapshot?.draftText.trim())) throw new Error("文章尚未同步，请回到聊天核对后重试");
      const article = loadedArticle?.snapshot;
      if (article && (memoryIds.length !== 1 || memoryIds[0] !== loadedArticle!.session.rootMemoryId)) throw new Error("文章来源已变动，请回到聊天重新打开");
      // 全量 state 在数据增长后会超过云函数响应上限；放记忆/文章只需当前书稿与记忆。
      let state = await loadRoomStateRemoteFirst({view:"home"});
      let story = this.data.storyId ? activeStory(state, this.data.storyId) : undefined;
      if (story?.sourcePolicyRequired) throw new Error("亲友原文不能整篇改写，请使用“补充我的经历”。");
      // Only the explicit preview action attaches selected sources. Merely choosing a book never writes.
      if (story && memoryIds.some(id => !story!.memoryIds.includes(id))) {
        state = await linkStoryMemories(story, memoryIds, undefined, {view:"home"});
        story = activeStory(state, story.id);
        this.story = story;
      }
      const member = state.members.find(item => item.id === this.data.memberId && isRecordingProfile(item));
      if (!member) throw new Error("这本书已不可用");
      const fingerprint = story ? storySourceFingerprint(state, story.id) : personalBookSourceFingerprint(state, member.id);
      if (currentManuscript(state, story?.id || member.id).revisionId !== this.revisionId) throw new Error("正文已有更新，请重新打开章节");
      let aiState = state;
      let selectedMemories = memoryPool(state.contributions).filter(memory => (!story || story.memoryIds.includes(memory.id)) && memoryIds.includes(memory.id));
      if (inserting && target) {
        if (target.pendingRevision?.edits.some(edit => edit.status === "pending")) throw new Error("这一章还有待确认的修改，请先处理完再插入");
        if (selectedMemories.length !== memoryIds.length) throw new Error("所选记忆已变动，请重新选择");
        const insertionText = article ? article.draftText : selectedMemories.map(memory => memory.text.trim()).filter(Boolean).join("\n\n");
        const photoIds = article ? [] : selectedMemories.flatMap(memory => memory.photoIds ?? []);
        const content = insertChapterText(target.content, this.data.insertionPoint, insertionText, photoIds);
        const containsAiText = Boolean(article?.draftOrganizationMode === "cloud-ai" || target.containsAiText || target.generationMode === "cloud-ai" || selectedMemories.some(memory => memoryAiLabel(memory)));
        const chapter: ManuscriptChapter = { ...target, content, containsAiText,
          memoryIds: Array.from(new Set([...target.memoryIds, ...memoryIds])),
          memorySegmentCounts: { ...target.memorySegmentCounts, ...Object.fromEntries(selectedMemories.map(memory => [memory.id, memorySegmentCount(memory)])) },
        };
        const chapters = this.chapters.map(item => item.id === target.id ? chapter : item);
        const label = this.data.chapterRows.find(row => row.id === target.id)?.label || chapterLabel(chapters.findIndex(item => item.id === target.id) + 1);
        this.organizeCandidate = { draft: draftWithChapters(this.data.draft ?? this.newBookBase(), chapters), fingerprint,
          chapterId: target.id, label, notice: article ? "文章已写入，原章节和原始记忆保留。" : "记忆的文字和配图已一起写入，原章节图片位置保留。可以继续编辑文字，点图片可移除；换图请用顶部照片入口。", revisionId: this.revisionId,
          insertion: { original: target.content.map(item => ({ ...item })), pointId: this.data.insertionPoint, photoIds },
        };
        this.setData({ panel: "organize-preview", previewInsertion: true, insertionText,
          previewTitle: target.title, previewText: content.map(item => item.text ?? "\n〔照片或插图，原位置保留〕\n").join(""),
          previewAiLabel: containsAiText ? "含 AI 文字" : "", saveNotice: article ? "尚未写入。确认后插入文章，保留章节原文。" : "尚未写入。记忆的配图也会一起带入，写入后可以修改图文。" });
        await this.showMemoryPreviewPhotos(photoIds);
        return;
      }
      if (article) {
        if (selectedMemories.length !== memoryIds.length) throw new Error("文章来源已变动，请重新打开");
        const organized: BiographyDraft = {title:article.draftTitle,paragraphs:[article.draftText],sourceCount:memoryIds.length,
          generatedAt:new Date().toISOString(),generationMode:article.draftOrganizationMode};
        const {chapters,chapterId} = applyOrganized(this.chapters,"new",organized,memoryIds,[]);
        const label = chapterLabel(chapters.length);
        this.organizeCandidate = {draft:draftWithChapters(this.data.draft ?? this.newBookBase(),chapters),fingerprint,chapterId,label,
          notice:"已使用聊天中完成的文章，原始记忆保留。",revisionId:this.revisionId};
        this.setData({panel:"organize-preview",previewInsertion:false,previewTitle:article.draftTitle,previewText:article.draftText,
          previewAiLabel:article.draftOrganizationMode === "cloud-ai" ? "文字 AI 生成" : "",saveNotice:"确认后将文章写入新章节，原始记忆保留。"});
        return;
      }
      if (story?.writingMode === "creative" && usesCloudStorage()) {
        const context = await storyAiContext(story.id, memoryIds);
        if (context.story.id !== story.id || context.story.version !== story.version || context.fingerprint !== fingerprint) throw new Error("故事刚刚更新，请重新整理");
        selectedMemories = context.memories;
        aiState = { ...state, contributions: context.memories };
      }
      const request = { memoryIds, storyId: story?.id, chapterTitle: target?.title ?? "", existingText: target ? plainText(target.content).trim() : "", writingInstruction: this.data.organizeWritingInstruction.trim() };
      const result = !story || story.writingMode === "creative"
        ? await generateBiographyWithStatus(aiState, member, request)
        : { draft: buildLocalChapterDraft(selectedMemories, request.existingText, request.chapterTitle) };
      const { draft: organized, fallbackReason } = result;
      const latest = await loadRoomStateRemoteFirst({view:"home"});
      const latestFingerprint = story ? storySourceFingerprint(latest, story.id) : personalBookSourceFingerprint(latest, member.id);
      if (fingerprint !== latestFingerprint) throw new Error("素材刚刚变了，请重新整理");
      const { chapters, chapterId, keptImageCount } = applyOrganized(this.chapters, target?.id ?? "new", organized, memoryIds, selectedMemories.flatMap(memory => memory.photoIds ?? []));
      const base = { ...(this.data.draft ?? this.newBookBase()), generationMode: organized.generationMode, generatedAt: organized.generatedAt };
      const label = this.data.chapterRows.find(row => row.id === chapterId)?.label || chapterLabel(this.data.chapterRows.length + 1);
      const notice = (story?.writingMode === "objective" ? "已按客观记录模式整理，未调用 AI。" : fallbackReason ? "这次没有用上在线 AI（" + FALLBACK_REASONS[fallbackReason] + "），预览由原话整理。" : "")
        + (keptImageCount ? "保留了 " + keptImageCount + " 张照片或插图。" : "");
      this.organizeCandidate = { draft: draftWithChapters(base, chapters), fingerprint, chapterId, label, notice, revisionId: this.revisionId };
      const chapter = chapters.find(item => item.id === chapterId)!;
      this.setData({
        panel: "organize-preview", previewInsertion: false,
        previewTitle: chapter.title,
        previewText: plainText(chapter.content),
        previewAiLabel: organized.generationMode === "cloud-ai" ? "文字 AI 生成" : "",
        saveNotice: notice + "尚未写入，记忆的配图会一起带入，写入后可以修改图文。",
      });
      await this.showMemoryPreviewPhotos(selectedMemories.flatMap(memory => memory.photoIds ?? []));
    } catch (error) {
      this.setData({ saveNotice: error instanceof Error ? error.message : "整理失败，请重试" });
    } finally { if (this.data.generating) this.setData({ generating: false }); }
  },
  async confirmOrganize() {
    const candidate = this.organizeCandidate;
    if (!candidate || this.data.saving || this.data.generating || this.data.confirmingOrganize) return;
    if (!this.data.previewText.trim()) { this.setData({ saveNotice: "正文不能为空" }); return; }
    this.setData({ confirmingOrganize: true, saveNotice: "正在核对最新版本并写入…" });
    try {
      const state = await loadRoomStateRemoteFirst({view:"home"});
      const currentFingerprint = this.data.storyId ? storySourceFingerprint(state, this.data.storyId) : personalBookSourceFingerprint(state, this.data.memberId);
      const bookId = this.data.storyId || this.data.memberId;
      if (candidate.fingerprint !== currentFingerprint
        || currentManuscript(state, bookId).revisionId !== candidate.revisionId) throw new Error("素材或正文已有更新，请返回重新整理");
      const before = this.data.draft ? { draft: this.data.draft, fingerprint: this.sourceFingerprint } : undefined;
      const chapters = candidate.draft.chapters!;
      const chapter = chapters.find(item => item.id === candidate.chapterId)!;
      const content = candidate.insertion
        ? insertChapterText(candidate.insertion.original, candidate.insertion.pointId, this.data.insertionText, candidate.insertion.photoIds)
        : [{ text: this.data.previewText.trim() + "\n" }, ...chapter.content.filter(item => item.photoId)];
      const next = draftWithChapters(candidate.draft, updateChapter(chapters, chapter.id, { title: this.data.previewTitle, content }));
      if (await this.persist(next, candidate.fingerprint, "version", (this.data.articleSessionId ? "写入文章到" : candidate.insertion ? "插入记忆到" : "AI 整理") + candidate.label)) {
        this.organizeCandidate = undefined;
        this.setData({articleSessionId:""});
        this.undoState = before;
        this.openChapter({ currentTarget: { dataset: { id: candidate.chapterId } } });
        this.setData({ canUndo: !!before, saveNotice: "已写入" + candidate.label + "。" + candidate.notice });
      }
    } catch (error) { this.setData({ saveNotice: error instanceof Error ? error.message : "写入失败，请重试" }); }
    finally { this.setData({ confirmingOrganize: false }); }
  },
  async undoOrganize() {
    const undo = this.undoState;
    if (!undo || !this.data.canUndo || !this.canLeaveEditor()) return;
    if (await this.persist(undo.draft, undo.fingerprint, "restore", "撤回 AI 整理")) {
      this.undoState = undefined;
      this.setData({ saveNotice: "已撤回，回到整理前的样子。整理后的那一版仍在历史版本里。" });
    }
  },
  startInterview() {
    const params = ["storyId=" + encodeURIComponent(this.data.storyId || "")];
    if (this.data.view === "chapter" && this.activeChapterId) {
      params.push("chapterId=" + encodeURIComponent(this.activeChapterId));
      const chapter = this.chapters.find(item => item.id === this.activeChapterId);
      if (chapter?.title) params.push("chapterTitle=" + encodeURIComponent(chapter.title));
    }
    wx.navigateTo({ url: "/pages/interview/interview?" + params.join("&") });
  },
  /** Pictures are drawn from the saved chapter; selectTool has already refused to leave unsaved edits. */
  openImages(purpose?: "illustration" | "backdrop", selection?: { blockId: string; text: string }) {
    const chapterId = this.data.view === "chapter" ? this.activeChapterId : "";
    const query = [
      this.data.storyId ? "storyId=" + encodeURIComponent(this.data.storyId) : "",
      !this.data.storyId && this.data.memberId ? "memberId=" + encodeURIComponent(this.data.memberId) : "",
      chapterId ? "chapterId=" + encodeURIComponent(chapterId) : "",
      purpose ? "purpose=" + purpose : "",
    ].filter(Boolean).join("&");
    wx.navigateTo({
      url: "/pages/story-images/story-images" + (query ? "?" + query : ""),
      success: result => { if (selection) result.eventChannel.emit('selectedText', { ...selection, generate: true }); },
      events: {
        insertStoryImage: (image: { imageId: string; chapterId: string; url: string }) => {
          this.pendingStoryImage = image;
        },
      },
    });
  },
  /** Audio works are always built from the last saved story revision, never the live editor buffer. */
  openAudioStory() {
    if (!this.data.storyId || !this.data.savedRevisionId || !this.activeChapterId) {
      wx.showToast({ title: "请先保存这一章，再制作有声书", icon: "none" });
      return;
    }
    wx.navigateTo({ url: audioCreatePath({ storyId: this.data.storyId, revisionId: this.data.savedRevisionId, chapterId: this.activeChapterId }) });
  },
  async goHome() {
    if (this.bookSyncing) await this.bookSyncing;
    if ((this.articlePending || this.articleSaving || this.articleAttempt) && !await this.finishArticleNavigation()) return;
    if ((this.data.editing || this.editSave) && !await this.finishEditing(true)) return;
    if (!this.canLeaveEditor(true)) return;
    if (this.data.editing && !this.backupEdits("contents")) return;
    if (this.data.editing) this.setData({view:"contents"});
    const previous = typeof getCurrentPages === "function" ? getCurrentPages().slice(-2)[0] : undefined;
    if (previous && ["pages/index/index", "pages/stories/stories"].includes(previous.route)) {
      wx.navigateBack();
    } else wx.reLaunch({ url: "/pages/index/index" });
  },
  onShareAppMessage(event: WechatMiniprogram.Page.IShareAppMessageOption): { title: string; path: string } {
    return { title: "拾光家忆｜把重要的故事慢慢写下来", path: "/pages/index/index" };
  },
  onShareTimeline() { return { title: "拾光家忆｜把重要的故事慢慢写下来" }; },
});
