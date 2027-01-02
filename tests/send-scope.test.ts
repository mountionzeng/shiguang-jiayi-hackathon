import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

type Definition = Record<string, any>;
let sendDef: Definition | undefined;
async function definition() {
  if (!sendDef) {
    let captured: Definition | undefined;
    const prior = (globalThis as any).Page;
    (globalThis as any).Page = (d: Definition) => { captured = d; };
    try { await import('../miniprogram/packages/story-sharing/pages/send/index'); }
    finally { (globalThis as any).Page = prior; }
    assert.ok(captured);
    sendDef = captured;
  }
  return sendDef;
}
const chapter = (id: number) => ({ id, key: `chapter-web-${id}`, title: `第 ${id} 章`, version: 1 });
const draftChapter = () => ({ id: 0, key: 'chapter-web-' + 'a'.repeat(40), title: '当前发布稿', version: 1 });
const film = (at: number) => ({ createdAt: at, key: `chapter-film-${at}`, durationSec: 5, shotCount: 1, editable: true });
const AT1 = 1767000000000, AT2 = 1767000001000;

/** 服务端认可的两种真实章节形态，外加网页端核验出的成片版本。 */
function contextFor(chapters: any[], films: any[] = [], extras: any = {}) {
  return {
    status: 'ok', linked: true, sourceKind: 'web', ref: 'story-web-7-' + 'a'.repeat(32), title: '渡口',
    scopes: { chapters, films }, collaborators: [],
    actions: { inviteCollaborate: { available: true },
      webInviteLink: { available: true, supportsPublicApproval: false },
      shareFilm: { available: films.length > 0 }, showcaseCard: { available: true } },
    ...extras,
  };
}

/**
 * 把发送页跑起来并真点一次「生成网页邀请链接」，返回服务端收到的那条 command。
 * 全程只造虚构数据；请求不会离开本地测试进程。
 */
async function issue(context: any, rows: Array<{ id: string; checked?: boolean; isFilm?: boolean }>, extra: any = {}) {
  const calls: any[] = [];
  const prior = (globalThis as any).wx;
  (globalThis as any).wx = {
    env: { USER_DATA_PATH: '/tmp/wb' },
    cloud: { callFunction: async ({ data }: any) => {
      calls.push(data);
      const cmd = data.command || {};
      if (cmd.op === 'createWebInvite') return { result: { status: 'ok', id: '3f1a2b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b',
        url: 'https://www.drinkingtime.top/collaborate/3f1a2b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b/' + 'a'.repeat(64),
        path: '/collaborate/3f1a2b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b/' + 'a'.repeat(64),
        mode: cmd.mode, scopeKind: cmd.scopeKind, hasVideoAccess: false, hasRawMaterialAccess: false } };
      return { result: { status: 'ok' } };
    } },
    setClipboardData: ({ success }: any) => success && success(),
    arrayBufferToBase64: () => '',
    getFileSystemManager: () => ({ writeFile: ({ success }: any) => success && success() }),
    hideShareMenu: () => {}, setStorageSync: () => {}, getStorageSync: () => '',
    ...extra.wx,
  };
  try {
    const def = await definition();
    const p: any = { ...def, data: structuredClone(def.data) };
    p.setData = (v: any) => Object.assign(p.data, v);
    p.sendContext = context;
    p.snapshot = { storyId: 'story-websync-7-' + 'a'.repeat(32), revisionId: 'revision-1', version: 1,
      title: '渡口', coverImageId: '', accountScope: 'owner', chapters: [] };
    p.epoch = 1; p.hidden = false; p.filmEpoch = 0; p.webInviteId = ''; p.webInviteRef = '';
    p.busy = () => false;
    Object.assign(p.data, { mode: 'invite', track: 'private', loading: false, locked: false,
      sourceView: extra.sourceView || 'contents', scope: extra.scope || 'chapters' });
    p.data.chapters = rows.map(row => ({ id: row.id, title: row.id, text: '', characterCount: 0,
      checked: row.checked !== false, isFilm: row.isFilm, detail: row.isFilm ? '指定成片' : '正文章节' }));
    p.snapshot.chapters = p.data.chapters.map((row: any) => ({ id: row.id, title: row.title, text: '', characterCount: 0 }));
    if (extra.useFull !== undefined) p.data.useFull = extra.useFull;
    if (extra.fullAvailable !== undefined) p.data.fullAvailable = extra.fullAvailable;
    if (extra.callApplyServerScopes) p.applyServerScopes(context, 1);
    if (extra.previous) {
      p.webInviteId = 'previous';
      p.webInviteRef = context.ref;
      p.data.webLinkReady = true;
    }
    await p.copyWebLink();
    return { calls, page: p, created: calls.find(c => c.command?.op === 'createWebInvite')?.command };
  } finally { (globalThis as any).wx = prior; }
}

test('换链撤销失败时保留旧链接的管理入口，不重复建链', async () => {
  const operations: string[] = [];
  const { page } = await issue(contextFor([chapter(11)]), [{ id: chapter(11).key }], { previous: true, wx: {
    cloud: { callFunction: async ({ data }: any) => {
      operations.push(data.command.op);
      return { result: { status: 'unavailable' } };
    } },
  } });
  assert.deepEqual(operations, ['revokeWebInvite']);
  assert.equal(page.webInviteId, 'previous');
  assert.equal(page.data.webLinkReady, true);
  assert.match(page.data.codeNotice, /旧链接/);
});

test('网页邀请在缺少 TextEncoder 的小程序里也能显示二维码和复制结果', async () => {
  const prior = globalThis.TextEncoder;
  try {
    (globalThis as any).TextEncoder = undefined;
    const { page } = await issue(contextFor([], [film(AT1)]), [{ id: film(AT1).key, isFilm: true }]);
    assert.equal(page.data.webLinkReady, true);
    assert.ok(page.data.webLinkQrPath);
    assert.match(page.data.codeNotice, /已复制/);
  } finally { globalThis.TextEncoder = prior; }
});

test('二维码写入及剪贴板失败仍显示可选择的链接和撤销入口', async () => {
  const { page } = await issue(contextFor([chapter(11)]), [{ id: chapter(11).key }], { wx: {
    setClipboardData: ({ fail }: any) => fail(),
    getFileSystemManager: () => ({ writeFile: ({ fail }: any) => fail() }),
  } });
  assert.equal(page.data.webLinkReady, true);
  assert.match(page.data.webLinkUrl, /^https:/);
  assert.equal(page.data.webLinkQrPath, '');
  assert.match(page.data.codeNotice, /长按/);
  assert.doesNotMatch(page.data.codeNotice, /已复制/);
  assert.ok(page.webInviteId);
  const template = readFileSync('miniprogram/packages/story-sharing/pages/send/index.wxml', 'utf8');
  assert.match(template, /{{codeNotice}}/);
  assert.match(template, /user-select="true"[^>]*>{{webLinkUrl}}/);
});

test('整本书只按 chapters + 全部章节号开放，绝不变成 full', async () => {
  const context = contextFor([chapter(11), chapter(12), chapter(13)], [film(AT1)]);
  const { created, page } = await issue(context, [chapter(11), chapter(12), chapter(13)].map(c => ({ id: c.key })), { scope: 'book' });
  assert.ok(created, '整本书也必须真的签出链接');
  assert.equal(created.mode, 'edit');
  assert.equal(created.scopeKind, 'chapters');
  assert.deepEqual(created.chapterIds, [11, 12, 13]);
  assert.equal(created.filmExportedAts, undefined, '没勾的成片不能顺带开放');
  assert.equal(page.data.grantKind, '');
});

test('只选指定成片 → films，只有 filmExportedAts，不带章节', async () => {
  const { created } = await issue(contextFor([chapter(11)], [film(AT1), film(AT2)]),
    [{ id: `chapter-film-${AT1}`, isFilm: true }], { sourceView: 'film' });
  assert.ok(created);
  assert.equal(created.scopeKind, 'films');
  assert.deepEqual(created.filmExportedAts, [AT1]);
  assert.equal(created.chapterIds, undefined);
});

test('从指定成片切到整本书，隐藏的成片勾选和完整权限都不能一起发出', async () => {
  const context = contextFor([chapter(11)], [film(AT1)]);
  const rows = [{ id: 'chapter-web-11', checked: false }, { id: `chapter-film-${AT1}`, isFilm: true }];
  const { page, created } = await issue(context, rows, { sourceView: 'film', scope: 'book' });
  assert.equal(created.scopeKind, 'chapters');
  assert.deepEqual(created.chapterIds, [11]);
  assert.equal(created.filmExportedAts, undefined);
  const choose = (scope: string) => page.chooseScope({ currentTarget: { dataset: { scope } } });
  choose('chapters');
  assert.equal(page.data.selectionSummary, '1 部成片');
  assert.equal(page.data.grantKind, 'films');
  page.chooseChapters({ detail: { value: rows.map(row => row.id) } });
  assert.equal(page.data.selectionSummary, '1 章 · 1 部成片');
  assert.equal(page.data.previewLine, '共 1 章 · 1 部成片');
  page.data.fullAvailable = true;
  page.chooseFull();
  assert.equal(page.data.grantKind, 'full');
  choose('book');
  assert.equal(page.data.useFull, false);
  assert.equal(page.data.selectionSummary, '1 章');
  assert.equal(page.data.grantKind, 'chapters');
  assert.deepEqual(page.grantedIds(), ['chapter-web-11']);
});

test('章节与成片一起选 → chapters_and_films，两列都传且非空', async () => {
  const { created } = await issue(contextFor([chapter(11), chapter(12)], [film(AT1)]),
    [{ id: 'chapter-web-11' }, { id: `chapter-film-${AT1}`, isFilm: true }]);
  assert.ok(created);
  assert.equal(created.scopeKind, 'chapters_and_films');
  assert.deepEqual(created.chapterIds, [11]);
  assert.deepEqual(created.filmExportedAts, [AT1]);
});

test('已有完整共创必须显式点开才用 full；默认仍是勾选的范围', async () => {
  const full = { threadId: 't', authorName: '小林', role: 'author', scopeKind: 'full',
    grantedChapterIds: null, grantedFilmExportedAts: null, hasVideoAccess: true, hasRawMaterialAccess: true,
    push: true, receive: true };
  const context = contextFor([chapter(11)], [film(AT1)], { collaborators: [full] });
  const off = await issue(context, [{ id: 'chapter-web-11' }], { fullAvailable: true, useFull: false });
  assert.equal(off.created.scopeKind, 'chapters');
  const on = await issue(context, [{ id: 'chapter-web-11' }], { fullAvailable: true, useFull: true });
  assert.equal(on.created.scopeKind, 'full');
  assert.equal(on.created.chapterIds, undefined, 'full 不能带章节列表');
  assert.equal(on.created.filmExportedAts, undefined, 'full 不能带成片列表');
  assert.ok(on.page.data.codeNotice.includes('原始素材'), '用了 full 要如实说明开放面');
});

test('形态一：只有平台发布稿的故事，chapterIds 只能是 [0]', async () => {
  const context = contextFor([draftChapter()], []);
  const { created } = await issue(context, [{ id: draftChapter().key }], { sourceView: 'film' });
  assert.ok(created, '《满城》这类无独立章节的故事也要能共创');
  assert.equal(created.scopeKind, 'chapters');
  assert.deepEqual(created.chapterIds, [0]);
  assert.equal(created.filmExportedAts, undefined);
});

test('形态二：有正文章节的故事，chapterIds 不带 0', async () => {
  const { created } = await issue(contextFor([chapter(11), chapter(12)], []),
    [{ id: 'chapter-web-11' }, { id: 'chapter-web-12' }]);
  assert.ok(created);
  assert.deepEqual(created.chapterIds, [11, 12]);
  assert.ok(!created.chapterIds.includes(0));
});

test('[0,11,12] 是客户端造出来的非法组合，必须本地就挡住，不发请求', async () => {
  const context = contextFor([draftChapter(), chapter(11), chapter(12)], []);
  const { created, page } = await issue(context,
    [{ id: draftChapter().key }, { id: 'chapter-web-11' }, { id: 'chapter-web-12' }]);
  assert.equal(created, undefined, '平台草稿 0 不能与正常章节混传');
  assert.match(page.data.codeNotice, /不能和单章一起开放/);
  // 与云端范围换算和错误映射对齐：草稿 0 与正文章节混传必须被拒绝，并映射 invalid_chapter_scope。
  const { scopeForKeys } = require('../cloudfunctions/storyBooks/collaborationScope.js');
  assert.throws(
    () => scopeForKeys([draftChapter().key, 'chapter-web-11', 'chapter-web-12']),
    (err: any) => err?.reason === 'draft_with_chapters',
  );
  const webBookClient = readFileSync('cloudfunctions/storyBooks/webBookClient.js', 'utf8');
  assert.match(webBookClient, /invalid_chapter_scope/);
});

test('网页端没报过的章节号不能送过去碰运气', async () => {
  const { created, page } = await issue(contextFor([chapter(11)], []), [{ id: 'chapter-web-99' }]);
  assert.equal(created, undefined);
  assert.match(page.data.codeNotice, /网页端没有的章节/);
});

test('从成片进来默认只勾这一版成片，不默认开放文章章节', async () => {
  const context = contextFor([chapter(11), chapter(12)], [film(AT1), film(AT2)]);
  const { created } = await issue(context, [], { sourceView: 'film', callApplyServerScopes: true });
  assert.ok(created);
  assert.equal(created.scopeKind, 'films');
  assert.deepEqual(created.filmExportedAts, [AT1]);
  assert.equal(created.chapterIds, undefined);
});

async function sendPage(callFunction: (request: any) => Promise<any>, run: (page: any) => Promise<void>) {
  const prior = (globalThis as any).wx;
  (globalThis as any).wx = { cloud: { callFunction }, env: { USER_DATA_PATH: '/tmp' }, hideShareMenu() {},
    getFileSystemManager: () => ({ writeFile: ({ success }: any) => success() }) };
  try {
    const def = await definition();
    const page = { ...def, hidden: false, data: structuredClone(def.data),
      setData(values: any) { Object.assign(this.data, values); } };
    await run(page);
  } finally { (globalThis as any).wx = prior; }
}

test('统一发送页私发和公开都要求作者授权；不可用时不签只读卡', async () => {
  const calls: any[] = [];
  let copy = true;
  await sendPage(async ({ data }) => {
    calls.push(data);
    return { result: data.action === 'capabilities' ? { familyId: 'family_owner', copy }
      : data.action === 'inviteCreate' ? { invitationId: 'test-invite', token: 'test-token', requireApproval: data.requireApproval } : { codeBase64: 'YQ==' } };
  }, async p => {
    const row = { id: 'chapter-native', checked: true, text: '虚构正文', characterCount: 4 };
    p.snapshot = { storyId: 'story-native', chapters: [row] };
    Object.assign(p.data, { inviteeName: '小陈', chapters: [row] });
    p.updateSelection();
    assert.equal(p.data.inviteSelectionReady, true, '未关联网页的原生章节也能邀请');
    await p.checkInvitationCapability(p.epoch);
    for (const track of ['private', 'public']) {
      p.data.track = track;
      await p.prepareInvitation();
      assert.equal(p.data.shareReady, true);
    }
    const requests = calls.filter(c => c.action === 'inviteCreate');
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.deepEqual(request.permissions, { read: true, edit: false, forward: false, copy: true });
      assert.deepEqual(request.chapterIds, ['chapter-native']);
    }
    assert.equal(requests[0].requireApproval, undefined);
    assert.equal(requests[1].requireApproval, true);
    p.chooseMode({ currentTarget: { dataset: { mode: 'card' } } });
    p.chooseMode({ currentTarget: { dataset: { mode: 'invite' } } });
    copy = false;
    await p.checkInvitationCapability(p.epoch);
    await p.prepareInvitation();
    assert.equal(calls.filter(c => c.action === 'inviteCreate').length, 2);
    assert.equal(p.data.shareReady, false);
    assert.match(p.data.inviteNotice, /没有生成只读邀请/);
  });
});

test('成片统一发送默认仅观看，签当前版本，不发作者邀请，失败后可重试', async () => {
  const calls: any[] = [];
  const proof = 'X'.repeat(16) + '.' + 'b'.repeat(64);
  await sendPage(async ({ data }) => {
    calls.push(data);
    return { result: calls.length === 1 ? { error: 'film_unavailable' } : { proof } };
  }, async p => {
    p.onLoad({ sourceView: 'film', storyId: 'story-native', exportedAt: String(AT1) });
    assert.equal(p.data.mode, 'watch');
    await p.prepareWatch();
    assert.equal(p.data.filmReady, false);
    assert.match(p.data.filmNotice, /请重试/);
    await p.prepareWatch();
    assert.equal(p.data.filmReady, true);
    assert.equal(p.onShareAppMessage().path, '/pages/book/book?filmShare=' + proof);
    assert.deepEqual(calls, Array.from({ length: 2 }, () => ({ action: 'mailboxShareBookFilm', storyId: 'story-native', exportedAt: AT1 })));
    p.chooseMode({ currentTarget: { dataset: { mode: 'invite' } } });
    assert.equal(p.onShareAppMessage().path, '/pages/index/index');
  });
});

test('原收件箱成片仅按原凭据自动准备播放卡，不能切成共创', async () => {
  const calls: any[] = [];
  const mailboxId = '3f1a2b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b', mailboxToken = 'X'.repeat(43);
  await sendPage(async ({ data }) => { calls.push(data); return { result: { proof: 'X'.repeat(16) + '.' + 'b'.repeat(64) } }; }, async p => {
    p.onLoad({ sourceView: 'film', mailboxId, mailboxToken });
    await p.refresh();
    assert.equal(p.data.filmReady, true);
    p.chooseMode({ currentTarget: { dataset: { mode: 'invite' } } });
    assert.equal(p.data.mode, 'watch');
    assert.deepEqual(calls, [{ action: 'mailboxShareFilm', id: mailboxId, token: mailboxToken }]);
  });
});

test('原生关联故事在视频页发微信邀请卡片时，成片键改走网页 ref 路由并拦截混选', async () => {
  const calls: any[] = [];
  const webRef = 'story-web-127-' + 'c'.repeat(32);
  const filmKey = 'chapter-film-' + AT1;
  await sendPage(async ({ data }) => {
    calls.push(data);
    return {
      result: data.action === 'inviteCreate'
        ? { invitationId: 'inv-film-1', token: 'tok-film-1' }
        : { codeBase64: 'YQ==' },
    };
  }, async p => {
    p.familyId = 'family_owner';
    p.authorInviteAvailable = true;
    const nativeCh = { id: 'chapter-native', title: '第一章', text: '正文', characterCount: 2, checked: false, isFilm: false };
    const filmCh = { id: filmKey, title: '成片', text: '', characterCount: 0, checked: true, isFilm: true };
    p.snapshot = { storyId: 'story-native', chapters: [nativeCh, filmCh] };
    p.sendContext = {
      status: 'ok',
      linked: true,
      sourceKind: 'native_linked',
      ref: webRef,
      scopes: { chapters: [], films: [{ createdAt: AT1, key: filmKey, durationSec: 99, shotCount: 19, editable: false }] },
      actions: { inviteCollaborate: { available: true } },
    };
    Object.assign(p.data, { mode: 'invite', scope: 'chapters', track: 'private', inviteeName: 'Jane', relation: '朋友', chapters: [nativeCh, filmCh] });
    p.updateSelection();

    // 1. 仅选网页成片键：必须改传 context.ref 才能走 storyBooks.webBook 校验
    await p.prepareInvitation();
    assert.equal(p.data.shareReady, true);
    const created1 = calls.filter(c => c.action === 'inviteCreate');
    assert.equal(created1.length, 1);
    assert.equal(created1[0].storyId, webRef);
    assert.deepEqual(created1[0].chapterIds, [filmKey]);

    // 2. 混选原生章节与网页成片键：直接拦截，不发 inviteCreate
    p.data.chapters = [{ ...nativeCh, checked: true }, { ...filmCh, checked: true }];
    p.updateSelection();
    await p.prepareInvitation();
    assert.equal(calls.filter(c => c.action === 'inviteCreate').length, 1);
    assert.match(p.data.inviteNotice, /分开发送/);

    // 3. 仅选原生章节：保持原 story-native
    p.data.chapters = [{ ...nativeCh, checked: true }, { ...filmCh, checked: false }];
    p.updateSelection();
    await p.prepareInvitation();
    const created2 = calls.filter(c => c.action === 'inviteCreate');
    assert.equal(created2.length, 2);
    assert.equal(created2[1].storyId, 'story-native');
    assert.deepEqual(created2[1].chapterIds, ['chapter-native']);
  });
});

test('精简发送页：免填称呼可一键生成微信邀请，且按钮总数净减少', async () => {
  const calls: any[] = [];
  await sendPage(async ({ data }) => {
    calls.push(data);
    return {
      result: data.action === 'inviteCreate'
        ? { invitationId: 'inv-default-name', token: 'tok-default-name' }
        : { codeBase64: 'YQ==' },
    };
  }, async p => {
    p.familyId = 'family_owner';
    p.authorInviteAvailable = true;
    const row = { id: 'chapter-native', title: '第一章', text: '正文', characterCount: 2, checked: true, isFilm: false };
    p.snapshot = { storyId: 'story-native', chapters: [row] };
    Object.assign(p.data, { mode: 'invite', scope: 'chapters', inviteeName: '', relation: '朋友', chapters: [row] });
    p.updateSelection();
    await p.prepareInvitation();
    assert.equal(p.data.shareReady, true);
    const created = calls.find(c => c.action === 'inviteCreate');
    assert.equal(created.inviteeName, '朋友');
  });
  const template = readFileSync('miniprogram/packages/story-sharing/pages/send/index.wxml', 'utf8');
  const buttonCount = (template.match(/<button/g) || []).length;
  assert.ok(buttonCount < 20, `按钮数应严格少于旧版 20，当前为 ${buttonCount}`);
  assert.doesNotMatch(template, /回到书稿|重新选择内容/);
});

test('完整工程共创：主动勾选后可直接生成微信邀请卡片（chapter-full-project），公开档拒绝且混选拒绝', async () => {
  const { scopeForKeys } = require('../cloudfunctions/storyBooks/collaborationScope.js');
  assert.deepEqual(scopeForKeys(['chapter-full-project']), { scopeKind: 'full', chapterIds: [], filmExportedAts: [] });
  assert.throws(() => scopeForKeys(['chapter-full-project', 'chapter-web-11']), (err: any) => err?.reason === 'full_with_other_scope');
  assert.throws(() => scopeForKeys(['chapter-full-project', `chapter-film-${AT1}`]), (err: any) => err?.reason === 'full_with_other_scope');

  const calls: any[] = [];
  await sendPage(async ({ data }) => {
    calls.push(data);
    return {
      result: data.action === 'inviteCreate'
        ? { invitationId: 'inv-full-1', token: 'tok-full-1' }
        : { codeBase64: 'YQ==' },
    };
  }, async p => {
    const context = contextFor([draftChapter()], [film(AT1)], { fullProjectAvailable: true });
    p.familyId = 'family_owner';
    p.authorInviteAvailable = true;
    p.sendContext = context;
    p.snapshot = { storyId: 'story-native', chapters: [] };
    p.data.mode = 'invite';
    p.data.track = 'private';
    p.data.fullAvailable = true;
    p.data.useFull = false;
    p.applyServerScopes(context, 1);
    // 默认绝不自动开启 full
    assert.equal(p.data.useFull, false);
    assert.equal(p.data.fullAvailable, true);
    // 主动切换为完整工程共创
    p.chooseFull();
    assert.equal(p.data.useFull, true);
    assert.equal(p.data.grantKind, 'full');
    assert.equal(p.data.inviteSelectionReady, true);
    assert.deepEqual(p.grantedIds(), ['chapter-full-project']);
    await p.prepareInvitation();
    assert.equal(p.data.shareReady, true);
    const created = calls.find(c => c.action === 'inviteCreate');
    assert.ok(created);
    assert.equal(created.storyId, context.ref);
    assert.deepEqual(created.chapterIds, ['chapter-full-project']);
    // 公开档禁止 full
    p.data.track = 'public';
    p.data.useFull = true;
    p.updateSelection();
    assert.equal(p.data.inviteSelectionReady, false);
  });
});

test('私发完整工程共创：接受邀请即自动加入并同步 full，sharedRead 附带最新可播放成片且无成片也不失败', async () => {
  const { fixture } = require('./helpers/story-access-fixture');
  const { createStoryService } = require('../cloudfunctions/storyBooks/service');
  const storyId = 'story-web-9-' + 'c'.repeat(32);
  const runCase = async (filmResult: () => Promise<any>) => {
    const { repo, account } = fixture();
    account('owner');
    account('friend');
    account('other');
    const synced: any[] = [];
    const service = createStoryService(repo, {
      accessEnabled: true,
      rulesReady: true,
      invitationsEnabled: true,
      copyReceiveEnabled: true,
      bootstrapAppId: 'wx-original',
      sharedReadFamilyIds: ['family_owner'],
      approveChapterText: async () => true,
      webRead: async (_ctx: any, cmd: any) => cmd.op === 'sendContext'
        ? { status: 'ok', linked: true, ref: storyId, fullProjectAvailable: true, scopes: { films: [{ createdAt: AT1, durationSec: 99 }] } }
        : { status: 'ok', title: '满城', chapters: [{ id: 1, title: '第一章', version: 1 }] },
      webFilm: filmResult,
      syncCollaboration: async (_ctx: any, input: any) => { synced.push(input); return { status: 'ok', state: 'active' }; },
    });
    const call = (who: string, action: string, data: any = {}) =>
      service({ APPID: 'wx-original', OPENID: who }, { action, ...data });
    const created = await call('owner', 'inviteCreate', {
      familyId: 'family_owner', storyId, chapterIds: ['chapter-full-project'],
      permissions: { read: true, copy: true }, inviteeName: 'Jane', relation: '朋友',
    });
    const accepted = await call('friend', 'inviteAccept', { token: created.token });
    assert.equal(accepted.status, 'approved');
    assert.equal(accepted.verificationCode, '');
    await assert.rejects(call('other', 'inviteAccept', { token: created.token }), { code: 'STORY_FORBIDDEN' });
    assert.equal(synced.length, 1);
    assert.equal(synced[0].scopeKind, 'full');
    assert.equal('chapterIds' in synced[0], false);
    assert.equal('filmExportedAts' in synced[0], false);
    return call('friend', 'sharedRead', { familyId: 'family_owner', storyId });
  };

  const withFilm = await runCase(async () => ({
    versions: [{ createdAt: AT1, durationSec: 99 }],
    film: { exportedAt: AT1, url: 'https://test.invalid/mancheng-99s.mp4' },
  }));
  assert.equal(withFilm.chapters[0].id, 'chapter-full-project');
  assert.equal(withFilm.chapters[0].filmUrl, 'https://test.invalid/mancheng-99s.mp4');
  assert.equal(withFilm.chapters[0].canKeepFilm, undefined);
  assert.doesNotMatch(JSON.stringify(withFilm.chapters[0].content), /https?:\/\//);

  const withoutFilm = await runCase(async () => { throw new Error('no film'); });
  assert.equal(withoutFilm.chapters[0].id, 'chapter-full-project');
  assert.equal(withoutFilm.chapters[0].filmUrl, undefined);
});
