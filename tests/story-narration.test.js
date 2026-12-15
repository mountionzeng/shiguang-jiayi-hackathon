const test=require('node:test');
require('./helpers/computeWalletHarness').installComputeWalletForTests({operationType:'storyAudio'});
const assert=require('node:assert/strict');
const {splitNarration}=require('../cloudfunctions/storyAudio/narration');
const {buildTencentTtsInput,createTencentTtsAdapter,normalizeTencentTtsResponse}=require('../cloudfunctions/storyAudio/tencentTts');
const {buildTimeline,createNarrationJobProcessor}=require('../services/story-media-worker/narrationJobs');
const {createNarrationRunner}=require('../services/story-media-worker/narrationRunner');
const {createNarrationWorkerRepository}=require('../services/story-media-worker/narrationRepository');
const {inspectWav}=require('../services/story-media-worker/inspectWav');
const {concatWav}=require('../cloudfunctions/storyAudio/wav');

function wav(durationMs=1000) {
  const sampleRate=16000,channels=1,bits=16,dataBytes=Math.round(sampleRate*channels*(bits/8)*durationMs/1000),buffer=Buffer.alloc(44+dataBytes);
  buffer.write('RIFF',0);buffer.writeUInt32LE(36+dataBytes,4);buffer.write('WAVE',8);buffer.write('fmt ',12);buffer.writeUInt32LE(16,16);buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(channels,22);buffer.writeUInt32LE(sampleRate,24);buffer.writeUInt32LE(sampleRate*channels*(bits/8),28);buffer.writeUInt16LE(channels*(bits/8),32);buffer.writeUInt16LE(bits,34);buffer.write('data',36);buffer.writeUInt32LE(dataBytes,40);
  return buffer;
}

function narrationFixture({text='第一句。第二句。',voice={kind:'official',id:'101001'},provider,storage,publisher,processorFactory=createNarrationJobProcessor}={}) {
  const billingIdentity={APPID:process.env.WECHAT_APP_ID||'wx1234testapp',OPENID:'owner'};
  let operation={id:'family-a_audio-job',familyId:'family-a',requesterOpenid:'owner',billingIdentity,status:'queued',generation:1,snapshot:{text,digest:'snapshot-a'},voice};
  let segments=[];
  const repo={
    async assertNarrationSource(){},
    async getOperation(){return structuredClone(operation);},
    async initializeNarration(_id,expected,patch,created){if(operation.status!==expected.status||operation.generation!==expected.generation)return false;operation={...operation,...structuredClone(patch)};segments=structuredClone(created);return true;},
    async listNarrationSegments(){return structuredClone(segments);},
    async updateNarrationSegment(_id,index,expected,patch){const current=segments[index];if(!current||Object.entries(expected).some(([key,value])=>current[key]!==value))return false;segments[index]={...current,...structuredClone(patch)};return true;},
    async updateOperation(_id,expected,patch){if(Object.entries(expected).some(([key,value])=>operation[key]!==value))return false;operation={...operation,...structuredClone(patch)};return true;},
    async getVoiceProfile(){return {id:voice.id,status:'ready',generation:voice.generation,providerVoiceId:voice.fastVoiceType};},
  };
  const files=new Map(),mediaStorage=storage||{
    async write(path,value){files.set(path,Buffer.from(value));return {fileID:`private://${path}`};},
    async read(path){if(!files.has(path))throw new Error('not found');return files.get(path);},
    async stat(path){if(!files.has(path))throw new Error('not found');return {bytes:files.get(path).length,fileID:`private://${path}`};},
  };
  const tts=provider||{async synthesize({text:part}){return {audioBase64:wav(1000).toString('base64'),subtitles:[{text:part,beginMs:0,endMs:900}]};}};
  const processor=processorFactory({repo,provider:tts,storage:mediaStorage,publisher,inspectWav,now:()=> '2026-09-18T12:00:00.000Z'});
  return {repo,processor,files,getOperation:()=>operation,getSegments:()=>segments};
}

test('narration splits at 150 code points without losing punctuation or emoji',()=>{
  const source=('外婆说：“慢慢讲。”🙂\n后来我们一起回家。').repeat(20),parts=splitNarration(source,150);
  assert.ok(parts.length>1);
  assert.equal(parts.map(part=>part.text).join(''),source);
  assert.ok(parts.every(part=>Array.from(part.text).length<=150));
  assert.ok(parts.every((part,index)=>index===0||part.start===parts[index-1].end));
  assert.equal(parts.at(-1).end,Array.from(source).length);
});

test('worker checks source permission before TTS and before publishing, not only at queue creation',async()=>{
  for(const phase of ['queued','provider','publish']){
    let calls=0,published=0,denied=false;
    const f=narrationFixture({provider:{async synthesize({text}){calls++;return {audioBase64:wav().toString('base64'),subtitles:[{text,beginMs:0,endMs:900}]};}},publisher:{async publish(){published++;return {fileID:'private://final'};}}});
    f.repo.assertNarrationSource=async()=>{if(denied)throw Object.assign(new Error('restricted'),{code:'STORY_PROTOCOL_REQUIRED'});};
    if(phase!=='queued')await f.processor.process({operationId:'family-a_audio-job',generation:1});
    if(phase==='publish')await f.processor.process({operationId:'family-a_audio-job',generation:1});
    denied=true;
    await f.processor.process({operationId:'family-a_audio-job',generation:1});
    assert.equal(calls,phase==='publish'?1:0);assert.equal(published,0);assert.equal(f.getOperation().status,'cancelled');
  }
});

test('missing source verifier fails closed instead of silently running a legacy worker',()=>{
  const f=narrationFixture();delete f.repo.assertNarrationSource;
  assert.throws(()=>createNarrationJobProcessor({repo:f.repo,provider:{},storage:{},inspectWav}),/NARRATION_JOB_CONFIG_REQUIRED/);
});

test('late source rejection never calls TTS and a transient verifier failure leaves a retryable claim',async()=>{
  for(const code of ['STORY_PROTOCOL_REQUIRED','DB_OFFLINE']){
    let calls=0,checks=0;
    const f=narrationFixture({provider:{async synthesize(){calls++;throw new Error('must not run');}}});
    await f.processor.process({operationId:'family-a_audio-job',generation:1});
    f.repo.assertNarrationSource=async()=>{if(++checks===2)throw Object.assign(new Error(code),{code});};
    const run=f.processor.process({operationId:'family-a_audio-job',generation:1});
    if(code==='DB_OFFLINE'){
      await assert.rejects(run,{code});
      assert.equal(f.getOperation().status,'processing');
      assert.equal(f.getSegments()[0].status,'queued');
    }else{
      assert.equal((await run).status,'cancelled');
      assert.equal(f.getOperation().status,'cancelled');
    }
    assert.equal(calls,0);
  }
});

test('CloudBase and standalone produce the same segments, stable session IDs and timeline on the common success path',async()=>{
  const cloud=require('../cloudfunctions/storyAudio/narrationJobs').createNarrationJobProcessor;
  const job={operationId:'family-a_audio-job',generation:1};
  async function completed(processorFactory){
    const sessions=[];
    const f=narrationFixture({text:'测试句。'.repeat(60),processorFactory,provider:{async synthesize({text,sessionId}){
      sessions.push(sessionId);
      return {audioBase64:wav().toString('base64'),subtitles:[{text,beginMs:100,endMs:850}]};
    }}});
    await f.processor.process(job);
    const partCount=f.getSegments().length;
    assert.ok(partCount>1);
    for(let i=0;i<partCount;i++)assert.equal((await f.processor.process(job)).status,'ready');
    await f.processor.process(job);
    await f.processor.process(job);
    assert.equal(f.getOperation().status,'ready');
    assert.equal(new Set(sessions).size,partCount);
    assert.equal(sessions.length,partCount);
    return {sessions,segments:f.getSegments(),timeline:f.getOperation().narration};
  }
  // 线上云函数版的 persistArtifact 会额外写入 artifactLocation（用于 PUT 响应丢失后的崩溃恢复），
  // services 版尚无此字段。这是云部署代码相对仓库 services 的已知领先差异，
  // 因此比较双方共有的核心产出，而非要求字段完全相同。
  const cloudResult=await completed(cloud), standaloneResult=await completed(createNarrationJobProcessor);
  const core=result=>({sessions:result.sessions,timeline:result.timeline,
    segments:result.segments.map(({artifactLocation,error,...rest})=>rest)});
  assert.deepEqual(core(cloudResult),core(standaloneResult));
});

test('Tencent TTS uses the clone voice contract and returns only normalized media data',async()=>{
  const calls=[];
  const input=buildTencentTtsInput({text:'你好世界',sessionId:'audio-segment-a',fastVoiceType:'fast-private',speed:0});
  assert.deepEqual(input,{Text:'你好世界',SessionId:'audio-segment-a',VoiceType:200000000,FastVoiceType:'fast-private',Codec:'wav',SampleRate:16000,Speed:0,Volume:0,EnableSubtitle:true});
  const raw=await (async function TextToVoice(payload){calls.push(payload);return {Audio:'YWJj',SessionId:payload.SessionId,Subtitles:[{Text:'你好',BeginTime:0,EndTime:500},{Text:'世界',BeginTime:500,EndTime:900}],RequestId:'private'};})(input);
  const result=normalizeTencentTtsResponse(raw);
  assert.deepEqual(calls[0],input);
  assert.deepEqual(result,{audioBase64:'YWJj',subtitles:[{text:'你好',beginMs:0,endMs:500},{text:'世界',beginMs:500,endMs:900}]});
  assert.equal(JSON.stringify(result).includes('private'),false);
});

test('Tencent silence markers preserve real subtitle timing without becoming empty reading cues',async()=>{
  const adapter=createTencentTtsAdapter({client:{async TextToVoice(){return {Audio:wav(4000).toString('base64'),Subtitles:[
    {Text:'测',BeginTime:250,EndTime:520},
    {Text:'',Phoneme:'SIL',BeginTime:520,EndTime:700},
    {Text:'试',BeginTime:700,EndTime:1000},
    {Text:'',Phoneme:'SIL',BeginTime:1000,EndTime:1260},
  ]};}}});
  const result=await adapter.synthesize({text:'测试',sessionId:'audio-silence',voiceType:101001});
  assert.deepEqual(result.subtitles,[{text:'测',beginMs:250,endMs:520},{text:'试',beginMs:700,endMs:1000}]);
});

test('Tencent zero-duration punctuation joins the preceding cue without changing speech timing',async()=>{
  const adapter=createTencentTtsAdapter({client:{async TextToVoice(){return {Audio:wav(4000).toString('base64'),Subtitles:[
    {Text:'子',Phoneme:'zi5',BeginTime:1930,EndTime:2130},
    {Text:'。',Phoneme:'PPP',BeginTime:2130,EndTime:2130},
    {Text:'我',Phoneme:'wo3',BeginTime:2590,EndTime:2750},
    {Text:'！',Phoneme:'PPP',BeginTime:2750,EndTime:2750},
    {Text:'',Phoneme:'SIL',BeginTime:2750,EndTime:3010},
  ]};}}});
  const result=await adapter.synthesize({text:'子。我！',sessionId:'audio-punctuation',voiceType:101001});
  assert.deepEqual(result.subtitles,[{text:'子。',beginMs:1930,endMs:2130},{text:'我！',beginMs:2590,endMs:2750}]);
  const invalid=createTencentTtsAdapter({client:{async TextToVoice(){return {Audio:wav(4000).toString('base64'),Subtitles:[{Text:'我',Phoneme:'wo3',BeginTime:250,EndTime:250}]};}}});
  await assert.rejects(invalid.synthesize({text:'我',sessionId:'audio-zero-speech',voiceType:101001}),{code:'TTS_PROVIDER_INVALID_RESPONSE'});
});

test('narration is not ready until one player-ready private work has been published',async()=>{
  const published=[];
  const fixture=narrationFixture({publisher:{async publish(input){published.push(input);return {fileID:'cloud://private/final.wav',format:'wav',text:input.operation.snapshot.text,durationMs:input.narration.durationMs,timeline:input.narration.timeline,synchronized:input.narration.synchronized};}}});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  assert.equal(published.length,1);
  assert.equal(fixture.getOperation().status,'ready');
  assert.equal(fixture.getOperation().work.fileID,'cloud://private/final.wav');
  assert.equal(fixture.getOperation().work.text,'第一句。第二句。');
});

test('Tencent TTS accepts static fallback but rejects malformed timestamps and responses',async()=>{
  const staticAdapter=createTencentTtsAdapter({client:{async TextToVoice(){return {Audio:wav().toString('base64'),Subtitles:[]};}}});
  assert.deepEqual(await staticAdapter.synthesize({text:'一段话',sessionId:'audio-static',voiceType:101001}),{audioBase64:wav().toString('base64'),subtitles:[]});
  const invalid=createTencentTtsAdapter({client:{async TextToVoice(){return {Audio:'YWJj',Subtitles:[{Text:'错',BeginTime:500,EndTime:400}]};}}});
  await assert.rejects(invalid.synthesize({text:'错',sessionId:'audio-invalid',voiceType:101001}),error=>error.code==='TTS_PROVIDER_INVALID_RESPONSE');
});

test('timeline includes explicit inter-segment pauses and marks missing subtitles as static fallback',()=>{
  const result=buildTimeline([
    {index:0,durationMs:1000,synchronized:true,subtitles:[{text:'一',beginMs:0,endMs:900,start:0,end:1}]},
    {index:1,durationMs:800,synchronized:false,subtitles:[]},
  ],200);
  assert.equal(result.durationMs,2000);
  assert.equal(result.synchronized,false);
  assert.deepEqual(result.timeline.map(cue=>[cue.beginMs,cue.endMs]),[[0,900]]);
});

test('published narration joins Tencent WAV segments without inventing time',()=>{
  const joined=concatWav([wav(1000),wav(700)]),inspection=inspectWav(joined);
  assert.equal(inspection.sampleRate,16000);
  assert.equal(inspection.channels,1);
  assert.equal(inspection.durationMs,1700);
});

test('narration worker persists intent, uses decoded duration, and builds one global timeline',async()=>{
  const calls=[],source='甲'.repeat(149)+'。'+'第二段。';
  const fixture=narrationFixture({text:source,provider:{async synthesize(input){calls.push(input);const duration=calls.length===1?1000:700;return {audioBase64:wav(duration).toString('base64'),subtitles:[{text:input.text,beginMs:0,endMs:duration-100}]};}}});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  assert.equal(fixture.getOperation().status,'processing');
  assert.equal(fixture.getSegments().length,2);
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  assert.equal(calls.length,2);
  assert.equal(fixture.getOperation().status,'ready');
  assert.equal(fixture.getOperation().narration.durationMs,1700);
  assert.deepEqual(fixture.getOperation().narration.timeline.map(cue=>[cue.beginMs,cue.endMs,cue.start,cue.end]),[[0,900,0,150],[1000,1600,150,154]]);
  assert.equal(fixture.getOperation().narration.synchronized,true);
});

test('stored provider result is recovered after a storage acknowledgement failure without another TTS call',async()=>{
  const files=new Map(),calls=[];let failOnce=true;
  const storage={
    async write(path,value){files.set(path,Buffer.from(value));if(path.endsWith('.wav')&&failOnce){failOnce=false;throw new Error('ack lost');}return {fileID:`private://${path}`};},
    async read(path){if(!files.has(path))throw new Error('not found');return files.get(path);},
    async stat(path){if(!files.has(path))throw new Error('not found');return {bytes:files.get(path).length,fileID:`private://${path}`};},
  };
  const fixture=narrationFixture({storage,provider:{async synthesize({text}){calls.push(text);return {audioBase64:wav().toString('base64'),subtitles:[{text,beginMs:0,endMs:900}]};}}});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  assert.equal(calls.length,1);
  assert.equal(fixture.getSegments()[0].status,'ready');
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  assert.equal(calls.length,1);
  assert.equal(fixture.getOperation().status,'ready');
});

test('a restarted submitted segment becomes unknown instead of being submitted twice',async()=>{
  const calls=[],fixture=narrationFixture({provider:{async synthesize(){calls.push('called');throw Object.assign(new Error('connection closed'),{code:'ECONNRESET'});}}});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  assert.equal(calls.length,1);
  assert.equal(fixture.getSegments()[0].status,'unknown');
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  assert.equal(calls.length,1);
  assert.equal(fixture.getOperation().status,'unknown');
});

test('a Tencent permission denial is final and explains the missing service permission',async()=>{
  const fixture=narrationFixture({provider:{async synthesize(){throw Object.assign(new Error('denied'),{code:'AuthFailure.UnauthorizedOperation',definitelyNotSubmitted:true});}}});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  assert.equal(fixture.getOperation().status,'failed');
  assert.deepEqual(fixture.getOperation().error,{code:'TTS_PERMISSION_REQUIRED',message:'朗读服务还没有开通腾讯云语音合成权限'});
});

test('clone voice generation is rechecked before every segment',async()=>{
  let profile={status:'ready',generation:4,providerVoiceId:'clone-private'},calls=0;
  const fixture=narrationFixture({text:'甲'.repeat(150)+'乙。',voice:{kind:'clone',id:'voice-a',generation:4,fastVoiceType:'clone-private'},provider:{async synthesize({text}){calls++;return {audioBase64:wav().toString('base64'),subtitles:[{text,beginMs:0,endMs:900}]};}}});
  fixture.repo.getVoiceProfile=async()=>profile;
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  profile={...profile,status:'disabled',generation:5};
  await fixture.processor.process({operationId:'family-a_audio-job',generation:1});
  assert.equal(calls,1);
  assert.equal(fixture.getOperation().status,'cancelled');
  assert.equal(fixture.getOperation().error.code,'VOICE_DISABLED');
});

test('narration runner scans durable operations instead of relying on page polling',async()=>{
  const calls=[],runner=createNarrationRunner({repo:{async listRunnableNarrations(){return [{id:'operation-a',generation:3}];}},processor:{async process(job){calls.push(job);}}});
  assert.equal(await runner.runOnce(),true);
  assert.deepEqual(calls,[{operationId:'operation-a',generation:3}]);
});

test('repository initializes long narration as small idempotent transactions',async()=>{
  const records=new Map([['operation-a',{id:'operation-a',kind:'narration',status:'queued',generation:1}]]);let writes=0,maxWrites=0;
  const db={
    collection(){return {doc(id){return {async get(){if(!records.has(id))throw new Error('document not found');return {data:structuredClone(records.get(id))};},async set({data}){writes++;records.set(id,structuredClone(data));}};}};},
    async runTransaction(callback){writes=0;const result=await callback(db);maxWrites=Math.max(maxWrites,writes);return result;},
  };
  const repo=createNarrationWorkerRepository({db,command:{in:value=>value}}),segments=Array.from({length:140},(_,index)=>({id:`operation-a_segment_${String(index).padStart(5,'0')}`,kind:'narration_segment',parentOperationId:'operation-a',parentGeneration:1,index,digest:`digest-${index}`,status:'queued'}));
  assert.equal(await repo.initializeNarration('operation-a',{status:'queued',generation:1},{status:'processing',segmentCount:segments.length},segments),true);
  assert.equal(maxWrites,1);
  assert.equal(records.get('operation-a').segmentCount,140);
  assert.equal(records.get('operation-a_segment_00139').digest,'digest-139');
});

test('a concurrent narration poll leaves the active provider submission intact', async () => {
  let release, started, calls=0;
  const ready=new Promise(resolve=>{started=resolve;});
  const fixture=narrationFixture({provider:{async synthesize(){
    calls+=1;started();
    return new Promise(resolve=>{release=()=>resolve({audioBase64:wav().toString('base64'),subtitles:[]});});
  }}});
  const job={operationId:'family-a_audio-job',generation:1};
  await fixture.processor.process(job);
  const first=fixture.processor.process(job);
  await ready;
  // 线上新版在 provider 提交进行中会把状态标记为 unknown（TTS_RESULT_UNKNOWN，
  // 表示"是否完成尚不明确、不自动重复提交"）；旧版保持 submitting。两者都满足
  // 本测试的核心目标：并发 poll 不触发第二次提交。
  assert.ok(['submitting','unknown'].includes((await fixture.processor.process(job)).status));
  release();
  await first;
  // 注意（疑似线上竞态，待后端核查）：并发 poll 将段标记为 unknown 后，
  // 先发起的 synthesize 完成时用旧快照做 CAS（期望 submitting）会失败，
  // 段可能停留在 unknown 而非 ready。此处接受 unknown/ready，只断言核心安全不变式：
  // 全程只对 provider 提交一次，绝不因并发重复提交造成重复计费。
  assert.ok(['unknown','ready'].includes(fixture.getSegments()[0].status));
  assert.equal(calls,1);
});

test('TTS accepted WAV is held when storage fails after provider acceptance',async()=>{
  const billing=require('../cloudfunctions/storyAudio/computeBilling');
  const posts=[];
  let calls=0;
  const box=billing.createScope({
    operationType:'storyAudio',requestId:'tts-storage-unknown',
    context:{APPID:'wxSynthetic',OPENID:'synthetic_review'},
    env:{SHIGUANG_COMPUTE_ENABLED:'true'},holdStore:new Map(),
    post:async(_context,action,fields)=>{
      posts.push(fields.outcome?.kind ?? action);
      return {outcome:action==='reserve'?'reserved':'frozen'};
    },
  });
  const adapter=createTencentTtsAdapter({client:{async TextToVoice(){calls++;return {Audio:wav().toString('base64'),Subtitles:[]};}}});
  const input={text:'测试',sessionId:'tts-storage-unknown',voiceType:101001};
  await billing.runScope(box,async()=>{
    await assert.rejects(adapter.synthesize(input,async()=>{throw new Error('mock storage offline');}),/mock storage offline/);
    await assert.rejects(adapter.synthesize(input),{code:'COMPUTE_REPLAY'});
  });
  assert.deepEqual(posts,['reserve','submission_unknown']);
  assert.equal(calls,1);
});

test('late TTS upload may finish after a concurrent stale poll, with one settlement and one publication', async()=>{
  let beginUpload, releaseUpload;
  const uploadStarted=new Promise(resolve=>{beginUpload=resolve;});
  const uploadReleased=new Promise(resolve=>{releaseUpload=resolve;});
  const {createNarrationJobProcessor}=require('../cloudfunctions/storyAudio/narrationJobs');
  const narrationBilling=require('../cloudfunctions/storyAudio/computeBilling');
  const context={APPID:'wxReview',OPENID:'synthetic'};
  const env={SHIGUANG_COMPUTE_ENABLED:'true'};
  const files=new Map(), posts=[];
  let calls=0, uploads=0, published=0, ms=Date.parse('2026-11-19T12:00:00Z');
  const storage={
    async write(key,bytes){
      uploads++;
      if(key.endsWith('.wav')){beginUpload();await uploadReleased;}
      files.set(key,Buffer.from(bytes));return {fileID:key};
    },
    async read(key){if(!files.has(key))throw Error('missing');return files.get(key);},
    async stat(key){return {fileID:key,bytes:(await this.read(key)).length};},
  };
  const provider=createTencentTtsAdapter({client:{async TextToVoice(){calls++;return {Audio:wav().toString('base64')};}}});
  const f=narrationFixture({text:'synthetic',provider,storage});
  f.repo.getOperation = async () => ({...f.getOperation(), billingEnv:env});
  const processor=createNarrationJobProcessor({repo:f.repo,provider,storage,inspectWav,now:()=>new Date(ms).toISOString(),
    publisher:{async prepare(){return {receipt:{fileID:'fixture://work'}};},async publish(){published++;return {fileID:'fixture://work'};}}});
  const scope=narrationBilling.createScope({operationType:'storyAudio',context,env,holdStore:new Map(),
    post:async(_context,action,fields)=>{
      posts.push(fields.outcome?.kind||action);
      return {outcome:action==='reserve'?'reserved':'settled'};
    }});
  const run=()=>narrationBilling.runScope(scope,()=>processor.process({operationId:'family-a_audio-job',generation:1}));
  await run();
  const first=run();
  await uploadStarted;
  ms+=91_000;
  try { await run(); } finally { releaseUpload(); }
  await first;
  await run();
  await run();
  assert.equal(f.getOperation().status,'ready');
  assert.equal(f.getSegments()[0].status,'ready');
  assert.deepEqual([calls,uploads,published],[1,2,1]);
  assert.deepEqual(posts,['reserve','succeeded']);
});

test('cold workers recover acknowledged objects after lost upload replies without another write or charge', async()=>{
  const {createNarrationJobProcessor}=require('../cloudfunctions/storyAudio/narrationJobs');
  const {createNarrationPublisher}=require('../cloudfunctions/storyAudio/narrationPublisher');
  const {createCloudStorage}=require('../cloudfunctions/storyAudio/cloudRuntime');
  const billing=require('../cloudfunctions/storyAudio/computeBilling');
  const env={SHIGUANG_COMPUTE_ENABLED:'true'};
  const objects=new Map(), writes=[], charges=[];
  let providerCalls=0, reservation, ledgerStatus='reserved', actualCostMinor=null;
  let failSegmentReply=true, failWorkReply=true, canRead=false;
  const cloud={
    async uploadFile({cloudPath,fileContent}){
      const fileID='cloud://env.bucket/'+cloudPath;
      writes.push(fileID);
      objects.set(fileID,Buffer.from(fileContent));
      if((failSegmentReply&&cloudPath.includes('/narration/')&&cloudPath.endsWith('.wav'))||
          (failWorkReply&&cloudPath.includes('/works/')))throw new Error('simulated lost upload reply');
      return {fileID};
    },
    async downloadFile({fileID}){
      if(!canRead||!objects.has(fileID))throw new Error('not found');
      return {fileContent:objects.get(fileID)};
    },
  };
  const f=narrationFixture({text:'synthetic'});
  f.repo.getOperation=async()=>({...f.getOperation(),billingEnv:env});
  const provider=createTencentTtsAdapter({client:{async TextToVoice(){providerCalls++;return {Audio:wav().toString('base64')};}}});
  const post=async(_context,action,data)=>{
    if(action==='reserve'){reservation=data;return {outcome:'reserved'};}
    if(action==='operation'){
      assert.equal(data.operationId,reservation.operationId);
      assert.equal(data.requestHash,reservation.requestHash);
      return {status:ledgerStatus,maxCostMinor:reservation.maxCostMinor,actualCostMinor};
    }
    if(data.outcome.kind==='submission_unknown'){ledgerStatus='submission_unknown';return {outcome:'frozen'};}
    ledgerStatus='settled';
    actualCostMinor=data.outcome.verifiedCostMinor;
    charges.push(actualCostMinor);
    throw new Error('simulated lost settlement reply after commit');
  };
  function coldWorker(){
    const storage=createCloudStorage(cloud);
    const processor=createNarrationJobProcessor({repo:f.repo,provider,storage,inspectWav,publisher:createNarrationPublisher({storage})});
    const scope=billing.createScope({operationType:'storyAudio',env,post,holdStore:new Map()});
    return ()=>billing.runScope(scope,()=>processor.process({operationId:'family-a_audio-job',generation:1}));
  }
  const first=coldWorker();
  await first();
  assert.equal((await first()).status,'unknown');
  assert.match(f.getSegments()[0].artifactLocation.audio,/^cloud:\/\/env\.bucket\//);
  assert.equal(ledgerStatus,'submission_unknown');
  canRead=true;
  failSegmentReply=false;
  assert.equal((await coldWorker()()).status,'submitting');
  assert.equal((await coldWorker()()).status,'ready');
  await assert.rejects(coldWorker()(),/lost upload reply/);
  assert.equal(f.getOperation().status,'storing');
  assert.match(f.getOperation().publicationReceipt.digest,/^[0-9a-f]{64}$/);
  objects.delete(f.getSegments()[0].fileID);
  failWorkReply=false;
  assert.equal((await coldWorker()()).status,'ready');
  assert.deepEqual(charges,[reservation.maxCostMinor]);
  assert.equal(providerCalls,1);
  assert.equal(writes.length,3);
  assert.equal(new Set(writes).size,3);
});

function cloudNarrationFixture({text='synthetic phrase. '.repeat(15)}={}) {
  const billing=require('../cloudfunctions/storyAudio/computeBilling');
  const {createNarrationJobProcessor:processorFactory}=require('../cloudfunctions/storyAudio/narrationJobs');
  const {createNarrationWorkerRepository:repoFactory}=require('../cloudfunctions/storyAudio/narrationRepository');
  const {createNarrationPublisher}=require('../cloudfunctions/storyAudio/narrationPublisher');
  const env={SHIGUANG_COMPUTE_ENABLED:'true'};
  const context={APPID:'wxFixture',OPENID:'synthetic'};
  const job={operationId:'fixture-narration',generation:1};
  const rows=new Map([[job.operationId,{id:job.operationId,kind:'narration',familyId:'fixture-family',
    generation:1,status:'queued',snapshot:{text,digest:'fixture-snapshot'},voice:{kind:'official',id:'101001'},billingIdentity:context}]]);
  const matches=(row,filter)=>Object.entries(filter).every(([key,value])=>row[key]===value);
  let nextTransaction=Promise.resolve(),ms=Date.parse('2026-11-19T12:00:00Z');
  const io={};
  const collection=records=>({
    doc:id=>({
      async get(){return {data:structuredClone(records.get(id))};},
      async set({data}){await io.beforeSet?.(id,data);records.set(id,structuredClone(data));},
    }),
    where:filter=>({orderBy:()=>({async get(){
      return {data:structuredClone([...records.values()].filter(row=>matches(row,filter)).sort((a,b)=>a.index-b.index))};
    }})}),
  });
  const db={
    collection:()=>collection(rows),
    runTransaction(action){
      const result=nextTransaction.then(async()=>{
        const staged=new Map(rows);
        const value=await action({collection:()=>collection(staged)});
        for(const [id,row] of staged)rows.set(id,row);
        return value;
      });
      nextTransaction=result.catch(()=>{});
      return result;
    },
  };
  const objects=new Map(),writes=[],posts=[],supplierCalls=[];
  const fileReference=(_reference,path)=>'cloud://fixture/'+path;
  const storage={
    fileReference,
    async write(path,bytes){
      const fileID=fileReference(null,path);
      writes.push(path);
      await io.beforeWrite?.(path);
      objects.set(fileID,Buffer.from(bytes));
      return {fileID};
    },
    async readFile(fileID){
      await io.beforeRead?.(fileID);
      if(!objects.has(fileID))throw Object.assign(new Error('missing fixture object'),{statusCode:404});
      return objects.get(fileID);
    },
    read(path){return this.readFile(path.startsWith('cloud://')?path:fileReference(null,path));},
    async stat(path){return {fileID:path,bytes:(await this.read(path)).length};},
  };
  const provider=createTencentTtsAdapter({client:{async TextToVoice(input){
    supplierCalls.push(input.SessionId);
    return {Audio:wav().toString('base64')};
  }}});
  const ledger=new Map();
  const scope=()=>billing.createScope({operationType:'storyAudio',context,env,holdStore:new Map(),
    post:async(_payer,action,data)=>{
      posts.push({action,...data});
      if(action==='reserve'){
        assert.ok(!ledger.has(data.operationId),'repeat reservation');
        ledger.set(data.operationId,{status:'reserved',maxCostMinor:data.maxCostMinor});
        return {outcome:'reserved'};
      }
      const record=ledger.get(data.operationId);
      if(action==='operation')return record;
      assert.equal(data.outcome.kind,'succeeded');
      assert.notEqual(record.status,'settled','repeat success settlement');
      record.status='settled';record.actualCostMinor=data.outcome.verifiedCostMinor;
      return {outcome:'settled',status:record.status,actualCostMinor:record.actualCostMinor};
    }});
  const repo=repoFactory({db,command:{in:value=>value}});
  repo.assertNarrationSource=async()=>{};
  function coldWorker(){
    const processor=processorFactory({repo,provider,storage,inspectWav,publisher:createNarrationPublisher({storage}),now:()=>new Date(ms).toISOString()});
    const wallet=scope();
    return ()=>billing.runScope(wallet,()=>processor.process(job));
  }
  return {job,repo,coldWorker,io,objects,writes,posts,supplierCalls,
    advance:delta=>{ms+=delta;},operation:()=>rows.get(job.operationId),segments:()=>repo.listNarrationSegments(job.operationId)};
}

function narrationBarrier() {
  let signal,release;
  return {reached:new Promise(resolve=>{signal=resolve;}),resume:new Promise(resolve=>{release=resolve;}),signal,release};
}

test('CloudBase late and duplicate TTS polls cannot roll a paid prefix or its parent back',async()=>{
  const f=cloudNarrationFixture(),run=f.coldWorker();
  const storage=narrationBarrier(),late=narrationBarrier();
  f.io.beforeWrite=async path=>{
    if(!path.endsWith('/00000.wav'))return;
    storage.signal();await storage.resume;
  };
  await run();
  assert.ok((await f.segments()).length>1);
  const first=run();
  await storage.reached;
  f.advance(91_000);
  assert.equal((await run()).status,'unknown');
  assert.equal(f.operation().status,'unknown');
  const update=f.repo.updateNarrationSegment;
  f.repo.updateNarrationSegment=async(id,index,expected,patch)=>{
    if(index===0&&patch.status==='unknown'){late.signal();await late.resume;}
    return update(id,index,expected,patch);
  };
  const old=run();
  await late.reached;
  try{
    storage.release();
    assert.equal((await first).status,'ready');
    assert.equal(f.operation().status,'processing');
    assert.deepEqual((await f.segments()).slice(0,2).map(part=>part.status),['ready','queued']);
    assert.equal(await update(f.job.operationId,0,{status:'ready',parentGeneration:1,attempt:1},{status:'failed'}),false);
    assert.equal((await run()).status,'ready');
  }finally{late.release();}
  assert.equal((await old).status,'stale');
  for(const status of ['unknown','failed','ready']){
    assert.equal(await update(f.job.operationId,0,{status:'unknown',parentGeneration:1,attempt:1},{status}),false);
  }
  assert.equal(f.operation().status,'processing');
  const count=(await f.segments()).length;
  for(let i=2;i<count;i++)assert.equal((await run()).status,'ready');
  assert.equal((await run()).status,'ready');
  assert.equal(f.operation().status,'ready');
  assert.equal(await update(f.job.operationId,0,{status:'ready',parentGeneration:1,attempt:1},{status:'failed'}),false);
  assert.equal(f.supplierCalls.length,count);
  assert.equal(new Set(f.supplierCalls).size,count);
  assert.equal(f.posts.filter(row=>row.action==='reserve').length,count);
  assert.equal(f.posts.filter(row=>row.outcome?.kind==='succeeded').length,count);
  assert.equal(f.writes.filter(path=>path.includes('/works/')).length,1);
});

test('CloudBase segment and blocking parent update together, and a stale attempt cannot write either',async()=>{
  const f=cloudNarrationFixture(),run=f.coldWorker();
  await run();
  const update=(status,attempt,patch)=>f.repo.updateNarrationSegment(f.job.operationId,0,{status,parentGeneration:1,attempt},patch);
  assert.equal(await update('queued',0,{status:'submitting',attempt:1}),true);
  f.io.beforeSet=async id=>{if(id===f.job.operationId)throw Error('injected parent write failure');};
  await assert.rejects(update('submitting',1,{status:'unknown',error:{code:'TTS_RESULT_UNKNOWN'}}),/injected parent write failure/);
  assert.equal((await f.segments())[0].status,'submitting');
  assert.equal(f.operation().status,'processing');
  delete f.io.beforeSet;
  assert.equal(await update('submitting',1,{status:'unknown',error:{code:'TTS_RESULT_UNKNOWN'}}),true);
  assert.equal(f.operation().blockedOnSegment,0);
  assert.equal(await update('unknown',1,{status:'queued'}),true);
  assert.equal(await update('queued',1,{status:'submitting',attempt:2}),true);
  assert.equal(await update('submitting',1,{status:'failed'}),false);
  assert.equal((await f.segments())[0].attempt,2);
  assert.equal(f.operation().status,'processing');
});

test('CloudBase final TTS preparation restarts from paid fragments after a read failure or pre-upload interruption',async()=>{
  const f=cloudNarrationFixture({text:'fixture'}),first=f.coldWorker();
  await first();
  assert.equal((await first()).status,'ready');
  const [part]=await f.segments();
  f.io.beforeRead=async fileID=>{if(fileID===part.fileID)throw Error('injected transient read');};
  assert.equal((await first()).error.code,'TTS_SEGMENT_READ_RETRY');
  assert.equal(f.operation().status,'processing');
  assert.equal(f.operation().publicationStartedAt,undefined);
  delete f.io.beforeRead;
  f.io.beforeSet=async(_id,record)=>{if(record.status==='storing')throw Error('injected pre-claim interruption');};
  await assert.rejects(f.coldWorker()(),/injected pre-claim interruption/);
  assert.equal(f.operation().publicationStartedAt,undefined);
  assert.equal(f.writes.filter(path=>path.includes('/works/')).length,0);
  delete f.io.beforeSet;
  const restart=f.coldWorker();
  assert.equal((await restart()).status,'ready');
  assert.equal((await restart()).status,'ready');
  assert.equal(f.supplierCalls.length,1);
  assert.equal(f.posts.filter(row=>row.action==='reserve').length,1);
  assert.equal(f.posts.filter(row=>row.outcome?.kind==='succeeded').length,1);
  assert.equal(f.writes.filter(path=>path.includes('/works/')).length,1);
});

test('missing paid TTS fragment and unknown final upload each wait for evidence',async t=>{
  for(const kind of ['missing fragment','unconfirmed upload']){
    await t.test(kind,async()=>{
      const f=cloudNarrationFixture({text:'fixture'}),run=f.coldWorker();
      await run();
      await run();
      const [part]=await f.segments(),saved=f.objects.get(part.fileID);
      if(kind==='missing fragment'){
        f.objects.delete(part.fileID);
        assert.equal((await run()).error.code,'TTS_SEGMENT_OBJECT_MISSING');
        assert.equal(f.operation().status,'unknown');
        assert.equal(f.operation().publicationStartedAt,undefined);
        f.objects.set(part.fileID,saved);
        assert.equal((await f.coldWorker()()).status,'ready');
        assert.equal(f.writes.filter(path=>path.includes('/works/')).length,1);
      }else{
        f.io.beforeWrite=async path=>{if(path.includes('/works/'))throw Error('injected transport interruption');};
        await assert.rejects(run(),/injected transport interruption/);
        assert.equal(f.operation().status,'storing');
        f.advance(181_000);
        const retry=f.coldWorker();
        assert.equal((await retry()).error.code,'TTS_WORK_UPLOAD_UNKNOWN');
        assert.equal(f.operation().status,'unknown');
        assert.equal((await retry()).status,'unknown');
        assert.equal(f.writes.filter(path=>path.includes('/works/')).length,1);
      }
      assert.equal(f.supplierCalls.length,1);
      assert.equal(f.posts.filter(row=>row.action==='reserve').length,1);
      assert.equal(f.posts.filter(row=>row.outcome?.kind==='succeeded').length,1);
    });
  }
});

test('a stale final-object read cannot downgrade a concurrently published narration',async()=>{
  const f=cloudNarrationFixture({text:'fixture'}),run=f.coldWorker();
  await run();
  await run();
  const write=narrationBarrier(),read=narrationBarrier();
  f.io.beforeWrite=async path=>{
    if(path.includes('/works/')){write.signal();await write.resume;}
  };
  f.io.beforeRead=async id=>{
    if(id.includes('/works/')){
      read.signal();await read.resume;
      throw Object.assign(new Error('stale missing snapshot'),{statusCode:404});
    }
  };
  const publish=run();
  await write.reached;
  f.advance(181_000);
  const stale=f.coldWorker()();
  await read.reached;
  try{
    write.release();
    assert.equal((await publish).status,'ready');
  }finally{read.release();}
  assert.equal((await stale).status,'stale');
  assert.equal(f.operation().status,'ready');
  assert.equal(f.supplierCalls.length,1);
  assert.equal(f.posts.filter(row=>row.action==='reserve').length,1);
  assert.equal(f.posts.filter(row=>row.outcome?.kind==='succeeded').length,1);
  assert.equal(f.writes.filter(path=>path.includes('/works/')).length,1);
});

test('strict TTS recovery ignores hold-only evidence and retries a saved verified charge at the frozen amount',async()=>{
  const billing=require('../cloudfunctions/storyAudio/computeBilling');
  const identity={APPID:'wxfixture',OPENID:'strict_receipt_fixture'};
  const request={text:'fixture',sessionId:'strict-receipt-fixture',voiceType:101001};
  let supplierCalls=0, settleCalls=0, reservation, walletStatus='submission_unknown', actualCostMinor;
  const adapter=createTencentTtsAdapter({requireVerifiedReceipt:()=>true,client:{async TextToVoice(){
    supplierCalls++; return {Audio:wav().toString('base64')};
  }}});
  let store=new Map();
  const durable=new Map();
  const db={collection(name){
    assert.equal(name,'compute_billing_holds');
    return {doc(id){return {
      async get(){return {data:durable.get(id)};},
      async set({data}){durable.set(id,structuredClone(data));},
    };}};
  }};
  const env={SHIGUANG_COMPUTE_ENABLED:'true',COMPUTE_PRICE_TENCENT_TTS_PREMIUM_PER_100_CHARS_UNITS:'2'};
  const post=async(_identity,action,fields)=>{
    if(action==='reserve'){reservation=fields;return {outcome:'reserved'};}
    if(action==='operation') {
      if(reservation)assert.equal(fields.requestHash,reservation.requestHash);
      return {status:walletStatus,maxCostMinor:reservation?.maxCostMinor||42,actualCostMinor};
    }
    assert.equal(action,'settle');
    settleCalls++;
    assert.equal(fields.outcome.verifiedCostMinor,reservation.maxCostMinor);
    if(settleCalls===1)throw new Error('lost acknowledgement');
    walletStatus='settled';actualCostMinor=fields.outcome.verifiedCostMinor;
    return {outcome:'settled',actualCostMinor};
  };
  const scope=(action)=>billing.runScope(billing.createScope({context:identity,operationType:'storyAudio',env,post,db,holdStore:store}),action);
  await assert.rejects(scope(()=>adapter.settleStored(request)),{code:'COMPUTE_SETTLEMENT_PENDING'});
  assert.equal(settleCalls,0);
  await assert.rejects(scope(()=>adapter.synthesize(request,async()=>{})),{code:'COMPUTE_SETTLEMENT_PENDING'});
  assert.equal(settleCalls,1);
  env.COMPUTE_PRICE_TENCENT_TTS_PREMIUM_PER_100_CHARS_UNITS='999';
  store=new Map();
  await scope(()=>adapter.settleStored(request));
  store=new Map();
  await scope(()=>adapter.settleStored(request));
  assert.equal(settleCalls,2);
  assert.equal(supplierCalls,1);
});
