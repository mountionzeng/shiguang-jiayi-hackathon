# 拾光家忆 ↔ Drinking Time 桥接口约定

| 项 | 值 |
|---|---|
| 约定版本 | **1.8.0** |
| 状态 | 1.8 邮箱增量本地实现、默认关闭、待双端真实验收；既有协议部署记录保持 |
| 日期 | 2026-11-13 |
| 权威版本 | Drinking Time 仓库 `docs/integrations/shiguang-bridge-contract.md` |
| 副本 | 拾光家忆仓库 `docs/integrations/drinking-time-bridge-contract.md`（必须与权威版本同版本号） |
| 实现基线 | Drinking Time `9f7f9f4`（桥接口），拾光家忆 `d83f1ed`（云函数 `drinkingTimeBridge`） |

电脑端权威故事的启用、数据库验证与回滚顺序见 [shiguang-story-authority-rollout.md](./shiguang-story-authority-rollout.md)。必须先完成该清单，不能仅凭前端可见或云函数已部署开启生产者。

本约定只描述两端之间**传输的数据和可观察的行为**，不包含 Drinking Time 内部的表结构、故事内容结构、提示词或素材，可以原样放进拾光家忆仓库作为副本。

标注说明：

- 没有标注的条款 = **当前实现的真实行为**，契约测试以此为准。
- 【缺口】= 当前行为已知有问题，但还没修，对端不得依赖它会一直如此。
- 【提案 Pn】= 尚未生效的变更，见第 10 节，需要用户批准后才会升版本并实现。

---

## 0. 版本与变更流程

- 版本号采用 `主版本.次版本.修订号`：
  - **主版本**：线上格式不兼容（签名串、必填字段、字段含义变化）。
  - **次版本**：向后兼容的新增（新的可选字段、新的错误代码）。
  - **修订号**：只改文字说明，或服务端内部修复但线上行为不变。
- 变更顺序：先改权威版本并升版本号 → 通知对端会话 → 用户确认 → 两端各自改实现和契约测试 → 副本同步到同一版本号。
- 当前线上请求**不携带**版本号，服务端也不检查。版本字段的位置见【提案 P5】。

## 1. 参与方与信任边界

```
拾光家忆小程序页面 ──wx.cloud.callFunction──▶ 云函数 drinkingTimeBridge
                                               │  HTTPS + HMAC
                                               ▼
                                   Drinking Time 服务端 /api/shiguang
                                               │  签发一次性登录码
                                               ▼
电脑浏览器 ──POST /api/auth/pair/redeem──▶ Drinking Time 服务端 → 进入同一账号
```

- 共享密钥只存在于**云函数环境变量**和**服务端环境变量**两处，小程序页面、仓库、日志和聊天里都不得出现。
- 服务端无法验证主体（subject）是怎么算出来的，只能验证请求是否由持有密钥的一方签名。**密钥就是全部信任基础**，泄露密钥等于任何人都能为任意主体换取登录码。
- 小程序页面不直接访问 Drinking Time 服务端。

## 2. 环境与地址

| 项 | 测试站 | 正式站 |
|---|---|---|
| 云函数 `DRINKING_TIME_BRIDGE_BASE_URL` | `https://test.drinkingtime.top/api/shiguang` | `https://www.drinkingtime.top/api/shiguang` |
| 电脑登录页 | `https://test.drinkingtime.top/login` | `https://www.drinkingtime.top/login` |
| 桥接口部署状态 | 尚未部署 | 尚未部署 |

- 基础地址**必须带 `/api/shiguang` 前缀，末尾不带 `/`**；签名用的路径**不带**这个前缀（见 3.3）。云函数会去掉多余的末尾斜杠，但配置时不要依赖这一点。
- 【缺口】云函数只检查地址是否以 `https://` 开头，不检查有没有挂载点。**漏了 `/api/shiguang` 时，服务端不会返回 404**，而是按网页路由返回 `200` 和网站首页 HTML（2026-09-15 按正式环境的静态兜底逻辑复现）。云函数目前会把它当成功并返回空对象；小程序的 `transferResult` 逐项校验后拒绝，用户看到「电脑登录码返回异常」（小程序端 2026-09-15 实测）。所以现状是**提示不准确，不是假成功**。约定要求云函数和小程序都按 3.5 校验成功响应的形状。
- 只允许 HTTPS。云函数拒绝非 `https://` 的基础地址；正式环境服务端会把 HTTP 请求 308 跳转。
- 电脑登录页默认停在「邮箱登录」页签，用户需要点「微信登录」才能看到登录码输入框。直达链接见【提案 P6】。

环境变量（只写名称，值不得写进任何文件或聊天）：

| 所在位置 | 变量 | 要求 |
|---|---|---|
| 服务端 | `SHIGUANG_BRIDGE_ENABLED` | 必须等于字符串 `true` 才开启 |
| 服务端 | `SHIGUANG_BRIDGE_SECRET` | 至少 32 个字符，与云函数一致 |
| 服务端 | `OTP_DIGEST_SECRET`（可选 `OTP_DIGEST_SECRET_VERSION`） | 登录码摘要密钥；没配置时桥接口会返回 `not_configured` |
| 云函数 | `DRINKING_TIME_BRIDGE_BASE_URL` | 见上表 |
| 云函数 | `DRINKING_TIME_BRIDGE_SECRET` | 与 `SHIGUANG_BRIDGE_SECRET` 相同 |
| 云函数 | `STORY_DESKTOP_AUTHORITY_ENABLED` | 仅等于 `true` 时使用 1.1 权威故事绑定；默认关闭继续使用 1.0 快照 |

线上服务端由 PM2 托管，改 `.env` 后必须带上环境变量重新加载才会生效。

---

## 3. 接口：签发电脑登录码

### 3.1 请求行

```
POST {DRINKING_TIME_BRIDGE_BASE_URL}/desktop/pair/issue
```

`/api/shiguang` 下的桥接口为本节的 `/desktop/pair/issue`，以及 1.6.0 起的 `/web-login/confirm`（见 1.6 节）。其他路径和方法不属于本约定，行为未定义，不得依赖。

### 3.2 请求头

| 头 | 格式 | 说明 |
|---|---|---|
| `Content-Type` | `application/json` | 必须。缺少时服务端读不到正文，结果是 `invalid_bridge_signature` |
| `x-shiguang-timestamp` | `^\d{13}$` | 发送时刻的 Unix 毫秒数，十进制字符串 |
| `x-shiguang-nonce` | `^[0-9A-Za-z_-]{16,64}$` | 每次请求都必须新生成。云函数目前用 18 个随机字节做 base64url 编码，得到 24 个字符 |
| `x-shiguang-signature` | `^[0-9a-f]{64}$` | HMAC-SHA256，小写十六进制 |

请求头名称不区分大小写。

### 3.3 签名

```
signature = lowercase_hex( HMAC_SHA256( key = 共享密钥(UTF-8),
                                         message = 签名串(UTF-8) ) )

签名串 = "POST" + "\n"
       + "/desktop/pair/issue" + "\n"      ← 相对路径，不带 /api/shiguang
       + timestamp + "\n"
       + nonce + "\n"
       + canonicalJson(正文)                ← 末尾没有换行
```

`\n` 是单个 LF 字节（0x0A）。

**canonicalJson 规则**（两端实现必须逐字节一致）：

1. `null`、字符串、数字、布尔值：直接用 `JSON.stringify` 的结果。
2. 数组：`[` + 各元素 canonicalJson 用 `,` 连接 + `]`，保持原顺序。**数组元素不得为 `undefined`**：当前两端实现会把 `[undefined]` 输出为 `[]`，而 JSON 传输后服务端得到的是 `[null]`，验签必然失败。发送端的规范化见【提案 P10】。
3. 对象：去掉值为 `undefined` 的键，其余键按 JavaScript 字符串比较（UTF-16 码元序）升序排列，输出 `{` + `JSON.stringify(键):canonicalJson(值)` 用 `,` 连接 + `}`。
4. 任何位置都不留空白。

**传输与验签**：实际发出的正文是普通的 `JSON.stringify(正文)`，键顺序不限。服务端**先把正文解析成对象，再对解析结果做 canonicalJson 后验签**（已核实，两个桥现共用 `server/_core/shiguangBridgeSignature.ts` 的 `hasValidBridgeSignature`，线上协议不变）。因此发送方不要在正文里放 JSON 往返后会变样的值，例如 `undefined`、`NaN`、超过 2^53 的数字；本约定的字段全是字符串和数组，没有这个问题。

签名比较使用恒定时间比较。

### 3.4 请求正文

```jsonc
{
  "subject": "shiguang:<64 位小写十六进制>",
  "story": { /* 故事快照，见第 5 节 */ }
}
```

1.1 也允许以下正文；`story` 与 `storyAccess` 必须且只能出现一个：

```jsonc
{
  "subject": "shiguang:<64 位小写十六进制>",
  "storyAccess": {
    "grantId": "desktop-grant-<64 位小写十六进制>",
    "familyId": "family_<稳定空间编号>",
    "storyId": "story-<稳定故事编号>",
    "revisionId": "revision-<当前修订编号>",
    "version": 7,
    "title": "那年的夏天"
  }
}
```

- `storyAccess` 由拾光服务端从微信上下文、稳定主体和当前故事读取后签发；小程序不能提交 userId、正文或自报来源。
- `grantId` 只是受信服务调用中的授权编号，不是浏览器令牌；浏览器不可读取。电脑端后续访问还必须使用服务端 HMAC 回到拾光权威库逐请求鉴权。
- 电脑端按 `userId + familyId + storyId` 更新同一绑定，不创建电脑 Story，也不把题名或修订当作所有权证据。`grantId` 全局只能绑定一次，不能换账号或换故事。

- `subject` 必须匹配 `^shiguang:[0-9a-f]{64}$`，推导方式见第 6 节。
- 顶层其他字段目前被服务端忽略，但会参与签名。
- **请求体上限：524,288 字节**（按原始正文的 UTF-8 字节数，即 512KB）。建议在**云函数**里检查，因为它手里有含 `subject` 的完整正文：`JSON.stringify({subject, story})` 的 UTF-8 字节数**超过 512,000 就不发送**，本地报 `payload_too_large`，小程序给用户看得懂的提示（【提案 P3】）。
- 【缺口】第 5 节的逐字段上限允许的快照体积远大于 512KB（例如 120 段、每段 2,000 个汉字的记忆约 728KB）。超限时服务端返回的是 HTML 而不是 JSON，见第 4 节。小程序端的实际上限见 5.4，真正起限制作用的是请求体上限。

### 3.5 成功响应

`200`，`Content-Type: application/json`，`Cache-Control: no-store`：

```json
{
  "code": "ABC234",
  "expiresAt": "2026-09-14T10:05:00.000Z",
  "storyId": 31,
  "imported": true
}
```

1.1 权威绑定成功响应改为以下互斥形状，登录码语义不变：

```json
{
  "code": "ABC234",
  "expiresAt": "2026-09-14T10:05:00.000Z",
  "storyAccessId": 42,
  "bound": true
}
```

接收方必须只接受一种成功形状；同时出现快照字段与权威绑定字段时按 `bridge_unavailable` 拒绝。

| 字段 | 类型 | 含义 |
|---|---|---|
| `code` | 字符串 | 6 位一次性电脑登录码，字母表 `23456789ABCDEFGHJKMNPQRSTUVWXYZ`，见第 7 节 |
| `expiresAt` | ISO 8601 UTC 字符串 | 登录码到期时刻，由服务端时钟决定。小程序应据此显示剩余时间，不要写死「五分钟」 |
| `storyId` | 正的安全整数 | 电脑端故事编号，只用于展示或排查，不要当作身份凭据 |
| `imported` | 布尔值 | `true`：这次请求新建了电脑端故事；`false`：同一账号已经导入过同一 `sourceKey` + `sourceRevision`，返回的是之前那份，见 5.3 |

- 接收方必须**忽略不认识的字段**，为以后新增字段留余地。
- 接收方（云函数和小程序）必须**校验成功响应的形状**：`Content-Type` 是 JSON；`code` 匹配 `^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$`；`expiresAt` 能被解析；`storyId` 是正整数；`imported` 是布尔值。任一不满足都按 `bridge_unavailable` 处理，不得显示为成功（原因见第 2 节地址缺口）。
- 响应小于 1KB，远低于云函数 64KB 的读取上限。
- 超时：云函数代码里的 12 秒是 HTTPS 请求的**空闲**超时，不是总时长。真正的上限是微信云函数自己的**执行超时**（在云开发控制台或函数的 `config.json` 里设置），**必须 ≥ 15 秒**。【缺口】拾光家忆仓库里的 `drinkingTimeBridge` 目前没有 `config.json`，线上设置待用户在控制台核对。如果云函数先被平台终止，小程序看到的是笼统失败，而不是 `bridge_timeout`。
- 无论哪种超时，服务端都可能其实已经处理成功：故事已导入、登录码已签发，只是用户没看到。**重试是安全的**：得到 `imported: false` 和一个新登录码；签发新码的同时，之前那个没看到的码立即作废（见 7.1）。

### 3.6 权威故事只读接口（1.2）

电脑端登录后只能由 Drinking Time 服务端请求拾光权威库；浏览器、小程序页面都不能取得共享密钥或 `grantId`。接口为 `POST /v1/story/read`，仅接受 HTTPS，签名串和 3.2 节完全相同，只把路径换为 `/v1/story/read`：

```json
{ "grantId": "desktop-grant-<64 位小写十六进制>" }
```

拾光端在每次读取时重新检查授权未过期、稳定主体有效、主体仍拥有该家庭空间、故事未删除，并读取故事的**当前修订**。扫码时的 `revisionId/version` 只是绑定记录，不会把电脑端固定在旧版本。成功返回：

```jsonc
{
  "story": {
    "familyId": "family_owner",
    "storyId": "story-summer",
    "revisionId": "revision-current",
    "version": 8,
    "title": "那年的夏天",
    "updatedAt": "2026-09-18T06:00:00.000Z",
    "provenanceVersion": 1,
    "chapters": [{
      "id": "chapter-one",
      "title": "第一章",
      "content": [{
        "text": "正文",
        "blockId": "block-<64 位小写十六进制>",
        "sourceIds": []
      }]
    }]
  }
}
```

- 每个内容块必须且只能有 `text` 或不透明的 `photoId`；不得返回永久照片 URL、OpenID、云存储凭据或服务密钥。
- 来源稿必须原样保留 `blockId`、`sourceIds` 和 `provenanceVersion`。旧的自有稿可在响应中确定性补齐空来源字段，但读取本身不得写回书稿。
- 未知来源协议、来源查看权撤销、账号/空间/授权撤销或故事删除都立即失败；电脑端不得回退到旧导入快照。
- 时间戳仍允许前后 300 秒。拾光端用 12 个循环分钟槽持久记录 nonce 摘要，每槽最多 500 个，因此跨实例防重放且记录总量有固定上限；相同签名请求只能使用一次。
- `STORY_DESKTOP_ACCESS_ENABLED` 与 `SHIGUANG_STORY_AUTHORITY_ENABLED` 默认关闭。双端地址、同一共享密钥、数据库集合和真实 HTTPS 路由配置完成前不得开启。
- 响应正文上限 600,000 字节；当前故事文档自身上限 512,000 字节。非 JSON、越界字段、额外字段、来源协议不匹配或 family/story 与绑定不一致都按无效响应关闭处理。

只读接口错误为 JSON：验签或重放返回 `401`，分钟槽超限返回 `429`，授权/主体/故事失效返回 `404`，文档协议错误返回 `422`。电脑路由对登录用户只暴露“故事不可用”或“暂时无法读取”，不泄露其他账号的题名、内部授权编号或具体撤销原因。

### 3.7 权威故事区块写入接口（1.3）

电脑服务使用同一服务凭据调用 `POST /v1/story/write`。浏览器只提交电脑端内部 `accessId`、当前读取到的 `revisionId/version`、稳定请求号及受限区块操作；电脑服务按当前登录 `userId + accessId` 取出隐藏的 `grantId` 后签名。请求正文：

```jsonc
{
  "grantId": "desktop-grant-<64 位小写十六进制>",
  "revisionId": "revision-current",
  "expectedVersion": 8,
  "requestId": "desktop-request-1",
  "edits": [
    { "action": "edit", "blockId": "block-<64 位小写十六进制>", "text": "修改后的正文" },
    { "action": "merge", "blockIds": ["block-...", "block-..."], "text": "合并后的正文" },
    { "action": "appendOwn", "chapterId": "chapter-one", "text": "我自己的补充" }
  ]
}
```

- 客户端不能提交 `userId`、family/story、`sourceIds`、`provenanceVersion`、照片地址或整本替换稿。`edit` 保留目标来源；`merge` 取所有目标来源并集；`appendOwn` 创建空来源的本人新增块。照片、章节顺序和未涉及区块保持不变。
- `revisionId + expectedVersion` 必须同时等于权威库当前值。提交前在同一事务内再次检查授权、主体、家庭、故事、当前修订和来源查看权；冲突返回 `409 version_conflict`，不创建修订或回执。
- 成功生成新的不可变 `revision-desktop-*` 修订，故事版本加一并进入来源协议保护。旧修订不修改，旧有损写入口不能去掉新修订的来源字段。
- `requestId` 为 8–100 位字母、数字或连字符。同一授权与请求号保存持久操作回执：完全相同的重试返回原结果和 `replayed: true`；同号不同正文返回冲突。签名请求本身每次重试仍须使用新的时间戳和 nonce。
- 一次最多 128 个操作，修改文字总量最多 20,000 个 UTF-16 码元，请求正文最多 600,000 字节。空操作、无实际变化、未知区块、跨章合并、伪造来源或未知来源协议均拒绝。

成功响应严格为：

```json
{
  "result": {
    "ok": true,
    "storyId": "story-summer",
    "revisionId": "revision-desktop-0123456789abcdef0123456789abcdef",
    "version": 9,
    "replayed": false
  }
}
```

电脑端必须核对回执 `storyId` 与绑定一致。授权失效返回 `404`，版本/请求号冲突返回 `409`，验签/重放返回 `401`，其他协议错误返回 `422`；任何失败都不得回退到电脑快照写入或显示为保存成功。

### 3.8 权威故事照片短期读取接口（1.4）

电脑服务使用同一服务凭据调用 `POST /v1/story/media`。浏览器只提交电脑端内部 `accessId` 与当前已读取文档里的修订、章节和不透明照片编号；电脑服务按当前登录 `userId + accessId` 取隐藏 `grantId` 后签名：

```json
{
  "grantId": "desktop-grant-<64 位小写十六进制>",
  "revisionId": "revision-current",
  "chapterId": "chapter-one",
  "photoId": "photo-kept"
}
```

- 拾光端先声明并持久消费 nonce，再重新检查授权、主体、家庭空间、故事当前修订和来源查看权。`revisionId` 必须仍是当前修订，照片必须仍存在于指定章节；不能用旧页面坐标读取新版本、其他章节或同家庭其他照片。
- 只允许审核通过且属于原上传者的原照片，或具有独立 active 绑定及可查看来源许可的已复制照片。AI 图、底图、删除/审核失败/来源异常素材和客户端伪造文件路径全部拒绝。
- 云存储签发发生在事务外，因此释放地址前必须再次执行同一描述检查；签发期间授权、修订、照片或来源变化时丢弃地址并失败关闭。
- 成功只返回照片编号、HTTPS 临时地址和固定 `expiresInSeconds: 300`，不返回 `fileID`、永久地址、OpenID、来源凭据或共享密钥。电脑端严格校验 HTTPS、无用户名密码、照片编号一致及 300 秒时效。
- 网页图片使用 `referrerPolicy=no-referrer`。生产环境还需把真实腾讯云临时地址的**精确 HTTPS origin** 加入现有 `CSP_MEDIA_ORIGINS`；禁止使用通配符。未完成真实域名、TTL 和过期后不可读验证前不得开启灰度。
- 授权/照片/版本失效返回 `404` 或 `409`，验签/重放返回 `401`，分钟槽超限返回 `429`，其他协议错误返回 `422`。失败不返回旧快照图片或本地缓存地址，文字编辑可继续但照片显示明确占位。

## 4. 错误

失败时返回非 2xx 状态码，正文为 `{"error": "<错误代码>"}`（例外见表中【缺口】行）。服务端按下表**从上到下**依次检查，命中第一条就返回：

| 序 | 条件 | HTTP | `error` |
|---|---|---|---|
| 1 | 请求体超过 524,288 字节 | 413 | 【缺口】返回 HTML，没有 `error` 字段，云函数只能报 `bridge_unavailable`（【提案 P3】） |
| 1 | 正文不是合法 JSON | 400 | 【缺口】同上，返回 HTML |
| 2 | `SHIGUANG_BRIDGE_ENABLED` 不是 `true`，或密钥不足 32 个字符 | 503 | `bridge_not_configured` |
| 3 | 时间戳格式不对、与服务端时钟偏差超过 300,000 毫秒、nonce 格式不对、签名格式不对或不匹配 | 401 | `invalid_bridge_signature` |
| 4 | 本进程已经收到过相同的 `timestamp` + `nonce` | 401 | `replayed_request` |
| 5 | `subject` 格式不对，或 `story` 未通过第 5 节校验 | 400 | `invalid_input` |
| 6 | 同一 `subject` 60 秒内超过 10 次 | 429 | `rate_limited` |
| 7 | 数据库不可用 | 503 | `unavailable` |
| 8 | 账号解析或故事导入过程中出现任何异常 | 503 | `unavailable` |
| 9 | 签发登录码时，同一账号 600 秒内签发已超过 10 次 | 429 | `rate_limited` |
| 9 | 服务端未配置 `OTP_DIGEST_SECRET` | 503 | `not_configured` |

补充说明：

- 时间戳偏差和签名不匹配**共用** `invalid_bridge_signature`，对端无法区分。
- nonce 在签名通过后、格式校验之前就被记录。所以即使请求因 `invalid_input` 或 `rate_limited` 失败，**重试也必须换新的 nonce 和时间戳**，否则会得到 `replayed_request`。云函数每次调用都会重新生成，符合要求。
- 第 9 行失败时，**故事已经导入**，只是没有签发登录码；重试会得到 `imported: false`。
- 桥接口的 `429` 目前不带 `retryAfterMs`（【提案 P7】）。
- 错误代码只供程序判断，不要原样展示给用户。

**云函数本地错误**（不是服务端返回的，列在这里是为了小程序做提示时有完整清单）：
`bridge_not_configured`（云函数自己的环境变量缺失时也用这个名字）、`bridge_timeout`、`bridge_unavailable`（网络错误，或非 2xx 且正文不是带 `error` 的 JSON）、`bridge_response_too_large`、`bridge_response_aborted`、`invalid_bridge_path`、`invalid_input`、`OPENID_NOT_AVAILABLE`、`UNKNOWN_BRIDGE_ACTION`；以及【提案 P3】`payload_too_large`（发送前正文超过 512,000 字节）。

---

## 5. 故事快照

### 5.1 字段与校验

「长度」指 JavaScript 字符串的 `.length`，即 UTF-16 码元数，一个 emoji 可能算 2。任何一项不满足，整个请求返回 `invalid_input`。

**story**

| 字段 | 必填 | 规则 |
|---|---|---|
| `sourceKey` | 是 | 字符串，长度 1–180。**不透明**，见 5.2 |
| `sourceRevision` | 是 | `^[0-9a-f]{16}$`。**不透明**，见 5.2 |
| `title` | 是 | 字符串，去掉首尾空白后至少 1 个字符，原始长度不超过 120 |
| `updatedAt` | 是 | 能被 `Date.parse` 解析的时间字符串，约定使用 ISO 8601 UTC |
| `memories` | 是 | 数组，0–500 项 |
| `manuscript` | 否 | 对象，见下 |

**memories[i]**

| 字段 | 必填 | 规则 |
|---|---|---|
| `id` | 是 | 字符串，长度 1–160 |
| `text` | 是 | 字符串，长度 0–2,000 |
| `createdAt` | 是 | 能被 `Date.parse` 解析，约定 ISO 8601 UTC |
| `title` | 否 | 字符串，长度不超过 120 |
| `summary` | 否 | 字符串，长度不超过 1,000 |
| `storyTitle` | 否 | 字符串，长度不超过 120 |
| `emotions` | 否 | 字符串数组，最多 20 项，每项不超过 40 |
| `people` | 否 | 字符串数组，最多 40 项，每项不超过 80 |
| `places` | 否 | 字符串数组，最多 40 项，每项不超过 120 |

**manuscript**

| 字段 | 必填 | 规则 |
|---|---|---|
| `title` | 是 | 字符串（目前没有长度上限，发送方应自行控制在 120 以内） |
| `generatedAt` | 是 | 能被 `Date.parse` 解析，约定 ISO 8601 UTC |
| `chapters` | 是 | 数组，0–100 项 |

**manuscript.chapters[i]**

| 字段 | 必填 | 规则 |
|---|---|---|
| `id` | 是 | 字符串，长度不超过 160 |
| `title` | 是 | 字符串，长度不超过 120 |
| `memoryIds` | 是 | 字符串数组，最多 500 项，每项不超过 160 |
| `content` | 是 | 数组，最多 1,000 项。每项是 `{ "text": 字符串（长度不超过 50,000） }` 或 `{ "photoId": 字符串（长度不超过 240） }` 二选一 |

- 可选字段不需要时**直接省略**，不要发 `null`。发 `null` 会被判为 `invalid_input`。
- 服务端会**原样保存整份快照**，包括未约定的字段。发送方不得添加本约定之外的字段，尤其不得放入 OPENID、手机号、照片字节等敏感内容。

### 5.2 sourceKey 与 sourceRevision

- 两者对服务端都是**不透明字符串**：服务端只做相等比较，不会从中解析标题或任何含义。电脑端故事标题只取 `story.title`。
- `sourceKey` 标识「拾光家忆里的哪一个故事」，同一个故事在它的整个生命周期里应保持不变。【缺口】现状做不到，见本节末尾。
- `sourceRevision` 标识「这个故事的哪一版内容」，由小程序生成，内容相同就必须得到相同的值。算法不属于本约定，服务端只要求符合 `^[0-9a-f]{16}$`，**不复算，也不拿它防篡改**（防篡改靠第 3.3 节的签名）。
- `updatedAt` 在内容没变时也可能变化（例如重新保存章节），**不参与去重**。
- 参考信息（非约定，以拾光家忆 `d83f1ed` 为准，由小程序端提供）：
  - 修订号是两路 32 位乘法哈希并行得到的 16 位十六进制，逐个处理 UTF-16 码元，输入是 `JSON.stringify({key, memories, manuscript})`。其中 `key`（`story:{标题}` 形式时本身就含标题）、`memories[].storyTitle` 和 `manuscript.title` 都在输入里；只有顶层 `title` 和 `updatedAt` 不在，而顶层 `title` 总是从 `key` 或 `manuscript.title` 推出来的。所以**标题变化一定会体现为 `sourceKey` 或修订号的变化**。
  - `sourceKey` 目前有两种形式，改标题的效果不同：
    - `story:{故事标题}`：按记忆里的故事标题归并。改标题等于 `sourceKey` 变了，电脑端会出现**一个新故事**，而不是原故事的新修订。
    - `manuscript:{档案 id}`：没有同名记忆故事的书稿。标题取自 `manuscript.title`，在指纹输入里，所以改标题会成为**同一 `sourceKey` 下的新修订**，同样导入为新的一份。
- 【缺口】现状无法保证 `sourceKey` 在故事生命周期内不变：只有书稿的 `manuscript:{档案 id}` 故事一旦出现同名记忆，就会并入 `story:{标题}`（拾光家忆 storyShelf 的归并逻辑），`sourceKey` 跳变，电脑端再多出一份。要等「问题四」的稳定故事 id 解决。
- **sourceKey 格式变更须知**：拾光家忆「问题四」正在把 `sourceKey` 从 `story:标题` 改成稳定 id。服务端没有旧格式到新格式的映射，改完之后每个故事在下一次传输时都会被当作新故事**再导入一份**。上线前需要双方确认是否接受，或者另提迁移方案。

### 5.3 幂等与不覆盖

- 幂等键：（`subject` 对应的账号，`sourceKey`，`sourceRevision`）。
- 三者都相同 → 不新建故事，返回 `imported: false` 和之前那份的 `storyId`，**仍然签发新登录码**。
- `sourceRevision` 不同（或 `sourceKey` 不同）→ 新建一份故事，返回 `imported: true`。**永远不会覆盖**电脑端已有的故事，包括用户在电脑上改过的那份。
- 【缺口】同一幂等键的并发保护只在单个服务进程内有效；多进程部署时，极短时间内的并发请求仍可能各建一份（【提案 P8】）。
- 【缺口】**用户在电脑端正常保存过导入的故事之后，服务端就认不出它是哪个快照导入的了**。此后再传同一修订会新建一份重复故事，而不是返回 `imported: false`（2026-09-15 进程内复现，【提案 P1】）。

### 5.4 小程序端实际上限（参考，非约定）

由小程序端 2026-09-15 提供，以拾光家忆代码为准：

| 内容 | 小程序端上限 |
|---|---|
| 每段记忆正文 | 500 |
| 记忆摘要 `summary` | 60 |
| 人物、地点 | 各不超过 8 个，每个不超过 12 字 |
| 情绪 | 不超过 4 个 |
| 记忆标题 | 40 |
| 故事名 | 30（因此 `story:` 类 `sourceKey` 不超过 36） |
| 章节数 | 30 |
| 章节标题 | 40 |
| 全书正文 | 20,000 |
| 每个故事的记忆条数 | **无上限** |
| AI 生成的书名 | **无上限** |

- 除记忆条数外，小程序端上限都远小于 5.1 的服务端上限。**真正起限制作用的是 512KB 请求体上限**：小程序端估算，大约 250 段写满 500 字的记忆就会超过。
- 【缺口】AI 生成的书名（取正文第一行）可能超过 120，一旦超过，`story.title` 会被判为 `invalid_input`。小程序端会在发送前截断，服务端上限不为此放宽。

## 6. 身份映射

```
subject = "shiguang:" + lowercase_hex( SHA256( UTF-8( APPID + ":" + OPENID ) ) )
```

- 在云函数内用 `cloud.getWXContext()` 提供的 `APPID` 和 `OPENID` 计算。**OPENID 和 APPID 不出云函数**，服务端只见到 `subject`。
- `APPID` 必须是拾光家忆小程序自己的 AppID。【缺口】云函数在上下文拿不到 `APPID` 时会回退到代码里写死的值，换 AppID 时要同步修改。
- 服务端第一次见到某个 `subject` 时，为它创建一个**独立的 Drinking Time 账号**，并一次性赠送 10 算力（按主体幂等，重复调用不会重复赠送）。之后同一 `subject` 永远落到同一账号。
- 这个账号**不会**与邮箱账号合并，也**不会**与 Drinking Time 微信小游戏的账号合并。小游戏是另一个 AppID，openid 不同，主体格式也不同。同一个微信用户在两边会是两个账号。
- 请求里任何名为 userId 的字段都会被忽略，账号只由 `subject` 决定。
- **待用户决定 D1**：主体基于 openid 还是 unionid，见第 9 节。

## 7. 电脑登录码

### 7.1 签发（由第 3 节接口触发）

- 6 位，字符取自 `23456789ABCDEFGHJKMNPQRSTUVWXYZ`（31 个字符，均匀随机），共约 8.9 亿种组合。
- 有效期 300 秒，从服务端签发时刻算起，以响应里的 `expiresAt` 为准。
- 服务端只保存登录码的带密钥摘要，不保存明文。
- 同一账号 600 秒内最多签发 10 次（与该账号其他签发途径共用额度）。
- 每次调用都签发新码，并在同一事务里**立即作废**该账号之前签发、尚未兑换的所有码（包括其他签发途径签发的）。因此小程序只应展示最新一次拿到的码：用户连点两次时，第一次拿到的码已经失效。

### 7.2 兑换（电脑浏览器调用，不经过云函数）

```
POST /api/auth/pair/redeem
Content-Type: application/json

{ "code": "abc-234" }
```

- 规范化：去掉首尾空白，转成大写，删除空格和连字符，之后必须正好 6 位。
- **只能兑换一次**：兑换时原子标记为已使用，两个请求同时兑换只有一个成功。

| 条件 | HTTP | 正文 |
|---|---|---|
| 缺少 `code` | 400 | `{"error":"invalid_request"}` |
| 同一来源 IP 600 秒内超过 10 次（长度不对的码不计数） | 429 | `{"error":"rate_limited","retryAfterMs":<毫秒>}` |
| 服务端未配置 `OTP_DIGEST_SECRET` | 503 | `{"error":"not_configured"}` |
| 码不存在、已过期、已使用、长度不对 | 401 | `{"error":"invalid_code"}`（刻意不区分具体原因） |
| 成功 | 200 | `{"ok":true}`，同时写入该账号的登录会话 Cookie |

兑换成功后，电脑进入第 6 节那个账号，导入的故事出现在故事库里。

## 8. 照片引用

- 快照只携带 `photoId`（`manuscript.chapters[i].content[j].photoId`），**不携带照片字节**。照片文件只保存在手机本机。
- `photoId` 对服务端是不透明字符串：服务端原样保存，**不会去获取照片，不会等待照片，也不会因为缺照片而拒绝请求或延迟签发登录码**。
- 电脑端目前只使用章节里的文字段落，照片位置还没有显示占位（【提案 P9】）。
- 以后如果要把照片传到电脑，必须另起一份需要用户确认、带鉴权、可中断的上传约定，并升版本号。

---

## 9. 待用户决定

### D1：主体用 openid 还是 unionid

**现状**

- `subject` 基于 AppID 作用域的 openid（第 6 节）。
- Drinking Time 网页端目前**没有**基于 unionid 的微信登录，电脑上的「微信登录」只是兑换第 7 节的登录码。
- Drinking Time 小游戏同样使用 AppID 作用域的 openid，代码里明确不用 UnionID 推断账号归属。
- 所以现在网页端没有可以对齐的 unionid 身份。

**风险**：小程序迁到公司名下时，如果 **AppID 变了**，所有 openid 都会变，所有 `subject` 随之变化，用户会落到新的空账号。迁移主体时 AppID 和 openid 是否保持不变，**需要以微信官方文档为准核实，本约定不作结论**。

**选项**

| 选项 | 做法 | 代价 |
|---|---|---|
| A. 维持 openid（现状） | 不改 | AppID 若变化，需要另做一次「旧主体 → 新主体」的迁移，由用户确认后执行 |
| B. 改用 unionid | 小程序绑定微信开放平台账号，`subject` 改为基于 unionid 推导 | 需要开放平台账号；同一开放平台下的拾光家忆、Drinking Time 小游戏、未来的网站扫码登录可以打通同一个人；但这等于改变「微信账号互相独立」的既有决定，而且拿不到 unionid 的用户需要回退方案；属于主版本变更 |
| C. 过渡双主体 | 云函数同时发 openid 主体和 unionid 主体（都经过哈希），服务端优先按 unionid 查找，找不到再按 openid 查找并补登记 | 实现最复杂；属于次版本新增 + 服务端账号逻辑改动 |

在用户决定之前，两端都按选项 A（现状）实现，不做任何改动。

## 10. 变更提案（均未生效）

| 编号 | 内容 | 影响版本 | 哪一端要改 |
|---|---|---|---|
| P1 | 修复：电脑端保存故事后仍能识别导入来源，恢复 5.3 的幂等 | 修订号（线上格式不变） | 服务端 |
| P2 | 防重放记录改为按 `max(收到时间, 请求时间戳) + 300 秒` 保留，并存到多进程共享、重启不丢的存储里。修复前，带未来时间戳的已签名请求在记录被清理后可以重放，并拿到新的登录码（2026-09-15 进程内复现；前提是请求被完整截获） | 修订号 | 服务端 |
| P3 | 超过请求体上限返回 `413 {"error":"payload_too_large"}`，JSON 损坏返回 `400 {"error":"invalid_json"}` ；云函数发送前先检查正文 UTF-8 字节数，超过 512,000 就在本地报同名的 `payload_too_large` | 次版本 | 服务端；云函数加本地检查；小程序增加两条提示 |
| P4 | 让第 5 节的字段上限与请求体上限对齐（降低字段上限，或提高请求体上限）。小程序端实际上限见 5.4：除记忆条数外都远小于服务端上限。具体数字由用户决定 | 次版本 | 双方 |
| P5 | 版本字段放在**正文顶层** `"contractVersion": 1`（整数，只表示主版本）。放在正文里会自动被签名覆盖，不需要改签名串；当前服务端忽略顶层多余字段，技术上可以先发，但小程序端决定等用户批准 P5 之后再发。服务端之后校验：缺省按 1 处理，不认识的主版本返回 `400 {"error":"unsupported_contract_version"}`，成功响应也回带 `contractVersion` | 次版本 | 双方 |
| P6 | 成功响应增加 `loginUrl`（服务端按环境给出电脑登录地址），电脑登录页支持 `/login?method=wechat` 直接打开「微信登录」页签；小程序不再写死地址，并且只展示 `https://` 开头、域名为 drinkingtime.top 的 `loginUrl` | 次版本 | 双方 |
| P7 | 桥接口 `429` 带上 `retryAfterMs` | 次版本 | 服务端；小程序可显示等待时间 |
| P8 | 用数据库唯一约束保证同一幂等键只导入一份，覆盖多进程部署 | 修订号 | 服务端 |
| P9 | 电脑端在章节里显示「照片在手机上」的占位 | 不涉及线上格式 | 服务端/网页 |
| P10 | 发送端的 canonicalJson 把数组里的 `undefined` 按 `null` 规范化，和 JSON 传输结果一致 | 修订号（合法请求的线上格式不变） | 云函数 |

## 11. 契约测试

用户确认本约定后，两端各自加测试，使用**同一组**测试向量：

- Drinking Time：对 `canonicalJson`、`bridgeSignature`、快照校验、第 4 节错误表、5.3 幂等和 7.2 兑换结果逐条断言。
- 拾光家忆：对 `core.js` 的 `canonicalJson`、`signature`、`subjectFor` 使用同一向量断言，并对小程序生成的快照按第 5 节规则做校验。
- 任何一端改动约定内的行为而没有先升版本，契约测试都应该失败。

### 11.1 签名测试向量 V1

> 下面的密钥、AppID、OpenID 都是**公开测试值**，禁止配置到任何环境。

| 输入 | 值 |
|---|---|
| 密钥 | `contract-vector-secret-public-do-not-deploy` |
| APPID | `wx0000000000000000` |
| OPENID | `o-contract-vector-openid` |
| 路径 | `/desktop/pair/issue` |
| timestamp | `1789999200000` |
| nonce | `AAECAwQFBgcICQoLDA0ODxAR`（字节 0x00–0x11 的 base64url） |

正文（传输时键顺序任意）：

```json
{
  "subject": "shiguang:8bf5716e65f591b83c18b8e37ce6e4d2ed2985fac96c3d1dac30f85ea04451c1",
  "story": {
    "title": "外婆的厨房",
    "sourceRevision": "0123456789abcdef",
    "sourceKey": "story:外婆的厨房",
    "updatedAt": "2026-09-14T10:00:00.000Z",
    "memories": [
      {
        "text": "厨房里总有热气，\"咕嘟\"作响。",
        "id": "memory-1",
        "createdAt": "2026-09-13T10:00:00.000Z",
        "people": ["外婆"],
        "places": ["厨房"],
        "emotions": ["温暖"]
      }
    ],
    "manuscript": {
      "title": "外婆的厨房",
      "generatedAt": "2026-09-14T10:00:00.000Z",
      "chapters": [
        {
          "id": "chapter-1",
          "title": "灶台边",
          "memoryIds": ["memory-1"],
          "content": [{ "text": "第一章。" }, { "photoId": "local-photo-1" }]
        }
      ]
    }
  }
}
```

期望输出：

| 输出 | 值 |
|---|---|
| subject | `shiguang:8bf5716e65f591b83c18b8e37ce6e4d2ed2985fac96c3d1dac30f85ea04451c1` |
| 签名串 UTF-8 字节数 | `706` |
| 签名串 SHA-256 | `a78077544889a56c5a664708c008c46b0129ba09101e73e259a9339dc364f9e2` |
| signature | `56e7210914295e1cd56e6ec84d1ff7b47f9975fc97735c4e91e5ab8050ebd921` |

canonicalJson(正文)，单行，没有末尾换行：

```text
{"story":{"manuscript":{"chapters":[{"content":[{"text":"第一章。"},{"photoId":"local-photo-1"}],"id":"chapter-1","memoryIds":["memory-1"],"title":"灶台边"}],"generatedAt":"2026-09-14T10:00:00.000Z","title":"外婆的厨房"},"memories":[{"createdAt":"2026-09-13T10:00:00.000Z","emotions":["温暖"],"id":"memory-1","people":["外婆"],"places":["厨房"],"text":"厨房里总有热气，\"咕嘟\"作响。"}],"sourceKey":"story:外婆的厨房","sourceRevision":"0123456789abcdef","title":"外婆的厨房","updatedAt":"2026-09-14T10:00:00.000Z"},"subject":"shiguang:8bf5716e65f591b83c18b8e37ce6e4d2ed2985fac96c3d1dac30f85ea04451c1"}
```

2026-09-15 已核对：Drinking Time `server/_core/shiguangDesktopBridge.ts` 和拾光家忆 `cloudfunctions/drinkingTimeBridge/core.js` 对这组输入算出的 subject、canonicalJson、signature 完全一致，服务端快照校验通过。

## 1.5 授权故事卡片（默认关闭）

- 新增 HMAC `POST /v1/story/card`，使用与权威读写相同的时间戳、路径签名和持久 nonce 防重放。
- 请求只接受服务端绑定的 `grantId`、`operation`；`source` 返回可选择的章节和最多 180 字预览。`preview` / `export` 还需当前 `revisionId`、`chapterId`、`blockIds`（1–12 个）及 `photoIds`（0–4 个）。不接受正文或客户端身份字段。
- `preview` 返回 `{card:{descriptor}}`；描述包含确定性 `id`、协议 `version:1`、故事与修订坐标、标题、署名、选中文字和不透明照片编号。文字总长最多 1200 字符，每张照片占用 100 字符预算。
- `export` 必须携带预览的 `descriptorId`，返回 `{card:{descriptor,media}}`；媒体仅为选中照片的 HTTPS 临时 URL，`requestedMaxAgeSeconds:300`。拒绝带用户名/密码的 URL、未知字段、错章节、错版本和不匹配图片。
- 权威端复用小程序卡片生成器，每阶段重查当前绑定、阅读及发布许可、来源链 `view/publish/export`，执行内容审核，并在签发照片后重新核验。浏览器保存前再次请求导出；窗口关闭、选择改变或故事切换时清空旧预览。
- 开关为权威端 `STORY_DESKTOP_ACCESS_ENABLED`、`STORY_SHARE_CARD_ENABLED` 和电脑端 `SHIGUANG_STORY_AUTHORITY_ENABLED`；密钥仅在服务端。云函数需 `security.msgSecCheck` 权限。
- 本地测试与构建通过不代表部署完成。腾讯云账号/私有规则、HTTPS 路由、照片 CORS/TTL、两账号与真机验收仍是开放门槛。合法导出的图片无法远程追回。


## 1.6 网页登录确认（默认关闭）

网页显示 6 位码，用户在拾光家忆小程序「我的 → 登录电脑」输入并确认，网页随即登录到该微信主体对应的账号；已登录的网页用户也可用同一流程绑定微信。

- 路径 `POST /web-login/confirm`，请求头、签名串、5 分钟时间窗和 MySQL nonce 防重放与 3.2、3.3 节完全相同，只把路径换为 `/web-login/confirm`。
- 请求正文只允许三个字段，多余字段（例如 `userId`）按 `400 invalid_input` 拒绝：

```json
{ "subject": "shiguang:<64 位小写十六进制>", "code": "ABC234", "decision": "preview" }
```

- `subject` 由云函数从 `context.OPENID` 与 `APPID` 计算（第 6 节），云函数**不接受客户端传入的 subject 或 userId**。`decision` 取 `preview`（只查看是哪台电脑）、`confirm`、`deny`。
- 成功响应：`preview` 返回 `{"outcome":"preview","clientHint":"Mac · Chrome","mode":"login"|"bind"}`；其他返回 `{"outcome":"confirmed"|"denied"|"merge_required"}`。`merge_required` 表示该微信已有自己的网页账号，本次没有绑定，也不做账号合并。
- 错误：开关关闭或密钥不足 `503 bridge_not_configured`；验签失败 `401 invalid_bridge_signature`；重放 `401 replayed_request`；字段不合法 `400 invalid_input`；码不存在、已过期、已使用对外只有 `404 invalid_code`；限流 `429 rate_limited`；其他 `503 unavailable`。
- 限流：同一 subject 每分钟 5 次、每小时 20 次，另有全局每分钟上限。
- 网页侧请求有效期 120 秒，一次性；码、请求标识和浏览器验证值都只存带密钥的摘要。登录 cookie 只发给持有浏览器验证值的那个浏览器，会话属性与配对码登录一致。
- 开关：网页 `WECHAT_SCAN_LOGIN_ENABLED`，云函数 `WEB_LOGIN_CONFIRM_ENABLED`，均默认关闭；复用现有桥接密钥与登录码摘要密钥。
- 网页自身接口（不属于桥接口）：`POST /api/auth/wechat-scan/create`、`POST /api/auth/wechat-scan/poll`。
- 原1.6.0仅包含六位码确认；1.7.1新增动态小程序码登录，见下方补充。六位码协议兼容保留。

### 1.6.0 测试向量 V2

> 公开测试值，禁止配置到任何环境。密钥、APPID、OPENID、nonce 同 V1，路径 `/web-login/confirm`，timestamp `1789999200000`。

正文：`{"subject":"shiguang:8bf5716e65f591b83c18b8e37ce6e4d2ed2985fac96c3d1dac30f85ea04451c1","code":"ABC234","decision":"confirm"}`

| 输出 | 值 |
|---|---|
| 签名串 UTF-8 字节数 | `187` |
| 签名串 SHA-256 | `cc4e564610ef759d039ba1dc12a74cba7c93ab0516920e9fe4f20e90fda46feb` |
| signature | `fae8fa7340accaecfc87d8b8c8faf4fac7ed1288ca2f14228924e088975a38e2` |

## 1.7 章节投递、领取与发回（默认关闭）

章节投递信箱唯一存放在 Drinking Time。网页使用登录态 tRPC；小程序只能经本节 HMAC 桥调用。小程序页面不得直接提交 `userId`、`subject`、收件账号或发送者署名：`subject` 由云函数根据可信 `APPID + OPENID` 推导，网页再解析到当前 `userId`。服务端覆盖章节包中的 sender 署名。

### 1.7.1 签名和限制

- 路径前缀为 `/api/shiguang`，下列完整路径均为 `POST`；每次请求都使用 3.2、3.3 的时间戳、nonce、HMAC 和持久防重放规则。
- 请求和响应 JSON 上限均为 256 KiB。所有包先按 02 格式校验，单包图片清单沿用 02 的张数和字节上限。
- 每个投递动作都要求 `CHAPTER_PACKAGE_ENABLED=true` 和 `CHAPTER_DELIVERY_ENABLED=true`；默认均关闭。缺少任一开关时返回 `503 bridge_not_configured`。
- 新动作沿用 `invalid_bridge_signature`、`replayed_request`、`invalid_input`、`rate_limited`、`unavailable`。无权访问与不存在的 delivery 统一返回 `404 not_found`，避免枚举。
- 发送人、收件人和根包作者都由服务端身份/记录推导；客户端不能指定网页账号 ID。

### 1.7.2 投递操作

请求都包含 `subject`。路径与额外字段、成功响应如下：

| 路径 | 额外请求字段 | 成功响应 |
|---|---|---|
| `/chapter-delivery/contacts` | 无 | `{ "contacts": [{ "contactId", "displayName" }] }` |
| `/chapter-delivery/send` | `package`, `recipientContactId`, `requestId`（UUID） | `{ "deliveryId", "uploadTickets", "repeated" }` |
| `/chapter-delivery/create-claim-link` | `package`, `requestId`（UUID） | `{ "deliveryId", "claimUrl", "uploadTickets", "repeated" }` |
| `/chapter-delivery/claim` | `token` | `{ "deliveryId" }` |
| `/chapter-delivery/inbox` | 无 | `{ "items": [{ "deliveryId", "packageId", "kind", "status", "createdAt" }] }` |
| `/chapter-delivery/read` | `deliveryId`（UUID） | `{ "delivery", "package", "imageUrls" }` |
| `/chapter-delivery/resolve` | `deliveryId`（UUID）, `status`（`kept` / `appended` / `adopted` / `declined`） | `{ "status" }` |
| `/chapter-delivery/return` | `package`, `requestId`（UUID） | `{ "deliveryId", "uploadTickets", "repeated" }` |

- `contacts` 只列双方已建立的同家/同故事连接或既有互投关系；返回稳定不透明 `contactId`，不提供陌生账号搜索。`send` 必须提交该 `contactId`，并由服务端重新验证它仍属于当前账号的可投递联系人。
- `requestId` 对同一发送账号幂等；相同编号不同正文/收件人返回冲突。每账号每日发送上限为 20 次（UTC 日历日）。
- 领取 token 只存 SHA-256 摘要、七天过期、最多成功领取一次。领取后投递绑定当前 `subject` 对应账号；只有全部图片就绪的投递才出现在收件箱。
- `read`、`resolve` 只允许当前收件账号访问。`resolve` 不能替代导入/采用：小程序须先完成 04 的审核和实际导入/采用，成功后才调用 `resolve`。失败时不改变投递状态；以 04 的 `requestId` 幂等重试，再重试 `resolve`。
- `return` 只接受具有完整 `rootPackageId + parentPackageId` lineage 的包；服务端核对发送人确实收到并选择留下/加入父包，并把接收目标固定为根包原作者。受来源保护章节必须通过 04 的受约束修订/来源链能力生成发回包；不得剥除保护标记或绕过审核。没有可验证的授权链时拒绝发回。
- 网页端采用候选时沿用 03 的导入和候选对照/采用流程；原章节、候选和来源引用均保持各自归属，不直接覆盖正文。

### 1.7.3 图片传输

- 图片字节不得进入签名 JSON。小程序端可把待发图片临时上传到 CloudBase；CloudBase `fileID` 只在客户端到 `drinkingTimeBridge` 的云函数调用内使用，不传给 Drinking Time。云函数必须先验证文件来自当前账号有权读取的 04 照片记录/来源，再取字节。
- `/send`、`/create-claim-link`、`/return` 按包内 manifest 返回每项图片的 `{ assetId, path, token, mime, bytes, sha256, expiresAt }` upload ticket。`path` 仅为 Drinking Time 固定 `/api/chapter-delivery/media/{packageId}/{assetId}` 相对路径；云函数必须将它解析到 `DRINKING_TIME_BRIDGE_BASE_URL` 的 HTTPS origin，并拒绝任何 origin/路径偏离或重定向。Capability 有效期最多 15 分钟，只能用于匹配的包、资产和一次内容哈希。
- 云函数下载源和网页图片读取均须使用 HTTPS、验证预期来源 host、限制响应字节并拒绝跨源重定向。不得接受任意 URL 或任意 fileID 作为代理下载目标。Drinking Time 校验 MIME、字节数和 SHA-256；图片未全部成功上传前不标记投递 ready。
- `/read` 每次返回新的短时网页图片 URL。云函数校验可信网页媒体 host 后下载并转存 CloudBase，再通过 04 的照片上传队列登记为接收方自己的照片并完成审核；不得把签名临时 URL 或发送方 `photoId` 存入接收方章节。
- 上传 ticket 失败可以用同一幂等请求重新读取状态并重试仍有效的 capability；过期 capability 只能由服务端为未完成资产重新签发。未完全上传的包不展示在收件箱。

### 1.7.4 测试向量

1.6.0 的 V1/V2 签名向量和登录行为保持不变。1.7.0 另需为每个新路径增加相同的服务端/云函数签名向量，并覆盖 nonce 重放、可信主体映射、联系人越权、重复请求、图片 source/destination host 校验、跨源重定向拒绝、领取竞态、失败图片重试、收件人隔离、实际导入成功后才决议、受保护章节发回权限、每日限额和双开关关闭。测试不得使用正式数据库代替隔离数据库验收。


## 变更记录

| 版本 | 日期 | 说明 |
|---|---|---|
| 1.8.0 | 2026-11-13 | 新增本人小程序私密邮箱接收、固定部分投影、显式好友分享/撤销；默认关闭，双端自动化通过，真实验收待续。 |
| 1.7.0 | 2026-10-24 | 新增章节投递、一次性领取、收件、图片 capability 和受约束发回契约；默认关闭，新增桥签名向量与双端测试要求。 |
| 1.6.0 | 2026-10-23 | 新增 `/web-login/confirm`：网页 6 位码登录确认与绑定微信（默认关闭，向后兼容）。签名测试向量 V1 不变，新增 V2。 |
| 1.5.1 | 2026-09-19 | 电脑配对 nonce 改为 MySQL 原子领取，跨进程和重启后仍拒绝五分钟窗口内重放；`storyAccess` 只有在电脑权威地址、密钥和开关完整配置后才可落库。补充迁移先行、生产者最后开启和反向关闭的发布/回滚清单。 |
| 1.0.0 | 2026-09-15 | 首版草案：如实记录 Drinking Time `9f7f9f4` 与拾光家忆 `d83f1ed` 的现有行为、已知缺口、待决定事项 D1 和提案 P1–P10；并入小程序端两轮核对：服务地址与挂载点、漏挂载点返回 200 首页及成功响应校验、标题与修订号的关系、`sourceKey` 跳变缺口、数组 `undefined`、云函数执行超时、云函数本地体积检查、小程序端实际上限 |

### 1.7.1 补充：扫码登录与可选迁移（2026-11-02，本地未部署）

- 新网页向 `POST /api/auth/wechat-scan/create` 传 `{presentation:"qr"}`。服务端生成独立112-bit确认令牌（28位大写十六进制），数据库只存带密钥摘要；返回 `{l,v,qrDataUrl,expiresAt,clientHint}`，不返回令牌明文。旧空正文请求仍返回六位码，原配对协议保留。
- `/web-login/confirm` 的 `code` 新增支持28位大写十六进制；可信微信主体、HMAC、持久nonce、限流、明确确认、120秒到期和仅原浏览器领取规则不变，V2测试向量不变。
- Web用已有authority HTTPS地址/密钥请求 `POST /v1/web-login/qr`，正文只有 `{code,expiresAt}`（毫秒）。签名采用POST/完整路径/时间戳/nonce/规范JSON。此路径不要求故事grant，仍使用同一持久nonce库。不得传入L/V。
- 云函数调用 `wxacode.getUnlimited`，页面固定 `packages/web-login/pages/confirm/index`，scene固定 `wl_<28位令牌>`（31字符）。版本由 `WEB_LOGIN_QR_ENV_VERSION=release|trial|develop` 决定，默认release，浏览器不能指定。release检查发布页面；trial/develop仍需上传正确客户端。
- 扫码只自动preview，显示浏览器信息后须人点击确认或拒绝。网页确认后进入正常工作区，再可选询问迁移；没有未迁移故事或读取失败时不拦阻工作区。
- Web需要 `WECHAT_SCAN_LOGIN_ENABLED=true`、`WECHAT_LOGIN_QR_ENABLED=true` 和 `SHIGUANG_STORY_AUTHORITY_URL/SECRET`。出码云函数需要 `WEB_LOGIN_QR_ENABLED=true`、`wxacode.getUnlimited`权限；确认云函数仍需 `WEB_LOGIN_CONFIRM_ENABLED=true`。导入开关独立。
- 没有配置时，新前端明确提示扫码不可用，不以固定体验码冒充登录码。先部署兼容新令牌的后端和原生确认云函数，再部署出码路由、上传正确小程序、真实验收，最后切换前端。

## 1.8.0 增量：邮箱所选内容到本人小程序（2026-11-13，未部署）

此增量依用户新需求实现，所有新开关默认关闭，不改变已有登录、邮箱验证、故事导入、钱包和章节投递协议。

- `POST /v1/web-login/qr` 新增可选 `purpose:"mailbox"`。已有无 purpose 请求不变。新用途额外要求 `WECHAT_MAILBOX_ENABLED=true`，固定 scene=`wm_`+28位十六进制确认令牌、固定页面 `packages/web-mailbox/pages/index/index`，仍120秒有效，不能指定任意页面。
- 微信 `drinkingTimeBridge` 新 action：`mailboxPreview`、`mailboxConfirm`、`mailboxList`、`mailboxRead`、`mailboxShare`、`mailboxRevoke`。统一签名调用 Web `POST /api/shiguang/mailbox`。subject 只来自 getWXContext 的 APPID/OPENID，客户端 subject/userId/fingerprint 均不可信。
- 正文 action 分别为 preview/confirm/list/read/share/revoke。preview/confirm 用 code；read 用 id 与可选好友 token；share 用 id 和云函数读取的固定内容 fingerprint；revoke 只用 id。继续使用现有路径/正文签名、持久 nonce 与主体限流。
- 扫码预览不绑定、不接收。手机明确确认才把网页发送账号关联到本人的小程序“内容接收身份”，并记录私密来稿。这不是登录账号合并，不移动身份、故事或余额；已绑定其他微信主体时失败关闭。
- Web 端只发送服务器核实的已保存内容。局部投影不包含未选段落、历史、其他素材或剪辑线；不可变来稿在“小程序 → 我的 → 网页寄来的故事”查看。网页联系人往来仍追踪固定所选部分的保存变化；小程序本次接收是独立不可变副本，更新需另寄新版。
- read 对本人返回 document 与 fingerprint，对拿到已开启好友链接的微信用户仅返回 document；未分享、错误 token 或撤销后不可读取。分享由本人点击，云函数先校验该份内容文字，再使用服务器 fingerprint 创建链接；重复打开分享面板保留旧链接，停止分享后旧链接失效。生成链接不代用户向好友发消息。
- document 包括 id/title/mine/chapters[{title,text}]/images[HTTPS URL]/media[{kind:video|audio,label,url}]/shared/createdAt。小程序可阅读、看图、播放现成视频/声音；不提供网页剪辑线编辑或原生书稿编辑。
- 受管视频/音频沿用邮箱独立留存，签名媒体能力20分钟有效并随分享撤销失效；其他远端图片/视频沿用原 HTTPS 来源，不能保证第三方地址永久有效。网页可配置 `WECHAT_MAILBOX_PUBLIC_ORIGIN`，默认正式站；该 HTTPS 域名及实际远端媒体域名需符合小程序合法域名配置。
- 本次包JSON上限900KiB，每网页账号最多200份来稿；超限保留原稿并明确失败。服务端新增0042两表；旧数据不重写，账号不回填。上线先迁移，再同时部署 Web、drinkingTimeBridge、storyDesktopAccess 与小程序包，完成真实两账号/媒体/撤销验证后才开启三处 WECHAT_MAILBOX_ENABLED。没有新增腾讯云公网路由，复用既有出码入口。

## 原生故事分享卡与封面视频

- 新发的原生故事卡用来稿 `id` 与现有好友 `token` 进入 `pages/book/book?mailboxId=…&mailboxToken=…`。书页通过 `mailboxRead` 核验当前微信和凭证。接收者收到 `mine:false` 和 `canSave:true` 时，用 `mailboxReceiveBook` 创建或打开接收者自己的书架故事。服务器签发的 `story-received-…` 标识用于定位和重复打开，已有正文编辑保留。仅获观看权限时走同样的封面和授权目录，书架无需写入。
- 网页签名接口 `POST /api/shiguang/mailbox` 的 `read` 需要补充可选的 `document.coverUrl`。仅在作者将封面选进此分享快照时提供，值为该封面的 HTTPS 读取地址，签名应绑定来稿与当前分享授权并遵守媒体有效期。字段缺省时用小程序默认书封。无法从其他图片推断封面。
- 书页使用同一份来稿的 `document.title`、`chapters[].title`、`chapters[].text`。供「分享详情」使用的 `images` 和 `media` 也只来自该快照的明确选择。原生云函数仅转交展示字段，源稿数据、内部指纹和多余的嵌套字段留在服务端。
- 封面工具排「视频」使用来稿 `media` 中带 `kind: "video"` 和 `finished: true` 的已分享成片。成片需要 `url`，可附 `exportedAt` 与 `shotRanges[{shotNo,startMs,endMs,description?}]`。未分享成片时显示空态。书架故事按自己的 `storyId` 请求 `mailboxBookFilm`，接收副本的封面按该 ID 请求 `mailboxSavedBook`，沿用相同的可选 `document.coverUrl`。

### 接收书封面的好友更新

- 小程序在首页读取当前接收书时复用签名的 `savedBook`。网页服务需要为仍然有效的原分享代次附上 `document.sourceVersion: {baseline, current}`。两项均为不透明的 64 位小写十六进制标识。`baseline` 对应收到的快照，`current` 对应原作者最新已保存且仍属于原分享范围的投影。两项相同时没有内容变动。标识应按来稿和分享代次限定，并排除签名 URL 的时效变化、未分享内容和接收方自己的编辑。
- 点击封面图标后，签名调用 `savedBook {storyId, view:"source"}`，返回与 `sourceVersion.current` 同版本的 `document`，字段沿用已授权的书名、章节、图片和媒体格式。普通 `savedBook` 继续返回收到时留存的素材。接收者成功读到源版本后，小程序按接收书 ID 在当前设备记已读。
- 网页服务必须同时核验接收者专属 `storyId` 和当前分享代次，并确认接收者与发送者为不同账号。撤权、换发使旧代次失效，或原作不可读时，普通 `savedBook` 省略 `sourceVersion`，源版本视图拒绝读取。留存书稿仍属于接收者。网页服务尚需接入此契约。

### 转发成片时附上关联分镜

- 新小程序在签名的 `shareBookFilm` 和 `shareMailboxFilm` 请求中加 `withStoryboard:true`。网页端将明确选中的关联分镜绑定到该次成片凭证，旧凭证维持原来的观看范围。普通网页来稿仍使用 `document.chapters` 中标题带「分镜」的条目。
- `readSharedFilm` 可以返回 `film.storyboard: [{title,text}]`，最多 2,000 节，整份桥接 HTTP 响应仍限 1 MiB。原生桥在交付新卡片凭证前回读该凭证对应的分镜，审核标题与正文。长文本分批送给 `checkOutgoingText`，每批最多 240,000 UTF-8 字节，继续由故事云函数按现有微信审核分段处理。收件页在视频下显示白名单里的标题和正文，共享凭证仍由网页端核验。原有书稿保存授权单独由 `saveSource` 决定。

### 成片可编辑状态与增量更新（2026-12-08）

- `mailboxBookFilm` 增加可选入参 `exportedAt`（正整数），用于打开指定导出版本；缺省仍取最新一版。响应扩为 `{film, versions, draft, capabilities}`，旧小程序忽略新增字段仍可播放。
- `film.shotRanges[]` 新增可选 `shotId`，为该镜头在本版成片中的稳定身份（`[A-Za-z0-9:_-]{1,96}`）。`shotNo` 只是本版交付顺序，不能用它定位更新目标；没有 `shotId` 的旧成片保持可播放但 `capabilities.canEdit=false`，需作者重新导出或明确建立绑定后才能更新。
- `versions[]` 为 `{createdAt, durationSec, shotCount, editable}`，按 `createdAt` 倒序，最多 200 项。`capabilities` 为 `{canPlay, canEdit, canGenerate, canShare}`，由服务端按已验证的故事归属和当前授权计算，客户端不得自行推断。
- `draft` 仅对可编辑的作者本人返回：`{storyId, filmCreatedAt, storyRevision, shots[{shotId, shotNo, title, scriptText, videoPrompt, promptDraft, dialogue, sound, subtitle?, startMs?, endMs?}]}`。`storyRevision` 是保存回执的乐观并发依据；每次保存成功必须使用新回执。
- 新 action `mailboxSaveBookFilmEdits` 对应网页 `saveBookFilmEdits`，入参 `{storyId, filmCreatedAt, expectedStoryRevision, edits[{shotId, field, value}]}`，`edits` 最多 200 条，单条文本最多 8,000 字符。`field` 仅允许 `scriptText | videoPrompt | promptDraft | dialogue | sound | subtitle | order | durationMs`。
- 返回 `{status, storyRevision?, plan?, error?}`；`status` 为 `ok | empty | clarify | conflict | not_found`。`plan` 至少含 `actions[].kind/shotIds`、`changedShotIds`、`reusedShotIds`、`generatedMedia`、`renderRequired`、`requiresQuote`。目标镜头不明确时返回 `clarify` 并保持稿件不变；修订号或成片版本不一致返回 `conflict`，客户端刷新后用新回执重试。
- 该 action 只允许通过已验证微信主体映射到的原生故事作者调用；接收副本、转发卡和仅有播放权限的好友不可更新。旧卡、旧客户端和 `readSharedFilm` 的字段与授权范围不变。

### 更新任务与进度回执（2026-12-08）

- `mailboxStartBookFilmUpdate` 在 `saveBookFilmEdits` 的入参上加同一批 `edits`。网页先按修订号保存字段，再返回 `{status, storyRevision?, plan?, job?, error?}`；`status` 为 `saved | queued | quote_required | empty | clarify | conflict | not_found`。`saved` 表示只需保存稿件、无需重渲；`queued` 表示已登记导出任务；`quote_required` 表示改动含付费生成，必须先走既有报价确认。
- `job` 为 `{id, storyId, baseFilmCreatedAt, storyRevision, plan, status, stage?, filmCreatedAt?, error?, attempt, createdAt, updatedAt}`。`status` 为 `awaiting_confirmation | queued | running | succeeded | failed | interrupted`，`stage` 为 `queued | preparing | picture | media | file`。旧客户端不传新 action，行为不变。
- 任务按「作品 + 基准成片 + 修订号 + 改动指纹」去重；同一次点击重复到达只返回同一 `job.id`，不重复渲染。任务回执与成片文件放在同一持久卷；服务重启后，残留的 `queued/running` 一律读成 `interrupted`，不会显示为仍在运行。
- `mailboxBookFilmUpdateStatus {storyId, jobId}` 返回 `{job}` 或 `{job:null}`；仅作品作者可读。`mailboxRetryBookFilmUpdate {storyId, jobId}` 只重启 `failed/interrupted` 的同一计划，不重新保存字段、不扩大范围。
- 成功后新成片由网页登记的导出版本产生，`bookFilm` 的最新版即新版；客户端只有仍停留在基准成片时才自动切换，否则提示从版本入口打开。失败、中断或较旧任务后到，都保留当前播放版本与稿件。

### 首次生成成片（2026-12-08）

- 尚无成片但已有已确认分镜与时间轴时，`mailboxBookFilm` 对作者返回 `film:null`、`draft:{filmCreatedAt:0,...}`、`capabilities.canGenerate:true`；其他身份仍只得到空状态。`canEdit` 在首次生成前为 `false`，避免把“可生成”误当成“可更新旧片”。
- 新 action `mailboxStartBookFilmExport {storyId, expectedStoryRevision}` 只对已验证作者开放。服务端确认没有现存成片、分镜非空、时间轴存在且修订号一致后，创建 `baseFilmCreatedAt:0` 的导出回执；否则返回 `conflict` 或 `empty` 并带原因。
- 首次生成沿用同一任务回执、去重、进度与重启恢复；成功后新成片进入 `versions`，客户端仍停留在“无成片”状态时自动切到新版。缺少必需素材时由现有导出器返回具体失败原因，不用假成片替代。
