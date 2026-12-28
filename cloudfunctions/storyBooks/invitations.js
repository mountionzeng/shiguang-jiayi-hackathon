const crypto = require('node:crypto');
const { assertCurrentIdentity, assertSpaceOwner, identityError, FAMILY_ID } = require('./identity');
const { evaluateStoryAccess, grantIdFor } = require('./access');
const { ADMISSIONS, isRolledOut, createCanaryGate } = require('./rollout');
const core = require('./core');
const { bookPeople } = require('./bookPeople');
const { ownNamesByPrincipal } = require('./displayNames');
const { relationshipPrefs, sanitizePrefsPatch, FRIEND_LETTER_INBOX } = require('./updatePrefs');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const ID = /^[a-f0-9]{64}$/;
const TOKEN = /^[a-f0-9]{48}$/;
const STORY = /^story-[a-z0-9-]{1,100}$/;
const TTL = 24 * 60 * 60 * 1000;
const LIMIT = 12;
function fail(code = 'STORY_FORBIDDEN') {
  if (code === 'STORY_FORBIDDEN') throw identityError();
  const messages = { STORY_INVITE_LIMIT:'邀请或申请次数已达上限，请稍后再试或撤销旧邀请', STORY_INVITEE_EXISTS:'这个人已经存在，不需要再邀请一次' };
  throw Object.assign(new Error(messages[code] || '这项操作暂未开放'), { code });
}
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
const ownStatus = (inv, principalId) => {
  const applicant = inv.applicants.find(item => item.principalId === principalId);
  return { status: inv.status === 'revoked' ? 'revoked' : applicant?.status || 'unrequested', expiresAtMs: inv.expiresAtMs,
    inviteeName: inv.inviteeName || DEFAULT_INVITEE, relation: inv.relation || DEFAULT_RELATION,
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

/* 移除一段关系：立刻撤销授权、从本书协作者视图摘掉、清掉本书因这段关系产生的更新提醒。
   全局人物库里其他书的资料、双方各自的书稿与已保留副本都不动。
   主人「撤销邀请」与被邀请方「主动退出」共用这一套，在同一个事务里完成。 */
async function revokeRelationship(tx, inv, id) {
  if (inv.recipientPrincipalId) {
    const gid = grantIdFor(inv.familyId,inv.storyId,inv.recipientPrincipalId), grant = await tx.get('story_grants',gid);
    if (grant?.invitationId === id && grant.status === 'active') await tx.set('story_grants',gid,{...grant,status:'revoked',version:grant.version+1});
  }
  await tx.set('story_invitations',id,{...inv,status:'revoked'});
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

function createInvitationService(repo, { sharedReadFamilyIds = [], publicRollout = false, peoplePilot = false, sharedEditEnabled = false, copyReceiveEnabled = false, now = Date.now } = {}) {
  const canary = createCanaryGate(sharedReadFamilyIds, publicRollout === true);
  return async (ctx, input, verifyCreate) => repo.transaction(async tx => {
    await assertCurrentIdentity(tx, ctx);
    // 看邀请、接受邀请只凭一份有效邀请通行（邀请所属的主人家庭仍必须在名单里，见下方
    // inv.familyId 检查）。其余动作要求调用者自己在名单里，或已被邀请接纳。
    const byInvitation = input.action === 'inviteGet' || input.action === 'inviteAccept' || input.action === 'inviteLeave';
    const byRelationship = input.action === 'inviteSetPrefs' || input.action === 'inviteLeave';
    if (!byInvitation && !byRelationship && !await isRolledOut(tx, canary, ctx.familyId)) fail('STORY_ACCESS_DISABLED');
    const time = now();
    if (!Number.isFinite(time)) fail();
    const action = input.action;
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
          const names = await ownNamesByPrincipal(tx, [srcSpace.principalId, ctx.principalId]);
          const ownerName = names.get(srcSpace.principalId) || '原作者';
          const myName = names.get(ctx.principalId) || '我';
          const sides = relationshipPrefs(matchedInv);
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
        const invitations = [];
        for (const id of directory.ids) {
          const inv = await tx.get('story_invitations', id);
          if (!inv || inv.familyId !== story.familyId || inv.storyId !== story.id) fail();
          const linkedId = inv.targetMemberId || (inv.status === 'approved' ? memberIdFor(id) : '');
          const linked = linkedId ? await tx.get('family_members', `${story.familyId}_${linkedId}`) : undefined;
          const sides = relationshipPrefs(inv);
          const myPrefs = ctx.principalId === inv.ownerPrincipalId ? sides.ownerPrefs
            : ctx.principalId === inv.recipientPrincipalId ? sides.recipientPrefs : null;
          invitations.push({ invitationId:id, status:inv.status === 'pending' && inv.expiresAtMs <= time ? 'expired' : inv.status,
            inviteeName:linked?.name || inv.inviteeName || DEFAULT_INVITEE, relation:linked?.relation || inv.relation || DEFAULT_RELATION,
            ...(linked && !linked.deletedAt ? {memberId:linkedId} : {}),
            expiresAtMs:inv.expiresAtMs, chapterIds:inv.chapterIds, permissions:inv.permissions,
            applicants:inv.applicants.map(a=>({applicantId:a.id,displayName:a.displayName,verificationCode:story.webBook?'':a.verificationCode,status:a.status})),
            ...(inv.status === 'approved' ? { member:{...await memberView(tx, inv, id),...(linked ? {name:linked.name} : {})} } : {}),
            ...(story.webBook && ctx.principalId===inv.ownerPrincipalId && inv.status==='approved' &&
              inv.returnedFilm && sides.ownerPrefs.receive && sides.recipientPrefs.push!=='off'
              ? {returnedFilm:inv.returnedFilm.id} : {}),
            ...(inv.status === 'approved' && myPrefs ? { myPrefs } : {}) });
        }
        return { story:{id:story.id,title:story.title}, chapters:chapters.map(c=>({id:c.id,title:c.title})), invitations,
          ...(input.includePeople === true ? {bookPeople:true,familyId:story.familyId,copyAvailable:copyReceiveEnabled === true,
            ...await bookPeople(repo,story,invitations,await repo.all('family_members',story.familyId,
              {familyId:true,memberId:true,id:true,name:true,relation:true,avatarText:true,role:true,accountId:true,deletedAt:true}))} : {}) };
      }
      if (!chapterIds(input.chapterIds) || !input.permissions || input.permissions.read !== true ||
          Object.keys(input.permissions).some(key=>!['read','forward','edit','copy','publish'].includes(key)) ||
          Object.values(input.permissions).some(value=>typeof value!=='boolean')) fail();
      if (input.permissions.publish) fail('STORY_ACCESS_NOT_READY');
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
      const retained = [];
      for (const id of directory.ids) {
        const old = await tx.get('story_invitations', id);
        if (old && old.status !== 'revoked' && (old.status === 'approved' || old.expiresAtMs > time)) retained.push(id);
      }
      let targetId = input.targetMemberId;
      let target = targetId !== undefined ? await targetMember(tx,story.familyId,targetId) : undefined;
      if (target && (!owner || target.accountId === space.accountId)) fail();
      const name = inviteeName(target ? target.name : input.inviteeName), relation = inviteeRelation(target ? target.relation : input.relation);
      // The owner's existing share action may select an existing person by their
      // unique directory name. Acceptance still checks the bound account ID.
      const family = await tx.get('families', story.familyId);
      const claim = family?.memberNameClaims?.[claimKey(name)];
      if (input.resendAccepted === true && owner && !target && claim?.name === name) {
        targetId = claim.memberId;
        target = await targetMember(tx,story.familyId,targetId);
        if (target.accountId === space.accountId) fail();
      }
      // Resending a book to its already-bound recipient updates that grant and
      // rotates the card. A name alone must never bind a different WeChat account.
      if (input.resendAccepted === true && owner && claim?.name === name) {
        const member = await targetMember(tx, story.familyId, claim.memberId);
        for (const previousId of directory.ids) {
          const previous = await tx.get('story_invitations', previousId);
          if (!['approved','revoked'].includes(previous?.status) || !previous.recipientPrincipalId || previous.creatorPrincipalId !== ctx.principalId ||
              (previous.targetMemberId || memberIdFor(previousId)) !== claim.memberId) continue;
          const recipient = await tx.get('story_principals', previous.recipientPrincipalId);
          const gid = grantIdFor(story.familyId, story.id, previous.recipientPrincipalId);
          const grant = await tx.get('story_grants', gid);
          if (!member.accountId || recipient?.status !== 'active' || recipient.accountId !== member.accountId ||
              !['active','revoked'].includes(grant?.status) || grant.invitationId !== previousId) continue;
          await rate(tx,ctx.principalId,time);
          const token = crypto.randomBytes(24).toString('hex'), id = digest(token);
          await tx.set('story_invitations', previousId, {...previous,status:'revoked'});
          await tx.set('story_invitations', id, withPrefs({...previous,status:'approved',targetMemberId:claim.memberId,
            chapterIds:[...input.chapterIds],permissions,expiresAtMs:time+TTL}));
          await tx.set('story_grants', gid, {...grant,status:'active',version:grant.version+1,invitationId:id,
            scope:{type:'chapters',chapterIds:[...input.chapterIds]},permissions});
          await tx.set('story_invite_indexes',directoryId,{ids:[...retained.filter(oldId=>oldId!==previousId),id]});
          return {invitationId:id,token,expiresAtMs:time+TTL};
        }
      }
      if (claim && claim.name === name && claim.memberId !== targetId && await tx.get('family_members', `${story.familyId}_${claim.memberId}`)) alreadyThere();
      const replaced = [];
      for (const id of retained) {
        const waiting = await tx.get('story_invitations', id);
        if (waiting && ((waiting.status === 'pending' && waiting.inviteeName === name) ||
            (target && waiting.targetMemberId === targetId && ['pending','approved'].includes(waiting.status)))) {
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
      const inv = withPrefs({familyId:story.familyId,storyId:story.id,ownerPrincipalId:space.principalId,creatorPrincipalId:ctx.principalId,
        chapterIds:[...input.chapterIds],permissions,inviteeName:name,relation,status:'pending',expiresAtMs:time+TTL,applicants:[],
        ...(target ? {targetMemberId:targetId} : {}), ...(parentGrantVersion ? {parentGrantVersion} : {}),
        ...NEW_INVITE_PREFS});
      await tx.set('story_invitations',id,withPrefs(inv));
      await tx.set('story_invite_indexes',directoryId,{ids:[...activeIds,id]});
      return {invitationId:id,token,expiresAtMs:inv.expiresAtMs};
    }
    const relationshipCall = action === 'inviteSetPrefs' || action === 'inviteLeave';
    // 阅读页没有邀请票据：只带 (familyId, storyId)，在事务内反查自己的关系。
    const byGrant = relationshipCall && !input.token && !input.invitationId;
    const byToken = !byGrant && (action === 'inviteGet' || action === 'inviteApply' || action === 'inviteAccept' || action === 'inviteLeave');
    let id, inv;
    if (byGrant) {
      const found = await recipientInvitation(tx, ctx, input.familyId, input.storyId, canary);
      if (!found) fail();
      ({ id, inv } = found);
    } else {
      if (byToken ? !TOKEN.test(input.token || '') : !ID.test(input.invitationId || '')) fail();
      id = byToken ? digest(input.token) : input.invitationId;
      inv = await tx.get('story_invitations',id);
    }
    if (!inv || !canary.has(inv.familyId) || !Array.isArray(inv.applicants) || inv.applicants.length > 8) fail();
    if (!byToken && !byGrant && (input.familyId !== inv.familyId || input.storyId !== inv.storyId ||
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
      await tx.set('story_grants', gid, { ...grant, version:grant.version + 1, scope:{ type:'chapters', chapterIds:[...scope] },
        permissions:{ read:true, forward:false, edit:next.edit === true, copy:next.copy === true, publish:false } });
      return { ok:true };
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
      await revokeRelationship(tx,inv,id);
      return {ok:true};
    }
    // Revocation remains available after source deletion/expiry; it never reads the manuscript.
    if (action === 'inviteRevoke') {
      await assertSpaceOwner(tx,ctx);
      if (ctx.familyId !== inv.familyId) fail();
      await revokeRelationship(tx,inv,id);
      return {ok:true};
    }
    const {story,space} = await resource(tx,inv.familyId,inv.storyId);
    if (inv.status === 'revoked') fail();
    if (inv.status !== 'approved' && inv.expiresAtMs <= time) fail();
    await sourceCheck(tx,inv,story,space,time);
    // Existing-person binding is only completed by the accepting account.
    const web=story.webBook===true;
    if (inv.targetMemberId && (action==='inviteApply' || (!web && action==='inviteDecide'))) fail();
    if (action === 'inviteGet') return ownStatus(inv,ctx.principalId);
    if (action === 'inviteAccept' || (web && action==='inviteDecide')) {
      const confirming=action==='inviteDecide';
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
      if (inv.status === 'approved') return { ...ownStatus(inv, ctx.principalId), displayName: previous?.displayName || inv.inviteeName || DEFAULT_INVITEE };
      const recipient = await tx.get('story_principals', principalId);
      if (recipient?.status !== 'active' || (peoplePilot && !sharedReadFamilyIds.includes(recipient.familyId))) fail();
      const recipientAccount = await tx.get('user_accounts', recipient.accountId);
      const rawAccountName = typeof recipientAccount?.displayName === 'string' ? recipientAccount.displayName.trim() : '';
      const accountName = rawAccountName && rawAccountName.length <= 30 && !NAME_BAD.test(rawAccountName) ? rawAccountName : '';
      const target = inv.targetMemberId ? await targetMember(tx,inv.familyId,inv.targetMemberId) : undefined;
      if (target?.accountId && target.accountId !== recipient.accountId) fail();
      if(web && !target?.accountId && !confirming){
        if(previous)return ownStatus(inv,principalId);
        if(inv.applicants.length>=8)fail('STORY_INVITE_LIMIT');
        await rate(tx,principalId,time);
        inv.applicants.push({id:crypto.randomBytes(12).toString('hex'),principalId,displayName:accountName||DEFAULT_INVITEE,
          verificationCode:crypto.randomBytes(4).toString('hex'),status:'pending'});
        await tx.set('story_invitations',id,inv);
        return ownStatus(inv,principalId);
      }
      const chapters = await currentChapters(tx, story);
      if (inv.chapterIds.some(chapterId => !chapters.some(c => c.id === chapterId))) fail();
      const gid = grantIdFor(inv.familyId, inv.storyId, principalId), earlier = await tx.get('story_grants', gid);
      if (earlier?.status === 'active') fail(); // 不静默替换或放大已有授权。
      if(!confirming)await rate(tx, principalId, time);
      await tx.set('story_grants', gid, { familyId:inv.familyId, storyId:inv.storyId, principalId,
        ownerPrincipalId:inv.ownerPrincipalId, status:'active', version:(earlier?.version || 0) + 1,
        scope:{ type:'chapters', chapterIds:inv.chapterIds }, permissions:inv.permissions, invitationId:id });
      const memberId = inv.targetMemberId || memberIdFor(id), relation = target?.relation || inv.relation || DEFAULT_RELATION;
      const existingMember = await tx.get('family_members', `${inv.familyId}_${memberId}`);
      const ownerFamily = await tx.get('families', inv.familyId);
      const claims = { ...(ownerFamily?.memberNameClaims || {}) };
      const baseName = target?.name || inv.inviteeName || DEFAULT_INVITEE;
      let displayName = baseName;
      let renamedFromDefault = false;
      // 邀请未手填称呼（默认「亲友」）时，自动采用对方账号已设的真实称呼并避免撞名。
      if (baseName === DEFAULT_INVITEE && accountName) {
        const nextKey = claimKey(accountName), held = claims[nextKey];
        const holder = held && held.memberId !== memberId ? await tx.get('family_members', `${inv.familyId}_${held.memberId}`) : undefined;
        if (!holder) { displayName = accountName; renamedFromDefault = true; }
      }
      if (renamedFromDefault) inv.inviteeName = displayName;
      inv.applicants = [{ id:crypto.randomBytes(12).toString('hex'), principalId, displayName, verificationCode:'', status:'approved' }];
      inv.status = 'approved'; inv.recipientPrincipalId = principalId; inv.acceptedAtMs = time;
      await tx.set('story_invitations', id, inv);
      if (target) {
        const updatedTarget = { ...target, accountId: recipient.accountId, ...(renamedFromDefault ? { name: displayName, avatarText: Array.from(displayName)[0] || '忆' } : {}) };
        await tx.set('family_members', `${inv.familyId}_${memberId}`, updatedTarget);
        if (renamedFromDefault) {
          const oldKey = claimKey(target.name);
          if (claims[oldKey]?.memberId === memberId) delete claims[oldKey];
          claims[claimKey(displayName)] = { name: displayName, memberId };
          await tx.set('families', inv.familyId, { ...ownerFamily, memberNameClaims: claims });
        }
      } else if (existingMember && (!existingMember.accountId || renamedFromDefault)) {
        const updatedMember = { ...existingMember, accountId: existingMember.accountId || recipient.accountId,
          ...(renamedFromDefault ? { name: displayName, avatarText: Array.from(displayName)[0] || '忆' } : {}) };
        await tx.set('family_members', `${inv.familyId}_${memberId}`, updatedMember);
        if (renamedFromDefault) {
          const oldKey = claimKey(existingMember.name);
          if (claims[oldKey]?.memberId === memberId) delete claims[oldKey];
          claims[claimKey(displayName)] = { name: displayName, memberId };
          await tx.set('families', inv.familyId, { ...ownerFamily, memberNameClaims: claims });
        }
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
      await tx.set('story_grants',gid,{familyId:inv.familyId,storyId:inv.storyId,principalId:applicant.principalId,
        ownerPrincipalId:inv.ownerPrincipalId,status:'active',version:(previous?.version || 0)+1,scope:{type:'chapters',chapterIds:inv.chapterIds},permissions:inv.permissions,invitationId:id});
      inv.status='approved';inv.recipientPrincipalId=applicant.principalId;
      for (const item of inv.applicants) item.status=item.id===applicant.id?'approved':'rejected';
    }
    await tx.set('story_invitations',id,withPrefs(inv));
    return {ok:true};
  });
}
module.exports = { createInvitationService, recipientInvitation };
