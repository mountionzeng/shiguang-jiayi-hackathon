# 统一发送卡片：网页邀请链接与人物授权对接（A 端实现记录）

- 仓库：`A-mini`，分支 `feat/unified-send-card-1230`，基线 `c21bb5f`
- 依据：`../2026-12-30-agent-b-api-handoff.md`（B 端最新一轮提交 `e6f0d1de`）
- 本轮只改 A 端；未合并、未推送、未部署、未改正式环境配置。

## 最新：第 5.3 节收尾与最终本地验收（2026-12-30）

- **验收快照**：A `feat/unified-send-card-1230`，基线 `c4ccc03d62433db4a54f3087b4dac84a499063b4`，验收结果针对包含本节的提交；B `feat/wechat-collab-1230`，`68451dee544f48523c76969e5bf2c31e251d53ed`，只读、无工作树改动。按 B 最新交接第 5.3 节核对。
- **故事与章节**：发送页保留本地 `snapshot.storyId` 用于书稿和版本。网页来源先查 `sendContext`，确认关联、网页 `ref` 和可邀请后，才用该 `ref` 建微信邀请；原生故事维持原有授权对象，收到的副本不借此扩权。平台发布稿 `chapterId: 0` 经桥接原样放行，邀请范围使用网页回执中的草稿键。正文邀请核验许可范围，不再要求故事必须有可播放成片。
- **直接接受 / 审批 / 撤权**：`inviteAccept` 和 `inviteDecide` 同步同次本地写入的 `grantVersion`。两条路径均实测首邀为 `1`；公开接收页复用原按钮提交申请，未经批准不能拿到作者权限。降级先送 `2`、被网页已有水位 `7` 拒绝后按 `7` 重试成功，本地继续能读但不能复制/共创；彻底撤权到 `8` 后无法再读。网页撤销水位升到 `12` 后，显式公开重邀从 `9` 冲突后对齐到 `13`，恢复指定章节作者权限。旧同步不能借版本冲突恢复已取消的权限。
- **网页链接**：建链和撤链走普通桥接，实际 HTTP 均为 `200`；同一操作改走人物签名为 `401 invalid_signature`。A 回执允许范围列表为 `null` 或省略，非空列表仍校验。公开审批不降级为持链接即可加入。
- **验证结果**：A `npm run check` 含类型检查，**2397/2397**；B 既有跨仓契约 **3/3**、原生路由 **17/17**；新增真实发送页和接收页处理器到 B 本地 HTTP 路由契约 **1/1**（`tests/helpers/send-page-cross-repo.spec.mts`）。新增契约让实际页面生成建链、撤链、私发和公开邀请的参数；另测已绑定收件人的直接接受分支。测试使用隔离存储和夹具身份，微信宿主、二维码产出和审核为测试替身，不是模拟器实点、真实微信双账号、测试云、MySQL 或真机证据。
- **按钮与包体积**：按 `app.json` 实际分包根排除分包，主包 WXML `<button>` 从 `c4ccc03` 的 **214** 到本轮 **214**。若仅排除 `packages/` 则前后均 **333**，该历史口径包含若干 `pages/` 下的分包。全小程序模板 **440 → 442**，变化只在统一发送分包：成片模式及「准备／发送」两个互斥状态，替换旧「打开成片」，没有另开视频页。微信开发者工具本地整包构建返回 `Cannot GET /engine/build`，无本轮编译字节数；历史 **1,890,794 B** 仅供对照，不是本轮结果。未走会生成预览码的流程。
- **改动与未做事项**：前端为统一发送、书页原入口、成片播放卡及现有邀请接收页；后端为邀请授权、人物撤权、网页书稿范围读取及桥接；另含对应测试与本交接。未改资源、依赖、打包配置、部署清单或环境开关。未核验实时云端；未合并、未推送、未部署、未上传、未出码。

## 上轮：三个交付缺口的联合验收补记（历史记录）

**三个交付缺口已修复，本地接口验证通过；微信跨账号实点、测试云与真机仍未验。** 下方各节保留旧轮记录，其中第 9 节的「撤权带同一关系键」不再是当前契约，旧轮模拟器结果和包体积也不代表本次快照。

| 要验的动作 | 最终快照的结果与证据 |
| --- | --- |
| 从同一个发送页选「邀请一起创作」→ 私发或公开 → 收件人接受 | A 页面回归验证两条路都请求作者授权：允许阅读并在授权范围内共创，不给直接改原稿或再转授权的权利。来源没有共创权时不出只读替代卡；公开走小程序码，回执必须确认保留作者审批。A 服务测试核对申请前后权限，双仓契约验证作者邀请及待登录流程。 |
| 打开某版成片 → 右上角「发送」→「仅观看成片」→ 收件人点开 | A 页面回归验证按正在观看的版本发播放卡，收件箱来源沿用原播放凭据；接收过的成片不切进共创。B 的播放路由用真实测试 MP4 验证回传 `206` 和视频字节。没有用展示图替代视频；还没在手机上用另一微信账号点开验证。 |
| 从小程序人物详情撤掉网页上的已有协作者 | 双仓验证：即使旧邀请单号与 A 的人物关系键不同，直接撤权也会移除目标的活跃协作及单人授权。 |
| 同码两人：先把一人从整书缩到指定章节，再撤掉该人 | 双仓验证：缩权后不保留旧的整书权限，撤掉后该人不再有活跃协作或单人授权；另一人仍保留完整权限，不撤共享二维码。 |

**现在怎么匹配人：** A 的 `relationId` 是由故事与可信人物标识得出的定位键，不是邀请单号。A 先从服务端整书名单反查该人、核对 `expectedVersion`，再按故事和人员发送带递增 `grantVersion` 的撤权请求，不把 `relationId` 塞进 `invitationId`。B 按故事和目标人员撤权，并检查其权限是否有残留。缩权接口仍要求 `invitationId` 字段，该路径沿用稳定关系键，不等于撤权也按邀请单号过滤。

**快照与结果：** A 为 `feat/unified-send-card-1230`，上次交付提交 `c4ccc03d62433db4a54f3087b4dac84a499063b4`；本轮验的是其上的 9 个未提交代码与测试文件，文档更新不计在内。B 为 `feat/wechat-collab-1230` 的 `68451dee544f48523c76969e5bf2c31e251d53ed`，A 侧未改 B 的代码。最终 A 类型检查与全量 **2397/2397**；用 A 真实模块经本地 HTTP 调用 B 真实业务路由的契约 **3/3**，B 原生路由 **17/17**，合计 **20/20**。用的是隔离存储和测试身份，不是线上账号或 MySQL。

**本轮改动范围：** A 的 `send/index.ts` 与 `send/index.wxml`、`pages/book/book.ts` 与 `book.wxml`、`services/bookFilm.ts` 承接共创与观看；`cloudfunctions/storyBooks/peopleCollaboration.js` 对齐撤权；`tests/send-scope.test.ts`、`tests/story-invite-qrcode.test.js`、`tests/web-collaborator.test.js` 覆盖回归。没改资源、依赖、打包配置和部署清单，没另开视频发送页或人物管理入口。没有新发版号、没有最终主包重测、没有上传或出码；未合并、未推送、未部署，未更改正式权限或环境开关。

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
