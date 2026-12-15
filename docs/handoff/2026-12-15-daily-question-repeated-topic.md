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

## 后续迭代（用户要求「改好以后直接在电脑上试一下，OK 了再给我」）
按用户授权，用清单内 `--only chatInterview` 部署并按红线做部署前/后源码下载对照，在模拟器真链路反复验证。
部署路径需用小写 `New project`（`inspectDeploymentSource` 的 `fs.realpathSync` 与 git toplevel 大小写不一致，
大写 `New Project` 会报 "Deploy from the project worktree root."）。

| 提交 | 内容 | 电脑验证 |
|---|---|---|
| `e4fa3bc` | 收紧重复主题判定 | 8 轮 1 次失败（`DAILY_QUESTION_INVALID`，模型输出不合规） |
| `013fe9f` | 加超长文本规范化 + 提示句 | 10 轮 6 次失败、干净缓存 6 轮 4 次失败 |
| `85c94ed` | **回滚提示句**（A/B 证明它让模型输出变差） | — |
| `e122090` | 拆安全原因码诊断 | 定位到 `DAILY_QUESTION_INVALID_DIMENSION` 与真·高置信重复 |
| `c943abc` | 非法 dimension 回退安全默认值，保留超长文本规范化 | **干净缓存 10 轮 9 成功 / 1 次真重复去重** |

诊断码只含枚举/长度/布尔等安全摘要，不记模型输出或素材原文。最终线上为 `c943abc`，`cli cloud functions info` 验证 Active。

**最终改动**（相对基线）：`sameExcerpt` 高置信重叠判定、`boundedQuestionText` 保留最后一个短问句、
非法 dimension 回退 `event`/`feeling`、拆分的 `DAILY_QUESTION_INVALID_*` 原因码；提示词已恢复基线原文。
`npm run check` **1979 pass / 0 fail**，typecheck 通过；`test:regressions` 523 全绿；`git diff --check` 通过。

**证据与快照**（会话工作区 `/Users/yuandai/WorkBuddy/2026-12-15-16-47-05/`）：
`cloud-snapshot-predailyfix-20261215/chatInterview`（部署前线上源码，与本地 main 一致）、
`cloud-snapshot-postdailyfix-20261215/chatInterview`、`cloud-snapshot-final-20261215/`（部署后 7 函数）、
`cloud-evidence-fix-20261215.json`（`verifiedAt=2026-12-15T12:57:45.347Z`，chatInterview digest
`86b8021a…`，其余 6 个与 17:15 证据一致）。旧 `cloud-evidence-20261215.json` 已失真，不可沿用。

**剩余边界（如实记录）**：10 轮里 1 次 `DAILY_QUESTION_REPEATED` 是模型确实生成了高置信重复主题，
属产品有意的防重复，但客户端仍统一显示「这次没能生成新问题，点换一个问题重试」。要完全消除该文案
需改客户端兜底或加一次受限模型重试（**会产生额外调用与费用**），已超出本轮授权，留待「更新版本」时决定。

**集成注意（更新）**：线上 `chatInterview` 已与本地 `main` 不一致；正式出码前必须把
`fix/daily-question-repeated` 合入 main（PR + CI）并重新下载比对生成证据。本轮交付为
`preview-qr-fixed-20261215.png`（开发版预览码，源提交 `f5ff5c1` + 线上修复版云函数）。

## 后续迭代 2（用户反馈「新的二维码用手机扫了很多遍，还是无法生成新问题」）
复现方式：模拟器不清理缓存连续换题，抓 `cloud.callFunction:fail` 的 `errMsg`。
旧版 10 轮 5 次失败，原因码为 `DAILY_QUESTION_REPEATED` ×4、`DAILY_TOPIC_INVALID` ×1：
**校验层在模型已付费回答之后直接丢弃整条结果**，客户端只能显示「没能生成新问题」。
手机反复扫码时本地历史不断变长，模型越难找到未用过的 anchor，命中率持续下降。

同时发现第二个瓶颈：`chatInterview` 函数上限 60s、每日一问主动 35s 截断，而提示词里的
`recentQuestions`/`recentTopics` 随换题次数无限增长，慢供应商常跑到 40s 以上，
表现为 `AbortError: The operation was aborted`（也与「扫很多遍」正相关）。

| 提交 | 内容 | 电脑验证（不清缓存连续换题） |
|---|---|---|
| `60cf6ed` | 一次调用返回 3 个候选、逐个挑首个合法；非法 focus/gap 降级不丢弃 | 15 轮 9 失败，全部 `AbortError`（输出变长撞 35s） |
| `5c297bd` | 每日一问模型预算 35s→40s | 15 轮 9 失败 |
| `fdd06ef` | 候选 3→2 | 15 轮 8 失败（仍以 `AbortError` 为主） |
| `4f2a531` | 送进模型的历史有界化为最近 24 条（校验仍用全量历史） | 15 轮 11 失败，`DAILY_NO_VALID_CANDIDATE` 增多 |
| `8bcf2c4` | 线索耗尽时兜底返回最不坏且通过全部硬校验的问题；预算 48s | 10 轮 2 失败（纯超时），零 `DAILY_*` |
| `bcfc694` | 客户端对超时在同一 `computeRequestId` 下自动重试一次 | **12 轮 12 成功 / 12 条不同问题 / 零错误** |

要点：`validateDailyQuestion` 兼容数组/单对象两种输出契约；单对象（旧契约）保持严格行为不变，
因此既有防重复断言全部保留。`transientDailyFailure` 只对 `AbortError` 一类超时重试，
不对 `DAILY_*` 校验失败重试，避免重复付费；`withComputeRequest` 复用同一算力请求 ID 供账本去重。

**最终状态**：`npm run check` 1983 pass / 0 fail，`test:regressions` 527 全绿，`git diff --check` 通过。
线上 `chatInterview` = `8bcf2c4`（客户端改动不部署），下载快照
`cloud-snapshot-multicand-20261215/chatInterview` 与本地逐字节一致。
出码项目切换到本工作树后，模拟器真链路累计 25 次点击无「没能生成新问题」。
新码 `preview-qr-fixed2-20261215.png`（main 包 2077864 B，比旧码 2077321 B 多 543 B，
说明客户端重试代码确实进了预览包；旧「新码」与开发版码包大小完全相同，只换了云函数）。

**集成注意（再次更新）**：线上 `chatInterview` 与本地 main 仍不一致；`fix/daily-question-repeated`
现有 7 个修复提交未合入 main。正式「更新版本」前须 PR + CI 合入、重新下载 7 函数比对生成
`cloud-evidence`，并补齐 8 项真机 flows / cleanedUp / visualChecked / completedAt。

## 后续迭代 4（手机状态栏显示 `SyntaxError`）
手机截图状态栏为「这次没能生成新问题，点换一个问题重试（SyntaxError）」，卡片里是
本地题库的填空题（《岱》/ 大概是哪一年，或者你多大的时候？）——即上一轮的本地题库
回退**已生效**，但用户要的是 AI 生成的问题，所以仍算失败。

关键推理：云端所有主动抛错都是大写受控码（`DAILY_*`/`MODEL_*`…），`SyntaxError`
只能是 V8 原生解析异常冒泡到 `wx.cloud.callFunction` 的 errMsg；云函数能执行到
`dailyQuestion` 说明不是代码语法错误，因此只可能是 JSON 解析。定位到两处裸解析：
- `dailyQuestion.js` `validateDailyQuestion` 的 `JSON.parse(content)` 无 try/catch
  （其它链路如 `parseJsonObject`/`parseInviteCopy` 都有「截取首尾括号」容错）；
  模型输出带解释文字、markdown 围栏、或被截断时，直接毁掉整条已付费回答。
- `index.js` `requestChatCompletion` 的 `await response.json()` 无 try/catch；
  供应商返回 200 但内容是 HTML/纯文本时同样抛 `SyntaxError`，且不会走第二次 attempt。

修复提交 `3308f80`：
1. 新增 `parseDailyCandidates`：剥围栏 → 直接 parse → 截取首个 `[`/`{` 到末个 `]`/`}`
   → 平衡扫描提取所有完整 `{...}` 对象（忽略字符串内花括号/转义）；仍无候选时抛
   `DAILY_INVALID_JSON_OUTPUT`。**严格校验（证据、问句、去重、主题）完全不变**。
2. `response.json()` 包 try/catch，坏响应体重试一次，最后一次抛 `MODEL_RESPONSE_INVALID`；
   `_test` 导出 `requestChatCompletion` 供测试注入 fetcher。
3. 新增 2 个测试：markdown/解释文字/截断/多裸对象四类容错；供应商非 JSON 200 的
   受控码与重试恢复。

部署与验证：`npm run deploy:wechat:preview -- --execute --env cloud1-d5ghzk30ve609f544
--only chatInterview`，source commit `3308f80`，AppID/env 匹配；下载快照
`cloud-snapshot-syntax-20261216/chatInterview` 与本地 `index.js`/`dailyQuestion.js`
逐字节一致。`npm run check` 1992 pass / 0 fail，`test:regressions` 536 全绿，
`git diff --check` 通过。部署后电脑模拟器真链路 10 轮换题 **10/10 成功 / 10 条不同 AI 问题 /
零云错误码**，耗时 17–46s，素材为《满城解放》（与手机同一故事、同一 `storyId` 分支）。

**重要：本轮只改云端，客户端包与上一张码 `preview-qr-diagnose-20261216.png` 完全相同，
因此不需要重新出码**——手机端重新扫码或直接点「换一个问题」即连到新云函数。
增量 diff 见 `syntax-fix-20261216.diff`（相对线上旧版 `8bcf2c4` 的云端改动）。

集成注意不变：`fix/daily-question-repeated` 仍未合入 main；线上 `chatInterview` 与本地
main 不一致；正式「更新版本」仍需 PR+CI、重新生成云端证据、补齐真机 8 项验收。
