const crypto = require("node:crypto");

const IMAGE_QUOTA_LIMITS = Object.freeze({ unlimited: true, daily: null, book: null });
/**
 * submitted → queued → generating → generated → storing → stored.
 * Statuses that may have cost money stay tracked for usage and diagnostics; refusals do not.
 */
const COUNTED_STATUSES = ["submitted", "queued", "generating", "generated", "storing", "stored", "unknown", "expired"];
const ACTIVE_STATUSES = ["submitted", "queued", "generating", "generated", "storing"];
const PURPOSES = ["illustration", "backdrop", "cover"];
/** Covers use the current saved story revision, with explicit reference selection. */
const ENABLED_PURPOSES = ["illustration", "backdrop", "cover"];
const COVER_CHAPTER_ID = "book-cover";
const MAX_BOOK_TEXT = 120000;
const MAX_MEMORY_ART_TEXT = 60000;
const QUALITY_ISSUE_KEYS = ["readableText", "pseudoText", "watermarkOrLogo", "signature"];
const QUALITY_ISSUE_LABELS = {
  readableText: "有文字",
  pseudoText: "有乱码字",
  watermarkOrLogo: "有水印或 logo",
  signature: "有签名或印章",
};
const MAX_CHAPTER_TEXT = 4000;
const MAX_CHARACTER_CONTEXT = 1200;
const MAX_CHARACTER_SENTENCES = 10;
const SUBMIT_STALE_MS = 3 * 60 * 1000;
const QUEUED_PICKUP_MS = 60 * 1000;
const GENERATING_STALE_MS = 3 * 60 * 1000;
const STORING_STALE_MS = 3 * 60 * 1000;

const DRAWING = "正在画，大约 20–60 秒。可以先离开，回来接着看";
const MESSAGES = {
  submitted: DRAWING,
  queued: DRAWING,
  generating: DRAWING,
  generated: DRAWING,
  storing: DRAWING,
  stored: "画好了",
  failed: "没画成，可以再试一次",
  blocked: "这段内容没通过平台审核，换一段试试",
  unknown: "不确定有没有画成，可能已经产生供应商费用",
  expired: "画好了但没来得及保存",
};

const SCENE_FAILURE_MESSAGES = {
  MEMORY_NOT_FOUND: "这段回忆已不可用于配图，请重新打开",
  MEMORY_EMPTY: "先保存几句回忆，再请小忆配图",
  REVISION_CHANGED: "文字已修改，请按新内容重新配图",
  SCENE_TIMEOUT: "读取章节超时，还没有开始画图，请稍后重试",
  SCENE_REQUEST_FAILED: "暂时无法读取章节画面，还没有开始画图，请稍后重试",
  SCENE_PARSE_FAILED: "没能提炼出这一章的画面，还没有开始画图，请稍后重试",
};

class StoryImageError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/*
 * familyId 由 openid 推导。原先用 replace 把非法字符悄悄换成下划线，
 * 这意味着两个不同的 openid 可能被洗成同一个 familyId——两个用户共用一个房间，
 * 故事互相串门。微信 openid 实际就是 [0-9A-Za-z_-]{28}，永远不触发替换，
 * 所以这是一个没有守卫的假设，正是用户变多以后才会咬人的那种。
 * 改为校验：不合规就报错，把一次静默的房间合并换成一声响亮的失败。
 * 与 drinkingTimeBridge/egress.js 已有的做法保持一致。
 */
function assertOpenid(openid) {
  if (typeof openid !== "string" || !/^[0-9A-Za-z_-]{1,128}$/.test(openid)) throw new Error("INVALID_OPENID");
  return openid;
}

function familyIdFor(openid) {
  return `family_${assertOpenid(openid)}`;
}

/** Only the room owner can read books today, so only the owner may spend on pictures. */
function requireOwner(openid, familyId) {
  if (!openid) throw new StoryImageError("OPENID_NOT_AVAILABLE", "没有拿到微信身份，请重新进入小程序");
  if (!familyId || familyIdFor(openid) !== familyId) {
    throw new StoryImageError("NOT_FAMILY_OWNER", "只有记忆之家的主人可以生成配图");
  }
}

const ID_PATTERN = /^[0-9A-Za-z_-]{1,80}$/;
const REQUEST_ID_PATTERN = /^req-[0-9a-z-]{8,60}$/;
const STORY_IMAGE_ID_PATTERN = /^family_[0-9A-Za-z_-]{1,120}_img_req-[0-9a-z-]{8,60}$/;
const PHOTO_ID_PATTERN = /^photo-(?!ai-)[0-9a-z-]{1,80}$/;
const STORY_IMAGE_REFERENCE_PATTERN = /^photo-ai-(req-[0-9a-z-]{8,60})$/;
const MAX_ART_DIRECTION = 80;

function normalizeArtDirection(value) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || value.length > MAX_ART_DIRECTION) {
    throw new StoryImageError("INVALID_ART_DIRECTION", "想画成什么样子，请写在 80 字以内");
  }
  const direction = cleanText(value, MAX_ART_DIRECTION);
  if (/(?:不要|禁止|避免|不得|没有)/.test(direction)) {
    throw new StoryImageError("INVALID_ART_DIRECTION", "请直接描述想看到的画面，例如「淡墨与暖黄的纸本插画」");
  }
  return direction;
}

function normalizeReferencePhotoIds(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new StoryImageError("INVALID_REFERENCE_IMAGE", "参考照片信息无效，请重新选择");
  const ids = value.map(id => String(id || "").trim());
  if (ids.length > 3 || new Set(ids).size !== ids.length || !ids.every(id => PHOTO_ID_PATTERN.test(id))) {
    throw new StoryImageError("INVALID_REFERENCE_IMAGE", "最多选 3 张本章照片作为参考");
  }
  return ids;
}

function normalizeRecoveryInput(event) {
  const familyId = String(event.familyId || "").trim();
  const memberId = String(event.memberId || "").trim();
  const storyId = String(event.storyId || "").trim();
  const memoryId = event.memoryId === undefined ? "" : String(event.memoryId).trim();
  const purpose = String(event.purpose || "");
  const chapterId = String(event.chapterId || "").trim();
  const requestId = event.requestId === undefined ? "" : String(event.requestId).trim();
  if (event.memoryId !== undefined ? !/^[0-9A-Za-z_-]{1,160}$/.test(memoryId) || storyId || memberId
    : storyId ? !ID_PATTERN.test(storyId) || memberId : !ID_PATTERN.test(memberId)) {
    throw new StoryImageError("INVALID_STORY", "配图来源不完整");
  }
  if (!ID_PATTERN.test(chapterId) || (memoryId && chapterId !== "memory")
    || !["illustration", "backdrop"].includes(purpose) || (memoryId && purpose !== "illustration")) {
    throw new StoryImageError("INVALID_CHAPTER", "配图章节或用途无效");
  }
  if (event.requestId !== undefined && !REQUEST_ID_PATTERN.test(requestId)) {
    throw new StoryImageError("INVALID_REQUEST", "请求编号无效，请重试");
  }
  return { familyId, memberId, storyId, memoryId, chapterId, purpose, requestId };
}

function normalizeSubmitInput(event) {
  const input = event || {};
  const familyId = String(input.familyId || "").trim();
  const memberId = String(input.memberId || "").trim();
  const storyId = String(input.storyId || "").trim();
  const memoryId = input.memoryId === undefined ? "" : String(input.memoryId).trim();
  if (input.memoryId !== undefined && (typeof input.memoryId !== "string" || !/^[0-9A-Za-z_-]{1,160}$/.test(memoryId) || storyId || memberId || (input.purpose && input.purpose !== "illustration"))) throw new StoryImageError("INVALID_MEMORY", "记忆配图来源无效");
  const chapterId = memoryId ? "memory" : input.purpose === "cover" ? COVER_CHAPTER_ID : String(input.chapterId || "").trim();
  const requestId = String(input.requestId || "").trim();
  const purpose = String(input.purpose || "illustration");
  const referenceImageId = String(input.referenceImageId || "").trim();
  const referencePhotoIds = normalizeReferencePhotoIds(input.referencePhotoIds);
  const phoneReferencePhotoIds = normalizeReferencePhotoIds(input.phoneReferencePhotoIds);
  const artDirection = normalizeArtDirection(input.artDirection);
  const selectedText = input.selectedText === undefined ? '' : String(input.selectedText).trim();
  const selectedBlockId = input.selectedBlockId === undefined ? '' : String(input.selectedBlockId);
  if ((input.selectedText !== undefined || input.selectedBlockId !== undefined) &&
      (typeof input.selectedText !== 'string' || !selectedText || selectedText.length > 12000 || !selectedBlockId || selectedBlockId.length > 160 || !storyId || !['illustration', 'backdrop'].includes(purpose)))
    throw new StoryImageError('INVALID_SELECTION', '请先选择一块已保存的文字');
  if (!memoryId && !ID_PATTERN.test(storyId) && !ID_PATTERN.test(memberId)) throw new StoryImageError("INVALID_STORY", "故事信息不完整");
  if (!ID_PATTERN.test(chapterId)) throw new StoryImageError("INVALID_CHAPTER", "章节信息不完整");
  if (!REQUEST_ID_PATTERN.test(requestId)) throw new StoryImageError("INVALID_REQUEST", "请求编号无效，请重试");
  if (!PURPOSES.includes(purpose)) throw new StoryImageError("INVALID_PURPOSE", "不支持这种配图");
  if (!ENABLED_PURPOSES.includes(purpose)) throw new StoryImageError("PURPOSE_NOT_YET", "这种配图还没开放");
  if (referenceImageId && !STORY_IMAGE_ID_PATTERN.test(referenceImageId)) {
    throw new StoryImageError("INVALID_REFERENCE_IMAGE", "参考图信息无效，请重新选择");
  }
  if (referenceImageId && purpose !== "illustration") {
    throw new StoryImageError("INVALID_REFERENCE_PURPOSE", "只有章节插图可以参考旧图再画");
  }
  if (referencePhotoIds.length && !["illustration", "backdrop", "cover"].includes(purpose)) {
    throw new StoryImageError("INVALID_REFERENCE_PURPOSE", "只有章节插图、底图和封面可以参考照片");
  }
  if (phoneReferencePhotoIds.some(id => !referencePhotoIds.includes(id))) {
    throw new StoryImageError("INVALID_REFERENCE_IMAGE", "手机参考照片必须包含在所选参考图中");
  }
  if (referencePhotoIds.length && purpose === "illustration" && referenceImageId) {
    throw new StoryImageError("INVALID_REFERENCE_IMAGE", "本章照片和旧插图一次只能选一种参考");
  }
  if (referencePhotoIds.length && ["illustration", "backdrop"].includes(purpose) && input.photoReferenceConsent !== true) {
    throw new StoryImageError("CONSENT_REQUIRED", "请先确认本次配图使用的照片参考");
  }
  if (purpose === "cover") {
    if (!ID_PATTERN.test(storyId)) throw new StoryImageError("INVALID_STORY", "请先把这份书稿保存为故事书");
    if (input.coverConsent !== true) throw new StoryImageError("CONSENT_REQUIRED", "请先确认本次封面使用的文字和参考图片");
    const referenceImageIds = Array.isArray(input.referenceImageIds) ? input.referenceImageIds : [];
    const ids = [...referenceImageIds, ...referencePhotoIds];
    if (ids.length > 3 || new Set(ids).size !== ids.length ||
      !referenceImageIds.every(id => typeof id === "string" && STORY_IMAGE_ID_PATTERN.test(id)) ||
      !referencePhotoIds.every(id => typeof id === "string" && /^photo-[0-9a-z-]{1,80}$/.test(id))) {
      throw new StoryImageError("INVALID_REFERENCE_IMAGE", "最多选 3 张本书的图片作为参考");
    }
    return { familyId, memberId: "", storyId, chapterId, requestId, purpose, referenceImageId: "", referenceImageIds, referencePhotoIds, phoneReferencePhotoIds, artDirection };
  }
  return { familyId, memberId, storyId, ...(selectedText ? { selectedText, selectedBlockId } : {}), ...(memoryId ? { memoryId } : {}), chapterId, requestId, purpose, referenceImageId, referencePhotoIds, phoneReferencePhotoIds, artDirection };
}

function normalizeMemberInput(event) {
  const memberId = String((event && event.memberId) || "").trim();
  if (!ID_PATTERN.test(memberId)) throw new StoryImageError("INVALID_MEMBER", "档案信息不完整");
  return memberId;
}

function normalizeStoryInput(event) {
  const storyId = String((event && event.storyId) || "").trim();
  if (!ID_PATTERN.test(storyId)) throw new StoryImageError("INVALID_STORY", "故事信息不完整");
  return storyId;
}

/** Same order as the client's manuscriptHistory: newest savedAt, then id. */
function latestDraftForMember(records, memberId) {
  const list = Array.isArray(records) ? records : [];
  const revisions = list
    .filter(record => record && record.draftType === "manuscript-revision" && record.revision &&
      record.revision.memberId === memberId && record.revision.draft)
    .map(record => record.revision)
    .sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)) || String(b.id).localeCompare(String(a.id)));
  if (revisions.length) return revisions[0].draft;
  const personal = list.find(record => record && record.draftType === "personal" && record.memberId === memberId && record.draft);
  return personal ? personal.draft : undefined;
}

function latestDraftForStory(records, storyId) {
  const list = Array.isArray(records) ? records : [];
  const revisions = list
    .filter(record => record && record.draftType === "story-revision" && record.storyId === storyId &&
      record.revision && record.revision.storyId === storyId && record.revision.draft)
    .map(record => record.revision)
    .sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)) || String(b.id).localeCompare(String(a.id)));
  return revisions[0] && revisions[0].draft;
}

function assertUnrestrictedStory(story,draft) {
  // The article editor gives every block an ID. Only provenance metadata marks
  // source-controlled content; an editing identity alone is not a permission.
  const marked=item=>item&&typeof item==='object'&&
    (item.sourcePolicyRequired||['sourceIds','provenanceVersion'].some(key=>Object.prototype.hasOwnProperty.call(item,key)));
  if(marked(story)||marked(draft)||(draft?.content||[]).some(marked)||
    (draft?.chapters||[]).some(chapter=>marked(chapter)||(chapter.content||[]).some(marked)))
    throw new StoryImageError("STORY_PROTOCOL_REQUIRED","这份故事包含来源限制，暂不支持生成配图");
}

function selectedTextSource(story, draft, chapterId, blockId, selectedText) {
  const restricted = value => value && (value.sourcePolicyRequired || (Array.isArray(value.sourceIds) ? value.sourceIds.length > 0 : !!value.sourceIds));
  const chapter = draft?.chapters?.find(item => item.id === chapterId);
  const block = chapter?.content?.find(item => item.blockId === blockId);
  if (!chapter || !block || typeof block.text !== 'string') throw new StoryImageError('CHAPTER_NOT_FOUND', '选中的文字已变化，请重新选择');
  if ([story, draft, chapter, block].some(restricted)) throw new StoryImageError('STORY_PROTOCOL_REQUIRED', '这段文字包含来源限制，暂不支持生成配图');
  const text = String(selectedText || '').trim();
  if (!text || text.length > 12000 || !block.text.includes(text)) throw new StoryImageError('REVISION_CHANGED', '选中的文字已变化，请保存后重新选择');
  return { title: '', text, textLength: text.length, artText: text, artTextLength: text.length,
    fullTextHash: textHash(text), characterContext: '', photoIds: [], storyImageReferenceIds: [] };
}

function memoryIdOf(memory) {
  const id = typeof memory?.id === "string" ? memory.id : "";
  if (id) return id;
  const raw = String(memory?._id || "");
  const match = raw.match(/_(memory-[0-9A-Za-z_-]{1,120})$/);
  return match ? match[1] : raw;
}

function memoryTextForArt(memory) {
  if (!memory || memory.deletedAt || memory.sourcePolicyRequired || memory.sourceIds) return "";
  return cleanText(memory.text, MAX_MEMORY_ART_TEXT);
}

function combinedArtText(primaryText, memories) {
  const parts = [String(primaryText || "").trim()].filter(Boolean);
  const existing = parts.join("\n");
  let length = existing.length;
  const seen = new Set(parts.map(item => item.replace(/\s+/g, " ").trim()).filter(Boolean));
  for (const memory of Array.isArray(memories) ? memories : []) {
    const text = memoryTextForArt(memory);
    const normalized = text.replace(/\s+/g, " ").trim();
    if (!normalized || seen.has(normalized) || existing.includes(normalized)) continue;
    if (length + normalized.length > MAX_MEMORY_ART_TEXT) break;
    parts.push(normalized);
    seen.add(normalized);
    length += normalized.length;
  }
  return parts.join("\n\n").slice(0, MAX_MEMORY_ART_TEXT);
}

function chapterMemories(chapter, memories) {
  const ids = new Set(Array.isArray(chapter?.memoryIds) ? chapter.memoryIds : []);
  return (Array.isArray(memories) ? memories : []).filter(memory => ids.has(memoryIdOf(memory)));
}

function chapterPhotoIds(chapter) {
  const ids = (Array.isArray(chapter?.content) ? chapter.content : [])
    .map(item => typeof item?.photoId === "string" ? item.photoId : "")
    .filter(id => PHOTO_ID_PATTERN.test(id));
  return [...new Set(ids)].slice(0, 3);
}

function storyImageReferenceIds(chapter) {
  const ids = (Array.isArray(chapter?.content) ? chapter.content : [])
    .map(item => typeof item?.photoId === "string" ? item.photoId : "")
    .filter(id => STORY_IMAGE_REFERENCE_PATTERN.test(id));
  return [...new Set(ids)].slice(0, 3);
}

function storyImageIdFromReference(familyId, referenceId) {
  const match = String(referenceId || "").match(STORY_IMAGE_REFERENCE_PATTERN);
  return match ? `${familyId}_img_${match[1]}` : "";
}

/** The chapter's own words from the saved book. User photos stay opaque until a separate AI-reference consent is granted. */
function chapterSource(draft, chapterId, memories = []) {
  const chapters = draft && Array.isArray(draft.chapters) ? draft.chapters : [];
  const chapter = chapters.find(item => item && item.id === chapterId);
  if (!chapter) throw new StoryImageError("CHAPTER_NOT_FOUND", "没找到这一章，请先保存书稿再配图");
  const text = (Array.isArray(chapter.content) ? chapter.content : [])
    .map(item => (item && typeof item.text === "string" ? item.text : ""))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) throw new StoryImageError("CHAPTER_EMPTY", "这一章还没有文字，先写几句再配图");
  const artText = combinedArtText(text, chapterMemories(chapter, memories));
  const photoIds = chapterPhotoIds(chapter);
  const storyImageRefs = storyImageReferenceIds(chapter);
  return {
    title: String(chapter.title || "").trim().slice(0, 40),
    text: text.slice(0, MAX_CHAPTER_TEXT),
    textLength: text.length,
    artText,
    artTextLength: artText.length,
    fullTextHash: textHash(artText),
    photoIds,
    photoHash: textHash(photoIds.join("\n")),
    storyImageReferenceIds: storyImageRefs,
    storyImageReferenceHash: textHash(storyImageRefs.join("\n")),
    characterContext: bookCharacterContext(draft, chapterId),
    bookLifeCategory: bookLifeCategory(draft),
  };
}

/** Every saved chapter is sent in order; never silently truncate a book. */
function bookSource(draft, memories = []) {
  const chapters = Array.isArray(draft?.chapters) ? draft.chapters : [];
  const sections = chapters.map((chapter, index) => {
    const body = (chapter.content || []).map(item => typeof item?.text === "string" ? item.text : "").join("").trim();
    return body ? `第${index + 1}章 ${String(chapter.title || "")}\n${body}` : "";
  }).filter(Boolean);
  if (!sections.length) throw new StoryImageError("BOOK_EMPTY", "先写下并保存一些正文，再来生成封面");
  const text = sections.join("\n\n");
  if (text.length > MAX_BOOK_TEXT) throw new StoryImageError("BOOK_TOO_LONG", "这本书超过了单次封面阅读长度，暂时无法完整处理");
  const artText = combinedArtText(text, memories);
  return { title: String(draft.title || "").slice(0, 80), text, textLength: text.length,
    artText, artTextLength: artText.length, fullTextHash: textHash(artText),
    characterContext: "", scope: "book", chapterCount: chapters.length, bookLifeCategory: bookLifeCategory(draft) };
}

const LIFE_CUES = {
  family: /家里|家人|妈妈|母亲|爸爸|父亲|爷爷|奶奶|外婆|外公|儿女|孩子/,
  local: /村|乡|县|集市|田|院子|灶台|巷/,
  urban: /街道|楼房|地铁|公交|车站|城市/,
  nature: /山林|山坡|河流|海边|森林|树林|树下|树木|草地|花朵|鲜花|草木/,
};

function lifeScores(text) {
  const source = String(text || "");
  return Object.fromEntries(Object.entries(LIFE_CUES).map(([key, cue]) => {
    const matches = source.match(new RegExp(cue.source, "g")) || [];
    return [key, matches.length];
  }));
}

function highestLifeCategory(counts) {
  const ordered = Object.entries(counts).sort((left, right) => right[1] - left[1]);
  const top = ordered[0];
  if (!top || top[1] === 0) return "";
  return ordered[1] && ordered[1][1] === top[1] ? "" : top[0];
}

function lifeCategory(text) {
  return highestLifeCategory(lifeScores(text));
}

/** A book-wide cue is distilled locally; other chapters are not sent to scene extraction for a chapter. */
function bookLifeCategory(draft) {
  const counts = Object.fromEntries(Object.keys(LIFE_CUES).map(key => [key, 0]));
  for (const chapter of Array.isArray(draft?.chapters) ? draft.chapters : []) {
    const text = (Array.isArray(chapter?.content) ? chapter.content : []).map(item => typeof item?.text === "string" ? item.text : "").join("");
    for (const [key, count] of Object.entries(lifeScores(text))) counts[key] += count;
  }
  return highestLifeCategory(counts);
}

/** Keep only one explicitly written period; a book spanning periods has no single era style. */
function explicitEraHint(text) {
  const matches = String(text || "").match(/(?:18|19|20)\d{2}\s?年(?:代)?|[一二三四五六七八九〇零]{4}年|(?:十八|十九|二十|二十一|18|19|20|21)世纪(?:[一二三四五六七八九十〇零\d]{1,3}年代)?|上世纪[三四五六七八九十\d]{1,3}年代|清末|民国(?:时期)?|改革开放初期|文革时期|文化大革命时期/g) || [];
  const periods = [...new Set(matches.map(item => item.replace(/\s+/g, "")))];
  return periods.length === 1 ? periods[0] : "";
}

/**
 * Other chapters are used only to disambiguate recurring people. Keep a small,
 * bounded set of identity words instead of sending the surrounding sentences
 * (and their unrelated private events) to the model.
 */
function bookCharacterContext(draft, chapterId) {
  const chapters = draft && Array.isArray(draft.chapters) ? draft.chapters : [];
  const activeIndex = chapters.findIndex(item => item && item.id === chapterId);
  if (activeIndex < 0) return "";
  const cue = /女孩|男孩|女人|男人|姑娘|小伙|女性|男性|少女|少年|女儿|儿子|妻子|丈夫|母亲|父亲|妈妈|爸爸|奶奶|爷爷|外婆|外公|姐姐|哥哥|妹妹|弟弟|阿姨|叔叔|女士|先生|老人|孩子|儿童/g;
  const ordered = chapters
    .map((chapter, index) => ({ chapter, index }))
    .filter(item => item.index !== activeIndex)
    .sort((left, right) => Math.abs(left.index - activeIndex) - Math.abs(right.index - activeIndex) || left.index - right.index);
  const snippets = [];
  const seen = new Set();
  let length = 0;
  for (const { chapter } of ordered) {
    const text = (Array.isArray(chapter && chapter.content) ? chapter.content : [])
      .map(item => (item && typeof item.text === "string" ? item.text : ""))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    const sentences = text.match(/[^。！？!?]+[。！？!?]?/g) || [];
    for (const raw of sentences) {
      const sentence = raw.trim().slice(0, 180);
      const clues = Array.from(new Set(sentence.match(cue) || []));
      const named = sentence.match(/(?:我叫|名叫|叫作|叫做)([\u3400-\u9fff·]{2,12})/);
      if (named && !clues.includes(named[1])) clues.unshift(named[1]);
      if (!clues.length) continue;
      const snippet = `其他章节人物线索：${clues.join("、")}`;
      if (seen.has(snippet)) continue;
      if (length + snippet.length > MAX_CHARACTER_CONTEXT || snippets.length >= MAX_CHARACTER_SENTENCES) return snippets.join("\n");
      snippets.push(snippet);
      seen.add(snippet);
      length += snippet.length;
    }
  }
  return snippets.join("\n");
}

const FEMALE_CUE = /女孩|女人|姑娘|女性|少女|女儿|妻子|母亲|妈妈|奶奶|外婆|姐姐|妹妹|阿姨|女士|女子/;
const MALE_CUE = /男孩|男人|小伙|男性|少年|儿子|丈夫|父亲|爸爸|爷爷|外公|哥哥|弟弟|叔叔|先生|男子/;
const FEMALE_WORDS = /女孩|女人|姑娘|女性|少女|女儿|妻子|母亲|妈妈|奶奶|外婆|姐姐|妹妹|阿姨|女士|女子/g;
const MALE_WORDS = /男孩|男人|小伙|男性|少年|儿子|丈夫|父亲|爸爸|爷爷|外公|哥哥|弟弟|叔叔|先生|男子/g;

function genderEvidence(text) {
  const female = FEMALE_CUE.test(String(text || ""));
  const male = MALE_CUE.test(String(text || ""));
  return female === male ? (female ? "mixed" : "unknown") : (female ? "female" : "male");
}

/** Current-chapter facts win; absent reliable evidence, keep figures gender-neutral. */
function alignSceneFigures(scene, source, artDirection = "") {
  const current = genderEvidence(source && source.text);
  const requested = genderEvidence(artDirection);
  const context = requested !== "unknown" ? requested : genderEvidence(source && source.characterContext);
  const evidence = current === "unknown" ? (context === "mixed" ? "unknown" : context) : current;
  const figures = (scene.figures || []).map(figure => {
    if (evidence === "female") return figure.replace(/男孩/g, "女孩").replace(/男人|男子/g, "女人").replace(/男性/g, "女性").replace(/少年/g, "少女").replace(/先生/g, "女士").replace(/儿子|丈夫|父亲|爸爸|爷爷|外公|哥哥|弟弟|叔叔/g, "人物");
    if (evidence === "male") return figure.replace(/女孩/g, "男孩").replace(/女人|女子/g, "男人").replace(/女性/g, "男性").replace(/少女/g, "少年").replace(/女士/g, "先生").replace(/女儿|妻子|母亲|妈妈|奶奶|外婆|姐姐|妹妹|阿姨/g, "人物");
    if (evidence === "unknown") return figure.replace(FEMALE_WORDS, "人物").replace(MALE_WORDS, "人物");
    return figure;
  });
  return { ...scene, figures };
}

/** The chosen picture may itself be wrong; current text still controls people and props. */
function alignVisualReference(reference, source, scene, options = {}) {
  if (!reference) return undefined;
  let figures = alignSceneFigures({ figures: reference.figures || [] }, source, options.artDirection).figures;
  if (genderEvidence(source && source.text) === "mixed") {
    figures = figures.map(figure => figure.replace(FEMALE_WORDS, "人物").replace(MALE_WORDS, "人物"));
  }
  const currentText = String((source && source.text) || "");
  const sceneObjects = new Set(Array.isArray(scene && scene.objects) ? scene.objects : []);
  const objects = options.trustedChapterPhoto ? (reference.objects || []).slice(0, 4) : (reference.objects || []).filter(referenceObject =>
    referenceObject.length >= 2 && sceneObjects.has(referenceObject) && currentText.includes(referenceObject));
  return { ...reference, figures, objects, ...((reference.photoReference === true || options.photoReference === true) ? { photoReference: true } : {}) };
}

function draftReferencesStoryImage(draft, imageId) {
  const match = String(imageId || "").match(/_img_(req-[0-9a-z-]{8,60})$/);
  const referenceId = match ? `photo-ai-${match[1]}` : "";
  const chapters = draft && Array.isArray(draft.chapters) ? draft.chapters : [];
  return chapters.some(chapter => chapter && (chapter.backdropImageId === imageId ||
    (Array.isArray(chapter.content) && chapter.content.some(item => item &&
      (item.storyImageId === imageId || (referenceId && item.photoId === referenceId))))));
}

function textHash(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex").slice(0, 32);
}

/** Stable for a story's base style; a deliberate reference redraw receives a different seed. */
function imageSeed(familyId, requestId, scope = {}) {
  const storyId = String(scope.storyId || "").trim();
  const referenceImageId = String(scope.referenceImageId || "").trim();
  const purpose = String(scope.purpose || "").trim();
  const basis = storyId && !referenceImageId
    ? `${familyId}:story:${storyId}:${purpose || "image"}`
    : `${familyId}:request:${requestId}:${referenceImageId}`;
  return Number.parseInt(textHash(basis).slice(0, 8), 16) || 1;
}

/** Daily limits reset at midnight Beijing time. */
function chinaDayKey(ms) {
  return new Date(ms + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function quotaDecision() {
  return { allowed: true };
}

function quotaLimits() {
  return IMAGE_QUOTA_LIMITS;
}

// Built from char codes so the source file itself stays free of invisible characters.
const CONTROL_CHARACTERS = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
  "g",
);
const TRAILING_PUNCTUATION = /[。．.!！;；,，、]+$/;

function cleanText(value, maxLength) {
  return String(typeof value === "string" ? value : "")
    .replace(CONTROL_CHARACTERS, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(TRAILING_PUNCTUATION, "")
    .slice(0, maxLength);
}

function cleanList(value, maxItems, maxLength) {
  return (Array.isArray(value) ? value : [])
    .map(item => cleanText(item, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

function normalizeArtRecipe(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const recipe = {
    medium: cleanText(value.medium, 80), marks: cleanText(value.marks, 80),
    palette: cleanList(value.palette, 4, 20), composition: cleanText(value.composition, 100),
    light: cleanText(value.light, 80),
  };
  return recipe.medium || recipe.marks || recipe.palette.length || recipe.composition || recipe.light ? recipe : undefined;
}

function parseSceneJson(content) {
  const raw = String(content || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  const unreadable = new StoryImageError("SCENE_PARSE_FAILED", "没读懂这一章的画面，可以再试一次");
  if (start < 0 || end <= start) throw unreadable;
  let parsed;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw unreadable;
  }
  const scene = {
    scene: cleanText(parsed.scene, 120),
    setting: cleanText(parsed.setting, 40),
    objects: cleanList(parsed.objects, 6, 20),
    light: cleanText(parsed.light, 40),
    mood: cleanText(parsed.mood, 12),
    eraHint: cleanText(parsed.eraHint, 20),
    figures: cleanList(parsed.figures, 3, 30),
  };
  const art = normalizeArtRecipe(parsed.art);
  if (art) scene.art = art;
  if (parsed.backdropTrace) scene.backdropTrace = cleanText(parsed.backdropTrace, 120);
  if (!scene.scene) throw unreadable;
  return scene;
}

const STYLES = {
  cover: {
    lead: "一幅2:3竖向独立画作。围绕全文贯穿的主题选择一个具体场景或意象，色面、光影与环境从顶端连续铺到四边。",
    width: 832, height: 1248, maxObjects: 4, withScene: true, withFigures: true,
  },
  illustration: {
    lead: "一幅4:3横向叙事插画。用经过取舍的形体、可读的空间层次和有辨识度的材料笔触表现当前章节。",
    width: 1024,
    height: 768,
    maxObjects: 6,
    withScene: true,
    withFigures: true,
  },
  // A backdrop sits under the chapter text: scenery-led, pale, with an empty top half.
  backdrop: {
    lead: "一幅2:3竖向整页浅色景物底图。上方与中央约七成区域保持浅净、低对比；本章景物、器物和事件留下的生活痕迹安排在下方与两侧边角，材质连续延伸到四边。",
    width: 832,
    height: 1248,
    maxObjects: 3,
    withScene: false,
    withFigures: false,
  },
};

const EMOTION_PAINT = [
  { words: /安静|沉静/, paint: "细线和浅色面保持停顿，物件之间的距离留出安稳的呼吸。" },
  { words: /宁静|平静/, paint: "大面积浅色慢慢铺开，边缘过渡柔和，光落在空处保持平稳。" },
  { words: /平淡|日常|普通/, paint: "笔触贴近器物表面，少量重复纹理承接日常的节奏。" },
  { words: /踏实|安稳|安心|温暖|温馨|亲切/, paint: "低饱和暖色压在物件受光处，让桌椅衣物显得有重量。" },
  { words: /热闹|喧闹|忙碌/, paint: "较小色块沿动作方向排列，局部高明度颜色形成来往的节奏。" },
  { words: /怅然|惆怅|难过|悲伤|失落/, paint: "边缘颜色轻轻沉下去，稀疏笔触和空白保留回望的余韵。" },
  { words: /释然|放下|舒展/, paint: "水色从主体边缘缓缓铺开，光落在空处形成松开的节奏。" },
  { words: /怀旧|思念|回忆|惦念/, paint: "颜色像被时间轻轻洗过，局部叠笔与擦洗留下记忆的层次。" },
  { words: /孤独|寂寞|孤单/, paint: "主体在环境中占较小尺度，周围的大块空白承接独处的重量。" },
  { words: /欢喜|喜悦|开心|快乐/, paint: "色块在疏朗的节奏中轻轻跳动，局部明亮而纸面仍然透气。" },
  { words: /焦虑|紧张|慌乱/, paint: "短线在主体周围收紧，色面边缘微微颤动，画面重心向动作处聚拢。" },
];
const NEGATED_EMOTION_PREFIX = /(?:不要|并非|不是|不想|不再|并不|没有|避免|拒绝|禁止|不|without|not|no)\s*[^，。！？\n]{0,18}$/i;

function hasAffirmedEmotion(words, sourceText) {
  const mentions = [...String(sourceText || "").matchAll(new RegExp(words.source, "g"))];
  return mentions.some(match => !NEGATED_EMOTION_PREFIX.test(String(sourceText).slice(Math.max(0, match.index - 24), match.index)));
}

const DEFAULT_EMOTION_PAINT = "以物件之间的距离、光的落点和边缘轻重组织画面情绪。";

function emotionPaint(mood, sourceText) {
  const text = String(sourceText || "");
  const matching = EMOTION_PAINT.find(item => item.words.test(mood || ""));
  if (matching) {
    const mentions = [...text.matchAll(new RegExp(matching.words.source, "g"))];
    if (mentions.length && mentions.every(match => NEGATED_EMOTION_PREFIX.test(text.slice(Math.max(0, match.index - 24), match.index)))) return DEFAULT_EMOTION_PAINT;
    return matching.paint;
  }
  const inferred = EMOTION_PAINT.find(item => hasAffirmedEmotion(item.words, text));
  return inferred ? inferred.paint : DEFAULT_EMOTION_PAINT;
}

const PHYSICAL_REALISM_REQUIREMENT = "硬性要求：画面符合客观物理规律；出现的主体、书本、树木和其他物件的前后遮挡按真实三维空间排序，接触点、握持、翻阅、坐姿、重心和投影相互自洽，主体与书本等物件的接触和受力关系清楚可读。手、脚、脸等身体部位只作为完整人物或动物身体结构的一部分出现，连接、遮挡和受力关系连续可读。";

const LIFE_PAINT = {
  family: { medium: "柔软彩铅颗粒与薄水彩在纸上相叠，保留铅笔底稿的细线。", texture: "家庭内部的生活质地由物件之间的距离和细微叠色承载。" },
  local: { medium: "粗纸上的干笔墨线与赭色水粉相压，器物边缘留出擦过的毛边。", texture: "地方生活的质地落在器物重量、墙面粗粝和手边工具的磨痕里。" },
  urban: { medium: "硬边套色版画与平涂色块组织画面，直线轮廓清楚，颜色块面有轻微错版。", texture: "城市日常的节奏由直线秩序、块面叠压和人车间距承载。" },
  nature: { medium: "留白水墨与局部重墨并置，远处以淡染退开，近处枝叶用湿墨压出浓淡。", texture: "自然景物以浓淡层次、枝叶疏密和空气深度组织空间。" },
};

const HUMAN_SUBJECT_PATTERN = /(?:我|我们|他|她|他们|她们|老人|孩子|小孩|儿童|男孩|女孩|男人|女人|男子|女子|人物|人影|身影|背影|奶奶|爷爷|外婆|外公|妈妈|爸爸|母亲|父亲|姐姐|哥哥|妹妹|弟弟|阿姨|叔叔|女士|先生)(?:正在|在|把|给|和|与|跟|同)?/g;
const BODY_PART_WORDS_PATTERN = /(?:手掌|手指|手臂|手腕|胳膊|脚掌|脚趾|膝盖|面孔|眼睛|肩膀|耳朵|鼻子|身体|半身|背影|人影|身影|手|脚|腿|脸|嘴|头)/g;
const ISOLATED_BODY_PART_PATTERN = /^(?:(?:一双|两只|一只|几只|伸出的|翻书的|写字的|粗糙的|苍老的|小小的|人的|老人|孩子|小孩|男孩|女孩|男人|女人|奶奶|爷爷|妈妈|爸爸|母亲|父亲)?(?:的)?(?:手掌|手指|手臂|手腕|胳膊|脚掌|脚趾|膝盖|面孔|眼睛|肩膀|耳朵|鼻子|身体|半身|背影|人影|身影|手|脚|腿|脸|嘴|头)|(?:双手|两手|一只手|一双手).*)$/;

function isIsolatedBodyPart(value) {
  return ISOLATED_BODY_PART_PATTERN.test(cleanText(value, 30));
}

function promptObjects(scene, style) {
  return (Array.isArray(scene?.objects) ? scene.objects : [])
    .filter(item => !isIsolatedBodyPart(item))
    .slice(0, style.maxObjects);
}

function promptFigures(scene) {
  return (Array.isArray(scene?.figures) ? scene.figures : [])
    .filter(item => !isIsolatedBodyPart(item));
}

function backdropSceneTrace(scene) {
  const extractedTrace = cleanText(scene?.backdropTrace, 120);
  if (extractedTrace) return extractedTrace;
  const raw = cleanText(scene?.scene, 120);
  if (!raw) return "";
  const trace = raw
    .replace(HUMAN_SUBJECT_PATTERN, "")
    .replace(BODY_PART_WORDS_PATTERN, "")
    .replace(/[，,、；;：:]+/g, "，")
    .replace(/^[在把给和与跟同的，。]+/, "")
    .replace(/\s+/g, "")
    .trim()
    .replace(TRAILING_PUNCTUATION, "");
  return trace.length >= 2 ? trace.slice(0, 60) : "";
}

/** Affirmative wording only: image models have no notion of "don't draw". */
function buildImagePrompt(scene, purpose, visualReference, source, artDirection = "") {
  const style = STYLES[purpose];
  if (!style) throw new StoryImageError("PURPOSE_NOT_YET", "这种配图还没开放");
  const parts = [style.lead];
  if (style.withScene) parts.push(`画面：${scene.scene}。`);
  else if (scene.setting) parts.push(`景物：${scene.setting}。`);
  if (purpose === "backdrop") {
    const trace = backdropSceneTrace(scene);
    if (trace) parts.push(`章节情景的景物痕迹：${trace}。`);
  }
  const objects = promptObjects(scene, style);
  if (objects.length) parts.push(`画中有${objects.join("、")}。`);
  if (scene.light) parts.push(`时节与光线：${scene.light}。`);
  const figures = promptFigures(scene);
  if (style.withFigures && figures.length) parts.push(`人物以远景完整背影、侧影或可读身体结构呈现：${figures.join("、")}。`);
  const text = String(source?.artText || source?.text || "");
  const category = purpose === "cover" ? source?.bookLifeCategory || lifeCategory(text) : lifeCategory(text) || source?.bookLifeCategory;
  const selectedPaint = LIFE_PAINT[category];
  const proposedArt = normalizeArtRecipe(scene.art);
  const warmCover = purpose === "cover" && /温馨|温暖|陪伴|亲切|安心|欢喜|快乐/.test(String(scene.mood || ""));
  const ominousArt = proposedArt && /惊悚|恐怖|威胁|阴森|阴暗|黑白木刻|高反差|剪影|黑暗/.test(
    [proposedArt.medium, proposedArt.marks, proposedArt.palette.join("、"), proposedArt.composition, proposedArt.light].join(" "));
  const art = warmCover && ominousArt && !artDirection ? undefined : proposedArt;
  if (art?.medium) parts.push(`美术媒介：${art.medium}。`);
  if (art?.marks) parts.push(`材料笔触：${art.marks}。`);
  if (art?.palette.length) parts.push(`色彩关系：${art.palette.join("、")}。`);
  if (art?.composition) parts.push(`空间构图：${art.composition}。`);
  if (art?.light) parts.push(`光线与色面：${art.light}。`);
  if (!art && selectedPaint) parts.push(purpose === "backdrop" ? `媒介细节：${selectedPaint.medium}` : `媒介与材料：${selectedPaint.medium}`);
  if (purpose !== "backdrop" && (!art || purpose === "cover")) {
    const paint = emotionPaint(scene.mood, text);
    if (purpose === "cover") parts.push(`全书主导氛围：${cleanText(scene.mood, 12) || "以全文为准"}。媒介、配色、光线与构图都要与这个氛围一致，参考图的暗部或局部情节不能盖过全文的情绪。`);
    if (paint) parts.push(`情绪的画法：${paint}`);
    if (!art) {
      parts.push(selectedPaint?.texture || "让纸面材料与物件之间的空间关系承担叙事。");
      if (/(?:^|[^你他她它])我(?:们|自己)?/.test(text)) parts.push("视点贴近讲述者的主观经验，以亲近的物件尺度安排空间。");
      else parts.push("视点从动作与关系观察，人物与环境保留自然的距离。");
    }
  }
  const eraHint = explicitEraHint(String(source?.text || ""));
  if (eraHint) parts.push(`${purpose === "backdrop" ? "景物与器物" : "服装与器物"}的年代质地依据正文明确写出的${eraHint}。`);
  if (purpose === "illustration" && !art?.composition) parts.push("根据当前章节安排横向构图，光线来自场景内可辨认的方向。");
  if (purpose === "cover") parts.push("图像满幅延展，顶部保留可见的环境、光影或材料层次。画面是一幅纯图像独立画作，从顶端到四边都由真实景物、光影和材料纹理连续构成。");
  if (purpose === "backdrop") parts.push("正文所在留白保持清朗，景物附近保留少量纸纤维和淡彩渗色。");
  parts.push(PHYSICAL_REALISM_REQUIREMENT);
  if (artDirection) parts.push(`用户明确的美术要求：${artDirection}。保留其中指定的外观、媒介、配色与构图；正文未限定的外观由用户要求决定，已明确的故事事实仍以正文为准。`);
  if (visualReference) {
    if (visualReference.photoReference) parts.push(purpose === "backdrop" ? "本章照片参考：参考照片里的主体外观、毛色、花纹、姿态、配色和可见物件是底图下方和两侧边角的视觉依据；正文留白仍保持清朗，但主体轮廓、配色或关键物件需要能看出来自原图。" : "本章照片参考：参考照片里的主体外观、毛色、花纹、姿态、配色和可见物件是本章视觉依据，使用本次选定的美术媒介表现。");
    const continuity = [];
    if (visualReference.style) continuity.push(`画风与材质延续${visualReference.style}`);
    if (visualReference.palette.length) continuity.push(`主要配色延续${visualReference.palette.join("、")}`);
    const referenceFigures = promptFigures(visualReference);
    if (!visualReference.styleOnly && (style.withFigures || purpose === "backdrop") && referenceFigures.length) continuity.push(`主体可见外观延续${referenceFigures.join("、")}`);
    if (!visualReference.styleOnly && visualReference.objects.length) continuity.push(`相符的辨识物件延续${promptObjects(visualReference, style).join("、")}`);
    if (visualReference.styleOnly) parts.push("所选封面仅提供配色、笔触和材质，当前章重新选择主体与横向构图；主体、物件和空间关系以当前正文为依据。");
    if (continuity.length) parts.push(`参考图的视觉连续性：${continuity.join("；")}。`);
  }
  if (purpose === "cover" && !artDirection) parts.push("最终画面以全书的主导氛围和亲近关系为准，参考图帮助辨认主体外观和适合的材料；画面由真实景物与可见光线构成。");
  return { prompt: parts.join(""), width: style.width, height: style.height };
}

/**
 * TokenHub answers refusals with HTTP status codes: 422 is a content check,
 * other 4xx mean the picture was never started. A timeout, a server error or a
 * success without a picture may already have cost money, so it stays uncertain.
 */
function classifyGenerateError(error) {
  if (error?.billingState?.phase === "unknown" || ["COMPUTE_REPLAY", "COMPUTE_CONFLICT"].includes(error?.code)) return { status: "unknown", errorCode: "SUBMISSION_UNKNOWN" };
  const httpStatus = error && error.httpStatus;
  if (httpStatus === 422) return { status: "blocked", errorCode: "CONTENT_BLOCKED" };
  if (httpStatus >= 400 && httpStatus < 500) return { status: "failed", errorCode: `HTTP_${httpStatus}` };
  if (httpStatus) return { status: "unknown", errorCode: `HTTP_${httpStatus}` };
  if (error && error.name === "AbortError") return { status: "unknown", errorCode: "GENERATE_TIMEOUT" };
  return { status: "unknown", errorCode: "GENERATE_UNCERTAIN" };
}

function sweepAction(job, nowMs) {
  const age = nowMs - Number(job.updatedAtMs || job.createdAtMs || 0);
  switch (job.status) {
    case "submitted": return age > SUBMIT_STALE_MS ? "mark-failed" : "skip";
    case "queued": return age > QUEUED_PICKUP_MS ? "generate" : "skip";
    case "generating": return age > GENERATING_STALE_MS ? "mark-unknown" : "skip";
    case "generated": return "store";
    case "storing": return age > STORING_STALE_MS ? "release" : "skip";
    default: return "skip";
  }
}

function publicJob(job) {
  return {
    jobId: job._id,
    ...(job.memoryId ? { memoryId: job.memoryId } : {}),
    status: job.status,
    message: (job.status === "failed" && SCENE_FAILURE_MESSAGES[job.errorCode]) || MESSAGES[job.status] || "",
    chapterId: job.chapterId,
    purpose: job.purpose,
    imageId: job.imageId || "",
    ...(job.referenceImageId ? { referenceApplied: true, referenceImageId: job.referenceImageId } : {}),
    ...(Array.isArray(job.referencePhotoIds) && job.referencePhotoIds.length ? { referenceApplied: true, referencePhotoIds: job.referencePhotoIds } : {}),
    ...(job.purpose === "cover" ? { referenceApplied: true, referenceImageIds: job.referenceImageIds || [], referencePhotoIds: job.referencePhotoIds || [] } : {}),
    ...(job.artDirectionHash ? { ideaApplied: true } : {}),
    createdAtMs: job.createdAtMs,
  };
}

function publicImage(image, url) {
  return {
    imageId: image._id,
    ...(image.memoryId ? { memoryId: image.memoryId } : {}),
    chapterId: image.chapterId || "",
    purpose: image.purpose,
    url: url || "",
    bytes: Number(image.bytes || 0),
    moderation: image.moderation,
    quality: image.quality || "unchecked",
    qualityIssues: (Array.isArray(image.qualityIssues) ? image.qualityIssues : [])
      .map(key => QUALITY_ISSUE_LABELS[key])
      .filter(Boolean),
    aiGenerated: image.aiGenerated !== false,
    originImageId: image.originImageId || "",
    ...(image.crop ? {crop:image.crop,parentImageId:image.parentImageId || "",width:image.width,height:image.height} : {}),
    sourceText: typeof image.sourceText === 'string' ? image.sourceText.slice(0, 12000) : '',
    sourceKind: ['selection', 'memory', 'chapter', 'upload'].includes(image.sourceKind) ? image.sourceKind : '',
    createdAtMs: image.createdAtMs,
  };
}

const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

function extensionFor(contentType) {
  return EXTENSIONS[String(contentType || "").toLowerCase()] || "png";
}

module.exports = {
  selectedTextSource,
  assertUnrestrictedStory,
  ACTIVE_STATUSES,
  COUNTED_STATUSES,
  ENABLED_PURPOSES,
  IMAGE_QUOTA_LIMITS,
  MESSAGES,
  QUALITY_ISSUE_KEYS,
  QUALITY_ISSUE_LABELS,
  STYLES,
  StoryImageError,
  buildImagePrompt,
  bookCharacterContext,
  alignSceneFigures,
  alignVisualReference,
  chapterSource,
  bookSource,
  chapterPhotoIds,
  storyImageReferenceIds,
  storyImageIdFromReference,
  COVER_CHAPTER_ID,
  MAX_BOOK_TEXT,
  chinaDayKey,
  classifyGenerateError,
  cleanText,
  extensionFor,
  draftReferencesStoryImage,
  familyIdFor,
  latestDraftForMember,
  latestDraftForStory,
  normalizeMemberInput,
  normalizeRecoveryInput,
  normalizeStoryInput,
  normalizeSubmitInput,
  parseSceneJson,
  normalizeArtRecipe,
  publicImage,
  publicJob,
  quotaDecision,
  quotaLimits,
  requireOwner,
  sweepAction,
  textHash,
  imageSeed,
};
