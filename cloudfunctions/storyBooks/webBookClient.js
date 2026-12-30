// Same signed mailbox protocol as drinkingTimeBridge. The service supplies
// verified identities and export IDs, never a caller-provided URL or payload.
const { post, subjectFor } = require("./webBookTransport");
const TRANSIENT_BRIDGE = /bridge_timeout|bridge_unavailable|bridge_response_aborted|ECONNRESET|ETIMEDOUT|socket hang up/i;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 服务端在改权限时会用一组明确的冲突码拒绝请求。这些**不是**「暂时读不到」，
 * 而是「这次改动没生效，必须让用户知道」：一律带着原码抛出去，由上层决定怎么提示。
 * 全部塌成 STORY_ACCESS_NOT_READY 会让界面以为只是网络慢，用户以为改成功了。
 */
const GRANT_CONFLICTS = {
  stale_grant_version: "这个协作关系的版本已更新，本次改动没有生效，请刷新后重试。",
  grant_version_conflict: "同样的版本号却带了不同的授权范围，为避免覆盖对方刚做的改动，本次已拒绝。",
  collaboration_busy: "对方刚好也在改这个协作关系，请稍后重试。",
};
const PERMISSION_CODES = [
  "self_collaboration_forbidden", "invitation_not_approved", "read_only_grant",
  "contact_removed", "invitation_revoked", "collaboration_disabled", "not_in_pilot",
];
const INVITE_CODES = {
  mode_required: "网页邀请链接必须明确是「可编辑」还是「只读」。",
  scope_required: "网页邀请链接必须明确开放范围，不会默认开放整个故事。",
  approval_required_unsupported: "网页邀请链接不支持公开审批，公开发布请改用带审批的小程序码。",
  received_copy_forbidden: "这是别人分享给你的副本，不能从这里再邀请协作者。",
  story_not_linked: "这个故事还没有关联到网页端，暂时不能生成网页邀请链接。",
  web_invite_disabled: "当前账号暂未开放网页邀请链接。",
};

// 重试只对确定性只读安全。sync/revokeCollaboration 会改权限，绝不重试：
// 一次超时不代表没生效，重发可能撤销或变更别人刚拿到的范围。
// createWebInvite 只有带 requestId（服务端幂等）时才算安全重试；没带就可能签出两条链接。
// revokeWebInvite 是幂等的（重复撤销第二次只返回同一结果），可以重试。
const isIdempotentRead = (payload) => {
  if (payload.action === "bookFilm" || payload.action === "inspectCollaboration") return true;
  if (payload.action !== "workspace") return false;
  const op = payload.command?.op;
  if (op === "write") return false;
  if (op === "createWebInvite") return typeof payload.command?.requestId === "string";
  return true;
};

function webBookClient(env, transport = post, retryDelayMs = 250) {
  const base = env.DRINKING_TIME_BRIDGE_BASE_URL;
  const secret = env.STORY_WEB_PEOPLE_SECRET;
  if (
    env.STORY_WEB_PEOPLE_ENABLED !== "true" ||
    !/^https:\/\//.test(base) ||
    !secret ||
    secret.length < 32
  )
    return {};
  async function request({ APPID, OPENID }, payload) {
    const canRetry = isIdempotentRead(payload);
    let lastError;
    for (let attempt = 0; attempt < (canRetry ? 2 : 1); attempt++) {
      try {
        return await transport(
          base,
          "/mailbox",
          { subject: subjectFor(APPID, OPENID), ...payload },
          secret,
          (type) =>
            /^application\/json/i.test(type || "") ? "" : "invalid_response",
          1024 * 1024,
        );
      } catch (error) {
        lastError = error;
        const message = String(error?.message || error?.code || "");
        if (attempt === 0 && canRetry && TRANSIENT_BRIDGE.test(message)) {
          if (retryDelayMs > 0) await delay(retryDelayMs);
          continue;
        }
        break;
      }
    }
    const raw = String(lastError?.message || lastError?.code || "unknown");
    // 先认服务端明确给出的冲突码：这些必须原样上抛，不能被下面那句「暂时读不到」吞掉。
    const bare = raw.trim();
    if (GRANT_CONFLICTS[bare])
      throw Object.assign(new Error(GRANT_CONFLICTS[bare]), { code: bare, retriable: bare === "collaboration_busy" });
    if (PERMISSION_CODES.includes(bare))
      throw Object.assign(new Error("这次授权调整没有被服务端接受，请刷新后重试。"), { code: bare });
    if (INVITE_CODES[bare])
      throw Object.assign(new Error(INVITE_CODES[bare]), { code: bare });
    if (bare === "invalid_scope_combination" || bare === "invalid_chapter_scope" || bare === "invalid_film_scope")
      throw Object.assign(new Error("选择的范围不被接受，请重新选择章节或成片。"), { code: bare });
    if (bare === "empty_scope")
      throw Object.assign(new Error("所选章节或成片里没有可分享的内容。"), { code: bare });
    if (bare === "scope_mismatch")
      throw Object.assign(new Error("这个协作关系已经存在且范围不同，需要先确认再修改范围。"), { code: bare });
    const kind = TRANSIENT_BRIDGE.test(raw) ? "transient" : "unavailable";
    console.warn("[service-failure]", {
      service: "storyBooks",
      phase: "webBookClient",
      kind,
    });
    throw Object.assign(new Error("网页作品暂时无法读取，请稍后再试"), {
      code: "STORY_ACCESS_NOT_READY",
    });
  }
  return {
    keepFilm: (ctx, owner, storyId, exportedAt, destinationRef) =>
      request(ctx, {
        action: "keepGrantedFilm",
        ...(destinationRef ? { destinationRef } : {}),
        owner: subjectFor(owner.APPID, owner.OPENID),
        storyId,
        exportedAt,
      }),
    webRead: (ctx, command) => request(ctx, { action: "workspace", command }),
    webFilm: (ctx, storyId, exportedAt) =>
      request(ctx, { action: "bookFilm", storyId, exportedAt }),
    /** 单人核验：不传 peerSubject 时按整书列出已有协作者（含无微信绑定者）。 */
    inspectCollaboration: (ctx, storyId, peerSubject) =>
      request(ctx, {
        action: "inspectCollaboration",
        storyId,
        ...(peerSubject ? { peerSubject } : {}),
      }),
    /** 建立、幂等复用或变更协作范围；范围不同必须显式 allowScopeUpdate 才改原权限。 */
    syncCollaboration: (ctx, input) =>
      request(ctx, {
        action: "syncCollaboration",
        storyId: input.storyId,
        peerSubject: input.peerSubject,
        invitationId: input.invitationId,
        invitationStatus: input.invitationStatus,
        role: input.role,
        scopeKind: input.scopeKind,
        ...(input.chapterIds !== undefined ? { chapterIds: input.chapterIds } : {}),
        ...(input.filmExportedAts !== undefined ? { filmExportedAts: input.filmExportedAts } : {}),
        allowScopeUpdate: input.allowScopeUpdate === true,
        // 版本号是改权的单调水位：给了就必须原样送出，服务端靠它挡回放与同版本篡改。
        // 没给就整条不带（服务端会当成兼容调用），绝不在这里替它编一个。
        ...(Number.isSafeInteger(input.grantVersion) && input.grantVersion > 0
          ? { grantVersion: input.grantVersion } : {}),
      }),
    /**
     * 单人精准撤权：不误伤共用 QR 协作者，保留对方历史合法副本。
     * reason 区分「彻底撤权 / 对方退出 / 作者降级为只读」，grantVersion 同样原样透传。
     */
    revokeCollaboration: (ctx, storyId, peerSubject, invitationId, options = {}) =>
      request(ctx, {
        action: "revokeCollaboration",
        storyId,
        peerSubject,
        ...(invitationId ? { invitationId } : {}),
        ...(options.reason ? { reason: options.reason } : {}),
        ...(Number.isSafeInteger(options.grantVersion) && options.grantVersion > 0
          ? { grantVersion: options.grantVersion } : {}),
      }),
    /** 签发一条持链生效的网页协作链接；mode 与 scopeKind 必填，服务端不做默认。 */
    createWebInvite: (ctx, input) =>
      request(ctx, {
        action: "workspace",
        command: {
          op: "createWebInvite",
          ref: input.ref,
          mode: input.mode,
          scopeKind: input.scopeKind,
          ...(input.chapterIds !== undefined ? { chapterIds: input.chapterIds } : {}),
          ...(input.filmExportedAts !== undefined ? { filmExportedAts: input.filmExportedAts } : {}),
          ...(input.requireApproval === true ? { requireApproval: true } : {}),
          ...(input.requestId ? { requestId: input.requestId } : {}),
        },
      }),
    /** 撤销已签发的网页邀请链接：服务端立即清空 shareHash。 */
    revokeWebInvite: (ctx, ref, inviteId) =>
      request(ctx, { action: "workspace", command: { op: "revokeWebInvite", ref, inviteId } }),
  };
}
module.exports = { webBookClient };
