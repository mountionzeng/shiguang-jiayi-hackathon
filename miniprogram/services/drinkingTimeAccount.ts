import { FamilyRoomState, MemoryContribution } from "../domain/biography";
import { chaptersOf } from "./chapters";
import { currentManuscript } from "./manuscript";
import { storyShelf } from "./storyShelf";
import { isStoryImageReference } from "./bookImages";

export interface DesktopStoryOption {
  key: string;
  title: string;
  detail: string;
  excerpt: string;
}

export interface DesktopStorySnapshot {
  sourceKey: string;
  sourceRevision: string;
  title: string;
  updatedAt: string;
  memories: Array<Pick<MemoryContribution,
    "id" | "text" | "title" | "summary" | "emotions" | "people" | "places" | "storyTitle" | "createdAt">>;
  manuscript?: {
    title: string;
    generatedAt: string;
    chapters: Array<{
      id: string;
      title: string;
      memoryIds: string[];
      content: Array<{ text: string } | { photoId: string }>;
    }>;
  };
}

export interface DesktopTransferResult {
  code: string;
  expiresAt: string;
  storyId?: number;
  imported?: boolean;
  storyAccessId?:number;
  bound?:boolean;
}

const ERROR_MESSAGES: Record<string, string> = {
  web_login_disabled: "电脑登录暂时没有开放",
  invalid_code: "码无效或已过期",
  STORY_PROTOCOL_REQUIRED: "这本故事包含来源限制，暂时不能传到电脑",
  STORY_SAVE_REQUIRED: "请先在小程序保存书稿，再传到电脑",
  REVISION_CHANGED: "故事已更新，请刷新后重新传到电脑",
  STORY_FORBIDDEN: "这本故事当前无法传到电脑",
  IDENTITY_UNLINKED: "账号尚未完成跨端身份关联",
  MIGRATION_NOT_READY: "故事库正在准备，请稍后重试",
  bridge_not_configured: "电脑连接服务还没有配置好",
  bridge_timeout: "电脑连接服务响应超时，请稍后重试",
  bridge_unavailable: "暂时无法连接电脑端",
  invalid_bridge_signature: "电脑连接服务校验失败",
  invalid_input: "这篇故事暂时无法传到电脑，请刷新后重试",
  not_configured: "电脑登录码服务还没有配置好",
  rate_limited: "生成得太频繁了，请稍后再试",
  registration_required: "请先在网页扫码注册或绑定微信账号，再把故事传到电脑",
  replayed_request: "这次请求已经处理，请重新选择故事",
  unavailable: "电脑端暂时不可用",
};

const WEB_LOGIN_ERROR_MESSAGES: Record<string, string> = {
  invalid_input: "码无效或已过期",
  rate_limited: "尝试得太频繁了，请稍后再试",
  replayed_request: "这次请求已经处理，请重新输入电脑上的码",
};

function friendlyBridgeError(error: unknown, action?: string): Error {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const code = Object.keys(ERROR_MESSAGES).find(key => raw.includes(key));
  if (code && action === "confirmWebLogin" && WEB_LOGIN_ERROR_MESSAGES[code]) {
    return new Error(WEB_LOGIN_ERROR_MESSAGES[code]);
  }
  return new Error(code ? ERROR_MESSAGES[code] : "暂时无法连接电脑端");
}

async function call(action: string, data: Record<string, unknown> = {}): Promise<unknown> {
  if (!wx.cloud) throw new Error("当前微信版本暂不支持电脑连接");
  try {
    const response = await wx.cloud.callFunction({ name: "drinkingTimeBridge", data: { action, ...data } });
    if (!response.result || typeof response.result !== "object") throw new Error("bridge_unavailable");
    if ((response.result as { code?: unknown }).code === "registration_required") throw new Error("registration_required");
    return response.result;
  } catch (error) {
    throw friendlyBridgeError(error, action);
  }
}

function fingerprint(text: string): string {
  let left = 0x811c9dc5;
  let right = 0x9e3779b9;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    left = Math.imul(left ^ code, 0x01000193) >>> 0;
    right = Math.imul(right ^ code, 0x85ebca6b) >>> 0;
  }
  return `${left.toString(16).padStart(8, "0")}${right.toString(16).padStart(8, "0")}`;
}

export function desktopStoryOptions(state: FamilyRoomState): DesktopStoryOption[] {
  return storyShelf(state).map(story => ({
    key: story.key,
    title: story.title,
    detail: [story.memoryIds.length ? `${story.memoryIds.length} 段记忆` : "", story.chapterCount ? `${story.chapterCount} 章` : ""]
      .filter(Boolean)
      .join(" · "),
    excerpt: story.excerpt,
  }));
}

export function desktopStorySnapshot(state: FamilyRoomState, key: string): DesktopStorySnapshot {
  const story = storyShelf(state).find(item => item.key === key);
  if (!story) throw new Error("这个故事已经删除或更新，请刷新后重试");
  const byId = new Map(state.contributions.map(memory => [memory.id, memory]));
  const memories = story.memoryIds
    .map(id => byId.get(id))
    .filter((memory): memory is MemoryContribution => Boolean(memory))
    .map(memory => ({
      id: memory.id,
      text: memory.text,
      title: memory.title,
      summary: memory.summary,
      emotions: memory.emotions,
      people: memory.people,
      places: memory.places,
      storyTitle: memory.storyTitle,
      createdAt: memory.createdAt,
    }));
  const current = story.manuscriptMemberId
    ? currentManuscript(state, story.manuscriptMemberId)
    : undefined;
  const manuscript = current?.draft
    ? {
        title: current.draft.title,
        generatedAt: current.draft.generatedAt,
        chapters: chaptersOf(current.draft, current.sourceFingerprint).map(chapter => ({
          id: chapter.id,
          title: chapter.title,
          memoryIds: [...chapter.memoryIds],
          // Desktop contract v1 only understands local photos. Keep AI illustrations
          // explicit instead of mislabeling their opaque references as user photos.
          content: chapter.content.map(item => item.photoId && isStoryImageReference(item.photoId)
            ? { text: "〔AI 插图请在小程序查看〕" }
            : { ...item }),
        })),
      }
    : undefined;
  if (!memories.length && !manuscript?.chapters.some(chapter => chapter.content.length)) {
    throw new Error("这个故事还没有可以放到电脑上的内容");
  }
  const updatedAt = Number.isFinite(Date.parse(story.latestAt))
    ? story.latestAt
    : new Date().toISOString();
  const sourceRevision = fingerprint(JSON.stringify({ key: story.key, memories, manuscript }));
  return { sourceKey: story.key, sourceRevision, title: story.title, updatedAt, memories, manuscript };
}

function transferResult(value: unknown): DesktopTransferResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("电脑登录码返回异常");
  const result = value as Partial<DesktopTransferResult>;
  if (typeof result.code !== "string" || !/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/.test(result.code) ||
    typeof result.expiresAt !== "string" || !Number.isFinite(Date.parse(result.expiresAt)) ||
    !((typeof result.storyId === "number" && Number.isSafeInteger(result.storyId) && result.storyId > 0 && typeof result.imported === "boolean" && result.storyAccessId===undefined && result.bound===undefined) ||
      (typeof result.storyAccessId === "number" && Number.isSafeInteger(result.storyAccessId) && result.storyAccessId > 0 && result.bound===true && result.storyId===undefined && result.imported===undefined))) {
    throw new Error("电脑登录码返回异常");
  }
  return result as DesktopTransferResult;
}

export async function createDesktopStoryCode(state: FamilyRoomState, key: string) {
  if(state.storyMigration?.status==='active'){
    const story=state.stories?.find(item=>item.id===key&&!item.deletedAt);
    if(!story?.currentRevisionId)throw new Error(ERROR_MESSAGES.STORY_SAVE_REQUIRED);
    return transferResult(await call("issueDesktop",{storyRef:{storyId:story.id,revisionId:story.currentRevisionId,version:story.version}}));
  }
  return transferResult(await call("issueDesktop", { story: desktopStorySnapshot(state, key) }));
}

export const drinkingTimeAccountTest = { fingerprint, friendlyBridgeError, transferResult };

export interface WebLoginPreview {
  originalEditing?: boolean;
  clientHint: string;
  mode: "login" | "bind";
}
export type WebLoginOutcome = "confirmed" | "denied" | "merge_required";

/** 入口是否显示。开关只在云函数环境变量里；失败一律当作关闭。 */
export async function webLoginEntryEnabled(): Promise<boolean> {
  try {
    const result = (await call("webLoginEnabled")) as { enabled?: unknown };
    return result.enabled === true;
  } catch {
    return false;
  }
}

/** 微信身份由云函数确定，扫码预览不授予原稿编辑权限。 */
export async function previewWebLogin(code: string): Promise<WebLoginPreview> {
  const result = (await call("confirmWebLogin", { code, decision: "preview" })) as Partial<WebLoginPreview> & { outcome?: string };
  if (result.outcome !== "preview" || typeof result.clientHint !== "string" || (result.mode !== "login" && result.mode !== "bind")) {
    throw new Error("暂时无法连接电脑端");
  }
  return { clientHint: result.clientHint, mode: result.mode,
    ...(result.mode==="login" && result.originalEditing===true && /^[A-F0-9]{28}$/.test(code)
      ? {originalEditing:true} : {}) };
}

export async function decideWebLogin(code: string, decision: "confirm" | "deny", editOriginals=false): Promise<WebLoginOutcome | "confirmed_readonly"> {
  const consent = editOriginals && decision==="confirm" && /^[A-F0-9]{28}$/.test(code);
  const result = (await call("confirmWebLogin", { code, decision, ...(consent ? {editOriginals:true} : {}) })) as { outcome?: string; originalEditing?: boolean };
  if (consent && result.outcome==="confirmed" && result.originalEditing!==true) return "confirmed_readonly";
  if (result.outcome === "confirmed" || result.outcome === "denied" || result.outcome === "merge_required") return result.outcome;
  throw new Error("暂时无法连接电脑端");
}
