const crypto=require('node:crypto');
const {requestBody}=require('./core');
const fail=code=>{throw Object.assign(new Error(code),{code});};
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const id=(value,prefix)=>typeof value==='string'&&value.startsWith(prefix)&&value.length<=140&&/^[a-zA-Z0-9_-]+$/.test(value);

// Independently deployed bridge: resolve only server-held identity records.
// Never bootstrap or link identities as a side effect of exporting a story.
async function ownedSpace(reader,context,options){
  const {APPID:appId,OPENID:openid}=context||{};
  if(typeof appId!=='string'||!/^wx[0-9A-Za-z_-]{1,80}$/.test(appId)||
    typeof openid!=='string'||! /^[0-9A-Za-z_-]{1,128}$/.test(openid))fail('AUTH_REQUIRED');
  const alias=await reader.get('story_identity_aliases',hash(JSON.stringify([appId,openid])));
  let familyId,accountId,principalId;
  if(alias){
    if(alias.status!=='active'||alias.appId!==appId||!/^principal_[0-9a-f]{32}$/.test(alias.principalId))fail('STORY_FORBIDDEN');
    const principal=await reader.get('story_principals',alias.principalId);
    if(principal?.status!=='active'||!/^family_[0-9A-Za-z_-]{1,120}$/.test(principal.familyId)||!/^account_[0-9a-f]{24}$/.test(principal.accountId))fail('STORY_FORBIDDEN');
    familyId=principal.familyId;accountId=principal.accountId;principalId=alias.principalId;
    const space=await reader.get('story_principal_spaces',familyId);
    if(space?.status!=='active'||space.principalId!==alias.principalId||space.accountId!==accountId)fail('STORY_FORBIDDEN');
  }else{
    if(!options.bootstrapAppId||appId!==options.bootstrapAppId)fail('IDENTITY_UNLINKED');
    familyId='family_'+openid;
    if(await reader.get('story_principal_spaces',familyId))fail('IDENTITY_UNLINKED');
  }
  const family=await reader.get('families',familyId);
  if(!family||(accountId?family.ownerAccountId!==accountId:family._openid!==openid))fail('STORY_FORBIDDEN');
  return {familyId,family,principalId};
}

function unrestricted(value){
  const pending=[value];let count=0;
  while(pending.length){
    const item=pending.pop();
    if(!item||typeof item!=='object')continue;
    if(++count>5000)fail('invalid_input');
    if(item.sourcePolicyRequired||['sourceIds','blockId','provenanceVersion'].some(key=>Object.hasOwn(item,key)))fail('STORY_PROTOCOL_REQUIRED');
    pending.push(...Object.values(item).filter(child=>child&&typeof child==='object'));
  }
}

async function prepareDesktopBody(repo,event,context,options={}){
  if(event?.action!=='issueDesktop')fail('invalid_input');
  return repo.transaction(async tx=>{
    const {familyId,family,principalId}=await ownedSpace(tx,context,options);
    if(!family.storyBooks){
      if(event.storyRef)fail('MIGRATION_NOT_READY');
      unrestricted(event.story);
      return requestBody(event.action,event,context);
    }
    if(family.storyBooks.status!=='active')fail('MIGRATION_NOT_READY');
    const ref=event.storyRef;
    if(!ref)fail('STORY_PROTOCOL_REQUIRED');
    if(!id(ref.storyId,'story-')||!id(ref.revisionId,'revision-')||!Number.isSafeInteger(ref.version)||ref.version<0)fail('STORY_SAVE_REQUIRED');
    const story=await tx.get('stories',familyId+'_'+ref.storyId);
    if(!story||story.familyId!==familyId||story.id!==ref.storyId||story.deletedAt)fail('STORY_FORBIDDEN');
    if(story.version!==ref.version||story.currentRevisionId!==ref.revisionId)fail('REVISION_CHANGED');
    const record=await tx.get('biography_drafts',familyId+'_'+ref.revisionId);
    const revision=record?.revision,draft=revision?.draft;
    if(record?.familyId!==familyId||record.storyId!==story.id||revision?.id!==ref.revisionId||revision.storyId!==story.id||!Array.isArray(draft?.chapters))fail('STORY_FORBIDDEN');
    if(options.authorityEnabled===true){
      if(!principalId)fail('IDENTITY_UNLINKED');
      const grantId='desktop-grant-'+(options.randomBytes?options.randomBytes(32):crypto.randomBytes(32)).toString('hex');
      const createdAtMs=(options.now?options.now():Date.now()),expiresAtMs=createdAtMs+30*24*60*60*1000;
      await tx.set('story_desktop_grants',grantId,{grantId,status:'active',familyId,principalId,storyId:story.id,revisionId:revision.id,
        version:story.version,title:story.title,createdAtMs,expiresAtMs});
      return requestBody(event.action,{storyAccess:{grantId,familyId,storyId:story.id,revisionId:revision.id,version:story.version,title:story.title}},context);
    }
    unrestricted(story);
    unrestricted(draft);
    // Export the saved manuscript, not unrelated source memories or hidden fields.
    const manuscript={title:draft.title,generatedAt:draft.generatedAt,chapters:draft.chapters.map(chapter=>({
      id:chapter.id,title:chapter.title,memoryIds:[],
      content:chapter.content.map(item=>{
        if(typeof item.text==='string'&&item.photoId===undefined)return {text:item.text};
        if(typeof item.photoId==='string'&&item.text===undefined)return item.photoId.startsWith('photo-ai-')?{text:'〔AI 插图请在小程序查看〕'}:{photoId:item.photoId};
        fail('invalid_input');
      }),
    }))};
    if(!manuscript.chapters.some(chapter=>chapter.content.length))fail('STORY_SAVE_REQUIRED');
    const snapshot={sourceKey:story.id,sourceRevision:hash(JSON.stringify({version:story.version,revisionId:revision.id,manuscript})).slice(0,16),
      title:story.title,updatedAt:story.updatedAt,memories:[],manuscript};
    if(Buffer.byteLength(JSON.stringify(snapshot))>512000)fail('payload_too_large');
    return requestBody(event.action,{story:snapshot},context);
  });
}

/** A login proves identity, not a request to copy any manuscript. Only a scoped
 * server-side identity binding is prepared; the website asks for content later. */
async function prepareWebImportIdentity(repo, context, options={}) {
  const {subjectFor}=require('./core');
  return repo.transaction(async tx=>{
    const {familyId,principalId}=await ownedSpace(tx,context,options);
    if(!principalId)fail('IDENTITY_UNLINKED');
    const grantId='desktop-grant-'+hash('web-import:'+subjectFor(context.APPID,context.OPENID));
    const now=options.now?options.now():Date.now();
    const expiresAtMs=now+30*24*60*60*1000;
    if(options.storySession!==undefined){
      if(!/^[a-f0-9]{64}$/.test(options.storySession)||!principalId)fail('STORY_FORBIDDEN');
      const editId='desktop-grant-'+hash('web-originals:'+grantId+':'+options.storySession);
      if(await tx.get('story_desktop_grants',editId))fail('STORY_FORBIDDEN');
      await tx.set('story_desktop_grants',editId,{
        grantId:editId,kind:'web-originals',parentGrantId:grantId,status:'active',familyId,principalId,
        aliasId:hash(JSON.stringify([context.APPID,context.OPENID])),createdAtMs:now,expiresAtMs,
      });
    }
    await tx.set('story_desktop_grants',grantId,{grantId,kind:'web-import',status:'active',familyId,principalId,
      createdAtMs:now,expiresAtMs});
  });
}

// Only a successful signed QR login can furnish the browser session marker.
// Never forward it to the phone or trust a session supplied by the caller.
async function finishWebLogin(repo,context,body,result,options){
  if(result.outcome==='preview')return {
    outcome:'preview',mode:result.mode,clientHint:result.clientHint,
    ...(options.editing && result.originalEditing===true && result.mode==='login' && body.code.length===28
      ? {originalEditing:true} : {}),
  };
  const response={outcome:result.outcome};
  if(!options.importing||body.decision!=='confirm'||result.outcome!=='confirmed')return response;
  const requested=options.editing && body.editOriginals===true && /^[A-F0-9]{28}$/.test(body.code);
  const storySession=requested && /^[a-f0-9]{64}$/.test(result.storySession||'') ? result.storySession : undefined;
  try{
    await prepareWebImportIdentity(repo,context,{storySession});
    if(requested)response.originalEditing=Boolean(storySession);
  }catch{
    if(requested)response.originalEditing=false;
    console.warn('web_import_identity_not_ready');
  }
  return response;
}
module.exports={prepareDesktopBody,prepareWebImportIdentity,finishWebLogin};
