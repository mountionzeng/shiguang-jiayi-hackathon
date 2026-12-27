const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { fixture } = require('./helpers/story-access-fixture');
const { createStoryService } = require('../cloudfunctions/storyBooks/service');
const { resolveStoryIdentity } = require('../cloudfunctions/storyBooks/identity');
const { receiveTextCopy } = require('../cloudfunctions/storyBooks/copies');
const { saveArticle } = require('../cloudfunctions/storyBooks/article');
const { publishFriendLetters, listFriendLetters } = require('../cloudfunctions/storyBooks/friendLetters');
const { createHandlers } = require('../cloudfunctions/storyBooks/flow');
const core = require('../cloudfunctions/storyBooks/core');

const APPID = 'wx-collab-test';
const blockId = seed => 'block-' + crypto.createHash('sha256').update(seed).digest('hex');
const makeLayout = id => ({
  canvas: { width: 900, height: 1200 },
  settings: { fontId: 'default', style: 'plain', texture: 'none', textureSeed: 1, includeCover: false, bodyTextureAssetId: null },
  pages: [{ label: '1', modules: [{ id: 'm1', kind: 'text', bind: { blockId: id },
    rect: { x: 40, y: 40, width: 800, height: 120 }, fontSize: 42, contentWidth: 800, contentHeight: 120, alignment: 'start' }] }],
});

async function setupCoCreation() {
  const f = fixture();
  const ownerAcct = f.account('owner');
  const friendAcct = f.account('friend');
  f.tables.set('user_accounts:' + ownerAcct.accountId, { ...f.tables.get('user_accounts:' + ownerAcct.accountId), displayName: '岱', avatarText: '岱' });
  f.tables.set('user_accounts:' + friendAcct.accountId, { ...f.tables.get('user_accounts:' + friendAcct.accountId), displayName: 'Jane', avatarText: 'J' });
  f.tables.set('family_members:family_owner_owner', { familyId: 'family_owner', memberId: 'owner', id: 'owner', name: '岱', relation: '自己', avatarText: '岱', role: 'owner', kind: 'recording-profile' });
  f.tables.set('family_members:family_friend_owner', { familyId: 'family_friend', memberId: 'owner', id: 'owner', name: '岱', relation: '自己', avatarText: '岱', role: 'owner', kind: 'recording-profile' });

  const ownerCtx = { OPENID: 'owner', APPID };
  const friendCtx = { OPENID: 'friend', APPID };
  const owner = await resolveStoryIdentity(f.repo, ownerCtx, { bootstrapAppId: APPID });
  const friend = await resolveStoryIdentity(f.repo, friendCtx, { bootstrapAppId: APPID });
  f.tables.set('story_rollout_admissions:family_friend', { familyId: 'family_friend', principalId: friend.principalId, status: 'active' });

  const initBlock = blockId('initial-block-1');
  const chapters = [{ id: 'chapter-one', title: '第一章', memoryIds: [], content: [{ blockId: initBlock, text: '最初的故事正文。' }] }];
  const draft = { title: '岱', chapters, ...core.flatten(chapters), sourceCount: 0, generatedAt: '2026-12-26T00:00:00Z', generationMode: 'local-demo' };
  f.tables.set('biography_drafts:family_owner_revision-source', {
    familyId: 'family_owner', storyId: 'story-original', draftType: 'story-revision',
    revision: { id: 'revision-source', storyId: 'story-original', memberId: '', kind: 'version', label: '初稿', savedAt: '2026-12-26T00:00:00Z', sourceFingerprint: '', draft },
  });
  f.tables.set('stories:family_owner_story-original', {
    id: 'story-original', familyId: 'family_owner', title: '岱', bookTitle: '岱',
    writingMode: 'objective', protagonistMemberIds: [], memoryIds: [], version: 1,
    currentRevisionId: 'revision-source', createdAt: '2026-12-26T00:00:00Z', updatedAt: '2026-12-26T00:00:00Z',
  });

  const service = createStoryService(f.repo, {
    accessEnabled: true, rulesReady: true, invitationsEnabled: true,
    sharedEditEnabled: false, copyReceiveEnabled: true,
    bootstrapAppId: APPID,
    sharedReadFamilyIds: ['family_owner'],
    approveChapterText: async () => true,
    signMedia: async fileID => 'https://signed.example/' + encodeURIComponent(fileID),
    copyStorage: {
      copy: async (_from, to) => ({ fileID: to, sha256: 'a'.repeat(64), bytes: 1024 }),
      verify: async () => true,
    },
  });

  const created = await service(ownerCtx, {
    action: 'inviteCreate', familyId: 'family_owner', storyId: 'story-original',
    chapterIds: ['chapter-one'], permissions: { read: true, forward: false, edit: false, copy: true },
    inviteeName: 'Jane', relation: '家人',
  });
  await service(friendCtx, { action: 'inviteAccept', token: created.token });
  await service(ownerCtx, { action: 'inviteSetPrefs', familyId: 'family_owner', storyId: 'story-original', invitationId: created.invitationId, prefs: { push: 'auto', receive: true } });
  await service(friendCtx, { action: 'inviteSetPrefs', familyId: 'family_owner', storyId: 'story-original', invitationId: created.invitationId, prefs: { push: 'auto', receive: true } });

  await receiveTextCopy(f.repo, friend, {
    sourceFamilyId: 'family_owner', sourceStoryId: 'story-original', sourceRevisionId: 'revision-source',
    chapterIds: ['chapter-one'], requestId: 'copy-req-001',
    target: { mode: 'new', storyId: 'story-copy', title: '我的副本' },
  }, { approveText: async () => true });

  return { f, owner, friend, ownerCtx, friendCtx, service, invitationId: created.invitationId };
}

test('articleSave allows packageAssets.cover on retained copies', async () => {
  const { f, friend } = await setupCoCreation();
  const copyStory = f.tables.get('stories:family_friend_story-copy');
  const copyRev = f.tables.get('biography_drafts:family_friend_' + copyStory.currentRevisionId);
  const ch = copyRev.revision.draft.chapters[0];
  const nextCh = {
    id: ch.id,
    title: ch.title,
    content: [{ blockId: ch.content[0].blockId, text: 'Jane 在副本里改写了一句。' }],
    packageAssets: { cover: { photoId: 'photo-cover-1', aiGenerated: true } },
    layout: makeLayout(ch.content[0].blockId),
  };
  const res = await saveArticle(f.repo, friend, {
    requestId: 'request-cover-ok-1',
    storyId: copyStory.id,
    revisionId: copyStory.currentRevisionId,
    expectedVersion: copyStory.version,
    chapter: nextCh,
  }, {
    approveImage: async () => true,
    publishLetters: (tx, c, s, r, changes) => publishFriendLetters(tx, c, s, r, changes, new Set(['family_owner'])),
  });
  assert.equal(res.ok, true);
  assert.equal(res.version, copyStory.version + 1);
});

test('bidirectional co-creation: B edits text+image -> A sees diff & adopts; A edits -> B sees & dismisses', async () => {
  const { f, owner, friend, ownerCtx, friendCtx, service } = await setupCoCreation();
  const canary = new Set(['family_owner']);

  const handlers = createHandlers(f.repo);
  const aState = await handlers.state(owner, { view: 'home' });
  const bState = await handlers.state(friend, { view: 'home' });
  assert.equal(aState.stories.find(s => s.id === 'story-original').participantCount, 2);
  assert.equal(bState.stories.find(s => s.id === 'story-copy').participantCount, 2);

  const bPeople = await service(friendCtx, { action: 'inviteManage', familyId: 'family_friend', storyId: 'story-copy', includePeople: true });
  assert.equal(bPeople.isCopyView, true);
  assert.equal(bPeople.people.length, 2);
  assert.equal(bPeople.people.find(p => p.id === 'source-owner').name, '岱');

  const bPhotoId = 'photo-friend-001';
  f.tables.set('photos:family_friend__' + bPhotoId, {
    familyId: 'family_friend', photoId: bPhotoId, _openid: 'friend',
    displayFileID: 'cloud://env/user-photos/family_friend/' + bPhotoId + '/display.jpg',
    moderation: { ok: true, suggest: 'pass' },
  });
  const copyStory = f.tables.get('stories:family_friend_story-copy');
  const copyRev = f.tables.get('biography_drafts:family_friend_' + copyStory.currentRevisionId);
  const ch = copyRev.revision.draft.chapters[0];
  const imgBlock = blockId('friend-img-1');
  const savedB = await saveArticle(f.repo, friend, {
    requestId: 'request-friend-edit-1',
    storyId: copyStory.id, revisionId: copyStory.currentRevisionId, expectedVersion: copyStory.version,
    chapter: {
      id: ch.id, title: ch.title,
      content: [
        { blockId: ch.content[0].blockId, text: 'Jane 补充了新的夏天回忆。' },
        { blockId: imgBlock, photoId: bPhotoId },
      ],
      layout: makeLayout(ch.content[0].blockId),
    },
  }, {
    approveImage: async () => true,
    publishLetters: (tx, c, s, r, changes) => publishFriendLetters(tx, c, s, r, changes, canary),
  });
  assert.equal(savedB.ok, true);

  const aLetters = await listFriendLetters(f.repo, owner, canary, async () => true);
  assert.equal(aLetters.letters.length, 1);
  assert.equal(aLetters.letters[0].direction, 'copy-to-source');
  assert.equal(aLetters.letters[0].editorName, 'Jane');

  const inspectedA = await service(ownerCtx, {
    action: 'collabInspect', direction: 'copy-to-source',
    peerFamilyId: 'family_friend', peerStoryId: 'story-copy', peerChapterId: ch.id,
    sourceFamilyId: 'family_owner', sourceStoryId: 'story-original', targetChapterId: 'chapter-one',
  });
  assert.equal(inspectedA.hasChanges, true);
  assert.equal(inspectedA.peerName, 'Jane');
  assert.ok(inspectedA.diffItems.some(d => d.kind === 'text' && d.after.includes('Jane 补充了新的夏天回忆')));
  assert.ok(inspectedA.diffItems.some(d => d.kind === 'image' && d.photoId === bPhotoId));
  assert.ok(inspectedA.media[bPhotoId].startsWith('https://signed.example/'));

  const adoptedA = await service(ownerCtx, {
    action: 'collabDecide', decision: 'adopt', direction: 'copy-to-source',
    peerFamilyId: 'family_friend', peerStoryId: 'story-copy', peerChapterId: ch.id,
    sourceFamilyId: 'family_owner', sourceStoryId: 'story-original', targetChapterId: 'chapter-one',
    expectedTargetVersion: inspectedA.targetVersion, requestId: 'collab-adopt-a-1',
  });
  assert.equal(adoptedA.ok, true);
  assert.equal(adoptedA.adoptedImages, 1);
  const origStory = f.tables.get('stories:family_owner_story-original');
  const origRev = f.tables.get('biography_drafts:family_owner_' + origStory.currentRevisionId);
  assert.equal(origRev.revision.editorName, 'Jane');
  assert.equal(origRev.revision.draft.chapters[0].content[0].text, 'Jane 补充了新的夏天回忆。');
  assert.match(origRev.revision.draft.chapters[0].content[1].photoId, /^photo-copy-/);
  assert.equal((await listFriendLetters(f.repo, owner, canary, async () => true)).letters.length, 0);

  const origCh = origRev.revision.draft.chapters[0];
  await saveArticle(f.repo, owner, {
    requestId: 'request-owner-edit-2',
    storyId: 'story-original', revisionId: origStory.currentRevisionId, expectedVersion: origStory.version,
    chapter: {
      id: 'chapter-one', title: origCh.title,
      content: [{ blockId: origCh.content[0].blockId, text: '岱接着又写了一句回应。' }],
      layout: makeLayout(origCh.content[0].blockId),
    },
  }, {
    approveImage: async () => true,
    publishLetters: (tx, c, s, r, changes) => publishFriendLetters(tx, c, s, r, changes, canary),
  });
  const bLetters = await listFriendLetters(f.repo, friend, canary, async () => true);
  assert.equal(bLetters.letters.length, 1);
  assert.equal(bLetters.letters[0].direction, 'source-to-copy');

  const inspectedB = await service(friendCtx, {
    action: 'collabInspect', direction: 'source-to-copy',
    peerFamilyId: 'family_owner', peerStoryId: 'story-original', peerChapterId: 'chapter-one',
  });
  assert.equal(inspectedB.targetStoryId, 'story-copy');
  assert.ok(inspectedB.diffItems.some(d => d.kind === 'text' && d.after.includes('岱接着又写了一句回应')));

  const dismissedB = await service(friendCtx, {
    action: 'collabDecide', decision: 'dismiss', direction: 'source-to-copy',
    peerFamilyId: 'family_owner', peerStoryId: 'story-original', peerChapterId: 'chapter-one',
    requestId: 'collab-dismiss-b-1',
  });
  assert.equal(dismissedB.dismissed, true);
  assert.equal((await listFriendLetters(f.repo, friend, canary, async () => true)).letters.length, 0);

  await service(friendCtx, { action: 'inviteLeave', familyId: 'family_owner', storyId: 'story-original' });
  await assert.rejects(service(ownerCtx, {
    action: 'collabInspect', direction: 'copy-to-source',
    peerFamilyId: 'family_friend', peerStoryId: 'story-copy', peerChapterId: ch.id,
    sourceFamilyId: 'family_owner', sourceStoryId: 'story-original',
  }), { code: 'STORY_FORBIDDEN' });
});

test('articleSave allows client-synthesized packageAssets for existing inline photo-copy blocks and surfaces push status', async () => {
  const { f, owner, friend, ownerCtx, friendCtx, service, invitationId } = await setupCoCreation();
  const canary = new Set(['family_owner']);
  const copyStory = f.tables.get('stories:family_friend_story-copy');
  const copyRevKey = 'biography_drafts:family_friend_' + copyStory.currentRevisionId;
  const copyRev = JSON.parse(JSON.stringify(f.tables.get(copyRevKey)));
  const ch = copyRev.revision.draft.chapters[0];
  const copiedPhotoId = 'photo-copy-' + 'c'.repeat(64);
  const forgedPhotoId = 'photo-copy-' + 'd'.repeat(64);
  const assetKey = 'asset-' + 'e'.repeat(32);
  const copyOpId = 'copy-' + '1'.repeat(64);
  const validSourceId = copyStory.receivedSources[0].sourceId;
  const imgBlock = blockId('copied-inline-img-1');

  ch.content = [
    { ...ch.content[0] },
    { blockId: imgBlock, photoId: copiedPhotoId, sourceIds: [validSourceId] },
  ];
  ch.packageAssets = { cover: { photoId: copiedPhotoId, aiGenerated: true } };
  f.tables.set(copyRevKey, copyRev);
  f.tables.set('story_copy_assets:family_friend__' + copiedPhotoId, {
    familyId: 'family_friend', storyId: copyStory.id, photoId: copiedPhotoId,
    operationId: copyOpId, status: 'active', sourcePolicyRequired: true,
    sourceIds: [validSourceId],
    fileID: `cloud://env/story-sharing/copies/${copyOpId}/${'f'.repeat(32)}/${copiedPhotoId}.jpg`,
  });

  // Set B's push preference to default 'ask' (off until B enables it)
  await service(friendCtx, {
    action: 'inviteSetPrefs', familyId: 'family_owner', storyId: 'story-original',
    invitationId, prefs: { push: 'ask', receive: true },
  });

  const savedAsk = await service(friendCtx, {
    action: 'articleSave',
    requestId: 'request-copy-asset-ask-1',
    storyId: copyStory.id,
    revisionId: copyStory.currentRevisionId,
    expectedVersion: copyStory.version,
    chapter: {
      id: ch.id,
      title: ch.title,
      content: [
        { blockId: ch.content[0].blockId, text: 'Jane 改写了第一段文字。' },
        { blockId: imgBlock, photoId: copiedPhotoId },
      ],
      packageAssets: {
        cover: { photoId: copiedPhotoId, aiGenerated: true },
        [assetKey]: { photoId: copiedPhotoId, aiGenerated: false },
      },
      layout: makeLayout(ch.content[0].blockId),
    },
  });
  assert.equal(savedAsk.ok, true);
  assert.equal(savedAsk.version, copyStory.version + 1);
  assert.equal(savedAsk.notifyStatus, 'sender-ask');
  assert.equal((await listFriendLetters(f.repo, owner, canary, async () => true)).letters.length, 0);

  // Turn B's push preference ON -> save delivers friend letter to A and returns 'delivered'
  await service(friendCtx, {
    action: 'inviteSetPrefs', familyId: 'family_owner', storyId: 'story-original',
    invitationId, prefs: { push: 'auto', receive: true },
  });
  const savedAuto = await service(friendCtx, {
    action: 'articleSave',
    requestId: 'request-copy-asset-auto-1',
    storyId: copyStory.id,
    revisionId: savedAsk.revisionId,
    expectedVersion: savedAsk.version,
    chapter: {
      id: ch.id,
      title: ch.title,
      content: [
        { blockId: ch.content[0].blockId, text: 'Jane 开启推送后又改了一句。' },
        { blockId: imgBlock, photoId: copiedPhotoId },
      ],
      packageAssets: {
        cover: { photoId: copiedPhotoId, aiGenerated: true },
        [assetKey]: { photoId: copiedPhotoId, aiGenerated: false },
      },
      layout: makeLayout(ch.content[0].blockId),
    },
  });
  assert.equal(savedAuto.ok, true);
  assert.equal(savedAuto.notifyStatus, 'delivered');
  const aLetters = await listFriendLetters(f.repo, owner, canary, async () => true);
  assert.equal(aLetters.letters.length, 1);
  assert.equal(aLetters.letters[0].direction, 'copy-to-source');

  // Forged photo-copy ID not in before.content and not in story_copy_assets must still be rejected
  await assert.rejects(service(friendCtx, {
    action: 'articleSave',
    requestId: 'request-copy-asset-forged-1',
    storyId: copyStory.id,
    revisionId: savedAuto.revisionId,
    expectedVersion: savedAuto.version,
    chapter: {
      id: ch.id,
      title: ch.title,
      content: [
        { blockId: ch.content[0].blockId, text: '尝试注入伪造图片。' },
      ],
      packageAssets: {
        [assetKey]: { photoId: forgedPhotoId, aiGenerated: false },
      },
      layout: makeLayout(ch.content[0].blockId),
    },
  }), { code: 'CONTENT_REJECTED' });
});

test('receiveTextCopy auto-enables recipientPrefs.push from ask to auto without overwriting ownerPrefs or receive', async () => {
  const f = fixture();
  const ownerAcct = f.account('owner');
  const friendAcct = f.account('friend');
  f.tables.set('user_accounts:' + ownerAcct.accountId, { ...f.tables.get('user_accounts:' + ownerAcct.accountId), displayName: '岱' });
  f.tables.set('user_accounts:' + friendAcct.accountId, { ...f.tables.get('user_accounts:' + friendAcct.accountId), displayName: 'Jane' });
  const ownerCtx = { OPENID: 'owner', APPID };
  const friendCtx = { OPENID: 'friend', APPID };
  const friend = await resolveStoryIdentity(f.repo, friendCtx, { bootstrapAppId: APPID });
  f.tables.set('story_rollout_admissions:family_friend', { familyId: 'family_friend', principalId: friend.principalId, status: 'active' });
  const initBlock = blockId('auto-push-block-1');
  const chapters = [{ id: 'chapter-one', title: '第一章', memoryIds: [], content: [{ blockId: initBlock, text: '原文。' }] }];
  const draft = { title: '岱', chapters, ...core.flatten(chapters), sourceCount: 0, generatedAt: '2026-12-26T00:00:00Z', generationMode: 'local-demo' };
  f.tables.set('biography_drafts:family_owner_revision-source', {
    familyId: 'family_owner', storyId: 'story-original', draftType: 'story-revision',
    revision: { id: 'revision-source', storyId: 'story-original', memberId: '', kind: 'version', label: '初稿', savedAt: '2026-12-26T00:00:00Z', sourceFingerprint: '', draft },
  });
  f.tables.set('stories:family_owner_story-original', {
    id: 'story-original', familyId: 'family_owner', title: '岱', bookTitle: '岱',
    writingMode: 'objective', protagonistMemberIds: [], memoryIds: [], version: 1,
    currentRevisionId: 'revision-source', createdAt: '2026-12-26T00:00:00Z', updatedAt: '2026-12-26T00:00:00Z',
  });
  const service = createStoryService(f.repo, {
    accessEnabled: true, rulesReady: true, invitationsEnabled: true,
    sharedEditEnabled: false, copyReceiveEnabled: true,
    bootstrapAppId: APPID, sharedReadFamilyIds: ['family_owner'],
    approveChapterText: async () => true,
  });
  const created = await service(ownerCtx, {
    action: 'inviteCreate', familyId: 'family_owner', storyId: 'story-original',
    chapterIds: ['chapter-one'], permissions: { read: true, forward: false, edit: false, copy: true },
    inviteeName: 'Jane', relation: '家人',
  });
  await service(friendCtx, { action: 'inviteAccept', token: created.token });
  await service(friendCtx, { action: 'inviteSetPrefs', familyId: 'family_owner', storyId: 'story-original', invitationId: created.invitationId, prefs: { receive: false } });
  const beforeInv = f.tables.get('story_invitations:' + created.invitationId);
  assert.deepEqual(beforeInv.recipientPrefs, { push: 'ask', receive: false });

  await receiveTextCopy(f.repo, friend, {
    sourceFamilyId: 'family_owner', sourceStoryId: 'story-original', sourceRevisionId: 'revision-source',
    chapterIds: ['chapter-one'], requestId: 'copy-req-autopush',
    target: { mode: 'new', storyId: 'story-copy-auto', title: '副本' },
  }, { approveText: async () => true });

  const afterInv = f.tables.get('story_invitations:' + created.invitationId);
  assert.deepEqual(afterInv.ownerPrefs, { push: 'auto', receive: true });
  assert.deepEqual(afterInv.recipientPrefs, { push: 'auto', receive: false });
});

test('publicRollout opens collaboration to all valid authenticated families while preserving copy view and auth checks', async () => {
  const f = fixture();
  const aliceAcct = f.account('alice');
  const bobAcct = f.account('bob');
  f.tables.set('user_accounts:' + aliceAcct.accountId, { ...f.tables.get('user_accounts:' + aliceAcct.accountId), displayName: 'Alice' });
  f.tables.set('user_accounts:' + bobAcct.accountId, { ...f.tables.get('user_accounts:' + bobAcct.accountId), displayName: 'Bob' });
  const aliceCtx = { OPENID: 'alice', APPID };
  const bobCtx = { OPENID: 'bob', APPID };
  const strangerCtx = { OPENID: 'stranger', APPID };
  f.account('stranger');
  const bob = await resolveStoryIdentity(f.repo, bobCtx, { bootstrapAppId: APPID });
  const initBlock = blockId('public-rollout-block-1');
  const chapters = [{ id: 'chapter-one', title: '第一章', memoryIds: [], content: [{ blockId: initBlock, text: '开放共创的原文。' }] }];
  const draft = { title: 'Alice的书', chapters, ...core.flatten(chapters), sourceCount: 0, generatedAt: '2026-12-26T00:00:00Z', generationMode: 'local-demo' };
  f.tables.set('biography_drafts:family_alice_revision-a1', {
    familyId: 'family_alice', storyId: 'story-alice', draftType: 'story-revision',
    revision: { id: 'revision-a1', storyId: 'story-alice', memberId: '', kind: 'version', label: '初稿', savedAt: '2026-12-26T00:00:00Z', sourceFingerprint: '', draft },
  });
  f.tables.set('stories:family_alice_story-alice', {
    id: 'story-alice', familyId: 'family_alice', title: 'Alice的书', bookTitle: 'Alice的书',
    writingMode: 'objective', protagonistMemberIds: [], memoryIds: [], version: 1,
    currentRevisionId: 'revision-a1', createdAt: '2026-12-26T00:00:00Z', updatedAt: '2026-12-26T00:00:00Z',
  });
  const service = createStoryService(f.repo, {
    accessEnabled: true, rulesReady: true, invitationsEnabled: true,
    sharedEditEnabled: false, copyReceiveEnabled: true,
    bootstrapAppId: APPID, sharedReadFamilyIds: [], publicRollout: true,
    approveChapterText: async () => true,
  });

  // Unlisted user Alice can invite Bob and open owner management view
  const created = await service(aliceCtx, {
    action: 'inviteCreate', familyId: 'family_alice', storyId: 'story-alice',
    chapterIds: ['chapter-one'], permissions: { read: true, forward: false, edit: false, copy: true },
    inviteeName: 'Bob', relation: '朋友',
  });
  const aliceManage = await service(aliceCtx, { action: 'inviteManage', familyId: 'family_alice', storyId: 'story-alice', includePeople: true });
  assert.equal(aliceManage.isCopyView, undefined);
  assert.equal(aliceManage.bookPeople, true);

  await service(bobCtx, { action: 'inviteAccept', token: created.token });
  await receiveTextCopy(f.repo, bob, {
    sourceFamilyId: 'family_alice', sourceStoryId: 'story-alice', sourceRevisionId: 'revision-a1',
    chapterIds: ['chapter-one'], requestId: 'copy-req-public-1',
    target: { mode: 'new', storyId: 'story-bob-copy', title: 'Alice的书' },
  }, { approveText: async () => true });

  // Under publicRollout, Bob still receives isCopyView: true on the retained copy
  const bobCopyManage = await service(bobCtx, { action: 'inviteManage', familyId: 'family_bob', storyId: 'story-bob-copy', includePeople: true });
  assert.equal(bobCopyManage.isCopyView, true);
  assert.equal(bobCopyManage.sourceStoryId, 'story-alice');

  // Invalid/unauthorized callers are still rejected
  await assert.rejects(service(strangerCtx, { action: 'inviteManage', familyId: 'family_alice', storyId: 'story-alice', includePeople: true }), { code: 'STORY_FORBIDDEN' });
  await assert.rejects(service(strangerCtx, { action: 'sharedRead', familyId: 'family_alice', storyId: 'story-alice', chapterIds: ['chapter-one'] }), { code: 'STORY_FORBIDDEN' });
  await assert.rejects(service(strangerCtx, { action: 'sharedRead', familyId: 'bad-family', storyId: 'story-alice', chapterIds: ['chapter-one'] }), { code: 'STORY_ACCESS_DISABLED' });
});
