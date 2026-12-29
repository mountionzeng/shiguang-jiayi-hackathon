const { moduleChanges } = require('./article');

const BLOCK_ID = /^block-[a-z0-9-]{1,80}$/;
const SOURCE_META_FIELDS = {
  familyId: true,
  storyId: true,
  chapterId: true,
  revisionId: true,
  createdAt: true,
  timeBefore: true,
  'changes.kind': true,
  'changes.action': true,
  'changes.blockId': true,
  'changes.at': true,
  'changes.timeBefore': true,
};

const missingCollection = error => /collection.*(?:not exist|not found)|DATABASE_COLLECTION_NOT_EXIST/i.test(String(error?.message || error?.errMsg || error));
const validAt = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : '';

/** Keep only field-history changes: title or valid block-id text/image entries. */
function filterTrackedChanges(changes = []) {
  return (Array.isArray(changes) ? changes : []).filter(change =>
    change &&
    ['added', 'changed', 'removed'].includes(change.action) &&
    (change.kind === 'title' || (['text', 'image'].includes(change.kind) && BLOCK_ID.test(String(change.blockId || '')))));
}

/** Build initial `added` receipts for every valid text/image block in a chapter. */
function initialChapterChanges(chapter, { atByBlockId = null, defaultAt = '', defaultTimeBefore = false } = {}) {
  const out = [];
  for (const block of Array.isArray(chapter?.content) ? chapter.content : []) {
    if (!block || !BLOCK_ID.test(String(block.blockId || ''))) continue;
    const isImage = typeof block.photoId === 'string' && Boolean(block.photoId);
    const isText = typeof block.text === 'string';
    if (!isImage && !isText) continue;
    const meta = atByBlockId?.get(block.blockId);
    const at = validAt(meta?.at) || validAt(defaultAt);
    const timeBefore = meta ? meta.timeBefore === true : defaultTimeBefore === true;
    out.push({
      kind: isImage ? 'image' : 'text',
      action: 'added',
      blockId: block.blockId,
      before: '',
      after: isText ? block.text : block.photoId,
      ...(at ? { at } : {}),
      ...(timeBefore ? { timeBefore: true } : {}),
    });
  }
  return out;
}

/** Diff chapters between two drafts and return per-chapter tracked block/title changes. */
function diffDraftChapterChanges(beforeDraft, afterDraft) {
  const beforeMap = new Map((Array.isArray(beforeDraft?.chapters) ? beforeDraft.chapters : []).map(chapter => [chapter.id, chapter]));
  const out = [];
  for (const chapter of Array.isArray(afterDraft?.chapters) ? afterDraft.chapters : []) {
    if (!chapter || !/^chapter-[a-z0-9-]{1,60}$/.test(String(chapter.id || ''))) continue;
    const isNewChapter = !beforeMap.has(chapter.id);
    const old = beforeMap.get(chapter.id) || { title: '', content: [], audioModules: [], layout: null, backdropImageId: '' };
    const tracked = filterTrackedChanges(moduleChanges(old, chapter))
      .filter(change => !(isNewChapter && change.kind === 'title'));
    if (tracked.length) out.push({ chapterId: chapter.id, changes: tracked });
  }
  return out;
}

/**
 * Read-only helper called only at authorized copy time (outside transactions)
 * after grant verification. Never exposes source bodies; projects metadata only.
 * Returns Map<sourceChapterId, Map<sourceBlockId, { at: string, timeBefore: boolean }>>.
 */
async function readSourceChapterBlockTimes(repo, { sourceFamilyId, sourceStoryId, selectedChapters, fallbackAt = '' } = {}) {
  const result = new Map();
  if (!repo || typeof repo.all !== 'function' || !sourceFamilyId || !sourceStoryId) return result;
  for (const chapter of Array.isArray(selectedChapters) ? selectedChapters : []) {
    if (!chapter?.id) continue;
    let rows = [];
    try {
      rows = await repo.all('story_chapter_edits', sourceFamilyId, SOURCE_META_FIELDS, { storyId: sourceStoryId, chapterId: chapter.id });
    } catch (error) {
      if (missingCollection(error)) rows = [];
      else throw error;
    }
    const events = (Array.isArray(rows) ? rows : [])
      .filter(row => row?.familyId === sourceFamilyId && row.storyId === sourceStoryId && row.chapterId === chapter.id && typeof row.createdAt === 'string')
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.revisionId || '').localeCompare(String(b.revisionId || '')));
    const byBlock = new Map();
    for (const event of events) {
      for (const change of Array.isArray(event.changes) ? event.changes : []) {
        if (!change || !['text', 'image'].includes(change.kind) || !['added', 'changed'].includes(change.action)) continue;
        if (!BLOCK_ID.test(String(change.blockId || ''))) continue;
        const at = validAt(change.at) || validAt(event.createdAt) || validAt(fallbackAt);
        const timeBefore = change.timeBefore === true || event.timeBefore === true;
        if (!at) continue;
        const prev = byBlock.get(change.blockId);
        if (!prev || Date.parse(at) >= Date.parse(prev.at)) {
          byBlock.set(change.blockId, { at, timeBefore });
        }
      }
    }
    result.set(chapter.id, byBlock);
  }
  return result;
}

module.exports = {
  BLOCK_ID,
  SOURCE_META_FIELDS,
  filterTrackedChanges,
  initialChapterChanges,
  diffDraftChapterChanges,
  readSourceChapterBlockTimes,
};
