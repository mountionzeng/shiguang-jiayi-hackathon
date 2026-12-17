const crypto = require("node:crypto");

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVITE_STYLES = new Set(["branch", "book", "nest"]);
const DEFAULT_INVITE_HEADLINE = "一起写下我们的故事";
const DEFAULT_INVITE_MESSAGE = "来补上你记得的那一页。";

function accountIdFor(openid) {
  return `account_${crypto.createHash("sha256").update(openid).digest("hex").slice(0, 24)}`;
}

function normalizeShortText(value, label, maxLength) {
  const text = String(value || "").trim().replace(/\s+/g, " ");
  if (!text) throw new Error(`请填写${label}`);
  if (Array.from(text).length > maxLength) throw new Error(`${label}最多 ${maxLength} 个字`);
  return text;
}

function normalizeInviteInput(event) {
  return {
    inviteeName: normalizeShortText(event && event.inviteeName, "对方的称呼", 8),
    relation: normalizeShortText(event && event.relation, "你们的关系", 12),
    headline: event && event.headline
      ? normalizeShortText(event.headline, "邀请标题", 16)
      : DEFAULT_INVITE_HEADLINE,
    message: event && event.message
      ? normalizeShortText(event.message, "邀请文字", 48)
      : DEFAULT_INVITE_MESSAGE,
    signature: event && event.signature
      ? normalizeShortText(event.signature, "邀请署名", 12)
      : "",
    illustrationStyle: INVITE_STYLES.has(event && event.illustrationStyle)
      ? event.illustrationStyle
      : "branch",
  };
}

function avatarTextFor(name) {
  return Array.from(String(name || "").trim())[0] || "忆";
}

function inviteToken(randomBytes = crypto.randomBytes) {
  return randomBytes(18).toString("base64url");
}

function expiresAtFrom(nowMs) {
  return new Date(nowMs + INVITE_TTL_MS);
}

function dateValue(value) {
  if (value instanceof Date) return value;
  if (value && typeof value.toDate === "function") return value.toDate();
  return new Date(value);
}

function assertInvitationUsable(invitation, accountId, nowMs) {
  if (!invitation) throw new Error("邀请不存在或已失效");
  const expiresAt = dateValue(invitation.expiresAt);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= nowMs) {
    throw new Error("这份邀请已经过期，请让好友重新生成");
  }
  if (invitation.status === "accepted" && invitation.acceptedByAccountId !== accountId) {
    throw new Error("这份邀请已经被其他微信接受");
  }
  if (invitation.status !== "pending" && invitation.status !== "accepted") {
    throw new Error("这份邀请已经失效");
  }
  return invitation;
}

function publicInvitation(invitation, viewerAccountId = "") {
  const acceptedByMe = Boolean(
    viewerAccountId && invitation.acceptedByAccountId === viewerAccountId,
  );
  return {
    token: invitation._id || invitation.token,
    inviterName: invitation.inviterName,
    inviteeName: invitation.inviteeName,
    relation: invitation.relation,
    headline: invitation.headline || DEFAULT_INVITE_HEADLINE,
    message: invitation.message || DEFAULT_INVITE_MESSAGE,
    signature: invitation.signature || invitation.inviterName,
    illustrationStyle: INVITE_STYLES.has(invitation.illustrationStyle)
      ? invitation.illustrationStyle
      : "branch",
    roomName: invitation.roomName,
    familyId: acceptedByMe ? invitation.familyId : "",
    memberId: acceptedByMe ? invitation.memberId || "" : "",
    status: invitation.status,
    acceptedByMe,
    expiresAt: dateValue(invitation.expiresAt).toISOString(),
  };
}

/** 溯源字段只作标识：收紧到安全字符与 64 字符，避免把任意文本写进云端。 */
function boundedProvenance(value) {
  const text = String(value || "").trim().slice(0, 64);
  return /^[A-Za-z0-9_:.-]{1,64}$/.test(text) ? text : undefined;
}

function normalizeContributionInput(event) {
  const contribution = event && event.contribution || {};
  const id = String(contribution.id || "").trim();
  const text = String(contribution.text || "").trim().replace(/\s+/g, " ");
  if (!/^memory-[0-9]+-[0-9a-z]{4,12}$/i.test(id)) throw new Error("INVALID_MEMORY_ID");
  if (!text || text.length > 500) throw new Error("请保留 1—500 字的记忆");
  const storyTitle = String(contribution.storyTitle || "").trim().slice(0, 30);
  return {
    id,
    text,
    title: String(contribution.title || "").trim().slice(0, 40) || undefined,
    summary: String(contribution.summary || "").trim().slice(0, 60) || undefined,
    memoryType: contribution.memoryType === "memoir" ? "memoir" : "note",
    storyTitle: storyTitle || undefined,
    sourceArticleId: boundedProvenance(contribution.sourceArticleId),
    sourceChapterId: boundedProvenance(contribution.sourceChapterId),
    sourceBlockId: boundedProvenance(contribution.sourceBlockId),
    aiRevisions: normalizeAiRevisions(contribution.aiRevisions),
  };
}

/** 失败关闭：非法的 aiRevisions 一律当作没有，照客户端 memoryAiRevisions() 的读法。 */
function normalizeAiRevisions(value) {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const validKinds = new Set(["spoken", "ai", "manual", "restore"]);
  const revisions = value.map(item => {
    if (!item || typeof item !== "object") return undefined;
    const id = String(item.id || "").trim();
    const kind = item.kind;
    const text = String(item.text || "").trim();
    const createdAt = String(item.createdAt || "").trim();
    if (!id || !validKinds.has(kind) || !text || !createdAt) return undefined;
    return {
      id,
      kind,
      text: text.slice(0, 500),
      title: String(item.title || "").trim().slice(0, 40) || undefined,
      createdAt,
      organizationMode: item.organizationMode === "cloud-ai" ? "cloud-ai" : item.organizationMode === "local-demo" ? "local-demo" : undefined,
    };
  });
  if (revisions.some(revision => revision === undefined)) return undefined;
  return revisions;
}

/**
 * Shared rooms are private by default. A contributor can only read a memory
 * they wrote or a personal memory the owner explicitly shared with them.
 * A confirmed family contribution is not an implicit grant to every person
 * who has ever accepted an invitation to the room.
 */
function visibleMemoriesForAccess(memories, access) {
  if (access && access.role === "owner") return memories;
  const memberId = String(access && access.memberId || "");
  if (!memberId) return [];
  return memories.filter(memory => {
    const legacySafe=!memory.sourcePolicyRequired&&memory.sourceIds===undefined&&memory.blockId===undefined&&memory.provenanceVersion===undefined;
    return legacySafe && (
      memory.authorMemberId === memberId ||
      (
        memory.scope === "personal" &&
        Array.isArray(memory.sharedWithMemberIds) &&
        memory.sharedWithMemberIds.includes(memberId)
      )
    );
  });
}

/**
 * Accepting an invitation creates a relationship with the room owner, not
 * membership in a public address book. Other invitees must remain invisible.
 */
function visibleMembersForAccess(members, access, ownerAccountId = "") {
  if (access && access.role === "owner") return members;
  const memberId = String(access && access.memberId || "");
  if (!memberId) return [];
  return members.filter(member => (
    member.memberId === memberId ||
    (ownerAccountId && member.accountId === ownerAccountId) ||
    (!ownerAccountId && member.role === "owner")
  ));
}

// 署名顺序：本人称呼 -> 主人起的备注名（member.name）-> 写入时记下的名字。
function currentMemoryAttribution(memory, member, ownName) {
  return {
    authorName: ownName || member && member.name || memory.authorName,
    relation: member && member.relation || memory.relation,
  };
}

const OWN_NAME_BATCH_SIZE = 20;

/*
 * 按 accountId 批量读本人称呼。每批最多 20 个，各批与批内读取全部并行；
 * 任何一次读取失败都静默跳过，调用方退回备注名，不能让房间加载失败。
 * 只取 displayName 一个字段。
 */
async function loadOwnNames(readAccount, accountIds) {
  const ids = [...new Set((accountIds || []).filter(id => typeof id === "string" && /^[0-9A-Za-z_-]{1,128}$/.test(id)))];
  const names = new Map();
  const groups = [];
  for (let index = 0; index < ids.length; index += OWN_NAME_BATCH_SIZE) groups.push(ids.slice(index, index + OWN_NAME_BATCH_SIZE));
  await Promise.all(groups.map(group => Promise.all(group.map(async id => {
    try {
      const account = await readAccount(id);
      const name = account && typeof account.displayName === "string" ? account.displayName.trim() : "";
      if (name) names.set(id, name);
    } catch { /* 名字只用于显示 */ }
  }))));
  return names;
}

module.exports = {
  INVITE_TTL_MS,
  DEFAULT_INVITE_HEADLINE,
  DEFAULT_INVITE_MESSAGE,
  accountIdFor,
  assertInvitationUsable,
  avatarTextFor,
  currentMemoryAttribution,
  loadOwnNames,
  expiresAtFrom,
  inviteToken,
  normalizeContributionInput,
  normalizeInviteInput,
  publicInvitation,
  visibleMemoriesForAccess,
  visibleMembersForAccess,
};
