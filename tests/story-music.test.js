const test=require('node:test');
const ledger=require('./helpers/computeWalletHarness').installComputeWalletForTests({operationType:'storyAudio'});
const assert=require('node:assert/strict');
const {createMusicService,safeAudioUrl,mp3Duration}=require('../cloudfunctions/storyAudio/music');
const {validateAudioModules,approveAudioModules}=require('../cloudfunctions/storyBooks/articleAudio');
const {digest}=require('../cloudfunctions/storyAudio/core');
const {subjectFor}=require('../cloudfunctions/storyAudio/computeGateway');
const liveMusicEnv={STORY_MUSIC_ENABLED:'true',STORY_MUSIC_302_KEY:'fixture'};
const blockId='block-'+'a'.repeat(64),ctx={familyId:'family-test',openid:'owner',appId:process.env.WECHAT_APP_ID||'wx1234testapp'};
const input={requestId:'audio-test123',storyId:'story-test',revisionId:'revision-test',chapterId:'chapter-test',blockId};
function setup(env={...liveMusicEnv,SHIGUANG_COMPUTE_ENABLED:'true',WECHAT_APP_ID:ctx.appId}){
 const records=new Map();let calls=0,downloads=0,failStore=false;
 const bytes=Buffer.alloc(417*40);for(let i=0;i<40;i++)bytes.writeUInt32BE(0xfffb9000,i*417);
 const revision={id:input.revisionId,storyId:input.storyId,draft:{title:'Title',chapters:[{id:input.chapterId,title:'Chapter',content:[{blockId,text:'Quiet rainy street'},{blockId:'block-'+'b'.repeat(64),text:'Other text'}]}]}};
 const repo={getOperation:async id=>records.get(id),getStory:async()=>({id:input.storyId,currentRevisionId:input.revisionId}),getRevision:async()=>revision,createOperation:async(id,op)=>{if(records.has(id))return false;records.set(id,structuredClone(op));return true;}};
 const workerRepo={assertNarrationSource:async()=>{},updateOperation:async(id,expected,patch)=>{const current=records.get(id);if(Object.entries(expected).some(([k,v])=>current[k]!==v))return false;records.set(id,{...current,...patch});return true;}};
 const service=createMusicService({repo,workerRepo,env,storage:{write:async()=>{if(failStore)throw Error('disk');return {fileID:'cloud://env/music.mp3'};}},fetchBytes:async(url,options)=>{
  if(options.body){calls++;const body=JSON.parse(options.body);assert.ok(body.prompt.includes('Quiet rainy street'));assert.ok(!body.prompt.includes('Other text'));assert.equal(body.lyrics,'[Intro]\n[Inst]\n[Outro]');assert.equal(body.aigc_watermark,undefined);return Buffer.from(JSON.stringify({data:{audio_url:'https://file.302.ai/music.mp3'}}));}
  downloads++;return bytes;
 }});
 return {service,repo,records,calls:()=>calls,downloads:()=>downloads,failStore:value=>{failStore=value;},bytes};
}
test('music snapshots one block and concurrent polls submit one paid request',async()=>{
 const f=setup(),{operation}=await f.service.create(ctx,input);
 await Promise.all([f.service.process(operation),f.service.process(operation)]);
 assert.equal(f.calls(),1);assert.equal((await f.repo.getOperation(operation.id)).status,'storing');
 await f.service.process(await f.repo.getOperation(operation.id));assert.equal((await f.repo.getOperation(operation.id)).status,'ready');
 assert.equal((await f.service.create(ctx,input)).operation.status,'ready');assert.equal(f.calls(),1);
});
test('failed audio storage retries download without paying again',async()=>{
 const f=setup(),{operation}=await f.service.create(ctx,input);f.failStore(true);
 const storing=await f.service.process(operation);assert.equal(storing.status,'storing');
 assert.equal((await f.service.process(storing)).status,'storing');f.failStore(false);
 assert.equal((await f.service.process(storing)).status,'ready');assert.equal(f.calls(),1);
});
test('legacy music with the live configuration keeps its original request, polling and provider contract',async()=>{
 const f=setup({...liveMusicEnv}),event={...input,scope:'chapter'};
 const created=(await f.service.create(ctx,event)).operation;
 assert.equal(created.id,ctx.familyId+'_'+input.requestId);
 const legacyFingerprint=digest({kind:'music',...input,scope:'chapter'});
 // Replay a row shaped like the deployed implementation, without frozen wallet identity.
 const {billingIdentity,billingRequired,...legacy}=created;
 f.records.set(created.id,{...legacy,fingerprint:legacyFingerprint,scope:'chapter'});
 assert.equal((await f.service.create(ctx,event)).operation.id,created.id);
 assert.equal(created.fingerprint,legacyFingerprint);
 assert.equal(created.scope,'chapter');
 await assert.rejects(f.service.create(ctx,{...input,scope:'invalid'}),{code:'INVALID_INPUT'});
 await Promise.all([f.service.process(legacy),f.service.process(legacy)]);
 let current=await f.repo.getOperation(created.id);
 assert.equal(current.status,'storing');
 assert.equal(f.calls(),1);
 assert.equal(f.downloads(),0);
 f.failStore(true);
 assert.equal((await f.service.process(current)).status,'storing');
 f.failStore(false);
 current=await f.service.process(current);
 assert.equal(current.status,'ready');
 assert.equal(current.work.fileID,'cloud://env/music.mp3');
 assert.equal((await f.service.process(current)).status,'ready');
 assert.equal(f.calls(),1);
 assert.deepEqual(ledger.posts,[]);
});

test('wallet-free legacy music cannot dispatch for an enrolled requester or a wallet-required operation',async()=>{
 const admitted={APPID:ctx.appId,OPENID:ctx.openid};
 const env={...liveMusicEnv,SHIGUANG_COMPUTE_ENABLED:'true'};
 const f=setup(env),created=(await f.service.create(ctx,input)).operation;
 assert.equal(created.billingRequired,true);
 delete env.SHIGUANG_COMPUTE_ENABLED;
 assert.equal((await f.service.process(created)).status,'queued');
 assert.equal(f.calls(),0);
 const historical={...created};
 delete historical.billingRequired;
 delete historical.billingIdentity;
 f.records.set(created.id,historical);
 env.SHIGUANG_AUDIO_CANARY_APP_ID=admitted.APPID;
 env.SHIGUANG_AUDIO_CANARY_SUBJECTS=subjectFor(admitted);
 const blocked=await f.service.process(historical);
 assert.equal(blocked.error.code,'LEGACY_AUDIO_UPGRADE_REQUIRED');
 assert.equal((await f.repo.getOperation(created.id)).status,'queued');
 assert.equal(f.calls(),0);
 assert.deepEqual(ledger.posts,[]);
});

test('audio downloads reject untrusted destinations and require real MP3 frames',()=>{
 for(const url of ['http://file.302.ai/a','https://localhost/a','https://evil.example/a','https://file.302.ai:8443/a','https://user@file.302.ai/a'])assert.throws(()=>safeAudioUrl(url));
 assert.throws(()=>mp3Duration(Buffer.from('not audio')));assert.ok(mp3Duration(setup().bytes)>1000);
});
test('new chapter audio cannot point at another owner or another source block',async()=>{
 const module={id:'audio-test123',operationId:'family_owner_audio-test123',afterBlockId:blockId,kind:'music'};
 const after={id:'chapter-test',content:[{blockId,text:'source'}],audioModules:[module]};validateAudioModules(after);
 const repo={get:async()=>({familyId:'family-other',storyId:'story-test',chapterId:'chapter-test',blockId,status:'ready',kind:'music',work:{fileID:'cloud://f'}})};
 await assert.rejects(()=>approveAudioModules(repo,{familyId:'family_owner'},'story-test',{content:[]},after));
});
