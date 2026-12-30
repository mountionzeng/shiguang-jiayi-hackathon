const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/story-access-fixture');
const { createStoryService } = require('../cloudfunctions/storyBooks/service');
const {
  relationIdFor, listWebOnlyCollaborators, validateWebScope,
} = require('../cloudfunctions/storyBooks/peopleCollaboration');

const storyId = 'story-web-1-' + 'a'.repeat(32);
const peer = 'shiguang:' + 'b'.repeat(64);
const otherPeer = 'shiguang:' + 'c'.repeat(64);
const relationId = relationIdFor(storyId, peer);
const collaborator = (over = {}) => ({
  state: 'active', role: 'author', authorName: '小林', peerSubject: peer,
  threadId: 'thread-secret', handoffId: 'handoff-secret', copyRef: 'story-web-9-' + 'd'.repeat(32),
  scopeKind: 'chapters', grantedChapterIds: [31], grantedFilmExportedAts: null,
  hasVideoAccess: false, hasRawMaterialAccess: false,
  grantVersion: 3, grantState: 'active',
  preferences: { owner: { push: true, receive: true }, peer: { push: false, receive: true } },
  ...over,
});

function setup(collaborators, extra = {}) {
  const { repo, account } = fixture();
  account('owner');
  const calls = [];
  const service = createStoryService(repo, {
    accessEnabled: true, rulesReady: true, invitationsEnabled: true,
    bootstrapAppId: 'wx-original', sharedReadFamilyIds: ['family_owner'],
    inspectCollaboration: async (_ctx, id, subject) => {
      calls.push({ op: 'inspect', id, subject });
      return { status: 'ok', linked: true, collaborators };
    },
    syncCollaboration: async (_ctx, input) => {
      calls.push({ op: 'sync', input });
      return { status: 'ok', state: 'active', scopeUpdated: true };
    },
    revokeCollaboration: async (_ctx, id, subject, invitationId, opts) => {
      calls.push({ op: 'revoke', id, subject, invitationId, opts });
      return { status: 'ok', alreadyRevoked: false };
    },
    ...extra,
  });
  const call = (openid, data) =>
    service({ APPID: 'wx-original', OPENID: openid }, { action: 'webCollaborator', storyId, ...data });
  return { call, calls };
}

test('a relation key is derived from the trusted subject, never from a name', () => {
  assert.match(relationId, /^[a-f0-9]{64}$/);
  assert.equal(relationIdFor(storyId, peer), relationId, '同一个可信身份稳定复用同一个句柄');
  assert.notEqual(relationIdFor(storyId, otherPeer), relationId);
  assert.notEqual(relationIdFor('story-web-2-' + 'a'.repeat(32), peer), relationId);
  // 姓名完全相同、身份不同，也不能落到同一条关系上。
  assert.notEqual(relationIdFor(storyId, 'shiguang:' + 'e'.repeat(64)), relationId);
});

test('web-only rows: a verified collaborator is manageable, an unverified one stays read-only with a reason', async () => {
  const list = [collaborator(), collaborator({ peerSubject: null, state: 'pending_web_login', authorName: '待登录的人' })];
  const rows = await listWebOnlyCollaborators({}, { bootstrapAppId: 'wx-original' }, storyId, [], 'owner', list);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].manageable, true);
  assert.equal(rows[0].relationId, relationId);
  assert.equal(rows[0].role, 'author');
  assert.equal(rows[0].grantVersion, 3);
  assert.equal(rows[0].grantState, 'active');
  assert.equal(rows[1].manageable, false);
  assert.match(rows[1].readOnlyReason, /登录网页/);
  // 网页侧身份与内部 id 一概不进小程序。
  for (const row of rows) {
    assert.equal('peerSubject' in row, false);
    assert.equal('threadId' in row, false);
    assert.equal('handoffId' in row, false);
    assert.equal('copyRef' in row, false);
    assert.equal('invitationId' in row, false);
  }
});

test('scope validation follows the four real B-side combinations', () => {
  assert.equal(validateWebScope({ scopeKind: 'chapters', chapterIds: [11, 12] }).ok, true);
  assert.equal(validateWebScope({ scopeKind: 'films', filmExportedAts: [1767000000000] }).ok, true);
  assert.equal(validateWebScope({ scopeKind: 'chapters_and_films', chapterIds: [11], filmExportedAts: [1767000000000] }).ok, true);
  assert.equal(validateWebScope({ scopeKind: 'full' }).ok, true);
  assert.equal(validateWebScope({ scopeKind: 'full', chapterIds: [11] }).code, 'invalid_scope_combination');
  assert.equal(validateWebScope({ scopeKind: 'chapters', chapterIds: [11], filmExportedAts: [1] }).code, 'invalid_chapter_scope');
  assert.equal(validateWebScope({ scopeKind: 'films', chapterIds: [11], filmExportedAts: [1] }).code, 'invalid_film_scope');
  assert.equal(validateWebScope({ scopeKind: 'chapters_and_films', chapterIds: [11] }).code, 'invalid_scope_combination');
  // 平台发布草稿 0 与正文章节是同一位置的两种形态，B 端明确拒绝混传。
  assert.equal(validateWebScope({ scopeKind: 'chapters', chapterIds: [0, 11, 12] }).code, 'invalid_chapter_scope');
  assert.equal(validateWebScope({ scopeKind: 'chapters', chapterIds: [0] }).ok, true);
});

test('detail shows the latest web state without leaking the web identity', async () => {
  const { call, calls } = setup([collaborator()]);
  const reply = await call('owner', { op: 'detail', relationId });
  assert.equal(reply.ok, true);
  assert.equal(reply.relation.scopeKind, 'chapters');
  assert.deepEqual(reply.relation.grantedChapterIds, [31]);
  assert.equal(reply.relation.grantVersion, 3);
  assert.deepEqual(reply.relation.preferences, {
    owner: { push: true, receive: true }, friend: { push: false, receive: true },
  });
  for (const key of ['peerSubject', 'threadId', 'handoffId', 'copyRef']) assert.equal(key in reply.relation, false);
  assert.deepEqual(calls.map(c => c.op), ['inspect']);
});

test('setAccess narrows the range with a fresh version and the original relation key', async () => {
  const { call, calls } = setup([collaborator()]);
  const reply = await call('owner', {
    op: 'setAccess', relationId, expectedVersion: 3,
    scopeKind: 'chapters_and_films', chapterIds: [31], filmExportedAts: [1767000000000],
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.grantVersion, 4);
  const sync = calls.find(c => c.op === 'sync');
  assert.ok(sync, '改权必须真的发到网页端');
  assert.equal(sync.input.peerSubject, peer);
  assert.equal(sync.input.invitationId, relationId);
  assert.equal(sync.input.invitationStatus, 'approved');
  assert.equal(sync.input.role, 'author');
  assert.equal(sync.input.scopeKind, 'chapters_and_films');
  assert.deepEqual(sync.input.chapterIds, [31]);
  assert.deepEqual(sync.input.filmExportedAts, [1767000000000]);
  assert.equal(sync.input.allowScopeUpdate, true);
  assert.equal(sync.input.grantVersion, 4);
});

test('a stale intent never resends the old range after the web state moved on', async () => {
  const { call, calls } = setup([collaborator({ grantVersion: 7, scopeKind: 'chapters', grantedChapterIds: [11] })]);
  const reply = await call('owner', { op: 'setAccess', relationId, expectedVersion: 3, scopeKind: 'chapters', chapterIds: [31] });
  assert.equal(reply.ok, false);
  assert.equal(reply.code, 'stale_grant_version');
  assert.match(reply.reason, /刷新/);
  assert.equal(calls.some(c => c.op === 'sync'), false, '旧意图不能再拿去改权');
});

test('an invalid or empty range is refused before any web call', async () => {
  const { call, calls } = setup([collaborator()]);
  for (const scope of [
    { scopeKind: 'chapters', chapterIds: [0, 11, 12] },
    { scopeKind: 'full', chapterIds: [31] },
    { scopeKind: 'chapters_and_films', chapterIds: [31] },
  ]) {
    const reply = await call('owner', { op: 'setAccess', relationId, expectedVersion: 3, ...scope });
    assert.equal(reply.ok, false);
    assert.ok(reply.code.startsWith('invalid_'));
  }
  assert.equal(calls.some(c => c.op === 'sync'), false);
});

test('a readonly or revoked web relation can only be removed, never widened', async () => {
  const { call, calls } = setup([collaborator({ role: 'reader', grantState: 'revoked' })]);
  const reply = await call('owner', { op: 'setAccess', relationId, expectedVersion: 3, scopeKind: 'chapters', chapterIds: [31] });
  assert.equal(reply.ok, false);
  assert.equal(reply.code, 'read_only_grant');
  assert.equal(calls.some(c => c.op === 'sync'), false);
});

test('revoke resolves the peer without sending a synthetic invitation id; stale intents are refused', async () => {
  const { call, calls } = setup([collaborator()]);
  const ok = await call('owner', { op: 'revoke', relationId, expectedVersion: 3 });
  assert.equal(ok.ok, true);
  assert.equal(ok.grantVersion, 4);
  const revoke = calls.find(c => c.op === 'revoke');
  assert.equal(revoke.subject, peer);
  assert.equal(revoke.invitationId, undefined);
  assert.deepEqual(revoke.opts, { reason: 'revoked', grantVersion: 4 });
  const stale = await call('owner', { op: 'revoke', relationId, expectedVersion: 2 });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'stale_grant_version');
  assert.equal(calls.filter(c => c.op === 'revoke').length, 1);
});

test('identity that cannot be trusted stays read-only and cannot be managed by name', async () => {
  const { call, calls } = setup([
    collaborator({ peerSubject: null, state: 'pending_web_login', authorName: '小林' }),
    collaborator({ authorName: '小林', peerSubject: otherPeer, state: 'active', grantVersion: 5 }),
  ]);
  // 名单里两个同叫「小林」的人，客户端只能拿可信身份派生出的那个句柄。
  const other = relationIdFor(storyId, otherPeer);
  for (const op of ['detail', 'setAccess', 'revoke']) {
    const reply = await call('owner', { op, relationId: 'f'.repeat(64), expectedVersion: 0,
      scopeKind: 'chapters', chapterIds: [31] });
    assert.equal(reply.ok, false);
    assert.equal(reply.code, 'relation_unavailable');
  }
  assert.equal(calls.some(c => c.op === 'sync' || c.op === 'revoke'), false);
  // 换一个可信句柄，服务端只认那个 subject，不会按姓名选错人。
  const detail = await call('owner', { op: 'detail', relationId: other });
  assert.equal(detail.ok, true);
  assert.equal(detail.relation.grantVersion, 5);
});

test('conflicts are reported with their code, never silently swallowed', async () => {
  const error = Object.assign(new Error('对方刚好也在改这个协作关系，请稍后重试。'), { code: 'collaboration_busy' });
  const { call } = setup([collaborator()], {
    syncCollaboration: async () => { throw error; },
    revokeCollaboration: async () => { throw Object.assign(new Error('版本已过期'), { code: 'stale_grant_version' }); },
  });
  const changed = await call('owner', { op: 'setAccess', relationId, expectedVersion: 3, scopeKind: 'chapters', chapterIds: [31] });
  assert.equal(changed.ok, false);
  assert.equal(changed.code, 'collaboration_busy');
  const revoked = await call('owner', { op: 'revoke', relationId, expectedVersion: 3 });
  assert.equal(revoked.ok, false);
  assert.equal(revoked.code, 'stale_grant_version');
});

test('only the owner, a real web story and a well-formed relation key can use this channel', async () => {
  const { call, calls } = setup([collaborator()]);
  for (const data of [
    { relationId: 'short' }, { op: 'unknown', relationId },
  ]) {
    const reply = await call('owner', { op: 'detail', ...data });
    assert.equal(reply.ok, false);
  }
  const wrongStory = await call('owner', { op: 'detail', relationId, storyId: 'story-native-id' });
  assert.equal(wrongStory.ok, false);
  assert.equal(calls.length, 0);
});
