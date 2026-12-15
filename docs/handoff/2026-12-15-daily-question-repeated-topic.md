# 每日一问「换几问就失败」修复交接（2026-12-15）

## 用户要求与范围
用户扫开发版预览码后反馈「试了几次都『没能生成新问题』」，要求「改好以后直接在电脑上试一下，OK 了再给我」。
允许修改：每日一问重复主题的判定与其回归测试；上一交付版本完整提交 `f5ff5c1`（main / baseline-multitask-20261215）。
本分支 `fix/daily-question-repeated` 从基线独立开出，**只含纯 bug 修复**，不含本轮 `feat/daily-question-tendency` 的 5 个提交（个人理解接入、护栏、缓存失效）。

## 复现与根因（真实链路，非推测）
- 微信开发者工具模拟器（`platform=devtools`，SDK 3.17.3）+ miniprogram-automator（`ws://127.0.0.1:9420`），预置 `aiConsentDecision` 后连续点首页「换一个问题」。
- 第 1、2 次成功（5.2s / 17.3s 真实模型返回）；**第 3 次失败**，console 抓到：
  `cloud.callFunction:fail ... Error: DAILY_QUESTION_REPEATED at validateDailyQuestion (/var/user/dailyQuestion.js:115:75)`，
  客户端兜底为「这次没能生成新问题，点换一个问题重试」。第 4~6 次又成功。
- 根因：`dailyQuestion.js` 的 `repeatedTopic()` 用
  `(past.includes(key) || key.includes(past)) && (topic.focus === focus || gap 完全相同)` 判重。
  anchor 是 4~60 字原文片段，素材有限时相邻/包含片段极容易互为子串，focus 只有 5 个枚举也易撞；
  且校验发生在**模型已经答完、算力已计费之后**，一次误拒 = 白烧一次付费调用 + 用户看到失败文案。
- 线上源码用 `cli cloud functions download` 只读留存于
  `/Users/yuandai/WorkBuddy/2026-12-15-16-47-05/cloud-snapshot-predailyfix-20261215/chatInterview`，
  `dailyQuestion.js` 与本地 main 逐字节一致，确认线上仍为旧判定。

## 改动（2 文件 +37/-2）
- `cloudfunctions/chatInterview/dailyQuestion.js`：新增 `sameExcerpt(a,b)`，仅当归一化 anchor
  **完全相同**，或较短片段 ≥6 字且被较长片段包含、重叠比例 ≥0.75 时视为同一段原文；
  `repeatedTopic()` 以此替换宽松的「互为子串」。保留「同段原文 + 同 focus / 同 gap」的高置信去重与
  `previousQuestions` 的文本去重，不动提示词、模型、温度、调用次数、计费、开关、configs、前端。
- `tests/daily-question.test.js`：新增 2 项回归，覆盖相邻片段/包含片段的新角度放行，以及
  完全相同原文的高置信重复仍拒；既有「改写措辞重问同一件事仍拒」等 9 项用例保持通过。

## 验证
- 基线 `npm run check` 1976 → 本轮 **1978 pass / 0 fail**，typecheck 通过；`npm run test:regressions` 522 全绿；`git diff --check` 通过。
- 离线对比脚本 `repeated-topic-compare.mjs`（会话工作区）：用**线上下载的真实旧版**与修复版跑同一组
  8 轮连续换题（anchor 多为相邻/包含片段、focus 集中 experience）：旧版拒 3/8（37.5%），修复版拒 0/8。
  该场景为人工构造，属代码级验证，不是真实模型质量验收。
- 既有测试 6「daily topic history blocks rewording the same anchored question but allows a new angle」
  仍通过，说明产品原有的防重复约束未被推翻。

## 集成注意（需用户决定）
1. 修复在**云函数**里，模拟器/真机调用的是线上 `chatInterview`；要在电脑上跑通真链路必须部署
   清单内 `--only chatInterview`。部署前源码对照已留存，部署后须重新下载比对并重新生成
   `cloud-evidence`（`verifiedAt` 24h 窗口重新起算），不可沿用 17:15 的旧证据出码。
2. 本分支不含本轮 AI 改动；若部署 `feat/daily-question-tendency` 则会一并上线其 5 个提交，属「更新版本」范围，需另行授权。
3. 正式体验版码门禁仍缺 5 项真机 flows、cleanedUp/visualChecked/completedAt；本轮只出开发版预览码。
