import test from "node:test";
import assert from "node:assert/strict";

test("media shows the owner's export, keeps paused playback and falls back to cuts without changing collaboration", async () => {
  let page: any;
  let available = true, exportedAt = 10, signatures = 0;
  const ref = "story-web-52-" + "c".repeat(32);
  const actions: string[] = [];
  const opened: string[] = [];
  let canShare = true;
  let seek = -1;
  (globalThis as any).Page = (config: any) => {
    page = Object.assign(config, { setData(d: any) { Object.assign(config.data, d); } });
  };
  (globalThis as any).wx = {
    hideShareMenu() {},
    navigateTo({url}: {url: string}) { opened.push(url); },
    pageScrollTo() {},
    createVideoContext: () => ({seek: (s: number) => { seek = s; }}),
    getStorageSync() {},
    cloud: { callFunction: async ({data}: any) => {
      if (data.action === "mailboxBookFilm") {
        assert.equal(data.storyId, ref);
        actions.push("film");
        return { result: {
          film: { exportedAt, url: "https://example.invalid/film/" + (++signatures),
            shotRanges: [{shotNo:1,startMs:1000,endMs:4000},{shotNo:2,startMs:5000,endMs:9000}] },
          versions: [{createdAt: exportedAt, durationSec: 108, shotCount: 13}],
          capabilities: {canPlay: available, canShare},
        }};
      }
      const {op} = data.command;
      actions.push(op);
      if (op === "read") return {result: {status:"ok",title:"满城",chapters:[]}};
      assert.equal(op, "media");
      return {result:{status:"ok", version:478, cuts:[{id:"a", startMs:3300}], assets:[], cues:[
        {id:"b",startMs:5600,durationMs:1200,text:"第二句"},
        {id:"a",startMs:1500,durationMs:1800,text:"第一句"},
      ]}};
    }},
  };
  await import("../miniprogram/packages/web-mailbox/pages/workspace/index");
  page.onLoad({ref, section:"media"});
  await page.refresh();
  assert.equal(page.data.title, "满城");
  page.sendFilm();
  const path = "/packages/story-sharing/pages/send/index?storyId=" + ref + "&sourceView=film&exportedAt=";
  assert.deepEqual(opened, [path + 10]);
  assert.deepEqual(page.data.lines.map((l: any) => l.startMs), [1000,1500,5000,5600]);
  assert.equal(page.data.lines[1].cue, 1);
  page.filmTime({detail:{currentTime:5.6}});
  assert.equal(page.data.activeShot, 2);
  assert.equal(page.data.activeCue, 3);
  assert.equal(page.data.followId, "line-2");
  page.seekLine({currentTarget:{dataset:{index:1}}});
  assert.equal(seek, 1.5);
  assert.equal(page.data.activeCue, 1);
  assert.equal(page.data.followId, "line-0");
  page.filmTime({detail:{currentTime:4}});
  assert.equal(page.data.activeShot, -1);
  assert.equal(page.data.activeCue, -1);
  assert.equal(page.data.filmUrl, "https://example.invalid/film/1");
  page.filmStarted();
  await page.refresh(true);
  assert.equal(signatures, 1);
  page.filmTime({detail: {currentTime: 38}});
  page.play({currentTarget:{dataset:{file:{url:"https://example.invalid/cut"}}}});
  page.sendFilm();
  assert.equal(opened.length, 1);
  page.stop();
  assert.equal(page.data.resumeAt, 38);
  page.filmPaused();
  await page.refresh(true);
  assert.equal(signatures, 2);
  assert.equal(page.data.filmUrl, "https://example.invalid/film/1");
  exportedAt++;
  await page.refresh(true);
  assert.equal(page.data.filmUrl, "https://example.invalid/film/3");
  assert.equal(page.data.resumeAt, 0);
  page.sendFilm();
  assert.deepEqual(opened, [path + 10, path + 11]);
  canShare = false;
  await page.refresh(true);
  page.sendFilm();
  assert.equal(page.data.canSendFilm, false);
  assert.equal(opened.length, 2);
  available = false;
  await page.refresh(true);
  assert.equal(page.data.filmUrl, "");
  assert.equal(page.data.cuts[0].time, "0:03");
  assert.equal(page.data.timelineVersion, 478);
  assert.deepEqual([...new Set(actions)].sort(), ["film","media","read"]);
  page.onHide();
  page.sendFilm();
  assert.equal(opened.length, 2);
  assert.equal(page.data.filmUrl, "");
  page.onLoad({ref, section:"read"});
  actions.length = 0;
  await page.refresh();
  assert.deepEqual(actions, ["read"]);
});
