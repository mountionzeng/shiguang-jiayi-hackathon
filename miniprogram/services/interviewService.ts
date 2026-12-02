import type { ShiguangAppOptions } from "../app";
import { logServiceFailure } from './serviceFailure';
import {
  MemoryType,
} from "../domain/biography";
import {
  InterviewDimension,
  InterviewMode,
  InterviewPrompt,
  InterviewTurn,
} from "../domain/interview";
import { CLOUD_AI_ENABLED } from "../config/runtime";
import { requestAiConsent } from "./aiConsent";
import { withComputeRequest } from "./computeRequest";
import { promptComputeBillingFailure } from "./computeBillingPrompt";
import { measurePerformance } from "./performanceLog";
import { currentFamilyId } from './cloudRoomStorage';
import { dailyQuestionCache } from './dailyQuestion';

interface CloudInterviewResult {
  dimension?: unknown;
  text?: unknown;
}

const INTERVIEW_DIMENSIONS = new Set<InterviewDimension>([
  "person",
  "time",
  "place",
  "event",
  "feeling",
]);

function isCloudInterviewResult(value: unknown): value is InterviewPrompt {
  if (!value || typeof value !== "object") return false;
  const result = value as CloudInterviewResult;
  return (
    typeof result.text === "string" &&
    result.text.trim().length > 0 &&
    typeof result.dimension === "string" &&
    INTERVIEW_DIMENSIONS.has(result.dimension as InterviewDimension)
  );
}

function canUseCloudAi(): boolean {
  if (!CLOUD_AI_ENABLED || !wx.cloud || typeof getApp !== "function") return false;
  const app = getApp<ShiguangAppOptions>();
  return Boolean(app.globalData.cloudReady && app.globalData.aiReady);
}

function localFallbackPrompt(
  input: GenerateInterviewPromptInput,
  fallbackReason: InterviewPrompt["fallbackReason"],
): InterviewPrompt {
  // The local client has no semantic model. Keep the fallback honest and tied
  // to the user's words instead of cycling through unrelated fact dimensions.
  const answer = input.answer.trim();
  const wantsPause = /(?:^|[，。！？,!?\s])(?:(?:今天|这次)?(?:就|先)?到这里(?:吧|了|就好|就行)?|(?:今天|现在)?(?:先)?不聊了|我(?:想|要)(?:先)?(?:歇|休息)(?:一会儿|一会)?)[。！!，,\s]*$/.test(answer);
  const wantsRecordOnly = /(?:只想|只要|就想)(?:把)?(?:这(?:句|段)话)?(?:记下|记录(?:下来)?|留下)(?:就好|就行|吧)?[。！!\s]*$/.test(answer);
  const unavailableText = fallbackReason === "consent-declined"
    ? "你选择了暂不使用在线 AI，原话仍保留在当前对话里。想继续聊，可到「我的 → 在线 AI 授权」允许处理；也可以继续记录。"
    : "这次暂时没能接上回答，你这句话还在当前对话里。可以继续补充，或先把原话保存下来。";
  return {
    dimension: "feeling",
    text: wantsPause ? "好，我们先停在这里。" : wantsRecordOnly ? "好，这里先不追问。" : unavailableText,
    generationMode: "local-fallback",
    fallbackReason,
  };
}

export interface GenerateInterviewPromptInput {
  answer: string;
  askedDimensions: InterviewDimension[];
  mode?: InterviewMode;
  memoryType?: MemoryType;
  memberName?: string;
  storyTitle?: string;
  storyId?: string;
  /** 本轮之前的回答，不含 answer。 */
  previousAnswers?: string[];
  /** 本轮之前小忆问过的话和用户的回答，按顺序排列。 */
  conversation?: InterviewTurn[];
  /** 仅当前被编辑的这段记忆；共创对话时不读取其他记忆上下文。 */
  sourceText?: string;
  sourceOnly?: boolean;
  /** Explicit question button; ordinary conversation may simply respond. */
  replyIntent?: "question";
}

export async function generateInterviewPrompt(
  input: GenerateInterviewPromptInput,
): Promise<InterviewPrompt> {
  if (!canUseCloudAi()) return localFallbackPrompt(input, "cloud-not-ready");
  if (!await requestAiConsent()) return localFallbackPrompt(input, "consent-declined");

  try {
    const familyId = input.storyId && input.mode !== "family" && !input.sourceOnly
      ? await currentFamilyId().catch(() => undefined)
      : undefined;
    const questionScope = familyId && input.storyId ? `${familyId}:${input.storyId}` : undefined;
    const data = {
      answer: input.answer,
      askedDimensions: input.askedDimensions,
      mode: input.mode ?? "personal",
      memoryType: input.memoryType ?? "note",
      memberName: input.memberName,
      storyTitle: input.storyTitle,
      storyId: input.storyId,
      previousAnswers: input.previousAnswers ?? [],
      conversation: input.conversation ?? [],
      ...(input.replyIntent ? { replyIntent: input.replyIntent } : {}),
      ...(input.sourceText !== undefined ? { sourceText: input.sourceText } : {}),
      ...(input.sourceOnly === true ? { sourceOnly: true } : {}),
      ...(questionScope ? { questionHistoryFamilyId: familyId, previousQuestions: dailyQuestionCache.askedQuestions(questionScope) } : {}),
    };
    const response = await withComputeRequest(`interview:${JSON.stringify(data)}`, (computeRequestId) => measurePerformance("ai.interview", () => wx.cloud.callFunction({
      name: "chatInterview",
      data: { ...data, computeRequestId },
    })));

    if (isCloudInterviewResult(response.result)) {
      if (questionScope) dailyQuestionCache.rememberAsked(questionScope, response.result.text);
      return {
        dimension: response.result.dimension,
        text: response.result.text.trim(),
        generationMode: "cloud-ai",
      };
    }

    console.warn("AI 追问返回格式不完整，将使用本地追问规则");
    return localFallbackPrompt(input, "invalid-result");
  } catch (error) {
    promptComputeBillingFailure(error);
    logServiceFailure('chatInterview', 'ai', error);
    console.warn("AI 追问不可用，将使用本地追问规则");
    const failure = error as { code?: unknown; errMsg?: unknown; message?: unknown } | undefined;
    if (failure?.code === "AI_CONTENT_CHECK_QUOTA_EXHAUSTED" || /AI_CONTENT_CHECK_QUOTA_EXHAUSTED|内容安全检查额度已用完/.test(String(failure?.errMsg || failure?.message || ""))) {
      return localFallbackPrompt(input, "moderation-quota-exhausted");
    }
    return localFallbackPrompt(input, "function-error");
  }
}
