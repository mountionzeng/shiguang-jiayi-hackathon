import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import vm from "node:vm";

const read = (path: string) => readFileSync(path, "utf8");
const bookWxml = read("miniprogram/pages/book/book.wxml");
const bookTs = read("miniprogram/pages/book/book.ts");
const bookWxss = read("miniprogram/pages/book/book.wxss");
const editorWxml = read("miniprogram/components/article-editor/article-editor.wxml");
const editorWxss = read("miniprogram/components/article-editor/article-editor.wxss");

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

const selectedGroup = ["转图片", "＋ 添加图片"];
const runMoreBody = (() => {
  const start = bookTs.indexOf("runMoreAction(event:");
  assert.ok(start >= 0, "runMoreAction 应存在");
  const end = bookTs.indexOf("  },", bookTs.indexOf("this.addArticleImage(", start));
  assert.ok(end > start, "runMoreAction 应有结尾");
  return bookTs.slice(start, end);
})();

test("浮条第二态只对选中的这一块：转图片、＋ 添加图片两项", () => {
  const items = [...bookWxml.matchAll(/<view class="excerpt-more-item" bindtap="runMoreAction" data-index="(\d+)">([^<]+)<\/view>/g)]
    .map(match => ({ index: Number(match[1]), label: match[2] }));
  assert.deepEqual(items.map(item => item.label), selectedGroup, "第二态只剩转图片和添加图片");
  assert.deepEqual(items.map(item => item.index), [0, 1], "每项都有独立序号");
  assert.ok(bookWxml.includes("对选中的这一块文字"));
  assert.ok(bookWxml.includes("会先合成一块"), "多选时标题说明会先合成一块");
  assert.ok(!bookWxml.includes("对整章"), "整章级动作不再出现在浮条第二态");
  assert.ok(!bookWxml.includes("再选几块"), "多选改由顶栏按钮进入");
  assert.ok(!bookWxml.includes("小忆帮我写</view>"), "小忆整章动作也搬到顶栏 ⋯");
});

test("两项都先合成再直达，不再套系统菜单或多一次确认", () => {
  assert.ok(runMoreBody.includes("if (!this.prepareSelectedBlocks()) return;"), "执行前先合成选中的块");
  assert.ok(runMoreBody.includes("this.openMediaKind('image')"), "转图片走原入口");
  assert.ok(runMoreBody.includes("this.addArticleImage("), "添加图片走原入口");
  assert.ok(runMoreBody.includes("this.data.mediaSelectedBlock") && runMoreBody.includes("this.data.excerptText"), "带上选中那一段");
  assert.ok(!runMoreBody.includes("showActionSheet"), "第二态里不再套一层系统菜单");
  assert.ok(!runMoreBody.includes("showModal"), "不再多一次确认");
});

test("顶栏 ⋯ 用自定义菜单装下整章级动作，不再用系统选项单", () => {
  const start = bookTs.indexOf("showMore() {");
  const end = bookTs.indexOf("closeMore() {");
  assert.ok(start >= 0 && end > start, "showMore 应存在");
  const showMoreBody = bookTs.slice(start, end);
  assert.ok(!showMoreBody.includes("showActionSheet"), "系统选项单最多 6 项，装不下 9 项");
  for (const label of ["全文转音乐", "全文转有声书", "加入记忆", "进入记忆", "小忆帮我写", "新建章节", "历史版本", "删除本书"]) {
    assert.ok(showMoreBody.includes(label), `⋯ 应包含「${label}」`);
  }
  assert.ok(showMoreBody.includes("切换为自己写") && showMoreBody.includes("切换为 AI 创作"), "切换创作方式按当前模式显示");
  assert.ok(showMoreBody.includes("moreOpen: true, moreActions: actions"), "打开自定义菜单而不是系统菜单");
  assert.ok(bookWxml.includes('class="more-menu"'), "复用已有自定义菜单样式");
  assert.ok(bookWxml.includes('data-action="{{item.action}}" bindtap="runMoreMenu"'));
  assert.ok(bookWxss.includes(".more-menu"), "沿用已有 .more-menu 样式");
  assert.ok(bookTs.includes("runMoreMenu(event:"), "整章动作有自己的分发入口");
  assert.ok(bookTs.includes("void this.selectTool({ currentTarget: { dataset: { action } } })"), "原「操作」里的项目继续走 selectTool");
});

test("顶栏最多三个：多选、发送、⋯；多选态发送与⋯收起", () => {
  assert.ok(bookWxml.includes('bindtap="toggleMultiSelect"'));
  assert.ok(bookWxml.includes("{{multiSelect ? '完成(' + multiSelectIds.length + ')' : '多选'}}"), "多选按钮切到完成(n)");
  const sendAt = bookWxml.indexOf('bindtap="sendCurrentArticle"');
  assert.ok(sendAt > 0);
  const sendTag = bookWxml.slice(bookWxml.lastIndexOf("<button", sendAt), bookWxml.indexOf(">", sendAt));
  assert.ok(sendTag.includes("!multiSelect"), "多选态隐藏发送");
  assert.ok(bookWxml.includes('<button wx:if="{{!multiSelect}}" bindtap="showMore" aria-label="更多操作">⋯</button>'));
  assert.ok(!bookWxml.includes(">操作</button>"), "顶栏「操作」改为 ⋯");
  assert.ok(bookWxml.includes('<button wx:if="{{!multiSelect}}" class="article-bird"'), "多选态小忆收起，退出即回");
});

test("展开层按语境出现：没选段时不出现，选中或进入多选后在", () => {
  const expr = wxIf('class="excerpt-more-sheet"');
  const base = { moreActionsOpen: true, article: {}, view: "chapter", panel: "", xiaoyiOpen: false, sentenceReview: null, excerptText: "一段选中的文字", excerptSavedId: "", multiSelect: false, multiSelectIds: [] };
  assert.equal(visible(expr, base), true, "点 ⋯ 后应出现");
  assert.equal(visible(expr, { ...base, moreActionsOpen: false }), false, "没点 ⋯ 时不占屏幕");
  assert.equal(visible(expr, { ...base, excerptText: "", excerptSavedId: "", multiSelect: false, multiSelectIds: [] }), false, "没选段也没进多选时不出现");
  assert.equal(visible(expr, { ...base, excerptText: "", excerptSavedId: "", multiSelect: true, multiSelectIds: ["a"] }), true, "多选态也能开第二态");
  assert.equal(visible(expr, { ...base, xiaoyiOpen: true }), false);
  assert.equal(visible(expr, { ...base, sentenceReview: {} }), false);
  assert.equal(visible(expr, { ...base, panel: "share-excerpt" }), false);
  assert.ok(bookWxss.includes(".keyboard-open .excerpt-more-sheet"), "键盘弹起时收起");
});

test("浮条合并成一条：没选中和选中时都是同一条，标题下两排按钮已撤掉", () => {
  const expr = wxIf('class="article-companion-dock');
  const base = { article: {}, view: "chapter", panel: "", openingChapter: false, xiaoyiOpen: false, sentenceReview: null, bookFilmOpen: false, excerptText: "", excerptSavedId: "", multiSelect: false, multiSelectIds: [] };
  assert.equal(visible(expr, base), true, "没选中时也显示小忆这条浮条");
  assert.equal(visible(expr, { ...base, excerptText: "一段" }), true, "选中后还是同一条浮条");
  assert.equal(visible(expr, { ...base, multiSelect: true, multiSelectIds: ["a"] }), true, "多选态也在同一条上");
  assert.ok(!bookWxml.includes('class="article-audio-tools"'), "标题下转音乐/有声书已移入顶栏 ⋯");
  assert.ok(!bookWxml.includes('class="article-memory-actions"'), "加入记忆/进入记忆已移入顶栏 ⋯");
  assert.ok(!bookWxml.includes('class="excerpt-action-bar"'), "原选中底栏已并入浮条");
  assert.ok(bookWxml.includes('class="article-dock-tools"'));
  assert.ok(bookWxml.includes("拆成新记忆（' + multiSelectIds.length + ' 块）"), "多选时主按钮带块数");
});

test("按钮数净减少，且没有为第二态新增按钮", () => {
  const count = (markup: string) => (markup.match(/<button/g) || []).length;
  const before = execFileSync("git", ["show", "HEAD:miniprogram/pages/book/book.wxml"], { encoding: "utf8" });
  assert.ok(count(bookWxml) < count(before), "标题下两排按钮与悬浮转图片已撤掉，顶栏新增一个多选按钮后仍净减少");
  assert.ok(bookWxml.includes('<view class="excerpt-action-more" bindtap="openMoreActions"'), "⋯ 复用浮条第二态，不占按钮数");
  assert.ok(bookTs.includes("openMoreActions() { this.setData({ moreActionsOpen: !this.data.moreActionsOpen }); }"));
});

test("单选和多选是两种样子：勾选框与变淡只在多选态出现", () => {
  assert.ok(editorWxml.includes("merge-picked"));
  assert.ok(editorWxml.includes("merge-dim"));
  assert.ok(editorWxml.includes("merge-check {{module.multiSelected ? 'merge-check-on' : ''}}"));
  assert.ok(editorWxss.includes(".article-module.merge-picked"));
  assert.ok(editorWxss.includes(".article-module.merge-dim"));
  assert.ok(editorWxss.includes(".merge-check-on"));
  assert.ok(editorWxml.includes("multiSelect ? (module.multiSelected ? 'merge-picked' : 'merge-dim') : (selected === module.id ? 'selected' : '')"), "单选保持绿框，多选换成勾选与变淡");
});

test("拆成新记忆 → 放进别的书的一章 这个连续动作没被动过", () => {
  assert.ok(bookWxml.includes("{{excerptSavedId ? '放进别的书的一章'"));
  assert.ok(bookTs.includes("if (this.data.excerptSavedId) { this.placeExcerptInBook(); return; }"));
  assert.ok(bookTs.includes("if (!this.prepareSelectedBlocks()) return;"), "主按钮拆记忆也会先合成所选块");
  assert.ok(bookTs.includes("multiSelect: false, multiSelectIds: []"), "取消选中会一并退出多选态");
  const main = bookWxml.slice(bookWxml.indexOf('class="excerpt-action-main"'), bookWxml.indexOf('class="excerpt-action-more"'));
  assert.ok(main.includes("catchtouchstart=\"onExcerptAction\""), "主按钮仍先读选区再失焦");
});

test("浮条按钮不被原生 button 默认宽度挤变形，多选态藏掉编辑器底部添加图片", () => {
  assert.ok(bookWxss.includes(".article-dock-tools button.excerpt-action-main"), "主按钮用 button 限定，避免被原生按钮样式压窄");
  assert.ok(bookWxss.includes(".article-dock-tools button.excerpt-action-close"), "× 用 button 限定，避免回到原生 184px 宽把主按钮挤成 21px");
  assert.ok(bookWxml.includes('compact="{{!!(excerptText || excerptSavedId) || multiSelect}}"'), "多选态（含 0 块）也收起编辑器底部「＋ 添加图片」");
});
