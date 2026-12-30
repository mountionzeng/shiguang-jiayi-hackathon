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
