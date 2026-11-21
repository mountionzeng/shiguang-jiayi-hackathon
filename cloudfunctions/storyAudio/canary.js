const {StoryAudioError}=require('./core');
const {createStoryAudioHandlers}=require('./flow');
const {audioOperationCollection,createStoryAudioRepository}=require('./repository');
const {createCloudAudioRuntime}=require('./cloudRuntime');
const {resolveStoryAudioIdentity,fallbackFamilyId}=require('./identity');
const {postCanaryCompute}=require('./computeGateway');
const {rolloutSubject}=require('./audioRollout');
const billing=require('./computeBilling');

const deny=(code,message)=>{throw new StoryAudioError(code,message);};

function canaryMember(wx,familyId,env=process.env) {
  return rolloutSubject(wx,env)&&familyId===fallbackFamilyId(wx.OPENID);
}

async function protectedCanaryFamily(db,familyId) {
  try {
    const {data}=await db.collection(audioOperationCollection(true)).doc('reset-protection-'+familyId).get();
    return data?.familyId===familyId && data.kind==='reset-protection';
  } catch {
    return false;
  }
}

function createCanaryMain({cloud,db,env=process.env,client,post=postCanaryCompute}) {
  const syncTtsApproved=()=>env.SHIGUANG_AUDIO_CANARY_ALLOW_SYNC_TTS==='true';
  const hasExplicitQuote=()=>{
    const value=env.COMPUTE_PRICE_TENCENT_TTS_PREMIUM_PER_100_CHARS_UNITS;
    return typeof value==='string'&&value.trim()!==''&&Number.isFinite(Number(value))&&Number(value)>0;
  };
  const canary={
    assertCreate:async ctx=>{
      if(!canaryMember(ctx.wx,ctx.familyId,env))deny('CANARY_NOT_ADMITTED','此账号未开放共享算力朗读灰度');
      if(!syncTtsApproved())deny('CANARY_TTS_NOT_OPEN','首批灰度暂未开放新朗读制作，已有任务仍可查询');
      if(!hasExplicitQuote())deny('PRICE_NOT_CONFIGURED','灰度朗读尚未配置已核准报价');
      if(!await protectedCanaryFamily(db,ctx.familyId))deny('CANARY_RESET_PROTECTION_REQUIRED','灰度房间重置保护尚未配置');
      const flags=await controls();
      if(!flags?.acceptNew||!flags.settlement)deny('CANARY_CREATE_PAUSED','灰度朗读暂不接受新任务');
      const balance=await post(ctx.wx,'balance',{},env);
      if(balance?.version!==1||balance?.unit!=='compute'||!Number.isSafeInteger(balance.availableMicros)){
        deny('CANARY_WALLET_UNAVAILABLE','请确认网页共享算力账户已绑定');
      }
    },
    assertDispatch:async ()=>{
      const wx=billing.currentScope()?.context;
      const flags=await controls();
      if(!syncTtsApproved()||!hasExplicitQuote()||!wx||!canaryMember(wx,fallbackFamilyId(wx.OPENID),env)||!await protectedCanaryFamily(db,fallbackFamilyId(wx.OPENID))||!flags?.dispatch||!flags.settlement){
        deny('CANARY_DISPATCH_PAUSED','灰度朗读暂停发起新合成，已提交任务仍可查询');
      }
    },
  };

  async function controls(target=db) {
    try {
      const {data}=await target.collection(audioOperationCollection(true)).doc('canary_control').get();
      if(data?.version===1){
        return {acceptNew:data.acceptNew===true,dispatch:data.dispatch===true,settlement:data.settlement===true};
      }
    } catch { /* Missing or unreadable controls stop admission and dispatch. */ }
    return null;
  }

  const repo=createStoryAudioRepository(db,{canaryNarration:true,assertCanaryCreate:async (transaction,operation)=>{
    if(!syncTtsApproved())deny('CANARY_TTS_NOT_OPEN','首批灰度暂未开放新朗读制作');
    if(!await protectedCanaryFamily(transaction,operation.familyId))deny('CANARY_RESET_PROTECTION_REQUIRED','灰度房间重置保护尚未配置');
    const flags=await controls(transaction);
    if(!flags?.acceptNew||!flags.settlement)deny('CANARY_CREATE_PAUSED','灰度朗读暂不接受新任务');
  },signFile:async fileID=>{
    const result=await cloud.getTempFileURL({fileList:[{fileID,maxAge:2*60*60}]});
    return result?.fileList?.find(item=>item.fileID===fileID)?.tempFileURL||'';
  }});
  const runtime=createCloudAudioRuntime({cloud,db,env,client,canary});
  const handlers=createStoryAudioHandlers({repo,capabilityConfig:runtime.capabilityConfig,processOperation:runtime.processOperation,canary});

  // This separate function is poll-driven. An event cannot impersonate a timer or another caller.
  return async (event={})=>{
    try {
      if(env.SHIGUANG_AUDIO_CANARY_ENABLED!=='true'||!billing.billingEnabled(env)){
        deny('CANARY_UNAVAILABLE','共享算力朗读灰度未启用');
      }
      const {APPID,OPENID}=cloud.getWXContext();
      if(APPID!==env.SHIGUANG_AUDIO_CANARY_APP_ID||!APPID||!/^[0-9A-Za-z_-]{1,128}$/.test(OPENID||'')){
        deny('AUTH_REQUIRED','请重新登录');
      }
      const wx={APPID,OPENID};
      const ctx={...(await resolveStoryAudioIdentity(db,OPENID)),appId:APPID,wx};
      return await billing.runScope(billing.createScope({
        context:wx,env,db,operationType:'storyAudio',post:(identity,action,fields)=>post(identity,action,fields,env),
      }),async()=>{
        if(event.action==='status')return handlers.status(ctx,event,{advance:false});
        if(event.action==='advance'){
          // With settlement off, an old client or repeated playback probe
          // can read the original operation but cannot drive it forward.
          return handlers.status(ctx,event,{advance:(await controls())?.settlement===true});
        }
        if(event.action==='create')return handlers.create(ctx,event);
        if(event.action==='capabilities'){
          if(!canaryMember(wx,ctx.familyId,env))deny('CANARY_NOT_ADMITTED','此账号未开放共享算力朗读灰度');
          const caps=handlers.capabilities(ctx);
          const flags=await controls();
          return {...caps,submission:{enabled:syncTtsApproved()&&hasExplicitQuote()&&caps.submission.enabled&&flags?.acceptNew===true&&flags.settlement&&await protectedCanaryFamily(db,ctx.familyId)}};
        }
        deny('INVALID_ACTION','不支持的灰度朗读操作');
      });
    }catch(error){
      const known=error instanceof StoryAudioError;
      return {error:'STORY_AUDIO_ERROR',code:known?error.code:'CANARY_UNAVAILABLE',message:known?error.message:'灰度朗读暂不可用'};
    }
  };
}

// Package entry for a separate CloudBase function using handler canary.main.
let main;
exports.main=(event)=>{
  if(!main){
    const cloud=require('wx-server-sdk');
    cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
    main=createCanaryMain({cloud,db:cloud.database()});
  }
  return main(event);
};
exports.createCanaryMain=createCanaryMain;
exports.canaryMember=canaryMember;
