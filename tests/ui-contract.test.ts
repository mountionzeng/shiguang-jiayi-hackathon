import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const switcherMarkup = readFileSync(
  resolve(
    process.cwd(),
    "miniprogram/components/story-switcher/story-switcher.wxml",
  ),
  "utf8",
);
const homeMarkup = readFileSync(
  resolve(process.cwd(), "miniprogram/pages/index/index.wxml"),
  "utf8",
);
const coverMarkup = readFileSync(
  resolve(process.cwd(), "miniprogram/pages/story-cover/story-cover.wxml"),
  "utf8",
);
const socialMarkup = readFileSync(
  resolve(
    process.cwd(),
    "miniprogram/packages/story-sharing/pages/social/index.wxml",
  ),
  "utf8",
);
const homeStyles = readFileSync(
  resolve(process.cwd(), "miniprogram/pages/index/index.wxss"),
  "utf8",
);
const switcherStyles = readFileSync(
  resolve(process.cwd(), "miniprogram/components/story-switcher/story-switcher.wxss"),
  "utf8",
);

test("transparent story tabs never use WeChat's native pressed or disabled paint", () => {
  const entrances = switcherMarkup.match(
    /<button[\s\S]*?class="story-tab[\s\S]*?<\/button>/g,
  );

  assert.equal(entrances?.length, 3);
  entrances?.forEach((entrance) => {
    assert.match(entrance, /hover-class="none"/);
    assert.doesNotMatch(entrance, /\sdisabled=/);
  });
});

test("capture options keep both note and memoir illustrations as real assets", () => {
  assert.match(
    switcherMarkup,
    /class="capture-art capture-art-note"[\s\S]*src="\/assets\/illustrations\/capture-note-paper\.png"[\s\S]*mode="aspectFit"/,
  );
  assert.match(
    switcherMarkup,
    /class="capture-art capture-art-memoir"[\s\S]*src="\/assets\/illustrations\/capture-memoir-book\.png"[\s\S]*mode="aspectFit"/,
  );
  const memoirStyle = switcherStyles.match(/\.capture-art-memoir\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.doesNotMatch(memoirStyle, /background:/);
});

test("custom book covers use a generated book image while keeping the printed text layer separate", () => {
  const cover = readFileSync("miniprogram/templates/story-book-cover.wxml", "utf8");
  assert.match(homeMarkup, /<import src="..\/..\/templates\/story-book-cover.wxml"/);
  assert.match(cover, /class="book-cover-picture" wx:if="\{\{item.bookArtUrl\}\}"/);
  assert.match(cover, /class="book-cover-picture-art"[\s\S]*src="\{\{item.bookArtUrl\}\}"[\s\S]*mode="scaleToFill"/);
  assert.doesNotMatch(homeMarkup, /class="book-cover-frame/);
  assert.match(cover, /wx:else[\s\S]*class="ancient-book-art"[\s\S]*story-book-cover\.png[\s\S]*mode="aspectFill"/);
  assert.doesNotMatch(homeMarkup, /book-cover-dominant|book-cover-paper-texture|book-cover-material|book-cover-material-color|book-cover-picture-wash|book-cover-edge-mask|ancient-book-art-overlay|story-book-spine|story-switcher-book-edges|capture-memoir-book|story-book-cover-paper-texture\.png|onBookCoverLoad/);
  assert.match(cover, /class="book-cover-copy \{\{item.bookArtUrl \|\| item.sharedCoverUrl \? 'book-cover-copy-printed' : ''\}\}"/);
  assert.match(cover, /<text class="book-kicker typewriter">拾 光 录<\/text>/);
  assert.match(cover, /<view class="book-title typewriter">\{\{item.title\}\}<\/view>/);
  const tools = cover.split('<template name="story-book-tools">')[1];
  assert.match(homeMarkup, /<template is="story-book-tools" data="{{item, video: item.storyId}}"/);
  assert.deepEqual([...tools.matchAll(/<text class="book-stat-label">([^<]*)<\/text>/g)].map(match => match[1]),
    ["段记忆", "章节", "人物", "图像", "视频"]);
  const book = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  assert.match(book, /<template is="story-book-tools" data="{{item: mailboxCover, video: true, readOnly: true}}"/);
  assert.doesNotMatch(book, /看视频 ›|封面左滑也可打开/);
  assert.match(
    coverMarkup,
    /<image class="cover-art"[^>]*mode="aspectFill"/,
  );
  assert.match(
    socialMarkup,
    /<image class="cover"[^>]*mode="\{\{coverUrl \? 'aspectFill' : 'aspectFit'\}\}"/,
  );
});

test("the film page exposes version switching and one-shot editing controls", () => {
  const book = readFileSync("miniprogram/pages/book/book.wxml", "utf8");
  const styles = readFileSync("miniprogram/pages/book/book.wxss", "utf8");
  assert.match(book, /bindtap="selectBookFilmVersion"/);
  assert.match(book, /data-exported-at="\{\{item\.createdAt\}\}"/);
  assert.match(book, /bindtap="selectFilmShot"/);
  for (const field of ["scriptText", "dialogue", "videoPrompt", "promptDraft", "sound"])
    assert.match(book, new RegExp(`data-field="${field}"`));
  assert.match(book, /bindtap="updateFilm"/);
  assert.match(book, /disabled="\{\{editBusy \|\| !editDirty \|\| updateRunning\}\}"/);
  assert.match(book, /bindtap="retryFilmUpdate"/);
  assert.match(book, /bindtap="generateBookFilm"/);
  assert.match(book, /canGenerate: bookFilmCanGenerate/);
  assert.match(book, /updateStage/);
  assert.match(book, /versions: bookFilmVersions/);
  assert.match(book, /draft: bookFilmDraft/);
  assert.match(styles, /\.film-textarea\s*\{/);
  assert.match(styles, /\.film-version-current\s*\{/);
});

test("home renders friend letters before the daily question only when letters exist", () => {
  const lettersIndex = homeMarkup.indexOf('wx:if="{{friendLetters.length}}" class="friend-letters"');
  const recommendedIndex = homeMarkup.indexOf('<view class="recommended"');
  assert.ok(lettersIndex >= 0, "friend-letters block keeps wx:if condition");
  assert.ok(recommendedIndex >= 0, "recommended block exists");
  assert.ok(lettersIndex < recommendedIndex, "friend-letters appears before daily question");
});

test("home book cover overlays reuse the hand-torn Xuan paper asset with cover-adaptive pastel tint and strong edge fade", () => {
  const cover = readFileSync("miniprogram/templates/story-book-cover.wxml", "utf8");
  const coverStyles = readFileSync("miniprogram/styles/story-book-cover.wxss", "utf8");
  const tintLayers = cover.match(/class="book-label-tint"/g) || [];
  assert.equal(tintLayers.length, 2);
  const labelImages = cover.match(/class="book-label-paper"[^>]*\/>/g) || [];
  assert.equal(labelImages.length, 2);
  for (const tag of labelImages) {
    assert.match(tag, /src="\/assets\/illustrations\/capture-xuanpaper-sheet\.png"/);
    assert.doesNotMatch(tag, /home-paper\.jpg/);
  }
  const tintStyle = coverStyles.match(/\.book-label-tint\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(tintStyle, /backdrop-filter:\s*blur\([^;]*saturate\(/);
  assert.match(tintStyle, /mask-image:\s*radial-gradient\(/);

  const labelStyle = coverStyles.match(/\.book-label-paper\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.doesNotMatch(labelStyle, /clip-path:/);
  assert.match(labelStyle, /border-radius:\s*0;/);
  assert.match(labelStyle, /sepia\(/);
  const opacity = Number(labelStyle.match(/opacity:\s*(0\.\d+)/)?.[1]);
  assert.ok(opacity > 0 && opacity <= 0.65, `expected softer opacity <= 0.65, got ${opacity}`);
  assert.match(labelStyle, /mask-image:/);
  assert.match(labelStyle, /0\.14\)\s*100%/);

  const toolsLabelStyle = coverStyles.match(/\.book-actions \.book-label-paper\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(toolsLabelStyle, /mask-image:/);
  assert.match(toolsLabelStyle, /0\.12\)\s*100%/);
});

test("capture chooser uses hand-torn Xuan paper asset with nuanced translucency, boxless center-unfolding books, and zero new buttons", () => {
  assert.match(switcherMarkup, /class="capture-panel" catchtap="keepChooserOpen"/);
  assert.match(switcherMarkup, /class="capture-paper-texture"[\s\S]*src="\/assets\/illustrations\/capture-xuanpaper-sheet\.png"/);
  const sheetPath = resolve(process.cwd(), "miniprogram/assets/illustrations/capture-xuanpaper-sheet.png");
  const sheetBytes = readFileSync(sheetPath);
  assert.equal(sheetBytes.subarray(1, 4).toString("ascii"), "PNG");
  assert.ok(statSync(sheetPath).size <= 65 * 1024, `expected <= 65 KB, got ${statSync(sheetPath).size}`);

  assert.match(switcherMarkup, /记下当下的想法，或翻开过往的记忆接着写/);
  assert.match(switcherMarkup, /class="capture-book-title capture-book-title-note typewriter">随手记</);
  assert.match(switcherMarkup, /class="capture-book-title capture-book-title-memoir typewriter">回忆录</);
  assert.match(switcherMarkup, /class="capture-choice-role">记当下想法</);
  assert.match(switcherMarkup, /class="capture-choice-role">汇集往日记忆</);
  assert.equal((switcherMarkup.match(/<button\b/g) || []).length, 7);

  const maskStyle = switcherStyles.match(/\.capture-mask\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(maskStyle, /backdrop-filter:\s*blur\(/);
  const panelStyle = switcherStyles.match(/\.capture-panel\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(panelStyle, /background:\s*transparent;/);
  assert.doesNotMatch(panelStyle, /border-radius:/);
  assert.doesNotMatch(panelStyle, /clip-path:/);

  const paperStyle = switcherStyles.match(/\.capture-paper-texture\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(paperStyle, /opacity:\s*0\.\d+;/);
  assert.match(paperStyle, /mask-image:/);

  const choiceStyle = switcherStyles.match(/\.capture-options \.capture-choice\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(choiceStyle, /border:\s*0;/);
  assert.match(choiceStyle, /border-radius:\s*0;/);
  assert.match(choiceStyle, /background:\s*transparent;/);

  const roleStyle = switcherStyles.match(/\.capture-choice-role\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.doesNotMatch(roleStyle, /border-radius:/);
  assert.doesNotMatch(roleStyle, /background:/);

  assert.match(switcherStyles, /@keyframes capture-note-unfold/);
  assert.match(switcherStyles, /@keyframes capture-memoir-unfold/);
});
