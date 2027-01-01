import test from 'node:test';
import assert from 'node:assert/strict';
import { formatStoryBriefTime, formatStoryLocalTime, loadStoryFieldHistory, mergeFieldHistory, StoryFieldHistory } from '../miniprogram/services/storyBooks';

let bookDefinition: any;
const field = (key: string, overrides: Partial<StoryFieldHistory> = {}): StoryFieldHistory => ({ key, kind: 'text', label: '第 1 段',
  earliestAt: '2026-12-24T09:00:00.000Z', earliestBy: '妈妈', established: false,
  latest: { at: '2026-12-24T11:00:00.000Z', by: '妈妈', action: 'changed', before: '搬家那年是 1986 年。', after: '搬家那年是 1986 年，妹妹刚上学。', revisionId: 'revision-three' },
  changes: [
    { at: '2026-12-24T09:00:00.000Z', by: '妈妈', action: 'added', before: '', after: '搬家那年是 1985 年。', revisionId: 'revision-one' },
    { at: '2026-12-24T10:00:00.000Z', by: '妈妈', action: 'changed', before: '搬家那年是 1985 年。', after: '搬家那年是 1986 年。', revisionId: 'revision-two' },
    { at: '2026-12-24T11:00:00.000Z', by: '妈妈', action: 'changed', before: '搬家那年是 1986 年。', after: '搬家那年是 1986 年，妹妹刚上学。', revisionId: 'revision-three' },
  ], ...overrides });

test('逐栏来历复用同一个 history 动作，指定到一章；授权失败直接报错', async t => {
  const globals = globalThis as any, previous = { wx: globals.wx, getApp: globals.getApp };
  t.after(() => Object.assign(globals, previous));
  globals.getApp = () => ({ globalData: { cloudReady: true } });
  const calls: any[] = [];
  let denied = false;
  globals.wx = { cloud: { callFunction: async ({ data }: any) => {
    calls.push(data);
    return { result: denied ? { error: 'denied', code: 'STORY_FORBIDDEN' } : { fields: [field('block-aaa')], hasMore: false, nextBefore: '' } };
  } } };
  const page = await loadStoryFieldHistory('story-one', 'chapter-one');
  assert.equal(page.fields[0].key, 'block-aaa');
  assert.equal(page.hasMore, false);
  assert.deepEqual(calls.map(call => [call.action, call.storyId, call.chapterId, call.stateTransport]),
    [['history', 'story-one', 'chapter-one', 1]]);
  denied = true;
  await assert.rejects(loadStoryFieldHistory('story-one', 'chapter-one'), { code: 'STORY_FORBIDDEN' });
});

test('时间转成用户当地时间的自然中文，界面不再露出 ISO 时间戳', () => {
  assert.match(formatStoryLocalTime('2026-12-24T09:00:00.000Z'), /^(?:(?:今天|昨天) |(?:\d{4}年)?\d{1,2}月\d{1,2}日 )(?:凌晨|上午|中午|下午|晚上)\d{1,2}:\d{2}$/);
  assert.equal(formatStoryLocalTime(''),
    '', '无效时间不编造');
});

test('建立时间、新增记录和最早记录合并进栏头与第一条，减少重复', async t => {
  const globals = globalThis as any, previous = { wx: globals.wx, getApp: globals.getApp };
  t.after(() => Object.assign(globals, previous));
  globals.getApp = () => ({ globalData: { cloudReady: true } });
  globals.wx = { cloud: { callFunction: async () => ({ result: { fields: [
    field('block-new', { established: true, establishedAt: '2026-12-20T01:00:00.000Z', establishedBy: '妈妈' }),
    field('block-old'),
  ], hasMore: true, nextBefore: '2026-12-24T09:00:00.000Z' } }) } };
  const page = await loadStoryFieldHistory('story-one', 'chapter-one');
  assert.equal(page.hasMore, true);
  assert.match(page.fields[0].establishedText!, /^建立于 .* · 妈妈$/);
  assert.ok(!page.fields[0].establishedText!.includes('T'), '栏头没有技术时间戳');
  assert.equal(page.fields[0].changes[page.fields[0].changes.length-1].headText, '最初写下', '最早一条新增与建立时间重复，不再摊开时间与人');
  assert.equal(page.fields[0].changes[0].at, '2026-12-24T11:00:00.000Z', '完整历史默认从近到远');
  assert.match(page.fields[0].latestText!, / · 妈妈 · 修改$/);
  assert.equal(page.fields[1].establishedText, '建立时间未记录');
  assert.match(page.fields[1].changes[page.fields[1].changes.length-1].headText!, /^最早可查记录 · .* · 妈妈 · 新增$/, '最早记录合进最后一条');
  const shown = [page.fields[0].establishedText, page.fields[0].latestText,
    ...page.fields[0].changes.map(change => change.headText)].join(' ');
  assert.ok(!shown.includes('T') && !shown.includes('Z'), '展示字段不露出 ISO 时间戳');
});

test('追溯更早一窗时带游标，按栏合并不重复', async t => {
  const globals = globalThis as any, previous = { wx: globals.wx, getApp: globals.getApp };
  t.after(() => Object.assign(globals, previous));
  globals.getApp = () => ({ globalData: { cloudReady: true } });
  const calls: any[] = [];
  globals.wx = { cloud: { callFunction: async ({ data }: any) => {
    calls.push(data);
    return { result: { fields: [], hasMore: false, nextBefore: '' } };
  } } };
  await loadStoryFieldHistory('story-one', 'chapter-one', '2026-12-24T09:00:00.000Z');
  assert.equal(calls[0].before, '2026-12-24T09:00:00.000Z');
  const current = [field('block-aaa')];
  const older = [field('block-aaa', { changes: [
    { at: '2026-12-24T08:00:00.000Z', by: '妈妈', action: 'added', before: '', after: '更早', revisionId: 'revision-zero' },
    ...current[0].changes,
  ] })];
  const merged = mergeFieldHistory(current, older);
  assert.equal(merged.length, 1, '同一栏不新增第二张卡片');
  assert.equal(merged[0].changes.length, 4, '更早的记录补进来，已看过的三条不重复');
  assert.equal(merged[0].changes[0].at, '2026-12-24T11:00:00.000Z', '合并后仍从近到远');
  assert.equal(merged[0].changes[merged[0].changes.length-1].at, '2026-12-24T08:00:00.000Z');
});

test('历史面板里展开来历，面板关掉后迟到的响应不覆盖现有内容', async t => {
  const globals = globalThis as any, old = { wx: globals.wx, Page: globals.Page, getApp: globals.getApp };
  t.after(() => Object.assign(globals, old));
  let definition: any;
  globals.Page = (page: any) => { definition = page; bookDefinition = page; };
  globals.getApp = () => ({ globalData: { cloudReady: true } });
  await import('../miniprogram/pages/book/book');
  const releases = new Map<string, (value: any) => void>();
  globals.wx = { cloud: { callFunction: ({ data }: any) => new Promise(resolve => releases.set(String(data.chapterId || ''), resolve)) } };
  const page = { ...definition, activeChapterId: 'chapter-one', unloaded: false,
    data: { ...structuredClone(definition.data), panel: 'history', storyId: 'story-one' },
    setData(this: any, patch: any) { Object.assign(this.data, patch); },
    loadHistory: async () => {}, canLeaveEditor: () => true };
  const pending = page.loadFieldHistory();
  assert.equal(page.data.fieldHistoryLoading, true);
  releases.get('chapter-one')!({ result: { fields: [field('block-aaa')], hasMore: true, nextBefore: '2026-12-24T09:00:00.000Z' } });
  await pending;
  assert.equal(page.data.fieldHistory.length, 1);
  assert.equal(page.data.fieldHistory[0].changes.length, 3);
  assert.equal(page.data.fieldsOpen, false);
  assert.equal(page.data.fieldHasMore, true);
  page.toggleFields();
  assert.equal(page.data.fieldsOpen, true);
  page.toggleFieldDetail({ currentTarget: { dataset: { key: 'block-aaa' } } });
  assert.equal(page.data.fieldOpenKey, 'block-aaa', '点栏才看完整历史');
  page.toggleFieldDetail({ currentTarget: { dataset: { key: 'block-aaa' } } });
  assert.equal(page.data.fieldOpenKey, '');
  page.toggleFields();
  assert.equal(page.data.fieldsOpen, false);
  const late = page.loadFieldHistory();
  page.data.panel = '';
  releases.get('chapter-one')!({ result: { fields: [field('block-late')] } });
  await late;
  assert.equal(page.data.fieldHistory[0].key, 'block-aaa', '面板已关掉，迟到的响应不覆盖现有内容');
});

/* 第四轮：编辑块版本信息。简时间、署名规则、点版本号直达历史。 */
test('简时间越远信息越少：今天/昨天/日/月/去年/年，默认不带时分秒', () => {
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
  const now = new Date(), y = now.getFullYear(), m = now.getMonth() + 1, d = now.getDate();
  const yesterday = new Date(y, m - 1, d - 1);
  assert.equal(formatStoryBriefTime(now.toISOString()), '今天');
  assert.equal(formatStoryBriefTime(at(yesterday.getFullYear(), yesterday.getMonth() + 1, yesterday.getDate())), '昨天');
  if (d > 2) assert.equal(formatStoryBriefTime(at(y, m, 1)), '1日');
  const otherMonth = m > 1 ? m - 1 : m + 1;
  assert.equal(formatStoryBriefTime(at(y, otherMonth, 8, 10)), otherMonth + '月');
  assert.equal(formatStoryBriefTime(at(y - 1, 6, 12, 10)), '去年');
  assert.equal(formatStoryBriefTime(at(y - 2, 3, 20, 10)), (y - 2) + '年');
  assert.equal(formatStoryBriefTime(''), '', '无效时间不编造');
  for (const iso of [now.toISOString(), at(y, otherMonth, 8, 10), at(y - 1, 6, 12, 10)])
    assert.ok(!formatStoryBriefTime(iso).includes(':'), '默认不显示时分秒');
});

test('版本小字严格一行：自己不署名，简时间加第 N 版', async t => {
  const globals = globalThis as any, previous = { wx: globals.wx, getApp: globals.getApp };
  t.after(() => Object.assign(globals, previous));
  globals.getApp = () => ({ globalData: { cloudReady: true } });
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 28, 12).getTime() });
  const now = new Date(), otherMonth = 11;
  const changedByMom = { at: new Date(now.getFullYear(), otherMonth - 1, 8, 10).toISOString(), by: '妈妈', bySelf: false,
    action: 'changed' as const, before: '原来', after: '现在', revisionId: 'revision-six', version: 6 };
  globals.wx = { cloud: { callFunction: async () => ({ result: { fields: [
    field('block-aaa', { version: 5, versionKnown: true, established: true,
      establishedAt: '2026-12-20T01:00:00.000Z', establishedBy: '妈妈', establishedBySelf: true,
      latest: { at: now.toISOString(), by: '妈妈', bySelf: true, action: 'changed', before: '原来', after: '现在', revisionId: 'revision-five', version: 5 },
      changes: [changedByMom, { ...field('block-aaa').latest, bySelf: true, version: 5 }] }),
  ], hasMore: false, nextBefore: '' } }) } };
  const page = await loadStoryFieldHistory('story-one', 'chapter-one');
  const f = page.fields[0];
  assert.equal(f.selfLine, '今天 · 第 5 版 ›');
  assert.ok(!('contributionLine' in f), '下方严格只有一行小字，不再有额外贡献行');
  assert.ok(!('contribution' in f), '展示层不再生成额外贡献摘要');
  assert.ok(!f.selfLine!.includes('妈妈'), '自己的内容不署名');
  assert.ok(!f.establishedText!.includes('妈妈'), '栏头也不署自己的名字');
  assert.ok(!f.latestText!.includes('妈妈'));
  assert.equal(f.changes[0].headText!.includes('妈妈'), false, '历史里自己的改动同样不署名');
  assert.match(f.changes[0].headText!, /第 5 版$/, '自己的改动仍带当时的版号');
  assert.match(f.changes[1].headText!, / · 妈妈 · 修改 · 第 6 版$/, '他人的改动保留称呼与当时版号');
  assert.ok(f.changes.every(change => !change.headText!.includes('T') && !change.headText!.includes('Z')));
  assert.equal(f.changes[1].bySelf, false, '底层仍保留修改人是否本人的信息');
});

test('选中块只读一次元数据，点版本号按入口只显示这一块的历史', async t => {
  const globals = globalThis as any, old = { wx: globals.wx, Page: globals.Page, getApp: globals.getApp };
  t.after(() => Object.assign(globals, old));
  let definition: any = bookDefinition;
  globals.Page = (page: any) => { definition = page; };
  globals.getApp = () => ({ globalData: { cloudReady: true } });
  if (!definition) await import('../miniprogram/pages/book/book');
  const calls: any[] = [];
  let loadHistoryCalls = 0;
  const own = { at: new Date().toISOString(), by: '妈妈', bySelf: true, action: 'changed' as const,
    before: '', after: '', revisionId: 'revision-five', version: 5 };
  globals.wx = { cloud: { callFunction: async ({ data }: any) => {
    calls.push(data);
    // 按入口过滤：带 blockId 时服务端只回这一栏；块信息请求给整章摘要（含窗口外的块）。
    const fields = data.blockId ? [field('block-aaa', { version: 5, versionKnown: true, latest: own, changes: [own] })]
      : [field('block-aaa', { version: 5, versionKnown: true, latest: own, changes: [own] }),
         field('block-old', { label: '第 2 段', version: 2, versionKnown: true, latest: { ...own, version: 2 }, changes: [] })];
    return { result: { fields, hasMore: false, nextBefore: '' } };
  } } };
  const page: any = { ...definition, activeChapterId: 'chapter-one', unloaded: false,
    data: { ...structuredClone(definition.data), panel: '', view: 'chapter', storyId: 'story-one', editing: false },
    setData(this: any, patch: any) { Object.assign(this.data, patch); },
    loadHistory: async () => { loadHistoryCalls += 1; }, canLeaveEditor: () => true };
  page.ensureBlockInfo(); page.ensureBlockInfo();
  await new Promise(resolve => setTimeout(resolve, 10));
  const historyCalls = () => calls.filter(call => call.action === 'history' && call.chapterId);
  assert.equal(historyCalls().length, 1, '整章各块共用一次读取');
  assert.equal(historyCalls()[0].blocksOnly, 1, '块信息只读元数据，不拉正文全文');
  assert.equal(page.data.blockInfo['block-aaa'], '今天 · 第 5 版 ›');
  assert.equal(page.data.blockInfo['block-old'], '今天 · 第 2 版 ›', '最近 40 条窗口之外的块也有准确版本小字');
  await page.openBlockHistory({ detail: { blockId: 'block-aaa' } });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(page.data.panel, 'history');
  assert.equal(page.data.fieldsOpen, true, '不用先展开整本书的历史版本面板');
  assert.equal(page.data.fieldOpenKey, 'block-aaa', '直接定位到当前编辑块');
  assert.equal(historyCalls().length, 2, '按入口再读一次这一栏的详情');
  assert.equal(historyCalls()[1].blockId, 'block-aaa', '入口把内容过滤到这一块');
  assert.equal(historyCalls()[1].blocksOnly, undefined, '详情读取带正文，不是元数据摘要');
  assert.equal(page.data.fieldHistory.length, 1, '面板里不夹带其他段落的历史');
  assert.equal(page.data.fieldHistory[0].key, 'block-aaa');
  assert.equal(page.data.fieldBlockFilter, 'block-aaa', '单块入口标记，WXML 据此收起整本书版本信息和「1 栏」提示');
  assert.equal(loadHistoryCalls, 0, '单块模式不再读整本书的自动保存记录');
  assert.deepEqual(page.data.history, [], '不残留其他版本信息');
  assert.ok('block-old' in page.data.blockInfo, '块信息不被面板过滤冲掉');
  // 保存成功后刷新当前章的一行小字，不用等下次重新选块。
  page.refreshBlockInfo();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(historyCalls().length, 3, '保存后补一次轻量元数据读取');
  assert.equal(historyCalls()[2].blocksOnly, 1);
  // 原来的「历史版本」入口不受影响，仍看整本书。
  await page.toggleHistory();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(page.data.fieldBlockFilter, '', '原入口恢复整本书历史');
  assert.equal(loadHistoryCalls, 1);
});

test('署名两态：自己最新不署名、家人最新带称呼，下方始终只有一行', async t => {
  const globals = globalThis as any, previous = { wx: globals.wx, getApp: globals.getApp };
  t.after(() => Object.assign(globals, previous));
  globals.getApp = () => ({ globalData: { cloudReady: true } });
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 28, 12).getTime() });
  const now = new Date(), today = now.toISOString(), otherMonth = 10;
  const october = new Date(now.getFullYear(), otherMonth - 1, 8, 10).toISOString();
  const own = { at: today, by: '妈妈', bySelf: true, action: 'changed' as const, before: '', after: '', revisionId: 'r-own', version: 5 };
  const mom = { at: october, by: '妈妈', bySelf: false, action: 'changed' as const, before: '', after: '', revisionId: 'r-mom', version: 6 };
  globals.wx = { cloud: { callFunction: async () => ({ result: { fields: [
    field('block-own', { version: 5, latest: own, changes: [mom, own] }),
    field('block-mom', { version: 6, latest: mom, changes: [own, mom] }),
    field('block-only', { version: 4, latest: own, changes: [own] }),
  ], hasMore: false, nextBefore: '' } }) } };
  const page = await loadStoryFieldHistory('story-one', 'chapter-one');
  const [withMom, momLatest, only] = page.fields;
  assert.equal(withMom.selfLine, '今天 · 第 5 版 ›', '自己最新省略姓名');
  assert.equal(momLatest.selfLine, '妈妈 · ' + otherMonth + '月 · 第 6 版 ›', '家人最新改动主行带称呼');
  assert.equal(only.selfLine, '今天 · 第 5 版 ›');
  assert.ok(page.fields.every(item => !('contributionLine' in item)), '严格只有一行，其他历史贡献进版本详情看');
  assert.match(withMom.changes[1].headText!, / · 妈妈 · 修改 · 第 6 版$/, '历史贡献仍在详情里按相同规则署名');
});

test('同一段多处差异在详情里都标出位置，不改成整段删除线', async t => {
  const globals = globalThis as any, previous = { wx: globals.wx, getApp: globals.getApp };
  t.after(() => Object.assign(globals, previous));
  globals.getApp = () => ({ globalData: { cloudReady: true } });
  globals.wx = { cloud: { callFunction: async () => ({ result: { fields: [
    field('block-aaa', { changes: [{ at: '2026-12-24T09:00:00.000Z', by: '妈妈', action: 'changed',
      before: '…石榴树…', after: '…石榴树，是外公栽的…', revisionId: 'r-one', offset: 12, offsets: [12, 480] }] }),
  ], hasMore: false, nextBefore: '' } }) } };
  const page = await loadStoryFieldHistory('story-one', 'chapter-one');
  assert.equal(page.fields[0].changes[0].offsetText, '第 12、480 字附近');
  assert.ok(!page.fields[0].changes[0].after.includes('……'), '相同文字不重复摊开');
});

test('查看更早的修改时仍按当前入口过滤，不把别的段落带进来', async t => {
  const globals = globalThis as any, old = { wx: globals.wx, Page: globals.Page, getApp: globals.getApp };
  t.after(() => Object.assign(globals, old));
  let definition: any = bookDefinition;
  globals.Page = (page: any) => { definition = page; };
  globals.getApp = () => ({ globalData: { cloudReady: true } });
  if (!definition) await import('../miniprogram/pages/book/book');
  const calls: any[] = [];
  globals.wx = { cloud: { callFunction: async ({ data }: any) => {
    calls.push(data);
    return { result: { fields: [field('block-aaa')], hasMore: false, nextBefore: '' } };
  } } };
  const page: any = { ...definition, activeChapterId: 'chapter-one', unloaded: false,
    data: { ...structuredClone(definition.data), panel: 'history', storyId: 'story-one',
      fieldHasMore: true, fieldCursor: '2026-12-24T09:00:00.000Z', fieldLoadingMore: false },
    setData(this: any, patch: any) { Object.assign(this.data, patch); } };
  await page.loadFieldHistory('', 'block-aaa');
  page.data.fieldHasMore = true;
  page.data.fieldCursor = '2026-12-24T08:00:00.000Z';
  await page.loadMoreFieldHistory();
  assert.equal(calls[1].blockId, 'block-aaa', '追溯更早一窗仍只读这一块');
  assert.equal(calls[1].before, '2026-12-24T08:00:00.000Z');
});

test('上界时间诚实展示为「某某时间之前」，不冒充精确编辑时间或版号', async t => {
  const globals = globalThis as any, previous = { wx: globals.wx, getApp: globals.getApp };
  t.after(() => Object.assign(globals, previous));
  globals.getApp = () => ({ globalData: { cloudReady: true } });
  const now = new Date(), y = now.getFullYear(), m = now.getMonth() + 1, d = now.getDate();
  const at = (yr: number, mo: number, dy: number, h = 12) => new Date(yr, mo - 1, dy, h).toISOString();
  const yesterday = new Date(y, m - 1, d - 1);
  assert.equal(formatStoryBriefTime(now.toISOString(), true), '今天之前');
  assert.equal(formatStoryBriefTime(at(yesterday.getFullYear(), yesterday.getMonth() + 1, yesterday.getDate()), true), '昨天之前');
  if (d > 2) assert.equal(formatStoryBriefTime(at(y, m, 1), true), '1日之前');
  const otherMonth = m > 1 ? m - 1 : m + 1;
  assert.equal(formatStoryBriefTime(at(y, otherMonth, 8, 10), true), otherMonth + '月之前');
  assert.equal(formatStoryBriefTime(at(y - 1, 6, 12, 10), true), '去年之前');
  assert.equal(formatStoryBriefTime(at(y - 2, 3, 20, 10), true), (y - 2) + '年之前');
  assert.equal(formatStoryBriefTime('', true), '');
  assert.match(formatStoryLocalTime('2026-12-26T05:12:31.393Z', true), / 之前$/);
  assert.equal(formatStoryLocalTime('', true), '');

  const receivedAt = at(y, m, d > 3 ? d - 3 : 1, 13);
  const expectedBrief = formatStoryBriefTime(receivedAt, true);
  globals.wx = { cloud: { callFunction: async () => ({ result: { fields: [
    field('block-dai', {
      established: false,
      earliestAt: receivedAt,
      earliestBy: '岱',
      earliestBySelf: false,
      earliestTimeBefore: true,
      version: 0,
      versionKnown: false,
      latest: { at: receivedAt, by: '岱', bySelf: false, action: 'added', before: '', after: '旧段落', revisionId: 'rev-1', version: 0, timeBefore: true },
      changes: [{ at: receivedAt, by: '岱', bySelf: false, action: 'added', before: '', after: '旧段落', revisionId: 'rev-1', version: 0, timeBefore: true }],
    }),
  ], hasMore: false, nextBefore: '' } }) } };
  const page = await loadStoryFieldHistory('story-dai', 'chapter-wo');
  const item = page.fields[0];
  assert.equal(item.selfLine, '岱 · ' + expectedBrief + ' ›');
  assert.match(item.establishedText!, /^建立于 .* 之前$/);
  assert.equal(item.latestText, expectedBrief + ' · 岱 · 已有内容');
  assert.match(item.changes[0].headText!, /^最早可查记录 · .* 之前 · 岱 · 已有内容$/);
});
