import type { ImportFileLike } from "./memoryImport";
import type { MemoryCaptureReceipt } from "./memoryCapture";

export interface XiaoyiExternalMaterial {
  id: string;
  kind: "text" | "audio";
  label: string;
  text?: string;
  audioFile?: ImportFileLike;
}

export const MAX_EXTERNAL_MATERIALS = 6;
export const MAX_EXTERNAL_TEXT_CHARS = 4000;

export const EXTERNAL_MATERIAL_INSTRUCTION =
  "将用户添加的外部文字、语音或图片素材结合已有正文语境，提炼整理成一行简洁自然、可直接放进文章的文字（一两句话即可，不超过 200 字，不必展开成长段）。只依据素材里真实提到的信息，不重复或改写原文，不补造事实。";

export const CAPTURE_ORGANIZE_INSTRUCTION =
  "根据用户核对确认后的图片文字或语音转写原文，结合用户的说明（如有），提炼整理成一段清晰自然、可直接保存的随手记文字。只依据原文真实信息，保留关键观点与细节，不编造事实。";

export interface ExtractedMediaReview {
  sourceLabel: string;
  text: string;
  hasTranscript: boolean;
  hasImageReading: boolean;
}

const EMPTY_OCR_TEXT = /^(无|无文字|无可见文字|无明显文字|暂无文字|\[?无\]?)[。.\s]*$/;

/** Extract readable transcript and verbatim OCR text from capture receipts, prioritizing text inside screenshots. */
export function extractReadableEvidence(
  receipt: Pick<MemoryCaptureReceipt, "evidence" | "photoIds" | "audio">,
): ExtractedMediaReview {
  const transcripts: string[] = [];
  const imageTexts: string[] = [];
  const imageDescriptions: string[] = [];
  for (const item of receipt.evidence || []) {
    if (!item || typeof item.text !== "string") continue;
    const raw = item.text.trim();
    if (!raw) continue;
    if (item.kind === "transcript") {
      transcripts.push(raw);
    } else if (item.kind === "image-reading") {
      const visibleMatch = raw.match(/【可见文字】([\s\S]*?)(?=【画面内容】|【不确定处】|$)/);
      const sceneMatch = raw.match(/【画面内容】([\s\S]*?)(?=【不确定处】|$)/);
      const visible = visibleMatch ? visibleMatch[1].trim() : "";
      const scene = sceneMatch ? sceneMatch[1].trim() : "";
      const hasVisible = Boolean(visible && !EMPTY_OCR_TEXT.test(visible));
      if (hasVisible) {
        if (visible.length < 40 && scene && !EMPTY_OCR_TEXT.test(scene)) {
          imageTexts.push(`${visible}\n（画面：${scene}）`);
        } else {
          imageTexts.push(visible);
        }
      } else if (scene) {
        imageTexts.push(scene);
      } else {
        imageTexts.push(raw);
      }
    } else if (item.kind === "image-description") {
      imageDescriptions.push(raw);
    }
  }
  const hasTranscript = transcripts.length > 0;
  const hasImageReading = imageTexts.length > 0 || imageDescriptions.length > 0;
  const sourceLabel = hasTranscript && hasImageReading
    ? "语音转写与图片识字"
    : hasTranscript
      ? "语音转写"
      : imageTexts.length
        ? "图片文字提取"
        : imageDescriptions.length
          ? "图片简述"
          : "外部素材";
  const parts: string[] = [];
  if (transcripts.length) parts.push(transcripts.join("\n\n"));
  if (imageTexts.length) parts.push(imageTexts.join("\n\n"));
  else if (imageDescriptions.length) parts.push(imageDescriptions.join("\n\n"));
  return {
    sourceLabel,
    text: parts.join("\n\n").trim().slice(0, MAX_EXTERNAL_TEXT_CHARS),
    hasTranscript,
    hasImageReading,
  };
}

/** Preserve both opening and tail of long chapters within organizeMemory's 500-char basis cap. */
export function boundedBasisText(text: string, maxChars = 500): string {
  const trimmed = String(text || "").trim();
  if (trimmed.length <= maxChars) return trimmed;
  const separator = "\n…\n";
  const budget = Math.max(0, maxChars - separator.length);
  const head = Math.floor(budget * 0.44);
  const tail = budget - head;
  return `${trimmed.slice(0, head)}${separator}${trimmed.slice(-tail)}`;
}

function makeMaterialId(): string {
  return `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function makeExternalTextMaterial(raw: string, customLabel?: string): XiaoyiExternalMaterial {
  const text = String(raw || "").trim().slice(0, MAX_EXTERNAL_TEXT_CHARS);
  if (!text) throw new Error("剪贴板或文件里没有可用文字");
  const compact = text.replace(/\s+/g, " ");
  const label = customLabel && customLabel.trim()
    ? `${customLabel.trim().slice(0, 12)} · ${text.length}字`
    : `文字 · ${compact.slice(0, 10)}${compact.length > 10 ? "…" : ""}`;
  return {
    id: makeMaterialId(),
    kind: "text",
    label,
    text,
  };
}

export function makeExternalAudioMaterial(file: ImportFileLike, durationSec?: number): XiaoyiExternalMaterial {
  const label = durationSec && Number.isFinite(durationSec) && durationSec > 0
    ? `语音 · ${Math.max(1, Math.round(durationSec))}秒`
    : file.name
      ? `音频 · ${file.name.slice(0, 10)}`
      : "语音录音";
  return {
    id: makeMaterialId(),
    kind: "audio",
    label,
    audioFile: file,
  };
}

/** Combine external text, voice transcripts, photo captions, and user note into <=8 segments of <=500 chars. */
export function buildExternalMaterialTranscript(input: {
  texts?: Array<{ label?: string; text: string }>;
  transcripts?: Array<{ label?: string; text: string }>;
  photoCaptions?: string[];
  note?: string;
}): string[] {
  const sections: string[] = [];
  for (const item of input.texts || []) {
    const body = String(item.text || "").trim();
    if (body) sections.push(`【外部文字】${body}`);
  }
  for (const item of input.transcripts || []) {
    const body = String(item.text || "").trim();
    if (body) sections.push(`【语音转写】${body}`);
  }
  for (const caption of input.photoCaptions || []) {
    const body = String(caption || "").trim();
    if (body) sections.push(`【图片内容】${body}`);
  }
  const note = String(input.note || "").trim();
  if (note) sections.push(`【补充说明】${note}`);
  const combined = sections.join("\n").trim().slice(0, MAX_EXTERNAL_TEXT_CHARS);
  if (!combined) return [];
  return combined.match(/[\s\S]{1,500}/g) || [];
}

/** Read clipboard when permitted, otherwise fall back to an editable modal so real phones without clipboard privacy scope can still paste. */
export async function readOrPromptExternalText(): Promise<string | null> {
  if (typeof wx !== "undefined" && typeof wx.getClipboardData === "function") {
    try {
      const clip = await new Promise<{ data: string }>((resolve, reject) =>
        wx.getClipboardData({ success: resolve, fail: reject }));
      const text = String(clip?.data || "").trim();
      if (text) return text;
    } catch {
      // Real phones without clipboard privacy scope reject getClipboardData; fall through to manual paste box.
    }
  }
  if (typeof wx === "undefined" || typeof wx.showModal !== "function") return "";
  return new Promise<string | null>((resolve) => {
    wx.showModal({
      title: "粘贴或输入外部文字",
      editable: true,
      placeholderText: "长按这里直接粘贴手机里复制的文字，或输入补充内容…",
      confirmText: "添加",
      cancelText: "取消",
      success: (res: { confirm?: boolean; content?: string }) => {
        if (!res?.confirm) { resolve(null); return; }
        resolve(String(res.content || "").trim());
      },
      fail: () => resolve(null),
    } as WechatMiniprogram.ShowModalOption);
  });
}
