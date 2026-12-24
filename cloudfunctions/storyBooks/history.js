const {ownNamesByPrincipal}=require('./displayNames');
const {summarizeChanges}=require('./revisionAttribution');
const { identityError } = require('./identity');
const SUMMARY_FIELDS = { familyId:true, storyId:true, 'revision.id':true, 'revision.storyId':true,
  'revision.kind':true, 'revision.label':true, 'revision.savedAt':true, 'revision.editedByPrincipalId':true, 'revision.editorName':true, 'revision.changeSummary':true, 'revision.receivedFromName':true };
const COPY_FIELDS = {familyId:true,storyId:true,revisionId:true,senderName:true};
const EDIT_FIELDS = {familyId:true,storyId:true,revisionId:true,'changes.kind':true,'changes.action':true};
// The article save receipt already stores one entry per block: time, editor, action and before/after text.
const FIELD_FIELDS = {familyId:true,storyId:true,chapterId:true,revisionId:true,sourceRevisionId:true,createdAt:true,principalId:true,
  'changes.kind':true,'changes.action':true,'changes.blockId':true,'changes.before':true,'changes.after':true};
const FIELD_EVENTS = 40, FIELD_TEXT = 240, FIELD_CONTEXT = 60;
const chars = value => Array.from(String(value ?? ''));
const missingCollection = error => /collection.*(?:not exist|not found)|DATABASE_COLLECTION_NOT_EXIST/i.test(String(error?.message||error?.errMsg||error));

/*
 * Show the words around the first difference instead of a fixed head cut: a
 * change in the second half of a long paragraph stays visible. `offset` tells
 * the reader how far into the paragraph the change happened. The receipt keeps
 * the full text untouched; only this read view is a short window.
 */
function focusText(before,after){
  const b=chars(before),a=chars(after);
  if(b.length<=FIELD_TEXT&&a.length<=FIELD_TEXT)return {before:String(before??''),after:String(after??''),offset:0};
  let i=0;while(i<Math.min(b.length,a.length)&&b[i]===a[i])i+=1;
  const start=Math.max(0,i-FIELD_CONTEXT),end=start+FIELD_TEXT;
  const clip=arr=>(start>0?'…':'')+arr.slice(start,Math.min(arr.length,end)).join('')+(arr.length>end?'…':'');
  return {before:clip(b),after:clip(a),offset:i};
}

/*
 * "每个编辑栏都有来历": reuse the immutable story_chapter_edits receipts instead of
 * creating a second history. Owner-only (the caller is inside the service's owner
 * guards), scoped to one story and one chapter, and the blockId is the persistent
 * identity of a text/image block.
 * A server-written "added" change with no previous value IS the field's creation
 * record: the receipt supplies the real creation time and creator, so no extra
 * collection, field or write path is needed. Creation is decided over ALL receipts
 * so a 40-receipt display window can never make an old field look new; a restore
 * (added -> removed -> added) keeps its original creation time. If the earliest
 * visible record is a "changed" (older draft predates the receipts), the creation
 * time is unknown and stays explicitly unrecorded. Never fill the gap with
 * migration time or the first open time.
 * Only the newest FIELD_EVENTS receipts are returned; `before` walks further back
 * one window at a time, so frequent edits never hide the newest changes and the
 * whole history stays reachable without an unbounded read.
 */
async function readFieldHistory(repo,ctx,story,chapterId,optionalRows,input){
  if(!/^chapter-[a-z0-9-]{1,60}$/.test(chapterId))throw identityError();
  const before=typeof input.before==='string'?input.before:'';
  if(before&&!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(before))throw identityError();
  const rows=await optionalRows('story_chapter_edits',FIELD_FIELDS,{storyId:story.id,chapterId});
  const events=rows.filter(row=>row?.familyId===ctx.familyId&&row.storyId===story.id&&row.chapterId===chapterId&&typeof row.createdAt==='string')
    .sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt))||String(a.revisionId||'').localeCompare(String(b.revisionId||'')));
  const names=await ownNamesByPrincipal(repo,events.map(event=>event.principalId));
  const byOf=event=>names.get(event.principalId)||(event.principalId===ctx.principalId&&ctx.principalId?'你':'一位亲友');
  // 自己不署名；底层仍带完整 principalId 与显示称呼，界面只按 bySelf 省略。
  const selfOf=event=>event.principalId===ctx.principalId&&!!ctx.principalId;
  const usable=event=>(Array.isArray(event.changes)?event.changes:[]).filter(change=>
    ['text','image','title'].includes(change.kind)&&['added','changed','removed'].includes(change.action)&&
    (change.kind==='title'||String(change.blockId||'')));
  const display=(event,change,version)=>({at:event.createdAt,by:byOf(event),bySelf:selfOf(event),
    principalId:event.principalId||'',action:change.action,version,
    ...focusText(change.before,change.after),revisionId:event.revisionId||''});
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
  // Pass 1 over ALL receipts: creation, earliest visible record, newest change,
  // and each block's own version count. The receipt is per save, not per block:
  // added starts 第 1 版, every later changed/added bumps only that block. Empty
  // saves, retries, layout/pagination changes and other blocks never bump it.
  // Old drafts whose first record is a changed have no reliable 第 1 版, so
  // versionKnown stays false instead of inventing one.
  const meta=new Map(),shown=new Map();
  for(const event of events)for(const change of usable(event)){
    const key=change.kind==='title'?'title':String(change.blockId||'');
    let field=meta.get(key);
    if(!field){
      field={key,kind:change.kind,label:labelFor(key,change.kind),earliestAt:event.createdAt,earliestBy:byOf(event),earliestBySelf:selfOf(event),
        established:change.action==='added'&&!change.before&&change.kind!=='title',establishedAt:'',establishedBy:'',establishedBySelf:false,
        version:0,versionKnown:true,contribution:null,latest:null,changes:[]};
      meta.set(key,field);
    }
    if(change.action!=='removed'){
      if(!field.version){field.version=1;if(change.action!=='added'||change.before)field.versionKnown=false;}
      else field.version+=1;
    }
    const entry=display(event,change,field.versionKnown?field.version:0);
    let byKey=shown.get(event);if(!byKey){byKey=new Map();shown.set(event,byKey);}byKey.set(key,entry);
    if(field.established&&!field.establishedAt){field.establishedAt=event.createdAt;field.establishedBy=byOf(event);field.establishedBySelf=selfOf(event);}
    if(!selfOf(event))field.contribution={at:event.createdAt,by:byOf(event),version:field.versionKnown?field.version:0};
    field.latest=entry;
  }
  // Pass 2: only the newest window (or the window before the cursor) is sent.
  const earlier=before?events.filter(event=>String(event.createdAt)<before):events;
  const window=earlier.slice(-FIELD_EVENTS);
  const hasMore=earlier.length>window.length;
  const nextBefore=window.length?window[0].createdAt:'';
  for(const event of window)for(const change of usable(event)){
    const key=change.kind==='title'?'title':String(change.blockId||'');
    const entry=shown.get(event)?.get(key);
    if(entry)meta.get(key).changes.push(entry);
  }
  return {fields:[...meta.values()].filter(field=>field.changes.length),hasMore,nextBefore};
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
