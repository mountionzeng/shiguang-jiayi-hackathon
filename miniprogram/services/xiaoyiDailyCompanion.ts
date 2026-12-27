import { sharedQuestionSeed } from '../domain/interview';

export interface DailyCompanionOpening {
  /** 一句话：贴着这段文字接住情绪并往下问，不复述整段、不另挂栏目名。 */
  question: string;
  questionId: string;
  /** 题面里引用的那小段原话，只来自选中文字字面。 */
  anchor: string;
  topic: string;
}

export interface DailyContextQuestion {
  id: string;
  text: string;
  /** 这段文字被认出的主题，只来自字面出现的词。 */
  topic: string;
  /** 题面里引用的那小段原话；没认出具体意象时为空。 */
  anchor: string;
}

interface DailyTopic {
  id: string;
  /** 只认字面出现的词，不猜动机、不补经历。 */
  match: RegExp;
  /** 情绪主题优先于时间地点，避免被高频的「她」「家」带偏。 */
  weight?: number;
  /** 追问的半句：前面拼上选中文字里的一小段原话，一句话问完。 */
  questions: string[];
}

/** 只用来挑「这一小段原话」的情绪词，不猜动机、不补经历。 */
const EMOTION_WORDS = /羡慕|嫉妒|比不上|不如|想念|怀念|舍不得|难过|委屈|遗憾|后悔|累|辛苦|孤单|心疼|难受|害怕|担心|不安|紧张|焦虑|开心|高兴|温暖|感动|踏实|暖意|安心|喜欢|欣赏/;
/** 分句开头那些没有信息量的词，剥掉后仍必须是原文里连着的一段字。 */
const LEADING_FILLER = /^(?:其实|后来|现在|从前|以前|那时候|那年|当时|只是|不过|因为|所以|然后|就是|反正|而且|但是|但|又|也|还|总|都|一直|我|他|她|它|这|那)/;

/**
 * 顺着当前选中文字出一道题：题面先把这段文字里的一小段原话放在前面，
 * 再顺着同一件事往下问一句。全是本地规则，不联网、不花在线额度。
 * 不拿首页当天那道通用题凑数，也不另起「共情一句 + 题目一句」两个气泡。
 */
const DAILY_TOPICS: DailyTopic[] = [
  { id: 'envy', weight: 3, match: /羡慕|嫉妒|比不上|不如|模仿|比较|跟谁比|跟别人比|差距/g,
    questions: [
      '最早让你在意的是哪一点？',
      '有没有一句话想说给自己听？',
      '如果不用再比，你最想写下自己身上的哪一点？',
    ] },
  { id: 'missing', weight: 2, match: /想念|怀念|舍不得|再也|离开|不在了|走丢|走散/g,
    questions: [
      '最想留住的是哪一个画面？',
      '如果还能说一句，你会说什么？',
      '现在想起来，心里最先浮起来的是什么？',
    ] },
  { id: 'hurt', weight: 2, match: /难过|委屈|遗憾|后悔|累|辛苦|孤单|心疼|难受/g,
    questions: [
      '那时候最想有人替你说一句什么？',
      '现在的你，会怎么安慰当时的自己？',
      '这份心疼后来慢慢变成了什么？',
    ] },
  { id: 'fear', weight: 2, match: /怕|害怕|担心|不安|紧张|焦虑|拧巴/g,
    questions: [
      '那时候最希望谁在旁边？',
      '后来是什么让你稍微松了一点？',
      '现在再看是什么感觉？',
    ] },
  { id: 'warm', weight: 2, match: /开心|高兴|温暖|感动|踏实|暖意|安心|喜欢/g,
    questions: [
      '哪一个细节最想留下来？',
      '现在再想起来，心里是哪一处还热着？',
      '你想怎么接着写下去？',
    ] },
  { id: 'upbringing', match: /成长|教育|环境|条件|起点|出身|拥有|资源|机会|被好好/g,
    questions: [
      '最先想到的是哪件小事？',
      '如果给小时候的自己补一点什么，最想补哪一样？',
      '最让你在意的是哪一样？',
    ] },
  { id: 'bond', match: /欣赏|温柔|强悍|爆发力|像她|像他|朋友|同事|母亲|父亲|外婆|奶奶|陪我|告诉(?:我|过我)/g,
    questions: [
      '你想用自己的话留下哪一点？',
      '现在回头看，最想说一句什么？',
      '现在想起来是什么感觉？',
    ] },
  { id: 'time', match: /小时候|以前|从前|那时候|后来|第一次|那年|长大|当年|曾经/g,
    questions: [
      '那一天之后，心里留下了什么？',
      '你想给那时候补一句什么？',
      '那时候的自己现在会怎么看？',
    ] },
  { id: 'place', match: /家|路|学校|屋|村|城|门口|房间|院子|巷|车站/g,
    questions: [
      '最先浮起来的是哪个细节？',
      '现在想起那里，心里是什么感觉？',
      '最记得的是什么？',
    ] },
];

/** 认不出主题时的兜底追问：仍然贴着「刚写下的这段」，不会跳去问别的经历。 */
const CONTEXT_FALLBACK: DailyTopic = {
  id: 'here', match: /$^/g,
  questions: [
    '心里还有什么想补一句的？',
    '哪一句最想再往下说一点？',
    '现在最想写下的是什么？',
  ],
};

function stableIndex(seed: string, length: number): number {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) % 100000007;
  }
  return hash % length;
}

/**
 * 从选中文字里取一小段原话作为题面的引子：只认字面，不改写、不编造。
 * 优先带情绪词的那一小句，这样一句话就把情绪接住了，不用再单独说一句套话。
 */
export function anchorFor(sourceText: string): string {
  const text = String(sourceText || '').replace(/^【[^】]{0,10}】/, '').replace(/\s+/g, '，');
  const clauses = text.split(/[，。！？、；：,.!?;:\n]/).map(item => item.trim()).filter(Boolean);
  let best = '';
  let bestScore = 0;
  for (const clause of clauses) {
    const cleaned = clause.replace(LEADING_FILLER, '').trim();
    const candidate = [...(cleaned.length >= 4 ? cleaned : clause)].slice(0, 14).join('');
    // 中文才当引子：英文、数字编号这类内容不硬切一小截塞进题面。
    if (candidate.length < 4 || !/[\u3400-\u9fff]/.test(candidate)) continue;
    const score = (EMOTION_WORDS.test(candidate) ? 3 : 0)
      + (candidate.length >= 6 && candidate.length <= 14 ? 2 : 0)
      + (/[0-9一二三四五六七八九十]/.test(candidate) ? 1 : 0)
      + 1;
    if (score > bestScore) { best = candidate; bestScore = score; }
  }
  return best;
}

/** 从选中文字里认主题、顺着它出一道贴文题；同一天同一段文字稳定，不同文字换题。 */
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
  const anchor = anchorFor(text);
  // 一句话问完：引子就是这段文字里的原话，后面只接半句追问。
  const question = anchor ? `${anchor}，${topic.questions[index]}` : `写到这里，${topic.questions[index]}`;
  return { id: `daily-${topic.id}-${index}`, text: question, topic: topic.id, anchor };
}

/** 打开「AI 帮我写」：本地出题，不联网、不花在线额度、绝不失败。 */
export function dailyCompanionOpening(sourceText: string, now = new Date()): DailyCompanionOpening {
  const picked = questionFor(sourceText, now);
  return { question: picked.text, questionId: picked.id, anchor: picked.anchor, topic: picked.topic };
}

/** 开场就是一条对话气泡、一句话：贴着文字问，不挂「每日一问」标题，也不写一行固定的欢迎语。 */
export function dailyOpeningMessages(opening: DailyCompanionOpening): Array<{id:string; text:string; label:string}> {
  return [{ id: 'daily-opening-question', text: opening.question, label: '小忆' }];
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
