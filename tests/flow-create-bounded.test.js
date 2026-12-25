const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/story-access-fixture');
const { createStoryService } = require('../cloudfunctions/storyBooks/service');

function countedService() {
  const { repo, tables, account } = fixture();
  account('owner', 'family_owner');
  const reads = [];
  const originalAll = repo.all;
  const counted = { ...repo, all: async (table, familyId, projection) => {
    reads.push([table, familyId]);
    return originalAll(table, familyId, projection);
  } };
  const dispatch = createStoryService(counted, {
    accessEnabled: true, rulesReady: true, sharedReadFamilyIds: ['family_owner'], bootstrapAppId: 'wx-original',
    approveChapterText: async () => true,
  });
  return { tables, reads, call: (action, data = {}) => dispatch({ APPID: 'wx-original', OPENID: 'owner' }, { ...data, action }) };
}
const emptyBook = (storyId, title, requestId) => ({ action: 'create', storyId, title, writingMode: 'objective', memoryIds: [], requestId });

test('新建空书走轻量 home 投影，不再全量读 biography_drafts；同名/幂等/请求号冲突照旧', async () => {
  const { call, reads } = countedService();
  const first = await call('create', { storyId: 'story-empty-1', title: '空书一', writingMode: 'objective', memoryIds: [], requestId: 'create-empty-1' });
  assert.equal(first.ok, true);
  reads.length = 0;
  const second = await call('create', { storyId: 'story-empty-2', title: '空书二', writingMode: 'objective', memoryIds: [], requestId: 'create-empty-2' });
  assert.equal(second.ok, true);
  assert.equal(reads.filter(([table]) => table === 'biography_drafts').length, 0, '不再读全量历史草稿');
  assert.ok(reads.some(([table]) => table === 'stories'), '仍读 stories 投影');
  await assert.rejects(call('create', { storyId: 'story-empty-3', title: '空书二', writingMode: 'objective', memoryIds: [], requestId: 'create-empty-3' }), /已有同名故事/);
  assert.deepEqual(await call('create', { storyId: 'story-empty-2', title: '空书二', writingMode: 'objective', memoryIds: [], requestId: 'create-empty-2' }), second, '同一请求号重放回执一致');
  await assert.rejects(call('create', { storyId: 'story-empty-2', title: '换个名字', writingMode: 'objective', memoryIds: [], requestId: 'create-empty-2' }), /请求编号冲突/);
});

test('迁移态下新建空书仍沿用既有行为，不被轻量分支挡住', async () => {
  const { call, tables } = countedService();
  const family = tables.get('families:family_owner');
  family.storyBooks = { status: 'preparing', version: 1, cursor: 0 };
  const receipt = await call('create', emptyBook('story-migrating', '迁移中的空书', 'create-migrating'));
  assert.equal(receipt.ok, true);
  assert.equal(tables.get('stories:family_owner_story-migrating').title, '迁移中的空书');
});
