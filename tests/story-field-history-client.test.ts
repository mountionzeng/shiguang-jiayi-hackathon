import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStoryFieldHistory } from '../miniprogram/services/storyBooks';

const field = (key: string) => ({ key, kind: 'text', label: '第 1 段', earliestAt: '2026-12-24T09:00:00.000Z',
  earliestBy: '妈妈', established: false, changes: [
    { at: '2026-12-24T09:00:00.000Z', by: '妈妈', action: 'added', before: '', after: '搬家那年是 1985 年。', revisionId: 'revision-one' },
    { at: '2026-12-24T10:00:00.000Z', by: '妈妈', action: 'changed', before: '搬家那年是 1985 年。', after: '搬家那年是 1986 年。', revisionId: 'revision-two' },
    { at: '2026-12-24T11:00:00.000Z', by: '妈妈', action: 'changed', before: '搬家那年是 1986 年。', after: '搬家那年是 1986 年，妹妹刚上学。', revisionId: 'revision-three' },
  ] });

test('逐栏来历复用同一个 history 动作，指定到一章；授权失败直接报错', async t => {
  const globals = globalThis as any, previous = { wx: globals.wx, getApp: globals.getApp };
  t.after(() => Object.assign(globals, previous));
  globals.getApp = () => ({ globalData: { cloudReady: true } });
  const calls: any[] = [];
  let denied = false;
  globals.wx = { cloud: { callFunction: async ({ data }: any) => {
    calls.push(data);
    return { result: denied ? { error: 'denied', code: 'STORY_FORBIDDEN' } : { fields: [field('block-aaa')] } };
  } } };
  const fields = await loadStoryFieldHistory('story-one', 'chapter-one');
  assert.equal(fields[0].key, 'block-aaa');
  assert.deepEqual(calls.map(call => [call.action, call.storyId, call.chapterId, call.stateTransport]),
    [['history', 'story-one', 'chapter-one', 1]]);
  denied = true;
  await assert.rejects(loadStoryFieldHistory('story-one', 'chapter-one'), { code: 'STORY_FORBIDDEN' });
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
  releases.get('chapter-one')!({ result: { fields: [field('block-aaa')] } });
  await pending;
  assert.equal(page.data.fieldHistory.length, 1);
  assert.equal(page.data.fieldHistory[0].changes.length, 3);
  assert.equal(page.data.fieldsOpen, false);
  page.toggleFields();
  assert.equal(page.data.fieldsOpen, true);
  page.toggleFields();
  assert.equal(page.data.fieldsOpen, false);
  page.data.panel = '';
  const late = page.loadFieldHistory();
  releases.get('chapter-one')!({ result: { fields: [field('block-late')] } });
  await late;
  assert.equal(page.data.fieldHistory[0].key, 'block-aaa');
});
