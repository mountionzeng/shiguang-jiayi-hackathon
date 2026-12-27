import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { ARTICLE_LENGTHS } from "../miniprogram/services/memoryOrganizerService";
import { initialXiaoyiPanelData, pickArticleLength } from "../miniprogram/services/xiaoyiCompanion";

const read = (path: string) => readFileSync(resolve(path), "utf8");
const PAGES = ["interview", "archive", "book"] as const;
const PICKER = '<article-length-picker value="{{articleLength}}" bind:pick="pickArticleLength" />';

test("默认篇幅为 medium，选择回调只接受 short/medium/long", () => {
  let data: { articleLength?: string } = { ...initialXiaoyiPanelData() };
  const host = {
    setData(patch: Record<string, unknown>) {
      data = { ...data, ...patch };
    },
  };
  assert.equal(data.articleLength, "medium");

  pickArticleLength.call(host, { detail: { length: "long" } });
  assert.equal(data.articleLength, "long");
  pickArticleLength.call(host, { detail: { length: "short" } });
  assert.equal(data.articleLength, "short");

  pickArticleLength.call(host, { detail: { length: "bogus" } });
  pickArticleLength.call(host, { detail: {} });
  pickArticleLength.call(host, {});
  pickArticleLength.call(host, undefined);
  assert.equal(data.articleLength, "short", "非法或缺失档位不改动当前选择");
});

test("组件三档与 ARTICLE_LENGTHS 标签一致", () => {
  const component = read("miniprogram/components/article-length-picker/article-length-picker.ts");
  for (const [key, option] of Object.entries(ARTICLE_LENGTHS)) {
    assert.ok(component.includes(`key: "${key}", label: "${option.label}"`), `缺少档位 ${key}`);
  }
  const wxml = read("miniprogram/components/article-length-picker/article-length-picker.wxml");
  assert.ok(wxml.includes('bindtap="choose"'));
  assert.ok(wxml.includes("value === item.key ? 'is-active' : ''"));
  const json = JSON.parse(read("miniprogram/components/article-length-picker/article-length-picker.json"));
  assert.equal(json.component, true);
});

test("三页小忆面板与 archive 成文区都挂上档位选择并注册组件", () => {
  for (const page of PAGES) {
    const wxml = read(`miniprogram/pages/${page}/${page}.wxml`);
    assert.ok(wxml.includes(PICKER), `${page}.wxml 缺少档位选择`);
    const json = JSON.parse(read(`miniprogram/pages/${page}/${page}.json`));
    assert.equal(
      json.usingComponents["article-length-picker"],
      "/components/article-length-picker/article-length-picker",
      `${page}.json 未注册组件`,
    );
    const ts = read(`miniprogram/pages/${page}/${page}.ts`);
    assert.ok(ts.includes("pickArticleLength"), `${page}.ts 缺少选择回调`);
    assert.ok(ts.includes("articleLength: this.data.articleLength"), `${page}.ts 成文调用未透传档位`);
  }
  assert.equal(read("miniprogram/pages/archive/archive.wxml").split("<article-length-picker").length - 1, 2);
});

test("服务层把档位送进云端请求并按档位校验正文长度", () => {
  const service = read("miniprogram/services/memoryOrganizerService.ts");
  assert.match(service, /input\.articleLength \? \{ articleLength: input\.articleLength \} : \{\}/);
  assert.match(service, /parseCloudDraft\(response\.result, fallback, false,\s*\n\s*input\.articleLength \? ARTICLE_LENGTHS\[input\.articleLength\]\.chars : 500\)/);
  const companion = read("miniprogram/services/xiaoyiCompanion.ts");
  assert.match(companion, /articleLength: this\.data\.articleLength,/);
});
