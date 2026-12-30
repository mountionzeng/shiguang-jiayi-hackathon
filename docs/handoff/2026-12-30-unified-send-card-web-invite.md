# 统一发送卡片：网页邀请链接与人物授权对接（A 端实现记录）

- 仓库：`A-mini`，分支 `feat/unified-send-card-1230`，基线 `c21bb5f`
- 依据：`../2026-12-30-agent-b-api-handoff.md`（B 端最新一轮提交 `e6f0d1de`）
- 本轮只改 A 端；未合并、未推送、未部署、未改正式环境配置。

## 一、本轮进度总览

| 编号 | 事项 | 状态 |
| --- | --- | --- |
| 19 | `createWebInvite` / `revokeWebInvite`：真实链接复制、二维码生成、撤销 | 完成 |
| 20 | 改权/缩权/降级/撤权全部带 `grantVersion`，版本持续递增 | 完成 |
| 21 | 同步失败状态与重试补偿（不静默忽略） | 完成 |
| 22 | 无独立章节故事的 `chapter-web-<40hex>` → `chapterId: 0` | 完成 |
| 23 | `review.timeline` 好友镜头改动展示 | 按 B 文档「本阶段维持暂缓」，不扩 `review` UI |
| 24 | 已有网页协作者直接进入人物管理 | 完成 |
| 25 | 仅授权指定成片不开放全部原始素材与时间线 | 完成 |
| 26 | 补齐 manifest 变量名、回归测试、主包体积实测、模拟器视觉验收 | 完成 |

## 二、模拟器实点发现并修掉的三处缺陷（本轮最重要的产出）

三处都是「单测全绿、真机点不出来」的问题：**没有一处能被原有测试发现**，
只有把页面真跑起来、真点按钮才暴露。三处都已补上能复现的回归测试
（逐条验证过：把修复撤掉，对应测试即失败）。

### 1. 私发档的网页链接永远签不出来（最严重）

`copyWebLink()` 原来把 `supportsPublicApproval !== true` 也当成拦阻条件：

```ts
if (this.data.track === 'public' || link.supportsPublicApproval !== true) { ...return; }
```

但 B 端对 `sendContext.actions.webInviteLink` **恒发 `supportsPublicApproval: false`**
（该字段的语义是「这条链接能不能承载公开发布的审批」，恒 false 是正常的）。
结果就是：私发档一点「生成网页邀请链接」就被拒，功能整体不可用。

- 修法：只拦公开档，私发档不看这个字段（`miniprogram/packages/story-sharing/pages/send/index.ts`）。
- 回归：`tests/story-sharing-pages.test.ts` →「a private web link is still issued when the server reports supportsPublicApproval false」。

### 2. `readSendContext` 把服务端回的 `ref` 丢了

`SendContext.ref` 声明了却从未赋值。而建链请求贴的是 `sendContext.ref`，不是本地 id——
本地网页作品 id 是 `story-websync-...`，服务端只认 `story-web-...`。字段被吃掉后，
界面只能提示「暂时拿不到这个故事在网页端的编号，请重新进入」，网页链接整条路走不通。

- 修法：按 B 文档的 `^story-[a-z0-9-]{1,100}$` 校验后带上 `value.ref`
  （`miniprogram/services/webShelf.ts`）；形状不对宁可不带，不把不该信的值透给界面。
- 回归：同文件 →「send context keeps the server-issued web ref instead of dropping it」。

### 3. 换新链接后「范围已改」提示没清掉

用户改了选择后旧链接被标 `webLinkStale` 是对的；但接着点「换一条新链接」，
新链接签的就是当前这次选择，提示却还留着——用户会以为手上这条仍是旧范围，
白撤一条好链接。

- 修法：建链成功时一并 `webLinkStale: false`。
- 回归：同文件 →「re-issuing a web link clears the stale-scope notice」。

## 三、电脑端实点验收（2026-12-30，微信开发者工具，iPhone 12/13 Pro）

- 数据：**全虚构**。从仓内夹具 `tests/fixtures` + `draftWithChapters` / `makeRevision`
  造一本「虚构样书·渡口」（3 章：2 正常章 + 1 平台发布草稿 `chapter-web-0`），
  本地 id 走 `story-websync-7-<32hex>`，网页 ref 为 `story-web-7-<32hex>`。
- `wx.cloud` 在本页内被换成假响应，**不触达真实云端与账号数据**；测完存储与
  `wx.cloud` 均已还原（`storage-backup.json` 里是测前原有的演示数据）。
- 脚本与证据：`/Users/yuandai/WorkBuddy/2026-12-30-13-03-12/evidence/`
  （`make-state.ts`、`drive.js`、`flow-results.json`、`step*.png`）。

**19 项检查全部通过**，关键几步：

1. 进入发送卡片，读出虚构书稿（3 章 / 108 字）。
2. 服务端核验为网页故事后才出现网页链接入口。
3. 发送上下文带出服务端 `ref: story-web-7-<32hex>`。
4. 点「生成网页邀请链接」→ 出链接 + 二维码，`webLinkReady: true`。
5. 建链请求明确传 `mode: "edit"` + `scopeKind: "chapters"`，只带章节号。
6. **整本书只按章节开放**：`chapterIds: [0, 11, 12]`，不传 `filmExportedAts`——
   刻意不用 `full`，避免网页侧连带开放全部原始素材与时间线。
7. 提示如实写明「开放整本书共创……不含原始素材与时间线」。
8. 二维码是真实 PNG 文件（117,379 字节）。
9. 链接已复制到剪贴板（与页面 URL 逐字相同）。
10. 公开档网页链接按钮**被禁用**。
11. 公开档即使硬点也被拒，并指引用小程序码（绝不退回无审批链接）。
12. 切回私发后链接仍在。
13. 改选择 → 旧链接标「范围已改」，撤销入口保留。
14. 换新链接 → 请求顺序 `createWebInvite → revokeWebInvite → createWebInvite`（先收旧的）。
15. 新链接按当前选择开放，`webLinkStale` 已清。
16. 点「撤销这条网页链接」→ 链接与二维码收起，提示「旧链接立即失效」。
17. 切到「分享展示图」档不再出现网页链接区块。

另外**卸载屏幕上的二维码用 jsQR 解码**，解得内容与页面展示的
`https://www.drinkingtime.top/collaborate/<uuid>/<64hex>` 完全一致——
证明码里装的确实是这条真链接，不是占位图。

## 四、静态验收

| 项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | **2361 通过，0 失败，0 跳过**（本轮新增 3 条） |
| `npm run test:regressions` | 670 通过，0 失败 |
| 主包体积（微信工具实测） | **1,895,699 字节**（上限 2,048 KB，占用约 90.4%） |
| 基线主包（同法实测） | 1,893,897 字节 |
| 主包净增 | **+1,802 字节**（分包承担主要增量） |
| `story-sharing` 分包 | 170,714 字节（基线 120,015，+50,699） |
| 主包 `<button>` 数 | **222 → 214，净减 8** |
| `book-people` 组件按钮 | 17，与基线持平（新行是 `<view>` 不是 `<button>`） |

主包增量的构成（逐文件）：`services/webShelf.ts` +6,695、`components/book-people/book-people.ts` +2,510、
`services/storySharing.ts` +2,269、`book-people.wxml` +970、`book-people.wxss` +107、
`app.json` +28、`performanceLog.ts` +18；`pages/book/*` 因入口收敛共 −3,093。

## 五、云函数配置清单

`deploy/wechat-cloud.manifest.json` **只补变量名称，不写任何值、不动正式环境**。

- `storyBooks` 新增登记：`CHAPTER_PACKAGE_ENABLED`、`STORY_INVITE_ENV_VERSION`、`STORY_ACCESS_CANARY_STRICT`
  （另有上一轮已加的 `STORY_WEB_PEOPLE_ENABLED`、`STORY_WEB_PEOPLE_SECRET`、`DRINKING_TIME_BRIDGE_BASE_URL`）。
- `drinkingTimeBridge` 新增登记：`WECHAT_MAILBOX_ENABLED`、`CHAPTER_PACKAGE_ENABLED`、`CHAPTER_DELIVERY_ENABLED`。
- 已反向核对：两个云函数代码里 `process.env.*` 读到的变量名，清单中**无一遗漏**。
- 清单里没有任何密钥值（`STORY_WEB_PEOPLE_SECRET` 等只登记名字）。

## 六、人物授权（20 / 21）与既有网页协作者（24）

- 改权/缩权/降级/撤权/退出协作全部经 `workspace` op 带 `grantVersion`；
  同一关系的版本号持续递增，失败重试沿用原版本号（`cloudfunctions/storyBooks/invitations.js`
  的 `WEB_SYNC_ATTEMPTS=3`）。
- 失败码分别处理，**不静默忽略**：`collaboration_busy` → 等一会儿沿用原版本重试；
  `stale_grant_version` → 先读服务端当前版本再抬到其上重试；
  `grant_version_conflict` → 不重试（两边对「同一版本该是什么」理解不同，硬重试只会互相覆盖）。
  最终失败会写进 `invite.webSync`，由人物列表透出 `synced` / `failed` + 原因。
- `demoted_to_reader` 走 `revokeCollaboration`（只传新范围会被判 `read_only_grant` 拒绝）。
- 既有网页协作者：后端返回只读的 `webCollaborators`（不含 `peerSubject`/`threadId`/`handoffId`，
  不发 `invitationId`），主包人物组件渲染成不可点的 `<view>` 行，并说明范围与是否含原始素材。
  一次 `inspectCollaboration` 读取同时服务于匹配与展示（有专门测试钉住「只读一次」）。

## 七、待 B 确认 / 需要 B 改的接口问题

1. **`supportsPublicApproval` 的语义要在文档里写死。** 它恒为 `false`，容易被误读成
   「这条链接不可用」（本轮就踩了这个坑）。建议文档明确一句：该字段只用于判公开档，
   与私发档能否签发无关。
2. **`sendContext` 的 `ref` 是必填还是可选？** 现在它只在成功回执里出现，客户端建链强依赖它。
   若某些 `sourceKind` 下可能不带 `ref`，请说明客户端应如何降级（目前是隐藏网页链接入口）。
3. **`createWebInvite` 的 `requestId` 幂等语义**：同号换范围会被判冲突。A 端现在的做法是
   「版本号 + 范围一起进哈希」，范围一变就是新号。若 B 端希望更强的幂等保证，
   请确认这个约定是否与 `storeHandoff` 的 `requestHash` 判据完全一致。
4. **`revokeWebInvite` 的返回体**：现在只回 `{status, id}`。若想区分「本来就不存在」与
   「撤销成功」，建议补一个字段，客户端现在只能一律当成功。
5. `review.timeline` 本轮按 B 文档维持暂缓，A 端未扩 `review` UI；
   A 端 `mailbox.js` 对 `review` 的判据只校验 `chapters`，`timeline` 字段原样透传不拦，
   后续要展示时不会因为校验被卡住。若下一轮要上，请同步给出 `timeline.mine/friend/removed`
   的字段级契约（目前只在 `storyMailboxCollaborationReview.ts` 里看到形状）。

## 八、本接口问题的定位方式（便于复现）

三处缺陷都不是靠读代码看出来的，是靠「真跑 + 真点」暴露的。复现路径：
装上假云端 → 进发送卡片 → 点「生成网页邀请链接」。
第 1 处表现为按钮点了没反应（提示要小程序码）；第 2 处表现为提示「拿不到网页端编号」；
第 3 处表现为换了范围后提示不消失。三处修复后，同一脚本 19 项全过。

---

## 九、本轮继续完成（用户反馈「本轮还不能收口」后的九点）

### 9.1 逐项落地

| 用户要求 | 落地 |
| --- | --- |
| 视频与文章共用右上角发送（含普通成片、书架直接打开的视频） | `book.wxml` 删掉旧「转发给微信好友 / 准备转发视频」两个按钮；`book.ts` 删 `prepareFilmForward` 与 `onShareAppMessage` 的 `filmShare` 分支；主导航栏条件从 `!panel && !bookFilmOpen` 改为 `!panel`，发送按钮条件含 `bookFilmOpen || draft`；`mailboxBookMode` 导航栏补一个「发送」。三者都走同一个 `openSendCard()` 路由到分包发送页 |
| 统一发送页支持视频 | `send/index.ts` 从固定 `chapters` 扩到四种 `scopeKind`：`full`（仅显式 `chooseFull`）、`chapters`、`films`、`chapters_and_films`；整本书只代表全部文章章节，不默认 `full`、不带成片、不开放原始素材。成片与章节合进同一份勾选列表，来源都认服务端给的 key |
| 人物管理真正互通 | 新增 `cloudfunctions/storyBooks/webCollaborator.js` + `peopleCollaboration.js` 的关系通道：身份可靠（`peerSubject` 为可信派生的 `shiguang:<64hex>` 且非待登录）才给稳定 `relationId`（由 `storyId + peerSubject` 哈希，不含身份原文），可按小程序文字已有的详情面板查看更新、缩小范围、撤权；身份不可靠保持只读行并写出原因。**不按姓名猜账号**：服务端每次按 `relationId` 反查当前网页名单，同名不同 subject 各走各的关系 |
| 好友视频修改对照 `review.timeline` | 桥接 `mailbox.js` 允许并校验 `review.timeline`（`mine`/`friend` 逐镜事实 + `removed`）；`workspace` 页 `timelineLines()` 翻成「删掉/新增/缩短/加长/移动/调整第 N 镜」短句，沿用文字回信同一块展开区，无新增按钮 |
| 修正过期授权重试 | `invitations.js` 的 `staleDecision()`：不再读网页版本号 +1 重发旧请求，先确认本地 `story_grants`/`story_invitations` 的最新有效授权、邀请状态、范围、版本与网页 `grantState`，再决定 `abort`/`done`/`retry`；新增乱序授权、缩权、撤权、重试回归 |
| 模拟器与真实服务契约差异 | 上一轮 `[0,11,12]` 在 B 端非法；本轮造两本独立虚构书分别验 `chapterIds:[0]` 与 `[11,12]`（含成片组合），本地与桥接都拒绝混传，并直接读 B-web `wechatPeopleCollaboration.ts` 断言真实规则 |
| 主包瘦身至净减少 | 把只被分包用到的代码搬进分包：`webShelf.ts` 的 sendContext/createWebInvite 段 → `story-sharing/services/sendContext.ts`；`storyAudioPlayer`/`voiceRecorder`/`voiceConsent` → `audio/services/`；`storyShareCard` → `story-sharing/services/`。主包源码与编译后体积双双净减 |
| 围绕「一个故事、一套人物、一套发送、文章和视频两种版本」验收 | 见 9.2，不只用测试结果收口 |
| 提交本地分支，保留工作树，不合并/推送/部署 | 见 9.4 |

### 9.2 验收结果

| 项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | **2394 通过，0 失败，0 跳过** |
| `npm run test:regressions` | **670 通过，0 失败** |
| 模拟器实点（发送页两种真实形态） | `evidence/drive-final.js` **18 项全 PASS**：`draft` 形态建链 `chapters/[0]`；`chapters` 形态建链 `chapters/[11,12]`、组合授权 `chapters_and_films` 两列非空、换链接先撤后签、公开档禁用、已有 `full` 权限可见但不默认开放 |
| 模拟器实跑（人物页 + 好友镜头回信） | `evidence/drive-pages.js` **10 项全 PASS**：只读行点不开、可管理行点开读网页最新状态、缩权带原版本、撤权带同一关系键、`review.timeline` 翻成四句人话 |
| 主包体积（微信工具 CLI preview 实测） | **1,890,794 字节**；基线同法 1,893,897 字节 → **净减 3,103 字节**（上轮为 +1,802）。`story-sharing` 分包 181,873 字节承接主要增量 |
| 主包源码字节和 | 3,187,190（基线 3,189,240）→ 净减 2,050 字节 |
| 主包 `<button>` | 333（基线 341）→ **净减 8** |
| 视觉 | 截图：`final-draft-link-ready.png`、`final-chapters-combined.png`、`final-people-list.png`、`final-people-detail.png`、`final-review-timeline.png` |

电脑端已验：以上全部。仍需真机：真机 8 项门禁、真实 AI 与真实云端写入、正式云部署——本轮未做，也不以内部体验冒充上线通过。

### 9.3 需 B 确认 / 可能要 B 改的接口问题（统一整理）

1. **`inspectCollaboration` 整书列表的身份稳定性**：待登录协作者登录后 `peerSubject` 是否保持不变？A 侧 `relationId` 由 `storyId + peerSubject` 哈希，若登录前后 subject 变化，小程序里这条关系的句柄会换，需要 B 明确。
2. **`syncCollaboration` 的 `invitationId` 语义**：A 侧对网页侧已有的协作者（本地无邀请记录）传的是从可信 subject 派生的稳定关系键，B 端目前不校验它对应 A 侧 `story_invitations`；但 `needsScopeUpdate` 会先不带 `invitationId` 撤掉该 peer 的全部单人协作再重建 handoff，`peopleInvitationId` 会被改写。请确认网页端后续若按原 `invitationId` 撤权不会因此失配，以及这条路径下 `grantVersion` 水位与 `grantFingerprint` 的收敛符合预期。
3. **`revokeCollaboration` 的 `invitationId` 可选**：A 侧靠传同一个关系键做精准撤权（不误伤共用二维码的其他协作者）。若 B 端后续把它改成必填或改判据，请同步告知。
4. **整书 `inspectCollaboration` 的 `grantVersion`/`grantState`**：已核对 B 端 `wechatPeopleCollaboration.ts` 在整书与单人两种模式都会条件透出（591/637/663 行），A 侧 `webCollaboratorView()` 依赖它做意图校验；若某些 `state` 下不透出，A 侧会按 0 处理并可能拒绝改权，请确认覆盖全部状态。
5. 上一轮 7 节里的 5 条仍有效，其中第 5 条（`review.timeline` 字段级契约）本轮已按 `storyMailboxCollaborationReview.ts` 的实际形状落地，可视为已闭环；`supportsPublicApproval` 语义、`sendContext.ref` 必填性、`requestId` 幂等判据、`revokeWebInvite` 返回体仍待 B 答复。

### 9.4 交付状态

- 分支 `feat/unified-send-card-1230`，基线仍为 `c21bb5f`；本轮提交后保留工作树。
- 未合并、未推送、未部署；云函数配置清单 `deploy/wechat-cloud.manifest.json` 本轮**未改动**（无新增环境变量名，无密钥值）。
- B-web 只读核对，未修改；未重新创建 worktree。
- 模拟器验收产物在 `/Users/yuandai/WorkBuddy/2026-12-30-13-03-12/evidence/`，虚构数据用后已还原存储与假云端。
