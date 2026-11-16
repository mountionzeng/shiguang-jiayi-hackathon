import { measurePerformance } from "./performanceLog";
import {
  BiographyDraft,
  buildLocalChapterDraft,
  buildLocalPersonalBiographyDraft,
  FamilyMember,
  FamilyRoomState,
  memoryPool,
  personalBookContributions,
} from "../domain/biography";
import type { ShiguangAppOptions } from "../app";
import { CLOUD_AI_ENABLED } from "../config/runtime";
import { requestAiConsent } from "./aiConsent";
import { withComputeRequest } from "./computeRequest";
import { promptComputeBillingFailure } from "./computeBillingPrompt";

interface CloudBiographyResult {
  title?: unknown;
  paragraphs?: unknown;
  sourceCount?: unknown;
  generatedAt?: unknown;
  generationMode?: unknown;
}

function isCloudBiographyResult(value: unknown): value is BiographyDraft {
  if (!value || typeof value !== "object") return false;
  const result = value as CloudBiographyResult;
  return (
    typeof result.title === "string" &&
    Array.isArray(result.paragraphs) &&
    result.paragraphs.every((paragraph) => typeof paragraph === "string") &&
    typeof result.sourceCount === "number" &&
    typeof result.generatedAt === "string" &&
    result.generationMode === "cloud-ai"
  );
}

/** Why a candidate came from the local demo instead of the online AI. */
export type BiographyFallbackReason =
  | "cloud-disabled" | "cloud-not-ready" | "consent-declined"
  | "ai-not-configured" | "function-missing" | "timeout" | "cloud-failed" | "malformed";

function failureReason(error: unknown): BiographyFallbackReason {
  const text = String((error as { errMsg?: unknown })?.errMsg ?? (error as Error)?.message ?? error);
  if (/AI_NOT_CONFIGURED/.test(text)) return "ai-not-configured";
  if (/FUNCTION_NOT_FOUND|-501000|could not be found/i.test(text)) return "function-missing";
  if (/timed? ?out|timeout|-504003/i.test(text)) return "timeout";
  return "cloud-failed";
}

export async function generateBiography(
  state: FamilyRoomState,
  member: FamilyMember,
): Promise<BiographyDraft> {
  return (await generateBiographyWithStatus(state, member)).draft;
}

/** Organize one chapter from chosen memories, keeping the chapter's name and current text in view. */
export interface ChapterRequest {
  memoryIds: string[];
  chapterTitle?: string;
  existingText?: string;
  storyId?: string;
  writingInstruction?: string;
}

export async function generateBiographyWithStatus(
  state: FamilyRoomState,
  member: FamilyMember,
  chapter?: ChapterRequest,
): Promise<{ draft: BiographyDraft; fallbackReason?: BiographyFallbackReason }> {
  // A chapter draws chosen memories from the account's shared pool; family-review
  // submissions never reach a book. The whole-book path keeps the profile's own stories.
  const personal = chapter
    ? memoryPool(state.contributions).filter((memory) => chapter.memoryIds.includes(memory.id))
    : personalBookContributions(state.contributions, member.id);
  if (personal.length === 0) {
    throw new Error(chapter ? "先勾选要整理的记忆" : "至少写下一段自己的经历后才能生成章节");
  }
  if (chapter && personal.length > 20) throw new Error("一次最多整理 20 条记忆");
  const existingText = chapter?.existingText ?? "";
  if (existingText.length > 4000) throw new Error("这一章较长，请分段整理，避免遗漏已有正文");

  const app = getApp<ShiguangAppOptions>();
  let fallbackReason: BiographyFallbackReason;
  if (!CLOUD_AI_ENABLED) fallbackReason = "cloud-disabled";
  else if (!app.globalData.cloudReady || !app.globalData.aiReady || !wx.cloud) fallbackReason = "cloud-not-ready";
  else if (!await requestAiConsent()) fallbackReason = "consent-declined";
  else {
    try {
      const response = await withComputeRequest(`biography:${member.id}:${chapter?.storyId || "personal"}:${existingText.length}`, (computeRequestId) => measurePerformance("ai.biography", () => wx.cloud.callFunction({
        name: "generateBiography",
        data: {
          protagonistName: member.name,
          // The server reloads these sources under the authenticated family.
          // Never let a client-supplied memory body become model input.
          memoryIds: personal.map((memory) => memory.id),
          ...(chapter?.storyId ? { storyId: chapter.storyId } : {}),
          ...(chapter ? { chapterTitle: chapter.chapterTitle ?? "", existingText } : {}),
          ...(chapter?.writingInstruction !== undefined ? { writingInstruction: chapter.writingInstruction } : {}),
          computeRequestId,
        },
      })));

      if (isCloudBiographyResult(response.result)) {
        return { draft: response.result };
      }

      console.warn("云函数返回格式不完整，将使用本地草稿");
      fallbackReason = "malformed";
    } catch (error) {
      promptComputeBillingFailure(error);
      console.warn("AI 云生成不可用，将使用本地草稿");
      fallbackReason = failureReason(error);
    }
  }

  return {
    draft: chapter
      ? buildLocalChapterDraft(personal, existingText, chapter.chapterTitle)
      : buildLocalPersonalBiographyDraft(member.name, member.id, state.contributions),
    fallbackReason,
  };
}
