const {storyMaterials}=require('./sharedMaterials');
const {ownNamesByPrincipal}=require('./displayNames');
const {getOwnerMemberId}=require('./memoryExports');
const {approveOutgoingText}=require('./outgoingText');
const {revisionAttribution}=require('./revisionAttribution');
const {relationshipPrefs}=require('./updatePrefs');
const {moduleChanges}=require('./article');
const {initialChapterChanges,readSourceChapterBlockTimes,filterTrackedChanges}=require('./blockTimestamps');
const crypto=require('node:crypto');
const core=require('./core');
const {FAMILY_ID,assertSpaceOwner,identityError}=require('./identity');
const {evaluateStoryAccess,grantIdFor}=require('./access');
const {materializeOwnedDraft,applyBlockEdits,allowsSources,protocolError}=require('./provenance');
const {readyMedia}=require('./copyAssets');
const digest=value=>crypto.createHash('sha256').update(core.stable(value)).digest('hex');
const docId=(family,id)=>`${family}_${id}`;
const error=(code,message)=>Object.assign(new Error(message),{code});
const conflict=()=>{throw error('VERSION_CONFLICT','故事或接收请求已有变化，请刷新后重试');};
const exact=(value,fields)=>value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).every(key=>fields.includes(key));
const REVISION=/^revision-[a-zA-Z0-9-]{1,120}$/;
const CHAPTER=/^chapter-[a-z0-9-]{1,60}$/;

function normalize(input){
  if(!exact(input,['sourceFamilyId','sourceStoryId','sourceRevisionId','chapterIds','requestId','target']) ||
    !FAMILY_ID.test(input.sourceFamilyId || '') || !core.STORY_ID.test(input.sourceStoryId || '') || !REVISION.test(input.sourceRevisionId || '') ||
    !/^[a-zA-Z0-9-]{8,100}$/.test(input.requestId || '') || !Array.isArray(input.chapterIds) || !input.chapterIds.length || input.chapterIds.length>30 ||
    new Set(input.chapterIds).size!==input.chapterIds.length || input.chapterIds.some(id=>typeof id!=='string' || !/^chapter-[a-z0-9-]{1,60}$/.test(id)))throw identityError();
  const target=input.target;
  if(!exact(target,target?.mode==='new'?['mode','storyId','title']:['mode','storyId','expectedVersion','expectedRevisionId']) || !core.STORY_ID.test(target.storyId || ''))throw identityError();
  if(target.mode==='new'){
    if(typeof target.title!=='string' || !target.title.trim() || target.title.trim().length>40)throw error('INVALID_INPUT','故事名称不能为空，且不能超过 40 字');
  }else if(target.mode!=='append' || !Number.isSafeInteger(target.expectedVersion) || target.expectedVersion<1 ||
    (target.expectedRevisionId!=='' && !REVISION.test(target.expectedRevisionId || '')))throw identityError();
  return {...input,chapterIds:[...input.chapterIds].sort(),target:target.mode==='new'?{...target,title:target.title.trim()}:{...target}};
}
async function loadRevision(tx,familyId,story){
  if(!REVISION.test(story.currentRevisionId || ''))throw protocolError();
  const record=await tx.get('biography_drafts',docId(familyId,story.currentRevisionId));
  if(record?.familyId!==familyId || record.storyId!==story.id || record.revision?.id!==story.currentRevisionId || record.revision.storyId!==story.id)throw protocolError();
  return record.revision;
}
function protectedDraft(draft,scope,required){
  if(draft?.provenanceVersion!==undefined)return applyBlockEdits(draft,[],{...scope,requestId:'validate-copy-draft'});
  if(required)throw protocolError();
  return materializeOwnedDraft(draft,scope);
}
function assertBounded(draft){
  // Bound one transaction/document rather than silently splitting a chapter.
  if(Buffer.byteLength(JSON.stringify(draft),'utf8')>240000)throw error('STORY_COPY_LIMIT','这份章节超过接收上限，请减少章节后重试');
}
const FALLBACK_SENDER='一位亲友';
function senderName(invitation,principalId){
  const name=invitation?.applicants?.find(item=>item.principalId===principalId)?.displayName;
  return typeof name==='string'&&name.trim()?name.trim().slice(0,30):FALLBACK_SENDER;
}
// 与 invitations.js 的 memberIdFor 同一个推导：邀请编号 -> 主人名单里这位家人的成员编号。
const senderMemberId=invitationId=>typeof invitationId==='string' && /^[a-f0-9]{64}$/.test(invitationId)?'wx_'+invitationId.slice(0,24):'';
function copyKeys(ctx,input){
  return {copyId:'copy-'+digest([ctx.principalId,input.sourceFamilyId,input.sourceStoryId,input.sourceRevisionId,input.chapterIds,'receive-text-v1']),
    requestId:'request-'+digest([ctx.principalId,input.requestId]),fingerprint:digest(input)};
}
async function loadCopySource(tx,ctx,input){
  const sourceFamily=await tx.get('families',input.sourceFamilyId),space=await tx.get('story_principal_spaces',input.sourceFamilyId);
  if(sourceFamily?.storyBooks?.status!=='active' || space?.status!=='active' || sourceFamily.ownerAccountId!==space.accountId || input.sourceFamilyId===ctx.familyId)throw identityError();
  const source=await tx.get('stories',docId(input.sourceFamilyId,input.sourceStoryId));
  if(!source || source.id!==input.sourceStoryId || source.familyId!==input.sourceFamilyId)throw identityError();
  const grant=await tx.get('story_grants',grantIdFor(input.sourceFamilyId,input.sourceStoryId,ctx.principalId));
  const permitted=action=>evaluateStoryAccess({principalId:ctx.principalId,ownerPrincipalId:space.principalId,story:source,grant,action,chapterIds:input.chapterIds});
  if(!permitted('copy'))throw identityError();
  if(source.currentRevisionId!==input.sourceRevisionId)conflict();
  const invitation=grant?.invitationId?await tx.get('story_invitations',grant.invitationId):undefined;
  const sourceRevision=await loadRevision(tx,input.sourceFamilyId,source);
  const prepared=protectedDraft(sourceRevision.draft,{familyId:input.sourceFamilyId,storyId:source.id,revisionId:sourceRevision.id},source.sourcePolicyRequired);
  const selected=prepared.chapters.filter(chapter=>input.chapterIds.includes(chapter.id));
  if(selected.length!==input.chapterIds.length)throw identityError();
  return {sourceFamily,space,source,grant,sourceRevision,selected,permitted,invitation};
}

// Internal-only until U5 closes ALL legacy export/generation paths. This is not
// wired to dispatch or advertised as a capability. ctx must be server-resolved.
// Media requires a server-issued lease and verified private copies. This final
// transaction never performs external storage I/O or drops unsupported images.
async function commitCopy(repo,ctx,raw,{now=()=>new Date().toISOString(),mediaTicket,approveText}={}){
  const input=normalize(raw),stamp=now();
  await assertSpaceOwner(repo,ctx);
  await repo.ensureCollection?.('story_chapter_edits');
  const completed=await repo.get('story_copies',copyKeys(ctx,input).copyId);
  let approvedSnapshot;
  let ownerMemberId='owner';
  let sourceBlockTimes=new Map();
  if(!completed){
    const source=await loadCopySource(repo,ctx,input);
    const materials=await storyMaterials(repo,source,'copy');
    if(materials.memories.length)ownerMemberId=await getOwnerMemberId(repo,ctx.familyId) || 'owner';
    sourceBlockTimes=await readSourceChapterBlockTimes(repo,{
      sourceFamilyId:input.sourceFamilyId,
      sourceStoryId:source.source.id,
      sourceStory:source.source,
      sourceOwnerPrincipalId:source.space.principalId,
      selectedChapters:source.selected,
      fallbackAt:source.sourceRevision.savedAt||stamp,
    });
    const sourceIntro=typeof source.sourceRevision.draft?.introduction==='string'?source.sourceRevision.draft.introduction:'';
    await approveOutgoingText(approveText,ctx,source.source.bookTitle||source.source.title,[...source.selected,...(sourceIntro?[{title:'内容简介',content:[{text:sourceIntro}]}]:[]),...materials.memories.map(m=>({title:m.title,content:[{text:m.text}]}))]);
    approvedSnapshot=digest([source.source.bookTitle||source.source.title,sourceIntro,source.selected,materials.digest]);
  }
  return repo.transaction(async tx=>{
    await assertSpaceOwner(tx,ctx);
    const recipient=await tx.get('families',ctx.familyId);
    if(recipient.storyBooks?.status!=='active')throw identityError();
    const {copyId,requestId,fingerprint}=copyKeys(ctx,input),request=await tx.get('story_copy_requests',requestId);
    if(request && (request.principalId!==ctx.principalId || request.fingerprint!==fingerprint))conflict();
    const received=await tx.get('story_copies',copyId);
    if(received){
      if(received.principalId!==ctx.principalId || received.familyId!==ctx.familyId || received.status!=='complete')throw identityError();
      // A completed receipt survives source revocation/deletion. Do not recreate
      // a user-deleted destination or require the original grant to replay it.
      if(!request)await tx.set('story_copy_requests',requestId,{principalId:ctx.principalId,familyId:ctx.familyId,fingerprint,copyId});
      const dest=await tx.get('stories',docId(ctx.familyId,received.storyId));
      return {ok:true,storyId:received.storyId,revisionId:received.revisionId,alreadyReceived:true,
        ...(dest?.deletedAt?{deleted:true}:{firstChapterId:dest?.receivedSources?.[0]?.destinationChapterId || ''})};
    }
    if(request)throw protocolError();
    const sourceContext=await loadCopySource(tx,ctx,input),{sourceFamily,space,source,grant,sourceRevision,selected,permitted}=sourceContext;
    const materials=await storyMaterials(tx,sourceContext,'copy');
    const sourceIntro=typeof sourceRevision.draft?.introduction==='string'?sourceRevision.draft.introduction:'';
    if(approvedSnapshot!==digest([source.bookTitle||source.title,sourceIntro,selected,materials.digest]))conflict();
    let media;
    if(mediaTicket)media=await readyMedia(tx,ctx,input,sourceContext,copyId,fingerprint,mediaTicket,materials);
    if(materials.assets.some(expected=>!media?.assets.some(asset=>asset.sourcePhotoId===expected.key)))throw error('STORY_COPY_MEDIA_PENDING','这些图片尚未完成独立保留，故事没有保存');

    const targetId=docId(ctx.familyId,input.target.storyId),existing=await tx.get('stories',targetId);
    let story,base;
    if(input.target.mode==='new'){
      if(existing)conflict();
      const state=core.apply({contributions:[],stories:[],storyMigration:{status:'active'}},{action:'create',familyId:ctx.familyId,storyId:input.target.storyId,title:input.target.title,writingMode:source.writingMode==='creative'?'creative':'objective',memoryIds:[],requestId:input.requestId},stamp);
      story=state.stories[0];
      base={title:story.title,...(sourceIntro?{introduction:sourceIntro}:{}),chapters:[],...core.flatten([]),sourceCount:0,generatedAt:stamp,generationMode:'local-demo',provenanceVersion:1};
    }else{
      if(!existing || existing.familyId!==ctx.familyId || existing.id!==input.target.storyId || existing.deletedAt)throw identityError();
      if(existing.version!==input.target.expectedVersion || (existing.currentRevisionId || '')!==input.target.expectedRevisionId)conflict();
      story={...existing};
      if(story.currentRevisionId){
        const revision=await loadRevision(tx,ctx.familyId,story);
        base=protectedDraft(revision.draft,{familyId:ctx.familyId,storyId:story.id,revisionId:revision.id},story.sourcePolicyRequired);
      }else{
        if(story.sourcePolicyRequired)throw protocolError();
        base={title:story.bookTitle || story.title,chapters:[],...core.flatten([]),sourceCount:0,generatedAt:stamp,generationMode:'local-demo',provenanceVersion:1};
      }
    }
    const nameId=docId(ctx.familyId,core.hash(story.title)),name=await tx.get('story_names',nameId);
    if(name && name.storyId!==story.id)throw error('DUPLICATE_TITLE','已有同名故事，请换一个名称');
    const receipts=[],receivedSources=[],copyReceipts=[];
    const authorNames=await ownNamesByPrincipal(tx,[space.principalId]);
    const ownerSenderName=authorNames.get(space.principalId) || (typeof sourceFamily.protagonistName==='string' && sourceFamily.protagonistName.trim() ? sourceFamily.protagonistName.trim().slice(0,30) : FALLBACK_SENDER);
    const copiedPhoto=key=>media?.assets.find(asset=>asset.sourcePhotoId===key)?.photoId;
    const memoryMap=new Map(materials.memories.map(m=>[m.id,'memory-copy-'+digest([copyId,m.id])]));
    story.memoryIds=[...new Set([...(story.memoryIds || []),...memoryMap.values()])];
    for(const chapter of selected){
      const parents=[...new Set(chapter.content.flatMap(block=>block.sourceIds))].sort();
      if(parents.length>16 || !await allowsSources(tx,parents,'copy'))throw identityError();
      // Per-chapter receipt prevents overlapping selections from duplicating a
      // previously received chapter; reject the whole mixed selection atomically.
      const sourceId='source-'+digest([ctx.principalId,input.sourceFamilyId,source.id,sourceRevision.id,chapter.id,'receive-text-v1']);
      if(await tx.get('story_source_policies',sourceId))conflict();
      const publicPublish=permitted('publish');
      receipts.push([sourceId,{version:1,parents,permissions:{view:true,copy:true,forward:permitted('forward'),publish:publicPublish,ai:false,export:publicPublish},
        sourceFamilyId:input.sourceFamilyId,sourceStoryId:source.id,sourceRevisionId:sourceRevision.id,sourceChapterId:chapter.id,
        sourceOwnerPrincipalId:space.principalId,recipientPrincipalId:ctx.principalId,grantVersion:grant.version,createdAt:stamp}]);
      const destinationChapterId='chapter-'+digest([copyId,chapter.id]).slice(0,40);
      receivedSources.push({copyId,sourceId,destinationChapterId,sourceFamilyId:input.sourceFamilyId,sourceStoryId:source.id,
        sourceRevisionId:sourceRevision.id,sourceChapterId:chapter.id,sourceOwnerPrincipalId:space.principalId,
        senderName:senderName(sourceContext.invitation,ctx.principalId),
        senderMemberId:senderMemberId(grant.invitationId)});
      const atByDestBlockId=new Map();
      const srcTimes=sourceBlockTimes?.get(chapter.id);
      const fallbackMeta={at:sourceRevision.savedAt||stamp,timeBefore:true,principalId:space.principalId};
      const content=chapter.content.flatMap((block,index)=>{
        const destId='block-'+digest([copyId,chapter.id,index]);
        const meta=srcTimes?.get(block.blockId)||fallbackMeta;
        if(typeof block.text==='string'){atByDestBlockId.set(destId,meta);return [{text:block.text,blockId:destId,sourceIds:[sourceId]}];}
        const photoId=copiedPhoto(block.photoId);
        if(photoId){atByDestBlockId.set(destId,meta);return [{photoId,blockId:destId,sourceIds:[sourceId]}];}
        return [];
      });
      const backdropPhotoId=chapter.backdropImageId?copiedPhoto('backdrop:'+chapter.id):undefined;
      if(backdropPhotoId){
        const backdropBlockId='block-'+digest([copyId,chapter.id,'backdrop']);
        atByDestBlockId.set(backdropBlockId,fallbackMeta);
        content.unshift({photoId:backdropPhotoId,blockId:backdropBlockId,sourceIds:[sourceId]});
      }
      const inheritedCover=chapter.packageCoverAssetId?chapter.packageAssets?.[chapter.packageCoverAssetId]?.photoId:'';
      const cover=materials.coverKey || inheritedCover;
      const coverPhotoId=cover?copiedPhoto(cover):undefined;
      const blockMap=new Map(chapter.content.map((b,i)=>[b.blockId,'block-'+digest([copyId,chapter.id,i])]));
      const audioModules=(chapter.audioModules || []).map(m=>({...m,afterBlockId:blockMap.get(m.afterBlockId)||m.afterBlockId}));
      const destChapter={id:destinationChapterId,title:chapter.title,...(audioModules.length?{audioModules}:{}),memoryIds:(chapter.memoryIds || []).map(id=>memoryMap.get(id)).filter(Boolean),
        ...(coverPhotoId?{packageCoverAssetId:'cover',packageAssets:{cover:{photoId:coverPhotoId,aiGenerated:!!materials.coverKey}}}:{}),content};
      base.chapters.push(destChapter);
      const initChanges=initialChapterChanges(destChapter,{atByBlockId:atByDestBlockId,defaultAt:sourceRevision.savedAt||stamp,defaultTimeBefore:true,defaultPrincipalId:space.principalId});
      if(initChanges.length)copyReceipts.push([destinationChapterId,initChanges]);
    }
    const pendingPolicies=new Map(receipts),policyReader={get:(table,id)=>table==='story_source_policies' && pendingPolicies.has(id)?pendingPolicies.get(id):tx.get(table,id)};
    // Validate the resulting graph, not just its parents: adding a receipt must
    // not exceed depth/node limits or create a copy that cannot itself be read.
    const roots=receipts.map(([id])=>id);
    if(!await allowsSources(policyReader,roots,'copy') || !await allowsSources(policyReader,roots,'view'))throw identityError();
    Object.assign(base,core.flatten(base.chapters));
    // Reuse the same protocol validation as protected edits, including unique
    // block IDs, draft/derived-text consistency, chapter and block limits.
    base=applyBlockEdits(base,[],{familyId:ctx.familyId,storyId:story.id,requestId:input.requestId});
    core.validateDraft(base,story);assertBounded(base);
    const revisionId='revision-'+digest([copyId,story.id]);
    if(await tx.get('biography_drafts',docId(ctx.familyId,revisionId)))conflict();
    const revision={...await revisionAttribution(tx,ctx,'接收亲友章节'),id:revisionId,storyId:story.id,memberId:'',kind:'version',label:'收入亲友章节',savedAt:stamp,sourceFingerprint:'',draft:base};
    story={...story,version:input.target.mode==='new'?1:story.version+1,currentRevisionId:revisionId,sourcePolicyRequired:true,
      receivedSources:[...(Array.isArray(story.receivedSources)?story.receivedSources:[]),...receivedSources],updatedAt:stamp};
    if(media){
      for(const asset of media.assets){
        const sourceIds=roots;
        await tx.set('story_copy_assets',`${ctx.familyId}__${asset.photoId}`,{familyId:ctx.familyId,storyId:story.id,photoId:asset.photoId,status:'active',sourcePolicyRequired:true,sourceIds,fileID:asset.fileID,sha256:asset.sha256,bytes:asset.bytes,operationId:copyId});
      }
      await tx.set('story_copy_media',copyId,{...media,status:'complete',leaseToken:'',leaseUntilMs:0,completedAt:stamp});
    }
    for(const memory of materials.memories){
      const id=memoryMap.get(memory.id);
      await tx.set('memories',docId(ctx.familyId,id),{...memory,id,frontendContributionId:id,familyId:ctx.familyId,
        authorMemberId:ownerMemberId,authorName:'亲友分享',relation:'亲友',scope:'personal',visibility:'private',reviewStatus:'confirmed',
        photoIds:memory.photoIds.map(copiedPhoto).filter(Boolean),sourcePolicyRequired:true,sourceIds:roots,
        createdAt:stamp,sourceMemoryId:memory.id,sourceFamilyId:input.sourceFamilyId,storyTitle:story.title});
    }
    for(const [id,receipt] of receipts)await tx.set('story_source_policies',id,receipt);
    await tx.set('biography_drafts',docId(ctx.familyId,revisionId),{familyId:ctx.familyId,storyId:story.id,draftType:'story-revision',revision});
    for(const [destinationChapterId,changes] of copyReceipts){
      await tx.set('story_chapter_edits','copy-init-'+digest([copyId,destinationChapterId]),{
        familyId:ctx.familyId,principalId:space.principalId,storyId:story.id,
        chapterId:destinationChapterId,revisionId,sourceRevisionId:sourceRevision.id,
        createdAt:stamp,origin:'copy',changes,
      });
    }
    await tx.set('story_names',nameId,{familyId:ctx.familyId,storyId:story.id,title:story.title});
    await tx.set('stories',targetId,story);
    const invite=sourceContext.invitation;
    if(grant?.invitationId && invite?.status==='approved' && invite.recipientPrincipalId===ctx.principalId){
      const sides=relationshipPrefs(invite);
      if(sides.recipientPrefs.push==='ask'){
        await tx.set('story_invitations',grant.invitationId,{...invite,ownerPrefs:sides.ownerPrefs,recipientPrefs:{...sides.recipientPrefs,push:'auto'}});
      }
    }
    await tx.set('story_copies',copyId,{familyId:ctx.familyId,principalId:ctx.principalId,sourcePrincipalId:receivedSources[0]?.sourceOwnerPrincipalId||'',senderName:ownerSenderName,status:'complete',storyId:story.id,revisionId,createdAt:stamp});
    await tx.set('story_copy_requests',requestId,{familyId:ctx.familyId,principalId:ctx.principalId,fingerprint,copyId});
    return {ok:true,storyId:story.id,revisionId,alreadyReceived:false,firstChapterId:receivedSources[0]?.destinationChapterId || ''};
  });
}
const receiveTextCopy=(repo,ctx,input,{now,approveText}={})=>commitCopy(repo,ctx,input,{now,approveText});
function normalizeAppend(input){
  if(!exact(input,['storyId','revisionId','expectedVersion','chapterId','text','requestId']) ||
    !core.STORY_ID.test(input.storyId || '') || !REVISION.test(input.revisionId || '') ||
    !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion<1 || !CHAPTER.test(input.chapterId || '') ||
    typeof input.text!=='string' || !input.text.trim() || input.text.length>20000 ||
    !/^[a-zA-Z0-9-]{8,100}$/.test(input.requestId || ''))throw error('INVALID_INPUT','补充内容不完整或超过 20000 字');
  return {...input,text:input.text.trim()};
}
async function appendOwnExperience(repo,ctx,raw,{now=()=>new Date().toISOString()}={}){
  const input=normalizeAppend(raw),stamp=now();
  const operationId='copy-edit-'+digest([ctx.principalId,input.requestId]),fingerprint=digest(input);
  await repo.ensureCollection?.('story_chapter_edits');
  return repo.transaction(async tx=>{
    await assertSpaceOwner(tx,ctx);
    const family=await tx.get('families',ctx.familyId);
    if(family?.storyBooks?.status!=='active')throw identityError();
    const prior=await tx.get('story_copy_edits',operationId);
    if(prior){
      if(prior.familyId!==ctx.familyId || prior.principalId!==ctx.principalId || prior.fingerprint!==fingerprint || prior.status!=='complete')conflict();
      return {ok:true,storyId:prior.storyId,revisionId:prior.revisionId,alreadyAppended:true};
    }
    const story=await tx.get('stories',docId(ctx.familyId,input.storyId));
    if(!story || story.familyId!==ctx.familyId || story.id!==input.storyId || story.deletedAt || story.sourcePolicyRequired!==true)throw identityError();
    if(story.version!==input.expectedVersion || story.currentRevisionId!==input.revisionId)conflict();
    const current=await loadRevision(tx,ctx.familyId,story);
    const base=protectedDraft(current.draft,{familyId:ctx.familyId,storyId:story.id,revisionId:current.id},true);
    if(!base.chapters.some(chapter=>chapter.content.some(block=>block.sourceIds.length)))throw protocolError();
    const beforeChapter=base.chapters.find(c=>c.id===input.chapterId);
    const draft=applyBlockEdits(base,[{action:'appendOwn',chapterId:input.chapterId,text:input.text}],{
      familyId:ctx.familyId,storyId:story.id,requestId:input.requestId,
    });
    const afterChapter=draft.chapters.find(c=>c.id===input.chapterId);
    core.validateDraft(draft,story);assertBounded(draft);
    const revisionId='revision-'+digest([operationId,story.id]);
    if(await tx.get('biography_drafts',docId(ctx.familyId,revisionId)))conflict();
    const revision={...await revisionAttribution(tx,ctx,'补充文字'),id:revisionId,storyId:story.id,memberId:'',kind:'version',label:'补充我的经历',savedAt:stamp,sourceFingerprint:'',draft};
    await tx.set('biography_drafts',docId(ctx.familyId,revisionId),{familyId:ctx.familyId,storyId:story.id,draftType:'story-revision',revision});
    const tracked=beforeChapter&&afterChapter?filterTrackedChanges(moduleChanges(beforeChapter,afterChapter)):[];
    if(tracked.length){
      await tx.set('story_chapter_edits','copy-append-'+digest([operationId,input.chapterId]),{
        familyId:ctx.familyId,principalId:ctx.principalId,storyId:story.id,
        chapterId:input.chapterId,revisionId,sourceRevisionId:input.revisionId,createdAt:stamp,changes:tracked,
      });
    }
    await tx.set('stories',docId(ctx.familyId,story.id),{...story,version:story.version+1,currentRevisionId:revisionId,updatedAt:stamp});
    await tx.set('story_copy_edits',operationId,{familyId:ctx.familyId,principalId:ctx.principalId,status:'complete',fingerprint,
      storyId:story.id,baseRevisionId:input.revisionId,chapterId:input.chapterId,revisionId,createdAt:stamp});
    return {ok:true,storyId:story.id,revisionId,alreadyAppended:false};
  });
}
module.exports={receiveTextCopy,appendOwnExperience,commitMediaCopy:commitCopy,normalizeCopyInput:normalize,normalizeAppendInput:normalizeAppend,copyKeys,loadCopySource};
