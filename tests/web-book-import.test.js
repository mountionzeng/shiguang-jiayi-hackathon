const test=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('./helpers/web-import-fixture');
const {webImport}=require('../cloudfunctions/storyDesktopAccess/modules/storyDesktopAccess/webImport');
const {prepareWebImportIdentity,finishWebLogin}=require('../cloudfunctions/drinkingTimeBridge/egress');
const session='a'.repeat(64);
const qr={decision:'confirm',code:'B'.repeat(28),editOriginals:true};
const login={outcome:'confirmed',storySession:session};
const enabled={importing:true,editing:true};
const grants=f=>[...f.data.values()].filter(g=>g.kind==='web-originals');
test('neither preview, denied login, merge conflict, legacy code nor old login grants write access',async()=>{
  for(const [body,result,flags] of [
    [{...qr,decision:'preview'},{outcome:'preview',mode:'login',originalEditing:true,clientHint:'测试'}],
    [{...qr,decision:'deny'},{outcome:'denied'}],[qr,{outcome:'merge_required'}],
    [{...qr,code:'ABC234'},login],[{...qr,editOriginals:false},login],
    [qr,{outcome:'confirmed'}],[qr,login,{...enabled,editing:false}],
  ]){
    const f=fixture();
    const response=await finishWebLogin(f.repo,f.context,body,result,flags||enabled);
    assert.equal(response.storySession,undefined);
    assert.equal(grants(f).length,0);
    if(result.outcome!=='confirmed')assert.equal(f.data.has('story_desktop_grants/'+f.grantId),false);
  }
});
test('cloud original writes preserve metadata but never write the database document ID',async()=>{
  const f=fixture();
  f.options.originalEditing=true;
  await finishWebLogin(f.repo,f.context,qr,login,enabled);
  const editGrantId=grants(f)[0].grantId;
  const key='stories/family_demo_story-demo';
  Object.assign(f.data.get(key),{_id:'family_demo_story-demo',bookTitle:'河边'});
  const book=await f.request({...f.ref,operation:'read',editGrantId});
  await f.request({...f.ref,operation:'writeOriginal',editGrantId,requestId:'cloud-save-001',
    edits:[{action:'edit',blockId:book.chapters[0].content[0].id,text:'新稿'}]});
  assert.equal(f.data.get(key)._id,undefined);
  assert.equal(f.data.get(key).bookTitle,'河边');
  assert.equal(f.data.get(key).version,2);
});
test('QR edit grant revalidates session, alias, ownership, expiration, source policy and revocation at save',async()=>{
  for(const scenario of ['missing','wrong','expired','revoked','wrong-parent','alias','foreign','protected','received','lineage','disabled','provenance']){
    const f=fixture();
    f.options.originalEditing=true;
    const response=await finishWebLogin(f.repo,f.context,qr,login,enabled);
    assert.deepEqual(response,{outcome:'confirmed',originalEditing:true});
    const [grant]=grants(f);
    const read={...f.ref,operation:'read',editGrantId:grant.grantId};
    const book=await f.request(read);
    assert.equal(book.editable,true);
    assert.equal((await f.request({...f.ref,operation:'read'})).editable,undefined);
    const request={...read,operation:'writeOriginal',requestId:'original-test-001',
      edits:[{action:'edit',blockId:book.chapters[0].content[0].id,text:'不可覆盖'}]};
    const story=f.data.get('stories/family_demo_story-demo');
    const revision=f.data.get('biography_drafts/family_demo_revision-one').revision;
    if(scenario==='missing')delete request.editGrantId;
    if(scenario==='wrong')request.editGrantId=f.grantId;
    if(scenario==='expired')grant.expiresAtMs=0;
    if(scenario==='revoked')grant.status='revoked';
    if(scenario==='wrong-parent')grant.parentGrantId='desktop-grant-'+'f'.repeat(64);
    if(scenario==='alias')f.data.get('story_identity_aliases/'+grant.aliasId).status='revoked';
    if(scenario==='foreign')grant.familyId='family_another';
    if(scenario==='protected')story.sourcePolicyRequired=true;
    if(scenario==='received')revision.receivedFromName='亲友';
    if(scenario==='lineage')story.receivedSources=[{sourceFamilyId:'family_other'}];
    if(scenario==='disabled')f.options.originalEditing=false;
    if(scenario==='provenance')revision.draft=require('../cloudfunctions/storyBooks/provenance')
      .materializeOwnedDraft(revision.draft,{familyId:'family_demo',...f.ref});
    await assert.rejects(f.request(request),{code:'story_access_revoked'},scenario);
    assert.equal(story.version,1);
    assert.equal(f.data.get('stories/family_demo_story-demo').currentRevisionId,f.ref.revisionId);
    assert.equal([...f.data.keys()].some(k=>k.startsWith('story_desktop_operations/')),false);
  }
});
test('login identity preparation contains no manuscript; catalog returns only this family metadata',async()=>{
  const f=fixture();await f.ready();
  const grant=f.data.get('story_desktop_grants/'+f.grantId);assert.equal(grant.kind,'web-import');assert.equal(grant.storyId,undefined);
  const result=await f.request({operation:'list',cursor:0});assert.equal(result.stories.length,1);assert.equal(result.stories[0].storyId,'story-demo');
  assert.equal(JSON.stringify(result).includes('河边第一段'),false);assert.equal(JSON.stringify(result).includes('test-openid'),false);
  await assert.rejects(prepareWebImportIdentity(f.repo,{...f.context,OPENID:'another-openid'}));
});
test('saved book exports ordered chapters, empty chapter, original editor and private media bytes without mutating source',async()=>{
  const f=fixture();await f.ready();const before=structuredClone(f.data.get('biography_drafts/family_demo_revision-one'));
  const result=await f.request({operation:'read',...f.ref});assert.deepEqual(result.chapters.map(c=>c.title),['河岸','空章','归家']);assert.equal(result.editorName,'虚构作者');
  assert.equal(result.chapters[0].content[1].photo.available,true);
  const image=await f.request({operation:'media',...f.ref,mediaRef:'photo-demo'});assert.equal(Buffer.from(image.base64,'base64').toString(),'fixture-photo');
  assert.deepEqual(f.data.get('biography_drafts/family_demo_revision-one'),before);assert.equal(JSON.stringify(result).includes('cloud://'),false);
});
test('rejects signed cross-family reads, forged identity, expired permission, stale version and nonce replay',async()=>{
  for(const kind of ['cross','forged','expired','missing-expiry','stale','replay']){
    const f=fixture();await f.ready();const req=f.signed({operation:'read',...f.ref});
    if(kind==='cross')f.data.get('stories/family_demo_story-demo').familyId='family_other';
    if(kind==='forged')req.body.grantId='desktop-grant-'+'0'.repeat(64);
    if(kind==='expired')f.data.get('story_desktop_grants/'+f.grantId).expiresAtMs=0;
    if(kind==='missing-expiry')delete f.data.get('story_desktop_grants/'+f.grantId).expiresAtMs;
    if(kind==='stale')f.data.get('stories/family_demo_story-demo').version=2;
    if(kind==='replay')await webImport(f.repo,req,f.options);
    await assert.rejects(webImport(f.repo,req,f.options));
  }
});
test('does not strip restricted source permissions even when copy/export alone are allowed',async()=>{
  const f=fixture();await f.ready();const row=f.data.get('biography_drafts/family_demo_revision-one');
  const {materializeOwnedDraft}=require('../cloudfunctions/storyBooks/provenance');row.revision.draft=materializeOwnedDraft(row.revision.draft,{familyId:'family_demo',storyId:f.ref.storyId,revisionId:f.ref.revisionId});
  const source='source-'+'a'.repeat(64);row.revision.draft.chapters[0].content[0].sourceIds=[source];
  Object.assign(row.revision.draft,require('../cloudfunctions/storyBooks/core').flatten(row.revision.draft.chapters));
  f.data.set('story_source_policies/'+source,{version:1,parents:[],permissions:{view:true,copy:true,export:true,ai:false,publish:false,forward:false}});
  await assert.rejects(f.request({operation:'read',...f.ref}),{code:'story_access_revoked'});
});
test('missing local image is disclosed; revocation during media download aborts',async()=>{
  const f=fixture();await f.ready();const photo=f.data.get('photos/family_demo__photo-demo');f.data.delete('photos/family_demo__photo-demo');
  const result=await f.request({operation:'read',...f.ref});assert.equal(result.chapters[0].content[1].photo.available,false);assert.equal(result.warnings.length,1);
  f.data.set('photos/family_demo__photo-demo',photo);
  f.options.download=async()=>{f.data.get('story_desktop_grants/'+f.grantId).status='revoked';return Buffer.from('image');};
  await assert.rejects(f.request({operation:'media',...f.ref,mediaRef:'photo-demo'}));
});
test('copied image assets cannot bypass their own source restrictions',async()=>{
  const f=fixture();await f.ready();
  const photoId='photo-copy-'+'b'.repeat(64),source='source-'+'c'.repeat(64),operationId='copy-'+'d'.repeat(64);
  const draft=f.data.get('biography_drafts/family_demo_revision-one').revision.draft;
  draft.chapters[0].content[1].photoId=photoId;
  Object.assign(draft,require('../cloudfunctions/storyBooks/core').flatten(draft.chapters));
  f.data.set('story_copy_assets/family_demo__'+photoId,{familyId:'family_demo',storyId:f.ref.storyId,photoId,status:'active',sourceIds:[source],operationId,
    fileID:`cloud://env/story-sharing/copies/${operationId}/${'e'.repeat(32)}/${photoId}.jpg`});
  const permissions={view:true,copy:true,export:true,ai:true,publish:true,forward:true};
  f.data.set('story_source_policies/'+source,{version:1,parents:[],permissions});
  assert.equal((await f.request({operation:'read',...f.ref})).chapters[0].content[1].photo.available,true);
  for(const action of Object.keys(permissions)){
    permissions[action]=false;
    assert.equal((await f.request({operation:'read',...f.ref})).chapters[0].content[1].photo.available,false);
    await assert.rejects(f.request({operation:'media',...f.ref,mediaRef:photoId}),{code:'media_unavailable'});
    permissions[action]=true;
  }
});
test('an initialized account with no stories lists nothing without creating a book',async()=>{
  const f=fixture();await f.ready();f.data.delete('stories/family_demo_story-demo');
  assert.deepEqual(await f.request({operation:'list',cursor:0}),{stories:[],nextCursor:null});
});
