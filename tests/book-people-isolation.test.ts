import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stageBookPeople, takeBookPeople } from '../miniprogram/services/bookPeopleEntry';
import { currentFamilyId } from '../miniprogram/services/cloudRoomStorage';
import { deleteMemberWithConfirm } from '../miniprogram/services/memberActions';

const { fixture } = require('./helpers/story-access-fixture.js');
const { createStoryService } = require('../cloudfunctions/storyBooks/service.js');
const { createHandlers } = require('../cloudfunctions/storyBooks/flow.js');
const { receiveTextCopy } = require('../cloudfunctions/storyBooks/copies.js');
const { resolveStoryIdentity } = require('../cloudfunctions/storyBooks/identity.js');
const { grantIdFor } = require('../cloudfunctions/storyBooks/access.js');
const core = require('../cloudfunctions/storyBooks/core.js');
const chatInterview = require('../cloudfunctions/chatInterview/index.js');
const { loadDailySources, dailyMessages } = require('../cloudfunctions/chatInterview/dailyQuestion.js');

const APP_ID = 'wx-isolation-test';

type Def = Record<string, any>;
let bookPeopleDef: Def | undefined;

async function mountBookPeople(respond: (data: Def) => any, storageScope = 'account_owner') {
  const calls: Def[] = [];
  (globalThis as any).wx = {
    hideShareMenu: () => {},
    showToast: () => {},
    showModal: ({ success }: Def) => success?.({ confirm: true }),
    getStorageSync: (key: string) => (key === 'shiguang_account_scope' ? storageScope : undefined),
    cloud: {
      callFunction: async ({ data }: Def) => {
        calls.push(structuredClone(data));
        return { result: await respond(data) };
      },
    },
  };
  if (!bookPeopleDef) {
    (globalThis as any).Component = (d: Def) => {
      bookPeopleDef = d;
    };
    await import('../miniprogram/components/book-people/book-people');
  }
  const p: Def = {
    ...bookPeopleDef!.methods,
    properties: { storyId: '', focusMemberId: '' },
    data: structuredClone(bookPeopleDef!.data),
  };
  p.setData = (v: Def) => Object.assign(p.data, v);
  return { p, calls };
}

function makeChapters(prefix: string, ch1Text: string, ch1MemIds: string[], ch2Text: string, ch2MemIds: string[]) {
  return [
    { id: `chapter-${prefix}1`, title: `${prefix}第一章`, memoryIds: ch1MemIds, content: [{ text: ch1Text }] },
    { id: `chapter-${prefix}2`, title: `${prefix}第二章`, memoryIds: ch2MemIds, content: [{ text: ch2Text }] },
  ];
}

async function setupTwoBookEnv() {
  const f = fixture();
  f.account('owner');
  f.account('friend1');
  f.account('friend2');
  // Both recipient accounts deliberately share the same displayName.
  for (const openid of ['friend1', 'friend2']) {
    const acc = [...f.tables].find(([k, v]) => k.startsWith('user_accounts:') && v.wxOpenId === openid)!;
    f.tables.set(acc[0], { ...acc[1], displayName: '同名测试', avatarText: '同' });
  }
  const ownerAcc = [...f.tables].find(([k, v]) => k.startsWith('user_accounts:') && v.wxOpenId === 'owner')!;
  f.tables.set(ownerAcc[0], { ...ownerAcc[1], displayName: '书主甲', avatarText: '主' });

  const options = {
    accessEnabled: true,
    rulesReady: true,
    invitationsEnabled: true,
    copyReceiveEnabled: true,
    sharedEditEnabled: false,
    bootstrapAppId: APP_ID,
    sharedReadFamilyIds: ['family_owner', 'family_friend1', 'family_friend2'],
    approveChapterText: async () => true,
  };
  const service = createStoryService(f.repo, options);
  const call = (who: string, action: string, input: Def = {}) =>
    service({ APPID: APP_ID, OPENID: who }, { action, ...input });

  const ownerId = await resolveStoryIdentity(f.repo, { APPID: APP_ID, OPENID: 'owner' }, { bootstrapAppId: APP_ID });
  const friend1Id = await resolveStoryIdentity(f.repo, { APPID: APP_ID, OPENID: 'friend1' }, { bootstrapAppId: APP_ID });
  const friend2Id = await resolveStoryIdentity(f.repo, { APPID: APP_ID, OPENID: 'friend2' }, { bootstrapAppId: APP_ID });

  // Owner global member directory
  f.tables.set('family_members:family_owner_owner', {
    familyId: 'family_owner', memberId: 'owner', id: 'owner', accountId: ownerId.accountId,
    name: '书主甲', relation: '自己', avatarText: '主', role: 'owner', kind: 'recording-profile',
  });
  f.tables.set('family_members:family_owner_member-alan', {
    familyId: 'family_owner', memberId: 'member-alan', id: 'member-alan',
    name: '阿岚', relation: '朋友', avatarText: '阿', role: 'contributor', kind: 'person',
  });
  f.tables.set('family_members:family_owner_member-beta', {
    familyId: 'family_owner', memberId: 'member-beta', id: 'member-beta',
    name: '乙书专人', relation: '同事', avatarText: '乙', role: 'contributor', kind: 'person',
  });
  f.tables.set('family_members:family_owner_member-mention', {
    familyId: 'family_owner', memberId: 'member-mention', id: 'member-mention',
    name: '甲书提及', relation: '邻居', avatarText: '甲', role: 'contributor', kind: 'person',
  });
  f.tables.set('family_members:family_owner_member-a2only', {
    familyId: 'family_owner', memberId: 'member-a2only', id: 'member-a2only',
    name: '甲二章秘密人', relation: '旧友', avatarText: '秘', role: 'contributor', kind: 'person',
  });
  const family = f.tables.get('families:family_owner');
  family.memberNameClaims = {
    [core.hash('阿岚')]: { name: '阿岚', memberId: 'member-alan' },
    [core.hash('乙书专人')]: { name: '乙书专人', memberId: 'member-beta' },
    [core.hash('甲书提及')]: { name: '甲书提及', memberId: 'member-mention' },
    [core.hash('甲二章秘密人')]: { name: '甲二章秘密人', memberId: 'member-a2only' },
  };
  f.tables.set('families:family_owner', family);

  // Memories with distinct book markers
  f.tables.set('memories:family_owner_mem-a1', {
    familyId: 'family_owner', frontendContributionId: 'mem-a1', id: 'mem-a1',
    authorMemberId: 'owner', relatedMemberIds: ['member-alan', 'member-mention'],
    title: '甲一回忆', text: 'ALPHA_MEM1', scope: 'personal', visibility: 'private',
    reviewStatus: 'confirmed', createdAt: '2026-12-01T00:00:00Z',
  });
  f.tables.set('memories:family_owner_mem-a2', {
    familyId: 'family_owner', frontendContributionId: 'mem-a2', id: 'mem-a2',
    authorMemberId: 'owner', relatedMemberIds: ['member-a2only'],
    title: '甲二回忆', text: 'ALPHA_MEM2', scope: 'personal', visibility: 'private',
    reviewStatus: 'confirmed', createdAt: '2026-12-02T00:00:00Z',
  });
  f.tables.set('memories:family_owner_mem-b1', {
    familyId: 'family_owner', frontendContributionId: 'mem-b1', id: 'mem-b1',
    authorMemberId: 'owner', relatedMemberIds: ['member-alan', 'member-beta'],
    title: '乙一回忆', text: 'BETA_MEM1', scope: 'personal', visibility: 'private',
    reviewStatus: 'confirmed', createdAt: '2026-12-03T00:00:00Z',
  });
  f.tables.set('memories:family_owner_mem-b2', {
    familyId: 'family_owner', frontendContributionId: 'mem-b2', id: 'mem-b2',
    authorMemberId: 'owner', relatedMemberIds: ['member-beta'],
    title: '乙二回忆', text: 'BETA_MEM2', scope: 'personal', visibility: 'private',
    reviewStatus: 'confirmed', createdAt: '2026-12-04T00:00:00Z',
  });

  // Create Book A and Book B
  await call('owner', 'create', { storyId: 'story-a', title: 'ALPHA_TITLE', writingMode: 'creative', memoryIds: ['mem-a1', 'mem-a2'], requestId: 'create-alpha-001' });
  await call('owner', 'create', { storyId: 'story-b', title: 'BETA_TITLE', writingMode: 'creative', memoryIds: ['mem-b1', 'mem-b2'], requestId: 'create-beta-001' });

  const chaptersA = makeChapters('a', 'ALPHA_CH1', ['mem-a1'], 'ALPHA_CH2', ['mem-a2']);
  const chaptersB = makeChapters('b', 'BETA_CH1', ['mem-b1'], 'BETA_CH2', ['mem-b2']);
  f.tables.get('stories:family_owner_story-a').currentRevisionId = 'revision-a';
  f.tables.get('stories:family_owner_story-b').currentRevisionId = 'revision-b';
  f.tables.set('biography_drafts:family_owner_revision-a', {
    familyId: 'family_owner', storyId: 'story-a',
    revision: { id: 'revision-a', storyId: 'story-a', draft: { title: 'ALPHA_TITLE', chapters: chaptersA, ...core.flatten(chaptersA), sourceCount: 2, generatedAt: '', generationMode: 'local-demo' } },
  });
  f.tables.set('biography_drafts:family_owner_revision-b', {
    familyId: 'family_owner', storyId: 'story-b',
    revision: { id: 'revision-b', storyId: 'story-b', draft: { title: 'BETA_TITLE', chapters: chaptersB, ...core.flatten(chaptersB), sourceCount: 2, generatedAt: '', generationMode: 'local-demo' } },
  });

  // Recipient owner member
  f.tables.set('family_members:family_friend1_owner', {
    familyId: 'family_friend1', memberId: 'owner', id: 'owner', accountId: friend1Id.accountId,
    name: '同名测试', relation: '自己', avatarText: '同', role: 'owner', kind: 'recording-profile',
  });

  return { ...f, service, call, ownerId, friend1Id, friend2Id };
}

test('same-name distinct accounts never merge or share story access', async () => {
  const f = await setupTwoBookEnv();
  const inv = await f.call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a1'],
    permissions: { read: true, forward: false, edit: false, copy: true },
    inviteeName: '亲友', relation: '朋友', autoName: true,
  });
  const accepted = await f.call('friend1', 'inviteAccept', { token: inv.token });
  assert.equal(accepted.status, 'approved');
  assert.equal(accepted.displayName, '同名测试');

  // Second account with the exact same displayName is rejected everywhere.
  await assert.rejects(f.call('friend2', 'inviteAccept', { token: inv.token }), { code: 'STORY_FORBIDDEN' });
  await assert.rejects(f.call('friend2', 'sharedRead', { familyId: 'family_owner', storyId: 'story-a' }), { code: 'STORY_FORBIDDEN' });
});

test('book-scoped bookPersonUpdate isolates name and relation per book and enforces ownership/association', async () => {
  const f = await setupTwoBookEnv();

  // Edit 阿岚 inside Book A only
  const res = await f.call('owner', 'bookPersonUpdate', {
    storyId: 'story-a', memberId: 'member-alan', name: '甲书岚姐', relation: '甲书老友',
  });
  assert.equal(res.ok, true);

  const manageA = await f.call('owner', 'inviteManage', { storyId: 'story-a', includePeople: true });
  const manageB = await f.call('owner', 'inviteManage', { storyId: 'story-b', includePeople: true });
  const globalMember = f.tables.get('family_members:family_owner_member-alan');

  assert.equal(manageA.people.find((p: Def) => p.id === 'member-alan')?.name, '甲书岚姐');
  assert.equal(manageA.people.find((p: Def) => p.id === 'member-alan')?.relation, '甲书老友');
  assert.equal(manageB.people.find((p: Def) => p.id === 'member-alan')?.name, '阿岚');
  assert.equal(manageB.people.find((p: Def) => p.id === 'member-alan')?.relation, '朋友');
  assert.equal(globalMember.name, '阿岚');
  assert.equal(globalMember.relation, '朋友');

  // Book-B-only person cannot be edited inside Book A
  await assert.rejects(
    f.call('owner', 'bookPersonUpdate', { storyId: 'story-a', memberId: 'member-beta', name: '越界改名', relation: '朋友' }),
    { code: 'MEMBER_NOT_FOUND' },
  );
  // Non-owner cannot edit Book A people (resolved in caller's own space, never owner's)
  await assert.rejects(
    f.call('friend1', 'bookPersonUpdate', { storyId: 'story-a', memberId: 'member-alan', name: '越权改名', relation: '朋友' }),
    { code: 'STORY_NOT_FOUND' },
  );

  // Global Memory Home edit does not overwrite Book A's book-scoped override
  await f.call('owner', 'memberUpdate', { memberId: 'member-alan', name: '通讯录阿岚', relation: '旧关系' });
  const manageAAfter = await f.call('owner', 'inviteManage', { storyId: 'story-a', includePeople: true });
  assert.equal(manageAAfter.people.find((p: Def) => p.id === 'member-alan')?.name, '甲书岚姐');

  // Within-book rename can use a name that exists only in Book B; same-book collision rejected
  const crossNameRes = await f.call('owner', 'bookPersonUpdate', {
    storyId: 'story-a', memberId: 'member-alan', name: '乙书专人', relation: '甲书同事',
  });
  assert.equal(crossNameRes.ok, true);
  await assert.rejects(
    f.call('owner', 'bookPersonUpdate', { storyId: 'story-a', memberId: 'member-alan', name: '甲书提及', relation: '邻居' }),
    { code: 'MEMBER_CONFLICT' },
  );

  // Inviting targetMemberId in Book A still works after renaming to a name used in Book B
  const invA = await f.call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a1'],
    targetMemberId: 'member-alan',
    permissions: { read: true, forward: false, edit: false, copy: false },
  });
  assert.ok(invA.invitationId);
  const manageAWithInv = await f.call('owner', 'inviteManage', { storyId: 'story-a', includePeople: true });
  assert.equal(manageAWithInv.invitations[0].inviteeName, '乙书专人');
});

test('web-book memberUpdate updates only that web book invitation profile and not global directory', async () => {
  const f = await setupTwoBookEnv();
  const webStoryId = 'story-web-42-' + 'b'.repeat(32);
  const invId = 'a'.repeat(64);
  f.tables.set(`story_invite_indexes:family_owner_${webStoryId}`, { ids: [invId] });
  f.tables.set(`story_invitations:${invId}`, {
    id: invId, familyId: 'family_owner', storyId: webStoryId,
    ownerPrincipalId: f.ownerId.principalId, creatorPrincipalId: f.ownerId.principalId,
    chapterIds: ['chapter-web-1'], permissions: { read: true, forward: false, edit: false, copy: true },
    inviteeName: '阿岚', relation: '朋友', targetMemberId: 'member-alan',
    status: 'approved', recipientPrincipalId: f.friend1Id.principalId, expiresAtMs: Date.now() + 86400000, applicants: [],
  });
  const res = await f.call('owner', 'bookPersonUpdate', {
    storyId: webStoryId, memberId: 'member-alan', name: '网页岚', relation: '共创伙伴',
  });
  assert.equal(res.ok, true);
  assert.equal(f.tables.get(`story_invitations:${invId}`).inviteeName, '网页岚');
  assert.equal(f.tables.get(`story_invitations:${invId}`).bookProfile.name, '网页岚');
  assert.equal(f.tables.get('family_members:family_owner_member-alan').name, '阿岚');
});

test('book-people component hides global candidates from main list and separates story characters from readers', async () => {
  const f = await setupTwoBookEnv();
  // Create a pending invitee, an active reader, and an active author
  const pendingInv = await f.call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a1'],
    inviteeName: '待接受人', relation: '亲友',
    permissions: { read: true, forward: false, edit: false, copy: false },
  });
  assert.ok(pendingInv.invitationId);

  const readerInv = await f.call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a1'],
    inviteeName: '只读朋友', relation: '同学',
    permissions: { read: true, forward: false, edit: false, copy: false },
  });
  await f.call('friend1', 'inviteAccept', { token: readerInv.token });

  const manageA = await f.call('owner', 'inviteManage', { storyId: 'story-a', includePeople: true });
  const { p, calls } = await mountBookPeople(async (data) => {
    if (data.action === 'inviteManage') return manageA;
    if (data.action === 'inviteCreate') return { invitationId: 'new-inv', token: 'tok' };
    return { ok: true };
  });
  p.onLoad({ storyId: 'story-a' });
  await p.refresh();

  // No permanent candidateRows on main list
  assert.equal(p.data.candidateRows, undefined);
  // Book-B-only person must not appear in main list, only inside invite picker candidates
  assert.equal(p.data.people.some((r: Def) => r.memberId === 'member-beta'), false);
  assert.ok(p.data.candidates.some((c: Def) => c.id === 'member-beta'));
  // Mentioned-only person & pending invitee go into storyRows, NOT readerRows
  assert.ok(p.data.storyRows.some((r: Def) => r.memberId === 'member-mention' && /尚未受邀/.test(r.label)));
  assert.ok(p.data.storyRows.some((r: Def) => r.name === '待接受人'));
  assert.equal(p.data.readerRows.some((r: Def) => r.memberId === 'member-mention'), false);
  assert.equal(p.data.readerRows.some((r: Def) => r.name === '待接受人'), false);
  assert.deepEqual(p.data.readerRows.map((r: Def) => r.name), ['只读朋友']);
  assert.deepEqual(p.data.authorRows.map((r: Def) => r.name), ['书主甲']);

  // Still invitable by explicit member ID through "邀请一位亲友 -> 从已有的人物中选择"
  p.addPerson();
  const betaIdx = p.data.candidates.findIndex((c: Def) => c.id === 'member-beta');
  p.chooseExisting({ detail: { value: String(betaIdx) } });
  assert.equal(p.data.canEditPerson, false);
  p.chooseChapters({ detail: { value: ['chapter-a1'] } });
  await p.saveAccess();
  assert.equal(calls.find((c) => c.action === 'inviteCreate')?.targetMemberId, 'member-beta');

  // Verify template removes permanent other-people block and states book-local editing
  const wxml = readFileSync('miniprogram/components/book-people/book-people.wxml', 'utf8');
  assert.equal(wxml.includes('candidateRows'), false);
  assert.equal(wxml.includes('其他亲友'), false);
  assert.equal(wxml.includes('其他故事中也会同步更新'), false);
  assert.match(wxml, /只修改在本书中的称呼和关系/);
  assert.match(wxml, /故事人物/);
});

test('retained copy sourcePeople, stageBookPeople first paint, and isCopyView stay strictly inside granted Book A scope', async () => {
  const f = await setupTwoBookEnv();
  // Set Book A profile for 阿岚 first
  await f.call('owner', 'bookPersonUpdate', {
    storyId: 'story-a', memberId: 'member-alan', name: '甲书岚姐', relation: '甲书老友',
  });
  // Share Book A chapter-a1 only (copy:true) to friend1
  const invA = await f.call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a1'],
    permissions: { read: true, forward: false, edit: false, copy: true },
    inviteeName: '同名测试', relation: '朋友',
  });
  await f.call('friend1', 'inviteAccept', { token: invA.token });

  // Also send an UNACCEPTED Book B invite
  await f.call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-b', chapterIds: ['chapter-b1'],
    permissions: { read: true, forward: false, edit: false, copy: true },
    inviteeName: '乙书读者', relation: '朋友',
  });

  // friend1 reads Book A (only ch1 + ALPHA_MEM1), rejected on ch2 & Book B; feed only lists Book A
  const readA = await f.call('friend1', 'sharedRead', { familyId: 'family_owner', storyId: 'story-a' });
  assert.deepEqual(readA.chapters.map((c: Def) => c.id), ['chapter-a1']);
  await assert.rejects(f.call('friend1', 'sharedRead', { familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a2'] }), { code: 'STORY_FORBIDDEN' });
  await assert.rejects(f.call('friend1', 'sharedRead', { familyId: 'family_owner', storyId: 'story-b' }), { code: 'STORY_FORBIDDEN' });
  const feed = await f.call('friend1', 'friendLetters', { includeBooks: true });
  assert.deepEqual(feed.sharedBooks.map((b: Def) => b.storyId), ['story-a']);

  // friend1 keeps retained copy of Book A chapter-a1
  const copied = await receiveTextCopy(f.repo, f.friend1Id, {
    sourceFamilyId: 'family_owner', sourceStoryId: 'story-a', sourceRevisionId: 'revision-a',
    chapterIds: ['chapter-a1'], requestId: 'copy-alpha-ch1',
    target: { mode: 'new', storyId: 'story-copy-a', title: '甲副本' },
  }, { approveText: async () => true });
  assert.equal(copied.storyId, 'story-copy-a');

  // Owner edits 阿岚 in Book B! Must NOT leak into friend1's Book A copy.
  await f.call('owner', 'bookPersonUpdate', {
    storyId: 'story-b', memberId: 'member-alan', name: '乙书新名', relation: '乙书新关系',
  });

  const friendState = await createHandlers(f.repo).state(f.friend1Id, { view: 'home' });
  const copyStory = friendState.stories.find((s: Def) => s.id === 'story-copy-a');
  const sourceNames = (copyStory.sourcePeople || []).map((p: Def) => p.name);
  assert.ok(sourceNames.includes('甲书岚姐'), `expected Book A profile in ${JSON.stringify(sourceNames)}`);
  assert.ok(sourceNames.includes('甲书提及'));
  assert.equal(sourceNames.includes('乙书新名'), false);
  assert.equal(sourceNames.includes('乙书专人'), false);
  assert.equal(sourceNames.includes('甲二章秘密人'), false);

  // Compare first-paint (stageBookPeople) vs official inviteManage(isCopyView)
  const { p } = await mountBookPeople(async (data) => {
    if (data.action === 'inviteManage') return f.call('friend1', 'inviteManage', data);
    return { ok: true };
  }, 'account_friend1');
  // Seed cachedAccountScope() via getOpenId mock
  const origCall = (globalThis as any).wx.cloud.callFunction;
  (globalThis as any).wx.cloud.callFunction = async (req: Def) =>
    req.name === 'getOpenId' ? { result: { openid: 'friend1', account: { primaryFamilyId: 'family_friend1' } } } : origCall(req);
  await currentFamilyId();
  stageBookPeople(friendState as any, 'story-copy-a');
  p.onLoad({ storyId: 'story-copy-a' });
  const firstAuthor = p.data.authorRows.map((r: Def) => r.name);
  const firstReader = p.data.readerRows.map((r: Def) => r.name);
  const firstStory = p.data.storyRows.map((r: Def) => `${r.name}:${r.relation}`);
  assert.equal(p.data.isCopyView, true);

  await p.refresh();
  assert.equal(p.data.isCopyView, true);
  assert.deepEqual(p.data.authorRows.map((r: Def) => r.name), firstAuthor);
  assert.deepEqual(p.data.readerRows.map((r: Def) => r.name), firstReader);
  assert.deepEqual(p.data.storyRows.map((r: Def) => `${r.name}:${r.relation}`), firstStory);
  assert.equal(p.data.readerRows.length, 0);

  // Tapping read-only story character in copy view does not open detail
  p.openPerson({ currentTarget: { dataset: { key: p.data.storyRows[0].key } } });
  assert.equal(p.data.detail, false);

  // Revoke Book A grant: sourcePeople stripped and copy inviteManage fails closed; copy manuscript stays
  await f.call('owner', 'inviteRevoke', { familyId: 'family_owner', storyId: 'story-a', invitationId: invA.invitationId });
  const afterRevoke = await createHandlers(f.repo).state(f.friend1Id, { view: 'home' });
  const copyAfterRevoke = afterRevoke.stories.find((s: Def) => s.id === 'story-copy-a');
  assert.equal(copyAfterRevoke.sourcePeople, undefined);
  assert.equal(copyAfterRevoke.sourcePeopleCount, undefined);
  assert.ok(afterRevoke.manuscriptRevisions.some((r: Def) => r.storyId === 'story-copy-a'));
  await assert.rejects(f.call('friend1', 'inviteManage', { storyId: 'story-copy-a', includePeople: true }), { code: 'STORY_FORBIDDEN' });
});

test('dual-book grants, prefs, revocation, and global memberDelete remain independent', async () => {
  const f = await setupTwoBookEnv();
  const invA = await f.call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a1'],
    permissions: { read: true, forward: false, edit: false, copy: true },
    inviteeName: '阿岚', relation: '朋友', targetMemberId: 'member-alan',
  });
  const invB = await f.call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-b', chapterIds: ['chapter-b1'],
    permissions: { read: true, forward: false, edit: false, copy: false },
    inviteeName: '阿岚', relation: '朋友', targetMemberId: 'member-alan',
  });
  await f.call('friend1', 'inviteAccept', { token: invA.token });
  await f.call('friend1', 'inviteAccept', { token: invB.token });

  // Independently set prefs on Book A vs Book B
  await f.call('friend1', 'inviteSetPrefs', { familyId: 'family_owner', storyId: 'story-a', prefs: { push: 'auto', receive: false } });
  await f.call('friend1', 'inviteSetPrefs', { familyId: 'family_owner', storyId: 'story-b', prefs: { push: 'ask', receive: true } });

  const readA = await f.call('friend1', 'sharedRead', { familyId: 'family_owner', storyId: 'story-a' });
  const readB = await f.call('friend1', 'sharedRead', { familyId: 'family_owner', storyId: 'story-b' });
  assert.deepEqual(readA.myPrefs, { push: 'auto', receive: false });
  assert.deepEqual(readB.myPrefs, { push: 'ask', receive: true });

  // Revoke Book A -> Book B remains readable with its own prefs
  await f.call('owner', 'inviteRevoke', { familyId: 'family_owner', storyId: 'story-a', invitationId: invA.invitationId });
  await assert.rejects(f.call('friend1', 'sharedRead', { familyId: 'family_owner', storyId: 'story-a' }), { code: 'STORY_FORBIDDEN' });
  const feed = await f.call('friend1', 'friendLetters', { includeBooks: true });
  assert.deepEqual(feed.sharedBooks.map((b: Def) => b.storyId), ['story-b']);
  assert.deepEqual((await f.call('friend1', 'sharedRead', { familyId: 'family_owner', storyId: 'story-b' })).myPrefs, { push: 'ask', receive: true });

  // Global memberDelete does not revoke active Book B grant; UI confirmation explains that
  await f.call('owner', 'memberDelete', { memberId: 'member-alan' });
  assert.equal((await f.call('friend1', 'sharedRead', { familyId: 'family_owner', storyId: 'story-b' })).story.id, 'story-b');
  await f.call('owner', 'inviteRevoke', { familyId: 'family_owner', storyId: 'story-b', invitationId: invB.invitationId });
  await assert.rejects(f.call('friend1', 'sharedRead', { familyId: 'family_owner', storyId: 'story-b' }), { code: 'STORY_FORBIDDEN' });

  let modalContent = '';
  (globalThis as any).wx = {
    showModal: (o: Def) => { modalContent = o.content; o.success?.({ confirm: false }); },
  };
  await deleteMemberWithConfirm({ id: 'member-alan', name: '阿岚', relation: '朋友', avatarText: '阿', role: 'contributor', kind: 'person' }, {} as any);
  assert.match(modalContent, /不会自动撤销|阅读权限/);
});

test('rapid book switch, late response, failed refresh, and account switch never leak previous book people', async () => {
  const resolvers = new Map<string, (v: any) => void>();
  const { p, calls } = await mountBookPeople((data) => new Promise((resolve) => {
    resolvers.set(`${data.storyId}:${calls.length}`, resolve);
  }), 'account_owner');

  p.onLoad({ storyId: 'story-a' });
  const refreshA = p.refresh();
  // Immediately switch to story-b (no staged cache)
  p.onLoad({ storyId: 'story-b' });
  assert.equal(p.data.familyId, '');
  assert.deepEqual(p.data.people, []);
  const refreshB = p.refresh();
  assert.equal(calls[1].familyId, undefined);

  // Late response from story-a arrives first -> ignored
  resolvers.get('story-a:1')!({
    bookPeople: true, familyId: 'family_a', copyAvailable: true,
    story: { id: 'story-a', title: '甲书' }, chapters: [], invitations: [],
    people: [{ id: 'p-a', name: '甲书人物', relation: '朋友', avatarText: '甲', isOwner: false }],
    availablePeople: [],
  });
  await refreshA;
  assert.equal(p.data.people.length, 0);

  // Now story-b resolves
  resolvers.get('story-b:2')!({
    bookPeople: true, familyId: 'family_b', copyAvailable: true,
    story: { id: 'story-b', title: '乙书' }, chapters: [], invitations: [],
    people: [{ id: 'p-b', name: '乙书人物', relation: '同事', avatarText: '乙', isOwner: false }],
    availablePeople: [],
  });
  await refreshB;
  assert.deepEqual(p.data.people.map((r: Def) => r.name), ['乙书人物']);

  // Failing refresh clears all row lists
  const failing = await mountBookPeople(() => Promise.reject(new Error('network down')), 'account_owner');
  stageBookPeople({
    roomName: '', protagonistName: '',
    members: [{ id: 'owner', name: '书主', relation: '自己', avatarText: '主', role: 'owner', kind: 'recording-profile' }],
    contributions: [],
    stories: [{ id: 'story-a', familyId: 'family_a', title: '甲书', protagonistMemberIds: ['owner'], memoryIds: [], createdAt: '', updatedAt: '' }],
  } as any, 'story-a');
  failing.p.onLoad({ storyId: 'story-a' });
  assert.equal(failing.p.data.authorRows.length, 1);
  await failing.p.refresh();
  assert.deepEqual(failing.p.data.authorRows, []);
  assert.deepEqual(failing.p.data.readerRows, []);
  assert.deepEqual(failing.p.data.storyRows, []);
  assert.deepEqual(failing.p.data.people, []);

  // Expired staged entry is rejected by takeBookPeople
  stageBookPeople({
    roomName: '', protagonistName: '',
    members: [{ id: 'owner', name: '书主', relation: '自己', avatarText: '主', role: 'owner', kind: 'recording-profile' }],
    contributions: [],
    stories: [{ id: 'story-a', familyId: 'family_a', title: '甲书', protagonistMemberIds: ['owner'], memoryIds: [], createdAt: '', updatedAt: '' }],
  } as any, 'story-a');
  const origNow = Date.now;
  try {
    Date.now = () => origNow() + 31_000;
    assert.equal(takeBookPeople('story-a'), undefined);
  } finally {
    Date.now = origNow;
  }
});

test('chatInterview two-book context keeps Book A and Book B markers isolated', async () => {
  const docs: Record<string, any> = {
    'stories/family_owner_story-a': { familyId: 'family_owner', id: 'story-a', title: '甲书', writingMode: 'creative', memoryIds: ['m-a'], currentRevisionId: 'rev-a' },
    'stories/family_owner_story-b': { familyId: 'family_owner', id: 'story-b', title: '乙书', writingMode: 'creative', memoryIds: ['m-b'], currentRevisionId: 'rev-b' },
    'biography_drafts/family_owner_rev-a': { familyId: 'family_owner', revision: { storyId: 'story-a', draft: { chapters: [{ title: '甲章', content: [{ text: 'ALPHA_AI_MARK 正文' }] }] } } },
    'biography_drafts/family_owner_rev-b': { familyId: 'family_owner', revision: { storyId: 'story-b', draft: { chapters: [{ title: '乙章', content: [{ text: 'BETA_AI_MARK 正文' }] }] } } },
    'memories/family_owner_m-a': { familyId: 'family_owner', scope: 'personal', text: 'ALPHA_AI_MEM' },
    'memories/family_owner_m-b': { familyId: 'family_owner', scope: 'personal', text: 'BETA_AI_MEM' },
  };
  const db = {
    command: { in: (ids: string[]) => ids },
    collection: (name: string) => ({
      doc: (id: string) => ({ get: async () => ({ data: docs[`${name}/${id}`] }) }),
      where: (query: Def) => {
        const makeResult = async () => {
          if (Array.isArray(query._id)) {
            return { data: query._id.map((id: string) => docs[`${name}/${id}`] && { _id: id, ...docs[`${name}/${id}`] }).filter(Boolean) };
          }
          return {
            data: Object.entries(docs)
              .filter(([k, v]) => k.startsWith(`${name}/`) && (!query.familyId || v.familyId === query.familyId))
              .map(([k, v]) => ({ _id: k.slice(name.length + 1), ...v })),
          };
        };
        const q: Def = {
          orderBy: () => q,
          skip: (n: number) => (n > 0 ? { limit: () => ({ get: async () => ({ data: [] }) }) } : q),
          limit: () => ({ get: makeResult }),
          get: makeResult,
        };
        return q;
      },
    }),
  };
  const cloud = { getWXContext: () => ({ OPENID: 'owner' }), database: () => db };

  // 1) Daily question sources
  const dailyA = await loadDailySources(db, { familyId: 'family_owner' }, { storyId: 'story-a' });
  const dailyPromptA = JSON.stringify(dailyMessages(dailyA, [], []));
  assert.match(dailyPromptA, /ALPHA_AI_MARK/);
  assert.match(dailyPromptA, /ALPHA_AI_MEM/);
  assert.equal(dailyPromptA.includes('BETA_AI_MARK'), false);
  assert.equal(dailyPromptA.includes('BETA_AI_MEM'), false);

  // 2) Story interview context
  const ctxA = await chatInterview._test.loadStoryContext({ storyId: 'story-a' }, cloud, { familyId: 'family_owner' });
  assert.match(ctxA, /ALPHA_AI_MARK/);
  assert.match(ctxA, /ALPHA_AI_MEM/);
  assert.equal(ctxA.includes('BETA_AI_MARK'), false);
  assert.equal(ctxA.includes('BETA_AI_MEM'), false);
});

// ==================== Round-2 Regression Tests ====================

async function capturePageDef(modulePath: string) {
  let captured: Def | undefined;
  const prior = (globalThis as any).Page;
  (globalThis as any).Page = (d: Def) => { captured = d; };
  try {
    await import(modulePath);
  } finally {
    (globalThis as any).Page = prior;
  }
  assert.ok(captured, `Page() was not called by ${modulePath}`);
  return captured;
}

async function setupRound2SameNameEnv() {
  const f = await setupTwoBookEnv();
  // Create shared-friend (阿岚, bound to friend1) and other-friend (阿远, bound to friend2)
  f.tables.set('family_members:family_owner_shared-friend', {
    familyId: 'family_owner', memberId: 'shared-friend', id: 'shared-friend',
    accountId: f.friend1Id.accountId, name: '阿岚', relation: '朋友', avatarText: '阿',
    role: 'contributor', kind: 'person',
  });
  f.tables.set('family_members:family_owner_other-friend', {
    familyId: 'family_owner', memberId: 'other-friend', id: 'other-friend',
    accountId: f.friend2Id.accountId, name: '阿远', relation: '同事', avatarText: '远',
    role: 'contributor', kind: 'person',
  });
  const family = f.tables.get('families:family_owner');
  family.memberNameClaims = {
    ...(family.memberNameClaims || {}),
    [core.hash('阿岚')]: { name: '阿岚', memberId: 'shared-friend' },
    [core.hash('阿远')]: { name: '阿远', memberId: 'other-friend' },
  };
  f.tables.set('families:family_owner', family);
  f.tables.get('stories:family_owner_story-a').protagonistMemberIds = ['shared-friend'];
  f.tables.get('stories:family_owner_story-b').protagonistMemberIds = ['shared-friend', 'other-friend'];

  // Rename shared-friend to 阿远 ONLY inside Book A!
  const storyA = f.tables.get('stories:family_owner_story-a');
  storyA.peopleProfiles = { 'shared-friend': { name: '阿远', relation: '甲书老友', avatarText: '远' } };
  f.tables.set('stories:family_owner_story-a', storyA);
  return f;
}

test('round2-1: same-name text-only inviteCreate/invitePrepare block ambiguity; explicit targetMemberId resends only to chosen person', async () => {
  const f = await setupRound2SameNameEnv();
  const optionsWithExport = {
    accessEnabled: true, rulesReady: true, invitationsEnabled: true, copyReceiveEnabled: true,
    sharedEditEnabled: false, bootstrapAppId: APP_ID,
    sharedReadFamilyIds: ['family_owner', 'family_friend1', 'family_friend2'],
    approveChapterText: async () => true, approveShareCard: async () => true,
    signMedia: async () => 'https://example.test/cover.png',
    inviteCode: async () => Buffer.from('qr'),
  };
  const service = createStoryService(f.repo, optionsWithExport);
  const call = (who: string, action: string, input: Def = {}) =>
    service({ APPID: APP_ID, OPENID: who }, { action, ...input });

  // Give other-friend (friend2) an active grant in Book A with distinct chapters & prefs
  const otherInv = await call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a2'],
    permissions: { read: true, forward: false, edit: false, copy: false },
    targetMemberId: 'other-friend',
  });
  await call('friend2', 'inviteAccept', { token: otherInv.token });
  await call('friend2', 'inviteSetPrefs', {
    familyId: 'family_owner', storyId: 'story-a', prefs: { push: 'auto', receive: false },
  });
  const otherGrantKey = `story_grants:${grantIdFor('family_owner', 'story-a', f.friend2Id.principalId)}`;
  const otherGrantBefore = structuredClone(f.tables.get(otherGrantKey));
  const otherInvBefore = structuredClone(f.tables.get(`story_invitations:${otherInv.invitationId}`));

  const invCountBefore = [...f.tables.keys()].filter(k => k.startsWith('story_invitations:')).length;

  // (a) Text-only resend with '阿远' MUST reject with STORY_INVITEE_AMBIGUOUS and create nothing
  await assert.rejects(
    call('owner', 'inviteCreate', {
      familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a1'],
      permissions: { read: true, forward: false, edit: false, copy: true },
      inviteeName: '阿远', renewPending: true, resendAccepted: true,
    }),
    (err: any) => {
      assert.equal(err.code, 'STORY_INVITEE_AMBIGUOUS');
      assert.ok(Array.isArray(err.candidates) && err.candidates.length === 2);
      const shared = err.candidates.find((c: Def) => c.memberId === 'shared-friend');
      const other = err.candidates.find((c: Def) => c.memberId === 'other-friend');
      assert.ok(shared && shared.globalName === '阿岚' && shared.inBook === true);
      assert.ok(other && other.globalName === '阿远');
      return true;
    },
  );
  assert.equal([...f.tables.keys()].filter(k => k.startsWith('story_invitations:')).length, invCountBefore);
  assert.deepEqual(f.tables.get(otherGrantKey), otherGrantBefore);

  // (b) Text-only invitePrepare with '阿远' MUST reject with STORY_INVITEE_AMBIGUOUS
  const preview = await call('owner', 'bookExportPreview', {
    storyId: 'story-a', revisionId: 'revision-a', expectedVersion: 1,
    scope: 'chapters', chapterIds: ['chapter-a1'],
  });
  const selection = {
    storyId: 'story-a', revisionId: 'revision-a', expectedVersion: 1,
    scope: 'chapters', chapterIds: ['chapter-a1'],
  };
  await assert.rejects(
    call('owner', 'invitePrepare', {
      selection: { ...selection, descriptorId: preview.descriptor.id },
      expectedAccountScope: JSON.stringify(['owner', 'family_owner']),
      inviteeName: '阿远',
    }),
    { code: 'STORY_INVITEE_AMBIGUOUS' },
  );
  assert.equal([...f.tables.keys()].filter(k => k.startsWith('story_invitations:')).length, invCountBefore);

  // Passing explicit targetMemberId: 'shared-friend' succeeds and targets shared-friend ONLY
  const prepared = await call('owner', 'invitePrepare', {
    selection: { ...selection, descriptorId: preview.descriptor.id },
    expectedAccountScope: JSON.stringify(['owner', 'family_owner']),
    inviteeName: '阿远',
    targetMemberId: 'shared-friend',
  });
  assert.equal(f.tables.get(`story_invitations:${prepared.invitationId}`).targetMemberId, 'shared-friend');
  await assert.rejects(call('friend2', 'inviteAccept', { token: prepared.token }), { code: 'STORY_FORBIDDEN' });
  assert.equal((await call('friend1', 'inviteAccept', { token: prepared.token })).status, 'approved');

  // (c) Resend with explicit targetMemberId updates ONLY shared-friend; other-friend grant & prefs stay untouched
  const resent = await call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a1', 'chapter-a2'],
    permissions: { read: true, forward: false, edit: false, copy: true },
    inviteeName: '阿远', targetMemberId: 'shared-friend', renewPending: true, resendAccepted: true,
  });
  assert.equal(f.tables.get(`story_invitations:${resent.invitationId}`).targetMemberId, 'shared-friend');
  assert.deepEqual(f.tables.get(otherGrantKey), otherGrantBefore);
  assert.deepEqual(f.tables.get(`story_invitations:${otherInv.invitationId}`), otherInvBefore);

  // Revoke shared-friend and re-invite with explicit targetMemberId: only friend1 can accept
  await call('owner', 'inviteRevoke', {
    familyId: 'family_owner', storyId: 'story-a', invitationId: resent.invitationId,
  });
  const reinvited = await call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a1'],
    permissions: { read: true, forward: false, edit: false, copy: true },
    inviteeName: '阿远', targetMemberId: 'shared-friend', renewPending: true, resendAccepted: true,
  });
  assert.equal(f.tables.get(`story_invitations:${reinvited.invitationId}`).targetMemberId, 'shared-friend');
  await assert.rejects(call('friend2', 'inviteAccept', { token: reinvited.token }), { code: 'STORY_FORBIDDEN' });
  assert.equal((await call('friend1', 'inviteAccept', { token: reinvited.token })).status, 'approved');
  assert.deepEqual(f.tables.get(otherGrantKey), otherGrantBefore);
});

test('round2-1b: invite, social, send, and book-people pages pause on same-name ambiguity and target the selected member', async () => {
  const f = await setupRound2SameNameEnv();
  const service = createStoryService(f.repo, {
    accessEnabled: true, rulesReady: true, invitationsEnabled: true, copyReceiveEnabled: true,
    sharedEditEnabled: false, bootstrapAppId: APP_ID,
    sharedReadFamilyIds: ['family_owner', 'family_friend1', 'family_friend2'],
    approveChapterText: async () => true, approveShareCard: async () => true,
    signMedia: async () => 'https://example.test/cover.png',
    inviteCode: async () => Buffer.from('qr'),
  });
  const ownerCall = async (req: Def) => {
    const res = await service({ APPID: APP_ID, OPENID: 'owner' }, req);
    return { result: res };
  };
  let actionSheetPick = -1;
  const installWx = () => {
    (globalThis as any).wx = {
      env: { USER_DATA_PATH: '/tmp/shiguang-test' },
      hideShareMenu: () => {},
      showToast: () => {},
      showModal: ({ success }: Def) => success?.({ confirm: true }),
      showActionSheet: ({ itemList, success, fail }: Def) => {
        if (actionSheetPick >= 0 && actionSheetPick < itemList.length) success({ tapIndex: actionSheetPick });
        else fail?.({ errMsg: 'cancel' });
      },
      getFileSystemManager: () => ({ writeFile: ({ success }: Def) => success?.() }),
      cloud: {
        callFunction: async ({ data }: Def) => {
          try {
            return await ownerCall(data);
          } catch (error: any) {
            return {
              result: {
                error: 'STORY_BOOK_ERROR',
                code: error.code || 'STORY_BOOK_ERROR',
                message: error.message,
                ...(Array.isArray(error.candidates) ? { candidates: error.candidates } : {}),
              },
            };
          }
        },
      },
    };
  };
  installWx();

  // 1) Legacy invite/index.ts page
  const inviteDef = await capturePageDef('../miniprogram/packages/story-sharing/pages/invite/index');
  const invitePage: Def = { ...inviteDef, data: structuredClone(inviteDef.data) };
  invitePage.setData = (v: Def) => Object.assign(invitePage.data, v);
  invitePage.onLoad({ storyId: 'story-a' });
  invitePage.familyId = 'family_owner';
  invitePage.hidden = false;
  invitePage.data.available = true;
  invitePage.data.inviteeName = '阿远';
  invitePage.data.chapters = [{ id: 'chapter-a1', title: 'a第一章', checked: true }];
  const invCount0 = [...f.tables.keys()].filter(k => k.startsWith('story_invitations:')).length;
  actionSheetPick = -1; // user cancels first
  await invitePage.create();
  assert.equal(invitePage.data.shareReady, false);
  assert.equal([...f.tables.keys()].filter(k => k.startsWith('story_invitations:')).length, invCount0);
  // Now user picks shared-friend (index 0) and retries create
  actionSheetPick = 0;
  await invitePage.create();
  assert.equal(invitePage.targetMemberId, 'shared-friend');
  await invitePage.create();
  assert.equal(invitePage.data.shareReady, true);
  const createdInv = [...f.tables.entries()].find(([k, v]) => k.startsWith('story_invitations:') && v.targetMemberId === 'shared-friend');
  assert.ok(createdInv);
  // Revoke it so subsequent pages start clean
  await service({ APPID: APP_ID, OPENID: 'owner' }, { action: 'inviteRevoke', familyId: 'family_owner', storyId: 'story-a', invitationId: createdInv[0].slice('story_invitations:'.length) });

  // 2) Unified send/index.ts page (private + public tracks)
  const sendDef = await capturePageDef('../miniprogram/packages/story-sharing/pages/send/index');
  const sendPage: Def = { ...sendDef, data: structuredClone(sendDef.data) };
  sendPage.setData = (v: Def) => Object.assign(sendPage.data, v);
  sendPage.onLoad({ storyId: 'story-a', revisionId: 'revision-a', version: '1', sourceView: 'chapter', chapterId: 'chapter-a1' });
  sendPage.hidden = false;
  sendPage.familyId = 'family_owner';
  sendPage.authorInviteAvailable = true;
  sendPage.snapshot = { storyId: 'story-a', revisionId: 'revision-a', version: 1, title: 'ALPHA_TITLE', accountScope: 'owner', coverImageId: '', chapters: [{ id: 'chapter-a1', title: 'a第一章', text: 'ALPHA_CH1', characterCount: 9 }] };
  sendPage.data.mode = 'invite';
  sendPage.data.track = 'public';
  sendPage.data.scope = 'chapters';
  sendPage.data.chapters = [{ id: 'chapter-a1', title: 'a第一章', text: 'ALPHA_CH1', characterCount: 9, checked: true }];
  sendPage.data.inviteeName = '阿远';
  await sendPage.prepareInvitation();
  assert.equal(sendPage.data.shareReady, false);
  assert.match(sendPage.data.inviteNotice, /公开邀请不绑定指定亲友/);
  sendPage.chooseTrack({ currentTarget: { dataset: { track: 'private' } } });
  actionSheetPick = 0;
  await sendPage.prepareInvitation();
  assert.equal(sendPage.data.shareReady, false);
  assert.equal(sendPage.targetMemberId, 'shared-friend');
  await sendPage.prepareInvitation();
  assert.equal(sendPage.data.shareReady, true);
  // Verify the newly created invitation in DB belongs to shared-friend and rejects friend2
  const sendInvEntry = [...f.tables.entries()].find(([k, v]) => k.startsWith('story_invitations:') && v.status === 'pending' && v.targetMemberId === 'shared-friend');
  assert.ok(sendInvEntry);
  await service({ APPID: APP_ID, OPENID: 'owner' }, { action: 'inviteRevoke', familyId: 'family_owner', storyId: 'story-a', invitationId: sendInvEntry[0].slice('story_invitations:'.length) });

  // 3) social/index.ts page (prepare branch & legacy create branch)
  const socialDef = await capturePageDef('../miniprogram/packages/story-sharing/pages/social/index');
  const socialPage: Def = { ...socialDef, data: structuredClone(socialDef.data) };
  socialPage.setData = (v: Def) => Object.assign(socialPage.data, v);
  socialPage.onLoad({ storyId: 'story-a', revisionId: 'revision-a', version: '1', destination: 'family' });
  socialPage.hidden = false;
  socialPage.preparedInvitationAvailable = true;
  socialPage.snapshot = { storyId: 'story-a', revisionId: 'revision-a', version: 1, title: 'ALPHA_TITLE', accountScope: JSON.stringify(['owner', 'family_owner']), coverImageId: '', chapters: [{ id: 'chapter-a1', title: 'a第一章', text: 'ALPHA_CH1', characterCount: 9 }] };
  const previewSocial = await service({ APPID: APP_ID, OPENID: 'owner' }, { action: 'bookExportPreview', storyId: 'story-a', revisionId: 'revision-a', expectedVersion: 1, scope: 'chapters', chapterIds: ['chapter-a1'] });
  socialPage.exportSelection = { storyId: 'story-a', revisionId: 'revision-a', expectedVersion: 1, scope: 'chapters', chapterIds: ['chapter-a1'] };
  socialPage.descriptor = { id: previewSocial.descriptor.id, chapters: socialPage.snapshot.chapters };
  Object.assign(socialPage.data, { destination: 'family', preview: true, scope: 'chapters', familyInviteAvailable: true, inviteeName: '阿远', chapters: [{ id: 'chapter-a1', title: 'a第一章', text: 'ALPHA_CH1', characterCount: 9, checked: true }] });
  actionSheetPick = 0;
  await socialPage.prepareFamilyInvitation();
  assert.equal(socialPage.data.familyShareReady, false);
  assert.equal(socialPage.targetMemberId, 'shared-friend');
  await socialPage.prepareFamilyInvitation();
  assert.equal(socialPage.data.familyShareReady, true);
  const socialInvEntry = [...f.tables.entries()].find(([k, v]) => k.startsWith('story_invitations:') && v.status === 'pending' && v.targetMemberId === 'shared-friend');
  assert.ok(socialInvEntry);
  await service({ APPID: APP_ID, OPENID: 'owner' }, { action: 'inviteRevoke', familyId: 'family_owner', storyId: 'story-a', invitationId: socialInvEntry[0].slice('story_invitations:'.length) });

  // 4) book-people.ts component relies on server disambiguation without client-side target guessing
  const manageA = await service({ APPID: APP_ID, OPENID: 'owner' }, { action: 'inviteManage', storyId: 'story-a', includePeople: true });
  const bpCalls: Def[] = [];
  const { p } = await mountBookPeople(async (data) => {
    bpCalls.push(data);
    if (data.action === 'inviteManage') return manageA;
    try {
      return await service({ APPID: APP_ID, OPENID: 'owner' }, data);
    } catch (error: any) {
      return { error: 'STORY_BOOK_ERROR', code: error.code, message: error.message, ...(Array.isArray(error.candidates) ? { candidates: error.candidates } : {}) };
    }
  });
  (globalThis as any).wx.showActionSheet = ({ success }: Def) => success({ tapIndex: 0 });
  const invCountBeforeBp = [...f.tables.keys()].filter(k => k.startsWith('story_invitations:')).length;
  p.onLoad({ storyId: 'story-a' });
  await p.refresh();
  p.addPerson();
  p.enterName({ detail: { value: '阿远' } });
  p.chooseChapters({ detail: { value: ['chapter-a1'] } });
  await p.saveAccess();
  const bpInvCall = bpCalls.find(c => c.action === 'inviteCreate');
  assert.ok(bpInvCall);
  assert.equal(bpInvCall.targetMemberId, undefined);
  assert.equal(bpInvCall.resolveUniqueByName, true);
  assert.equal([...f.tables.keys()].filter(k => k.startsWith('story_invitations:')).length, invCountBeforeBp);
  // ActionSheet refreshed and opened exact person with busy cleared
  assert.equal(p.data.busy, false);
  assert.equal(p.data.memberId, 'shared-friend');
  assert.equal(p.data.isNew, false);
});

test('round2-2: explicit name 亲友 in a book never overwrites global family_members or memberNameClaims on accept', async () => {
  const f = await setupTwoBookEnv();
  // Give friend1 a distinct real WeChat displayName
  const f1Acc = [...f.tables].find(([, v]) => v.accountId === f.friend1Id.accountId)!;
  f.tables.set(f1Acc[0], { ...f1Acc[1], displayName: '收件人的微信称呼', avatarText: '收' });
  const f2Acc = [...f.tables].find(([, v]) => v.accountId === f.friend2Id.accountId)!;
  f.tables.set(f2Acc[0], { ...f2Acc[1], displayName: '另一位收件人', avatarText: '另' });

  // Rename member-alan to '亲友' ONLY inside Book A
  await f.call('owner', 'bookPersonUpdate', {
    storyId: 'story-a', memberId: 'member-alan', name: '亲友', relation: '甲书好友',
  });
  const globalBefore = structuredClone(f.tables.get('family_members:family_owner_member-alan'));
  const claimsBefore = structuredClone(f.tables.get('families:family_owner').memberNameClaims);

  const inv = await f.call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a1'],
    permissions: { read: true, forward: false, edit: false, copy: false },
    targetMemberId: 'member-alan',
  });
  const accepted = await f.call('friend1', 'inviteAccept', { token: inv.token });
  assert.equal(accepted.status, 'approved');
  assert.equal(accepted.displayName, '亲友');

  // Account binding MUST succeed while global name/relation/avatarText/claims stay untouched
  const globalAfter = f.tables.get('family_members:family_owner_member-alan');
  assert.equal(globalAfter.accountId, f.friend1Id.accountId);
  assert.equal(globalAfter.name, globalBefore.name);
  assert.equal(globalAfter.relation, globalBefore.relation);
  assert.equal(globalAfter.avatarText, globalBefore.avatarText);
  assert.deepEqual(f.tables.get('families:family_owner').memberNameClaims, claimsBefore);

  // Book A still shows '亲友'; Book B still shows '阿岚'
  const manageA = await f.call('owner', 'inviteManage', { storyId: 'story-a', includePeople: true });
  const manageB = await f.call('owner', 'inviteManage', { storyId: 'story-b', includePeople: true });
  assert.equal(manageA.people.find((p: Def) => p.id === 'member-alan')?.name, '亲友');
  assert.equal(manageB.people.find((p: Def) => p.id === 'member-alan')?.name, '阿岚');

  // Brand-new invite in Book B (where '亲友' is not taken) where owner EXPLICITLY typed '亲友' (autoName omitted/false) keeps '亲友'
  const explicitInv = await f.call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-b', chapterIds: ['chapter-b1'],
    permissions: { read: true, forward: false, edit: false, copy: false },
    inviteeName: '亲友', relation: '朋友',
  });
  const explicitAcc = await f.call('friend2', 'inviteAccept', { token: explicitInv.token });
  assert.equal(explicitAcc.displayName, '亲友');
  const explicitMemberId = 'wx_' + explicitInv.invitationId.slice(0, 24);
  assert.equal(f.tables.get(`family_members:family_owner_${explicitMemberId}`).name, '亲友');
  assert.equal(f.tables.get(`family_members:family_owner_${explicitMemberId}`).accountId, f.friend2Id.accountId);

  // Brand-new invite with autoName: true adopts recipient displayName cleanly
  const f3 = f.account('friend3');
  const f3Acc = [...f.tables].find(([, v]) => v.accountId === f3.accountId)!;
  f.tables.set(f3Acc[0], { ...f3Acc[1], displayName: '自动同步昵称', avatarText: '自' });
  const autoInv = await f.call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-b', chapterIds: ['chapter-b1'],
    permissions: { read: true, forward: false, edit: false, copy: false },
    inviteeName: '亲友', autoName: true,
  });
  const autoAcc = await f.call('friend3', 'inviteAccept', { token: autoInv.token });
  assert.equal(autoAcc.displayName, '自动同步昵称');
});

test('round2-3: bookPersonUpdate fails closed on old cloud service without touching global directory', async () => {
  const f = await setupTwoBookEnv();
  const globalBefore = structuredClone(f.tables.get('family_members:family_owner_member-alan'));
  const claimsBefore = structuredClone(f.tables.get('families:family_owner').memberNameClaims);
  const storyABefore = structuredClone(f.tables.get('stories:family_owner_story-a'));
  const storyBBefore = structuredClone(f.tables.get('stories:family_owner_story-b'));

  const manageA = await f.call('owner', 'inviteManage', { storyId: 'story-a', includePeople: true });
  const sentActions: string[] = [];
  const { p } = await mountBookPeople(async (data) => {
    sentActions.push(data.action);
    if (data.action === 'inviteManage') return manageA;
    if (data.action === 'bookPersonUpdate') {
      // Simulate old storyBooks rejecting unknown action
      return { error: 'STORY_BOOK_ERROR', code: 'INVALID_INPUT', message: '请求编号无效' };
    }
    if (data.action === 'memberUpdate') {
      // If client ever fell back to memberUpdate, this would corrupt global directory!
      throw new Error('MUST NOT FALL BACK TO memberUpdate');
    }
    return { ok: true };
  });

  p.onLoad({ storyId: 'story-a' });
  await p.refresh();
  p.openPerson({ currentTarget: { dataset: { key: 'person:member-alan' } } });
  p.editPerson();
  p.enterName({ detail: { value: '甲书专称' } });
  await p.savePerson();

  assert.deepEqual(sentActions, ['inviteManage', 'bookPersonUpdate']);
  assert.equal(p.data.editing, true);
  assert.equal(p.data.name, '甲书专称');
  assert.match(p.data.notice, /更新云端服务|尚未支持/);
  assert.deepEqual(f.tables.get('family_members:family_owner_member-alan'), globalBefore);
  assert.deepEqual(f.tables.get('families:family_owner').memberNameClaims, claimsBefore);
  assert.deepEqual(f.tables.get('stories:family_owner_story-a'), storyABefore);
  assert.deepEqual(f.tables.get('stories:family_owner_story-b'), storyBBefore);

  // Incomplete receipt missing storyId must also be rejected without claiming success
  const incomplete = await mountBookPeople(async (data) => {
    if (data.action === 'inviteManage') return manageA;
    return { ok: true, memberId: 'member-alan' };
  });
  incomplete.p.onLoad({ storyId: 'story-a' });
  await incomplete.p.refresh();
  incomplete.p.openPerson({ currentTarget: { dataset: { key: 'person:member-alan' } } });
  incomplete.p.editPerson();
  incomplete.p.enterName({ detail: { value: '缺书号回执' } });
  await incomplete.p.savePerson();
  assert.equal(incomplete.p.data.editing, true);
  assert.match(incomplete.p.data.notice, /尚未支持|更新云端服务/);

  // New server explicitly rejects memberUpdate when storyId is passed
  await assert.rejects(
    f.call('owner', 'memberUpdate', { storyId: 'story-a', memberId: 'member-alan', name: '不应成功', relation: '朋友' }),
    { code: 'INVALID_INPUT' },
  );
  assert.deepEqual(f.tables.get('family_members:family_owner_member-alan'), globalBefore);

  // New server bookPersonUpdate succeeds and isolates Book A from Book B and global
  const okRes = await f.call('owner', 'bookPersonUpdate', {
    storyId: 'story-a', memberId: 'member-alan', name: '甲书专称', relation: '甲书老友',
  });
  assert.deepEqual(okRes, { ok: true, storyId: 'story-a', memberId: 'member-alan' });
  assert.deepEqual(f.tables.get('family_members:family_owner_member-alan'), globalBefore);
  assert.equal((await f.call('owner', 'inviteManage', { storyId: 'story-b', includePeople: true })).people.find((p: Def) => p.id === 'member-alan')?.name, '阿岚');

  // Late bookPersonUpdate response from Book A after switching to Book B must not mutate Book B
  let resolveLate!: (v: any) => void;
  const manageB = await f.call('owner', 'inviteManage', { storyId: 'story-b', includePeople: true });
  const late = await mountBookPeople(async (data) => {
    if (data.action === 'inviteManage') return data.storyId === 'story-a' ? manageA : manageB;
    return new Promise((resolve) => { resolveLate = resolve; });
  });
  late.p.onLoad({ storyId: 'story-a' });
  await late.p.refresh();
  late.p.openPerson({ currentTarget: { dataset: { key: 'person:member-alan' } } });
  late.p.editPerson();
  late.p.enterName({ detail: { value: '迟到的甲书名' } });
  const pendingSave = late.p.savePerson();
  late.p.onLoad({ storyId: 'story-b' });
  await late.p.refresh();
  resolveLate({ ok: true, storyId: 'story-a', memberId: 'member-alan' });
  await pendingSave;
  assert.equal(late.p.data.people.find((r: Def) => r.memberId === 'member-alan')?.name, '阿岚');
});

// ==================== Round-3 Regression Tests (Scenarios A, B, C) ====================

function installRound3Wx(
  service: any,
  opts: {
    getActionSheetPick: () => number;
    onActionSheet?: (items: string[]) => void;
    onCall?: (data: Def) => void;
  },
) {
  return async (data: Def) => {
    opts.onCall?.(structuredClone(data));
    try {
      return await service({ APPID: APP_ID, OPENID: 'owner' }, data);
    } catch (error: any) {
      return {
        error: 'STORY_BOOK_ERROR',
        code: error.code || 'STORY_BOOK_ERROR',
        message: error.message,
        ...(Array.isArray(error.candidates) ? { candidates: error.candidates } : {}),
      };
    }
  };
}

function makeRound3Service(f: any, extra: Def = {}) {
  return createStoryService(f.repo, {
    accessEnabled: true,
    rulesReady: true,
    invitationsEnabled: true,
    copyReceiveEnabled: true,
    sharedEditEnabled: false,
    bootstrapAppId: APP_ID,
    sharedReadFamilyIds: ['family_owner', 'family_friend1', 'family_friend2'],
    approveChapterText: async () => true,
    ...extra,
  });
}

test('round3-A: consecutive book renames without refresh never mis-target typed name in book-people', async () => {
  const f = await setupTwoBookEnv();
  // Bind member-alan -> friend1, member-mention -> friend2 so acceptance can verify exact recipient
  f.tables.get('family_members:family_owner_member-alan').accountId = f.friend1Id.accountId;
  f.tables.get('family_members:family_owner_member-mention').accountId = f.friend2Id.accountId;

  const service = makeRound3Service(f);
  let pickFn: (items: string[]) => number = () => -1;
  let sheetItems: string[] = [];
  let sheetShown = 0;
  const calls: Def[] = [];
  const { p } = await mountBookPeople(
    installRound3Wx(service, {
      getActionSheetPick: () => -1,
      onCall: (data) => calls.push(data),
    }),
  );
  (globalThis as any).wx.showActionSheet = ({ itemList, success, fail }: Def) => {
    sheetShown++;
    sheetItems = itemList;
    const idx = pickFn(itemList);
    if (idx >= 0 && idx < itemList.length) success({ tapIndex: idx });
    else fail?.({ errMsg: 'cancel' });
  };

  p.onLoad({ storyId: 'story-a' });
  await p.refresh();

  // Rename member-alan (阿岚 -> 小岚) and member-mention (甲书提及 -> 阿岚) without refreshing
  p.openPerson({ currentTarget: { dataset: { key: 'person:member-alan' } } });
  p.editPerson();
  p.enterName({ detail: { value: '小岚' } });
  await p.savePerson();
  p.back();

  p.openPerson({ currentTarget: { dataset: { key: 'person:member-mention' } } });
  p.editPerson();
  p.enterName({ detail: { value: '阿岚' } });
  await p.savePerson();
  p.back();

  // Verify local globalName was preserved on member-alan after first rename
  const localAlan = p.data.model.people.find((item: Def) => item.id === 'member-alan');
  assert.equal(localAlan.globalName, '阿岚');

  // Typed '阿岚' without picking anyone; first cancel action sheet
  p.addPerson();
  p.enterName({ detail: { value: '阿岚' } });
  p.chooseChapters({ detail: { value: ['chapter-a1'] } });
  pickFn = () => -1;
  await p.saveAccess();

  assert.equal(sheetShown, 1, 'must show disambiguation sheet');
  assert.equal(sheetItems.length, 2);
  const firstInviteCall = calls.find((c) => c.action === 'inviteCreate');
  assert.ok(firstInviteCall, 'typed name should be verified by server');
  assert.equal(firstInviteCall.targetMemberId, undefined);
  assert.equal(firstInviteCall.resolveUniqueByName, true);
  assert.equal(p.data.shareReady, false);
  assert.equal(p.data.isNew, true);
  assert.equal(p.data.name, '阿岚');
  assert.deepEqual(p.data.chapters.filter((c: Def) => c.checked).map((c: Def) => c.id), ['chapter-a1']);
  assert.equal([...f.tables.keys()].filter((k) => k.startsWith('story_invitations:')).length, 0);
  assert.equal([...f.tables.keys()].filter((k) => k.startsWith('story_grants:')).length, 0);

  // Now pick member-alan (label includes '小岚') -> refreshes, opens member-alan, preserves checked chapters
  pickFn = (items) => items.findIndex((text) => text.startsWith('小岚'));
  await p.saveAccess();
  assert.equal(p.data.busy, false);
  assert.equal(p.data.isNew, false);
  assert.equal(p.data.memberId, 'member-alan');
  assert.equal(p.data.name, '小岚');
  assert.equal(p.data.shareReady, false);
  assert.deepEqual(p.data.chapters.filter((c: Def) => c.checked).map((c: Def) => c.id), ['chapter-a1']);

  // Confirm send to member-alan
  await p.saveAccess();
  assert.equal(p.data.shareReady, true);
  const alanToken = p.data.shareToken;
  const alanInv = [...f.tables.values()].find((v) => v.storyId === 'story-a' && v.targetMemberId === 'member-alan');
  assert.ok(alanInv);
  await assert.rejects(
    service({ APPID: APP_ID, OPENID: 'friend2' }, { action: 'inviteAccept', token: alanToken }),
    { code: 'STORY_FORBIDDEN' },
  );
  assert.equal((await service({ APPID: APP_ID, OPENID: 'friend1' }, { action: 'inviteAccept', token: alanToken })).status, 'approved');
  const readA = await service({ APPID: APP_ID, OPENID: 'friend1' }, { action: 'sharedRead', familyId: 'family_owner', storyId: 'story-a' });
  assert.deepEqual(readA.chapters.map((c: Def) => c.id), ['chapter-a1']);
  await assert.rejects(
    service({ APPID: APP_ID, OPENID: 'friend2' }, { action: 'sharedRead', familyId: 'family_owner', storyId: 'story-a' }),
    { code: 'STORY_FORBIDDEN' },
  );

  // Repeat choosing member-mention (label includes '甲书提及')
  p.back();
  p.addPerson();
  p.enterName({ detail: { value: '阿岚' } });
  p.chooseChapters({ detail: { value: ['chapter-a2'] } });
  pickFn = (items) => items.findIndex((text) => text.includes('甲书提及'));
  await p.saveAccess();
  assert.equal(p.data.isNew, false);
  assert.equal(p.data.memberId, 'member-mention');
  assert.equal(p.data.name, '阿岚');
  assert.deepEqual(p.data.chapters.filter((c: Def) => c.checked).map((c: Def) => c.id), ['chapter-a2']);
  await p.saveAccess();
  assert.equal(p.data.shareReady, true);
  const mentionInv = [...f.tables.values()].find((v) => v.storyId === 'story-a' && v.targetMemberId === 'member-mention');
  assert.ok(mentionInv);
  assert.equal(f.tables.get('family_members:family_owner_member-mention').name, '甲书提及');
});

test('round3-B: stale book-people page knowing only one candidate cannot silently invite wrong person', async () => {
  const f = await setupTwoBookEnv();
  f.tables.get('family_members:family_owner_member-alan').accountId = f.friend1Id.accountId;
  f.tables.get('family_members:family_owner_member-beta').accountId = f.friend2Id.accountId;

  const service = makeRound3Service(f);
  let pick = -1;
  const calls: Def[] = [];
  const { p } = await mountBookPeople(
    installRound3Wx(service, {
      getActionSheetPick: () => pick,
      onCall: (data) => calls.push(data),
    }),
  );
  (globalThis as any).wx.showActionSheet = ({ itemList, success, fail }: Def) => {
    if (pick >= 0 && pick < itemList.length) success({ tapIndex: pick });
    else fail?.({ errMsg: 'cancel' });
  };

  p.onLoad({ storyId: 'story-a' });
  await p.refresh();

  // Externally rename Book A's member-alan to '乙书专人' (stale page only sees member-beta with that name)
  await service({ APPID: APP_ID, OPENID: 'owner' }, {
    action: 'bookPersonUpdate', storyId: 'story-a', memberId: 'member-alan', name: '乙书专人', relation: '甲书旧识',
  });

  // On stale page, type '乙书专人' without picking anyone; cancel first
  p.addPerson();
  p.enterName({ detail: { value: '乙书专人' } });
  p.chooseChapters({ detail: { value: ['chapter-a1'] } });
  pick = -1;
  await p.saveAccess();

  const invCall = calls.find((c) => c.action === 'inviteCreate');
  assert.ok(invCall);
  assert.equal(invCall.targetMemberId, undefined, 'must NOT blindly guess member-beta from stale cache');
  assert.equal(invCall.resolveUniqueByName, true);
  assert.equal(p.data.shareReady, false);
  assert.equal([...f.tables.keys()].filter((k) => k.startsWith('story_invitations:')).length, 0);
  assert.equal([...f.tables.keys()].filter((k) => k.startsWith('story_grants:')).length, 0);

  // Pick member-alan (candidate 0) -> only friend1 can accept and read [chapter-a1]
  pick = 0;
  await p.saveAccess();
  assert.equal(p.data.busy, false);
  assert.equal(p.data.memberId, 'member-alan');
  assert.equal(p.data.name, '乙书专人');
  assert.equal(p.data.isNew, false);
  assert.deepEqual(p.data.chapters.filter((c: Def) => c.checked).map((c: Def) => c.id), ['chapter-a1']);
  await p.saveAccess();
  assert.equal(p.data.shareReady, true);
  const tokenA = p.data.shareToken;
  await assert.rejects(
    service({ APPID: APP_ID, OPENID: 'friend2' }, { action: 'inviteAccept', token: tokenA }),
    { code: 'STORY_FORBIDDEN' },
  );
  assert.equal((await service({ APPID: APP_ID, OPENID: 'friend1' }, { action: 'inviteAccept', token: tokenA })).status, 'approved');
  const readB = await service({ APPID: APP_ID, OPENID: 'owner' }, { action: 'inviteManage', storyId: 'story-b', includePeople: true });
  assert.equal(readB.people.find((item: Def) => item.id === 'member-alan')?.name, '阿岚');
  assert.equal(f.tables.get('family_members:family_owner_member-alan').name, '阿岚');

  // Verify picking member-beta (candidate 1) in a fresh Book A fixture only allows friend2
  const f2 = await setupTwoBookEnv();
  f2.tables.get('family_members:family_owner_member-alan').accountId = f2.friend1Id.accountId;
  f2.tables.get('family_members:family_owner_member-beta').accountId = f2.friend2Id.accountId;
  const service2 = makeRound3Service(f2);
  let pick2 = 1;
  const page2 = await mountBookPeople(installRound3Wx(service2, { getActionSheetPick: () => pick2 }));
  (globalThis as any).wx.showActionSheet = ({ itemList, success }: Def) => success({ tapIndex: Math.min(pick2, itemList.length - 1) });
  page2.p.onLoad({ storyId: 'story-a' });
  await page2.p.refresh();
  await service2({ APPID: APP_ID, OPENID: 'owner' }, {
    action: 'bookPersonUpdate', storyId: 'story-a', memberId: 'member-alan', name: '乙书专人', relation: '甲书旧识',
  });
  page2.p.addPerson();
  page2.p.enterName({ detail: { value: '乙书专人' } });
  page2.p.chooseChapters({ detail: { value: ['chapter-a1'] } });
  await page2.p.saveAccess();
  assert.equal(page2.p.data.memberId, 'member-beta');
  await page2.p.saveAccess();
  await assert.rejects(
    service2({ APPID: APP_ID, OPENID: 'friend1' }, { action: 'inviteAccept', token: page2.p.data.shareToken }),
    { code: 'STORY_FORBIDDEN' },
  );
  assert.equal((await service2({ APPID: APP_ID, OPENID: 'friend2' }, { action: 'inviteAccept', token: page2.p.data.shareToken })).status, 'approved');
});

test('round3-C: server-returned STORY_INVITEE_AMBIGUOUS selection succeeds after clearing busy, handles book switch/hide/stale candidate, unambiguous match, and web book', async () => {
  const f = await setupTwoBookEnv();
  f.tables.get('family_members:family_owner_member-alan').accountId = f.friend1Id.accountId;
  f.tables.get('family_members:family_owner_member-beta').accountId = f.friend2Id.accountId;
  const service = makeRound3Service(f);
  const { p } = await mountBookPeople(installRound3Wx(service, { getActionSheetPick: () => 0 }));
  (globalThis as any).wx.showActionSheet = ({ success }: Def) => success({ tapIndex: 0 });

  p.onLoad({ storyId: 'story-a' });
  await p.refresh();

  // Stale page knows NEITHER '阿远'
  await service({ APPID: APP_ID, OPENID: 'owner' }, {
    action: 'memberUpdate', memberId: 'member-beta', name: '阿远', relation: '同事',
  });
  await service({ APPID: APP_ID, OPENID: 'owner' }, {
    action: 'bookPersonUpdate', storyId: 'story-a', memberId: 'member-alan', name: '阿远', relation: '老友',
  });

  p.addPerson();
  p.enterName({ detail: { value: '阿远' } });
  p.chooseChapters({ detail: { value: ['chapter-a1'] } });
  await p.saveAccess();

  assert.equal(p.data.busy, false);
  assert.equal(p.data.isNew, false);
  assert.equal(p.data.memberId, 'member-alan');
  assert.equal(p.data.name, '阿远');
  assert.equal(p.data.shareReady, false);
  assert.deepEqual(p.data.chapters.filter((c: Def) => c.checked).map((c: Def) => c.id), ['chapter-a1']);

  await p.saveAccess();
  assert.equal(p.data.shareReady, true);
  assert.equal([...f.tables.values()].find((v) => v.storyId === 'story-a' && v.targetMemberId === 'member-alan')?.inviteeName, '阿远');

  // Edge 1: book switch while action sheet is open
  let resolveSheet!: (res: any) => void;
  let sheetOpened!: () => void;
  const waitSheet = () => new Promise<void>((resolve) => { sheetOpened = resolve; });
  (globalThis as any).wx.showActionSheet = ({ success }: Def) => { resolveSheet = success; sheetOpened(); };
  let opened = waitSheet();
  p.back();
  p.addPerson();
  p.enterName({ detail: { value: '阿远' } });
  p.chooseChapters({ detail: { value: ['chapter-a1'] } });
  const switchedSave = p.saveAccess();
  await opened;
  p.onLoad({ storyId: 'story-b' });
  await p.refresh();
  resolveSheet({ tapIndex: 0 });
  await switchedSave;
  assert.equal(p.data.accessStoryId, 'story-b');
  assert.equal(p.data.detail, false);

  // Edge 2: page hide while action sheet is open
  opened = waitSheet();
  p.onLoad({ storyId: 'story-a' });
  await p.refresh();
  p.addPerson();
  p.enterName({ detail: { value: '阿远' } });
  p.chooseChapters({ detail: { value: ['chapter-a1'] } });
  const hiddenSave = p.saveAccess();
  await opened;
  p.onHide();
  resolveSheet({ tapIndex: 0 });
  await hiddenSave;
  assert.equal(p.data.detail, false);
  assert.deepEqual(p.data.people, []);

  // Edge 3: candidate deleted before refresh completes -> clear notice, never auto-select someone else
  const fDel = await setupTwoBookEnv();
  const svcDel = makeRound3Service(fDel);
  await svcDel({ APPID: APP_ID, OPENID: 'owner' }, { action: 'memberUpdate', memberId: 'member-beta', name: '重名删', relation: '同事' });
  await svcDel({ APPID: APP_ID, OPENID: 'owner' }, { action: 'bookPersonUpdate', storyId: 'story-a', memberId: 'member-alan', name: '重名删', relation: '老友' });
  let deleteBeforeRefresh = false;
  const pageDel = await mountBookPeople(async (data) => {
    if (deleteBeforeRefresh && data.action === 'inviteManage') {
      await svcDel({ APPID: APP_ID, OPENID: 'owner' }, { action: 'memberDelete', memberId: 'member-alan' });
      deleteBeforeRefresh = false;
    }
    try {
      return await svcDel({ APPID: APP_ID, OPENID: 'owner' }, data);
    } catch (error: any) {
      return { error: 'STORY_BOOK_ERROR', code: error.code, message: error.message, ...(Array.isArray(error.candidates) ? { candidates: error.candidates } : {}) };
    }
  });
  (globalThis as any).wx.showActionSheet = ({ success }: Def) => {
    deleteBeforeRefresh = true;
    success({ tapIndex: 0 });
  };
  pageDel.p.onLoad({ storyId: 'story-a' });
  await pageDel.p.refresh();
  pageDel.p.addPerson();
  pageDel.p.enterName({ detail: { value: '重名删' } });
  pageDel.p.chooseChapters({ detail: { value: ['chapter-a1'] } });
  await pageDel.p.saveAccess();
  assert.equal(pageDel.p.data.detail, false);
  assert.equal(pageDel.p.data.memberId, '');
  assert.match(pageDel.p.data.notice, /不在当前名单|重新核对/);

  // Edge 4: unambiguous typed existing person resolves by server and refuses silently rotating an existing grant
  const fUni = await setupTwoBookEnv();
  fUni.tables.get('family_members:family_owner_member-beta').accountId = fUni.friend2Id.accountId;
  const svcUni = makeRound3Service(fUni);
  const pageUni = await mountBookPeople(installRound3Wx(svcUni, { getActionSheetPick: () => -1 }));
  pageUni.p.onLoad({ storyId: 'story-a' });
  await pageUni.p.refresh();
  pageUni.p.addPerson();
  pageUni.p.enterName({ detail: { value: '乙书专人' } });
  pageUni.p.chooseChapters({ detail: { value: ['chapter-a1'] } });
  await pageUni.p.saveAccess();
  assert.equal(pageUni.p.data.shareReady, true);
  assert.equal(pageUni.p.data.memberId, 'member-beta');
  await svcUni({ APPID: APP_ID, OPENID: 'friend2' }, { action: 'inviteAccept', token: pageUni.p.data.shareToken });
  await assert.rejects(
    svcUni({ APPID: APP_ID, OPENID: 'owner' }, {
      action: 'inviteCreate', familyId: 'family_owner', storyId: 'story-a',
      chapterIds: ['chapter-a2'], permissions: { read: true, forward: false, edit: false, copy: false },
      inviteeName: '乙书专人', resolveUniqueByName: true,
    }),
    { code: 'STORY_INVITEE_EXISTS' },
  );

  // Edge 5: web book server-side STORY_INVITEE_AMBIGUOUS refreshes and opens chosen member
  const webStoryId = 'story-web-99-' + 'c'.repeat(32);
  const webManage = {
    bookPeople: true, familyId: 'family_owner', copyAvailable: true,
    story: { id: webStoryId, title: '网页书' },
    chapters: [{ id: 'chapter-web-1', title: '网页一章' }],
    people: [{ id: 'member-alan', name: '阿远', globalName: '阿岚', relation: '朋友', avatarText: '远', isOwner: false, bound: true }],
    availablePeople: [{ id: 'member-beta', name: '阿远', relation: '同事', avatarText: '远', isOwner: false, bound: true }],
    invitations: [],
  };
  let webCreateCount = 0;
  const webPage = await mountBookPeople(async (data) => {
    if (data.action === 'inviteManage') return webManage;
    if (data.action === 'inviteCreate') {
      webCreateCount++;
      if (!data.targetMemberId) {
        return {
          error: 'STORY_BOOK_ERROR', code: 'STORY_INVITEE_AMBIGUOUS',
          message: '有不止一位亲友叫「阿远」，请先明确选择要发给哪一位',
          candidates: [
            { memberId: 'member-alan', name: '阿远', globalName: '阿岚', relation: '朋友', inBook: true, bound: true },
            { memberId: 'member-beta', name: '阿远', globalName: '阿远', relation: '同事', inBook: false, bound: true },
          ],
        };
      }
      return { invitationId: 'web-inv-1', token: 't'.repeat(48), memberId: data.targetMemberId };
    }
    return { ok: true };
  });
  (globalThis as any).wx.showActionSheet = ({ success }: Def) => success({ tapIndex: 0 });
  webPage.p.onLoad({ storyId: webStoryId });
  await webPage.p.refresh();
  webPage.p.addPerson();
  webPage.p.enterName({ detail: { value: '阿远' } });
  webPage.p.chooseChapters({ detail: { value: ['chapter-web-1'] } });
  await webPage.p.saveAccess();
  assert.equal(webCreateCount, 1);
  assert.equal(webPage.p.data.busy, false);
  assert.equal(webPage.p.data.memberId, 'member-alan');
  assert.equal(webPage.p.data.isNew, false);
});

// ==================== Round-4 Regression Tests ====================

test('round4-1: ambiguous member selection restores author copy switch only when eligible (on, off, capability disabled, existing reader, book switch)', async () => {
  // 1) All 4 combinations: { member-alan, member-beta } x { copy: true, copy: false }
  for (const choice of [
    { pickId: 'member-alan', pickOpenid: 'friend1', otherOpenid: 'friend2' },
    { pickId: 'member-beta', pickOpenid: 'friend2', otherOpenid: 'friend1' },
  ]) {
    for (const copyWanted of [true, false]) {
      const f = await setupTwoBookEnv();
      f.tables.get('family_members:family_owner_member-alan').accountId = f.friend1Id.accountId;
      f.tables.get('family_members:family_owner_member-beta').accountId = f.friend2Id.accountId;
      const service = makeRound3Service(f);
      const inviteCalls: Def[] = [];
      let sheetItems: string[] = [];
      const { p } = await mountBookPeople(
        installRound3Wx(service, {
          getActionSheetPick: () => -1,
          onCall: (data) => { if (data.action === 'inviteCreate') inviteCalls.push(data); },
        }),
      );
      (globalThis as any).wx.showActionSheet = ({ itemList, success }: Def) => {
        sheetItems = itemList;
        const idx = itemList.findIndex((text: string) =>
          choice.pickId === 'member-alan' ? text.includes('通讯录：阿岚') : text.includes('其他书/通讯录'));
        success({ tapIndex: idx });
      };

      p.onLoad({ storyId: 'story-a' });
      await p.refresh();
      await service({ APPID: APP_ID, OPENID: 'owner' }, {
        action: 'bookPersonUpdate', storyId: 'story-a', memberId: 'member-alan', name: '乙书专人', relation: '甲书旧识',
      });

      p.addPerson();
      p.enterName({ detail: { value: '乙书专人' } });
      p.chooseChapters({ detail: { value: ['chapter-a1'] } });
      p.chooseCopy({ detail: { value: copyWanted } });
      await p.saveAccess();

      assert.equal(sheetItems.length, 2);
      assert.equal(inviteCalls[0].permissions.copy, copyWanted);
      assert.equal(p.data.memberId, choice.pickId);
      assert.equal(p.data.copy, copyWanted, `${choice.pickId} copy=${copyWanted} should be preserved after pick`);
      assert.deepEqual(p.data.chapters.filter((c: Def) => c.checked).map((c: Def) => c.id), ['chapter-a1']);
      assert.equal(p.data.shareReady, false);

      // Second tap confirms creation with preserved copy flag
      await p.saveAccess();
      assert.equal(inviteCalls.length, 2);
      assert.equal(inviteCalls[1].targetMemberId, choice.pickId);
      assert.equal(inviteCalls[1].permissions.copy, copyWanted);
      const token = p.data.shareToken;
      const storedInv = [...f.tables.values()].find((v) => v.storyId === 'story-a' && v.targetMemberId === choice.pickId);
      assert.equal(storedInv.permissions.copy, copyWanted);

      // Unselected account cannot accept or read
      await assert.rejects(
        service({ APPID: APP_ID, OPENID: choice.otherOpenid }, { action: 'inviteAccept', token }),
        { code: 'STORY_FORBIDDEN' },
      );
      await service({ APPID: APP_ID, OPENID: choice.pickOpenid }, { action: 'inviteAccept', token });
      const readA = await service({ APPID: APP_ID, OPENID: choice.pickOpenid }, {
        action: 'sharedRead', familyId: 'family_owner', storyId: 'story-a',
      });
      assert.deepEqual(readA.chapters.map((c: Def) => c.id), ['chapter-a1']);
      assert.equal(readA.capabilities.copy, copyWanted);
      await assert.rejects(
        service({ APPID: APP_ID, OPENID: choice.pickOpenid }, {
          action: 'sharedRead', familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-a2'],
        }),
        { code: 'STORY_FORBIDDEN' },
      );
      await assert.rejects(
        service({ APPID: APP_ID, OPENID: choice.pickOpenid }, {
          action: 'sharedRead', familyId: 'family_owner', storyId: 'story-b',
        }),
        { code: 'STORY_FORBIDDEN' },
      );
      await assert.rejects(
        service({ APPID: APP_ID, OPENID: choice.otherOpenid }, {
          action: 'sharedRead', familyId: 'family_owner', storyId: 'story-a',
        }),
        { code: 'STORY_FORBIDDEN' },
      );
    }
  }

  // 2) Capability disabled on refresh -> copy MUST NOT be restored to true
  {
    const f = await setupTwoBookEnv();
    f.tables.get('family_members:family_owner_member-alan').accountId = f.friend1Id.accountId;
    f.tables.get('family_members:family_owner_member-beta').accountId = f.friend2Id.accountId;
    const service = makeRound3Service(f, { copyReceiveEnabled: true });
    let dropCopyOnNextManage = false;
    const { p } = await mountBookPeople(async (data) => {
      try {
        const res = await service({ APPID: APP_ID, OPENID: 'owner' }, data);
        if (dropCopyOnNextManage && data.action === 'inviteManage') {
          dropCopyOnNextManage = false;
          return { ...res, copyAvailable: false };
        }
        return res;
      } catch (error: any) {
        return { error: 'STORY_BOOK_ERROR', code: error.code, message: error.message, ...(Array.isArray(error.candidates) ? { candidates: error.candidates } : {}) };
      }
    });
    (globalThis as any).wx.showActionSheet = ({ success }: Def) => {
      dropCopyOnNextManage = true;
      success({ tapIndex: 0 });
    };
    p.onLoad({ storyId: 'story-a' });
    await p.refresh();
    await service({ APPID: APP_ID, OPENID: 'owner' }, {
      action: 'bookPersonUpdate', storyId: 'story-a', memberId: 'member-alan', name: '乙书专人', relation: '甲书旧识',
    });
    p.addPerson();
    p.enterName({ detail: { value: '乙书专人' } });
    p.chooseChapters({ detail: { value: ['chapter-a1'] } });
    p.chooseCopy({ detail: { value: true } });
    await p.saveAccess();
    assert.equal(p.data.copyAvailable, false);
    assert.equal(p.data.copy, false);
  }

  // 3) Selecting an existing active reader keeps server's real chapters and copy=false
  {
    const f = await setupTwoBookEnv();
    f.tables.get('family_members:family_owner_member-alan').accountId = f.friend1Id.accountId;
    f.tables.get('family_members:family_owner_member-beta').accountId = f.friend2Id.accountId;
    const service = makeRound3Service(f);
    await service({ APPID: APP_ID, OPENID: 'owner' }, {
      action: 'bookPersonUpdate', storyId: 'story-a', memberId: 'member-alan', name: '乙书专人', relation: '甲书旧识',
    });
    const { p } = await mountBookPeople(installRound3Wx(service, { getActionSheetPick: () => 0 }));
    (globalThis as any).wx.showActionSheet = ({ itemList, success }: Def) => {
      success({ tapIndex: itemList.findIndex((t: string) => t.includes('通讯录：阿岚')) });
    };
    p.onLoad({ storyId: 'story-a' });
    await p.refresh();
    // Externally grant member-alan chapter-a2 read-only after stale page loaded
    const existing = await service({ APPID: APP_ID, OPENID: 'owner' }, {
      action: 'inviteCreate', familyId: 'family_owner', storyId: 'story-a',
      chapterIds: ['chapter-a2'], permissions: { read: true, forward: false, edit: false, copy: false },
      targetMemberId: 'member-alan',
    });
    await service({ APPID: APP_ID, OPENID: 'friend1' }, { action: 'inviteAccept', token: existing.token });

    p.addPerson();
    p.enterName({ detail: { value: '乙书专人' } });
    p.chooseChapters({ detail: { value: ['chapter-a1'] } });
    p.chooseCopy({ detail: { value: true } });
    await p.saveAccess();

    assert.equal(p.data.memberId, 'member-alan');
    assert.equal(p.data.active, true);
    assert.equal(p.data.copy, false);
    assert.deepEqual(p.data.chapters.filter((c: Def) => c.checked).map((c: Def) => c.id), ['chapter-a2']);
  }

  // 4) Switching books while selection refresh is in flight leaves the new book untouched
  {
    const f = await setupTwoBookEnv();
    f.tables.get('family_members:family_owner_member-alan').accountId = f.friend1Id.accountId;
    f.tables.get('family_members:family_owner_member-beta').accountId = f.friend2Id.accountId;
    const service = makeRound3Service(f);
    await service({ APPID: APP_ID, OPENID: 'owner' }, {
      action: 'bookPersonUpdate', storyId: 'story-a', memberId: 'member-alan', name: '乙书专人', relation: '甲书旧识',
    });
    let resolveLateRefresh!: (v: any) => void;
    let refreshPaused!: () => void;
    const pausedPromise = new Promise<void>((resolve) => { refreshPaused = resolve; });
    let delayNextA = false;
    const { p } = await mountBookPeople(async (data) => {
      if (delayNextA && data.action === 'inviteManage' && data.storyId === 'story-a') {
        delayNextA = false;
        refreshPaused();
        return new Promise((resolve) => { resolveLateRefresh = resolve; });
      }
      try {
        return await service({ APPID: APP_ID, OPENID: 'owner' }, data);
      } catch (error: any) {
        return { error: 'STORY_BOOK_ERROR', code: error.code, message: error.message, ...(Array.isArray(error.candidates) ? { candidates: error.candidates } : {}) };
      }
    });
    (globalThis as any).wx.showActionSheet = ({ success }: Def) => {
      delayNextA = true;
      success({ tapIndex: 0 });
    };
    p.onLoad({ storyId: 'story-a' });
    await p.refresh();
    p.addPerson();
    p.enterName({ detail: { value: '乙书专人' } });
    p.chooseChapters({ detail: { value: ['chapter-a1'] } });
    p.chooseCopy({ detail: { value: true } });
    const pending = p.saveAccess();
    await pausedPromise;
    p.onLoad({ storyId: 'story-b' });
    await p.refresh();
    resolveLateRefresh(await service({ APPID: APP_ID, OPENID: 'owner' }, { action: 'inviteManage', storyId: 'story-a', includePeople: true }));
    await pending;
    assert.equal(p.data.accessStoryId, 'story-b');
    assert.equal(p.data.detail, false);
    assert.equal(p.data.copy, false);
  }
});

test('round4-2: typing global name, typing book name, direct pick, and resend keep inviteeName and relation consistent with book profile', async () => {
  for (const mode of ['globalName', 'bookName', 'directPick', 'resendByGlobalName', 'resendByTargetId'] as const) {
    const f = await setupTwoBookEnv();
    f.tables.get('family_members:family_owner_member-alan').accountId = f.friend1Id.accountId;
    f.tables.get('family_members:family_owner_member-beta').accountId = f.friend2Id.accountId;
    const service = makeRound3Service(f);

    // Keep an unrelated active grant for friend2 in Book A to verify zero side effects
    const betaInv = await service({ APPID: APP_ID, OPENID: 'owner' }, {
      action: 'inviteCreate', familyId: 'family_owner', storyId: 'story-a',
      chapterIds: ['chapter-a2'], permissions: { read: true, forward: false, edit: false, copy: false },
      targetMemberId: 'member-beta',
    });
    await service({ APPID: APP_ID, OPENID: 'friend2' }, { action: 'inviteAccept', token: betaInv.token });
    const betaGrantKey = `story_grants:${grantIdFor('family_owner', 'story-a', f.friend2Id.principalId)}`;
    const betaGrantBefore = structuredClone(f.tables.get(betaGrantKey));

    // Rename member-alan ONLY inside Book A: 阿岚/朋友 -> 小岚/甲书老友
    await service({ APPID: APP_ID, OPENID: 'owner' }, {
      action: 'bookPersonUpdate', storyId: 'story-a', memberId: 'member-alan', name: '小岚', relation: '甲书老友',
    });
    const globalBefore = structuredClone(f.tables.get('family_members:family_owner_member-alan'));
    const claimsBefore = structuredClone(f.tables.get('families:family_owner').memberNameClaims);

    // For resend modes, create & accept a prior Book A invitation first
    if (mode === 'resendByGlobalName' || mode === 'resendByTargetId') {
      const prior = await service({ APPID: APP_ID, OPENID: 'owner' }, {
        action: 'inviteCreate', familyId: 'family_owner', storyId: 'story-a',
        chapterIds: ['chapter-a1'], permissions: { read: true, forward: false, edit: false, copy: false },
        targetMemberId: 'member-alan',
      });
      await service({ APPID: APP_ID, OPENID: 'friend1' }, { action: 'inviteAccept', token: prior.token });
    }

    let token = '';
    let invitationId = '';
    let receipt: Def;
    if (mode === 'resendByGlobalName' || mode === 'resendByTargetId') {
      receipt = await service({ APPID: APP_ID, OPENID: 'owner' }, {
        action: 'inviteCreate', familyId: 'family_owner', storyId: 'story-a',
        chapterIds: ['chapter-a1'], permissions: { read: true, forward: false, edit: false, copy: true },
        resendAccepted: true, renewPending: true,
        ...(mode === 'resendByGlobalName'
          ? { inviteeName: '阿岚' }
          : { targetMemberId: 'member-alan', inviteeName: '阿岚' }),
      });
      token = receipt.token;
      invitationId = receipt.invitationId;
    } else {
      const { p } = await mountBookPeople(installRound3Wx(service, { getActionSheetPick: () => -1 }));
      p.onLoad({ storyId: 'story-a' });
      await p.refresh();
      if (mode === 'directPick') {
        p.openPerson({ currentTarget: { dataset: { key: 'person:member-alan' } } });
      } else {
        p.addPerson();
        p.enterName({ detail: { value: mode === 'globalName' ? '阿岚' : '小岚' } });
      }
      p.chooseChapters({ detail: { value: ['chapter-a1'] } });
      await p.saveAccess();
      assert.equal(p.data.shareReady, true, mode);
      assert.equal(p.data.memberId, 'member-alan', mode);
      assert.equal(p.data.name, '小岚', `${mode}: sender page name`);
      assert.equal(p.data.relation, '甲书老友', `${mode}: sender page relation`);
      token = p.data.shareToken;
      invitationId = p.data.selectedInvitationId;
      receipt = { memberId: p.data.memberId, inviteeName: p.data.name, relation: p.data.relation };
    }

    assert.equal(receipt.memberId, 'member-alan', mode);
    assert.equal(receipt.inviteeName, '小岚', `${mode}: receipt inviteeName`);
    assert.equal(receipt.relation, '甲书老友', `${mode}: receipt relation`);

    const storedInv = f.tables.get(`story_invitations:${invitationId}`);
    assert.equal(storedInv.targetMemberId, 'member-alan', mode);
    assert.equal(storedInv.inviteeName, '小岚', `${mode}: stored inviteeName`);
    assert.equal(storedInv.relation, '甲书老友', `${mode}: stored relation`);

    const inviteGet = await service({ APPID: APP_ID, OPENID: 'friend1' }, { action: 'inviteGet', token });
    assert.equal(inviteGet.inviteeName, '小岚', `${mode}: inviteGet inviteeName`);
    assert.equal(inviteGet.relation, '甲书老友', `${mode}: inviteGet relation`);

    const manageA = await service({ APPID: APP_ID, OPENID: 'owner' }, { action: 'inviteManage', storyId: 'story-a', includePeople: true });
    const invRow = manageA.invitations.find((inv: Def) => inv.invitationId === invitationId);
    assert.equal(invRow.inviteeName, '小岚', `${mode}: inviteManage inviteeName`);
    assert.equal(invRow.relation, '甲书老友', `${mode}: inviteManage relation`);

    const accepted = await service({ APPID: APP_ID, OPENID: 'friend1' }, { action: 'inviteAccept', token });
    assert.equal(accepted.status, 'approved', mode);
    assert.equal(accepted.displayName, '小岚', `${mode}: inviteAccept displayName`);

    // Book B, global directory, claims, and unrelated grant stay completely untouched
    const manageB = await service({ APPID: APP_ID, OPENID: 'owner' }, { action: 'inviteManage', storyId: 'story-b', includePeople: true });
    assert.equal(manageB.people.find((p: Def) => p.id === 'member-alan')?.name, '阿岚', mode);
    assert.equal(manageB.people.find((p: Def) => p.id === 'member-alan')?.relation, '朋友', mode);
    assert.deepEqual(f.tables.get('family_members:family_owner_member-alan'), globalBefore, mode);
    assert.deepEqual(f.tables.get('families:family_owner').memberNameClaims, claimsBefore, mode);
    assert.deepEqual(f.tables.get(betaGrantKey), betaGrantBefore, mode);
  }
});

test('round5-1: stale book-people syncs updated profile from invite receipt into list and promoted candidate before editing relation', async () => {
  for (const mode of ['inBook', 'candidate'] as const) {
    const f = await setupTwoBookEnv();
    const targetId = mode === 'inBook' ? 'member-alan' : 'member-beta';
    const initialName = mode === 'inBook' ? '阿岚' : '乙书专人';
    const initialRelation = mode === 'inBook' ? '朋友' : '同事';
    const newName = mode === 'inBook' ? '小岚' : '甲书新名';
    const newRelation = '甲书老友';
    const accountId = mode === 'inBook' ? f.friend1Id.accountId : f.friend2Id.accountId;
    const recipientOpenid = mode === 'inBook' ? 'friend1' : 'friend2';
    f.tables.get(`family_members:family_owner_${targetId}`).accountId = accountId;

    const service = makeRound3Service(f);
    // Keep another active grant untouched
    const otherId = mode === 'inBook' ? 'member-beta' : 'member-alan';
    const otherOpenid = mode === 'inBook' ? 'friend2' : 'friend1';
    const otherPrincipal = mode === 'inBook' ? f.friend2Id.principalId : f.friend1Id.principalId;
    f.tables.get(`family_members:family_owner_${otherId}`).accountId =
      mode === 'inBook' ? f.friend2Id.accountId : f.friend1Id.accountId;
    const otherInv = await service({ APPID: APP_ID, OPENID: 'owner' }, {
      action: 'inviteCreate', familyId: 'family_owner', storyId: 'story-a',
      chapterIds: ['chapter-a2'], permissions: { read: true, forward: false, edit: false, copy: false },
      targetMemberId: otherId,
    });
    await service({ APPID: APP_ID, OPENID: otherOpenid }, { action: 'inviteAccept', token: otherInv.token });
    const otherGrantKey = `story_grants:${grantIdFor('family_owner', 'story-a', otherPrincipal)}`;
    const otherGrantBefore = structuredClone(f.tables.get(otherGrantKey));

    // Mount stale Book A page showing the old name/relation
    const { p } = await mountBookPeople(installRound3Wx(service, { getActionSheetPick: () => -1 }));
    p.onLoad({ storyId: 'story-a' });
    await p.refresh();
    if (mode === 'inBook') {
      const row = p.data.people.find((r: Def) => r.memberId === targetId);
      assert.equal(row?.name, initialName, mode);
      assert.equal(row?.relation, initialRelation, mode);
    } else {
      assert.equal(p.data.people.some((r: Def) => r.memberId === targetId), false, mode);
      assert.equal(p.data.candidates.some((c: Def) => c.id === targetId), true, mode);
      // Put member-beta into Book A via an unrelated mention/story association before external rename
      const storyA = f.tables.get('stories:family_owner_story-a');
      storyA.protagonistMemberIds = [...(storyA.protagonistMemberIds || []), targetId];
      f.tables.set('stories:family_owner_story-a', storyA);
    }

    // External rename ONLY in Book A
    await service({ APPID: APP_ID, OPENID: 'owner' }, {
      action: 'bookPersonUpdate', storyId: 'story-a', memberId: targetId, name: newName, relation: newRelation,
    });
    const globalBefore = structuredClone(f.tables.get(`family_members:family_owner_${targetId}`));
    const claimsBefore = structuredClone(f.tables.get('families:family_owner').memberNameClaims);

    // On stale page, type the new book name to generate an invitation
    p.addPerson();
    p.enterName({ detail: { value: newName } });
    p.chooseChapters({ detail: { value: ['chapter-a1'] } });
    await p.saveAccess();
    assert.equal(p.data.shareReady, true, mode);
    assert.equal(p.data.memberId, targetId, mode);
    assert.equal(p.data.name, newName, mode);
    assert.equal(p.data.relation, newRelation, mode);
    const token = p.data.shareToken;
    const invitationId = p.data.selectedInvitationId;

    // Return to list -> row MUST already show the updated book name/relation (not stale old values)
    p.back();
    const listRow = p.data.people.find((r: Def) => r.memberId === targetId);
    assert.ok(listRow, `${mode}: promoted/updated row should exist in list`);
    assert.equal(listRow.name, newName, `${mode}: list row name must stay ${newName}`);
    assert.equal(listRow.relation, newRelation, `${mode}: list row relation must stay ${newRelation}`);
    assert.equal(listRow.avatar, Array.from(newName)[0], `${mode}: list row avatar must update`);
    assert.equal(p.data.candidates.some((c: Def) => c.id === targetId), false, `${mode}: candidate removed after promotion`);

    // Reopen person -> change ONLY relation to 邻居 -> save
    p.openPerson({ currentTarget: { dataset: { key: `person:${targetId}` } } });
    assert.equal(p.data.name, newName, `${mode}: reopened detail name`);
    assert.equal(p.data.relation, newRelation, `${mode}: reopened detail relation`);
    p.editPerson();
    p.enterRelation({ detail: { value: '邻居' } });
    await p.savePerson();

    // Refresh and verify Book A, pending invite, and inviteGet all keep newName / 邻居
    await p.refresh();
    const refreshedRow = p.data.people.find((r: Def) => r.memberId === targetId);
    assert.equal(refreshedRow?.name, newName, `${mode}: refreshed name must not revert`);
    assert.equal(refreshedRow?.relation, '邻居', `${mode}: refreshed relation`);
    const manageA = await service({ APPID: APP_ID, OPENID: 'owner' }, { action: 'inviteManage', storyId: 'story-a', includePeople: true });
    const invRow = manageA.invitations.find((inv: Def) => inv.invitationId === invitationId);
    assert.equal(invRow?.inviteeName, newName, `${mode}: pending invite name`);
    assert.equal(invRow?.relation, '邻居', `${mode}: pending invite relation`);
    const got = await service({ APPID: APP_ID, OPENID: recipientOpenid }, { action: 'inviteGet', token });
    assert.equal(got.inviteeName, newName, `${mode}: inviteGet name`);
    assert.equal(got.relation, '邻居', `${mode}: inviteGet relation`);

    // Book B, global directory, claims, and unrelated grant stay completely untouched
    const manageB = await service({ APPID: APP_ID, OPENID: 'owner' }, { action: 'inviteManage', storyId: 'story-b', includePeople: true });
    const bPerson = manageB.people.find((x: Def) => x.id === targetId);
    assert.equal(bPerson?.name, initialName, `${mode}: Book B name untouched`);
    assert.equal(bPerson?.relation, initialRelation, `${mode}: Book B relation untouched`);
    assert.deepEqual(f.tables.get(`family_members:family_owner_${targetId}`), globalBefore, mode);
    assert.deepEqual(f.tables.get('families:family_owner').memberNameClaims, claimsBefore, mode);
    assert.deepEqual(f.tables.get(otherGrantKey), otherGrantBefore, mode);
  }
});

test('round5-2: accepted-then-renamed returns current book name on repeat inviteAccept and resendAccepted while preserving public approval semantics', async () => {
  const f = await setupTwoBookEnv();
  f.tables.get('family_members:family_owner_member-alan').accountId = f.friend1Id.accountId;
  const service = makeRound3Service(f);
  const call = (who: string, action: string, data: Def = {}) =>
    service({ APPID: APP_ID, OPENID: who }, { action, ...data });

  // 1) Private invite: accept FIRST as 阿岚, THEN rename in Book A to 小岚 / 甲书老友
  const initial = await call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a',
    chapterIds: ['chapter-a1'], permissions: { read: true, forward: false, edit: false, copy: false },
    targetMemberId: 'member-alan',
  });
  const firstAccept = await call('friend1', 'inviteAccept', { token: initial.token });
  assert.equal(firstAccept.status, 'approved');
  assert.equal(firstAccept.displayName, '阿岚');
  const grantKey = `story_grants:${grantIdFor('family_owner', 'story-a', f.friend1Id.principalId)}`;
  const grantAfterFirst = structuredClone(f.tables.get(grantKey));

  await call('owner', 'bookPersonUpdate', {
    storyId: 'story-a', memberId: 'member-alan', name: '小岚', relation: '甲书老友',
  });
  const globalBefore = structuredClone(f.tables.get('family_members:family_owner_member-alan'));
  const claimsBefore = structuredClone(f.tables.get('families:family_owner').memberNameClaims);

  // (a) Repeat inviteAccept on original token returns current book name and does not mutate grant
  const repeatGet = await call('friend1', 'inviteGet', { token: initial.token });
  assert.equal(repeatGet.inviteeName, '小岚');
  assert.equal(repeatGet.relation, '甲书老友');
  const repeatAccept = await call('friend1', 'inviteAccept', { token: initial.token });
  assert.equal(repeatAccept.inviteeName, '小岚');
  assert.equal(repeatAccept.relation, '甲书老友');
  assert.equal(repeatAccept.displayName, '小岚');
  assert.deepEqual(f.tables.get(grantKey), grantAfterFirst);

  // (b) resendAccepted by global name '阿岚'
  const resentByName = await call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a',
    chapterIds: ['chapter-a1'], permissions: { read: true, forward: false, edit: false, copy: false },
    inviteeName: '阿岚', resendAccepted: true, renewPending: true,
  });
  const getByName = await call('friend1', 'inviteGet', { token: resentByName.token });
  const acceptByName = await call('friend1', 'inviteAccept', { token: resentByName.token });
  assert.equal(getByName.inviteeName, '小岚');
  assert.equal(getByName.relation, '甲书老友');
  assert.equal(acceptByName.inviteeName, '小岚');
  assert.equal(acceptByName.relation, '甲书老友');
  assert.equal(acceptByName.displayName, '小岚');
  const grantAfterNameResend = structuredClone(f.tables.get(grantKey));
  assert.deepEqual(grantAfterNameResend.scope, grantAfterFirst.scope);
  assert.deepEqual(grantAfterNameResend.permissions, grantAfterFirst.permissions);

  // (c) resendAccepted by targetMemberId
  const resentById = await call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a',
    chapterIds: ['chapter-a1'], permissions: { read: true, forward: false, edit: false, copy: false },
    targetMemberId: 'member-alan', inviteeName: '阿岚', resendAccepted: true, renewPending: true,
  });
  const getById = await call('friend1', 'inviteGet', { token: resentById.token });
  const acceptById = await call('friend1', 'inviteAccept', { token: resentById.token });
  assert.equal(getById.inviteeName, '小岚');
  assert.equal(getById.relation, '甲书老友');
  assert.equal(acceptById.inviteeName, '小岚');
  assert.equal(acceptById.relation, '甲书老友');
  assert.equal(acceptById.displayName, '小岚');
  const grantAfterIdResend = structuredClone(f.tables.get(grantKey));
  assert.deepEqual(grantAfterIdResend.scope, grantAfterFirst.scope);
  assert.deepEqual(grantAfterIdResend.permissions, grantAfterFirst.permissions);

  // Global & Book B unchanged
  assert.deepEqual(f.tables.get('family_members:family_owner_member-alan'), globalBefore);
  assert.deepEqual(f.tables.get('families:family_owner').memberNameClaims, claimsBefore);
  const manageB = await call('owner', 'inviteManage', { storyId: 'story-b', includePeople: true });
  assert.equal(manageB.people.find((x: Def) => x.id === 'member-alan')?.name, '阿岚');

  // (d) Public approval invite preserves applicant name before rename, then reflects Book A rename after bookPersonUpdate
  const pub = await call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: 'story-a',
    chapterIds: ['chapter-a1'], permissions: { read: true, forward: false, edit: false, copy: false },
    requireApproval: true,
  });
  await assert.rejects(call('friend2', 'inviteAccept', { token: pub.token }), { code: 'STORY_INVITE_APPROVAL_REQUIRED' });
  const applied = await call('friend2', 'inviteApply', { token: pub.token, displayName: '申请小陈' });
  assert.equal(applied.status, 'pending');
  assert.ok(applied.verificationCode);
  await call('owner', 'inviteDecide', {
    familyId: 'family_owner', storyId: 'story-a', invitationId: pub.invitationId,
    applicantId: applied.applicantId, verificationCode: applied.verificationCode, decision: 'approve',
  });
  const pubBeforeRename = await call('friend2', 'inviteAccept', { token: pub.token });
  assert.equal(pubBeforeRename.status, 'approved');
  assert.equal(pubBeforeRename.displayName, '申请小陈');
  assert.equal(pubBeforeRename.applicantId, applied.applicantId);

  // Create backing family_members record for the approved wx_<id> member and rename inside Book A
  const pubMemberId = 'wx_' + pub.invitationId.slice(0, 24);
  f.tables.set(`family_members:family_owner_${pubMemberId}`, {
    familyId: 'family_owner', memberId: pubMemberId, id: pubMemberId, accountId: f.friend2Id.accountId,
    name: '申请小陈', relation: '家人', avatarText: '申', role: 'contributor', kind: 'person', invitationId: pub.invitationId,
  });
  await call('owner', 'bookPersonUpdate', {
    storyId: 'story-a', memberId: pubMemberId, name: '书内小陈', relation: '表妹',
  });
  const pubGetAfterRename = await call('friend2', 'inviteGet', { token: pub.token });
  const pubAcceptAfterRename = await call('friend2', 'inviteAccept', { token: pub.token });
  assert.equal(pubGetAfterRename.inviteeName, '书内小陈');
  assert.equal(pubGetAfterRename.relation, '表妹');
  assert.equal(pubAcceptAfterRename.inviteeName, '书内小陈');
  assert.equal(pubAcceptAfterRename.displayName, '书内小陈');
});

test('round5-3: web private invite auto-approves unbound recipient, keeps bound check and public approval notice, and isolates chapter/film/full-project reads', async () => {
  const { fixture } = require('./helpers/story-access-fixture.js');
  const f = fixture();
  f.account('owner');
  f.account('friend1');
  f.account('friend2');
  const webStoryId = 'story-web-1-' + 'b'.repeat(32);
  const versions = [
    { createdAt: 1798378191742, durationSec: 25 },
    { createdAt: 1795935931786, durationSec: 20 },
  ];
  const service = createStoryService(f.repo, {
    accessEnabled: true,
    rulesReady: true,
    invitationsEnabled: true,
    copyReceiveEnabled: true,
    bootstrapAppId: APP_ID,
    sharedReadFamilyIds: ['family_owner', 'family_friend1', 'family_friend2'],
    approveChapterText: async () => true,
    signMedia: async () => { throw new Error('unexpected raw media'); },
    webRead: async (ctx: Def, cmd: Def) => {
      assert.equal(ctx.OPENID, 'owner');
      if (cmd.ref !== webStoryId) return { status: 'invalid' };
      const row = { title: '第一章', id: 1, version: 3 };
      if (cmd.op === 'sendContext') {
        return { status: 'ok', linked: true, ref: webStoryId, scopes: { films: versions }, fullProjectAvailable: true };
      }
      return cmd.op === 'read'
        ? { status: 'ok', title: '网页故事', chapters: [row] }
        : { status: 'ok', ...row, text: '网页正文' };
    },
    webFilm: async (_ctx: Def, _id: string, stamp = versions[0].createdAt) => ({
      versions,
      film: { exportedAt: stamp, url: `https://film.invalid/${stamp}`, storyboard: ['private'] },
    }),
  });
  const call = (who: string, action: string, data: Def = {}) =>
    service({ APPID: APP_ID, OPENID: who }, { action, ...data });

  // 1) book-people notice for private web invite matches auto-join behavior (no approval wait claim)
  const { p } = await mountBookPeople(async (data) => service({ APPID: APP_ID, OPENID: 'owner' }, data));
  p.onLoad({ storyId: webStoryId });
  await p.refresh();
  p.addPerson();
  p.enterName({ detail: { value: '网页亲友' } });
  p.chooseChapters({ detail: { value: ['chapter-web-1'] } });
  await p.saveAccess();
  assert.equal(p.data.shareReady, true);
  assert.doesNotMatch(p.data.notice, /请回到这里核对接收人/);
  assert.match(p.data.notice, /对方打开后即可加入/);
  const unboundToken = p.data.shareToken;

  // Unbound private web invite auto-approves on accept; second account cannot reuse it
  const autoAccepted = await call('friend1', 'inviteAccept', { token: unboundToken });
  assert.equal(autoAccepted.status, 'approved');
  await assert.rejects(call('friend2', 'inviteAccept', { token: unboundToken }), { code: 'STORY_FORBIDDEN' });

  // Scope isolation: single chapter has no filmUrl and no full-project entry
  const readChapter = await call('friend1', 'sharedRead', { familyId: 'family_owner', storyId: webStoryId });
  assert.deepEqual(readChapter.chapters.map((c: Def) => c.id), ['chapter-web-1']);
  assert.equal(readChapter.chapters[0].filmUrl, undefined);
  assert.doesNotMatch(JSON.stringify(readChapter), /https:\/\/film\.invalid/);

  // 2) Specific film scope returns ONLY that version's filmUrl (not the newer film)
  const filmInv = await call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: webStoryId,
    inviteeName: '成片亲友',
    chapterIds: ['chapter-film-1795935931786'], permissions: { read: true },
  });
  await call('friend2', 'inviteAccept', { token: filmInv.token });
  const readFilm = await call('friend2', 'sharedRead', { familyId: 'family_owner', storyId: webStoryId });
  assert.deepEqual(readFilm.chapters.map((c: Def) => c.filmUrl), ['https://film.invalid/1795935931786']);
  assert.doesNotMatch(JSON.stringify(readFilm), /1798378191742|网页正文|private/);

  // 3) Full-project scope attaches latest filmUrl and guidance text
  await call('owner', 'inviteSetAccess', {
    familyId: 'family_owner', storyId: webStoryId, invitationId: filmInv.invitationId,
    chapterIds: ['chapter-full-project'], permissions: { read: true },
  });
  const readFull = await call('friend2', 'sharedRead', { familyId: 'family_owner', storyId: webStoryId });
  assert.equal(readFull.chapters[0].id, 'chapter-full-project');
  assert.equal(readFull.chapters[0].filmUrl, 'https://film.invalid/1798378191742');
  assert.match(readFull.chapters[0].content[0].text, /完整工程共创权限/);

  // 4) Bound targetMemberId private web invite allows only the bound account
  const f1Id = await resolveStoryIdentity(f.repo, { APPID: APP_ID, OPENID: 'friend1' }, { bootstrapAppId: APP_ID });
  f.tables.set('family_members:family_owner_web-bound-1', {
    familyId: 'family_owner', memberId: 'web-bound-1', id: 'web-bound-1',
    accountId: f1Id.accountId, name: '绑定亲友', relation: '姐姐', avatarText: '绑',
    role: 'contributor', kind: 'person',
  });
  const boundInv = await call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: webStoryId,
    chapterIds: ['chapter-web-1'], permissions: { read: true },
    targetMemberId: 'web-bound-1',
  });
  await assert.rejects(call('friend2', 'inviteAccept', { token: boundInv.token }), { code: 'STORY_FORBIDDEN' });
  await call('owner', 'inviteRevoke', { familyId: 'family_owner', storyId: webStoryId, invitationId: p.data.selectedInvitationId });
  const boundAccepted = await call('friend1', 'inviteAccept', { token: boundInv.token });
  assert.equal(boundAccepted.status, 'approved');

  // 5) Public web invite (requireApproval: true) still requires inviteApply -> inviteDecide and shows requests in book-people
  const pubInv = await call('owner', 'inviteCreate', {
    familyId: 'family_owner', storyId: webStoryId,
    inviteeName: '公开亲友',
    chapterIds: ['chapter-web-1'], permissions: { read: true },
    requireApproval: true,
  });
  await assert.rejects(call('friend2', 'inviteAccept', { token: pubInv.token }), { code: 'STORY_INVITE_APPROVAL_REQUIRED' });
  const applied = await call('friend2', 'inviteApply', { token: pubInv.token, displayName: '公开申请者' });
  assert.equal(applied.status, 'pending');
  assert.ok(applied.verificationCode);
  await p.refresh();
  const pubRow = p.data.people.find((r: Def) => r.invitationId === pubInv.invitationId);
  assert.ok(pubRow);
  assert.match(pubRow.label, /待核对接收人/);
  p.openPerson({ currentTarget: { dataset: { key: pubRow.key } } });
  assert.equal(p.data.requests.length, 1);
  assert.equal(p.data.requests[0].applicantId, applied.applicantId);
  (globalThis as any).wx.showModal = () => Promise.resolve({ confirm: true, content: applied.verificationCode });
  await p.confirmPerson({ currentTarget: { dataset: { id: applied.applicantId } } });
  await call('owner', 'inviteRevoke', { familyId: 'family_owner', storyId: webStoryId, invitationId: boundInv.invitationId });
  // Note: friend2 already had an active grant on filmInv; confirmPerson rejects duplicate active grant unless revoked first.
  // Verify the invitation remains pending and unapproved until friend2's prior grant is cleared.
  assert.equal(f.tables.get(`story_invitations:${pubInv.invitationId}`).status, 'pending');
  await call('owner', 'inviteRevoke', { familyId: 'family_owner', storyId: webStoryId, invitationId: filmInv.invitationId });
  await p.confirmPerson({ currentTarget: { dataset: { id: applied.applicantId } } });
  assert.equal(f.tables.get(`story_invitations:${pubInv.invitationId}`).status, 'approved');
});
