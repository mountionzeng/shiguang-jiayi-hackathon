import test from 'node:test';
import assert from 'node:assert/strict';
import { formatStoryLocalTime, loadStoryFieldHistory, mergeFieldHistory, StoryFieldHistory } from '../miniprogram/services/storyBooks';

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
  assert.equal(page.fields[0].changes[0].headText, '最初写下', '首条新增与建立时间重复，不再摊开时间与人');
  assert.match(page.fields[0].latestText!, / · 妈妈 · 修改$/);
  assert.equal(page.fields[1].establishedText, '建立时间未记录');
  assert.match(page.fields[1].changes[0].headText!, /^最早可查记录 · .* · 妈妈 · 新增$/, '最早记录合进第一条');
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
  assert.equal(merged[0].changes[0].at, '2026-12-24T08:00:00.000Z');
});

test('历史面板里展开来历，面板关掉后迟到的响应不覆盖现有内容', async t => {
  const globals = globalThis as any, old = { wx: globals.wx, Page: globals.Page, getApp: globals.getApp };
  t.after(() => Object.assign(globals, old));
  let definition: any;
  globals.Page = (page: any) => { definition = page; };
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
  page.data.panel = '';
  const late = page.loadFieldHistory();
  releases.get('chapter-one')!({ result: { fields: [field('block-late')] } });
  await late;
  assert.equal(page.data.fieldHistory[0].key, 'block-aaa');
});
