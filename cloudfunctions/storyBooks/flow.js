const {revisionAttribution,draftSummary,summarizeChanges}=require('./revisionAttribution');
const {moduleChanges}=require('./article');
const {diffDraftChapterChanges}=require('./blockTimestamps');
const {evaluateStoryAccess,grantIdFor}=require('./access');
const core = require('./core');
const { measurePerformance } = require('./performance');
const { ownNamesByAccount } = require('./displayNames');
const { assertLegacyWritable, protocolError } = require('./provenance');
const {getMemory}=require('./memoryExports');
const { resolveBookProfile, collectBookMemberIds, authorizedCopySourcePeople } = require('./bookPeople');
const { webId } = require('./webBook');
const docId = (familyId,id) => familyId+'_'+id;
const memberIdFor = invitationId => 'wx_' + String(invitationId || '').slice(0, 24);
const MIGRATION_BATCH_SIZE=80;
const memberForClient = member => ({
  id:member.memberId || member.id,
  name:member.name,
  relation:member.relation,
  avatarText:member.avatarText,
  role:member.role,
  ...(member.kind ? {kind:member.kind} : {}),
  ...(typeof member.deletedAt==='string' && member.deletedAt ? {deletedAt:member.deletedAt} : {}),
});
const contributionId = memory => memory.frontendContributionId || memory.id || memory.sourceRecordId?.replace(/^src_/,'')?.replace(memory.familyId+'_','') || memory._id?.replace(memory.familyId+'_','');
const contributionForClient = (memory,member,ownName) => ({
  id:contributionId(memory),
  authorMemberId:memory.authorMemberId,
  authorName:ownName || member?.name || memory.authorName,
  relation:member?.relation || memory.relation,
  text:memory.text,
  title:memory.title,
  summary:memory.summary,
  emotions:memory.emotions,
  people:memory.people,
  places:memory.places,
  organizationMode:memory.organizationMode,
  memoryType:memory.memoryType,
  storyTitle:memory.storyTitle,
  sourceArticleId:memory.sourceArticleId,
  sourceChapterId:memory.sourceChapterId,
  sourceBlockId:memory.sourceBlockId,
  relatedMemberIds:memory.relatedMemberIds,
  scope:memory.scope,
  sharedWithMemberIds:memory.sharedWithMemberIds,
  visibility:memory.visibility,
  reviewStatus:memory.reviewStatus,
  createdAt:memory.createdAt,
  segments:memory.segments,
  aiRevisions:memory.aiRevisions,
  deletedAt:memory.deletedAt,
  photoIds:memory.photoIds,
  materialCaptureId:memory.materialCaptureId,
  ...(memory.sourcePolicyRequired ? {sourcePolicyRequired:true} : {}),
});
function createHandlers(repo, {migrationReady = false, migrationFamilyIds = null, now = ()=>new Date().toISOString(), publishLetters} = {}) {
  const memberError = (code,message) => { throw Object.assign(new Error(message),{code}); };
  const memberId = value => {
    const id=String(value || '').trim();
    if(!/^[0-9A-Za-z_-]{1,128}$/.test(id))memberError('MEMBER_INVALID','人物编号无效');
    return id;
  };
  const memberText = (value,label,{required=false}={}) => {
    const text=String(value || '').trim();
    if(required && !text)memberError('MEMBER_INVALID',`请填写${label}`);
    if(text.length>12)memberError('MEMBER_INVALID',`${label}不能超过 12 个字`);
    return text;
  };
  const storedMemberId = member => member?.memberId || member?.id;
  /*
   * 写入前快照。
   *
   * 家庭文档是整份重写的（tx.set 覆盖全文档），一次误写就会把房间名、主人公、
   * 迁移元信息一起盖掉。2026-09 真实房间被 resetCurrentUserRoom 清空后才发现，
   * 云开发的数据库回档只回数据库不回存储桶、只有有限窗口，而且直接回档会连同
   * 期间的抢救成果一起抹掉——不能把它当唯一退路。所以这里自己留底。
   *
   * 刻意不写 familyId 字段，改用 snapshotOfFamilyId：
   * 任何按 where({familyId}) 清扫的代码都扫不到快照，
   * 快照因此能在它所防范的那次清空里幸存下来。只增不删。
   */
  const SNAPSHOT_TABLE='family_snapshots';
  const snapshotFamily = async (tx,familyId,previous,reason) => {
    if(!previous)return;
    const {_id,...document}=previous;
    const id=familyId+'__snap_'+Date.now().toString(36)+Math.random().toString(36).slice(2,8);
    await tx.set(SNAPSHOT_TABLE,id,{snapshotOfFamilyId:familyId,reason,capturedAt:new Date().toISOString(),document});
  };
  const memberNameClaimKey = name => core.hash(name);
  /*
   * 名字占用（memberNameClaims）只在改名这一条路径上释放，删除人物时从不释放。
   * 今天不出事，仅仅因为人物只有软删除、记录还在名单里，前置检查会先给出
   * 「这个名字在「最近删除」里」这类提示。一旦有谁加了硬删除，遗留的占用就会
   * 把这个名字永久挡住，而且报错指向一个用户根本看不见的人。
   * 因此这里不信任占用本身：只有占用方确实还在名单里（含「最近删除」）才算冲突，
   * 否则视为陈旧占用，直接接管。
   */
  const claimMemberName = async (tx,familyId,family,name,id) => {
    const claims={...(family.memberNameClaims || {})},key=memberNameClaimKey(name),claim=claims[key];
    if(claim && (claim.name!==name || claim.memberId!==id)) {
      // 必须在事务内实读占用方：用事务外的名单快照判断会漏掉同一瞬间刚写入的人物，
      // 两个并发的同名新增会双双认为对方的占用是陈旧的，从而都写成功。
      const holder=await tx.get('family_members',docId(familyId,claim.memberId));
      if(holder)memberError('MEMBER_CONFLICT','名单里已经有这个名字');
    }
    claims[key]={name,memberId:id};
    return claims;
  };
  const releaseMemberName = (claims,name,id) => {
    const key=memberNameClaimKey(name),claim=claims[key];
    if(claim?.name===name && claim.memberId===id)delete claims[key];
  };
  async function memberAdd(ctx,event) {
    const family=await repo.get('families',ctx.familyId);
    if(!family)throw new Error('没有找到你的记录空间');
    const members=await repo.all('family_members',ctx.familyId),id=memberId(event.memberId);
    const name=memberText(event.name,'名字',{required:true}),relation=memberText(event.relation,'关系') || '家人';
    const kind=event.kind;
    if(!['person','recording-profile'].includes(kind))memberError('MEMBER_INVALID','人物类型无效');
    const duplicate=members.find(member=>storedMemberId(member)!==id && member.name===name);
    if(duplicate)memberError('MEMBER_CONFLICT',duplicate.deletedAt ? '这个名字在「最近删除」里，可以直接恢复' : '名单里已经有这个名字');
    const first=members.length===0;
    if(kind==='person' && !members.some(member=>!member.deletedAt && member.kind!=='person'))memberError('MEMBER_REQUIRES_PROFILE','请先新建一本书，再加人');
    const record={familyId:ctx.familyId,memberId:id,name,relation:first && !String(event.relation || '').trim() ? '自己' : relation,
      avatarText:name.slice(0,1),role:first ? 'owner' : 'contributor',kind};
    await repo.ensureCollection?.(SNAPSHOT_TABLE);
    await repo.transaction(async tx=>{
      const latestFamily=await tx.get('families',ctx.familyId);
      if(!latestFamily)throw new Error('没有找到你的记录空间');
      const existing=await tx.get('family_members',docId(ctx.familyId,id));
      if(existing) {
        if(existing.familyId===record.familyId && storedMemberId(existing)===record.memberId && existing.name===record.name && existing.relation===record.relation && existing.kind===record.kind)return;
        memberError('MEMBER_CONFLICT','人物编号已被使用，请重试');
      }
      const claims=await claimMemberName(tx,ctx.familyId,latestFamily,name,id);
      await snapshotFamily(tx,ctx.familyId,latestFamily,'memberWrite');
      await tx.set('families',ctx.familyId,{...latestFamily,memberNameClaims:claims});
      await tx.set('family_members',docId(ctx.familyId,id),record);
    });
    return {ok:true,memberId:id};
  }
  async function bookPersonUpdate(ctx,event) {
    const id=memberId(event.memberId),name=memberText(event.name,'名字',{required:true}),relation=memberText(event.relation,'关系') || '家人';
    const rawStoryId = typeof event.storyId === 'string' ? event.storyId.trim() : '';
    if(!rawStoryId || !core.STORY_ID.test(rawStoryId))memberError('STORY_NOT_FOUND','故事编号无效');
    if(webId.test(rawStoryId)) {
      const avatarText = Array.from(name)[0] || '忆';
      await repo.transaction(async tx=>{
        const storedMember=await tx.get('family_members',docId(ctx.familyId,id));
        if(!storedMember || storedMember.familyId!==ctx.familyId || storedMemberId(storedMember)!==id || storedMember.deletedAt)memberError('MEMBER_NOT_FOUND','没有找到这个人，请刷新后重试');
        const directory=await tx.get('story_invite_indexes',docId(ctx.familyId,rawStoryId));
        const invIds=Array.isArray(directory?.ids)?directory.ids:[];
        const entries=[];
        for(const invId of invIds) {
          const inv=await tx.get('story_invitations',invId);
          if(!inv || inv.familyId!==ctx.familyId || inv.storyId!==rawStoryId || inv.status==='revoked')continue;
          const linkedId=inv.targetMemberId || (inv.status==='approved' ? memberIdFor(invId) : '');
          entries.push({invId,inv,linkedId});
        }
        const matched=entries.filter(item=>item.linkedId===id);
        if(!matched.length && storedMember.role!=='owner')memberError('MEMBER_NOT_FOUND','这个人尚未关联到这本书');
        const duplicate=entries.find(item=>item.linkedId!==id && (item.inv.bookProfile?.name || item.inv.inviteeName)===name);
        if(duplicate)memberError('MEMBER_CONFLICT','这本书的人物名单里已经有这个名字');
        const bookProfile={name,relation,avatarText};
        for(const item of matched) {
          await tx.set('story_invitations',item.invId,{...item.inv,inviteeName:name,relation,bookProfile});
        }
      });
      return {ok:true,memberId:id,storyId:rawStoryId};
    }
    const [story,members,directory]=await Promise.all([
      repo.get('stories',docId(ctx.familyId,rawStoryId)),
      repo.all('family_members',ctx.familyId),
      repo.get('story_invite_indexes',docId(ctx.familyId,rawStoryId)),
    ]);
    if(!story || story.familyId!==ctx.familyId || story.deletedAt)memberError('STORY_NOT_FOUND','没有找到这本故事');
    if(story.sourcePolicyRequired===true)memberError('STORY_FORBIDDEN','这份副本的人物资料不可直接编辑');
    const member=members.find(item=>storedMemberId(item)===id);
    if(!member)memberError('MEMBER_NOT_FOUND','没有找到这个人，请刷新后重试');
    if(member.deletedAt)memberError('MEMBER_DELETED','这个人在「最近删除」里，请先恢复');
    const invIds=Array.isArray(directory?.ids)?directory.ids:[];
    const linkedInvitations=[];
    for(const invId of invIds) {
      const inv=await repo.get('story_invitations',invId);
      if(!inv || inv.familyId!==ctx.familyId || inv.storyId!==rawStoryId || inv.status==='revoked')continue;
      linkedInvitations.push({
        memberId:inv.targetMemberId || (inv.status==='approved' ? memberIdFor(invId) : ''),
        bookProfile:inv.bookProfile,
      });
    }
    const bookIds=await collectBookMemberIds(repo,story,linkedInvitations);
    if(member.role==='owner')bookIds.add(id);
    if(!bookIds.has(id))memberError('MEMBER_NOT_FOUND','这个人尚未关联到这本书，请先邀请后再编辑资料');
    const duplicate=members.find(item=>!item.deletedAt && storedMemberId(item)!==id && bookIds.has(storedMemberId(item)) &&
      resolveBookProfile(story,item,linkedInvitations).name===name);
    if(duplicate)memberError('MEMBER_CONFLICT','这本书的人物名单里已经有这个名字');
    const avatarText=Array.from(name)[0] || '忆';
    await repo.transaction(async tx=>{
      const storedStory=await tx.get('stories',docId(ctx.familyId,rawStoryId));
      const storedMember=await tx.get('family_members',docId(ctx.familyId,id));
      if(!storedStory || storedStory.familyId!==ctx.familyId || storedStory.deletedAt)memberError('STORY_NOT_FOUND','没有找到这本故事');
      if(storedStory.sourcePolicyRequired===true)memberError('STORY_FORBIDDEN','这份副本的人物资料不可直接编辑');
      if(!storedMember || storedMember.familyId!==ctx.familyId || storedMemberId(storedMember)!==id || storedMember.deletedAt)memberError('MEMBER_CONFLICT','人物资料已变化，请刷新后重试');
      const nextProfiles={...(storedStory.peopleProfiles || {}),[id]:{name,relation,avatarText}};
      await tx.set('stories',docId(ctx.familyId,rawStoryId),{...storedStory,peopleProfiles:nextProfiles});
      const storedDir=await tx.get('story_invite_indexes',docId(ctx.familyId,rawStoryId));
      for(const invId of Array.isArray(storedDir?.ids)?storedDir.ids:[]) {
        const inv=await tx.get('story_invitations',invId);
        if(!inv || inv.familyId!==ctx.familyId || inv.storyId!==rawStoryId || inv.status==='revoked')continue;
        const linkedId=inv.targetMemberId || (inv.status==='approved' ? memberIdFor(invId) : '');
        if(linkedId===id)await tx.set('story_invitations',invId,{...inv,inviteeName:name,relation});
      }
    });
    return {ok:true,memberId:id,storyId:rawStoryId};
  }
  async function memberUpdate(ctx,event) {
    if(event.storyId !== undefined && event.storyId !== '')memberError('INVALID_INPUT','书内人物编辑请使用专用保存接口');
    const id=memberId(event.memberId),name=memberText(event.name,'名字',{required:true}),relation=memberText(event.relation,'关系') || '家人';
    const [family,members]=await Promise.all([
      repo.get('families',ctx.familyId),repo.all('family_members',ctx.familyId),
    ]);
    if(!family)throw new Error('没有找到你的记录空间');
    const member=members.find(item=>storedMemberId(item)===id);
    if(!member)memberError('MEMBER_NOT_FOUND','没有找到这个人，请刷新后重试');
    if(member.deletedAt)memberError('MEMBER_DELETED','这个人在「最近删除」里，请先恢复');
    const duplicate=members.find(item=>storedMemberId(item)!==id && item.name===name);
    if(duplicate)memberError('MEMBER_CONFLICT',duplicate.deletedAt ? '这个名字在「最近删除」里，可以先恢复或换一个名字' : '名单里已经有这个名字');
    if(member.name===name && member.relation===relation)return {ok:true,memberId:id};
    await repo.ensureCollection?.(SNAPSHOT_TABLE);
    await repo.transaction(async tx=>{
      const latestFamily=await tx.get('families',ctx.familyId);
      const stored=await tx.get('family_members',docId(ctx.familyId,id));
      if(!latestFamily || !stored || stored.familyId!==ctx.familyId || storedMemberId(stored)!==id || stored.deletedAt)memberError('MEMBER_CONFLICT','人物资料已变化，请刷新后重试');
      const claims=await claimMemberName(tx,ctx.familyId,latestFamily,name,id);
      if(stored.name!==name)releaseMemberName(claims,stored.name,id);
      await snapshotFamily(tx,ctx.familyId,latestFamily,'memberWrite');
      await tx.set('families',ctx.familyId,{...latestFamily,memberNameClaims:claims});
      await tx.set('family_members',docId(ctx.familyId,id),{...stored,memberId:id,name,relation,avatarText:name.slice(0,1)});
    });
    return {ok:true,memberId:id};
  }
  /*
   * 删除与恢复必须走服务端。
   *
   * 客户端原先直接写 family_members（cloudRoomStorage 的 saveMembers），但云函数
   * 创建的人物文档没有客户端 _openid，权限规则把客户端挡在外面。于是界面上看得见、
   * 却永远删不掉，只会反复提示「删除没有完成，请重试」——一条走不通的路，
   * 却不肯明说走不通。2026-09-21 实测：房间里 3 个人物，客户端只读得到 1 个。
   *
   * 这里刻意不释放名字占用：软删除后人物仍在名单里，仍然拥有这个名字，
   * 恢复时才不会被别人顶掉。真正陈旧的占用由 claimMemberName 自行识别。
   */
  async function memberDelete(ctx,event) {
    const id=memberId(event.memberId);
    const members=await repo.all('family_members',ctx.familyId);
    const member=members.find(item=>storedMemberId(item)===id);
    if(!member)memberError('MEMBER_NOT_FOUND','没有找到这个人，请刷新后重试');
    if(member.role==='owner')memberError('MEMBER_INVALID','这是你自己，不能删除');
    if(member.deletedAt)return {ok:true,memberId:id};
    /*
     * 先清记忆里对这个人的引用，再删人物——顺序和客户端一致：
     * 万一引用没写成，人物仍然可见，重试会重复同样的写入；
     * 反过来先删人物，删掉的人会继续留在别的记忆的「分享给谁」里。
     */
    const strip = ids => Array.isArray(ids) && ids.includes(id) ? ids.filter(item=>item!==id) : undefined;
    const memories=await repo.all('memories',ctx.familyId);
    for(const memory of memories) {
      const related=strip(memory.relatedMemberIds),readers=strip(memory.sharedWithMemberIds);
      if(!related && !readers)continue;
      const next={...memory};
      if(related)next.relatedMemberIds=related.length?related:undefined;
      if(readers)next.sharedWithMemberIds=readers.length?readers:undefined;
      await repo.set('memories',memory._id,next);
    }
    await repo.transaction(async tx=>{
      const stored=await tx.get('family_members',docId(ctx.familyId,id));
      if(!stored || stored.familyId!==ctx.familyId || storedMemberId(stored)!==id)memberError('MEMBER_CONFLICT','人物资料已变化，请刷新后重试');
      if(stored.role==='owner')memberError('MEMBER_INVALID','这是你自己，不能删除');
      if(stored.deletedAt)return;
      await tx.set('family_members',docId(ctx.familyId,id),{...stored,deletedAt:now()});
    });
    return {ok:true,memberId:id};
  }
  async function memberRestore(ctx,event) {
    const id=memberId(event.memberId);
    const members=await repo.all('family_members',ctx.familyId);
    const member=members.find(item=>storedMemberId(item)===id);
    if(!member)memberError('MEMBER_NOT_FOUND','没有找到这个人，请刷新后重试');
    if(!member.deletedAt)return {ok:true,memberId:id};
    // 删除期间别人可能占了这个名字，恢复不能造成两个同名的人。
    const taken=members.find(item=>storedMemberId(item)!==id && !item.deletedAt && item.name===member.name);
    if(taken)memberError('MEMBER_CONFLICT','名单里已经有这个名字，请先改名再恢复');
    await repo.transaction(async tx=>{
      const stored=await tx.get('family_members',docId(ctx.familyId,id));
      if(!stored || stored.familyId!==ctx.familyId || storedMemberId(stored)!==id)memberError('MEMBER_CONFLICT','人物资料已变化，请刷新后重试');
      if(!stored.deletedAt)return;
      const {deletedAt,...restored}=stored;
      await tx.set('family_members',docId(ctx.familyId,id),restored);
    });
    return {ok:true,memberId:id};
  }
  /*
   * 记忆之家的名字与主人公名字。
   *
   * 这两个字段原先服务端只读不写、前端也没有编辑界面，是建房间或重置时写死的。
   * 后果是可见的：邀请卡片上朋友看到的永远是默认的「我的拾光房间」；
   * 主人公名为空时，审阅页会渲染成「只有　本人能确认」。
   */
  async function roomProfileUpdate(ctx,event) {
    const has = key => Object.prototype.hasOwnProperty.call(event || {},key);
    const roomName = has('roomName') ? memberText(event.roomName,'记忆之家的名字',{required:true}) : undefined;
    const protagonistName = has('protagonistName') ? memberText(event.protagonistName,'主人公的名字',{required:true}) : undefined;
    if(roomName===undefined && protagonistName===undefined)memberError('MEMBER_INVALID','没有要修改的内容');
    const family=await repo.get('families',ctx.familyId);
    if(!family)throw new Error('没有找到你的记录空间');
    await repo.ensureCollection?.(SNAPSHOT_TABLE);
    await repo.transaction(async tx=>{
      const latest=await tx.get('families',ctx.familyId);
      if(!latest)throw new Error('没有找到你的记录空间');
      const next={...latest};
      if(roomName!==undefined)next.roomName=roomName;
      if(protagonistName!==undefined)next.protagonistName=protagonistName;
      if(next.roomName===latest.roomName && next.protagonistName===latest.protagonistName)return;
      await snapshotFamily(tx,ctx.familyId,latest,'roomProfileUpdate');
      await tx.set('families',ctx.familyId,next);
    });
    return {ok:true,roomName,protagonistName};
  }
  async function assertLegacyTransaction(tx, familyId, story) {
    if (!story) return;
    assertLegacyWritable(story);
    if (story.currentRevisionId) {
      const record=await tx.get('biography_drafts',docId(familyId,story.currentRevisionId));
      if (!record || record.familyId!==familyId || record.storyId!==story.id || record.revision?.id!==story.currentRevisionId || record.revision.storyId!==story.id) throw protocolError();
      assertLegacyWritable(story,record.revision.draft);
    }
  }
  async function repairMissingRevision(tx,familyId,story) {
    if(!story?.currentRevisionId)return story;
    const record=await tx.get('biography_drafts',docId(familyId,story.currentRevisionId));
    if(record?.familyId===familyId && record.storyId===story.id && record.revision?.id===story.currentRevisionId && record.revision.storyId===story.id)return story;
    const repaired={...story,orphanedRevisionId:story.currentRevisionId,currentRevisionId:''};
    await tx.set('stories',docId(familyId,story.id),repaired);
    return repaired;
  }
  const migrationTables=['stories','story_names','biography_drafts','story_migration_items','story_image_links','story_image_job_links'];
  const legacySource = source => ({
    ...((source.stories || []).some(s=>!s.legacy) ? {independentStories:source.stories.filter(s=>!s.legacy).map(s=>({id:s.id,title:s.title})).sort((a,b)=>a.id.localeCompare(b.id))} : {}),
    contributions:[...(source.contributions || [])].sort((a,b)=>String(a.id).localeCompare(String(b.id))),
    deletedStories:[...(source.deletedStories || [])].sort((a,b)=>String(a.key).localeCompare(String(b.key))),
    legacyPersonalDrafts:source.legacyPersonalDrafts || {},
    personalDrafts:source.personalDrafts || {},
    manuscriptRevisions:[...(source.manuscriptRevisions || [])].filter(r=>!r.storyId).sort((a,b)=>String(a.id).localeCompare(String(b.id))),
    legacyImages:[...(source.legacyImages || [])].filter(image=>!image.storyId).sort((a,b)=>String(a._id).localeCompare(String(b._id))),
    legacyImageJobs:[...(source.legacyImageJobs || [])].filter(job=>!job.storyId).sort((a,b)=>String(a._id).localeCompare(String(b._id))),
  });
  const sourceDigest = source => core.hash(core.stable(legacySource(source)));
  async function load(ctx,{includeMemories=true,includeMembers=false,includeMigrationSources=false,readState=false,home=false,keepMemoryHistory=false,memorySources=false}={}) {
    const measure = readState ? measurePerformance : (_operation,work)=>work();
    const readFamily = async () => {
      const family = await measure('state.query.families',()=>repo.get('families',ctx.familyId));
      if (!family) throw new Error('没有找到你的记录空间');
      return family;
    };
    const readCollections = () => Promise.all([
      measure('state.query.stories',()=>repo.all('stories',ctx.familyId)),
      measure('state.query.biography_drafts',()=>repo.all('biography_drafts',ctx.familyId)),
      measure('state.query.story_migration_items',()=>repo.all('story_migration_items',ctx.familyId)),
      includeMemories ? measure('state.query.memories',()=>repo.all('memories',ctx.familyId)) : [],
      includeMembers || includeMemories ? measure('state.query.family_members',()=>repo.all('family_members',ctx.familyId)) : [],
      includeMigrationSources ? repo.all('story_images',ctx.familyId) : [],
      includeMigrationSources ? repo.all('image_jobs',ctx.familyId) : [],
    ]);
    // With access enabled, the service's owner check precedes these reads.
    // They only depend on ctx.familyId; keep command/migration ordering unchanged.
    let family, rows, removedStoryTitles = [];
    if (home || memorySources) {
      const initial = await Promise.all([
        readFamily(),
        memorySources ? [] : measure('state.query.stories',()=>repo.all('stories',ctx.familyId)),
        measure('state.query.memories',()=>repo.all('memories',ctx.familyId,keepMemoryHistory ? undefined : {aiRevisions:false})),
        measure('state.query.family_members',()=>repo.all('family_members',ctx.familyId)),
      ]);
      family = initial[0];
      // Legacy shelves still derive books from personal manuscripts. Keep their
      // full reader until migration is active; a home projection is read-only.
      if (!memorySources && family.storyBooks?.status !== 'active') return load(ctx,{includeMemories,includeMembers,readState});
      // A deleted story is filtered out of the home projection, but the client
      // still holds memories carrying its storyTitle. Report the removed titles
      // as legacy deletedStories entries so those memories cannot derive the
      // book back into existence on the home page or the shelf.
      removedStoryTitles = initial[1].filter(story=>story.familyId===ctx.familyId && story.deletedAt)
        .map(story=>({key:'story:'+story.title,title:story.title,deletedAt:story.deletedAt}));
      const stories = initial[1].filter(story=>story.familyId===ctx.familyId && !story.deletedAt);
      const drafts = await measure('state.query.biography_drafts',()=>Promise.all(stories
        .filter(story=>story.currentRevisionId).map(async story=>{
          const record=await repo.get('biography_drafts',docId(ctx.familyId,story.currentRevisionId));
          return record?.familyId===ctx.familyId && record.storyId===story.id &&
            record.revision?.id===story.currentRevisionId && record.revision.storyId===story.id ? record : undefined;
        })));
      const memories = initial[2].filter(memory=>!memory.deletedAt)
        .map(memory=>{if(keepMemoryHistory)return memory;const {aiRevisions,...current}=memory;return current;});
      rows = [stories,drafts.filter(Boolean),[],memories,initial[3],[],[]];
    } else {
      [family,rows] = readState
        ? await Promise.all([readFamily(),readCollections()])
        : [await readFamily(),await readCollections()];
    }
    const [stories,drafts,pending,memories,members,legacyImages,legacyImageJobs] = rows;
    const membersById=new Map(members.map(member=>[storedMemberId(member),member]));
    const contributions=memories.map(memory=>{
      const member=membersById.get(memory.authorMemberId);
      return {...memory,id:contributionId(memory),...(member ? {authorName:member.name,relation:member.relation} : {})};
    });
    const revisionIds=new Set(drafts.filter(d=>d.revision?.id).map(d=>d.revision.id));
    const visibleStories=stories.map(({_id,migrationSourceDigest,migrationDocumentId,...story})=>
      story.currentRevisionId && !revisionIds.has(story.currentRevisionId)
        ? {...story,orphanedRevisionId:story.currentRevisionId,currentRevisionId:''}
        : story);
    const state={roomName:family.roomName || '',protagonistName:family.protagonistName || '',members:members.map(memberForClient),contributions,stories:visibleStories,
      deletedStories:[...(family.deletedStories || []),...removedStoryTitles],
      draft:drafts.find(d=>d.draftType==='family')?.draft,
      draftSourceFingerprint:drafts.find(d=>d.draftType==='family')?.sourceFingerprint || '',
      personalDrafts:Object.fromEntries(drafts.filter(d=>d.draftType==='personal' && d.memberId && d.draft).map(d=>[d.memberId,d.draft])),
      personalDraftSourceFingerprints:Object.fromEntries(drafts.filter(d=>d.draftType==='personal' && d.memberId).map(d=>[d.memberId,d.sourceFingerprint || ''])),
      manuscriptRevisions:drafts.filter(d=>d.revision).map(d=>d.revision),
      legacyPersonalDrafts:Object.fromEntries(drafts.filter(d=>d.draftType==='personal' && d.memberId && d.draft).map(d=>[d.memberId,d.draft])),legacyImages,legacyImageJobs};
    // 仅供 state() 解析署名：成员 -> accountId。不可枚举，不会进入响应、复制或摘要。
    Object.defineProperty(state,'memberAccountIds',{value:new Map(members.filter(member=>member.accountId).map(member=>[storedMemberId(member),member.accountId]))});
    if (family.storyBooks) state.storyMigration={...family.storyBooks,pending:pending.map(p=>p.item)};
    return state;
  }
  async function state(ctx,event={}) {
    const loaded=await load(ctx,{includeMemories:true,includeMembers:true,readState:true,home:['home','memories'].includes(event.view),keepMemoryHistory:event.view==='memories',memorySources:event.view==='memory-sources'});
    const membersById=new Map(loaded.members.map(member=>[member.id,member]));
    // 投稿作者与当前本人显示在「我的」里起的称呼；并行读取，失败时静默退回档案名。
    const accountOf=memberId=>membersById.get(memberId)?.role==='owner' ? undefined : loaded.memberAccountIds?.get(memberId);
    const hasOwnerMember=loaded.members.some(member=>member.role==='owner');
    const authorAccounts=[...new Set([
      ...loaded.contributions.map(memory=>accountOf(memory.authorMemberId)),
      ...(hasOwnerMember && ctx.accountId ? [ctx.accountId] : []),
    ].filter(Boolean))];
    const ownNames=authorAccounts.length
      ? await measurePerformance('state.query.self_names',()=>ownNamesByAccount(repo,authorAccounts))
      : new Map();
    const ownDisplayName=ctx.accountId ? ownNames.get(ctx.accountId) : '';
    const members=ownDisplayName
      ? loaded.members.map(member=>member.role==='owner'
        ? {...member,name:ownDisplayName,avatarText:Array.from(ownDisplayName)[0] || member.avatarText}
        : member)
      : loaded.members;
    let stories=loaded.storyMigration?.status==='active' ? loaded.stories : loaded.stories.filter(story=>!story.legacy);
    let manuscriptRevisions=loaded.manuscriptRevisions;
    // Read-only enrichment for authorized books:
    // (1) retained copies fill missing draft.introduction & attach sourcePeople/participantCount;
    // (2) owned books attach participantCount from approved co-authors/readers.
    if(ctx.principalId && Array.isArray(stories) && stories.length) {
      let clonedRevs=false, clonedStories=false;
      const setStoryField=(index,patch)=>{
        if(!clonedStories){stories=stories.slice();clonedStories=true;}
        stories[index]={...stories[index],...patch};
      };
      const countApproved=async(famId,stId,skipPrincipal)=>{
        try {
          const dir=await repo.get('story_invite_indexes',docId(famId,stId));
          if(!Array.isArray(dir?.ids) || !dir.ids.length)return 0;
          const principals=new Set();
          for(const invId of dir.ids) {
            const inv=await repo.get('story_invitations',invId);
            if(inv?.status==='approved' && inv.familyId===famId && inv.storyId===stId && inv.recipientPrincipalId && inv.recipientPrincipalId!==skipPrincipal)principals.add(inv.recipientPrincipalId);
          }
          return principals.size;
        } catch { return 0; }
      };
      for(let storyIndex=0; storyIndex<stories.length; storyIndex++) {
        const story=stories[storyIndex];
        if(!story.sourcePolicyRequired) {
          const joined=await countApproved(ctx.familyId,story.id,ctx.principalId);
          if(joined>0)setStoryField(storyIndex,{participantCount:1+joined});
          continue;
        }
        if(!Array.isArray(story.receivedSources) || !story.receivedSources.length)continue;
        const revIndex=story.currentRevisionId && Array.isArray(manuscriptRevisions)
          ? manuscriptRevisions.findIndex(rev=>rev?.id===story.currentRevisionId)
          : -1;
        const rev=revIndex>=0 ? manuscriptRevisions[revIndex] : undefined;
        const needsIntro=Boolean(rev?.draft && rev.draft.introduction===undefined);
        try {
          const info=await authorizedCopySourcePeople(repo,ctx,story);
          if(!info)continue;
          const intro=info.sourceRev?.revision?.draft?.introduction;
          if(needsIntro && typeof intro==='string' && intro.trim()) {
            if(!clonedRevs){manuscriptRevisions=manuscriptRevisions.slice();clonedRevs=true;}
            manuscriptRevisions[revIndex]={...rev,draft:{...rev.draft,introduction:intro}};
          }
          const joined=await countApproved(info.sourceFamilyId,info.sourceStoryId,info.space.principalId);
          setStoryField(storyIndex,{
            participantCount:Math.max(2,1+joined),
            ...(info.sourcePeople.length ? {sourcePeopleCount:info.sourcePeople.length,sourcePeople:info.sourcePeople} : {}),
          });
        } catch {
          // Read-only enrichment must never block loading the owner's room state.
        }
      }
    }
    return {
      roomStateVersion:1,
      roomName:loaded.roomName,
      protagonistName:loaded.protagonistName,
      members,
      contributions:loaded.contributions.map(memory=>contributionForClient(memory,membersById.get(memory.authorMemberId),ownNames.get(accountOf(memory.authorMemberId)))),
      draft:loaded.draft,
      draftSourceFingerprint:loaded.draftSourceFingerprint,
      personalDrafts:loaded.personalDrafts,
      personalDraftSourceFingerprints:loaded.personalDraftSourceFingerprints,
      deletedStories:loaded.deletedStories,
      storyMigration:loaded.storyMigration,
      stories,
      manuscriptRevisions,
    };
  }
  async function recoverCompletedMigration(ctx) {
    const family=await repo.get('families',ctx.familyId);
    if(!family || family.storyBooks)return null;
    const staged=(await Promise.all(migrationTables.map(table=>repo.all(table,ctx.familyId)))).flat()
      .filter(row=>row.migrationSourceDigest && row.migrationDocumentId);
    // Every non-final batch contains exactly MIGRATION_BATCH_SIZE staged rows.
    // A non-multiple therefore proves the final batch committed before an old
    // client later replaced the narrow family shell and erased only metadata.
    if(!staged.length || staged.length % MIGRATION_BATCH_SIZE===0)return null;
    const digests=new Set(staged.map(row=>row.migrationSourceDigest));
    if(digests.size!==1 || staged.some(row=>row._id!==row.migrationDocumentId))return null;
    const digest=[...digests][0];
    return repo.transaction(async tx=>{
      const latest=await tx.get('families',ctx.familyId);
      if(latest?.storyBooks)return latest.storyBooks.status==='active' ? {status:'active'} : null;
      await snapshotFamily(tx,ctx.familyId,latest,'migrationComplete');
      await tx.set('families',ctx.familyId,{...latest,storyBooks:{version:1,status:'active',cursor:staged.length,total:staged.length,sourceDigest:digest,recoveredAt:now()}});
      return {status:'active',recovered:staged.length};
    });
  }
  async function command(ctx,event) {
    const input={...event,familyId:ctx.familyId};
    // Saving edits only needs current manuscripts. Keep all memory provenance,
    // and point-read the submitted revision ID to preserve collision rejection.
    const writesManuscript=input.action==='save' || input.action==='create' && Boolean(input.revision);
    const bounded=writesManuscript && !input.restoreRevisionId;
    // Linking memories, renaming a book, or creating an EMPTY book only changes
    // one book's metadata. Those actions need stories, current manuscripts and
    // current memories, not every historical draft; a full read outgrows the
    // 20s function limit. Migration state, collision checks and idempotency all
    // still run below on the same bounded projection.
    const metadataOnly=input.action==='link' || input.action==='update' || (input.action==='create' && !input.revision);
    // Soft deletion changes only this book's metadata. Never fetch every
    // manuscript and memory just to mark one book deleted.
    let previous;
    if (input.action==='delete') {
      const [family,story]=await Promise.all([
        repo.get('families',ctx.familyId),
        repo.get('stories',docId(ctx.familyId,String(input.storyId || ''))),
      ]);
      previous={storyMigration:family?.storyBooks,stories:story?.familyId===ctx.familyId && story.id===input.storyId ? [story] : [],manuscriptRevisions:[]};
    } else {
      previous=await load(ctx,{home:bounded || metadataOnly,keepMemoryHistory:bounded});
    }
    if(writesManuscript && typeof input.revision?.id==='string') {
      const existing=await repo.get('biography_drafts',docId(ctx.familyId,input.revision.id));
      if(existing?.revision && !previous.manuscriptRevisions.some(r=>r.id===existing.revision.id)) {
        previous.manuscriptRevisions.push(existing.revision);
      }
    }
    const previousStory=previous.stories.find(story=>story.id===input.storyId);
    const guardsContent=!['delete','restore'].includes(input.action);
    if (guardsContent && previousStory) assertLegacyWritable(previousStory,core.current(previous,previousStory.id).draft);
    if (input.revision?.draft) assertLegacyWritable({},input.revision.draft);
    const opId=docId(ctx.familyId,String(input.requestId)), savedOp=await repo.get('story_operations',opId);
    if(savedOp) {
      if(savedOp.fingerprint!==core.stable(input))throw new Error('请求编号冲突');
      return {ok:true,storyId:savedOp.storyId};
    }
    if(input.action==='resolveAsset') {
      if(typeof input.requestId!=='string' || !/^[a-zA-Z0-9-]{8,100}$/.test(input.requestId))throw new Error('请求编号无效');
      return repo.transaction(async tx=>{
        const family=await tx.get('families',ctx.familyId);
        if(family?.storyBooks?.status!=='active')throw new Error('故事书迁移尚未完成');
        const retry=await tx.get('story_operations',opId);
        if(retry) {
          if(retry.fingerprint!==core.stable(input))throw new Error('请求编号冲突');
          return {ok:true,storyId:retry.storyId};
        }
        const storyId=String(input.storyId || ''), storyDocId=docId(ctx.familyId,storyId);
        let story=await tx.get('stories',storyDocId);
        if(!story || story.deletedAt)throw Object.assign(new Error('这本故事书已不可用，请返回书架'),{code:'STORY_NOT_FOUND'});
        story=await repairMissingRevision(tx,ctx.familyId,story);
        await assertLegacyTransaction(tx,ctx.familyId,story);
        if(story.version!==input.expectedVersion)throw new Error('故事已有更新，请刷新后重试');
        const pendingId=docId(ctx.familyId,String(input.pendingId || '')), pending=await tx.get('story_migration_items',pendingId);
        if(!pending || pending.item.resolvedStoryId || !['image','image-job'].includes(pending.item.kind))throw new Error('此迁移资源已处理，请刷新');
        if(pending.item.kind==='image') {
          const image=await tx.get('story_images',pending.item.imageId);
          if(!image || image.familyId!==ctx.familyId || image.deletedAtMs!==undefined)throw Object.assign(new Error('这张旧图已不可用'),{code:'STORY_NOT_FOUND'});
          const linkId=docId(ctx.familyId,core.hash(storyId+'|'+pending.item.imageId));
          await tx.set('story_image_links',linkId,{familyId:ctx.familyId,storyId,imageId:pending.item.imageId});
          story.imageIds=[...new Set([...(story.imageIds || []),pending.item.imageId])];
        } else {
          const job=await tx.get('image_jobs',pending.item.jobId);
          if(!job || job.familyId!==ctx.familyId)throw Object.assign(new Error('这项旧配图任务已不可用'),{code:'STORY_NOT_FOUND'});
          const linkId=docId(ctx.familyId,core.hash(storyId+'|'+pending.item.jobId));
          await tx.set('story_image_job_links',linkId,{familyId:ctx.familyId,storyId,jobId:pending.item.jobId});
        }
        pending.item.resolvedStoryId=storyId;
        story.version++;story.updatedAt=now();
        await tx.set('story_migration_items',pendingId,pending);
        await tx.set('stories',storyDocId,story);
        await tx.set('story_operations',opId,{familyId:ctx.familyId,fingerprint:core.stable(input),storyId});
        return {ok:true,storyId};
      });
    }
    const stamp=now();
    const next=core.apply(previous,input,stamp), story=core.activeStory(next,input.storyId,true);
    const before=previous.stories.find(s=>s.id===story.id);
    const newRevision=next.manuscriptRevisions?.find(r=>r.id===story.currentRevisionId && !(previous.manuscriptRevisions || []).some(old=>old.id===r.id));
    if (newRevision) assertLegacyWritable(story,newRevision.draft);
    if (newRevision) await repo.ensureCollection?.('story_chapter_edits');
    const imageRefs=newRevision ? new Set(newRevision.draft.chapters.flatMap(c=>[...(c.backdropImageId?[c.backdropImageId]:[]),...c.content.flatMap(i=>i.photoId?.startsWith('photo-ai-')?[ctx.familyId+'_img_'+i.photoId.slice(9)]:[])])) : new Set();
    return repo.transaction(async tx=>{
      const family=await tx.get('families',ctx.familyId);
      if (!family) throw new Error('没有找到你的记录空间');
      if(family.storyBooks?.status!=='active' && !core.isEmptyStoryCreate(input))throw new Error('故事书迁移尚未完成');
      const retry=await tx.get('story_operations',opId);
      if(retry) {
        if(retry.fingerprint!==core.stable(input))throw new Error('请求编号冲突');
        return {ok:true,storyId:retry.storyId};
      }
      let stored=await tx.get('stories',docId(ctx.familyId,story.id));
      if (input.action!=='delete') stored=await repairMissingRevision(tx,ctx.familyId,stored);
      if (guardsContent) await assertLegacyTransaction(tx,ctx.familyId,stored);
      if((before && (!stored || stored.version!==before.version)) || (!before && stored))throw new Error('故事已有更新，请刷新后重试');
      if(input.action==='create' && input.revision) {
        const owner=previous.members.find(m=>!m.deletedAt && m.kind!=='person' && (m.role==='owner' || m.relation==='自己'));
        for(const id of story.memoryIds) {
          const memory=await getMemory(tx,ctx.familyId,id);
          if(!memory || memory.deletedAt || memory.scope!=='personal' || !owner || memory.authorMemberId!==owner.id ||
            memory.sourcePolicyRequired || memory.sourceIds || memory.sourceSystem)throw new Error('故事来源已变化，请重新打开材料');
        }
      }
      for(const id of imageRefs) {
        const image=await tx.get('story_images',id);
        const link=await tx.get('story_image_links',docId(ctx.familyId,core.hash(story.id+'|'+id)));
        let belongs = image && (image.storyId===story.id || (before?.imageIds || []).includes(id) || link?.storyId===story.id);
        if (image?.memoryId && !belongs) {
          const source = await tx.get('memories',docId(ctx.familyId,image.memoryId));
          const owner = source?.authorMemberId ? await tx.get('family_members',docId(ctx.familyId,source.authorMemberId)) : undefined;
          const reference = 'photo-ai-' + id.slice(id.lastIndexOf('_img_')+5);
          const inChapter = newRevision.draft.chapters.some(chapter => chapter.memoryIds.includes(image.memoryId) && chapter.content.some(block => block.photoId===reference));
          belongs = source?.familyId===ctx.familyId && !source.deletedAt && source.scope==='personal' && source.reviewStatus==='confirmed' &&
            !source.sourcePolicyRequired && source.sourceIds===undefined && !source.sourceSystem &&
            owner?.familyId===ctx.familyId && !owner.deletedAt && owner.kind!=='person' && (owner.role==='owner' || owner.relation==='自己') &&
            story.memoryIds.includes(image.memoryId) && inChapter && (source.photoIds || []).includes(reference) &&
            !image.storyId && image.purpose==='illustration' && !image.sourcePolicyRequired && image.sourceIds===undefined &&
            image.requestId===reference.slice(9) && typeof image.fileID==='string' && image.fileID.startsWith('cloud://') &&
            ['png','jpg','jpeg','webp'].some(ext=>image.fileID.endsWith(`/story-images/${ctx.familyId}/memory-${image.memoryId}/${image.requestId}.${ext}`));
        }
        if(!image || image.familyId!==ctx.familyId || !belongs || image.deletedAtMs!==undefined || (image.memoryId && image.moderation!=='pass'))throw Object.assign(new Error('书稿引用了不可用或其他故事的插图'),{code:'STORY_NOT_FOUND'});
        if(image.memoryId && !link) await tx.set('story_image_links',docId(ctx.familyId,core.hash(story.id+'|'+id)),{familyId:ctx.familyId,storyId:story.id,imageId:id});
      }
      if(imageRefs.size)story.imageIds=[...new Set([...(story.imageIds || []),...imageRefs])];
      const nameId=docId(ctx.familyId,core.hash(story.title)),name=await tx.get('story_names',nameId);
      if(!story.deletedAt && name && name.storyId!==story.id)throw new Error('已有同名故事，请换一个名称');
      if(before && (before.title!==story.title || story.deletedAt)) {
        const oldId=docId(ctx.familyId,core.hash(before.title)),old=await tx.get('story_names',oldId);
        if(old?.storyId===story.id)await tx.remove('story_names',oldId);
      }
      if(!story.deletedAt)await tx.set('story_names',nameId,{familyId:ctx.familyId,storyId:story.id,title:story.title});
      if(input.action==='resolve') {
        const id=docId(ctx.familyId,input.pendingId), pending=await tx.get('story_migration_items',id);
        if(!pending || pending.item.resolvedStoryId)throw new Error('此章节已处理，请刷新');
        await tx.set('story_migration_items',id,{familyId:ctx.familyId,item:next.storyMigration.pending.find(p=>p.id===input.pendingId)});
      }
      if(newRevision && await tx.get('biography_drafts',docId(ctx.familyId,newRevision.id)))throw new Error('版本编号冲突');
      if(newRevision)delete newRevision.receivedFromName; // Own edits must not inherit a client-supplied source signature.
      const previousDraft=previous.manuscriptRevisions?.find(r=>r.id===before?.currentRevisionId)?.draft;
      if(newRevision)Object.assign(newRevision,await revisionAttribution(tx,ctx,newRevision.kind==='restore'?'恢复历史版本':draftSummary(previousDraft,newRevision.draft)));
      if(newRevision)await tx.set('biography_drafts',docId(ctx.familyId,newRevision.id),{familyId:ctx.familyId,storyId:story.id,draftType:'story-revision',revision:newRevision});
      if(newRevision){
        const chapterEdits=diffDraftChapterChanges(previousDraft,newRevision.draft);
        for(const edit of chapterEdits){
          await tx.set('story_chapter_edits','flow-edit-'+core.hash(opId+'|'+edit.chapterId),{
            familyId:ctx.familyId,principalId:ctx.principalId||'',storyId:story.id,
            chapterId:edit.chapterId,revisionId:newRevision.id,sourceRevisionId:before?.currentRevisionId||'',
            createdAt:newRevision.savedAt||stamp,changes:edit.changes,
          });
        }
      }
      await tx.set('stories',docId(ctx.familyId,story.id),story);
      if (core.isEmptyStoryCreate(input) && family.storyBooks?.status!=='active') {
        await tx.set('families',ctx.familyId,{...family,independentStoryVersion:(family.independentStoryVersion || 0)+1});
      }
      await tx.set('story_operations',opId,{familyId:ctx.familyId,fingerprint:core.stable(input),storyId:story.id});
      if(publishLetters && newRevision && previousDraft) {
        const oldChapters = new Map(previousDraft.chapters.map(chapter => [chapter.id, chapter]));
        const titleChanged = previousDraft.title !== newRevision.draft.title;
        const updates = newRevision.draft.chapters.flatMap(chapter => {
          const old = oldChapters.get(chapter.id);
          if (!old) return [];
          const changes = moduleChanges(old, chapter);
          const summary = [titleChanged && '修改文章标题', changes.length > 0 && summarizeChanges(changes)].filter(Boolean).join('，');
          return summary ? [{ chapterId: chapter.id, summary }] : [];
        });
        await publishLetters(tx,ctx,story,newRevision,updates);
      }
      return {ok:true,storyId:story.id};
    });
  }
  async function migrate(ctx) {
    const recovered=await recoverCompletedMigration(ctx);
    if(recovered)return recovered;
    if(!migrationReady)throw new Error('新版故事库正在准备，请保留现有内容，稍后再试');
    if(Array.isArray(migrationFamilyIds) && !migrationFamilyIds.includes(ctx.familyId))throw new Error('这个账号尚未进入故事书迁移测试范围');
    let family=await repo.get('families',ctx.familyId);
    if(family?.storyBooks?.status==='active')return {status:'active'};
    if(!family)throw new Error('请先创建记录档案');
    let source=await load(ctx,{includeMigrationSources:true}), digest=sourceDigest(source);
    await repo.transaction(async tx=>{
      const latest=await tx.get('families',ctx.familyId);
      if(!latest.storyBooks)await tx.set('families',ctx.familyId,{...latest,storyBooks:{version:1,status:'preparing',cursor:0,sourceDigest:digest,startedAt:now()}});
      else if(latest.storyBooks.status!=='active' && latest.storyBooks.sourceDigest!==digest)await tx.set('families',ctx.familyId,{...latest,storyBooks:{...latest.storyBooks,status:'restarting',cursor:0,nextSourceDigest:digest}});
      else if(latest.storyBooks.status==='restarting' && latest.storyBooks.nextSourceDigest!==digest)await tx.set('families',ctx.familyId,{...latest,storyBooks:{...latest.storyBooks,nextSourceDigest:digest}});
    });
    family=await repo.get('families',ctx.familyId);
    if(family.storyBooks.status==='restarting') {
      const oldDigest=family.storyBooks.sourceDigest;
      const staged=(await Promise.all(migrationTables.map(async table=>(await repo.all(table,ctx.familyId))
        .filter(row=>row.migrationSourceDigest===oldDigest && row.migrationDocumentId)
        .map(row=>[table,row.migrationDocumentId])))).flat();
      const batch=staged.slice(0,MIGRATION_BATCH_SIZE);
      if(batch.length) {
        await repo.transaction(async tx=>{
          const latest=await tx.get('families',ctx.familyId);
          if(latest.storyBooks?.status!=='restarting' || latest.storyBooks.sourceDigest!==oldDigest)throw new Error('迁移清理状态已变化，请重试');
          for(const [table,id] of batch)await tx.remove(table,id);
        });
        return {status:'restarting',processed:batch.length,remaining:Math.max(0,staged.length-batch.length)};
      }
      source=await load(ctx,{includeMigrationSources:true}); digest=sourceDigest(source);
      await repo.transaction(async tx=>{
        const latest=await tx.get('families',ctx.familyId);
        if(latest.storyBooks?.status!=='restarting' || latest.storyBooks.sourceDigest!==oldDigest)throw new Error('迁移重启状态已变化，请重试');
        await tx.set('families',ctx.familyId,{...latest,storyBooks:{version:latest.storyBooks.version || 1,status:'preparing',cursor:0,sourceDigest:digest,startedAt:now()}});
      });
      family=await repo.get('families',ctx.familyId);
    }
    source=await load(ctx,{includeMigrationSources:true}); digest=sourceDigest(source);
    if(family.storyBooks.sourceDigest!==digest)return migrate(ctx);
    const snapshot=legacySource(source);
    const planned=core.migrate({...source,...snapshot,stories:source.stories.filter(s=>!s.legacy)},ctx.familyId,family.storyBooks.startedAt);
    const chapterOwners=new Map();
    for(const revision of planned.manuscriptRevisions.filter(revision=>revision.storyId))for(const chapter of revision.draft.chapters || []) {
      const owners=chapterOwners.get(chapter.id) || new Set();owners.add(revision.storyId);chapterOwners.set(chapter.id,owners);
    }
    const ownersFor=(record,id)=>{
      const owners=new Set();
      for(const story of planned.stories)if((story.imageIds || []).includes(id))owners.add(story.id);
      for(const owner of chapterOwners.get(record.chapterId) || [])owners.add(owner);
      return [...owners];
    };
    const assetPending=[],imageLinks=[],jobLinks=[];
    for(const image of snapshot.legacyImages) {
      const imageId=image._id || image.imageId, owners=ownersFor(image,imageId);
      if(owners.length===1)imageLinks.push({familyId:ctx.familyId,storyId:owners[0],imageId});
      else assetPending.push({id:'pending-image-'+core.hash(imageId),kind:'image',imageId,reason:owners.length?'这张旧图被多本故事引用，需要保留共享关系':'这张旧图没有唯一的章节归属'});
    }
    const pendingJobStatuses=new Set(['submitted','queued','generating','generated','storing','unknown','expired']);
    for(const job of snapshot.legacyImageJobs.filter(job=>pendingJobStatuses.has(job.status))) {
      const jobId=job._id || job.jobId, owners=ownersFor(job,'');
      if(owners.length===1)jobLinks.push({familyId:ctx.familyId,storyId:owners[0],jobId});
      else assetPending.push({id:'pending-job-'+core.hash(jobId),kind:'image-job',jobId,status:job.status,reason:owners.length?'这项旧配图任务涉及多本故事':'这项旧配图任务没有唯一的章节归属'});
    }
    const staged=(table,id,value)=>[table,id,{...value,migrationSourceDigest:digest,migrationDocumentId:id}];
    const rows=[
      ...planned.stories.filter(s=>s.legacy).map(s=>staged('stories',docId(ctx.familyId,s.id),s)),
      ...planned.stories.filter(s=>s.legacy && !s.deletedAt).map(s=>{const id=docId(ctx.familyId,core.hash(s.title));return staged('story_names',id,{familyId:ctx.familyId,storyId:s.id,title:s.title});}),
      ...planned.manuscriptRevisions.filter(r=>r.storyId).map(r=>{const id=docId(ctx.familyId,r.id);return staged('biography_drafts',id,{familyId:ctx.familyId,storyId:r.storyId,draftType:'story-revision',revision:r});}),
      ...[...planned.storyMigration.pending,...assetPending].map(item=>{const id=docId(ctx.familyId,item.id);return staged('story_migration_items',id,{familyId:ctx.familyId,item});}),
      ...imageLinks.map(link=>{const id=docId(ctx.familyId,core.hash(link.storyId+'|'+link.imageId));return staged('story_image_links',id,link);}),
      ...jobLinks.map(link=>{const id=docId(ctx.familyId,core.hash(link.storyId+'|'+link.jobId));return staged('story_image_job_links',id,link);}),
    ];
    return repo.transaction(async tx=>{
      const latest=await tx.get('families',ctx.familyId);
      if(latest.storyBooks.status==='active')return {status:'active'};
      if((latest.independentStoryVersion || 0)!==(family.independentStoryVersion || 0))throw new Error('新建故事已有变化，请重试迁移');
      if(latest.storyBooks.sourceDigest!==digest)throw new Error('迁移来源已变化，不能激活旧快照');
      const cursor=latest.storyBooks.cursor;
      for(const [table,id,value] of rows.slice(cursor,cursor+MIGRATION_BATCH_SIZE))await tx.set(table,id,value);
      const end=Math.min(cursor+MIGRATION_BATCH_SIZE,rows.length),status=end===rows.length?'active':'preparing';
      await tx.set('families',ctx.familyId,{...latest,storyBooks:{...latest.storyBooks,cursor:end,status,total:rows.length,sourceDigest:digest}});
      return {status,processed:end,total:rows.length};
    });
  }
  async function aiContext(ctx,event) {
    // AI context needs the current manuscript and current memory text only.
    // Reading every historical draft here times out on established accounts.
    const loaded=await load(ctx,{home:true}),story=core.activeStory(loaded,event.storyId);
    if(loaded.storyMigration?.status!=='active')throw new Error('故事库尚未准备好');
    assertLegacyWritable(story,core.current(loaded,story.id).draft);
    if(story.writingMode!=='creative' && event.purpose!=='image')throw new Error('这本书当前使用客观记录');
    const requested=event.memoryIds || story.memoryIds;
    if(!Array.isArray(requested) || requested.some(id=>!story.memoryIds.includes(id)))throw new Error('不能引用其他故事的记忆');
    return {story,draft:core.current(loaded,story.id).draft,memories:loaded.contributions.filter(m=>requested.includes(m.id) && !m.deletedAt && m.scope==='personal'),fingerprint:core.fingerprint(loaded,story.id)};
  }
  return {state,command,migrate,aiContext,memberAdd,memberUpdate,bookPersonUpdate,memberDelete,memberRestore,roomProfileUpdate};
}
module.exports={createHandlers};
