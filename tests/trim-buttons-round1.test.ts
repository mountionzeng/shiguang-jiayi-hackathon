import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import vm from "node:vm";

const read = (path: string) => readFileSync(path, "utf8");
const bookWxml = read("miniprogram/pages/book/book.wxml");
const switcherWxml = read("miniprogram/components/story-switcher/story-switcher.wxml");
const editorWxml = read("miniprogram/components/article-editor/article-editor.wxml");
const editorTs = read("miniprogram/components/article-editor/article-editor.ts");
const config = JSON.parse(read("project.config.json"));
const ignore = new Set<string>(config.packOptions.ignore.map((item: { value: string }) => item.value));
const tabNames = ["story-tab-personal", "story-tab-family", "story-tab-chat"];

/** 把 WXML 的 wx:if 表达式放在给定 data 上求值，验证"这一步看得见什么"。 */
function conditionOf(tag: string, expression: string, data: Record<string, unknown>): boolean {
  assert.ok(tag, "tag should exist");
  return Boolean(vm.runInNewContext(expression, { ...data, article: data.article ?? {} }));
}
function wxIf(markup: string, marker: string): string {
  const at = markup.indexOf(marker);
  assert.ok(at >= 0, `${marker} should exist`);
  const line = markup.slice(markup.lastIndexOf("<", at), markup.indexOf(">", at) + 1);
  const match = /wx:if="\{\{(.+?)\}\}"/.exec(line);
  assert.ok(match, `${marker} should have wx:if`);
  return match[1];
}

test("首页三个入口用回 PNG，iOS 真机可解析", () => {
  for (const name of tabNames) {
    assert.ok(switcherWxml.includes(`/assets/illustrations/${name}.png`), `${name} 应引用 PNG`);
    assert.ok(!switcherWxml.includes(`/assets/illustrations/${name}.webp`), `${name} 不应再引用 WebP`);
    assert.ok(ignore.has(`assets/illustrations/${name}.webp`), `${name}.webp 应移出代码包`);
    assert.ok(!ignore.has(`assets/illustrations/${name}.png`), `${name}.png 应留在代码包`);
  }
});

test("三张 PNG 缩到真机 3x 所需分辨率，体积仍在上限内", () => {
  let pngTotal = 0;
  let webpTotal = 0;
  for (const name of tabNames) {
    const png = `miniprogram/assets/illustrations/${name}.png`;
    const bytes = readFileSync(png);
    assert.equal(bytes.subarray(1, 4).toString("ascii"), "PNG", `${name} 必须是 PNG`);
    assert.equal(bytes.readUInt32BE(16), 216, `${name} 宽应为 216`);
    assert.equal(bytes.readUInt32BE(20), 216, `${name} 高应为 216`);
    pngTotal += statSync(png).size;
    webpTotal += statSync(`miniprogram/assets/illustrations/${name}.webp`).size;
  }
  assert.ok(pngTotal - webpTotal < 6 * 1024, "换回 PNG 后只多几 KB，主包仍有余量");
});

test("选段时只留一条浮条，其余常驻入口按语境收起", () => {
  const selectionActive = { excerptText: "一段选中的文字", excerptSavedId: "" };
  const idle = { excerptText: "", excerptSavedId: "" };
  const base = {
    article: { audioModules: [] }, view: "chapter", panel: "", openingChapter: false,
    xiaoyiOpen: false, sentenceReview: null, protectedCopy: false, articleMemoryOpen: false,
    mediaPanelKind: "", ...selectionActive,
  };
  const markers = [
    ['class="article-audio-tools"', true],
    ['class="article-memory-actions"', true],
    ['class="article-companion-dock"', true],
    ['class="excerpt-action-bar"', false],
  ] as const;
  for (const [marker, hiddenOnSelection] of markers) {
    const expr = wxIf(bookWxml, marker);
    const onSelection = conditionOf(marker, expr, { ...base, ...selectionActive });
    const onIdle = conditionOf(marker, expr, { ...base, ...idle });
    if (hiddenOnSelection) {
      assert.equal(onSelection, false, `${marker} 选段时应收起`);
      assert.equal(onIdle, true, `${marker} 没选文字时应照常出现`);
    } else {
      assert.equal(onSelection, true, "选段时应只有浮条出现");
      assert.equal(onIdle, false, "没选文字时不应出现浮条");
    }
  }
  assert.ok(bookWxml.includes('compact="{{!!(excerptText || excerptSavedId)}}"'), "应把选段态传给编辑器");
  assert.ok(editorWxml.includes('<button wx:if="{{!compact}}" class="article-add"'), "＋添加图片按选段态收起");
  assert.ok(editorTs.includes("compact: {type:Boolean,value:false}"), "编辑器应声明 compact 属性");
});

test("没有为这轮精简新增任何按钮", () => {
  const count = (markup: string) => (markup.match(/<button/g) || []).length;
  for (const path of [
    "miniprogram/pages/book/book.wxml",
    "miniprogram/components/article-editor/article-editor.wxml",
    "miniprogram/components/story-switcher/story-switcher.wxml",
  ]) {
    let before: string;
    try { before = execFileSync("git", ["show", `HEAD:${path}`], { encoding: "utf8" }); }
    catch { continue; }
    assert.equal(count(read(path)), count(before), `${path} 的按钮数不应增加`);
  }
});
