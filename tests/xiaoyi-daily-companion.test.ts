import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { articleChapter, insertArticleTextAfter } from '../miniprogram/services/articleModules';
import { pickInterviewQuestion, sharedQuestionSeed } from '../miniprogram/domain/interview';
import {
  dailyCompanionOpening, dailyCompanionAck, dailyCompanionWaiting,
  dailyAnswerKind, empathyFor, organizeFeeling,
} from '../miniprogram/services/xiaoyiDailyCompanion';

const FICTIONAL = '【虚构】珂是我从小到大的朋友，其实我从小到大都非常羡慕她，现在觉得我们只是面对的课题不一样。';
const FIXED_DAY = new Date('2026-12-23T10:00:00+08:00');

test('开场：先接住情绪，再抛出与首页同一天的每日一问，绝不复述原文', () => {
  const opening = dailyCompanionOpening(FICTIONAL, FIXED_DAY);
  assert.equal(opening.question, pickInterviewQuestion(sharedQuestionSeed(FIXED_DAY), 'personal').text);
  assert.equal(opening.welcome.startsWith(opening.empathy), true);
  assert.ok(opening.welcome.indexOf('每日一问 · ') > opening.welcome.indexOf(opening.empathy));
  assert.equal(opening.welcome.includes(FICTIONAL), false);
  assert.equal(opening.welcome.includes('这段文字已带进来了'), false);
  assert.match(opening.welcome, /每日一问 · /);
  assert.match(empathyFor(FICTIONAL), /羡慕/);
  assert.equal(empathyFor('【虚构】一张蓝色的纸船'), '能写下来就不容易，小忆在这儿听着，慢慢说。');
});

test('判别：新感受本地回填，写作改稿指令与长笔记仍走原有链路，敷衍只接住', () => {
  assert.equal(dailyAnswerKind('其实我有点心疼那时候的自己'), 'feeling');
  assert.equal(dailyAnswerKind('把书稿最后一句改成那一下我一直记得'), 'writing');
  assert.equal(dailyAnswerKind('前面写车站的那段收短一点'), 'writing');
  assert.equal(dailyAnswerKind('帮我理一下'), 'writing');
  assert.equal(dailyAnswerKind('零散笔记'.repeat(120)), 'writing');
  assert.equal(dailyAnswerKind('没什么耶'), 'waiting');
  assert.equal(dailyAnswerKind('嗯'), 'waiting');
});

test('整理：不增删内容、不补造情节，只理顺空白与句末标点', () => {
  assert.equal(organizeFeeling('  嗯，其实  我有点心疼那时候的自己  '), '其实我有点心疼那时候的自己。');
  assert.equal(organizeFeeling('我已经想明白了。'), '我已经想明白了。');
  assert.equal(organizeFeeling('就是 想把那句话留下来'), '想把那句话留下来。');
  assert.equal(organizeFeeling('   '), '');
  assert.equal(organizeFeeling(FICTIONAL).includes('【虚构】'), true);
});

test('回填：新文字插在选中块正后方的同一页，原文一字不改', () => {
  const chapter = articleChapter({ id: 'chapter-fictional', title: '虚构的一章', memoryIds: [], content: [
    { text: '【虚构】第一段，写纸船。' }, { text: '【虚构】第二段，写灯塔。' },
  ] });
  const blockId = chapter.content[0].blockId;
  const next = insertArticleTextAfter(chapter, blockId, '【虚构】新感受：羡慕也可以是一种提醒。');
  assert.equal(chapter.content.length, 2, '原章不被就地改写');
  assert.equal(next.content[0].text, '【虚构】第一段，写纸船。');
  assert.equal(next.content[1].text, '【虚构】新感受：羡慕也可以是一种提醒。');
  assert.equal(next.content[2].text, '【虚构】第二段，写灯塔。');
  const ids = next.layout.pages[0].modules.map(module =>
    module.kind === 'text' && 'blockId' in module.bind ? module.bind.blockId : module.kind);
  assert.deepEqual(ids, [blockId, next.content[1].blockId, chapter.content[1].blockId]);
  for (const page of next.layout.pages) for (const module of page.modules) {
    assert.ok(module.rect.y + module.rect.height <= 1200, '不超出页高');
  }
});

test('回填：页尾放不下时顺延到下一页，块失效时如实退回章末', () => {
  const chapter = articleChapter({ id: 'chapter-overflow', title: '虚构', memoryIds: [], content: [
    { text: '【虚构】开头' }, { text: '【虚构】结尾' },
  ] });
  chapter.layout.pages[0].modules[0].rect.y = 1000;
  chapter.layout.pages[0].modules[0].rect.height = 160;
  const next = insertArticleTextAfter(chapter, chapter.content[0].blockId, '【虚构】很长的'.repeat(30));
  assert.ok(next.layout.pages.length >= 2);
  for (const page of next.layout.pages) for (const module of page.modules) {
    assert.ok(module.rect.y + module.rect.height <= 1200);
  }
  const fallback = insertArticleTextAfter(chapter, 'block-gone', '【虚构】没有定位到选中块');
  assert.equal(fallback.content[fallback.content.length - 1].text, '【虚构】没有定位到选中块');
  assert.equal(fallback.content[0].text, '【虚构】开头');
});

let definition: any;
async function setup() {
  if (!definition) {
    (globalThis as any).Page = (value: any) => { definition = value; };
    await import('../miniprogram/pages/book/book');
  }
  const stored = new Map<string, any>();
  const cloudCalls: any[] = [];
  (globalThis as any).wx = {
    getStorageSync: (key: string) => structuredClone(stored.get(key)),
    setStorageSync: (key: string, value: any) => stored.set(key, JSON.parse(JSON.stringify(value))),
    removeStorageSync: (key: string) => stored.delete(key),
    showToast() {}, disableAlertBeforeUnload() {}, hideKeyboard() {},
    createSelectorQuery: () => ({ select: () => ({ fields: () => ({ exec: () => {} }), boundingClientRect: () => ({ exec: () => {} }) }), exec: () => {} }),
    cloud: { callFunction: async ({ name, data }: any) => {
      cloudCalls.push({ name, data });
      if (name === 'storyBooks') return { result: { revisionId: 'revision-saved', version: 3 } };
      throw new Error('opening must be free');
    } },
  };
  const p: any = { ...definition, data: structuredClone(definition.data),
    chapters: [], memories: [], pendingReturns: [], photoPaths: {}, imageIds: {}, backdropUrls: {},
    story: { id: 'story-fictional', version: 2, currentRevisionId: 'revision-new' },
    revisionId: 'revision-new', activeChapterId: 'chapter-a' };
  p.setData = (update: any) => Object.assign(p.data, update);
  p.releaseArticleChat = () => {};
  p.seedEditor = () => {};
  p.refresh = async () => {};
  p.loadChapterChanges = async () => {};
  p.loadArticleRecovery = async () => { throw Error('暂时无法读取历史书稿，修改已保留'); };
  p.chapters = [articleChapter({ id: 'chapter-a', title: '虚构的一章', memoryIds: [], content: [
    { text: FICTIONAL }, { text: '【虚构】第二段，写灯塔。' },
  ] })];
  p.data.view = 'chapter';
  p.data.storyId = 'story-fictional';
  p.data.article = p.chapters[0];
  p.articleChatModuleId = p.chapters[0].layout.pages[0].modules[0].id;
  p.selectComponent = () => undefined;
  return { p, cloudCalls, stored };
}

test('完整对话模拟：打开→接住情绪+每日一问→说出新感受→整理回填选中页，全程零在线调用', async () => {
  const { p, cloudCalls } = await setup();
  await p.openXiaoyi();
  const welcome = String(p.data.xiaoyiWelcome);
  assert.equal(welcome.includes(FICTIONAL), false, '不复述选中原文');
  assert.equal(welcome.includes('这段文字已带进来了'), false);
  assert.match(welcome, /每日一问 · /);
  assert.equal(p.xiaoyiDailyQuestion, pickInterviewQuestion(sharedQuestionSeed(), 'personal').text);
  assert.deepEqual(p.data.xiaoyiMessages, [], '开场不凭空造一轮对话');
  assert.equal(cloudCalls.filter(call => call.name === 'chatInterview').length, 0);

  const feeling = '嗯，其实我有点心疼那时候的自己，也不想再跟谁比了';
  p.onXiaoyiAnswerInput({ detail: { value: feeling } });
  await p.askXiaoyiQuestion();
  assert.equal(cloudCalls.filter(call => call.name === 'chatInterview').length, 0, '不触发在线推理，不会「回复没能确认」');
  assert.equal(p.data.xiaoyiAnswer, '', '发送后输入框清空');
  const messages: any[] = p.data.xiaoyiMessages;
  assert.equal(messages[0].text, feeling);
  assert.equal(messages[1].text, dailyCompanionAck);
  assert.equal(messages.some(item => /没能确认|尚未完成|请稍后/.test(item.text)), false, '对话不以失败收尾');
  assert.match(String(p.data.xiaoyiStatus), /放回选中的那一页/);
  const texts: string[] = p.data.article.content.map((block: any) => String(block.text || ''));
  assert.equal(texts[0], FICTIONAL, '原文一字不改');
  assert.equal(texts[1], organizeFeeling(feeling), '整理后的新感受放在选中块正后方');
  assert.equal(texts[2], '【虚构】第二段，写灯塔。');
  assert.equal(p.data.article.layout.pages[0].modules.length, 3, '同一页里多出一段');

  // 敷衍的一句：只接住，不往正文塞东西，也不报错
  p.onXiaoyiAnswerInput({ detail: { value: '没什么耶' } });
  await p.askXiaoyiQuestion();
  assert.equal(p.data.xiaoyiMessages.at(-1).text, dailyCompanionWaiting);
  assert.equal(p.data.article.content.length, 3);
  assert.equal(String(p.data.xiaoyiStatus).includes('没能确认'), false);

  // 又产生新的感受：再接住、再回填一次
  p.onXiaoyiAnswerInput({ detail: { value: '后来我慢慢觉得，我们只是走的路不一样' } });
  await p.askXiaoyiQuestion();
  assert.equal(p.data.article.content.length, 4);
  assert.equal(p.data.article.content[2].text, '后来我慢慢觉得，我们只是走的路不一样。');

  // 要改稿的指令仍走原有链路，没有被新行为吞掉
  p.onXiaoyiAnswerInput({ detail: { value: '把最后一句改成「虚构的另一种说法。」' } });
  await p.askXiaoyiQuestion();
  assert.ok(p.data.xiaoyiMessages.at(-1).sentenceEdit, '句子审阅入口仍在');
});

test('契约：欢迎语与对话分流都写在 book 页里，且没有新增按钮或云端开场', () => {
  const book = readFileSync('miniprogram/pages/book/book.ts', 'utf8');
  const wxml = readFileSync('miniprogram/pages/book/book.wxml', 'utf8');
  assert.match(book, /dailyCompanionOpening\(text\)/);
  assert.match(book, /dailyAnswerKind\(text\)/);
  assert.match(book, /insertArticleTextAfter\(chapter, anchor, organized\)/);
  assert.match(book, /xiaoyiDailyLastBlockId/, '连续几轮新感受按说话顺序往后排');
  assert.match(book, /每日一问这条对话不许以「回复没能确认」收尾/);
  assert.equal(/xiaoyi-send/.test(wxml), true, '发送键还是原来那一个');
  assert.equal((wxml.match(/bindtap="askXiaoyiQuestion"/g) || []).length, 1);
});
