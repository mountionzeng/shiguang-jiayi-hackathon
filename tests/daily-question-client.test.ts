import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DailyQuestionCache,questionKey,transientDailyFailure,dailyFailureReason,dailyFailureText,recordDailyConsent} from '../miniprogram/services/dailyQuestion';
const question = (text:string) => ({text,dimension:'feeling' as const,sourceId:'m1',anchor:'蓝色旧书',generationMode:'cloud-ai' as const});
test('daily cache deduplicates requests, refreshes on day or article changes, and sends history',async()=>{
 const cache=new DailyQuestionCache(); let calls=0; let history:string[]=[];
 const generate=async(previous:string[])=>{history=previous;return question(`蓝色旧书带给你什么感受${++calls}？`)};
 const [a,b]=await Promise.all([cache.get('owner:story','v1','2026-10-03',false,generate),cache.get('owner:story','v1','2026-10-03',false,generate)]);
 assert.equal(a.text,b.text);assert.equal(calls,1);
 await cache.get('owner:story','v1','2026-10-03',false,generate);assert.equal(calls,1);
 await cache.get('owner:story','v1','2026-10-04',false,generate);assert.equal(calls,2);assert.deepEqual(history,[a.text]);
 await cache.get('owner:story','v2','2026-10-04',false,generate);assert.equal(calls,3);
 await cache.get('other:story','v2','2026-10-04',false,generate);assert.deepEqual(history,[]);
});
test('manual refresh replaces cache only on success and preserves previous questions after failure',async()=>{
 const cache=new DailyQuestionCache();const first=question('蓝色旧书有什么意义？');
 await cache.get('scope','v1','day',false,async()=>first);
 await assert.rejects(cache.get('scope','v1','day',true,async()=>{throw Error('offline')}));
 assert.equal((await cache.get('scope','v1','day',false,async()=>{throw Error('unexpected')})).text,first.text);
 let previous:string[]=[];await cache.get('scope','v1','day',true,async p=>{previous=p;return question('那次赠书时什么细节最难忘？')});assert.deepEqual(previous,[first.text]);
});
test('late old article generation cannot replace a newer cached question',async()=>{
 const cache=new DailyQuestionCache();let resolveOld!:(value:ReturnType<typeof question>)=>void;
 const old=cache.get('scope','old','day',false,()=>new Promise(resolve=>{resolveOld=resolve}));
 const latest=await cache.get('scope','new','day',false,async()=>question('新文章中的选择有什么意义？'));
 resolveOld(question('旧书带来了什么？'));await old;
 assert.equal((await cache.get('scope','new','day',false,async()=>{throw Error('must use new cache')})).text,latest.text);
});

test('daily topics survive reopening the cache and stay scoped to their story', async () => {
 const stored = new Map<string,any>();
 const storage={read:(scope:string)=>stored.get(scope),write:(scope:string,entry:any)=>{stored.set(scope,entry);}};
 const first={...question('蓝色旧书有什么没讲过的故事？'),focus:'experience' as const,gap:'旧书还未展开的一段经历'};
 await new DailyQuestionCache(storage).get('owner:story','v1','day',false,async()=>first);
 const reopened=new DailyQuestionCache(storage);
 await reopened.get('owner:story','v2','next-day',false,async (history,topics)=>{
  assert.deepEqual(history,[first.text]);
  assert.deepEqual(topics,[{anchor:first.anchor,focus:first.focus,gap:first.gap}]);
  return question('那次赠书之后发生过什么？');
 });
 await reopened.get('other:story','v1','day',false,async (history,topics)=>{
  assert.deepEqual(history,[]); assert.deepEqual(topics,[]); return first;
 });
});

test('an interview question is available to daily generation before there is a cached daily card', async () => {
 const stored = new Map<string,any>();
 const storage={read:(scope:string)=>stored.get(scope),write:(scope:string,entry:any)=>{stored.set(scope,entry);}};
 const cache=new DailyQuestionCache(storage);
 cache.rememberAsked('owner:story','你刚说到那条消息。它后来怎样影响了你？');
 const reopened=new DailyQuestionCache(storage);
 const daily=await reopened.get('owner:story','v1','day',false,async history=>{
  assert.deepEqual(history,['它后来怎样影响了你？']);
  return question('你愿意从哪一幕开始写？');
 });
 assert.deepEqual(reopened.askedQuestions('owner:story'),['它后来怎样影响了你？',daily.text]);
 assert.deepEqual(reopened.askedQuestions('other:story'),[]);
});

test('a daily request in flight also respects a question just asked in chat', async () => {
 const cache = new DailyQuestionCache();
 let finish!:(result:ReturnType<typeof question>)=>void;
 const pending=cache.get('owner:story','v1','day',false,()=>new Promise(resolve=>{finish=resolve;}));
 cache.rememberAsked('owner:story','那次等待后来影响了什么？');
 finish(question('那次等待后来影响了什么?'));
 await assert.rejects(pending,/DAILY_QUESTION_REPEATED/);
 assert.deepEqual(cache.askedQuestions('owner:story'),['那次等待后来影响了什么？']);
});

test('only a timed-out daily call is worth retrying; validation failures are not',()=>{
 assert.equal(transientDailyFailure({errMsg:'cloud.callFunction:fail Error: errCode: -504002 functions execute fail | errMsg: AbortError: The operation was aborted'}),true);
 assert.equal(transientDailyFailure({errMsg:'cloud.callFunction:fail Error: errCode: -504002 functions execute fail | errMsg: Error: DAILY_QUESTION_REPEATED'}),false);
 assert.equal(transientDailyFailure(new Error('DAILY_INVALID_RESULT')),false);
});


test('the phone sees a short, data-free reason code instead of a generic dead end',()=>{
 assert.equal(dailyFailureReason(new Error('AI_CONSENT_REQUIRED 请先同意在线 AI 使用授权')),'AI_CONSENT_REQUIRED');
 assert.equal(dailyFailureReason({errMsg:'cloud.callFunction:fail | errMsg: AbortError: The operation was aborted'}),'AbortError');
 assert.equal(dailyFailureReason({errMsg:'一段包含用户原文的长文本，不应出现在页面上'}),'UNKNOWN');
 assert.match(dailyFailureText(new Error('IDENTITY_UNLINKED')),/需要先允许在线 AI/);
 assert.match(dailyFailureText(new Error('IDENTITY_UNLINKED')),/IDENTITY_UNLINKED/);
 assert.match(dailyFailureText(new Error('DAILY_NO_VALID_CANDIDATE:DAILY_QUESTION_REPEATED')),/点换一个问题重试/);
 assert.equal(dailyFailureText(new Error('AbortError')),'网络有点慢，点换一个问题重试');
});

test('the consent receipt uses the locally stored version and surfaces a failed write',async()=>{
 const prior=(globalThis as any).wx;
 const calls:any[]=[];
 let fail=false;
 (globalThis as any).wx={
  getStorageSync:(key:string)=>key==='aiConsentDecision'?{granted:true,version:1}:undefined,
  cloud:{callFunction:async(value:any)=>{
   calls.push(value);
   if(fail) throw Object.assign(new Error('cloud.callFunction:fail'),{errMsg:'Error: IDENTITY_UNLINKED 账号还没有关联到企业小程序'});
   return {result:{version:1}};
  }},
 };
 try{
  await recordDailyConsent();
  assert.deepEqual(calls,[{name:'recordAiConsent',data:{version:1}}]);
  fail=true;
  await assert.rejects(recordDailyConsent(),/DAILY_CONSENT_RECORD_FAILED:IDENTITY_UNLINKED/);
  assert.equal(calls.length,2);
 }finally{(globalThis as any).wx=prior;}
});

test('cloud failures outside the old whitelist become readable, data-free reason codes',()=>{
 assert.equal(dailyFailureReason({errMsg:'cloud.callFunction:fail | errMsg: Error: NO_DAILY_SOURCES'}),'NO_DAILY_SOURCES');
 assert.equal(dailyFailureReason({errMsg:'cloud.callFunction:fail | errMsg: Error: STORY_PROTOCOL_REQUIRED'}),'STORY_PROTOCOL_REQUIRED');
 assert.equal(dailyFailureReason({errMsg:'cloud.callFunction:fail | errMsg: Error: EMPTY_MODEL_OUTPUT'}),'EMPTY_MODEL_OUTPUT');
 assert.equal(dailyFailureReason({errMsg:'cloud.callFunction:fail | errMsg: Error: MODEL_REQUEST_FAILED_504'}),'MODEL_REQUEST_FAILED_504');
 assert.equal(dailyFailureReason(new Error('cloud.callFunction:fail 账号还没有关联到企业小程序')),'IDENTITY_UNLINKED');
 assert.equal(dailyFailureReason(new Error('cloud.callFunction:fail 算力不足，请先充值')),'INSUFFICIENT_COMPUTE');
 assert.equal(dailyFailureReason(new Error('cloud.callFunction:fail 这段内容暂时不能交给 AI 处理')),'AI_CONTENT_REJECTED');
 assert.equal(dailyFailureReason(new Error('云端返回了一段用户自己写的内容')),'UNKNOWN');
 assert.equal(dailyFailureReason({errMsg:'一段包含用户原文的长文本，不应出现在页面上'}),'UNKNOWN');
 assert.match(dailyFailureText(new Error('NO_DAILY_SOURCES')),/NO_DAILY_SOURCES/);
 assert.match(dailyFailureText(new Error('NO_DAILY_SOURCES')),/已为你换一个问题/);
 assert.doesNotMatch(dailyFailureText(new Error('NO_DAILY_SOURCES')),/点换一个问题重试/);
 assert.match(dailyFailureText(new Error('INSUFFICIENT_COMPUTE')),/INSUFFICIENT_COMPUTE/);
 assert.equal(dailyFailureReason(new Error('DAILY_INTERNAL_SYNTAX_DAILYQUEL155')),'DAILY_INTERNAL_SYNTAX_DAILYQUEL155');
});

test('a phone-side SyntaxError is located from the gateway stack without leaking user text',()=>{
 const gateway='cloud.callFunction:fail Error: errCode: -504002 functions execute fail | errMsg: SyntaxError: Unexpected token 我 in JSON at position 12\n    at parseDailyCandidates (/var/user/dailyQuestion.js:163:20)\n    at generateDailyQuestion (/var/user/index.js:448:19)';
 const reason=dailyFailureReason({errMsg:gateway});
 assert.equal(reason,'SYNTAX_DAILYQUESTIONL163_P12_E-504002_UNEXPECTED_TOKEN');
 assert.doesNotMatch(reason,/岱|一切进展|Unexpected/);
 assert.match(dailyFailureText({errMsg:gateway}),/已为你换一个问题/);
 assert.doesNotMatch(dailyFailureText({errMsg:gateway}),/点换一个问题重试/);
 // A phone-side SDK failure has no cloud frame but still gets a bounded code.
 assert.equal(dailyFailureReason(new Error('SyntaxError: Unexpected token o in JSON at position 1')),'SYNTAX_P1_UNEXPECTED_TOKEN');
 assert.equal(dailyFailureReason(new Error('SyntaxError: Unexpected end of JSON input')),'SYNTAX_UNEXPECTED_END_OF_JSON_INPUT');
 // A bare SyntaxError with no message stays bounded and leaks no user text.
 assert.equal(dailyFailureReason({name:'SyntaxError'}),'SYNTAX');
});

test('the client history key uses no regex feature a phone engine cannot compile',()=>{
 const source=readFileSync('miniprogram/services/dailyQuestion.ts','utf8');
 // The devtools compiler turns literals into runtime RegExp(...) calls, so an
 // unsupported escape throws "SyntaxError: Invalid regular expression" only on
 // the phone, right when the daily question cache compares its history.
 for(const forbidden of ['\\p{','\\P{','(?<=','(?<!','new RegExp(']) {
  assert.ok(!source.includes(forbidden),'client must not use '+forbidden);
 }
 assert.equal(questionKey(' 你，好吗？'),questionKey('你好吗'));
 assert.equal(questionKey('ＡＢＣ１２３'),questionKey('abc123'));
 assert.notEqual(questionKey('你最近怎么样？'),questionKey('那年发生了什么？'));
});
