import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { boundedSourceId, createContribution, createContributionFromSegments } from "../miniprogram/domain/biography";

const nativeRequire = createRequire(resolve("tests/provenance-fields.test.ts"));
const read = (path: string) => readFileSync(resolve(path), "utf8");
const PROVENANCE = ["sourceArticleId", "sourceChapterId", "sourceBlockId"];

const baseInput = {
  authorMemberId: "owner",
  authorName: "我",
  relation: "自己",
  text: "那一年院子里的桂花开了。",
  visibility: "private" as const,
  scope: "personal" as const,
};

test("boundedSourceId 只保留安全、有界的稳定标识", () => {
  assert.equal(boundedSourceId("  story-mxqbu3ag-4az7qvly  "), "story-mxqbu3ag-4az7qvly");
  assert.equal(boundedSourceId("blk-123456-abc"), "blk-123456-abc");
  assert.equal(boundedSourceId("a".repeat(80)), "a".repeat(64));
  assert.equal(boundedSourceId("带 空 格 的 正 文"), undefined, "溯源字段不能装正文");
  assert.equal(boundedSourceId("<script>"), undefined);
  assert.equal(boundedSourceId(undefined), undefined);
  assert.equal(boundedSourceId(123), undefined);
});

test("createContribution 透传三个溯源字段，非法值按没有溯源处理", () => {
  const memory = createContribution({
    ...baseInput,
    sourceArticleId: "story-1",
    sourceChapterId: "ch-1",
    sourceBlockId: "blk-123-abc",
  });
  assert.equal(memory.sourceArticleId, "story-1");
  assert.equal(memory.sourceChapterId, "ch-1");
  assert.equal(memory.sourceBlockId, "blk-123-abc");

  const invalid = createContribution({ ...baseInput, sourceArticleId: "一段正文，不是 id", sourceBlockId: "x".repeat(90) });
  assert.equal(invalid.sourceArticleId, undefined);
  assert.equal(invalid.sourceChapterId, undefined);
  assert.equal(invalid.sourceBlockId, "x".repeat(64));
});

test("超 500 字切成一条多段记忆时溯源字段不丢", () => {
  const segments = ["第一段" + "桂".repeat(490), "第二段" + "花".repeat(490)];
  const memory = createContributionFromSegments(
    { ...baseInput, sourceArticleId: "story-1", sourceChapterId: "ch-1", sourceBlockId: "blk-9-z" },
    segments,
    "note",
  );
  assert.equal(memory.sourceArticleId, "story-1");
  assert.equal(memory.sourceChapterId, "ch-1");
  assert.equal(memory.sourceBlockId, "blk-9-z");
  assert.equal(memory.segments?.length, 2);
  assert.equal(memory.text.replace(/\s+/g, ""), segments.join("").replace(/\s+/g, ""));
});

test("云端 familyInvite normalizeContributionInput 接受并收紧溯源字段", () => {
  const core = nativeRequire("../cloudfunctions/familyInvite/core.js");
  const normalized = core.normalizeContributionInput({
    contribution: {
      id: "memory-123456-abcd",
      text: "那一年院子里的桂花开了。",
      sourceArticleId: "story-1",
      sourceChapterId: "ch-1",
      sourceBlockId: "blk-123-abc",
    },
  });
  assert.equal(normalized.sourceArticleId, "story-1");
  assert.equal(normalized.sourceChapterId, "ch-1");
  assert.equal(normalized.sourceBlockId, "blk-123-abc");

  const hostile = core.normalizeContributionInput({
    contribution: {
      id: "memory-123456-abcd",
      text: "那一年院子里的桂花开了。",
      sourceArticleId: "带 空 格 的 正 文",
      sourceChapterId: "<script>",
      sourceBlockId: "x".repeat(90),
    },
  });
  assert.equal(hostile.sourceArticleId, undefined);
  assert.equal(hostile.sourceChapterId, undefined);
  assert.equal(hostile.sourceBlockId, "x".repeat(64));
  // 既有约束不变：id 正则与 500 字限制不因加字段而放松。
  assert.throws(() => core.normalizeContributionInput({ contribution: { id: "bad", text: "内容" } }), /INVALID_MEMORY_ID/);
  assert.throws(() => core.normalizeContributionInput({ contribution: { id: "memory-1-abcd", text: "字".repeat(501) } }), /500/);
});

test("云端四处白名单都显式包含三个溯源字段", () => {
  const files: Array<[string, string]> = [
    ["cloudfunctions/storyBooks/flow.js", "contributionForClient"],
    ["cloudfunctions/familyInvite/index.js", "submitContribution baseData / loadRoom"],
    ["cloudfunctions/familyInvite/core.js", "normalizeContributionInput"],
    ["miniprogram/services/cloudRoomStorage.ts", "definedFields 两处写入"],
  ];
  for (const [path, label] of files) {
    const source = read(path);
    for (const field of PROVENANCE) {
      assert.ok(source.includes(field), `${label} (${path}) 必须写入 ${field}`);
    }
  }
  // 写入白名单是 source_records 与 memories 两处，不能只改一处。
  const storage = read("miniprogram/services/cloudRoomStorage.ts");
  for (const field of PROVENANCE) {
    const writes = storage.split(`${field}: contribution.${field}`).length - 1;
    assert.equal(writes, 2, `${field} 须同时出现在两处 definedFields`);
  }
  // 主读取路径 storyBooks 的 state 重建必须带字段，否则跨设备读不到溯源。
  const flow = read("cloudfunctions/storyBooks/flow.js");
  const clientBlock = flow.slice(flow.indexOf("const contributionForClient"), flow.indexOf("function createHandlers"));
  for (const field of PROVENANCE) assert.ok(clientBlock.includes(field), `contributionForClient 必须列 ${field}`);
});

test("线上基线修复 removedStoryTitles 在合流后保留", () => {
  const flow = read("cloudfunctions/storyBooks/flow.js");
  assert.ok(flow.includes("removedStoryTitles"), "轮 B 以上线下载版为基线，不能覆盖掉线上修复");
  assert.ok(flow.includes("...removedStoryTitles"));
});
