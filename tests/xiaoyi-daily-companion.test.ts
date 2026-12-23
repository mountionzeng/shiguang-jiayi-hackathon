import { withoutExistingSentences } from '../miniprogram/services/articleConversation';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { articleChapter, insertArticleTextAfter } from '../miniprogram/services/articleModules';
import { PERSONAL_QUESTIONS, SHARED_QUESTIONS } from '../miniprogram/domain/interview';
import {
  dailyCompanionOpening, dailyOpeningMessages,
  dailyAnswerKind, anchorFor, organizeFeeling, questionFor,
} from '../miniprogram/services/xiaoyiDailyCompanion';

const FICTIONAL = '【虚构】珂是我从小到大的朋友，其实我从小到大都非常羡慕她，现在觉得我们只是面对的课题不一样。';
const FIXED_DAY = new Date('2026-12-23T10:00:00+08:00');
/** 模拟在线 AI：读这一轮传上来的文字，顺着原话接一句，不写死通用题。不是真实模型、不产生费用。 */
const mockReply = (sourceText: string) => `${anchorFor(sourceText)}，那时候最希望谁在旁边？`;

test('开场：一句话接住情绪并贴着这段文字往下问，不再分两句、不挂标题', () => {
  const opening = dailyCompanionOpening(FICTIONAL, FIXED_DAY);
  const homeQuestions = PERSONAL_QUESTIONS.concat(SHARED_QUESTIONS).map(item => item.text);
  assert.equal(homeQuestions.includes(opening.question), false, '不再拿首页无关的通用题当每日一问');
  assert.equal(opening.question, questionFor(FICTIONAL, FIXED_DAY).text);
  assert.equal(opening.questionId, questionFor(FICTIONAL, FIXED_DAY).id);
  assert.ok(opening.anchor && FICTIONAL.includes(opening.anchor), '题面引用的一小段原话必须来自选中文字');
  assert.ok(opening.question.includes(opening.anchor), '题目跟这段文字真的有关系');
  assert.match(opening.question, /羡慕|比|自己/, '题面顺着选中文字的情绪往下问');
  assert.equal((opening.question.match(/[？?]/g) || []).length, 1, '只问一句，不分成好几句');
  // 开场不是面板上一行写死的字，而是一条对话气泡，跟「每日一问」的一问一答同一个格式。
  const messages = dailyOpeningMessages(opening);
  assert.equal(messages.length, 1, '一句话说完，不再拆成共情+题目两个气泡');
  assert.equal(messages[0].text, opening.question);
  assert.equal(messages[0].label, '小忆');
  assert.equal(messages.some(item => item.label === '每日一问'), false, '不挂与文本无关的标题');
  assert.equal(messages.some(item => item.text.includes(FICTIONAL)), false, '不复述整段原文');
  assert.equal(messages.some(item => item.text.includes('这段文字已带进来了')), false);
  assert.equal(messages.some(item => /每日一问 · |能写下来就不容易|小忆在这儿听着/.test(item.text)), false,
    '不把标签或空泛共情套话冒充对话');
  assert.match(anchorFor(FICTIONAL), /羡慕/, '情绪接在这段文字的原话里，不另说一句套话');
  assert.equal(anchorFor('【虚构】一张蓝色的纸船'), '一张蓝色的纸船');
});

test('出题：只认字面主题，不同文字换题、同一天同一段文字稳定、兜底也贴着刚写的这段', () => {
  const envy = questionFor('【虚构】我其实很羡慕她，也会刻意模仿她', FIXED_DAY);
  const missing = questionFor('【虚构】后来她搬走了，我一直很想念她，舍不得那间屋子', FIXED_DAY);
  const hurt = questionFor('【虚构】那几年很辛苦，现在想起来有点心疼那时候的自己', FIXED_DAY);
  assert.equal(envy.topic, 'envy');
  assert.equal(missing.topic, 'missing');
  assert.equal(hurt.topic, 'hurt');
  assert.equal(new Set([envy.text, missing.text, hurt.text]).size, 3, '不同主题不重复出同一道题');
  assert.equal(questionFor('【虚构】我其实很羡慕她，也会刻意模仿她', FIXED_DAY).text, envy.text, '同一天同一段文字稳定');
  assert.match(envy.text, /羡慕|比|自己|那个人/);
  assert.equal(/你最早记得的那个家|最常走的是哪一条路|哪一道菜/.test(envy.text + missing.text + hurt.text), false,
    '再也不问与这段文字无关的家、路、菜');
  for (const [source, picked] of [
    ['【虚构】我其实很羡慕她，也会刻意模仿她', envy],
    ['【虚构】后来她搬走了，我一直很想念她，舍不得那间屋子', missing],
    ['【虚构】那几年很辛苦，现在想起来有点心疼那时候的自己', hurt],
  ] as const) {
    assert.ok(picked.anchor && source.includes(picked.anchor), `题面引用的是这段文字的原话：${source}`);
    assert.ok(picked.text.includes(picked.anchor), '题目不能跟文本无关');
    assert.equal((picked.text.match(/[？?]/g) || []).length, 1, '一句话问完');
  }

  const here = questionFor('【虚构】一张蓝色的纸船', FIXED_DAY);
  assert.equal(here.topic, 'here');
  assert.ok(here.text.includes(here.anchor) && '【虚构】一张蓝色的纸船'.includes(here.anchor),
    '认不出主题时也贴着刚写下的这段，不跳去问别的经历');
  assert.equal(/你最早记得的那个家|最常走的是哪一条路|哪一道菜/.test(here.text), false);
  const homeQuestions = PERSONAL_QUESTIONS.concat(SHARED_QUESTIONS).map(item => item.text);
  for (const source of ['【虚构】羡慕', '【虚构】想念', '【虚构】担心', '【虚构】开心', '【虚构】成长与教育',
    '【虚构】温柔又强悍', '【虚构】小时候那年', '【虚构】家门口', '【虚构】蓝色的纸船']) {
    const picked = questionFor(source, FIXED_DAY);
    assert.equal(homeQuestions.includes(picked.text), false, `首页通用题不再出现：${source}`);
    assert.equal(picked.text.length > 0, true);
    assert.equal((picked.text.match(/[？?]/g) || []).length, 1, `一句话问完：${source}`);
  }
});

test('截图场景：选中一段写「羡慕她能在好环境里成长」的文字时，顺着羡慕往下问，不再问最早的家', () => {
  const source = '【虚构】我对她的感情其实更多的是一种羡慕。我羡慕她可以在一个很好的环境里面成长，拥有很好的教育。';
  const picked = questionFor(source, FIXED_DAY);
  const opening = dailyCompanionOpening(source, FIXED_DAY);
  assert.equal(picked.topic, 'envy', '认出这段文字说的是羡慕，不是家、路、菜');
  assert.match(picked.text, /羡慕|比|自己|那个人/);
  const openingText = dailyOpeningMessages(opening).map(item => item.text).join('\n');
  assert.doesNotMatch(openingText, /你最早记得的那个家|最常走的是哪一条路/);
  assert.doesNotMatch(openingText, /这段文字已带进来了|能写下来就不容易/);
  assert.equal(openingText.includes(source), false, '不复述整段原文');
  assert.ok(openingText.includes(opening.anchor) && source.includes(opening.anchor), '题目贴着这段文字的原话');
  assert.equal(dailyOpeningMessages(opening).length, 1, '一句话说完，不分几句');
  assert.equal(dailyOpeningMessages(opening)[0].label, '小忆', '不挂「每日一问」标题');
  assert.match(opening.anchor, /羡慕/, '情绪就接在这段原话里');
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
  // 模拟已授权且云端就绪的账号，让在线 AI 对话链路能跑（响应仍是注入的，不是真实模型）。
  stored.set('aiConsentDecision', { granted: true, version: 1, decidedAt: '2026-12-23T00:00:00.000Z' });
  (globalThis as any).getApp = () => ({ globalData: { cloudReady: true, aiReady: true } });
  (globalThis as any).wx = {
    getStorageSync: (key: string) => structuredClone(stored.get(key)),
    setStorageSync: (key: string, value: any) => stored.set(key, JSON.parse(JSON.stringify(value))),
    removeStorageSync: (key: string) => stored.delete(key),
    showToast() {}, disableAlertBeforeUnload() {}, hideKeyboard() {},
    createSelectorQuery: () => ({ select: () => ({ fields: () => ({ exec: () => {} }), boundingClientRect: () => ({ exec: () => {} }) }), exec: () => {} }),
    // 注入的可控响应，模拟在线 AI 接话；不是真实模型调用、不产生费用。
    cloud: { callFunction: async ({ name, data }: any) => {
      cloudCalls.push({ name, data });
      if (name === 'storyBooks') return { result: { revisionId: 'revision-saved', version: 3 } };
      if (name === 'chatInterview' && data?.action === 'articleTurn') {
        if (String(data.input?.answer || '').startsWith('请把我刚才说的这些话')) {
          return { result: { turnId: data.turnId, status: 'ready', reply: '【改写稿】' + String(data.input.answer).slice(-12),
            decision: { kind: 'draft', label: '正文' } } };
        }
        return { result: { turnId: data.turnId, status: 'ready',
          reply: mockReply(String(data.input?.sourceText || '')) } };
      }
      throw new Error('unexpected cloud call');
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

test('完整对话模拟：打开→一条贴文开场→在线 AI 接话→新感受整理回填选中页', async () => {
  const { p, cloudCalls } = await setup();
  await p.openXiaoyi();
  // 开场是聊天里的一条气泡、一句话，与「每日一问」的一问一答同一个格式；
  // 题面带着这段文字的原话，不挂标题、不分成共情+题目两句，也不复述整段原文。
  assert.equal(p.data.xiaoyiWelcome, '');
  const opening = dailyOpeningMessages(dailyCompanionOpening(FICTIONAL));
  assert.equal(p.data.xiaoyiMessages.length, 1);
  assert.equal(p.data.xiaoyiMessages[0].text, opening[0].text);
  assert.equal(p.data.xiaoyiMessages[0].label, '小忆');
  assert.equal(p.data.xiaoyiMessages.some((item: any) => item.label === '每日一问'), false, '不挂无关标题');
  const anchor = anchorFor(FICTIONAL);
  assert.ok(anchor && p.data.xiaoyiMessages[0].text.includes(anchor), '题目真的和这段文字有关');
  assert.equal((p.data.xiaoyiMessages[0].text.match(/[？?]/g) || []).length, 1, '一句话说完');
  assert.equal(p.xiaoyiDailyQuestion, questionFor(FICTIONAL).text, '出题贴着当前选中的这段文字');
  assert.equal(PERSONAL_QUESTIONS.concat(SHARED_QUESTIONS).some(item => item.text === p.xiaoyiDailyQuestion), false);
  assert.equal(p.data.xiaoyiMessages.some((item: any) => /每日一问 · |这段文字已带进来了|最早记得的那个家|能写下来就不容易/.test(item.text)), false);
  assert.equal(cloudCalls.filter(call => call.name === 'chatInterview').length, 0, '开场纯本地，不花在线额度');

  const feeling = '嗯，其实我有点心疼那时候的自己，也不想再跟谁比了';
  p.onXiaoyiAnswerInput({ detail: { value: feeling } });
  await p.askXiaoyiQuestion();
  const isDraftCall = (call: any) => String(call.data?.input?.answer || '').startsWith('请把我刚才说的这些话');
  const turns = cloudCalls.filter(call => call.name === 'chatInterview' && call.data?.action === 'articleTurn' && !isDraftCall(call));
  assert.equal(turns.length, 1, '这一句真的交给在线 AI 接话，不是本地模板');
  assert.equal(turns[0].data.input.answer, feeling);
  assert.ok(String(turns[0].data.input.sourceText || '').includes(FICTIONAL), '这一轮把选中文字交给在线 AI 了');
  assert.equal(p.data.xiaoyiAnswer, '', '发送后输入框清空');
  const reply = mockReply(String(turns[0].data.input.sourceText || ''));
  const messages: any[] = p.data.xiaoyiMessages;
  assert.equal(messages[messages.length - 2].text, feeling);
  assert.equal(messages[messages.length - 1].text, reply, 'AI 真的接住话并顺着这段文字往下问');
  assert.ok(reply.includes(anchorFor(String(turns[0].data.input.sourceText || ''))), 'AI 接的话也和文本有关，不是通用题');
  assert.equal((reply.match(/[？?]/g) || []).length, 1, 'AI 也是一句话接完，不分几句');
  assert.equal(messages.some(item => /接住了|没能确认|尚未完成|请稍后|在线对话暂不可用|【模拟】|【虚构】/.test(item.text)), false,
    '不再用假「接住了」或测试标记冒充回复，也不以失败收尾');
  await new Promise(resolve => setTimeout(resolve, 30));
  // 回答之后先给你一段稿子看，不直接改正文；确认前正文保持原样。
  assert.ok(String(p.data.xiaoyiDraftText).startsWith('【改写稿】'), '稿子是 AI 结合文字改写的，不是照抄原话');
  assert.ok(cloudCalls.some(isDraftCall), '写稿也走在线 AI');
  assert.equal(p.data.article.content.length, 2, '确认之前正文一字不动');
  p.data.xiaoyiDraftText = organizeFeeling(feeling);
  await p.useXiaoyiDraft();
  assert.match(String(p.data.xiaoyiStatus), /已把这句放到选中的那一页|本机草稿/);
  const texts: string[] = p.data.article.content.map((block: any) => String(block.text || ''));
  assert.equal(texts[0], FICTIONAL, '原文一字不改');
  assert.equal(texts[1], organizeFeeling(feeling), '确认后新的一段放在选中块正后方');
  assert.equal(texts[2], '【虚构】第二段，写灯塔。');
  assert.equal(p.data.article.layout.pages[0].modules.length, 3, '同一页里多出一段');
  assert.equal(p.data.xiaoyiDraftText, '', '放进去之后草稿框清空');

  // 敷衍的一句：AI 照常接话（仍贴着当前文字），但不往正文塞东西，也不报错
  p.onXiaoyiAnswerInput({ detail: { value: '没什么耶' } });
  await p.askXiaoyiQuestion();
  const secondTurns = cloudCalls.filter(call => call.name === 'chatInterview' && call.data?.action === 'articleTurn' && !isDraftCall(call));
  assert.equal(secondTurns.length, 2);
  assert.equal(p.data.xiaoyiMessages.at(-1).text,
    mockReply(String(secondTurns[secondTurns.length - 1].data.input.sourceText || '')), 'AI 仍顺着文字接话，不说空话');
  assert.equal(p.data.article.content.length, 3);
  assert.equal(String(p.data.xiaoyiStatus).includes('没能确认'), false);

  // 又产生新的感受：AI 接话后接着上一句往后排，不倒插
  p.onXiaoyiAnswerInput({ detail: { value: '后来我慢慢觉得，我们只是走的路不一样' } });
  await p.askXiaoyiQuestion();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(p.data.article.content.length, 3, '没确认前不动正文');
  p.data.xiaoyiDraftText = organizeFeeling('后来我慢慢觉得，我们只是走的路不一样');
  await p.useXiaoyiDraft();
  assert.equal(p.data.article.content.length, 4);
  assert.equal(p.data.article.content[2].text, '后来我慢慢觉得，我们只是走的路不一样。');

  // 要改稿的指令仍走原有链路，没有被新行为吞掉
  p.onXiaoyiAnswerInput({ detail: { value: '把最后一句改成「虚构的另一种说法。」' } });
  await p.askXiaoyiQuestion();
  assert.ok(p.data.xiaoyiMessages.at(-1).sentenceEdit, '句子审阅入口仍在');
});

test('契约：开场进聊天流、对话走在线 AI、只在真写进正文后回填，且没有新增按钮', () => {
  const book = readFileSync('miniprogram/pages/book/book.ts', 'utf8');
  const wxml = readFileSync('miniprogram/pages/book/book.wxml', 'utf8');
  const service = readFileSync('miniprogram/services/xiaoyiDailyCompanion.ts', 'utf8');
  assert.match(book, /dailyCompanionOpening\(text\)/);
  assert.match(book, /dailyOpeningMessages\(opening\)/, '开场是一条贴文对话消息，不是一行写死的欢迎语');
  assert.match(service, /anchorFor\(text\)/, '题面引用选中文字里的一小段原话');
  assert.match(service, /return \[\{ id: 'daily-opening-question'/, '一句话、一条气泡说完');
  assert.equal(/label: '每日一问'/.test(service), false, '不挂和文本无关的「每日一问」标题');
  assert.equal(/daily-opening-empathy|empathyFor/.test(service + book), false, '不再单独说一句空泛共情套话');
  assert.match(book, /dailyAnswerKind\(text\)/);
  assert.match(book, /insertArticleTextAfter\(chapter, anchor, organized\)/);
  assert.match(book, /prepareDailyDraft/, 'AI 接话后先出稿给你确认');
  assert.match(book, /landDailyDraft/, '确认后才放进选中的那一页');
  assert.match(book, /xiaoyiDailyPendingFeeling/, '只有真的说了新感受才回填');
  assert.match(book, /xiaoyiDailyLastBlockId/, '连续几轮新感受按说话顺序往后排');
  assert.match(book, /在线服务没接上：如实说没接上，不伪造 AI 回复、不说「接住了」/);
  assert.equal(/接住了，已经把你刚说的/.test(book), false, '不再每次都说「接住了」却什么都没做');
  assert.equal(/dailyCompanionAck|dailyCompanionWaiting/.test(book), false);
  assert.equal(/xiaoyi-send/.test(wxml), true, '发送键还是原来那一个');
  assert.equal((wxml.match(/bindtap="askXiaoyiQuestion"/g) || []).length, 1);
});

test('契约：重新记录授权后不立刻重发，避开 AI_RATE_LIMITED，且不改环境变量或额度', () => {
  const daily = readFileSync('miniprogram/services/dailyQuestion.ts', 'utf8');
  assert.match(daily, /consentFailure\(error\)/);
  assert.match(daily, /await recordDailyConsent\(\);[\s\S]{0,500}setTimeout\(resolve,1500\)/,
    '授权回执与重发之间留出云端门禁要求的间隔');
  assert.equal(/AI_MIN_INTERVAL_MS|AI_DAILY_REQUEST_LIMIT/.test(readFileSync('miniprogram/config/runtime.ts', 'utf8')), false,
    '前端不改环境变量或额度配置');
});

test('之前失败卡在队列里的旧轮次，不再挡住新发的这一句', async () => {
  const { p, cloudCalls } = await setup();
  await p.openXiaoyi();
  // 模拟上一轮发送失败后留在本机队列里、队列处于暂停
  const queue = p.ensureArticleConversation();
  queue.enqueue('上一轮没发出去的话', FICTIONAL, 'scope', {}, undefined);
  queue.paused = true;
  assert.equal(queue.items.length, 1);

  p.onXiaoyiAnswerInput({ detail: { value: '其实我有点心疼那时候的自己，也不想再跟谁比了' } });
  await p.askXiaoyiQuestion();
  const turns = cloudCalls.filter(call => call.name === 'chatInterview' && call.data?.action === 'articleTurn'
    && !String(call.data?.input?.answer || '').startsWith('请把我刚才说的这些话'));
  assert.equal(turns.length, 1, '新这一句马上发给在线 AI，不排在旧轮次后面');
  assert.equal(turns[0].data.input.answer, '其实我有点心疼那时候的自己，也不想再跟谁比了');
  assert.equal(queue.items.length, 0, '旧轮次已放掉，队列不再卡住');
  const messages: any[] = p.data.xiaoyiMessages;
  assert.ok(messages.some(item => item.kind === 'answer' && item.text === '上一轮没发出去的话'), '旧的原话仍留在对话里');
  assert.equal(messages[messages.length - 1].kind, 'question', 'AI 真的回了话');
});

test('在线 AI 没接上时，失败原因写进对话气泡，并仍按原话整理放回', async () => {
  const { p } = await setup();
  (globalThis as any).wx.cloud.callFunction = async () => { throw new Error('cloud down'); };
  await p.openXiaoyi();
  p.onXiaoyiAnswerInput({ detail: { value: '其实我有点心疼那时候的自己，也不想再跟谁比了' } });
  await p.askXiaoyiQuestion();
  await new Promise(resolve => setTimeout(resolve, 30));
  const last = p.data.xiaoyiMessages.at(-1);
  assert.equal(last.kind, 'question');
  assert.match(last.text, /原话已保留|没能确认|再发一次|已经按原话整理放回/, '失败原因直接写在对话里，不只在状态栏');
  assert.equal(p.data.xiaoyiStatus.includes('没能确认'), false);
  assert.equal(p.data.xiaoyiDraftText, organizeFeeling('其实我有点心疼那时候的自己，也不想再跟谁比了'), '云端没接上也先给出按原话整理的稿子');
  assert.equal(p.data.article.content.length, 2, '没确认前正文不动');
  await p.useXiaoyiDraft();
  assert.equal(p.data.article.content[0].text, FICTIONAL, '原文一字不改');
  assert.equal(p.data.article.content[1].text, organizeFeeling('其实我有点心疼那时候的自己，也不想再跟谁比了'));
});

test('回答的话文章里已经有了：不出稿、不插第二份，只在对话里说清楚', async () => {
  const { p } = await setup();
  await p.openXiaoyi();
  p.data.article = articleChapter({ id: 'chapter-a', title: '虚构的一章', memoryIds: [], content: [
    { text: FICTIONAL }, { text: '我觉得这是一股惯性，是这个环境培养我的。' } ] });
  p.chapters = [p.data.article];
  p.articleChatModuleId = p.data.article.layout.pages[0].modules[0].id;
  await p.prepareDailyDraft('我觉得这是一股惯性，是这个环境培养我的。');
  assert.equal(p.data.xiaoyiDraftText, '', '不出稿');
  assert.equal(p.data.article.content.length, 2, '不会多插一段');
  assert.match(p.data.xiaoyiMessages[p.data.xiaoyiMessages.length - 1].text, /已经有了，在第 2 段/);
});

test('写稿没接上时，仍给出按原话整理的稿子，确认前正文不动', async () => {
  const { p } = await setup();
  const original = (globalThis as any).wx.cloud.callFunction;
  (globalThis as any).wx.cloud.callFunction = async (opts: any) => {
    if (String(opts?.data?.input?.answer || '').startsWith('请把我刚才说的这些话')) throw new Error('timeout');
    return original(opts);
  };
  await p.openXiaoyi();
  await p.prepareDailyDraft('后来我慢慢觉得，我们只是走的路不一样');
  assert.equal(p.data.xiaoyiDraftText, organizeFeeling('后来我慢慢觉得，我们只是走的路不一样'));
  assert.equal(p.data.article.content.length, 2);
});

test('稿子里原文已有的句子被去掉，只留新写的；全是旧句则不采用', () => {
  const source = '羞耻感伴我成长。我觉得这是一股惯性，是这个环境培养我的。';
  assert.equal(withoutExistingSentences('我觉得这是一股惯性，是这个环境培养我的。那时候我很怕被人看出来。', source), '那时候我很怕被人看出来。');
  assert.equal(withoutExistingSentences('我觉得这是一股惯性，是这个环境培养我的。', source), undefined);
  assert.equal(withoutExistingSentences('', source), undefined);
  assert.equal(withoutExistingSentences('第一句。第二句', source), '第一句。第二句');
});

test('契约：放进文章后，文章里直接显示放进去的内容（滚到新段落并短暂高亮），没有新增按钮', () => {
  const book = readFileSync('miniprogram/pages/book/book.ts', 'utf8');
  const bookWxml = readFileSync('miniprogram/pages/book/book.wxml', 'utf8');
  const editor = readFileSync('miniprogram/components/article-editor/article-editor.ts', 'utf8');
  const editorWxml = readFileSync('miniprogram/components/article-editor/article-editor.wxml', 'utf8');
  assert.match(book, /showBlock\?\.\(shown\)/, '放进去后让文章指给用户看');
  assert.match(book, /onArticleBlockPosition/, '页面按新段落位置滚动');
  assert.match(bookWxml, /bindblockposition="onArticleBlockPosition"/);
  assert.match(editor, /showBlock\(blockId: string\)/);
  assert.match(editorWxml, /flash === module\.id/, '新段落短暂高亮');
  assert.equal((bookWxml.match(/bindtap="askXiaoyiQuestion"/g) || []).length, 1);
});

test('opening AI writing replaces stale opening bubbles saved by older builds with one grounded line', () => {
  const book = readFileSync('miniprogram/pages/book/book.ts', 'utf8');
  assert.ok(book.includes("message.id.startsWith('daily-opening-')"), 'older opening bubbles are recognised by id prefix');
  assert.ok(book.includes('merged.unshift(...fresh)'), 'the current grounded opening is placed first');
});
