// 统一发送卡片专用的网页上下文与邀请链接客户端。
// 这段逻辑只被分包里的发送页用到，放在主包 services/webShelf 只会白占主包体积。
// 代码与原来的 webShelf 段完全一致，只是换了住处；不改任何回执判据。

/**
 * 统一发送卡片：向网页端核验这本书的来源、可选范围与可用动作。只读，不扩大权限。
 *
 * supportsPublicApproval 说明这条网页链接能不能承载「必须作者审批」的公开邀请。
 * 网页链接本身是持链即可加入的，服务端明确不支持审批，所以这个值恒为 false；
 * 界面据此决定「公开发布」只能给小程序码，绝不能退回成一条无需审批的网页链接。
 */
export interface SendContextAction { available: boolean; reason?: string; supportsPublicApproval?: boolean }
export interface SendContextCollaborator {
  threadId?: string; authorName: string; role: string; scopeKind: string;
  grantedChapterIds: number[] | null; grantedFilmExportedAts: number[] | null;
  hasVideoAccess: boolean; hasRawMaterialAccess: boolean; push: boolean; receive: boolean; hasUnreadUpdates?: boolean;
}
export interface SendContext {
  status: string; linked: boolean; sourceKind: string; ref?: string; title?: string;
  defaultScope?: "book" | "chapter" | "film"; selectedChapterId?: number; selectedFilmCreatedAt?: number;
  scopes?: { chapters: Array<{ id: number; key: string; title: string; version: number }>;
    films: Array<{ createdAt: number; key: string; durationSec: number; shotCount: number; editable: boolean }> };
  hasUnrenderedEdits?: boolean; fullProjectAvailable?: boolean; collaborators?: SendContextCollaborator[];
  actions?: { inviteCollaborate?: SendContextAction; webInviteLink?: SendContextAction; shareFilm?: SendContextAction; showcaseCard?: SendContextAction };
}

const readAction = (value: unknown): SendContextAction | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const entry = value as Record<string, unknown>;
  if (typeof entry.available !== "boolean") return undefined;
  return { available: entry.available, ...(typeof entry.reason === "string" ? { reason: entry.reason } : {}),
    ...(typeof entry.supportsPublicApproval === "boolean" ? { supportsPublicApproval: entry.supportsPublicApproval } : {}) };
};

/** 网页邀请链接签发结果：url/path 由服务端给出，客户端只负责复制与画码，不自造地址。 */
export interface WebInviteLink { id: string; url: string; path: string; title?: string;
  mode: "edit" | "view"; scopeKind: string; hasVideoAccess: boolean; hasRawMaterialAccess: boolean }

/**
 * 签发一条网页邀请链接。
 *
 * mode 与 scopeKind 必须由调用方明确给出（服务端不做默认，缺一个就拒绝）：
 * 替用户默认成「可编辑」或「整本开放」都是越权。
 * requireApproval 只在公开场景需要说明——服务端会明确回 approval_required_unsupported，
 * 这里不做任何降级，调用方必须据此改走小程序码。
 */
export async function createWebInvite(ref: string, input: { mode: "edit" | "view"; scopeKind: string;
  chapterIds?: number[]; filmExportedAts?: number[]; requireApproval?: boolean; requestId?: string }):
  Promise<{ status: string; error?: string; message?: string } & Partial<WebInviteLink>> {
  const command = { op: "createWebInvite", ref, mode: input.mode, scopeKind: input.scopeKind,
    ...(input.chapterIds !== undefined ? { chapterIds: input.chapterIds } : {}),
    ...(input.filmExportedAts !== undefined ? { filmExportedAts: input.filmExportedAts } : {}),
    ...(input.requireApproval === true ? { requireApproval: true } : {}),
    ...(input.requestId ? { requestId: input.requestId } : {}) };
  try {
    const result = (await wx.cloud.callFunction({ name: "drinkingTimeBridge",
      data: { action: "mailboxWorkspace", command } })).result as Record<string, unknown> | undefined;
    if (!result || typeof result.status !== "string") return { status: "invalid", error: "invalid_response" };
    return result as { status: string };
  } catch (error) {
    return { status: "unavailable", error: error instanceof Error ? error.message : "unavailable" };
  }
}

/** 撤销已签发的网页邀请链接。重复撤销是幂等的，第二次只是同样返回成功。 */
export async function revokeWebInvite(ref: string, inviteId: string): Promise<{ status: string; error?: string }> {
  try {
    const result = (await wx.cloud.callFunction({ name: "drinkingTimeBridge",
      data: { action: "mailboxWorkspace", command: { op: "revokeWebInvite", ref, inviteId } } })).result as Record<string, unknown> | undefined;
    return { status: typeof result?.status === "string" ? result.status : "invalid" };
  } catch (error) {
    return { status: "unavailable", error: error instanceof Error ? error.message : "unavailable" };
  }
}

/**
 * 网页邀请未接通时，服务端会把 webInviteLink.available 置为 false 并给出中文原因。
 * 这里只认服务端回执，绝不在客户端自行放开网页二维码或链接。
 */
export async function readSendContext(ref: string, view?: "contents" | "chapter" | "film", ids: { chapterId?: number; exportedAt?: number } = {}): Promise<SendContext | null> {
  if (!/^story-[a-z0-9-]{1,100}$/.test(ref)) return null;
  let raw: unknown;
  try {
    const command = { op: "sendContext", ref, ...(view ? { view } : {}),
      ...(ids.chapterId !== undefined ? { chapterId: ids.chapterId } : {}),
      ...(ids.exportedAt !== undefined ? { exportedAt: ids.exportedAt } : {}) };
    raw = (await wx.cloud.callFunction({ name: "drinkingTimeBridge", data: { action: "mailboxWorkspace", command } })).result;
  } catch {
    return null;
  }
  const value = raw as Record<string, unknown> | undefined;
  if (!value || typeof value.linked !== "boolean" || typeof value.sourceKind !== "string") return null;
  const actions = value.actions && typeof value.actions === "object" ? value.actions as Record<string, unknown> : {};
  return {
    status: typeof value.status === "string" ? value.status : "invalid",
    linked: value.linked,
    sourceKind: value.sourceKind,
    // 服务端回的是它自己认可的网页引用（story-web-...）：建链要用这一条，
    // 不能用本地 id 自己拼——本地可能是 story-websync-...，服务端不认。
    ...(typeof value.ref === "string" && /^story-[a-z0-9-]{1,100}$/.test(value.ref) ? { ref: value.ref } : {}),
    ...(typeof value.title === "string" ? { title: value.title } : {}),
    ...(typeof value.defaultScope === "string" ? { defaultScope: value.defaultScope as SendContext["defaultScope"] } : {}),
    ...(value.scopes && typeof value.scopes === "object" ? { scopes: value.scopes as SendContext["scopes"] } : {}),
    ...(typeof value.hasUnrenderedEdits === "boolean" ? { hasUnrenderedEdits: value.hasUnrenderedEdits } : {}),
    ...(typeof value.fullProjectAvailable === "boolean" ? { fullProjectAvailable: value.fullProjectAvailable } : {}),
    ...(Array.isArray(value.collaborators) ? { collaborators: value.collaborators as SendContextCollaborator[] } : {}),
    actions: {
      inviteCollaborate: readAction(actions.inviteCollaborate),
      webInviteLink: readAction(actions.webInviteLink),
      shareFilm: readAction(actions.shareFilm),
      showcaseCard: readAction(actions.showcaseCard),
    },
  };
}
