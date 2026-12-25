import test from 'node:test';
import assert from 'node:assert/strict';
import { chapterChoiceText, recentChapterId, recentChapterKey } from '../miniprogram/services/storyChapterChoice';

const chapters = [{ id: 'chapter-one' }, { id: 'chapter-two' }, { id: 'chapter-three' }];
const rows = [
  { id: 'chapter-one', label: '第一章', title: '外婆的院子' },
  { id: 'chapter-two', label: '第二章', title: '石榴树' },
  { id: 'chapter-three', label: '第三章', title: '' },
];

test('目录页默认最近修改的章节，不再是第一章', () => {
  assert.equal(recentChapterId(chapters, rows, { chapterId: 'chapter-two' }), 'chapter-two');
  assert.equal(chapterChoiceText(rows[1], false), '最近修改 · 第二章　石榴树');
});

test('进入具体章节时仍看当前章节，标题不带「最近修改」', () => {
  assert.equal(recentChapterId(chapters, rows, { chapterId: 'chapter-two' }, 'chapter-one'), 'chapter-one');
  assert.equal(chapterChoiceText(rows[0], true), '第一章　外婆的院子');
});

test('没有保存记录时用带本机草稿的章节，再退回第一章', () => {
  assert.equal(recentChapterId(chapters, [{ ...rows[2], localOnly: true }], null), 'chapter-three');
  assert.equal(recentChapterId(chapters, rows, null), 'chapter-one');
});

test('记录指向已删除章节时忽略，章节名空时显示「还没起名字」', () => {
  assert.equal(recentChapterId(chapters, rows, { chapterId: 'chapter-gone' }), 'chapter-one');
  assert.equal(chapterChoiceText(rows[2], false), '最近修改 · 第三章　还没起名字');
  assert.equal(chapterChoiceText(undefined, false), '');
});

test('本地记录键按账号与书隔离', () => {
  assert.equal(recentChapterKey('scope-a', 'story-one'), 'book-recent-chapter:scope-a:story-one');
  assert.notEqual(recentChapterKey('scope-a', 'story-one'), recentChapterKey('scope-b', 'story-one'));
});
