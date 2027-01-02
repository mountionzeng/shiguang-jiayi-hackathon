import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildFilmReadingView,
  filmPlayerHeightPx,
  splitFilmDialogueAndDetail,
  type BookFilm,
  type FilmDraft,
} from "../miniprogram/services/bookFilm";

test("filmPlayerHeightPx adapts video height to full width across aspect ratios", () => {
  assert.equal(filmPlayerHeightPx(1080, 1080, 390, 844), 390);
  assert.equal(filmPlayerHeightPx(1920, 1080, 390, 844), 219);
  assert.equal(filmPlayerHeightPx(1080, 1920, 390, 844), 608);
  assert.equal(filmPlayerHeightPx(0, 1080, 390, 844), 0);
  assert.equal(filmPlayerHeightPx(1080, Number.NaN, 390, 844), 0);
  assert.equal(filmPlayerHeightPx(1080, 1080, 0, 844), 0);
});

test("splitFilmDialogueAndDetail separates spoken lines from scene description without duplicating", () => {
  const plain = [
    "黄昏的满城县城外，野战阵地。",
    "台词：日本宣布投降已经一个月了。",
    "画面切至日伪军加固城防的剪影。",
  ].join("\n");
  assert.deepEqual(splitFilmDialogueAndDetail(plain), {
    dialogue: "日本宣布投降已经一个月了。",
    detail: "黄昏的满城县城外，野战阵地。\n画面切至日伪军加固城防的剪影。",
  });

  const labelOnly = [
    "第 1 镜",
    "台词 | 第 2 秒开口",
    "一封通牒送到，被城头挥手挡了回来。",
  ].join("\n");
  assert.deepEqual(splitFilmDialogueAndDetail(labelOnly), {
    dialogue: "第 2 秒开口",
    detail: "第 1 镜\n一封通牒送到，被城头挥手挡了回来。",
  });

  const headerLine = [
    "画面：城门晨光。",
    "画外音（王育华回忆口吻）：",
    "驻满城的日伪军本应缴械。",
  ].join("\n");
  assert.deepEqual(splitFilmDialogueAndDetail(headerLine), {
    dialogue: "驻满城的日伪军本应缴械。",
    detail: "画面：城门晨光。",
  });
});

test("buildFilmReadingView prioritizes active dialogue before detailed shot content", () => {
  const draft: FilmDraft = {
    storyId: 127,
    filmCreatedAt: 100,
    storyRevision: 2,
    shots: [
      {
        shotId: "s1",
        shotNo: 1,
        title: "马停了",
        scriptText: "清晨，通讯员骑马赶向城门。",
        videoPrompt: "",
        promptDraft: "",
        dialogue: "日本宣布投降已经一个月了。",
        subtitle: "日本宣布投降，已经一个月了。",
        sound: "",
        startMs: 0,
        endMs: 3000,
      },
      {
        shotId: "s2",
        shotNo: 2,
        title: "城头的手",
        scriptText: "伪军抬手摆手拒绝。\n台词：守军一直拒降。",
        videoPrompt: "",
        promptDraft: "",
        dialogue: "",
        sound: "",
        startMs: 3000,
        endMs: 6000,
      },
    ],
  };
  const view = buildFilmReadingView(null, draft, { shotNo: 1, startMs: 0, endMs: 3000 });
  assert.deepEqual(view.activeDialogue, { shotNo: 1, text: "日本宣布投降，已经一个月了。" });
  assert.deepEqual(view.dialogueLines, [
    { key: "s1", shotNo: 1, text: "日本宣布投降，已经一个月了。" },
    { key: "s2", shotNo: 2, text: "守军一直拒降。" },
  ]);
  assert.equal(view.detailSections.length, 2);
  assert.equal(view.detailSections[0].title, "第 1 镜 · 马停了");
  assert.equal(view.detailSections[1].detail, "伪军抬手摆手拒绝。");

  const forwardedFilm: BookFilm = {
    url: "https://example.test/mancheng.mp4",
    storyboard: [
      {
        title: "第 3 镜",
        text: "黄昏城外阵地。\n台词：满城的城门前，通牒被挡了回来。",
      },
    ],
  };
  const forwardedView = buildFilmReadingView(forwardedFilm, null, { shotNo: 3, startMs: 0, endMs: 4000 });
  assert.deepEqual(forwardedView.activeDialogue, { shotNo: 3, text: "满城的城门前，通牒被挡了回来。" });
  assert.equal(forwardedView.dialogueLines[0].text, "满城的城门前，通牒被挡了回来。");
  assert.equal(forwardedView.detailSections[0].detail, "黄昏城外阵地。");
});

test("book-film template renders full-width video, dialogue before details, and adds zero buttons", () => {
  const wxml = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  const start = wxml.indexOf('<template name="book-film">');
  const end = wxml.indexOf("</template>", start);
  assert.ok(start >= 0 && end > start);
  const template = wxml.slice(start, end);

  assert.match(template, /bindloadedmetadata="onBookFilmMeta"/);
  assert.match(template, /style="\{\{videoHeight \? 'height:' \+ videoHeight \+ 'px;' : ''\}\}"/);

  const videoPos = template.indexOf('<video id="book-film-player"');
  const versionsPos = template.indexOf('class="film-versions"');
  const dialoguePos = template.indexOf('class="film-shot film-dialogue-card"');
  const detailPos = template.indexOf("具体内容");
  assert.ok(videoPos >= 0 && versionsPos > videoPos && dialoguePos > versionsPos && detailPos > dialoguePos);

  const buttonCount = (template.match(/<button\b/g) || []).length;
  assert.equal(buttonCount, 7, `book-film button count must remain 7, got ${buttonCount}`);
});
