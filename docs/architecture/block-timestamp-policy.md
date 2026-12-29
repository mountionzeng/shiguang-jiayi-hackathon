# 段落时间记录与诚实上界规范

> 生效日期：2026-12-29
> 权威实现：`cloudfunctions/storyBooks/blockTimestamps.js`、`cloudfunctions/storyBooks/history.js`、`miniprogram/services/storyBooks.ts`

## 一、核心原则

1. **单一权威来源**：段落（`blockId`）的建立与修改时间只来自不可变的 `story_chapter_edits` 回执集合。
2. **禁止用整书保存时间覆盖旧段落**：`story.updatedAt` 与 `current.revision.savedAt` 代表“整本书最近一次保存”，绝不能当作未改动旧段落的新增或修改时间。
3. **诚实上界（`timeBefore: true`）**：当某个段落的历史来源时间无法确证时，严禁冒充精确时间或虚构版本号（`version: 0, versionKnown: false`）。必须使用可验证的最早锚点并显式标记 `timeBefore: true`，界面如实展示为 **“某某时间之前”**（如 `岱 · 26日之前 ›`、`建立于 12月26日 下午1:12 之前`）。
4. **跨端/协作同步不受影响**：协作同步与版本冲突判定依赖 `revisionId`、`version`、`sourceRevisionId` 与 `blockId` 差异，不依赖界面展示的段落时间戳。

## 二、全写入路径强制记账矩阵

凡是在 `biography_drafts` 产生新修订的写入入口，必须在进入事务前调用 `await repo.ensureCollection?.('story_chapter_edits')`，并在事务内通过 `blockTimestamps.js` 写入对应的逐块回执：

| 写入路径 | 文件与入口 | 回执前缀 | 记录语义 |
|---|---|---|---|
| 编辑器保存 | `article.js` (`saveArticle`) | `article-` | 精确服务端 `createdAt`，按 `moduleChanges` 记录新增/修改/删除 |
| 新建章节 | `article.js` (`addArticleChapter`) | `article-add-` | 精确服务端 `createdAt`，记录空首段 `added` |
| 整稿保存 / 创建 / 恢复 | `flow.js` | `flow-edit-` | 使用 `diffDraftChapterChanges`，仅记录带合法 `blockId` 的段落变更 |
| 保留亲友章节副本 | `copies.js` (`commitCopy`) | `copy-init-` | 在事务外经授权校验后调用 `readSourceChapterBlockTimes` 只读继承源块 `{ at, timeBefore, principalId }`（无源回执则回退至源书不可变凭据或最早修订时间，记 `timeBefore: true`） |
| 在副本中补充经历 | `copies.js` (`appendOwnExperience`) | `copy-append-` | 精确服务端 `createdAt`，记录新增自有段落 |
| 导入章节包 | `chapterPackage.js` (`importChapterPackage`) | `pkg-init-` | 导入时刻记 `timeBefore: true` 上界（包内不携带原端私有回执） |
| 修订已收章节副本 | `chapterPackage.js` (`reviseReceivedChapter`) | `chapter-edit-` | 在既有回执中补写 `sourceRevisionId` 与 `changes` |
| 授权亲友直接编辑 | `collaboration.js` (`editAuthorizedChapter`) | `collab-auth-` | 精确服务端 `createdAt`，记录 `principalId` 与 `changes` |
| 采纳亲友回传补充 | `returns.js` (`decideReturn`) | `return-accept-` | 精确服务端 `createdAt`，记录 `senderPrincipalId` 与 `changes` |
| 采用协作更新 | `collabSync.js` (`decideCollabUpdate`) | `collab-edit-` | 使用 `matchAdoptedBlocks` 按 `blockId`/内容匹配（严禁按下标复用），纯排序不写回执；真实新增/改动逐块保留对端 `{ at, timeBefore, principalId }` 并标记 `blockMatched: true` |

## 三、不变性约束

- **调整顺序 / 排版 / 无变化保存**：`blockId` 与文字未变时，不产生该块的 `added`/`changed` 记录，不刷新时间，不增长版本号。
- **跨账号采用与复制严禁按下标复用 `blockId`**：采用更新必须优先按 `blockId`、其次按精确内容、最后按锚点窗口内的文本相似性配对，保留未改动块的原 `blockId` 与 `sourceIds`；每条回执变更逐块携带 `principalId` 与 `at`/`timeBefore`，避免把原作者覆盖成最后发送者。
- **旧版错位 `collab-edit-*` 回执只读自愈**：`history.js` 对未带 `blockMatched: true` 的历史 `collab-edit-*` 回执按内容守恒做只读重连（同一回执内 `after === 另一块的 before` 视为旧下标错位挪动，剥离假改动并把较早回执链回当前 `blockId`），不修改数据库存量记录。
- **连续输入合并**：`history.js` 中 `TYPING_GAP`（30 秒）仅合并同一人、非 `timeBefore` 的连续 `changed` 记录；上界记录（`timeBefore: true`）永不与精确编辑合并。
- **跨副本继承边界**：`readSourceChapterBlockTimes` 仅在接收副本并完成授权校验时投影元数据字段（不读取对方正文），不开放跨账号实时查询他人私有编辑日志。

## 四、旧数据（无回执段落）降级顺序与展示

当 `history.js` 的 `readFieldHistory` 遇到没有 `story_chapter_edits` 回执的既有段落（`missingBlocks`）时，按以下最早可验证锚点依次取时间，并统一标记 `timeBefore: true` 与 `earliestTimeBefore: true`：

1. `story_source_policies.createdAt`（接收时的不可变来源凭据）
2. `story_copies.createdAt`（接收副本记录）
3. 该书最早一条 `biography_drafts.revision.savedAt`
4. `story.createdAt`
5. 仅在前四项均缺失时回退至 `current.revision.savedAt` 或 `story.updatedAt`

### 前端展示规则（`miniprogram/services/storyBooks.ts`）

| 场景 | 块下方一行小字（`selfLine`） | 详情栏头（`establishedText`） | 详情记录头（`headText`） |
|---|---|---|---|
| 有精确回执 | `今天 · 第 5 版 ›`（他人带称呼） | `建立于 12月24日 下午5:00` | `最初写下` / `<时间> · <操作> · 第 N 版` |
| 仅有上界（`timeBefore: true`） | `岱 · 26日之前 ›` | `建立于 12月26日 下午1:12 之前` | `最早可查记录 · 12月26日 下午1:12 之前 · 岱 · 已有内容` |
| 历史回执无 `added` 且非上界 | `妈妈 · 24日 ›`（无版号） | `建立时间未记录` | `最早可查记录 · <时间> · 妈妈 · 修改` |

后续用户对该上界段落进行真实编辑后，`latest` 转为精确修改时间；其 `earliestTimeBefore` 仍保留 `true`，明确区分“何时已有内容”与“何时做过修改”。
