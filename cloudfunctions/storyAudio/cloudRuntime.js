const {Agent}=require('node:https');
const billing=require('./computeBilling');
const {rolloutSubject,assertLegacyAudioDispatch}=require('./audioRollout');
const {capabilityConfigFromEnv}=require('./capabilities');
const {createNarrationJobProcessor}=require('./narrationJobs');
const {createNarrationPublisher}=require('./narrationPublisher');
const {createNarrationWorkerRepository}=require('./narrationRepository');
const {createTencentTtsAdapter}=require('./tencentTts');
const {inspectWav}=require('./wav');
const {createTencentVoiceAdapter}=require('./tencentVoice');
const {createVoiceJobProcessor,TRAINING_PRICE_MISSING}=require('./voiceJobs');
const {createVoiceWorkerRepository}=require('./voiceRepository');
const {inspectWav:inspectVoiceWav}=require('./inspectWav');

const DEFAULT_VOICES=[{id:'101001',label:'温柔女声'},{id:'101002',label:'清晰女声'}];
const clean=value=>typeof value==='string'&&value.trim()?value.trim():'';
const credentialsFromEnv=env=>{
  const dedicated={
    secretId:clean(env.STORY_AUDIO_TENCENT_SECRET_ID),
    secretKey:clean(env.STORY_AUDIO_TENCENT_SECRET_KEY),
    token:clean(env.STORY_AUDIO_TENCENT_SESSION_TOKEN),
  };
  if(dedicated.secretId&&dedicated.secretKey)return dedicated;
  return {
    secretId:clean(env.TENCENTCLOUD_SECRET_ID)||clean(env.TENCENTCLOUD_SECRETID),
    secretKey:clean(env.TENCENTCLOUD_SECRET_KEY)||clean(env.TENCENTCLOUD_SECRETKEY),
    token:clean(env.TENCENTCLOUD_SESSION_TOKEN)||clean(env.TENCENTCLOUD_SESSIONTOKEN),
  };
};
const tencentRegionFromEnv=env=>clean(env.STORY_AUDIO_TENCENT_REGION)||clean(env.TENCENTCLOUD_REGION)||'ap-guangzhou';

function runtimeCapabilityConfig(env=process.env) {
  const credentials=credentialsFromEnv(env),credentialReady=Boolean(credentials.secretId&&credentials.secretKey);
  const defaults=credentialReady?{
    STORY_AUDIO_PRICING_VERSION:'tencent-tts-standard-v1',
    STORY_AUDIO_TTS_ENABLED:'true',STORY_AUDIO_TIMESTAMPS_ENABLED:'true',STORY_AUDIO_SUBMISSION_ENABLED:'true',
    STORY_AUDIO_OFFICIAL_VOICES:JSON.stringify(DEFAULT_VOICES),STORY_AUDIO_OFFICIAL_VOICE_IDS:DEFAULT_VOICES.map(item=>item.id).join(','),
  }:{};
  const requested=capabilityConfigFromEnv({...defaults,...env});
  const config={...requested,voiceEnrollmentEnabled:false,voiceCloneEnabled:false,voiceTrainingError:TRAINING_PRICE_MISSING};
  if(!credentialReady)return {...config,voiceWorkerEnabled:false,ttsEnabled:false,timestampsEnabled:false,submissionEnabled:false,officialVoices:[],officialVoiceIds:[],pricingVersion:null};
  if(!config.ttsEnabled)return {...config,timestampsEnabled:false,submissionEnabled:false};
  return config;
}

class SingleTtsRequestAgent extends Agent {
  addRequest(request, options) {
    // The pinned SDK reuses this agent when its transport follows a redirect.
    if(this.started)throw Object.assign(new Error('A second TTS HTTP request was blocked'),{code:'TTS_SECOND_HTTP_REQUEST_BLOCKED'});
    this.started=true;
    super.addRequest(request, options);
  }
}

function createTencentClient(env=process.env,{limitTtsToSingleRequest=false}={}) {
  const credential=credentialsFromEnv(env);
  if(!credential.secretId||!credential.secretKey)throw new Error('TENCENT_RUNTIME_CREDENTIALS_UNAVAILABLE');
  const {Client}=require('tencentcloud-sdk-nodejs-tts').tts.v20190823;
  const makeClient=agent=>new Client({
    credential,region:tencentRegionFromEnv(env),
    profile:{httpProfile:{endpoint:'tts.tencentcloudapi.com',reqTimeout:15,agent}},
  });
  const client=makeClient();
  const call=name=>async input=>{
    const agent=limitTtsToSingleRequest&&name==='TextToVoice'?new SingleTtsRequestAgent({keepAlive:false}):undefined;
    try{return await (agent?makeClient(agent):client)[name](input);}
    catch(error){
      if(name==='TextToVoice' && /^(AuthFailure|UnauthorizedOperation|InvalidParameter)(?:\.|$)/.test(String(error?.code||''))){
        error.definitelyNotSubmitted=true;
        error.billingDefinitelyNotCharged=true;
      }
      throw error;
    }
    finally{agent?.destroy();}
  };
  return {
    TextToVoice:call('TextToVoice'),GetTrainingText:call('GetTrainingText'),
    DetectEnvAndSoundQuality:call('DetectEnvAndSoundQuality'),CreateVRSTask:call('CreateVRSTask'),
    DescribeVRSTaskStatus:call('DescribeVRSTaskStatus'),
  };
}

function createCloudStorage(cloud) {
  const invocationCache=new Map();
  const loadFile=async fileID=>{
    const cached=invocationCache.get(fileID);
    if(cached)return cached;
    if(typeof fileID!=='string'||!fileID.startsWith('cloud://')||typeof cloud.downloadFile!=='function')throw new Error('not found');
    const result=await cloud.downloadFile({fileID}),buffer=Buffer.from(result.fileContent||[]);
    if(!buffer.length)throw new Error('not found');
    const item={buffer,fileID};invocationCache.set(fileID,item);return item;
  };
  return {
    fileReference(reference, path){
      const bucket=/^(cloud:\/\/[^/]+)\//.exec(reference)?.[1];
      if(!bucket)throw new Error('TTS_STORAGE_REFERENCE_INVALID');
      return `${bucket}/${path}`;
    },
    async write(path,value,{contentType}={}){
      const buffer=Buffer.from(value),result=await cloud.uploadFile({cloudPath:path,fileContent:buffer});
      invocationCache.set(path,{buffer,fileID:result.fileID});
      return {fileID:result.fileID,bytes:buffer.length,contentType};
    },
    async read(path,{maxBytes=Infinity}={}){const item=invocationCache.get(path)||await loadFile(path);if(item.buffer.length>maxBytes)throw new Error('FILE_TOO_LARGE');return item.buffer;},
    async stat(path){const item=invocationCache.get(path)||await loadFile(path);return {bytes:item.buffer.length,fileID:item.fileID};},
    async readFile(fileID,{maxBytes=Infinity}={}){const item=await loadFile(fileID);if(item.buffer.length>maxBytes)throw new Error('FILE_TOO_LARGE');return item.buffer;},
    async remove(fileID){if(typeof cloud.deleteFile!=='function')throw new Error('VOICE_STORAGE_DELETE_UNAVAILABLE');await cloud.deleteFile({fileList:[fileID]});invocationCache.delete(fileID);},
  };
}

function createCloudAudioRuntime({cloud,db,env=process.env,client,canary}={}) {
  const capabilityConfig=runtimeCapabilityConfig(env),storage=createCloudStorage(cloud);
  if(canary)capabilityConfig.voiceWorkerEnabled=false;
  const runtimeClient=(capabilityConfig.ttsEnabled||capabilityConfig.voiceWorkerEnabled)
    ?(client||createTencentClient(env,{limitTtsToSingleRequest:Boolean(canary)})):undefined;
  const narrationRepo=capabilityConfig.ttsEnabled?createNarrationWorkerRepository({db,command:db.command,canaryNarration:Boolean(canary)}):undefined;
  const narrationProcessor=narrationRepo?createNarrationJobProcessor({
    repo:narrationRepo,provider:createTencentTtsAdapter({client:runtimeClient,
      assertDispatch:canary?.assertDispatch||(()=>assertLegacyAudioDispatch(billing.currentScope()?.context,env)),
      requireVerifiedReceipt:()=>Boolean(canary)||rolloutSubject(billing.currentScope()?.context,env),
    }),storage,
    publisher:createNarrationPublisher({storage}),inspectWav,
  }):undefined;
  const voiceRepo=capabilityConfig.voiceWorkerEnabled?createVoiceWorkerRepository({db,command:db.command}):undefined;
  const voiceProcessor=voiceRepo?createVoiceJobProcessor({
    repo:voiceRepo,provider:createTencentVoiceAdapter({client:runtimeClient}),storage,inspectWav:inspectVoiceWav,
  }):undefined;
  async function processOperation(operation){
    if(!narrationProcessor||!operation||!['queued','processing','storing','unknown'].includes(operation.status))return operation;
    if(!canary&&rolloutSubject(operation.billingIdentity||{
      APPID:env.SHIGUANG_AUDIO_CANARY_APP_ID,OPENID:operation.requesterOpenid,
    },env)&&env.SHIGUANG_AUDIO_CANARY_LEGACY_RECOVERY_ENABLED!=='true'){
      return operation;
    }
    const result=await narrationProcessor.process({operationId:operation.id,generation:operation.generation});
    const current=await narrationRepo.getOperation(operation.id);
    return result?.error?.code==='LEGACY_AUDIO_UPGRADE_REQUIRED'&&current
      ? {...current,error:result.error}:current;
  }
  async function processVoiceProfile(profile){
    if(!voiceProcessor||!profile)return profile;
    const job={familyId:profile.familyId,profileId:profile.id,generation:profile.generation};
    if(['deleting','deletion_pending_provider','deletion_pending_sample'].includes(profile.status))return voiceProcessor.cleanup(job);
    return voiceProcessor.process(job);
  }
  async function sweep(){
    if(voiceRepo){
      const [profile]=await voiceRepo.listRunnableVoiceProfiles({limit:1});
      if(profile){const result=await processVoiceProfile(profile);return {processed:true,kind:'voice',id:profile.id,status:result?.status};}
    }
    if(narrationRepo){
      const [operation]=await narrationRepo.listRunnableNarrations({limit:1});
      if(operation){const result=await processOperation(operation);return {processed:true,kind:'narration',id:operation.id,status:result?.status};}
    }
    return {processed:false};
  }
  return {capabilityConfig,processOperation,processVoiceProfile,sweep};
}

module.exports={DEFAULT_VOICES,credentialsFromEnv,tencentRegionFromEnv,runtimeCapabilityConfig,createCloudStorage,createCloudAudioRuntime};
