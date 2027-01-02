import test from 'node:test';
import assert from 'node:assert/strict';
type Def=Record<string,any>;
let definition:Def;
const model=():Def=>({bookPeople:true,familyId:'family_owner',copyAvailable:true,story:{id:'story-a',title:'测试书'},
  people:[{id:'person-a',name:'岚',relation:'朋友',isOwner:false}],availablePeople:[{id:'person-b',name:'阿远',relation:'朋友',isOwner:false}],chapters:[{id:'chapter-one',title:'第一章'},{id:'chapter-two',title:'第二章'}],invitations:[] as any[]});
async function setup(respond:(data:Def)=>any=()=>model()) {
  const calls:Def[]=[];
  (globalThis as any).wx={hideShareMenu:()=>{},cloud:{callFunction:async({data}:Def)=>{calls.push(data);return {result:await respond(data)};}}};
  if(!definition){(globalThis as any).Component=(d:Def)=>definition=d;await import('../miniprogram/components/book-people/book-people');}
  const p:Def={...definition.methods,data:structuredClone(definition.data)};p.setData=(v:Def)=>Object.assign(p.data,v);p.onLoad({storyId:'story-a'});
  return {p,calls};
}
const row={currentTarget:{dataset:{key:'person:person-a'}}};
test('web book people can pick one export and verify the applicant without granting by name',async()=>{
  const data=model();
  data.story.id='story-web-1-'+'a'.repeat(32);
  data.chapters.push({id:'chapter-film-123',title:'视频'});
  const {p,calls}=await setup(input=>input.action==='inviteManage'?data:input.action==='inviteCreate'?{invitationId:'web',token:'token'}:{ok:true});
  p.onLoad({storyId:data.story.id});await p.refresh();p.addPerson();
  p.enterName({detail:{value:'岚'}});p.chooseChapters({detail:{value:['chapter-film-123']}});await p.saveAccess();
  assert.deepEqual(calls[1].chapterIds,['chapter-film-123']);
  assert.equal(calls[1].targetMemberId,undefined);
  data.invitations[0].applicants=[{applicantId:'a',status:'pending',displayName:'岚'}];
  await p.refresh();p.openPerson({currentTarget:{dataset:{key:'invite:web'}}});
  (globalThis as any).wx.showModal=async()=>({confirm:true,content:'ABCD1234'});
  await p.confirmPerson({currentTarget:{dataset:{id:'a'}}});
  assert.equal(calls[3].action,'inviteDecide');
  assert.equal(calls[3].verificationCode,'abcd1234');
});
test('book people loads focused metadata in one request, creates a member-ID invitation once and clears the token on hide',async()=>{
  const {p,calls}=await setup(data=>data.action==='inviteManage'?model():{invitationId:'i',token:'secret'});
  await p.refresh();assert.deepEqual(calls.map(c=>c.action),['inviteManage']);assert.equal(calls[0].includePeople,true);
  p.openPerson(row);p.chooseChapters({detail:{value:['chapter-two']}});p.chooseCopy({detail:{value:true}});
  await Promise.all([p.saveAccess(),p.saveAccess()]);assert.equal(calls.length,2);assert.equal(calls[1].targetMemberId,'person-a');
  assert.deepEqual(calls[1].chapterIds,['chapter-two']);assert.deepEqual(calls[1].permissions,{read:true,forward:false,edit:false,copy:true});
  assert.match(p.onShareAppMessage().path,/secret/);assert.equal(p.data.pending,true);
  p.onHide();assert.equal(p.onShareAppMessage().path,'/pages/index/index');assert.deepEqual(p.data.people,[]);
});
test('book people saves selected chapters in one explicit request, refuses empty scope, and keeps local status current',async()=>{
  const data=model();data.invitations=[{invitationId:'i',memberId:'person-a',status:'approved',chapterIds:['chapter-one'],member:{active:true,chapterIds:['chapter-one'],permissions:{read:true,copy:false,edit:false}}}];
  const {p,calls}=await setup(input=>input.action==='inviteManage'?data:{ok:true});await p.refresh();p.openPerson(row);
  p.chooseChapters({detail:{value:[]}});await p.saveAccess();assert.equal(calls.length,1);
  p.chooseChapters({detail:{value:['chapter-two']}});await p.saveAccess();assert.equal(calls.length,2);
  assert.deepEqual(calls[1].chapterIds,['chapter-two']);assert.equal(calls[1].action,'inviteSetAccess');assert.match(p.data.notice,/已保存/);
  p.back();p.openPerson(row);assert.equal(p.data.chapters[1].checked,true);
});
test('person editing handles conflicts without a full-room reload or changed permissions',async()=>{
  let conflict=true;const {p,calls}=await setup(data=>data.action==='inviteManage'?model():conflict?{error:'error',message:'名单里已经有这个名字'}:{ok:true,storyId:'story-a',memberId:'person-a'});
  await p.refresh();p.openPerson(row);p.editPerson();p.enterName({detail:{value:'新称呼'}});
  await p.savePerson();assert.match(p.data.notice,/已经有/);assert.equal(p.data.editing,true);
  conflict=false;await p.savePerson();assert.deepEqual(calls.map(c=>c.action),['inviteManage','bookPersonUpdate','bookPersonUpdate']);
  assert.equal(calls[1].storyId,'story-a');assert.equal(calls[2].storyId,'story-a');
  assert.equal(p.data.people[0].name,'新称呼');assert.equal(p.data.editing,false);
});
test('late reads/writes cannot repopulate a hidden people page or leak an invitation token',async()=>{
  let finish:(value:any)=>void=()=>{};
  const {p}=await setup(()=>new Promise(resolve=>finish=resolve));const reading=p.refresh();p.onHide();finish(model());await reading;
  assert.deepEqual(p.data.people,[]);assert.equal(p.data.ready,false);
  p.data.hidden=false;p.data.model=model();p.data.familyId='family_owner';p.setData({ready:true,people:[{key:'person:person-a',memberId:'person-a',name:'岚'}]});p.openPerson(row);
  p.chooseChapters({detail:{value:['chapter-one']}});const writing=p.saveAccess();p.onHide();finish({invitationId:'i',token:'late-secret'});await writing;
  assert.equal(p.data.shareReady,false);assert.equal(p.data.shareToken,'');
});
test('denied or old cloud data never enables people permissions; failed invitation is not automatically retried',async()=>{
  const {p,calls}=await setup(()=>({story:{id:'story-a',title:'旧版'},chapters:[],invitations:[]}));
  await p.refresh();assert.equal(p.data.ready,false);assert.match(p.data.notice,/更新云端/);p.addPerson();await p.saveAccess();assert.equal(calls.length,1);
  const failed=await setup(data=>data.action==='inviteManage'?model():Promise.reject(new Error('网络断开')));
  await failed.p.refresh();failed.p.openPerson(row);failed.p.chooseChapters({detail:{value:['chapter-one']}});await failed.p.saveAccess();
  assert.equal(failed.calls.length,2);assert.equal(failed.p.data.shareReady,false);assert.match(failed.p.data.notice,/刷新核对/);
});
test('a person from another book is selected by ID and only added to this book after the invitation receipt',async()=>{
  const {p,calls}=await setup(data=>data.action==='inviteManage'?model():{invitationId:'i',token:'secret'});
  await p.refresh();p.addPerson();p.chooseExisting({detail:{value:'0'}});
  assert.equal(p.data.memberId,'person-b');assert.equal(p.data.people.length,1);
  p.chooseChapters({detail:{value:['chapter-one']}});await p.saveAccess();
  assert.equal(calls[1].targetMemberId,'person-b');assert.equal(p.data.people.length,2);
});
test('editing a selected existing person refreshes the invitation label without changing their identity',async()=>{
  const {p,calls}=await setup(data=>data.action==='inviteManage'?model():data.action==='bookPersonUpdate'?{ok:true,storyId:'story-a',memberId:'person-b'}:{invitationId:'i',token:'secret'});
  await p.refresh();p.addPerson();p.chooseExisting({detail:{value:'0'}});
  assert.equal(p.data.canEditPerson,false);
  p.chooseChapters({detail:{value:['chapter-two']}});await p.saveAccess();
  assert.equal(calls[1].targetMemberId,'person-b');assert.equal(p.data.canEditPerson,true);
  p.editPerson();p.enterName({detail:{value:'远叔'}});await p.savePerson();
  assert.equal(calls[2].action,'bookPersonUpdate');assert.equal(calls[2].storyId,'story-a');assert.equal(calls[2].memberId,'person-b');
  assert.equal(p.data.people.find((person:Def)=>person.memberId==='person-b').name,'远叔');
});
test('an inactive approved invitation must be revoked before creating another and never silently restores access',async()=>{
  const data=model();data.invitations=[{invitationId:'i',memberId:'person-a',status:'approved',chapterIds:['chapter-one'],member:{active:false,chapterIds:[],permissions:{read:false}}}];
  const {p,calls}=await setup(()=>data);await p.refresh();p.openPerson(row);assert.equal(p.data.inactive,true);
  p.chooseChapters({detail:{value:['chapter-two']}});await p.saveAccess();assert.equal(calls.length,1);
});

test('a web collaborator shows as a label on the person, never as a permission',async()=>{
  const data=model();
  data.invitations=[{invitationId:'i',memberId:'person-a',status:'approved',webState:'active',
    chapterIds:['chapter-one'],permissions:{read:true,forward:false,copy:false,edit:false},
    member:{active:true,chapterIds:['chapter-one'],permissions:{read:true,copy:false,edit:false}}}];
  const {p,calls}=await setup(input=>input.action==='inviteManage'?data:{ok:true});
  await p.refresh();
  const row=p.data.people.find((item:Def)=>item.memberId==='person-a');
  assert.match(row.label,/网页已协作/);
  // 只是标注：不带副本权限，也不因此变成作者。
  assert.equal(row.roleType,'reader');
  assert.equal(p.data.authorRows.length,0);
  p.openPerson({currentTarget:{dataset:{key:row.key}}});
  assert.equal(p.data.webCollaborating,true);
  // 网页协作一旦中断（再读时已不带该状态），这一行提示必须消失。
  delete data.invitations[0].webState;
  await p.refresh();
  assert.equal(p.data.people.find((item:Def)=>item.memberId==='person-a').label.includes('网页已协作'),false);
  p.openPerson({currentTarget:{dataset:{key:'person:person-a'}}});
  assert.equal(p.data.webCollaborating,false);
  assert.deepEqual(calls.map((c:Def)=>c.action),['inviteManage','inviteManage']);
});

test('a pending web login is not shown as an active web collaboration',async()=>{
  const data=model();
  data.invitations=[{invitationId:'i',memberId:'person-a',status:'approved',webState:'pending_web_login',
    chapterIds:['chapter-one'],permissions:{read:true,forward:false,copy:false,edit:false},
    member:{active:true,chapterIds:['chapter-one'],permissions:{read:true,copy:false,edit:false}}}];
  const {p}=await setup(input=>input.action==='inviteManage'?data:{ok:true});
  await p.refresh();
  assert.equal(p.data.people.find((item:Def)=>item.memberId==='person-a').label.includes('网页已协作'),false);
});

test('web-only collaborators are listed read-only, never as editable people',async()=>{
  const data=model();
  data.webCollaborators=[
    {authorName:'小林',scopeKind:'chapters',grantedChapterIds:[31],grantedFilmExportedAts:null,
      hasVideoAccess:false,hasRawMaterialAccess:false,pendingWebLogin:false},
    {authorName:'待登录的人',scopeKind:'full',grantedChapterIds:null,grantedFilmExportedAts:null,
      hasVideoAccess:true,hasRawMaterialAccess:true,pendingWebLogin:true}];
  const {p,calls}=await setup(input=>input.action==='inviteManage'?data:{ok:true});
  await p.refresh();
  assert.equal(p.data.webRows.length,2);
  assert.equal(p.data.webRows[0].name,'小林');
  // 说清开了什么：只开 1 章，且不含原始素材与时间线。
  assert.match(p.data.webRows[0].label,/1 章/);
  assert.match(p.data.webRows[0].label,/不含原始素材与时间线/);
  // 还没登录网页的不能说成「正在一起创作」。
  assert.match(p.data.webRows[1].label,/待对方登录网页/);
  assert.match(p.data.webRows[1].label,/含原始素材与时间线/);
  // 网页上的人不能混进作者/读者分组，也不能被当成能点开改权限的人。
  assert.equal(p.data.authorRows.some((r:Def)=>r.name==='小林'),false);
  assert.equal(p.data.readerRows.some((r:Def)=>r.name==='小林'),false);
  assert.equal(p.data.people.some((r:Def)=>r.name==='小林'),false);
  // 只读：不发起任何写请求。
  assert.deepEqual(calls.map((c:Def)=>c.action),['inviteManage']);
});

test('web-only rows disappear when the web roster no longer lists them',async()=>{
  const data=model();
  data.webCollaborators=[{authorName:'小林',scopeKind:'full',grantedChapterIds:null,grantedFilmExportedAts:null,
    hasVideoAccess:true,hasRawMaterialAccess:true,pendingWebLogin:false}];
  const {p}=await setup(input=>input.action==='inviteManage'?data:{ok:true});
  await p.refresh();assert.equal(p.data.webRows.length,1);
  // 网页侧把关系撤了：这一行必须跟着消失，不能留个幽灵。
  data.webCollaborators=[];
  await p.refresh();assert.equal(p.data.webRows.length,0);
});

test('a verified web collaborator is managed through the same people detail, while unverified stays read-only',async()=>{
  const data=model();
  data.story.id='story-web-1-'+'a'.repeat(32);
  data.chapters=[{id:'chapter-web-31',title:'第一章'},{id:'chapter-web-32',title:'第二章'},
    {id:'chapter-film-1767000000000',title:'成片'}];
  const relationId='b'.repeat(64);
  data.webCollaborators=[
    {authorName:'小林',scopeKind:'chapters',grantedChapterIds:[31],grantedFilmExportedAts:null,
      hasVideoAccess:false,hasRawMaterialAccess:false,pendingWebLogin:false,manageable:true,relationId,grantVersion:3},
    {authorName:'待登录的人',scopeKind:'full',grantedChapterIds:null,grantedFilmExportedAts:null,
      hasVideoAccess:true,hasRawMaterialAccess:true,pendingWebLogin:true,manageable:false,
      readOnlyReason:'对方还没登录网页，身份暂时对不上。'}];
  const relation={relationId,authorName:'小林',scopeKind:'chapters',grantedChapterIds:[31],grantedFilmExportedAts:[],
    hasVideoAccess:false,hasRawMaterialAccess:false,role:'author',state:'active',grantVersion:3,grantState:'active',
    preferences:{owner:{push:true,receive:true},friend:{push:false,receive:true}}};
  let stale=false;
  const {p,calls}=await setup(input=>{
    if(input.action==='inviteManage')return data;
    if(input.action==='webCollaborator'){
      if(input.op==='detail')return {ok:true,relation};
      if(input.op==='setAccess')return stale?{ok:false,code:'stale_grant_version',reason:'这期间网页上的权限已经变过了，请刷新后再改。'}:
        {ok:true,grantVersion:4,relation:{...relation,scopeKind:input.scopeKind,
          grantedChapterIds:input.chapterIds||[],grantedFilmExportedAts:input.filmExportedAts||[],grantVersion:4}};
      return {ok:true,grantVersion:4,alreadyRevoked:false};
    }
    return {ok:true};
  });
  p.onLoad({storyId:data.story.id});
  await p.refresh();
  assert.equal(p.data.webRows.length,2);
  assert.equal(p.data.webRows[0].manageable,true);
  assert.equal(p.data.webRows[0].relationId,relationId);
  assert.equal(p.data.webRows[1].manageable,false);
  assert.match(p.data.webRows[1].label,/登录网页/);
  // 身份对不上的行点不动，也不发任何写请求。
  p.openPerson({currentTarget:{dataset:{key:'web:1'}}});
  assert.equal(p.data.detail,false);
  assert.deepEqual(calls.map((c:Def)=>c.action),['inviteManage']);
  // 对得上的行复用同一个详情面板，先读网页侧最新状态。
  p.openPerson({currentTarget:{dataset:{key:'web:0'}}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(p.data.detail,true);
  assert.equal(p.data.webRelation.grantVersion,3);
  assert.equal(p.data.chapters[0].checked,true);
  assert.equal(p.data.chapters[1].checked,false);
  assert.equal(p.data.chapters[2].checked,false);
  assert.equal(calls[1].action,'webCollaborator');
  assert.equal(calls[1].op,'detail');
  assert.equal(calls[1].relationId,relationId);
  // 缩权：只发用户刚勾的章节与成片，带上打开详情时看到的网页版本。
  p.chooseChapters({detail:{value:['chapter-web-31','chapter-film-1767000000000']}});
  await p.saveAccess();
  const set=calls.find((c:Def)=>c.action==='webCollaborator'&&c.op==='setAccess')!;
  assert.equal(set.scopeKind,'chapters_and_films');
  assert.deepEqual(set.chapterIds,[31]);
  assert.deepEqual(set.filmExportedAts,[1767000000000]);
  assert.equal(set.expectedVersion,3);
  assert.equal(p.data.webRelation.grantVersion,4);
  // 过期意图不能静默吞掉：界面要如实说清，且不发第二次写请求。
  stale=true;
  p.chooseChapters({detail:{value:['chapter-web-32']}});
  await p.saveAccess();
  assert.match(p.data.notice,/刷新/);
  assert.equal(calls.filter((c:Def)=>c.action==='webCollaborator'&&c.op==='setAccess').length,2);
  // 撤权沿用同一个关系键与详情里的确认，不另开入口。
  (globalThis as any).wx.showModal=({success}:Def)=>success({confirm:true});
  await p.revoke();
  const revoked=calls.find((c:Def)=>c.action==='webCollaborator'&&c.op==='revoke')!;
  assert.equal(revoked.relationId,relationId);
  assert.equal(revoked.expectedVersion,4);
  assert.equal(p.data.webRelation,null);
});

test('web collaborator rows use one button for verified people and a flat read-only line for the rest',()=>{
  const {readFileSync}=require('node:fs');
  const wxml=readFileSync('miniprogram/components/book-people/book-people.wxml','utf8');
  const block=wxml.slice(wxml.indexOf('<view class="people-list" wx:if="{{webRows.length}}">'),wxml.indexOf('</view>',wxml.indexOf('对得上身份的点开')));
  assert.equal((block.match(/<button/g)||[]).length,1,'只多一个可点入口，且复用 openPerson');
  assert.ok(block.includes('bindtap="openPerson"'));
  assert.ok(block.includes('person-row--flat'),'身份对不上仍是只读行');
  assert.ok(!block.includes('openWebPerson'),'没有另起一个按钮或入口');
});
