import { AmbiguousInviteeCandidate, BookPerson, Invitation, ManagedBookPeople, WebCollaborator, WebCollaboratorRelation, ambiguousCandidatesOf, pickAmbiguousCandidate, invitationPath, sharingHome, storySharing } from '../../services/storySharing';
import { takeBookPeople } from '../../services/bookPeopleEntry';
import { invalidatePendingReturns } from '../../services/storyReturnsInbox';

interface PersonRow { key:string; memberId:string; invitationId:string; name:string; avatar:string; relation:string; label:string; isOwner:boolean; roleType:'author'|'reader'|'story';
  relationId?:string; manageable?:boolean }
// 网页侧已经有这条协作关系时，在原有标签后补一个「网页已协作」。它只是提示，
// 不参与任何权限判断——决定能不能读、能不能改的仍然是本地授权。
const webMark=(matched:Invitation[])=>matched.some(inv=>inv.webState==='active')?' · 网页已协作':'';
const label=(inv:Invitation)=>inv.status==='approved'?(inv.member?.active?(inv.returnedFilm?'有回传成片':'已加入'):'权限已关闭')+
  webMark([inv]):
  ({pending:inv.applicants?.some(a=>a.status==='pending')?'待核对接收人':'等待本人加入',expired:'邀请已过期',revoked:'邀请已撤销'}[inv.status] || '待确认');
const roleFor=(person:BookPerson,invitations:Invitation[]):'author'|'reader'|'story'=>{
  if(person.isOwner || person.roleType==='author')return 'author';
  const active=invitations.find(inv=>inv.memberId===person.id && inv.member?.active===true);
  if(active)return (active.member?.permissions?.copy??active.permissions?.copy)===true?'author':'reader';
  return 'story';
};
const rows=(people:BookPerson[],invitations:Invitation[],isCopyView=false):PersonRow[]=>[
  ...people.filter(person=>person.isOwner || person.relation!=='自己').map(person=>{
    const roleType=roleFor(person,invitations);
    // 这个人有关的全部邀请：本地状态与「网页已协作」都从同一批记录读，不额外请求。
    const matched=invitations.filter(inv=>inv.memberId===person.id);
    const base=matched.some(inv=>inv.returnedFilm && inv.member?.active)?'有回传成片':
      person.isOwner?'主笔':person.roleType==='author'?'作者':
      isCopyView && person.roleType==='story'?'故事人物':
      matched.some(inv=>inv.member?.active)?(roleType==='author'?'作者 · 已加入':'读者 · 已加入'):
      matched.some(inv=>inv.status==='pending' && inv.applicants?.some(a=>a.status==='pending'))?'待核对接收人':
      matched.some(inv=>inv.status==='pending')?'等待本人加入':'尚未受邀';
    const web=person.isOwner?'':webMark(matched);
    return {key:'person:'+person.id,memberId:person.id,invitationId:'',name:person.name,avatar:Array.from(person.name)[0] || '忆',relation:person.relation,isOwner:person.isOwner,roleType,
      label:!person.isOwner && person.bound?base+web+' · 已绑定微信':base+web};
  }),
  ...invitations.filter(inv=>!inv.memberId).map(inv=>({key:'invite:'+inv.invitationId,memberId:'',invitationId:inv.invitationId,
    name:inv.inviteeName || inv.member?.name || '亲友',avatar:Array.from(inv.inviteeName || inv.member?.name || '亲')[0],relation:inv.relation || '',label:label(inv),isOwner:false,
    roleType:(inv.member?.active===true?((inv.member?.permissions?.copy??inv.permissions?.copy)===true?'author':'reader'):'story') as 'author'|'reader'|'story'})),
];
const splitGroups=(list:PersonRow[])=>({
  authorRows:list.filter(item=>item.roleType==='author'),
  readerRows:list.filter(item=>item.roleType==='reader'),
  storyRows:list.filter(item=>item.roleType==='story'),
});
/** 小程序勾选键与网页章节编号/成片时间戳互认，沿用 collaborationScope.js 的同一套规则。 */
const webChapterNumber=(id:string):number|null=>{
  const match=/^chapter-web-(.+)$/.exec(id);
  if(!match)return null;
  if(/^[1-9]\d{0,14}$/.test(match[1]))return Number(match[1]);
  // 无独立章节行的平台发布草稿（chapter-web-<40hex>）在网页侧就是 chapterId: 0。
  return /^[a-f0-9]{40}$/.test(match[1]) || match[1]==='0' ? 0 : null;
};
const webFilmAt=(id:string):number|null=>{
  const match=/^chapter-film-([1-9]\d{0,15})$/.exec(id);
  return match?Number(match[1]):null;
};
/** 把网页侧的当前范围填回现有的章节/成片勾选列表，不另做一套选择器。 */
const webRowsFor=(chapters:Array<{id:string;title:string}>,relation:WebCollaboratorRelation)=>
  chapters.map(chapter=>{
    const number=webChapterNumber(chapter.id),film=webFilmAt(chapter.id);
    return {...chapter,checked:number!==null?relation.grantedChapterIds.includes(number):
      film!==null?relation.grantedFilmExportedAts.includes(film):false};
  });
/** 「网页上开了什么」用一句人话说完；范围类型认不出来就只说「已协作」，不猜。 */
const webScopeLabel=(item:WebCollaborator)=>{
  const chapters=item.grantedChapterIds?.length || 0, films=item.grantedFilmExportedAts?.length || 0;
  const scope=item.scopeKind==='full'?'整本书'
    :item.scopeKind==='chapters'?`${chapters} 章`
    :item.scopeKind==='films'?`${films} 部成片`
    :item.scopeKind==='chapters_and_films'?`${chapters} 章 · ${films} 部成片`:'';
  // 原始素材与时间线只有整本共创才开放；没开就得说清，免得主人以为素材也给出去了。
  const material=item.hasRawMaterialAccess?'（含原始素材与时间线）':item.hasVideoAccess?'（含成片）':'（不含原始素材与时间线）';
  return (item.pendingWebLogin?'待对方登录网页':'正在一起创作')+(scope?' · 开放 '+scope:'')+material+
    (!item.manageable && item.readOnlyReason?' · '+item.readOnlyReason:'');
};
/**
 * 网页上已经在协作、本地却没有邀请记录的人。只读一行：不进作者/读者分组
 * （没有本地授权，算不出角色），也不参与任何权限判断。
 */
const webRows=(people:WebCollaborator[]):PersonRow[]=>people.map((item,index)=>({
  key:'web:'+index,memberId:'',invitationId:'',name:item.authorName,avatar:Array.from(item.authorName)[0] || '协',
  relation:'',label:webScopeLabel(item),isOwner:false,roleType:item.hasRawMaterialAccess?'author':'reader',
  manageable:item.manageable===true,relationId:item.manageable===true?item.relationId:undefined,
}));
type RowEvent={currentTarget:{dataset:{key?:string;id?:string}}};
Component({
  properties: { storyId: { type: String, value: '' }, focusMemberId: { type: String, value: '' } },
  observers: { storyId: function(id: string) { if (id) { this.data.focusedOnce=false; this.onLoad({storyId:id}); this.onShow(); } } },
  lifetimes: { detached() { this.onHide(); } },
  pageLifetimes: { hide() { this.onHide(); }, show() { if(this.properties.storyId) this.onShow(); } },
  data:{title:'这本书的人物',people:[] as PersonRow[],authorRows:[] as PersonRow[],readerRows:[] as PersonRow[],storyRows:[] as PersonRow[],webRows:[] as PersonRow[],isCopyView:false,canEditPerson:false,loading:false,busy:false,ready:false,notice:'',detail:false,
    name:'',relation:'',memberId:'',isOwner:false,isNew:false,editing:false,active:false,pending:false,inactive:false,copy:false,copyAvailable:false,
    push:false,receive:true,prefsReady:false,web:false,requests:[] as Invitation['applicants'],webCollaborating:false,
    offerId:'',previewUrl:'',
    chapters:[] as Array<{id:string;title:string;checked:boolean}>,allChaptersChecked:false,emptyHint:[] as string[],records:[] as Array<{id:string;label:string}>,selectedInvitationId:'',shareReady:false,candidates:[] as BookPerson[],
    webRelation:null as WebCollaboratorRelation|null,
  accessStoryId:'',familyId:'',sourceStoryId:'',epoch:0,hidden:false,shareToken:'',model:null as ManagedBookPeople|null,focusedOnce:false },
  methods: {
  onLoad(options:{storyId?:string}={}) {
    this.data.epoch++;this.data.busy=false;this.data.shareToken='';this.data.familyId='';this.data.sourceStoryId='';this.data.model=null;this.data.focusedOnce=false;
    this.data.accessStoryId=options.storyId || '';
    this.setData({title:'这本书的人物',people:[],authorRows:[],readerRows:[],storyRows:[],webRows:[],candidates:[],isCopyView:false,canEditPerson:false,
      chapters:[],allChaptersChecked:false,emptyHint:[],records:[],ready:false,detail:false,shareReady:false,busy:false,loading:false,
      name:'',relation:'',memberId:'',copy:false,notice:'',push:false,receive:true,prefsReady:false,offerId:'',previewUrl:'',webRelation:null,
      web:this.data.accessStoryId.startsWith('story-web-'),requests:[]});
    wx.hideShareMenu();
    const entry=takeBookPeople(this.data.accessStoryId);
    if(entry){this.data.familyId=entry.familyId;const initialRows=rows(entry.people,[],entry.isCopyView);this.setData({title:entry.title,people:initialRows,...splitGroups(initialRows),isCopyView:entry.isCopyView});}
  },
  onShow(){this.data.hidden=false;void this.refresh();},
  onHide(){this.data.hidden=true;this.data.epoch++;this.data.shareToken='';this.data.familyId='';this.data.sourceStoryId='';this.data.model=null;this.data.focusedOnce=false;
    this.setData({offerId:'',previewUrl:''});
    this.setData({title:'这本书的人物',people:[],authorRows:[],readerRows:[],storyRows:[],webRows:[],isCopyView:false,canEditPerson:false,chapters:[],allChaptersChecked:false,emptyHint:[],records:[],candidates:[],ready:false,detail:false,shareReady:false,busy:false,loading:false,name:'',relation:'',memberId:'',copy:false,notice:'',push:false,receive:true,prefsReady:false,webRelation:null});},
  onUnload(){this.onHide();},
  notify(notice:string,toast?:string){this.setData({notice});wx.showToast?.({title:toast || notice,icon:'none'});},
  async refresh():Promise<boolean> {
    if(this.data.busy)return false;
    const epoch=++this.data.epoch;this.data.shareToken='';this.data.model=null;
    this.setData({loading:true,ready:false,detail:false,shareReady:false,notice:'',webRelation:null});
    try {
      if(!this.data.accessStoryId)throw new Error('请从一本书的“人物”入口打开。');
      const result=await storySharing.people(this.data.accessStoryId,this.data.familyId || undefined);
      if(this.data.hidden || epoch!==this.data.epoch)return false;
      if(result.bookPeople!==true){this.setData({people:[],authorRows:[],readerRows:[],storyRows:[],webRows:[],candidates:[],notice:'章节权限需要更新云端服务后才能使用。'});return false;}
      this.data.familyId=result.familyId;this.data.sourceStoryId=result.sourceStoryId || '';this.data.model=result;
      const isCopyView=result.isCopyView===true;
      const candidates=(result.availablePeople || []).filter(person=>!person.isOwner && person.relation!=='自己' && !result.people.some(item=>item.id===person.id));
      const peopleRows=rows(result.people,result.invitations,isCopyView);
      // 网页上有、本地没有邀请记录的人：只列出来，不进分组、不可点开改权限。
      const webOnlyRows=webRows(result.webCollaborators || []);
      this.setData({title:result.story.title,people:peopleRows,...splitGroups(peopleRows),webRows:webOnlyRows,isCopyView,ready:true,copyAvailable:result.copyAvailable,candidates});
      const focusId=this.properties?.focusMemberId || '';
      if(focusId && !this.data.focusedOnce && (peopleRows.some(item=>item.memberId===focusId) || candidates.some(item=>item.id===focusId))){
        this.data.focusedOnce=true;
        this.openPerson({currentTarget:{dataset:{key:'person:'+focusId}}});
      }
      return true;
    }catch(error){if(!this.data.hidden && epoch===this.data.epoch){
      this.setData({people:[],authorRows:[],readerRows:[],storyRows:[],webRows:[],candidates:[],notice:error instanceof Error?error.message:'人物名单暂时打不开，请重试。'});
    }return false;}finally{if(!this.data.hidden && epoch===this.data.epoch)this.setData({loading:false});}
  },
  /** 网页协作者：身份可靠对上的才走得进来，复用文字邀请同一个详情面板。 */
  async openWebPerson(row:PersonRow) {
    if(this.data.busy || !row.relationId)return;
    const storyId=this.data.accessStoryId,relationId=row.relationId;
    if(!/^story-web-[1-9]\d{0,14}-[a-f0-9]{32}$/.test(storyId)){this.notify('请从网页作品的人物入口打开。');return;}
    const epoch=this.data.epoch;
    this.data.shareToken='';
    this.setData({detail:true,isNew:false,editing:false,canEditPerson:false,memberId:'',name:row.name,relation:'',isOwner:false,
      records:[],selectedInvitationId:'',shareReady:false,notice:'',webRelation:null,busy:true,
      active:false,pending:false,inactive:false,prefsReady:false,copy:false,offerId:'',previewUrl:'',requests:[],
      chapters:[],allChaptersChecked:false,emptyHint:[]});
    try{
      const reply=await storySharing.webCollaborator({op:'detail',storyId,relationId});
      if(this.data.hidden || epoch!==this.data.epoch)return;
      if(reply.ok!==true || !reply.relation)throw new Error(reply.reason || '暂时读不到网页上的协作状态，请刷新重试。');
      const relation=reply.relation;
      const chapters=webRowsFor(this.data.model?.chapters || [],relation);
      this.setData({webRelation:relation,chapters,
        allChaptersChecked:chapters.length>0 && chapters.every(chapter=>chapter.checked),
        emptyHint:chapters.length?[]:['网页上没有可对上的章节或成片。']});
    }catch(error){if(!this.data.hidden && epoch===this.data.epoch)
      this.setData({notice:error instanceof Error?error.message:'暂时读不到网页上的协作状态，请刷新重试。'});}
    finally{if(!this.data.hidden && epoch===this.data.epoch)this.setData({busy:false});}
  },
  openPerson(event:RowEvent) {
    if(!this.data.ready || this.data.busy)return;
    const key=event.currentTarget.dataset.key;
    // 网页协作者没有本地邀请，走同一套详情、同一个关系通道，不另开一个页面。
    const webRow=this.data.webRows.find(item=>item.key===key);
    if(webRow){if(webRow.manageable && webRow.relationId)void this.openWebPerson(webRow);return;}
    const row=this.data.people.find(item=>item.key===key) || rows(this.data.candidates,[]).find(item=>item.key===key);
    if(!row || !this.data.model)return;
    if(this.data.isCopyView && row.roleType==='story')return;
    const canEditPerson=!this.data.isCopyView && Boolean(row.memberId) && this.data.people.some(item=>item.memberId===row.memberId);
    const invitations=this.data.model.invitations.filter((inv:Invitation)=>row.memberId?inv.memberId===row.memberId:inv.invitationId===row.invitationId);
    const current=invitations.find((inv:Invitation)=>inv.returnedFilm && inv.member?.active) ||
      invitations.find((inv:Invitation)=>inv.member?.active) || invitations.find((inv:Invitation)=>inv.status==='pending') || invitations[0];
    this.data.shareToken='';
    // 先算好这一份邀请的章节与偏好，再展开详情；否则详情条件块会以空章节
    // 初次渲染，残留「先回到书里保存一个章节」与勾选框同时出现。
    this.selectInvitation(current?.invitationId || '');
    this.setData({detail:true,isNew:false,editing:false,canEditPerson,memberId:row.memberId,name:row.name,relation:row.relation,isOwner:row.isOwner,
      records:invitations.map((inv:Invitation)=>({id:inv.invitationId,label:label(inv)})),shareReady:false,notice:'',webRelation:null});
  },
  selectRecord(event:RowEvent){if(!this.data.busy)this.selectInvitation(event.currentTarget.dataset.id || '');},
  selectInvitation(id:string) {
    const inv=this.data.model?.invitations.find((item:Invitation)=>item.invitationId===id);
    const active=inv?.member?.active===true,scope=active?inv?.member?.chapterIds:inv?.chapterIds;
    const rows=(this.data.model?.chapters || []).map((chapter:{id:string;title:string})=>({...chapter,checked:scope?.includes(chapter.id)===true}));
    // 空态提示与章节行都由列表渲染，自定义组件的条件块不会随 setData 重建。
    const emptyHint=rows.length?[]:['先回到书里保存一个章节，再来邀请。'];
    const allChaptersChecked=rows.length>0 && rows.every(chapter=>chapter.checked);
    // 网页侧已经有这条协作：打开详情就能看到，不必来回切换端去确认。
    const webCollaborating=active && inv?.webState==='active';
    this.setData({selectedInvitationId:id,active,pending:inv?.status==='pending',inactive:inv?.status==='approved' && !active,copy:active?inv?.member?.permissions?.copy===true:inv?.permissions?.copy===true,
      push:inv?.myPrefs?.push==='auto',receive:inv?.myPrefs?.receive!==false,prefsReady:active && !!inv?.myPrefs,
      webCollaborating,
      offerId:active && inv?.returnedFilm || '',previewUrl:'',
      // 公开邀请的申请在小程序里同样要能核对：列表已显示「待核对接收人」，
      // 这里不再按 web 收口，否则主人看得到状态却点不到通过。
      requests:(inv?.applicants||[]).filter(a=>a.status==='pending'),
      chapters:rows,allChaptersChecked,emptyHint});
  },
  async reviewFilm(event:RowEvent){
    const d=this.data,op=event.currentTarget.dataset.key;
    if(op!=='preview' && op!=='adopt' && op!=='decline')return;
    if(!d.web||!d.ready||d.busy||!d.active||!d.receive||!d.offerId||!d.detail||(!d.previewUrl && op==='adopt'))return;
    const {epoch,selectedInvitationId,offerId}=d;
    const current=()=>!d.hidden && d.epoch===epoch && selectedInvitationId===d.selectedInvitationId && d.offerId===offerId;
    this.setData({busy:true,notice:''});
    try{
      const result=await storySharing.reviewFilm(d.familyId,d.accessStoryId,selectedInvitationId,offerId,op);
      if(!current())return;
      if(op==='preview'){
        if(!result.url?.startsWith('https://'))throw new Error('暂时无法预览这版成片。');
        this.setData({previewUrl:result.url});
        return;
      }
      if(!result.ok)throw new Error('请刷新后核对处理结果。');
      const inv=d.model?.invitations.find((item:Invitation)=>item.invitationId===selectedInvitationId);
      if(inv && d.model){
        delete inv.returnedFilm;
        const people=rows(d.model.people,d.model.invitations);
        this.setData({people,...splitGroups(people)});
      }
      this.setData({offerId:'',previewUrl:''});
      this.notify(op==='adopt'?'已加入本作品的视频素材，原剪辑不变。':'已略过，双方的作品不变。');
    }catch(error){if(current())this.notify(op==='adopt'?'尚未确认保存结果，请重试采用。同一版只保存一次。':error instanceof Error?error.message:'处理失败，请刷新重试。');}
    finally{if(!d.hidden && d.epoch===epoch)this.setData({busy:false});}
  },
  async confirmPerson(event:RowEvent){
    const d=this.data,epoch=d.epoch,invite=d.selectedInvitationId;
    const person=d.requests.find(item=>item.applicantId===event.currentTarget.dataset.id);
    if(!person || !d.pending || d.busy || !d.ready)return;
    this.setData({busy:true,notice:''});
    try{
      const answer=await wx.showModal({title:'核对接收人',editable:true,placeholderText:'输入对方提供的 8 位核对码',confirmText:'确认授权'});
      if(!answer.confirm || d.hidden || epoch!==d.epoch || d.selectedInvitationId!==invite)return;
      const code=answer.content?.trim().toLowerCase();
      if(!code || !/^[a-f0-9]{8}$/.test(code)){this.notify('请输入对方提供的 8 位核对码。');return;}
      await storySharing.confirmPerson(d.familyId,d.accessStoryId,invite,person.applicantId,code);
      if(!d.hidden && epoch===d.epoch){this.setData({busy:false});await this.refresh();}
    }catch{if(!d.hidden && epoch===d.epoch)this.notify('暂时无法确认，请核对接收人和核对码。');}
    finally{if(!d.hidden && epoch===d.epoch)this.setData({busy:false});}
  },
  addPerson(){if(!this.data.ready || this.data.busy || this.data.isCopyView)return;this.data.shareToken='';this.selectInvitation('');this.setData({detail:true,isNew:true,editing:true,canEditPerson:false,copy:this.data.copyAvailable,memberId:'',name:'',relation:'',isOwner:false,records:[],shareReady:false,notice:'',webRelation:null});},
  chooseExisting(event:WechatMiniprogram.CustomEvent<{value:string}>) {
    if(this.data.busy || !this.data.model)return;
    const person=this.data.candidates[Number(event.detail.value)];if(!person)return;
    this.openPerson({currentTarget:{dataset:{key:'person:'+person.id}}});
  },
  back(){if(this.data.busy)return;this.data.shareToken='';this.setData({detail:false,shareReady:false,canEditPerson:false,notice:'',offerId:'',previewUrl:'',webRelation:null});},
  editPerson(){if(!this.data.busy && this.data.canEditPerson)this.setData({editing:true});},
  enterName(event:WechatMiniprogram.Input){this.setData({name:event.detail.value});},
  enterRelation(event:WechatMiniprogram.Input){this.setData({relation:event.detail.value});},
  chooseChapters(event:WechatMiniprogram.CustomEvent<{value:string[]}>) {
    if(this.data.busy || this.data.pending)return;
    const chapters=this.data.chapters.map(chapter=>({...chapter,checked:event.detail.value.includes(chapter.id)}));
    this.setData({chapters,allChaptersChecked:chapters.length>0 && chapters.every(chapter=>chapter.checked)});
  },
  toggleAllChapters() {
    if(this.data.busy || this.data.pending || !this.data.chapters.length)return;
    const next=!this.data.allChaptersChecked;
    this.setData({chapters:this.data.chapters.map(chapter=>({...chapter,checked:next})),allChaptersChecked:next});
  },
  chooseCopy(event:WechatMiniprogram.CustomEvent<{value:boolean}>) {if(!this.data.busy && !this.data.pending)this.setData({copy:event.detail.value});},
  /** 偏好选完即保存，只提交自己的那一项；失败回滚，绝不顺带提交原章节授权。 */
  choosePush(event:WechatMiniprogram.CustomEvent<{value:boolean}>){return this.savePrefs('push',event.detail.value);},
  chooseReceive(event:WechatMiniprogram.CustomEvent<{value:boolean}>){return this.savePrefs('receive',event.detail.value);},
  async savePrefs(field:'push'|'receive',value:boolean) {
    if(this.data.busy || !this.data.ready || !this.data.prefsReady || !this.data.selectedInvitationId)return;
    const before=field==='push'?this.data.push:this.data.receive;
    const patch=field==='push'?{push:value}:{receive:value};
    const epoch=this.data.epoch,id=this.data.selectedInvitationId;
    this.setData({...patch,busy:true,notice:''});
    try {
      const targetStoryId=this.data.isCopyView && this.data.sourceStoryId ? this.data.sourceStoryId : this.data.accessStoryId;
      const result=await storySharing.setPrefs(this.data.familyId,targetStoryId,id,
        field==='push'?{push:value?'auto':'ask'}:{receive:value});
      if(this.data.hidden || epoch!==this.data.epoch)return;
      if(result.ok!==true)throw new Error('暂未确认保存结果，请刷新核对。');
      const inv=this.data.model?.invitations.find((item:Invitation)=>item.invitationId===id);
      if(inv?.myPrefs)Object.assign(inv.myPrefs,field==='push'?{push:value?'auto':'ask'}:{receive:value});
      if(field==='receive'){
        invalidatePendingReturns();
        if(!value)this.setData({previewUrl:''});
      }
      this.setData({notice:field==='push'?(value?'已开启推送我的更新。':'已关闭推送我的更新。'):(value?'已接收对方更新。':'已暂停接收更新提醒。')});
    }catch(error){if(!this.data.hidden && epoch===this.data.epoch)
      this.setData({...(field==='push'?{push:before}:{receive:before}),
        notice:(error instanceof Error?error.message:'设置未保存')+'；已撤销刚才的选择，请重试。'});}
    finally{if(!this.data.hidden && epoch===this.data.epoch)this.setData({busy:false});}
  },
  async savePerson(){
    if(this.data.busy || !this.data.ready || !this.data.canEditPerson || !this.data.memberId)return;
    const name=this.data.name.trim(),relation=this.data.relation.trim();if(!name){this.notify('请填写称呼。');return;}
    const epoch=this.data.epoch,storyId=this.data.accessStoryId,memberId=this.data.memberId;
    this.setData({busy:true,notice:''});
    const unsupported='当前云端服务尚未支持按书保存人物资料，请更新云端服务后再试（本次未修改通讯录资料）。';
    try {
      const result=await storySharing.updateBookPerson(storyId,memberId,name,relation);
      if(this.data.hidden || epoch!==this.data.epoch || this.data.accessStoryId!==storyId || this.data.memberId!==memberId)return;
      if(result.ok!==true || result.storyId!==storyId || result.memberId!==memberId)throw new Error(unsupported);
      for(const person of this.data.model?.people || []){
        if(person.id===memberId){
          if(!person.globalName && person.name && person.name!==name)person.globalName=person.name;
          person.name=name;person.relation=relation || '家人';person.avatarText=Array.from(name)[0] || person.avatarText;
        }
      }
      for(const inv of this.data.model?.invitations || []){
        if(inv.memberId===memberId){
          inv.inviteeName=name;
          inv.relation=relation || '家人';
          if(inv.member)inv.member.name=name;
        }
      }
      if(this.data.model){const nextRows=rows(this.data.model.people,this.data.model.invitations,this.data.isCopyView);this.setData({people:nextRows,...splitGroups(nextRows),editing:false});}
      this.notify('人物资料已保存。');
    }catch(error){
      if(this.data.hidden || epoch!==this.data.epoch || this.data.accessStoryId!==storyId)return;
      const code=(error as {code?:string})?.code;
      const message=error instanceof Error?error.message:'保存失败，请重试。';
      const isOldServer=code==='INVALID_INPUT' || /请求编号无效|不支持的故事操作/.test(message);
      this.notify(isOldServer?unsupported:message);
    }
    finally{if(!this.data.hidden && epoch===this.data.epoch)this.setData({busy:false});}
  },
  /** 网页协作者改权：只按用户刚勾的范围缩小，版本号由服务端在已确认的水位上递增。 */
  async saveWebAccess(){
    const relation=this.data.webRelation;
    if(!relation || this.data.busy)return;
    const chapterIds:number[]=[],filmExportedAts:number[]=[];
    for(const chapter of this.data.chapters){
      if(!chapter.checked)continue;
      const number=webChapterNumber(chapter.id),film=webFilmAt(chapter.id);
      if(number!==null)chapterIds.push(number);
      else if(film!==null)filmExportedAts.push(film);
    }
    const scopeKind=chapterIds.length&&filmExportedAts.length?'chapters_and_films':
      chapterIds.length?'chapters':filmExportedAts.length?'films':'';
    if(!scopeKind){this.notify('请至少勾一章或一部成片；要全部停止请用「移除这位网页协作者」。');return;}
    if(chapterIds.includes(0)&&chapterIds.length>1){this.notify('平台发布草稿不能和正文章节一起开放。');return;}
    const epoch=this.data.epoch;
    this.setData({busy:true,notice:''});
    try{
      const reply=await storySharing.webCollaborator({op:'setAccess',storyId:this.data.accessStoryId,
        relationId:relation.relationId,expectedVersion:relation.grantVersion,scopeKind,
        ...(chapterIds.length?{chapterIds}:{}),...(filmExportedAts.length?{filmExportedAts}:{})});
      if(this.data.hidden || epoch!==this.data.epoch)return;
      if(reply.ok!==true || !reply.relation)throw new Error(reply.reason || '权限未保存，请刷新核对。');
      const chapters=webRowsFor(this.data.model?.chapters || [],reply.relation);
      this.setData({webRelation:reply.relation,chapters,
        allChaptersChecked:chapters.length>0 && chapters.every(chapter=>chapter.checked)});
      this.notify('网页上的权限已保存。','权限已保存');
    }catch(error){if(!this.data.hidden && epoch===this.data.epoch)
      this.notify(error instanceof Error?error.message:'权限未保存，请刷新核对后再试。');}
    finally{if(!this.data.hidden && epoch===this.data.epoch)this.setData({busy:false});}
  },
  async selectAmbiguousMember(memberId:string,storyId:string,chapterIds:string[],copyWanted:boolean){
    const refreshed=await this.refresh();
    if(!refreshed || this.data.hidden || this.data.accessStoryId!==storyId || !this.data.ready || !this.data.model)return;
    const found=this.data.people.some(item=>item.memberId===memberId) || this.data.candidates.some(item=>item.id===memberId);
    if(!found){this.notify('所选亲友已不在当前名单中，请刷新后重新核对。');return;}
    this.openPerson({currentTarget:{dataset:{key:'person:'+memberId}}});
    if(!this.data.active && !this.data.pending && !this.data.inactive && !this.data.selectedInvitationId){
      const patch:Record<string,unknown>={copy:this.data.copyAvailable && copyWanted};
      if(chapterIds.length){
        const checkedSet=new Set(chapterIds);
        const nextChapters=this.data.chapters.map(chapter=>({...chapter,checked:checkedSet.has(chapter.id)}));
        patch.chapters=nextChapters;
        patch.allChaptersChecked=nextChapters.length>0 && nextChapters.every(chapter=>chapter.checked);
      }
      this.setData(patch);
    }
  },
  async saveAccess(){
    if(this.data.webRelation)return this.saveWebAccess();
    if(this.data.busy || !this.data.ready || this.data.isOwner || this.data.pending || this.data.inactive)return;
    if(this.data.editing && !this.data.isNew){this.notify('请先保存或取消人物资料编辑。','请先保存人物资料');return;}
    const chapterIds=this.data.chapters.filter(chapter=>chapter.checked).map(chapter=>chapter.id);
    if(!chapterIds.length){
      if(this.data.web)this.notify('请选择章节或成片。');
      else this.notify('请选择至少一个章节；取消全部访问请用“撤销邀请”。','请先勾选至少一个章节');
      return;
    }
    const rawName=this.data.name.trim();
    const targetName=this.data.active?rawName:(rawName || '亲友');
    if(this.data.active && !targetName){this.notify('请填写对方的称呼。');return;}
    const memberId=this.data.memberId || '';
    const copyWanted=this.data.copyAvailable && this.data.copy;
    const resolveUniqueByName=!this.data.web && !this.data.active && !memberId && Boolean(rawName);
    const autoName=!this.data.active && !memberId && !rawName;
    const epoch=this.data.epoch,storyId=this.data.accessStoryId;
    let pickedCandidate:AmbiguousInviteeCandidate|undefined;
    this.setData({busy:true,notice:'',shareReady:false});this.data.shareToken='';
    try {
      if(this.data.active){
        const inv=this.data.model?.invitations.find((item:Invitation)=>item.invitationId===this.data.selectedInvitationId);
        // This screen does not expose original-edit permissions or erase an existing setting.
        await storySharing.setAccess(this.data.familyId,this.data.accessStoryId,this.data.selectedInvitationId,
          {read:true,edit:inv?.member?.permissions.edit===true,copy:copyWanted},chapterIds);
        if(this.data.hidden || epoch!==this.data.epoch)return;
        if(inv?.member){inv.member.chapterIds=chapterIds;inv.member.permissions.copy=copyWanted;}
        if(this.data.offerId){this.setData({busy:false,offerId:'',previewUrl:''});await this.refresh();return;}
        if(this.data.model){const nextRows=rows(this.data.model.people,this.data.model.invitations,this.data.isCopyView);this.setData({people:nextRows,...splitGroups(nextRows)});}
        this.notify(this.data.web?'所选内容的权限已保存。':'章节权限已保存，马上生效。','权限已保存');
      }else{
        const result=await storySharing.invitePerson(this.data.familyId,this.data.accessStoryId,chapterIds,copyWanted,
          {memberId:memberId || undefined,name:targetName,relation:this.data.relation.trim(),...(autoName?{autoName:true}:{}),...(resolveUniqueByName?{resolveUniqueByName:true}:{})});
        if(this.data.hidden || epoch!==this.data.epoch)return;
        const resolvedMemberId=memberId || result.memberId || '';
        this.data.shareToken=result.token;
        const known=this.data.candidates.find(person=>person.id===resolvedMemberId);
        const modelPeople=this.data.model?.people || [];
        const existingIndex=resolvedMemberId?modelPeople.findIndex((person:BookPerson)=>person.id===resolvedMemberId):-1;
        const existingPerson=(existingIndex>=0?modelPeople[existingIndex]:undefined) || known;
        const resolvedName=result.inviteeName || existingPerson?.name || targetName;
        const resolvedRelation=result.relation || existingPerson?.relation || this.data.relation.trim();
        let nextCandidates=this.data.candidates;
        if(resolvedMemberId && existingPerson && this.data.model){
          const prevGlobalName=existingPerson.globalName || (resolvedName!==existingPerson.name?existingPerson.name:undefined);
          const synced:BookPerson={...existingPerson,name:resolvedName,relation:resolvedRelation,
            avatarText:Array.from(resolvedName)[0] || existingPerson.avatarText || '忆'};
          if(prevGlobalName && prevGlobalName!==resolvedName)synced.globalName=prevGlobalName;
          else delete synced.globalName;
          if(existingIndex>=0)this.data.model.people[existingIndex]=synced;
          else {
            this.data.model.people.push(synced);
            nextCandidates=this.data.candidates.filter(person=>person.id!==resolvedMemberId);
          }
        }
        // Reflect the receipt immediately; refresh is only needed to see acceptance.
        this.data.model?.invitations.push({invitationId:result.invitationId,memberId:resolvedMemberId || undefined,inviteeName:resolvedName,relation:resolvedRelation,
          status:'pending',expiresAtMs:Date.now()+86400000,chapterIds,permissions:{read:true,forward:false,copy:copyWanted},applicants:[]});
        const nextRows=this.data.model?rows(this.data.model.people,this.data.model.invitations,this.data.isCopyView):this.data.people;
        const canEditPerson=!this.data.isCopyView && Boolean(resolvedMemberId) && nextRows.some(item=>item.memberId===resolvedMemberId);
        this.setData({selectedInvitationId:result.invitationId,memberId:resolvedMemberId,name:resolvedName,relation:resolvedRelation,pending:true,isNew:false,editing:false,canEditPerson,shareReady:true,candidates:nextCandidates,
          ...(this.data.model?{people:nextRows,...splitGroups(nextRows)}:{})});
        this.notify(this.data.web?'邀请已生成，24 小时内有效。请点下方「发给微信好友」，对方打开后即可加入。':'邀请已生成，24 小时内有效。请点下方「发给微信好友」，对方打开后会自动绑定微信账号并更新人物信息。','邀请已生成，请点发送');
      }
    }catch(error){
      if(this.data.hidden || epoch!==this.data.epoch || this.data.accessStoryId!==storyId)return;
      const ambiguous=ambiguousCandidatesOf(error);
      if(ambiguous){
        this.notify(error instanceof Error?error.message:'有同名亲友，请先明确选择要发给哪一位。');
        pickedCandidate=await pickAmbiguousCandidate(ambiguous);
      }else{
        this.notify((error instanceof Error?error.message:'暂时未完成')+'；请刷新核对后再试，避免重复邀请。',error instanceof Error?error.message:'暂时未完成');
      }
    }
    finally{if(!this.data.hidden && epoch===this.data.epoch)this.setData({busy:false});}
    if(pickedCandidate && !this.data.hidden && epoch===this.data.epoch && this.data.accessStoryId===storyId){
      await this.selectAmbiguousMember(pickedCandidate.memberId,storyId,chapterIds,copyWanted);
    }
  },
  async revoke(){
    if(this.data.busy || !this.data.ready || (!this.data.selectedInvitationId && !this.data.webRelation))return;
    const epoch=this.data.epoch,id=this.data.selectedInvitationId;this.setData({busy:true,notice:''});
    try {
      const isLeave=this.data.isCopyView && Boolean(this.data.sourceStoryId);
      const webRelation=this.data.webRelation;
      const confirmed=await new Promise<boolean>((resolve,reject)=>wx.showModal({
        title:webRelation?'移除这位网页协作者？':isLeave?'退出这本书的协作？':'移除这位亲友？',
        content:webRelation?'对方将不再能继续在网页上协作这本书；已保留的副本不受影响。':
          this.data.web?'将停止后续共享。已经取得的播放链接最多还可使用 20 分钟，已保留的副本不受影响。':isLeave?'你将不再收到这本书的更新提醒，也不能继续读取授权章节；你们各自的故事与已保留的副本都不受影响。':'对方将立刻不能继续读取这本书授权的章节，本书的更新提醒也会停止；你们各自的故事与已保留的副本都不受影响。',
        success:result=>resolve(result.confirm),fail:reject}));
      if(!confirmed || this.data.hidden || epoch!==this.data.epoch)return;
      if(webRelation){
        // 和改权一样先确认这期间网页权限没变过，再按同一个关系键精准撤，不误伤别人。
        const reply=await storySharing.webCollaborator({op:'revoke',storyId:this.data.accessStoryId,
          relationId:webRelation.relationId,expectedVersion:webRelation.grantVersion});
        if(reply.ok!==true)throw new Error(reply.reason || '暂未确认移除结果，请刷新核对。');
      }
      else if(isLeave)await storySharing.leaveStory(this.data.familyId,this.data.sourceStoryId);
      else await storySharing.revoke(this.data.familyId,this.data.accessStoryId,id);
      if(this.data.hidden || epoch!==this.data.epoch)return;
      invalidatePendingReturns();
      if(isLeave){wx.reLaunch({url:'/pages/index/index'});return;}
      this.setData({busy:false});await this.refresh();
    }catch(error){if(!this.data.hidden && epoch===this.data.epoch)this.setData({notice:error instanceof Error?error.message:'暂未确认撤销结果，请刷新。'});}
    finally{if(!this.data.hidden && epoch===this.data.epoch)this.setData({busy:false});}
  },
  onShareAppMessage(){return this.data.shareReady && this.data.shareToken?{...sharingHome,title:'邀请你阅读一段故事',path:invitationPath(this.data.shareToken)}:sharingHome;},
  onShareTimeline(){return {title:sharingHome.title,imageUrl:sharingHome.imageUrl};},
  },
});
