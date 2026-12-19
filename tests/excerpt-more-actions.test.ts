import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import vm from "node:vm";

const read = (path: string) => readFileSync(path, "utf8");
const bookWxml = read("miniprogram/pages/book/book.wxml");
const bookTs = read("miniprogram/pages/book/book.ts");
const bookWxss = read("miniprogram/pages/book/book.wxss");

function wxIf(marker: string): string {
  const at = bookWxml.indexOf(marker);
  assert.ok(at >= 0, `${marker} should exist`);
  const line = bookWxml.slice(bookWxml.lastIndexOf("<", at), bookWxml.indexOf(">", at) + 1);
  const match = /wx:if="\{\{(.+?)\}\}"/.exec(line);
  assert.ok(match, `${marker} should have wx:if`);
  return match[1];
}
const visible = (expr: string, data: Record<string, unknown>) =>
  Boolean(vm.runInNewContext(expr, { ...data, article: data.article ?? {} }));

const labels = ["全文转音乐", "全文转有声书", "＋ 加入记忆", "进入记忆", "＋ 添加图片", "转图片", "小忆帮我写"];
const runMoreBody = (() => {
  const start = bookTs.indexOf("runMoreAction(event:");
  assert.ok(start >= 0, "runMoreAction 应存在");
  const end = bookTs.indexOf("  },", bookTs.indexOf("default: break;", start));
  assert.ok(end > start, "runMoreAction 应以 default 收尾");
  return bookTs.slice(start, end);
})();

test("选段时收起的功能一件不少，全在浮条第二态里", () => {
  const items = [...bookWxml.matchAll(/<view class="excerpt-more-item" bindtap="runMoreAction" data-index="(\d+)">([^<]+)<\/view>/g)]
    .map(match => ({ index: Number(match[1]), label: match[2] }));
  assert.deepEqual(items.map(item => item.label), labels, "七件事都要在展开层里");
  assert.deepEqual(items.map(item => item.index), [0, 1, 2, 3, 4, 5, 6], "每项都有独立序号");
  assert.ok(bookWxml.includes('<view class="excerpt-more-head">还有这些可以用</view>'));
});

test("菜单每项都直达原来的功能，没有把功能改成说明文字", () => {
  const calls = [
    "this.openMediaKind('music')",
    "this.openMediaKind('narration')",
    "void this.openArticleMemories()",
    "void this.enterChapterMemory()",
    "void this.addArticleImage(",
    "this.openMediaKind('image')",
    "void this.openXiaoyi()",
  ];
  for (let index = 0; index < calls.length; index++) {
    assert.ok(runMoreBody.includes(`case ${index}:`), `缺少 case ${index}`);
    assert.ok(runMoreBody.includes(calls[index]), `第 ${index} 项应调用 ${calls[index]}`);
  }
  assert.ok(bookTs.includes("openMediaKind(kind:ArticleMediaKind)"), "媒体面板入口应可复用");
  assert.ok(bookTs.includes("detail: { blockId: this.data.mediaSelectedBlock, text: this.data.excerptText }"), "添加图片带上选中那一段");
});

test("第二态不新增按钮，没选段时原来的转图片按钮也原位保留", () => {
  const count = (markup: string) => (markup.match(/<button/g) || []).length;
  const before = execFileSync("git", ["show", "HEAD:miniprogram/pages/book/book.wxml"], { encoding: "utf8" });
  assert.equal(count(bookWxml), count(before), "book.wxml 的按钮数不应增加");
  assert.ok(bookWxml.includes('<view class="excerpt-action-more" bindtap="openMoreActions"'), "⋯ 复用浮条第二态，不占按钮数");
  assert.ok(bookWxml.includes("article-media-button typewriter"), "没选段时的转图片按钮没被挪走");
  assert.ok(bookTs.includes("openMoreActions() { this.setData({ moreActionsOpen: !this.data.moreActionsOpen }); }"));
});

test("从浮条到任一功能只点两下，没有再套一层菜单或确认", () => {
  assert.ok(!runMoreBody.includes("showActionSheet"), "第二态里不再套一层系统菜单");
  assert.ok(!runMoreBody.includes("showModal"), "不再多一次确认");
  assert.ok(runMoreBody.includes("this.setData({ moreActionsOpen: false })"), "点完就收起，不留一层");
});

test("展开层按语境出现，不和小忆、句子核对、面板、键盘打架", () => {
  const expr = wxIf('class="excerpt-more-sheet"');
  const base = { moreActionsOpen: true, article: {}, view: "chapter", panel: "", xiaoyiOpen: false, sentenceReview: null, excerptText: "一段选中的文字", excerptSavedId: "" };
  assert.equal(visible(expr, base), true, "点 ⋯ 后应出现");
  assert.equal(visible(expr, { ...base, moreActionsOpen: false }), false, "没点 ⋯ 时不占屏幕");
  assert.equal(visible(expr, { ...base, excerptText: "", excerptSavedId: "" }), false, "没选段时不出现");
  assert.equal(visible(expr, { ...base, xiaoyiOpen: true }), false);
  assert.equal(visible(expr, { ...base, sentenceReview: {} }), false);
  assert.equal(visible(expr, { ...base, panel: "share-excerpt" }), false);
  assert.ok(bookWxss.includes(".keyboard-open .excerpt-more-sheet"), "键盘弹起时收起");
});

test("拆成新记忆 → 放进别的书的一章 这个连续动作没被动过", () => {
  assert.ok(bookWxml.includes("{{excerptSavedId ? '放进别的书的一章'"));
  assert.ok(bookTs.includes("if (this.data.excerptSavedId) { this.placeExcerptInBook(); return; }"));
  assert.ok(bookTs.includes('clearExcerptSelection() { this.setData({ excerptText: "", excerptModuleId: "", excerptSavedId: "", moreActionsOpen: false }); }'));
  const bar = wxIf('class="excerpt-action-bar"');
  const saved = { excerptText: "", excerptSavedId: "memory-1", article: {}, view: "chapter", panel: "", xiaoyiOpen: false, sentenceReview: null, moreActionsOpen: true };
  assert.equal(visible(bar, saved), true, "存成功后浮条仍在，第二态还在");
  assert.equal(visible(wxIf('class="excerpt-more-sheet"'), saved), true, "第二态期间那七件事照样能开");
});
