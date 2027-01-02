import { createStoryCaller } from './storyRequest';
import { measurePerformance } from './performanceLog';
export interface Applicant { applicantId:string; displayName:string; verificationCode:string; status:string }
export interface InvitedMember { name:string; active:boolean; chapterIds:string[]; permissions:{read:boolean;edit?:boolean;copy?:boolean} }
/** 一份关系里服务端按调用者身份给出的那一侧偏好；客户端不复制六种组合判断。 */
export interface UpdatePrefs { push:'ask'|'auto'|'off'; receive:boolean }
export interface Invitation { returnedFilm?:string; requireApproval?:boolean; invitationId:string; status:string; expiresAtMs:number; chapterIds:string[]; permissions:{read:boolean;forward:boolean;edit?:boolean;copy?:boolean}; applicants:Applicant[]; member?:InvitedMember; memberId?:string; inviteeName?:string; relation?:string; myPrefs?:UpdatePrefs;
  /** 网页侧已有协作关系时的展示状态；只用于标注，不参与任何权限判断。 */
  webState?:string }
export interface ManagedStory { story:{id:string;title:string}; chapters:Array<{id:string;title:string}>; invitations:Invitation[] }
export interface BookPerson { id:string; name:string; globalName?:string; relation:string; avatarText:string; isOwner:boolean; bound?:boolean; roleType?:'author'|'reader'|'story' }
export interface AmbiguousInviteeCandidate { memberId:string; name:string; globalName?:string; relation?:string; inBook?:boolean; bound?:boolean }
export function describeInviteeCandidate(item:AmbiguousInviteeCandidate):string {
  const alias=item.globalName && item.globalName!==item.name?`（通讯录：${item.globalName}）`:'';
  const tags=[item.relation || '家人',item.inBook?'本书人物':'其他书/通讯录',item.bound?'已绑定微信':'未绑定'].join(' · ');
  return `${item.name}${alias} · ${tags}`;
}
export function ambiguousCandidatesOf(error:unknown):AmbiguousInviteeCandidate[]|null {
  const value=error as {code?:string;candidates?:unknown}|null;
  if(value?.code!=='STORY_INVITEE_AMBIGUOUS' || !Array.isArray(value.candidates))return null;
  const list=value.candidates.filter((item):item is AmbiguousInviteeCandidate=>
    Boolean(item && typeof (item as AmbiguousInviteeCandidate).memberId==='string' && typeof (item as AmbiguousInviteeCandidate).name==='string'));
  return list.length>1?list:null;
}
export function pickAmbiguousCandidate(candidates:AmbiguousInviteeCandidate[]):Promise<AmbiguousInviteeCandidate|undefined> {
  if(typeof wx?.showActionSheet!=='function' || candidates.length<2)return Promise.resolve(undefined);
  const items=candidates.slice(0,6);
  return new Promise(resolve=>wx.showActionSheet({
    itemList:items.map(describeInviteeCandidate),
    success:res=>resolve(items[res.tapIndex]),
    fail:()=>resolve(undefined),
  }));
}
/**
 * 网页侧已经在协作、但本地没有对应邀请的人。
 *
 * 主人在电脑上直接拉人协作时，小程序这边一条邀请记录都没有，这些人在「人物」里
 * 原本完全看不见。身份能可靠对上（服务端派生的 peerSubject）时给一个关系句柄，
 * 就能沿用小程序文字那套详情管理权限、看更新、撤权；对不上时保持只读并说明原因。
 * 关系句柄不是 invitationId，也不含网页侧身份原文，绝不按姓名猜账号。
 */
export interface WebCollaborator { authorName:string; scopeKind:string;
  grantedChapterIds:number[] | null; grantedFilmExportedAts:number[] | null;
  hasVideoAccess:boolean; hasRawMaterialAccess:boolean; pendingWebLogin:boolean;
  manageable:boolean; relationId?:string; readOnlyReason?:string;
  role?:'author'|'reader'; grantVersion?:number; grantState?:string }
/** 网页协作关系的最新状态：只给界面要显示的事实，身份与网页侧 id 都不出云函数。 */
export interface WebCollaboratorRelation { relationId:string; authorName:string; scopeKind:string;
  grantedChapterIds:number[]; grantedFilmExportedAts:number[];
  hasVideoAccess:boolean; hasRawMaterialAccess:boolean; role:'author'|'reader'; state:string;
  grantVersion:number; grantState:string;
  preferences:{owner:{push:boolean;receive:boolean}|null; friend:{push:boolean;receive:boolean}|null}|null }
export interface WebCollaboratorInput { op:'detail'|'setAccess'|'revoke'; storyId:string; relationId:string;
  expectedVersion?:number; scopeKind?:string; chapterIds?:number[]; filmExportedAts?:number[] }
export interface WebCollaboratorReply { ok:boolean; code?:string; reason?:string;
  relation?:WebCollaboratorRelation; grantVersion?:number; alreadyRevoked?:boolean;
  result?:{state?:string;scopeUpdated?:boolean} }
export interface ManagedBookPeople extends ManagedStory { bookPeople?:boolean; isCopyView?:boolean; sourceFamilyId?:string; sourceStoryId?:string; familyId:string; copyAvailable:boolean; people:BookPerson[]; availablePeople:BookPerson[];
  /** 只有网页稿才会带上；缺省表示网页读不到，不是「没有协作者」。 */
  webCollaborators?:WebCollaborator[] }
export interface InviteStatus { status:string; expiresAtMs:number; inviteeName?:string; relation?:string; displayName?:string; applicantId?:string; verificationCode?:string; familyId?:string; storyId?:string; requireApproval?:boolean }
/** 扫码落地：短 scene 换回真实邀请引用与审批要求，不含书名或正文。 */
export interface SceneResolution { invitationId:string; requireApproval:boolean }
export interface ChapterChange { revisionId:string; by:string; savedAt:string; title?:{before:string;after:string}; blocks:Array<{index:number;before:string;after:string}> }
export interface SharedChapter { hasFilmCopy?:boolean; id:string; title:string; filmUrl?:string; canKeepFilm?:boolean; content:Array<{text?:string;photoId?:string;blockIndex?:number}>;memoryIds?:string[];backdropKey?:string; textBlocks:Array<{index:number;text:string}> }
export interface SharedStory { media?:Record<string,string>;coverUrl?:string;memories?:Array<{id:string;title:string;text:string;photoIds:string[]}>; story:{id:string;title:string;version:number}; revisionId:string; draftScope:string; chapters:SharedChapter[]; capabilities?:{requestInvitation?:boolean;sharedEdit?:boolean;copy?:boolean};
  /** 仅已授权的被邀请方有：自己那一侧偏好与可退出标识。 */
  myPrefs?:UpdatePrefs; canLeave?:boolean }
export interface FriendLetter {
  id: string;
  familyId: string;
  storyId: string;
  chapterId: string;
  direction?: 'source-to-copy' | 'copy-to-source';
  sourceFamilyId?: string;
  sourceStoryId?: string;
  targetChapterId?: string;
  editorName: string;
  storyTitle: string;
  chapterTitle: string;
  summary: string;
}
export interface CollabDiffItem {
  kind: 'text' | 'image';
  action: 'added' | 'changed' | 'removed' | 'unchanged';
  before: string;
  after: string;
  photoId?: string;
}
export interface CollabUpdate {
  direction: 'source-to-copy' | 'copy-to-source';
  peerName: string;
  storyTitle: string;
  chapterTitle: string;
  peerFamilyId: string;
  peerStoryId: string;
  peerChapterId: string;
  peerRevisionId: string;
  targetStoryId: string;
  targetChapterId: string;
  targetVersion: number;
  targetRevisionId: string;
  titleChange: { before: string; after: string } | null;
  diffItems: CollabDiffItem[];
  media: Record<string, string>;
  chapters: SharedChapter[];
  hasChanges: boolean;
}
export interface SharedBook {
  id: string;
  familyId: string;
  storyId: string;
  title: string;
  ownerName: string;
  chapterCount: number;
  updatedAt: string;
  canCopy: boolean;
  canEdit: boolean;
}
export function visibleSharedBooks(
  books: SharedBook[],
  stories?: Array<{ deletedAt?: string; receivedSources?: Array<{ sourceFamilyId?: string; sourceStoryId?: string }> }>,
): SharedBook[] {
  const copied = new Set<string>();
  for (const story of stories ?? []) {
    if (story.deletedAt) continue;
    for (const src of story.receivedSources ?? []) {
      if (src.sourceFamilyId && src.sourceStoryId) copied.add(`${src.sourceFamilyId}:${src.sourceStoryId}`);
    }
  }
  return copied.size ? books.filter(book => !copied.has(book.id)) : books;
}
export interface SharedExcerptInput {storyId:string;revisionId:string;expectedVersion:number;chapterId:string;text:string;recipientMemberIds:string[];requestId:string}
export const sharingHome = {title:'拾光家忆｜把重要的故事慢慢写下来',path:'/pages/index/index',imageUrl:'/assets/illustrations/story-book-cover.png'};
export const invitationPath = (token:string) => '/packages/story-sharing/pages/invite/index?token='+encodeURIComponent(token);
export const sharedReadPath = (
  familyId:string,
  storyId:string,
  chapterId?:string,
  extra?:{direction?:string;sourceFamilyId?:string;sourceStoryId?:string;targetChapterId?:string},
) => {
  const parts=[
    'familyId='+encodeURIComponent(familyId),
    'storyId='+encodeURIComponent(storyId),
    ...(chapterId ? ['chapterId='+encodeURIComponent(chapterId)] : []),
    ...(extra?.direction ? ['direction='+encodeURIComponent(extra.direction)] : []),
    ...(extra?.sourceFamilyId ? ['sourceFamilyId='+encodeURIComponent(extra.sourceFamilyId)] : []),
    ...(extra?.sourceStoryId ? ['sourceStoryId='+encodeURIComponent(extra.sourceStoryId)] : []),
    ...(extra?.targetChapterId ? ['targetChapterId='+encodeURIComponent(extra.targetChapterId)] : []),
  ];
  return '/packages/story-sharing/pages/read/index?'+parts.join('&');
};
const call = createStoryCaller('当前版本暂不支持故事共享', '故事共享暂不可用，请稍后重试');
const inviteCred = (token:string, sceneCode?:string) => sceneCode ? {sceneCode} : {token};

export const storySharing = {
  capabilities:()=>measurePerformance('invite.capabilities',()=>call<{invitations:boolean;sharedEdit:boolean;copy:boolean;familyId?:string;preparedInvitation?:boolean}>('capabilities')),
  prepare:(selection:import('./bookExport').StoryBookExportSelection,descriptorId:string,expectedAccountScope:string,inviteeName:string,targetMemberId?:string)=>
    measurePerformance('invite.create',()=>call<{token:string;invitationId:string;descriptorId:string;imageUrl:string;memberId?:string;inviteeName?:string;relation?:string}>('invitePrepare',{selection:{...selection,descriptorId},expectedAccountScope,inviteeName,...(targetMemberId?{targetMemberId}:{})})),
  webCollaborator:(input:WebCollaboratorInput)=>call<WebCollaboratorReply>('webCollaborator',{...input}),
  manage:(familyId:string,storyId:string)=>call<ManagedStory>('inviteManage',{familyId,storyId}),
  people:(storyId:string,familyId?:string)=>measurePerformance('book.people',()=>call<ManagedBookPeople>('inviteManage',{storyId,familyId,includePeople:true})),
  updateBookPerson:(storyId:string,memberId:string,name:string,relation:string)=>call<{ok:true;storyId:string;memberId:string}>('bookPersonUpdate',{storyId,memberId,name,relation}),
  invitePerson:(familyId:string,storyId:string,chapterIds:string[],copy:boolean,person:{memberId?:string;name:string;relation:string;autoName?:boolean;resolveUniqueByName?:boolean})=>
    measurePerformance('invite.create',()=>call<{token:string;invitationId:string;memberId?:string;inviteeName?:string;relation?:string}>('inviteCreate',{familyId,storyId,chapterIds,
      permissions:{read:true,forward:false,edit:false,copy},inviteeName:person.name,relation:person.relation || '家人',
      ...(person.memberId?{targetMemberId:person.memberId}:{}),
      ...(person.autoName?{autoName:true}:{}),
      ...(person.resolveUniqueByName?{resolveUniqueByName:true}:{})})),
  /** 公开邀请（requireApproval）只能由主人发起；私发沿用原有默认。 */
  invitePublic:(familyId:string,storyId:string,chapterIds:string[],copy:boolean,person:{name:string;relation:string})=>
    measurePerformance('invite.create',()=>call<{token:string;invitationId:string;requireApproval:boolean}>('inviteCreate',{familyId,storyId,chapterIds,
      permissions:{read:true,forward:false,edit:false,copy},inviteeName:person.name,relation:person.relation || '家人',requireApproval:true})),
  /** 为一条有效邀请签发小程序码短凭据（scene <= 32 字节）。 */
  inviteQrCode:(invitationId:string)=>measurePerformance('invite.qrcode',()=>call<{sceneCode:string;codeBase64:string}>('inviteQrCode',{invitationId})),
  /** 扫码落地：把短 scene 换成真实邀请引用，再由本页按 token 走原有流程。 */
  sceneResolve:(sceneCode:string)=>call<SceneResolution>('inviteSceneResolve',{sceneCode}),
  create:(familyId:string,storyId:string,chapterIds:string[],forward:boolean,edit=false,copy=false,inviteeName?:string,relation?:string,targetMemberId?:string)=>measurePerformance('invite.create',()=>call<{token:string;invitationId:string;memberId?:string;inviteeName?:string;relation?:string}>('inviteCreate',{renewPending:true,resendAccepted:true,familyId,storyId,chapterIds,permissions:{read:true,forward,edit,copy},...(inviteeName?{inviteeName}:{}),...(relation?{relation}:{}),...(targetMemberId?{targetMemberId}:{})})),
  status:(token:string,sceneCode?:string)=>call<InviteStatus>('inviteGet',inviteCred(token,sceneCode)),
  accept:(token:string,sceneCode?:string)=>call<InviteStatus>('inviteAccept',inviteCred(token,sceneCode)),
  /** 公开邀请：提交申请进入 pending，等主人核对码放行后才拿到授权。 */
  apply:(token:string,displayName:string,sceneCode?:string)=>call<InviteStatus>('inviteApply',{...inviteCred(token,sceneCode),displayName}),
  keepFilm:(familyId:string,storyId:string,filmId:string)=>call<{ref:string}>('keepGrantedFilm',{familyId,storyId,filmId}),
  returnVersions:(familyId:string,storyId:string,filmId:string)=>call<{versions:Array<{createdAt:number;durationSec:number}>}>('filmReturn',{op:'list',familyId,storyId,filmId}),
  sendFilm:(familyId:string,storyId:string,filmId:string,exportedAt:number)=>call<{ok:true}>('filmReturn',{op:'send',familyId,storyId,filmId,exportedAt,confirmed:true}),
  reviewFilm:(familyId:string,storyId:string,invitationId:string,offerId:string,op:'preview'|'adopt'|'decline')=>
    call<{url?:string;ref?:string;ok?:boolean}>('filmReturn',{op,familyId,storyId,invitationId,offerId}),
  confirmPerson:(familyId:string,storyId:string,invitationId:string,applicantId:string,verificationCode:string)=>
    call<{ok:boolean}>('inviteDecide',{familyId,storyId,invitationId,applicantId,verificationCode,decision:'approve'}),
  revoke:(familyId:string,storyId:string,invitationId:string)=>call('inviteRevoke',{familyId,storyId,invitationId}),
  chapterChanges:(familyId:string,storyId:string,chapterId:string)=>call<{changes:ChapterChange[]}>('chapterChanges',{familyId,storyId,chapterId}),
  setAccess:(familyId:string,storyId:string,invitationId:string,permissions:{read:true;edit:boolean;copy:boolean},chapterIds?:string[])=>call('inviteSetAccess',{familyId,storyId,invitationId,permissions,...(chapterIds?{chapterIds}:{})}),
  /** 选完即保存自己的偏好；服务端只允许改自己那一份，绝不顺带提交章节授权。 */
  setPrefs:(familyId:string,storyId:string,invitationId:string,prefs:Partial<UpdatePrefs>)=>call<{ok:true;prefs:UpdatePrefs}>('inviteSetPrefs',{familyId,storyId,invitationId,prefs}),
  /** 被邀请方主动退出本书协作，走与主人撤销完全相同的一套清理。 */
  leave:(token:string,sceneCode?:string)=>call<{ok:true}>('inviteLeave',inviteCred(token,sceneCode)),
  /** 阅读页没有邀请票据：只带 (familyId,storyId)，服务端凭本人有效授权反查关系。 */
  setReadPrefs:(familyId:string,storyId:string,prefs:Partial<UpdatePrefs>)=>call<{ok:true;prefs:UpdatePrefs}>('inviteSetPrefs',{familyId,storyId,prefs}),
  leaveStory:(familyId:string,storyId:string)=>call<{ok:true}>('inviteLeave',{familyId,storyId}),
  friendLetters:async()=>{
    const result=await call<{letters:FriendLetter[]}>('friendLetters');
    return result.letters;
  },
  homeFeed:async()=>{
    const result=await call<{letters?:FriendLetter[];sharedBooks?:SharedBook[]}>('friendLetters',{includeBooks:true});
    return {letters:Array.isArray(result.letters)?result.letters:[],sharedBooks:Array.isArray(result.sharedBooks)?result.sharedBooks:[]};
  },
  read:(familyId:string,storyId:string,chapterId?:string)=>call<SharedStory>('sharedRead',{familyId,storyId,...(chapterId?{chapterIds:[chapterId]}:{})}),
  collabInspect:(input:{direction:'source-to-copy'|'copy-to-source';peerFamilyId:string;peerStoryId:string;peerChapterId:string;sourceFamilyId?:string;sourceStoryId?:string;targetStoryId?:string;targetChapterId?:string})=>
    call<CollabUpdate>('collabInspect',input),
  collabDecide:(input:{decision:'adopt'|'dismiss';direction:'source-to-copy'|'copy-to-source';peerFamilyId:string;peerStoryId:string;peerChapterId:string;sourceFamilyId?:string;sourceStoryId?:string;targetStoryId?:string;targetChapterId?:string;expectedTargetVersion?:number;requestId:string})=>
    call<{ok:true;dismissed?:boolean;storyId?:string;chapterId?:string;revisionId?:string;version?:number;adoptedImages?:number}>('collabDecide',input),
  edit:(input:{familyId:string;storyId:string;chapterId:string;revisionId:string;expectedVersion:number;requestId:string;title:string;textBlocks:Array<{index:number;text:string}>})=>
    call<{ok:true;storyId:string;chapterId:string;revisionId:string;version:number}>('sharedEdit',input),
  shareExcerpt:(input:SharedExcerptInput)=>call<{ok:true;contributionId:string;recipientMemberIds:string[]}>('shareExcerpt',{...input}),
};
