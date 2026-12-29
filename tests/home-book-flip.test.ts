import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(path, "utf8");

test("首页翻书动画具备真 3D 透视、无白边内页与书脊对齐轴心", () => {
  const indexWxml = read("miniprogram/pages/index/index.wxml");
  const indexWxss = read("miniprogram/pages/index/index.wxss");
  const coverWxss = read("miniprogram/styles/story-book-cover.wxss");

  const openKf = indexWxss.match(/@keyframes book-cover-open\s*\{[\s\S]*?\n\}/)?.[0] || "";
  assert.ok(openKf.includes("perspective("), "book-cover-open 应自带 perspective() 避免被 swiper 拍平");
  assert.ok(openKf.includes("rotateY("), "book-cover-open 应使用 rotateY 翻开封面");
  assert.ok(!openKf.includes("translateX("), "不再整体左移导致裁切");
  assert.ok(!openKf.includes("scale(1.04)"), "不再放大超出内页高度");

  const leafRule = coverWxss.match(/\.book-cover-leaf\s*\{[^}]*\}/)?.[0] || "";
  assert.ok(leafRule.includes("transform-origin: 10.5% 50%"), "翻转轴心对齐实际线装书脊缝");
  assert.ok(leafRule.includes("backface-visibility: hidden"), "背面隐藏避免翻转穿帮");

  const underRule = coverWxss.match(/\.book-pages-under\s*\{[^}]*\}/)?.[0] || "";
  assert.ok(underRule.includes("opacity: 0"), "静止态隐藏内页避免漏出白边");
  assert.ok(!underRule.includes("rotate(1.4deg)"), "静止态不再歪斜露出白角");
  assert.ok(!underRule.includes("#fffdf5"), "不再使用刺眼亮白色内页");

  const swiperRule = indexWxss.match(/\.book-swiper\s*\{[^}]*\}/)?.[0] || "";
  assert.ok(swiperRule.includes("width: 100%"), "swiper 铺满宽度避免翻开时被左右裁切");
  assert.ok(swiperRule.includes("height: 850rpx"), "保留既有书封容器高度");

  assert.ok(indexWxml.includes("book-slide-opening"), "翻书时应给当前卡片挂 book-slide-opening 状态");
  assert.ok(coverWxss.includes(".book-slide-opening .book-actions"), "翻书时淡出封面底栏入口");
  assert.ok(indexWxss.includes(".book-slide-opening .book-source-update"), "翻书时淡出好友更新角标");
});

test("openMemoryArchive 先跳转再复位 bookOpening，避免跳转前瞬间合上闪烁", () => {
  const indexTs = read("miniprogram/pages/index/index.ts");
  const body = indexTs.slice(indexTs.indexOf("openMemoryArchive()"), indexTs.indexOf("openCoverVideo("));
  const navAt = body.indexOf("this.openStoryChapters()");
  const resetAt = body.indexOf("bookOpening: false");
  assert.ok(navAt > 0 && resetAt > navAt, "应先调用 openStoryChapters 再延迟复位 bookOpening");
});
