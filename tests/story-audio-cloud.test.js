const test = require('node:test');
const assert = require('node:assert/strict');
const {createStoryAudioRepository} = require('../cloudfunctions/storyAudio/repository');
const {createStoryAudioHandlers} = require('../cloudfunctions/storyAudio/flow');
const {beginAudioCleanup}=require('../cloudfunctions/storyAudio/cleanup');
const {credentialsFromEnv,tencentRegionFromEnv,createCloudStorage,createCloudAudioRuntime}=require('../cloudfunctions/storyAudio/cloudRuntime');
const {CORE_COLLECTIONS} = require('../cloudfunctions/ensureCloudCollections/bootstrap');

function fakeDatabase() {
  const tables = new Map();
  const table = name => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  };
  const target = {
    collection(name) {
      return {
        where(filter) {
          const matching = [...table(name).values()].filter(row =>
            Object.entries(filter).every(([key, value]) =>
              Array.isArray(value) ? value.includes(row[key]) : row[key] === value));
          return {orderBy(key, order) {
            const rows = matching.sort((a,b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (order === 'desc' ? -1 : 1));
            return {
              async get() { return {data: structuredClone(rows)}; },
              limit(count) {
                return {async get() { return {data: structuredClone(rows.slice(0,count))}; }};
              },
            };
          }};
        },
        doc(id) {
          return {
            async get() {
              if (!table(name).has(id)) throw new Error('document not found');
              return {data: structuredClone(table(name).get(id))};
            },
            async set({data}) { table(name).set(id, structuredClone(data)); },
          };
        },
      };
    },
  };
  return {
    ...target,
    async runTransaction(callback) { return callback(target); },
    seed(name,id,value) { table(name).set(id,structuredClone(value)); },
    read(name,id) { return table(name).get(id); },
  };
}

test('audio runtime prefers project-scoped Tencent credentials over injected platform credentials',()=>{
  const env={
    STORY_AUDIO_TENCENT_SECRET_ID:'dedicated-id',
    STORY_AUDIO_TENCENT_SECRET_KEY:'dedicated-key',
    STORY_AUDIO_TENCENT_REGION:'ap-shanghai',
    TENCENTCLOUD_SECRETID:'platform-id',
    TENCENTCLOUD_SECRETKEY:'platform-key',
    TENCENTCLOUD_SESSION_TOKEN:'platform-token',
    TENCENTCLOUD_REGION:'ap-beijing',
  };
  assert.deepEqual(credentialsFromEnv(env),{secretId:'dedicated-id',secretKey:'dedicated-key',token:''});
  assert.equal(tencentRegionFromEnv(env),'ap-shanghai');
});

test('enabled cloud runtime wires the real narration repository and processor at startup',()=>{
  const runtime=createCloudAudioRuntime({
    cloud:{},db:{command:{in:value=>value}},
    env:{STORY_AUDIO_TENCENT_SECRET_ID:'test-id',STORY_AUDIO_TENCENT_SECRET_KEY:'test-key'},
    client:{async TextToVoice(){throw new Error('Startup must not synthesize speech');}},
  });
  assert.equal(runtime.capabilityConfig.ttsEnabled,true);
  assert.equal(typeof runtime.processOperation,'function');
  assert.equal(typeof runtime.sweep,'function');
});

test('voice flags preserve the durable worker for existing tasks but cannot enable unpriced training',()=>{
  const runtime=createCloudAudioRuntime({
    cloud:{},db:{command:{in:value=>value}},
    env:{
      STORY_AUDIO_TENCENT_SECRET_ID:'test-id',STORY_AUDIO_TENCENT_SECRET_KEY:'test-key',
      STORY_AUDIO_VOICE_CLONE_ENABLED:'true',STORY_AUDIO_VOICE_ENROLLMENT_ENABLED:'true',
      STORY_AUDIO_VOICE_WORKER_ENABLED:'true',
    },
    client:{
      async TextToVoice(){},async GetTrainingText(){},async DetectEnvAndSoundQuality(){},
      async CreateVRSTask(){},async DescribeVRSTaskStatus(){},
    },
  });
  assert.equal(runtime.capabilityConfig.voiceEnrollmentEnabled,false);
  assert.equal(runtime.capabilityConfig.voiceCloneEnabled,false);
  assert.equal(runtime.capabilityConfig.voiceTrainingError.code,'VOICE_TRAINING_PRICE_NOT_CONFIGURED');
  assert.equal(runtime.capabilityConfig.voiceWorkerEnabled,true);
  assert.equal(typeof runtime.processVoiceProfile,'function');
});

test('cloud voice storage reads a private uploaded sample outside the current invocation once',async()=>{
  let downloads=0;
  const storage=createCloudStorage({
    async downloadFile({fileID}){downloads++;assert.equal(fileID,'cloud://env.voice-samples/private.wav');return {fileContent:Buffer.from('sample')};},
  });
  assert.deepEqual(await storage.stat('cloud://env.voice-samples/private.wav'),{bytes:6,fileID:'cloud://env.voice-samples/private.wav'});
  assert.equal((await storage.read('cloud://env.voice-samples/private.wav',{maxBytes:10})).toString(),'sample');
  assert.equal(downloads,1);
});

test('repository reads only family-owned stories and revisions', async () => {
  const db=fakeDatabase();
  db.seed('stories','family_owner_story-a',{id:'story-a',familyId:'family_owner'});
  db.seed('biography_drafts','family_owner_revision-a',{familyId:'family_owner',storyId:'story-a',revision:{id:'revision-a',storyId:'story-a'}});
  const repo=createStoryAudioRepository(db);
  assert.equal((await repo.getStory('family_owner','story-a')).id,'story-a');
  assert.equal((await repo.getRevision('family_owner','revision-a')).id,'revision-a');
  assert.equal(await repo.getStory('family_other','story-a'),undefined);
  assert.equal(await repo.getRevision('family_other','revision-a'),undefined);
});

test('operation creation is transactionally create-once', async () => {
  const db=fakeDatabase(), repo=createStoryAudioRepository(db);
  db.seed('stories','family_owner_story-a',{id:'story-a',familyId:'family_owner',currentRevisionId:'revision-a'});
  db.seed('biography_drafts','family_owner_revision-a',{familyId:'family_owner',revision:{id:'revision-a',storyId:'story-a'}});
  const operation={id:'family_owner_audio-request-1',familyId:'family_owner',storyId:'story-a',revisionId:'revision-a',fingerprint:'one'};
  assert.equal(await repo.createOperation(operation.id,operation),true);
  assert.equal(await repo.createOperation(operation.id,{...operation,fingerprint:'two'}),false);
  assert.equal(db.read('audio_operations',operation.id).fingerprint,'one');
});

test('canary TTS blocks a second HTTP request during a dispatch and leaves legacy transport intact',async()=>{
  const {readFileSync}=require('node:fs');
  const {createRequire}=require('node:module');
  const {runInNewContext}=require('node:vm');
  const runtimePath=require.resolve('../cloudfunctions/storyAudio/cloudRuntime');
  const localRequire=createRequire(runtimePath),module={exports:{}};
  const requests=[];
  let transport;
  class Agent {
    addRequest(request){requests.push(request);}
    destroy(){}
  }
  class TencentClient {
    constructor({profile}){this.agent=profile.httpProfile.agent;}
    async TextToVoice({redirect=false,sessionId}){
      const send=()=>this.agent?this.agent.addRequest(sessionId):requests.push(sessionId);
      send();
      if(redirect)send();
      return {Audio:'fixture'};
    }
  }
  runInNewContext(readFileSync(runtimePath,'utf8'),{module,require(name){
    if(name==='node:https')return {Agent};
    if(name==='tencentcloud-sdk-nodejs-tts')return {tts:{v20190823:{Client:TencentClient}}};
    if(name==='./tencentTts')return {createTencentTtsAdapter({client}){transport=client;return {};}};
    return localRequire(name);
  }});
  const db=fakeDatabase();
  db.command={in:value=>value};
  const createRuntime=canary=>module.exports.createCloudAudioRuntime({cloud:{},db,canary,env:{
    STORY_AUDIO_TENCENT_SECRET_ID:'fixture',STORY_AUDIO_TENCENT_SECRET_KEY:'fixture',
  }});
  createRuntime({});
  await assert.rejects(transport.TextToVoice({redirect:true,sessionId:'canary-redirect'}),error=>{
    assert.equal(error.code,'TTS_SECOND_HTTP_REQUEST_BLOCKED');
    assert.equal(error.definitelyNotSubmitted,undefined);
    assert.equal(error.billingDefinitelyNotCharged,undefined);
    return true;
  });
  assert.deepEqual(requests,['canary-redirect']);
  await transport.TextToVoice({sessionId:'canary-next'});
  assert.deepEqual(requests,['canary-redirect','canary-next']);
  createRuntime();
  await transport.TextToVoice({redirect:true,sessionId:'legacy'});
  assert.deepEqual(requests,['canary-redirect','canary-next','legacy','legacy']);
});

test('canary and legacy audio operations are separate for creation, polling, sweep and segment recovery', async () => {
  const {createNarrationWorkerRepository}=require('../cloudfunctions/storyAudio/narrationRepository');
  const db=fakeDatabase(), command={in:value=>value};
  const legacy=createStoryAudioRepository(db);
  const canary=createStoryAudioRepository(db,{canaryNarration:true});
  const legacyWorker=createNarrationWorkerRepository({db,command});
  const canaryWorker=createNarrationWorkerRepository({db,command,canaryNarration:true});
  const operation={id:'shared-id',kind:'narration',status:'queued',updatedAt:1,generation:1};
  const historical={...operation,id:'old-queued'};
  assert.equal(await legacy.createOperation(operation.id,operation),true);
  assert.equal(await legacy.createOperation(historical.id,historical),true);
  assert.equal(await canary.getOperation(operation.id),undefined);
  assert.equal(await canary.createOperation(operation.id,{...operation,updatedAt:2}),true);
  assert.equal(await canary.createOperation('canary-only',{...operation,id:'canary-only',updatedAt:3}),true);
  assert.equal(await legacy.getOperation('canary-only'),undefined);
  assert.equal(await canaryWorker.getOperation(historical.id),undefined);
  assert.equal(await legacyWorker.getOperation('canary-only'),undefined);
  assert.deepEqual((await legacyWorker.listRunnableNarrations({limit:10})).map(row=>row.id),['shared-id','old-queued']);
  assert.deepEqual((await canaryWorker.listRunnableNarrations({limit:10})).map(row=>row.id),['shared-id','canary-only']);

  assert.deepEqual(await Promise.all([legacyWorker,canaryWorker].map(worker =>
    worker.updateOperation(operation.id,{status:'queued'},{status:'processing'}))),[true,true]);
  const segment={id:'shared-id_segment_00000',kind:'narration_segment',parentOperationId:operation.id,index:0,digest:'fixture',status:'unknown',parentGeneration:1};
  assert.equal(await canaryWorker.initializeNarration(operation.id,{status:'processing'},{status:'unknown',blockedOnSegment:0},[segment]),true);
  assert.deepEqual(await legacyWorker.listNarrationSegments(operation.id),[]);
  assert.equal(await legacyWorker.updateNarrationSegment(operation.id,0,{status:'unknown',parentGeneration:1},{status:'ready'}),false);
  const restarted=createNarrationWorkerRepository({db,command,canaryNarration:true});
  assert.equal(await restarted.updateNarrationSegment(operation.id,0,{status:'unknown',parentGeneration:1},{status:'ready',updatedAt:4}),true);
  assert.equal((await restarted.listNarrationSegments(operation.id))[0].status,'ready');
  assert.equal((await canary.getOperation(operation.id)).updatedAt,4);
  assert.equal((await legacy.getOperation(operation.id)).updatedAt,1);
});

test('canary entry uses cloud identity, separates creation from dispatch, and never uses old jobs', async () => {
  const {createCanaryMain}=require('../cloudfunctions/storyAudio/canary');
  const {subjectFor}=require('../cloudfunctions/storyAudio/computeGateway');
  const db=fakeDatabase();
  db.command={in:value=>value};
  const collection='shared_wallet_narration_operations';
  const owner={APPID:'wxfixture',OPENID:'canary_owner'};
  const familyId='family_canary_owner';
  let wx={...owner,OPENID:'not_admitted'};
  const cloud={getWXContext:()=>wx};
  const env={
    SHIGUANG_AUDIO_CANARY_ENABLED:'true',SHIGUANG_COMPUTE_ENABLED:'true',
    SHIGUANG_AUDIO_CANARY_APP_ID:owner.APPID,SHIGUANG_AUDIO_CANARY_SUBJECTS:subjectFor(owner),
    PROTECTED_FAMILY_IDS:familyId,
    STORY_AUDIO_TENCENT_SECRET_ID:'fixture',STORY_AUDIO_TENCENT_SECRET_KEY:'fixture',
    COMPUTE_PRICE_TENCENT_TTS_PREMIUM_PER_100_CHARS_UNITS:'1',
  };
  let sdkCalls=0;
  const bridgeCalls=[];
  const control=(acceptNew,dispatch,settlement=true)=>db.seed(collection,'canary_control',{version:1,acceptNew,dispatch,settlement});
  const main=createCanaryMain({cloud,db,env,client:{async TextToVoice(){sdkCalls++;}},post:async (identity,action,fields)=>{
    assert.deepEqual(identity,owner);
    bridgeCalls.push([action,fields]);
    if(action==='balance')return {version:1,unit:'compute',availableMicros:2_000_000};
    if(action==='reserve'){
      control(false,false); // pause while the newly reserved bridge request is returning
      return {outcome:'reserved'};
    }
    if(action==='settle')return {outcome:'released'};
    throw new Error('unexpected bridge action');
  }});
  const story={id:'story-a',familyId,currentRevisionId:'revision-a'};
  const revision={id:'revision-a',storyId:story.id,draft:{title:'fixture',chapters:[{id:'chapter-a',title:'fixture',content:[{text:'fixture'}]}]}};
  db.seed('stories',familyId+'_story-a',story);
  db.seed('biography_drafts',familyId+'_revision-a',{familyId,revision});
  const request={requestId:'audio-canary-test',storyId:story.id,revisionId:revision.id,chapterId:'chapter-a',voice:{kind:'official',id:'101001'}};
  const oldId=familyId+'_'+request.requestId;
  db.seed('audio_operations',oldId,{kind:'narration',status:'queued'});
  assert.equal((await main({action:'create',...request,APPID:owner.APPID,OPENID:owner.OPENID})).code,'CANARY_NOT_ADMITTED');
  assert.deepEqual(bridgeCalls,[]);
  assert.equal((await main({Type:'Timer'})).code,'INVALID_ACTION');
  wx=owner;
  assert.equal((await main({action:'status',requestId:request.requestId})).code,'OPERATION_NOT_FOUND');
  assert.equal((await main({action:'create',...request})).code,'CANARY_TTS_NOT_OPEN');
  env.SHIGUANG_AUDIO_CANARY_ALLOW_SYNC_TTS='true'; // Exercise the disabled-by-default path using stubs only.
  assert.equal((await main({action:'create',...request})).code,'CANARY_RESET_PROTECTION_REQUIRED');
  db.seed(collection,'reset-protection-'+familyId,{familyId,kind:'reset-protection'});
  assert.equal((await main({action:'create',...request})).code,'CANARY_CREATE_PAUSED');
  control(true,false);
  delete env.SHIGUANG_COMPUTE_ENABLED;
  assert.equal((await main({action:'create',...request})).code,'CANARY_UNAVAILABLE');
  assert.equal(db.read(collection,'canary_'+oldId),undefined);
  assert.deepEqual(bridgeCalls,[]);
  assert.equal(sdkCalls,0);
  env.SHIGUANG_COMPUTE_ENABLED='true';
  assert.equal((await main({action:'create',...request,blockId:'block-'+'a'.repeat(64)})).code,'CANARY_NARRATION_ONLY');
  delete env.COMPUTE_PRICE_TENCENT_TTS_PREMIUM_PER_100_CHARS_UNITS;
  assert.equal((await main({action:'create',...request})).code,'PRICE_NOT_CONFIGURED');
  assert.deepEqual(bridgeCalls,[]);
  env.COMPUTE_PRICE_TENCENT_TTS_PREMIUM_PER_100_CHARS_UNITS='1';
  const created=await main({action:'create',...request});
  assert.equal(created.operation.id,'canary_'+oldId);
  assert.equal(db.read(collection,created.operation.id).billingIdentity.OPENID,owner.OPENID);
  control(false,false);
  assert.equal((await main({action:'create',...request})).operation.id,created.operation.id);
  assert.equal((await main({action:'create',...request,requestId:'audio-canary-later'})).code,'CANARY_CREATE_PAUSED');
  const status=()=>main({action:'status',requestId:request.requestId});
  const advance=()=>main({action:'advance',requestId:request.requestId});
  assert.equal((await status()).operation.status,'queued');
  control(false,false,false);
  assert.equal((await advance()).operation.status,'queued');
  control(false,false);
  assert.equal((await advance()).operation.status,'processing');
  assert.equal((await advance()).operation.status,'processing');
  assert.deepEqual(bridgeCalls.map(([action])=>action),['balance']);
  control(false,true);
  assert.equal((await advance()).operation.status,'failed');
  assert.deepEqual(bridgeCalls.map(([action])=>action),['balance','reserve','settle']);
  assert.equal(bridgeCalls[2][1].outcome.kind,'not_charged_failure');
  assert.equal(sdkCalls,0);
  assert.equal(db.read('audio_operations',oldId).status,'queued');
  wx={...owner,OPENID:'another_account'};
  assert.equal((await status()).code,'OPERATION_NOT_FOUND');
});

test('operation transaction rejects a revision changed after snapshot loading', async () => {
  const db=fakeDatabase(), repo=createStoryAudioRepository(db);
  db.seed('stories','family_owner_story-a',{id:'story-a',familyId:'family_owner',currentRevisionId:'revision-new'});
  db.seed('biography_drafts','family_owner_revision-a',{familyId:'family_owner',revision:{id:'revision-a',storyId:'story-a'}});
  await assert.rejects(repo.createOperation('family_owner_audio-request-2',{id:'family_owner_audio-request-2',familyId:'family_owner',storyId:'story-a',revisionId:'revision-a'}),error=>error.code==='REVISION_CHANGED');
  assert.equal(db.read('audio_operations','family_owner_audio-request-2'),undefined);
});

test('audio write transaction rejects a newly source-bound story before persisting paid intent',async()=>{
  const db=fakeDatabase(),repo=createStoryAudioRepository(db);
  db.seed('stories','family_owner_story-a',{id:'story-a',familyId:'family_owner',currentRevisionId:'revision-a',sourcePolicyRequired:true});
  db.seed('biography_drafts','family_owner_revision-a',{familyId:'family_owner',revision:{id:'revision-a',storyId:'story-a'}});
  await assert.rejects(repo.createOperation('family_owner_audio-restricted',{familyId:'family_owner',storyId:'story-a',revisionId:'revision-a'}),{code:'STORY_PROTOCOL_REQUIRED'});
  assert.equal(db.read('audio_operations','family_owner_audio-restricted'),undefined);
});

test('voice profile updates compare status and generation transactionally',async()=>{
  const db=fakeDatabase(),repo=createStoryAudioRepository(db);
  const profile={id:'voice-profile-a',familyId:'family_owner',ownerOpenid:'owner',status:'training',generation:1};
  assert.equal(await repo.createVoiceProfile('family_owner',profile.id,profile),true);
  assert.equal(await repo.updateVoiceProfile('family_owner',profile.id,{status:'training',generation:1},{status:'ready'}),true);
  assert.equal(await repo.updateVoiceProfile('family_owner',profile.id,{status:'training',generation:1},{providerVoiceId:'late'}),false);
  assert.equal(db.read('voice_profiles','family_owner_voice-profile-a').providerVoiceId,undefined);
});

for(const runtime of ['cloudfunctions/storyAudio','services/story-media-worker']){
  test(runtime+' validates authoritative narration sources and complete snapshots',async()=>{
    const {chapterSnapshot}=require('../cloudfunctions/storyAudio/core');
    const {createNarrationWorkerRepository}=require('../'+runtime+'/narrationRepository');
    const db=fakeDatabase(),familyId='family_owner';
    const story={id:'story-a',familyId,currentRevisionId:'revision-a'};
    const revision={id:'revision-a',storyId:story.id,draft:{title:'记忆',chapters:[{id:'chapter-a',title:'童年',content:[{text:'一起回家。'}]}]}};
    const record={familyId,revision};
    const operation={familyId,storyId:story.id,revisionId:revision.id,chapterId:'chapter-a'};
    operation.snapshot=chapterSnapshot({...operation,story,revision});
    db.seed('stories',familyId+'_story-a',story);
    db.seed('biography_drafts',familyId+'_revision-a',record);
    const repo=createNarrationWorkerRepository({db,command:{in:value=>value}});
    await repo.assertNarrationSource(operation);
    const altered=structuredClone(operation);altered.snapshot.text='伪造文字';
    await assert.rejects(repo.assertNarrationSource(altered),{code:'NARRATION_SOURCE_INVALID'});
    db.seed('stories',familyId+'_story-a',{...story,currentRevisionId:'revision-b'});
    db.seed('biography_drafts',familyId+'_revision-b',{familyId,revision:{...revision,id:'revision-b'}});
    await repo.assertNarrationSource(operation); // Ordinary edits preserve the queued snapshot.
    db.seed('biography_drafts',familyId+'_revision-b',{familyId,revision:{...revision,id:'revision-b',draft:{...revision.draft,provenanceVersion:1}}});
    await assert.rejects(repo.assertNarrationSource(operation),{code:'STORY_PROTOCOL_REQUIRED'});
    db.seed('stories',familyId+'_story-a',{...story,deletedAt:'now'});
    await assert.rejects(repo.assertNarrationSource(operation),{code:'NARRATION_SOURCE_INVALID'});
    db.seed('stories',familyId+'_story-a',story);
    db.seed('biography_drafts',familyId+'_revision-a',{...record,familyId:'family_foreign'});
    await assert.rejects(repo.assertNarrationSource(operation),{code:'NARRATION_SOURCE_INVALID'});
    const outage=createNarrationWorkerRepository({db:{runTransaction:async()=>{throw new Error('offline');}},command:{in:value=>value}});
    await assert.rejects(outage.assertNarrationSource(operation),/offline/);
    // Exercise the real worker -> repository -> authoritative document chain.
    db.seed('stories',familyId+'_story-a',{...story,sourcePolicyRequired:true});
    db.seed('biography_drafts',familyId+'_revision-a',record);
    const queued={...operation,id:'audio-source-check',status:'queued',generation:1};
    db.seed('audio_operations',queued.id,queued);
    let calls=0;
    const {createNarrationJobProcessor}=require('../'+runtime+'/narrationJobs');
    const processor=createNarrationJobProcessor({repo,provider:{async synthesize(){calls++;}},storage:{},inspectWav:()=>({})});
    assert.equal((await processor.process({operationId:queued.id,generation:1})).status,'cancelled');
    assert.equal(db.read('audio_operations',queued.id).status,'cancelled');
    assert.equal(calls,0);
  });
}

test('status requires server identity and does not reveal another requester operation', async () => {
  const operation={id:'family_owner_audio-request-1',familyId:'family_owner',requesterOpenid:'owner',storyId:'story-a',revisionId:'revision-a',chapterId:'chapter-a',status:'queued',createdAt:'now',updatedAt:'now',snapshot:{title:'章节',bookTitle:'书',digest:'abc'},voice:{kind:'official',id:'private-provider-id'}};
  const handlers=createStoryAudioHandlers({repo:{async getOperation(){return operation;}}});
  await assert.rejects(handlers.status({}, {requestId:'audio-request-1'}),error=>error.code==='AUTH_REQUIRED');
  await assert.rejects(handlers.status({familyId:'family_owner',openid:'other'},{requestId:'audio-request-1'}),error=>error.code==='OPERATION_NOT_FOUND');
  const result=await handlers.status({familyId:'family_owner',openid:'owner'},{requestId:'audio-request-1'});
  assert.deepEqual(result.operation.voice,{kind:'official'});
});

test('ready playback is signed only after the requester and completed work are rechecked',async()=>{
  const operation={id:'family_owner_audio-ready',familyId:'family_owner',requesterOpenid:'owner',storyId:'story-a',revisionId:'revision-a',chapterId:'chapter-a',status:'ready',createdAt:'now',updatedAt:'now',snapshot:{title:'章节',bookTitle:'书',digest:'abc'},voice:{kind:'official'},work:{text:'第一句',durationMs:900,synchronized:true,timeline:[{text:'第一句',start:0,end:3,beginMs:0,endMs:900}]}};
  const handlers=createStoryAudioHandlers({repo:{async getOperation(){return operation;},async signWork(){return 'https://signed.example/private.wav';}}});
  const result=await handlers.status({familyId:'family_owner',openid:'owner'},{requestId:'audio-ready'});
  assert.equal(result.operation.playback.audioUrl,'https://signed.example/private.wav');
  assert.equal(result.operation.playback.timeline[0].text,'第一句');
});

test('repository signs only the completed private audio file and never exposes its file id',async()=>{
  const db=fakeDatabase(),calls=[];
  const repo=createStoryAudioRepository(db,{async signFile(fileID){calls.push(fileID);return 'https://signed.example/final.wav';}});
  const signed=await repo.signWork({status:'ready',work:{fileID:'cloud://private/final.wav',format:'wav'}});
  assert.deepEqual(calls,['cloud://private/final.wav']);
  assert.deepEqual(signed,{audioUrl:'https://signed.example/final.wav'});
  await assert.rejects(repo.signWork({status:'processing',work:{fileID:'cloud://private/final.wav'}}),error=>error.code==='WORK_NOT_READY');
});

test('status advances queued work before returning the player contract',async()=>{
  let operation={id:'family_owner_audio-live',familyId:'family_owner',requesterOpenid:'owner',storyId:'story-a',revisionId:'revision-a',chapterId:'chapter-a',status:'queued',createdAt:'now',updatedAt:'now',snapshot:{title:'章节',bookTitle:'书',digest:'abc'},voice:{kind:'official'}};
  const repo={async getOperation(){return operation;},async signWork(){return {audioUrl:'https://signed.example/live.wav'};}};
  const handlers=createStoryAudioHandlers({repo,async processOperation(){operation={...operation,status:'ready',work:{fileID:'cloud://private/live.wav',format:'wav',text:'第一句',durationMs:900,synchronized:true,timeline:[{text:'第一句',start:0,end:3,beginMs:0,endMs:900}]}};return operation;}});
  const result=await handlers.status({familyId:'family_owner',openid:'owner'},{requestId:'audio-live'});
  assert.equal(result.operation.status,'ready');
  assert.equal(result.operation.playback.audioUrl,'https://signed.example/live.wav');
});

test('account cleanup fences audio work before clearing assets',async()=>{
  const steps=[];const epoch=await beginAudioCleanup({async bumpAudioEpoch(){steps.push('epoch');return 9;},async cancelAudioForFamily(_family,value){steps.push(`cancel:${value}`);},async disableVoicesForFamily(_family,value){steps.push(`voice:${value}`);}},'family_owner');
  assert.equal(epoch,9);assert.deepEqual(steps,['epoch','cancel:9','voice:9']);
});

test('audio collections are included in cloud bootstrap and deployment manifest', () => {
  for(const name of ['audio_operations','voice_profiles','audio_works'])assert.ok(CORE_COLLECTIONS.includes(name));
  const manifest=require('../deploy/wechat-cloud.manifest.json');
  assert.ok(manifest.cloudFunctions.storyAudio);
  for(const name of ['STORY_AUDIO_TENCENT_SECRET_ID','STORY_AUDIO_TENCENT_SECRET_KEY','STORY_AUDIO_TENCENT_REGION'])assert.ok(manifest.cloudFunctions.storyAudio.environmentVariables.includes(name));
  assert.deepEqual(Object.keys(manifest.collections).filter(name=>name.startsWith('audio_')).sort(),['audio_operations','audio_works']);
  assert.ok(manifest.collections.voice_profiles);
});

test('legacy direct and article calls use the cloud caller and preserve reads for an admitted account',async()=>{
  const fs=require('node:fs');
  const vm=require('node:vm');
  const {createRequire}=require('node:module');
  const {subjectFor}=require('../cloudfunctions/storyAudio/computeGateway');
  const path=require.resolve('../cloudfunctions/storyAudio/index.js');
  const localRequire=createRequire(path), db=fakeDatabase();
  db.command={in:value=>value};
  const admitted={APPID:'wxfixture',OPENID:'member'};
  let caller=admitted;
  const env={SHIGUANG_AUDIO_CANARY_APP_ID:admitted.APPID,SHIGUANG_AUDIO_CANARY_SUBJECTS:subjectFor(admitted)};
  const calls=[];
  const exports={};
  vm.runInNewContext(fs.readFileSync(path,'utf8'),{
    exports, process:{env}, console:{error(){}},
    require(name){
      if(name==='wx-server-sdk')return {init(){},database:()=>db,getWXContext:()=>caller};
      if(name==='./cloudRuntime')return {createCloudAudioRuntime:()=>({capabilityConfig:{},sweep:async()=>({})}),createCloudStorage:()=>({})};
      if(name==='./flow')return {createStoryAudioHandlers:()=>({
        create:async()=>{calls.push('create');return {operation:'new'};},
        status:async()=>{calls.push('status');return {operation:'unknown'};},
      })};
      return localRequire(name);
    }
  });
  for(const event of [{action:'create'},{action:'create',blockId:'block-fixture'},{action:'createMusic'},{action:'voicePrepare'}]){
    const result=await exports.main({...event,APPID:'wxother',OPENID:'outside',trial:false});
    assert.equal(result.code,'LEGACY_AUDIO_UPGRADE_REQUIRED');
    assert.match(result.message,/请升级/);
  }
  assert.deepEqual(calls,[]);
  assert.equal((await exports.main({action:'status'})).operation,'unknown');
  caller={...admitted,OPENID:'outside'};
  assert.equal((await exports.main({action:'create',OPENID:admitted.OPENID,trial:true})).operation,'new');
  assert.deepEqual(calls,['status','create']);
});

test('legacy consumer uses the persisted payer even without a client invocation',async()=>{
  const billing=require('../cloudfunctions/storyAudio/computeBilling');
  const {subjectFor}=require('../cloudfunctions/storyAudio/computeGateway');
  const {chapterSnapshot}=require('../cloudfunctions/storyAudio/core');
  const db=fakeDatabase();
  db.command={in:value=>value};
  const owner={APPID:'wxfixture',OPENID:'legacy_paid_fixture'};
  const familyId='family_'+owner.OPENID;
  const env={SHIGUANG_AUDIO_CANARY_APP_ID:owner.APPID,SHIGUANG_AUDIO_CANARY_SUBJECTS:subjectFor(owner),
    SHIGUANG_COMPUTE_ENABLED:'true',STORY_AUDIO_TENCENT_SECRET_ID:'fixture',STORY_AUDIO_TENCENT_SECRET_KEY:'fixture'};
  const story={id:'story-fixture',familyId,currentRevisionId:'revision-fixture'};
  const revision={id:story.currentRevisionId,storyId:story.id,draft:{title:'fixture',chapters:[{id:'chapter-fixture',title:'fixture',content:[{text:'fixture'}]}]}};
  db.seed('stories',familyId+'_'+story.id,story);
  db.seed('biography_drafts',familyId+'_'+revision.id,{familyId,revision});
  const operation={id:'fixture-old-op',familyId,storyId:story.id,revisionId:revision.id,chapterId:'chapter-fixture',kind:'narration',
    requesterOpenid:owner.OPENID,billingIdentity:owner,voice:{kind:'official',id:'101001'},generation:1,status:'queued',updatedAt:'now'};
  operation.snapshot=chapterSnapshot({...operation,story,revision});
  db.seed('audio_operations',operation.id,operation);
  let supplierCalls=0,ledgerCalls=0;
  const runtime=createCloudAudioRuntime({cloud:{},db,env,client:{async TextToVoice(){supplierCalls++;}}});
  const scope=billing.createScope({env,post:async()=>{ledgerCalls++;throw new Error('unexpected billing');}});
  await billing.runScope(scope,()=>runtime.sweep());
  const read=await billing.runScope(scope,()=>runtime.processOperation(operation));
  assert.equal(read.status,'queued');
  assert.equal(db.read('audio_operations',operation.id+'_segment_00000'),undefined);
  env.SHIGUANG_AUDIO_CANARY_LEGACY_RECOVERY_ENABLED='true';
  await billing.runScope(scope,()=>runtime.sweep());
  const status=await billing.runScope(scope,()=>runtime.processOperation(operation));
  assert.equal(status.error.code,'LEGACY_AUDIO_UPGRADE_REQUIRED');
  assert.equal(db.read('audio_operations',operation.id+'_segment_00000').status,'queued');
  assert.equal(supplierCalls,0);
  assert.equal(ledgerCalls,0);
});

test('authorized paid canary consumes one wallet reservation and returns the original playable result',async()=>{
  const {createCanaryMain}=require('../cloudfunctions/storyAudio/canary');
  const {subjectFor}=require('../cloudfunctions/storyAudio/computeGateway');
  const db=fakeDatabase();
  db.command={in:value=>value};
  const owner={APPID:'wxfixture',OPENID:'paid_canary_fixture'};
  let caller=owner;
  const familyId='family_'+owner.OPENID, collection='shared_wallet_narration_operations';
  const env={
    SHIGUANG_AUDIO_CANARY_ENABLED:'true',SHIGUANG_AUDIO_CANARY_ALLOW_SYNC_TTS:'true',SHIGUANG_COMPUTE_ENABLED:'true',
    SHIGUANG_AUDIO_CANARY_APP_ID:owner.APPID,SHIGUANG_AUDIO_CANARY_SUBJECTS:subjectFor(owner),
    STORY_AUDIO_TENCENT_SECRET_ID:'fixture',STORY_AUDIO_TENCENT_SECRET_KEY:'fixture',
    COMPUTE_PRICE_TENCENT_TTS_PREMIUM_PER_100_CHARS_UNITS:'1',
  };
  db.seed(collection,'canary_control',{version:1,acceptNew:true,dispatch:true,settlement:true});
  db.seed(collection,'reset-protection-'+familyId,{familyId,kind:'reset-protection'});
  const story={id:'story-a',familyId,currentRevisionId:'revision-a'};
  const revision={id:'revision-a',storyId:story.id,draft:{title:'fixture',chapters:[{id:'chapter-a',title:'fixture',content:[{text:'fixture'}]}]}};
  db.seed('stories',familyId+'_story-a',story);
  db.seed('biography_drafts',familyId+'_revision-a',{familyId,revision});
  const files=new Map();
  const cloud={
    getWXContext:()=>caller,
    async uploadFile({cloudPath,fileContent}) {
      assert.ok(cloudPath.startsWith('story-audio-canary/'));
      const fileID='cloud://fixture/'+cloudPath;
      files.set(fileID,Buffer.from(fileContent));
      return {fileID};
    },
    async downloadFile({fileID}) {return {fileContent:files.get(fileID)};},
    async getTempFileURL({fileList}) {
      const {fileID}=fileList[0];
      assert.ok(files.has(fileID));
      return {fileList:[{fileID,tempFileURL:'https://signed.invalid/fixture.wav'}]};
    },
  };
  const wav=Buffer.alloc(44+3200);
  wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);
  wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
  let holds=0,charged=0,supplierCalls=0,operationId,stage='new';
  const main=createCanaryMain({cloud,db,env,client:{async TextToVoice(){supplierCalls++;return {Audio:wav.toString('base64')};}},
    post:async(identity,action,fields)=>{
      assert.deepEqual(identity,owner);
      if(action==='balance')return {version:1,unit:'compute',availableMicros:2_000_000};
      if(action==='reserve'){
        assert.equal(stage,'new');
        operationId=fields.operationId;holds=fields.maxCostMinor;stage='reserved';
        return {outcome:'reserved'};
      }
      assert.equal(action,'settle');
      assert.equal(fields.operationId,operationId);
      assert.equal(stage,'reserved');
      assert.equal(fields.outcome.kind,'succeeded');
      charged=fields.outcome.verifiedCostMinor;
      assert.equal(charged,holds);
      stage='settled';
      return {outcome:'settled',actualCostMinor:charged};
    }
  });
  const requestId='audio-canary-v1-paid-fixture';
  const request={requestId,storyId:story.id,revisionId:revision.id,chapterId:'chapter-a',voice:{kind:'official',id:'101001'}};
  assert.equal((await main({action:'create',...request})).operation.status,'queued');
  const status=(action='status')=>main({action,requestId});
  assert.equal((await status()).operation.status,'queued');
  assert.equal((await status('advance')).operation.status,'processing');
  await status('advance');
  const ready=(await status('advance')).operation;
  assert.equal(ready.status,'ready');
  assert.equal(ready.playback.audioUrl,'https://signed.invalid/fixture.wav');
  assert.equal((await status('advance')).operation.id,ready.id);
  assert.equal(supplierCalls,1);
  assert.ok(charged>0);
  assert.equal(stage,'settled');
  caller={...owner,OPENID:'another-account'};
  assert.equal((await status('advance')).code,'OPERATION_NOT_FOUND');
});
