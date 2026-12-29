const crypto = require('node:crypto');
const core = require('./core');
const { evaluateStoryAccess, grantIdFor } = require('./access');
const { assertSpaceOwner, identityError, FAMILY_ID, PRINCIPAL_ID } = require('./identity');
const { ownNamesByPrincipal } = require('./displayNames');
const { approveOutgoingText } = require('./outgoingText');
const { moduleChanges } = require('./article');
const { filterTrackedChanges, readSourceChapterBlockTimes, matchAdoptedBlocks } = require('./blockTimestamps');
const { revisionAttribution, summarizeChanges } = require('./revisionAttribution');
const { candidateFile, validateMetadata } = require('./copyAssets');
const { decisionFor, FRIEND_LETTER_INBOX } = require('./updatePrefs');

const docId = (familyId, id) => `${familyId}_${id}`;
const hash = value => crypto.createHash('sha256').update(core.stable(value)).digest('hex');
const STORY_ID = /^story-[a-z0-9-]{1,100}$/;
const CHAPTER_ID = /^chapter-[a-z0-9-]{1,60}$/;
const REQUEST_ID = /^[a-zA-Z0-9-]{8,100}$/;
const conflict = (msg = '故事已有更新，请刷新后重试') => Object.assign(new Error(msg), { code: 'VERSION_CONFLICT' });

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

async function resolveCollabPair(repo, ctx, input, canaryFamilies) {
  const direction = input?.direction === 'copy-to-source' ? 'copy-to-source' : 'source-to-copy';
  const peerFamilyId = String(input?.peerFamilyId || '');
  const peerStoryId = String(input?.peerStoryId || '');
  const peerChapterId = String(input?.peerChapterId || '');
  if (!FAMILY_ID.test(peerFamilyId) || !STORY_ID.test(peerStoryId) || !CHAPTER_ID.test(peerChapterId)) throw identityError();

  const [peerFamily, peerSpace, peerStory] = await Promise.all([
    repo.get('families', peerFamilyId),
    repo.get('story_principal_spaces', peerFamilyId),
    repo.get('stories', docId(peerFamilyId, peerStoryId)),
  ]);
  if (!peerFamily || peerFamily.storyBooks?.status !== 'active' || peerSpace?.status !== 'active' ||
      !peerStory || peerStory.deletedAt || peerStory.familyId !== peerFamilyId || !peerStory.currentRevisionId) {
    throw identityError();
  }
  const peerRev = await repo.get('biography_drafts', docId(peerFamilyId, peerStory.currentRevisionId));
  const peerChapter = peerRev?.revision?.draft?.chapters?.find(c => c.id === peerChapterId);
  if (!peerRev || peerRev.familyId !== peerFamilyId || !peerChapter) throw identityError();

  if (direction === 'copy-to-source') {
    const sourceFamilyId = String(input?.sourceFamilyId || ctx.familyId);
    const sourceStoryId = String(input?.sourceStoryId || '');
    if (sourceFamilyId !== ctx.familyId || !STORY_ID.test(sourceStoryId) || !canaryFamilies.has(sourceFamilyId)) throw identityError();
    const targetStory = await repo.get('stories', docId(sourceFamilyId, sourceStoryId));
    if (!targetStory || targetStory.deletedAt || targetStory.familyId !== sourceFamilyId || !targetStory.currentRevisionId) throw identityError();
    if (!Array.isArray(peerStory.receivedSources) || !peerStory.receivedSources.some(
      src => src?.sourceFamilyId === sourceFamilyId && src?.sourceStoryId === sourceStoryId,
    )) throw identityError();
    const directory = await repo.get('story_invite_indexes', `${sourceFamilyId}_${sourceStoryId}`);
    let invitation = null;
    for (const id of directory?.ids || []) {
      const inv = await repo.get('story_invitations', id);
      if (inv?.status === 'approved' && inv.familyId === sourceFamilyId && inv.storyId === sourceStoryId &&
          inv.ownerPrincipalId === ctx.principalId && inv.recipientPrincipalId === peerSpace.principalId) {
        invitation = inv;
        break;
      }
    }
    if (!invitation || !decisionFor(invitation, false).deliver) throw identityError();
    const targetRev = await repo.get('biography_drafts', docId(sourceFamilyId, targetStory.currentRevisionId));
    if (!targetRev || targetRev.familyId !== sourceFamilyId || !Array.isArray(targetRev.revision?.draft?.chapters)) throw identityError();
    const mapped = peerStory.receivedSources.find(src =>
      src?.sourceFamilyId === sourceFamilyId && src?.sourceStoryId === sourceStoryId && src?.destinationChapterId === peerChapterId);
    const requestedTargetChapterId = String(input?.targetChapterId || '');
    const targetChapterId = requestedTargetChapterId && CHAPTER_ID.test(requestedTargetChapterId)
      ? requestedTargetChapterId
      : (mapped?.sourceChapterId || '');
    const targetChapter = targetChapterId ? targetRev.revision.draft.chapters.find(c => c.id === targetChapterId) : undefined;
    return {
      direction, invitation, peerFamily, peerSpace, peerStory, peerRev, peerChapter, peerPrincipalId: peerSpace.principalId,
      targetStory, targetRev, targetChapterId: targetChapter ? targetChapter.id : '', targetChapter,
      sourceFamilyId, sourceStoryId, sourceChapterId: targetChapter ? targetChapter.id : '',
    };
  }

  // direction === 'source-to-copy': B views A's source book and optionally syncs into B's retained copy.
  if (!canaryFamilies.has(peerFamilyId)) throw identityError();
  const grant = await repo.get('story_grants', grantIdFor(peerFamilyId, peerStoryId, ctx.principalId));
  if (!grant || !evaluateStoryAccess({
    principalId: ctx.principalId, ownerPrincipalId: peerSpace.principalId,
    story: peerStory, grant, action: 'read', chapterIds: [peerChapterId],
  })) throw identityError();
  const invitation = grant.invitationId ? await repo.get('story_invitations', grant.invitationId) : null;
  if (!invitation || invitation.status !== 'approved' || !decisionFor(invitation, true).deliver) throw identityError();
  const ownStories = await repo.all('stories', ctx.familyId);
  const requestedTargetStoryId = String(input?.targetStoryId || '');
  const targetStory = ownStories.find(story =>
    story && !story.deletedAt && story.sourcePolicyRequired === true &&
    (!requestedTargetStoryId || story.id === requestedTargetStoryId) &&
    Array.isArray(story.receivedSources) &&
    story.receivedSources.some(src => src?.sourceFamilyId === peerFamilyId && src?.sourceStoryId === peerStoryId));
  if (!targetStory || !targetStory.currentRevisionId) {
    return {
      direction, invitation, peerFamily, peerSpace, peerStory, peerRev, peerChapter, peerPrincipalId: peerSpace.principalId,
      targetStory: null, targetRev: null, targetChapterId: '', targetChapter: null,
      sourceFamilyId: peerFamilyId, sourceStoryId: peerStoryId, sourceChapterId: peerChapterId,
    };
  }
  const targetRev = await repo.get('biography_drafts', docId(ctx.familyId, targetStory.currentRevisionId));
  if (!targetRev || targetRev.familyId !== ctx.familyId || !Array.isArray(targetRev.revision?.draft?.chapters)) throw identityError();
  const mapped = targetStory.receivedSources.find(src =>
    src?.sourceFamilyId === peerFamilyId && src?.sourceStoryId === peerStoryId && src?.sourceChapterId === peerChapterId);
  const requestedTargetChapterId = String(input?.targetChapterId || '');
  const targetChapterId = requestedTargetChapterId && CHAPTER_ID.test(requestedTargetChapterId)
    ? requestedTargetChapterId
    : (mapped?.destinationChapterId || '');
  const targetChapter = targetChapterId ? targetRev.revision.draft.chapters.find(c => c.id === targetChapterId) : undefined;
  return {
    direction, invitation, peerFamily, peerSpace, peerStory, peerRev, peerChapter, peerPrincipalId: peerSpace.principalId,
    targetStory, targetRev, targetChapterId: targetChapter ? targetChapter.id : '', targetChapter,
    sourceFamilyId: peerFamilyId, sourceStoryId: peerStoryId, sourceChapterId: peerChapterId,
  };
}

async function resolveChapterPhotos(repo, family, story, chapter) {
  const result = new Map();
  const photoIds = [...new Set((chapter?.content || []).map(block => block?.photoId).filter(id => typeof id === 'string' && id))];
  for (const photoId of photoIds) {
    let fileID = '';
    if (photoId.startsWith('photo-copy-')) {
      const row = await repo.get('story_copy_assets', `${story.familyId}__${photoId}`);
      if (!row || row.deletedAt || row.deletedAtMs !== undefined || row.status !== 'active' ||
          row.familyId !== story.familyId || !row.fileID) continue;
      fileID = row.fileID;
    } else if (photoId.startsWith('photo-ai-')) {
      const row = await repo.get('story_images', `${story.familyId}_img_${photoId.slice(9)}`);
      if (!row || row.deletedAt || row.deletedAtMs !== undefined || row.familyId !== story.familyId ||
          row.moderation !== 'pass' || !row.fileID) continue;
      fileID = row.fileID;
    } else {
      const row = await repo.get('photos', `${story.familyId}__${photoId}`);
      if (!row || row.deletedAt || row.familyId !== story.familyId ||
          (family._openid && row._openid !== family._openid) ||
          row.moderation?.ok !== true || row.moderation?.suggest !== 'pass' || !row.displayFileID) continue;
      fileID = row.displayFileID;
    }
    if (typeof fileID === 'string' && fileID.startsWith('cloud://')) result.set(photoId, fileID);
  }
  return result;
}

function computeDiff(targetChapter, peerChapter) {
  const titleBefore = String(targetChapter?.title || '');
  const titleAfter = String(peerChapter?.title || '');
  const titleChange = targetChapter && titleBefore !== titleAfter
    ? { before: titleBefore, after: titleAfter }
    : (!targetChapter && titleAfter ? { before: '', after: titleAfter } : null);

  const beforeContent = targetChapter?.content || [];
  const afterContent = peerChapter?.content || [];
  const beforeTexts = beforeContent.filter(b => typeof b?.text === 'string').map(b => b.text);
  const afterTexts = afterContent.filter(b => typeof b?.text === 'string').map(b => b.text);
  const beforePhotos = new Set(beforeContent.map(b => b?.photoId).filter(Boolean));
  const beforeTextSet = new Set(beforeTexts);
  const afterTextSet = new Set(afterTexts);

  const diffItems = [];
  const maxText = Math.max(beforeTexts.length, afterTexts.length);
  for (let i = 0; i < maxText; i++) {
    const before = beforeTexts[i];
    const after = afterTexts[i];
    if (before === after) {
      if (after !== undefined) diffItems.push({ kind: 'text', action: 'unchanged', before: '', after });
    } else if (before === undefined) {
      diffItems.push({ kind: 'text', action: 'added', before: '', after });
    } else if (after === undefined) {
      if (!afterTextSet.has(before)) diffItems.push({ kind: 'text', action: 'removed', before, after: '' });
    } else if (!afterTextSet.has(before) || !beforeTextSet.has(after)) {
      diffItems.push({ kind: 'text', action: 'changed', before, after });
    } else {
      diffItems.push({ kind: 'text', action: 'unchanged', before: '', after });
    }
  }
  for (const block of afterContent) {
    if (!block?.photoId) continue;
    diffItems.push({
      kind: 'image',
      photoId: block.photoId,
      action: beforePhotos.has(block.photoId) ? 'unchanged' : 'added',
      before: '',
      after: '',
    });
  }
  const hasChanges = Boolean(titleChange || diffItems.some(item => item.action !== 'unchanged'));
  return { titleChange, diffItems, hasChanges };
}

async function clearLetterFromInbox(tx, principalId, peerFamilyId, peerStoryId, peerChapterId) {
  const inbox = await tx.get(FRIEND_LETTER_INBOX, principalId);
  if (!Array.isArray(inbox?.letters)) return;
  const kept = inbox.letters.filter(letter =>
    !(letter.familyId === peerFamilyId && letter.storyId === peerStoryId && letter.chapterId === peerChapterId));
  if (kept.length !== inbox.letters.length) await tx.set(FRIEND_LETTER_INBOX, principalId, { ...inbox, letters: kept });
}

async function inspectCollabUpdate(repo, ctx, event, { canaryFamilies, approveText, signMedia } = {}) {
  await assertSpaceOwner(repo, ctx);
  const pair = await resolveCollabPair(repo, ctx, event, canaryFamilies);
  await approveOutgoingText(approveText, ctx, pair.peerStory.bookTitle || pair.peerStory.title || '亲友的故事', [pair.peerChapter]);
  const photoFiles = await resolveChapterPhotos(repo, pair.peerFamily, pair.peerStory, pair.peerChapter);
  const media = {};
  if (typeof signMedia === 'function') {
    for (const [photoId, fileID] of photoFiles.entries()) {
      const url = await signMedia(fileID, 300);
      if (typeof url === 'string' && url.startsWith('https://')) media[photoId] = url;
    }
  }
  const names = await ownNamesByPrincipal(repo, [pair.peerPrincipalId]);
  const peerName = names.get(pair.peerPrincipalId) || '亲友';
  const { titleChange, diffItems, hasChanges } = computeDiff(pair.targetChapter, pair.peerChapter);
  const chapters = [{
    id: pair.peerChapter.id,
    title: pair.peerChapter.title || '未命名章节',
    content: (pair.peerChapter.content || []).map(item =>
      typeof item.text === 'string' ? { text: item.text } : { photoId: item.photoId }),
    textBlocks: (pair.peerChapter.content || []).flatMap((item, index) =>
      typeof item.text === 'string' && !item.photoId ? [{ index, text: item.text }] : []),
  }];
  return {
    direction: pair.direction,
    peerName,
    storyTitle: pair.peerStory.bookTitle || pair.peerStory.title || '亲友的故事',
    chapterTitle: pair.peerChapter.title || '未命名章节',
    peerFamilyId: pair.peerStory.familyId,
    peerStoryId: pair.peerStory.id,
    peerChapterId: pair.peerChapter.id,
    peerRevisionId: pair.peerStory.currentRevisionId,
    targetStoryId: pair.targetStory?.id || '',
    targetChapterId: pair.targetChapterId || '',
    targetVersion: pair.targetStory?.version || 0,
    targetRevisionId: pair.targetStory?.currentRevisionId || '',
    titleChange,
    diffItems,
    media,
    chapters,
    hasChanges,
  };
}

async function decideCollabUpdate(repo, ctx, event, { canaryFamilies, approveText, copyStorage, now = () => new Date().toISOString() } = {}) {
  const decision = String(event?.decision || '');
  const requestId = String(event?.requestId || '');
  if (!['adopt', 'dismiss'].includes(decision) || !REQUEST_ID.test(requestId)) {
    throw Object.assign(new Error('操作参数无效'), { code: 'INVALID_INPUT' });
  }
  const opId = `collab-${hash([ctx.principalId, requestId])}`;
  const fingerprint = hash({ decision, direction: event.direction, peerFamilyId: event.peerFamilyId, peerStoryId: event.peerStoryId, peerChapterId: event.peerChapterId, targetStoryId: event.targetStoryId || '', targetChapterId: event.targetChapterId || '' });
  const prior = await repo.get('story_operations', opId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw conflict('操作请求已变化，请刷新后重试');
    return prior.result;
  }

  if (decision === 'dismiss') {
    const peerFamilyId = String(event?.peerFamilyId || '');
    const peerStoryId = String(event?.peerStoryId || '');
    const peerChapterId = String(event?.peerChapterId || '');
    if (!FAMILY_ID.test(peerFamilyId) || !STORY_ID.test(peerStoryId) || !CHAPTER_ID.test(peerChapterId)) throw identityError();
    return repo.transaction(async tx => {
      await assertSpaceOwner(tx, ctx);
      const retry = await tx.get('story_operations', opId);
      if (retry) { if (retry.fingerprint !== fingerprint) throw conflict(); return retry.result; }
      await clearLetterFromInbox(tx, ctx.principalId, peerFamilyId, peerStoryId, peerChapterId);
      const result = { ok: true, dismissed: true };
      await tx.set('story_operations', opId, { familyId: ctx.familyId, fingerprint, result });
      return result;
    });
  }

  await assertSpaceOwner(repo, ctx);
  const pair = await resolveCollabPair(repo, ctx, event, canaryFamilies);
  if (!pair.targetStory || !pair.targetRev) throw Object.assign(new Error('请先保留这本书再采用更新'), { code: 'STORY_NOT_FOUND' });
  const expectedTargetVersion = Number(event?.expectedTargetVersion || pair.targetStory.version);
  if (pair.targetStory.version !== expectedTargetVersion) throw conflict();

  await approveOutgoingText(approveText, ctx, pair.peerStory.bookTitle || pair.peerStory.title || '亲友的故事', [pair.peerChapter]);
  const names = await ownNamesByPrincipal(repo, [pair.peerPrincipalId]);
  const peerName = names.get(pair.peerPrincipalId) || '亲友';
  const copyId = `copy-${hash([ctx.principalId, pair.peerStory.familyId, pair.peerStory.id, pair.peerChapter.id, opId])}`;

  // Independently copy any new photos into caller's private copy storage before the DB transaction.
  const photoFiles = await resolveChapterPhotos(repo, pair.peerFamily, pair.peerStory, pair.peerChapter);
  const existingPhotos = new Set((pair.targetChapter?.content || []).map(b => b?.photoId).filter(Boolean));
  const copiedPhotoMap = new Map();
  const pendingAssets = [];
  for (const [origPhotoId, sourceFileID] of photoFiles.entries()) {
    if (existingPhotos.has(origPhotoId)) {
      copiedPhotoMap.set(origPhotoId, origPhotoId);
      continue;
    }
    if (!copyStorage || typeof copyStorage.copy !== 'function' || typeof copyStorage.verify !== 'function') {
      continue;
    }
    const newPhotoId = `photo-copy-${hash([copyId, origPhotoId])}`;
    const token = crypto.randomBytes(16).toString('hex');
    const destination = candidateFile(sourceFileID, copyId, token, newPhotoId);
    const meta = validateMetadata(await copyStorage.copy(sourceFileID, destination), destination);
    await copyStorage.verify({ ...meta, photoId: newPhotoId });
    copiedPhotoMap.set(origPhotoId, newPhotoId);
    pendingAssets.push({ photoId: newPhotoId, ...meta });
  }

  const stamp = now();
  const peerBlockTimes = await readSourceChapterBlockTimes(repo, {
    sourceFamilyId: pair.peerStory.familyId,
    sourceStoryId: pair.peerStory.id,
    sourceStory: pair.peerStory,
    sourceOwnerPrincipalId: pair.peerPrincipalId,
    selectedChapters: [pair.peerChapter],
    fallbackAt: pair.peerRev?.revision?.savedAt || stamp,
  });
  const peerChapterMeta = peerBlockTimes.get(pair.peerChapter.id) || new Map();

  await repo.ensureCollection?.('story_chapter_edits');
  return repo.transaction(async tx => {
    await assertSpaceOwner(tx, ctx);
    const retry = await tx.get('story_operations', opId);
    if (retry) { if (retry.fingerprint !== fingerprint) throw conflict(); return retry.result; }
    const story = await tx.get('stories', docId(ctx.familyId, pair.targetStory.id));
    if (!story || story.deletedAt || story.version !== expectedTargetVersion) throw conflict();
    const revRow = await tx.get('biography_drafts', docId(ctx.familyId, story.currentRevisionId));
    if (!revRow || revRow.familyId !== ctx.familyId) throw conflict();

    const draft = clone(revRow.revision.draft);
    const isProtected = draft.provenanceVersion === 1 || story.sourcePolicyRequired === true;
    const sourcePolicyId = `source-${hash([ctx.principalId, pair.peerStory.familyId, pair.peerStory.id, pair.peerStory.currentRevisionId, pair.peerChapter.id, opId])}`;
    if (isProtected || pendingAssets.length) {
      await tx.set('story_source_policies', sourcePolicyId, {
        version: 1, parents: [],
        permissions: { view: true, copy: true, forward: false, publish: false, ai: false, export: false },
        sourceFamilyId: pair.peerStory.familyId, sourceStoryId: pair.peerStory.id,
        sourceRevisionId: pair.peerStory.currentRevisionId, sourceChapterId: pair.peerChapter.id,
        sourceOwnerPrincipalId: pair.peerPrincipalId, recipientPrincipalId: ctx.principalId, createdAt: stamp,
      });
    }
    for (const asset of pendingAssets) {
      await tx.set('story_copy_assets', `${ctx.familyId}__${asset.photoId}`, {
        familyId: ctx.familyId, storyId: story.id, photoId: asset.photoId, status: 'active',
        sourcePolicyRequired: true, sourceIds: [sourcePolicyId],
        fileID: asset.fileID, sha256: asset.sha256, bytes: asset.bytes, operationId: copyId,
      });
    }

    const beforeChapter = pair.targetChapterId ? draft.chapters.find(c => c.id === pair.targetChapterId) : null;
    const adoptedChapterId = beforeChapter ? beforeChapter.id : `chapter-${hash([copyId, pair.peerChapter.id]).slice(0, 40)}`;
    const reservedIds = new Set(draft.chapters.filter(c => c.id !== adoptedChapterId).flatMap(c => (c.content || []).map(b => b?.blockId).filter(Boolean)));
    const { nextContent, destToPeerBlockId } = matchAdoptedBlocks(beforeChapter?.content || [], pair.peerChapter.content || [], {
      copiedPhotoMap, copyId, adoptedChapterId, isProtected, sourcePolicyId, reservedIds,
    });
    if (!nextContent.length) {
      nextContent.push({ blockId: `block-${hash([copyId, adoptedChapterId, 0])}`, text: '', ...(isProtected ? { sourceIds: [sourcePolicyId] } : {}) });
    }

    const afterChapter = {
      ...(beforeChapter ? clone(beforeChapter) : { id: adoptedChapterId, memoryIds: [] }),
      title: pair.peerChapter.title || beforeChapter?.title || '',
      content: nextContent,
    };
    delete afterChapter.layout;
    const normalizedBefore = beforeChapter
      ? { ...beforeChapter, content: beforeChapter.content.map((b, i) => ({ ...b, blockId: b.blockId || `block-${hash(['article-existing', beforeChapter.id, i])}` })) }
      : { id: adoptedChapterId, title: '', content: [] };
    const changes = moduleChanges(normalizedBefore, afterChapter);
    const fallbackPeerAt = pair.peerRev?.revision?.savedAt || stamp;
    const trackedChanges = filterTrackedChanges(changes).map(change => {
      if ((change.kind !== 'text' && change.kind !== 'image') || !['added', 'changed'].includes(change.action)) return change;
      const peerId = destToPeerBlockId.get(change.blockId);
      const meta = peerId ? peerChapterMeta.get(peerId) : null;
      const at = meta?.at || fallbackPeerAt;
      const timeBefore = meta ? meta.timeBefore === true : true;
      const principalId = meta?.principalId || pair.peerPrincipalId;
      return {
        ...change,
        ...(at ? { at } : {}),
        ...(timeBefore ? { timeBefore: true } : {}),
        ...(PRINCIPAL_ID.test(principalId || '') ? { principalId } : {}),
      };
    });
    if (beforeChapter) {
      draft.chapters = draft.chapters.map(c => c.id === adoptedChapterId ? afterChapter : c);
    } else {
      draft.chapters = [...draft.chapters, afterChapter];
    }
    Object.assign(draft, core.flatten(draft.chapters));
    core.validateDraft(draft, story);
    if (Buffer.byteLength(JSON.stringify(draft), 'utf8') > 240000) {
      throw Object.assign(new Error('书稿内容过大，无法采用这次更新'), { code: 'STORY_COPY_LIMIT' });
    }

    const revisionId = `revision-${hash([opId, story.id])}`;
    const version = story.version + 1;
    const attr = await revisionAttribution(tx, ctx, summarizeChanges(changes) || '采用亲友更新', peerName);
    const revision = {
      ...attr,
      editorName: peerName,
      id: revisionId, storyId: story.id, memberId: '', kind: 'version',
      label: `采用${peerName}的更新`, savedAt: stamp,
      sourceFingerprint: revRow.revision.sourceFingerprint || '',
      sourceRevisionId: story.currentRevisionId,
      editedByPrincipalId: PRINCIPAL_ID.test(pair.peerPrincipalId) ? pair.peerPrincipalId : ctx.principalId,
      editedChapterIds: [adoptedChapterId],
      draft,
    };
    const nextReceivedSources = Array.isArray(story.receivedSources) ? [...story.receivedSources] : [];
    if (!beforeChapter && isProtected) {
      nextReceivedSources.push({
        copyId, sourceId: sourcePolicyId, destinationChapterId: adoptedChapterId,
        sourceFamilyId: pair.peerStory.familyId, sourceStoryId: pair.peerStory.id,
        sourceRevisionId: pair.peerStory.currentRevisionId, sourceChapterId: pair.peerChapter.id,
        sourceOwnerPrincipalId: pair.peerPrincipalId,
        senderName: peerName, senderMemberId: '',
      });
    }
    await tx.set('biography_drafts', docId(ctx.familyId, revisionId), { familyId: ctx.familyId, storyId: story.id, draftType: 'story-revision', revision });
    await tx.set('stories', docId(ctx.familyId, story.id), {
      ...story, version, currentRevisionId: revisionId, updatedAt: stamp,
      ...(nextReceivedSources.length ? { receivedSources: nextReceivedSources } : {}),
    });
    if (trackedChanges.length) {
      await tx.set('story_chapter_edits', `collab-edit-${hash([opId])}`, {
        familyId: ctx.familyId, principalId: pair.peerPrincipalId, storyId: story.id,
        chapterId: adoptedChapterId, revisionId, sourceRevisionId: story.currentRevisionId,
        createdAt: stamp, blockMatched: true, fingerprint, changes: trackedChanges,
        result: { ok: true, storyId: story.id, revisionId, version },
      });
    }
    await clearLetterFromInbox(tx, ctx.principalId, pair.peerStory.familyId, pair.peerStory.id, pair.peerChapter.id);
    const result = { ok: true, storyId: story.id, chapterId: adoptedChapterId, revisionId, version, adoptedImages: pendingAssets.length };
    await tx.set('story_operations', opId, { familyId: ctx.familyId, fingerprint, result });
    return result;
  });
}

module.exports = { inspectCollabUpdate, decideCollabUpdate };
