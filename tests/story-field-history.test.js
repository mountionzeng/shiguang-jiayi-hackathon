const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/story-access-fixture');
const { createStoryService } = require('../cloudfunctions/storyBooks/service');

/*
 * 第一阶段第一轮：每一栏都有来历。只读复用 story_chapter_edits 的不可变保存回执，
 * 不新建历史系统。用一处正文的「新增 + 两次修改」当固定样例。
 */
async function setup() {
  const f = fixture();
  const owner = f.account('owner'); f.account('other');
  const service = createStoryService(f.repo, { accessEnabled: true, rulesReady: true, bootstrapAppId: 'wx-original' });
  const call = (action, input = {}, who = 'owner') => service({ APPID: 'wx-original', OPENID: who }, { action, ...input });
  await call('create', { storyId: 'story-one', title: '老房子', writingMode: 'objective', requestId: 'create-story-one' });
  const principalId = f.tables.get('story_principal_spaces:family_owner').principalId;
  f.tables.get('user_accounts:' + owner.accountId).displayName = '妈妈';
  const receipt = (id, at, changes, extra = {}) => {
    f.tables.set('story_chapter_edits:article-' + id, { familyId: 'family_owner', storyId: 'story-one',
      chapterId: 'chapter-one', revisionId: 'revision-' + id, sourceRevisionId: 'revision-base',
      createdAt: at, principalId, changes, ...extra });
  };
  const fields = () => call('history', { storyId: 'story-one', chapterId: 'chapter-one' });
  return { f, call, principalId, receipt, fields };
}

test('一处正文的新增和两次修改，按时间给出谁改的、改前改后', async () => {
  const { receipt, fields } = await setup();
  receipt('one', '2026-12-24T09:00:00.000Z', [{ kind: 'text', action: 'added', blockId: 'block-aaa', before: '', after: '搬家那年是 1985 年。' }]);
  receipt('two', '2026-12-24T10:00:00.000Z', [{ kind: 'text', action: 'changed', blockId: 'block-aaa', before: '搬家那年是 1985 年。', after: '搬家那年是 1986 年。' }]);
  receipt('three', '2026-12-24T11:00:00.000Z', [{ kind: 'text', action: 'changed', blockId: 'block-aaa', before: '搬家那年是 1986 年。', after: '搬家那年是 1986 年，妹妹刚上学。' }]);
  receipt('noop', '2026-12-24T11:30:00.000Z', []);
  const { fields: result } = await fields();
  assert.equal(result.length, 1);
  const field = result[0];
  assert.equal(field.key, 'block-aaa');
  assert.equal(field.label, '第 1 段');
  assert.equal(field.established, false, '没有真实的建立记录，不能把首次打开或迁移时间当建立时间');
  assert.equal(field.earliestAt, '2026-12-24T09:00:00.000Z');
  assert.equal(field.earliestBy, '妈妈');
  assert.deepEqual(field.changes.map(change => change.action), ['added', 'changed', 'changed']);
  assert.deepEqual(field.changes.map(change => change.at), ['2026-12-24T09:00:00.000Z', '2026-12-24T10:00:00.000Z', '2026-12-24T11:00:00.000Z']);
  assert.ok(field.changes.every(change => change.by === '妈妈'));
  assert.equal(field.changes[1].before, '搬家那年是 1985 年。');
  assert.equal(field.changes[1].after, '搬家那年是 1986 年。');
  assert.deepEqual(field.changes.map(change => change.revisionId), ['revision-one', 'revision-two', 'revision-three']);
});

test('同一个 blockId 就是同一栏；标题、图片各归各栏', async () => {
  const { receipt, fields } = await setup();
  receipt('one', '2026-12-24T09:00:00.000Z', [
    { kind: 'text', action: 'added', blockId: 'block-aaa', before: '', after: '井水里的西瓜很凉。' },
    { kind: 'image', action: 'added', blockId: 'block-img', before: '', after: 'photo-one' },
    { kind: 'title', action: 'changed', before: '井水西瓜', after: '井边的西瓜' },
  ]);
  receipt('two', '2026-12-24T10:00:00.000Z', [
    { kind: 'text', action: 'changed', blockId: 'block-aaa', before: '井水里的西瓜很凉。', after: '井水里的西瓜很凉，很甜。' },
  ]);
  const { fields: result } = await fields();
  assert.deepEqual(result.map(field => field.label), ['第 1 段', '图片 1', '章节标题']);
  assert.equal(result[0].changes.length, 2);
  assert.equal(result[1].kind, 'image');
  assert.equal(result[2].key, 'title');
  assert.equal(result[2].changes[0].after, '井边的西瓜');
});

test('只认这本书这一章：别的章、别的书、别的空间都不串', async () => {
  const { receipt, fields } = await setup();
  receipt('one', '2026-12-24T09:00:00.000Z', [{ kind: 'text', action: 'added', blockId: 'block-aaa', before: '', after: '搬家那年是 1985 年。' }]);
  receipt('other-chapter', '2026-12-24T09:10:00.000Z', [{ kind: 'text', action: 'added', blockId: 'block-bbb', before: '', after: '别的章' }], { chapterId: 'chapter-two' });
  receipt('other-story', '2026-12-24T09:20:00.000Z', [{ kind: 'text', action: 'added', blockId: 'block-ccc', before: '', after: '别的书' }], { storyId: 'story-two' });
  receipt('other-family', '2026-12-24T09:30:00.000Z', [{ kind: 'text', action: 'added', blockId: 'block-ddd', before: '', after: '别人的' }], { familyId: 'family_other' });
  const { fields: result } = await fields();
  assert.equal(result.length, 1);
  assert.equal(result[0].key, 'block-aaa');
  assert.equal(result[0].changes.length, 1);
});

test('过长文字截断，不返回整章或无关字段', async () => {
  const { receipt, fields } = await setup();
  const long = '字'.repeat(900);
  receipt('one', '2026-12-24T09:00:00.000Z', [{ kind: 'text', action: 'changed', blockId: 'block-aaa', before: '', after: long }]);
  const { fields: result } = await fields();
  assert.equal(Array.from(result[0].changes[0].after).length, 400);
  assert.ok(!('fingerprint' in result[0]));
  assert.ok(!('sourceIds' in result[0]));
});

test('非主人、非法章节、已删除的书一律拒绝；无 chapterId 仍是原来的历史版本', async () => {
  const { f, call, receipt, fields } = await setup();
  receipt('one', '2026-12-24T09:00:00.000Z', [{ kind: 'text', action: 'added', blockId: 'block-aaa', before: '', after: '搬家那年是 1985 年。' }]);
  await assert.rejects(call('history', { storyId: 'story-one', chapterId: 'chapter-one' }, 'other'), { code: 'STORY_FORBIDDEN' });
  await assert.rejects(call('history', { storyId: 'story-one', chapterId: 'x' }), { code: 'STORY_FORBIDDEN' });
  f.tables.get('stories:family_owner_story-one').deletedAt = 'today';
  await assert.rejects(fields(), { code: 'STORY_FORBIDDEN' });
  delete f.tables.get('stories:family_owner_story-one').deletedAt;
  const legacy = await call('history', { storyId: 'story-one' });
  assert.ok(Array.isArray(legacy.history));
  assert.equal(legacy.fields, undefined);
});

test('集合不存在时返回空来历，不让整个历史面板失败', async () => {
  const { f, receipt, fields } = await setup();
  receipt('one', '2026-12-24T09:00:00.000Z', [{ kind: 'text', action: 'added', blockId: 'block-aaa', before: '', after: '搬家那年是 1985 年。' }]);
  const all = f.repo.all;
  f.repo.all = async (...args) => {
    if (args[0] === 'story_chapter_edits') throw new Error('collection not exist');
    return all(...args);
  };
  assert.deepEqual((await fields()).fields, []);
});

// 真实保存链路（不是手工塞回执）：一次新增、两次修改，再从已有的 history 入口读回。
test('一次新增加两次修改的真实保存时间线，能从历史入口按同一栏读回', async () => {
  const { resolveStoryIdentity } = require('../cloudfunctions/storyBooks/identity');
  const { importChapterPackage } = require('../cloudfunctions/storyBooks/chapterPackage');
  const { saveArticle } = require('../cloudfunctions/storyBooks/article');
  const f = fixture(), owner = f.account('owner');
  const ctx = await resolveStoryIdentity(f.repo, { APPID: 'wx-original', OPENID: 'owner' }, { bootstrapAppId: 'wx-original' });
  f.tables.get('user_accounts:' + owner.accountId).displayName = '妈妈';
  const bid = c => 'block-' + c.repeat(64);
  const layout = ids => ({ canvas: { width: 900, height: 1200 }, settings: { fontId: 'default', style: 'plain', texture: 'none', textureSeed: 1, includeCover: false, bodyTextureAssetId: null },
    pages: [{ label: '1', modules: ids.map((id, i) => ({ id: 'm' + i, kind: 'text', bind: { blockId: id }, rect: { x: 40, y: 40 + i * 150, width: 800, height: 120 }, fontSize: 42, contentWidth: 800, contentHeight: 120, alignment: 'start' })) }] });
  const imported = await importChapterPackage(f.repo, ctx, { requestId: 'import-article-01', target: { mode: 'new', storyId: 'story-article', title: '纸船' },
    chapter: { id: 'chapter-test', title: '第一章', containsAiText: false, content: [{ blockId: bid('a'), text: '原文' }] }, layout: layout([bid('a')]),
    packageId: 'cp_article001', lineage: { rootPackageId: 'cp_article001', parentPackageId: null }, assets: [], assetPhotos: {}, coverAssetId: null, senderName: '小满' },
  { approveText: async () => true, approveImage: async () => true });
  const chapter = f.tables.get('biography_drafts:family_owner_' + imported.revisionId).revision.draft.chapters[0];
  const newBlock = bid('b'), times = ['2026-12-24T09:00:00.000Z', '2026-12-24T10:00:00.000Z', '2026-12-24T11:00:00.000Z'];
  const texts = ['搬家那年是 1985 年。', '搬家那年是 1986 年。', '搬家那年是 1986 年，妹妹刚上学。'];
  let revisionId = imported.revisionId, version = 1, lastInput;
  for (let step = 0; step < 3; step += 1) {
    const input = { requestId: 'request-article-' + step, storyId: 'story-article', revisionId, expectedVersion: version,
      chapter: { id: chapter.id, title: chapter.title, layout: layout([bid('a'), newBlock]), packageAssets: {},
        content: [{ blockId: bid('a'), text: '原文' }, { blockId: newBlock, parentBlockId: bid('a'), text: texts[step] }] } };
    lastInput = input;
    const result = await saveArticle(f.repo, ctx, input, { approveImage: async () => true, now: () => times[step] });
    revisionId = result.revisionId; version = result.version;
  }
  // 原样重发同一次请求：不产生第二条来历。
  const beforeReplay = [...f.tables.keys()].filter(key => key.startsWith('story_chapter_edits:')).length;
  const replay = await saveArticle(f.repo, ctx, lastInput, { approveImage: async () => true, now: () => times[2] });
  assert.equal(replay.revisionId, revisionId, '重试返回原来的确认结果');
  assert.equal([...f.tables.keys()].filter(key => key.startsWith('story_chapter_edits:')).length, beforeReplay, '重试不重复记账');
  const service = createStoryService(f.repo, { accessEnabled: true, rulesReady: true, bootstrapAppId: 'wx-original' });
  const { fields } = await service({ APPID: 'wx-original', OPENID: 'owner' }, { action: 'history', storyId: 'story-article', chapterId: chapter.id });
  const target = fields.find(field => field.key === newBlock);
  assert.ok(target, '新增的那一段能按 blockId 找到');
  assert.equal(target.established, false);
  assert.deepEqual(target.changes.map(change => change.action), ['added', 'changed', 'changed']);
  assert.deepEqual(target.changes.map(change => change.at), times);
  assert.ok(target.changes.every(change => change.by === '妈妈'));
  assert.equal(target.changes[1].before, texts[0]);
  assert.equal(target.changes[1].after, texts[1]);
  assert.equal(target.changes[2].after, texts[2]);
});
