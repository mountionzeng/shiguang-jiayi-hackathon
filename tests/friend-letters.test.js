const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/story-access-fixture');
const { createStoryService } = require('../cloudfunctions/storyBooks/service');
const { flatten } = require('../cloudfunctions/storyBooks/core');

const source = { familyId: 'family_owner', storyId: 'story-summer' };
const publicId = 'chapter-lake';
const privateId = 'chapter-private';
const blockId = digit => 'block-' + digit.repeat(64);
const initialDraft = () => {
  const chapters = [
    { id: privateId, title: '家里的秘密', memoryIds: [], content: [{ blockId: blockId('a'), text: '仅家里可见' }] },
    { id: publicId, title: '湖边', memoryIds: [], content: [{ blockId: blockId('b'), text: '那年夏天，我们去看湖。' }] },
  ];
  return { title: '外婆家的夏天', chapters, ...flatten(chapters), sourceCount: 0, generatedAt: '', generationMode: 'local-demo' };
};

async function setup() {
  const { repo, tables, account } = fixture();
  for (const [id, name] of [['owner', '小禾'], ['friend', '小岚'], ['other', '路人']]) {
    tables.get('user_accounts:' + account(id).accountId).displayName = name;
  }
  const dispatch = createStoryService(repo, {
    accessEnabled: true, rulesReady: true, invitationsEnabled: true, sharedEditEnabled: true, copyReceiveEnabled: true,
    sharedReadFamilyIds: [source.familyId], bootstrapAppId: 'wx-original',
    approveChapterText: async text => !text.includes('审核拒绝'), approveSharedEdit: async () => true,
  });
  const call = (who, action, data = {}) => dispatch({ APPID: 'wx-original', OPENID: who }, { ...data, action });
  const draft = initialDraft();
  await call('owner', 'create', { storyId: source.storyId, title: draft.title, writingMode: 'objective', memoryIds: [], requestId: 'create-summer' });
  await call('owner', 'save', { storyId: source.storyId, expectedVersion: 1, expectedRevisionId: '', requestId: 'save-summer-original',
    revision: { id: 'revision-original', storyId: source.storyId, kind: 'draft', draft } });
  const invite = async (chapters = [publicId], accepted = true) => {
    const invitation = await call('owner', 'inviteCreate', { ...source, chapterIds: chapters, inviteeName: '小岚',
      permissions: { read: true, edit: true, copy: true } });
    if (accepted) {
      await call('friend', 'inviteAccept', { token: invitation.token });
      // 这些既有链路用例验的是双方都开启推送之后的行为；新邀请默认主人 auto、
      // 被邀请方 ask，旧记录兜底仍 ask，分别由本文件与 story-update-prefs 覆盖。
      const turnOn = who => call(who, 'inviteSetPrefs', { ...source, invitationId: invitation.invitationId, prefs: { push: 'auto' } });
      await turnOn('owner'); await turnOn('friend');
    }
    return invitation;
  };
  function article(chapterId, requestId, text) {
    const story = tables.get('stories:' + source.familyId + '_' + source.storyId);
    const chapter = tables.get('biography_drafts:' + source.familyId + '_' + story.currentRevisionId)
      .revision.draft.chapters.find(item => item.id === chapterId);
    const content = [{ blockId: chapter.content[0].blockId, text }];
    const layout = chapter.layout || {
      canvas: { width: 900, height: 1200 },
      settings: { fontId: 'default', style: 'plain', texture: 'none', textureSeed: 1, includeCover: false, bodyTextureAssetId: null },
      pages: [{ label: '1', modules: [{ id: 'm1', kind: 'text', bind: { blockId: content[0].blockId },
        rect: { x: 40, y: 40, width: 800, height: 120 }, fontSize: 42, contentWidth: 800, contentHeight: 120, alignment: 'start' }] }],
    };
    return { requestId, storyId: source.storyId, revisionId: story.currentRevisionId, expectedVersion: story.version,
      chapter: { id: chapter.id, title: chapter.title, content, layout, packageAssets: {} } };
  }
  return { call, invite, article, tables };
}

test('already shared original: saves coalesce across families, the letter opens the latest permitted chapter, and the copy stays independent', async () => {
  const { call, invite, article } = await setup();
  const invitation = await invite();
  const read = () => call('friend', 'sharedRead', { ...source, chapterIds: [publicId] });
  const original = await read();
  const copy = await call('friend', 'copyReceive', {
    sourceFamilyId: source.familyId, sourceStoryId: source.storyId, sourceRevisionId: original.revisionId, chapterIds: [publicId],
    requestId: 'copy-before-update', target: { mode: 'new', storyId: 'story-personal-copy', title: '小岚留下的夏天' },
  });
  assert.deepEqual(await call('friend', 'friendLetters'), { letters: [] });

  await call('owner', 'articleSave', article(privateId, 'request-private-save', '只修改了秘密章节'));
  assert.deepEqual(await call('friend', 'friendLetters'), { letters: [] });
  const first = article(publicId, 'request-first-save', '我们沿着湖边走了一圈。');
  const saved = await call('owner', 'articleSave', first);
  const second = article(publicId, 'request-second-save', '我们沿着湖边走了一圈，还看见一对野鸭。');
  await call('owner', 'articleSave', second);
  assert.deepEqual(await call('owner', 'articleSave', first), saved, 'retrying an older receipt must not deliver it again');
  await call('owner', 'articleSave', article(publicId, 'request-unchanged', second.chapter.content[0].text));
  await call('owner', 'articleSave', article(publicId, 'request-rejected', '审核拒绝'));
  assert.deepEqual(await call('friend', 'friendLetters'), { letters: [] });
  await assert.rejects(read(), { code: 'CONTENT_REJECTED' });
  await call('owner', 'articleSave', article(publicId, 'request-allowed-again', second.chapter.content[0].text));

  const { letters } = await call('friend', 'friendLetters', { principalId: 'owner', familyId: source.familyId });
  assert.equal(letters.length, 1);
  assert.deepEqual(letters[0], { id: 'family_owner:story-summer', ...source, chapterId: publicId, direction: 'source-to-copy', editorName: '小禾',
    storyTitle: '外婆家的夏天', chapterTitle: '湖边', summary: '修改 1 段文字' });
  assert.deepEqual(await call('owner', 'friendLetters'), { letters: [] });
  assert.deepEqual(await call('other', 'friendLetters', { ...source }), { letters: [] });
  assert.deepEqual((await read()).chapters.map(chapter => [chapter.id, chapter.content[0].text]), [[publicId, second.chapter.content[0].text]]);
  await assert.rejects(call('friend', 'sharedRead', { ...source, chapterIds: [privateId] }), { code: 'STORY_FORBIDDEN' });

  await call('owner', 'inviteRevoke', { ...source, invitationId: invitation.invitationId });
  assert.deepEqual(await call('friend', 'friendLetters'), { letters: [] });
  await assert.rejects(read(), { code: 'STORY_FORBIDDEN' });
  const { manuscriptRevisions } = await call('friend', 'state', { view: 'home' });
  assert.equal(manuscriptRevisions.find(revision => revision.storyId === copy.storyId).draft.chapters[0].content[0].text,
    original.chapters[0].content[0].text);
});

test('owner manuscript saves and collaborator saves use trusted diffs and current chapter scope', async () => {
  const { call, invite } = await setup();
  const invitation = await invite([publicId, privateId]);
  const draft = initialDraft();
  draft.chapters[0].content[0].text = '这是更新后的秘密';
  draft.chapters[1].title = '雨后的湖边';
  Object.assign(draft, flatten(draft.chapters));
  await call('owner', 'save', { storyId: source.storyId, expectedVersion: 2, expectedRevisionId: 'revision-original', requestId: 'save-summer-second',
    revision: { id: 'revision-second', kind: 'draft', storyId: source.storyId, draft, editorName: '伪造称呼', changeSummary: '伪造说明' } });
  const replaceScope = { ...source, invitationId: invitation.invitationId, chapterIds: [publicId], permissions: { read: true, edit: true, copy: true } };
  await call('owner', 'inviteSetAccess', replaceScope);
  const { letters } = await call('friend', 'friendLetters');
  assert.equal(letters.length, 1);
  assert.equal(letters[0].chapterId, publicId);
  assert.equal(letters[0].chapterTitle, '雨后的湖边');
  assert.equal(letters[0].editorName, '小禾');
  assert.match(letters[0].summary, /标题/);
  assert.doesNotMatch(JSON.stringify(letters), /秘密|伪造/);

  const shared = await call('friend', 'sharedRead', source);
  const edit = { ...source, chapterId: publicId, revisionId: shared.revisionId, expectedVersion: shared.story.version,
    requestId: 'collab-summer-second', title: shared.chapters[0].title, textBlocks: [{ index: 0, text: '小岚记得那天下了雨。' }] };
  await call('friend', 'sharedEdit', edit);
  const received = (await call('owner', 'friendLetters')).letters;
  assert.equal(received.length, 1);
  assert.equal(received[0].editorName, '小岚');
  assert.equal(received[0].summary, '修改 1 段文字');
  assert.deepEqual((await call('friend', 'friendLetters')).letters, letters, 'the editor keeps the earlier incoming letter without receiving their own edit');
});

test('新建邀请默认开启主人推送，加入后第一次保存就有好友来信', async () => {
  const { call, article } = await setup();
  const invitation = await call('owner', 'inviteCreate', { ...source, chapterIds: [publicId], inviteeName: '小岚',
    permissions: { read: true } });
  await call('friend', 'inviteAccept', { token: invitation.token });
  assert.deepEqual(await call('friend', 'friendLetters'), { letters: [] });
  await call('owner', 'articleSave', article(publicId, 'request-default-auto', '默认推送的第一段更新。'));
  assert.equal((await call('friend', 'friendLetters')).letters.length, 1);
});

test('既有旧关系不擅自开启自动推送；开启后才收到更新，重发不继承旧来信', async () => {
  const { call, invite, article, tables } = await setup();
  const invitation = await invite([publicId], false);
  await call('owner', 'articleSave', article(publicId, 'request-before-accept', '加入前更新'));
  // 模拟旧关系：文档里没有两份偏好字段，读取一律兜底为 ask，不自动开启推送。
  const old = tables.get('story_invitations:' + invitation.invitationId);
  delete old.ownerPrefs; delete old.recipientPrefs;
  await call('friend', 'inviteAccept', { token: invitation.token });
  assert.deepEqual(await call('friend', 'friendLetters'), { letters: [] });
  await call('owner', 'articleSave', article(publicId, 'request-after-accept', '加入后更新'));
  assert.deepEqual(await call('friend', 'friendLetters'), { letters: [] }, '旧关系默认 ask：不擅自开启自动推送');
  await call('owner', 'inviteSetPrefs', { ...source, invitationId: invitation.invitationId, prefs: { push: 'auto' } });
  await call('owner', 'articleSave', article(publicId, 'request-after-opt-in', '开启推送后更新'));
  assert.equal((await call('friend', 'friendLetters')).letters.length, 1);
  await call('owner', 'inviteRevoke', { ...source, invitationId: invitation.invitationId });
  const replacement = await call('owner', 'inviteCreate', { ...source, chapterIds: [publicId], inviteeName: '小岚（再次加入）',
    permissions: { read: true } });
  await call('friend', 'inviteAccept', { token: replacement.token });
  assert.deepEqual(await call('friend', 'friendLetters'), { letters: [] });
});

test('includeBooks 返回分享的书，主人修改章节后同步更新好友来信，撤权或退出后立即消失', async () => {
  const { call, invite, article } = await setup();
  const invitation = await invite([publicId]);
  const initial = await call('friend', 'friendLetters', { includeBooks: true });
  assert.equal(initial.sharedBooks.length, 1);
  assert.deepEqual(
    {
      id: initial.sharedBooks[0].id,
      familyId: initial.sharedBooks[0].familyId,
      storyId: initial.sharedBooks[0].storyId,
      title: initial.sharedBooks[0].title,
      ownerName: initial.sharedBooks[0].ownerName,
      chapterCount: initial.sharedBooks[0].chapterCount,
      canCopy: initial.sharedBooks[0].canCopy,
    },
    {
      id: 'family_owner:story-summer',
      familyId: source.familyId,
      storyId: source.storyId,
      title: '外婆家的夏天',
      ownerName: '小禾',
      chapterCount: 1,
      canCopy: true,
    },
  );
  assert.deepEqual(initial.letters, []);

  await call('owner', 'articleSave', article(publicId, 'request-shared-book-edit', '今天重新写下湖边的风。'));
  const afterEdit = await call('friend', 'friendLetters', { includeBooks: true });
  assert.equal(afterEdit.sharedBooks.length, 1);
  assert.equal(afterEdit.letters.length, 1);
  assert.equal(afterEdit.letters[0].storyId, source.storyId);
  assert.match(afterEdit.letters[0].summary, /修改 1 段文字/);

  await call('owner', 'inviteRevoke', { ...source, invitationId: invitation.invitationId });
  assert.deepEqual(await call('friend', 'friendLetters', { includeBooks: true }), { letters: [], sharedBooks: [] });

  const second = await call('owner', 'inviteCreate', { ...source, chapterIds: [publicId], inviteeName: '小岚（再次加入）',
    permissions: { read: true, edit: true, copy: true } });
  await call('friend', 'inviteAccept', { token: second.token });
  assert.equal((await call('friend', 'friendLetters', { includeBooks: true })).sharedBooks.length, 1);
  await call('friend', 'inviteLeave', { token: second.token });
  assert.deepEqual(await call('friend', 'friendLetters', { includeBooks: true }), { letters: [], sharedBooks: [] });
});
