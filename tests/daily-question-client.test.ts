import test from 'node:test';
import assert from 'node:assert/strict';
import {DailyQuestionCache,transientDailyFailure} from '../miniprogram/services/dailyQuestion';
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
