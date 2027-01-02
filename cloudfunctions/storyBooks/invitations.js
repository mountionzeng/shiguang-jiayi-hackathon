const crypto = require('node:crypto');
const { assertCurrentIdentity, assertSpaceOwner, identityError, FAMILY_ID } = require('./identity');
const { evaluateStoryAccess, grantIdFor } = require('./access');
const { ADMISSIONS, isRolledOut, createCanaryGate } = require('./rollout');
const core = require('./core');
const { bookPeople, resolveBookProfile, authorizedCopySourcePeople } = require('./bookPeople');
const { ownNamesByPrincipal } = require('./displayNames');
const { relationshipPrefs, sanitizePrefsPatch, FRIEND_LETTER_INBOX } = require('./updatePrefs');
const { webCollaborationRequest, webRevokeRequest, webGrantWatermark, inspectWebCollaborators, listWebOnlyCollaborators, webStoryCollaborators } = require('./peopleCollaboration');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const ID = /^[a-f0-9]{64}$/;
const TOKEN = /^[a-f0-9]{48}$/;
const STORY = /^story-[a-z0-9-]{1,100}$/;
// wxacode.getUnlimited 的 scene 上限 32 字节，48 位 hex 的 token 放不进去，
// 另外签发 22 字节的短凭据，服务端再换回真实邀请。
const SCENE = /^i_[a-f0-9]{20}$/;
const INVITE_PAGE = 'packages/story-sharing/pages/invite/index';
const TTL = 24 * 60 * 60 * 1000;
const LIMIT = 12;
function fail(code = 'STORY_FORBIDDEN') {
  if (code === 'STORY_FORBIDDEN') throw identityError();
  const messages = { STORY_INVITE_LIMIT:'邀请或申请次数已达上限，请稍后再试或撤销旧邀请', STORY_INVITEE_EXISTS:'这个人已经存在，不需要再邀请一次',
    STORY_INVITE_EXPIRED:'这份邀请已经失效，请让邀请你的人重新发一份',
    STORY_INVITE_APPROVAL_REQUIRED:'这份邀请需要作者确认，请先提交申请，等待对方通过' };
  throw Object.assign(new Error(messages[code] || '这项操作暂未开放'), { code });
}
/** scene 记录只保存关系引用，绝不写入书名或正文。 */
const sceneRecord = (inv, at) => ({ invitationId: inv.id, familyId: inv.familyId, storyId: inv.storyId,
  requireApproval: inv.requireApproval === true, expiresAtMs: inv.expiresAtMs, revoked: false, ...(at ? { createdAtMs: at } : {}) });
function chapterIds(value) {
  return Array.isArray(value) && value.length > 0 && value.length <= 30 && new Set(value).size === value.length &&
    value.every(id => typeof id === 'string' && /^chapter-[a-z0-9-]{1,60}$/.test(id));
}
async function resource(tx, familyId, storyId, allowUnwritten = false) {
  if (!FAMILY_ID.test(familyId || '') || !STORY.test(storyId || '')) fail();
  const family = await tx.get('families', familyId);
  const space = await tx.get('story_principal_spaces', familyId);
  const story = await tx.get('stories', `${familyId}_${storyId}`);
  if (!family || family.storyBooks?.status !== 'active' || space?.status !== 'active' || family.ownerAccountId !== space.accountId ||
      !story || story.familyId !== familyId || story.id !== storyId || story.deletedAt ||
      !((allowUnwritten && !story.currentRevisionId) || /^revision-[a-zA-Z0-9-]{1,120}$/.test(story.currentRevisionId || ''))) fail();
  return { story, space };
}
async function currentChapters(tx, story) {
  const record = await tx.get('biography_drafts', `${story.familyId}_${story.currentRevisionId}`);
  if (!record || record.familyId !== story.familyId || record.storyId !== story.id || record.revision?.id !== story.currentRevisionId ||
      record.revision.storyId !== story.id || !Array.isArray(record.revision.draft?.chapters)) fail();
  return record.revision.draft.chapters;
}
async function rate(tx, principalId, now) {
  const previous = await tx.get('story_invite_rates', principalId);
  const window = Math.floor(now / 3600000);
  const count = previous?.window === window ? previous.count : 0;
  if (!Number.isSafeInteger(count) || count >= 30) fail('STORY_INVITE_LIMIT');
  await tx.set('story_invite_rates', principalId, { window, count: count + 1 });
}
async function sourceCheck(tx, inv, story, space, now) {
  if (inv.ownerPrincipalId !== space.principalId || !chapterIds(inv.chapterIds)) fail();
  if (inv.creatorPrincipalId !== space.principalId) {
    const grant = await tx.get('story_grants', grantIdFor(inv.familyId, inv.storyId, inv.creatorPrincipalId));
    if (grant?.version !== inv.parentGrantVersion || !evaluateStoryAccess({principalId:inv.creatorPrincipalId,ownerPrincipalId:space.principalId,story,grant,action:'forward',chapterIds:inv.chapterIds,nowMs:now})) fail();
  }
}
const NAME_BAD = /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/;
const DEFAULT_INVITEE = '亲友';
function inviteeName(value) {
  if (value === undefined) return DEFAULT_INVITEE;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 30 || NAME_BAD.test(value)) fail();
  return value.trim();
}
/* 主人管理页里一位已加入的家人：当前生效的章节和每项权限（以授权记录为准，不是邀请时的快照）。 */
async function memberView(tx, inv, id) {
  const grant = await tx.get('story_grants', grantIdFor(inv.familyId, inv.storyId, inv.recipientPrincipalId));
  const active = grant?.status === 'active' && grant.invitationId === id;
  return { name:inv.applicants.find(a => a.principalId === inv.recipientPrincipalId)?.displayName || inv.inviteeName || DEFAULT_INVITEE,
    active, chapterIds:active && grant.scope?.type === 'chapters' ? grant.scope.chapterIds : [],
    permissions:active ? grant.permissions : { read:false, edit:false, copy:false, forward:false, publish:false } };
}
const DEFAULT_RELATION = '家人';
function inviteeRelation(value) {
  if (value === undefined) return DEFAULT_RELATION;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 12 || NAME_BAD.test(value)) fail();
  return value.trim();
}
// 名称占用沿用 flow.js 的唯一约束；名称不用于认证或自动关联微信。
const claimKey = name => core.hash(name);
const memberIdFor = invitationId => 'wx_' + invitationId.slice(0, 24);
async function targetMember(tx, familyId, memberId) {
  if (typeof memberId !== 'string' || !/^[0-9A-Za-z_-]{1,128}$/.test(memberId)) fail();
  const member = await tx.get('family_members', `${familyId}_${memberId}`);
  if (!member || member.familyId !== familyId || (member.memberId || member.id) !== memberId || member.deletedAt || member.role === 'owner') fail();
  return member;
}
const alreadyThere = () => fail('STORY_INVITEE_EXISTS');
async function findNameCandidates(tx, story, space, family, directoryIds, name) {
  const byId = new Map();
  let deletedHolder = false;
  const addActive = (id, member, bookProf, inBook) => {
    if (!member || member.familyId !== story.familyId || member.deletedAt) return;
    if (member.role === 'owner' || member.relation === '自己' || member.accountId === space.accountId) return;
    if (byId.has(id)) return;
    byId.set(id, {
      memberId: id,
      member,
      name: bookProf?.name || member.name,
      globalName: member.name,
      relation: bookProf?.relation || member.relation || DEFAULT_RELATION,
      inBook: Boolean(inBook),
      bound: Boolean(member.accountId),
    });
  };
  for (const [id, profile] of Object.entries(story.peopleProfiles || {})) {
    if (!profile || profile.name !== name) continue;
    const member = await tx.get('family_members', `${story.familyId}_${id}`);
    addActive(id, member, profile, true);
  }
  for (const invId of Array.isArray(directoryIds) ? directoryIds : []) {
    const existing = await tx.get('story_invitations', invId);
    if (!existing || existing.familyId !== story.familyId || existing.storyId !== story.id || existing.status === 'revoked') continue;
    if (existing.bookProfile?.name !== name) continue;
    const linkedId = existing.targetMemberId || (existing.status === 'approved' ? memberIdFor(invId) : '');
    if (!linkedId || byId.has(linkedId)) continue;
    const member = await tx.get('family_members', `${story.familyId}_${linkedId}`);
    addActive(linkedId, member, existing.bookProfile, true);
  }
  const claim = family?.memberNameClaims?.[claimKey(name)];
  if (claim && claim.name === name && claim.memberId) {
    const holder = await tx.get('family_members', `${story.familyId}_${claim.memberId}`);
    if (holder?.deletedAt) deletedHolder = true;
    else if (holder && !byId.has(claim.memberId)) {
      const bookProf = story.peopleProfiles?.[claim.memberId];
      const inBook = Boolean(bookProf || (story.protagonistMemberIds || []).includes(claim.memberId) || story.legacy?.memberId === claim.memberId);
      addActive(claim.memberId, holder, bookProf, inBook);
    }
  }
  return { candidates: [...byId.values()], deletedHolder };
}
const ownStatus = (inv, principalId) => {
  const applicant = inv.applicants.find(item => item.principalId === principalId);
  return { status: inv.status === 'revoked' ? 'revoked' : applicant?.status || 'unrequested', expiresAtMs: inv.expiresAtMs,
    inviteeName: inv.inviteeName || DEFAULT_INVITEE, relation: inv.relation || DEFAULT_RELATION,
    // 公开邀请必须让落地页知道要先申请、等作者确认，不能直接加入。
    ...(inv.requireApproval === true ? { requireApproval: true } : {}),
    ...(applicant ? { applicantId: applicant.id, verificationCode: applicant.verificationCode } : {}),
    ...(inv.status === 'approved' && inv.recipientPrincipalId === principalId ? {familyId:inv.familyId,storyId:inv.storyId} : {}) };
};

/** 两份偏好从建立关系起就各自独立存放，旧邀请读到的默认值只用于补齐。 */
const withPrefs = inv => ({ ...inv, ...relationshipPrefs(inv) });
/* 新邀请默认由主人推送更新；被邀请方默认接收，但自己那侧的推送仍是询问。
   没有这两份字段的既有关系读取时一律补 push:'ask'，不擅自开启自动推送。 */
const NEW_INVITE_PREFS = { ownerPrefs:{push:'auto',receive:true}, recipientPrefs:{push:'ask',receive:true} };

/* 阅读页只带 (familyId, storyId)：用调用者本人仍生效的授权反查邀请并校验身份。
   主人没有这份授权，别人也拿不到不属于自己的关系；票证/邀请 ID 的旧入口仍兼容。 */
async function recipientInvitation(repo, ctx, familyId, storyId, canary) {
  if (!FAMILY_ID.test(familyId || '') || !STORY.test(storyId || '')) return null;
  const grant = await repo.get('story_grants', grantIdFor(familyId, storyId, ctx.principalId));
  if (grant?.status !== 'active' || grant.familyId !== familyId || grant.storyId !== storyId ||
      grant.principalId !== ctx.principalId || !ID.test(grant.invitationId || '')) return null;
  const id = grant.invitationId;
  const inv = await repo.get('story_invitations', id);
  if (!inv || !canary.has(inv.familyId) || inv.familyId !== familyId || inv.storyId !== storyId ||
      inv.recipientPrincipalId !== ctx.principalId || inv.status !== 'approved' ||
      !Array.isArray(inv.applicants) || inv.applicants.length > 8) return null;
  return { id, inv };
}

/**
 * 撤权要用的网页版本号：取本地授权版本 +1。
 *
 * 撤权本身也要占一个版本号，而且必须比该关系历史上任何一次授权都大，否则网页侧会
 * 把它当成过期请求拒绝（stale_grant_version），权限就撤不掉了。
 * 关系不存在或已非活跃时返回 undefined，让上层按「不带版本号」走兼容路径。
 */
async function grantVersionAfterRevoke(tx, inv, id) {
  if (!inv?.recipientPrincipalId) return undefined;
  const gid = grantIdFor(inv.familyId, inv.storyId, inv.recipientPrincipalId);
  const grant = await tx.get('story_grants', gid);
  if (!grant?.invitationId || !Number.isSafeInteger(grant.version)) return undefined;
  // 撤的必须是这条关系自己的授权：别人的授权不能被我们顺带推高版本号。
  if (grant.invitationId !== id) return undefined;
  return grant.version + 1;
}

/* 移除一段关系：立刻撤销授权、从本书协作者视图摘掉、清掉本书因这段关系产生的更新提醒。
   公开邀请的小程序码短凭据同步失效，之后任何扫码都提示「这份邀请已失效」。
   全局人物库里其他书的资料、双方各自的书稿与已保留副本都不动。
   主人「撤销邀请」与被邀请方「主动退出」共用这一套，在同一个事务里完成。 */
async function revokeRelationship(tx, inv, id) {
  if (inv.recipientPrincipalId) {
    const gid = grantIdFor(inv.familyId,inv.storyId,inv.recipientPrincipalId), grant = await tx.get('story_grants',gid);
    if (grant?.invitationId === id && grant.status === 'active') await tx.set('story_grants',gid,{...grant,status:'revoked',version:grant.version+1});
  }
  await tx.set('story_invitations',id,{...inv,status:'revoked'});
  if (SCENE.test(inv.sceneCode || '')) {
    const scene = await tx.get('story_invite_scenes',inv.sceneCode);
    if (scene?.invitationId === id && scene.revoked !== true)
      await tx.set('story_invite_scenes',inv.sceneCode,{...scene,revoked:true});
  }
  const directoryId = `${inv.familyId}_${inv.storyId}`;
  const directory = await tx.get('story_invite_indexes',directoryId);
  if (Array.isArray(directory?.ids) && directory.ids.includes(id))
    await tx.set('story_invite_indexes',directoryId,{...directory,ids:directory.ids.filter(item=>item!==id)});
  for (const principalId of new Set([inv.ownerPrincipalId,inv.recipientPrincipalId].filter(Boolean))) {
    const inbox = await tx.get(FRIEND_LETTER_INBOX,principalId);
    if (!Array.isArray(inbox?.letters)) continue;
    const kept = inbox.letters.filter(letter => letter.familyId!==inv.familyId || letter.storyId!==inv.storyId ||
      (principalId===inv.recipientPrincipalId ? letter.invitationId!==id : letter.editorPrincipalId!==inv.recipientPrincipalId));
    if (kept.length!==inbox.letters.length) await tx.set(FRIEND_LETTER_INBOX,principalId,{...inbox,letters:kept});
  }
}

const WEB_SYNC_ATTEMPTS = 3;
const WEB_SYNC_RETRY_MS = 400;

/**
 * 收到 stale_grant_version 时，先确认「本地最新有效授权」与「用户这次的意图」，
 * 再决定要不要重发。绝不读一下网页版本号就 +1 把旧请求原样再发一遍：
 * 本地可能已经撤权、降级或缩小了范围，那样重发等于把已取消的权限恢复回去。
 *
 * 同步（sync）与撤权（revoke）意图相反，判据也相反：
 *   sync   → 本地必须仍是同一条 active 授权、版本没被后来操作超过、范围与本次请求一致；
 *            任一不满足就整次放弃，并把失败如实留在邀请上。
 *   revoke → 本地必须确实已撤/降级；网页若已经是 revoked 且水位不低于本次，直接算收敛完成，
 *            不必再发一次；否则带着不低于网页水位的版本把撤权做完（偏向撤权，不会扩权）。
 */
async function staleDecision(repo, options, request, kind, version) {
  const current = Number.isSafeInteger(version) ? version : 0;
  const watermark = await webGrantWatermark(repo, options, request);
  const gid = request.recipientPrincipalId
    ? grantIdFor(request.familyId, request.storyId, request.recipientPrincipalId) : '';
  const [grant, inv] = await Promise.all([
    gid ? repo.get('story_grants', gid) : Promise.resolve(undefined),
    request.invitationId ? repo.get('story_invitations', request.invitationId) : Promise.resolve(undefined),
  ]);
  const localVersion = Number.isSafeInteger(grant?.version) ? grant.version : 0;
  const webVersion = Number.isSafeInteger(watermark?.version) ? watermark.version : 0;

  if (kind === 'sync') {
    if (!grant || grant.status !== 'active' || grant.invitationId !== request.invitationId || grant.permissions?.copy !== true)
      return { action: 'abort', reason: '本地这条授权已经撤销或换人，旧请求不再重发，避免恢复已取消的权限。' };
    if (!inv || inv.status !== 'approved')
      return { action: 'abort', reason: '本地邀请状态已经变了，旧请求不再重发。' };
    if (Number.isSafeInteger(request.grantVersion) && localVersion > request.grantVersion)
      return { action: 'abort', reason: '本地已有更新的授权变更，这个旧请求不再重发。' };
    const localKeys = Array.isArray(grant.scope?.chapterIds) ? [...grant.scope.chapterIds].sort() : [];
    const wantedKeys = Array.isArray(request.chapterKeys) ? [...request.chapterKeys].sort() : [];
    if (wantedKeys.length && JSON.stringify(localKeys) !== JSON.stringify(wantedKeys))
      return { action: 'abort', reason: '本地授权范围已经缩小或改变，旧请求不再重发，避免恢复已取消的章节或成片。' };
    if (watermark?.state === 'revoked' && request.reinvited !== true)
      return { action: 'abort', reason: '网页端这条协作已经撤销，请由用户重新确认后再发起。' };
    // 确认过本地仍是同一份有效授权、用户意图没变，才把水位抬到两端之上再试一次。
    const next = Math.max(webVersion, localVersion, current) + 1;
    return { action: 'retry', version: next };
  }

  // 降级保留本地阅读和已批准邀请；彻底撤权则要求本地授权及邀请均已撤销。
  const demoted = request.reason === 'demoted_to_reader';
  const unchanged = grant?.invitationId === request.invitationId &&
    (!Number.isSafeInteger(request.grantVersion) || localVersion <= Math.max(current, request.grantVersion));
  const valid = unchanged && (demoted
    ? inv?.status === 'approved' && grant.status === 'active' && grant.permissions?.read === true && grant.permissions.copy !== true
    : inv?.status === 'revoked' && grant.status === 'revoked');
  if (!valid)
    return { action: 'abort', reason: '本地授权已变化或未完成对应撤权，不重发旧请求。' };
  if (watermark && watermark.state === 'revoked' && webVersion >= current)
    return { action: 'done', version: webVersion };
  return { action: 'retry', version: Math.max(webVersion, localVersion, current, 1) };
}

/**
 * 网页同步最多跑几轮、每轮怎么收敛。
 *
 * 三个冲突码各有各的处理方式，绝不能一律当成「网络慢」：
 *   collaboration_busy     对方刚好也在改 → 等一会儿**沿用原版本号**重试（改的是同一件事）。
 *   stale_grant_version    先由 staleDecision 核对本地最新授权与用户意图，再决定是否重发。
 *   grant_version_conflict 同版本号却内容不同 → 不重试。这说明两边对「同一版本该是什么」
 *                          理解不一致，自动重来只会反复撞同一堵墙，必须如实报给用户。
 *
 * 其余情况（含 STORY_ACCESS_NOT_READY 这类暂时读不到）也不重试：改权不是幂等读，
 * 盲目重发可能覆盖别人刚拿到的范围。
 */
async function runWebAttempt(repo, options, request, kind) {
  let version = Number.isSafeInteger(request.grantVersion) && request.grantVersion > 0 ? request.grantVersion : undefined;
  let last = { ok: false, reason: '网页协作暂时无法同步', code: 'unavailable' };
  for (let attempt = 0; attempt < WEB_SYNC_ATTEMPTS; attempt++) {
    const outcome = kind === 'revoke'
      ? await webRevokeRequest(repo, options, { ...request, grantVersion: version })
      : await webCollaborationRequest(repo, options, { ...request, grantVersion: version });
    if (outcome.ok) return { ...outcome, grantVersion: version };
    // 算不出身份链、范围换算不出来、功能没接通：重试也不会变，直接收工。
    if (['not_configured', 'peer_unavailable'].includes(outcome.code)) return outcome;
    last = outcome;
    if (outcome.code === 'collaboration_busy' && attempt < WEB_SYNC_ATTEMPTS - 1) {
      await new Promise(resolve => setTimeout(resolve, WEB_SYNC_RETRY_MS));
      continue;
    }
    if (outcome.code === 'stale_grant_version' && attempt < WEB_SYNC_ATTEMPTS - 1) {
      const decision = await staleDecision(repo, options, request, kind, version);
      if (decision.action === 'done') {
        await persistGrantVersion(repo, request, decision.version);
        return { ok: true, result: { alreadyRevoked: true }, grantVersion: decision.version };
      }
      if (decision.action === 'abort')
        return { ok: false, reason: decision.reason, code: 'stale_grant_version', grantVersion: version };
      version = decision.version;
      // 把收敛后的水位写回本地授权记录，后续操作才会从同一个数继续往上走。
      await persistGrantVersion(repo, request, version);
      continue;
    }
    break;
  }
  return { ...last, grantVersion: version };
}

/** 把收敛后的版本号写回 story_grants，让本地水位与网页侧对齐。 */
async function persistGrantVersion(repo, request, version) {
  if (!request.recipientPrincipalId || !Number.isSafeInteger(version) || version <= 0) return;
  const gid = grantIdFor(request.familyId, request.storyId, request.recipientPrincipalId);
  try {
    await repo.transaction(async tx => {
      const grant = await tx.get('story_grants', gid);
      if (grant?.invitationId !== request.invitationId || grant.version !== request.grantVersion || grant.version >= version) return;
      await tx.set('story_grants', gid, { ...grant, version });
    });
  } catch (error) {
    console.warn('[storyBooks] web grant version writeback skipped', {
      reason: error instanceof Error ? error.message : 'unavailable',
    });
  }
}

/**
 * 把这次同步的结果记在邀请上，并让「人物」列表能如实显示「网页未同步」。
 *
 * 关键点：失败**必须留痕**。以前失败只写一行日志，用户在界面上看到的是「已保存」，
 * 完全不知道网页那一侧还是旧权限。现在失败会写进 invite.webSync，由列表透出去。
 * 记录失败本身也不能失败：它只是提示，写不进去不该反过来让授权出错。
 */
async function recordWebOutcome(repo, request, outcome) {
  if (!request.invitationId) return;
  try {
    const inv = await repo.get('story_invitations', request.invitationId);
    if (!inv) return;
    const webSync = outcome.ok
      ? { state: 'synced', at: Date.now(), ...(Number.isSafeInteger(outcome.grantVersion) ? { grantVersion: outcome.grantVersion } : {}) }
      : { state: 'failed', at: Date.now(), code: outcome.code || 'unavailable', reason: outcome.reason || '网页协作暂时无法同步' };
    await repo.set('story_invitations', request.invitationId, { ...inv, webSync });
  } catch (error) {
    console.warn('[storyBooks] web sync outcome write skipped', {
      reason: error instanceof Error ? error.message : 'unavailable',
    });
  }
}

/**
 * 本地事务提交后才跑的跨端同步。用主人家庭的微信绑定当调用身份，
 * 邀请接受方自己接受时也一样——调用 syncCollaboration 的 subject 必须是主人。
 * 已接通但同步失败只记录原因，绝不回滚已经生效的本地授权。
 */
async function syncPendingCollaboration(repo, options, pending) {
  if (typeof options?.syncCollaboration !== 'function' || !options.bootstrapAppId) return;
  const ownerFamily = await repo.get('families', pending.familyId);
  const ownerOpenid = ownerFamily?._openid;
  if (!ownerOpenid) return;
  const request = { ...pending, ownerOpenid };
  const outcome = await runWebAttempt(repo, options, request, 'sync');
  await recordWebOutcome(repo, request, outcome);
  if (!outcome.ok) console.warn('[storyBooks] web collaboration sync skipped', { reason: outcome.reason, code: outcome.code });
}

/** 撤权同样只在本地撤销生效之后通知网页，失败不影响本地结果。 */
async function revokePendingCollaboration(repo, options, pending) {
  if (typeof options?.revokeCollaboration !== 'function' || !options.bootstrapAppId) return;
  const ownerFamily = await repo.get('families', pending.familyId);
  const ownerOpenid = ownerFamily?._openid;
  if (!ownerOpenid) return;
  const request = { ...pending, ownerOpenid };
  const outcome = await runWebAttempt(repo, options, request, 'revoke');
  await recordWebOutcome(repo, request, outcome);
  if (!outcome.ok) console.warn('[storyBooks] web collaboration revoke skipped', { reason: outcome.reason, code: outcome.code });
}

/**
 * 「人物」列表上补一条「网页已协作」。本地名单先照常返回，网页读不到就少这一条提示。
 * 只回状态词，绝不把 peerSubject 或任何网页侧 id 交给客户端。
 * 网络读放在事务提交之后：它慢或失败都不能拖住、更不能回滚本地名单。
 */
async function annotateWebPending(repo, options, pending, result) {
  const ownerFamily = await repo.get('families', pending.familyId);
  const roster = (pending.roster || []).filter(entry => entry.recipientPrincipalId);
  const ownerOpenid = ownerFamily?._openid;
  // 一趟网页核验算两件事：对得上本地邀请的标「网页已协作」，对不上的单独列一行。
  // 两件事都从同一份网页结果派生——只问网页一次，也不会出现「标了协作又同时列成新人」。
  const collaborators = await webStoryCollaborators(options, pending.storyId, ownerOpenid);
  if (collaborators.length) {
    const found = await inspectWebCollaborators(repo, options, pending.storyId, roster, ownerOpenid, collaborators);
    for (const invitation of result.invitations || []) {
      const match = found.get(invitation.invitationId);
      if (match) invitation.webState = match.state;
    }
  }
  // 只有网页稿才有「网页侧的人」这回事；原生故事不列。
  if (pending.webBook !== true) return result;
  const webOnly = await listWebOnlyCollaborators(repo, options, pending.storyId, roster, ownerOpenid, collaborators);
  if (webOnly.length) result.webCollaborators = webOnly;
  return result;
}

function createInvitationService(repo, options = {}) {
  const { sharedReadFamilyIds = [], publicRollout = false, peoplePilot = false, webBookFamilyIds = [], webBookPublicRollout = false, sharedEditEnabled = false, copyReceiveEnabled = false, now = Date.now, inviteCode, envVersion } = options;
  const hasScopedWebBook =
    (Array.isArray(webBookFamilyIds) && webBookFamilyIds.length > 0) ||
    webBookPublicRollout === true;
  const canary = createCanaryGate(sharedReadFamilyIds, publicRollout === true);
  // 有没有接入网页核验只看调用入口是否注入；读不读得到由运行时决定，不在这里拦。
  const includeWebPeople = typeof options.inspectCollaboration === 'function' && Boolean(options.bootstrapAppId);
  // 跨端同步只能在本地事务提交之后跑：本地授权已经生效，网页失败只记原因，绝不回滚。
  return async (ctx, input, verifyCreate) => {
    if (['inviteQrCode', 'inviteSceneResolve', 'inviteRevoke'].includes(input.action) || SCENE.test(input.sceneCode || '')) {
      await repo.ensureCollection?.('story_invite_scenes');
    }
    let pending = null;
    let result = await repo.transaction(async tx => {
    await assertCurrentIdentity(tx, ctx);
    // 看邀请、接受邀请只凭一份有效邀请通行（邀请所属的主人家庭仍必须在名单里，见下方
    // inv.familyId 检查）。其余动作要求调用者自己在名单里，或已被邀请接纳。
    const byInvitation = input.action === 'inviteGet' || input.action === 'inviteApply' || input.action === 'inviteAccept' || input.action === 'inviteLeave';
    // 扫码落地时只带着短 scene，尚未持有 token，按邀请本身放行。
    const byScene = input.action === 'inviteSceneResolve';
    const byRelationship = input.action === 'inviteSetPrefs' || input.action === 'inviteLeave';
    if (!byInvitation && !byScene && !byRelationship && !await isRolledOut(tx, canary, ctx.familyId)) fail('STORY_ACCESS_DISABLED');
    const time = now();
    if (!Number.isFinite(time)) fail();
    const action = input.action;
    // 扫码落地：把短 scene 换成真实邀请，再由客户端按 token 走原有读取/申请流程。
    // 只按服务端记录核对撤销与过期，不泄露书名或正文。
    if (action === 'inviteSceneResolve') {
      if (!SCENE.test(input.sceneCode || '')) fail();
      const scene = await tx.get('story_invite_scenes', input.sceneCode);
      if (!scene || !ID.test(scene.invitationId || '') || scene.revoked === true ||
          !Number.isFinite(scene.expiresAtMs) || scene.expiresAtMs <= time ||
          !canary.has(scene.familyId)) fail('STORY_INVITE_EXPIRED');
      const sceneInv = await tx.get('story_invitations', scene.invitationId);
      if (!sceneInv || sceneInv.status === 'revoked' || sceneInv.familyId !== scene.familyId || sceneInv.storyId !== scene.storyId ||
          !Number.isFinite(sceneInv.expiresAtMs) || sceneInv.expiresAtMs <= time) fail('STORY_INVITE_EXPIRED');
      return { invitationId: scene.invitationId, requireApproval: sceneInv.requireApproval === true };
    }
    // 主人为一条有效邀请签发小程序码。scene 存进 story_invite_scenes，只留关系引用。
    if (action === 'inviteQrCode') {
      await assertSpaceOwner(tx, ctx);
      if (ID.test(input.invitationId || '')) {
        const id = input.invitationId;
        const inv = await tx.get('story_invitations', id);
        if (!inv || inv.familyId !== ctx.familyId || !canary.has(inv.familyId) ||
            inv.status === 'revoked' || inv.status !== 'pending' || !Number.isFinite(inv.expiresAtMs) || inv.expiresAtMs <= time) fail();
        if (typeof inviteCode !== 'function') throw Object.assign(new Error('小程序码暂时无法生成，请稍后重试'), { code: 'STORY_ACCESS_NOT_READY' });
        let code = inv.sceneCode;
        if (!SCENE.test(code || '')) {
          code = 'i_' + crypto.randomBytes(10).toString('hex');
          await tx.set('story_invite_scenes', code, sceneRecord({ ...inv, id }, time));
          await tx.set('story_invitations', id, { ...inv, sceneCode: code });
        }
        const bytes = await inviteCode({ scene: code, page: INVITE_PAGE,
          envVersion: ['develop', 'trial', 'release'].includes(envVersion) ? envVersion : 'release', checkPath: false, width: 360 });
        if (!Buffer.isBuffer(bytes) || !bytes.length) throw Object.assign(new Error('小程序码返回格式异常，请稍后重试'), { code: 'STORY_ACCESS_NOT_READY' });
        return { sceneCode: code, codeBase64: bytes.toString('base64') };
      }
      return undefined;
    }
    if (action === 'inviteCreate' || action === 'inviteManage') {
      // Retained-copy participant view: the copy owner manages their own push/receive
      // prefs and relationship with the source author without exposing full source admin.
      if (action === 'inviteManage' && input.familyId === ctx.familyId) {
        await assertSpaceOwner(tx, ctx);
        const copyStory = await tx.get('stories', `${ctx.familyId}_${input.storyId}`);
        if (copyStory?.sourcePolicyRequired === true && !copyStory.deletedAt &&
            Array.isArray(copyStory.receivedSources) && copyStory.receivedSources.length &&
            await isRolledOut(tx, canary, ctx.familyId)) {
          const src = copyStory.receivedSources.find(item => item?.sourceFamilyId && item?.sourceStoryId);
          if (!src || !canary.has(src.sourceFamilyId)) fail('STORY_ACCESS_DISABLED');
          const { story: srcStory, space: srcSpace } = await resource(tx, src.sourceFamilyId, src.sourceStoryId, true);
          const srcDir = await tx.get('story_invite_indexes', `${srcStory.familyId}_${srcStory.id}`) || { ids: [] };
          let matchedId = '', matchedInv = null;
          for (const invId of srcDir.ids || []) {
            const candidate = await tx.get('story_invitations', invId);
            if (candidate?.status === 'approved' && candidate.familyId === srcStory.familyId &&
                candidate.storyId === srcStory.id && candidate.recipientPrincipalId === ctx.principalId) {
              matchedId = invId;
              matchedInv = candidate;
              break;
            }
          }
          if (!matchedInv) fail();
          const grant = await tx.get('story_grants', grantIdFor(srcStory.familyId, srcStory.id, ctx.principalId));
          if (grant?.status !== 'active' || grant.invitationId !== matchedId) fail();
          const names = await ownNamesByPrincipal(repo, [srcSpace.principalId, ctx.principalId]);
          const ownerName = names.get(srcSpace.principalId) || '原作者';
          const myName = names.get(ctx.principalId) || '我';
          const sides = relationshipPrefs(matchedInv);
          const copyInfo = await authorizedCopySourcePeople(repo, ctx, copyStory, { serial: true });
          const storyChars = (copyInfo?.sourcePeople || [])
            .filter(person => person?.name && person.roleType !== 'author' && person.relation !== '原作者')
            .map((person, index) => ({
              id: 'source:' + index,
              name: person.name,
              relation: person.relation || '故事人物',
              avatarText: person.avatarText || Array.from(person.name)[0] || '忆',
              isOwner: false,
              bound: false,
              roleType: 'story',
            }));
          return {
            isCopyView: true,
            bookPeople: true,
            familyId: srcStory.familyId,
            sourceFamilyId: srcStory.familyId,
            sourceStoryId: srcStory.id,
            copyAvailable: false,
            story: { id: copyStory.id, title: copyStory.bookTitle || copyStory.title },
            chapters: [],
            people: [
              { id: 'owner', name: myName, relation: '自己', avatarText: Array.from(myName)[0] || '我', isOwner: true, bound: true, roleType: 'author' },
              { id: 'source-owner', name: ownerName, relation: '原作者', avatarText: Array.from(ownerName)[0] || '作', isOwner: false, bound: true, roleType: 'author' },
              ...storyChars,
            ],
            availablePeople: [],
            invitations: [{
              invitationId: matchedId,
              status: 'approved',
              memberId: 'source-owner',
              inviteeName: ownerName,
              relation: '原作者',
              expiresAtMs: matchedInv.expiresAtMs,
              chapterIds: matchedInv.chapterIds || [],
              permissions: matchedInv.permissions || { read: true, forward: false, copy: true, edit: false },
              applicants: [],
              member: { name: ownerName, active: true, chapterIds: matchedInv.chapterIds || [], permissions: matchedInv.permissions || { read: true, copy: true, edit: false } },
              myPrefs: sides.recipientPrefs,
            }],
          };
        }
      }
      if (!canary.has(input.familyId)) fail('STORY_ACCESS_DISABLED');
      const { story, space } = await resource(tx, input.familyId, input.storyId, action === 'inviteManage');
      const owner = ctx.principalId === space.principalId;
      const directoryId = `${input.familyId}_${input.storyId}`;
      const directory = await tx.get('story_invite_indexes', directoryId) || { ids: [] };
      if (!Array.isArray(directory.ids) || directory.ids.length > LIMIT) fail();
      if (action === 'inviteManage') {
        if (!owner) fail();
        await assertSpaceOwner(tx, ctx);
        const chapters = story.currentRevisionId ? await currentChapters(tx, story) : [];
        const invitations = [], webRoster = [], bookPeopleInvitations = [];
        for (const id of directory.ids) {
          const inv = await tx.get('story_invitations', id);
          if (!inv || inv.familyId !== story.familyId || inv.storyId !== story.id) fail();
          // 核验网页协作者只认接受方 principal 与邀请 id，这两项都不进给客户端的展示对象。
          if (includeWebPeople && story.webBook === true && inv.recipientPrincipalId)
            webRoster.push({ invitationId: id, recipientPrincipalId: inv.recipientPrincipalId });
          const linkedId = inv.targetMemberId || (inv.status === 'approved' ? memberIdFor(id) : '');
          const linked = linkedId ? await tx.get('family_members', `${story.familyId}_${linkedId}`) : undefined;
          const profile = linked ? resolveBookProfile(story, linked, [{ ...inv, memberId: linkedId }]) : null;
          const displayName = profile?.name || inv.bookProfile?.name || inv.inviteeName || DEFAULT_INVITEE;
          const displayRelation = profile?.relation || inv.bookProfile?.relation || inv.relation || DEFAULT_RELATION;
          const sides = relationshipPrefs(inv);
          const myPrefs = ctx.principalId === inv.ownerPrincipalId ? sides.ownerPrefs
            : ctx.principalId === inv.recipientPrincipalId ? sides.recipientPrefs : null;
          const invView = { invitationId:id, status:inv.status === 'pending' && inv.expiresAtMs <= time ? 'expired' : inv.status,
            inviteeName:displayName, relation:displayRelation,
            ...(linked && !linked.deletedAt ? {memberId:linkedId} : {}),
            expiresAtMs:inv.expiresAtMs, chapterIds:inv.chapterIds, permissions:inv.permissions,
            // 网页那一侧有没有跟上，只有主人需要知道（改权是他做的）。
            // 只回状态词与中文原因，不把服务端错误码之外的任何东西透给客户端。
            ...(story.webBook && ctx.principalId===inv.ownerPrincipalId && inv.webSync
              ? { webSync: { state: inv.webSync.state === 'synced' ? 'synced' : 'failed',
                  ...(inv.webSync.state === 'synced' ? {} : { code: String(inv.webSync.code || 'unavailable'),
                    reason: String(inv.webSync.reason || '网页协作暂时无法同步') }) } }
              : {}),
            ...(inv.requireApproval === true ? { requireApproval:true } : {}),
            applicants:inv.applicants.map(a=>({applicantId:a.id,displayName:a.displayName,verificationCode:story.webBook?'':a.verificationCode,status:a.status})),
            ...(inv.status === 'approved' ? { member:{...await memberView(tx, inv, id),...(profile?.name ? {name:profile.name} : {})} } : {}),
            ...(story.webBook && ctx.principalId===inv.ownerPrincipalId && inv.status==='approved' &&
              inv.returnedFilm && sides.ownerPrefs.receive && sides.recipientPrefs.push!=='off'
              ? {returnedFilm:inv.returnedFilm.id} : {}),
            ...(inv.status === 'approved' && myPrefs ? { myPrefs } : {}) };
          invitations.push(invView);
          bookPeopleInvitations.push(inv.bookProfile ? { ...invView, bookProfile: inv.bookProfile } : invView);
        }
        const result = { story:{id:story.id,title:story.title}, chapters:chapters.map(c=>({id:c.id,title:c.title})), invitations,
          ...(input.includePeople === true ? {bookPeople:true,familyId:story.familyId,copyAvailable:copyReceiveEnabled === true,
            ...await bookPeople(repo,story,bookPeopleInvitations,await repo.all('family_members',story.familyId,
              {familyId:true,memberId:true,id:true,name:true,relation:true,avatarText:true,role:true,accountId:true,deletedAt:true}))} : {}) };
        // 网页协作只有在有故事引用时才可能对上；把花名册带出去，提交后再核验。
        // webBook 决定要不要额外列出「本地没有邀请、但网页上已经在协作」的人：
        // 主人可能是在电脑上直接拉的人，小程序这边一条记录都没有，不列就完全看不见。
        if (story.webBook === true || webRoster.length) {
          pending = { kind: 'inspect', familyId: story.familyId, storyId: story.id, webBook: story.webBook === true, roster: webRoster };
        }
        return result;
      }
      if (!chapterIds(input.chapterIds) || !input.permissions || input.permissions.read !== true ||
          Object.keys(input.permissions).some(key=>!['read','forward','edit','copy','publish'].includes(key)) ||
          Object.values(input.permissions).some(value=>typeof value!=='boolean')) fail();
      if (input.permissions.publish) fail('STORY_ACCESS_NOT_READY');
      // 只主人可以开公开审批；公开码必须由主人批准，不允许被邀请方代开。
      if (input.requireApproval !== undefined && typeof input.requireApproval !== 'boolean') fail();
      const requireApproval = input.requireApproval === true;
      if (requireApproval && !owner) fail();
      const permissions = {read:true,forward:input.permissions.forward === true,
        edit:input.permissions.edit === true,copy:input.permissions.copy === true,publish:false};
      let parentGrantVersion;
      if (owner) await assertSpaceOwner(tx, ctx);
      else {
        if (permissions.edit || permissions.copy) fail();
        const grant = await tx.get('story_grants', grantIdFor(story.familyId, story.id, ctx.principalId));
        if (permissions.forward || !evaluateStoryAccess({principalId:ctx.principalId,ownerPrincipalId:space.principalId,story,grant,action:'forward',chapterIds:input.chapterIds,nowMs:time})) fail();
        parentGrantVersion = grant.version;
      }
      if (permissions.edit && sharedEditEnabled !== true) fail('STORY_ACCESS_NOT_READY');
      if (permissions.copy && copyReceiveEnabled !== true) fail('STORY_ACCESS_NOT_READY');
      // Provenance-bearing copies cannot be delegated before U3's policy verifier.
      if (story.sourcePolicyRequired === true) fail('STORY_ACCESS_NOT_READY');
      const chapters = await currentChapters(tx, story);
      if (input.chapterIds.some(id=>!chapters.some(c=>c.id===id))) fail();
      // Optional server-only preparation guard runs inside the write transaction.
      if (verifyCreate) await verifyCreate(tx,story);
      const retained = [], retainedInvitations = [];
      for (const id of directory.ids) {
        const old = await tx.get('story_invitations', id);
        if (old && old.status !== 'revoked' && (old.status === 'approved' || old.expiresAtMs > time)) {
          retained.push(id);
          const linkedId = old.targetMemberId || (old.status === 'approved' ? memberIdFor(id) : '');
          retainedInvitations.push(linkedId ? { ...old, memberId: linkedId } : old);
        }
      }
      let targetId = input.targetMemberId;
      let target = targetId !== undefined ? await targetMember(tx,story.familyId,targetId) : undefined;
      if (target && (!owner || target.accountId === space.accountId)) fail();
      const explicitName = typeof input.inviteeName === 'string' && input.inviteeName.trim().length > 0 && input.autoName !== true;
      const lookupName = !target && explicitName ? inviteeName(input.inviteeName) : '';
      const family = await tx.get('families', story.familyId);
      if (!target && owner && explicitName) {
        const { candidates, deletedHolder } = await findNameCandidates(tx, story, space, family, directory.ids, lookupName);
        if (candidates.length > 1) {
          throw Object.assign(new Error(`有不止一位亲友叫「${lookupName}」，请先明确选择要发给哪一位`), {
            code: 'STORY_INVITEE_AMBIGUOUS',
            candidates: candidates.map(item => ({
              memberId: item.memberId,
              name: item.name,
              globalName: item.globalName,
              relation: item.relation,
              inBook: item.inBook,
              bound: item.bound,
            })),
          });
        }
        if (candidates.length === 1) {
          if (input.resendAccepted === true || (input.resolveUniqueByName === true && story.webBook !== true)) {
            targetId = candidates[0].memberId;
            target = candidates[0].member;
          } else {
            alreadyThere();
          }
        } else if (deletedHolder) {
          alreadyThere();
        }
      }
      // Compute display name and relation AFTER target resolution so typed global names
      // and direct picks always use this book's authoritative profile.
      const targetProfile = target ? resolveBookProfile(story, target, retainedInvitations) : null;
      const name = inviteeName(targetProfile ? targetProfile.name : input.inviteeName);
      const relation = inviteeRelation(targetProfile ? targetProfile.relation : input.relation);
      // Resending a book to its already-bound recipient updates that grant and
      // rotates the card strictly by targetMemberId. A name alone never overrides an explicit choice.
      if (input.resendAccepted === true && owner && target) {
        for (const previousId of directory.ids) {
          const previous = await tx.get('story_invitations', previousId);
          if (!['approved','revoked'].includes(previous?.status) || !previous.recipientPrincipalId || previous.creatorPrincipalId !== ctx.principalId ||
              (previous.targetMemberId || memberIdFor(previousId)) !== targetId) continue;
          const recipient = await tx.get('story_principals', previous.recipientPrincipalId);
          const gid = grantIdFor(story.familyId, story.id, previous.recipientPrincipalId);
          const grant = await tx.get('story_grants', gid);
          if (!target.accountId || recipient?.status !== 'active' || recipient.accountId !== target.accountId ||
              !['active','revoked'].includes(grant?.status) || grant.invitationId !== previousId) continue;
          await rate(tx,ctx.principalId,time);
          const token = crypto.randomBytes(24).toString('hex'), id = digest(token);
          const updatedApplicants = Array.isArray(previous.applicants)
            ? previous.applicants.map(a =>
              a && a.principalId === previous.recipientPrincipalId && a.status === 'approved'
                ? { ...a, displayName: name }
                : a)
            : [];
          await tx.set('story_invitations', previousId, {...previous,status:'revoked'});
          await tx.set('story_invitations', id, withPrefs({...previous,status:'approved',targetMemberId:targetId,
            inviteeName:name,relation,autoSyncName:false,applicants:updatedApplicants,
            chapterIds:[...input.chapterIds],permissions,expiresAtMs:time+TTL}));
          await tx.set('story_grants', gid, {...grant,status:'active',version:grant.version+1,invitationId:id,
            scope:{type:'chapters',chapterIds:[...input.chapterIds]},permissions});
          await tx.set('story_invite_indexes',directoryId,{ids:[...retained.filter(oldId=>oldId!==previousId),id]});
          return {invitationId:id,token,expiresAtMs:time+TTL,memberId:targetId,inviteeName:name,relation};
        }
      }
      const replaced = [];
      for (const id of retained) {
        const waiting = await tx.get('story_invitations', id);
        if (!waiting) continue;
        const waitingMemberId = waiting.targetMemberId || (waiting.status === 'approved' ? memberIdFor(id) : '');
        const collides = target
          ? (waitingMemberId === targetId && ['pending','approved'].includes(waiting.status)) ||
            (!waiting.targetMemberId && waiting.status === 'pending' && (waiting.inviteeName === name || (lookupName && waiting.inviteeName === lookupName)))
          : (waiting.status === 'pending' && waiting.inviteeName === name);
        if (collides) {
          // Only the owner may replace their own unaccepted card. Never replace
          // an accepted grant or infer an existing person's identity from a name.
          if (input.renewPending === true && owner && waiting.creatorPrincipalId === ctx.principalId &&
              waiting.status === 'pending' && (waiting.targetMemberId === targetId ||
                (input.resendAccepted === true && target && !waiting.targetMemberId))) replaced.push({id, invitation:waiting});
          else alreadyThere();
        }
      }
      const activeIds = retained.filter(id => !replaced.some(item => item.id === id));
      if (activeIds.length >= LIMIT) fail('STORY_INVITE_LIMIT');
      await rate(tx,ctx.principalId,time);
      for (const item of replaced) await tx.set('story_invitations',item.id,{...item.invitation,status:'revoked'});
      const token = crypto.randomBytes(24).toString('hex'), id = digest(token);
      const autoSyncName = !target && !explicitName;
      const inv = withPrefs({familyId:story.familyId,storyId:story.id,ownerPrincipalId:space.principalId,creatorPrincipalId:ctx.principalId,
        chapterIds:[...input.chapterIds],permissions,inviteeName:name,relation,status:'pending',expiresAtMs:time+TTL,applicants:[],
        autoSyncName,
        ...(requireApproval ? {requireApproval:true} : {}),
        ...(target ? {targetMemberId:targetId} : {}), ...(parentGrantVersion ? {parentGrantVersion} : {}),
        ...NEW_INVITE_PREFS});
      await tx.set('story_invitations',id,withPrefs(inv));
      await tx.set('story_invite_indexes',directoryId,{ids:[...activeIds,id]});
      return {invitationId:id,token,expiresAtMs:inv.expiresAtMs,requireApproval,inviteeName:name,relation,...(target?{memberId:targetId}:{})};
    }
    const relationshipCall = action === 'inviteSetPrefs' || action === 'inviteLeave';
    // 阅读页没有邀请票据：只带 (familyId, storyId)，在事务内反查自己的关系。
    const byGrant = relationshipCall && !input.token && !input.sceneCode && !input.invitationId;
    const byToken = !byGrant && Boolean(input.token) && (action === 'inviteGet' || action === 'inviteApply' || action === 'inviteAccept' || action === 'inviteLeave');
    const bySceneToken = !byGrant && !input.token && SCENE.test(input.sceneCode || '') &&
      (action === 'inviteGet' || action === 'inviteApply' || action === 'inviteAccept' || action === 'inviteLeave');
    let id, inv;
    if (byGrant) {
      const found = await recipientInvitation(tx, ctx, input.familyId, input.storyId, canary);
      if (!found) fail();
      ({ id, inv } = found);
    } else if (bySceneToken) {
      const scene = await tx.get('story_invite_scenes', input.sceneCode);
      if (!scene || !ID.test(scene.invitationId || '') || scene.revoked === true ||
          !Number.isFinite(scene.expiresAtMs) || scene.expiresAtMs <= time ||
          !canary.has(scene.familyId)) fail('STORY_INVITE_EXPIRED');
      id = scene.invitationId;
      inv = await tx.get('story_invitations', id);
      if (!inv || inv.status === 'revoked' || inv.familyId !== scene.familyId || inv.storyId !== scene.storyId ||
          (inv.status !== 'approved' && (!Number.isFinite(inv.expiresAtMs) || inv.expiresAtMs <= time))) fail('STORY_INVITE_EXPIRED');
    } else {
      if (byToken ? !TOKEN.test(input.token || '') : !ID.test(input.invitationId || '')) fail();
      id = byToken ? digest(input.token) : input.invitationId;
      inv = await tx.get('story_invitations',id);
    }
    if (!inv || !canary.has(inv.familyId) || !Array.isArray(inv.applicants) || inv.applicants.length > 8) fail();
    if (!byToken && !bySceneToken && !byGrant && (input.familyId !== inv.familyId || input.storyId !== inv.storyId ||
        (relationshipCall ? ![inv.ownerPrincipalId, inv.recipientPrincipalId].includes(ctx.principalId)
          : ctx.principalId !== inv.ownerPrincipalId))) fail();
    // 主人明确保存后可重新选择当前章节；未选中的新章节不自动分享。
    // 改写、收入副本仍受各自服务端开关约束；授权版本号每次 +1，旧缓存据此失效。
    if (action === 'inviteSetAccess') {
      await assertSpaceOwner(tx,ctx);
      if (ctx.familyId !== inv.familyId || inv.status !== 'approved' || !inv.recipientPrincipalId) fail();
      const next = input.permissions;
      if (!next || next.read !== true || Object.keys(next).some(key=>!['read','edit','copy'].includes(key)) ||
          Object.values(next).some(value=>typeof value !== 'boolean')) fail();
      if (next.edit && sharedEditEnabled !== true) fail('STORY_ACCESS_NOT_READY');
      if (next.copy && copyReceiveEnabled !== true) fail('STORY_ACCESS_NOT_READY');
      const scope = input.chapterIds === undefined ? inv.chapterIds : input.chapterIds;
      const {story} = await resource(tx,inv.familyId,inv.storyId);
      const chapters = await currentChapters(tx,story);
      if (!chapterIds(scope) || scope.some(chapterId => !chapters.some(chapter => chapter.id === chapterId))) fail();
      const gid = grantIdFor(inv.familyId, inv.storyId, inv.recipientPrincipalId), grant = await tx.get('story_grants', gid);
      if (grant?.status !== 'active' || grant.invitationId !== id) fail();
      if (inv.returnedFilm && (!next.copy || !scope.includes(inv.returnedFilm.filmId))) {
        delete inv.returnedFilm;
        await tx.set('story_invitations',id,inv);
      }
      // 本地授权版本每次改权都 +1（旧缓存据此失效）；同一个数同时充当网页侧的
      // grantVersion 水位，这样「本地第几次改」和「网页第几版」始终是同一件事。
      const nextVersion = grant.version + 1;
      await tx.set('story_grants', gid, { ...grant, version:nextVersion, scope:{ type:'chapters', chapterIds:[...scope] },
        permissions:{ read:true, forward:false, edit:next.edit === true, copy:next.copy === true, publish:false } });
      // 改权必须在本地事务提交后同步网页，否则网页那一侧还停在旧范围。
      // 从「可写」降成「只读」在网页侧不是「缩小范围」，而是取消作者资格，
      // 必须走 revokeCollaboration(reason: "demoted_to_reader")：只传新范围会被判 read_only_grant 拒绝。
      const demoted = next.copy !== true;
      pending = { kind: demoted ? 'revoke' : 'sync', demoted: demoted,
        familyId: inv.familyId, storyId: inv.storyId, invitationId: id,
        recipientPrincipalId: inv.recipientPrincipalId,
        chapterKeys: Array.isArray(input.chapterIds) ? [...input.chapterIds] : inv.chapterIds,
        permissions: { read:true, edit:next.edit === true, copy:next.copy === true },
        grantVersion: nextVersion,
        allowScopeUpdate: true,
        ...(demoted ? { reason: 'demoted_to_reader' } : {}) };
      return { ok:true, grantVersion: nextVersion };
    }
    // 每个人只能改自己那一份偏好，绝不互相覆盖，也不带任何章节授权。
    if (action === 'inviteSetPrefs') {
      if (inv.status !== 'approved') fail();
      const side = ctx.principalId === inv.ownerPrincipalId ? 'ownerPrefs'
        : ctx.principalId === inv.recipientPrincipalId ? 'recipientPrefs' : '';
      if (!side) fail();
      const patch = sanitizePrefsPatch(input.prefs);
      if (!patch) fail();
      const sides = relationshipPrefs(inv);
      const next = { ...sides[side], ...patch };
      await tx.set('story_invitations',id,withPrefs({...inv,[side]:next}));
      return { ok:true, prefs:next };
    }
    // 被邀请方主动退出：凭邀请通行，走与主人撤销完全相同的一套清理。
    if (action === 'inviteLeave') {
      if (ctx.principalId !== inv.recipientPrincipalId || inv.status !== 'approved') fail();
      const leftVersion = await grantVersionAfterRevoke(tx, inv, id);
      await revokeRelationship(tx,inv,id);
      // 从未被接受过的邀请（如公开待审批、被主人撤回）没有协作者，不必通知网页。
      if (inv.recipientPrincipalId) pending = { kind: 'revoke', familyId: inv.familyId, storyId: inv.storyId, invitationId: id,
        recipientPrincipalId: inv.recipientPrincipalId, reason: 'left', grantVersion: leftVersion };
      return {ok:true};
    }
    // Revocation remains available after source deletion/expiry; it never reads the manuscript.
    if (action === 'inviteRevoke') {
      await assertSpaceOwner(tx,ctx);
      if (ctx.familyId !== inv.familyId) fail();
      const revokeVersion = await grantVersionAfterRevoke(tx, inv, id);
      await revokeRelationship(tx,inv,id);
      if (inv.recipientPrincipalId) pending = { kind: 'revoke', familyId: inv.familyId, storyId: inv.storyId, invitationId: id,
        recipientPrincipalId: inv.recipientPrincipalId, reason: 'revoked', grantVersion: revokeVersion };
      return {ok:true};
    }
    const {story,space} = await resource(tx,inv.familyId,inv.storyId);
    if (inv.status === 'revoked') fail();
    if (inv.status !== 'approved' && inv.expiresAtMs <= time) fail();
    await sourceCheck(tx,inv,story,space,time);
    // Existing-person binding is only completed by the accepting account.
    const web=story.webBook===true;
    if (inv.targetMemberId && (action==='inviteApply' || (!web && action==='inviteDecide'))) fail();
    const resolveCurrentInviteDisplay = async () => {
      const linkedMemberId = inv.targetMemberId || (inv.status === 'approved' ? memberIdFor(id) : '');
      const hasStoryOverride = Boolean(linkedMemberId && typeof story?.peopleProfiles?.[linkedMemberId]?.name === 'string' && story.peopleProfiles[linkedMemberId].name.trim());
      const hasInviteOverride = Boolean(typeof inv?.bookProfile?.name === 'string' && inv.bookProfile.name.trim());
      if (!linkedMemberId || (!hasStoryOverride && !hasInviteOverride)) {
        return { hasBookOverride: false, viewInv: inv, name: inv.inviteeName || DEFAULT_INVITEE, relation: inv.relation || DEFAULT_RELATION };
      }
      const linkedMember = await tx.get('family_members', `${inv.familyId}_${linkedMemberId}`);
      const profile = resolveBookProfile(
        story,
        linkedMember || { id: linkedMemberId, name: inv.inviteeName || DEFAULT_INVITEE, relation: inv.relation || DEFAULT_RELATION },
        [inv],
      );
      const name = profile.name || inv.inviteeName || DEFAULT_INVITEE;
      const relation = profile.relation || inv.relation || DEFAULT_RELATION;
      return { hasBookOverride: true, viewInv: { ...inv, inviteeName: name, relation }, name, relation };
    };
    if (action === 'inviteGet') {
      const current = await resolveCurrentInviteDisplay();
      return ownStatus(current.viewInv, ctx.principalId);
    }
    if (action === 'inviteAccept' || (web && action==='inviteDecide')) {
      const confirming=action==='inviteDecide';
      // 公开邀请（requireApproval）绝不允许被邀请方直接加入变 approved；
      // 只能先走 inviteApply 进 pending，再由主人 inviteDecide 批准。
      if (!confirming && inv.requireApproval === true && inv.status !== 'approved') fail('STORY_INVITE_APPROVAL_REQUIRED');
      let principalId=ctx.principalId;
      if(confirming){
        await assertSpaceOwner(tx,ctx);
        const applicant=inv.applicants.find(a=>a.id===input.applicantId && a.status==='pending');
        await rate(tx,ctx.principalId,time);
        if(inv.status!=='pending'||ctx.familyId!==inv.familyId||input.decision!=='approve'||
          !applicant || !applicant.verificationCode || applicant.verificationCode!==input.verificationCode)fail();
        principalId=applicant.principalId;
      }
      if (principalId === inv.ownerPrincipalId) fail();
      const previous = inv.applicants.find(a => a.principalId === principalId);
      if (previous?.status === 'rejected') fail();
      if (inv.status === 'approved' && inv.recipientPrincipalId !== ctx.principalId) fail();
      if (inv.status === 'approved') {
        const current = await resolveCurrentInviteDisplay();
        const displayName = current.hasBookOverride
          ? current.name
          : (inv.requireApproval === true ? (previous?.displayName || inv.inviteeName || DEFAULT_INVITEE) : (inv.inviteeName || previous?.displayName || DEFAULT_INVITEE));
        return { ...ownStatus(current.viewInv, ctx.principalId), displayName };
      }
      const recipient = await tx.get('story_principals', principalId);
      const allowedByPilot = !peoplePilot || (hasScopedWebBook
        ? (!web || webBookPublicRollout || webBookFamilyIds.includes(recipient?.familyId))
        : sharedReadFamilyIds.includes(recipient?.familyId));
      if (recipient?.status !== 'active' || !allowedByPilot) fail();
      const recipientAccount = await tx.get('user_accounts', recipient.accountId);
      const rawAccountName = typeof recipientAccount?.displayName === 'string' ? recipientAccount.displayName.trim() : '';
      const accountName = rawAccountName && rawAccountName.length <= 30 && !NAME_BAD.test(rawAccountName) ? rawAccountName : '';
      const target = inv.targetMemberId ? await targetMember(tx,inv.familyId,inv.targetMemberId) : undefined;
      if (target?.accountId && target.accountId !== recipient.accountId) fail();
      const chapters = await currentChapters(tx, story);
      if (inv.chapterIds.some(chapterId => !chapters.some(c => c.id === chapterId))) fail();
      const gid = grantIdFor(inv.familyId, inv.storyId, principalId), earlier = await tx.get('story_grants', gid);
      if (earlier?.status === 'active') fail(); // 不静默替换或放大已有授权。
      if(!confirming)await rate(tx, principalId, time);
      const grantVersion = (earlier?.version || 0) + 1;
      await tx.set('story_grants', gid, { familyId:inv.familyId, storyId:inv.storyId, principalId,
        ownerPrincipalId:inv.ownerPrincipalId, status:'active', version:grantVersion,
        scope:{ type:'chapters', chapterIds:inv.chapterIds }, permissions:inv.permissions, invitationId:id });
      const targetProfile = target ? resolveBookProfile(story, target, [inv]) : null;
      const memberId = inv.targetMemberId || memberIdFor(id), relation = targetProfile?.relation || inv.relation || DEFAULT_RELATION;
      const existingMember = await tx.get('family_members', `${inv.familyId}_${memberId}`);
      const ownerFamily = await tx.get('families', inv.familyId);
      const claims = { ...(ownerFamily?.memberNameClaims || {}) };
      const baseName = targetProfile?.name || inv.inviteeName || DEFAULT_INVITEE;
      let displayName = baseName;
      let renamedFromDefault = false;
      // 仅对「新增人物且发送时留空（autoSyncName !== false）」自动采用对方真实称呼；
      // 明确填写了「亲友」或已有档案/本书专称时，绝不改写全局姓名、关系、头像或占用表。
      const canAutoName = !target && !existingMember && !story.peopleProfiles?.[memberId]?.name &&
        baseName === DEFAULT_INVITEE && Boolean(accountName) && inv.autoSyncName !== false;
      if (canAutoName) {
        const nextKey = claimKey(accountName), held = claims[nextKey];
        const holder = held && held.memberId !== memberId ? await tx.get('family_members', `${inv.familyId}_${held.memberId}`) : undefined;
        if (!holder) { displayName = accountName; renamedFromDefault = true; }
      }
      if (renamedFromDefault) inv.inviteeName = displayName;
      inv.applicants = [{ id:crypto.randomBytes(12).toString('hex'), principalId, displayName, verificationCode:'', status:'approved' }];
      inv.status = 'approved'; inv.recipientPrincipalId = principalId; inv.acceptedAtMs = time;
      await tx.set('story_invitations', id, inv);
      if (target) {
        if (!target.accountId) {
          await tx.set('family_members', `${inv.familyId}_${memberId}`, { ...target, accountId: recipient.accountId });
        }
      } else if (existingMember && !existingMember.accountId) {
        await tx.set('family_members', `${inv.familyId}_${memberId}`, { ...existingMember, accountId: recipient.accountId });
      }
      if (!existingMember) {
        const key = claimKey(displayName), held = claims[key];
        if (held && (held.name !== displayName || held.memberId !== memberId) && await tx.get('family_members', `${inv.familyId}_${held.memberId}`)) alreadyThere();
        claims[key] = { name: displayName, memberId };
        await tx.set('families', inv.familyId, { ...ownerFamily, memberNameClaims: claims });
        await tx.set('family_members', `${inv.familyId}_${memberId}`, { familyId:inv.familyId, memberId, id:memberId, accountId:recipient.accountId,
          name:displayName, relation, avatarText:Array.from(displayName)[0] || '忆', role:'contributor', kind:'person', invitationId:id });
      }
      await tx.set(ADMISSIONS, recipient.familyId, { familyId:recipient.familyId, principalId,
        status:'active', sourceFamilyId:inv.familyId, invitationId:id, createdAtMs:time });
      // 直接接受（私发）与主人批准（公开）都可能第一次让关系生效，提交后统一同步网页。
      pending = { kind: 'sync', familyId: inv.familyId, storyId: inv.storyId, invitationId: id, chapterKeys: inv.chapterIds,
        permissions: inv.permissions, recipientPrincipalId: principalId, grantVersion, reinvited: earlier?.status === 'revoked' };
      return confirming ? {ok:true} : { ...ownStatus(inv, principalId), displayName };
    }
    if (action === 'inviteApply') {
      const previous = inv.applicants.find(a=>a.principalId===ctx.principalId);
      if (previous?.status === 'rejected' || (inv.status === 'approved' && inv.recipientPrincipalId !== ctx.principalId)) fail();
      if (previous) return ownStatus(inv,ctx.principalId);
      if (ctx.principalId === inv.ownerPrincipalId || inv.applicants.length >= 8) fail('STORY_INVITE_LIMIT');
      if (typeof input.displayName !== 'string' || !input.displayName.trim() || input.displayName.length > 30 || /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(input.displayName)) fail();
      await rate(tx,ctx.principalId,time);
      inv.applicants.push({id:crypto.randomBytes(12).toString('hex'),principalId:ctx.principalId,displayName:input.displayName.trim(),verificationCode:crypto.randomBytes(4).toString('hex'),status:'pending'});
      await tx.set('story_invitations',id,withPrefs(inv));
      return ownStatus(inv,ctx.principalId);
    }
    if (action !== 'inviteDecide') fail();
    await assertSpaceOwner(tx,ctx);
    if (ctx.familyId !== inv.familyId || !['approve','reject'].includes(input.decision)) fail();
    const applicant = inv.applicants.find(a=>a.id===input.applicantId);
    if (!applicant || applicant.verificationCode !== input.verificationCode) fail();
    if (inv.status === 'approved') {
      if (input.decision !== 'approve' || inv.recipientPrincipalId !== applicant.principalId) fail();
      const grant = await tx.get('story_grants',grantIdFor(inv.familyId,inv.storyId,applicant.principalId));
      if (grant?.status !== 'active' || grant.invitationId !== id) fail();
      return {ok:true};
    }
    if (input.decision === 'reject') applicant.status = 'rejected';
    else {
      if (applicant.status !== 'pending') fail();
      const recipient = await tx.get('story_principals',applicant.principalId);
      if (recipient?.status !== 'active' || !canary.has(recipient.familyId)) fail();
      const chapters = await currentChapters(tx,story);
      if (inv.chapterIds.some(id=>!chapters.some(c=>c.id===id))) fail();
      const gid=grantIdFor(inv.familyId,inv.storyId,applicant.principalId), previous=await tx.get('story_grants',gid);
      if (previous?.status === 'active') fail(); // Never silently replace or widen an existing grant.
      const grantVersion = (previous?.version || 0) + 1;
      await tx.set('story_grants',gid,{familyId:inv.familyId,storyId:inv.storyId,principalId:applicant.principalId,
        ownerPrincipalId:inv.ownerPrincipalId,status:'active',version:grantVersion,scope:{type:'chapters',chapterIds:inv.chapterIds},permissions:inv.permissions,invitationId:id});
      inv.status='approved';inv.recipientPrincipalId=applicant.principalId;
      for (const item of inv.applicants) item.status=item.id===applicant.id?'approved':'rejected';
      // 这条关系刚在本地生效；提交后按同一范围同步到网页，重复批准走上面的早返回不再同步。
      pending = { kind: 'sync', familyId: inv.familyId, storyId: inv.storyId, invitationId: id, chapterKeys: inv.chapterIds,
        permissions: inv.permissions, recipientPrincipalId: applicant.principalId, grantVersion, reinvited: previous?.status === 'revoked' };
    }
    await tx.set('story_invitations',id,withPrefs(inv));
    return {ok:true};
  });
    if (pending?.kind === 'sync') await syncPendingCollaboration(repo, options, pending);
    // 核验结果是给列表补显示用的，读得到就带上，读不到就照原样返回。
    else if (pending?.kind === 'inspect') result = await annotateWebPending(repo, options, pending, result);
    // 撤权只改网页侧状态，本地回执不受影响；失败原因已写进日志。
    else if (pending?.kind === 'revoke') await revokePendingCollaboration(repo, options, pending);
    return result;
  };
}
module.exports = { createInvitationService, recipientInvitation };
