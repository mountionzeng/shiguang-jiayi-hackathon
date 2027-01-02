// 把小程序邀请里的章节/成片键，换算成网页协作接口要的 scopeKind + chapterIds + filmExportedAts。
//
// 这是唯一一处“两端范围互认”的换算点，规则必须与 B 端 validateScopeRequest 完全一致：
//   full                -> 两个列表都不能传
//   chapters            -> 只传 chapterIds
//   films               -> 只传 filmExportedAts
//   chapters_and_films  -> 两个都传且非空
// 任何换不出来的键一律拒绝，绝不猜一个近似范围去放大或缩小授权。

const CHAPTER_KEY = /^chapter-web-(.+)$/;
const FILM_KEY = /^chapter-film-([1-9]\d{0,15})$/;
const FULL_KEY = 'chapter-full-project';
// 网页侧章节 id 是正整数（segment id）。
const NUMERIC_CHAPTER = /^[1-9]\d{0,14}$/;
// 零号章节：没有独立章节行的故事（如《满城》）只有一个平台发布草稿，网页侧用 40 位
// 摘要标识它，对应 chapterId: 0。B 端 validateScopeRequest 接受 chapterIds: [0]。
const DRAFT_CHAPTER = /^[a-f0-9]{40}$/;

function fail(reason, message) {
  return Object.assign(new Error(message || '分享范围无法换算成网页协作范围'), { code: 'INVALID_SCOPE', reason });
}

/**
 * @param {unknown} keys 邀请里保存的章节/成片键
 * @returns {{scopeKind:'full'|'chapters'|'films'|'chapters_and_films', chapterIds:number[], filmExportedAts:number[]}}
 */
function scopeForKeys(keys) {
  if (!Array.isArray(keys) || !keys.length) throw fail('empty_scope', '请先选择要开放的章节或成片。');
  if (keys.includes(FULL_KEY)) {
    if (keys.length !== 1) throw fail('full_with_other_scope', '完整工程共创不能和单章或单部成片混选。');
    return { scopeKind: 'full', chapterIds: [], filmExportedAts: [] };
  }
  const chapterIds = new Set(), filmExportedAts = new Set();
  let draftChapter = false, numberedChapter = false;
  for (const key of keys) {
    if (typeof key !== 'string') throw fail('invalid_key');
    const film = FILM_KEY.exec(key);
    if (film) { filmExportedAts.add(Number(film[1])); continue; }
    const chapter = CHAPTER_KEY.exec(key);
    if (!chapter) throw fail('invalid_key', '分享范围里有无法识别的条目，请重新选择。');
    const id = chapter[1];
    if (NUMERIC_CHAPTER.test(id)) { chapterIds.add(Number(id)); numberedChapter = true; continue; }
    // 平台发布草稿只有 chapterId: 0 这一个数字身份。它与正文章节是同一个位置上的
    // 两种形态，混着传会让网页侧对不上号，宁可拒绝也不猜。
    if (DRAFT_CHAPTER.test(id)) { draftChapter = true; continue; }
    throw fail('invalid_key', '分享范围里有无法识别的章节，请重新选择。');
  }
  // 平台发布草稿（0）与正文章节是同一位置上的两种形态，混着传网页侧对不上号。
  // 0 排在正数前面，与网页侧 normalizeIdList 的排序一致。
  if (draftChapter && numberedChapter)
    throw fail('draft_with_chapters', '这是旧版的整篇草稿，不能和单章一起分享。请在网页端按章节设置协作范围。');
  if (draftChapter) chapterIds.add(0);
  const chapters = [...chapterIds].sort((a, b) => a - b);
  const films = [...filmExportedAts].sort((a, b) => a - b);
  if (chapters.length && films.length) return { scopeKind: 'chapters_and_films', chapterIds: chapters, filmExportedAts: films };
  if (chapters.length) return { scopeKind: 'chapters', chapterIds: chapters, filmExportedAts: [] };
  return { scopeKind: 'films', chapterIds: [], filmExportedAts: films };
}

/** 网页侧只接受 role === "author"；只读关系不进协作接口，避免用 403 当流程用。 */
const roleForPermissions = permissions => (permissions?.copy === true ? 'author' : 'reader');

/**
 * 能不能对这条邀请做网页协作同步。算不出来时给出中文原因，调用方据此跳过而不是硬发。
 * @returns {{ok:true, role:'author'|'reader'} | {ok:false, reason:string}}
 */
function webSyncPlan(options, permissions, chapterKeys) {
  if (typeof options?.syncCollaboration !== 'function') return { ok: false, reason: '网页协作尚未接通' };
  const role = roleForPermissions(permissions);
  if (role !== 'author') return { ok: false, reason: '只读授权不在网页协作范围内' };
  try {
    scopeForKeys(chapterKeys);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : '分享范围无法换算' };
  }
  return { ok: true, role };
}

module.exports = { scopeForKeys, roleForPermissions, webSyncPlan };
