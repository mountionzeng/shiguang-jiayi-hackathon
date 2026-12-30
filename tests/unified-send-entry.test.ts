import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const wxml = readFileSync('miniprogram/pages/book/book.wxml', 'utf8');
const ts = readFileSync('miniprogram/pages/book/book.ts', 'utf8');

/** 文章与成片共用右上角「发送」：本轮把成片里另开的转发入口收敛掉。 */
test('the film view no longer has its own forward entry', () => {
  assert.ok(!wxml.includes('准备转发视频'), '旧「准备转发视频」入口必须删掉');
  assert.ok(!wxml.includes('data-film-share="true"'), '旧的第三方转发分享按钮必须删掉');
  assert.ok(!wxml.includes('class="film-entry"'), '成片里不再有单独的转发区');
  assert.ok(!ts.includes('async prepareFilmForward()'), '对应的处理函数也要清掉');
  assert.ok(!wxml.includes('shareBusy:'), '模板数据里不再带旧的转发状态');
});

test('the send button is present both for articles and for the film version', () => {
  // 主包导航栏只剩一个「发送」按钮：成片态不再用 !bookFilmOpen 把它藏起来。
  assert.ok(!wxml.includes('wx:if="{{!openingChapter && !panel && !bookFilmOpen}}"'),
    '顶栏按钮组不能因为打开成片就整体隐藏');
  const sendTags = [...wxml.matchAll(/<button[^>]*bindtap="sendCurrentArticle"[^>]*>/g)].map(m => m[0]);
  assert.equal(sendTags.length, 2, '文章导航栏与书架视频导航栏各有一个「发送」');
  assert.ok(sendTags.some(tag => tag.includes('bookFilmOpen || draft')), '成片态也要能看到「发送」');
  // 书架直接打开的视频走 mailboxBookMode 那条导航栏，那里同样要有发送。
  const mailboxNav = wxml.slice(wxml.indexOf('wx:if="{{mailboxBookMode}}"'), wxml.indexOf('<template wx:if="{{bookFilmOpen}}"'));
  assert.ok(mailboxNav.includes('bindtap="sendCurrentArticle"'), '书架直接打开的视频也要有右上角发送');
  assert.ok(mailboxNav.includes('!forwardedFilm'), '收到的成片是别人副本，不能从这里再发起共创');
});

test('one send card URL carries the version being viewed, never a second route', () => {
  assert.ok(ts.includes("const view = filmMode ? 'film' : this.data.view"));
  const route = readFileSync('miniprogram/services/bookSend.ts', 'utf8');
  const media = readFileSync('miniprogram/packages/web-mailbox/pages/workspace/index.ts', 'utf8');
  assert.ok(route.includes("'&sourceView=' + view"));
  assert.ok(ts.includes('sendCardPath(storyId, view, exportedAt'));
  assert.ok(media.includes('sendCardPath(this.ref, "film", this.exportTime)'));
  assert.match(readFileSync('miniprogram/packages/web-mailbox/pages/workspace/index.wxml', 'utf8'), /canSendFilm[^>]*bindtap="sendFilm">发送/);
  assert.ok(ts.includes('exportedAt'), '看成片进来要带当前成片版本');
  assert.ok(ts.includes('!filmMode') && ts.includes('allArticlesSynced'),
    '只有文章态才需要先收尾正文草稿');
  assert.equal(((ts + media + route).match(/\/packages\/story-sharing\/pages\/send\/index/g) || []).length, 1,
    '发送卡片页只能有一条跳转');
});

/** 真跑 openSendCard：三种视图都落到同一页，只是 sourceView/exportedAt 不同。 */
test('openSendCard routes contents, chapter and film to the same page', async () => {
  let definition: any;
  (globalThis as any).Page = (value: any) => { definition = value; };
  await import('../miniprogram/pages/book/book');
  const urls: string[] = [];
  (globalThis as any).wx = {
    navigateTo: ({ url, success }: any) => { urls.push(url); if (success) success(); },
    hideShareMenu() {}, getWindowInfo: () => ({ windowHeight: 800, windowWidth: 400 }),
  };
  const make = (patch: any) => {
    const p: any = { ...definition, data: { ...definition.data, ...patch }, unloaded: false, sendEpoch: 0,
      sendSnapshot: undefined, activeChapterId: 'chapter-a',
      finishEditing: async () => true, allArticlesSynced: async () => true,
      setData(v: any) { Object.assign(this.data, v); } };
    p.story = { id: 'story-x', version: 3, sourcePolicyRequired: false };
    return p;
  };
  const contents = make({ view: 'contents', draft: {}, panel: '', protectedCopy: false, savedRevisionId: 'rev-1', storyId: 'story-x' });
  await contents.openSendCard();
  const film = make({ view: 'contents', draft: {}, panel: '', protectedCopy: false, savedRevisionId: 'rev-1',
    storyId: 'story-x', bookFilmOpen: true, bookFilm: { exportedAt: 1767000000000 } });
  await film.openSendCard();
  // 书架直接打开的视频：没有本地书稿版本，只有 storyId。
  const direct = make({ view: 'contents', draft: null, panel: '', protectedCopy: false, savedRevisionId: '',
    storyId: 'story-x', bookFilmOpen: true, mailboxBookMode: true, directVideo: true,
    bookFilm: { exportedAt: 1767000000001 } });
  direct.story = undefined;
  await direct.openSendCard();
  assert.equal(urls.length, 3);
  for (const url of urls) assert.ok(url.startsWith('/packages/story-sharing/pages/send/index?'));
  assert.ok(urls[0].includes('sourceView=contents'));
  assert.ok(urls[1].includes('sourceView=film') && urls[1].includes('exportedAt=1767000000000'));
  assert.ok(urls[2].includes('sourceView=film') && !urls[2].includes('revisionId='),
    '没有本地书稿版本时不能编一个 revisionId');
  assert.ok(urls[2].includes('exportedAt=1767000000001'));
});
