const test = require('node:test');
const assert = require('node:assert/strict');
const asr = require('../cloudfunctions/organizeMemory/computeBilling');
const narrationBilling = require('../cloudfunctions/storyAudio/computeBilling');
const {createTencentTtsAdapter} = require('../cloudfunctions/storyAudio/tencentTts');

const endpoint = 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/';
const asrInput = {method:'POST',body:'{}',headers:{'X-Api-Resource-Id':'volc.seedasr.auc'}};
const complete = () => ({ok:true,status:200,headers:{get:key=>key.toLowerCase()==='x-api-status-code'?'20000000':null},
  json:async()=>({audio_info:{duration_ms:500}})});
const context = {APPID:'wxReview',OPENID:'synthetic'};
const env = {SHIGUANG_COMPUTE_ENABLED:'true'};
function wav() {
  const bytes=Buffer.alloc(44+3200);
  bytes.write('RIFF',0);bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(16000,24);bytes.writeUInt32LE(32000,28);bytes.writeUInt16LE(2,32);
  bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(3200,40);
  return bytes;
}

test('committed ASR reserve with lost reply can dispatch once via the same durable claim', async()=>{
  let reserved, dispatched = false, supplierCalls=0;
  const posts=[];
  const seed={operationType:'organizeMemory',requestId:'review-reserve-recovery',context,env,
    post:async(_context,action,fields)=>{
      posts.push({action,...fields});
      if(action==='settle')return {outcome:'frozen'};
      if(!reserved){
        reserved=fields;
        throw new Error('reply lost after reserve committed');
      }
      assert.equal(fields.operationId,reserved.operationId);
      assert.equal(fields.requestHash,reserved.requestHash);
      return {outcome:'replayed',status:'reserved'};
    }};
  const fetch=asr.instrumentFetch(async()=>{supplierCalls++;return complete();});
  const opts={...asrInput,beforeDispatch:async()=>{
    if(dispatched)return false;
    dispatched=true;
    return true;
  }};
  const run=()=>asr.runScope(asr.createScope({...seed,holdStore:new Map()}),()=>fetch(endpoint+'submit',opts));
  await assert.rejects(run(),{code:'COMPUTE_UNAVAILABLE'});
  assert.equal(supplierCalls,0);
  const concurrent=await Promise.allSettled([run(),run()]);
  assert.equal(concurrent.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(supplierCalls,1);
  assert.equal(posts.filter(post=>post.action==='settle').length,0);
});

test('completed ASR on a cold instance recovers the original hold without a local receipt', async()=>{
  const events=[];
  const seed={operationType:'organizeMemory',requestId:'review-cold-recovery',context,env,
    db:{collection:()=>({doc:()=>({set:async()=>{throw Error('receipt write outage');},get:async()=>{throw Error('receipt missing');}})})},
    post:async(_context,action,fields)=>{
      events.push({action,...fields});
      return {outcome:action==='reserve'?'reserved':fields.outcome.kind==='succeeded'?'settled':'frozen'};
    }};
  let submits=0;
  const fetch=asr.instrumentFetch(async url=>{
    if(url.endsWith('/submit')){submits++;throw Error('provider response lost');}
    return complete();
  });
  const run=fn=>asr.runScope(asr.createScope({...seed,holdStore:new Map()}),fn);
  await assert.rejects(run(()=>fetch(endpoint+'submit',{...asrInput,beforeDispatch:()=>true})),/provider response lost/);
  await run(async()=>{
    const result=await fetch(endpoint+'query',{...asrInput,asrTask:{phase:'dispatching',pricing:{ratePerMinute:0.027,reserveMinutes:10}}});
    await result.json();
    assert.equal(result.billingState.phase,'settled');
  });
  assert.equal(submits,1);
  assert.equal(new Set(events.map(event=>event.operationId)).size,1);
  assert.deepEqual(events.map(event=>event.outcome?.kind||event.action),['reserve','submission_unknown','succeeded']);
  assert.equal(events.at(-1).outcome.verifiedCostMinor,113);
});

test('stored TTS retries use the original amount after restart and reject a released receipt', async()=>{
  const rate={...env}, events=[];
  let savedReservation,ledgerStatus='reserved',calls=0,stored=0;
  const seed={operationType:'storyAudio',context,env:rate,
    post:async(_context,action,fields)=>{
      events.push({action,...fields});
      if(action==='reserve'){
        savedReservation=fields;
        return {outcome:'reserved'};
      }
      if(action==='operation') {
        assert.equal(fields.operationId,savedReservation.operationId);
        assert.equal(fields.requestHash,savedReservation.requestHash);
        return {status:ledgerStatus,maxCostMinor:savedReservation.maxCostMinor,
          actualCostMinor:ledgerStatus==='settled'?savedReservation.maxCostMinor:ledgerStatus==='released'?0:null};
      }
      const tries=events.filter(event=>event.action==='settle').length;
      if(tries===1)throw Error('settlement reply lost');
      if(ledgerStatus==='released')return {outcome:'already_final',status:'released',actualCostMinor:0};
      ledgerStatus='settled';
      return {outcome:'settled',status:'settled',actualCostMinor:fields.outcome.verifiedCostMinor};
    }};
  const provider=createTencentTtsAdapter({client:{async TextToVoice(){calls++;return {Audio:wav().toString('base64')};}}});
  const args={text:'a'.repeat(100),sessionId:'review-tts-frozen-rate',voiceType:101001};
  const run=fn=>narrationBilling.runScope(narrationBilling.createScope({...seed,holdStore:new Map()}),fn);
  await assert.rejects(run(()=>provider.synthesize(args,async()=>{stored++;})),{code:'COMPUTE_SETTLEMENT_PENDING'});
  rate.COMPUTE_PRICE_TENCENT_TTS_PREMIUM_PER_100_CHARS_UNITS='0.003';
  await run(()=>provider.settleStored(args));
  await run(()=>provider.settleStored(args));
  assert.deepEqual(events.filter(event=>event.action==='settle').map(event=>event.outcome.verifiedCostMinor),[3000,3000]);
  ledgerStatus='released';
  await assert.rejects(run(()=>provider.settleStored(args)),{code:'COMPUTE_SETTLEMENT_PENDING'});
  assert.deepEqual([calls,stored],[1,1]);
});

test('existing detected voice profile cannot submit training without a trusted quote', async()=>{
  const {createVoiceJobProcessor}=require('../cloudfunctions/storyAudio/voiceJobs');
  let calls=0;
  let profile={id:'voice-test',familyId:'family-test',generation:1,status:'detected',voiceGender:1,providerAudioId:'mock',inspection:{sampleRate:24000}};
  const processor=createVoiceJobProcessor({
    repo:{getVoiceProfile:async()=>profile,updateVoiceProfile:async(_family,_id,_expected,patch)=>{profile={...profile,...patch};return true;}},
    provider:{create:async()=>{calls++;return {taskId:'mock'};}},
    storage:{},inspectWav:()=>null,
  });
  const result=await processor.process({familyId:profile.familyId,profileId:profile.id,generation:1});
  assert.equal(calls,0);
  assert.equal(result.error.code,'VOICE_TRAINING_PRICE_NOT_CONFIGURED');
});
