const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/story-access-fixture');
const { createStoryService } = require('../cloudfunctions/storyBooks/service');
const core = require('../cloudfunctions/storyBooks/core');

/*
 * 统一发送卡片的后端缺口：邀请小程序码短凭据 + 公开邀请强制审批。
 * 全部只走真实 dispatcher（和线上同一入口），不直接调用内部模块。
 */
async function setup({ codes } = {}) {
  const f = fixture();
  f.account('owner'); f.account('friend'); f.account('gatecrasher');
  const generated = codes || [];
  const service = createStoryService(f.repo, { approveChapterText: async () => true,
    accessEnabled: true, rulesReady: true, invitationsEnabled: true, copyReceiveEnabled: true,
    bootstrapAppId: 'wx-original', sharedReadFamilyIds: ['family_owner', 'family_friend', 'family_gatecrasher'],
    inviteCode: async input => { generated.push(input); return Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]); },
    envVersion: 'trial',
  });
  const call = (who, action, input = {}) => service({ APPID: 'wx-original', OPENID: who }, { action, ...input });
  await call('owner', 'create', { storyId: 'story-a', title: '周末', writingMode: 'objective', memoryIds: [], requestId: 'create-story-a' });
  f.tables.get('stories:family_owner_story-a').currentRevisionId = 'revision-a';
  const chapters = [
    { id: 'chapter-one', title: '第一镜', memoryIds: [], content: [{ text: '清晨的窗。' }] },
    { id: 'chapter-two', title: '第二镜', memoryIds: [], content: [{ text: '傍晚的桥。' }] },
  ];
  f.tables.set('biography_drafts:family_owner_revision-a', { familyId: 'family_owner', storyId: 'story-a', revision: { id: 'revision-a', storyId: 'story-a', draft: {
    title: '周末', chapters, ...core.flatten(chapters), sourceCount: 0, generatedAt: '', generationMode: 'local-demo',
  } } });
  return { ...f, call, generated };
}

const createInvite = (f, extra = {}) => f.call('owner', 'inviteCreate', {
  familyId: 'family_owner', storyId: 'story-a', chapterIds: ['chapter-one'],
  permissions: { read: true, forward: false, copy: true }, inviteeName: '小陈', ...extra,
});

test('私发邀请仍是默认：requireApproval 缺省为 false，可直接加入', async () => {
  const f = await setup();
  const created = await createInvite(f);
  assert.equal(created.requireApproval, false);
  const joined = await f.call('friend', 'inviteAccept', { token: created.token });
  assert.equal(joined.status, 'approved');
  const read = await f.call('friend', 'sharedRead', { familyId: 'family_owner', storyId: 'story-a' });
  assert.equal(read.capabilities.copy, true);
  assert.equal(read.capabilities.sharedEdit, false);
  assert.equal(read.capabilities.forward, false);
});

test('邀请小程序码用不超过 32 字节的短 scene，落地再换回真实邀请', async () => {
  const f = await setup();
  const created = await createInvite(f);
  const qr = await f.call('owner', 'inviteQrCode', { invitationId: created.invitationId });
  assert.match(qr.sceneCode, /^i_[a-f0-9]{20}$/);
  assert.ok(Buffer.byteLength(qr.sceneCode, 'utf8') <= 32, 'scene 必须塞得进 wxacode.getUnlimited 的 32 字节上限');
  assert.equal(qr.codeBase64, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]).toString('base64'));
  const sent = f.generated.at(-1);
  assert.equal(sent.scene, qr.sceneCode);
  assert.equal(sent.page, 'packages/story-sharing/pages/invite/index');
  assert.equal(sent.envVersion, 'trial');
  assert.equal(sent.checkPath, false);
  // 记录里只有关系引用，绝不出现书名或正文。
  const record = f.tables.get(`story_invite_scenes:${qr.sceneCode}`);
  assert.equal(record.invitationId, created.invitationId);
  assert.equal(record.storyId, 'story-a');
  assert.equal(JSON.stringify(record).includes('周末'), false);
  assert.equal(JSON.stringify(record).includes('清晨'), false);
  // 重复签发复用同一短码，不重复写记录。
  const again = await f.call('owner', 'inviteQrCode', { invitationId: created.invitationId });
  assert.equal(again.sceneCode, qr.sceneCode);
  // 扫码落地：解析出真实邀请与审批要求。
  const resolved = await f.call('friend', 'inviteSceneResolve', { sceneCode: qr.sceneCode });
  assert.equal(resolved.invitationId, created.invitationId);
  assert.equal(resolved.requireApproval, false);
});

test('只有书的主人能为邀请签发小程序码', async () => {
  const f = await setup();
  const created = await createInvite(f);
  await assert.rejects(() => f.call('friend', 'inviteQrCode', { invitationId: created.invitationId }), /不可访问|暂未开放|失效/);
  assert.equal(f.generated.length, 0);
});

test('公开邀请必须经主人确认：不能直接加入，且需逐项申请', async () => {
  const f = await setup();
  const created = await createInvite(f, { requireApproval: true });
  assert.equal(created.requireApproval, true);
  // 直接被邀请方 accept 必须被拦下。
  await assert.rejects(() => f.call('friend', 'inviteAccept', { token: created.token }), /需要作者确认/);
  const invited = f.tables.get(`story_invitations:${created.invitationId}`);
  assert.equal(invited.status, 'pending');
  assert.equal(invited.recipientPrincipalId, undefined);
  // 扫码落地明确告知需要审批。
  const qr = await f.call('owner', 'inviteQrCode', { invitationId: created.invitationId });
  const resolved = await f.call('friend', 'inviteSceneResolve', { sceneCode: qr.sceneCode });
  assert.equal(resolved.requireApproval, true);
  // 申请进入 pending，并给出核对码。
  const applied = await f.call('friend', 'inviteApply', { token: created.token, displayName: '小陈' });
  assert.equal(applied.status, 'pending');
  assert.match(applied.verificationCode, /^[a-f0-9]{8}$/);
  await assert.rejects(f.call('friend', 'sharedRead', { familyId: 'family_owner', storyId: 'story-a' }), /不可访问/);
  // 主人核对通过后才拿到授权。
  await f.call('owner', 'inviteDecide', { familyId: 'family_owner', storyId: 'story-a', invitationId: created.invitationId,
    applicantId: applied.applicantId, verificationCode: applied.verificationCode, decision: 'approve' });
  const after = f.tables.get(`story_invitations:${created.invitationId}`);
  assert.equal(after.status, 'approved');
  const read = await f.call('friend', 'sharedRead', { familyId: 'family_owner', storyId: 'story-a' });
  assert.deepEqual(read.chapters.map(c => c.id), ['chapter-one']);
  assert.equal(read.capabilities.copy, true);
  assert.equal(read.capabilities.sharedEdit, false);
});

test('撤销公开邀请后，短码立即失效', async () => {
  const f = await setup();
  const created = await createInvite(f, { requireApproval: true });
  const qr = await f.call('owner', 'inviteQrCode', { invitationId: created.invitationId });
  assert.equal(f.tables.get(`story_invite_scenes:${qr.sceneCode}`).revoked, false);
  await f.call('owner', 'inviteRevoke', { familyId: 'family_owner', storyId: 'story-a', invitationId: created.invitationId });
  assert.equal(f.tables.get(`story_invite_scenes:${qr.sceneCode}`).revoked, true);
  await assert.rejects(() => f.call('friend', 'inviteSceneResolve', { sceneCode: qr.sceneCode }), /已经失效/);
});

test('公开邀请的申请不被他人冒领，其它账号各自留痕', async () => {
  const f = await setup();
  const created = await createInvite(f, { requireApproval: true });
  const first = await f.call('friend', 'inviteApply', { token: created.token, displayName: '小陈' });
  const second = await f.call('gatecrasher', 'inviteApply', { token: created.token, displayName: '陌生人' });
  assert.notEqual(first.applicantId, second.applicantId);
  const inv = f.tables.get(`story_invitations:${created.invitationId}`);
  assert.equal(inv.applicants.length, 2);
  assert.deepEqual(inv.applicants.map(a => a.status), ['pending', 'pending']);
  // 主人只放行其中一位，另一位不因此获得授权。
  await f.call('owner', 'inviteDecide', { familyId: 'family_owner', storyId: 'story-a', invitationId: created.invitationId,
    applicantId: second.applicantId, verificationCode: second.verificationCode, decision: 'approve' });
  await assert.rejects(() => f.call('friend', 'sharedRead', { familyId: 'family_owner', storyId: 'story-a' }), /不可访问/);
  const read = await f.call('gatecrasher', 'sharedRead', { familyId: 'family_owner', storyId: 'story-a' });
  assert.deepEqual(read.chapters.map(c => c.id), ['chapter-one']);
});

test('非主人不能代开公开审批，伪造的 requireApproval 会被拒绝', async () => {
  const f = await setup();
  // 让 friend 先进来，再试图以被邀请方身份开公开审批。
  const created = await createInvite(f);
  await f.call('friend', 'inviteAccept', { token: created.token });
  await assert.rejects(() => f.call('friend', 'inviteCreate', { familyId: 'family_owner', storyId: 'story-a',
    chapterIds: ['chapter-one'], permissions: { read: true, forward: false, copy: false }, inviteeName: '某人', requireApproval: true }),
  /不可访问|暂未开放|上限|已存在/);
  await assert.rejects(() => f.call('owner', 'inviteCreate', { familyId: 'family_owner', storyId: 'story-a',
    chapterIds: ['chapter-one'], permissions: { read: true, forward: false, copy: false }, inviteeName: '某人', requireApproval: 'yes' }),
  /不可访问|暂未开放/);
});

test('签发、解析和撤销邀请小程序码前均惰性确保 story_invite_scenes 集合存在', async () => {
  const f = await setup();
  const ensured = [];
  f.repo.ensureCollection = async name => { ensured.push(name); };
  const created = await createInvite(f, { requireApproval: true });
  const qr = await f.call('owner', 'inviteQrCode', { invitationId: created.invitationId });
  await f.call('friend', 'inviteSceneResolve', { sceneCode: qr.sceneCode });
  await f.call('owner', 'inviteRevoke', { familyId: 'family_owner', storyId: 'story-a', invitationId: created.invitationId });
  assert.deepEqual(ensured, ['story_invite_scenes', 'story_invite_scenes', 'story_invite_scenes']);
});

test('受邀方持小程序码 sceneCode 可查看、接受私发邀请、申请公开审批并退出；撤销后立即失效', async () => {
  const f = await setup();
  const created = await createInvite(f);
  const qr = await f.call('owner', 'inviteQrCode', { invitationId: created.invitationId });
  const status = await f.call('friend', 'inviteGet', { sceneCode: qr.sceneCode });
  assert.equal(status.status, 'unrequested');
  const joined = await f.call('friend', 'inviteAccept', { sceneCode: qr.sceneCode });
  assert.equal(joined.status, 'approved');
  await f.call('friend', 'inviteLeave', { sceneCode: qr.sceneCode });
  await assert.rejects(() => f.call('friend', 'inviteGet', { sceneCode: qr.sceneCode }), /已经失效|不可访问/);

  const pub = await createInvite(f, { requireApproval: true, inviteeName: '公开好友' });
  const pubQr = await f.call('owner', 'inviteQrCode', { invitationId: pub.invitationId });
  const applied = await f.call('gatecrasher', 'inviteApply', { sceneCode: pubQr.sceneCode, displayName: '陌生人' });
  assert.equal(applied.status, 'pending');
  await f.call('owner', 'inviteRevoke', { familyId: 'family_owner', storyId: 'story-a', invitationId: pub.invitationId });
  await assert.rejects(() => f.call('gatecrasher', 'inviteGet', { sceneCode: pubQr.sceneCode }), /已经失效|不可访问/);
});

test('webBook 支持通过小程序码 sceneCode 解析网页故事邀请，且撤销后拒绝装载', async () => {
  const { webBook } = require('../cloudfunctions/storyBooks/webBook');
  const f = await setup();
  const storyRef = 'story-web-7-' + 'a'.repeat(32);
  const invId = 'b'.repeat(64);
  const sceneCode = 'i_' + 'c'.repeat(20);
  const ownerSpace = f.tables.get('story_principal_spaces:family_owner');
  f.tables.set(`story_invitations:${invId}`, {
    familyId: 'family_owner', storyId: storyRef, status: 'pending', expiresAtMs: Date.now() + 60_000,
    ownerPrincipalId: ownerSpace.principalId, creatorPrincipalId: ownerSpace.principalId,
    chapterIds: ['chapter-film-1000'], permissions: { read: true, forward: false, copy: true }, applicants: [],
  });
  f.tables.set(`story_invite_scenes:${sceneCode}`, {
    invitationId: invId, familyId: 'family_owner', storyId: storyRef, revoked: false, expiresAtMs: Date.now() + 60_000,
  });
  const loaded = await webBook(f.repo, { principalId: 'principal_friend', familyId: 'family_friend' },
    { action: 'inviteGet', sceneCode },
    {
      bootstrapAppId: 'wx-original',
      webRead: async (_ctx, cmd) => cmd.op === 'sendContext'
        ? { status: 'ok', linked: true, ref: storyRef, scopes: { films: [{ createdAt: 1000, durationSec: 6 }] } }
        : { status: 'ok', title: '网页故事', chapters: [] },
      webFilm: async () => ({ versions: [] }),
    },
    new Set(['family_owner']));
  assert.ok(await loaded.get('stories', `family_owner_${storyRef}`));

  f.tables.set(`story_invite_scenes:${sceneCode}`, {
    ...f.tables.get(`story_invite_scenes:${sceneCode}`), revoked: true,
  });
  const revokedView = await webBook(f.repo, { principalId: 'principal_friend', familyId: 'family_friend' },
    { action: 'inviteGet', sceneCode },
    { bootstrapAppId: 'wx-original', webRead: async () => { throw new Error('should not be called'); }, webFilm: async () => ({ versions: [] }) },
    new Set(['family_owner']));
  assert.equal(revokedView, f.repo);
});

test('邀请落地页收到 options.scene 时按受邀方模式读取 inviteGet', async () => {
  const prevPage = global.Page;
  const prevWx = global.wx;
  let pageDef;
  global.Page = def => { pageDef = def; };
  global.wx = { hideShareMenu() {}, cloud: { async callFunction({ data }) {
    calls.push(data);
    return { result: { status: 'unrequested', inviteeName: '朋友', requireApproval: false } };
  } } };
  const calls = [];
  const p = require.resolve('../miniprogram/packages/story-sharing/pages/invite/index.ts');
  delete require.cache[p];
  try {
    require(p);
    const scene = 'i_' + 'd'.repeat(20);
    const inst = {
      ...pageDef,
      data: { ...pageDef.data },
      setData(patch) { Object.assign(this.data, patch); },
    };
    inst.onLoad({ scene: encodeURIComponent(scene) });
    assert.equal(inst.data.recipient, true);
    await inst.refresh();
    assert.equal(calls[0].action, 'inviteGet');
    assert.equal(calls[0].sceneCode, scene);
  } finally {
    global.Page = prevPage;
    global.wx = prevWx;
  }
});
