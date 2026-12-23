import { sharedQuestionSeed } from '../domain/interview';

export interface DailyCompanionOpening {
  /** 先接住情绪的一句，不引用、不复述用户原文。 */
  empathy: string;
  /** 顺着当前选中文字出的「每日一问」，不拿首页当天那道通用题凑数。 */
  question: string;
  questionId: string;
}

export interface DailyContextQuestion {
  id: string;
  text: string;
  /** 这段文字被认出的主题，只来自字面出现的词。 */
  topic: string;
}

interface DailyTopic {
  id: string;
  /** 只认字面出现的词，不猜动机、不补经历。 */
  match: RegExp;
  /** 情绪主题优先于时间地点，避免被高频的「她」「家」带偏。 */
  weight?: number;
  questions: string[];
}

/**
 * 「每日一问」按这段文字在说什么分主题，题面顺着同一件事往下问，
 * 让人能接出新的感受，而不是被带去问一段无关的经历。
 * 全是本地规则，不联网、不花在线额度，所以绝不会连不上。
 */
const DAILY_TOPICS: DailyTopic[] = [
  { id: 'envy', weight: 3, match: /羡慕|嫉妒|比不上|不如|模仿|比较|跟谁比|跟别人比|差距/g,
    questions: [
      '这份羡慕里，有没有一句话是你想说给自己听的？',
      '如果不用再比，你会想写下自己身上的哪一点？',
      '这份羡慕里，最早让你在意的是哪一点？',
    ] },
  { id: 'missing', weight: 2, match: /想念|怀念|舍不得|再也|离开|不在了|走丢|走散/g,
    questions: [
      '最想留住的是哪一个画面？',
      '如果还能说一句，你会说什么？',
      '现在想起那个人，心里最先浮起来的是什么？',
    ] },
  { id: 'hurt', weight: 2, match: /难过|委屈|遗憾|后悔|累|辛苦|孤单|心疼|难受/g,
    questions: [
      '那时候你最想有人替你说一句什么？',
      '现在的你，会怎么安慰当时的自己？',
      '这份心疼，后来慢慢变成了什么？',
    ] },
  { id: 'fear', weight: 2, match: /怕|害怕|担心|不安|紧张|焦虑|拧巴/g,
    questions: [
      '那时候你最希望谁在旁边？',
      '后来是什么让你稍微松了一点？',
      '这份担心，现在再看是什么感觉？',
    ] },
  { id: 'warm', weight: 2, match: /开心|高兴|温暖|感动|踏实|暖意|安心|喜欢/g,
    questions: [
      '那份暖意里，有没有一个很小的细节？',
      '现在再想起来，心里是哪一处还热着？',
      '这份喜欢，你想怎么接着写下去？',
    ] },
  { id: 'upbringing', match: /成长|教育|环境|条件|起点|出身|拥有|资源|机会|被好好/g,
    questions: [
      '写到成长的那些条件，你心里最先想到的是哪件小事？',
      '如果给小时候的自己补一点什么，你最想补哪一样？',
      '这些条件里，最让你在意的是哪一样？',
    ] },
  { id: 'bond', match: /欣赏|温柔|强悍|爆发力|像她|像他|朋友|同事|母亲|父亲|外婆|奶奶|陪我|告诉(?:我|过我)/g,
    questions: [
      '那个人身上，你想用自己的话留下哪一点？',
      '现在回头看，你最想对那个人说一句什么？',
      '和那个人有关的小事，现在想起来是什么感觉？',
    ] },
  { id: 'time', match: /小时候|以前|从前|那时候|后来|第一次|那年|长大|当年|曾经/g,
    questions: [
      '那一天之后，你心里留下了什么？',
      '现在回头看，你想给那时候补一句什么？',
      '那时候的自己，现在会怎么看这件事？',
    ] },
  { id: 'place', match: /家|路|学校|屋|村|城|门口|房间|院子|巷|车站/g,
    questions: [
      '那个地方，最先浮起来的是哪个细节？',
      '现在想起那里，心里是什么感觉？',
      '那条路上，你最记得的是什么？',
    ] },
];

/** 认不出主题时的兜底题：贴着「刚写下的这段」，任何时候都不会答非所问。 */
const CONTEXT_FALLBACK: DailyTopic = {
  id: 'here', match: /$^/g,
  questions: [
    '写到这里，心里还有什么想补一句的？',
    '这段里，哪一句你自己最想再往下说一点？',
    '顺着这段再想一步，现在最想写下的是什么？',
  ],
};

function stableIndex(seed: string, length: number): number {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) % 100000007;
  }
  return hash % length;
}

/** 从选中文字里认主题、顺着它出一道题；同一天同一段文字稳定，不同文字换题。 */
export function questionFor(sourceText: string, now = new Date()): DailyContextQuestion {
  const text = String(sourceText || '');
  let topic = CONTEXT_FALLBACK;
  let best = 0;
  for (const candidate of DAILY_TOPICS) {
    const hits = (text.match(new RegExp(candidate.match.source, 'g')) || []).length;
    const score = hits * (candidate.weight ?? 1);
    if (score > best) { topic = candidate; best = score; }
  }
  const index = stableIndex(`${sharedQuestionSeed(now)}#${topic.id}#${[...text].length}#${best}`, topic.questions.length);
  return { id: `daily-${topic.id}-${index}`, text: topic.questions[index], topic: topic.id };
}

/** 接住情绪：只认字面出现的情绪词，不猜动机、不补经历，也不复述原句。 */
export function empathyFor(sourceText: string): string {
  const text = String(sourceText || '');
  if (/羡慕|嫉妒|比不上|不如/.test(text)) return '能坦诚写下羡慕，其实不容易。小忆在这儿听着。';
  if (/想念|怀念|舍不得|想她|想他|想起/.test(text)) return '把想念写下来，就已经很不容易了。小忆在这儿听着。';
  if (/怕|害怕|担心|不安|紧张|焦虑/.test(text)) return '这份担心先放在这里，小忆陪你慢慢说。';
  if (/开心|高兴|喜欢|温暖|感动|踏实/.test(text)) return '这份暖意值得留下来，小忆在这儿听着。';
  if (/难过|委屈|遗憾|后悔|累|辛苦|孤单/.test(text)) return '能写下来就不容易，小忆听着，慢慢说。';
  return '能写下来就不容易，小忆在这儿听着，慢慢说。';
}

/** 打开「AI 帮我写」：本地开场，不联网、不花在线额度、绝不失败。 */
export function dailyCompanionOpening(sourceText: string, now = new Date()): DailyCompanionOpening {
  const picked = questionFor(sourceText, now);
  const empathy = empathyFor(sourceText);
  return { empathy, question: picked.text, questionId: picked.id };
}

/** 开场两句作为对话消息进聊天流，不再写成面板上一行固定的欢迎语。 */
export function dailyOpeningMessages(opening: DailyCompanionOpening): Array<{id:string; text:string; label:string}> {
  return [
    { id: 'daily-opening-empathy', text: opening.empathy, label: '小忆' },
    { id: 'daily-opening-question', text: opening.question, label: '每日一问' },
  ];
}

/** 明确要写、要改、要整理或要落盘的说法，继续走原有的在线写作链路。 */
const WRITING_INTENT = /改成|改为|换掉|收短|缩短|写长|写顺|润色|帮我写|代我写|写出来|起草|续写|接着写|整理成文|理一下|帮我理|放进(?:文章|书|正文|这页|章节)|生成|删掉|去掉|加一句|补一句|改得|再改|重写|改一下|写成|定稿|存为记忆|转图片|添加图片|配图/;
/** 敷衍/没内容的一句：接住就好，不要往正文里塞东西。 */
const DISMISSIVE = /^(?:没什么|没啥|没有|不知道|想不出来|算了|随便|嗯|哦|好吧|好的|都行|没想好|说不清)[。.!！?？~～\s呀耶啊吧]*$/;

export type DailyAnswerKind = 'feeling' | 'writing' | 'waiting';
/** 判别这一句是不是「每日一问之后产生的新感受」，不改动任何原有写作/改稿入口。 */
export function dailyAnswerKind(input: string): DailyAnswerKind {
  const text = String(input || '').replace(/\s+/g, ' ').trim();
  if (!text) return 'waiting';
  if (WRITING_INTENT.test(text) || [...text].length > 200) return 'writing';
  if (DISMISSIVE.test(text) || [...text].length < 6) return 'waiting';
  return 'feeling';
}

/**
 * 把用户口语原话整理成可回填的一段文字。
 * 只做去空白、去开头语气词、补句号，不增删内容、不改写措辞、不补造情节。
 */
export function organizeFeeling(input: string): string {
  const text = String(input || '').replace(/\s+/g, ' ')
    .replace(/([\u3400-\u9fff，。！？、]) +(?=[\u3400-\u9fff])/g, '$1').trim();
  if (!text) return '';
  const cleaned = text.replace(/^(?:嗯|呃|那个|就是|然后|反正)[，,、\s]*/, '').trim() || text;
  return /[。.!！?？…]$/.test(cleaned) ? cleaned : `${cleaned}。`;
}
