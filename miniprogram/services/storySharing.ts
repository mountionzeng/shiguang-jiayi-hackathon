import { createStoryCaller } from './storyRequest';
import { measurePerformance } from './performanceLog';
export interface Applicant { applicantId:string; displayName:string; verificationCode:string; status:string }
export interface InvitedMember { name:string; active:boolean; chapterIds:string[]; permissions:{read:boolean;edit?:boolean;copy?:boolean} }
/** 一份关系里服务端按调用者身份给出的那一侧偏好；客户端不复制六种组合判断。 */
export interface UpdatePrefs { push:'ask'|'auto'|'off'; receive:boolean }
export interface Invitation { invitationId:string; status:string; expiresAtMs:number; chapterIds:string[]; permissions:{read:boolean;forward:boolean;edit?:boolean;copy?:boolean}; applicants:Applicant[]; member?:InvitedMember; memberId?:string; inviteeName?:string; relation?:string; myPrefs?:UpdatePrefs }
export interface ManagedStory { story:{id:string;title:string}; chapters:Array<{id:string;title:string}>; invitations:Invitation[] }
export interface BookPerson { id:string; name:string; relation:string; avatarText:string; isOwner:boolean }
export interface ManagedBookPeople extends ManagedStory { bookPeople?:boolean; familyId:string; copyAvailable:boolean; people:BookPerson[]; availablePeople:BookPerson[] }
export interface InviteStatus { status:string; expiresAtMs:number; inviteeName?:string; relation?:string; displayName?:string; applicantId?:string; verificationCode?:string; familyId?:string; storyId?:string }
export interface ChapterChange { revisionId:string; by:string; savedAt:string; title?:{before:string;after:string}; blocks:Array<{index:number;before:string;after:string}> }
export interface SharedChapter { id:string; title:string; content:Array<{text?:string;photoId?:string;blockIndex?:number}>;memoryIds?:string[];backdropKey?:string; textBlocks:Array<{index:number;text:string}> }
export interface SharedStory { media?:Record<string,string>;coverUrl?:string;memories?:Array<{id:string;title:string;text:string;photoIds:string[]}>; story:{id:string;title:string;version:number}; revisionId:string; draftScope:string; chapters:SharedChapter[]; capabilities?:{requestInvitation?:boolean;sharedEdit?:boolean;copy?:boolean};
  /** 仅已授权的被邀请方有：自己那一侧偏好与可退出标识。 */
  myPrefs?:UpdatePrefs; canLeave?:boolean }
export interface FriendLetter {
  id: string;
  familyId: string;
  storyId: string;
  chapterId: string;
  editorName: string;
  storyTitle: string;
  chapterTitle: string;
  summary: string;
}
export interface SharedExcerptInput {storyId:string;revisionId:string;expectedVersion:number;chapterId:string;text:string;recipientMemberIds:string[];requestId:string}
export const sharingHome = {title:'拾光家忆｜把重要的故事慢慢写下来',path:'/pages/index/index',imageUrl:'/assets/illustrations/story-book-cover.png'};
export const invitationPath = (token:string) => '/packages/story-sharing/pages/invite/index?token='+encodeURIComponent(token);
export const sharedReadPath = (familyId:string,storyId:string,chapterId?:string) =>
  '/packages/story-sharing/pages/read/index?familyId='+encodeURIComponent(familyId)+'&storyId='+encodeURIComponent(storyId)+
  (chapterId ? '&chapterId='+encodeURIComponent(chapterId) : '');
const call = createStoryCaller('当前版本暂不支持故事共享', '故事共享暂不可用，请稍后重试');

export const storySharing = {
  capabilities:()=>measurePerformance('invite.capabilities',()=>call<{invitations:boolean;sharedEdit:boolean;copy:boolean;familyId?:string;preparedInvitation?:boolean}>('capabilities')),
  prepare:(selection:import('./bookExport').StoryBookExportSelection,descriptorId:string,expectedAccountScope:string,inviteeName:string)=>
    measurePerformance('invite.create',()=>call<{token:string;invitationId:string;descriptorId:string;imageUrl:string}>('invitePrepare',{selection:{...selection,descriptorId},expectedAccountScope,inviteeName})),
  manage:(familyId:string,storyId:string)=>call<ManagedStory>('inviteManage',{familyId,storyId}),
  people:(storyId:string,familyId?:string)=>measurePerformance('book.people',()=>call<ManagedBookPeople>('inviteManage',{storyId,familyId,includePeople:true})),
  updatePerson:(memberId:string,name:string,relation:string)=>call<{ok:true}>('memberUpdate',{memberId,name,relation}),
  invitePerson:(familyId:string,storyId:string,chapterIds:string[],copy:boolean,person:{memberId?:string;name:string;relation:string})=>
    measurePerformance('invite.create',()=>call<{token:string;invitationId:string}>('inviteCreate',{familyId,storyId,chapterIds,
      permissions:{read:true,forward:false,edit:false,copy},inviteeName:person.name,relation:person.relation || '家人',
      ...(person.memberId?{targetMemberId:person.memberId}:{})})),
  create:(familyId:string,storyId:string,chapterIds:string[],forward:boolean,edit=false,copy=false,inviteeName?:string,relation?:string)=>measurePerformance('invite.create',()=>call<{token:string;invitationId:string}>('inviteCreate',{renewPending:true,resendAccepted:true,familyId,storyId,chapterIds,permissions:{read:true,forward,edit,copy},...(inviteeName?{inviteeName}:{}),...(relation?{relation}:{})})),
  status:(token:string)=>call<InviteStatus>('inviteGet',{token}),
  accept:(token:string)=>call<InviteStatus>('inviteAccept',{token}),
  revoke:(familyId:string,storyId:string,invitationId:string)=>call('inviteRevoke',{familyId,storyId,invitationId}),
  chapterChanges:(familyId:string,storyId:string,chapterId:string)=>call<{changes:ChapterChange[]}>('chapterChanges',{familyId,storyId,chapterId}),
  setAccess:(familyId:string,storyId:string,invitationId:string,permissions:{read:true;edit:boolean;copy:boolean},chapterIds?:string[])=>call('inviteSetAccess',{familyId,storyId,invitationId,permissions,...(chapterIds?{chapterIds}:{})}),
  /** 选完即保存自己的偏好；服务端只允许改自己那一份，绝不顺带提交章节授权。 */
  setPrefs:(familyId:string,storyId:string,invitationId:string,prefs:Partial<UpdatePrefs>)=>call<{ok:true;prefs:UpdatePrefs}>('inviteSetPrefs',{familyId,storyId,invitationId,prefs}),
  /** 被邀请方主动退出本书协作，走与主人撤销完全相同的一套清理。 */
  leave:(token:string)=>call<{ok:true}>('inviteLeave',{token}),
  /** 阅读页没有邀请票据：只带 (familyId,storyId)，服务端凭本人有效授权反查关系。 */
  setReadPrefs:(familyId:string,storyId:string,prefs:Partial<UpdatePrefs>)=>call<{ok:true;prefs:UpdatePrefs}>('inviteSetPrefs',{familyId,storyId,prefs}),
  leaveStory:(familyId:string,storyId:string)=>call<{ok:true}>('inviteLeave',{familyId,storyId}),
  friendLetters:async()=>{
    const result=await call<{letters:FriendLetter[]}>('friendLetters');
    return result.letters;
  },
  read:(familyId:string,storyId:string,chapterId?:string)=>call<SharedStory>('sharedRead',{familyId,storyId,...(chapterId?{chapterIds:[chapterId]}:{})}),
  edit:(input:{familyId:string;storyId:string;chapterId:string;revisionId:string;expectedVersion:number;requestId:string;title:string;textBlocks:Array<{index:number;text:string}>})=>
    call<{ok:true;storyId:string;chapterId:string;revisionId:string;version:number}>('sharedEdit',input),
  shareExcerpt:(input:SharedExcerptInput)=>call<{ok:true;contributionId:string;recipientMemberIds:string[]}>('shareExcerpt',{...input}),
};
