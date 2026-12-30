import { measurePerformance, startPerformanceMeasure } from '../../../../services/performanceLog';
import { loadSendSnapshot, selectSendText, SendChapter, SendScope, SendSnapshot, SendVersion, takeStagedSendSnapshot } from '../../../../services/bookSend';
import { cachedAccountScope } from '../../../../services/cloudRoomStorage';
import { storyCoverApi } from '../../../../services/storyCoverService';
import { bookExportApi, bookExportSelection, BookExportSelection, BookExportDescriptor } from '../../../../services/bookExport';
import { renderBookImages, removeImageFiles } from '../../services/bookImageRenderer';
import { ImageLayoutMode, ImageFontSize } from '../../services/bookImageLayout';
import { ownedBookVideoPath, readBookFilmState, type BookFilm } from '../../../../services/bookFilm';
import { sharingHome, storySharing, invitationPath } from '../../../../services/storySharing';
import { readSendContext, createWebInvite, revokeWebInvite, type SendContext } from '../../../../services/webShelf';
import { encodeQrPng } from '../../services/qrcode';

const CANVAS_WIDTH = 750;
const saveImageToAlbum = (filePath: string, timeoutMs = 15000) => new Promise<void>((resolve, reject) => {
  let settled = false;
  const finish = (callback: () => void) => { if (settled) return; settled = true; clearTimeout(timer); callback(); };
  const timer = setTimeout(() => finish(() => reject(new Error('相册保存没有响应，请再试一次'))), timeoutMs);
  wx.saveImageToPhotosAlbum({ filePath, success: () => finish(resolve), fail: error => finish(() => reject(error)) });
});
const writeBase64 = (filePath: string, base64: string) => new Promise<void>((resolve, reject) =>
  wx.getFileSystemManager().writeFile({ filePath, data: base64, encoding: 'base64', success: () => resolve(), fail: reject }));
const loadImageInfo = (src: string) => new Promise<WechatMiniprogram.GetImageInfoSuccessCallbackResult>((resolve, reject) =>
  wx.getImageInfo({ src, success: resolve, fail: reject }));
/**
 * 幂等号：同一次「生成网页链接」重试时复用同一个 id，服务端据此返回同一条链接，
 * 不会因为一次超时重发就签出两条。
 *
 * 版本号也进这个号：内容或范围一变就是新的一次请求。服务端按 requestId 存是一次性
 * 交接，同号换了范围会被判冲突；与其拿旧号去撞，不如老老实实签一条新的。
 */
function webInviteRequestId(storyId: string, version: number, scopeKind: string, chapterIds: number[]): string {
  const raw = `${storyId}:${version}:${scopeKind}:${chapterIds.join(',')}`;
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + code, 0x85ebca6b) >>> 0;
  }
  const hex = (value: number, width: number) => (value >>> 0).toString(16).padStart(width, '0');
  const body = hex(h1, 8) + hex(h2, 8) + hex(Math.imul(h1 ^ h2, 0xc2b2ae35) >>> 0, 8) + hex(Date.now() >>> 0, 8);
  // 拼成标准 UUID 形状，服务端按 UUID 校验格式。
  return `${body.slice(0, 8)}-${body.slice(8, 12)}-4${body.slice(13, 16)}-a${body.slice(17, 20)}-${body.slice(20, 32)}`;
}
/** 服务端拒绝的原因码翻成一句人话；认不出来的码也如实说「这次没生成」，不假装成功。 */
function webInviteFailureNotice(code?: string): string {
  switch (code) {
    case 'mode_required': return '网页邀请必须明确是「可编辑」还是「只读」，请重新进入再试。';
    case 'scope_required': return '网页邀请必须明确开放范围，请重新选择章节。';
    case 'approval_required_unsupported': return '网页链接无法做到「必须你确认才能加入」，公开发布请用小程序码。';
    case 'story_not_linked': return '这个故事还没关联到网页端，暂时不能生成网页邀请链接。';
    case 'received_copy_forbidden': return '这是别人分享给你的副本，不能从这里再邀请协作者。';
    case 'web_invite_disabled': return '当前账号暂未开放网页邀请链接，请用上面的小程序码。';
    case 'payload_too_large': return '选中的内容太多，网页链接一次带不下，请少选几章。';
    case 'invalid_scope_combination': return '这个范围组合服务端不接受，请重新选择要开放的章节。';
    case 'invalid_chapter_scope': return '按章节开放时只能带章节，请重新选择。';
    default: return '这次没有生成网页邀请链接，请稍后重试，或改用上面的小程序码。';
  }
}
/**
 * 本地章节编号 → 网页章节号。
 *
 * 网页协作接口只认数字章节号，而本地书稿里的编号有三种来源，能对上号的只有前两种，
 * 绝不按顺序猜一个位置出来：
 *   1. 从网页同步来的章节，本地编号本身就是 `chapter-web-<正整数>`，直接取那个数字。
 *      没有独立章节行的平台发布草稿（如《满城》）网页侧用 40 位摘要标识它，对应
 *      `chapterId: 0`；同步落下来的本地编号可能是 `chapter-web-0`，也可能是那串摘要。
 *   2. 本地编号对不上时，用服务端刚给的 `scopes.chapters[].key` 精确匹配——
 *      同一条键才是同一个位置，同名不算。
 * 任何一条算不出来就整次拒绝：把范围猜大是越权，猜小等于白邀请一趟。
 */
function webChapterIds(
  localIds: string[],
  scopes?: SendContext['scopes'],
): { ok: true; ids: number[] } | { ok: false; reason: string } {
  const byKey = new Map<string, number>();
  for (const chapter of scopes?.chapters || []) {
    if (typeof chapter?.key === 'string' && Number.isSafeInteger(chapter.id) && chapter.id >= 0) byKey.set(chapter.key, chapter.id);
  }
  const ids: number[] = [];
  for (const localId of localIds) {
    const numbered = /^chapter-web-([1-9]\d{0,14})$/.exec(localId);
    if (numbered) { ids.push(Number(numbered[1])); continue; }
    // 平台发布草稿：`chapter-web-0` 或 `chapter-web-<40 位摘要>`，网页侧都是 chapterId 0。
    if (localId === 'chapter-web-0' || /^chapter-web-[a-f0-9]{40}$/.test(localId)) { ids.push(0); continue; }
    const matched = byKey.get(localId);
    if (matched === undefined) return { ok: false, reason: '选中的章节里有网页端对不上号的一条，请重新选择要开放的章节。' };
    ids.push(matched);
  }
  // 网页侧自己会去重排序，这里先排好，方便幂等号稳定。
  return { ok: true, ids: [...new Set(ids)].sort((left, right) => left - right) };
}
function lines(ctx: WechatMiniprogram.CanvasContext, text: string, maxWidth: number) {
  const result: string[] = [];
  for (const paragraph of text.split(/\n/)) {
    let line = '';
    for (const char of paragraph) {
      const next = line + char;
      if (line && ctx.measureText(next).width > maxWidth) { result.push(line); line = char; } else line = next;
    }
    result.push(line || ' ');
  }
  return result;
}
const scopeLabel = (scope: SendScope) => (scope === 'book' ? '整本书' : scope === 'chapters' ? '选中章节' : '精选摘录');

/**
 * 目录、正文、成片共用的唯一发送卡片页。
 * 两档：邀请一起创作（可带码）｜分享展示图（始终无码无链接）。
 * 当前视图只决定预览、初始范围和打开位置，不扩大任何服务端权限——
 * 授权仍由 inviteCreate / bookExportImages 在服务端按账号与版本重新核验。
 */
Page({
  data: {
    loading: false, exportBusy: false, albumSaving: false,
    exportAvailable: false, capabilityKnown: false,
    layout: 'pages' as ImageLayoutMode, fontSize: 32 as ImageFontSize,
    notice: '', title: '', coverUrl: '', coverNotice: '', sourceView: 'contents' as 'contents' | 'chapter',
    mode: 'invite' as 'invite' | 'card',
    scope: 'book' as SendScope, scopeOptions: [] as Array<{ value: SendScope; label: string }>,
    // WXML 不能调用方法，派生状态必须以数据字段暴露给视图。
    effective: 'book' as SendScope, locked: false,
    chapters: [] as Array<SendChapter & { checked: boolean }>, selectedCount: 0, characterCount: 0,
    excerpt: '', useExcerpt: false, excerptTeaser: '', excerptOverflow: false,
    track: 'private' as 'private' | 'public',
    inviteeName: '', relation: '朋友', relationOptions: ['家人', '朋友'],
    inviteBusy: false, inviteNotice: '', shareReady: false,
    webLinkAvailable: false, codeNotice: '', qrImagePath: '',
    // 网页邀请是「另开一路」：一条网页链接 + 它自己的二维码 + 独立的撤销入口。
    webLinkReady: false, webLinkBusy: false, webLinkUrl: '', webLinkQrPath: '', webLinkStale: false,
    familyShareReady: false, familyCardImageUrl: '', familySharePath: '',
    imagePaths: [] as string[], savedIndices: [] as number[], renderProgress: '',
    previewLine: '', previewCaption: '',
    // 成片：只把「准备转发 / 转发」收进同一张卡片，改动正文或口播的编辑仍留在书稿成片区。
    filmAvailable: false, filmBusy: false, filmNotice: '', filmReady: false,
  },
  expected: undefined as SendVersion | undefined,
  snapshot: undefined as SendSnapshot | undefined,
  familyId: '', preparedInvitationAvailable: false, invitationId: '',
  /** 刚签发的那条网页邀请链接：撤销要用它自己的 id 与 ref，不靠外面再查一次。 */
  webInviteId: '', webInviteRef: '',
  /** 服务端核验的网页来源与可用动作；只读，绝不据此自行放开权限。 */
  sendContext: undefined as SendContext | undefined,
  film: undefined as BookFilm | undefined,
  epoch: 0, hidden: true, genEpoch: 0, filmEpoch: 0,
  exportSelection: undefined as BookExportSelection | undefined,
  descriptor: undefined as BookExportDescriptor | undefined,
  renderTask: undefined as Promise<string[]> | undefined,
  albumSaveTimeoutMs: 15000,
  onLoad(options: { storyId?: string; revisionId?: string; version?: string; sourceView?: string; chapterId?: string; excerpt?: string; mode?: string } = {}) {
    const version = Number(options.version);
    if (options.storyId && options.revisionId && Number.isSafeInteger(version) && version >= 1) {
      this.expected = { storyId: options.storyId, revisionId: options.revisionId, version };
    }
    const sourceView = options.sourceView === 'chapter' ? 'chapter' : 'contents';
    const scope: SendScope = sourceView === 'chapter' ? 'chapters' : 'book';
    // 从正文带进来的选中文字只作摘录候选，不自动扩大范围。
    const staged = options.excerpt ? decodeURIComponent(options.excerpt) : '';
    const teaser = Array.from(staged).slice(0, 40).join('');
    this.setData({ sourceView, scope, effective: scope, mode: options.mode === 'card' ? 'card' : 'invite',
      excerpt: staged, useExcerpt: false, excerptTeaser: teaser, excerptOverflow: Array.from(staged).length > Array.from(teaser).length,
      scopeOptions: scopeOptionsFor(sourceView) });
    wx.hideShareMenu();
  },
  onShow() { this.hidden = false; void this.refresh(); },
  onHide() {
    this.hidden = true; this.epoch++; this.genEpoch++; this.snapshot = undefined;
    this.resetImages();
    this.film = undefined; this.filmEpoch++; this.sendContext = undefined;
    this.setData({ loading: false, exportBusy: false, albumSaving: false, locked: false, effective: 'book',
      exportAvailable: false, capabilityKnown: false, title: '', coverUrl: '', coverNotice: '',
      chapters: [], selectedCount: 0, characterCount: 0, inviteBusy: false, inviteNotice: '',
      shareReady: false, qrImagePath: '', codeNotice: '', familyShareReady: false, familyCardImageUrl: '',
      webLinkReady: false, webLinkUrl: '', webLinkQrPath: '', webLinkStale: false,
      webLinkAvailable: false,
      previewLine: '', previewCaption: '', filmAvailable: false, filmBusy: false, filmNotice: '', filmReady: false });
  },
  onUnload() { this.onHide(); this.expected = undefined; },
  async refresh() {
    const epoch = ++this.epoch;
    const finishDisplay = startPerformanceMeasure('book.send-display');
    this.snapshot = undefined; this.film = undefined; this.resetImages();
    this.data.scope = this.data.sourceView === 'chapter' ? 'chapters' : 'book';
    this.setData({ loading: true, locked: true, exportAvailable: false, capabilityKnown: false, notice: '', title: '', coverUrl: '', coverNotice: '',
      chapters: [], selectedCount: 0, characterCount: 0, inviteNotice: '', shareReady: false, qrImagePath: '', codeNotice: '',
      filmAvailable: false, filmBusy: false, filmNotice: '' });
    try {
      if (!this.expected) throw new Error('请从书稿的“发送”重新进入');
      const staged = takeStagedSendSnapshot(this.expected, cachedAccountScope());
      if (staged) this.setData({ title: staged.title, chapters: staged.chapters.map(chapter => ({ ...chapter, checked: false })) }, () => {
        if (!this.hidden && epoch === this.epoch) finishDisplay('ok', { route: 'local' });
      });
      const snapshot = await loadSendSnapshot(this.expected);
      if (this.hidden || epoch !== this.epoch) return;
      if (staged && snapshot.accountScope !== staged.accountScope) throw new Error('账号已切换，请重新进入发送');
      this.snapshot = snapshot;
      this.setData({ title: snapshot.title, chapters: snapshot.chapters.map(chapter => ({ ...chapter, checked: false })) }, () => {
        if (!staged && !this.hidden && epoch === this.epoch) finishDisplay('ok', { route: 'cloud' });
      });
      this.applyDefaultScope();
      void this.checkExportCapability(epoch);
      void this.checkInvitationCapability(epoch);
      void this.resolveSendContext(epoch);
      void this.resolveFilm(epoch);
      if (snapshot.coverImageId) void this.resolveCover(snapshot, epoch);
    } catch (error) {
      if (!this.hidden && epoch === this.epoch) this.setData({ title: '', chapters: [], notice: error instanceof Error ? error.message : '书稿暂时无法读取，请重试' });
    } finally {
      if (!this.hidden && epoch === this.epoch) { this.setData({ loading: false }); this.syncView(); }
    }
  },
  /** 正文进来默认只带当前章；目录进来默认整书。当前视图只影响初始范围。 */
  applyDefaultScope() {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    if (this.data.sourceView === 'chapter' && snapshot.chapters.length > 1) {
      const last = snapshot.chapters[snapshot.chapters.length - 1].id;
      this.setData({ chapters: this.data.chapters.map(chapter => ({ ...chapter, checked: chapter.id === last })) });
    }
    this.updateSelection();
  },
  async resolveCover(snapshot: SendSnapshot, epoch: number) {
    try {
      const url = await storyCoverApi.resolveUrl(snapshot.storyId, snapshot.coverImageId);
      if (!this.hidden && epoch === this.epoch) this.setData({ coverUrl: url, coverNotice: url ? '' : '已有封面暂未读到，可稍后重新加载' });
    } catch {
      if (!this.hidden && epoch === this.epoch) this.setData({ coverNotice: '已有封面暂未读到，可稍后重新加载' });
    }
  },
  chooseMode(event: WechatMiniprogram.TouchEvent) {
    if (this.busy()) return;
    const mode = event.currentTarget.dataset.mode;
    if (mode !== 'invite' && mode !== 'card') return;
    this.resetImages();
    this.syncView({ mode, notice: '', inviteNotice: '', codeNotice: '', previewLine: '', previewCaption: '' });
    this.updateSelection();
  },
  chooseScope(event: WechatMiniprogram.TouchEvent) {
    if (this.data.loading || this.busy()) return;
    const scope = event.currentTarget.dataset.scope as SendScope;
    if (!['book', 'chapters', 'text'].includes(scope)) return;
    this.resetImages();
    this.setData({ scope, notice: '', inviteNotice: '', qrImagePath: '' });
    if (scope === 'text') this.setData({ useExcerpt: true });
    this.updateSelection();
  },
  chooseChapters(event: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
    if (this.data.loading || this.busy()) return;
    const ids = new Set(event.detail.value);
    this.resetImages();
    this.setData({ chapters: this.data.chapters.map(chapter => ({ ...chapter, checked: ids.has(chapter.id) })), notice: '', inviteNotice: '', qrImagePath: '' });
    this.updateSelection();
  },
  toggleExcerpt() {
    if (this.busy() || !this.data.excerpt) return;
    this.resetImages();
    this.setData({ useExcerpt: !this.data.useExcerpt, notice: '', inviteNotice: '', qrImagePath: '' });
    this.updateSelection();
  },
  chooseTrack(event: WechatMiniprogram.TouchEvent) {
    if (this.busy()) return;
    const track = event.currentTarget.dataset.track;
    if (track !== 'private' && track !== 'public') return;
    this.resetImages();
    this.syncView({ track, notice: '', inviteNotice: '', qrImagePath: '' });
    this.updateSelection();
  },
  enterInviteeName(event: WechatMiniprogram.Input) {
    if (this.data.inviteBusy) return;
    this.clearFamilyInvitation();
    this.setData({ inviteeName: event.detail.value });
  },
  enterRelation(event: WechatMiniprogram.Input) { if (!this.data.inviteBusy) this.setData({ relation: event.detail.value }); },
  /** 关系选择既可直接输入，也可点常用chip；chip 与输入框共用同一个字段。 */
  chooseRelation(event: WechatMiniprogram.TouchEvent) {
    if (this.data.inviteBusy) return;
    const value = String(event.currentTarget.dataset.value || '').trim();
    if (!value) return;
    this.setData({ relation: value });
  },
  effectiveScope(): SendScope { return this.data.useExcerpt && this.data.excerpt ? 'text' : this.data.scope; },
  selected(): SendChapter[] {
    if (!this.snapshot) return [];
    const scope = this.effectiveScope();
    if (scope === 'text') {
      const chapter = this.snapshot.chapters.find(item => item.text.includes(this.data.excerpt));
      if (!chapter || !this.data.excerpt.trim()) return [];
      return [{ ...chapter, text: this.data.excerpt, characterCount: Array.from(this.data.excerpt).length }];
    }
    return selectSendText(this.snapshot, { scope, chapterIds: this.data.chapters.filter(chapter => chapter.checked).map(chapter => chapter.id),
      textChapterId: '', text: '' });
  },
  updateSelection() {
    const selected = this.selected();
    const preview = this.previewCopy(selected);
    this.syncView({ selectedCount: selected.length, characterCount: selected.reduce((sum, chapter) => sum + chapter.characterCount, 0),
      ...preview });
  },
  /** 卡片预览只渲染已授权内容；展示图模式绝不出现码或链接。 */
  previewCopy(selected: SendChapter[]) {
    const scope = this.effectiveScope();
    const mode = this.data.mode;
    const line = scope === 'text' && this.data.excerpt ? Array.from(this.data.excerpt).slice(0, 60).join('')
      : selected.length === 1 ? (selected[0].title || '')
        : selected.length ? `共 ${selected.length} 章 · ${selected.reduce((sum, chapter) => sum + chapter.characterCount, 0)} 字` : '';
    const caption = mode === 'card' ? '展示图不带任何邀请码或链接'
      : scope === 'text' ? '摘录不带整章权限，仅作卡片精选'
        : this.data.track === 'public' ? '扫码者须经我确认后才能加入' : '点开卡片即可加入共创';
    return { previewLine: line, previewCaption: caption };
  },
  busy(): boolean { return this.data.exportBusy || this.data.albumSaving || this.data.inviteBusy; },
  /** 视图只读这两个派生字段：加载/导出/邀请进行中一律锁交互，范围切换随时同步给按钮高亮。 */
  syncView(extra: Record<string, unknown> = {}) {
    this.setData({ locked: this.data.loading || this.busy(), effective: this.effectiveScope(), ...extra });
  },
  async checkExportCapability(epoch: number) {
    try {
      const available = await bookExportApi.available('story');
      if (!this.hidden && epoch === this.epoch) this.setData({ exportAvailable: available, capabilityKnown: true });
    } catch {
      if (!this.hidden && epoch === this.epoch) this.setData({ exportAvailable: false, capabilityKnown: true, notice: '暂时无法确认图片导出是否可用，请稍后重新加载' });
    }
  },
  async checkInvitationCapability(epoch: number) {
    try {
      const caps = await storySharing.capabilities();
      if (this.hidden || this.epoch !== epoch) return;
      this.preparedInvitationAvailable = caps.preparedInvitation === true;
      this.familyId = caps.familyId || '';
    } catch {
      if (!this.hidden && epoch === this.epoch) this.setData({ inviteNotice: '暂时无法确认邀请是否可用，请重新进入。' });
    }
  },
  /**
   * 网页端核验：来源、可选范围与可用动作都由服务端确认。
   * 只有服务端说 webInviteLink 可用，才出示网页二维码与链接；
   * 独立副本或未关联的原生故事一律隐藏，绝不自行放开。
   */
  async resolveSendContext(epoch: number) {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    const view = this.data.sourceView === 'chapter' ? 'chapter' : 'contents';
    try {
      const context = await readSendContext(snapshot.storyId, view, {});
      if (this.hidden || this.epoch !== epoch) return;
      this.sendContext = context || undefined;
      const link = context?.actions?.webInviteLink;
      this.setData({ webLinkAvailable: Boolean(link?.available), codeNotice: '' });
    } catch {
      if (!this.hidden && this.epoch === epoch) this.setData({ webLinkAvailable: false });
    }
  },
  /** 成片：只读当前版本，只用于准备转发；正文改动仍回到书稿成片区。 */
  async resolveFilm(epoch: number) {
    const snapshot = this.snapshot;
    if (!snapshot || !this.data.title) return;
    const filmEpoch = ++this.filmEpoch;
    const active = () => !this.hidden && this.epoch === epoch && this.filmEpoch === filmEpoch;
    try {
      const state = await readBookFilmState(snapshot.storyId);
      if (!active()) return;
      this.film = state.film || undefined;
      this.setData({ filmAvailable: Boolean(this.film) });
    } catch {
      if (active()) this.setData({ filmAvailable: false });
    }
  },
  /** 把成片交给书稿成片区：同一页只保留一个转发入口，编辑仍在那里。默认打开当前版本。 */
  openFilm() {
    if (this.data.filmBusy || !this.snapshot || !this.film) return;
    const snapshot = this.snapshot;
    this.setData({ filmBusy: true, filmNotice: '' });
    wx.navigateTo({
      url: ownedBookVideoPath(snapshot.storyId),
      fail: () => { if (!this.hidden) this.setData({ filmNotice: '成片暂时打不开，请稍后重试。' }); },
      complete: () => { if (!this.hidden) this.setData({ filmBusy: false }); },
    });
  },
  clearFamilyInvitation() {
    this.invitationId = '';
    this.setData({ familyShareReady: false });
  },
  resetImages() {
    this.clearFamilyInvitation();
    removeImageFiles(this.data.imagePaths);
    this.exportSelection = undefined; this.descriptor = undefined;
    this.setData({ imagePaths: [], savedIndices: [], renderProgress: '', familyCardImageUrl: '', familySharePath: '' });
    // 选了别的内容，已经签发的网页链接还是按旧范围生效的。它照样是条活链接，
    // 所以不能藏起来——藏起来用户就撤不掉了。只标一句「范围已改」，撤销入口照留。
    if (this.webInviteId && this.data.webLinkReady) this.setData({ webLinkStale: true });
  },
  /** 邀请一起创作：服务端按账号与版本重新核验，私发/公开走不同审批路径。 */
  async prepareInvitation() {
    if (this.hidden || this.busy()) return;
    if (this.data.mode !== 'invite' || !this.snapshot) return;
    const scope = this.effectiveScope();
    if (scope === 'text') { this.setData({ inviteNotice: '邀请一起创作按整章授权。想分享选段，请改用「分享展示图」。' }); return; }
    const chapterIds = this.selected().map(chapter => chapter.id);
    if (!chapterIds.length) { this.setData({ inviteNotice: '请先选择要开放的章节。' }); return; }
    const name = this.data.inviteeName.trim();
    if (!name) { this.setData({ inviteNotice: '请写下怎么称呼这位亲友。' }); return; }
    const publicTrack = this.data.track === 'public';
    const epoch = this.epoch, snapshot = this.snapshot;
    const active = () => !this.hidden && this.epoch === epoch && this.snapshot === snapshot;
    if (!this.familyId) { this.setData({ inviteNotice: '亲友邀请尚未开放，已有故事不受影响。' }); return; }
    this.clearFamilyInvitation();
    this.syncView({ inviteBusy: true, inviteNotice: '正在核对内容和邀请权限…', qrImagePath: '', codeNotice: '' });
    const finish = startPerformanceMeasure('invite.prepare');
    let outcome: 'ok' | 'error' = 'error';
    try {
      const person = { name, relation: this.data.relation.trim() || '朋友' };
      const invitation = publicTrack
        ? await storySharing.invitePublic(this.familyId, snapshot.storyId, chapterIds, false, person)
        : await storySharing.invitePerson(this.familyId, snapshot.storyId, chapterIds, false, person);
      if (!active()) return;
      this.invitationId = invitation.invitationId;
      const code = await storySharing.inviteQrCode(invitation.invitationId);
      if (!active()) return;
      const qrImagePath = await this.writeQr(code.codeBase64);
      if (!active()) return;
      const imageUrl = this.data.coverUrl || sharingHome.imageUrl;
      this.setData({ familyShareReady: true, shareReady: true, familyCardImageUrl: imageUrl, qrImagePath,
        familySharePath: invitationPath(invitation.token),
        inviteNotice: publicTrack ? '公开邀请已生成，24 小时内有效。对方扫码后须经你确认才能加入。' : '邀请已准备好，24 小时内有效。点下方按钮，在微信里选择这位亲友。' });
      outcome = 'ok';
    } catch (error) {
      if (!this.hidden && this.epoch === epoch) this.setData({ inviteNotice: (error instanceof Error ? error.message : '暂时无法准备邀请。') });
    } finally { finish(outcome); if (!this.hidden && this.epoch === epoch) this.syncView({ inviteBusy: false }); }
  },
  /** 小程序码 base64 落盘成本地图片，供卡片绘制与预览。 */
  async writeQr(base64: string): Promise<string> {
    if (!base64 || !/^[A-Za-z0-9+/=]+$/.test(base64)) throw new Error('小程序码返回异常，请重试');
    const path = `${wx.env.USER_DATA_PATH}/invite-qr-${Date.now()}.png`;
    await writeBase64(path, base64);
    return path;
  },
  /** 分享展示图：沿用既有导出与内容安全审核，图片里没有码也没有链接。 */
  async generateImages() {
    if (this.busy() || !this.snapshot || this.data.mode !== 'card') return;
    const snapshot = this.snapshot;
    const epoch = this.epoch, gen = ++this.genEpoch;
    const active = () => !this.hidden && this.epoch === epoch && this.genEpoch === gen;
    const selected = this.selected();
    if (!selected.some(chapter => chapter.text.trim()) || !this.data.exportAvailable) { this.setData({ notice: '请先选择要展示的内容，并确认图片导出可用。' }); return; }
    this.resetImages(); this.syncView({ exportBusy: true, notice: '', renderProgress: '正在核对导出权限…' });
    let paths: string[] = [];
    try {
      await this.renderTask?.catch(() => undefined);
      const scope = this.effectiveScope();
      const selection = bookExportSelection(snapshot, { scope, chapterIds: this.data.chapters.filter(c => c.checked).map(c => c.id),
        textChapterId: '', text: this.data.excerpt });
      this.setData({ renderProgress: '正在准备所选内容…' });
      const preview = await bookExportApi.preview(selection); if (!active()) return;
      this.setData({ renderProgress: '正在读取分享图片…' });
      const material = await bookExportApi.material(selection, preview.descriptor.id); if (!active()) return;
      if (material.descriptor.storyId !== snapshot.storyId || material.descriptor.revisionId !== snapshot.revisionId ||
          material.descriptor.storyVersion !== snapshot.version || material.descriptor.chapters.length !== selected.length ||
          material.descriptor.chapters.some((chapter, i) => chapter.id !== selected[i].id || chapter.text !== selected[i].text)) {
        throw new Error('导出内容与所选版本不一致，请重新进入发送');
      }
      this.setData({ renderProgress: '正在准备展示图片…' });
      const task = measurePerformance('book.export-render', () => renderBookImages(material, this.data.layout, this.data.fontSize, this, active,
        (done, total) => { if (active()) this.setData({ renderProgress: '已生成 ' + done + ' / ' + total + ' 张' }); }, true));
      this.renderTask = task;
      try { paths = await task; } finally { if (this.renderTask === task) this.renderTask = undefined; }
      if (!active()) { removeImageFiles(paths); return; }
      const checked = await bookExportApi.material(selection, preview.descriptor.id); if (!active()) { removeImageFiles(paths); return; }
      if (checked.descriptor.id !== material.descriptor.id) throw new Error('预览已变化，请重新生成');
      this.descriptor = material.descriptor; this.exportSelection = selection;
      this.setData({ imagePaths: paths, savedIndices: [],
        notice: '这就是对方会收到的样子，里面没有邀请码或链接。' });
    } catch (error) {
      removeImageFiles(paths);
      if (active()) this.setData({ notice: error instanceof Error ? error.message : '图片生成失败，请重试' });
    } finally { if (active()) this.syncView({ exportBusy: false, renderProgress: '' }); }
  },
  async saveImages() {
    if (this.busy() || !this.snapshot || !this.descriptor || !this.exportSelection || !this.data.imagePaths.length) return;
    const epoch = this.epoch, active = () => !this.hidden && this.epoch === epoch;
    this.syncView({ albumSaving: true, notice: '保存前正在核对版本和权限…' });
    try {
      const material = await bookExportApi.material(this.exportSelection, this.descriptor.id); if (!active()) return;
      if (material.descriptor.id !== this.descriptor.id) throw new Error('预览已失效，请重新生成');
      const paths = [...this.data.imagePaths], saved = new Set(this.data.savedIndices);
      for (let index = 0; index < paths.length; index++) {
        if (!active()) return;
        if (saved.has(index)) continue;
        await saveImageToAlbum(paths[index], this.albumSaveTimeoutMs);
        if (!active()) return;
        saved.add(index); this.setData({ savedIndices: [...saved], notice: '已保存 ' + saved.size + ' / ' + paths.length + ' 张' });
      }
      this.setData({ notice: '全部图片已保存到相册。你可以自行选择发布到哪里。' });
    } catch (error) {
      if (!active()) return;
      const reason = error instanceof Error ? error.message : String((error as { errMsg?: string })?.errMsg || '');
      this.setData({ notice: reason || '保存未完成，可以继续保存剩余图片。' });
    } finally { if (active()) this.syncView({ albumSaving: false }); }
  },
  async saveInvitationImage() {
    if (this.busy() || !this.data.qrImagePath || this.data.mode !== 'invite') return;
    const epoch = this.epoch, active = () => !this.hidden && this.epoch === epoch;
    this.syncView({ albumSaving: true, notice: '正在排版邀请卡片…' });
    try {
      const path = await this.drawInvitationCard();
      if (!active()) return;
      await saveImageToAlbum(path, this.albumSaveTimeoutMs);
      if (active()) this.setData({ notice: '带码邀请图已保存到相册，可以发给亲友或发布到外部平台。' });
    } catch (error) {
      if (active()) this.setData({ notice: error instanceof Error ? error.message : '邀请图没有保存成功，请重试' });
    } finally { if (active()) this.syncView({ albumSaving: false }); }
  },
  /** Canvas 绘制邀请卡片：书名、范围、发起人、小程序码，不含正文原文。 */
  async drawInvitationCard(): Promise<string> {
    const title = this.data.title || '一段故事';
    let cover: WechatMiniprogram.GetImageInfoSuccessCallbackResult | undefined;
    if (this.data.coverUrl) { try { cover = await loadImageInfo(this.data.coverUrl); } catch { cover = undefined; } }
    const qr = await loadImageInfo(this.data.qrImagePath);
    const ctx = wx.createCanvasContext('inviteCard', this);
    ctx.setFillStyle('#fbf8f1'); ctx.fillRect(0, 0, CANVAS_WIDTH, 1080);
    ctx.setFillStyle('#4f7f6b'); ctx.fillRect(58, 70, 72, 6);
    ctx.setFillStyle('#2a2e2b'); ctx.setTextAlign('left'); ctx.setFontSize(46);
    let y = 150;
    for (const line of lines(ctx, title, 630).slice(0, 3)) { ctx.fillText(line, 58, y); y += 62; }
    ctx.setFillStyle('#6a6e68'); ctx.setFontSize(28);
    ctx.fillText((this.data.track === 'public' ? '公开邀请 · 需确认加入' : '私发邀请') + ' · ' + scopeLabel(this.effectiveScope()), 58, y + 8);
    y += 52;
    if (cover) {
      const scale = Math.min(634 / cover.width, 300 / cover.height);
      ctx.drawImage(cover.path, 58 + (634 - cover.width * scale) / 2, y + (300 - cover.height * scale) / 2, cover.width * scale, cover.height * scale);
      y += 330;
    }
    ctx.setFillStyle('#2a2e2b'); ctx.setFontSize(28);
    ctx.fillText('来自' + (this.data.inviteeName.trim() || '一位朋友') + '的创作邀请', 58, y + 20);
    ctx.drawImage(qr.path, CANVAS_WIDTH / 2 - 110, 1080 - 300, 220, 220);
    ctx.setFillStyle('#6a6e68'); ctx.setFontSize(24); ctx.setTextAlign('center');
    ctx.fillText('扫码一起写这本书', CANVAS_WIDTH / 2, 1080 - 50);
    ctx.setTextAlign('left');
    await new Promise<void>(resolve => ctx.draw(false, resolve));
    return new Promise<string>((resolve, reject) => wx.canvasToTempFilePath({ canvasId: 'inviteCard', x: 0, y: 0,
      width: CANVAS_WIDTH, height: 1080, destWidth: CANVAS_WIDTH, destHeight: 1080, fileType: 'jpg', quality: 0.94,
      success: result => resolve(result.tempFilePath), fail: reject }, this));
  },
  /**
   * 网页邀请：真实签发一条持链生效的链接，复制给用户，并把同一个地址画成二维码。
   *
   * 四条硬规则：
   *   1. mode 与 scopeKind 必须明确传——服务端不做默认，替用户默认成「可编辑」或
   *      「整本开放」都是越权。
   *   2. 「公开发布」必须经过作者审批。网页链接是持链即可加入的 bearer 链接，
   *      服务端明确不支持审批（supportsPublicApproval 恒为 false），所以公开档
   *      一律不发网页链接，只用带审批的小程序码——绝不退回成一条无需审批的链接。
   *      注意 supportsPublicApproval 说的是「这条链接能不能承载审批」，是给公开档
   *      判的；它恒为 false 并不代表链接本身不能用，私发档照样发得出去。
   *   3. 「整本书」不做成 full。full 在网页侧等于连原始素材和时间线一起开放，
   *      比用户勾的「整本书」大得多。这里收成 chapters + 全部章节号，开放面与
   *      小程序里勾的完全一致，不悄悄多给。
   *   4. 服务端说不可用、或签发失败时如实说明，绝不复制一个打不开的地址。
   */
  async copyWebLink() {
    const link = this.sendContext?.actions?.webInviteLink;
    if (!link?.available) {
      this.setData({ codeNotice: link?.reason || '网页邀请尚未接通，暂不能复制网页链接。' });
      return;
    }
    if (!this.snapshot || this.data.mode !== 'invite' || this.busy() || this.data.webLinkBusy) return;
    // 只挡公开档。网页链接不支持审批，公开档必须走小程序码；私发档不受这个字段影响。
    if (this.data.track === 'public') {
      this.setData({ codeNotice: '公开发布需要你确认才能加入，网页链接做不到这一点；请用上面的小程序码发布。' });
      return;
    }
    const scope = this.effectiveScope();
    if (scope === 'text') { this.setData({ codeNotice: '网页邀请按章节开放。想分享选段，请改用「分享展示图」。' }); return; }
    const localIds = this.selected().map(chapter => chapter.id);
    if (!localIds.length) { this.setData({ codeNotice: '请先选择要开放的章节。' }); return; }
    const ref = this.sendContext?.ref;
    if (!ref) { this.setData({ codeNotice: '暂时拿不到这个故事在网页端的编号，请重新进入。' }); return; }
    const mapped = webChapterIds(localIds, this.sendContext?.scopes);
    if (!mapped.ok) { this.setData({ codeNotice: mapped.reason }); return; }
    const granted = mapped.ids;
    if (!granted.length) { this.setData({ codeNotice: '这本书在网页端还没有可开放的章节，请先同步后再试。' }); return; }
    // 只开 webInviteLink 明确能承载的两种范围：整本 = 全部章节，局部 = 勾中的章节。
    // films / chapters_and_films 在这里不出现——这页没有成片授权入口，凭空造一个会越权。
    const scopeKind = 'chapters';
    const epoch = this.epoch, snapshot = this.snapshot;
    const active = () => !this.hidden && this.epoch === epoch && this.snapshot === snapshot;
    this.syncView({ webLinkBusy: true, codeNotice: '正在生成网页邀请链接…' });
    try {
      // 链接是持链生效的：改了范围再签一条，旧的还在外面流通。先进后出会越攒越多条
      // 活链接，所以先把上一条收掉。收不掉也不拦着签新的——但会如实说明旧的还活着，
      // 让用户自己在「撤销」里再处理一次，绝不假装它已经失效。
      let previousLive = false;
      if (this.webInviteId && this.webInviteRef) {
        const retired = await revokeWebInvite(this.webInviteRef, this.webInviteId).catch(() => ({ status: 'unavailable' as const }));
        previousLive = retired.status !== 'ok';
        if (!active()) return;
        this.webInviteId = ''; this.webInviteRef = '';
      }
      const result = await createWebInvite(ref, { mode: 'edit', scopeKind, chapterIds: granted,
        requestId: webInviteRequestId(snapshot.storyId, snapshot.version, scopeKind, granted) });
      if (!active()) return;
      if (result.status !== 'ok' || !result.url || !result.id) {
        this.setData({ codeNotice: result.message || webInviteFailureNotice(result.error) });
        return;
      }
      this.webInviteId = result.id;
      this.webInviteRef = ref;
      const qrPath = await this.writeWebLinkQr(result.url);
      if (!active()) return;
      await new Promise<void>(resolve => wx.setClipboardData({ data: result.url!, success: () => resolve(), fail: () => resolve() }));
      if (!active()) return;
      // 说清这条链接到底开了什么：整本还是几章、能不能改、有没有视频素材。
      const opened = granted.length === (this.sendContext?.scopes?.chapters?.length || 0)
        ? '整本书' : `选中的 ${granted.length} 章`;
      this.setData({ webLinkUrl: result.url, webLinkQrPath: qrPath, webLinkReady: true,
        // 新链接签的就是当前这次选择，旧的「范围已改」提示必须同时清掉：
        // 留着会让用户以为手上这条还是旧范围，白撤一条好链接。
        webLinkStale: false,
        codeNotice: (previousLive ? '上一条网页链接没能撤销，可能还在生效，请再撤一次。' : '')
          + `网页邀请链接已复制，开放${opened}共创。对方在电脑上打开即可一起写，不含原始素材与时间线。` });
    } catch (error) {
      if (active()) this.setData({ codeNotice: error instanceof Error ? error.message : '暂时无法生成网页邀请链接。' });
    } finally { if (active()) this.syncView({ webLinkBusy: false }); }
  },
  /** 撤销刚签发的网页邀请链接；撤销后对方打开旧链接立即失效。重复撤销也安全。 */
  async revokeWebLink() {
    if (!this.webInviteId || !this.webInviteRef || this.data.webLinkBusy) return;
    const inviteId = this.webInviteId, ref = this.webInviteRef;
    this.syncView({ webLinkBusy: true, codeNotice: '正在撤销网页邀请链接…' });
    try {
      const result = await revokeWebInvite(ref, inviteId);
      if (result.status !== 'ok') { this.setData({ codeNotice: '撤销没有成功，请稍后重试。' }); return; }
      this.webInviteId = ''; this.webInviteRef = '';
      this.setData({ webLinkReady: false, webLinkUrl: '', webLinkQrPath: '', webLinkStale: false, codeNotice: '网页邀请链接已撤销，旧链接立即失效。' });
    } catch {
      this.setData({ codeNotice: '撤销没有成功，请稍后重试。' });
    } finally { this.syncView({ webLinkBusy: false }); }
  },
  /** 网页链接的二维码在本机画出来：分包不跑 npm 构建，用自带的编码器。 */
  async writeWebLinkQr(url: string): Promise<string> {
    const bytes = encodeQrPng(url);
    // 必须按精确的 byteOffset/byteLength 转，slice 一下能避开底层 ArrayBuffer 里多余的空位。
    const base64 = wx.arrayBufferToBase64(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const path = `${wx.env.USER_DATA_PATH}/web-invite-${Date.now()}.png`;
    await writeBase64(path, base64);
    return path;
  },
  backToSelection() { if (!this.busy()) { this.resetImages(); this.setData({ notice: '' }); } },
  goBack() { if (!this.busy()) wx.navigateBack(); },
  onShareAppMessage(): { title: string; imageUrl: string; path: string } {
    return this.data.familyShareReady && this.data.familySharePath && this.data.mode === 'invite'
      ? { title: this.data.title || '邀请你一起写这个故事', imageUrl: this.data.familyCardImageUrl, path: this.data.familySharePath }
      : sharingHome;
  },
});

function scopeOptionsFor(sourceView: 'contents' | 'chapter'): Array<{ value: SendScope; label: string }> {
  return sourceView === 'chapter'
    ? [{ value: 'chapters', label: '当前章' }, { value: 'book', label: '整本书' }, { value: 'text', label: '精选摘录' }]
    : [{ value: 'book', label: '整本书' }, { value: 'chapters', label: '选章节' }];
}
