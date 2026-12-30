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
        ...(scope.scopeKind === 'films' ? {} : { chapterIds: scope.chapterIds }),
        ...(scope.scopeKind === 'chapters' ? {} : { filmExportedAts: scope.filmExportedAts }),
        // 改权场景必须显式允许覆盖，否则服务端按「已有范围不同」直接拒绝。
        allowScopeUpdate: input.allowScopeUpdate === true,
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
    rows.push({
      authorName: typeof item.authorName === 'string' && item.authorName ? item.authorName : '朋友',
      scopeKind: typeof item.scopeKind === 'string' ? item.scopeKind : '',
      grantedChapterIds: Array.isArray(item.grantedChapterIds) ? item.grantedChapterIds : null,
      grantedFilmExportedAts: Array.isArray(item.grantedFilmExportedAts) ? item.grantedFilmExportedAts : null,
      hasVideoAccess: item.hasVideoAccess === true,
      hasRawMaterialAccess: item.hasRawMaterialAccess === true,
      // 「还没登录网页」是待确认状态，界面要能说清，不能当成正常协作者。
      pendingWebLogin: item.state === 'pending_web_login' || !peerSubject,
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

module.exports = { peerSubjectFor, subjectFor, webCollaborationRequest, webRevokeRequest, webGrantWatermark, inspectWebCollaborators, listWebOnlyCollaborators, webStoryCollaborators };
