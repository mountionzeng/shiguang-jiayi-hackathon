import type { ImportFileLike } from "./memoryImport";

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
  "将用户添加的外部文字、语音或图片素材结合已有正文语境，提炼整理成一行简洁自然、可直接放进文章的文字（一两句话即可，不必展开成长段）。只依据素材里真实提到的信息，不重复或改写原文，不补造事实。";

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
