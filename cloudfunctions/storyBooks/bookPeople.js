const { evaluateStoryAccess, grantIdFor } = require('./access');
const { ownNamesByPrincipal } = require('./displayNames');

const memberIdOf = member => member?.memberId || member?.id || '';

function resolveBookProfile(story, member, invitations = []) {
  const id = memberIdOf(member);
  const override = id ? story?.peopleProfiles?.[id] : undefined;
  if (override && typeof override.name === 'string' && override.name.trim()) {
    const name = override.name.trim();
    const relation = typeof override.relation === 'string' && override.relation.trim() ? override.relation.trim() : (member?.relation || '家人');
    const avatarText = typeof override.avatarText === 'string' && override.avatarText.trim()
      ? override.avatarText.trim()
      : (Array.from(name)[0] || '忆');
    return { name, relation, avatarText };
  }
  const inviteOverride = id
    ? (Array.isArray(invitations) ? invitations : []).find(inv =>
      (inv?.memberId || inv?.targetMemberId) === id &&
      typeof inv?.bookProfile?.name === 'string' &&
      inv.bookProfile.name.trim())?.bookProfile
    : undefined;
  if (inviteOverride) {
    const name = inviteOverride.name.trim();
    const relation = typeof inviteOverride.relation === 'string' && inviteOverride.relation.trim()
      ? inviteOverride.relation.trim()
      : (member?.relation || '家人');
    const avatarText = typeof inviteOverride.avatarText === 'string' && inviteOverride.avatarText.trim()
      ? inviteOverride.avatarText.trim()
      : (Array.from(name)[0] || '忆');
    return { name, relation, avatarText };
  }
  const name = typeof member?.name === 'string' ? member.name : '';
  const relation = typeof member?.relation === 'string' && member.relation.trim() ? member.relation.trim() : '家人';
  const avatarText = typeof member?.avatarText === 'string' && member.avatarText.trim()
    ? member.avatarText.trim()
    : (Array.from(name)[0] || '忆');
  return { name, relation, avatarText };
}

async function collectBookMemberIds(repo, story, invitations = []) {
  const ids = new Set(story.protagonistMemberIds || []);
  if (story.legacy?.memberId) ids.add(story.legacy.memberId);
  const memoryIds = new Set(story.memoryIds || []);
  // Display metadata only, after the caller's owner check. CloudBase transactions
  // cannot run document reads concurrently; avoid N full manuscript reads too.
  const memories = memoryIds.size ? await repo.all('memories', story.familyId, {
    familyId:true,frontendContributionId:true,id:true,sourceRecordId:true,
    authorMemberId:true,relatedMemberIds:true,deletedAt:true,
  }) : [];
  for (const memory of memories) {
    if (!memory || memory.familyId !== story.familyId || memory.deletedAt) continue;
    const id = memory.frontendContributionId || memory.id || memory.sourceRecordId?.replace(/^src_/,'')?.replace(memory.familyId+'_','') || memory._id?.replace(memory.familyId+'_','');
    if (!memoryIds.has(id)) continue;
    if (memory.authorMemberId) ids.add(memory.authorMemberId);
    for (const relatedId of memory.relatedMemberIds || []) ids.add(relatedId);
  }
  for (const invitation of invitations) {
    const invMemberId = invitation?.memberId || invitation?.targetMemberId;
    if (invMemberId) ids.add(invMemberId);
  }
  return ids;
}

// A person mentioned in a book is not an authenticated reader. Only explicit
// member IDs and invitation records link the two; display names never do.
async function bookPeople(repo, story, invitations, members) {
  const ids = await collectBookMemberIds(repo, story, invitations);
  const activeMembers = members.filter(member => member && member.familyId === story.familyId && !member.deletedAt);
  const people = activeMembers
    .filter(member => ids.has(memberIdOf(member)))
    .map(member => {
      const id = memberIdOf(member);
      const profile = resolveBookProfile(story, member, invitations);
      return {
        id,
        name: profile.name,
        ...(profile.name !== member.name ? { globalName: member.name } : {}),
        relation: profile.relation,
        avatarText: profile.avatarText,
        isOwner: member.role === 'owner',
        bound: Boolean(member.accountId),
      };
    });
  const availablePeople = activeMembers
    .filter(member => member.role !== 'owner' && member.relation !== '自己' && !ids.has(memberIdOf(member)))
    .map(member => ({
      id: memberIdOf(member),
      name: member.name,
      relation: member.relation,
      avatarText: member.avatarText,
      isOwner: false,
      bound: Boolean(member.accountId),
    }));
  return { people, availablePeople };
}

async function authorizedCopySourcePeople(repo, ctx, copyStory, { serial = false } = {}) {
  if (!copyStory || copyStory.sourcePolicyRequired !== true || copyStory.deletedAt ||
      !Array.isArray(copyStory.receivedSources) || !copyStory.receivedSources.length) {
    return null;
  }
  const sources = [...new Map(copyStory.receivedSources
    .filter(src => src?.sourceFamilyId && src?.sourceStoryId)
    .map(src => [`${src.sourceFamilyId}:${src.sourceStoryId}`, { sourceFamilyId: src.sourceFamilyId, sourceStoryId: src.sourceStoryId }]))
    .values()];
  if (sources.length !== 1) return null;
  const { sourceFamilyId, sourceStoryId } = sources[0];
  const chapterIds = [...new Set(copyStory.receivedSources.map(src => src?.sourceChapterId).filter(Boolean))];
  if (!chapterIds.length) return null;
  let space, sourceStory, grant;
  if (serial) {
    space = await repo.get('story_principal_spaces', sourceFamilyId);
    sourceStory = await repo.get('stories', `${sourceFamilyId}_${sourceStoryId}`);
    grant = await repo.get('story_grants', grantIdFor(sourceFamilyId, sourceStoryId, ctx.principalId));
  } else {
    [space, sourceStory, grant] = await Promise.all([
      repo.get('story_principal_spaces', sourceFamilyId),
      repo.get('stories', `${sourceFamilyId}_${sourceStoryId}`),
      repo.get('story_grants', grantIdFor(sourceFamilyId, sourceStoryId, ctx.principalId)),
    ]);
  }
  if (space?.status !== 'active' || !sourceStory || sourceStory.deletedAt || !grant) return null;
  const authorizedChapterIds = chapterIds.filter(chapterId =>
    evaluateStoryAccess({
      principalId: ctx.principalId,
      ownerPrincipalId: space.principalId,
      story: sourceStory,
      grant,
      action: 'read',
      chapterIds: [chapterId],
    }));
  if (!authorizedChapterIds.length) return null;
  const sourceRevId = sourceStory.currentRevisionId || copyStory.receivedSources[0].sourceRevisionId;
  if (!sourceRevId) return null;
  const sourceRev = await repo.get('biography_drafts', `${sourceFamilyId}_${sourceRevId}`);
  const allowedChapters = new Set(authorizedChapterIds);
  const srcMemIds = [...new Set((sourceRev?.revision?.draft?.chapters || [])
    .filter(chapter => allowedChapters.has(chapter?.id))
    .flatMap(chapter => Array.isArray(chapter?.memoryIds) ? chapter.memoryIds : [])
    .filter(id => typeof id === 'string' && id))].slice(0, 30);
  let srcMembers, srcMemories;
  if (serial) {
    srcMembers = await repo.all('family_members', sourceFamilyId);
    srcMemories = [];
    for (const id of srcMemIds) {
      srcMemories.push(await repo.get('memories', `${sourceFamilyId}_${id}`));
    }
  } else {
    [srcMembers, srcMemories] = await Promise.all([
      repo.all('family_members', sourceFamilyId),
      srcMemIds.length ? Promise.all(srcMemIds.map(id => repo.get('memories', `${sourceFamilyId}_${id}`))) : [],
    ]);
  }
  const peopleIds = new Set(Array.isArray(sourceStory.protagonistMemberIds) ? sourceStory.protagonistMemberIds : []);
  for (const memory of srcMemories) {
    if (!memory || memory.deletedAt) continue;
    for (const id of Array.isArray(memory.relatedMemberIds) ? memory.relatedMemberIds : []) peopleIds.add(id);
  }
  const memberList = Array.isArray(srcMembers) ? srcMembers : [];
  const sourcePeople = [];
  const seenIds = new Set();
  const ownerMember = memberList.find(member => member && !member.deletedAt && member.role === 'owner');
  if (ownerMember) {
    const names = await ownNamesByPrincipal(repo, [space.principalId]);
    const fallbackProfile = resolveBookProfile(sourceStory, ownerMember);
    const ownerName = String(names.get(space.principalId) || fallbackProfile.name || '').trim();
    if (ownerName) {
      seenIds.add(memberIdOf(ownerMember));
      sourcePeople.push({
        name: ownerName,
        relation: '原作者',
        avatarText: ownerMember.avatarText || Array.from(ownerName)[0] || '作',
        roleType: 'author',
      });
    }
  }
  for (const member of memberList) {
    if (!member || member.deletedAt || member.role === 'owner') continue;
    const id = memberIdOf(member);
    if (!id || seenIds.has(id) || !peopleIds.has(id)) continue;
    if (ctx.accountId && member.accountId === ctx.accountId) continue;
    const profile = resolveBookProfile(sourceStory, member);
    const name = String(profile.name || '').trim();
    if (!name) continue;
    seenIds.add(id);
    sourcePeople.push({
      name,
      relation: String(profile.relation || ''),
      avatarText: profile.avatarText || Array.from(name)[0] || '忆',
      roleType: 'story',
    });
  }
  return {
    sourceFamilyId,
    sourceStoryId,
    space,
    sourceStory,
    grant,
    sourceRev,
    authorizedChapterIds,
    sourcePeople,
  };
}

module.exports = { bookPeople, resolveBookProfile, collectBookMemberIds, authorizedCopySourcePeople };
