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
  CAPTURE_ORGANIZE_INSTRUCTION,
  EXTERNAL_MATERIAL_INSTRUCTION,
  extractReadableEvidence,
  makeExternalAudioMaterial,
  makeExternalTextMaterial,
  readOrPromptExternalText,
} from "../miniprogram/services/xiaoyiExternalMaterial";
import { clearPhotoAiConsent, requestPhotoAiConsent } from "../miniprogram/services/photoAiConsent";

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
  captureError?: Error;
  captureEvidence?: Array<{ sourceId: string; kind: string; text: string }>;
  readReturn?: boolean;
  captionFail?: Error;
} = {}) {
  const storage = new Map<string, any>();
  const organizeCalls = overrides.organizeCalls || [];
  let definition: any;
  vm.runInNewContext(compiled, {
    exports: {},
    Page: (value: any) => { definition = value; },
    require: (name: string) => {
      const value = nativeRequire(name);
      if (name.endsWith("/services/xiaoyiExternalMaterial")) {
        return {
          ...value,
          readOrPromptExternalText: async () => overrides.clipboard === undefined ? null : overrides.clipboard.trim(),
        };
      }
      if (name.endsWith("/services/memoryCapture")) {
        return {
          ...value,
          stageCaptureFiles: async () => ({
            id: "capture-book-1",
            familyId: "family_test",
            text: "",
            photoIds: [],
            photoPaths: [],
            audio: [],
          }),
          sendMemoryCapture: async (draft: any, _text: string, onReceipt: (r: any) => void) => {
            if (overrides.captureError) throw overrides.captureError;
            onReceipt({
              id: draft.id,
              familyId: draft.familyId,
              status: "saved",
              text: "",
              photoIds: draft.photoIds,
              audio: draft.audio.map((a: any) => ({ id: a.id, name: a.name })),
              evidence: [],
              memoryId: "memory-book-1",
              message: "",
              createdAtMs: 1,
            });
          },
          readCaptureMaterials: async (items: any[], onReceipt: (r: any) => void) => {
            if (overrides.readReturn === false) return false;
            const next = {
              ...items[0],
              evidence: overrides.captureEvidence ?? [
                { sourceId: items[0].photoIds[0] || "photo-1", kind: "image-reading", text: "【可见文字】美学哲学研究的不只是美，还包括艺术与审美价值。\n【画面内容】深色底白字长截图。\n【不确定处】无。" },
              ],
            };
            onReceipt(next);
            return true;
          },
        };
      }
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
            captionPhotos: async () => {
              if (overrides.captionFail) throw overrides.captionFail;
              return overrides.captionResult ?? {
                aiGenerated: true,
                caption: "一张泛黄的车票照片，上面写着1998年。",
              };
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
  assert.ok(wxml.includes('id="xiaoyi-review-box"'));
  assert.ok(wxml.includes('id="xiaoyi-draft-box"'));
  assert.ok(wxml.includes("读图并帮我写"));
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
      if (name.endsWith("/services/xiaoyiExternalMaterial")) {
        return { ...value, readOrPromptExternalText: async () => clipboardText.trim() };
      }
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
  assert.match(page.data.captureError, /还没有输入或粘贴文字/);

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

test("extractReadableEvidence 优先提取长截图可见文字，纯场景图与语音转写各自标注来源", () => {
  const ocr = extractReadableEvidence({
    photoIds: ["photo-1"],
    audio: [],
    evidence: [{
      sourceId: "photo-1",
      kind: "image-reading",
      text: "【可见文字】" + "美学哲学研究的不只是美，还包括艺术与审美经验。".repeat(3) + "\n【画面内容】黑底白字手机截图\n【不确定处】无",
    }],
  });
  assert.equal(ocr.sourceLabel, "图片文字提取");
  assert.ok(ocr.text.includes("美学哲学"));
  assert.ok(!ocr.text.includes("黑底白字手机截图"), "密字截图不夹杂画面描述");

  const sceneOnly = extractReadableEvidence({
    photoIds: ["photo-2"],
    audio: [],
    evidence: [{
      sourceId: "photo-2",
      kind: "image-reading",
      text: "【可见文字】无文字\n【画面内容】傍晚的河边与路灯\n【不确定处】无",
    }],
  });
  assert.equal(sceneOnly.sourceLabel, "图片文字提取");
  assert.equal(sceneOnly.text, "傍晚的河边与路灯");

  const combined = extractReadableEvidence({
    photoIds: ["photo-3"],
    audio: [{ id: "a1", name: "voice.mp3" }],
    evidence: [
      { sourceId: "a1", kind: "transcript", text: "今天在图书馆看到这段话很有感触" },
      { sourceId: "photo-3", kind: "image-reading", text: "【可见文字】喜欢是更高层次的欣赏。\n【画面内容】白色纸页\n【不确定处】无" },
    ],
  });
  assert.equal(combined.sourceLabel, "语音转写与图片识字");
  assert.ok(combined.text.includes("今天在图书馆看到这段话很有感触"));
  assert.ok(combined.text.includes("喜欢是更高层次的欣赏。"));
});

test("小忆帮写读图/语音后先停在可编辑核对框，确认后才让 AI 整理；纯粘贴文字直接整理", async () => {
  const { page, organizeCalls } = setupBook({ clipboard: "1998年夏天在车站买了一张站票。" });
  await page.pasteXiaoyiMaterial();
  assert.equal(page.data.xiaoyiExternalMaterials.length, 1);
  const itemId = page.data.xiaoyiExternalMaterials[0].id;
  page.data.articleChatPhotos = [{ id: "photo-1", path: "/saved/p1.jpg" }];
  const originalArticle = structuredClone(page.data.article);

  // 第一步：含图片时走 OCR，停在核对框，不提前调 AI 整理。
  await page.organizeXiaoyiMaterials();
  assert.equal(organizeCalls.length, 0, "核对确认前不调用 AI 整理");
  assert.equal(page.data.xiaoyiReviewSource, "图片文字提取");
  assert.ok(page.data.xiaoyiReviewText.includes("1998年夏天在车站买了一张站票。"));
  assert.ok(page.data.xiaoyiReviewText.includes("美学哲学研究的不只是美"));
  assert.deepEqual(JSON.parse(JSON.stringify(page.data.xiaoyiExternalMaterials)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(page.data.articleChatPhotos)), []);

  // 用户手动修改核对框文字后点「确认并结合全文整理」。
  page.onXiaoyiReviewInput({ detail: { value: "用户修订后的确认原文：美学与审美经验。" } });
  await page.confirmXiaoyiMaterialsOrganize();
  assert.equal(organizeCalls.length, 1);
  assert.equal(organizeCalls[0].writingInstruction, EXTERNAL_MATERIAL_INSTRUCTION);
  assert.ok(organizeCalls[0].basisText.length <= 500);
  assert.ok(organizeCalls[0].transcript.join("").includes("用户修订后的确认原文：美学与审美经验。"));
  assert.equal(page.data.xiaoyiReviewText, "");
  assert.equal(page.data.xiaoyiDraftText, "整理后的一行文字。");
  assert.deepEqual(JSON.parse(JSON.stringify(page.data.article)), originalArticle, "整理预览不改写原文");

  // 直接用原文也可用。
  page.data.xiaoyiReviewText = "直接保留这段原文";
  page.useXiaoyiReviewOriginal();
  assert.equal(page.data.xiaoyiDraftText, "直接保留这段原文");
  assert.equal(page.data.xiaoyiReviewText, "");

  // 移除单条外部素材。
  await page.pasteXiaoyiMaterial();
  assert.equal(page.data.xiaoyiExternalMaterials.length, 1);
  assert.notEqual(page.data.xiaoyiExternalMaterials[0].id, itemId);
  page.removeXiaoyiExternalMaterial({ currentTarget: { dataset: { id: page.data.xiaoyiExternalMaterials[0].id } } });
  assert.equal(page.data.xiaoyiExternalMaterials.length, 0);
});

test("readOrPromptExternalText 剪贴板失败或为空时回退到原生可粘贴弹窗，取消返回 null", async context => {
  const prevWx = (globalThis as any).wx;
  context.after(() => { (globalThis as any).wx = prevWx; });

  // 1) 剪贴板有文字：直接返回，不弹框
  let modalOpened = 0;
  (globalThis as any).wx = {
    getClipboardData: ({ success }: any) => success?.({ data: "  复制来的段落  " }),
    showModal: () => { modalOpened += 1; },
  };
  assert.equal(await readOrPromptExternalText(), "复制来的段落");
  assert.equal(modalOpened, 0);

  // 2) 真机剪贴板隐私拒绝：弹出 editable modal 承接长按粘贴
  (globalThis as any).wx = {
    getClipboardData: ({ fail }: any) => fail?.({ errMsg: "getClipboardData:fail api scope is not declared in the privacy agreement" }),
    showModal: (opts: any) => {
      modalOpened += 1;
      assert.equal(opts.editable, true);
      opts.success?.({ confirm: true, content: "手动粘贴进来的文字" });
    },
  };
  assert.equal(await readOrPromptExternalText(), "手动粘贴进来的文字");
  assert.equal(modalOpened, 1);

  // 3) 用户取消弹窗：返回 null
  (globalThis as any).wx = {
    getClipboardData: ({ success }: any) => success?.({ data: "" }),
    showModal: (opts: any) => opts.success?.({ confirm: false }),
  };
  assert.equal(await readOrPromptExternalText(), null);
});

test("requestPhotoAiConsent 拒绝一次后不永久锁定，再次点击仍会重新询问", async context => {
  const prevWx = (globalThis as any).wx;
  clearPhotoAiConsent();
  context.after(() => { (globalThis as any).wx = prevWx; clearPhotoAiConsent(); });

  let prompts = 0;
  (globalThis as any).wx = {
    showModal: (opts: any) => {
      prompts += 1;
      opts.success?.({ confirm: prompts === 2 });
    },
  };
  assert.equal(await requestPhotoAiConsent(1, "material-reading"), false);
  assert.equal(await requestPhotoAiConsent(1, "material-reading"), true);
  assert.equal(await requestPhotoAiConsent(1, "material-reading"), true, "同意后本轮复用，不重复弹窗");
  assert.equal(prompts, 2);
});

test("读图非授权失败自动降级为 captionPhotos 并停在核对框；未授权不绕过；全失败保留原素材", async () => {
  const readMissingErr = Object.assign(new Error("READ_TEXT_MISSING"), { code: "READ_TEXT_MISSING" });
  const { page: fallbackPage, organizeCalls } = setupBook({ captureError: readMissingErr });
  fallbackPage.data.articleChatPhotos = [{ id: "photo-fb", path: "/saved/fb.jpg" }];
  await fallbackPage.organizeXiaoyiMaterials();
  assert.equal(organizeCalls.length, 0, "降级后仍先给用户核对");
  assert.equal(fallbackPage.data.xiaoyiReviewSource, "图片内容识别");
  assert.ok(fallbackPage.data.xiaoyiReviewText.includes("一张泛黄的车票照片"));

  // 用户拒绝读取授权时，绝不绕过授权去调 captionPhotos。
  let captionCalled = false;
  const { page: deniedPage } = setupBook({
    readReturn: false,
    captionFail: new Error("SHOULD_NOT_CALL_CAPTION"),
  });
  deniedPage.data.articleChatPhotos = [{ id: "photo-deny", path: "/saved/deny.jpg" }];
  await deniedPage.organizeXiaoyiMaterials();
  captionCalled = /SHOULD_NOT_CALL_CAPTION/.test(deniedPage.data.xiaoyiStatus);
  assert.equal(captionCalled, false, "未授权时不得绕过授权调用 captionPhotos");
  assert.match(deniedPage.data.xiaoyiStatus, /尚未授权读取图片或语音/);
  assert.equal(deniedPage.data.articleChatPhotos.length, 1);

  const { page } = setupBook({
    clipboard: "备忘录里记下的旧事",
    captureError: new Error("网络暂不可用"),
    captionFail: new Error("视觉服务暂不可用"),
  });
  await page.pasteXiaoyiMaterial();
  page.data.articleChatPhotos = [{ id: "photo-fail", path: "/saved/fail.jpg" }];
  await page.organizeXiaoyiMaterials();
  assert.equal(page.data.xiaoyiExternalMaterials.length, 1, "失败后保留文字素材");
  assert.equal(page.data.articleChatPhotos.length, 1, "失败后保留图片素材");
  assert.match(page.data.xiaoyiStatus, /视觉服务暂不可用/);
});

test("随手记发完含图消息：已授权自动读图并出核对卡，未授权主动出读取按钮", async () => {
  const interviewFile = resolve("miniprogram/pages/interview/interview.ts");
  const interviewRequire = createRequire(interviewFile);
  const interviewCompiled = ts.transpileModule(readFileSync(interviewFile, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  function makeInterview(consented: boolean) {
    let readCalls = 0;
    const organizeCalls: any[] = [];
    let definition: any;
    vm.runInNewContext(interviewCompiled, {
      exports: {},
      Page: (value: any) => { definition = value; },
      require: (name: string) => {
        const value = interviewRequire(name);
        if (name.endsWith("/services/aiConsent")) return { ...value, hasAiConsent: () => consented };
        if (name.endsWith("/services/memoryOrganizerService")) {
          return {
            ...value,
            organizeInlineAnswer: async (input: any) => {
              organizeCalls.push(input);
              return { title: "整理", summary: "摘", body: "小忆整理后的简洁随手记。", generationMode: "cloud-ai" };
            },
          };
        }
        if (name.endsWith("/services/memoryCapture")) {
          return {
            ...value,
            sendMemoryCapture: async (draft: any, text: string, onReceipt: (r: any) => void) => {
              onReceipt({
                id: draft.id,
                sessionId: draft.sessionId,
                familyId: draft.familyId,
                status: "saved",
                text,
                photoIds: draft.photoIds,
                audio: draft.audio,
                evidence: [],
                memoryId: "memory-cap-1",
                message: "",
                createdAtMs: 1,
              });
            },
            readCaptureMaterials: async (items: any[], onReceipt: (r: any) => void) => {
              readCalls += 1;
              onReceipt({
                ...items[0],
                evidence: [{ sourceId: "photo-c1", kind: "image-reading", text: "【可见文字】这段文字探讨美学与审美经验。\n【画面内容】深色截图\n【不确定处】无" }],
              });
              return true;
            },
          };
        }
        return value;
      },
      wx: { showToast: () => undefined, getStorageSync: () => undefined, setStorageSync: () => undefined },
      console, setTimeout, clearTimeout, Error,
    }, { filename: interviewFile });
    const page: any = {
      ...definition,
      data: {
        ...definition.data,
        captureEntry: true,
        captureReadOnly: false,
        inputText: "我觉得这段文字很有趣，帮我整理一下。",
        captureDraft: { id: "c-img", sessionId: "s-img", familyId: "f1", text: "", photoIds: ["photo-c1"], photoPaths: ["/p.jpg"], audio: [] },
      },
      setData(patch: Record<string, unknown>) { Object.assign(this.data, patch); },
      stageCapture: async () => undefined,
      loadCapturePhotos: async () => undefined,
    };
    return { page, getReadCalls: () => readCalls, organizeCalls };
  }

  // 已授权：发完立刻自动读图并弹核对卡。
  const granted = makeInterview(true);
  await granted.page.sendCapture();
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(granted.getReadCalls(), 1);
  assert.equal(granted.organizeCalls.length, 0, "核对确认前不提前整理");
  assert.equal(granted.page.data.captureReview.sourceLabel, "图片文字提取");
  assert.ok(granted.page.data.captureReview.text.includes("这段文字探讨美学与审美经验。"));

  granted.page.onCaptureReviewInput({ detail: { value: "修改后确认的截图文字" } });
  await granted.page.confirmCaptureOrganize();
  assert.equal(granted.organizeCalls.length, 1);
  assert.equal(granted.organizeCalls[0].writingInstruction, CAPTURE_ORGANIZE_INSTRUCTION);
  assert.ok(granted.organizeCalls[0].transcript.join("").includes("修改后确认的截图文字"));
  assert.equal(granted.page.data.captureReview, null);
  assert.equal(granted.page.data.captureReplies.length, 1);
  assert.equal(granted.page.data.captureReplies[0].text, "小忆整理后的简洁随手记。");

  // 未授权：不静默调 AI，但小忆立刻在聊天区回复读取按钮。
  const ungranted = makeInterview(false);
  await ungranted.page.sendCapture();
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(ungranted.getReadCalls(), 0);
  assert.equal(ungranted.page.data.capturePendingReadId, "c-img");
});
