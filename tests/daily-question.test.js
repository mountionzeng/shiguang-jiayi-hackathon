const test = require('node:test');
const assert = require('node:assert/strict');
const {loadDailySources, dailyMessages, validateDailyQuestion, leaveRepeatedQuestionUnasked} = require('../cloudfunctions/chatInterview/dailyQuestion');
function database(records) { return {command:{in:ids=>ids},collection: name => ({doc: id => ({get: async () => ({data: records[name + '/' + id]})}),where:query=>({limit:()=>({get:async()=>({data:query._id.map(id=>records[name+'/'+id] && ({_id:id,...records[name+'/'+id]})).filter(Boolean)})})})})}; }
const identity = {familyId:'family_owner'};
test('daily question accepts owned editor block IDs but rejects restricted or malformed sources', async () => {
 const read = item => loadDailySources(database({
  'stories/family_owner_story-one':{familyId:'family_owner',currentRevisionId:'r1'},
  'biography_drafts/family_owner_r1':{familyId:'family_owner',revision:{storyId:'story-one',draft:{chapters:[{content:[item]}]}}}
 }),identity,{storyId:'story-one'});
 for (const sourceIds of [undefined,[]]) {
  const result=await read({blockId:'text-own-1',sourceIds,text:'A fictional blue boat floats beside a lighthouse.'});
  assert.match(result.sources[0].text,/blue boat/);
 }
 for (const extra of [{sourceIds:['shared-source']},{sourceIds:null},{sourceIds:'bad'},{sourcePolicyRequired:true},{provenanceVersion:1}]) {
  await assert.rejects(read({blockId:'text-own-1',text:'Restricted text',...extra}),/STORY_PROTOCOL_REQUIRED/);
 }
});
test('daily question reads saved chapters and personal answers only under authenticated family', async () => {
 const db=database({'stories/family_owner_story-one':{familyId:'family_owner',title:'蓝色旧书',memoryIds:['m1','m2','m3'],currentRevisionId:'r1'},'biography_drafts/family_owner_r1':{revision:{storyId:'story-one',draft:{chapters:[{title:'树下',content:[{text:'我在银杏树下读蓝色旧书。'}]}]}}},'memories/family_owner_m1':{familyId:'family_owner',scope:'personal',text:'旧书是毕业时老师送给我的。'},'memories/family_owner_m2':{familyId:'family_other',scope:'personal',text:'不得泄露'},'memories/family_owner_m3':{familyId:'family_owner',scope:'family',text:'家庭素材不可用'}});
 const result=await loadDailySources(db,identity,{storyId:'story-one',familyId:'family_other'});
 assert.equal(result.sources.length,2); assert.ok(result.sources.some(s=>s.text.includes('老师'))); assert.ok(result.sources.some(s=>s.text.includes('银杏')));
 const messages=dailyMessages(result,['这本书是谁送的？']); assert.match(messages[1].content,/老师/); assert.match(messages[1].content,/这本书是谁送的/); assert.match(messages[0].content,/已经回答/);
});
test('daily source selection rejects deleted stories, protected protocol and deleted memories',async()=>{
 for(const story of [{familyId:'family_owner',deletedAt:'now'},{familyId:'family_other'},{familyId:'family_owner',sourcePolicyRequired:true}]) await assert.rejects(loadDailySources(database({'stories/family_owner_story-one':story}),identity,{storyId:'story-one'}));
 await assert.rejects(loadDailySources(database({'memories/family_owner_m1':{familyId:'family_owner',scope:'personal',deletedAt:'now',text:'deleted'}}),identity,{memoryId:'m1'}),/NO_DAILY_SOURCES/);
});
test('daily result must cite actual evidence and must not repeat previous question',()=>{
 const sources=[{id:'m1',text:'旧书是毕业时老师送给我的。',memoryId:'m1'}];
 const result={dimension:'feeling',text:'这本毕业赠书如今对你意味着什么？',sourceId:'m1',anchor:'毕业时老师送给我的'};
 assert.equal(validateDailyQuestion(JSON.stringify(result),sources,[]).sourceId,'m1');
 assert.throws(()=>validateDailyQuestion(JSON.stringify({...result,anchor:'父亲送的礼物'}),sources,[]),/EVIDENCE/);
 assert.throws(()=>validateDailyQuestion(JSON.stringify(result),sources,[result.text]),/REPEATED/);
 assert.throws(()=>validateDailyQuestion(JSON.stringify({...result,sourceId:'other'}),sources,[]),/EVIDENCE/);
});

test('daily questions retain the ending of a long article and reject artificial excerpt boundaries', async () => {
 const result=await loadDailySources(database({
  'stories/family_owner_story-one':{familyId:'family_owner',currentRevisionId:'r1'},
  'biography_drafts/family_owner_r1':{familyId:'family_owner',revision:{storyId:'story-one',draft:{chapters:[{content:[{blockId:'b1',text:'虚构故事开头。'+'雨落在窗外。'.repeat(240)+'结尾：她改选了安静的蓝色。'}]}]}}}
 }),identity,{storyId:'story-one'});
 assert.match(result.sources[0].text,/改选了安静的蓝色/);
 const base={dimension:'feeling',text:'为什么最后选了安静的蓝色？',sourceId:result.sources[0].id,anchor:'改选了安静的蓝色',focus:'choice',gap:'蓝色选择背后还未讲述的考虑'};
 assert.equal(validateDailyQuestion(JSON.stringify(base),result.sources,[]).focus,'choice');
 assert.throws(()=>validateDailyQuestion(JSON.stringify({...base,anchor:'【中间省略】'}),result.sources,[]),/EVIDENCE/);
});

test('daily topic history blocks rewording the same anchored question but allows a new angle', () => {
 const sources=[{id:'m1',memoryId:'m1',text:'我没有选红色，最后改选了安静的蓝色。'}];
 const prior=[{anchor:'改选了安静的蓝色',focus:'choice',gap:'为何选蓝色'}];
 const next={dimension:'event',text:'选择蓝色时你考虑了什么？',sourceId:'m1',anchor:'最后改选了安静的蓝色',focus:'choice',gap:'蓝色选择时的考虑'};
 assert.throws(()=>validateDailyQuestion(JSON.stringify(next),sources,[],prior),/REPEATED/);
 assert.equal(validateDailyQuestion(JSON.stringify({...next,text:'你想怎样把这片蓝写成一句话？',focus:'expression',gap:'这片蓝色的表达尝试'}),sources,[],prior).focus,'expression');
 const messages=dailyMessages({title:'虚构配色试验',sources},[],prior);
 assert.match(messages[0].content,/选择和自述情绪/);
 assert.deepEqual(JSON.parse(messages[1].content).recentTopics,prior);
});

test('an unanswered consequence stays closed even when recategorized and older than the recent prompt window', () => {
 const sources=[{id:'m1',memoryId:'m1',text:'我当时决定等到第二天再打开消息。'}];
 const first={dimension:'event',text:'这次等待后来对你有什么影响？',sourceId:'m1',anchor:'等到第二天再打开消息',focus:'impact',gap:'延后阅读带来的变化'};
 const topic=validateDailyQuestion(JSON.stringify(first),sources,[]);
 const later=Array.from({length:25},(_,index)=>({anchor:`另一个已经问过的线索${index}`,focus:'choice',gap:'别处的决定'}));
 assert.throws(()=>validateDailyQuestion(JSON.stringify({...first,focus:'feeling',text:'等了一夜之后，你有什么变化？'}),sources,[],[topic,...later]),/REPEATED/);
 assert.equal(leaveRepeatedQuestionUnasked('好，我们接着聊信。'+first.text,[],[first.text]),'好，我们接着聊信。');
 assert.equal(leaveRepeatedQuestionUnasked(first.text,[{role:'user',text:first.text}],[]),first.text);
});


test('long saved memories retain the final correction before question selection', async () => {
 const text='【虚构】小禾把纸船留在岸边。'+'水面映着灯光。'.repeat(180)+'补充：她留下纸船是为了等朋友，并不是害怕下水。';
 const result=await loadDailySources(database({'memories/family_owner_m1':{familyId:'family_owner',scope:'personal',text}}),identity,{memoryId:'m1'});
 assert.match(result.sources[0].text,/为了等朋友，并不是害怕下水/);
 assert.ok(result.sources[0].excerpts.join('').length<=800);
});

test('question prompt stays bounded while validation keeps the full asked history', () => {
 const previous=['纸船为什么留在岸边？',...Array.from({length:30},(_,i)=>`虚构线索${i}后来怎样？`)];
 const topics=previous.map((_,i)=>({anchor:`虚构线索原文${i}`,focus:'impact',gap:'后来发生的变化'}));
 const payload=JSON.parse(dailyMessages({title:'虚构纸船',sources:[]},previous,topics)[1].content);
 assert.deepEqual(payload.recentQuestions,previous.slice(-24));
 assert.deepEqual(payload.recentTopics,topics.slice(-24));
 assert.equal(payload.recentQuestions.length,24);
 // A skipped older topic still cannot be reused, even when omitted from the prompt.
 const sources=[{id:'m1',memoryId:'m1',text:'小禾把纸船留在岸边。'}];
 const anchor='小禾把纸船留在岸边';
 const repeat={dimension:'event',text:'那次留下纸船后来有什么变化？',sourceId:'m1',anchor,focus:'impact',gap:'后来发生的变化'};
 assert.throws(()=>validateDailyQuestion(JSON.stringify(repeat),sources,[],[{anchor,focus:'impact',gap:'后来发生的变化'}]),/REPEATED/);
});

test('a nearby excerpt is not mistaken for an already used topic after the model answered', () => {
 const text='9月18日满城解放，部队从北城、西城攻入。南门爆破时，一名勇士牺牲、三人负伤。';
 const sources=[{id:'m1',memoryId:'m1',text,excerpts:[text]}];
 const used=[{anchor:'9月18日满城解放，部队从北城、西城攻入',focus:'experience',gap:'攻入后的城中经过'}];
 const next={dimension:'event',text:'南门爆破这一瞬间，你愿意用一句话写下吗？',sourceId:'m1',
  anchor:'南门爆破时，一名勇士牺牲',focus:'expression',gap:'这一瞬间的表达'};
 const result=validateDailyQuestion(JSON.stringify(next),sources,[],used);
 assert.equal(result.focus,'expression');
 // A shorter excerpt of a previously used passage used to be rejected as a
 // repeated topic purely because one anchor was a substring of the other.
 const overlapping=[{anchor:'南门爆破时，一名勇士牺牲、三人负伤',focus:'expression',gap:'这一瞬间的表达'}];
 assert.equal(validateDailyQuestion(JSON.stringify(next),sources,[],overlapping).anchor,next.anchor);
});

test('only the exact same excerpt with the same angle stays a repeated topic', () => {
 const text='部队从北城、西城攻入后，到9月18日满城解放，这中间的城中经过没有展开。';
 const sources=[{id:'m1',memoryId:'m1',text,excerpts:[text]}];
 const anchor='部队从北城、西城攻入后';
 const question={dimension:'event',text:'这中间的城中经过，你最想补上哪个时刻？',sourceId:'m1',anchor};
 const used=[{anchor,focus:'experience',gap:'攻入后的城中经过'}];
 assert.throws(()=>validateDailyQuestion(JSON.stringify({...question,focus:'experience',gap:'别的未知内容'}),sources,[],used),/DAILY_QUESTION_REPEATED/);
 assert.throws(()=>validateDailyQuestion(JSON.stringify({...question,focus:'feeling',gap:'攻入后的城中经过'}),sources,[],used),/DAILY_QUESTION_REPEATED/);
 assert.equal(validateDailyQuestion(JSON.stringify({...question,focus:'choice',gap:'你选择先讲哪一段'}),sources,[],used).focus,'choice');
 assert.equal(validateDailyQuestion(JSON.stringify({...question,focus:'experience',gap:'别的未知内容'}),sources,[]).focus,'experience');
});

test('one paid call returns several leads; validation picks the first usable candidate', () => {
 const text='部队从北城、西城攻入后，到9月18日满城解放，这中间的城中经过没有展开。南门爆破时，一名勇士牺牲、三人负伤。';
 const sources=[{id:'m1',memoryId:'m1',text,excerpts:[text]}];
 const used=[{anchor:'部队从北城、西城攻入后',focus:'experience',gap:'攻入后的城中经过'}];
 const repeated={dimension:'event',text:'这中间的城中经过，你最想补上哪个时刻？',sourceId:'m1',
  anchor:'部队从北城、西城攻入后',focus:'experience',gap:'别的未知内容'};
 const brokenAnchor={dimension:'event',text:'南门爆破时，你想先写什么？',sourceId:'m1',
  anchor:'素材里没有的原文',focus:'expression',gap:'这一瞬间的表达'};
 const fresh={dimension:'event',text:'南门爆破这一瞬间，你愿意用一句话写下吗？',sourceId:'m1',
  anchor:'南门爆破时，一名勇士牺牲',focus:'expression',gap:'这一瞬间的表达'};
 const result=validateDailyQuestion(JSON.stringify([repeated,brokenAnchor,fresh]),sources,[],used);
 assert.equal(result.text,fresh.text);
 assert.equal(result.focus,'expression');
 const wrapped=validateDailyQuestion(JSON.stringify({questions:[repeated,fresh]}),sources,[],used);
 assert.equal(wrapped.text,fresh.text);
 // Only hard failures (bad evidence, exact repeat) leave the call with no answer.
 assert.equal(validateDailyQuestion(JSON.stringify([repeated,brokenAnchor]),sources,[],used).text,repeated.text);
 assert.throws(()=>validateDailyQuestion(JSON.stringify([brokenAnchor,{
   ...brokenAnchor,text:'另一处也想问问？'}]),sources,[],used),/DAILY_NO_VALID_CANDIDATE/);
});

test('when every lead reuses an old angle, a well-formed question still reaches the user', () => {
 const text='部队从北城、西城攻入后，到9月18日满城解放。';
 const sources=[{id:'m1',memoryId:'m1',text,excerpts:[text]}];
 const anchor='部队从北城、西城攻入后';
 const used=[{anchor,focus:'experience',gap:'攻入后的城中经过'}];
 const reused={dimension:'event',text:'这中间的城中经过，你想先补上哪一处？',sourceId:'m1',anchor,focus:'experience',gap:'别的未知内容'};
 const badEvidence={dimension:'event',text:'你想补上哪一处？',sourceId:'m1',anchor:'素材里没有的原文',focus:'expression',gap:'这一处的表达'};
 const result=validateDailyQuestion(JSON.stringify([reused,badEvidence]),sources,[],used);
 assert.equal(result.text,reused.text);
 // The legacy single-object contract keeps its strict behaviour.
 assert.throws(()=>validateDailyQuestion(JSON.stringify(reused),sources,[],used),/REPEATED/);
});

test('a malformed topic pair degrades instead of discarding a paid question', () => {
 const text='旧书是毕业时老师送给我的。';
 const sources=[{id:'m1',memoryId:'m1',text}];
 const anchor='旧书是毕业时老师送给我的';
 const result=validateDailyQuestion(JSON.stringify({dimension:'event',text:'你想留下哪次一起读书的场景？',
  sourceId:'m1',anchor,focus:'unknown-focus',gap:'太短'}),sources,[]);
 assert.equal(result.text,'你想留下哪次一起读书的场景？');
 assert.equal(result.focus,undefined);
 assert.equal(result.gap,undefined);
 assert.equal(result.anchor,anchor);
});

test('the daily prompt asks for several distinct leads in a single call', () => {
 const messages=dailyMessages({title:'虚构纸船',sources:[]},[],[]);
 assert.match(messages[0].content,/JSON数组/);
 assert.match(messages[0].content,/两个候选/);
 assert.match(messages[0].content,/anchor逐字来自不同原文片段/);
});

test('a paid answer with extra setup is trimmed to its final short question instead of rejected', () => {
 const sources=[{id:'m1',memoryId:'m1',text:'旧书是毕业时老师送给我的。'}];
 const anchor='旧书是毕业时老师送给我的';
 const setup='这和那本旧书有关，也和你后来一直留着它的习惯有关。'.repeat(3);
 const question='你想留下哪次一起读书的场景？';
 const result=validateDailyQuestion(JSON.stringify({dimension:'event',text:setup+question,sourceId:'m1',anchor}),sources,[]);
 assert.equal(result.text,question);
 assert.ok(result.text.length<=80 && /[？?]/.test(result.text));
 const short='这和那本旧书有关，你想留下哪次一起读书的场景？';
 assert.equal(validateDailyQuestion(JSON.stringify({dimension:'event',text:short,sourceId:'m1',anchor}),sources,[]).text,short);
 assert.throws(()=>validateDailyQuestion(JSON.stringify({dimension:'event',text:'很长'.repeat(50),sourceId:'m1',anchor}),sources,[]),/DAILY_QUESTION_INVALID/);
 assert.equal(validateDailyQuestion(JSON.stringify({dimension:'unknown',text:question,sourceId:'m1',anchor,focus:'feeling',gap:'尚未展开的感受'}),sources,[]).dimension,'feeling');
 assert.equal(validateDailyQuestion(JSON.stringify({dimension:'unknown',text:question,sourceId:'m1',anchor}),sources,[]).dimension,'event');
});

test('a paid answer wrapped in prose, fenced, or cut short is recovered instead of raising SyntaxError',()=>{
 const sources=[{id:'m1',memoryId:'m1',text:'旧书是毕业时老师送给我的。'}];
 const good={dimension:'feeling',text:'这本毕业赠书如今对你意味着什么？',sourceId:'m1',anchor:'毕业时老师送给我的',focus:'expression',gap:'还没写下的一句赠言'};
 const other={...good,text:'你想把哪一段写在扉页上？'};
 const variants=[
  '```json\n'+JSON.stringify([good,other])+'\n```',
  '我先想一想：\n'+JSON.stringify([good,other])+'\n以上。',
  '['+JSON.stringify(good)+','+JSON.stringify(other).slice(0,40),
  JSON.stringify(good)+'\n'+JSON.stringify(other),
 ];
 for(const variant of variants){
  const result=validateDailyQuestion(variant,sources,[]);
  assert.equal(result.text,good.text);
  assert.equal(result.sourceId,'m1');
  assert.equal(result.generationMode,'cloud-ai');
 }
 assert.throws(()=>validateDailyQuestion('抱歉，我无法回答这个问题。',sources,[]),/DAILY_INVALID_JSON_OUTPUT/);
 assert.throws(()=>validateDailyQuestion('[{"text":"没有出处的问题？","anchor":"凭空的原文","sourceId":"m1"}]',sources,[]),/DAILY_EVIDENCE_INVALID/);
});

test('a non-JSON 200 from the provider becomes a bounded code instead of a raw SyntaxError', async () => {
 const {_test}=require('../cloudfunctions/chatInterview');
 const options={baseUrl:'https://example.invalid',apiKey:'k',model:'m',messages:[],temperature:0.7};
 let calls=0;
 const broken=async()=>{calls++;return {ok:true,json:async()=>{throw new SyntaxError('Unexpected token <');}};};
 await assert.rejects(_test.requestChatCompletion({...options,fetcher:broken}),/MODEL_RESPONSE_INVALID/);
 assert.equal(calls,2,'a bad transport body is worth one more attempt');
 let recovered=0;
 const flaky=async()=>{recovered++; if(recovered===1) return broken(); return {ok:true,json:async()=>({choices:[{message:{content:'一个真问题？'}}]})};};
 assert.equal(await _test.requestChatCompletion({...options,fetcher:flaky}),'一个真问题？');
 assert.equal(recovered,2);
});

test('a native cloud exception becomes a bounded, data-free code carrying its frame',()=>{
 const {_test}=require('../cloudfunctions/chatInterview');
 const error=new SyntaxError('Unexpected token 用户自己写的原文');
 error.stack='SyntaxError: Unexpected token 用户自己写的原文\n    at validateDailyQuestion (/app/dailyQuestion.js:155:19)\n    at main (/app/index.js:408:12)';
 const code=_test.boundedDailyFailure(error).message;
 assert.match(code,/^DAILY_INTERNAL_SYNTAX_/);
 assert.match(code,/L155$/);
 assert.doesNotMatch(code,/用户|Unexpected|token|\/app/);
 const bare=new TypeError('x'); bare.stack='';
 assert.equal(_test.boundedDailyFailure(bare).message,'DAILY_INTERNAL_TYPE');
});

test('the entry-point guard also catches a gateway-wrapped parser failure', () => {
 const {_test}=require('../cloudfunctions/chatInterview');
 // The gateway wraps a parser failure in a plain Error whose message still
 // carries "SyntaxError", so checking error.name alone was not enough.
 assert.equal(_test.nativeDailyFailure(new SyntaxError('x')),true);
 assert.equal(_test.nativeDailyFailure(new Error('errMsg: SyntaxError: Unexpected token < in JSON')),true);
 assert.equal(_test.nativeDailyFailure(new Error('AI_DAILY_LIMIT')),false);
 const wrapped=new Error('errMsg: SyntaxError: Unexpected token <');
 wrapped.stack='Error: errMsg: SyntaxError: Unexpected token <\n    at loadDailySources (/var/user/dailyQuestion.js:26:5)';
 assert.equal(_test.boundedDailyFailure(wrapped).message,'DAILY_INTERNAL_SYNTAX_DAILYQUEL26');
});

test('daily question supports authorized retained copies and keeps unknown source IDs blocked', async () => {
 const validSourceId='source-'+'a'.repeat(64);
 const forgedSourceId='source-'+'b'.repeat(64);
 const baseStory={
  familyId:'family_reader',sourcePolicyRequired:true,currentRevisionId:'r1',memoryIds:['memory-copy-1'],
  receivedSources:[{sourceId:validSourceId}],
 };
 const records={
  'stories/family_reader_story-copy':baseStory,
  'biography_drafts/family_reader_r1':{
   familyId:'family_reader',
   revision:{
    storyId:'story-copy',
    draft:{
     provenanceVersion:1,
     chapters:[{
      title:'我',
      content:[
       {blockId:'b1',sourceIds:[validSourceId],text:'这是保留下来的原书段落。'},
       {blockId:'b2',sourceIds:[],text:'这是我自己补写的一句感受。'},
      ],
     }],
    },
   },
  },
  'memories/family_reader_memory-copy-1':{
   familyId:'family_reader',scope:'personal',sourcePolicyRequired:true,
   sourceIds:[validSourceId],text:'这是一段保留下来的记忆。',
  },
 };
 const loaded=await loadDailySources(database(records),{familyId:'family_reader'},{storyId:'story-copy'});
 assert.equal(loaded.isRetainedCopy,true);
 assert.equal(loaded.sources.length,3);
 assert.equal(loaded.sources[0].id,'chapter-0-source');
 assert.equal(loaded.sources[0].memoryId,'');
 assert.match(loaded.sources[0].text,/保留下来的原书段落/);
 assert.equal(loaded.sources[1].id,'chapter-0-self');
 assert.equal(loaded.sources[1].sourceAuthor,'');
 assert.match(loaded.sources[1].text,/自己补写的一句感受/);
 assert.equal(loaded.sources[2].memoryId,'','protected copied memory must not expose memoryId to WritingSession');
 assert.match(loaded.sources[2].text,/保留下来的记忆/);

 const withAuthor=await loadDailySources(database({
  ...records,
  'stories/family_reader_story-copy':{...baseStory,receivedSources:[{sourceId:validSourceId,sourceOwnerPrincipalId:'principal_owner'}]},
  'story_principals/principal_owner':{accountId:'account_owner'},
  'user_accounts/account_owner':{displayName:'岱'},
 }),{familyId:'family_reader'},{storyId:'story-copy'});
 assert.equal(withAuthor.sourceAuthorName,'岱');
 assert.equal(withAuthor.sources[0].sourceAuthor,'岱');
 assert.equal(withAuthor.sources[1].sourceAuthor,'');
 assert.equal(withAuthor.sources[2].sourceAuthor,'岱');

 const messages=dailyMessages(withAuthor,[],[]);
 assert.match(messages[0].content,/原作者是「岱」/);
 assert.match(messages[0].content,/绝不能把他的经历当成当前用户的亲身经历来问/);
 const userPayload=JSON.parse(messages[1].content);
 assert.equal(userPayload.sources[0].author,'岱');
 assert.equal(userPayload.sources[1].author,'当前用户');

 const fromSource=validateDailyQuestion(JSON.stringify([{dimension:'event',text:'读到岱写保留下来的原书段落时，你想补充什么？',sourceId:'chapter-0-source',anchor:'保留下来的原书段落'}]),withAuthor.sources,[]);
 assert.equal(fromSource.sourceAuthor,'岱');
 const fromSelf=validateDailyQuestion(JSON.stringify([{dimension:'feeling',text:'你写那句感受时想起了什么？',sourceId:'chapter-0-self',anchor:'自己补写的一句感受'}]),withAuthor.sources,[]);
 assert.equal(fromSelf.sourceAuthor,'');

 const badBlock={...records,'biography_drafts/family_reader_r1':{
  familyId:'family_reader',
  revision:{storyId:'story-copy',draft:{provenanceVersion:1,chapters:[{title:'我',content:[{blockId:'b1',sourceIds:[forgedSourceId],text:'越权'}]}]}},
 }};
 await assert.rejects(loadDailySources(database(badBlock),{familyId:'family_reader'},{storyId:'story-copy'}),/STORY_PROTOCOL_REQUIRED/);

 const badMemory={...records,'memories/family_reader_memory-copy-1':{
  familyId:'family_reader',scope:'personal',sourcePolicyRequired:true,
  sourceIds:[forgedSourceId],text:'越权记忆',
 }};
 await assert.rejects(loadDailySources(database(badMemory),{familyId:'family_reader'},{storyId:'story-copy'}),/STORY_PROTOCOL_REQUIRED/);
});
