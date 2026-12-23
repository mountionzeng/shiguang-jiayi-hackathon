import { pickInterviewQuestion, sharedQuestionSeed } from '../domain/interview';

export interface DailyCompanionOpening {
  /** 先接住情绪的一句，不引用、不复述用户原文。 */
  empathy: string;
  /** 与首页「每日一问」同一天同一道题。 */
  question: string;
  questionId: string;
  /** 面板开场显示的两行文字：先接住，再出题。 */
  welcome: string;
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
  const picked = pickInterviewQuestion(sharedQuestionSeed(now), 'personal');
  const empathy = empathyFor(sourceText);
  return {
    empathy,
    question: picked.text,
    questionId: picked.id,
    welcome: `${empathy}\n每日一问 · ${picked.text}`,
  };
}

/** 回答之后的接住句：确认已放回原文所在页，不重复用户刚说的话。 */
export const dailyCompanionAck = '接住了，已经把你刚说的放回选中的那一页。想到别的就继续写。';
/** 还没说出新感受时的接住句：不回填、不报错、不再把问题重复一遍。 */
export const dailyCompanionWaiting = '好，不急。想到什么再写一句，小忆在这儿听着。';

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
