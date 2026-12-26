import {startPerformanceMeasure} from "./performanceLog";
import { logServiceFailure } from './serviceFailure';
import type {ShiguangAppOptions} from '../app';
import type {InterviewDimension} from '../domain/interview';
import {CLOUD_AI_ENABLED} from '../config/runtime';
import {hasAiConsent, requestAiConsent, currentConsentVersion} from './aiConsent';
import {promptComputeBillingFailure} from './computeBillingPrompt';
import {withComputeRequest} from './computeRequest';
export interface DailyTopic {anchor:string; focus:'experience'|'choice'|'feeling'|'impact'|'expression'; gap:string}
export interface DailyQuestion {text:string; dimension:InterviewDimension; sourceId:string; anchor:string; generationMode:'cloud-ai'; sourceAuthor?:string; focus?:DailyTopic['focus']; gap?:string}
interface Entry {version:string; day:string; question?:DailyQuestion; history:string[]; topics?:DailyTopic[]}
const HISTORY_LIMIT = 128;
// The devtools compiler rewrites regex literals into runtime RegExp(...) calls.
// Unicode property escapes are not understood by every phone JS
// engine, so the old key threw "SyntaxError: Invalid regular expression" right
// when the cache compared a freshly generated question with its history. Keep
// only letters, digits and CJK ideographs with an ES5-safe character class.
export const questionKey = (value:string) => value.normalize('NFKC').toLowerCase().replace(/[^0-9a-z\u3400-\u9fff]+/g,'');
function validTopics(value:unknown):DailyTopic[] {
  return Array.isArray(value) ? value.filter((item):item is DailyTopic => Boolean(item && typeof item.anchor==='string' && item.anchor.length>=4 && item.anchor.length<=60 && ['experience','choice','feeling','impact','expression'].includes(item.focus) && typeof item.gap==='string' && item.gap.length>=4 && item.gap.length<=80)).slice(-HISTORY_LIMIT) : [];
}
export class DailyQuestionCache {
  private entries = new Map<string, Entry>();
  private pending = new Map<string, Promise<DailyQuestion>>();
  private latest = new Map<string, string>();
  constructor(private storage?:{read:(scope:string)=>Entry | undefined; write:(scope:string,entry:Entry)=>void}) {}
  private read(scope:string):Entry | undefined {
    return this.entries.get(scope) ?? this.storage?.read(scope);
  }
  private write(scope:string, entry:Entry) {
    this.entries.delete(scope);
    this.entries.set(scope,entry);
    this.storage?.write(scope,entry);
    if(this.entries.size>24) this.entries.delete(this.entries.keys().next().value as string);
  }
  askedQuestions(scope:string):string[] {
    return (this.read(scope)?.history ?? []).slice(-HISTORY_LIMIT);
  }
  rememberAsked(scope:string, reply:string) {
    const question = /(?:^|[。.!！?？\n])\s*([^。.!！?？\n]+[?？])\s*$/u.exec(reply)?.[1]?.trim();
    if (!question || question.length > 100 || /[「」『』“”"]/.test(question)) return;
    const entry = this.read(scope) ?? {version:'',day:'',history:[]};
    if (!entry.history.some(previous=>questionKey(previous)===questionKey(question))) {
      this.write(scope,{...entry, history:[...entry.history, question].slice(-HISTORY_LIMIT)});
    }
  }
  async get(scope:string, version:string, day:string, force:boolean, generate:(history:string[],topics:DailyTopic[])=>Promise<DailyQuestion>):Promise<DailyQuestion> {
    const entry=this.read(scope);
    const key=JSON.stringify([scope,version,day]);
    this.latest.set(scope,key);
    const pending=this.pending.get(key);
    if(pending) return pending;
    if(!force && entry?.version===version && entry.day===day && entry.question) return entry.question;
    const request=generate((entry?.history ?? []).slice(-HISTORY_LIMIT),validTopics(entry?.topics)).then(question=>{
      if (this.latest.get(scope)!==key) return question;
      const history=this.entries.get(scope)?.history || entry?.history || [];
      if(history.some(previous=>questionKey(previous)===questionKey(question.text))) throw new Error('DAILY_QUESTION_REPEATED');
      const topics=validTopics(this.entries.get(scope)?.topics || entry?.topics);
      this.write(scope,{version,day,question,history:[...history,question.text].slice(-HISTORY_LIMIT),topics:[...topics,...validTopics([{anchor:question.anchor,focus:question.focus,gap:question.gap}])].slice(-HISTORY_LIMIT)});
      return question;
    }).finally(()=>{this.pending.delete(key)});
    this.pending.set(key,request);
    return request;
  }
}
// Persistent cache is scoped by the server-owned family + story IDs. Loose
// memories stay session-only, since the page has no authenticated family key.
const CACHE_KEY='shiguang-daily-questions-v1';
export const dailyQuestionCache=new DailyQuestionCache({
  read(scope) {
    if(scope.startsWith('memory:')) return undefined;
    try {
      const rows=wx.getStorageSync(CACHE_KEY);
      const row=Array.isArray(rows) ? rows.find(row=>row.scope===scope)?.entry : undefined;
      return row && typeof row.version==='string' && typeof row.day==='string' && Array.isArray(row.history) && row.history.every((q:unknown)=>typeof q==='string') &&
        (row.question === undefined || (row.question?.generationMode==='cloud-ai' && typeof row.question.text==='string')) ? row : undefined;
    } catch { return undefined; }
  },
  write(scope,entry) {
    if(scope.startsWith('memory:')) return;
    try { const stored=wx.getStorageSync(CACHE_KEY); const rows=Array.isArray(stored)?stored:[];
      wx.setStorageSync(CACHE_KEY,[...rows.filter(row=>row.scope!==scope).slice(-23),{scope,entry}]);
    } catch { /* Storage pressure does not discard a successful model response. */ }
  },
});
export function dailyQuestionAvailable():boolean {
  if(!CLOUD_AI_ENABLED || typeof getApp!=='function') return false;
  const app=getApp<ShiguangAppOptions>();
  return Boolean(app.globalData.cloudReady && app.globalData.aiReady && wx.cloud);
}
/** A cloud timeout produces no answer; retrying it is still one user action. */
export function transientDailyFailure(error:unknown):boolean {
  const record=error as {message?:unknown;errMsg?:unknown;name?:unknown} | null;
  const detail=[record?.name,record?.message,record?.errMsg].join(' ');
  return /AbortError|The operation was aborted|ERR_TIMED_OUT|ETIMEDOUT|request:fail|ECONNRESET/i.test(detail);
}
function failureDetail(error:unknown):string {
  const record=error as {message?:unknown;errMsg?:unknown;name?:unknown;code?:unknown;error?:unknown} | null;
  return [record?.name,record?.code,record?.message,record?.errMsg,record?.error]
    .map(value=>typeof value==='string'?value:'').join(' ');
}
// wx.cloud.callFunction usually delivers a cloud error as its fixed Chinese
// message with the English code stripped. Match only those product constants,
// never anything that could contain the user's own words.
const CLOUD_MESSAGE_CODES:ReadonlyArray<[RegExp,string]> = [
  [/请先同意在线 AI 使用授权/,'AI_CONSENT_REQUIRED'],
  [/账号还没有关联到企业小程序|家庭数据还没有迁移完成/,'IDENTITY_UNLINKED'],
  [/账号权限已经变化，请重新登录/,'IDENTITY_REVOKED'],
  [/今天的 AI 使用次数已达到上限/,'AI_DAILY_LIMIT'],
  [/操作太频繁，请稍后再试/,'AI_RATE_LIMITED'],
  [/这段内容暂时不能交给 AI 处理/,'AI_CONTENT_REJECTED'],
  [/今日内容安全检查额度已用完/,'AI_CONTENT_CHECK_QUOTA_EXHAUSTED'],
  [/内容安全检查暂时不可用/,'AI_CONTENT_CHECK_UNAVAILABLE'],
  [/在线 AI 尚未完成发布验收/,'AI_RELEASE_NOT_READY'],
  [/当前小程序没有获得在线 AI 权限/,'APP_ID_MISMATCH'],
  [/算力不足，请先充值/,'INSUFFICIENT_COMPUTE'],
  [/算力暂不可用，请稍后重试/,'COMPUTE_UNAVAILABLE'],
  [/这次请求已经提交，请勿重复发起/,'COMPUTE_REPLAY'],
  [/该模型计费暂未配置/,'PRICE_NOT_CONFIGURED'],
  [/算力请求缺少幂等键/,'IDEMPOTENCY_KEY_REQUIRED'],
  [/请重新登录/,'AUTH_REQUIRED'],
];
const REASON_CODE = /\b(DAILY_[A-Z0-9_]+(?::[A-Z0-9_,]+)?|AI_[A-Z0-9_]+|IDENTITY_[A-Z0-9_]+|CONSENT_[A-Z0-9_]+|NO_DAILY_SOURCES|STORY_[A-Z0-9_]+|INVALID_STORY_ID|LOGIN_REQUIRED|EMPTY_MODEL_OUTPUT|INVALID_(?:JSON|MODEL)_OUTPUT|MODEL_REQUEST_FAILED_[0-9]+|MATERIAL_CONTEXT_TOO_LONG|COMPUTE_[A-Z0-9_]+|INSUFFICIENT_COMPUTE|PRICE_NOT_CONFIGURED|IDEMPOTENCY_KEY_REQUIRED|AUTH_REQUIRED|APP_ID_MISMATCH|INVALID_COMPUTE_[A-Z0-9_]+|INVALID_OPENID|AbortError|SyntaxError|ETIMEDOUT|ECONNRESET)\b/;
/** wx.cloud strips the code but leaves the gateway's SyntaxError stack in errMsg.
 *  Encode only the frame, JSON position and errCode - never the message itself. */
const KNOWN_SYNTAX:ReadonlyArray<[string,string]> = [
  ['Unexpected end of JSON input','UNEXPECTED_END_OF_JSON_INPUT'],
  ['Unexpected non-whitespace character','UNEXPECTED_NON_WHITESPACE'],
  ['Unexpected token','UNEXPECTED_TOKEN'],
  ['Invalid or unexpected token','INVALID_TOKEN'],
  ['Invalid regular expression','INVALID_REGEXP'],
  ['Unterminated string','UNTERMINATED_STRING'],
  ['Bad escaped character','BAD_ESCAPE'],
];
function syntaxDiagnostic(detail:string):string {
  const parts=['SYNTAX'];
  const frame=/([A-Za-z0-9_-]+)\.js:(\d+):\d+/.exec(detail);
  const position=/position\s+(\d+)/i.exec(detail);
  const errCode=/errCode:\s*(-?\d+)/.exec(detail);
  if(frame) parts.push(frame[1].replace(/[^A-Za-z0-9]/g,'').toUpperCase().slice(0,16)+'L'+frame[2].slice(0,6));
  if(position) parts.push('P'+position[1].slice(0,8));
  if(errCode) parts.push('E'+errCode[1]);
  // Strip every non-ASCII byte before looking at the message, then match only
  // fixed engine phrases. No model output or user text can reach the status bar.
  const ascii=detail.replace(/[^\x20-\x7e]/g,' ').toLowerCase();
  const known=KNOWN_SYNTAX.find(([phrase])=>ascii.includes(phrase.toLowerCase()));
  if(known) parts.push(known[1]);
  return parts.join('_').slice(0,64);
}
export function syntaxFailure(error:unknown):boolean {
  return /\bSyntaxError\b/.test(failureDetail(error));
}
/** Only a short, data-free reason code is surfaced for diagnosis on the phone. */
export function dailyFailureReason(error:unknown):string {
  const detail=failureDetail(error);
  const matched=REASON_CODE.exec(detail);
  if(matched && matched[1]!=='SyntaxError') return matched[1].slice(0,64);
  if(/\bSyntaxError\b/.test(detail)) return syntaxDiagnostic(detail);
  if(matched) return matched[1];
  for(const [pattern,code] of CLOUD_MESSAGE_CODES) if(pattern.test(detail)) return code;
  return transientDailyFailure(error) ? 'TIMEOUT' : 'UNKNOWN';
}
function consentFailure(error:unknown):boolean {
  return /AI_CONSENT_REQUIRED|DAILY_CONSENT_REQUIRED|IDENTITY_UNLINKED|CONSENT_VERSION_REQUIRED/.test(failureDetail(error));
}
/** The cloud guard reads the same receipt; a failed write must be visible, not a silent dead end. */
export async function recordDailyConsent():Promise<void> {
  const version=currentConsentVersion();
  if(!version) throw new Error('DAILY_CONSENT_REQUIRED');
  try { await wx.cloud.callFunction({name:'recordAiConsent',data:{version}}); }
  catch (error) { throw new Error('DAILY_CONSENT_RECORD_FAILED:'+dailyFailureReason(error)); }
}
export function dailyFailureText(error:unknown):string {
  const reason=dailyFailureReason(error);
  if(/CONSENT_REQUIRED|CONSENT_RECORD_FAILED|IDENTITY_UNLINKED|CONSENT_VERSION_REQUIRED/.test(reason)) return `需要先允许在线 AI，才能生成新问题（${reason}）`;
  if(/TIMEOUT|AbortError|ETIMEDOUT|ECONNRESET/.test(reason)) return "网络有点慢，点换一个问题重试";
  // These are data/protocol failures, not flaky calls: retrying the same tap
  // cannot help, so say so and let the local question bank take over.
  if(/NO_DAILY_SOURCES|STORY_|INVALID_STORY_ID|INVALID_OPENID|LOGIN_REQUIRED|MATERIAL_CONTEXT_TOO_LONG/.test(reason)) return `这本故事暂时还不能用 AI 提问，已为你换一个问题（${reason}）`;
  if(/AI_DAILY_LIMIT|AI_RATE_LIMITED|INSUFFICIENT_COMPUTE|COMPUTE_|PRICE_NOT_CONFIGURED|AI_CONTENT_CHECK/.test(reason)) return `在线 AI 暂时不可用（${reason}），已为你换一个问题`;
  // A parser failure is deterministic: telling the user to tap again just
  // repeats the dead end. Return the located code and fall back to the local bank.
  if(/^SYNTAX|^SyntaxError$|DAILY_INTERNAL_SYNTAX/.test(reason)) return `在线 AI 这次没答上来（${reason}），已为你换一个问题`;
  return `这次没能生成新问题，点换一个问题重试（${reason}）`;
}
export async function generateDailyQuestion(input:{storyId?:string;memoryId?:string}, previousQuestions:string[], manual:boolean, previousTopics:DailyTopic[]=[]):Promise<DailyQuestion> {
  if(!dailyQuestionAvailable()) throw new Error('DAILY_UNAVAILABLE');
  if(!hasAiConsent()) {
    if(!manual || !await requestAiConsent()) throw new Error('DAILY_CONSENT_REQUIRED');
    // The cloud guard reads the same receipt before it will run the model.
    await recordDailyConsent();
  }
  const finish=startPerformanceMeasure('ai.daily-question');
  let outcome:'ok'|'error'='error';
  // The same compute request id is reused across attempts, so the billing
  // ledger can dedupe an aborted call rather than charging twice for one tap.
  const attempts=manual ? 2 : 1;
  try {
  for(let attempt=0;attempt<attempts;attempt++) {
    try {
      const response=await withComputeRequest(`dailyQuestion:${JSON.stringify({input,previousQuestions,previousTopics})}`, (computeRequestId)=>wx.cloud.callFunction({name:'chatInterview',data:{action:'dailyQuestion',...input,previousQuestions,previousTopics:validTopics(previousTopics),computeRequestId}}));
      const result=response.result as Partial<DailyQuestion> | undefined;
      if(result?.generationMode!=='cloud-ai' || typeof result.text!=='string' || !result.text.trim() || result.text.length>80 || typeof result.anchor!=='string' || typeof result.sourceId!=='string' || !['person','time','place','event','feeling'].includes(result.dimension || '')) throw new Error('DAILY_INVALID_RESULT');
      outcome='ok';
      return result as DailyQuestion;
    } catch (error) {
      if(attempt+1<attempts) {
        if(transientDailyFailure(error) || syntaxFailure(error)) { await new Promise(resolve=>setTimeout(resolve,400)); continue; }
        // A preview cold start clears local consent. If the cloud guard rejects
        // the call, rewrite the receipt once, still inside the same user tap.
        // The guard runs before moderation and billing, so this costs no model call.
        if(consentFailure(error)) {
          await recordDailyConsent();
          // The guard requires a gap between two AI requests for one account, and
          // recording the receipt consumes a slot too. Resending immediately used
          // to hit AI_RATE_LIMITED every time, leaving the home screen saying
          // "在线 AI 暂时不可用". Wait out the guard inside the same user tap.
          await new Promise(resolve=>setTimeout(resolve,1500));
          continue;
        }
      }
      promptComputeBillingFailure(error);
      logServiceFailure('chatInterview', 'ai', error);
      throw error;
    }
  }
  throw new Error('DAILY_UNAVAILABLE');
  } finally { finish(outcome); }
}
