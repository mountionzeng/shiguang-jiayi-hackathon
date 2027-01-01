import { receivedBookId, saveMailboxBook } from "../../../../services/mailboxShelfCopy";
import { mailboxBookPath, mailboxReceiptId, mailboxShareToken, markBookUpdateRead, matchesReceivedBook, sharedBookCoverUrl, type BookSourceVersion } from "../../../../services/bookFilm";
type CollaborationUpdate = { authorName: string; savedAt: string; joined: boolean; changes: Array<{ kind: string; names?: string[] }>;
  /** 网页侧按事实生成的摘要，例如「小陈缩短了第 2 镜」；缺省时回落到本地拼的写法。 */
  summary?: string; contentTypes?: Array<"text" | "video" | "subtitle" | "audio" | "image"> };
type VideoChange = {
  id: string;
  shotNo?: number;
  startMs: number;
  endMs: number;
  change: "added" | "updated" | "removed";
  /** 网页侧给的事实摘要与可执行性；已有字段缺省时按原样显示，不禁用。 */
  summary?: string;
  canPreview?: boolean;
  canAdopt?: boolean;
  adoptUnavailableReason?: string;
};
type VideoTrack = { id: string; authorName: string; clips: VideoChange[] };
type VideoReview = { joined: boolean; tracks: Array<Omit<VideoTrack, "clips"> & {
  clips: Array<VideoChange & { label: string; time: string }>;
}> };
const changeLabels = { added: "新增", updated: "修改", removed: "移除" };
/** 只文字授权时列表要能说清改的是哪一类内容。 */
const labelOfType: Record<string, string> = { text: "文字", video: "视频", subtitle: "字幕", audio: "声音", image: "图片" };
function clipTime(ms: number) {
  const tenths = Math.round(ms / 100);
  const minutes = Math.floor(tenths / 600);
  return `${minutes}:${(tenths % 600 / 10).toFixed(1).padStart(4, "0")}`;
}
type NativeDocument = {
  id: string;
  title: string;
  coverUrl?: string;
  mine: boolean;
  canSave?: boolean;
  chapters: Array<{ title: string; text: string }>;
  images: string[];
  media: Array<{ kind: "video" | "audio"; label: string; url: string; finished?: boolean }>;
  desktopEditUrl?: string;
  collaborationShared?: boolean;
  updates?: Array<CollaborationUpdate & { summary: string; detail: string; types: string[] }>;
  shared: boolean;
  filmShared?: boolean;
  sourceVersion?: BookSourceVersion;
};
async function call(action: string, input: Record<string, unknown> = {}) {
  const response = await wx.cloud.callFunction({
    name: "drinkingTimeBridge",
    data: { action, ...input },
  }).catch(() => {
    throw new Error("网页故事暂时无法读取，请稍后重试。");
  });
  const result = response.result as any;
  if (!result || result.error || result.ok === false)
    throw new Error("网页故事暂时无法读取，请稍后重试。");
  return result;
}
Page({
  data: {
    busy: false,
    error: "",
    code: "",
    preview: null as { title: string } | null,
    document: null as NativeDocument | null,
    stories: [] as Array<{ id: string; title: string }>,
    shareToken: "",
    shareCoverUrl: "",
    sharedToken: "",
    receiptId: "",
    savedBookId: "",
    showLinkedSource: false,
    film: null as NativeDocument["media"][number] | null,
    otherMedia: [] as NativeDocument["media"],
    videoReview: null as VideoReview | null,
    videoReviewSync: "" as "" | "loading" | "ready" | "failed",
    clipPlayer: null as { thread: string; clip: string; url: string; error: string } | null,
  },
  run: 0,
  clipRun: 0,
  alive: true,
  lastScene: "",
  onLoad(query: Record<string, string>) {
    this.alive = true;
    this.run++;
    this.setData({
      busy: false,
      error: "",
      preview: null,
      document: null,
      shareToken: "",
      shareCoverUrl: "",
      sharedToken: "",
      receiptId: "",
      savedBookId: "",
      showLinkedSource: false,
      film: null,
      otherMedia: [],
      videoReview: null,
      videoReviewSync: "",
      clipPlayer: null,
      code: "",
    });
    wx.hideShareMenu({ menus: ["shareAppMessage", "shareTimeline"] });
    if (receivedBookId(query.savedBookId || "")) {
      const showLinkedSource = query.view === "source";
      this.setData({ savedBookId: query.savedBookId, showLinkedSource });
      if (showLinkedSource) wx.setNavigationBarTitle?.({ title: "好友更新" });
      void this.refresh();
      return;
    }
    let scene = "";
    try {
      scene = decodeURIComponent(query.scene || "");
    } catch {}
    this.lastScene = scene;
    // Internal navigation must not replay the QR used to launch the app earlier.
    if (!scene) {
      const enter = wx.getEnterOptionsSync?.();
      if (enter?.path === "packages/web-mailbox/pages/index/index") {
        try {
          this.lastScene = decodeURIComponent(enter.query?.scene || "");
        } catch {}
      }
    }
    if (/^wm_[A-F0-9]{28}$/.test(scene)) this.setData({ code: scene.slice(3) });
    if (mailboxReceiptId(query.id)) {
      if (mailboxShareToken(query.token))
        this.setData({ sharedToken: query.token });
      void this.read(query.id);
      return;
    }
    void this.refresh();
  },
  onShow() {
    const enter = wx.getEnterOptionsSync?.();
    if (
      !this.data.savedBookId &&
      enter?.path === "packages/web-mailbox/pages/index/index" &&
      enter.query?.scene
    ) {
      let scene = "";
      try {
        scene = decodeURIComponent(enter.query.scene);
      } catch {}
      if (scene && scene !== this.lastScene) { this.onLoad(enter.query); return; }
    }
    if (this.data.document) void this.refresh();
  },
  onUnload() {
    this.alive = false;
    this.run++;
  },
  async perform(work: (current: () => boolean) => Promise<void>) {
    if (this.data.busy) return;
    const run = ++this.run,
      current = () => this.alive && run === this.run;
    this.setData({ busy: true, error: "" });
    try {
      await work(current);
    } catch (error) {
      if (current())
        this.setData({
          error:
            error instanceof Error ? error.message : "暂时无法读取，请重试。",
        });
    } finally {
      if (current()) this.setData({ busy: false });
    }
  },
  showDocument(document: NativeDocument) {
    const film = document.media?.find(item => item.kind === "video" && item.finished) ?? null;
    const same = this.data.document?.id === document.id;
    const updates = same ? this.data.document?.updates : undefined;
    const collaboration = Boolean(document.collaborationShared || document.desktopEditUrl);
    this.clipRun++;
    this.setData({ document: { ...document, updates }, film,
      otherMedia: (document.media ?? []).filter(item => item !== film),
      videoReview: same && collaboration ? this.data.videoReview : null,
      videoReviewSync: collaboration ? "loading" : "",
      clipPlayer: null });
    if (collaboration) void this.refreshVideoReview(document.id, this.run);
    if (document.mine && document.shared) void this.refreshUpdates(document.id, this.run);
  },
  async refreshVideoReview(id: string, run: number) {
    const token = this.data.sharedToken;
    const result = await call("mailboxVideoReview", { id, ...(token ? { token } : {}) }).catch(() => null);
    if (!this.alive || this.run !== run || this.data.document?.id !== id) return;
    if (!Array.isArray(result?.tracks) || typeof result.joined !== "boolean") {
      this.setData({ videoReviewSync: "failed" });
      return;
    }
    const tracks = (result.tracks as VideoTrack[]).map(track => ({
      ...track,
      clips: track.clips.map(clip => ({
        ...clip,
        // 网页侧给的事实摘要优先（例如「缩短了第 2 镜」），没给才回落到分类词。
        label: clip.summary || (changeLabels[clip.change] + (clip.shotNo ? `第 ${clip.shotNo} 镜` : "视频片段")),
        time: `${clipTime(clip.startMs)}–${clipTime(clip.endMs)}`,
        // 能不能预览/采用以服务端为准；字段缺省时保持原行为，不凭空禁用。
        canPreview: clip.canPreview !== false,
        canAdopt: clip.canAdopt !== false,
        adoptNote: clip.canAdopt === false ? (clip.adoptUnavailableReason || "这段暂不能在手机上采用。") : "",
      })),
    }));
    this.setData({ videoReview: { joined: result.joined, tracks }, videoReviewSync: "ready" });
  },
  async openCollaborationClip(event: WechatMiniprogram.TouchEvent) {
    const { thread, clip } = event.currentTarget.dataset;
    const id = this.data.document?.id;
    const listed = this.data.videoReview?.tracks.find(track => track.id === thread)?.clips.find(item => item.id === clip);
    if (!id || !listed || listed.change === "removed") return;
    const run = this.run, request = ++this.clipRun;
    const token = this.data.sharedToken;
    this.setData({ clipPlayer: { thread, clip, url: "", error: "" } });
    const result = await call("mailboxVideoClip", { id, thread, clip, ...(token ? { token } : {}) }).catch(() => null);
    if (!this.alive || this.run !== run || this.clipRun !== request || this.data.document?.id !== id) return;
    this.setData({ clipPlayer: result?.url ? { thread, clip, url: result.url, error: "" }
      : { thread, clip, url: "", error: result ? "片段已更新或暂不可播放，请重新读取。" : "暂时无法打开片段，请重试。" } });
  },
  collaborationClipError(event: WechatMiniprogram.TouchEvent) {
    const player = this.data.clipPlayer;
    if (player?.url && event.currentTarget.dataset.url === player.url)
      this.setData({ clipPlayer: { ...player, url: "", error: "播放失败，请点片段重试。" } });
  },
  async refreshUpdates(id: string, run: number) {
    const result = await call("mailboxUpdates", { id }).catch(() => null);
    if (!result || !this.alive || this.run !== run || this.data.document?.id !== id) return;
    const labels: Record<string, string> = {
      text: "正文", chapters: "章节", images: "图片", videos: "视频", audio: "声音",
      timelineItems: "剪辑", bookVersions: "书稿版本", chapterVersions: "章节版本",
      videoVersions: "视频版本", exports: "成片", editing: "故事内容",
    };
    const updates = (result.updates as CollaborationUpdate[]).map(update => ({
      ...update,
      // 网页侧已经算出「谁改了什么」就用它；没给才回落到本地拼的分类词。
      summary: update.summary || (update.joined ? "加入了协作" : "更新了版本"),
      detail: [...new Set((update.changes || []).map(change => labels[change.kind]).filter(Boolean))].join("、"),
      // 仅文字授权只回文字；带上内容类型，列表就能说明「只改了文字」。
      types: (update.contentTypes || []).map(kind => labelOfType[kind]).filter(Boolean),
    }));
    this.setData({ document: { ...this.data.document, updates } });
  },
  async refresh() {
    await this.perform(async (current: () => boolean) => {
      if (this.data.savedBookId) {
        const { savedBookId, showLinkedSource } = this.data;
        if (showLinkedSource) this.setData({ document: null, film: null, otherMedia: [] });
        const result = await call("mailboxSavedBook", { storyId: savedBookId, ...(showLinkedSource ? { view: "source" } : {}) });
        if (!current()) return;
        const document = result.document as NativeDocument | undefined;
        if (!matchesReceivedBook(savedBookId, document) || (showLinkedSource && (!document.shared || !document.sourceVersion)))
          throw new Error("暂时无法读取这份好友更新。");
        this.showDocument(document);
        if (showLinkedSource && document.sourceVersion) markBookUpdateRead(savedBookId, document.sourceVersion);
      } else if (this.data.code) {
        const preview = await call("mailboxPreview", { code: this.data.code });
        if (current()) this.setData({ preview });
      } else if (this.data.receiptId || this.data.document?.id) {
        const result = await call("mailboxRead", {
          id: this.data.receiptId || this.data.document!.id,
          ...(this.data.sharedToken ? { token: this.data.sharedToken } : {}),
        });
        if (current()) this.showDocument(result.document);
      } else {
        const result = await call("mailboxList");
        if (current()) this.setData({ stories: result.stories });
      }
    });
  },
  async confirm() {
    const code = this.data.code;
    await this.perform(async (current: () => boolean) => {
      const result = await call("mailboxConfirm", { code });
      if (!current()) return;
      // Persist the receipt id before a subsequent read can fail. A retry never rebinds.
      this.setData({
        code: "",
        preview: null,
        receiptId: result.id,
        document: {
          id: result.id,
          title: "",
          mine: true,
          chapters: [],
          images: [],
          media: [],
          shared: false,
        },
      });
      const read = await call("mailboxRead", { id: result.id });
      if (current()) this.showDocument(read.document);
    });
  },
  async read(id: string) {
    await this.perform(async (current: () => boolean) => {
      this.setData({ receiptId: id });
      const result = await call("mailboxRead", {
        id,
        ...(this.data.sharedToken ? { token: this.data.sharedToken } : {}),
      });
      if (current()) this.showDocument(result.document);
    });
  },
  open(event: WechatMiniprogram.TouchEvent) {
    this.setData({ sharedToken: "", shareToken: "", shareCoverUrl: "", document: null, film: null, otherMedia: [] });
    void this.read(event.currentTarget.dataset.id);
  },
  openBookContents() {
    const id = this.data.document?.id;
    if (!id) return;
    wx.navigateTo({ url: mailboxBookPath(id, this.data.sharedToken) });
  },
  async saveToShelf() {
    const doc = this.data.document;
    if (!doc?.canSave) return;
    await this.perform(async (current: () => boolean) => {
      const storyId = await saveMailboxBook(doc.id, this.data.sharedToken);
      if (current()) await wx.navigateTo({ url: "/pages/book/book?storyId=" + storyId });
    });
  },
  chooseCollaborationAvatar(event: { detail: { avatarUrl?: string } }) {
    const document = this.data.document;
    const filePath = event.detail.avatarUrl;
    if (!filePath || !document || (!document.desktopEditUrl && !document.collaborationShared)) return;
    void this.perform(async (current: () => boolean) => {
      const compressed = await wx.compressImage({ src: filePath, quality: 62, compressedWidth: 128, compressedHeight: 128 });
      const base64 = await new Promise<string>((resolve, reject) => {
        wx.getFileSystemManager().readFile({ filePath: compressed.tempFilePath, encoding: "base64",
          success: result => typeof result.data === "string" ? resolve(result.data) : reject(new Error("无法读取头像。")),
          fail: reject });
      });
      if (!current() || this.data.document?.id !== document.id) return;
      await call("mailboxAvatar", { id: document.id, base64, ...(this.data.sharedToken ? { token: this.data.sharedToken } : {}) });
      if (current()) wx.showToast({ title: "协作头像已保存", icon: "success" });
    });
  },
  copyDesktopEditLink() {
    const url = this.data.document?.desktopEditUrl;
    if (!url || this.data.document?.mine ||
        !/^https:\/\/[^/]+\/collaborate\/[0-9a-f-]{36}\/[a-f0-9]{64}$/.test(url)) return;
    wx.setClipboardData({ data: url });
  },
  prepareShare(event?: WechatMiniprogram.TouchEvent) {
    if (!this.data.document?.mine || this.data.busy) return;
    const collaboration = event?.currentTarget.dataset.mode === "collaboration";
    const scope = this.run,
      id = this.data.document.id;
    wx.showModal({
      title: collaboration ? "邀请一起完成" : "转给微信朋友",
      content: collaboration
        ? "好友可以把这份故事保存到自己的小程序书架并编辑，也可以在电脑加入协作。"
        : "好友可以查看这次分享的故事和成片。",
      confirmText: "准备分享",
      success: (result) => {
        if (
          result.confirm &&
          this.alive &&
          this.run === scope &&
          this.data.document?.id === id
        )
          void this.perform(async (current: () => boolean) => {
            const r = await call("mailboxShare", { id, ...(collaboration ? { collaboration } : {}) });
            if (!current() || this.data.document?.id !== id || !mailboxShareToken(r.token)) return;
            const updated = await call("mailboxRead", { id });
            if (!current() || updated.document?.id !== id || !updated.document.mine || !updated.document.shared) return;
            this.showDocument(updated.document);
            this.setData({ shareToken: r.token, shareCoverUrl: sharedBookCoverUrl(updated.document.coverUrl) });
          });
      },
    });
  },
  async stopSharing() {
    if (!this.data.document?.mine) return;
    await this.perform(async (current: () => boolean) => {
      await call("mailboxRevoke", { id: this.data.document!.id });
      if (!current()) return;
      this.setData({ shareToken: "", shareCoverUrl: "", document: { ...this.data.document!, shared: false } });
      const result = await call("mailboxRead", { id: this.data.document!.id });
      if (current()) this.showDocument(result.document);
    });
  },
  onShareAppMessage() {
    const d = this.data.document;
    return d?.mine && mailboxReceiptId(d.id) && mailboxShareToken(this.data.shareToken)
      ? {
          title: d.title,
          path: mailboxBookPath(d.id, this.data.shareToken),
          imageUrl: this.data.shareCoverUrl || "/assets/illustrations/story-book-cover.png",
        }
      : { title: "拾光家忆", path: "/pages/index/index" };
  },
});
