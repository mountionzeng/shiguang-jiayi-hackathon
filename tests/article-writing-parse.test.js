const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArticleWritingResult } = require('../cloudfunctions/chatInterview/articleWriting.js');

const source = '第一段。';
const context = { chapterId: 'c', title: 't', revisionId: 'r', version: 1, paragraphs: [{ start: 0, end: 4, editable: true, selected: true }] };

test('article writing reply wrapped in prose or a fence is still read, not a SyntaxError', () => {
  const wrapped = '好的，下面是回复：\n```json\n{"kind":"chat","text":"那种装作不在乎的感觉，是从什么时候开始的？"}\n```';
  assert.equal(parseArticleWritingResult(wrapped, '我很怕被看出来', source, context).text, '那种装作不在乎的感觉，是从什么时候开始的？');
});

test('a plain prose reply becomes a chat reply instead of crashing', () => {
  const prose = '那种装作不在乎的感觉，是从什么时候开始的？';
  assert.equal(parseArticleWritingResult(prose, '我很怕被看出来', source, context).text, prose);
});

test('broken JSON still fails as invalid model output, not a raw SyntaxError', () => {
  assert.throws(() => parseArticleWritingResult('{"kind":"chat","text":', '我', source, context), /INVALID_MODEL_OUTPUT/);
});
