// 小程序侧 identity 与网页侧 subject 的换算，以及两个跨端同步入口。
//
// 网页协作接口只认 shiguang:<sha256(appid:openid)>，而小程序侧只有 principalId。
// 唯一可用的换算依据是这条链：principalId -> story_principals.familyId -> families._openid。
// 四个条件必须同时成立（principal 有效、family 属于同一 account、family 有 _openid、
// appId 就是本小程序的 appId），任何一条不成立就返回 null —— 绝不按姓名、头像或
// 书名猜一个身份出来。
//
// 两个同步入口都必须在本地事务提交之后调用：本地授权已经生效，网页同步失败只带回
// 原因，绝不能让本地邀请回滚或撤权失败。网页能力未开启时 options 里没有这两个函数，
// 一律按「尚未接通」跳过，保持原有行为不变。

const crypto = require('node:crypto');
const { PRINCIPAL_ID, FAMILY_ID } = require('./identity');
const { scopeForKeys, webSyncPlan } = require('./collaborationScope');

const subjectFor = (appId, openid) =>
  `shiguang:${crypto.createHash('sha256').update(`${appId}:${openid}`).digest('hex')}`;

async function peerSubjectFor(repo, principalId, appId, bootstrapAppId) {
  if (!PRINCIPAL_ID.test(principalId || '')) return null;
  // 只用本小程序的 appId 派生：换 app 后旧 alias 不能折算成网页身份。
  if (typeof appId !== 'string' || !appId || appId !== bootstrapAppId) return null;
  const principal = await repo.get('story_principals', principalId);
  if (!principal || principal.status !== 'active' || !FAMILY_ID.test(principal.familyId || '') ||
      typeof principal.accountId !== 'string') return null;
  const family = await repo.get('families', principal.familyId);
  if (!family || family.ownerAccountId !== principal.accountId) return null;
  const openid = family._openid;
  if (typeof openid !== 'string' || !openid || openid.length > 128) return null;
  return subjectFor(appId, openid);
}

/**
 * 邀请获批后把这次协作同步到网页。
 * 未接通、身份链不完整、范围换算不出来时静默跳过（不抛错、不猜一个近似范围）。
 *
 * grantVersion 是这条关系的单调水位：服务端一旦记录过版本号，之后任何不带版本号的
 * 改权/撤权都会被判成「过期请求」拒绝。所以只要本次操作算出了版本号，就必须原样带上；
 * 算不出来时宁可整条不带（兼容老服务端），也绝不在这里编一个假版本。
 */
async function webCollaborationRequest(repo, options, input) {
  if (typeof options?.syncCollaboration !== 'function' || !options.bootstrapAppId) return { ok: false, reason: '网页协作尚未接通', code: 'not_configured' };
  const plan = webSyncPlan(options, input.permissions, input.chapterKeys);
  if (!plan.ok) return plan;
  const peerSubject = await peerSubjectFor(repo, input.recipientPrincipalId, options.bootstrapAppId, options.bootstrapAppId);
  if (!peerSubject) return { ok: false, reason: '对方还不是已验证的微信账号，等他登录网页后再同步', code: 'peer_unavailable' };
  const scope = scopeForKeys(input.chapterKeys);
  try {
    const result = await options.syncCollaboration(
      { APPID: options.bootstrapAppId, OPENID: input.ownerOpenid },
      { storyId: input.storyId, peerSubject, invitationId: input.invitationId, invitationStatus: 'approved',
        role: plan.role, scopeKind: scope.scopeKind,
        // full 由 scopeKind 表达；chapters/films 各自只传自己那一列，绝不补空数组。
        ...(scope.scopeKind === 'full' || scope.scopeKind === 'films' ? {} : { chapterIds: scope.chapterIds }),
        ...(scope.scopeKind === 'full' || scope.scopeKind === 'chapters' ? {} : { filmExportedAts: scope.filmExportedAts }),
        // 改权场景或作者显式发出完整工程私发邀请卡时允许升级（B 端保留旧成片副本与回传）。
        allowScopeUpdate: input.allowScopeUpdate === true || scope.scopeKind === 'full',
        ...(Number.isSafeInteger(input.grantVersion) && input.grantVersion > 0
          ? { grantVersion: input.grantVersion } : {}) },
    );
    return { ok: true, result };
  } catch (error) {
    // 网页暂时读不到不该影响本地已经生效的邀请；把原因与码一起带回给调用方记录。
    return { ok: false, reason: error instanceof Error ? error.message : '网页协作暂时无法同步',
      code: error?.code || 'unavailable' };
  }
}

/**
 * 读一次这条关系在网页端的当前水位。
 *
 * 只在收到 stale_grant_version 时用：服务端的版本号比我们本地高（通常是对方在网页端
 * 先改过），我们不知道它到几了。inspectCollaboration 会把当前的 grantVersion 告诉我们，
 * 据此把本地水位抬到它之上再重试，而不是盲目自增——盲增可能永远追不上。
 * 老服务端不透出 grantVersion，返回 null，此时保持本地水位不变。
 */
async function webGrantWatermark(repo, options, input) {
  if (typeof options?.inspectCollaboration !== 'function' || !options.bootstrapAppId) return null;
  const peerSubject = await peerSubjectFor(repo, input.recipientPrincipalId, options.bootstrapAppId, options.bootstrapAppId);
  if (!peerSubject) return null;
  try {
    const result = await options.inspectCollaboration(
      { APPID: options.bootstrapAppId, OPENID: input.ownerOpenid },
      input.storyId, peerSubject);
    const version = result?.grantVersion;
    if (!Number.isSafeInteger(version) || version < 0) return null;
    return { version, state: typeof result?.grantState === 'string' ? result.grantState : undefined };
  } catch (error) {
    console.warn('[storyBooks] web grant watermark read skipped', {
      reason: error instanceof Error ? error.message : 'unavailable',
    });
    return null;
  }
}

const WEB_STORY_REF = /^story-web-[1-9]\d{0,14}-[a-f0-9]{32}$/;
const WEB_SUBJECT = /^shiguang:[a-f0-9]{64}$/;
const RELATION_ID = /^[a-f0-9]{64}$/;
const SCOPE_KINDS = ['full', 'chapters', 'films', 'chapters_and_films'];

/**
 * 网页协作者的关系键：只由「服务端签发的 storyId + 可信派生的 peerSubject」算出来。
 * 不含姓名、头像、书名或邮箱，也绝不是按这些猜出来的账号。它只是给小程序端一个
 * 稳定的句柄，网页侧身份本身永远不离开云函数。
 */
function relationIdFor(storyId, peerSubject) {
  return crypto.createHash('sha256').update(`web-collab-relation:${storyId}:${peerSubject}`).digest('hex');
}

/** 把整书核验结果折算成一条可管理的关系；只认可信 subject 派生出的关系键。 */
async function webRelationFor(options, storyId, relationId, ownerOpenid) {
  if (!RELATION_ID.test(relationId || '') || !WEB_STORY_REF.test(storyId || '')) return null;
  const list = await webStoryCollaborators(options, storyId, ownerOpenid);
  for (const item of list) {
    if (!WEB_SUBJECT.test(item?.peerSubject || '') || item.state === 'pending_web_login') continue;
    if (relationIdFor(storyId, item.peerSubject) === relationId)
      return { peerSubject: item.peerSubject, item };
  }
  return null;
}

/** 只把展示需要的字段投给小程序；threadId / handoffId / copyRef / peerSubject 一概不出云函数。 */
function webCollaboratorView(item, relationId) {
  const prefs = item?.preferences;
  const side = value => ({ push: value?.push === true, receive: value?.receive === true });
  return {
    relationId,
    authorName: typeof item?.authorName === 'string' && item.authorName ? item.authorName : '朋友',
    scopeKind: SCOPE_KINDS.includes(item?.scopeKind) ? item.scopeKind : '',
    grantedChapterIds: Array.isArray(item?.grantedChapterIds) ? item.grantedChapterIds : [],
    grantedFilmExportedAts: Array.isArray(item?.grantedFilmExportedAts) ? item.grantedFilmExportedAts : [],
    hasVideoAccess: item?.hasVideoAccess === true,
    hasRawMaterialAccess: item?.hasRawMaterialAccess === true,
    role: item?.role === 'author' ? 'author' : 'reader',
    state: typeof item?.state === 'string' ? item.state : '',
    grantVersion: Number.isSafeInteger(item?.grantVersion) && item.grantVersion > 0 ? item.grantVersion : 0,
    grantState: item?.grantState === 'revoked' ? 'revoked' : item?.grantState === 'active' ? 'active' : '',
    preferences: prefs && typeof prefs === 'object'
      ? { owner: side(prefs.owner), friend: side(prefs.friend || prefs.peer) } : null,
  };
}

/** 与 B 端 validateScopeRequest 同口径：四种范围，组合不对就地拒绝，不猜一个近似范围。 */
function validateWebScope(input) {
  const scopeKind = input?.scopeKind;
  if (!SCOPE_KINDS.includes(scopeKind)) return { ok: false, code: 'invalid_scope_combination', reason: '请选择要开放的章节或成片。' };
  const ids = value => Array.isArray(value) && value.every(n => Number.isSafeInteger(n) && n >= 0);
  const chapters = input?.chapterIds, films = input?.filmExportedAts;
  if (chapters !== undefined && !ids(chapters)) return { ok: false, code: 'invalid_chapter_scope', reason: '章节编号不对，请刷新后重新选择。' };
  if (films !== undefined && !ids(films)) return { ok: false, code: 'invalid_film_scope', reason: '成片编号不对，请刷新后重新选择。' };
  const hasChapters = Array.isArray(chapters) && chapters.length > 0, hasFilms = Array.isArray(films) && films.length > 0;
  if (scopeKind === 'full' && (chapters !== undefined || films !== undefined))
    return { ok: false, code: 'invalid_scope_combination', reason: '整本共创不用再单独选章节或成片。' };
  if (scopeKind === 'chapters' && (!hasChapters || films !== undefined))
    return { ok: false, code: 'invalid_chapter_scope', reason: '只开放章节时请只选章节。' };
  if (scopeKind === 'films' && (!hasFilms || chapters !== undefined))
    return { ok: false, code: 'invalid_film_scope', reason: '只开放成片时请只选成片。' };
  if (scopeKind === 'chapters_and_films' && (!hasChapters || !hasFilms))
    return { ok: false, code: 'invalid_scope_combination', reason: '章节和成片都要选到。' };
  if (Array.isArray(chapters) && chapters.includes(0) && chapters.length > 1)
    return { ok: false, code: 'invalid_chapter_scope', reason: '平台发布草稿不能和正文章节一起开放。' };
  return { ok: true, scopeKind, chapterIds: chapters, filmExportedAts: films };
}

/**
 * 确认「本地最新有效授权及用户意图」：客户端必须把它打开详情时看到的网页水位带回来。
 * 对不上就说明这期间对方或网页端改过，旧意图不能再拿去改权，避免恢复已撤销或缩小的范围。
 */
function webIntentMatches(view, expectedVersion) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion !== view.grantVersion)
    return { ok: false, code: 'stale_grant_version', reason: '这期间网页上的权限已经变过了，请刷新后再改。' };
  return { ok: true };
}

function webCallError(error) {
  const code = typeof error?.code === 'string' ? error.code : 'unavailable';
  return { ok: false, code, reason: error instanceof Error ? error.message : '网页协作暂时无法同步，请稍后重试。' };
}

function webCallContext(options, ownerOpenid) {
  return { APPID: options.bootstrapAppId, OPENID: ownerOpenid };
}

/** 查这条网页协作关系的最新状态（小程序「查看更新」用）。 */
async function webCollaboratorDetail(options, storyId, relationId, ownerOpenid) {
  const found = await webRelationFor(options, storyId, relationId, ownerOpenid);
  if (!found) return { ok: false, code: 'relation_unavailable', reason: '这条协作关系已经对不上了，请刷新人物名单。' };
  return { ok: true, relation: webCollaboratorView(found.item, relationId) };
}

/** 改权/缩权：只改用户刚选的范围，版本号在已确认的当前水位之上递增。 */
async function webCollaboratorSetAccess(options, storyId, relationId, ownerOpenid, input) {
  const scope = validateWebScope(input);
  if (!scope.ok) return scope;
  const found = await webRelationFor(options, storyId, relationId, ownerOpenid);
  if (!found) return { ok: false, code: 'relation_unavailable', reason: '这条协作关系已经对不上了，请刷新人物名单。' };
  const view = webCollaboratorView(found.item, relationId);
  const intent = webIntentMatches(view, input.expectedVersion);
  if (!intent.ok) return intent;
  if (view.state !== 'active' || view.role !== 'author' || view.grantState === 'revoked')
    return { ok: false, code: 'read_only_grant', reason: '这条协作已经不是可编辑的作者关系，只能移除。' };
  const grantVersion = view.grantVersion + 1;
  try {
    const result = await options.syncCollaboration(webCallContext(options, ownerOpenid), {
      storyId, peerSubject: found.peerSubject, invitationId: relationId,
      invitationStatus: 'approved', role: 'author', scopeKind: scope.scopeKind,
      ...(scope.chapterIds !== undefined ? { chapterIds: scope.chapterIds } : {}),
      ...(scope.filmExportedAts !== undefined ? { filmExportedAts: scope.filmExportedAts } : {}),
      allowScopeUpdate: true, grantVersion,
    });
    return { ok: true, grantVersion, relation: { ...view, scopeKind: scope.scopeKind,
      grantedChapterIds: Array.isArray(scope.chapterIds) ? scope.chapterIds : [],
      grantedFilmExportedAts: Array.isArray(scope.filmExportedAts) ? scope.filmExportedAts : [],
      grantState: 'active' }, result: { state: result?.state, scopeUpdated: result?.scopeUpdated } };
  } catch (error) { return webCallError(error); }
}

/** relationId 仅用于反查可信的人；它不是原邀请单号。按故事和该人撤权，不撤整条共用二维码。 */
async function webCollaboratorRevoke(options, storyId, relationId, ownerOpenid, input) {
  const found = await webRelationFor(options, storyId, relationId, ownerOpenid);
  if (!found) return { ok: false, code: 'relation_unavailable', reason: '这条协作关系已经对不上了，请刷新人物名单。' };
  const view = webCollaboratorView(found.item, relationId);
  const intent = webIntentMatches(view, input?.expectedVersion);
  if (!intent.ok) return intent;
  const grantVersion = view.grantVersion + 1;
  try {
    const result = await options.revokeCollaboration(webCallContext(options, ownerOpenid),
      storyId, found.peerSubject, undefined, { reason: 'revoked', grantVersion });
    return { ok: true, grantVersion, alreadyRevoked: result?.alreadyRevoked === true };
  } catch (error) { return webCallError(error); }
}

/**
 * 读一次这个故事在网页端的全部协作者。读不到就返回空数组。
 *
 * 只做一次网络调用：下面的「对到本地邀请上」和「本地没有对应邀请的」都从这一份结果派生，
 * 免得同一趟「人物」打开要问网页两次。
 */
async function webStoryCollaborators(options, storyId, ownerOpenid) {
  if (typeof options?.inspectCollaboration !== 'function' || !options.bootstrapAppId) return [];
  if (!WEB_STORY_REF.test(storyId || '') || typeof ownerOpenid !== 'string' || !ownerOpenid) return [];
  try {
    const result = await options.inspectCollaboration(
      { APPID: options.bootstrapAppId, OPENID: ownerOpenid }, storyId);
    return Array.isArray(result?.collaborators) ? result.collaborators : [];
  } catch (error) {
    console.warn('[storyBooks] web collaboration inspect skipped', { reason: error instanceof Error ? error.message : 'unavailable' });
    return [];
  }
}

/**
 * 整书核验网页端已有的协作者，并把他们对到本地的接受方身上。
 * 只比对两端各自可信派生的 subject；网页读不到时返回空集合——本地名单照常显示，
 * 只是少一条「网页已协作」提示，绝不因此让「人物」打不开。
 *
 * collaborators 可以由调用方先取好传进来：同一趟「人物」打开要算两件事
 * （对上本地邀请的、本地没有邀请的），它们必须看同一份网页结果，也只该问网页一次。
 * @returns {Promise<Map<string,{state:string,peerSubject:string}>>} invitationId -> 网页侧状态
 */
async function inspectWebCollaborators(repo, options, storyId, roster, ownerOpenid, collaborators) {
  const found = new Map();
  if (!Array.isArray(roster) || !roster.length) return found;
  const list = collaborators ?? await webStoryCollaborators(options, storyId, ownerOpenid);
  if (!list.length) return found;
  const bySubject = new Map();
  for (const item of list) {
    if (!item || typeof item.peerSubject !== 'string' || typeof item.state !== 'string') continue;
    bySubject.set(item.peerSubject, item.state);
  }
  if (!bySubject.size) return found;
  for (const entry of roster) {
    if (!entry?.invitationId || !entry.recipientPrincipalId) continue;
    const peerSubject = await peerSubjectFor(repo, entry.recipientPrincipalId, options.bootstrapAppId, options.bootstrapAppId);
    if (!peerSubject) continue;
    const state = bySubject.get(peerSubject);
    if (state) found.set(entry.invitationId, { state, peerSubject });
  }
  return found;
}

/**
 * 网页端已经有协作、但本地没有对应邀请的那部分人。
 *
 * 这种情况很常见：主人在电脑上直接拉人协作，小程序这边的「人物」里没有那条邀请记录，
 * 于是这些人在名单上完全看不见，主人会以为没人在改。这里把他们按**只读一行**报出来，
 * 只给「谁、开放了什么范围、是否还需要登录」这几件展示信息。
 *
 * 三条边界：
 *   1. 绝不透出 peerSubject / threadId / handoffId —— 客户端不需要，透出去就是把网页侧
 *      的身份标识带回小程序。
 *   2. 不带 invitationId：本地没有那条邀请，编一个出来会让「打开详情」进到一堆
 *      假控件（勾了也保存不了）。
 *   3. 纯只读：这些人没有本地授权可改，界面上就不能出现能点的权限开关。
 *
 * @returns {Promise<Array<object>>} 本地对不上的网页协作者
 */
async function listWebOnlyCollaborators(repo, options, storyId, roster, ownerOpenid, collaborators) {
  const list = collaborators ?? await webStoryCollaborators(options, storyId, ownerOpenid);
  if (!list.length) return [];
  const localSubjects = new Set();
  for (const entry of roster || []) {
    if (!entry?.recipientPrincipalId) continue;
    const peerSubject = await peerSubjectFor(repo, entry.recipientPrincipalId, options.bootstrapAppId, options.bootstrapAppId);
    if (peerSubject) localSubjects.add(peerSubject);
  }
  const rows = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const peerSubject = typeof item.peerSubject === 'string' ? item.peerSubject : '';
    // 能对到本地邀请的交给 annotateWebPending 标「网页已协作」，这里不重复报一遍。
    if (peerSubject && localSubjects.has(peerSubject)) continue;
    // 身份可靠才给关系键：peerSubject 必须是可信派生的 shiguang:<64hex>，且不是待登录状态。
    // 关系键只是句柄，网页侧身份原文仍不出云函数；对不上的人保持只读并说清原因。
    const canManage = WEB_SUBJECT.test(peerSubject) && item.state !== 'pending_web_login';
    rows.push({
      authorName: typeof item.authorName === 'string' && item.authorName ? item.authorName : '朋友',
      scopeKind: typeof item.scopeKind === 'string' ? item.scopeKind : '',
      grantedChapterIds: Array.isArray(item.grantedChapterIds) ? item.grantedChapterIds : null,
      grantedFilmExportedAts: Array.isArray(item.grantedFilmExportedAts) ? item.grantedFilmExportedAts : null,
      hasVideoAccess: item.hasVideoAccess === true,
      hasRawMaterialAccess: item.hasRawMaterialAccess === true,
      // 「还没登录网页」是待确认状态，界面要能说清，不能当成正常协作者。
      pendingWebLogin: item.state === 'pending_web_login' || !peerSubject,
      manageable: canManage,
      ...(canManage ? { relationId: relationIdFor(storyId, peerSubject) } : {
        readOnlyReason: peerSubject ? '对方还在等待登录网页，暂时不能在这里改权限。'
          : '对方还没登录网页，身份暂时对不上；等他登录后就能在这里管理。',
      }),
      role: item.role === 'author' ? 'author' : 'reader',
      grantVersion: Number.isSafeInteger(item.grantVersion) && item.grantVersion > 0 ? item.grantVersion : 0,
      grantState: item.grantState === 'revoked' ? 'revoked' : item.grantState === 'active' ? 'active' : '',
    });
  }
  return rows.slice(0, 50);
}

/**
 * 撤权时同步停掉网页侧协作者；同样只在本地撤销之后调用，失败只记原因。
 *
 * reason 区分三种情况：彻底撤权 `revoked`、对方主动退出 `left`、
 * 作者降级为只读读者 `demoted_to_reader`（网页侧要保留对方的只读副本）。
 * grantVersion 必须单调递增地带上，否则服务端会当成过期请求拒绝。
 */
async function webRevokeRequest(repo, options, input) {
  if (typeof options?.revokeCollaboration !== 'function' || !options.bootstrapAppId) return { ok: false, reason: '网页协作尚未接通', code: 'not_configured' };
  const peerSubject = await peerSubjectFor(repo, input.recipientPrincipalId, options.bootstrapAppId, options.bootstrapAppId);
  if (!peerSubject) return { ok: false, reason: '对方还不是已验证的微信账号', code: 'peer_unavailable' };
  const reason = ['left', 'demoted_to_reader'].includes(input.reason) ? input.reason : 'revoked';
  const grantVersion = Number.isSafeInteger(input.grantVersion) && input.grantVersion > 0 ? input.grantVersion : undefined;
  try {
    const result = await options.revokeCollaboration(
      { APPID: options.bootstrapAppId, OPENID: input.ownerOpenid },
      input.storyId, peerSubject, input.invitationId,
      { reason, ...(grantVersion ? { grantVersion } : {}) });
    // 服务端幂等重试成功时回 alreadyRevoked: true。这不是失败：清理已经收敛，
    // 本地水位照常推进即可，不能因为「没东西可撤」就当出错。
    return { ok: true, result };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : '网页协作暂时无法撤销',
      code: error?.code || 'unavailable' };
  }
}

module.exports = { peerSubjectFor, subjectFor, webCollaborationRequest, webRevokeRequest, webGrantWatermark,
  inspectWebCollaborators, listWebOnlyCollaborators, webStoryCollaborators,
  relationIdFor, webRelationFor, webCollaboratorView, validateWebScope,
  webCollaboratorDetail, webCollaboratorSetAccess, webCollaboratorRevoke };
