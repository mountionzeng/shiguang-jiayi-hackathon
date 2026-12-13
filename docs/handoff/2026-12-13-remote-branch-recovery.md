# 远程分支找回：只挑 main 缺失的功能

日期：2026-12-13。目标：接手交接文档第 9 节“确认三件事”后，按用户选择处理 6 条未合入 main 的远程功能分支。

## 用户决定（授权范围）

- 三件事确认：本轮=找回远程分支；12-08 成片按“未上传、未部署”处理；体验版非 0.1.1113m（具体版本未知）。
- 操作口径：先选“全部合并回 main”，只读预演发现每个分支 12~20 个冲突文件、且会用过時实现覆盖 main 更新版后，用户改选 B——“逐个核对 main 里缺失的功能”。
- 逐项确认：法律同意门先“全部纳入”，核对后改为“手工移植长文提示、跳过同意门”。

## 基线与工作树

- 基线提交：`d1f7e90`（main，HEAD）。工作树：`.worktrees/merge/remote-functions-20261213`，分支 `merge/remote-functions-20261213`，从 main 新建。
- 允许改动：仅限把确认缺失的功能引入该独立工作树。未改主工作树 main、未部署云函数、未上传、未碰开发者工具与共享云环境。
- 基线检查：主仓 `npm run check` 类型通过、1957 项测试通过；`workspace:check` 退出码 1（云端快照停留在 2026-09-26，且工作树有未跟踪的交接文档），如实记录未改测试。

## 核对结论：哪些是 main 缺失、哪些已被主线替代

- `feat/miniapp-compute-billing`、`base/miniapp-compute-billing-35e025c`、`fix/shared-compute-wallet-20261116`：算力计费/钱包主题。main 已在 11-25 整合（`5c810de`、`75f5e0f`）纳入更新实现：如 `computeRequest.ts` 在 main 为 114 行成熟版（含幂等、存储恢复、失败分类），分支仅 5 行。合并=倒退。**全部跳过。**
- `cursor/hy-image-v35-preview-1900` 的独有提交 `e4c9ec3`：TokenHub Hy-Image-3.0 于 2026-09-30 下线，main 的 `tokenhub.js` 仍是 `hy-image-v3`。属必要迁移。**纳入。**
- `fix/miniapp-longpress-copy` 的独有提交 `7009367`：焦点段落解绑 `catchlongpress` 以恢复系统复制/选择菜单，main 无此逻辑。属独立修复。**纳入。**
- `dev_backend` 的长文提示 `0124a97`（9-05）：净改动是把主采访流程换成 one-shot 架构（answer 500→1800、前文 240/4→320/3、温度 0.7→0.65、max_tokens 160）。核对 main 现有 `FOLLOW_UP_RULES`（不轮流填表、抓具体线索深挖、一次问一件、检查已问历史）与 12-02 每日一问质量修复，其洞察已被更成熟实现覆盖；强行移植会回退 9 月后的多行对话上下文/文章写作/算力计量架构，并增加 token 费用。**跳过，未移植。**
- `dev_backend` 的法律同意门 `ce669d7`（9-12）：新增注册页、`userConsent` 云函数、`legalConsent.ts`、法律文档共 20 文件。main 已有 `aiConsent`/`voiceConsent`/`photoAiConsent`/`illustrationReferenceConsent` 等细分同意逻辑，无统一注册门；该提交来自 9 月企业账号迁移旧方案，且会挤压主包（0.1.1113m 时余量仅 281 字节）。**按用户最终决定跳过。**

## 实际改动（main..HEAD，7 文件 / +308 -40）

- `a6d21f9` hy-image v3.5：`cloudfunctions/storyImages/tokenhub.js`（切换到同步 `v35-generation`、`hy-image-v3.5-preview`，模型与路径可由 `TOKENHUB_IMAGE_MODEL`/`TOKENHUB_IMAGE_PATH` 覆盖以回滚；保留新响应解析），`deploy/wechat-cloud.manifest.json`（仅新增两个环境变量名），`tests/story-images.test.js`（v3.5 断言）。
  - 冲突处理：tokenhub 的 fetch 行取 main 的直接 fetch（未引入分支基线的 `computeBilling.instrumentFetch`），但用 v3.5 的 `target.path`；随算力计费基线进来的 `tests/compute-billing.test.js` 按 main 的删除状态处理（该文件属被主线替代的旧实现）。
- `280e5f9` 长按复制：`article-editor.wxml`（焦点段落的 `catchlongpress` 置空，保留 sentenceReview 与 disabled 的 `!!sentenceReview` 等 main 新结构），`book.ts`（键盘打开且段落聚焦时不把选择手柄抖动当滑动退出），`tests/page-handlers.test.ts` 与 `tests/article-editor-component.test.ts`（新增回归）。
  - 冲突处理：wxml 保留 main 新版结构只套用焦点感知逻辑；page-handlers 同时保留 main 侧既有测试与分支侧 1 个新测试（修复过程中曾误删一处 `});`，已补回并通过类型检查）。

## 验证

- `npm run check`：类型检查通过，测试 `pass 1961 / fail 0`（基线 1957，本轮新增 4 项）。
- 针对性测试：`tests/story-images.test.js` 106 项通过；`tests/page-handlers.test.ts` + `tests/article-editor-component.test.ts` 217 项通过。
- `miniprogram/config/runtime.ts` 与 main 逐字节一致，所有发布/AI/算力开关未动。
- 无 wallet/computeBilling/computeStatement/userConsent/legalConsent 文件进入合并树。

## 未验证 / 未办

- 未合回 main：以上成果仅在独立分支 `merge/remote-functions-20261213`，等待用户确认后再合并与交付。
- 未部署/未上传/未出二维码；开发者工具完整流程与真机未验。
- 未重新核对云端源码或体验版实际版本。
- hy-image v3.5 属付费图像模型调用路径变更，真实出图需在授权环境单独验证；本轮只有单元测试与静态核对。
