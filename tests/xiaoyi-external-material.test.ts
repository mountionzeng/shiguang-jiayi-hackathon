import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import ts from "typescript";

import {
  boundedBasisText,
  buildExternalMaterialTranscript,
  EXTERNAL_MATERIAL_INSTRUCTION,
  makeExternalAudioMaterial,
  makeExternalTextMaterial,
} from "../miniprogram/services/xiaoyiExternalMaterial";

const filename = resolve("miniprogram/pages/book/book.ts");
const nativeRequire = createRequire(filename);
const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function setupBook(overrides: {
  clipboard?: string;
  organizeResult?: any;
  captionResult?: any;
  uploadFail?: Error;
  organizeCalls?: any[];
} = {}) {
  const storage = new Map<string, any>();
  const organizeCalls = overrides.organizeCalls || [];
  let definition: any;
  vm.runInNewContext(compiled, {
    exports: {},
    Page: (value: any) => { definition = value; },
    require: (name: string) => {
      const value = nativeRequire(name);
      if (name.endsWith("/services/memoryOrganizerService")) {
        return {
          ...value,
          organizeInlineAnswer: async (input: any) => {
            organizeCalls.push(input);
            if (overrides.organizeResult === undefined) {
              return { title: "外部整理", summary: "摘要", body: "整理后的一行文字。", generationMode: "cloud-ai" };
            }
            return overrides.organizeResult;
          },
        };
      }
      if (name.endsWith("/services/photoCloud")) {
        return {
          ...value,
          ensurePhotoUploads: async () => {
            if (overrides.uploadFail) throw overrides.uploadFail;
          },
        };
      }
      if (name.endsWith("/services/storyImageService")) {
        return {
          ...value,
          storyImageApi: {
            ...value.storyImageApi,
            captionPhotos: async () => overrides.captionResult ?? {
              aiGenerated: true,
              caption: "一张泛黄的车票照片，上面写着1998年。",
            },
          },
        };
      }
      return value;
    },
    wx: {
      showToast: () => undefined,
      showActionSheet: ({ success }: { success?: (r: { tapIndex: number }) => void }) => success?.({ tapIndex: 0 }),
      getClipboardData: ({ success, fail }: any) => {
        if (overrides.clipboard === undefined) fail?.({ errMsg: "clipboard unavailable" });
        else success?.({ data: overrides.clipboard });
      },
      getStorageSync: (key: string) => storage.get(key),
      setStorageSync: (key: string, value: any) => storage.set(key, value),
      hideKeyboard: () => undefined,
      getWindowInfo: () => ({ windowHeight: 800, screenHeight: 800, windowWidth: 400 }),
    },
    console, setTimeout, clearTimeout, Error,
  }, { filename });
  assert.ok(definition, "book page definition should load");
  const page: any = {
    ...definition,
    data: { ...definition.data },
    setData(patch: Record<string, unknown>) { Object.assign(this.data, patch); },
  };
  page.data.storyId = "story-1";
  page.data.memberId = "owner";
  page.data.view = "chapter";
  page.data.article = {
    id: "ch-1",
    title: "测试章",
    content: [{ blockId: "b1", text: "原文第一段。" }],
    layout: { pages: [{ id: "p1", modules: [{ id: "m1", kind: "text", bind: { blockId: "b1" } }] }] },
    memoryIds: [],
  };
  page.activeChapterId = "ch-1";
  page.articleChatModuleId = "";
  page.articleChatLoadedKey = page.articleChatKey();
  page.xiaoyiConversation = [];
  page.xiaoyiAskedDimensions = [];
  page.updateViewport = () => undefined;
  page.captureXiaoyiContext = async () => undefined;
  return { page, organizeCalls, storage };
}

test("boundedBasisText 保留短文原样，长文同时留头尾且不超过 500 字", () => {
  assert.equal(boundedBasisText("  短文字  ", 500), "短文字");
  const longText = "头".repeat(400) + "中".repeat(400) + "尾".repeat(400);
  const clipped = boundedBasisText(longText, 500);
  assert.ok(clipped.length <= 500);
  assert.ok(clipped.startsWith("头"));
  assert.ok(clipped.endsWith("尾"));
  assert.ok(clipped.includes("…"));
});

test("makeExternalTextMaterial 与 buildExternalMaterialTranscript 规范分片", () => {
  assert.throws(() => makeExternalTextMaterial("   "), /没有可用文字/);
  const textItem = makeExternalTextMaterial("这是一段从备忘录复制来的文字内容");
  assert.equal(textItem.kind, "text");
  assert.ok(textItem.label.startsWith("文字 · "));

  const audioItem = makeExternalAudioMaterial({ name: "voice.mp3", path: "/tmp/voice.mp3", size: 1024 }, 12.4);
  assert.equal(audioItem.kind, "audio");
  assert.equal(audioItem.label, "语音 · 12秒");

  const transcript = buildExternalMaterialTranscript({
    texts: [{ text: "甲".repeat(1200) }],
    transcripts: [{ text: "乙".repeat(800) }],
    photoCaptions: ["丙图片描述"],
    note: "丁补充",
  });
  assert.ok(transcript.length > 0 && transcript.length <= 8);
  assert.ok(transcript.every(segment => segment.length <= 500));
  const joined = transcript.join("");
  assert.ok(joined.includes("【外部文字】"));
  assert.ok(joined.includes("【语音转写】"));
  assert.ok(joined.includes("【图片内容】"));
  assert.ok(joined.includes("【补充说明】"));
  assert.deepEqual(buildExternalMaterialTranscript({}), []);
});

test("共享 material-intake-bar 组件零 button，book 与 interview 双端统一接入", () => {
  const barWxml = readFileSync("miniprogram/components/material-intake-bar/material-intake-bar.wxml", "utf8");
  const barJson = JSON.parse(readFileSync("miniprogram/components/material-intake-bar/material-intake-bar.json", "utf8"));
  assert.equal(barJson.component, true);
  assert.equal((barWxml.match(/<button/g) || []).length, 0);
  for (const label of ["粘贴文字", "语音", "图片", "文件"]) {
    assert.ok(barWxml.includes(label), `material-intake-bar 缺少 ${label}`);
  }

  const bookJson = JSON.parse(readFileSync("miniprogram/pages/book/book.json", "utf8"));
  assert.equal(bookJson.usingComponents["material-intake-bar"], "/components/material-intake-bar/material-intake-bar");
  const wxml = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  assert.ok(wxml.includes("<material-intake-bar"));
  assert.ok(wxml.includes('wx:if="{{article && !xiaoyiLengthPrompt}}"'));
  assert.ok(wxml.includes('wx:if="{{!article || xiaoyiLengthPrompt}}" class="xiaoyi-length-prompt"'));
  assert.ok(wxml.includes('bind:paste="pasteXiaoyiMaterial"'));
  assert.ok(wxml.includes('bind:audio="toggleXiaoyiAudio"'));
  assert.ok(wxml.includes('bind:photo="addXiaoyiPhoto"'));
  assert.ok(wxml.includes('bind:file="pickXiaoyiMessageFile"'));
  assert.ok(wxml.includes('bindtap="organizeXiaoyiMaterials"'));
  const bookButtons = (wxml.match(/<button/g) || []).length;
  assert.ok(bookButtons <= 93, `book.wxml button 数量应 <= 93，实际为 ${bookButtons}`);

  const interviewJson = JSON.parse(readFileSync("miniprogram/pages/interview/interview.json", "utf8"));
  assert.equal(interviewJson.usingComponents["material-intake-bar"], "/components/material-intake-bar/material-intake-bar");
  const interviewWxml = readFileSync("miniprogram/pages/interview/interview.wxml", "utf8");
  assert.ok(interviewWxml.includes("<material-intake-bar"));
  assert.ok(interviewWxml.includes('wx:if="{{captureEntry && !captureReadOnly}}"'));
  assert.ok(interviewWxml.includes('bind:paste="pasteCaptureText"'));
  assert.ok(interviewWxml.includes('bind:audio="toggleCaptureAudio"'));
  assert.ok(interviewWxml.includes('bind:photo="importFromAlbum"'));
  assert.ok(interviewWxml.includes('bind:file="importFromMessage"'));
  assert.ok(!interviewWxml.includes("添加图片 / 文字"), "随手记旧入口应已替换为统一素材栏");
  assert.ok(interviewWxml.includes('bindtap="removeCaptureText"'), "随手记文字素材支持点击移除");
});

test("小忆带外部素材点发送 ↑ 直接走整理链路（与随手记点 → 一致）", async () => {
  const { page } = setupBook();
  let organized = 0;
  page.organizeXiaoyiMaterials = async () => { organized += 1; };
  page.data.xiaoyiExternalMaterials = [makeExternalTextMaterial("一段从备忘录粘贴的外部文字")];
  page.data.xiaoyiAnswer = "";
  await page.askXiaoyiQuestion();
  assert.equal(organized, 1);

  page.data.xiaoyiExternalMaterials = [];
  page.data.articleChatPhotos = [{ id: "photo-send", path: "/saved/send.jpg" }];
  await page.askXiaoyiQuestion();
  assert.equal(organized, 2);
});

test("随手记支持粘贴文字素材、移除文字素材、切换录音", async () => {
  const interviewFile = resolve("miniprogram/pages/interview/interview.ts");
  const interviewRequire = createRequire(interviewFile);
  const interviewCompiled = ts.transpileModule(readFileSync(interviewFile, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  let clipboardText = "";
  let storedDraft: any;
  let definition: any;
  vm.runInNewContext(interviewCompiled, {
    exports: {},
    Page: (value: any) => { definition = value; },
    require: (name: string) => {
      const value = interviewRequire(name);
      if (name.endsWith("/services/memoryCapture")) {
        return { ...value, storeCaptureDraft: async (draft: any) => { storedDraft = draft; } };
      }
      return value;
    },
    wx: {
      getClipboardData: ({ success }: any) => success?.({ data: clipboardText }),
      showToast: () => undefined,
      getStorageSync: () => undefined,
      setStorageSync: () => undefined,
    },
    console, setTimeout, clearTimeout, Error,
  }, { filename: interviewFile });
  const page: any = {
    ...definition,
    data: { ...definition.data, captureEntry: true, captureReadOnly: false, captureDraft: null, inputText: "" },
    setData(patch: Record<string, unknown>) { Object.assign(this.data, patch); },
  };
  page.stageCapture = async () => {
    page.data.captureDraft = { id: "c1", familyId: "f1", text: "", photoIds: [], photoPaths: [], audio: [] };
  };

  clipboardText = "   ";
  await page.pasteCaptureText();
  assert.match(page.data.captureError, /剪贴板里还没有文字/);

  clipboardText = "地铁上看到一句很有感触的话";
  await page.pasteCaptureText();
  assert.equal(page.data.captureDraft.text, "地铁上看到一句很有感触的话");
  assert.equal(storedDraft.text, "地铁上看到一句很有感触的话");
  assert.equal(page.data.captureError, "");

  await page.removeCaptureText();
  assert.equal(page.data.captureDraft.text, "");

  let recorded = 0;
  let stopped = 0;
  page.recordCapture = () => { recorded += 1; };
  page.stopCaptureRecording = () => { stopped += 1; };
  page.data.captureRecording = false;
  page.toggleCaptureAudio();
  assert.equal(recorded, 1);
  page.data.captureRecording = true;
  page.toggleCaptureAudio();
  assert.equal(stopped, 1);
});

test("打开小忆时不弹篇幅；点整理成文才询问，点选后收起并按所选档位整理", async () => {
  const { page, organizeCalls } = setupBook();
  await page.openXiaoyi();
  assert.equal(page.data.xiaoyiOpen, true);
  assert.equal(page.data.xiaoyiLengthPrompt, false);

  page.requestOrganizeXiaoyi();
  assert.equal(page.data.xiaoyiLengthPrompt, false, "没有对话内容时不弹出篇幅选择");
  assert.match(page.data.xiaoyiStatus, /先和小忆说点什么/);

  page.xiaoyiConversation = [{ role: "user", text: "今天和朋友散步聊起大学" }];
  page.requestOrganizeXiaoyi();
  assert.equal(page.data.xiaoyiLengthPrompt, true);

  page.pickArticleLength({ detail: { length: "short" } });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(page.data.articleLength, "short");
  assert.equal(page.data.xiaoyiLengthPrompt, false);
  assert.equal(organizeCalls.length, 1);
  assert.equal(organizeCalls[0].articleLength, "short");
});

test("粘贴文字与移除外部素材，并可结合图片与全文整理成一行草稿", async () => {
  const { page, organizeCalls } = setupBook({ clipboard: "1998年夏天在车站买了一张站票。" });
  await page.pasteXiaoyiMaterial();
  assert.equal(page.data.xiaoyiExternalMaterials.length, 1);
  const itemId = page.data.xiaoyiExternalMaterials[0].id;
  page.data.articleChatPhotos = [{ id: "photo-1", path: "/saved/p1.jpg" }];
  const originalArticle = structuredClone(page.data.article);

  await page.organizeXiaoyiMaterials();
  assert.equal(organizeCalls.length, 1);
  assert.equal(organizeCalls[0].writingInstruction, EXTERNAL_MATERIAL_INSTRUCTION);
  assert.ok(organizeCalls[0].basisText.length <= 500);
  const joined = organizeCalls[0].transcript.join("");
  assert.ok(joined.includes("1998年夏天在车站买了一张站票。"));
  assert.ok(joined.includes("一张泛黄的车票照片"));
  assert.equal(page.data.xiaoyiDraftText, "整理后的一行文字。");
  assert.deepEqual(JSON.parse(JSON.stringify(page.data.xiaoyiExternalMaterials)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(page.data.articleChatPhotos)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(page.data.article)), originalArticle, "整理预览不改写原文");

  // 移除单条外部素材
  await page.pasteXiaoyiMaterial();
  assert.equal(page.data.xiaoyiExternalMaterials.length, 1);
  assert.notEqual(page.data.xiaoyiExternalMaterials[0].id, itemId);
  page.removeXiaoyiExternalMaterial({ currentTarget: { dataset: { id: page.data.xiaoyiExternalMaterials[0].id } } });
  assert.equal(page.data.xiaoyiExternalMaterials.length, 0);
});

test("外部素材整理失败时保留原素材以便重试", async () => {
  const { page } = setupBook({
    clipboard: "备忘录里记下的旧事",
    organizeResult: undefined,
    uploadFail: new Error("网络暂不可用"),
  });
  await page.pasteXiaoyiMaterial();
  page.data.articleChatPhotos = [{ id: "photo-fail", path: "/saved/fail.jpg" }];
  await page.organizeXiaoyiMaterials();
  assert.equal(page.data.xiaoyiExternalMaterials.length, 1, "失败后保留文字素材");
  assert.equal(page.data.articleChatPhotos.length, 1, "失败后保留图片素材");
  assert.match(page.data.xiaoyiStatus, /网络暂不可用/);
});
