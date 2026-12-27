import assert from 'node:assert/strict';
import test from 'node:test';
import { loadAccountActivity } from '../miniprogram/services/accountActivity';

test('投递关闭时保留已有故事，不显示不可领取的投递入口；开放后按真实收件箱展示', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'wx');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'wx', previous);
    else Reflect.deleteProperty(globalThis, 'wx');
  });
  let enabled = false, inboxCalls = 0;
  const records = [{ storyId: 'saved' }, { storyId: '', deliveryId: 'pending' }];
  Object.defineProperty(globalThis, 'wx', { configurable: true, value: { cloud: {
    async callFunction({ data }: { data: { action: string } }) {
      switch (data.action) {
        case 'accountActivity': return { result: { events: records } };
        case 'chapterDeliveryEnabled': return { result: { enabled } };
        case 'listChapterInbox':
          inboxCalls++;
          if (!enabled) throw new Error('chapter_delivery_disabled');
          return { result: { items: [{ deliveryId: 'pending', status: 'pending' }] } };
        default: throw new Error(data.action);
      }
    },
  } } });
  const offline = await loadAccountActivity();
  assert.equal(offline[0].storyId, 'saved');
  assert.equal(offline[1].deliveryId, undefined);
  assert.equal(inboxCalls, 0);
  enabled = true;
  assert.equal((await loadAccountActivity())[1].deliveryId, 'pending');
  assert.equal(inboxCalls, 1);
});
