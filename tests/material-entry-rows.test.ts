import assert from 'node:assert/strict';
import test from 'node:test';
import { materialEntryRows, type MemoryCaptureReceipt } from '../miniprogram/services/memoryCapture';

const receipt = (changes: Partial<MemoryCaptureReceipt> = {}): MemoryCaptureReceipt => ({
  id: 'capture-test-12345678',
  familyId: 'family_test',
  status: 'saved',
  text: '用户原话',
  photoIds: [],
  audio: [],
  evidence: [],
  memoryId: '',
  message: '',
  createdAtMs: 1_700_000_000_000,
  ...changes,
});

test('one browsable row per capture session, id is the session id', () => {
  const rows = materialEntryRows([
    receipt({ id: 'capture-a-12345678', sessionId: 'capture-a-12345678', text: '第一句' }),
    receipt({ id: 'capture-b-12345678', sessionId: 'capture-a-12345678', text: '第二句' }),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'capture-a-12345678');
  assert.equal(rows[0].label, '第一句');
});

test('draft title wins over raw text, whitespace is collapsed and bounded', () => {
  const rows = materialEntryRows([
    receipt({ draft: { title: '整理好的标题', body: '摘要' } }),
    receipt({ id: 'capture-b-12345678', text: '  ' + '很长的一段'.repeat(20) }),
  ]);
  assert.equal(rows[0].label, '整理好的标题');
  assert.ok(rows[1].label.length <= 36);
  assert.doesNotMatch(rows[1].label, /\s{2,}/);
});

test('photo-only sessions get a readable fallback label and a date', () => {
  const rows = materialEntryRows([receipt({ text: '', photoIds: ['photo-a'] })]);
  assert.equal(rows[0].label, '照片、录音等原始材料');
  assert.match(rows[0].dateLabel, /^\d{4}\.\d{2}\.\d{2}$/);
});

test('empty and invalid timestamps never break the list', () => {
  assert.deepEqual(materialEntryRows([]), []);
  assert.equal(materialEntryRows([receipt({ createdAtMs: NaN })])[0].dateLabel, '');
  assert.equal(materialEntryRows([receipt({ createdAtMs: 0 })])[0].dateLabel, '');
});
