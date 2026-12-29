const crypto = require('node:crypto');
const core = require('./core');
const { moduleChanges } = require('./article');

const BLOCK_ID = /^block-[a-z0-9-]{1,80}$/;
const VALID_BLOCK_ID = /^block-[a-f0-9]{64}$/;
const PRINCIPAL_ID = /^principal_[0-9a-f]{32}$/;
const SOURCE_META_FIELDS = {
  familyId: true,
  storyId: true,
  chapterId: true,
  revisionId: true,
  createdAt: true,
  principalId: true,
  timeBefore: true,
  blockMatched: true,
  'changes.kind': true,
  'changes.action': true,
  'changes.blockId': true,
  'changes.at': true,
  'changes.timeBefore': true,
  'changes.principalId': true,
};

const hash = value => crypto.createHash('sha256').update(core.stable(value)).digest('hex');
const missingCollection = error => /collection.*(?:not exist|not found)|DATABASE_COLLECTION_NOT_EXIST/i.test(String(error?.message || error?.errMsg || error));
const validAt = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : '';
const validPrincipal = value => typeof value === 'string' && PRINCIPAL_ID.test(value) ? value : '';
const earliestOf = values => values.map(validAt).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b))[0] || '';

/** Keep only field-history changes: title or valid block-id text/image entries. */
function filterTrackedChanges(changes = []) {
  return (Array.isArray(changes) ? changes : []).filter(change =>
    change &&
    ['added', 'changed', 'removed'].includes(change.action) &&
    (change.kind === 'title' || (['text', 'image'].includes(change.kind) && BLOCK_ID.test(String(change.blockId || '')))));
}

/** Build initial `added` receipts for every valid text/image block in a chapter. */
function initialChapterChanges(chapter, { atByBlockId = null, defaultAt = '', defaultTimeBefore = false, defaultPrincipalId = '' } = {}) {
  const out = [];
  for (const block of Array.isArray(chapter?.content) ? chapter.content : []) {
    if (!block || !BLOCK_ID.test(String(block.blockId || ''))) continue;
    const isImage = typeof block.photoId === 'string' && Boolean(block.photoId);
    const isText = typeof block.text === 'string';
    if (!isImage && !isText) continue;
    const meta = atByBlockId?.get(block.blockId);
    const at = validAt(meta?.at) || validAt(defaultAt);
    const timeBefore = meta ? meta.timeBefore === true : defaultTimeBefore === true;
    const principalId = validPrincipal(meta?.principalId) || validPrincipal(defaultPrincipalId);
    out.push({
      kind: isImage ? 'image' : 'text',
      action: 'added',
      blockId: block.blockId,
      before: '',
      after: isText ? block.text : block.photoId,
      ...(at ? { at } : {}),
      ...(timeBefore ? { timeBefore: true } : {}),
      ...(principalId ? { principalId } : {}),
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

function commonPrefixLen(a, b) {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[i] === b[i]) i++;
  return i;
}

function commonSuffixLen(a, b, prefix) {
  const max = Math.min(a.length - prefix, b.length - prefix);
  let i = 0;
  while (i < max && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
  return i;
}

function textSimilarity(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  const maxLen = Math.max(sa.length, sb.length);
  if (!maxLen) return 1;
  const prefix = commonPrefixLen(sa, sb);
  const suffix = commonSuffixLen(sa, sb, prefix);
  const shared = prefix + suffix;
  if (shared >= 2 || shared / maxLen >= 0.4) return shared / maxLen;
  if (sa.length >= 2 && sb.length >= 2 && (sa.includes(sb) || sb.includes(sa))) {
    return Math.min(sa.length, sb.length) / maxLen;
  }
  return 0;
}

/**
 * Match peer chapter blocks against the destination chapter by identity first,
 * then exact content, then edited similarity — never by raw array index.
 * Preserves existing blockIds and sourceIds on untouched or reordered blocks.
 */
function matchAdoptedBlocks(beforeContent = [], peerContent = [], {
  copiedPhotoMap = new Map(),
  copyId = '',
  adoptedChapterId = '',
  isProtected = false,
  sourcePolicyId = '',
  reservedIds = new Set(),
} = {}) {
  const before = (Array.isArray(beforeContent) ? beforeContent : []).map((block, index) => {
    const kind = block?.photoId ? 'image' : 'text';
    const id = VALID_BLOCK_ID.test(String(block?.blockId || ''))
      ? block.blockId
      : `block-${hash(['article-existing', adoptedChapterId, index])}`;
    return { index, kind, blockId: id, text: typeof block?.text === 'string' ? block.text : '', photoId: block?.photoId || '', sourceIds: Array.isArray(block?.sourceIds) ? block.sourceIds : undefined };
  });
  const peer = (Array.isArray(peerContent) ? peerContent : []).flatMap((block, index) => {
    if (typeof block?.text === 'string') {
      return [{ index, kind: 'text', peerBlockId: String(block.blockId || ''), text: block.text, photoId: '', mappedPhotoId: '' }];
    }
    if (block?.photoId) {
      const mappedPhotoId = copiedPhotoMap.get(block.photoId);
      if (!mappedPhotoId) return [];
      return [{ index, kind: 'image', peerBlockId: String(block.blockId || ''), text: '', photoId: block.photoId, mappedPhotoId }];
    }
    return [];
  });

  const usedBefore = new Set();
  const matched = new Map(); // peerIdx -> { before, exactContent }
  const beforeById = new Map(before.map(item => [item.blockId, item]));

  // Pass 1: exact blockId match (same kind).
  for (let pi = 0; pi < peer.length; pi++) {
    const p = peer[pi];
    if (!VALID_BLOCK_ID.test(p.peerBlockId)) continue;
    const b = beforeById.get(p.peerBlockId);
    if (!b || usedBefore.has(b.index) || b.kind !== p.kind) continue;
    usedBefore.add(b.index);
    const exactContent = p.kind === 'text' ? b.text === p.text : (b.photoId === p.mappedPhotoId || b.photoId === p.photoId);
    matched.set(pi, { before: b, exactContent });
  }

  // Pass 2: exact content match (handles untouched/reordered blocks whose blockId differed).
  for (let pi = 0; pi < peer.length; pi++) {
    if (matched.has(pi)) continue;
    const p = peer[pi];
    let best = null;
    let bestDist = Infinity;
    for (const b of before) {
      if (usedBefore.has(b.index) || b.kind !== p.kind) continue;
      const same = p.kind === 'text' ? b.text === p.text : (b.photoId === p.mappedPhotoId || b.photoId === p.photoId);
      if (!same) continue;
      const dist = Math.abs(b.index - p.index);
      if (dist < bestDist) { bestDist = dist; best = b; }
    }
    if (best) {
      usedBefore.add(best.index);
      matched.set(pi, { before: best, exactContent: true });
    }
  }

  // Pass 3: pair genuinely edited blocks between nearest matched anchors.
  const unmatchedPeer = peer.map((_, pi) => pi).filter(pi => !matched.has(pi) && peer[pi].kind === 'text');
  const candidates = unmatchedPeer.flatMap(pi => {
    const p = peer[pi];
    return before
      .filter(b => !usedBefore.has(b.index) && b.kind === 'text')
      .map(b => {
        // Compute anchor window around pi so an inserted top paragraph does not steal a deleted bottom paragraph.
        let prevAnchor = -1;
        let nextAnchor = before.length;
        for (let left = pi - 1; left >= 0; left--) {
          if (matched.has(left)) { prevAnchor = matched.get(left).before.index; break; }
        }
        for (let right = pi + 1; right < peer.length; right++) {
          if (matched.has(right)) { nextAnchor = matched.get(right).before.index; break; }
        }
        const insideWindow = b.index > prevAnchor && b.index < nextAnchor;
        const sim = textSimilarity(b.text, p.text);
        if (sim <= 0 && !insideWindow) return null;
        if (sim < 0.15 && !insideWindow) return null;
        return { pi, bi: b.index, sim, insideWindow, dist: Math.abs(b.index - p.index) };
      })
      .filter(Boolean);
  });
  candidates.sort((a, b) => (b.sim - a.sim) || (Number(b.insideWindow) - Number(a.insideWindow)) || (a.dist - b.dist));
  const usedPeer = new Set();
  for (const cand of candidates) {
    if (usedPeer.has(cand.pi) || usedBefore.has(cand.bi)) continue;
    usedPeer.add(cand.pi);
    usedBefore.add(cand.bi);
    matched.set(cand.pi, { before: before[cand.bi], exactContent: false });
  }

  const allocated = new Set(reservedIds ? [...reservedIds] : []);
  const freshBlockId = (p, pi) => {
    let salt = 0;
    while (true) {
      const seed = salt === 0
        ? [copyId, adoptedChapterId, p.kind === 'image' ? 'img' : 'txt', p.index, pi]
        : [copyId, adoptedChapterId, p.kind === 'image' ? 'img' : 'txt', p.index, pi, salt];
      const id = `block-${hash(seed)}`;
      if (!allocated.has(id) && !beforeById.has(id)) { allocated.add(id); return id; }
      salt++;
    }
  };

  const nextContent = [];
  const destToPeerBlockId = new Map();
  for (let pi = 0; pi < peer.length; pi++) {
    const p = peer[pi];
    const hit = matched.get(pi);
    const destId = hit ? hit.before.blockId : freshBlockId(p, pi);
    allocated.add(destId);
    if (p.peerBlockId) destToPeerBlockId.set(destId, p.peerBlockId);
    const keepSourceIds = isProtected && hit?.exactContent && Array.isArray(hit.before.sourceIds)
      ? hit.before.sourceIds
      : (isProtected ? [sourcePolicyId] : undefined);
    if (p.kind === 'text') {
      nextContent.push({ blockId: destId, text: p.text, ...(keepSourceIds ? { sourceIds: keepSourceIds } : {}) });
    } else {
      nextContent.push({ blockId: destId, photoId: p.mappedPhotoId, ...(keepSourceIds ? { sourceIds: keepSourceIds } : {}) });
    }
  }
  return { nextContent, destToPeerBlockId };
}

/**
 * Heal legacy index-shifted `collab-edit-*` receipts in memory without mutating DB rows.
 * If a block's `after` equals another block's `before` in the exact same un-matched receipt,
 * treat it as an index shift rather than a real edit and relink earlier receipts along the chain.
 */
function reconcileLegacyCollabEvents(events, fullByRevisionId = new Map()) {
  const usable = event => (Array.isArray(event?.changes) ? event.changes : []).filter(change =>
    ['text', 'image', 'title'].includes(change?.kind) &&
    ['added', 'changed', 'removed'].includes(change?.action) &&
    (change.kind === 'title' || String(change.blockId || '')));
  const isLegacyCollabEvent = event => String(event?._id || '').startsWith('collab-edit-') && event.blockMatched !== true;
  const healedEvents = (Array.isArray(events) ? events : []).map(event => ({
    event,
    changes: usable(event).map(change => ({ ...change })),
  }));
  for (let ei = 0; ei < healedEvents.length; ei++) {
    const entry = healedEvents[ei];
    if (!isLegacyCollabEvent(entry.event)) continue;
    const fullRow = fullByRevisionId.get(entry.event.revisionId || '') || entry.event;
    const fullByKey = new Map();
    for (const ch of usable(fullRow)) if (ch.kind !== 'title') fullByKey.set(ch.kind + '\0' + ch.blockId, ch);
    const beforePools = new Map();
    entry.changes.forEach((ch, ci) => {
      if (ch.kind === 'title' || !['changed', 'removed'].includes(ch.action)) return;
      const fullCh = fullByKey.get(ch.kind + '\0' + ch.blockId);
      if (!fullCh || typeof fullCh.before !== 'string' || !fullCh.before || fullCh.before === fullCh.after) return;
      const poolKey = ch.kind + '\0' + fullCh.before;
      if (!beforePools.has(poolKey)) beforePools.set(poolKey, []);
      beforePools.get(poolKey).push({ oldBlockId: ch.blockId, ci });
    });
    const shifts = [];
    const dropIndices = new Set();
    entry.changes.forEach((ch, ci) => {
      if (ch.kind === 'title' || !['changed', 'added'].includes(ch.action)) return;
      const fullCh = fullByKey.get(ch.kind + '\0' + ch.blockId);
      if (!fullCh || typeof fullCh.after !== 'string' || !fullCh.after || fullCh.before === fullCh.after) return;
      const pool = beforePools.get(ch.kind + '\0' + fullCh.after);
      if (!pool?.length) return;
      const matchPos = pool.findIndex(item => item.oldBlockId !== ch.blockId);
      if (matchPos < 0) return;
      const [{ oldBlockId, ci: srcCi }] = pool.splice(matchPos, 1);
      shifts.push({ oldBlockId, newBlockId: ch.blockId });
      dropIndices.add(ci);
      if (entry.changes[srcCi]?.action === 'removed') dropIndices.add(srcCi);
    });
    if (dropIndices.size) entry.changes = entry.changes.filter((_, ci) => !dropIndices.has(ci));
    if (shifts.length) {
      for (let pi = 0; pi < ei; pi++) {
        const prior = healedEvents[pi];
        prior.changes = prior.changes.map(ch => {
          if (ch.kind === 'title') return ch;
          const mapped = shifts.find(item => item.oldBlockId === ch.blockId);
          return mapped ? { ...ch, blockId: mapped.newBlockId } : ch;
        });
      }
    }
  }
  return healedEvents;
}

/**
 * Read-only helper called only at authorized copy/adopt time (outside transactions)
 * after grant verification. Never exposes source bodies; projects metadata only.
 * Returns Map<sourceChapterId, Map<sourceBlockId, { at: string, timeBefore: boolean, principalId: string }>>.
 */
async function readSourceChapterBlockTimes(repo, {
  sourceFamilyId,
  sourceStoryId,
  sourceStory = null,
  sourceOwnerPrincipalId = '',
  selectedChapters,
  fallbackAt = '',
} = {}) {
  const result = new Map();
  if (!repo || typeof repo.all !== 'function' || !sourceFamilyId || !sourceStoryId) return result;

  const defaultOwner = validPrincipal(sourceOwnerPrincipalId);
  const hasExtendedSource = Boolean(sourceStory);
  let earliestRevAtCache = null;
  const policyAtCache = new Map();
  const copyAtCache = new Map();

  const getEarliestRevisionAt = async () => {
    if (earliestRevAtCache !== null) return earliestRevAtCache;
    let at = '';
    try {
      const revRows = await repo.all('biography_drafts', sourceFamilyId, { familyId: true, storyId: true, 'revision.savedAt': true }, { storyId: sourceStoryId });
      at = earliestOf((Array.isArray(revRows) ? revRows : [])
        .filter(row => row?.familyId === sourceFamilyId && row.storyId === sourceStoryId)
        .map(row => row.revision?.savedAt));
    } catch { at = ''; }
    earliestRevAtCache = at || validAt(sourceStory?.createdAt) || validAt(fallbackAt);
    return earliestRevAtCache;
  };
  const readPolicyAt = async sourceId => {
    if (!sourceId || typeof repo.get !== 'function') return '';
    if (!policyAtCache.has(sourceId)) {
      let at = '';
      try { at = validAt((await repo.get('story_source_policies', sourceId))?.createdAt); } catch { at = ''; }
      policyAtCache.set(sourceId, at);
    }
    return policyAtCache.get(sourceId);
  };
  const readCopyAt = async copyId => {
    if (!copyId || typeof repo.get !== 'function') return '';
    if (!copyAtCache.has(copyId)) {
      let at = '';
      try { at = validAt((await repo.get('story_copies', copyId))?.createdAt); } catch { at = ''; }
      copyAtCache.set(copyId, at);
    }
    return copyAtCache.get(copyId);
  };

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
    const legacyRevIds = [...new Set(events.filter(row => String(row?._id || '').startsWith('collab-edit-') && row.blockMatched !== true).map(row => row.revisionId || '').filter(Boolean))];
    const legacyFullByRev = new Map();
    if (legacyRevIds.length) {
      const fullFilter = { storyId: sourceStoryId, chapterId: chapter.id };
      if (repo.command && typeof repo.command.in === 'function') fullFilter.revisionId = repo.command.in(legacyRevIds);
      const fullFields = { ...SOURCE_META_FIELDS, 'changes.before': true, 'changes.after': true };
      try {
        const fullRows = await repo.all('story_chapter_edits', sourceFamilyId, fullFields, fullFilter);
        for (const row of Array.isArray(fullRows) ? fullRows : []) {
          if (row?.revisionId) legacyFullByRev.set(row.revisionId, row);
        }
      } catch (error) {
        if (!missingCollection(error)) throw error;
      }
    }
    const healedEvents = reconcileLegacyCollabEvents(events, legacyFullByRev);
    const byBlock = new Map();
    for (const { event, changes } of healedEvents) {
      for (const change of changes) {
        if (!change || !['text', 'image'].includes(change.kind) || !['added', 'changed'].includes(change.action)) continue;
        if (!BLOCK_ID.test(String(change.blockId || ''))) continue;
        const at = validAt(change.at) || validAt(event.createdAt) || validAt(fallbackAt);
        const timeBefore = change.timeBefore === true || event.timeBefore === true;
        const principalId = validPrincipal(change.principalId) || validPrincipal(event.principalId) || defaultOwner;
        if (!at) continue;
        const prev = byBlock.get(change.blockId);
        if (!prev || Date.parse(at) >= Date.parse(prev.at)) {
          byBlock.set(change.blockId, { at, timeBefore, principalId });
        }
      }
    }

    if (hasExtendedSource && Array.isArray(chapter.content)) {
      const isRetainedCopy = sourceStory.sourcePolicyRequired === true && Array.isArray(sourceStory.receivedSources) && sourceStory.receivedSources.length > 0;
      const sourceOwnerBySourceId = new Map();
      const copyIdBySourceId = new Map();
      let chapterCopyId = '';
      let defaultInheritedOwner = '';
      if (isRetainedCopy) {
        for (const src of sourceStory.receivedSources) {
          if (src?.sourceId && validPrincipal(src.sourceOwnerPrincipalId)) sourceOwnerBySourceId.set(src.sourceId, src.sourceOwnerPrincipalId);
          if (src?.sourceId && src?.copyId) copyIdBySourceId.set(src.sourceId, src.copyId);
          if (!chapterCopyId && src?.destinationChapterId === chapter.id && src?.copyId) chapterCopyId = src.copyId;
          if (!defaultInheritedOwner && validPrincipal(src?.sourceOwnerPrincipalId)) defaultInheritedOwner = src.sourceOwnerPrincipalId;
        }
      }
      for (const block of chapter.content) {
        if (!block || !BLOCK_ID.test(String(block.blockId || '')) || byBlock.has(block.blockId)) continue;
        const inherited = isRetainedCopy && Array.isArray(block.sourceIds) && block.sourceIds.length > 0;
        let at = '';
        if (inherited) {
          at = earliestOf(await Promise.all(block.sourceIds.map(readPolicyAt)));
          if (!at) {
            const copyIds = [...new Set([...block.sourceIds.map(sid => copyIdBySourceId.get(sid)).filter(Boolean), ...(chapterCopyId ? [chapterCopyId] : [])])];
            at = earliestOf(await Promise.all(copyIds.map(readCopyAt)));
          }
        }
        if (!at) at = await getEarliestRevisionAt();
        if (!at) continue;
        const principalId = inherited
          ? (block.sourceIds.map(sid => sourceOwnerBySourceId.get(sid)).find(Boolean) || defaultInheritedOwner || defaultOwner)
          : defaultOwner;
        byBlock.set(block.blockId, { at, timeBefore: true, principalId });
      }
    }
    result.set(chapter.id, byBlock);
  }
  return result;
}

module.exports = {
  BLOCK_ID,
  PRINCIPAL_ID,
  SOURCE_META_FIELDS,
  filterTrackedChanges,
  initialChapterChanges,
  diffDraftChapterChanges,
  matchAdoptedBlocks,
  reconcileLegacyCollabEvents,
  readSourceChapterBlockTimes,
};
