const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/story-access-fixture');
const { createStoryService } = require('../cloudfunctions/storyBooks/service');
const { flatten } = require('../cloudfunctions/storyBooks/core');
const { updateDecision, prefs, sanitizePrefsPatch, relationshipPrefs } = require('../cloudfunctions/storyBooks/updatePrefs');

const source = { familyId: 'family_owner', storyId: 'story-summer' };
const publicId = 'chapter-lake';
const blockId = 'block-' + 'b'.repeat(64);
const bookLetters = tables => [...tables.entries()].filter(([key]) => key.startsWith('story_friend_letter_inboxes:'))
  .flatMap(([, value]) => value.letters || []).filter(letter => letter.familyId === source.familyId && letter.storyId === source.storyId);

async function setup() {
  const { repo, tables, account } = fixture();
  for (const [id, name] of [['owner', '小禾'], ['friend', '小岚']]) tables.get('user_accounts:' + account(id).accountId).displayName = name;
  const dispatch = createStoryService(repo, {
    accessEnabled: true, rulesReady: true, invitationsEnabled: true, sharedEditEnabled: true, copyReceiveEnabled: true,
    sharedReadFamilyIds: [source.familyId], bootstrapAppId: 'wx-original',
    approveChapterText: async () => true, approveSharedEdit: async () => true,
  });
  const call = (who, action, data = {}) => dispatch({ APPID: 'wx-original', OPENID: who }, { ...data, action });
  const chapters = [{ id: publicId, title: '湖边', memoryIds: [], content: [{ blockId, text: '那年夏天，我们去看湖。' }] }];
  const draft = { title: '外婆家的夏天', chapters, ...flatten(chapters), sourceCount: 0, generatedAt: '', generationMode: 'local-demo' };
  await call('owner', 'create', { storyId: source.storyId, title: draft.title, writingMode: 'objective', memoryIds: [], requestId: 'create-summer' });
  await call('owner', 'save', { storyId: source.storyId, expectedVersion: 1, expectedRevisionId: '', requestId: 'save-summer',
    revision: { id: 'revision-original', storyId: source.storyId, kind: 'draft', draft } });
  const invitation = await call('owner', 'inviteCreate', { ...source, chapterIds: [publicId], inviteeName: '小岚', permissions: { read: true, edit: true, copy: true } });
  await call('friend', 'inviteAccept', { token: invitation.token });
  const setPrefs = (who, prefs) => call(who, 'inviteSetPrefs', { ...source, invitationId: invitation.invitationId, prefs });
  const article = (requestId, text) => {
    const story = tables.get('stories:' + source.familyId + '_' + source.storyId);
    const chapter = tables.get('biography_drafts:' + source.familyId + '_' + story.currentRevisionId).revision.draft.chapters[0];
    return { requestId, storyId: source.storyId, revisionId: story.currentRevisionId, expectedVersion: story.version,
      chapter: { id: chapter.id, title: chapter.title, content: [{ blockId: chapter.content[0].blockId, text }],
        layout: { canvas: { width: 900, height: 1200 }, settings: { fontId: 'default', style: 'plain', texture: 'none', textureSeed: 1, includeCover: false, bodyTextureAssetId: null },
          pages: [{ label: '1', modules: [{ id: 'm1', kind: 'text', bind: { blockId: chapter.content[0].blockId }, rect: { x: 40, y: 40, width: 800, height: 120 }, fontSize: 42, contentWidth: 800, contentHeight: 120, alignment: 'start' }] }] }, packageAssets: {} } };
  };
  return { call, setPrefs, article, invitation, tables };
}

test('六种组合只在服务端一处判断', () => {
  const cases = [
    ['ask', true, false, 'sender-ask'], ['auto', true, true, 'auto'], ['off', true, false, 'sender-off'],
    ['ask', false, false, 'receiver-muted'], ['auto', false, false, 'receiver-muted'], ['off', false, false, 'receiver-muted'],
  ];
  for (const [push, receive, deliver, reason] of cases) assert.deepEqual(updateDecision(push, receive), { deliver, reason });
  assert.deepEqual(updateDecision('unknown', true), { deliver: false, reason: 'sender-ask' });
  assert.deepEqual(prefs(), { push: 'ask', receive: true });
  assert.deepEqual(relationshipPrefs({ recipientPrefs: { push: 'auto', receive: false } }),
    { ownerPrefs: { push: 'ask', receive: true }, recipientPrefs: { push: 'auto', receive: false } });
});

test('偏好补丁严格白名单，不带章节授权', () => {
  assert.deepEqual(sanitizePrefsPatch({ push: 'auto' }), { push: 'auto' });
  assert.deepEqual(sanitizePrefsPatch({ receive: false }), { receive: false });
  for (const bad of [null, {}, [], { chapterIds: ['chapter-lake'] }, { permissions: { read: true } }, { push: 'always' }, { receive: 'no' }])
    assert.equal(sanitizePrefsPatch(bad), null);
});

test('新建邀请默认主人推送 auto / 双方接收 true；旧关系读取仍补 ask', async () => {
  const { call, invitation, tables } = await setup();
  const key = 'story_invitations:' + invitation.invitationId;
  const doc = tables.get(key);
  assert.deepEqual(doc.ownerPrefs, { push: 'auto', receive: true });
  assert.deepEqual(doc.recipientPrefs, { push: 'ask', receive: true });
  const managed = await call('owner', 'inviteManage', source);
  assert.deepEqual(managed.invitations[0].myPrefs, { push: 'auto', receive: true });
  // 既有旧记录没有两份偏好字段时，不擅自开启自动推送。
  delete doc.ownerPrefs; delete doc.recipientPrefs;
  assert.deepEqual((await call('owner', 'inviteManage', source)).invitations[0].myPrefs, { push: 'ask', receive: true });
  assert.deepEqual((await call('friend', 'sharedRead', { ...source, chapterIds: [publicId] })).myPrefs,
    { push: 'ask', receive: true }, '阅读页只回本人那一侧，且按旧数据兜底');
});

test('每人只改自己的偏好，绝不互相覆盖，也不顺带提交章节授权', async () => {
  const { call, setPrefs, invitation, tables } = await setup();
  const grantKey = [...tables.keys()].find(key => key.startsWith('story_grants:'));
  const before = tables.get(grantKey);
  assert.deepEqual(await setPrefs('owner', { push: 'auto' }), { ok: true, prefs: { push: 'auto', receive: true } });
  assert.deepEqual(await setPrefs('friend', { receive: false }), { ok: true, prefs: { push: 'ask', receive: false } });
  const doc = tables.get('story_invitations:' + invitation.invitationId);
  assert.deepEqual(doc.ownerPrefs, { push: 'auto', receive: true }, 'friend 没有覆盖主人的偏好');
  assert.deepEqual(doc.recipientPrefs, { push: 'ask', receive: false }, 'owner 没有覆盖对方的偏好');
  assert.equal(doc.chapterIds.length, 1, '偏好动作没有改章节授权');
  assert.ok(before && before.status === 'active');
  await assert.rejects(setPrefs('owner', { chapterIds: ['chapter-lake'] }), { code: 'STORY_FORBIDDEN' });
  await assert.rejects(setPrefs('owner', { permissions: { read: true } }), { code: 'STORY_FORBIDDEN' });
  await assert.rejects(call('stranger', 'inviteSetPrefs', { ...source, invitationId: invitation.invitationId, prefs: { push: 'auto' } }));
});

test('接收方关掉接收后只停提醒，不收紧正文阅读授权', async () => {
  const { call, setPrefs, article } = await setup();
  await setPrefs('owner', { push: 'auto' });
  await call('owner', 'articleSave', article('request-visible-update', '湖边多了一段话。'));
  assert.equal((await call('friend', 'friendLetters')).letters.length, 1);
  await setPrefs('friend', { receive: false });
  assert.deepEqual(await call('friend', 'friendLetters'), { letters: [] });
  const read = await call('friend', 'sharedRead', { ...source, chapterIds: [publicId] });
  assert.equal(read.chapters[0].title, '湖边', '不接收只控制提醒，章节仍可读');
  await setPrefs('friend', { receive: true });
  assert.equal((await call('friend', 'friendLetters')).letters.length, 1, '重新接收后已有来信恢复显示');
});

test('主人移除关系：同事务撤权、清目录与来信，不删人物库与书稿副本', async () => {
  const { call, setPrefs, article, invitation, tables } = await setup();
  await setPrefs('owner', { push: 'auto' });
  await call('owner', 'articleSave', article('request-before-revoke', '移除前的一段话。'));
  assert.ok(bookLetters(tables).length > 0, '清理前本书已有更新来信');
  const memberKeys = [...tables.keys()].filter(key => key.startsWith('family_members:'));
  assert.ok(memberKeys.length, '邀请接受时建立了全局人物库记录');
  await call('owner', 'inviteRevoke', { ...source, invitationId: invitation.invitationId });
  assert.equal(tables.get('story_invitations:' + invitation.invitationId).status, 'revoked');
  assert.equal(tables.get('story_invite_indexes:' + source.familyId + '_' + source.storyId).ids.includes(invitation.invitationId), false);
  assert.equal(bookLetters(tables).length, 0, '本书因这段关系产生的来信已清掉');
  for (const key of memberKeys) assert.ok(tables.has(key), '全局人物库里其他书的资料不删');
  assert.ok(tables.has('stories:' + source.familyId + '_' + source.storyId), '双方书稿不删');
  await assert.rejects(call('friend', 'sharedRead', { ...source, chapterIds: [publicId] }), { code: 'STORY_FORBIDDEN' });
});

test('被邀请方主动退出走同一套清理，主人不能冒充退出', async () => {
  const { call, setPrefs, article, invitation, tables } = await setup();
  await setPrefs('owner', { push: 'auto' });
  await call('owner', 'articleSave', article('request-before-leave', '退出前的一段话。'));
  assert.ok(bookLetters(tables).length > 0, '退出前本书已有更新来信');
  await assert.rejects(call('owner', 'inviteLeave', { token: invitation.token }), { code: 'STORY_FORBIDDEN' });
  assert.deepEqual(await call('friend', 'inviteLeave', { token: invitation.token }), { ok: true });
  assert.equal(tables.get('story_invitations:' + invitation.invitationId).status, 'revoked');
  assert.equal(tables.get('story_invite_indexes:' + source.familyId + '_' + source.storyId).ids.includes(invitation.invitationId), false);
  assert.equal(bookLetters(tables).length, 0, '主动退出也清掉本书来信');
  await assert.rejects(call('friend', 'sharedRead', { ...source, chapterIds: [publicId] }), { code: 'STORY_FORBIDDEN' });
  await assert.rejects(call('friend', 'inviteLeave', { token: invitation.token }), { code: 'STORY_FORBIDDEN' });
});

test('阅读页只带 (familyId, storyId)：本人反查改偏好与退出，主人和别人不能冒充', async () => {
  const { call, article, invitation, tables } = await setup();
  const read = () => call('friend', 'sharedRead', { ...source, chapterIds: [publicId] });
  const first = await read();
  assert.deepEqual(first.myPrefs, { push: 'ask', receive: true }, '只回本人那一侧，不是主人的 auto');
  assert.equal(first.canLeave, true);
  assert.equal((await call('owner', 'sharedRead', { ...source, chapterIds: [publicId] })).canLeave, undefined, '主人没有可退出标识');
  assert.deepEqual(await call('friend', 'inviteSetPrefs', { ...source, prefs: { receive: false } }),
    { ok: true, prefs: { push: 'ask', receive: false } });
  const doc = tables.get('story_invitations:' + invitation.invitationId);
  assert.deepEqual(doc.recipientPrefs, { push: 'ask', receive: false });
  assert.deepEqual(doc.ownerPrefs, { push: 'auto', receive: true }, '没有覆盖主人那侧');
  assert.deepEqual((await read()).myPrefs, { push: 'ask', receive: false });
  await call('owner', 'articleSave', article('request-read-prefs', '湖边又多了一段话。'));
  assert.deepEqual(await call('friend', 'friendLetters'), { letters: [] }, '不接收只停提醒');
  assert.equal((await read()).chapters[0].id, publicId, '章节阅读授权不受影响');
  await assert.rejects(call('stranger', 'inviteSetPrefs', { ...source, prefs: { receive: true } }), { code: 'IDENTITY_UNLINKED' });
  await assert.rejects(call('owner', 'inviteSetPrefs', { ...source, prefs: { receive: false } }), { code: 'STORY_FORBIDDEN' });
  assert.deepEqual(await call('owner', 'inviteSetPrefs', { ...source, invitationId: invitation.invitationId, prefs: { push: 'off' } }),
    { ok: true, prefs: { push: 'off', receive: true } }, '原 invitationId 入口仍兼容');
  assert.deepEqual(await call('friend', 'inviteLeave', source), { ok: true });
  assert.equal(tables.get('story_invitations:' + invitation.invitationId).status, 'revoked');
  assert.equal(tables.get('story_invite_indexes:' + source.familyId + '_' + source.storyId).ids.includes(invitation.invitationId), false);
  await assert.rejects(read(), { code: 'STORY_FORBIDDEN' });
  await assert.rejects(call('friend', 'inviteLeave', source), { code: 'STORY_FORBIDDEN' }, '撤销后授权失效，不能重复退出');
});

test('主人的「接收对方更新」开关与移除关系联动朋友的回信', async () => {
  for (const disconnect of ['inviteRevoke', 'inviteLeave']) {
    const { call, setPrefs, invitation, tables } = await setup();
    const ownerStory = tables.get('stories:' + source.familyId + '_' + source.storyId);
    const copied = await call('friend', 'copyReceive', {
      sourceFamilyId: source.familyId, sourceStoryId: source.storyId,
      sourceRevisionId: ownerStory.currentRevisionId, chapterIds: [publicId],
      requestId: 'receive-for-return-01', target: { mode: 'new', storyId: 'story-friend-copy', title: '我的湖边' },
    });
    const copyStory = tables.get('stories:family_friend_' + copied.storyId);
    const copyChapterId = tables.get('biography_drafts:family_friend_' + copyStory.currentRevisionId).revision.draft.chapters[0].id;
    await call('friend', 'copyAppendOwn', {
      storyId: copyStory.id, revisionId: copyStory.currentRevisionId, expectedVersion: copyStory.version,
      chapterId: copyChapterId, text: '我记得那年湖边有很多萤火虫。', requestId: 'append-for-return-01',
    });
    const afterAppend = tables.get('stories:family_friend_' + copied.storyId);
    const sent = await call('friend', 'copyReturnOwn', {
      storyId: afterAppend.id, revisionId: afterAppend.currentRevisionId, expectedVersion: afterAppend.version,
      chapterId: copyChapterId, requestId: 'send-return-01',
    });
    assert.equal(sent.status, 'pending');
    // 1. 默认 ownerPrefs.receive === true 时可见。
    assert.equal((await call('owner', 'copyReturns')).returns.length, 1);
    // 2. A 关掉「接收对方更新」后待处理回信不再打扰 A，底层记录仍保留。
    await setPrefs('owner', { receive: false });
    assert.deepEqual(await call('owner', 'copyReturns'), { returns: [] });
    assert.equal(tables.get('story_returns:' + sent.returnId).status, 'pending', '底层回信记录未被删除');
    // 3. A 重新打开后恢复可见。
    await setPrefs('owner', { receive: true });
    assert.equal((await call('owner', 'copyReturns')).returns.length, 1);
    // 4. 移除亲友或对方主动退出后，待处理回信不再返回，双方书稿和副本均保留。
    if (disconnect === 'inviteRevoke') await call('owner', 'inviteRevoke', { ...source, invitationId: invitation.invitationId });
    else await call('friend', 'inviteLeave', { token: invitation.token });
    assert.deepEqual(await call('owner', 'copyReturns'), { returns: [] });
    assert.equal(tables.get('story_returns:' + sent.returnId).status, 'pending');
    assert.ok(tables.has('stories:' + source.familyId + '_' + source.storyId));
    assert.ok(tables.has('stories:family_friend_' + copied.storyId));
  }
});

test('阅读态与复制态均跳过缺失的历史图片而不拦住整本书，但现存未过审图片在复制态仍严格拒绝', async () => {
  const { readAuthorizedStory } = require('../cloudfunctions/storyBooks/access');
  const { resolveStoryIdentity } = require('../cloudfunctions/storyBooks/identity');
  const { repo, tables, account } = fixture();
  account('owner'); account('friend');
  const service = createStoryService(repo, {
    accessEnabled: true, rulesReady: true, invitationsEnabled: true, copyReceiveEnabled: true,
    sharedReadFamilyIds: [source.familyId], bootstrapAppId: 'wx-original',
    approveChapterText: async () => true,
  });
  const call = (who, action, data = {}) => service({ APPID: 'wx-original', OPENID: who }, { ...data, action });
  const chapters = [{ id: publicId, title: '湖边', memoryIds: [], content: [{ blockId, text: '湖边文字正常可读。' }, { photoId: 'photo-missing-legacy' }] }];
  const draft = { title: '老书', chapters, ...flatten(chapters), sourceCount: 0, generatedAt: '', generationMode: 'local-demo' };
  await call('owner', 'create', { storyId: source.storyId, title: draft.title, writingMode: 'objective', memoryIds: [], requestId: 'create-missing-img' });
  await call('owner', 'save', { storyId: source.storyId, expectedVersion: 1, expectedRevisionId: '', requestId: 'save-missing-img',
    revision: { id: 'revision-missing-img', storyId: source.storyId, kind: 'draft', draft } });
  const inv = await call('owner', 'inviteCreate', { ...source, chapterIds: [publicId], permissions: { read: true, copy: true } });
  await call('friend', 'inviteAccept', { token: inv.token });
  const friendCtx = await resolveStoryIdentity(repo, { APPID: 'wx-original', OPENID: 'friend' }, { bootstrapAppId: 'wx-original' });
  const signed = [];
  const read = await readAuthorizedStory(repo, friendCtx, { ...source, chapterIds: [publicId] }, {
    approveText: async () => true,
    signMedia: async fileID => { signed.push(fileID); return 'https://example.com/ok.jpg'; },
  });
  assert.equal(read.chapters[0].content[0].text, '湖边文字正常可读。');
  assert.deepEqual(signed, [], '缺失图片不会被签名或返回 URL');
  assert.deepEqual(read.media, {});
  const copied = await call('friend', 'copyReceive', {
    sourceFamilyId: source.familyId, sourceStoryId: source.storyId,
    sourceRevisionId: 'revision-missing-img', chapterIds: [publicId],
    requestId: 'copy-missing-img-01', target: { mode: 'new', storyId: 'story-copy-ok', title: '副本' },
  });
  assert.equal(copied.storyId, 'story-copy-ok');
  assert.ok(copied.firstChapterId);

  // 现存但未通过审核的照片，复制态依然 fail-closed。
  tables.set('photos:' + source.familyId + '__photo-unreviewed', {
    familyId: source.familyId, photoId: 'photo-unreviewed', _openid: 'owner',
    displayFileID: `cloud://env/user-photos/${source.familyId}/photo-unreviewed/display.jpg`,
    moderation: { ok: false, suggest: 'review' },
  });
  const rev = tables.get('biography_drafts:' + source.familyId + '_revision-missing-img');
  rev.revision.id = 'revision-unreviewed-img';
  rev.revision.draft.chapters[0].content.push({ photoId: 'photo-unreviewed' });
  Object.assign(rev.revision.draft, flatten(rev.revision.draft.chapters));
  tables.set('biography_drafts:' + source.familyId + '_revision-unreviewed-img', rev);
  tables.get('stories:' + source.familyId + '_' + source.storyId).currentRevisionId = 'revision-unreviewed-img';
  await assert.rejects(call('friend', 'copyReceive', {
    sourceFamilyId: source.familyId, sourceStoryId: source.storyId,
    sourceRevisionId: 'revision-unreviewed-img', chapterIds: [publicId],
    requestId: 'copy-unreviewed-img-01', target: { mode: 'new', storyId: 'story-copy-fail', title: '未过审副本' },
  }), { code: 'STORY_FORBIDDEN' });
});
