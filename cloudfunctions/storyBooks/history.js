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
const FIELD_EVENTS = 40, FIELD_TEXT = 400;
const clipField = value => Array.from(String(value ?? '')).slice(0,FIELD_TEXT).join('');
const missingCollection = error => /collection.*(?:not exist|not found)|DATABASE_COLLECTION_NOT_EXIST/i.test(String(error?.message||error?.errMsg||error));

/*
 * "每个编辑栏都有来历": reuse the immutable story_chapter_edits receipts instead of
 * creating a second history. Owner-only (the caller is inside the service's owner
 * guards), scoped to one story and one chapter, and the blockId is the persistent
 * identity of a text/image block.
 * A server-written "added" change with no previous value IS the field's creation
 * record: the receipt supplies the real creation time and creator, so no extra
 * collection, field or write path is needed. If the earliest visible record is a
 * "changed" (older draft predates the receipts), the creation time is unknown and
 * stays explicitly unrecorded; show the earliest visible record instead. Never
 * fill the gap with migration time or the first open time.
 */
async function readFieldHistory(repo,ctx,story,chapterId,optionalRows){
  if(!/^chapter-[a-z0-9-]{1,60}$/.test(chapterId))throw identityError();
  const rows=await optionalRows('story_chapter_edits',FIELD_FIELDS,{storyId:story.id,chapterId});
  const events=rows.filter(row=>row?.familyId===ctx.familyId&&row.storyId===story.id&&row.chapterId===chapterId&&typeof row.createdAt==='string')
    .sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt))||String(a.revisionId||'').localeCompare(String(b.revisionId||'')))
    .slice(0,FIELD_EVENTS);
  const names=await ownNamesByPrincipal(repo,events.map(event=>event.principalId));
  const fields=new Map();let textIndex=0,imageIndex=0;
  for(const event of events){
    const by=names.get(event.principalId)||(event.principalId===ctx.principalId&&ctx.principalId?'你':'一位亲友');
    for(const change of Array.isArray(event.changes)?event.changes:[]){
      if(!['text','image','title'].includes(change.kind)||!['added','changed','removed'].includes(change.action))continue;
      const key=change.kind==='title'?'title':String(change.blockId||'');
      if(!key)continue;
      let field=fields.get(key);
      if(!field){
        const label=change.kind==='title'?'章节标题':change.kind==='image'?'图片 '+(++imageIndex):'第 '+(++textIndex)+' 段';
        // Only the FIRST visible record can prove a creation, and only when it is
        // an "added" with no previous value. Established time/creator never move.
        const established=change.action==='added'&&!change.before&&change.kind!=='title';
        field={key,kind:change.kind,label,earliestAt:event.createdAt,earliestBy:by,established,
          establishedAt:established?event.createdAt:'',establishedBy:established?by:'',changes:[]};
        fields.set(key,field);
      }
      field.changes.push({at:event.createdAt,by,action:change.action,before:clipField(change.before),after:clipField(change.after),revisionId:event.revisionId||''});
    }
  }
  return {fields:[...fields.values()]};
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
  if (input.chapterId) return readFieldHistory(repo,ctx,story,input.chapterId,optionalRows);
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
