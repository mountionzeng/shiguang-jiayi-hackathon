/** Story memory document, reusing the web's section rules on mini sources. */
const { identityError } = require('./identity');
const { stable } = require('./core');

const lines = value => String(value || '').split('\n').map(line => line.trim()).filter(Boolean);
function section(title, items) {
  return '## ' + title + '\n\n' + (items.length ? items.map(item => '- ' + item).join('\n') : '暂无记录。');
}
function dateLabel(ms) {
  const date = new Date(Number(ms) || Date.now());
  return date.toISOString().slice(0, 10);
}
function sourceHash(chapters, memories, brief) {
  return stable({ chapters, brief: brief || null, memories: memories.map(memory => ({ id: memory._id, text: memory.text })) });
}
function buildMarkdown(story, chapters, memories, version, brief) {
  const direction = [
    brief && brief.artStyle ? '画风 · ' + brief.artStyle : '',
    brief && brief.aspectRatio ? '画幅 · ' + brief.aspectRatio : '', 
    story.writingMode === 'creative' ? '书写方式 · 创作' : story.writingMode === 'objective' ? '书写方式 · 纪实' : '',
    story.bookTitle ? '书名 · ' + story.bookTitle : '',
  ].filter(Boolean);
  return [
    '# ' + String(story.bookTitle || story.title || '故事') + ' · 故事记忆',
    '> 版本 v' + version + ' · 更新于 ' + dateLabel(Date.now()),
    section('写作方向', direction),
    section('来源原文（经历原话）', memories.map(memory =>
      (memory.authorName ? memory.authorName + '（' + dateLabel(memory.createdAt) + '）：' : '') + String(memory.text || '').replace(/\s+/g, ' ').slice(0, 400))),
    section('章节正文', chapters.map((chapter, index) => '第 ' + (index + 1) + ' 章 ' + (chapter.title || '') + '：' + String(chapter.text || '').replace(/\s+/g, ' ').slice(0, 120))),
  ].join('\n\n');
}
async function readMemoryDocument(repo, ctx, event = {}) {
  const storyId = String(event.storyId || '');
  if (!/^story-[a-z0-9-]{1,100}$/.test(storyId)) throw identityError();
  const story = await repo.get('stories', ctx.familyId + '_' + storyId);
  if (!story || story.familyId !== ctx.familyId || story.deletedAt) throw identityError();
  const record = story.currentRevisionId ? await repo.get('biography_drafts', ctx.familyId + '_' + story.currentRevisionId) : undefined;
  const draft = record && record.revision && record.revision.storyId === storyId ? record.revision.draft : undefined;
  const chapters = (draft && draft.chapters ? draft.chapters : []).map(chapter => ({
    title: chapter.title || '',
    text: (chapter.content || []).map(item => item.text || '').join(''),
  }));
  const ids = [...new Set([...(story.memoryIds || []), ...(draft && draft.chapters ? draft.chapters.flatMap(chapter => chapter.memoryIds || []) : [])])]
    .filter(id => typeof id === 'string' && id);
  const memories = (await Promise.all(ids.map(id => repo.get('memories', ctx.familyId + '_' + id)))
    .then(rows => rows.filter(memory => memory && memory.familyId === ctx.familyId && !memory.deletedAt && memory.scope === 'personal')));
  const brief = story.creativeBrief && typeof story.creativeBrief === 'object' ? story.creativeBrief : undefined;
  const nextHash = sourceHash(chapters, memories, brief);
  const previous = story.memoryDocument;
  if (previous && previous.markdown && previous.sourceHash === nextHash) {
    return { version: previous.version || 1, markdown: previous.markdown, updatedAtMs: previous.updatedAtMs || 0, updated: false };
  }
  const version = (previous && Number(previous.version) || 0) + 1;
  const markdown = buildMarkdown(story, chapters, memories, version, brief);
  const before = new Set(lines(previous && previous.markdown || ''));
  const after = new Set(lines(markdown));
  const next = {
    version, markdown, updatedAtMs: Date.now(), sourceHash: nextHash,
    added: [...after].filter(line => !before.has(line)),
    removed: [...before].filter(line => !after.has(line)),
  };
  await repo.set('stories', ctx.familyId + '_' + storyId, { ...story, memoryDocument: next });
  return { ...next, updated: true };
}
const ART_STYLE_LIMIT = 80;
const RATIO_PATTERN = /^(1:1|4:3|3:4|16:9|9:16|2:3|3:2)$/;
async function writeStoryBrief(repo, ctx, event = {}) {
  const storyId = String(event.storyId || '');
  if (!/^story-[a-z0-9-]{1,100}$/.test(storyId)) throw identityError();
  const artStyle = typeof event.artStyle === 'string' ? event.artStyle.trim().slice(0, ART_STYLE_LIMIT) : '';
  const aspectRatio = typeof event.aspectRatio === 'string' ? event.aspectRatio.trim() : '';
  if (event.artStyle !== undefined && typeof event.artStyle !== 'string') throw identityError();
  if (aspectRatio && !RATIO_PATTERN.test(aspectRatio)) throw identityError();
  const story = await repo.get('stories', ctx.familyId + '_' + storyId);
  if (!story || story.familyId !== ctx.familyId || story.deletedAt) throw identityError();
  const current = story.creativeBrief && typeof story.creativeBrief === 'object' ? story.creativeBrief : {};
  const next = {
    artStyle: event.artStyle === undefined ? (current.artStyle || '') : artStyle,
    aspectRatio: event.aspectRatio === undefined ? (current.aspectRatio || '') : aspectRatio,
  };
  if (next.artStyle === (current.artStyle || '') && next.aspectRatio === (current.aspectRatio || ''))
    return { ok: true, brief: { ...next, updatedAtMs: current.updatedAtMs || 0 }, changed: false };
  next.revision = (Number(current.revision) || 0) + 1;
  next.updatedAtMs = Date.now();
  await repo.set('stories', ctx.familyId + '_' + storyId, { ...story, creativeBrief: next });
  return { ok: true, brief: { artStyle: next.artStyle, aspectRatio: next.aspectRatio, revision: next.revision, updatedAtMs: next.updatedAtMs }, changed: true };
}
module.exports = { readMemoryDocument, writeStoryBrief };
