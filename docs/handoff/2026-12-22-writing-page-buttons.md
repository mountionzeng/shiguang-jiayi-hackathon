# 写作页按钮整理与单选／多选区分（实现记录）

基线：main `b7d0d79`（0.1.1217j）。分支：`fix/writing-page-buttons-1222`，独立 worktree `.worktrees/writing-page-buttons`。方案来源：`docs/handoff/2026-12-22-interaction-audit.md`（在 `interaction-audit-cleanup` worktree，待确认稿）。

本轮提交：`3fc9cea`（15 个文件，362 插入 / 201 删除；工作树干净）。未合入 main，未上传，未部署。

## 一、本轮改了什么

### 顶栏（chapter 视图）

- 右侧按钮变为：`多选`、`发送`、`⋯`（原「操作」改为 ⋯）。
- `多选`：按下进入多选态，文案变 `完成(n)`（n 为已勾选块数）；再按回到第一块单选态。
- 多选态下 `发送` 和 `⋯` 收起，只留 `完成(n)`（收起≠删除，退出即回）。
- `⋯` 改用自定义弹层 `.more-menu`（复用已有样式），不再用 `wx.showActionSheet`（官方限制 itemList 最多 6 项，装不下整章级 9 项）。
  - 章节视图整章级动作：全文转音乐、全文转有声书、加入记忆、进入记忆、小忆帮我写；加上原有「AI 帮我写」「新建章节」「历史版本」「切换创作方式」「收到的素材」「删除本书」等按场景拼接，删除本书标红。
  - 新增 `runMoreMenu` 分发：整章动作走原入口（`openMediaKind`／`openArticleMemories`／`enterChapterMemory`／`openXiaoyi`），原有项目继续走 `selectTool`。
- 目录视图不显示 `多选`，`⋯` 保留新建章节、历史版本等原有项目。

### 正文区

- 移除标题下两排常驻按钮：`article-audio-tools`（全文转音乐／全文转有声书）、`article-memory-actions`（＋ 加入记忆／进入记忆），入口全部收进顶栏 `⋯`。

### 底部浮条（原「悬浮区」与「选中底栏」合并为一条）

- 一条 `article-companion-dock` 常驻：左侧小忆，右侧 `.article-dock-tools` 按状态换内容。
- 没选中：只有小忆。
- 单选态：主按钮「拆成新记忆」、`⋯`、`×`；小忆仍在左侧。
- 多选态：主按钮「拆成新记忆（n 块）」（n>1）、`⋯`、`×`；小忆收起；0 块时显示「点选正文里的文字块」+ `×`。
- `⋯` 第二态 `excerpt-more-sheet` 只剩两项：转图片、＋ 添加图片；标题多选时写「选中的 n 块，会先合成一块」。原 9 项弹层撤掉。
- 键盘弹起时整条浮条与第二态收起；`mediaStatus` 生成提示仍留在浮条右侧。

### 单选态／多选态区分与切换

- 编辑器：多选态下每块显示勾选框（`.merge-check`，已选实心 ✓ 浅绿底 + `.merge-picked`，未选空心 + 整个块 `.merge-dim` 变淡）；单选保持原绿框高亮。
- 单选 → 多选：顶栏 `多选` 1 下带入当前单选块；长按另一块也把当前单选块一起带入。
- 多选 → 单选：顶栏 `完成(n)` 回到第一块单选；勾选从多块减到 1 块时自动回该块单选；取消到 0 块退出多选。
- 执行动作后自然退出：拆成新记忆／转图片／添加图片执行前先走 `prepareSelectedBlocks()`（1 块也会带出该块文字并退出多选，多块先合成一块）。
- 长按进入多选保留；「再选几块」从弹层移除，由顶栏 `多选` 取代。

## 二、允许修改清单与实际差异

只动写作页与编辑器组件及对应测试，未触及云函数、打包配置、资源文件、权限或环境变量。

| 文件 | 实际差异 |
| --- | --- |
| `miniprogram/pages/book/book.wxml` | 顶栏多选/发送/⋯、more-menu 模板、撤掉两排按钮、合并浮条与两项第二态 |
| `miniprogram/pages/book/book.ts` | 新增 `toggleMultiSelect`、`runMoreMenu`、`moreActions` 状态；`showMore` 改自定义菜单；`runMoreAction` 收敛为两项；`prepareSelectedBlocks` 单块也带出文字；`beginMultiSelect` 关闭其他菜单；`onExcerptAction` 0 块提示 |
| `miniprogram/pages/book/book.wxss` | `.more-menu` 可滚动、`.more-option::after` 去边框；新增 `.article-dock-tools`、`.article-dock-hint`；清理已无引用的 `.excerpt-action-bar`、`.article-media-*` 按钮样式、`.article-memory-actions`、`.article-audio-tools`；键盘收起规则改到浮条 |
| `miniprogram/components/article-editor/article-editor.ts` | `select` 处理 0 块退出、减到 1 块自动回单选；`beginMerge` 带入当前单选块；`startMultiSelect` 支持带入块；新增 `finishMultiSelect` |
| `miniprogram/components/article-editor/article-editor.wxml` | 多选态换 `.merge-picked`／`.merge-dim` 与勾选标记 |
| `miniprogram/components/article-editor/article-editor.wxss` | 新增勾选框与多选块样式 |
| 测试 8 个文件 | `excerpt-more-actions.test.ts` 按新契约重写；`group-and-multiselect`、`trim-buttons-round1`、`feedback-round1`、`reflux-round2`、`page-handlers`、`book-send`、`article-editor-component` 同步新契约（含「更多菜单改自定义」与「自动回单选」） |
| `docs/handoff/2026-12-22-writing-page-buttons.md` | 本文件 |

备注：`tests/book-send.test.ts` 原「文章历史使用原生菜单，避免浮层与正文输入框争抢点击」按新方案改为自定义 ⋯ 菜单，断言改为菜单项保留与历史面板行为不变。

## 三、验证

- `npm run typecheck`：通过。
- `npm run check`：**2096 通过，0 失败，0 跳过**。
- 电脑端实点（2026-12-22 15:35–15:42，微信开发者工具 2.02.2608060 模拟器 iPhone 12/13 Pro，`platform=devtools`，miniprogram-automator `ws://127.0.0.1:9420`）：
  - 用虚构数据（1 本故事《巷口与桂花》、2 章各 3 段）写入模拟器本机存储，并把 `wx.cloud` 置空走本机存储，不触达真实云端或账号数据；测完已恢复模拟器存储为原样（原为空）。
  - 按下面 11 步真实点击，18 项断言全部通过，每步截图在 `/Users/yuandai/WorkBuddy/2026-12-22-14-34-33/evidence/step*.png`（含 `flow-results.json`）。
  - **实点发现并修掉两处**：
    1. 单选浮条主按钮被压成 21px、只露出一个「拆」字。原因：原生 `<button>` 默认宽度 184px 落到 `.excerpt-action-close` 上，把 `flex:1` 的主按钮挤没了。改为 `.article-dock-tools button.excerpt-action-main` 与 `.article-dock-tools button.excerpt-action-close` 限定样式，并给主按钮加单行省略；实测主按钮 176px、⋯ 33px、× 29px。
    2. 多选态 0 块时编辑器底部「＋ 添加图片」又露出来。`compact` 条件补上 `|| multiSelect`，并同步 `trim-buttons-round1` 契约与新增两条回归断言。
- 未做：没有在真机实点，没有出二维码，没有上传，没有部署；主包体积未用本次代码重新测量（基线 0.1.1217j 主包 2,057,234 B，余 39,918 B）；没有点「拆成新记忆」主按钮实际写入（避免触发 AI／云端写入），只验证到按钮显示、合并准备入口与退出逻辑。

## 四、电脑端实点步骤与结果（真机仍需按此再过一遍）

1. 打开任一章节：顶栏右侧 `多选`、`发送`、`⋯`；标题下没有转音乐／有声书／加入记忆／进入记忆两排；底部只有小忆。**已点通过（step01）**
2. 点正文一块：该块绿框；同一条浮条右侧出现「拆成新记忆 / ⋯ / ×」，左侧小忆仍在。**已点通过（step02，修复后主按钮完整显示）**
3. 点浮条 `⋯`：只有「转图片」「＋ 添加图片」两项；再点收起。**已点通过（step03）**
4. 点顶栏 `多选`：变 `完成(1)`，各文字块出现勾选框，已选实心 ✓、未选变淡；发送和 ⋯ 消失；小忆收起，浮条主按钮在。**已点通过（step04）**
5. 点第二块：`完成(2)`，主按钮「拆成新记忆（2 块）」；点 `⋯` 标题「选中的 2 块，会先合成一块」。**已点通过（step05／05b）**
6. 点 `完成(2)`：回到第一块单选，顶栏恢复三按钮。**已点通过（step06）**
7. 多选两块时再点其中一块：自动回到剩下那块的单选态。**已点通过（step07）**
8. 单选点 `×` 退出后点顶栏 `多选`：浮条显示「点选正文里的文字块」+ `×`；勾一块后主按钮出现。**已点通过（step08／08b）**
9. 顶栏 `⋯`：自定义菜单出现 10 项整章级动作（当前场景）；点「历史版本」收起并打开历史面板；「删除本书」标红。**已点通过（step09／09b）**
10. 目录视图：不显示 `多选`，`发送` 与 `⋯` 仍在。**已点通过（step10）**
11. 选中态点小忆：小忆仍能打开并带入选中文字。**已点通过（step11）**

## 五、待定/说明

- 多选态转图片：按默认允许（先合并再转）；多选态发送：按默认隐藏。
- 顶栏多选态文案「完成(n)」比「多选」长，真机需按胶囊位置确认顶栏宽度；`⋯` 文案变短，三按钮总计约 120px。
- `companionToolsOpen` 状态仍在 `book.ts`，模板已不再使用，未删。
