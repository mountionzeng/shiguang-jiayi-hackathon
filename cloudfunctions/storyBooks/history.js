const {ownNamesByPrincipal}=require('./displayNames');
const {summarizeChanges}=require('./revisionAttribution');
const { identityError } = require('./identity');
const { reconcileLegacyCollabEvents } = require('./blockTimestamps');
const SUMMARY_FIELDS = { familyId:true, storyId:true, 'revision.id':true, 'revision.storyId':true,
  'revision.kind':true, 'revision.label':true, 'revision.savedAt':true, 'revision.editedByPrincipalId':true, 'revision.editorName':true, 'revision.changeSummary':true, 'revision.receivedFromName':true };
const COPY_FIELDS = {familyId:true,storyId:true,revisionId:true,senderName:true};
const EDIT_FIELDS = {familyId:true,storyId:true,revisionId:true,'changes.kind':true,'changes.action':true};
// Version lines need the whole receipt history but only its metadata: never pull
// every before/after body out of the database just to show 「今天 · 第 5 版」.
const FIELD_META_FIELDS = {familyId:true,storyId:true,chapterId:true,revisionId:true,createdAt:true,principalId:true,timeBefore:true,blockMatched:true,
  'changes.kind':true,'changes.action':true,'changes.blockId':true,'changes.at':true,'changes.timeBefore':true,'changes.principalId':true};
const FIELD_FIELDS = {...FIELD_META_FIELDS,sourceRevisionId:true,'changes.before':true,'changes.after':true};
const PRINCIPAL_ID = /^principal_[0-9a-f]{32}$/;
const validPrincipal = value => typeof value === 'string' && PRINCIPAL_ID.test(value) ? value : '';
const FIELD_EVENTS = 40, FIELD_TEXT = 240, TYPING_GAP = 30*1000;
const ANCHOR = 16, MAX_PARTS = 4, PART_CONTEXT = 12;
const chars = value => Array.from(String(value ?? ''));
const missingCollection = error => /collection.*(?:not exist|not found)|DATABASE_COLLECTION_NOT_EXIST/i.test(String(error?.message||error?.errMsg||error));

/*
 * Show only the words around real differences. Equal 16-char windows are
 * anchors; the stretches between them are additions/removals, so shared prose
 * appears once and several distant edits in one paragraph each get a window.
 * `offsets` says where they happened; the receipt keeps the full text untouched.
 */
function focusText(before,after){
  const b=chars(before),a=chars(after);
  if(b.length<=FIELD_TEXT&&a.length<=FIELD_TEXT)return {before:String(before??''),after:String(after??''),offset:0,offsets:[]};
  const B=b.join(''),A=a.join(''),anchors=[];
  let ai=0;
  for(let bi=0;bi+ANCHOR<=b.length;bi+=ANCHOR){
    const piece=B.slice(bi,bi+ANCHOR),found=A.indexOf(piece,ai);
    if(found>=0){anchors.push({bi,ai:found});ai=found+ANCHOR;}
  }
  const slices=[];let pb=0,pa=0;
  for(const anchor of anchors){
    if(anchor.bi>pb||anchor.ai>pa)slices.push({bs:pb,be:anchor.bi,as:pa,ae:anchor.ai});
    pb=anchor.bi+ANCHOR;pa=anchor.ai+ANCHOR;
  }
  if(pb<b.length||pa<a.length)slices.push({bs:pb,be:b.length,as:pa,ae:a.length});
  const parts=slices.slice(0,MAX_PARTS).map(({bs,be,as,ae})=>{
    const bStart=Math.max(0,bs-PART_CONTEXT),bEnd=Math.min(b.length,be+PART_CONTEXT);
    const aStart=Math.max(0,as-PART_CONTEXT),aEnd=Math.min(a.length,ae+PART_CONTEXT);
    return {before:(bStart>0?'…':'')+b.slice(bStart,bEnd).join('')+(bEnd<b.length?'…':''),
      after:(aStart>0?'…':'')+a.slice(aStart,aEnd).join('')+(aEnd<a.length?'…':''),offset:bs};
  });
  const size=()=>parts.reduce((n,p)=>n+chars(p.before).length+chars(p.after).length,0);
  while(parts.length>1&&size()>FIELD_TEXT*2)parts.pop();
  return {before:parts.map(p=>p.before).join(' … '),after:parts.map(p=>p.after).join(' … '),
    offset:parts[0]?.offset||0,offsets:parts.map(p=>p.offset)};
}

/*
 * "每个编辑栏都有来历": reuse the immutable story_chapter_edits receipts instead of
 * creating a second history. Owner-only, scoped to one story and one chapter, with
 * blockId as the persistent identity of a text/image block.
 * A server-written "added" change IS the creation record, so no extra collection,
 * field or write path is needed. Creation and version numbers are decided over
 * ALL receipts (metadata only), so a 40-entry display window can never make an
 * old block look new or hide its version line. Body text is read only for the
 * requested window and only when history details are actually being shown.
 * Consecutive autosaves of one person's continuous typing count as one version.
 */
async function readFieldHistory(repo,ctx,story,chapterId,optionalRows,input){
  if(!/^chapter-[a-z0-9-]{1,60}$/.test(chapterId))throw identityError();
  const before=typeof input.before==='string'?input.before:'';
  // Time alone cannot page through entries that share one timestamp AND one
  // revision (e.g. 41 blocks added by a single save). The stable cursor appends
  // revision|block|ordinal; a plain ISO timestamp remains a valid legacy cursor.
  const CURSOR=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z(?:\|[a-zA-Z0-9-]{0,120}\|(?:title|block-[a-z0-9-]{1,80})\|\d{1,8})?$/;
  if(before&&!CURSOR.test(before))throw identityError();
  const blockId=typeof input.blockId==='string'?input.blockId:'';
  if(blockId&&!/^(?:title|block-[a-z0-9-]{1,80})$/.test(blockId))throw identityError();
  const blocksOnly=input.blocksOnly===1;
  const rows=await optionalRows('story_chapter_edits',FIELD_META_FIELDS,{storyId:story.id,chapterId});
  const events=rows.filter(row=>row?.familyId===ctx.familyId&&row.storyId===story.id&&row.chapterId===chapterId&&typeof row.createdAt==='string')
    .sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt))||String(a.revisionId||'').localeCompare(String(b.revisionId||'')));
  const usable=event=>(Array.isArray(event.changes)?event.changes:[]).filter(change=>
    ['text','image','title'].includes(change.kind)&&['added','changed','removed'].includes(change.action)&&
    (change.kind==='title'||String(change.blockId||'')));
  const keyOf=change=>change.kind==='title'?'title':String(change.blockId||'');
  const isLegacyCollabEvent=event=>String(event?._id||'').startsWith('collab-edit-')&&event.blockMatched!==true;
  const legacyCollabEvents=events.filter(isLegacyCollabEvent);
  const legacyFullByRev=new Map();
  if(legacyCollabEvents.length){
    const legacyRevIds=[...new Set(legacyCollabEvents.map(event=>event.revisionId||'').filter(Boolean))];
    const cmd=repo.command,filter={storyId:story.id,chapterId};
    if(cmd&&typeof cmd.in==='function'&&legacyRevIds.length)filter.revisionId=cmd.in(legacyRevIds);
    const fullLegacy=await optionalRows('story_chapter_edits',FIELD_FIELDS,filter);
    for(const row of fullLegacy){
      if(row?.revisionId)legacyFullByRev.set(row.revisionId,row);
    }
  }
  // Heal legacy index-shifted `collab-edit-*` receipts on read via the shared helper.
  const healedEvents=reconcileLegacyCollabEvents(events,legacyFullByRev);
  const validAt=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?value:'';
  const allPrincipals=[
    ...events.map(event=>event.principalId),
    ...healedEvents.flatMap(({changes})=>changes.map(change=>change.principalId)),
  ];
  const names=await ownNamesByPrincipal(repo,allPrincipals);
  const byOf=principalId=>names.get(principalId)||(principalId===ctx.principalId&&ctx.principalId?'你':'一位亲友');
  // 自己不署名；底层仍带完整 principalId 与显示称呼，界面只按 bySelf 省略。
  const selfOf=principalId=>principalId===ctx.principalId&&!!ctx.principalId;
  // Current body order keeps 「第 N 段」 aligned with the chapter the reader sees.
  const current=story.currentRevisionId?await repo.get('biography_drafts',ctx.familyId+'_'+story.currentRevisionId):undefined;
  const chapter=current?.revision?.draft?.chapters?.find(item=>item.id===chapterId);
  const order=chapter?.content?.length?new Map(chapter.content.map((block,index)=>[block.blockId,index+1])):null;
  let textIndex=0,imageIndex=0;
  const labelFor=(key,kind)=>{
    if(kind==='title')return '章节标题';
    if(kind==='image')return '图片 '+(++imageIndex);
    return order ? (order.get(key)?'第 '+order.get(key)+' 段':'已移出的段落') : '第 '+(++textIndex)+' 段';
  };
  // Group by block. `blockId` is the entry point filter: the version-line tap
  // only asks for one block, so the panel shows that block's history alone.
  const grouped=new Map();
  for(const {event,changes} of healedEvents)for(const change of changes){
    const key=keyOf(change);
    if(blockId&&key!==blockId)continue;
    if(!grouped.has(key))grouped.set(key,{kind:change.kind,rows:[]});
    const rowPrincipalId=validPrincipal(change.principalId)||event.principalId||'';
    grouped.get(key).rows.push({
      event,
      change,
      principalId:rowPrincipalId,
      at:validAt(change.at)||event.createdAt,
      timeBefore:change.timeBefore===true||event.timeBefore===true,
    });
  }
  const fields=new Map();
  for(const [key,group] of grouped){
    group.rows.sort((a,b)=>String(a.at).localeCompare(String(b.at))||String(a.event.revisionId||'').localeCompare(String(b.event.revisionId||'')));
    // Merge continuous typing/autosaves into one logical change before counting.
    const logical=[];
    for(const row of group.rows){
      const last=logical[logical.length-1];
      if(last&&!last.timeBefore&&!row.timeBefore&&last.action==='changed'&&row.change.action==='changed'&&
         row.principalId===last.principalId&&
         Date.parse(row.at)-Date.parse(last.at)<=TYPING_GAP){
        last.rows.push(row);last.at=row.at;continue;
      }
      logical.push({event:row.event,principalId:row.principalId,action:row.change.action,at:row.at,timeBefore:row.timeBefore,rows:[row]});
    }
    const first=logical[0];
    const field={key,kind:group.kind,label:labelFor(key,group.kind),earliestAt:first.at,earliestBy:byOf(first.principalId),earliestBySelf:selfOf(first.principalId),
      earliestTimeBefore:first.timeBefore===true,
      established:first.action==='added'&&group.kind!=='title'&&!first.timeBefore,establishedAt:'',establishedBy:'',establishedBySelf:false,
      version:0,versionKnown:true,latest:null,changes:[],logical};
    fields.set(key,field);
    if(field.established){field.establishedAt=first.at;field.establishedBy=field.earliestBy;field.establishedBySelf=field.earliestBySelf;}
    for(const item of logical){
      if(item.action!=='removed'){
        if(!field.version){field.version=1;if(item.action!=='added'||item.timeBefore)field.versionKnown=false;}
        else field.version+=1;
      }
      const entry={at:item.at,by:byOf(item.principalId),bySelf:selfOf(item.principalId),principalId:item.principalId||'',
        action:item.action,version:field.versionKnown?field.version:0,
        revisionId:item.rows[item.rows.length-1].event.revisionId||'',
        ...(item.timeBefore?{timeBefore:true}:{})};
      item.entry=entry;item.key=key;field.latest=entry;
    }
    if(!field.versionKnown)field.version=0;
  }
  // Window over logical changes (not raw saves); cursor walks one window back.
  // seq is a total order on (time, receipt, block, ordinal), so entries sharing
  // a timestamp and revision still advance one by one instead of stalling.
  const entries=[...fields.values()].flatMap(field=>field.logical.map((item,ordinal)=>({field,item,ordinal})));
  const seq=({field,item,ordinal})=>item.at+'|'+(item.entry?.revisionId||'')+'|'+field.key+'|'+String(ordinal).padStart(8,'0');
  entries.sort((x,y)=>seq(x)<seq(y)?-1:seq(x)>seq(y)?1:0);
  // <= keeps the cursor entry itself: a strict < would drop it at the page
  // boundary. The client's mergeFieldHistory de-duplicates that boundary row.
  const earlier=before?(before.includes('|')?entries.filter(entry=>seq(entry)<=before)
    :entries.filter(entry=>entry.item.at<=before)):entries;
  const window=earlier.slice(-FIELD_EVENTS);
  const hasMore=earlier.length>window.length;
  const nextBefore=window.length?seq(window[0]):'';
  if(!blocksOnly&&window.length){
    // Read only the receipts this window actually needs, by revisionId. A
    // growing createdAt >= cursor range would re-read every earlier full text.
    const ids=[...new Set(window.flatMap(({item})=>item.rows.map(row=>row.event.revisionId||'')))].filter(Boolean);
    const cmd=repo.command,filter={storyId:story.id,chapterId};
    if(cmd&&typeof cmd.in==='function'&&ids.length)filter.revisionId=cmd.in(ids);
    const full=await optionalRows('story_chapter_edits',FIELD_FIELDS,filter);
    const texts=new Map();
    for(const row of full)for(const change of usable(row))texts.set((row.revisionId||'')+'|'+keyOf(change),change);
    for(const {field,item} of window){
      const firstRow=item.rows[0],lastRow=item.rows[item.rows.length-1];
      const beforeText=texts.get((firstRow.event.revisionId||'')+'|'+item.key)?.before||'';
      const afterText=texts.get((lastRow.event.revisionId||'')+'|'+item.key)?.after||'';
      Object.assign(item.entry,focusText(beforeText,afterText));
      field.changes.push(item.entry);
    }
  }
  const out=[...fields.values()].map(({logical,...field})=>field);
  const missingBlocks=(blocksOnly||blockId)&&Array.isArray(chapter?.content)
    ? chapter.content.filter(block=>block?.blockId&&!fields.has(block.blockId)&&(!blockId||block.blockId===blockId)&&
        ((typeof block.photoId==='string'&&Boolean(block.photoId))||typeof block.text==='string'))
    : [];
  if(missingBlocks.length){
    const validAt=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?value:'';
    const earliestOf=values=>values.map(validAt).filter(Boolean).sort((a,b)=>Date.parse(a)-Date.parse(b))[0]||'';
    const isRetainedCopy=story.sourcePolicyRequired===true&&Array.isArray(story.receivedSources)&&story.receivedSources.length>0;
    const sourceOwnerBySourceId=new Map();
    const copyIdBySourceId=new Map();
    let defaultSourceOwner='';
    let chapterCopyId='';
    let sourceOwnerNames=new Map();
    const policyCache=new Map();
    const copyCache=new Map();
    const readPolicyAt=async sourceId=>{
      if(!sourceId)return '';
      if(!policyCache.has(sourceId)){
        let at='';
        try{at=validAt((await repo.get('story_source_policies',sourceId))?.createdAt);}catch{at='';}
        policyCache.set(sourceId,at);
      }
      return policyCache.get(sourceId);
    };
    const readCopyAt=async copyId=>{
      if(!copyId)return '';
      if(!copyCache.has(copyId)){
        let at='';
        try{at=validAt((await repo.get('story_copies',copyId))?.createdAt);}catch{at='';}
        copyCache.set(copyId,at);
      }
      return copyCache.get(copyId);
    };
    if(isRetainedCopy){
      for(const src of story.receivedSources){
        if(src?.sourceId&&src?.sourceOwnerPrincipalId)sourceOwnerBySourceId.set(src.sourceId,src.sourceOwnerPrincipalId);
        if(src?.sourceId&&src?.copyId)copyIdBySourceId.set(src.sourceId,src.copyId);
        if(!chapterCopyId&&src?.destinationChapterId===chapterId&&src?.copyId)chapterCopyId=src.copyId;
        if(!defaultSourceOwner&&src?.sourceOwnerPrincipalId)defaultSourceOwner=src.sourceOwnerPrincipalId;
      }
      const ownerIds=[...new Set([...sourceOwnerBySourceId.values(),defaultSourceOwner].filter(Boolean))];
      if(ownerIds.length)sourceOwnerNames=await ownNamesByPrincipal(repo,ownerIds);
    }
    // 只有无逐块回执且查不到不可变来源凭据时，才查最早一条修订时间；
    // 绝不把全书最新保存时间（current.revision.savedAt / story.updatedAt）盖到旧段落上。
    let earliestRevisionAt=null;
    const getEarliestRevisionAt=async()=>{
      if(earliestRevisionAt!==null)return earliestRevisionAt;
      let at='';
      try{
        const revRows=await optionalRows('biography_drafts',{familyId:true,storyId:true,'revision.id':true,'revision.savedAt':true},{storyId:story.id});
        at=earliestOf(revRows.filter(row=>row?.familyId===ctx.familyId&&row.storyId===story.id).map(row=>row.revision?.savedAt));
      }catch{at='';}
      earliestRevisionAt=at||validAt(story.createdAt)||validAt(current?.revision?.savedAt)||validAt(story.updatedAt)||'';
      return earliestRevisionAt;
    };
    for(const block of missingBlocks){
      const isImage=typeof block.photoId==='string'&&Boolean(block.photoId);
      const isText=typeof block.text==='string';
      const kind=isImage?'image':'text';
      const inherited=isRetainedCopy&&Array.isArray(block.sourceIds)&&block.sourceIds.length>0;
      let at='';
      if(inherited){
        const policyTimes=await Promise.all(block.sourceIds.map(sid=>readPolicyAt(sid)));
        at=earliestOf(policyTimes);
        if(!at){
          const copyIds=[...new Set([...block.sourceIds.map(sid=>copyIdBySourceId.get(sid)).filter(Boolean),...(chapterCopyId?[chapterCopyId]:[])])];
          const copyTimes=await Promise.all(copyIds.map(cid=>readCopyAt(cid)));
          at=earliestOf(copyTimes);
        }
      }
      if(!at)at=await getEarliestRevisionAt();
      if(!at)continue;
      const ownerPrincipalId=inherited
        ?(block.sourceIds.map(sid=>sourceOwnerBySourceId.get(sid)).find(Boolean)||defaultSourceOwner)
        :(ctx.principalId||'');
      const by=inherited
        ?(sourceOwnerNames.get(ownerPrincipalId)||String(story.bookTitle||story.title||'原作者'))
        :(names.get(ctx.principalId)||'你');
      const bySelf=!inherited;
      const entry={
        at,by,bySelf,principalId:ownerPrincipalId,
        action:'added',version:0,revisionId:story.currentRevisionId||'',
        timeBefore:true,
        ...(blocksOnly?{}:focusText('',isText?block.text:block.photoId)),
      };
      out.push({
        key:block.blockId,kind,label:labelFor(block.blockId,kind),
        earliestAt:at,earliestBy:by,earliestBySelf:bySelf,
        earliestTimeBefore:true,
        established:false,establishedAt:'',establishedBy:'',establishedBySelf:false,
        version:0,versionKnown:false,
        latest:entry,
        changes:blocksOnly?[]:[entry],
      });
    }
  }
  return {fields:blocksOnly?out:out.filter(field=>field.changes.length),hasMore,nextBefore};
}

// Called inside the service's existing before/after owner guards. Every detail
// read is authorized again; a list response never grants access to a revision.
async function readHistory(repo, ctx, input) {
  if (!/^story-[a-z0-9-]{1,100}$/.test(input.storyId || '')) throw identityError();
  const story = await repo.get('stories',ctx.familyId+'_'+input.storyId);
  if (!story || story.familyId!==ctx.familyId || story.id!==input.storyId || story.deletedAt) throw identityError();
  const matches = record => record?.familyId===ctx.familyId && record.storyId===story.id &&
    record.revision?.storyId===story.id && typeof record.revision.id==='string';
  if (input.action==='revision') {
    if (!/^revision-[a-zA-Z0-9-]{1,120}$/.test(input.revisionId || '')) throw identityError();
    const record=await repo.get('biography_drafts',ctx.familyId+'_'+input.revisionId);
    if (!matches(record) || record.revision.id!==input.revisionId || !record.revision.draft) throw identityError();
    return {revision:record.revision};
  }
  const optionalRows=async (table,fields,filter={storyId:story.id})=>{
    try{return await repo.all(table,ctx.familyId,fields,filter);}
    catch(error){
      if(missingCollection(error))return [];
      throw error;
    }
  };
  if (input.chapterId) return readFieldHistory(repo,ctx,story,input.chapterId,optionalRows,input);
  const rows=await repo.all('biography_drafts',ctx.familyId,SUMMARY_FIELDS,{storyId:story.id});
  const selected=rows.filter(matches);
  // Modern revisions carry these summaries. Only fill gaps from legacy
  // receipts, without loading unrelated stories or before/after text bodies.
  const [names,copies,edits]=await Promise.all([
    ownNamesByPrincipal(repo,selected.map(row=>row.revision.editedByPrincipalId)),
    selected.some(({revision})=>!revision.receivedFromName) ? optionalRows('story_copies',COPY_FIELDS) : [],
    selected.some(({revision})=>!revision.changeSummary) ? optionalRows('story_chapter_edits',EDIT_FIELDS) : [],
  ]);
  const copiesByRevision=new Map(copies.filter(c=>c.storyId===story.id).map(c=>[c.revisionId,c]));
  const editsByRevision=new Map(edits.filter(e=>e.storyId===story.id).map(e=>[e.revisionId,e]));
  const history=selected.map(({revision:r})=>({id:r.id,storyId:r.storyId,kind:r.kind,label:r.label,savedAt:r.savedAt,
    editorName:names.get(r.editedByPrincipalId)||r.editorName||(r.editedByPrincipalId===ctx.principalId&&ctx.principalId?'你':''),
    receivedFromName:r.receivedFromName||copiesByRevision.get(r.id)?.senderName||'',
    changeSummary:r.changeSummary||(editsByRevision.get(r.id)?.changes
      ?summarizeChanges(editsByRevision.get(r.id).changes):'')}));
  history.sort((a,b)=>String(b.savedAt).localeCompare(String(a.savedAt)) || b.id.localeCompare(a.id));
  return {history};
}
module.exports={readHistory};
