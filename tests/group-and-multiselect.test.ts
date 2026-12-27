import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { articleChapter, mergeArticleTextModules } from "../miniprogram/services/articleModules";

const read = (path: string) => readFileSync(path, "utf8");
const editorTs = read("miniprogram/components/article-editor/article-editor.ts");
const editorWxml = read("miniprogram/components/article-editor/article-editor.wxml");
const editorWxss = read("miniprogram/components/article-editor/article-editor.wxss");
const bookTs = read("miniprogram/pages/book/book.ts");
const bookWxml = read("miniprogram/pages/book/book.wxml");

test("合并服务支持任意多个文字模块，按版面顺序合成一块", () => {
  const before = articleChapter({ id: "chapter-multi", title: "几块", memoryIds: ["m1"],
    content: [{ text: "第一段", sourceIds: ["s1"] }, { text: "第二段", sourceIds: ["s2"] }, { text: "第三段", sourceIds: ["s3"] }] });
  const [a, b, c] = before.content.map(block => block.blockId);
  before.audioModules = [{ id: "audio-1", afterBlockId: c, operationId: "op-1", kind: "narration" }];
  const snapshot = structuredClone(before);
  const merged = mergeArticleTextModules(before, [c, a, b]);
  assert.deepEqual(merged.content.map(block => block.text), ["第一段\n第二段\n第三段"], "三块按版面顺序拼成一块");
  assert.equal(merged.content[0].blockId, a, "保留版面最前那一块");
  assert.deepEqual(merged.content[0].sourceIds, ["s1", "s2", "s3"]);
  assert.deepEqual(merged.content[0].mergeSourceBlockIds, [a, b, c]);
  assert.deepEqual(merged.audioModules, [{ id: "audio-1", afterBlockId: a, operationId: "op-1", kind: "narration" }]);
  assert.deepEqual(merged.layout.pages.flatMap(page => page.modules).map((m: any) => m.kind === "text" ? m.bind.blockId : m.kind), [a]);
  assert.deepEqual(before, snapshot, "原对象不被改动");
  assert.throws(() => mergeArticleTextModules(before, [a]), "只选一块仍然拒绝");
  assert.throws(() => mergeArticleTextModules(before, [a, a]), "重复 id 仍然拒绝");
});

test("多选态可累加任意几个块，起步时不清掉浮条", () => {
  assert.ok(editorTs.includes("[...this.data.mergeIds, block]"), "普通点击累加，不再限两块");
  assert.ok(!editorTs.includes("[this.data.mergeIds[0], block]"));
  assert.ok(editorTs.includes("this.triggerEvent('multiselect', { blockIds: ids, active: true });"));
  assert.ok(editorTs.includes("startMultiSelect(block?: string, alsoBlock?: string)"));
  const start = editorTs.slice(editorTs.indexOf("startMultiSelect(block?: string, alsoBlock?: string)"), editorTs.indexOf("finishMultiSelect(block?: string)"));
  assert.ok(!start.includes("triggerEvent('selectmodule'"), "起步多选不触发 selectmodule，浮条与选段文字保持");
  assert.ok(bookWxml.includes('bindmultiselect="onMultiSelectChange"'), "页面接收多选态");
  assert.ok(editorWxml.includes('wx:if="{{multiSelect && module.blockId}}"'));
  assert.ok(!editorWxml.includes("merge-action"), "不再需要显式的「合并」按钮");
  assert.ok(!editorWxss.includes(".merge-action"));
});

test("单选和多选一键互换：顶栏带入当前块，完成回到第一块", () => {
  assert.ok(bookTs.includes("toggleMultiSelect()"), "顶栏按钮读当前状态决定进多选还是完成");
  assert.ok(bookTs.includes("editor?.finishMultiSelect?.()"), "完成时交回编辑器回到单选");
  assert.ok(editorTs.includes("finishMultiSelect(block?: string)"));
  assert.ok(editorTs.includes("ids.length === 1 && before > 1"), "勾选从多块减到一块时自动回到单选");
  assert.ok(editorTs.includes("this.startMultiSelect(block, also === block ? '' : also)"), "长按另一块时把当前单选块一起带入");
  assert.ok(editorTs.includes("this.triggerEvent('selectmodule', { id: module?.id || '' });"), "完成或减到一块后选中第一块");
  assert.ok(bookWxml.includes(`class="book-nav-multi {{multiSelect ? 'multi-on' : ''}}"`), "多选按钮是两态形状，文字不随状态改变");
  assert.ok(bookWxml.includes(">多选</button>"), "按钮文字始终是「多选」，靠按下态区分");
  assert.ok(editorWxml.includes("merge-check"), "多选有独立勾选标记");
  assert.ok(editorTs.includes("if (!ids.length) { this.clear(); return; }"), "取消到 0 块退出多选");
});

test("下组动作前自动合成一块，并把合并后的块与文字交给原功能", () => {
  assert.ok(editorTs.includes("mergeSelected()"));
  const body = editorTs.slice(editorTs.indexOf("mergeSelected()"), editorTs.indexOf("change(event:"));
  assert.ok(body.includes("mergeArticleTextModules(this.data.current!, ordered)"));
  assert.ok(body.includes("this.publish()"), "合并结果回写页面");
  assert.ok(body.includes("return { ok: true, blockId: keep"));
  assert.ok(bookTs.includes("prepareSelectedBlocks(): boolean"));
  const prepare = bookTs.slice(bookTs.indexOf("prepareSelectedBlocks(): boolean"), bookTs.indexOf("beginMultiSelect()"));
  assert.ok(prepare.includes("editor?.mergeSelected?.()"));
  assert.ok(prepare.includes("mediaSelectedBlock: result.blockId || ''"));
  assert.ok(prepare.includes("excerptText: String(text).trim()"));
  assert.ok(bookTs.includes("this.beginMultiSelect()"), "再选几块有独立入口");
});

test("点转图片没反应改成看得见的提示", () => {
  const from = bookTs.indexOf("openMediaKind(kind:ArticleMediaKind)");
  const body = bookTs.slice(from, bookTs.indexOf("closeArticleMediaPanel() {", from));
  assert.ok(body.includes("'上一次生成还没完成，请稍等一下'"), "上一次生成没完不再静默");
  assert.ok(body.includes("'请先选中一段文字，再转图片'"), "没选中文字时说明白原因");
  assert.ok(body.includes("duration:2500"), "提示停留久一点");
});

test("没有新增按钮，也没有多一次菜单或确认", () => {
  const count = (markup: string) => (markup.match(/<button/g) || []).length;
  for (const path of ["miniprogram/pages/book/book.wxml", "miniprogram/components/article-editor/article-editor.wxml"]) {
    const before = execFileSync("git", ["show", `HEAD:${path}`], { encoding: "utf8" });
    assert.ok(count(read(path)) <= count(before), `${path} 按钮数不应增加`);
  }
  const start = bookTs.indexOf("runMoreAction(event:");
  const runMore = bookTs.slice(start, bookTs.indexOf("  },", bookTs.indexOf("this.addArticleImage(", start)));
  assert.ok(!runMore.includes("showActionSheet") && !runMore.includes("showModal"), "仍是点开就到功能，两下");
});
