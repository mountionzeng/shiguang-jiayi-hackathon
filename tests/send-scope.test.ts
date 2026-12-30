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
    await p.copyWebLink();
    return { calls, page: p, created: calls.find(c => c.command?.op === 'createWebInvite')?.command };
  } finally { (globalThis as any).wx = prior; }
}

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
  // 与 B 端真实实现对齐：selectionForScope 里 0 与正文章节/其它章节混传一律拒绝。
  const b = readFileSync('/Users/yuandai/Documents/New project/story-send-20261230/B-web/server/services/wechatPeopleCollaboration.ts', 'utf8');
  assert.match(b, /requested\.chapterIds\.includes\(0\)/);
  assert.match(b, /invalid_chapter_scope/);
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
