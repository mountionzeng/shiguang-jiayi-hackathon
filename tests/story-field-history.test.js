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
  assert.equal(field.established, true, '服务端写入的新增回执就是真实的建立记录');
  assert.equal(field.establishedAt, '2026-12-24T09:00:00.000Z');
  assert.equal(field.establishedBy, '妈妈', '创建人来自回执里的修改人');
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

test('长段落只回传差异附近的短片段，后半部分的修改照样看得见', async () => {
  const { receipt, fields } = await setup();
  const long = '字'.repeat(900);
  const edited = Array.from(long); edited[800] = '桥';
  receipt('one', '2026-12-24T09:00:00.000Z', [{ kind: 'text', action: 'changed', blockId: 'block-aaa', before: long, after: edited.join('') }]);
  const { fields: result } = await fields();
  const change = result[0].changes[0];
  assert.equal(change.offset, 800, '标出改动发生在第几字附近');
  assert.ok(change.after.includes('桥'), '第 800 字的改动不会被固定掐头 400 字漏掉');
  assert.ok(Array.from(change.after).length <= 241, '只回传短片段，不拉整章正文');
  assert.ok(change.before.startsWith('…') && !change.before.includes('桥'));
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
  assert.equal(target.established, true);
  assert.equal(target.establishedAt, times[0], '建立时间取第一次新增，之后两次修改不刷新');
  assert.equal(target.establishedBy, '妈妈');
  assert.deepEqual(target.changes.map(change => change.action), ['added', 'changed', 'changed']);
  assert.deepEqual(target.changes.map(change => change.at), times);
  assert.ok(target.changes.every(change => change.by === '妈妈'));
  assert.equal(target.changes[1].before, texts[0]);
  assert.equal(target.changes[1].after, texts[1]);
  assert.equal(target.changes[2].after, texts[2]);
});

/*
 * 第二小步：改一处不能刷新其他栏的时间，以及移动、拆分、合并、删除、恢复后
 * 仍能按 blockId 追溯。全部走真实的 saveArticle 保存链路与 history 读取入口，
 * 文字均为虚构内容，只在内存 fixture 里。
 */
async function articleSession() {
  const { resolveStoryIdentity } = require('../cloudfunctions/storyBooks/identity');
  const { importChapterPackage } = require('../cloudfunctions/storyBooks/chapterPackage');
  const { saveArticle } = require('../cloudfunctions/storyBooks/article');
  const f = fixture(), owner = f.account('owner');
  const ctx = await resolveStoryIdentity(f.repo, { APPID: 'wx-original', OPENID: 'owner' }, { bootstrapAppId: 'wx-original' });
  f.tables.get('user_accounts:' + owner.accountId).displayName = '妈妈';
  const bid = c => 'block-' + c.repeat(64);
  const layout = ids => ({ canvas: { width: 900, height: 1200 }, settings: { fontId: 'default', style: 'plain', texture: 'none', textureSeed: 1, includeCover: false, bodyTextureAssetId: null },
    pages: [{ label: '1', modules: ids.map((id, i) => ({ id: 'm' + i, kind: 'text', bind: { blockId: id }, rect: { x: 40, y: 40 + i * 150, width: 800, height: 120 }, fontSize: 42, contentWidth: 800, contentHeight: 120, alignment: 'start' })) }] });
  const imported = await importChapterPackage(f.repo, ctx, { requestId: 'import-ops-01', target: { mode: 'new', storyId: 'story-ops', title: '纸船' },
    chapter: { id: 'chapter-ops', title: '第一章', containsAiText: false, content: [{ blockId: bid('a'), text: '原文' }] }, layout: layout([bid('a')]),
    packageId: 'cp_ops0000001', lineage: { rootPackageId: 'cp_ops0000001', parentPackageId: null }, assets: [], assetPhotos: {}, coverAssetId: null, senderName: '小满' },
  { approveText: async () => true, approveImage: async () => true });
  const chapter = f.tables.get('biography_drafts:family_owner_' + imported.revisionId).revision.draft.chapters[0];
  const times = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2026, 11, 24, 9 + i)).toISOString());
  let revisionId = imported.revisionId, version = 1, step = 0, lastInput;
  const save = async content => {
    const input = { requestId: 'request-ops-000' + step, storyId: 'story-ops', revisionId, expectedVersion: version,
      chapter: { id: chapter.id, title: chapter.title, layout: layout(content.map(block => block.blockId)), packageAssets: {}, content } };
    lastInput = input; step += 1;
    const result = await saveArticle(f.repo, ctx, input, { approveImage: async () => true, now: () => times[step - 1] });
    revisionId = result.revisionId; version = result.version;
    return result;
  };
  const fields = async () => {
    const service = createStoryService(f.repo, { accessEnabled: true, rulesReady: true, bootstrapAppId: 'wx-original' });
    return (await service({ APPID: 'wx-original', OPENID: 'owner' }, { action: 'history', storyId: 'story-ops', chapterId: chapter.id })).fields;
  };
  const receiptCount = () => [...f.tables.keys()].filter(key => key.startsWith('story_chapter_edits:')).length;
  return { f, ctx, bid, save, fields, times, receiptCount, get lastInput() { return lastInput; }, get revisionId() { return revisionId; }, get version() { return version; } };
}

test('建立时间固定：改一处不刷新其他栏，无变化保存和重试都不重复记账', async () => {
  const s = await articleSession();
  const { bid, save, fields, times, receiptCount } = s;
  const { saveArticle } = require('../cloudfunctions/storyBooks/article');
  const a = bid('a'), b = bid('b'), c = bid('c');
  await save([{ blockId: a, text: '原文' }, { blockId: b, parentBlockId: a, text: '甲' }]);
  await save([{ blockId: a, text: '原文' }, { blockId: b, text: '甲' }, { blockId: c, parentBlockId: b, text: '乙' }]);
  const before = await fields(), beforeCount = receiptCount();
  assert.equal(before.find(field => field.key === b).establishedAt, times[0]);
  assert.equal(before.find(field => field.key === c).establishedAt, times[1]);
  // 无变化保存：内容与排版完全一样，不产生任何逐栏改动。
  await save([{ blockId: a, text: '原文' }, { blockId: b, text: '甲' }, { blockId: c, text: '乙' }]);
  assert.equal(receiptCount(), beforeCount + 1, '无变化保存仍记一次保存，但不含逐栏改动');
  assert.equal((await fields()).find(field => field.key === c).changes.length, 1);
  // 只改第三栏，第二栏的时间与改动条数必须不动。
  await save([{ blockId: a, text: '原文' }, { blockId: b, text: '甲' }, { blockId: c, text: '乙改成丙' }]);
  // 原样重试同一次请求：不产生第二条回执、也不重复逐栏记账。
  const beforeReplay = receiptCount();
  const replay = await saveArticle(s.f.repo, s.ctx, s.lastInput, { approveImage: async () => true, now: () => times[5] });
  assert.equal(receiptCount(), beforeReplay, '重试不重复记账');
  assert.equal(replay.revisionId, s.revisionId, '重试返回原来的确认结果');
  const after = await fields(), fieldB = after.find(field => field.key === b), fieldC = after.find(field => field.key === c);
  assert.equal(fieldB.establishedAt, times[0], '别栏的修改不刷新这一栏的建立时间');
  assert.equal(fieldB.changes.length, 1);
  assert.deepEqual(fieldB.changes.map(change => change.at), [times[0]]);
  assert.equal(fieldC.establishedAt, times[1]);
  assert.deepEqual(fieldC.changes.map(change => change.action), ['added', 'changed']);
  assert.deepEqual(fieldC.changes.map(change => change.at), [times[1], times[3]]);
});

test('移动、拆分、合并、删除后仍按同一 blockId 追溯，新栏有真实建立记录', async () => {
  const { bid, save, fields, times } = await articleSession();
  const a = bid('a'), b = bid('b'), c = bid('c'), d = bid('d');
  await save([{ blockId: a, text: '原文' }, { blockId: b, parentBlockId: a, text: '甲乙丙丁' }]);
  // 移动：只换顺序与排版，blockId 不变，不产生新的逐栏改动。
  await save([{ blockId: b, text: '甲乙丙丁' }, { blockId: a, text: '原文' }]);
  let result = await fields();
  assert.equal(result.find(field => field.key === b).changes.length, 1, '移动不改归属，也不刷新时间');
  assert.equal(result.find(field => field.key === b).establishedAt, times[0]);
  // 拆分：原栏改短，新栏带 parentBlockId 被记为新增。
  await save([{ blockId: b, text: '甲乙' }, { blockId: c, parentBlockId: b, text: '丙丁' }, { blockId: a, text: '原文' }]);
  result = await fields();
  assert.deepEqual(result.find(field => field.key === b).changes.map(change => change.action), ['added', 'changed']);
  assert.equal(result.find(field => field.key === c).established, true);
  assert.equal(result.find(field => field.key === c).establishedAt, times[2]);
  assert.equal(result.find(field => field.key === c).establishedBy, '妈妈');
  // 合并：两个来源栏被删除，合并出的新栏是新增，来源栏的来历不丢。
  await save([{ blockId: d, mergeSourceBlockIds: [b, c], text: '甲乙丙丁' }, { blockId: a, text: '原文' }]);
  result = await fields();
  for (const key of [b, c]) assert.equal(result.find(field => field.key === key).changes.at(-1).action, 'removed');
  const merged = result.find(field => field.key === d);
  assert.deepEqual(merged.changes.map(change => change.action), ['added']);
  assert.equal(merged.establishedAt, times[3]);
  // 删除：保留这一栏的 removed 记录，建立时间不变。
  await save([{ blockId: a, text: '原文' }]);
  result = await fields();
  assert.equal(result.find(field => field.key === d).changes.at(-1).action, 'removed');
  assert.equal(result.find(field => field.key === d).establishedAt, times[3], '删除不抹掉建立时间');
});

test('旧稿首条就是修改：如实标注建立时间未记录，并给出最早可查记录', async () => {
  const { receipt, fields } = await setup();
  receipt('one', '2026-12-24T09:00:00.000Z', [{ kind: 'text', action: 'changed', blockId: 'block-aaa', before: '更早的内容', after: '搬家那年是 1985 年。' }]);
  receipt('two', '2026-12-24T10:00:00.000Z', [{ kind: 'text', action: 'changed', blockId: 'block-aaa', before: '搬家那年是 1985 年。', after: '搬家那年是 1986 年。' }]);
  const [field] = (await fields()).fields;
  assert.equal(field.established, false);
  assert.equal(field.establishedAt, '');
  assert.equal(field.earliestAt, '2026-12-24T09:00:00.000Z');
  assert.equal(field.earliestBy, '妈妈');
});

test('恢复内容后继续编辑：历史不丢、新栏建立时间取恢复后的保存时间', async () => {
  const { bid, save, fields, times } = await articleSession();
  const a = bid('a'), b = bid('b'), restored = bid('f');
  await save([{ blockId: a, text: '原文' }, { blockId: b, parentBlockId: a, text: '要留下的一句话' }]);
  await save([{ blockId: a, text: '原文' }]);
  // 恢复这段文字后继续保存：旧栏的 added/removed 记录仍在，恢复出的新栏有独立建立时间。
  await save([{ blockId: a, text: '原文' }, { blockId: restored, parentBlockId: a, text: '要留下的一句话' }]);
  const result = await fields();
  assert.deepEqual(result.find(field => field.key === b).changes.map(change => change.action), ['added', 'removed']);
  assert.equal(result.find(field => field.key === b).establishedAt, times[0], '旧栏的建立时间不被恢复动作改写');
  assert.equal(result.find(field => field.key === restored).established, true);
  assert.equal(result.find(field => field.key === restored).establishedAt, times[2]);
  assert.equal(result.find(field => field.key === restored).changes[0].action, 'added');
});

/*
 * 第三步：频繁编辑后仍能看见最新修改，且更早的历史可按游标一窗窗追溯；
 * 建立时间由全部回执判定，不因展示窗口或段落移动而漂移。
 */
test('超过 40 条回执：默认给最近一窗，按游标能追到最早一窗，建立时间不丢', async () => {
  const { call, receipt } = await setup();
  const at = i => new Date(Date.UTC(2026, 11, 24, 9, i)).toISOString();
  for (let i = 0; i < 45; i += 1) {
    receipt('bulk-' + String(i).padStart(2, '0'), at(i), [{ kind: 'text', action: i === 0 ? 'added' : 'changed',
      blockId: 'block-aaa', before: i === 0 ? '' : '第 ' + (i - 1) + ' 次', after: '第 ' + i + ' 次' }]);
  }
  const read = before => call('history', { storyId: 'story-one', chapterId: 'chapter-one', ...(before ? { before } : {}) });
  const first = await read();
  assert.equal(first.fields.length, 1);
  assert.equal(first.fields[0].changes.length, 40, '频繁编辑后默认只给最近 40 条，不做无限量读取');
  assert.equal(first.fields[0].changes[0].at, at(5));
  assert.equal(first.fields[0].latest.at, at(44), '突出最近修改');
  assert.equal(first.fields[0].establishedAt, at(0), '建立时间从全部回执判定，不被窗口截掉');
  assert.equal(first.hasMore, true);
  assert.ok(first.nextBefore.startsWith(at(5) + '|'), '游标以窗口最早时间开头，并带修订/块/序号以区分同时间记录');
  const older = await read(first.nextBefore);
  const legacy = await read(at(5));
  assert.equal(legacy.fields[0].changes.length, 6, '旧的纯时间游标仍可翻页');
  // 游标带上边界同时间的那一条，客户端按 revisionId+action 去重后不会重复显示。
  assert.equal(older.fields[0].changes.length, 6);
  assert.deepEqual(older.fields[0].changes.map(change => change.at), [at(0), at(1), at(2), at(3), at(4), at(5)]);
  assert.equal(older.fields[0].establishedAt, at(0));
  assert.equal(older.hasMore, false);
  await assert.rejects(read('not-a-date'), { code: 'STORY_FORBIDDEN' });
});

test('段落移动后「第 N 段」跟着当前正文变，不按历史首次出现顺序编号', async () => {
  const { bid, save, fields } = await articleSession();
  const a = bid('a'), b = bid('b'), c = bid('c');
  await save([{ blockId: a, text: '原文' }, { blockId: b, parentBlockId: a, text: '乙' }, { blockId: c, parentBlockId: a, text: '丙' }]);
  let result = await fields();
  assert.equal(result.find(field => field.key === c).label, '第 3 段');
  // 只换顺序、不改文字：blockId 与建立时间不动，编号跟着正文更新。
  await save([{ blockId: c, text: '丙' }, { blockId: a, text: '原文' }, { blockId: b, text: '乙' }]);
  result = await fields();
  assert.equal(result.find(field => field.key === c).label, '第 1 段');
  assert.equal(result.find(field => field.key === b).label, '第 3 段');
  assert.equal(result.find(field => field.key === c).changes.length, 1, '移动不产生新改动');
});

/*
 * 第四轮：编辑块独立版本号与署名。仍只读回执，不改数据结构、不加写入链路。
 */
test('每个 blockId 独立计版：建立算第 1 版，改别块、排版、无变化保存都不涨本块', async () => {
  const { bid, save, fields } = await articleSession();
  const a = bid('a'), b = bid('b'), c = bid('c');
  await save([{ blockId: a, text: '原文' }, { blockId: b, parentBlockId: a, text: '甲' }]);
  await save([{ blockId: a, text: '原文' }, { blockId: b, text: '乙' }]);
  // 只换顺序与排版，不给文字：blockId 不变，layout 改动不带 blockId。
  await save([{ blockId: b, text: '乙' }, { blockId: a, text: '原文' }]);
  // 无变化保存。
  await save([{ blockId: b, text: '乙' }, { blockId: a, text: '原文' }]);
  // 新栏加入、只改新栏。
  await save([{ blockId: b, text: '乙' }, { blockId: a, text: '原文' }, { blockId: c, parentBlockId: a, text: '丙' }]);
  await save([{ blockId: b, text: '乙' }, { blockId: a, text: '原文' }, { blockId: c, text: '丁' }]);
  const result = await fields();
  const fb = result.find(field => field.key === b), fc = result.find(field => field.key === c);
  assert.deepEqual(fb.changes.map(change => change.action), ['added', 'changed'], '排版、无变化保存与别栏改动都不记账');
  assert.equal(fb.version, 2, '只有自己的一次真实修改涨版');
  assert.deepEqual(fb.changes.map(change => change.version), [1, 2]);
  assert.equal(fc.version, 2);
  assert.deepEqual(fc.changes.map(change => change.version), [1, 2]);
});

test('署名：自己不占显示位、他人保留称呼；采纳式保存仍完整留修改人', async () => {
  const { f, receipt, fields } = await setup();
  const other = f.account('other');
  f.tables.get('user_accounts:' + other.accountId).displayName = '爸爸';
  const dad = 'principal_' + 'b'.repeat(32);
  f.tables.set('story_principals:' + dad, { accountId: other.accountId });
  receipt('one', '2026-12-24T09:00:00.000Z', [{ kind: 'text', action: 'added', blockId: 'block-aaa', before: '', after: '甲' }]);
  receipt('two', '2026-12-24T10:00:00.000Z', [{ kind: 'text', action: 'changed', blockId: 'block-aaa', before: '甲', after: '乙' }], { principalId: dad });
  receipt('three', '2026-12-24T11:00:00.000Z', [{ kind: 'text', action: 'changed', blockId: 'block-aaa', before: '乙', after: '丙' }]);
  const [field] = (await fields()).fields;
  assert.equal(field.version, 3);
  assert.deepEqual(field.changes.map(change => change.version), [1, 2, 3]);
  assert.deepEqual(field.changes.map(change => change.bySelf), [true, false, true], '界面据此省略自己的姓名');
  assert.deepEqual(field.changes.map(change => change.by), ['妈妈', '爸爸', '妈妈'], '底层显示称呼不丢');
  assert.ok(field.changes.every(change => change.principalId), '底层完整保留修改人');
  assert.equal(field.latest.bySelf, true, '自己再次修改后最新记录省略姓名，历史仍留爸爸');
  assert.ok(!('contribution' in field), '展示层不再单列他人贡献，底层回执与修改人仍在');
});

test('旧稿首条就是修改、恢复与删除：不虚构建立时间和版本号', async () => {
  const { receipt, fields } = await setup();
  receipt('one', '2026-12-24T09:00:00.000Z', [{ kind: 'text', action: 'changed', blockId: 'block-aaa', before: '更早的内容', after: '甲' }]);
  receipt('two', '2026-12-24T10:00:00.000Z', [{ kind: 'text', action: 'changed', blockId: 'block-aaa', before: '甲', after: '乙' }]);
  const [field] = (await fields()).fields;
  assert.equal(field.established, false);
  assert.equal(field.versionKnown, false, '追溯到第一版之前，不冒称第 N 版');
  assert.deepEqual(field.changes.map(change => change.version), [0, 0], '界面据此不显示版号，只如实展示已有记录');
  assert.equal(field.latest.at, '2026-12-24T10:00:00.000Z');
  assert.equal(field.earliestBy, '妈妈');
});

/*
 * 第五轮：精简为一行小字后的完善。块信息只读元数据、正文全文按窗口与入口读；
 * 连续输入/自动保存不涨版；同一段多处差异都看得见。
 */
test('块信息只读元数据不拉全文，40 条窗口之外的块也有准确版本号', async () => {
  const { f, call, receipt } = await setup();
  const reads = [], all = f.repo.all;
  f.repo.command = { in: value => ({ in: value }) };
  f.repo.all = async (...args) => { reads.push(args); return all(...args); };
  const at = i => new Date(Date.UTC(2026, 11, 24, 9, i)).toISOString();
  // 老块只出现在最早两条回执里，远在最近 40 条窗口之外。
  receipt('old-a', at(0), [{ kind: 'text', action: 'added', blockId: 'block-old', before: '', after: '老院子' }]);
  receipt('old-b', at(1), [{ kind: 'text', action: 'changed', blockId: 'block-old', before: '老院子', after: '老院子还在' }]);
  for (let i = 2; i < 44; i += 1) receipt('bulk-' + i, at(i), [{ kind: 'text', action: 'changed',
    blockId: 'block-aaa', before: '第 ' + (i - 1) + ' 次', after: '第 ' + i + ' 次' }]);
  const blocks = await call('history', { storyId: 'story-one', chapterId: 'chapter-one', blocksOnly: 1 });
  const editReads = reads.filter(args => args[0] === 'story_chapter_edits');
  assert.equal(editReads.length, 1, '块信息只读一次回执元数据');
  assert.equal(editReads[0][2]['changes.before'], undefined, '不拉正文全文');
  assert.equal(editReads[0][2]['changes.blockId'], true, '只投影计版需要的字段');
  assert.deepEqual(blocks.fields.map(item => item.key), ['block-old', 'block-aaa']);
  assert.equal(blocks.fields.find(item => item.key === 'block-old').version, 2, '窗口之外的块版本仍准确');
  assert.equal(blocks.fields.find(item => item.key === 'block-old').latest.version, 2);
  assert.ok(blocks.fields.every(item => item.changes.length === 0), '摘要不带详情');
  // 看详情时才读全文，且数据库查询被限制在窗口内。
  const detail = await call('history', { storyId: 'story-one', chapterId: 'chapter-one' });
  const detailReads = reads.filter(args => args[0] === 'story_chapter_edits');
  assert.equal(detailReads.length, 3, '详情另读一次带正文的窗口');
  assert.equal(detailReads[2][2]['changes.before'], true);
  assert.ok(detailReads[2][3].revisionId.in.length <= 40, '按窗口回执限制数据库读取，不重读更早窗口的全文');
  assert.deepEqual(detail.fields.map(item => item.key), ['block-aaa'], '面板只显示窗口内有改动的栏');
});

test('点版本号按入口过滤：面板只回当前编辑块的历史', async () => {
  const { call, receipt } = await setup();
  receipt('a', '2026-12-24T09:00:00.000Z', [{ kind: 'text', action: 'added', blockId: 'block-aaa', before: '', after: '甲' }]);
  receipt('b', '2026-12-24T10:00:00.000Z', [{ kind: 'text', action: 'added', blockId: 'block-bbb', before: '', after: '乙' }]);
  const one = await call('history', { storyId: 'story-one', chapterId: 'chapter-one', blockId: 'block-aaa' });
  assert.deepEqual(one.fields.map(item => item.key), ['block-aaa']);
  assert.equal(one.fields[0].changes.length, 1);
  const all = await call('history', { storyId: 'story-one', chapterId: 'chapter-one' });
  assert.equal(all.fields.length, 2, '原有整章入口仍显示全部栏');
  await assert.rejects(call('history', { storyId: 'story-one', chapterId: 'chapter-one', blockId: '../other' }),
    error => error.code === 'STORY_FORBIDDEN');
});

test('连续输入与自动保存合并成一次修改，版本号不无意义增长', async () => {
  const { receipt, fields } = await setup();
  const at = s => new Date(Date.UTC(2026, 11, 24, 9, 0, s)).toISOString();
  receipt('a0', at(0), [{ kind: 'text', action: 'added', blockId: 'block-aaa', before: '', after: '石' }]);
  for (let i = 1; i <= 5; i += 1) receipt('a' + i, at(5 * i), [{ kind: 'text', action: 'changed',
    blockId: 'block-aaa', before: '石'.repeat(i), after: '石'.repeat(i + 1) }]);
  const [field] = (await fields()).fields;
  assert.equal(field.version, 2, '连续 5 次自动保存只算一次真实修改');
  assert.deepEqual(field.changes.map(change => change.version), [1, 2]);
  assert.equal(field.changes.length, 2, '相同文字不重复摊开，历史里只留一条合并后的改动');
  assert.equal(field.changes[1].after, '石'.repeat(6), '合并后保留最后一次输入结果');
  assert.equal(field.latest.at, at(25), '最近修改时间取连续输入的最后一次');
});

test('同一段多处差异都能看到，相同文字只展示一次', async () => {
  const { receipt, fields } = await setup();
  const base = '字'.repeat(400), edited = Array.from(base);
  edited[50] = '桥'; edited[300] = '船';
  receipt('one', '2026-12-24T09:00:00.000Z', [{ kind: 'text', action: 'changed',
    blockId: 'block-aaa', before: base, after: edited.join('') }]);
  const change = (await fields()).fields[0].changes[0];
  assert.ok(change.offsets.length >= 2, '标出多处差异的位置');
  assert.ok(change.after.includes('桥') && change.after.includes('船'), '相隔很远的两处改动都看得见');
  assert.ok(Array.from(change.after).length < 200, '不重复摊开整段相同文字');
  assert.equal(change.offset, change.offsets[0]);
});

test('追溯更早窗口时只读本窗口回执，不重读已加载的全文', async () => {
  const { f, call, receipt } = await setup();
  const reads = [], all = f.repo.all;
  f.repo.command = { in: value => ({ in: value }) };
  f.repo.all = async (...args) => { reads.push(args); return all(...args); };
  const at = i => new Date(Date.UTC(2026, 11, 24, 9, i)).toISOString();
  for (let i = 0; i < 85; i += 1) receipt('bulk-' + String(i).padStart(2, '0'), at(i),
    [{ kind: 'text', action: i === 0 ? 'added' : 'changed', blockId: 'block-aaa', before: '', after: '第 ' + i + ' 次' }]);
  const read = before => call('history', { storyId: 'story-one', chapterId: 'chapter-one', ...(before ? { before } : {}) });
  const windows = [];
  let page = await read();
  for (let guard = 0; guard < 10; guard += 1) {
    const full = reads.filter(args => args[0] === 'story_chapter_edits' && args[2]['changes.before']);
    windows.push(full[full.length - 1][3].revisionId.in);
    if (!page.hasMore) break;
    page = await read(page.nextBefore);
  }
  assert.ok(windows.length >= 3, '85 条改动至少分三窗');
  assert.ok(windows.every(ids => ids.length <= 40), '每窗只读本窗的 40 条以内回执');
  for (let i = 1; i < windows.length; i += 1) {
    const overlap = windows[i].filter(id => windows[i - 1].includes(id));
    assert.ok(overlap.length <= 1, '相邻窗口最多只重读边界那一条回执，不重读上一窗口全文');
  }
});

test('相同时间的多条记录跨页不遗漏', async () => {
  const { call, receipt } = await setup();
  const at = i => new Date(Date.UTC(2026, 11, 24, 9, i)).toISOString();
  // 每条回执同一时刻改两段，制造大量同时间的逻辑改动，窗口边界正好切在其中。
  for (let i = 0; i < 45; i += 1) receipt('bulk-' + String(i).padStart(2, '0'), at(i), [
    { kind: 'text', action: i === 0 ? 'added' : 'changed', blockId: 'block-aaa', before: '', after: '甲 ' + i },
    { kind: 'text', action: i === 0 ? 'added' : 'changed', blockId: 'block-bbb', before: '', after: '乙 ' + i },
  ]);
  const read = before => call('history', { storyId: 'story-one', chapterId: 'chapter-one', ...(before ? { before } : {}) });
  const seen = new Set();
  let page = await read(), pages = 0;
  for (let guard = 0; guard < 20 && page.fields.length; guard += 1) {
    pages += 1;
    for (const field of page.fields) for (const change of field.changes) seen.add(change.revisionId + '|' + field.key);
    if (!page.hasMore) break;
    page = await read(page.nextBefore);
  }
  assert.ok(pages >= 3, '同时间记录被分到多页');
  assert.equal(seen.size, 90, '45 条回执 × 2 段的改动一条不漏');
});

test('同时间同修订的 41 个块能两页读齐，不重复且第二页结束', async () => {
  const { call, receipt } = await setup();
  const at = '2026-12-24T09:00:00.000Z';
  receipt('bulk', at, Array.from({ length: 41 }, (_, i) => ({ kind: 'text', action: 'added',
    blockId: 'block-' + String(i).padStart(2, '0'), before: '', after: '第 ' + i + ' 段' })));
  const read = before => call('history', { storyId: 'story-one', chapterId: 'chapter-one', ...(before ? { before } : {}) });
  const seen = new Set(), pagesKeys = [];
  let page = await read(), pages = 0;
  for (let guard = 0; guard < 5 && page.fields.length; guard += 1) {
    pages += 1;
    const keys = page.fields.map(field => field.key);
    pagesKeys.push(keys);
    for (const key of keys) seen.add(key);
    if (!page.hasMore) break;
    page = await read(page.nextBefore);
  }
  assert.equal(pages, 2, '两页读完');
  assert.equal(seen.size, 41, '41 个块一个不少、也不重复');
  const overlap = pagesKeys[1].filter(key => pagesKeys[0].includes(key));
  assert.ok(overlap.length <= 1, '最多只重复返回边界一条，客户端去重后不重复显示');
  assert.equal(page.hasMore, false, '第二页结束');
});

test('保留副本或旧段落没有逐块回执时，blocksOnly 与单块详情返回诚实的作者与时间（不编造版号）', async () => {
  const f = fixture();
  const owner = f.account('owner');
  const friend = f.account('friend');
  f.tables.get('user_accounts:' + owner.accountId).displayName = '岱';
  f.tables.get('user_accounts:' + friend.accountId).displayName = 'Jane';
  const service = createStoryService(f.repo, { accessEnabled: true, rulesReady: true, bootstrapAppId: 'wx-original' });
  const ownerCall = (action, input = {}) => service({ APPID: 'wx-original', OPENID: 'owner' }, { action, ...input });
  const friendCall = (action, input = {}) => service({ APPID: 'wx-original', OPENID: 'friend' }, { action, ...input });
  await ownerCall('create', { storyId: 'story-src', title: '岱', writingMode: 'objective', requestId: 'create-src-1' });
  await friendCall('create', { storyId: 'story-copy', title: '岱', writingMode: 'objective', requestId: 'create-copy-1' });
  const ownerPrincipalId = f.tables.get('story_principal_spaces:family_owner').principalId;
  const sourceId = 'source-' + 'a'.repeat(64);
  const srcBlock = 'block-' + '1'.repeat(64);
  const ownBlock = 'block-' + '2'.repeat(64);
  const copyStoryKey = 'stories:family_friend_story-copy';
  const copyStory = f.tables.get(copyStoryKey);
  f.tables.set(copyStoryKey, {
    ...copyStory,
    sourcePolicyRequired: true,
    currentRevisionId: 'revision-copy-init',
    updatedAt: '2026-12-26T05:12:31.393Z',
    receivedSources: [{ sourceId, sourceOwnerPrincipalId: ownerPrincipalId, sourceFamilyId: 'family_owner', sourceStoryId: 'story-src' }],
  });
  f.tables.set('biography_drafts:family_friend_revision-copy-init', {
    familyId: 'family_friend',
    storyId: 'story-copy',
    draftType: 'story-revision',
    revision: {
      id: 'revision-copy-init',
      storyId: 'story-copy',
      savedAt: '2026-12-26T05:12:31.393Z',
      draft: {
        provenanceVersion: 1,
        chapters: [{
          id: 'chapter-one',
          title: '我',
          memoryIds: [],
          content: [
            { blockId: srcBlock, sourceIds: [sourceId], text: '这是原作者写的一段话。' },
            { blockId: ownBlock, sourceIds: [], text: '这是我后来补的一句。' },
          ],
        }],
      },
    },
  });
  const summary = await friendCall('history', { storyId: 'story-copy', chapterId: 'chapter-one', blocksOnly: 1 });
  assert.equal(summary.fields.length, 2);
  const sField = summary.fields.find(item => item.key === srcBlock);
  const oField = summary.fields.find(item => item.key === ownBlock);
  assert.equal(sField.latest.by, '岱');
  assert.equal(sField.latest.bySelf, false);
  assert.equal(sField.version, 0);
  assert.equal(sField.versionKnown, false);
  assert.equal(sField.latest.at, '2026-12-26T05:12:31.393Z');
  assert.equal(oField.latest.bySelf, true);
  assert.equal(oField.version, 0);
  assert.equal(oField.versionKnown, false);

  const detail = await friendCall('history', { storyId: 'story-copy', chapterId: 'chapter-one', blockId: srcBlock });
  assert.equal(detail.fields.length, 1);
  assert.equal(detail.fields[0].changes.length, 1);
  assert.equal(detail.fields[0].changes[0].by, '岱');
  assert.equal(detail.fields[0].changes[0].after, '这是原作者写的一段话。');
});

test('编辑副本里的其他段落后，未编辑的原作者旧段落仍保持收稿时间，不会跳成今天', async () => {
  const f = fixture();
  const owner = f.account('owner');
  const friend = f.account('friend');
  f.tables.get('user_accounts:' + owner.accountId).displayName = '岱';
  f.tables.get('user_accounts:' + friend.accountId).displayName = 'Jane';
  const service = createStoryService(f.repo, { accessEnabled: true, rulesReady: true, bootstrapAppId: 'wx-original' });
  const ownerCall = (action, input = {}) => service({ APPID: 'wx-original', OPENID: 'owner' }, { action, ...input });
  const friendCall = (action, input = {}) => service({ APPID: 'wx-original', OPENID: 'friend' }, { action, ...input });
  await ownerCall('create', { storyId: 'story-src-time', title: '岱', writingMode: 'objective', requestId: 'create-src-time-1' });
  await friendCall('create', { storyId: 'story-copy-time', title: '岱', writingMode: 'objective', requestId: 'create-copy-time-1' });
  const ownerPrincipalId = f.tables.get('story_principal_spaces:family_owner').principalId;
  const sourceId = 'source-' + 'b'.repeat(64);
  const srcBlock = 'block-' + '3'.repeat(64);
  const ownBlock = 'block-' + '4'.repeat(64);
  const receivedAt = '2026-12-26T05:12:31.393Z';
  const editedTodayAt = '2026-12-29T09:10:00.000Z';
  f.tables.set('story_source_policies:' + sourceId, {
    version: 1, parents: [], permissions: { view: true, copy: true, forward: false, publish: false, ai: false, export: false },
    createdAt: receivedAt,
  });
  const copyStoryKey = 'stories:family_friend_story-copy-time';
  const copyStory = f.tables.get(copyStoryKey);
  f.tables.set(copyStoryKey, {
    ...copyStory,
    sourcePolicyRequired: true,
    version: 2,
    currentRevisionId: 'revision-copy-today',
    createdAt: receivedAt,
    updatedAt: editedTodayAt,
    receivedSources: [{ sourceId, sourceOwnerPrincipalId: ownerPrincipalId, sourceFamilyId: 'family_owner', sourceStoryId: 'story-src', destinationChapterId: 'chapter-one', copyId: 'copy-1' }],
  });
  f.tables.set('biography_drafts:family_friend_revision-copy-today', {
    familyId: 'family_friend',
    storyId: 'story-copy-time',
    draftType: 'story-revision',
    revision: {
      id: 'revision-copy-today',
      storyId: 'story-copy-time',
      savedAt: editedTodayAt,
      draft: {
        provenanceVersion: 1,
        chapters: [{
          id: 'chapter-one', title: '我', memoryIds: [],
          content: [
            { blockId: srcBlock, sourceIds: [sourceId], text: '原作者旧段落。' },
            { blockId: ownBlock, sourceIds: [], text: '今天刚改的另一段。' },
          ],
        }],
      },
    },
  });
  // Scenario A: policy createdAt pins inherited block time to 2026-12-26 even after today's edit.
  const summaryA = await friendCall('history', { storyId: 'story-copy-time', chapterId: 'chapter-one', blocksOnly: 1 });
  const srcA = summaryA.fields.find(item => item.key === srcBlock);
  assert.equal(srcA.latest.at, receivedAt);
  assert.equal(srcA.latest.by, '岱');
  assert.equal(srcA.latest.timeBefore, true, '无逐块回执的旧段落必须标记为上界时间');
  assert.equal(srcA.earliestTimeBefore, true);

  // Scenario B: even without story_source_policies, fallback uses earliest revision savedAt, never today's revision.
  f.tables.delete('story_source_policies:' + sourceId);
  f.tables.set('biography_drafts:family_friend_revision-copy-init', {
    familyId: 'family_friend',
    storyId: 'story-copy-time',
    draftType: 'story-revision',
    revision: { id: 'revision-copy-init', storyId: 'story-copy-time', savedAt: '2026-12-24T03:00:00.000Z', draft: { chapters: [] } },
  });
  const summaryB = await friendCall('history', { storyId: 'story-copy-time', chapterId: 'chapter-one', blocksOnly: 1 });
  assert.equal(summaryB.fields.find(item => item.key === srcBlock).latest.at, '2026-12-24T03:00:00.000Z');
  assert.equal(summaryB.fields.find(item => item.key === ownBlock).latest.at, '2026-12-24T03:00:00.000Z');
  assert.equal(summaryB.fields.find(item => item.key === srcBlock).latest.timeBefore, true);
  assert.equal(summaryB.fields.find(item => item.key === ownBlock).latest.timeBefore, true);
});

test('receiveTextCopy 继承源块精确回执时间；源块无回执时记诚实上界，后续编辑变为精确时间', async () => {
  const { resolveStoryIdentity } = require('../cloudfunctions/storyBooks/identity');
  const { receiveTextCopy } = require('../cloudfunctions/storyBooks/copies');
  const { saveArticle } = require('../cloudfunctions/storyBooks/article');
  const { grantIdFor } = require('../cloudfunctions/storyBooks/access');
  const core = require('../cloudfunctions/storyBooks/core');
  const f = fixture();
  const owner = f.account('owner');
  const friend = f.account('friend');
  f.tables.get('user_accounts:' + owner.accountId).displayName = '岱';
  f.tables.get('user_accounts:' + friend.accountId).displayName = 'Jane';
  const ownerCtx = await resolveStoryIdentity(f.repo, { APPID: 'wx-original', OPENID: 'owner' }, { bootstrapAppId: 'wx-original' });
  const friendCtx = await resolveStoryIdentity(f.repo, { APPID: 'wx-original', OPENID: 'friend' }, { bootstrapAppId: 'wx-original' });
  const service = createStoryService(f.repo, { accessEnabled: true, rulesReady: true, bootstrapAppId: 'wx-original' });
  const ownerPrincipalId = ownerCtx.principalId;
  const friendPrincipalId = friendCtx.principalId;
  await service({ APPID: 'wx-original', OPENID: 'owner' }, { action: 'create', storyId: 'story-origin', title: '岱', writingMode: 'objective', requestId: 'create-origin-1' });
  const bExact = 'block-' + '1'.repeat(64);
  const bLegacy = 'block-' + '2'.repeat(64);
  const srcCreatedAt = '2026-12-20T08:00:00.000Z';
  const srcSavedAt = '2026-12-25T10:00:00.000Z';
  const copyAt = '2026-12-26T05:12:31.393Z';
  const editAt = '2026-12-29T09:00:00.000Z';
  const originKey = 'stories:family_owner_story-origin';
  const originChapters = [{
    id: 'chapter-origin',
    title: '我',
    memoryIds: [],
    content: [
      { blockId: bExact, text: '有精确回执的段落' },
      { blockId: bLegacy, text: '无回执的历史段落' },
    ],
  }];
  f.tables.set(originKey, {
    ...f.tables.get(originKey),
    version: 2,
    currentRevisionId: 'revision-origin-2',
    updatedAt: srcSavedAt,
  });
  f.tables.set('biography_drafts:family_owner_revision-origin-2', {
    familyId: 'family_owner',
    storyId: 'story-origin',
    draftType: 'story-revision',
    revision: {
      id: 'revision-origin-2',
      storyId: 'story-origin',
      savedAt: srcSavedAt,
      draft: {
        title: '岱',
        introduction: '',
        chapters: originChapters,
        ...core.flatten(originChapters),
        sourceCount: 0,
        generatedAt: srcSavedAt,
        generationMode: 'local-demo',
      },
    },
  });
  f.tables.set('story_chapter_edits:article-origin-1', {
    familyId: 'family_owner',
    storyId: 'story-origin',
    chapterId: 'chapter-origin',
    revisionId: 'revision-origin-1',
    principalId: ownerPrincipalId,
    createdAt: srcCreatedAt,
    changes: [{ kind: 'text', action: 'added', blockId: bExact, before: '', after: '有精确回执的段落' }],
  });
  f.tables.set('story_grants:' + grantIdFor('family_owner', 'story-origin', friendPrincipalId), {
    familyId: 'family_owner',
    storyId: 'story-origin',
    principalId: friendPrincipalId,
    ownerPrincipalId,
    status: 'active',
    version: 1,
    scope: { type: 'chapters', chapterIds: ['chapter-origin'] },
    permissions: { read: true, copy: true, forward: false, publish: false, edit: false },
  });

  const copied = await receiveTextCopy(f.repo, friendCtx, {
    sourceFamilyId: 'family_owner',
    sourceStoryId: 'story-origin',
    sourceRevisionId: 'revision-origin-2',
    chapterIds: ['chapter-origin'],
    requestId: 'receive-copy-ts-1',
    target: { mode: 'new', storyId: 'story-dest', title: '岱' },
  }, { now: () => copyAt, approveText: async () => true });

  const destRev = f.tables.get('biography_drafts:family_friend_' + copied.revisionId).revision;
  const destChapter = destRev.draft.chapters[0];
  const destExactId = destChapter.content[0].blockId;
  const destLegacyId = destChapter.content[1].blockId;
  const hist1 = await service({ APPID: 'wx-original', OPENID: 'friend' }, { action: 'history', storyId: 'story-dest', chapterId: copied.firstChapterId, blocksOnly: 1 });
  const exactField = hist1.fields.find(item => item.key === destExactId);
  const legacyField = hist1.fields.find(item => item.key === destLegacyId);
  assert.equal(exactField.established, true, '源块有精确回执时副本保留建立状态');
  assert.equal(exactField.establishedAt, srcCreatedAt, '源块精确时间被保留');
  assert.equal(exactField.latest.timeBefore, undefined);
  assert.equal(legacyField.established, false, '源块无回执时不虚构建立时间');
  assert.equal(legacyField.earliestTimeBefore, true);
  assert.equal(legacyField.latest.at, srcSavedAt, '回退到源修订保存时间作为上界，而非复制时刻');
  assert.equal(legacyField.latest.timeBefore, true);
  assert.equal(legacyField.version, 0);
  assert.equal(legacyField.versionKnown, false);

  // 编辑无回执的旧段落：latest 转为精确修改时间，earliestTimeBefore 保持 true
  const layout = ids => ({ canvas: { width: 900, height: 1200 }, settings: { fontId: 'default', style: 'plain', texture: 'none', textureSeed: 1, includeCover: false, bodyTextureAssetId: null },
    pages: [{ label: '1', modules: ids.map((id, i) => ({ id: 'm' + i, kind: 'text', bind: { blockId: id }, rect: { x: 40, y: 40 + i * 150, width: 800, height: 120 }, fontSize: 42, contentWidth: 800, contentHeight: 120, alignment: 'start' })) }] });
  await saveArticle(f.repo, friendCtx, {
    requestId: 'request-edit-legacy-1',
    storyId: 'story-dest',
    revisionId: copied.revisionId,
    expectedVersion: 1,
    chapter: {
      id: copied.firstChapterId,
      title: destChapter.title,
      packageAssets: {},
      layout: layout([destExactId, destLegacyId]),
      content: [
        { blockId: destExactId, text: '有精确回执的段落' },
        { blockId: destLegacyId, text: '我补充修改后的句子' },
      ],
    },
  }, { approveImage: async () => true, now: () => editAt });
  const hist2 = await service({ APPID: 'wx-original', OPENID: 'friend' }, { action: 'history', storyId: 'story-dest', chapterId: copied.firstChapterId, blocksOnly: 1 });
  const legacyAfter = hist2.fields.find(item => item.key === destLegacyId);
  assert.equal(legacyAfter.earliestTimeBefore, true, '最初时间仍是上界');
  assert.equal(legacyAfter.latest.at, editAt, '最新修改为精确服务端时间');
  assert.equal(legacyAfter.latest.timeBefore, undefined);
  assert.equal(legacyAfter.versionKnown, false, '起源未知时不冒称完整版号');
  const exactAfter = hist2.fields.find(item => item.key === destExactId);
  assert.equal(exactAfter.establishedAt, srcCreatedAt, '未改动的另一段不受影响');
});

test('flow.js / chapterPackage / collaboration / returns 均在事务前 init 并写入逐块回执', async () => {
  const { resolveStoryIdentity } = require('../cloudfunctions/storyBooks/identity');
  const { importChapterPackage, reviseReceivedChapter } = require('../cloudfunctions/storyBooks/chapterPackage');
  const { editAuthorizedChapter } = require('../cloudfunctions/storyBooks/collaboration');
  const { sendOwnReturn, decideReturn } = require('../cloudfunctions/storyBooks/returns');
  const { grantIdFor } = require('../cloudfunctions/storyBooks/access');
  const core = require('../cloudfunctions/storyBooks/core');
  const f = fixture();
  f.account('owner');
  f.account('friend');
  const ownerCtx = await resolveStoryIdentity(f.repo, { APPID: 'wx-original', OPENID: 'owner' }, { bootstrapAppId: 'wx-original' });
  const friendCtx = await resolveStoryIdentity(f.repo, { APPID: 'wx-original', OPENID: 'friend' }, { bootstrapAppId: 'wx-original' });
  const ownerPrincipalId = f.tables.get('story_principal_spaces:family_owner').principalId;
  const friendPrincipalId = f.tables.get('story_principal_spaces:family_friend').principalId;
  const service = createStoryService(f.repo, { accessEnabled: true, rulesReady: true, bootstrapAppId: 'wx-original', now: () => '2026-12-28T01:00:00.000Z' });

  // 1. flow.js save writes flow-edit- receipt for valid blockId
  await service({ APPID: 'wx-original', OPENID: 'owner' }, { action: 'create', storyId: 'story-flow', title: '整稿', writingMode: 'objective', requestId: 'create-flow-1' });
  const bFlow = 'block-' + 'a'.repeat(64);
  const flowStory = f.tables.get('stories:family_owner_story-flow');
  const flowChapters = [{ id: 'chapter-flow', title: '第一章', memoryIds: [], content: [{ blockId: bFlow, text: '整稿第一段' }] }];
  const flowRev = {
    id: 'revision-flow-1',
    storyId: 'story-flow',
    memberId: '',
    kind: 'version',
    label: '保存',
    savedAt: '2026-12-28T01:00:00.000Z',
    sourceFingerprint: '',
    expectedStoryVersion: flowStory.version,
    draft: {
      title: '整稿',
      introduction: '',
      chapters: flowChapters,
      ...core.flatten(flowChapters),
      sourceCount: 0,
      generatedAt: '2026-12-28T01:00:00.000Z',
      generationMode: 'local-demo',
    },
  };
  await service({ APPID: 'wx-original', OPENID: 'owner' }, { action: 'save', storyId: 'story-flow', expectedVersion: flowStory.version, expectedRevisionId: flowStory.currentRevisionId || '', revision: flowRev, requestId: 'save-flow-1' });
  const flowHist = await service({ APPID: 'wx-original', OPENID: 'owner' }, { action: 'history', storyId: 'story-flow', chapterId: 'chapter-flow', blocksOnly: 1 });
  assert.equal(flowHist.fields.find(item => item.key === bFlow).established, true);

  // 2. chapterPackage import writes pkg-init- with timeBefore:true; revise writes exact changed receipt
  const bPkg = 'block-' + 'b'.repeat(64);
  const pkgLayout = { canvas: { width: 900, height: 1200 }, settings: { fontId: 'default', style: 'plain', texture: 'none', textureSeed: 1, includeCover: false, bodyTextureAssetId: null },
    pages: [{ label: '1', modules: [{ id: 'm0', kind: 'text', bind: { blockId: bPkg }, rect: { x: 40, y: 40, width: 800, height: 120 }, fontSize: 42, contentWidth: 800, contentHeight: 120, alignment: 'start' }] }] };
  const imported = await importChapterPackage(f.repo, ownerCtx, {
    requestId: 'import-ts-01',
    target: { mode: 'new', storyId: 'story-pkg-ts', title: '章节包' },
    chapter: { id: 'chapter-pkg-ts', title: '一', containsAiText: false, content: [{ blockId: bPkg, text: '包内原文\n' }] },
    layout: pkgLayout, packageId: 'cp_ts0000001', lineage: { rootPackageId: 'cp_ts0000001', parentPackageId: null },
    assets: [], assetPhotos: {}, coverAssetId: null, senderName: '小满',
  }, { now: () => '2026-12-26T05:00:00.000Z', approveText: async () => true, approveImage: async () => true });
  const pkgHist1 = await service({ APPID: 'wx-original', OPENID: 'owner' }, { action: 'history', storyId: 'story-pkg-ts', chapterId: imported.chapterId, blocksOnly: 1 });
  assert.equal(pkgHist1.fields.find(item => item.key === bPkg).latest.timeBefore, true);
  assert.equal(pkgHist1.fields.find(item => item.key === bPkg).established, false);
  await reviseReceivedChapter(f.repo, ownerCtx, {
    requestId: 'revise-ts-01', storyId: 'story-pkg-ts', revisionId: imported.revisionId,
    expectedVersion: 1, chapterId: imported.chapterId, edits: [{ blockId: bPkg, text: '修订后的文字\n' }],
  }, { now: () => '2026-12-27T06:00:00.000Z', approveText: async () => true });
  const pkgHist2 = await service({ APPID: 'wx-original', OPENID: 'owner' }, { action: 'history', storyId: 'story-pkg-ts', chapterId: imported.chapterId, blocksOnly: 1 });
  const pkgField2 = pkgHist2.fields.find(item => item.key === bPkg);
  assert.equal(pkgField2.earliestTimeBefore, true);
  assert.equal(pkgField2.latest.at, '2026-12-27T06:00:00.000Z');
  assert.equal(pkgField2.latest.timeBefore, undefined);

  // 3. collaboration.js writes collab-auth- receipt with editor principalId
  const flowStoryAfter = f.tables.get('stories:family_owner_story-flow');
  f.tables.set('story_grants:' + grantIdFor('family_owner', 'story-flow', friendPrincipalId), {
    familyId: 'family_owner', storyId: 'story-flow', principalId: friendPrincipalId, ownerPrincipalId, status: 'active', version: 1,
    scope: { type: 'chapters', chapterIds: ['chapter-flow'] },
    permissions: { read: true, edit: true, copy: false, forward: false, publish: false },
  });
  await editAuthorizedChapter(f.repo, friendCtx, {
    familyId: 'family_owner', storyId: 'story-flow', chapterId: 'chapter-flow',
    revisionId: flowStoryAfter.currentRevisionId, expectedVersion: flowStoryAfter.version,
    requestId: 'collab-edit-ts-1', title: '第一章', textBlocks: [{ index: 0, text: '亲友改过的话' }],
  }, { now: () => '2026-12-29T08:00:00.000Z', approve: async () => true });
  const collabHist = await service({ APPID: 'wx-original', OPENID: 'owner' }, { action: 'history', storyId: 'story-flow', chapterId: 'chapter-flow', blocksOnly: 1 });
  const collabField = collabHist.fields.find(item => item.key === bFlow);
  assert.equal(collabField.latest.at, '2026-12-29T08:00:00.000Z');
  assert.equal(collabField.latest.principalId, friendPrincipalId);
  assert.equal(collabField.latest.bySelf, false);

  // 4. returns.js accept writes return-accept- receipt with sender principalId
  const bRet = 'block-' + 'c'.repeat(64);
  const retLayout = { canvas: { width: 900, height: 1200 }, settings: { fontId: 'default', style: 'plain', texture: 'none', textureSeed: 1, includeCover: false, bodyTextureAssetId: null },
    pages: [{ label: '1', modules: [{ id: 'm0', kind: 'text', bind: { blockId: bRet }, rect: { x: 40, y: 40, width: 800, height: 120 }, fontSize: 42, contentWidth: 800, contentHeight: 120, alignment: 'start' }] }] };
  const retCopy = await importChapterPackage(f.repo, friendCtx, {
    requestId: 'import-ret-01',
    target: { mode: 'new', storyId: 'story-ret-copy', title: '回传测试' },
    chapter: { id: 'chapter-ret-copy', title: '一', containsAiText: false, content: [{ blockId: bRet, text: '原文' }] },
    layout: retLayout, packageId: 'cp_ret000001', lineage: { rootPackageId: 'cp_ret000001', parentPackageId: null },
    assets: [], assetPhotos: {}, coverAssetId: null, senderName: '小满',
  }, { now: () => '2026-12-29T08:10:00.000Z', approveText: async () => true, approveImage: async () => true });
  // Fix origin route so owner matches friend's test setup (same-account return flow in chapterPackage)
  const copyStoryDoc = f.tables.get('stories:family_friend_story-ret-copy');
  const retRev = f.tables.get('biography_drafts:family_friend_' + retCopy.revisionId);
  retRev.revision.draft.chapters[0].content.push({ blockId: 'block-' + 'd'.repeat(64), text: '补充一段经历', sourceIds: [] });
  retRev.revision.draft.body = '原文\n补充一段经历';
  f.tables.set('stories:family_friend_story-ret-copy', {
    ...copyStoryDoc,
    receivedSources: [{ sourceFamilyId: 'family_owner', sourceStoryId: 'story-flow', sourceChapterId: 'chapter-flow', destinationChapterId: retCopy.chapterId, sourceOwnerPrincipalId: ownerPrincipalId, senderName: '小满', senderMemberId: '' }],
  });
  f.tables.set('story_grants:' + grantIdFor('family_owner', 'story-flow', friendPrincipalId), {
    familyId: 'family_owner', storyId: 'story-flow', principalId: friendPrincipalId, ownerPrincipalId, status: 'active', version: 1,
    scope: { type: 'chapters', chapterIds: ['chapter-flow'] },
    permissions: { read: true, edit: false, copy: true, forward: false, publish: false },
  });
  const sent = await sendOwnReturn(f.repo, friendCtx, {
    requestId: 'send-return-ts-1', storyId: 'story-ret-copy', chapterId: retCopy.chapterId,
    revisionId: retCopy.revisionId, expectedVersion: 1,
  }, { now: () => '2026-12-29T08:20:00.000Z', approveText: async () => true });
  await decideReturn(f.repo, ownerCtx, { returnId: sent.returnId, decision: 'accept', requestId: 'accept-ret-ts-1' }, { now: () => '2026-12-29T08:30:00.000Z' });
  const returnReceipts = [...f.tables.entries()].filter(([key]) => key.startsWith('story_chapter_edits:return-accept-'));
  assert.equal(returnReceipts.length, 1, '采纳回传后写入逐块回执');
  assert.equal(returnReceipts[0][1].principalId, friendPrincipalId);
  assert.ok(returnReceipts[0][1].changes.some(c => c.action === 'added' && c.after === '补充一段经历'));
});

test('旧版未带 blockMatched 的 collab-edit 错位回执在读路径自愈，且多作者逐条保留真实 principalId', async () => {
  const { resolveStoryIdentity } = require('../cloudfunctions/storyBooks/identity');
  const { receiveTextCopy } = require('../cloudfunctions/storyBooks/copies');
  const { grantIdFor } = require('../cloudfunctions/storyBooks/access');
  const core = require('../cloudfunctions/storyBooks/core');
  const f = fixture();
  const daiAcct = f.account('dai');
  const janeAcct = f.account('jane');
  f.account('third');
  f.tables.get('user_accounts:' + daiAcct.accountId).displayName = '岱';
  f.tables.get('user_accounts:' + janeAcct.accountId).displayName = 'Jane';

  const daiPrincipal = (await resolveStoryIdentity(f.repo, { APPID: 'wx-original', OPENID: 'dai' }, { bootstrapAppId: 'wx-original' })).principalId;
  const janePrincipal = (await resolveStoryIdentity(f.repo, { APPID: 'wx-original', OPENID: 'jane' }, { bootstrapAppId: 'wx-original' })).principalId;
  const thirdCtx = await resolveStoryIdentity(f.repo, { APPID: 'wx-original', OPENID: 'third' }, { bootstrapAppId: 'wx-original' });

  const b1 = 'block-' + '1'.repeat(64);
  const b2 = 'block-' + '2'.repeat(64);
  const b3 = 'block-' + '3'.repeat(64);
  const b4 = 'block-' + '4'.repeat(64);
  const origAt = '2026-12-26T05:12:31.393Z';
  const janeEditAt = '2026-12-28T09:00:00.000Z';
  const badShiftAt = '2026-12-29T14:56:00.000Z';
  const targetText = '或许是因为我天生的善良，为了自洽。我从始至终一直在自我攻击。';
  const chapters = [{
    id: 'chapter-dai', title: '我', memoryIds: [],
    content: [
      { blockId: b1, text: '顶上新插一' },
      { blockId: b2, text: '顶上新插二' },
      { blockId: b3, text: 'Jane 真的改过这一段' },
      { blockId: b4, text: targetText },
    ],
  }];
  f.tables.set('stories:family_dai_story-dai', {
    id: 'story-dai', familyId: 'family_dai', title: '岱', bookTitle: '岱', writingMode: 'objective',
    protagonistMemberIds: [], memoryIds: [], version: 4, currentRevisionId: 'revision-dai-4',
    createdAt: origAt, updatedAt: badShiftAt,
  });
  f.tables.set('biography_drafts:family_dai_revision-dai-4', {
    familyId: 'family_dai', storyId: 'story-dai', draftType: 'story-revision',
    revision: { id: 'revision-dai-4', storyId: 'story-dai', memberId: '', kind: 'version', label: '采用Jane的更新', savedAt: badShiftAt, sourceFingerprint: '',
      draft: { title: '岱', introduction: '', chapters, ...core.flatten(chapters), sourceCount: 0, generatedAt: origAt, generationMode: 'local-demo' } },
  });
  // 最初：targetText 写在 b1，由岱于 12-26 建立；b3 为 Jane 真正改过
  f.tables.set('story_chapter_edits:article-dai-0', {
    familyId: 'family_dai', storyId: 'story-dai', chapterId: 'chapter-dai', revisionId: 'revision-dai-0',
    principalId: daiPrincipal, createdAt: origAt,
    changes: [{ kind: 'text', action: 'added', blockId: b1, before: '', after: targetText }],
  });
  // 3 次旧版无 blockMatched 的下标错位回执：b1 -> b2 -> b3 -> b4
  f.tables.set('story_chapter_edits:collab-edit-1', {
    familyId: 'family_dai', storyId: 'story-dai', chapterId: 'chapter-dai', revisionId: 'revision-dai-1',
    principalId: janePrincipal, createdAt: '2026-12-29T12:00:00.000Z',
    changes: [
      { kind: 'text', action: 'changed', blockId: b1, before: targetText, after: '顶上新插一' },
      { kind: 'text', action: 'added', blockId: b2, before: '', after: targetText },
    ],
  });
  f.tables.set('story_chapter_edits:collab-edit-2', {
    familyId: 'family_dai', storyId: 'story-dai', chapterId: 'chapter-dai', revisionId: 'revision-dai-2',
    principalId: janePrincipal, createdAt: '2026-12-29T13:00:00.000Z',
    changes: [
      { kind: 'text', action: 'changed', blockId: b2, before: targetText, after: '顶上新插二' },
      { kind: 'text', action: 'added', blockId: b3, before: '', after: targetText },
    ],
  });
  f.tables.set('story_chapter_edits:collab-edit-3', {
    familyId: 'family_dai', storyId: 'story-dai', chapterId: 'chapter-dai', revisionId: 'revision-dai-3',
    principalId: janePrincipal, createdAt: badShiftAt,
    changes: [
      { kind: 'text', action: 'changed', blockId: b3, before: targetText, after: 'Jane 真的改过这一段', at: janeEditAt },
      { kind: 'text', action: 'added', blockId: b4, before: '', after: targetText },
    ],
  });

  const service = createStoryService(f.repo, { accessEnabled: true, rulesReady: true, bootstrapAppId: 'wx-original' });
  const histAll = await service({ APPID: 'wx-original', OPENID: 'dai' }, { action: 'history', storyId: 'story-dai', chapterId: 'chapter-dai', blocksOnly: 1 });
  const healed = histAll.fields.find(item => item.key === b4);
  assert.equal(healed.established, true);
  assert.equal(healed.establishedBy, '岱');
  assert.equal(healed.latest.by, '岱', '自愈后不再错标成 Jane');
  assert.equal(healed.latest.at, origAt, '自愈后恢复真实时间 12-26');
  assert.equal(healed.version, 1, '3 条假错位回执被剥离，不再变成第 4 版');

  const realJaneEdit = histAll.fields.find(item => item.key === b3);
  assert.equal(realJaneEdit.latest.by, 'Jane', '真实被 Jane 修改的段落仍署名 Jane');
  assert.equal(realJaneEdit.latest.at, janeEditAt);

  // 单块过滤模式与 blocksOnly 结果完全一致
  const histOne = await service({ APPID: 'wx-original', OPENID: 'dai' }, { action: 'history', storyId: 'story-dai', chapterId: 'chapter-dai', blockId: b4 });
  assert.equal(histOne.fields.length, 1);
  assert.equal(histOne.fields[0].latest.by, '岱');
  assert.equal(histOne.fields[0].latest.at, origAt);
  assert.equal(histOne.fields[0].version, 1);

  // 多跳复制保留每个块各自的真实 principalId 与时间
  f.tables.set('story_grants:' + grantIdFor('family_dai', 'story-dai', thirdCtx.principalId), {
    familyId: 'family_dai', storyId: 'story-dai', principalId: thirdCtx.principalId, ownerPrincipalId: daiPrincipal,
    status: 'active', version: 1, scope: { type: 'chapters', chapterIds: ['chapter-dai'] },
    permissions: { read: true, copy: true, forward: false, publish: false, edit: false },
  });
  const thirdCopy = await receiveTextCopy(f.repo, thirdCtx, {
    sourceFamilyId: 'family_dai', sourceStoryId: 'story-dai', sourceRevisionId: 'revision-dai-4',
    chapterIds: ['chapter-dai'], requestId: 'receive-multi-author-1',
    target: { mode: 'new', storyId: 'story-third', title: '岱' },
  }, { approveText: async () => true });
  const copyRev = f.tables.get('biography_drafts:family_third_' + thirdCopy.revisionId).revision;
  const copyB3 = copyRev.draft.chapters[0].content[2].blockId;
  const thirdHist = await service({ APPID: 'wx-original', OPENID: 'third' }, { action: 'history', storyId: 'story-third', chapterId: thirdCopy.firstChapterId, blocksOnly: 1 });
  assert.equal(thirdHist.fields.find(item => item.key === copyB3).latest.by, 'Jane', '复制时逐块保留真实作者 Jane，而非覆盖成发送者岱');
  assert.equal(thirdHist.fields.find(item => item.key === copyB3).latest.at, janeEditAt);
});
