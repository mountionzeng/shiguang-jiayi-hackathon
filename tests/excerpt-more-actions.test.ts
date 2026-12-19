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

const chapterGroup = ["全文转音乐", "全文转有声书", "＋ 加入记忆", "进入记忆", "小忆帮我写"];
const selectedGroup = ["拆成新记忆", "＋ 添加图片", "转图片", "再选几块"];
const runMoreBody = (() => {
  const start = bookTs.indexOf("runMoreAction(event:");
  assert.ok(start >= 0, "runMoreAction 应存在");
  const end = bookTs.indexOf("  },", bookTs.indexOf("default: break;", start));
  assert.ok(end > start, "runMoreAction 应以 default 收尾");
  return bookTs.slice(start, end);
})();

test("展开层分成两组：上组对整章，下组对选中的这一块或几块", () => {
  const items = [...bookWxml.matchAll(/<view class="excerpt-more-item" bindtap="runMoreAction" data-index="(\d+)">([^<]+)<\/view>/g)]
    .map(match => ({ index: Number(match[1]), label: match[2] }));
  assert.deepEqual(items.map(item => item.label), [...chapterGroup, ...selectedGroup], "九件事按两组排好");
  assert.deepEqual(items.map(item => item.index), [0, 1, 2, 3, 4, 5, 6, 7, 8], "每项都有独立序号");
  assert.ok(bookWxml.includes('<view class="excerpt-more-head">对整章</view>'));
  assert.ok(bookWxml.includes("对选中的这一块文字"));
  assert.ok(bookWxml.includes("会先合成一块"), "多选时下组标题说明会先合成一块");
  assert.ok(bookWxss.includes(".excerpt-more-head-group"), "两组视觉分开");
  const lowerHead = bookWxml.indexOf('class="excerpt-more-head excerpt-more-head-group"');
  assert.ok(lowerHead > bookWxml.indexOf('data-index="4"'), "下组标题在上组之后");
  for (const index of [5, 6, 7]) {
    assert.ok(bookWxml.indexOf(`data-index="${index}"`) > lowerHead, `第 ${index} 项应在下组`);
  }
  assert.ok(bookWxml.indexOf('data-index="5"') < bookWxml.indexOf('data-index="6"')
    && bookWxml.indexOf('data-index="6"') < bookWxml.indexOf('data-index="7"'), "拆成新记忆、添加图片、转图片三项相邻");
});

test("上组直达整章功能，下组三项先合成再直达，再选几块进入多选", () => {
  for (let index = 0; index <= 8; index++) assert.ok(runMoreBody.includes(`case ${index}:`), `缺少 case ${index}`);
  for (const call of [
    "this.openMediaKind('music')", "this.openMediaKind('narration')",
    "void this.openArticleMemories()", "void this.enterChapterMemory()", "void this.openXiaoyi()",
    "this.openMemorySelection()", "void this.addArticleImage(", "this.openMediaKind('image')", "this.beginMultiSelect()",
  ]) assert.ok(runMoreBody.includes(call), `应调用 ${call}`);
  assert.ok(runMoreBody.includes("if (!this.prepareSelectedBlocks()) return;"), "下组三项执行前先合成");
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
  assert.ok(bookTs.includes("if (!this.prepareSelectedBlocks()) return;"), "主按钮拆记忆也会先合成所选块");
  assert.ok(bookTs.includes('multiSelect: false, multiSelectIds: []'), "取消选中会一并退出多选态");
  const bar = wxIf('class="excerpt-action-bar"');
  const saved = { excerptText: "", excerptSavedId: "memory-1", article: {}, view: "chapter", panel: "", xiaoyiOpen: false, sentenceReview: null, moreActionsOpen: true };
  assert.equal(visible(bar, saved), true, "存成功后浮条仍在，第二态还在");
  assert.equal(visible(wxIf('class="excerpt-more-sheet"'), saved), true, "第二态期间那一列照样能开");
});
