const { evaluateStoryAccess, grantIdFor, readAuthorizedStory } = require('./access');
const { PRINCIPAL_ID } = require('./identity');
const { decisionFor, FRIEND_LETTER_INBOX } = require('./updatePrefs');

const INBOX = FRIEND_LETTER_INBOX;
const RETAINED = 40;
const HOME_LIMIT = 3;
const storyKey = ({ familyId, storyId }) => familyId + ':' + storyId;

// The invitation directory bounds delivery and includes shares accepted before
// letters existed. Persist with the save so retries cannot send old updates again.
// Every delivery goes through the same push × receive decision as the inbox list.
async function publishFriendLetters(tx, ctx, story, revision, changes) {
  if (!changes.length) return;
  const { familyId, id: storyId } = story;
  const directory = await tx.get('story_invite_indexes', `${familyId}_${storyId}`);
  if (!directory?.ids?.length) return;
  const space = await tx.get('story_principal_spaces', familyId);
  if (space?.status !== 'active' || !PRINCIPAL_ID.test(space.principalId)) return;
  const ownerPrincipalId = space.principalId;
  const nowMs = Date.parse(revision.savedAt);

  async function deliver(principalId, invitationId, eligible) {
    const previous = await tx.get(INBOX, principalId);
    const fresh = eligible.map(({ chapterId, summary }) => ({
      familyId, storyId, chapterId, ownerPrincipalId, invitationId,
      editorPrincipalId: ctx.principalId, editorName: revision.editorName || '亲友',
      summary,
    }));
    const replaced = new Set(fresh.map(letter => letter.chapterId));
    const retained = (previous?.letters || []).filter(letter =>
      letter.familyId !== familyId || letter.storyId !== storyId || !replaced.has(letter.chapterId));
    await tx.set(INBOX, principalId, { letters: [...fresh, ...retained].slice(0, RETAINED) });
  }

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
    if (own && decisionFor(own.invitation, false).deliver) await deliver(ownerPrincipalId, null, changes);
    return;
  }
  for (const { invitationId, invitation, principalId } of invitations) {
    if (principalId === ctx.principalId || !decisionFor(invitation, true).deliver) continue;
    const grant = await tx.get('story_grants', grantIdFor(familyId, storyId, principalId));
    if (grant?.invitationId !== invitationId) continue;
    const eligible = changes.filter(({ chapterId }) => evaluateStoryAccess({
      principalId, ownerPrincipalId, story, grant, action: 'read', chapterIds: [chapterId], nowMs,
    }));
    if (eligible.length) await deliver(principalId, invitationId, eligible);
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

async function listFriendLetters(repo, ctx, canaryFamilies, approveText) {
  const inbox = await repo.get(INBOX, ctx.principalId);
  const letters = [];
  const shown = new Set();
  const cache = new Map();
  for (const entry of inbox?.letters || []) {
    const { familyId, storyId, chapterId, ownerPrincipalId, invitationId, editorPrincipalId, editorName, summary } = entry;
    const id = storyKey(entry);
    if (shown.has(id) || editorPrincipalId === ctx.principalId || !canaryFamilies.has(familyId)) continue;
    // Letters addressed to a recipient were sent by the owner (invitationId set);
    // letters in the owner's inbox were sent by that recipient. Same decision.
    const invitation = await relationshipFor(repo, entry, cache);
    if (!invitation || (invitationId && invitation.recipientPrincipalId !== ctx.principalId) ||
        !decisionFor(invitation, invitationId != null).deliver) continue;
    try {
      const read = await readAuthorizedStory(repo, ctx, { familyId, storyId, chapterIds: [chapterId] }, {
        approveText, expectedShare: { ownerPrincipalId, invitationId },
      });
      letters.push({ id, familyId, storyId, chapterId, editorName, storyTitle: read.story.title,
        chapterTitle: read.chapters[0].title || '未命名章节', summary });
      shown.add(id);
      if (letters.length === HOME_LIMIT) break;
    } catch (error) {
      if (!['STORY_FORBIDDEN', 'CONTENT_REJECTED'].includes(error.code)) throw error;
    }
  }
  return { letters };
}

module.exports = { listFriendLetters, publishFriendLetters };
