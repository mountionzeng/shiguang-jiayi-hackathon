import { measurePerformance, startPerformanceMeasure } from '../../../../services/performanceLog';
import { loadSendSnapshot, selectSendText, SendChapter, SendScope, SendSnapshot, SendVersion, takeStagedSendSnapshot } from '../../../../services/bookSend';
import { cachedAccountScope } from '../../../../services/cloudRoomStorage';
import { storyCoverApi } from '../../../../services/storyCoverService';
import { bookExportApi, bookExportSelection, BookExportSelection, BookExportDescriptor } from '../../../../services/bookExport';
import { renderBookImages, removeImageFiles } from '../../services/bookImageRenderer';
import { ImageLayoutMode, ImageFontSize } from '../../services/bookImageLayout';
import { bookStoryId, mailboxReceiptId, mailboxShareToken, prepareBookFilmShare, receivedBookId } from '../../../../services/bookFilm';
import { webRefOf } from '../../../../services/webShelf';
import { sharingHome, storySharing, ambiguousCandidatesOf, describeInviteeCandidate, pickAmbiguousCandidate, invitationPath } from '../../../../services/storySharing';
import { readSendContext, createWebInvite, revokeWebInvite, type SendContext } from '../../services/sendContext';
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
function webInviteRequestId(storyId: string, version: number, scopeKind: string, chapterIds: number[], filmExportedAts: number[]): string {
  const raw = `${storyId}:${version}:${scopeKind}:${chapterIds.join(',')}:${filmExportedAts.join(',')}`;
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
    case 'invalid_scope_combination': return '这个范围组合服务端不接受，请重新选择要开放的章节或成片。';
    case 'invalid_chapter_scope': return '按章节开放时只能带有效章节；平台发布稿不能和单章一起选。';
    case 'invalid_film_scope': return '按成片开放时只能带指定成片版本，请重新选择。';
    case 'empty_scope': return '选中的章节或成片暂时没有可分享的内容，请重新选择。';
    case 'scope_mismatch': return '网页端已有不同范围的协作，请先在那边调整，再重新生成链接。';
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
 *
 * 两种真实数据形态，必须分开验（本轮模拟验收里 `[0,11,12]` 是客户端造出来的非法组合）：
 *   - 只有平台发布草稿的故事：`scopes.chapters` 只有一条 `id: 0`，只能传 `[0]`；
 *   - 有正文章节的故事：`scopes.chapters` 全是正整数 id，不能带 0。
 * B 端 selectionForScope 明确拒绝 `chapterIds` 里 0 与正文章节混传（invalid_chapter_scope）。
 * 任何一条算不出来就整次拒绝：把范围猜大是越权，猜小等于白邀请一趟。
 */
function webChapterIds(
  localIds: string[],
  scopes?: SendContext['scopes'],
): { ok: true; ids: number[] } | { ok: false; reason: string } {
  const byKey = new Map<string, number>();
  const known = new Set<number>();
  for (const chapter of scopes?.chapters || []) {
    if (typeof chapter?.key === 'string' && Number.isSafeInteger(chapter.id) && chapter.id >= 0) {
      byKey.set(chapter.key, chapter.id);
      known.add(chapter.id);
    }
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
  const unique = [...new Set(ids)].sort((left, right) => left - right);
  // 服务端只认它自己报过的章节号；本地凭空多出来的号不能送过去碰运气。
  if (known.size && unique.some(id => !known.has(id)))
    return { ok: false, reason: '选中的章节里有网页端没有的章节，请刷新后重新选择。' };
  if (unique.includes(0) && unique.length > 1)
    return { ok: false, reason: '这类故事只有一篇平台发布稿，不能和单章一起开放，请只选发布稿或改用网页端设置范围。' };
  return { ok: true, ids: unique };
}

export interface WebGrantPlan {
  scopeKind: 'full' | 'chapters' | 'films' | 'chapters_and_films';
  chapterIds: number[];
  filmExportedAts: number[];
}
/**
 * 当前勾选的内容 → 服务端四种授权范围之一。
 *
 * 只有用户显式选了「按已有完整共创」才用 full；选了整本书也只按 chapters + 全部章节号，
 * 绝不悄悄升级成 full 把原始素材和时间线一起开放。
 */
function webGrantPlan(
  localIds: string[],
  scopes: SendContext['scopes'] | undefined,
  useFull: boolean,
): { ok: true; plan: WebGrantPlan; description: string } | { ok: false; reason: string } {
  if (useFull) return { ok: true, plan: { scopeKind: 'full', chapterIds: [], filmExportedAts: [] }, description: '完整工程共创（含分镜、素材与多轨时间线）' };
  const chapterKeys: string[] = [], filmKeys: string[] = [];
  for (const id of localIds) {
    if (/^chapter-film-[1-9]\d{0,15}$/.test(id)) filmKeys.push(id);
    else chapterKeys.push(id);
  }
  const mapped = chapterKeys.length ? webChapterIds(chapterKeys, scopes) : { ok: true as const, ids: [] as number[] };
  if (!mapped.ok) return { ok: false, reason: mapped.reason };
  const chapterIds = mapped.ids;
  const filmExportedAts = [...new Set(filmKeys.map(key => Number(key.slice('chapter-film-'.length))))].sort((a, b) => a - b);
  const knownFilms = new Set((scopes?.films || []).map(film => film.createdAt));
  if (filmExportedAts.some(at => !knownFilms.has(at)))
    return { ok: false, reason: '选中的成片版本网页端已经读不到，请重新进入再选。' };
  if (!chapterIds.length && !filmExportedAts.length) return { ok: false, reason: '请先选择要开放的章节或成片版本。' };
  const scopeKind: WebGrantPlan['scopeKind'] = chapterIds.length && filmExportedAts.length ? 'chapters_and_films'
    : filmExportedAts.length ? 'films' : 'chapters';
  const description = [
    chapterIds.length ? (chapterIds.includes(0) ? '平台发布稿' : `${chapterIds.length} 章`) : '',
    filmExportedAts.length ? `${filmExportedAts.length} 部成片` : '',
  ].filter(Boolean).join(' · ');
  return { ok: true, plan: { scopeKind, chapterIds, filmExportedAts }, description };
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
const filmVersionLabel = (at: number) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '指定版本'
    : `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

/**
 * 目录、正文、成片共用的唯一发送卡片页。
 * 邀请一起创作、分享展示图；成片视图另有默认的仅观看档，仍是同一页。
 * 当前视图只决定预览、初始范围和打开位置，不扩大任何服务端权限——
 * 授权仍由 inviteCreate / bookExportImages 在服务端按账号与版本重新核验。
 */
Page({
  data: {
    loading: false, exportBusy: false, albumSaving: false,
    exportAvailable: false, capabilityKnown: false,
    layout: 'pages' as ImageLayoutMode, fontSize: 32 as ImageFontSize,
    notice: '', title: '', coverUrl: '', coverNotice: '', sourceView: 'contents' as 'contents' | 'chapter' | 'film',
    mode: 'invite' as 'invite' | 'card' | 'watch', watchOnly: false,
    scope: 'book' as SendScope, scopeOptions: [] as Array<{ value: SendScope; label: string }>,
    // WXML 不能调用方法，派生状态必须以数据字段暴露给视图。
    effective: 'book' as SendScope, locked: false,
    chapters: [] as Array<SendChapter & { checked: boolean; isFilm?: boolean; detail?: string }>, selectionSummary: '', characterCount: 0,
    // 勾选结果对应的服务端授权范围；整本书只是 chapters + 全部章节号，不会变成 full。
    grantKind: '', inviteSelectionReady: false, fullAvailable: false, useFull: false,
    excerpt: '', useExcerpt: false, excerptTeaser: '', excerptOverflow: false,
    scopeExpanded: false, moreOptionsOpen: false,
    track: 'private' as 'private' | 'public',
    inviteeName: '', relation: '朋友', relationOptions: ['家人', '朋友'],
    inviteBusy: false, inviteNotice: '', shareReady: false,
    webLinkAvailable: false, codeNotice: '', qrImagePath: '',
    // 网页邀请是「另开一路」：一条网页链接 + 它自己的二维码 + 独立的撤销入口。
    webLinkReady: false, webLinkBusy: false, webLinkUrl: '', webLinkQrPath: '', webLinkStale: false,
    familyShareReady: false, familyCardImageUrl: '', familySharePath: '',
    imagePaths: [] as string[], savedIndices: [] as number[], renderProgress: '',
    previewLine: '', previewCaption: '',
    // 仅观看时复用同一个主操作位，拿到播放凭据后再交给微信发送。
    filmAvailable: false, filmBusy: false, filmNotice: '', filmReady: false, watchVersion: '',
  },
  expected: undefined as SendVersion | undefined,
  /** 书架直接打开的视频没有本地书稿版本，发送页改用网页端核验出的范围。 */
  filmStoryId: '', exportedAt: 0,
  snapshot: undefined as SendSnapshot | undefined,
  familyId: '', authorInviteAvailable: false, invitationId: '', targetMemberId: '',
  /** 刚签发的那条网页邀请链接：撤销要用它自己的 id 与 ref，不靠外面再查一次。 */
  webInviteId: '', webInviteRef: '',
  /** 服务端核验的网页来源与可用动作；只读，绝不据此自行放开权限。 */
  sendContext: undefined as SendContext | undefined,
  mailboxFilm: undefined as { id: string; token: string } | undefined,
  watchProof: '',
  sourceChapterKey: '',
  epoch: 0, hidden: true, genEpoch: 0,
  exportSelection: undefined as BookExportSelection | undefined,
  descriptor: undefined as BookExportDescriptor | undefined,
  renderTask: undefined as Promise<string[]> | undefined,
  albumSaveTimeoutMs: 15000,
  onLoad(options: { storyId?: string; revisionId?: string; version?: string; sourceView?: string; chapterId?: string; excerpt?: string; exportedAt?: string; mode?: string; mailboxId?: string; mailboxToken?: string } = {}) {
    this.targetMemberId = '';
    const version = Number(options.version);
    if (options.storyId && options.revisionId && Number.isSafeInteger(version) && version >= 1) {
      this.expected = { storyId: options.storyId, revisionId: options.revisionId, version };
    }
    const exportedAt = Number(options.exportedAt);
    this.filmStoryId = options.sourceView === 'film' && options.storyId ? options.storyId : '';
    this.exportedAt = Number.isSafeInteger(exportedAt) && exportedAt > 0 ? exportedAt : 0;
    const sourceView = options.sourceView === 'chapter' ? 'chapter' : options.sourceView === 'film' ? 'film' : 'contents';
    // 看成片进来默认只勾这一版成片；看目录/正文进来默认按文章章节。
    const scope: SendScope = sourceView === 'contents' ? 'book' : 'chapters';
    this.sourceChapterKey = options.chapterId || '';
    // 从正文带进来的选中文字只作摘录候选，不自动扩大范围。
    const staged = options.excerpt ? decodeURIComponent(options.excerpt) : '';
    const teaser = Array.from(staged).slice(0, 40).join('');
    const fromReceipt = sourceView === 'film' && options.mailboxId !== undefined;
    const watchOnly = fromReceipt || (sourceView === 'film' && receivedBookId(this.filmStoryId));
    if (fromReceipt && mailboxReceiptId(options.mailboxId) && (!options.mailboxToken || mailboxShareToken(options.mailboxToken))) {
      this.mailboxFilm = { id: options.mailboxId!, token: options.mailboxToken || '' };
    }
    const filmAvailable = sourceView === 'film' && (fromReceipt ? Boolean(this.mailboxFilm) : bookStoryId(this.filmStoryId) && this.exportedAt > 0);
    this.setData({ sourceView, scope, effective: scope, watchOnly, filmAvailable,
      watchVersion: this.exportedAt ? filmVersionLabel(this.exportedAt) : '',
      mode: watchOnly || filmAvailable ? 'watch' : options.mode === 'card' ? 'card' : 'invite',
      excerpt: staged, useExcerpt: false, excerptTeaser: teaser, excerptOverflow: Array.from(staged).length > Array.from(teaser).length,
      scopeOptions: scopeOptionsFor(sourceView) });
    wx.hideShareMenu();
  },
  onShow() { this.hidden = false; void this.refresh(); },
  onHide() {
    this.hidden = true; this.epoch++; this.genEpoch++; this.snapshot = undefined; this.targetMemberId = '';
    this.resetImages();
    this.watchProof = ''; this.sendContext = undefined;
    this.setData({ loading: false, exportBusy: false, albumSaving: false, locked: false, effective: 'book',
      exportAvailable: false, capabilityKnown: false, title: '', coverUrl: '', coverNotice: '',
      chapters: [], selectionSummary: '', characterCount: 0, grantKind: '', inviteSelectionReady: false, fullAvailable: false, useFull: false,
      scopeExpanded: false, moreOptionsOpen: false,
      inviteBusy: false, inviteNotice: '',
      shareReady: false, qrImagePath: '', codeNotice: '', familyShareReady: false, familyCardImageUrl: '',
      webLinkReady: false, webLinkBusy: false, webLinkUrl: '', webLinkQrPath: '', webLinkStale: false,
      webLinkAvailable: false,
      previewLine: '', previewCaption: '', filmBusy: false, filmNotice: '', filmReady: false });
  },
  onUnload() { this.onHide(); this.expected = undefined; },
  async refresh() {
    const epoch = ++this.epoch;
    this.familyId = ''; this.authorInviteAvailable = false;
    const finishDisplay = startPerformanceMeasure('book.send-display');
    this.snapshot = undefined; this.watchProof = ''; this.resetImages();
    this.data.scope = this.data.sourceView === 'contents' ? 'book' : 'chapters';
    this.setData({ loading: true, locked: true, exportAvailable: false, capabilityKnown: false, notice: '', title: '', coverUrl: '', coverNotice: '',
      chapters: [], selectionSummary: '', characterCount: 0, grantKind: '', inviteSelectionReady: false, fullAvailable: false, useFull: false,
      scopeExpanded: false, moreOptionsOpen: false,
      inviteNotice: '', shareReady: false, qrImagePath: '', codeNotice: '',
      filmReady: false, filmBusy: false, filmNotice: '' });
    try {
      if (this.data.watchOnly) {
        if (!this.data.filmAvailable) throw new Error('原视频凭据无效，请重新打开。');
        this.setData({ title: '这段成片' });
        this.updateSelection();
        return;
      }
      if (!this.expected && !this.filmStoryId) throw new Error('请从书稿的“发送”重新进入');
      if (!this.expected) {
        // 书架直接打开的视频没有本地书稿版本：范围和标题都以网页端核验结果为准。
        const context = await readSendContext(this.filmStoryId, 'film', this.exportedAt ? { exportedAt: this.exportedAt } : {});
        if (this.hidden || epoch !== this.epoch) return;
        if (!context?.linked || !context.actions?.webInviteLink) throw new Error('暂时无法核验共创范围；仅观看仍可单独核验。');
        this.sendContext = context;
        const snapshot: SendSnapshot = {
          storyId: this.filmStoryId, revisionId: '', version: 0, accountScope: '',
          title: context.title || '这段故事', coverImageId: '', chapters: [],
        };
        this.snapshot = snapshot;
        this.setData({ title: snapshot.title, webLinkAvailable: Boolean(context.actions.webInviteLink.available) });
        this.applyServerScopes(context, epoch);
        void this.checkInvitationCapability(epoch);
        return;
      }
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
      if (snapshot.coverImageId) void this.resolveCover(snapshot, epoch);
    } catch (error) {
      if (!this.hidden && epoch === this.epoch) this.setData({ title: '', chapters: [], notice: error instanceof Error ? error.message : '书稿暂时无法读取，请重试' });
    } finally {
      if (!this.hidden && epoch === this.epoch) {
        this.setData({ loading: false });
        this.syncView();
        if (this.data.mode === 'watch' && this.data.filmAvailable && !this.data.filmReady) {
          await this.prepareWatch();
        }
      }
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
    if (this.data.watchOnly || (mode !== 'invite' && mode !== 'card' && (mode !== 'watch' || !this.data.filmAvailable))) return;
    this.resetImages();
    this.watchProof = '';
    this.syncView({ mode, useFull: false, scopeExpanded: false, moreOptionsOpen: false, shareReady: false, qrImagePath: '', filmReady: false, filmNotice: '', notice: '', inviteNotice: '', codeNotice: '', previewLine: '', previewCaption: '' });
    this.updateSelection();
    if (mode === 'watch' && this.data.filmAvailable) void this.prepareWatch();
  },
  toggleScopePicker() {
    if (!this.busy()) this.setData({ scopeExpanded: !this.data.scopeExpanded });
  },
  toggleMoreOptions() {
    if (!this.busy()) this.setData({ moreOptionsOpen: !this.data.moreOptionsOpen });
  },
  chooseScope(event: WechatMiniprogram.TouchEvent) {
    if (this.data.loading || this.busy()) return;
    const scope = event.currentTarget.dataset.scope as SendScope;
    if (!['book', 'chapters', 'text'].includes(scope)) return;
    this.resetImages();
    this.setData({ scope, useFull: false, useExcerpt: scope === 'text', notice: '', inviteNotice: '', qrImagePath: '' });
    this.updateSelection();
  },
  chooseChapters(event: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
    if (this.data.loading || this.busy()) return;
    const ids = new Set(event.detail.value);
    this.resetImages();
    this.setData({ useFull: false, chapters: this.data.chapters.map(chapter => ({ ...chapter, checked: ids.has(chapter.id) })), notice: '', inviteNotice: '', qrImagePath: '' });
    this.updateSelection();
  },
  toggleExcerpt() {
    if (this.busy() || !this.data.excerpt) return;
    this.resetImages();
    this.setData({ useFull: false, useExcerpt: !this.data.useExcerpt, notice: '', inviteNotice: '', qrImagePath: '' });
    this.updateSelection();
  },
  /**
   * 「已有完整共创」是一个显式选择，默认永远关着。
   * 只有网页端确实报过 full 协作时才出现；勾上会连带开放原始素材与时间线，
   * 所以必须用户自己点，绝不因为选了「整本书」就默认替他打开。
   */
  chooseFull() {
    if (this.busy() || !this.data.fullAvailable) return;
    const next = !this.data.useFull;
    this.resetImages();
    this.syncView({
      useFull: next,
      notice: '',
      codeNotice: '',
      inviteNotice: next ? '已选完整工程共创（含分镜、素材与时间线），可直接生成微信邀请卡片。' : '',
    });
    this.updateSelection();
  },
  chooseTrack(event: WechatMiniprogram.TouchEvent) {
    if (this.busy()) return;
    const track = event.currentTarget.dataset.track;
    if (track !== 'private' && track !== 'public') return;
    this.targetMemberId = '';
    this.resetImages();
    this.syncView({ track, useFull: track === 'private' && this.data.useFull, notice: '', inviteNotice: '', qrImagePath: '' });
    this.updateSelection();
  },
  enterInviteeName(event: WechatMiniprogram.Input) {
    if (this.data.inviteBusy) return;
    this.targetMemberId = '';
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
    return selectSendText(this.snapshot, { scope: 'chapters', chapterIds: this.contentIds(),
      textChapterId: '', text: '' });
  },
  /**
   * 真正要授权出去的内容键：文章章节与成片版本共用一份勾选列表。
   * 「整本书」只代表全部文章章节，成片仍要单独勾，绝不顺带把成片也算进去。
   */
  contentIds(): string[] {
    return this.data.chapters.filter(row => this.data.scope === 'book' ? !row.isFilm
      : row.checked && !(this.data.mode === 'card' && row.isFilm)).map(row => row.id);
  },
  grantedIds(): string[] {
    if (this.data.useFull) return ['chapter-full-project'];
    if (this.effectiveScope() === 'text') { const chapter = this.selected()[0]; return chapter ? [chapter.id] : []; }
    return this.contentIds();
  },
  updateSelection() {
    const selected = this.selected();
    const films = new Set(this.data.chapters.filter(row => row.isFilm).map(row => row.id));
    const filmCount = selected.filter(row => films.has(row.id)).length;
    const chapterCount = selected.length - filmCount;
    const characterCount = selected.reduce((sum, chapter) => sum + chapter.characterCount, 0);
    const selectionSummary = this.data.useFull ? '完整工程共创' : this.effectiveScope() === 'text' ? characterCount + ' 字'
      : [chapterCount && chapterCount + ' 章', characterCount && characterCount + ' 字', filmCount && filmCount + ' 部成片'].filter(Boolean).join(' · ');
    const preview = this.previewCopy(selected, selectionSummary);
    const ids = this.grantedIds();
    const plan = webGrantPlan(ids, this.sendContext?.scopes, this.data.useFull);
    this.syncView({ selectionSummary, characterCount,
      grantKind: plan.ok ? plan.plan.scopeKind : '',
      inviteSelectionReady: this.effectiveScope() !== 'text' && (this.data.useFull ? this.data.track === 'private' : ids.length > 0),
      ...preview });
  },
  /** 卡片预览只渲染已授权内容；展示图模式绝不出现码或链接。 */
  previewCopy(selected: SendChapter[], summary: string) {
    const scope = this.effectiveScope();
    const mode = this.data.mode;
    const line = this.data.useFull ? summary : scope === 'text' && this.data.excerpt ? Array.from(this.data.excerpt).slice(0, 60).join('')
      : selected.length === 1 ? (selected[0].title || '')
        : selected.length ? '共 ' + summary : '';
    const caption = mode === 'card' ? '展示图不带任何邀请码或链接'
      : scope === 'text' ? '摘录不带整章权限，仅作卡片精选'
        : this.data.track === 'public' ? '扫码者须经我确认后才能加入' : '点开卡片即可加入共创';
    return { previewLine: line, previewCaption: caption };
  },
  busy(): boolean { return this.data.exportBusy || this.data.albumSaving || this.data.inviteBusy || this.data.filmBusy || this.data.webLinkBusy; },
  /** 视图只读这两个派生字段：加载/导出/邀请进行中一律锁交互，范围切换随时同步给按钮高亮。 */
  syncView(extra: Record<string, unknown> = {}) {
    const next = { ...this.data, ...extra };
    this.setData({ locked: next.loading || next.exportBusy || next.albumSaving || next.inviteBusy || next.filmBusy || next.webLinkBusy,
      effective: this.effectiveScope(), ...extra });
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
      this.authorInviteAvailable = caps.copy === true;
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
    const view = this.data.sourceView === 'chapter' ? 'chapter' : this.data.sourceView === 'film' ? 'film' : 'contents';
    try {
      const ref = webRefOf(snapshot.storyId) || snapshot.storyId;
      const chapter = view === 'chapter' && this.sourceChapterKey ? webChapterIds([this.sourceChapterKey]) : undefined;
      const context = await readSendContext(ref, view, view === 'film' && this.exportedAt ? { exportedAt: this.exportedAt }
        : chapter && chapter.ok ? { chapterId: chapter.ids[0] } : {});
      if (this.hidden || this.epoch !== epoch) return;
      this.sendContext = context || undefined;
      const link = context?.actions?.webInviteLink;
      this.setData({ webLinkAvailable: Boolean(link?.available), codeNotice: '' });
      if (context) this.applyServerScopes(context, epoch);
    } catch {
      if (!this.hidden && this.epoch === epoch) this.setData({ webLinkAvailable: false });
    }
  },
  /**
   * 网页端核验出的「文章章节 + 成片版本」补进同一份勾选列表。
   * 两条来源都以服务端给的 key 为准，绝不用书名、镜号或顺序猜一个位置。
   */
  applyServerScopes(context: SendContext, epoch: number) {
    if (this.hidden || this.epoch !== epoch || !this.snapshot) return;
    const existing = new Map(this.data.chapters.map(row => [row.id, row]));
    const chapterRows: Array<SendChapter & { checked: boolean; isFilm: boolean; detail: string }> =
      (context.scopes?.chapters || []).map(chapter => ({
        id: chapter.key, title: chapter.title || '未命名章节', text: existing.get(chapter.key)?.text ?? '',
        characterCount: existing.get(chapter.key)?.characterCount ?? 0,
        checked: existing.get(chapter.key)?.checked ?? (this.data.sourceView === 'contents'),
        isFilm: false, detail: chapter.id === 0 ? '平台发布稿' : '正文章节',
      }));
    const filmRows: Array<SendChapter & { checked: boolean; isFilm: boolean; detail: string }> =
      (context.scopes?.films || []).map((film, index) => ({
        id: film.key, title: '成片 · ' + filmVersionLabel(film.createdAt), text: '', characterCount: 0,
        checked: this.data.sourceView === 'film' && (this.exportedAt ? film.createdAt === this.exportedAt : index === 0),
        isFilm: true, detail: film.editable ? '指定成片 · 可再剪辑' : '指定成片',
      }));
    // 本地已有、网页端这次没报的章节保留可勾选；建链时会按网页端的号再校验一次。
    for (const row of existing.values())
      if (!row.isFilm && !chapterRows.some(item => item.id === row.id))
        chapterRows.push({ id: row.id, title: row.title, text: row.text, characterCount: row.characterCount,
          checked: row.checked, isFilm: false, detail: row.detail || '正文章节' });
    const rows = [...chapterRows, ...filmRows];
    this.snapshot!.chapters = rows.map(row => ({ id: row.id, title: row.title, text: row.text, characterCount: row.characterCount }));
    const fullAvailable = Boolean(
      context.fullProjectAvailable ||
        (context.collaborators || []).some(item => item.scopeKind === 'full')
    );
    this.setData({ chapters: rows, fullAvailable });
    this.updateSelection();
  },
  /** 仅观看：交给既有成片接口签发播放凭据，不创建邀请、不传章节。 */
  async prepareWatch() {
    if (this.hidden || this.data.filmBusy || this.data.locked || this.data.mode !== 'watch' || !this.data.filmAvailable) return;
    const scope = this.mailboxFilm || { storyId: this.filmStoryId, exportedAt: this.exportedAt };
    const epoch = this.epoch;
    const active = () => !this.hidden && this.epoch === epoch && this.data.mode === 'watch';
    this.watchProof = '';
    this.syncView({ filmBusy: true, filmReady: false, filmNotice: '' });
    try {
      const proof = await prepareBookFilmShare(scope);
      if (!active()) return;
      this.watchProof = proof;
      this.setData({ filmReady: true });
    } catch {
      if (active()) this.setData({ filmNotice: '这版成片暂时不能发送，或原分享已失效，请重试。' });
    } finally {
      if (active()) this.syncView({ filmBusy: false });
    }
  },
  clearFamilyInvitation() {
    this.invitationId = '';
    this.setData({ familyShareReady: false, shareReady: false });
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
    if (this.data.useFull && this.data.track === 'public') { this.setData({ inviteNotice: '完整工程共创仅支持私发给指定亲友，请切回「私发给亲友」。' }); return; }
    // 章节与指定成片共用一份勾选：网页书稿里成片也是一条本地章节键，能一起授权。
    const chapterIds = this.grantedIds();
    if (!chapterIds.length) { this.setData({ inviteNotice: '请先选择要开放的章节或成片版本。' }); return; }
    const name = this.data.inviteeName.trim() || this.data.relation.trim() || '朋友';
    const publicTrack = this.data.track === 'public';
    const epoch = this.epoch, snapshot = this.snapshot;
    const active = () => !this.hidden && this.epoch === epoch && this.snapshot === snapshot;
    if (!this.familyId || !this.authorInviteAvailable) { this.setData({ inviteNotice: '微信共创授权暂未开放，没有生成只读邀请。' }); return; }
    this.clearFamilyInvitation();
    this.syncView({ inviteBusy: true, inviteNotice: '正在核对内容和邀请权限…', qrImagePath: '', codeNotice: '' });
    const finish = startPerformanceMeasure('invite.prepare');
    let outcome: 'ok' | 'error' = 'error';
    try {
      const person = { name, relation: this.data.relation.trim() || '朋友',
        ...(!publicTrack && this.targetMemberId ? { memberId: this.targetMemberId } : {}) };
      // 网页同步稿的本地编号只读本地快照；邀请由 storyBooks 按网页真稿重新核对范围。
      // 原生关联故事在「视频」页会勾选网页成片键（chapter-film-*），此时必须改传 context.ref 才能走 webBook 校验。
      const expectedRef = webRefOf(snapshot.storyId);
      const isWebKey = (key: string) => key === 'chapter-full-project' || /^chapter-(?:film-[1-9]\d{0,15}|web-.+)$/.test(key);
      const hasWebKey = chapterIds.some(isWebKey);
      const hasNativeKey = chapterIds.some(key => !isWebKey(key));
      if (hasWebKey && hasNativeKey) {
        throw new Error('成片与手机原文章节请分开发送，或勾选网页端同步章节一起发送。');
      }
      const useWebRef = Boolean(expectedRef || hasWebKey);
      const context = this.sendContext;
      if (context?.sourceKind === 'received_copy' || (useWebRef &&
          (!context?.linked || !context.ref || (expectedRef && context.ref !== expectedRef) ||
            context.actions?.inviteCollaborate?.available !== true))) {
        throw new Error('暂时无法核实这份网页故事的共创权限，没有生成邀请。');
      }
      const storyId = useWebRef ? context!.ref! : snapshot.storyId;
      // 本地同步发布稿可能用 chapter-web-0，网页邀请只接受它当前返回的摘要键。
      const keys = useWebRef ? chapterIds.map(key => key === 'chapter-web-0'
        ? context?.scopes?.chapters.find(row => row.id === 0)?.key || key : key) : chapterIds;
      const invitation = publicTrack
        ? await storySharing.invitePublic(this.familyId, storyId, keys, true, person)
        : await storySharing.invitePerson(this.familyId, storyId, keys, true, person);
      if (!active()) return;
      if (publicTrack && (!('requireApproval' in invitation) || invitation.requireApproval !== true)) {
        throw new Error('服务端未确认公开审批，没有生成可发送的卡片。');
      }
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
      if (this.hidden || this.epoch !== epoch) return;
      const ambiguous = ambiguousCandidatesOf(error);
      if (ambiguous) {
        if (publicTrack) {
          this.setData({ inviteNotice: `有不止一位亲友叫「${name}」。公开邀请不绑定指定亲友，请改用其他显示称呼，或切回「私发给亲友」再选人。` });
          return;
        }
        this.setData({ inviteNotice: error instanceof Error ? error.message : '有不止一位同名亲友，请先选择要发给哪一位。' });
        const picked = await pickAmbiguousCandidate(ambiguous);
        if (picked && !this.hidden && this.epoch === epoch) {
          this.targetMemberId = picked.memberId;
          this.setData({ inviteNotice: `已选定「${describeInviteeCandidate(picked)}」，请再点一次「生成微信邀请」确认发送。` });
        }
        return;
      }
      this.setData({ inviteNotice: (error instanceof Error ? error.message : '暂时无法准备邀请。') });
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
      const selection = bookExportSelection(snapshot, { scope, chapterIds: this.contentIds(),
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
    ctx.fillText((this.data.track === 'public' ? '公开邀请 · 需确认加入' : '私发邀请') + ' · ' + this.data.selectionSummary, 58, y + 8, 630);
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
    ctx.fillText('扫码一起创作', CANVAS_WIDTH / 2, 1080 - 50);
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
   *   3. 章节与成片共用一份勾选列表，四种范围按服务端规则换算：只勾章节 → chapters，
   *      只勾成片 → films，两者都勾 → chapters_and_films。平台发布稿的 chapterId 0
   *      不能和正文章节混传（B 端 selectionForScope 会判 invalid_chapter_scope）。
   *   4. 「整本书」只等于全部文章章节，绝不做成 full。full 会连原始素材和时间线
   *      一起开放，只有用户看到「已有完整共创」并显式点开时才用，默认永远关着。
   *   5. 服务端说不可用、或签发失败时如实说明，绝不复制一个打不开的地址。
   */
  async copyWebLink() {
    const link = this.sendContext?.actions?.webInviteLink;
    if (!link?.available) {
      this.setData({ codeNotice: link?.reason || '网页邀请尚未接通，暂不能复制网页链接。' });
      return;
    }
    if (!this.snapshot || this.data.mode !== 'invite' || this.busy()) return;
    // 只挡公开档。网页链接不支持审批，公开档必须走小程序码；私发档不受这个字段影响。
    if (this.data.track === 'public') {
      this.setData({ codeNotice: '公开发布需要你确认才能加入，网页链接做不到这一点；请用上面的小程序码发布。' });
      return;
    }
    if (this.effectiveScope() === 'text') { this.setData({ codeNotice: '网页邀请按章节或成片开放。想分享选段，请改用「分享展示图」。' }); return; }
    const ref = this.sendContext?.ref;
    if (!ref) { this.setData({ codeNotice: '暂时拿不到这个故事在网页端的编号，请重新进入。' }); return; }
    const decided = webGrantPlan(this.grantedIds(), this.sendContext?.scopes, this.data.useFull);
    if (!decided.ok) { this.setData({ codeNotice: decided.reason }); return; }
    const plan = decided.plan;
    const scopeKind = plan.scopeKind;
    const epoch = this.epoch, snapshot = this.snapshot;
    const active = () => !this.hidden && this.epoch === epoch && this.snapshot === snapshot;
    this.syncView({ webLinkBusy: true, codeNotice: '正在生成网页邀请链接…' });
    try {
      // 撤销未确认时保留原来的撤销入口，避免同时流通多条有效链接。
      if (this.webInviteId && this.webInviteRef) {
        const retired = await revokeWebInvite(this.webInviteRef, this.webInviteId).catch(() => ({ status: 'unavailable' as const }));
        if (!active()) return;
        if (retired.status !== 'ok') {
          this.setData({ codeNotice: '旧链接可能仍有效，请先撤销旧链接再生成。' });
          return;
        }
        this.webInviteId = ''; this.webInviteRef = '';
        this.setData({ webLinkReady: false, webLinkUrl: '', webLinkQrPath: '', webLinkStale: false });
      }
      const result = await createWebInvite(ref, {
        mode: 'edit', scopeKind,
        ...(scopeKind === 'full' ? {} : {
          ...(plan.chapterIds.length ? { chapterIds: plan.chapterIds } : {}),
          ...(plan.filmExportedAts.length ? { filmExportedAts: plan.filmExportedAts } : {}),
        }),
        requestId: webInviteRequestId(snapshot.storyId, snapshot.version, scopeKind, plan.chapterIds, plan.filmExportedAts),
      });
      if (!active()) return;
      if (result.status !== 'ok' || !result.url || !result.id) {
        this.setData({ codeNotice: result.message || webInviteFailureNotice(result.error) });
        return;
      }
      this.webInviteId = result.id;
      this.webInviteRef = ref;
      const url = result.url;
      this.setData({ webLinkUrl: url, webLinkReady: true, webLinkStale: false,
        codeNotice: '网页邀请已生成，可长按下方链接复制。' }, () => {
        if (active()) wx.pageScrollTo?.({ selector: '#web-invite', duration: 180 });
      });
      const [qrPath, copied] = await Promise.all([
        this.writeWebLinkQr(url).catch(() => ''),
        new Promise<boolean>(resolve => wx.setClipboardData({
          data: url, success: () => resolve(true), fail: () => resolve(false),
        })).catch(() => false),
      ]);
      if (!active()) return;
      // 说清这条链接到底开了什么：几章、几部成片、有没有连原始素材一起开放。
      const material = scopeKind === 'full' ? '；这会连原始素材与时间线一起开放。' : '；不含原始素材与时间线。';
      this.setData({ webLinkQrPath: qrPath,
        codeNotice: (copied ? '网页邀请链接已复制。' : '链接已生成，请长按下方链接复制。')
          + (qrPath ? '' : '二维码生成失败，链接仍可使用。')
          + `开放${decided.description}共创${material}` });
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
  onShareAppMessage(): { title: string; imageUrl: string; path: string } {
    if (this.data.mode === 'watch' && this.data.filmReady && this.watchProof && !this.hidden) {
      return { title: (this.data.title || '这段成片') + ' · 仅观看', imageUrl: this.data.coverUrl || sharingHome.imageUrl,
        path: '/pages/book/book?filmShare=' + encodeURIComponent(this.watchProof) };
    }
    return this.data.familyShareReady && this.data.familySharePath && this.data.mode === 'invite'
      ? { title: this.data.title || '邀请你一起写这个故事', imageUrl: this.data.familyCardImageUrl, path: this.data.familySharePath }
      : sharingHome;
  },
});

function scopeOptionsFor(sourceView: 'contents' | 'chapter' | 'film'): Array<{ value: SendScope; label: string }> {
  if (sourceView === 'chapter')
    return [{ value: 'chapters', label: '当前章' }, { value: 'book', label: '整本书' }, { value: 'text', label: '精选摘录' }];
  if (sourceView === 'film')
    // 从成片进来：默认只勾这一版成片；想一起给文章章节，切到「选内容」勾即可。
    return [{ value: 'chapters', label: '选内容' }, { value: 'book', label: '整本书' }];
  return [{ value: 'book', label: '整本书' }, { value: 'chapters', label: '选章节' }];
}
