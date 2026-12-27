# 拾光家忆：WorkBuddy 接手开发交接文档

编写日期：2026-12-13。依据：仓库 `main`（d1f7e90，2026-12-10）、`README.md`、`AGENTS.md`、`docs/WORKSPACE.md`、`docs/RELEASE-ACCEPTANCE.md` 及 `docs/handoff/` 下的历史交接。写作时工作树干净，未做任何代码改动、部署或上传。

本文是给 Workbuddy 的主交接入口。不重复各功能的全部细节，只给出：项目是什么、怎么跑起来、哪些规则不能破、现在做到哪里、哪些事没有验证过、接手后先做什么。细节按文末索引读取原文。

## 0. 交接方式

请把本文件作为入口，再按“阅读索引”补读原始交接。不要把聊天记录、旧二维码或截图当作当前事实；每次开发都以仓库实际 `git` 状态、最新测试和真实 UI 验收为准。

接手后的第一条回复应明确写出：当前仓库、分支和 HEAD；本轮允许修改的功能与文件；明确不触碰的功能、工作树和云环境；验证路径和不会触发的付费动作。发现其他会话正在占用同一文件、微信开发者工具或云环境时，先停止写入，记录冲突并等待归属决定。

## 1. 项目一句话

拾光家忆是 Drinking Time 的微信小程序手机端。用户在手机上聊一段、记下记忆、整理成故事；可以把故事分享给亲友，也可以生成一次性登录码，在电脑端 Drinking Time 里继续制作。Slogan：我的一生，我们的家。

两个核心视图：

- 人生之书：本人讲述的内容。故事归讲述者本人。
- 记忆之家：与亲友互相授权阅读的内容。定向分享只增加阅读权，不会让故事变成接收者的素材。

## 2. 关键标识

| 项 | 值 |
| --- | --- |
| 仓库路径 | `/Users/yuandai/Documents/New project/shiguang-jiayi-hackathon` |
| 主分支 | `main`，当前 HEAD d1f7e90 |
| 小程序 AppID | `wx86ae3e9d507ce52d`（企业主体，见 `project.config.json`） |
| 云开发环境 | `cloud1-d5ghzk30ve609f544`（独立免费环境，不回退旧账号环境） |
| 内部体验版 | 0.1.1113m（用户 11-14 口头确认；没有作为当前后台事实重新核验） |
| 技术栈 | 原生微信小程序 + TypeScript，微信云函数，OpenAI 兼容文本模型接口 |

旧文档中出现的 AppID `wx6be512f0fe129b62` 属于黑客松期间的旧账号，不要使用。

## 3. 目录结构

- `miniprogram/`：小程序前端。`pages/` 主包页面，`packages/` 分包（`story-sharing`、`audio`、`web-login`、`web-mailbox`），`services/` 业务服务，`domain/` 领域规则，`config/runtime.ts` 账号与发布开关，`components/`、`styles/`、`assets/`。
- `cloudfunctions/`：19 个云函数。主要有 `chatInterview`（追问、每日一问）、`organizeMemory`、`generateBiography`、`storyBooks`、`storyImages`、`storyAudio`、`storyDesktopAccess`、`drinkingTimeBridge`（对接 Drinking Time 服务端）、`personalMemory`、`familyInvite`、`photoAccess`、`contentSecurityCheck`、`recordAiConsent`、`userDataMigration`。`deleteDemoFamilyOnce`、`resetCurrentUserRoom`、`inspectFamilyData`、`ensureCloudCollections` 是维护类函数，不属于普通部署。
- `deploy/`：`wechat-cloud.manifest.json` 是部署清单，`observed-cloud-baseline.json` 是某次核对时下载到的云端源码哈希。
- `scripts/`：部署、预览出码、工作区检查、发布证据脚本。
- `tests/`：约 194 个测试文件，用 Node 内置测试运行器加 tsx。
- `docs/`：`WORKSPACE.md`（环境入口）、`RELEASE-ACCEPTANCE.md`（发布验收）、`handoff/`（按日期的交接记录，约 120 份）、`integrations/`（桥接与章节包契约）。
- 仓库外的相关目录：`../drinking-time-local` 是网页端（Drinking Time）。两端通过 `drinkingTimeBridge` 和桥接契约对接，不共享数据库。`../wechat-miniapp-qualification` 是资质与审核材料，不在那里写小程序源码。

## 4. 本地起步

```bash
cd "/Users/yuandai/Documents/New project/shiguang-jiayi-hackathon"
git status && git branch --show-current
npm run workspace:check
npm run check
```

- `workspace:check` 只对照已记录的云端快照，不联系云端，通过不代表线上一致。
- `npm run check` = 类型检查 + 全量测试。局部测试用 `npm run test:files -- tests/某文件.test.js`。注意 `npm test -- 文件名` 不会排除全量测试。
- 在微信开发者工具中导入仓库根目录。使用开发者工具的成员需先由小程序管理员加为开发者。
- 本机 Node 24；云函数线上运行时是 Nodejs16.13（10-26 记录，未重新核实）。云函数代码要兼容旧运行时，本地测试通过不等于线上可用。
- 12-02 的交接提到过：共享依赖缺 `jpeg-js`、`sharp` 时三个测试文件会加载失败。遇到时在独立工作树按锁文件 `npm ci`，不要改主仓依赖。

## 5. 不能破的规则

这些来自 `AGENTS.md` 和 `docs/RELEASE-ACCEPTANCE.md`，是用户明确提出的要求，优先级高于一般开发习惯。

### 5.1 工作方式

- 面向用户的说明一律用中文。开工前先说清目标、当前目录和分支、不会碰的东西。
- 默认单智能体完成任务。只有全仓库审查、大型重构这类任务才可临时开子智能体，且要先向用户说明，同时不超过 2 个。
- 新功能从最新 `main` 建独立工作树。不要在热工作树里做无关的 merge 或 cherry-pick，不要 `reset --hard`、强推。
- 提交前说明要 stage 哪些文件，只 stage 这些。发现 HEAD 被别的会话移动时，先停止写操作，只读确认。
- 同一时间只允许一个任务占用微信开发者工具和共享云环境。

### 5.2 范围控制

- 每轮先记下：用户要求、允许改动的功能和文件、上一个已交付版本的完整提交。用户没提且已确定的界面和行为，以该版本为基线保持原样。
- 上传前把相对上一交付版本的全部差异逐项对应到用户的授权。没有授权的差异先撤回，不能用测试通过代替范围核对。
- 范围包括代码、公共组件、图片、字体、依赖、打包配置、资源清单。需要动范围外内容时（例如为包体积改图片），先给方案，等用户同意。
- 前端上传和后端部署各自独立。只改前端时，不顺带部署云函数、迁移数据、改权限或环境变量。

### 5.3 部署

- 只用 `scripts/wechat-cloud-deploy.mjs`（`npm run deploy:wechat`）。要求工作树干净、包含最新主线、AppID 与云环境匹配。先用 `npm run deploy:wechat:preview` 看清单。
- 部署前先下载线上源码并留存，对照后再只部署清单内的函数。部署后下载核对。Active 状态不能证明源码一致。
- 线上可能有未进主线的修复。发现漂移先保留，禁止用本地旧版整包覆盖。
- 未经用户授权，不开启任何发布或权限开关。配置里的密钥只记安全摘要，不写明文。

### 5.4 出二维码、上传体验版、提审

- 出二维码前，先在电脑的开发者工具里用待交付代码把本次改动涉及的完整用户流程跑通。单元测试、看页面、注入展示数据都不算。流程细节见 `AGENTS.md` 的“给用户预览二维码之前”。
- 测试只用可识别的虚构文字。先记录目标和原文基线，测完通过正常编辑或恢复流程清理增量。不要永久删除用户数据。
- 内部体验版和正式发布分开：内部体验可以复用对应版本的有效证据，并明确写出未验收项；正式提审和发布必须完成 `RELEASE-ACCEPTANCE.md` 的全部项目。
- 0.1.1029 曾因“人生之书无法加载完整数据”被拒。提审前必须覆盖新账号首次进入、老账号冷启动、主导航、失败恢复。不能给审核员展示另一套假数据。
- 不得把 CLI 退出码 0、旧二维码、云函数 Active、模拟器显示当作“已上传”或“已验收”。体验版实际指向哪个版本，以后台标识或用户确认为准。

### 5.5 界面和编辑器

- 不得因改按钮、Logo、面板而引入大块无意义留白。悬浮入口只显示图标和透明背景文字，不为它预留整块底部空间。
- 写作界面的改动要检查：长文最后一行能完整滚出、末尾连续输入和换行后光标可见、段落中间编辑不会跳到末尾。键盘避让只能有一个负责方。
- 书名和章节标题输入结束就进入保存流程，读取原生输入框的最终值。保存失败保留本机草稿，云端未确认不得显示保存成功。
- 分享前必须等待所有待保存输入获得云端确认。重复发送只有来源内容完全相同才可复用不可变包。

### 5.6 隐私与 AI

- `CLOUD_AI_RELEASE_READY` 在 `miniprogram/config/runtime.ts` 里目前为 `false`。正式版不调用在线文字 AI，开发版和体验版通过 `textAiReadyForVersion` 放行。改这个开关需要用户明确授权。
- AI 的 API key 只放云函数环境变量，不进小程序代码，不进 GitHub。
- 私密内容不得进入公共传记或模型请求。需要授权的真实 AI 调用要遵守用户当前的费用授权和上限，不能把模拟结果说成真实模型验证。
- 网页端桥接遵循“扫码确认只绑定内容接收渠道，不合并两个登录账号、余额或故事”。

## 6. 当前进度

按时间倒序，来自 git 历史和 `docs/handoff/`。

| 时间 | 内容 | 状态 |
| --- | --- | --- |
| 12-08 至 12-10 | 故事成片（film）：原生页读取可编辑状态、改单个镜头、切换版本、带进度和重试的更新、从仅分镜页生成首个成片；桥接转发已校验的 film 更新任务（PR #17） | 已合入 main。本文写作时未找到上传或部署记录，按“未上传、未部署”对待，接手后先向用户确认 |
| 12-02 | 每日一问选材与问题质量修复（PR #16）。详见 `2026-12-02-daily-question-quality.md` | 已合入 main。自动化检查 1945 项通过。该文档自述没有真实模型采样和手机验证 |
| 12-01 | wechat-lossless 发布线（PR #15） | 已合入 main，细节见 git 历史 |
| 11-13 至 11-14 | 网页邮箱：网页选中内容寄到本人小程序，默认私密，可显式开启朋友链接。分包 `web-mailbox`，三个 `WECHAT_MAILBOX_ENABLED` 开关 | 本人文字接收、复开、分享撤销已真实验收。内部体验 0.1.1113m 已上传 |
| 11-06 及之前 | 文章编辑器、章节包与分享、故事书、配图、音频故事、网页扫码登录、故事进入电脑等 | 见 `docs/handoff/` 对应日期文档 |

主要功能模块在代码中的位置：

- 对话与整理：`pages/interview`、`pages/recall`、`services/interviewService.ts`、`memoryOrganizerService.ts`、云函数 `chatInterview`、`organizeMemory`
- 人生之书与文章：`pages/book`、`pages/stories`、`services/article*.ts`、`chapter*.ts`、云函数 `storyBooks`
- 配图与封面：`pages/story-images`、`pages/story-cover`、`services/bookImages.ts`、`chapterIllustrations.ts`、云函数 `storyImages`
- 分享与协作：`packages/story-sharing`、`services/bookSend.ts`、`chapterDelivery.ts`、`familyInviteService.ts`
- 音频故事：`packages/audio`、云函数 `storyAudio`
- 电脑端桥接：`packages/web-login`、`packages/web-mailbox`、`services/drinkingTimeAccount.ts`、云函数 `drinkingTimeBridge`、`storyDesktopAccess`，契约见 `docs/integrations/drinking-time-bridge-contract.md`
- 成片：`services/bookFilm.ts`

## 7. 没有验证过的事项

下面这些在历史文档里被明确标为未完成。接手者不要把它们当成已通过。

1. 真机验收：第二个微信好友打开分享、手机端图片、声音、视频播放、完整剪辑线传播，都没有验收（mailbox 文档的结论是功能保持 observing）。
2. 正式提审所需的全部项目：新账号首次进入、断网恢复等，没有对当前 main 做过完整一轮。
3. 12-02 每日一问的真实模型质量，没有采样。
4. 12-08 成片功能的真实流程和对应云端、桥接部署状态，没有找到验收记录。
5. 云端漂移：11-14 的记录明确说没有实时重读所有云端源码和配置。`deploy/observed-cloud-baseline.json` 只是某次核对的快照。
6. 体验版指向：只有用户口头确认过 0.1.1113m，之后的版本情况未知。
7. 微信公众平台后台：之前在浏览器里被站点安全策略阻止，没有绕过，需要用户本人操作。

## 8. 已知风险

- 主包体积：0.1.1113m 的主包是 2096871 字节，上限 2097152，只剩 281 字节。此后又合入了每日一问和成片的改动，当前 main 是否仍能上传没有核对。接手后第一次上传前先量体积。已经做过的压缩手段（开启 `minifyWXSS`、上传副本里无损重压 8 张 PNG）都是经用户逐项批准的。再动图片或打包设置，必须重新征得同意。分包是更稳妥的方向，但要先出方案。
- 开发者工具、云环境、网页端三方耦合：桥接契约在两个仓库里各存一份（网页端 `drinking-time-local` 与本仓），版本需字节同步，改一边要同步另一边，并按“网页先迁移、云函数、手机包”的顺序部署。网页端自己的工作区目前有大量未提交改动（属于另一条工作线），不要碰。
- 多个工作树：`.worktrees/` 下还有若干工作树，仓库外还有 `shiguang-workspace-backups`。旧副本只用于追溯，不要从旧副本继续开发或部署。
- 历史文档里有过时内容，例如 `backend-ai-handoff.md` 自身就声明不能作为当前部署说明。有冲突时以 `AGENTS.md`、`docs/WORKSPACE.md` 和最新日期的 handoff 为准。

## 9. 接手后的建议顺序

1. 读完：本文、`AGENTS.md`、`docs/WORKSPACE.md`、`docs/RELEASE-ACCEPTANCE.md`，再读 `2026-11-13-mailbox-selected-handoff.md` 和 `2026-12-02-daily-question-quality.md`。
2. 跑 `npm run workspace:check` 和 `npm run check`，记下结果作为基线。有失败先报告，不要为了变绿改测试。
3. 向用户确认三件事：本轮要开发的具体功能和允许改动的范围；12-08 成片功能是否已上传或部署；体验版当前版本号。
4. 按 5.2 写下本轮基线提交和允许修改清单，再从最新 `main` 建独立工作树。
5. 开发完成后：`npm run check`，再在开发者工具里完整跑一遍涉及的用户流程，清理测试内容，然后才出二维码或上传。
6. 每轮结束写一份新的 `docs/handoff/YYYY-MM-DD-主题.md`，记录版本号、源码提交、允许修改清单、实际差异、验证结果，以及哪些没验证。

## 9.1 建议的第一轮工作单

若用户没有指定更窄范围，按以下顺序处理：确认 `main`、工作树、Node 版本、`npm run workspace:check` 和 `npm run check`；用虚构故事验证“书稿已保存 → 视频创作 → 确认方案 → 视频表格 → 修改镜头/切换版本 → 首个成片”，不自动购买媒体；有明确体验版版本号后再核对手机包；最后核对差异、主包体积、云端函数源码和开关，只有用户明确授权才上传、部署、出二维码或提审。

每个问题都记录“触发步骤—实际结果—期望结果—根因—改动文件—测试—真实 UI 证据—未验证项”，不要只写“已修复”。

## 10. 阅读索引

| 想了解 | 读这个 |
| --- | --- |
| 产品定位与演示路径 | `README.md`、`docs/project-document.md` |
| 工作区、部署与恢复 | `docs/WORKSPACE.md`、`docs/STABILITY.md` |
| 协作约定与授权记录 | `AGENTS.md` |
| 发布验收 | `docs/RELEASE-ACCEPTANCE.md`、`docs/submission-checklist.md` |
| 微信账号迁移 | `docs/wechat-account-migration-runbook.md` |
| 故事链路架构 | `docs/architecture/story-chain.md` |
| 网页桥接契约 | `docs/integrations/drinking-time-bridge-contract.md`、`chapter-package-contract.md`、`shiguang-story-authority-rollout.md` |
| 分享、音频、独立故事书上线记录 | `docs/story-sharing-rollout.md`、`audio-story-rollout.md`、`independent-story-books-rollout.md` |
| 最近的功能交接 | `docs/handoff/2026-11-13-mailbox-selected-handoff.md`、`2026-12-02-daily-question-quality.md` |
| UI 与品牌 | `docs/handoff/2026-08-28-mini-program-ui-redesign-handoff.md`、`docs/brand/`、`design-handoff/` |
| 产品叙事边界 | `docs/handoff/2026-08-28-personal-book-family-home-separation.md` |
| 参赛合规背景 | `HACKATHON_COMPLIANCE.md`（参赛提交以比赛截止时版本为准，与网页端的整合属于赛后） |

