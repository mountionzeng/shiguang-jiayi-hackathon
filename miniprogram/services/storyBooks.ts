import { cloudPerformanceMetrics, measurePerformance, PerformanceMetrics, startPerformanceMeasure } from './performanceLog';
import { FamilyRoomState, Story, ManuscriptRevision } from '../domain/biography';
import * as core from '../domain/storyBookCore';
import { loadRoomStateRemoteFirst, usesCloudStorage } from './roomRepository';
import { saveRoomState } from './roomStorage';
import { roomStateFromStoryResponse } from './cloudRoomStorage';
import { newStoryId } from './storyRecords';
import { classifyServiceFailure, logServiceFailure, SavedRefreshError } from './serviceFailure';
import { readStoryState } from './storyStateTransport';

export type StoryHistoryEntry = Pick<ManuscriptRevision,'id'|'storyId'|'kind'|'label'|'savedAt'|'editorName'|'receivedFromName'|'changeSummary'> & { savedAtText?:string };
const sameLocalDay=(a:Date,b:Date)=>a.getFullYear()===b.getFullYear()&&a.getMonth()===b.getMonth()&&a.getDate()===b.getDate();
/** ISO 转设备当地时间的自然中文，历史面板不再露出技术时间戳；详细历史用这一份带时分的。 */
export function formatStoryLocalTime(iso:string, beforeOnly = false): string {
  const date=new Date(iso), now=new Date();
  if(Number.isNaN(date.getTime()))return '';
  const hour=date.getHours(), period=hour<6?'凌晨':hour<12?'上午':hour<13?'中午':hour<18?'下午':'晚上';
  const clock=period+(hour===0?0:(hour%12||12))+':'+String(date.getMinutes()).padStart(2,'0');
  let text:string;
  if(sameLocalDay(date,now))text='今天 '+clock;
  else if(sameLocalDay(date,new Date(now.getFullYear(),now.getMonth(),now.getDate()-1)))text='昨天 '+clock;
  else text=(date.getFullYear()===now.getFullYear()?'':date.getFullYear()+'年')+(date.getMonth()+1)+'月'+date.getDate()+'日 '+clock;
  return beforeOnly?text+' 之前':text;
}
/** 默认视图：时间越远信息越少，不带时分秒；底层 ISO 原样保留，详细历史再取准确时间。 */
export function formatStoryBriefTime(iso:string, beforeOnly = false): string {
  const date=new Date(iso), now=new Date();
  if(Number.isNaN(date.getTime()))return '';
  let text:string;
  if(sameLocalDay(date,now))text='今天';
  else if(sameLocalDay(date,new Date(now.getFullYear(),now.getMonth(),now.getDate()-1)))text='昨天';
  else if(date.getFullYear()===now.getFullYear())text=date.getMonth()===now.getMonth()?date.getDate()+'日':(date.getMonth()+1)+'月';
  else if(date.getFullYear()===now.getFullYear()-1)text='去年';
  else text=date.getFullYear()+'年';
  return beforeOnly?text+'之前':text;
}
const withLocalTime = (rows:StoryHistoryEntry[]) => rows.map(row=>({...row,savedAtText:formatStoryLocalTime(row.savedAt)}));
export async function loadStoryHistory(storyId:string): Promise<StoryHistoryEntry[]> {
  return measurePerformance('book.history',async()=>{
  if (usesCloudStorage() && (await call('capabilities')).ownerHistory === true) {
    const result=await readStoryState(data=>call('history',{...data,storyId})) as {history:StoryHistoryEntry[]};
    if (!Array.isArray(result.history)) throw new Error('历史版本暂时加载失败，请重试');
    return withLocalTime(result.history);
  }
  return withLocalTime(core.history(await loadRoomStateRemoteFirst(),storyId) as StoryHistoryEntry[]);
  });
}
export async function loadStoryRevision(storyId:string,revisionId:string): Promise<ManuscriptRevision> {
  return measurePerformance('book.revision',async()=>{
  const result=await readStoryState(data=>call('revision',{...data,storyId,revisionId})) as {revision:ManuscriptRevision};
  if (result.revision?.id!==revisionId || result.revision.storyId!==storyId || !result.revision.draft) throw new Error('这一版暂时加载失败，请重试');
  return result.revision;
  });
}
export interface StoryFieldChange { at:string; by:string; bySelf?:boolean; principalId?:string; action:'added'|'changed'|'removed'; before:string; after:string; revisionId:string;
  timeBefore?:boolean;
  version?:number; offset?:number; offsets?:number[]; offsetText?:string; atText?:string; briefText?:string; byText?:string; versionText?:string; headText?:string }
export interface StoryFieldHistory { key:string; kind:'text'|'image'|'title'; label:string; earliestAt:string; earliestBy:string; earliestBySelf?:boolean; earliestTimeBefore?:boolean; established:boolean;
  establishedAt?:string; establishedBy?:string; establishedBySelf?:boolean; version?:number; versionKnown?:boolean;
  latest:StoryFieldChange; changes:StoryFieldChange[];
  establishedText?:string; latestText?:string; selfLine?:string }
export interface StoryFieldHistoryPage { fields:StoryFieldHistory[]; hasMore:boolean; nextBefore:string }
const actionText = (change:StoryFieldChange) => change.action==='added'?'新增':change.action==='removed'?'删除':'修改';
const joinText = (...parts:(string|false|undefined)[]) => parts.filter(Boolean).join(' · ');
/** 自己不署名，只展示他人的贡献；底层 by/principalId 不动。 */
const byText = (by:string,self?:boolean) => self?'':by;
const versionText = (version?:number) => version&&version>0?'第 '+version+' 版':'';
/** 同一段多处改动都标出位置，详情里不用整段删除线或重复文字。 */
const offsetText = (change:StoryFieldChange) => {
  const offsets=change.offsets?.length?change.offsets:(change.offset?[change.offset]:[]);
  return offsets.length?'第 '+offsets.join('、')+' 字附近':'';
};
/** 栏头已写建立时间，最早记录合进第一条，完整历史里不重复摊开这些信息。 */
function decorateField(field:StoryFieldHistory): StoryFieldHistory {
  // 展示从近到远：最近一次修改在最上面，最早记录仍在最后一条合进栏头。
  const ordered=[...field.changes].sort((a,b)=>b.at.localeCompare(a.at));
  const earliest=ordered.length-1;
  const changes=ordered.map((change,index)=>{
    const isBefore=change.timeBefore===true;
    return {
      ...change,
      atText:formatStoryLocalTime(change.at,isBefore),
      briefText:formatStoryBriefTime(change.at,isBefore),
      byText:byText(change.by,change.bySelf),
      versionText:versionText(change.version),
      offsetText:offsetText(change),
      headText:index===earliest&&field.established&&change.action==='added'&&!isBefore ? '最初写下'
        : joinText(index===earliest&&!field.established?'最早可查记录':'',formatStoryLocalTime(change.at,isBefore),
            byText(change.by,change.bySelf),isBefore?'已有内容':actionText(change),versionText(change.version)),
    };
  });
  const latestBefore=field.latest?.timeBefore===true;
  const brief=field.latest?formatStoryBriefTime(field.latest.at,latestBefore):'';
  const establishedText=field.established
    ? joinText('建立于 '+formatStoryLocalTime(field.establishedAt||''),byText(field.establishedBy||'',field.establishedBySelf))
    : (field.earliestTimeBefore&&field.earliestAt ? '建立于 '+formatStoryLocalTime(field.earliestAt,true) : '建立时间未记录');
  // 一行小字：自己最新不署名、家人最新带称呼；其他历史贡献进版本详情看。
  return {...field,changes,latest:field.latest?{...field.latest,atText:formatStoryLocalTime(field.latest.at,latestBefore),
    briefText:brief,byText:byText(field.latest.by,field.latest.bySelf),versionText:versionText(field.latest.version),
    offsetText:offsetText(field.latest)}:field.latest,
    establishedText,
    latestText:field.latest?joinText(brief,byText(field.latest.by,field.latest.bySelf),latestBefore?'已有内容':actionText(field.latest)):'',
    selfLine:joinText(byText(field.latest?.by||'',field.latest?.bySelf),brief,versionText(field.latest?.version))+
      (brief||field.latest?.version?' ›':'')};
}
/** Same owner-only history action as loadStoryHistory, scoped to one chapter; reads the existing save receipts.
 *  `before` walks one more 40-receipt window further back, never an unbounded read. */
export async function loadStoryFieldHistory(storyId:string,chapterId:string,before='',
  options:{blockId?:string;blocksOnly?:boolean}={}): Promise<StoryFieldHistoryPage> {
  return measurePerformance('book.field-history',async()=>{
    if(!usesCloudStorage())return {fields:[],hasMore:false,nextBefore:''};
    const result=await readStoryState(data=>call('history',{...data,storyId,chapterId,...(before?{before}:{}),
      ...(options.blockId?{blockId:options.blockId}:{}),...(options.blocksOnly?{blocksOnly:1}:{})})) as
      {fields?:StoryFieldHistory[];hasMore?:boolean;nextBefore?:string};
    if(!Array.isArray(result.fields))throw new Error('修改记录暂时加载失败，请重试');
    return {fields:result.fields.map(decorateField),hasMore:result.hasMore===true,nextBefore:result.nextBefore||''};
  });
}
/** 追溯更早的窗口时按栏合并，已看过的改动不重复出现。 */
export function mergeFieldHistory(current:StoryFieldHistory[],incoming:StoryFieldHistory[]): StoryFieldHistory[] {
  const merged=new Map(current.map(field=>[field.key,{...field,changes:[...field.changes]}]));
  for(const field of incoming){
    const target=merged.get(field.key);
    if(!target){merged.set(field.key,field);continue;}
    const seen=new Set(target.changes.map(change=>change.revisionId+change.action));
    for(const change of field.changes){
      const id=change.revisionId+change.action;
      if(!seen.has(id)){target.changes.push(change);seen.add(id);}
    }
  }
  // 合并后重算展示文案与近→远顺序，避免「最初写下」留在已被替换的中间记录上。
  return [...merged.values()].map(decorateField);
}

export { activeStory, current as currentStoryManuscript, history as storyManuscriptHistory, fingerprint as storySourceFingerprint } from '../domain/storyBookCore';
export const operationId = () => 'op-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,12);
function canReadLegacyStories(error: unknown): boolean {
  const detail = error as { code?: unknown; errCode?: unknown; errMsg?: unknown; message?: unknown } | undefined;
  const text = [detail?.code, detail?.errCode, detail?.errMsg, detail?.message, error].map(String).join(' ');
  return classifyServiceFailure(error) === 'missing' || /MIGRATION_NOT_READY|故事库.*(?:准备|迁移测试范围)|新版故事库正在准备/i.test(text);
}
async function call(action: string, data: Record<string,unknown> = {}): Promise<Record<string,unknown>> {
  const finish = startPerformanceMeasure('story.request');
  let outcome: 'ok' | 'error' = 'error';
  let metrics: PerformanceMetrics = {};
  try {
    const response = await wx.cloud.callFunction({name:'storyBooks',data:{...data,action,...(action==='save'?{performanceDiagnostics:1}:{})}});
    const result = response.result as {error?:string;code?:string;message?:string;[key:string]:unknown};
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.error) {
      const error = new Error(result?.message || '故事服务暂不可用，请重试') as Error & { code?: string };
      if (result?.code) error.code = result.code;
      throw error;
    }
    metrics = cloudPerformanceMetrics(result.performance);
    outcome = 'ok';
    return result;
  } finally { finish(outcome, metrics); }
}
export async function ensureStoryBooks(): Promise<FamilyRoomState> {
  // The shelf only needs each story's current revision. Avoid serialising every
  // historical manuscript before it can paint; the editor fetches history only
  // when the reader opens the history panel.
  let state = await loadRoomStateRemoteFirst({view:'home'});
  if (state.storyMigration?.status === 'active') return state;
  if (usesCloudStorage()) {
    // Each bounded invocation resumes the same migration cursor. No paid model calls.
    for (let i=0;i<100;i++) {
      let result: Record<string, unknown>;
      try {
        result = await call('migrate');
      } catch (error) {
        // An older deployment can still show every legacy story. Writes remain
        // blocked by storyCommand until the new cloud function is deployed.
        if (canReadLegacyStories(error)) return state;
        throw error;
      }
      if (result.status === 'active') return loadRoomStateRemoteFirst({view:'home'});
    }
    throw new Error('旧书整理仍在继续，请稍后再次打开书架');
  }
  state = core.migrate(state,'local'); saveRoomState(state); return state;
}
export async function storyCommand(command: Record<string,unknown>, options: { view?: "home" } = {}): Promise<FamilyRoomState> {
  if (usesCloudStorage()) {
    let receipt: Record<string, unknown>;
    try {
      receipt = await call(String(command.action), {...command, ...(command.action === 'save' && options.view === 'home' ? {returnState:'home'} : {})});
      if (receipt.ok !== true || typeof receipt.storyId !== 'string' || !receipt.storyId || receipt.storyId !== command.storyId) {
        throw Object.assign(new Error('暂未确认保存结果，请重新打开书籍核对；当前草稿仍保留'), { code: 'WRITE_UNCONFIRMED' });
      }
    } catch (error) {
      logServiceFailure('storyBooks', 'write', error);
      throw error;
    }
    try {
      if (command.action === 'save' && options.view === 'home') {
        const state = roomStateFromStoryResponse(receipt.savedState);
        if (state) return state;
      }
      return await loadRoomStateRemoteFirst(options);
    }
    catch (error) {
      logServiceFailure('storyBooks', 'refresh', error);
      throw new SavedRefreshError(String(command.requestId || ''));
    }
  }
  const state = await loadRoomStateRemoteFirst();
  const next = core.apply(state,command); saveRoomState(next); return next;
}
export async function createStoryBook(input:{title:string;writingMode:'objective'|'creative';memoryIds?:string[];storyId?:string;requestId?:string}) {
  if (input.memoryIds?.length) await ensureStoryBooks();
  const storyId = input.storyId || newStoryId();
  // Opening the new book only needs current drafts; history remains available on demand.
  const state = await storyCommand({...input,storyId,requestId:input.requestId || operationId(),action:'create'}, {view:'home'});
  return {state,story:core.activeStory(state,storyId)};
}
export function updateStoryBook(story:Story, patch:Partial<Pick<Story,'title'|'bookTitle'|'writingMode'|'coverImageId'>>, requestId = operationId()) {
  return storyCommand({action:'update',storyId:story.id,expectedVersion:story.version,patch,requestId});
}
export function linkStoryMemories(story:Story,memoryIds:string[],requestId = operationId(), options: {view?: "home"} = {}) {
  return storyCommand({action:'link',storyId:story.id,expectedVersion:story.version,memoryIds,requestId}, options);
}
export function saveStoryRevision(revision:ManuscriptRevision,expectedRevisionId:string) {
  return measurePerformance('story.save', () => storyCommand({action:'save',storyId:revision.storyId,expectedVersion:revision.expectedStoryVersion,expectedRevisionId,revision,requestId:revision.id}, {view:'home'}));
}
export function resolveStoryChapter(story:Story,pendingId:string,revision:ManuscriptRevision) {
  return storyCommand({action:'resolve',storyId:story.id,expectedVersion:story.version,expectedRevisionId:story.currentRevisionId || '',pendingId,revision,requestId:revision.id});
}
export function resolveStoryAsset(story:Story,pendingId:string) {
  return storyCommand({action:'resolveAsset',storyId:story.id,expectedVersion:story.version,pendingId,requestId:'resolve-asset-'+core.hash(story.id+'|'+pendingId)});
}
export async function storyAiContext(storyId:string,memoryIds?:string[]) {
  return call('context',{storyId,...(memoryIds ? {memoryIds} : {})}) as Promise<{
    story: Story;
    draft?: import('../domain/biography').BiographyDraft;
    memories: import('../domain/biography').MemoryContribution[];
    fingerprint: string;
  }>;
}
