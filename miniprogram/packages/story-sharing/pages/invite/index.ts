import {storySharing,Invitation,InviteStatus,ambiguousCandidatesOf,describeInviteeCandidate,pickAmbiguousCandidate,sharingHome,invitationPath,sharedReadPath} from '../../../../services/storySharing';
import {storyCopies,StoryReturn} from '../../../../services/storyCopies';
const statusLabel=(status:string)=>({pending:'等待主人确认',approved:'已加入',rejected:'申请未通过',revoked:'已撤销',expired:'已过期',unrequested:'等待申请'}[status] || '暂不可用');
Page({
  data:{recipient:false,available:false,loading:false,busy:false,title:'',notice:'',displayName:'',inviteeName:'',relation:'',relationOptions:['家人','朋友'],forward:false,edit:false,editAvailable:false,copy:false,copyAvailable:false,shareReady:false,
    chapters:[] as Array<{id:string;title:string;checked:boolean}>,invitations:[] as Array<Invitation & {label:string}>,returns:[] as StoryReturn[],status:null as InviteStatus|null,statusText:''},
  storyId:'',familyId:'',token:'',sceneCode:'',shareToken:'',targetMemberId:'',epoch:0,hidden:false,
  onLoad(options:{storyId?:string;token?:string;scene?:string}={}) {
    this.storyId=options.storyId || '';this.token=options.token || '';this.targetMemberId='';
    let decoded='';
    if(typeof options.scene==='string' && options.scene) {
      try { decoded=decodeURIComponent(options.scene); } catch { decoded=options.scene; }
    }
    this.sceneCode=/^i_[a-f0-9]{20}$/.test(decoded)?decoded:'';
    this.setData({recipient:Boolean(this.token || this.sceneCode)});wx.hideShareMenu();
  },
  onShow(){this.hidden=false;void this.refresh();},
  onHide(){this.hidden=true;this.epoch++;this.shareToken='';this.targetMemberId='';this.familyId='';this.setData({title:'',chapters:[],invitations:[],returns:[],status:null,statusText:'',displayName:'',forward:false,edit:false,editAvailable:false,copy:false,copyAvailable:false,shareReady:false,available:false,busy:false});},
  onUnload(){this.onHide();this.token='';this.sceneCode='';},
  async refresh() {
    const epoch=++this.epoch;this.shareToken='';
    this.setData({loading:true,notice:'',available:false,title:'',chapters:[],invitations:[],returns:[],status:null,statusText:'',forward:false,edit:false,editAvailable:false,copy:false,copyAvailable:false,shareReady:false});
    try {
      // 朋友这一侧只凭邀请本身通行，不依赖主人才有的“亲友邀请已开放”能力。
      if(this.data.recipient) {
        const status=await storySharing.status(this.token,this.sceneCode || undefined);if(this.hidden || epoch!==this.epoch)return;
        this.setData({status,statusText:statusLabel(status.status),available:true});
        return;
      }
      const caps=await storySharing.capabilities();if(this.hidden || epoch!==this.epoch)return;
      if(!caps.invitations || !caps.familyId){this.setData({notice:'亲友邀请尚未开放。已有故事不受影响。'});return;}
      this.familyId=caps.familyId;this.setData({editAvailable:caps.sharedEdit===true,copyAvailable:caps.copy===true});
      {
        const result=await storySharing.manage(this.familyId,this.storyId);if(this.hidden || epoch!==this.epoch)return;
        const returns=caps.copy?(await storyCopies.returns()).returns.filter(item=>item.sourceStoryId===this.storyId):[];if(this.hidden || epoch!==this.epoch)return;
        this.setData({available:true,title:result.story.title,chapters:result.chapters.map(c=>({...c,checked:false})),invitations:result.invitations.map(i=>({...i,label:statusLabel(i.status)})),returns});
      }
    } catch(error){if(!this.hidden && epoch===this.epoch)this.setData({notice:error instanceof Error?error.message:'暂时打不开邀请'});}
    finally{if(!this.hidden && epoch===this.epoch)this.setData({loading:false});}
  },
  chooseChapters(event:WechatMiniprogram.CustomEvent<{value:string[]}>) {this.setData({chapters:this.data.chapters.map(c=>({...c,checked:event.detail.value.includes(c.id)}))});},
  chooseForward(event:WechatMiniprogram.CustomEvent<{value:boolean}>) {this.setData({forward:event.detail.value});},
  chooseEdit(event:WechatMiniprogram.CustomEvent<{value:boolean}>) {this.setData({edit:event.detail.value});},
  chooseCopy(event:WechatMiniprogram.CustomEvent<{value:boolean}>) {this.setData({copy:event.detail.value});},
  enterName(event:WechatMiniprogram.Input){this.setData({displayName:event.detail.value});},
  enterInviteeName(event:WechatMiniprogram.Input){this.targetMemberId='';this.setData({inviteeName:event.detail.value});},
  enterRelation(event:WechatMiniprogram.Input){this.setData({relation:event.detail.value});},
  chooseRelation(event:WechatMiniprogram.TouchEvent){const value=String(event.currentTarget.dataset.value || '');this.setData({relation:this.data.relation===value?'':value});},
  async create() {
    if(this.data.busy || !this.data.available || this.data.recipient)return;
    const ids=this.data.chapters.filter(c=>c.checked).map(c=>c.id);
    if(!ids.length){this.setData({notice:'请先选择至少一个章节。'});return;}
    if(!this.data.inviteeName.trim()){this.setData({notice:'请先写下怎么称呼这位家人。'});return;}
    const epoch=this.epoch;this.setData({busy:true,notice:'',shareReady:false});this.shareToken='';
    try {
      const result=this.targetMemberId
        ? await storySharing.create(this.familyId,this.storyId,ids,this.data.forward,this.data.editAvailable && this.data.edit,this.data.copyAvailable && this.data.copy,this.data.inviteeName.trim() || undefined,this.data.relation.trim() || undefined,this.targetMemberId)
        : await storySharing.create(this.familyId,this.storyId,ids,this.data.forward,this.data.editAvailable && this.data.edit,this.data.copyAvailable && this.data.copy,this.data.inviteeName.trim() || undefined,this.data.relation.trim() || undefined);
      if(this.hidden || epoch!==this.epoch)return;
      this.shareToken=result.token;this.setData({shareReady:true,notice:'邀请已生成，24 小时内有效。亲友点开后可一键加入；这份邀请供一位亲友使用。'});
    }catch(error){
      if(this.hidden || epoch!==this.epoch)return;
      const ambiguous=ambiguousCandidatesOf(error);
      if(ambiguous){
        this.setData({notice:error instanceof Error?error.message:'有不止一位同名亲友，请先选择要发给哪一位。'});
        const picked=await pickAmbiguousCandidate(ambiguous);
        if(picked && !this.hidden && epoch===this.epoch){
          this.targetMemberId=picked.memberId;
          this.setData({notice:`已选定「${describeInviteeCandidate(picked)}」，请再点一次「生成阅读邀请」确认发送。`});
        }
        return;
      }
      this.setData({notice:error instanceof Error?error.message:'生成失败；请刷新查看是否已创建，避免重复生成'});
    }
    finally{if(!this.hidden && epoch===this.epoch)this.setData({busy:false});}
  },
  async accept() {
    if(this.data.busy || !this.data.available || !this.data.recipient)return;
    const epoch=this.epoch;this.setData({busy:true,notice:''});
    try {const status=this.data.status?.requireApproval === true
      ? await storySharing.apply(this.token, this.data.status.displayName || this.data.status.inviteeName || '亲友', this.sceneCode || undefined)
      : await storySharing.accept(this.token, this.sceneCode || undefined);if(this.hidden || epoch!==this.epoch)return;
      this.setData({status,statusText:statusLabel(status.status)});
      if(status.status==='approved' && status.familyId && status.storyId)wx.redirectTo({url:sharedReadPath(status.familyId,status.storyId)});}
    catch(error){if(!this.hidden && epoch===this.epoch)this.setData({notice:error instanceof Error?error.message:'暂时没能加入，请稍后重试'});}
    finally{if(!this.hidden && epoch===this.epoch)this.setData({busy:false});}
  },
  /** 主人调整某位家人的权限或可读章节。每次都带上完整的目标状态，服务端据此整体替换。 */
  async changeAccess(event:WechatMiniprogram.TouchEvent|WechatMiniprogram.CustomEvent) {
    if(this.data.busy || !this.data.available)return;
    const dataset=(event.currentTarget as {dataset:Record<string,unknown>}).dataset;
    const invitationId=String(dataset.invitationId || ''),field=String(dataset.field || '');
    const invitation=this.data.invitations.find(item=>item.invitationId===invitationId);
    const member=invitation?.member;if(!invitation || !member?.active)return;
    const chapterId=String(dataset.chapterId || '');
    const next={read:true as const,edit:member.permissions.edit===true,copy:member.permissions.copy===true};
    let chapterIds=member.chapterIds;
    if(field==='edit' || field==='copy')next[field]=Boolean((event as WechatMiniprogram.CustomEvent<{value:boolean}>).detail?.value);
    else if(field==='chapter'){
      chapterIds=member.chapterIds.includes(chapterId)?member.chapterIds.filter(id=>id!==chapterId):[...member.chapterIds,chapterId];
      if(!chapterIds.length){this.setData({notice:'至少要留一个章节；不想再分享请用“撤销”。'});return;}
    }else return;
    const epoch=this.epoch;this.setData({busy:true,notice:''});
    try{await storySharing.setAccess(this.familyId,this.storyId,invitationId,next,chapterIds);
      if(!this.hidden && epoch===this.epoch){this.setData({busy:false,notice:member.name+' 的权限已更新，马上生效。'});await this.refresh();}}
    catch(error){if(!this.hidden && epoch===this.epoch)this.setData({notice:error instanceof Error?error.message:'没能更新，请刷新后重试'});}
    finally{if(!this.hidden && epoch===this.epoch)this.setData({busy:false});}
  },
  async revoke(event:WechatMiniprogram.TouchEvent) {
    if(this.data.busy || !this.data.available)return;
    const epoch=this.epoch;this.setData({busy:true});
    try {
      const confirmed=await new Promise<boolean>((resolve,reject)=>wx.showModal({title:'撤销这份邀请？',content:'尚未通过的申请将失效，已获准的亲友也不能再读取原稿。',success:r=>resolve(r.confirm),fail:reject}));
      if(!confirmed || this.hidden || epoch!==this.epoch)return;
      await storySharing.revoke(this.familyId,this.storyId,event.currentTarget.dataset.invitationId);
      if(!this.hidden && epoch===this.epoch){this.shareToken='';this.setData({shareReady:false,busy:false});await this.refresh();}
    }catch(error){if(!this.hidden && epoch===this.epoch)this.setData({notice:error instanceof Error?error.message:'撤销失败，请重试'});}
    finally{if(!this.hidden && epoch===this.epoch)this.setData({busy:false});}
  },
  /** 被邀请方主动退出：复用同一张邀请卡，走与主人撤销相同的清理。 */
  async leave() {
    if(this.data.busy || !this.data.recipient || this.data.status?.status!=='approved')return;
    const epoch=this.epoch;this.setData({busy:true,notice:''});
    try {
      const confirmed=await new Promise<boolean>((resolve,reject)=>wx.showModal({title:'退出这本书的协作？',content:'你将不再收到这本书的更新提醒，也不能继续读取授权的章节；你们各自的故事与已保留的副本都不受影响。',success:r=>resolve(r.confirm),fail:reject}));
      if(!confirmed || this.hidden || epoch!==this.epoch)return;
      const result=await storySharing.leave(this.token, this.sceneCode || undefined);
      if(this.hidden || epoch!==this.epoch)return;
      if(result.ok!==true)throw new Error('暂未确认退出结果，请刷新核对。');
      this.setData({notice:'已退出这本书的协作。'});await this.refresh();
    }catch(error){if(!this.hidden && epoch===this.epoch)this.setData({notice:error instanceof Error?error.message:'暂时没能退出，请重试'});}
    finally{if(!this.hidden && epoch===this.epoch)this.setData({busy:false});}
  },
  openStory(){const s=this.data.status;if(s?.status==='approved' && s.familyId && s.storyId)wx.navigateTo({url:sharedReadPath(s.familyId,s.storyId)});},
  onShareAppMessage(){return this.shareToken && this.data.shareReady?{...sharingHome,title:'邀请你阅读一段故事',path:invitationPath(this.shareToken)}:sharingHome;},
  onShareTimeline(){return {title:sharingHome.title,imageUrl:sharingHome.imageUrl};},
});
