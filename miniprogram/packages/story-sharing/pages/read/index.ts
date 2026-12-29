import {storySharing,SharedChapter,CollabUpdate,sharingHome,invitationPath} from '../../../../services/storySharing';
import {newStoryId} from '../../../../services/storyRecords';
import {saveCurrentStoryId} from '../../../../services/storySelection';
import {copyRequestId,storyCopies} from '../../../../services/storyCopies';
type EditBlock={index:number;text:string};
type LocalDraft={title:string;textBlocks:EditBlock[];revisionId:string;version:number;requestId:string};
type ReadOptions={familyId?:string;storyId?:string;chapterId?:string;direction?:string;sourceFamilyId?:string;sourceStoryId?:string;targetChapterId?:string};
Page({
  data:{loading:false,title:'',coverUrl:'',media:{} as Record<string,string>,memories:[] as Array<{id:string;title:string;text:string;photoIds:string[]}>,chapters:[] as SharedChapter[],notice:'',canInvite:false,canEdit:false,canCopy:false,busy:false,shareReady:false,
    receive:true,canLeave:false,editChapterId:'',editTitle:'',editBlocks:[] as EditBlock[],
    collab:null as CollabUpdate|null,deciding:false},
  keepRequestId:'',keepStoryId:'',
  async returnFilm(event:WechatMiniprogram.TouchEvent){
    const filmId=event.currentTarget.dataset.id,epoch=this.epoch;
    const current=()=>!this.hidden && epoch===this.epoch;
    if(this.data.busy||this.data.loading||!this.data.chapters.some(c=>c.id===filmId && c.canKeepFilm && c.hasFilmCopy))return;
    this.setData({busy:true,notice:''});
    try{
      const {versions}=await storySharing.returnVersions(this.familyId,this.storyId,filmId);
      if(!current())return;
      if(!versions.length){this.setData({notice:'请先在自己的剪辑里导出成片。'});return;}
      const label=(v:typeof versions[number])=>new Date(v.createdAt+8*3600000).toISOString().slice(0,19).replace('T',' ')+' · '+Math.round(v.durationSec)+'秒';
      let page=0;
      while(current()){
        const batch=versions.slice(page,page+5),itemList=batch.map(label);
        if(page+5<versions.length)itemList.push('更早的版本');
        const choice=await new Promise<number>(resolve=>wx.showActionSheet({itemList,success:r=>resolve(r.tapIndex),fail:()=>resolve(-1)}));
        if(!current()||choice<0)return;
        if(choice===5){page+=5;continue;}
        const selected=batch[choice];
        const send=await new Promise<boolean>(resolve=>wx.showModal({title:'回传给原作者？',content:'《'+this.data.title+'》\n'+label(selected)+'\n只发送这版成片，不含工程和原素材。对方可以保留。',confirmText:'回传',success:r=>resolve(r.confirm),fail:()=>resolve(false)}));
        if(!current()||!send)return;
        const result=await storySharing.sendFilm(this.familyId,this.storyId,filmId,selected.createdAt);
        if(current()&&result.ok)this.setData({notice:'已回传，等待原作者查看。'});
        return;
      }
    }catch(error){if(current())this.setData({notice:error instanceof Error?error.message:'暂时无法回传，请稍后重试。'});}
    finally{if(current())this.setData({busy:false});}
  },
  familyId:'',storyId:'',chapterId:'',direction:'',sourceFamilyId:'',sourceStoryId:'',targetChapterId:'',
  revisionId:'',version:0,draftScope:'',epoch:0,hidden:false,shareToken:'',editRequestId:'',editBaseRevisionId:'',editBaseVersion:0,
  onLoad(options:ReadOptions={}){
    this.familyId=options.familyId || '';this.storyId=options.storyId || '';this.chapterId=options.chapterId || '';
    this.direction=options.direction==='copy-to-source'?'copy-to-source':(options.direction==='source-to-copy'?'source-to-copy':'');
    this.sourceFamilyId=options.sourceFamilyId || '';this.sourceStoryId=options.sourceStoryId || '';this.targetChapterId=options.targetChapterId || '';
    wx.hideShareMenu();
  },
  onShow(){this.hidden=false;if(!this.data.editChapterId)void this.refresh();},
  onHide(){this.hidden=true;this.epoch++;this.shareToken='';this.revisionId='';this.version=0;this.draftScope='';this.setData({title:'',coverUrl:'',media:{},memories:[],chapters:[],loading:false,canInvite:false,canEdit:false,canCopy:false,busy:false,shareReady:false,receive:true,canLeave:false,editChapterId:'',editTitle:'',editBlocks:[],collab:null,deciding:false});},
  onUnload(){this.onHide();},
  async refresh(){
    const epoch=++this.epoch;this.shareToken='';
    this.setData({loading:true,title:'',coverUrl:'',media:{},memories:[],chapters:[],notice:'',canInvite:false,canEdit:false,canCopy:false,shareReady:false,receive:true,canLeave:false,collab:null});
    try {
      if(this.direction==='copy-to-source' && this.chapterId){
        const collab=await storySharing.collabInspect({
          direction:'copy-to-source',peerFamilyId:this.familyId,peerStoryId:this.storyId,peerChapterId:this.chapterId,
          sourceFamilyId:this.sourceFamilyId || undefined,sourceStoryId:this.sourceStoryId || undefined,targetChapterId:this.targetChapterId || undefined,
        });
        if(this.hidden || epoch!==this.epoch)return;
        this.setData({title:collab.storyTitle,media:collab.media || {},chapters:collab.chapters || [],collab});
        return;
      }
      const result=await storySharing.read(this.familyId,this.storyId,this.chapterId);
      if(this.hidden || epoch!==this.epoch)return;
      this.revisionId=result.revisionId;this.version=result.story.version;this.draftScope=result.draftScope;
      let collab:CollabUpdate|null=null;
      let media=result.media || {};
      if(this.direction==='source-to-copy' && this.chapterId){
        try{
          const inspected=await storySharing.collabInspect({
            direction:'source-to-copy',peerFamilyId:this.familyId,peerStoryId:this.storyId,peerChapterId:this.chapterId,
          });
          if(this.hidden || epoch!==this.epoch)return;
          if(inspected.targetStoryId){collab=inspected;media={...media,...(inspected.media || {})};}
        }catch{/* 无本地保留副本时退回普通阅读视图 */}
      }
      this.setData({title:result.story.title,coverUrl:result.coverUrl || '',media,memories:result.memories || [],chapters:result.chapters,
        canInvite:result.capabilities?.requestInvitation===true,
        canEdit:result.capabilities?.sharedEdit===true,canCopy:result.capabilities?.copy===true,
        receive:result.myPrefs?.receive!==false,canLeave:result.canLeave===true,collab});
    }catch(error){if(!this.hidden && epoch===this.epoch)this.setData({notice:error instanceof Error?error.message:'暂时无法读取，请重试'});}
    finally{if(!this.hidden && epoch===this.epoch)this.setData({loading:false});}
  },
  async decideCollab(event:WechatMiniprogram.TouchEvent){
    const decision=String(event.currentTarget.dataset.decision || '') as 'adopt'|'dismiss';
    const collab=this.data.collab;
    if(!collab || this.data.deciding || this.data.busy || !['adopt','dismiss'].includes(decision))return;
    const epoch=this.epoch;
    this.setData({deciding:true,notice:''});
    try{
      const result=await storySharing.collabDecide({
        decision,
        direction:collab.direction,
        peerFamilyId:collab.peerFamilyId,
        peerStoryId:collab.peerStoryId,
        peerChapterId:collab.peerChapterId,
        ...(collab.direction==='copy-to-source'?{sourceFamilyId:this.sourceFamilyId || undefined,sourceStoryId:collab.targetStoryId || this.sourceStoryId || undefined}:{targetStoryId:collab.targetStoryId || undefined}),
        targetChapterId:collab.targetChapterId || undefined,
        expectedTargetVersion:collab.targetVersion || undefined,
        requestId:'collab-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10),
      });
      if(this.hidden || epoch!==this.epoch)return;
      if(decision==='dismiss'){
        this.setData({collab:null,notice:'已暂不采用，原稿未改动。'});
        wx.navigateBack({fail:()=>wx.reLaunch({url:'/pages/index/index'})});
        return;
      }
      const targetStory=result.storyId || collab.targetStoryId;
      const targetChapter=result.chapterId || collab.targetChapterId;
      if(targetStory){
        wx.showToast({title:result.adoptedImages?'已采用文字和图片':'已采用到你的书',icon:'none'});
        wx.reLaunch({url:'/pages/book/book?storyId='+encodeURIComponent(targetStory)+(targetChapter?'&chapterId='+encodeURIComponent(targetChapter):'')});
        return;
      }
      this.setData({collab:null,notice:'已采用这次更新。'});
    }catch(error){
      if(!this.hidden && epoch===this.epoch)this.setData({notice:error instanceof Error?error.message:'处理失败，请重试'});
    }finally{if(!this.hidden && epoch===this.epoch)this.setData({deciding:false});}
  },
  /**
   * 保留或扩写：一键把这份文章收成朋友自己的故事，不问章节、不问放哪、不问名字。
   * 同一个请求号重试不会重复收；书名撞上朋友自己的另一本书时，自动加编号再试。
   * 保留 → 回到小程序首页（那里就是 ta 自己的书）；扩写 → 直接进入第一章接着写。
   */
  async keepFilm(event:WechatMiniprogram.TouchEvent){
    const id=event.currentTarget.dataset.id,epoch=this.epoch;
    if(this.data.loading||this.data.busy||!this.data.chapters.some(c=>c.id===id && c.canKeepFilm))return;
    this.setData({busy:true,notice:''});
    try{
      const result=await storySharing.keepFilm(this.familyId,this.storyId,id);
      if(this.hidden||this.epoch!==epoch)return;
      if(!/^story-web-[1-9]\d{0,14}-[a-f0-9]{32}$/.test(result.ref))throw new Error();
      wx.navigateTo({url:'/packages/web-mailbox/pages/workspace/index?section=media&ref='+encodeURIComponent(result.ref)});
    }catch{if(!this.hidden&&this.epoch===epoch)this.setData({notice:'暂时无法保留，请确认已用同一微信登录网页，并检查作者权限。'});}
    finally{if(!this.hidden&&this.epoch===epoch)this.setData({busy:false});}
  },
  async keep(event:WechatMiniprogram.TouchEvent){
    const intent=String(event.currentTarget.dataset.intent || 'keep');
    if(!this.data.canCopy || this.data.loading || this.data.busy || !this.data.chapters.length)return;
    const epoch=this.epoch,chapterIds=this.data.chapters.filter(chapter=>!chapter.filmUrl).map(chapter=>chapter.id),base=(this.data.title || '亲友的故事').slice(0,36);
    this.setData({busy:true,notice:'正在收进你的书里…'});
    try{
      let result:{storyId:string;deleted?:boolean;firstChapterId?:string}|undefined;
      for(let attempt=1;attempt<=3 && !result;attempt++){
        const title=attempt===1?base:`${base}·${attempt}`;
        try{result=await storyCopies.receive({sourceFamilyId:this.familyId,sourceStoryId:this.storyId,sourceRevisionId:this.revisionId,chapterIds,
          requestId:this.keepRequestId || (this.keepRequestId=copyRequestId()),target:{mode:'new',storyId:this.keepStoryId || (this.keepStoryId=newStoryId()),title}});}
        catch(error){if((error as {code?:string}).code!=='DUPLICATE_TITLE' || attempt===3)throw error;this.keepRequestId='';this.keepStoryId='';}
      }
      if(this.hidden || epoch!==this.epoch || !result)return;
      if(result.deleted){
        this.keepRequestId='';this.keepStoryId='';
        this.setData({notice:'这本书你之前保留过，目前在「我的书架 → 最近删除」里，恢复后即可继续创作。'});
        return;
      }
      saveCurrentStoryId(result.storyId);this.keepRequestId='';this.keepStoryId='';
      const book='/pages/book/book?storyId='+encodeURIComponent(result.storyId);
      const targetChapter=result.firstChapterId || this.data.chapters[0].id;
      wx.reLaunch({url:intent==='expand'?book+'&chapterId='+encodeURIComponent(targetChapter):book});
    }catch(error){if(!this.hidden && epoch===this.epoch)this.setData({notice:(error instanceof Error?error.message:'没能收下')+'。可以直接重试，不会重复添加。'});}
    finally{if(!this.hidden && epoch===this.epoch)this.setData({busy:false});}
  },
  draftKey(chapterId:string){return `story-shared-draft:${this.draftScope}:${chapterId}`;},
  storeDraft(){
    if(!this.data.editChapterId || !this.draftScope)return;
    const draft:LocalDraft={title:this.data.editTitle,textBlocks:this.data.editBlocks.map(block=>({...block})),revisionId:this.editBaseRevisionId,version:this.editBaseVersion,requestId:this.editRequestId};
    try{wx.setStorageSync(this.draftKey(this.data.editChapterId),draft);}catch{this.setData({notice:'修改仍在当前页面，但本机空间不足，离开前请保存。'});}
  },
  beginEdit(event:WechatMiniprogram.TouchEvent){
    if(!this.data.canEdit || this.data.busy)return;
    const chapterId=String(event.currentTarget.dataset.id || ''),chapter=this.data.chapters.find(item=>item.id===chapterId);if(!chapter)return;
    let draft:LocalDraft|undefined;
    try{const saved=wx.getStorageSync(this.draftKey(chapterId)) as LocalDraft|undefined;if(saved && typeof saved.title==='string' && Array.isArray(saved.textBlocks) && typeof saved.revisionId==='string' && Number.isSafeInteger(saved.version))draft=saved;}catch{}
    this.editRequestId=draft?.requestId || 'collab-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);
    this.editBaseRevisionId=draft?.revisionId || this.revisionId;this.editBaseVersion=draft?.version || this.version;
    this.setData({editChapterId:chapterId,editTitle:draft?.title ?? chapter.title,editBlocks:(draft?.textBlocks ?? chapter.textBlocks).map(block=>({...block})),
      notice:draft?'已恢复这台设备上未保存的修改。请核对后保存。':''});
  },
  editTitle(event:WechatMiniprogram.Input){this.setData({editTitle:event.detail.value});this.storeDraft();},
  editBlock(event:WechatMiniprogram.CustomEvent<{value:string}>){
    const index=Number(event.currentTarget.dataset.index);this.setData({editBlocks:this.data.editBlocks.map(block=>block.index===index?{...block,text:event.detail.value}:block)});this.storeDraft();
  },
  cancelEdit(){this.setData({editChapterId:'',editTitle:'',editBlocks:[],notice:'修改已留在本机，下次仍可继续。'});},
  async saveEdit(){
    if(!this.data.editChapterId || this.data.busy || !this.data.canEdit)return;this.storeDraft();const epoch=this.epoch;this.setData({busy:true,notice:''});
    try{await storySharing.edit({familyId:this.familyId,storyId:this.storyId,chapterId:this.data.editChapterId,revisionId:this.editBaseRevisionId,
      expectedVersion:this.editBaseVersion,requestId:this.editRequestId,title:this.data.editTitle,textBlocks:this.data.editBlocks});
      if(this.hidden || epoch!==this.epoch)return;try{wx.removeStorageSync(this.draftKey(this.data.editChapterId));}catch{}
      this.setData({editChapterId:'',editTitle:'',editBlocks:[],notice:'修改已保存为新版本，并记录了实际编辑人。'});await this.refresh();}
    catch(error){if(!this.hidden && epoch===this.epoch)this.setData({notice:(error instanceof Error?error.message:'保存失败')+'。修改仍保留在本机。'});}
    finally{if(!this.hidden && epoch===this.epoch)this.setData({busy:false});}
  },
  async createInvitation(){
    if(!this.data.canInvite || this.data.busy || this.data.loading)return;
    const epoch=this.epoch;this.setData({busy:true});
    try {const result=await storySharing.create(this.familyId,this.storyId,this.data.chapters.map(c=>c.id),false);if(this.hidden || epoch!==this.epoch)return;this.shareToken=result.token;this.setData({shareReady:true,notice:'新邀请只申请阅读这些章节，仍需原主人核对确认。'});}
    catch(error){if(!this.hidden && epoch===this.epoch)this.setData({notice:error instanceof Error?error.message:'暂时无法创建邀请'});}
    finally{if(!this.hidden && epoch===this.epoch)this.setData({busy:false});}
  },
  /** 阅读页底部：只改自己那一侧的接收提醒，选完即保存、失败回滚。 */
  chooseReceive(event:WechatMiniprogram.CustomEvent<{value:boolean}>){return this.saveReceive(event.detail.value);},
  async saveReceive(value:boolean){
    if(this.data.busy || this.data.loading || !this.data.canLeave)return;
    const before=this.data.receive,epoch=this.epoch;
    this.setData({receive:value,busy:true,notice:''});
    try{
      const result=await storySharing.setReadPrefs(this.familyId,this.storyId,{receive:value});
      if(this.hidden || epoch!==this.epoch)return;
      if(result.ok!==true)throw new Error('暂未确认保存结果，请刷新核对。');
      this.setData({notice:value?'已接收更新提醒。':'已暂停接收更新提醒。'});
    }catch(error){if(!this.hidden && epoch===this.epoch)
      this.setData({receive:before,notice:(error instanceof Error?error.message:'设置未保存')+'；已撤销刚才的选择，请重试。'});}
    finally{if(!this.hidden && epoch===this.epoch)this.setData({busy:false});}
  },
  /** 主动退出：本人二次确认后走与主人撤销相同的清理，再回到首页。 */
  async leaveStory(){
    if(this.data.busy || this.data.loading || !this.data.canLeave)return;
    const epoch=this.epoch;
    try{
      const confirmed=await new Promise<boolean>((resolve,reject)=>wx.showModal({title:'退出这本书的协作？',content:'你将不再收到这本书的更新提醒，也不能继续读取授权的章节；你们各自的故事与已保留的副本都不受影响。',success:r=>resolve(r.confirm),fail:reject}));
      if(!confirmed || this.hidden || epoch!==this.epoch)return;
      this.setData({busy:true,notice:''});
      const result=await storySharing.leaveStory(this.familyId,this.storyId);
      if(this.hidden || epoch!==this.epoch)return;
      if(result.ok!==true)throw new Error('暂未确认退出结果，请刷新核对。');
      wx.reLaunch({url:'/pages/index/index'});
    }catch(error){if(!this.hidden && epoch===this.epoch)this.setData({notice:error instanceof Error?error.message:'暂时没能退出，请重试'});}
    finally{if(!this.hidden && epoch===this.epoch)this.setData({busy:false});}
  },
  onShareAppMessage(){return this.shareToken && this.data.shareReady?{...sharingHome,title:'邀请你阅读一段故事',path:invitationPath(this.shareToken)}:sharingHome;},
  onShareTimeline(){return {title:sharingHome.title,imageUrl:sharingHome.imageUrl};},
});
