const cloud=require('wx-server-sdk');
const {createStoryService}=require('./service');
const {createDocumentAdapter,readFamilyDocuments,readPrincipalDocuments}=require('./repository');
const {createCopyStorage}=require('./copyStorage');
const {createTextModerator}=require('./moderation');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
const db=cloud.database();
const ensuredCollections=new Set();
const moderate=createTextModerator(cloud.openapi.security,cloud.callFunction.bind(cloud));
const repo={...createDocumentAdapter(db),
  all:(table,familyId,fields,filter)=>readFamilyDocuments(db,table,familyId,fields,filter),
  byPrincipal:(table,principalId,fields,filter)=>readPrincipalDocuments(db,table,principalId,fields,filter),
  command:db.command,
  async transaction(fn){return db.runTransaction(async transaction=>fn(createDocumentAdapter(transaction)));},
  // 惰性建集合：快照集合不该依赖 bootstrap token 才能存在，否则第一次写快照就会失败。
  // createCollection 已存在时会报错，忽略即可；每个冷启动最多尝试一次。
  async ensureCollection(name){
    if(ensuredCollections.has(name))return;
    try{await db.createCollection(name);}catch(error){/* 已存在，正是我们要的状态 */}
    ensuredCollections.add(name);
  },
};
const migrationFamilyIds=String(process.env.STORY_BOOKS_MIGRATION_FAMILY_IDS || '').split(',').map(value=>value.trim()).filter(Boolean);
const webBookFamilyIds=String(process.env.STORY_WEB_BOOK_FAMILY_IDS || '').split(',').map(value=>value.trim()).filter(Boolean);
const dispatch=createStoryService(repo,{
  peoplePilot:process.env.STORY_WEB_PEOPLE_ENABLED==='true',
  webBookFamilyIds,
  webBookPublicRollout:process.env.STORY_WEB_BOOK_PUBLIC==='true',
  ...require('./webBookClient').webBookClient(process.env),
  migrationReady:process.env.STORY_BOOKS_MIGRATION_READY==='true',migrationFamilyIds,
  accessEnabled:process.env.STORY_ACCESS_ENABLED==='true',
  invitationsEnabled:process.env.STORY_INVITATIONS_ENABLED==='true',
  sharedMediaEnabled:process.env.STORY_SHARED_MEDIA_ENABLED==='true',
  excerptSharingEnabled:process.env.STORY_EXCERPT_SHARING_ENABLED==='true',
  sharedEditEnabled:process.env.STORY_SHARED_EDIT_ENABLED==='true',
  copyReceiveEnabled:process.env.STORY_COPY_RECEIVE_ENABLED==='true',
  shareCardEnabled:process.env.STORY_SHARE_CARD_ENABLED==='true',
  chapterPackageEnabled:process.env.CHAPTER_PACKAGE_ENABLED==='true',
  approveChapterText:(text,openid,title)=>moderate(text,openid,title),
  copyStorage:createCopyStorage(cloud),
  approveExcerpt:(text,openid)=>moderate(text,openid,'故事选段'),
  approveSharedEdit:(text,openid)=>moderate(text,openid,'亲友编辑故事'),
  approveShareCard:(text,openid)=>moderate(text,openid,'公开故事卡片'),
  async signMedia(fileID,maxAge){
    const result=await cloud.getTempFileURL({fileList:[{fileID,maxAge}]});
    return result.fileList?.find(item=>item.fileID===fileID && item.status===0)?.tempFileURL;
  },
  // 邀请小程序码：scene 是服务端签发的短凭据（i_+20hex，<=32 字节），
  // 落地页再交服务端解析成真实邀请，绝不把书名或正文放进 scene。
  inviteCode:async({scene,page,envVersion,checkPath,width})=>{
    const response=await cloud.openapi.wxacode.getUnlimited({scene,page,envVersion,checkPath,width});
    const buffer=response && response.buffer ? response.buffer : response;
    return Buffer.isBuffer(buffer) ? buffer : Buffer.alloc(0);
  },
  envVersion:process.env.STORY_INVITE_ENV_VERSION,
  rulesReady:process.env.STORY_ACCESS_RULES_READY==='true',
  bootstrapAppId:process.env.STORY_IDENTITY_BOOTSTRAP_APP_ID,
  sharedReadFamilyIds:String(process.env.STORY_ACCESS_CANARY_FAMILY_IDS || '').split(',').map(value=>value.trim()).filter(Boolean),
  publicRollout:process.env.STORY_ACCESS_CANARY_STRICT !== 'true',
});
const {errorCode}=require('./errors');
const {moderationContext}=require('./moderationIdentity');
exports.main=async event=>{
  try{
    return await dispatch(await moderationContext(repo,cloud.getWXContext(),event),event);
  }catch(error){return {error:'STORY_BOOK_ERROR',code:errorCode(error),message:error.message || '故事操作失败，请重试',
    ...(Array.isArray(error?.candidates)?{candidates:error.candidates}:{})};}
};
exports.errorCode=errorCode;
