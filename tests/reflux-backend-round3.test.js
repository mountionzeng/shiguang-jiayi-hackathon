const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/story-access-fixture');
const { createHandlers } = require('../cloudfunctions/storyBooks/flow');

// An established account has hundreds of historical manuscripts. Cloud writes
// used to read all of them and hit the 20s function limit, so the preview step
// of "把记忆放进另一本书的一章" never completed. Measure collection scans.
function establishedAccount() {
  const f = fixture();
  f.account('owner');
  const familyId = 'family_owner';
  f.tables.set('stories:family_owner_story-target', {
    familyId, id: 'story-target', title: '目标', bookTitle: '目标', writingMode: 'creative',
    memoryIds: [], createdAt: '2026-01-01', updatedAt: '2026-01-01', version: 3,
    currentRevisionId: 'revision-current',
  });
  const draft = (id, savedAt, text) => ({
    id, storyId: 'story-target', kind: 'version', label: '历史', savedAt,
    draft: { title: '目标', chapters: [{ id: 'chapter-1', title: '', content: [{ text }], memoryIds: [] }],
      content: [], paragraphs: [], sourceCount: 0, generatedAt: '', generationMode: 'local-demo' },
  });
  f.tables.set('biography_drafts:family_owner_revision-current', {
    familyId, storyId: 'story-target', draftType: 'story-revision',
    revision: draft('revision-current', '2026-01-01', '虚构当前正文'),
  });
  for (let index = 0; index < 300; index += 1) {
    const id = 'revision-old-' + index;
    f.tables.set('biography_drafts:family_owner_' + id, {
      familyId, storyId: 'story-target', draftType: 'story-revision',
      revision: draft(id, '2025-01-01', '虚构旧稿'.repeat(200)),
    });
  }
  f.tables.set('memories:family_owner_memory-excerpt', {
    familyId, id: 'memory-excerpt', frontendContributionId: 'memory-excerpt',
    scope: 'personal', authorMemberId: 'owner', text: '虚构摘录',
    sourceArticleId: 'article-fictional', sourceChapterId: 'chapter-fictional',
  });
  const scans = [];
  const all = f.repo.all;
  f.repo.all = async (...args) => { scans.push(args[0]); return all(...args); };
  return { f, ctx: { familyId }, handlers: createHandlers(f.repo), scans };
}

test('link command avoids manuscript-history scans and still attaches the excerpt memory', async () => {
  const { f, ctx, handlers, scans } = establishedAccount();
  const before = structuredClone(f.tables);
  const receipt = await handlers.command(ctx, {
    action: 'link', storyId: 'story-target', expectedVersion: 3,
    memoryIds: ['memory-excerpt'], requestId: 'op-reflux-round3-0001',
  });
  assert.deepEqual(receipt, { ok: true, storyId: 'story-target' });
  assert.ok(!scans.includes('biography_drafts'), 'must not read all historical manuscript rows');
  assert.ok(!scans.includes('story_migration_items'), 'must not read migration pending rows');
  const story = f.tables.get('stories:family_owner_story-target');
  assert.deepEqual(story.memoryIds, ['memory-excerpt']);
  assert.equal(story.version, 4);
  assert.equal(f.tables.get('story_operations:family_owner_op-reflux-round3-0001').storyId, 'story-target');
  // All 300 fictional historical drafts remain untouched.
  for (const [key, value] of before) if (key.startsWith('biography_drafts:')) assert.deepEqual(f.tables.get(key), value);
});

test('link command still rejects memories that are not in the owner space', async () => {
  const { ctx, handlers } = establishedAccount();
  await assert.rejects(handlers.command(ctx, {
    action: 'link', storyId: 'story-target', expectedVersion: 3,
    memoryIds: ['memory-not-there'], requestId: 'op-reflux-round3-0002',
  }), /所选记忆已不可用/);
});

test('update command avoids manuscript-history scans and preserves book metadata', async () => {
  const { f, ctx, handlers, scans } = establishedAccount();
  const receipt = await handlers.command(ctx, {
    action: 'update', storyId: 'story-target', expectedVersion: 3,
    patch: { bookTitle: '虚构新书名' }, requestId: 'op-reflux-round3-0003',
  });
  assert.deepEqual(receipt, { ok: true, storyId: 'story-target' });
  assert.ok(!scans.includes('biography_drafts'));
  assert.equal(f.tables.get('stories:family_owner_story-target').bookTitle, '虚构新书名');
});

test('aiContext avoids manuscript-history scans while returning the current draft and memories', async () => {
  const { f, ctx, handlers, scans } = establishedAccount();
  await handlers.command(ctx, {
    action: 'link', storyId: 'story-target', expectedVersion: 3,
    memoryIds: ['memory-excerpt'], requestId: 'op-reflux-round3-0004',
  });
  scans.length = 0;
  const result = await handlers.aiContext(ctx, { storyId: 'story-target', memoryIds: ['memory-excerpt'] });
  assert.ok(!scans.includes('biography_drafts'));
  assert.ok(!scans.includes('story_migration_items'));
  assert.equal(result.story.id, 'story-target');
  assert.equal(result.draft.title, '目标');
  assert.deepEqual(result.memories.map(memory => memory.id), ['memory-excerpt']);
  assert.equal(typeof result.fingerprint, 'string');
  assert.equal([...f.tables.keys()].filter(key => key.startsWith('biography_drafts:')).length, 301,
    'all fictional historical manuscripts remain stored');
});
