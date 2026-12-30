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
const editorTs = read("miniprogram/components/article-editor/article-editor.ts");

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

const multiGroup = ["拆成新记忆", "转图片"];
const singleGroup = ["＋ 添加图片"];
const runMoreBody = (() => {
  const start = bookTs.indexOf("runMoreAction(event:");
  assert.ok(start >= 0, "runMoreAction 应存在");
  const end = bookTs.indexOf("  },", bookTs.indexOf("this.addArticleImage(", start));
  assert.ok(end > start, "runMoreAction 应有结尾");
  return bookTs.slice(start, end);
})();

test("浮条第二态按单选/多选分流：多选提供拆成新记忆/转图片/批量删除，单选收起＋添加图片", () => {
  const items = [...bookWxml.matchAll(/<view class="excerpt-more-item(?: excerpt-more-danger)?" bindtap="runMoreAction" data-index="(\d+)">([^<]+)<\/view>/g)]
    .map(match => ({ index: Number(match[1]), label: match[2] }));
  assert.deepEqual(items.map(item => item.label), [...multiGroup, "删除（{{multiSelectIds.length}} 块）", ...singleGroup]);
  assert.deepEqual(items.map(item => item.index), [2, 0, 3, 1], "每项都有独立序号");
  assert.ok(bookWxml.includes("对选中的这一块文字"));
  assert.ok(bookWxml.includes("选中的 {{multiSelectIds.length}} 块，可一键处理"));
  assert.ok(!bookWxml.includes("对整章"), "整章级动作不再出现在浮条第二态");
  assert.ok(!bookWxml.includes("再选几块"), "多选改由顶栏按钮进入");
  assert.ok(!bookWxml.includes("小忆帮我写</view>"), "小忆整章动作也搬到顶栏 ⋯");
});

test("两项都先合成再直达，不再套系统菜单或多一次确认", () => {
  assert.ok(runMoreBody.includes("if (!this.prepareSelectedBlocks()) return;"), "执行前先合成选中的块");
  assert.ok(runMoreBody.includes("this.openMediaKind('image')"), "转图片走原入口");
  assert.ok(runMoreBody.includes("this.openMemorySelection()"), "拆成新记忆走原入口");
  assert.ok(runMoreBody.includes("this.addArticleImage("), "添加图片走原入口");
  assert.ok(runMoreBody.includes("editor?.removeSelected?.()"), "批量删除走编辑器确认删除入口");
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
  for (const label of ["加入记忆", "进入记忆", "新建章节", "历史版本", "删除本书"]) {
    assert.ok(showMoreBody.includes(label), `⋯ 应包含「${label}」`);
  }
  for (const removed of ["全文转音乐", "全文转有声书", "小忆帮我写"]) {
    assert.ok(!showMoreBody.includes(removed), `⋯ 不再包含「${removed}」`);
  }
  assert.ok(editorWxml.includes('class="article-footer-action" role="button" bindtap="requestMusic">全文转音乐</view>'), "文末并排放「全文转音乐」");
  assert.ok(editorWxml.includes('class="article-footer-action" role="button" bindtap="requestNarration">全文转有声书</view>'), "文末并排放「全文转有声书」");
  assert.ok(bookWxml.includes('bindchapteraudio="onArticleChapterAudio"'), "编辑器音频事件接到页面入口");
  assert.ok(bookTs.includes("onArticleChapterAudio(event:") && bookTs.includes("this.openMediaKind(kind)"), "文末音频操作复用原 openMediaKind 入口");
  assert.ok(showMoreBody.includes("切换为自己写") && showMoreBody.includes("切换为 AI 创作"), "切换创作方式按当前模式显示");
  assert.ok(showMoreBody.includes("moreOpen: true, moreActions: actions"), "打开自定义菜单而不是系统菜单");
  assert.ok(bookWxml.includes('class="more-menu"'), "复用已有自定义菜单样式");
  assert.ok(bookWxml.includes('data-action="{{item.action}}" bindtap="runMoreMenu"'));
  assert.ok(bookWxss.includes(".more-menu"), "沿用已有 .more-menu 样式");
  assert.ok(bookTs.includes("runMoreMenu(event:"), "整章动作有自己的分发入口");
  assert.ok(bookTs.includes("void this.selectTool({ currentTarget: { dataset: { action } } })"), "原「操作」里的项目继续走 selectTool");
});

test("顶栏最多三个：多选、发送、⋯；两态都在同一套入口上", () => {
  assert.ok(bookWxml.includes('bindtap="toggleMultiSelect"'));
  assert.ok(bookWxml.includes(`class="book-nav-multi {{multiSelect ? 'multi-on' : ''}}"`), "多选是一个两态按钮，按下态有独立样式");
  assert.ok(bookWxml.includes(">多选</button>"), "按钮文字始终是「多选」，不切成完成(n)");
  assert.ok(!bookWxml.includes("'完成(' + multiSelectIds.length"), "不再把按钮文字改成完成(n)");
  assert.ok(bookWxss.includes("button.book-nav-multi.multi-on"), "按下态是实心按钮形状");
  const sendAt = bookWxml.indexOf('bindtap="sendCurrentArticle"');
  assert.ok(sendAt > 0);
  const sendTag = bookWxml.slice(bookWxml.lastIndexOf("<button", sendAt), bookWxml.indexOf(">", sendAt));
  assert.ok(!sendTag.includes("multiSelect"), "发送在单选和多选态都在");
  // ⋯ 仍是单选/多选两态共用的常驻入口；只在「看成片」时按语境收起（成片区有自己的编辑入口）。
  assert.ok(bookWxml.includes('<button wx:if="{{!bookFilmOpen}}" bindtap="showMore" aria-label="更多操作">⋯</button>'), "⋯ 在单选和多选态都在");
  assert.ok(!bookWxml.includes(">操作</button>"), "顶栏「操作」改为 ⋯");
  assert.ok(bookWxml.includes('<button class="article-bird"'), "小忆在两态都常驻");
  assert.ok(!bookWxml.includes('wx:if="{{!multiSelect}}" class="article-bird"'), "不再按多选态收起小忆");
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
  assert.ok(bookWxml.includes("合并（' + multiSelectIds.length + ' 块）"), "多选 ≥ 2 块时主按钮明确为合并");
  assert.ok(bookWxml.includes("拆成记忆"), "单选主按钮为紧凑短文案「拆成记忆」");
  assert.ok(bookWxml.includes('class="excerpt-action-sub" bindtap="openExcerptImage" role="button" aria-label="转图片">转图片</view>'), "单选浮条直接提供「转图片」短操作");
  assert.ok(editorWxss.includes("right:-44rpx"), "多选勾选框移至正文框外侧，避免压住第一行最右字");
});

test("按钮数净减少，且没有为第二态新增按钮", () => {
  const count = (markup: string) => (markup.match(/<button/g) || []).length;
  // 上一交付 0.1.1217j 的固定基线；不能用 HEAD，否则本轮提交后基线会跟着跑。
  const before = execFileSync("git", ["show", "b7d0d79:miniprogram/pages/book/book.wxml"], { encoding: "utf8" });
  assert.ok(count(bookWxml) < count(before), "标题下两排按钮与悬浮转图片已撤掉，顶栏新增一个多选按钮后仍净减少");
  assert.ok(bookWxml.includes('<view class="excerpt-action-more" bindtap="openMoreActions"'), "⋯ 复用浮条第二态，不占按钮数");
  assert.ok(bookTs.includes("openMoreActions() { this.setData({ moreActionsOpen: !this.data.moreActionsOpen }); }"));
});

test("单选和多选正文文字完全一致，只有文字框和勾选框变化", () => {
  assert.ok(editorWxml.includes("merge-picked"));
  assert.ok(!editorWxml.includes("merge-dim"), "多选态不再给未选块加变淡类");
  assert.ok(editorWxml.includes("merge-check {{module.multiSelected ? 'merge-check-on' : ''}}"));
  assert.ok(editorWxss.includes(".article-module.merge-picked"));
  assert.ok(!editorWxss.includes(".article-module.merge-dim"), "不再让整块（含文字）变淡");
  assert.ok(!editorWxss.includes("opacity:.45"), "文字透明度不变");
  assert.ok(!editorWxss.includes("rgba(82,124,108,.06)"), "选中块不加浅绿底，文字背景一致");
  assert.ok(editorWxss.includes(".merge-check-on"));
  assert.ok(editorWxml.includes("multiSelect ? (module.multiSelected ? 'merge-picked' : '') : (selected === module.id ? 'selected' : '')"), "单选保持绿框，多选只改框并给每块加勾选");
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
  assert.ok(/\.article-dock-tools button\.excerpt-action-main\s*\{[^}]*width:auto;/.test(bookWxss), "主按钮必须显式 width:auto，避免继承原生 184px 默认宽挤掉 ⋯");
  assert.ok(bookWxss.includes(".article-dock-tools button.excerpt-action-close"), "× 用 button 限定，避免回到原生 184px 宽把主按钮挤成 21px");
  assert.ok(bookWxml.includes('compact="{{multiSelect}}"'), "仅多选态收起文末三枚操作，单选与常态均可直达");
});

test("多选做成按钮形状：按下＝多选，弹起＝单选，正文文字没有任何区别", () => {
  assert.ok(bookWxss.includes("button.book-nav-multi {"), "顶栏多选是带边框和圆角的按钮形状");
  assert.ok(bookWxss.includes("border:1px solid #a6b8a8;border-radius:8px"), "弹起态描边");
  assert.ok(bookWxss.includes("button.book-nav-multi.multi-on"), "按下态实心深色");
  assert.ok(bookWxml.includes("aria-label=\"{{multiSelect ? '退出多选，回到单选' : '进入多选，可勾选多块'}}\""), "两态语义写在无障碍标签里，按钮文字不动");
  assert.ok(editorWxml.includes("wx:if=\"{{multiSelect && module.blockId}}\""), "勾选层只在多选态出现");
  assert.ok(editorWxss.includes(".article-module.merge-picked { border-color:#527c6c;z-index:2; }"), "多选选中块只改边框颜色，不改文字或底色");
});

test("单选与多选功能一样、范围不一样：不新增入口，发送键两态都在，小忆落在合成后的范围", () => {
  assert.ok(bookTs.includes("sendCurrentArticle() { void this.openSendCard(); }"), "顶栏发送统一进入分包发送卡片页");
  assert.ok(bookTs.includes("async openSendCard() {"), "发送卡片入口先保存与同步再跳转");
  assert.ok(bookWxml.includes('bindtap="sendCurrentArticle"'), "「发送」键就在「多选」旁边，两态都可达");
  assert.ok(!bookWxml.includes('wx:if="{{!multiSelect}}" bindtap="sendCurrentArticle"'), "不再按多选态收起发送");
  assert.ok(bookTs.includes("if (this.data.multiSelect && !this.prepareSelectedBlocks()) return;"), "多选态点小忆也先合成");
  assert.ok(bookTs.includes("if (mergedModule) this.articleChatModuleId = mergedModule.id;"), "合成后的块成为小忆聊天的作用范围");
});

test("架构一：选中态只有 setSelection 一个写入口，手势/键盘/面板不能顺手清掉它", () => {
  assert.ok(bookTs.includes("setSelection(source: 'module'|'multiselect'|'cancel'|'action'|'chapter'"), "写入口带明确的来源白名单");
  assert.ok(bookTs.includes("if (!['module','multiselect','cancel','action','chapter'].includes(source)) return;"), "来源不在白名单就不许写");
  assert.ok(bookTs.includes("this.selectionEpoch++;\n    this.articleCaretEpoch++;\n    this.setData(patch);"), "改一次选区就作废挂起的自动滚动");
  assert.ok(!/this\.setData\(\{[^}]*(excerptText|multiSelectIds|mediaSelectedBlock|excerptSavedId)[^}]*\}\)/.test(bookTs), "没有绕过写入口直接 setData 选区字段");
  assert.ok(bookTs.includes("this.setSelection('cancel', { excerptText:"), "显式取消走入口");
  assert.ok(bookTs.includes("this.setSelection('module', {companionToolsOpen"), "编辑器选中事件走入口");
  assert.ok(bookTs.includes("this.setSelection('multiselect', { multiSelect:"), "编辑器多选事件走入口");
  assert.ok(bookTs.includes("this.setSelection('action', { mediaSelectedBlock:"), "动作执行完走入口");
});

test("架构二：滚动位置只有 setArticleScrollTop 一个写入口，自动跟随不能抢用户视线", () => {
  assert.ok(bookTs.includes("setArticleScrollTop(value: number)"), "滚动只有一个写入口");
  assert.ok(bookTs.includes("selectionEpoch !== this.selectionEpoch"), "选区变了就作废挂起的光标测量");
  assert.ok(bookTs.includes("this.setArticleScrollTop(viewport.scrollTop + delta)"), "光标跟随也走唯一入口");
  assert.ok(!/this\.setData\(\{\s*articleScrollTop/.test(bookTs.replace("this.setData({ articleScrollTop: next, articleScrollTarget: next });", "")), "没有绕过写入口直接 setData 滚动位置");
  assert.ok(!bookTs.includes("scrollOwner") && !bookTs.includes("articleTouchAt"), "不再靠所有权标记和时间窗猜是谁在滚");
});

test("架构三：触摸按区域归属，浮层显隐不改变正文高度", () => {
  assert.ok(!bookWxml.includes('bindtouchmove="onArticleTouchMove"'), "正文滑动不再清选中或收键盘，点按的轻微抖动不会打断聚焦");
  assert.ok(bookWxml.includes('catchtouchmove="keepDockTouch"'), "浮条上的手指位移不冒泡");
  assert.ok(bookWxml.includes('catchtouchmove="keepMoreActionsOpen"'), "第二态浮层同样不冒泡");
  assert.ok(bookWxss.includes(".keyboard-open .article-dock-clearance { height:0; }"), "键盘弹起不留一整块空白");
  assert.ok(editorWxss.includes("height:76rpx;box-sizing:border-box;"), "编辑器底部固定占位，按钮显隐不带动正文高度");
});

test("架构四：光标跟随按来源归属，键盘弹起/点选/排版重算不许把正文往上弹", () => {
  assert.ok(!editorTs.includes("this.readCaret()"), "原生点选不再脚本读取光标");
  assert.ok(!editorTs.includes("this.revealCaret('keyboard')"), "键盘显隐不写定位");
  assert.ok(editorTs.includes("this.revealCaret(true)"), "回车分段只定位新段首行");
  assert.ok(bookTs.includes("if (caret.reason && caret.reason !== 'input') return;"), "页面只让打字的光标移动接管滚动，没标来源的旧事件保持原行为");
  const reasonGuard = bookTs.indexOf("if (caret.reason && caret.reason !== 'input') return;");
  const follow = bookTs.indexOf("this.setArticleScrollTop(viewport.scrollTop + delta)");
  assert.ok(reasonGuard >= 0 && follow > reasonGuard, "来源判定挡在跟随写入口之前");
});

test("架构五：布局状态与滚动下发彻底解耦，无关 setData 不再把正文拉走", () => {
  assert.ok(bookWxml.includes('scroll-top="{{articleScrollTarget}}"'), "scroll-top 只绑显式定位目标");
  assert.ok(!bookWxml.includes('scroll-top="{{articleScrollTop}}"'), "不再绑定会被随手改的当前滚动位置");
  assert.ok(bookTs.includes("this.data.articleScrollTop = event.detail.scrollTop;"), "用户滚动只写真值，不下发到视图");
  assert.ok(bookTs.includes("this.setData({ articleScrollTop: next, articleScrollTarget: next });"), "唯一写入口同时写真值与下发目标");
  const uses = bookTs.match(/articleScrollTarget/g) || [];
  assert.equal(uses.length, 3, "下发目标只允许出现在 data 声明、唯一写入口、切章归零三处");
  assert.ok(bookTs.includes("...(article?.id !== this.data.article?.id ? { articleScrollTop: 0, articleScrollTarget: 0 } : {})"), "切章显式定位同步归零，不会带着旧章的位置");
  assert.ok(bookWxml.includes('<view class="article-dock-clearance" aria-hidden="true"></view>'), "浮层占位节点常驻，不随面板显隐销毁重建");
  assert.ok(bookWxss.includes(".companion-open .article-dock-clearance { height:0; }"), "小忆面板态只改高度，与键盘态同一套规则");
});

test("切章与返回目录统一走 resetChapterSelection，避免多选/选段残留藏掉文末三按钮", () => {
  assert.ok(bookTs.includes("resetChapterSelection() {"), "应有统一的切章选区重置入口");
  const start = bookTs.indexOf("resetChapterSelection() {");
  const end = bookTs.indexOf("  },", start);
  const body = bookTs.slice(start, end);
  assert.ok(body.includes("this.setSelection('chapter',"), "重置必须走唯一的 setSelection('chapter') 入口");
  for (const field of ["multiSelect: false", "excerptText: \"\"", "reorderingPicked: false", "reorderingModule: false"]) {
    assert.ok(body.includes(field), `切章重置应清空 ${field}`);
  }
  const calls = bookTs.match(/this\.resetChapterSelection\(\);/g) || [];
  assert.equal(calls.length, 3, "refresh 切章/切书、backToContents、openChapter 三处均应调用 resetChapterSelection");
  assert.ok(!editorWxml.includes('<slot name="companion" />'), "移除 .article-footer 中未使用的死槽位");
  assert.ok(editorWxss.includes("min-height:58rpx;"), "文末按钮显式声明 min-height 防止 Android v2 默认高度失真");
});
