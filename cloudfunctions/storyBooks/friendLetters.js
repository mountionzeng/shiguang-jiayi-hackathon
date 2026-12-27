const { evaluateStoryAccess, grantIdFor, readAuthorizedStory } = require('./access');
const { ownNamesByPrincipal } = require('./displayNames');
const { approveOutgoingText } = require('./outgoingText');
const { PRINCIPAL_ID } = require('./identity');
const { decisionFor, FRIEND_LETTER_INBOX } = require('./updatePrefs');

const INBOX = FRIEND_LETTER_INBOX;
const RETAINED = 40;
const HOME_LIMIT = 3;
const storyKey = ({ familyId, storyId }) => familyId + ':' + storyId;

// The invitation directory bounds delivery and includes shares accepted before
// letters existed. Persist with the save so retries cannot send old updates again.
// Every delivery goes through the same push × receive decision as the inbox list.
async function publishFriendLetters(tx, ctx, story, revision, changes, canaryFamilies) {
  if (!changes.length) return;
  const { familyId, id: storyId } = story;
  const nowMs = Date.parse(revision.savedAt);

  async function deliver(principalId, invitationId, eligible, extra = {}) {
    const previous = await tx.get(INBOX, principalId);
    const fresh = eligible.map(({ chapterId, summary, targetChapterId }) => ({
      familyId, storyId, chapterId, revisionId: revision.id,
      ownerPrincipalId: extra.ownerPrincipalId, invitationId,
      direction: extra.direction || 'source-to-copy',
      ...(extra.sourceFamilyId ? { sourceFamilyId: extra.sourceFamilyId, sourceStoryId: extra.sourceStoryId } : {}),
      ...(targetChapterId ? { targetChapterId } : {}),
      editorPrincipalId: ctx.principalId, editorName: extra.editorName || revision.editorName || '亲友',
      summary,
    }));
    const replaced = new Set(fresh.map(letter => letter.chapterId));
    const retained = (previous?.letters || []).filter(letter =>
      letter.familyId !== familyId || letter.storyId !== storyId || !replaced.has(letter.chapterId));
    await tx.set(INBOX, principalId, { letters: [...fresh, ...retained].slice(0, RETAINED) });
  }

  // Reverse direction: edits in a retained copy notify the source book owner
  // when the approved co-creation relationship allows push × receive.
  if (story.sourcePolicyRequired === true && Array.isArray(story.receivedSources) && story.receivedSources.length) {
    const sources = [...new Map(story.receivedSources
      .filter(src => src?.sourceFamilyId && src?.sourceStoryId && PRINCIPAL_ID.test(src?.sourceOwnerPrincipalId || ''))
      .map(src => [`${src.sourceFamilyId}:${src.sourceStoryId}`, src])).values()];
    if (sources.length === 1) {
      const src = sources[0];
      if (!canaryFamilies || canaryFamilies.has(src.sourceFamilyId)) {
        const directory = await tx.get('story_invite_indexes', `${src.sourceFamilyId}_${src.sourceStoryId}`);
        let matchedInvId = '', matchedInv = null;
        for (const invitationId of directory?.ids || []) {
          const invitation = await tx.get('story_invitations', invitationId);
          if (invitation?.status === 'approved' && invitation.familyId === src.sourceFamilyId &&
              invitation.storyId === src.sourceStoryId && invitation.recipientPrincipalId === ctx.principalId &&
              invitation.ownerPrincipalId === src.sourceOwnerPrincipalId) {
            matchedInvId = invitationId;
            matchedInv = invitation;
            break;
          }
        }
        if (matchedInv) {
          const decision = decisionFor(matchedInv, false);
          if (decision.deliver) {
            const names = await ownNamesByPrincipal(tx, [ctx.principalId]);
            const eligible = changes.map(({ chapterId, summary }) => {
              const mapped = story.receivedSources.find(item => item.destinationChapterId === chapterId);
              return { chapterId, summary, targetChapterId: mapped?.sourceChapterId || '' };
            });
            await deliver(src.sourceOwnerPrincipalId, matchedInvId, eligible, {
              ownerPrincipalId: src.sourceOwnerPrincipalId,
              direction: 'copy-to-source',
              sourceFamilyId: src.sourceFamilyId,
              sourceStoryId: src.sourceStoryId,
              editorName: names.get(ctx.principalId) || revision.editorName || '亲友',
            });
            return { notifyStatus: 'delivered' };
          }
          return { notifyStatus: decision.reason };
        }
      }
    }
    return;
  }

  const directory = await tx.get('story_invite_indexes', `${familyId}_${storyId}`);
  if (!directory?.ids?.length) return;
  const space = await tx.get('story_principal_spaces', familyId);
  if (space?.status !== 'active' || !PRINCIPAL_ID.test(space.principalId)) return;
  const ownerPrincipalId = space.principalId;

  const invitations = [];
  for (const invitationId of directory.ids) {
    const invitation = await tx.get('story_invitations', invitationId);
    const principalId = invitation?.recipientPrincipalId;
    if (invitation?.status === 'approved' && invitation.familyId === familyId && invitation.storyId === storyId &&
        PRINCIPAL_ID.test(principalId) && principalId !== ownerPrincipalId)
      invitations.push({ invitationId, invitation, principalId });
  }
  // A recipient's own edits only concern their relationship with the owner.
  if (ctx.principalId !== ownerPrincipalId) {
    const own = invitations.find(item => item.principalId === ctx.principalId);
    if (own && decisionFor(own.invitation, false).deliver) {
      await deliver(ownerPrincipalId, null, changes, { ownerPrincipalId, direction: 'source-to-copy' });
    }
    return;
  }
  const names = await ownNamesByPrincipal(tx, [ctx.principalId]);
  const ownerEditorName = names.get(ctx.principalId) || revision.editorName || '亲友';
  for (const { invitationId, invitation, principalId } of invitations) {
    if (principalId === ctx.principalId || !decisionFor(invitation, true).deliver) continue;
    const grant = await tx.get('story_grants', grantIdFor(familyId, storyId, principalId));
    if (grant?.invitationId !== invitationId) continue;
    const eligible = changes.filter(({ chapterId }) => evaluateStoryAccess({
      principalId, ownerPrincipalId, story, grant, action: 'read', chapterIds: [chapterId], nowMs,
    }));
    if (eligible.length) {
      await deliver(principalId, invitationId, eligible, {
        ownerPrincipalId,
        direction: 'source-to-copy',
        editorName: ownerEditorName,
      });
    }
  }
}

/** Resolve the invitation behind a letter without trusting the inbox's own copy. */
async function relationshipFor(repo, entry, cache) {
  if (entry.invitationId) {
    const invitation = await repo.get('story_invitations', entry.invitationId);
    return invitation?.status === 'approved' && invitation.familyId === entry.familyId &&
      invitation.storyId === entry.storyId && invitation.recipientPrincipalId ? invitation : null;
  }
  const key = storyKey(entry);
  if (!cache.has(key)) {
    const directory = await repo.get('story_invite_indexes', `${entry.familyId}_${entry.storyId}`);
    const rows = [];
    for (const id of directory?.ids || []) {
      const invitation = await repo.get('story_invitations', id);
      if (invitation?.status === 'approved' && invitation.familyId === entry.familyId && invitation.storyId === entry.storyId)
        rows.push(invitation);
    }
    cache.set(key, rows);
  }
  return cache.get(key).find(invitation => invitation.recipientPrincipalId === entry.editorPrincipalId) || null;
}

async function listSharedBooks(repo, ctx, canaryFamilies, webEnabled) {
  if (typeof repo.byPrincipal !== 'function') return [];
  const grants = await repo.byPrincipal('story_grants', ctx.principalId, undefined, { status: 'active' });
  const rows = [];
  for (const grant of grants || []) {
    if (!grant || grant.status !== 'active' || grant.principalId !== ctx.principalId ||
        grant.familyId === ctx.familyId || !canaryFamilies.has(grant.familyId)) continue;
    const space = await repo.get('story_principal_spaces', grant.familyId);
    const web=require('./webBook').webId.test(grant.storyId);
    if(web && !webEnabled)continue;
    // The grant is a bookmark only. Opening it rechecks the source and grant.
    const story = web?{id:grant.storyId,familyId:grant.familyId}:await repo.get('stories', `${grant.familyId}_${grant.storyId}`);
    if (space?.status !== 'active' || !story || story.deletedAt || story.familyId !== grant.familyId || story.id !== grant.storyId) continue;
    const invitation = grant.invitationId ? await repo.get('story_invitations', grant.invitationId) : null;
    if (!invitation || invitation.status !== 'approved' || invitation.recipientPrincipalId !== ctx.principalId ||
        (web && (invitation.familyId!==grant.familyId || invitation.storyId!==grant.storyId || invitation.ownerPrincipalId!==space.principalId))) continue;
    const chapterIds = grant.scope?.type === 'chapters' ? grant.scope.chapterIds : ['chapter-check'];
    if (!evaluateStoryAccess({ principalId: ctx.principalId, ownerPrincipalId: space.principalId, story, grant, action: 'read', chapterIds })) continue;
    rows.push({
      familyId: grant.familyId,
      storyId: grant.storyId,
      ownerPrincipalId: space.principalId,
      title: story.bookTitle || story.title || '亲友的故事',
      chapterCount: Array.isArray(chapterIds) ? chapterIds.filter(id => id !== 'chapter-check' && !(web && id.startsWith('chapter-film-'))).length : 0,
      updatedAt: String(story.updatedAt || ''),
      canCopy: evaluateStoryAccess({ principalId: ctx.principalId, ownerPrincipalId: space.principalId, story, grant, action: 'copy', chapterIds }),
      canEdit: evaluateStoryAccess({ principalId: ctx.principalId, ownerPrincipalId: space.principalId, story, grant, action: 'edit', chapterIds }),
    });
  }
  const names = await ownNamesByPrincipal(repo, rows.map(row => row.ownerPrincipalId));
  return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 20).map(row => ({
    id: `${row.familyId}:${row.storyId}`,
    familyId: row.familyId,
    storyId: row.storyId,
    title: row.title,
    ownerName: names.get(row.ownerPrincipalId) || '亲友',
    chapterCount: row.chapterCount,
    updatedAt: row.updatedAt,
    canCopy: row.canCopy,
    canEdit: row.canEdit,
  }));
}

async function listFriendLetters(repo, ctx, canaryFamilies, approveText, { includeBooks = false, webEnabled=false } = {}) {
  const inbox = await repo.get(INBOX, ctx.principalId);
  const letters = [];
  const shown = new Set();
  const cache = new Map();
  for (const entry of inbox?.letters || []) {
    const { familyId, storyId, chapterId, ownerPrincipalId, invitationId, editorPrincipalId, editorName, summary } = entry;
    const id = storyKey(entry);
    if (shown.has(id) || editorPrincipalId === ctx.principalId) continue;

    if (entry.direction === 'copy-to-source') {
      if (ownerPrincipalId !== ctx.principalId || !entry.sourceFamilyId || !entry.sourceStoryId ||
          !canaryFamilies.has(entry.sourceFamilyId) || !invitationId) continue;
      const invitation = await repo.get('story_invitations', invitationId);
      if (!invitation || invitation.status !== 'approved' || invitation.familyId !== entry.sourceFamilyId ||
          invitation.storyId !== entry.sourceStoryId || invitation.ownerPrincipalId !== ctx.principalId ||
          invitation.recipientPrincipalId !== editorPrincipalId || !decisionFor(invitation, false).deliver) continue;
      const peerStory = await repo.get('stories', `${familyId}_${storyId}`);
      if (!peerStory || peerStory.deletedAt || peerStory.familyId !== familyId || !peerStory.currentRevisionId) continue;
      const peerRev = await repo.get('biography_drafts', `${familyId}_${peerStory.currentRevisionId}`);
      const peerChapter = peerRev?.revision?.draft?.chapters?.find(item => item.id === chapterId);
      if (!peerChapter) continue;
      try {
        await approveOutgoingText(approveText, ctx, peerStory.bookTitle || peerStory.title || '亲友的故事', [peerChapter]);
        const names = await ownNamesByPrincipal(repo, [editorPrincipalId]);
        letters.push({
          id, familyId, storyId, chapterId,
          direction: 'copy-to-source',
          sourceFamilyId: entry.sourceFamilyId,
          sourceStoryId: entry.sourceStoryId,
          targetChapterId: entry.targetChapterId || '',
          editorName: names.get(editorPrincipalId) || editorName || '亲友',
          storyTitle: peerStory.bookTitle || peerStory.title || '亲友的故事',
          chapterTitle: peerChapter.title || '未命名章节',
          summary,
        });
        shown.add(id);
        if (letters.length === HOME_LIMIT) break;
      } catch (error) {
        if (!['STORY_FORBIDDEN', 'CONTENT_REJECTED'].includes(error.code)) throw error;
      }
      continue;
    }

    if (!canaryFamilies.has(familyId)) continue;
    // Letters addressed to a recipient were sent by the owner (invitationId set);
    // letters in the owner's inbox were sent by that recipient. Same decision.
    const invitation = await relationshipFor(repo, entry, cache);
    if (!invitation || (invitationId && invitation.recipientPrincipalId !== ctx.principalId) ||
        !decisionFor(invitation, invitationId != null).deliver) continue;
    try {
      const read = await readAuthorizedStory(repo, ctx, { familyId, storyId, chapterIds: [chapterId] }, {
        approveText, expectedShare: { ownerPrincipalId, invitationId },
      });
      letters.push({
        id, familyId, storyId, chapterId, direction: 'source-to-copy',
        editorName, storyTitle: read.story.title,
        chapterTitle: read.chapters[0].title || '未命名章节', summary,
      });
      shown.add(id);
      if (letters.length === HOME_LIMIT) break;
    } catch (error) {
      if (!['STORY_FORBIDDEN', 'CONTENT_REJECTED'].includes(error.code)) throw error;
    }
  }
  return includeBooks ? { letters, sharedBooks: await listSharedBooks(repo, ctx, canaryFamilies,webEnabled) } : { letters };
}

module.exports = { listFriendLetters, publishFriendLetters };
