export {};
type CollaborationUpdate = { authorName: string; savedAt: string; joined: boolean; changes: Array<{ kind: string; names?: string[] }> };
type NativeDocument = {
  id: string;
  title: string;
  mine: boolean;
  chapters: Array<{ title: string; text: string }>;
  images: string[];
  media: Array<{ kind: "video" | "audio"; label: string; url: string; finished?: boolean }>;
  desktopEditUrl?: string;
  updates?: Array<CollaborationUpdate & { summary: string; detail: string }>;
  shared: boolean;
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
    sharedToken: "",
    receiptId: "",
    film: null as NativeDocument["media"][number] | null,
    otherMedia: [] as NativeDocument["media"],
  },
  run: 0,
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
      sharedToken: "",
      receiptId: "",
      film: null,
      otherMedia: [],
      code: "",
    });
    wx.hideShareMenu({ menus: ["shareAppMessage", "shareTimeline"] });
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
    if (query.id && /^[a-f0-9-]{36}$/.test(query.id)) {
      if (query.token && /^[A-Za-z0-9_-]{43}$/.test(query.token))
        this.setData({ sharedToken: query.token });
      void this.read(query.id);
      return;
    }
    void this.refresh();
  },
  onShow() {
    const enter = wx.getEnterOptionsSync?.();
    if (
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
    const updates = this.data.document?.id === document.id ? this.data.document.updates : undefined;
    this.setData({ document: { ...document, updates }, film,
      otherMedia: (document.media ?? []).filter(item => item !== film) });
    if (document.mine && document.shared) void this.refreshUpdates(document.id, this.run);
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
      summary: update.joined ? "加入了协作" : "更新了版本",
      detail: [...new Set(update.changes.map(change => labels[change.kind]).filter(Boolean))].join("、"),
    }));
    this.setData({ document: { ...this.data.document, updates } });
  },
  async refresh() {
    await this.perform(async (current: () => boolean) => {
      if (this.data.code) {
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
    this.setData({ sharedToken: "", shareToken: "", document: null, film: null, otherMedia: [] });
    void this.read(event.currentTarget.dataset.id);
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
        ? "好友可以用自己的微信在电脑加入协作。加入后你能看到好友保存的改动。"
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
            if (!current() || this.data.document?.id !== id) return;
            this.setData({ shareToken: r.token, document: { ...this.data.document!, shared: true } });
            const updated = await call("mailboxRead", { id });
            if (current()) this.showDocument(updated.document);
          });
      },
    });
  },
  async stopSharing() {
    if (!this.data.document?.mine) return;
    await this.perform(async (current: () => boolean) => {
      await call("mailboxRevoke", { id: this.data.document!.id });
      if (!current()) return;
      this.setData({ shareToken: "", document: { ...this.data.document!, shared: false } });
      const result = await call("mailboxRead", { id: this.data.document!.id });
      if (current()) this.showDocument(result.document);
    });
  },
  onShareAppMessage() {
    const d = this.data.document;
    return d?.mine && this.data.shareToken
      ? {
          title: d.title,
          path: `/packages/web-mailbox/pages/index/index?id=${d.id}&token=${this.data.shareToken}`,
        }
      : { title: "拾光家忆", path: "/pages/index/index" };
  },
});
