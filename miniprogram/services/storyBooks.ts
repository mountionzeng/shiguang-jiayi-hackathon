import { cloudPerformanceMetrics, measurePerformance, PerformanceMetrics, startPerformanceMeasure } from './performanceLog';
import { FamilyRoomState, Story, ManuscriptRevision } from '../domain/biography';
import * as core from '../domain/storyBookCore';
import { loadRoomStateRemoteFirst, usesCloudStorage } from './roomRepository';
import { saveRoomState } from './roomStorage';
import { roomStateFromStoryResponse } from './cloudRoomStorage';
import { newStoryId } from './storyRecords';
import { classifyServiceFailure, logServiceFailure, SavedRefreshError } from './serviceFailure';
import { readStoryState } from './storyStateTransport';

export type StoryHistoryEntry = Pick<ManuscriptRevision,'id'|'storyId'|'kind'|'label'|'savedAt'|'editorName'|'receivedFromName'|'changeSummary'>;
export async function loadStoryHistory(storyId:string): Promise<StoryHistoryEntry[]> {
  return measurePerformance('book.history',async()=>{
  if (usesCloudStorage() && (await call('capabilities')).ownerHistory === true) {
    const result=await readStoryState(data=>call('history',{...data,storyId})) as {history:StoryHistoryEntry[]};
    if (!Array.isArray(result.history)) throw new Error('历史版本暂时加载失败，请重试');
    return result.history;
  }
  return core.history(await loadRoomStateRemoteFirst(),storyId);
  });
}
export async function loadStoryRevision(storyId:string,revisionId:string): Promise<ManuscriptRevision> {
  return measurePerformance('book.revision',async()=>{
  const result=await readStoryState(data=>call('revision',{...data,storyId,revisionId})) as {revision:ManuscriptRevision};
  if (result.revision?.id!==revisionId || result.revision.storyId!==storyId || !result.revision.draft) throw new Error('这一版暂时加载失败，请重试');
  return result.revision;
  });
}
export interface StoryFieldChange { at:string; by:string; action:'added'|'changed'|'removed'; before:string; after:string; revisionId:string }
export interface StoryFieldHistory { key:string; kind:'text'|'image'|'title'; label:string; earliestAt:string; earliestBy:string; established:boolean; establishedAt?:string; establishedBy?:string; changes:StoryFieldChange[] }
/** Same owner-only history action as loadStoryHistory, scoped to one chapter; reads the existing save receipts. */
export async function loadStoryFieldHistory(storyId:string,chapterId:string): Promise<StoryFieldHistory[]> {
  return measurePerformance('book.field-history',async()=>{
    if(!usesCloudStorage())return [];
    const result=await readStoryState(data=>call('history',{...data,storyId,chapterId})) as {fields?:StoryFieldHistory[]};
    if(!Array.isArray(result.fields))throw new Error('修改记录暂时加载失败，请重试');
    return result.fields;
  });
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
