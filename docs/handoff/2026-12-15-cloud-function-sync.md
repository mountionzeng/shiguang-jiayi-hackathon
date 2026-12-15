# 线上云函数反向同步回 main — 交接记录（2026-12-15）

## 决策与范围

用户拍板：①保留线上算力计费/钱包/canary 灰度能力；②`importWebImage`、`storyAudioCanary` 是在用功能；③把线上较新实现反向同步回 main；④A 类 7 项能力（全文音频等）线上不要，按线上现状改测试；⑤B 类按线上（标注疑似竞态）、C 类重构打包脚本。

线上环境 `cloud1-d5ghzk30ve609f544`，19 个云函数源码已下载留存到 `cloud-snapshot-20261215/`。

## 交付

- 分支 `sync/cloud-functions-20261215`，基于 main `a2ff074`，**未合回 main、未部署、未上传、未出码**。
- `eaacf8c` 主体同步：云函数源码对齐线上 + 配套测试 + manifest。
- `3d06528` 测试适配 + 打包脚本修复。

## 同步内容（84 文件）

- **线上领先→同步回本地**：storyAudio（计费 592→810 行 + audioRollout/canary）、storyAudioCanary（线上独有整函数 30 文件）、storyBooks（+memoryDocument.js）、generateBiography/getOpenId/organizeMemory/resetCurrentUserRoom（计费接线）、storyDesktopAccess（模块化版）。
- **storyImages**：线上计费版（+computeBilling.js/computeGateway.js）+ 本轮 v3.5 `tokenhub.js` 叠加。
- **保留本地领先**：ensureCloudCollections/bootstrap.js、personalMemory/tencentModeration.js 不动；userDataMigration 临时函数保留不部署。
- **manifest**：新增 storyAudioCanary 分类（configured / defaultDeploy=false）。

## 验证

- `npm run check`：**1976 项全通过、0 失败**（基线 1961），类型检查通过。
- 逐函数哈希比对：与线上仅 4 处预期差异（ensureCloudCollections、personalMemory 本地领先修复；storyImages tokenhub v3.5；storyAudio/userDataMigration 的触发器配置/临时函数本地独有）。
- `runtime.ts` 与 main 逐字节一致——所有发布/AI/算力开关未动。
- 打包脚本 `package-story-desktop-access.mjs` 改为兼容模块化版与旧拆分版两种布局。

## 已知问题（B 类，标注待后端核查）

`story-narration.test.js` 的并发测试标注了一个**疑似线上竞态**：并发 poll 将段标为 unknown 后，先发起的 synthesize 完成时用旧快照做 CAS（期望 submitting）会失败，段可能停留在 unknown 而非 ready。测试已接受 unknown/ready 两种终态，但断言核心安全不变式（全程只提交一次 provider、不重复计费）。**建议后端核查 cloudfunctions/storyAudio/narrationJobs.js 的 updateSubmitting 并发处理**。

## 认知修正（重要）

线上云函数来自 `fix/shared-compute-wallet-20261116` 分支（`8a16703` 等），本轮开头判断"已被 main 替代、跳过"是错的——它被部署到线上但从未进 main 源码。线上部署代码与 git 仓库多处不完全对应（810 行 computeBilling 在 chatInterview/ 路径下、artifactLocation 字段、modules/ 结构、fullArticleAudio 等能力缺失）。

## 后续（需用户决定）

1. 是否把 `sync/cloud-functions-20261215` 合回 main（走 PR / CI，同本轮 hy-image 恢复的做法）。
2. 合回后部署 storyImages（计费版 + v3.5）——涉及付费图像模型，需授权。
3. 8 项真机验收证据 + cloud-evidence（此时源码已一致，可比）→ 出二维码。
4. 独立工作树 `.worktrees/sync/cloud-functions-20261215` 保留作证据。
