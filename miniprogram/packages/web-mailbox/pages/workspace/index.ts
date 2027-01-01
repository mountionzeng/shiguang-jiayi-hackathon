import { ownedBookVideoPath, readBookFilmState, type FilmShot, type PeerFilm } from "../../../../services/bookFilm";
import { sendCardPath } from "../../../../services/bookSend";
import { storySharing } from "../../../../services/storySharing";
import { friendlyWebError } from "../../../../services/webShelf";
type Chapter = { scope?: string; id: number; title: string; version: number };
type Clip = {
  shot?: number;
  id: string;
  kind: string;
  label?: string;
  revision?: string;
  url?: string;
  startMs?: number;
  durationMs?: number;
  change?: string;
  sourceStart?: number;
  sourceEnd?: number;
  // 网页侧按事实算好的改动摘要与可执行性；缺省时保持原有显示，不凭空禁用。
  summary?: string;
  canPreview?: boolean;
  canAdopt?: boolean;
  adoptUnavailableReason?: string;
};
type Cue = {
  durationMs?: number;
  readOnly?: boolean;
  id: string;
  text: string;
  startMs: number;
  textRevision: number;
};
type Letter = {
  entryId: string;
  threadId: string;
  authorName: string;
  seen: boolean;
  joined: boolean;
  // 网页侧已经算好「谁改了什么」；缺省时列表回落到加入/修改两句话。
  summary?: string;
  contentTypes?: Array<"text" | "video" | "subtitle" | "audio" | "image">;
};
type Review = Chapter & {
  before: string;
  after: string;
  mine?: string;
  removed: boolean;
};
/** 好友镜头对照：B 端 describe() 逐镜给出的事实字段，不复制网页那套复杂时间线。 */
type ReviewShot = { number: number; start: number; duration: number; included?: boolean; change?: boolean };
type ReviewTimeline = { mine: ReviewShot[]; friend: ReviewShot[]; removed: number[] };
/**
 * 把镜头变化翻成几句人话，沿用「小程序文字回信」那种逐条读的形式。
 * 只报事实算得出来的：新增、删除、缩短/加长、移动；算不出来的不猜。
 */
function timelineLines(timeline?: ReviewTimeline): string[] {
  if (!timeline) return [];
  const mine = Array.isArray(timeline.mine) ? timeline.mine : [];
  const friend = Array.isArray(timeline.friend) ? timeline.friend : [];
  const removed = Array.isArray(timeline.removed) ? timeline.removed : [];
  const byNumber = new Map(mine.map(shot => [shot.number, shot]));
  const lines: string[] = [];
  for (const number of [...new Set(removed)].sort((a, b) => a - b))
    lines.push(`删掉了第 ${number} 镜`);
  for (const shot of friend) {
    if (shot?.change !== true) continue;
    const earlier = byNumber.get(shot.number);
    if (!earlier) { lines.push(`新增了第 ${shot.number} 镜`); continue; }
    const shorter = shot.duration < earlier.duration - 0.05;
    const longer = shot.duration > earlier.duration + 0.05;
    if (shorter || longer) { lines.push(`${shorter ? '缩短了' : '加长了'}第 ${shot.number} 镜`); continue; }
    if (Math.abs(shot.start - earlier.start) > 0.05) { lines.push(`移动了第 ${shot.number} 镜`); continue; }
    lines.push(`调整了第 ${shot.number} 镜`);
  }
  return lines.slice(0, 12);
}
type Track = { id: string; authorName: string; assets: Clip[]; clips: Clip[] };
type Preference = {
  scopeKind?: string;
  threadId: string;
  authorName: string;
  push: boolean;
  receive: boolean;
};
type Result = {
  unread?: boolean;
  preferences: Preference[];
  scope?: string;
  shots: {
    shotNo: number;
    title: string;
    scriptText: string;
    dialogue: string;
  }[];
  status: string;
  title: string;
  version: number;
  text: string;
  chapters: Chapter[];
  assets: Clip[];
  cuts: Clip[];
  cues: Cue[];
  letters: Letter[];
  tracks: Track[];
  // review 回执里可选的镜头对照；旧服务端没有这一项时界面不显示。
  timeline?: ReviewTimeline;
};
type Tap = {
  currentTarget: {
    dataset: { index: number; file?: Clip; thread?: string };
  };
};
type Draft = {
  scope?: string;
  version: number;
  text: string;
  original: string;
  revision?: number;
};
const clock = (ms = 0) =>
  Math.floor(ms / 60000) +
  ":" +
  String(Math.floor(ms / 1000) % 60).padStart(2, "0");
const timed = <T extends { startMs?: number }>(item: T) => ({
  ...item,
  time: clock(item.startMs),
});
// The update service returns one latest letter and one track per active relationship.
const contentTypeLabels: Record<string, string> = {
  text: "正文", video: "视频", subtitle: "字幕", audio: "声音", image: "图片",
};
// 网页侧把每段改动算好了摘要（例如「缩短了第 2 镜」）；没给才回落到镜号。
const clipLabel = (clip: Clip) =>
  clip.summary || clip.label ||
  (clip.shot ? "第 " + clip.shot + " 镜" : "");
function peopleFor(r: Result) {
  const letters = new Map(r.letters.map(letter => [letter.threadId, letter]));
  const tracks = new Map(r.tracks.map(track => [track.id, track]));
  return (r.preferences ?? []).map(person => {
    const track = tracks.get(person.threadId);
    const letter = letters.get(person.threadId) ?? null;
    return {
      ...person,
      letter: letter && {
        ...letter,
        // 「谁改了什么」优先用网页侧的事实摘要，没给才回落到加入/修改两句话。
        line: letter.summary || (letter.joined ? "加入共创" : "正文修改"),
        types: person.scopeKind === "films" ? "" :
          (letter.contentTypes || []).map(kind => contentTypeLabels[kind]).filter(Boolean).join("、"),
      },
      clips: (track?.clips ?? []).map(clip => ({
        ...timed(clip),
        label: clipLabel(clip),
        // 能不能预览/采用以服务端为准；字段缺省时保持原行为，不凭空禁用。
        url: clip.canPreview === false ? "" : clip.url,
        adoptable: clip.canAdopt !== false,
        adoptNote: clip.canAdopt === false ? (clip.adoptUnavailableReason || "这段暂不能在手机上采用。") : "",
      })),
      assets: track?.assets ?? [],
    };
  });
}
type Line = { startMs: number; endMs: number; time: string; text: string; shot: number; cue: number };

// Exported shot positions take priority over the editable timeline. Keep cue indexes
// from the server so sorting the display never changes the target of an edit.
function filmLines(r: Result, ranges: FilmShot[] = [], duration?: number) {
  const titles = new Map(r.shots?.map(s => [s.shotNo, s.title]));
  const shots: Line[] = (ranges.length ? ranges : r.cuts.map(c => ({
    shotNo: c.shot ?? 0, startMs: c.startMs ?? 0,
    endMs: (c.startMs ?? 0) + (c.durationMs ?? 0), description: "",
  }))).map(s => ({
    startMs: s.startMs, endMs: s.endMs, time: clock(s.startMs), shot: s.shotNo,
    text: s.description || titles.get(s.shotNo) || "", cue: -1,
  }));
  const cues = r.cues.map((c, cue) => ({
    startMs: c.startMs, endMs: c.durationMs ? c.startMs + c.durationMs : 0,
    time: clock(c.startMs), text: c.text, cue, shot: 0,
  }));
  return shots.concat(cues).filter(l => !duration || l.startMs < duration * 1000)
    .sort((a,b) => a.startMs - b.startMs)
    .map((line, key) => ({ ...line, key }));
}

function positionAt(lines: Line[], seconds: number) {
  const ms = Math.round(seconds * 1000);
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= ms) lo = mid + 1;
    else hi = mid;
  }
  let shot = -1, cue = -1;
  for (let i = lo - 1; i >= 0 && (shot < 0 || cue < 0); i--) {
    if (lines[i].cue < 0 && shot < 0) shot = i;
    if (lines[i].cue >= 0 && cue < 0) cue = i;
  }
  const active = (i: number) => i >= 0 && (!lines[i].endMs || lines[i].endMs > ms) ? i : -1;
  const activeCue = active(cue);
  // A long cue must not pin the scroll position above later cuts.
  const anchor = activeCue >= 0 ? Math.max(lo - 3, Math.min(activeCue, lo - 2)) : lo - 2;
  return { activeShot: active(shot), activeCue, followId: "line-" + Math.max(0, anchor) };
}
const notice: Record<string, string> = {
  unlinked: "当前微信未关联这个网页账号。",
  disabled: "书稿暂未开放。",
  layout: "这次修改会影响图片或排版，请在电脑上调整。草稿已保留。",
  conflict: "另一端已经更新。已保留你的草稿，请对照新版后再保存。",
  rejected: "内容未通过检查，草稿已保留。",
  invalid: "暂时无法保存这次改动。",
};
Page({
  data: {
    unread: false,
    loaded: false,
    section: "read",
    title: "",
    busy: false,
    notice: "",
    chapters: [] as Chapter[],
    chapterId: -1,
    scope: "",
    filmPages: [] as {title: string; text: string}[],
    filmLength: "",
    shots: [] as Result["shots"],
    body: "",
    version: 0,
    editing: false,
    draft: "",
    conflict: false,
    latest: "",
    cueId: "",
    assets: [] as Clip[],
    cuts: [] as Clip[],
    cues: [] as Cue[],
    timelineVersion: 0,
    filmUrl: "",
    authorFilmUrl: "",
    authorFilmNotice: "",
    peerFilms: [] as PeerFilm[],
    activePeerClipId: "",
    canSendFilm: false,
    lines: [] as ReturnType<typeof filmLines>,
    ...positionAt([], 0),
    resumeAt: 0,
    filmEndMs: 0,
    filmNotice: "",
    player: null as Clip | null,
    people: [] as ReturnType<typeof peopleFor>,
    accessId: "",
    accessNote: "",
    entryId: "",
    review: [] as Review[],
    reviewShots: [] as string[],
  },
  ref: "",
  epoch: 0,
  visible: false,
  playingFilm: false,
  filmPosition: 0,
  exportTime: 0,
  urlTime: 0,
  timer: undefined as ReturnType<typeof setInterval> | undefined,
  edit: null as Draft | null,
  sound: null as WechatMiniprogram.InnerAudioContext | null,
  editOnOpen: false,
  onLoad(q: { ref?: string; section?: string; chapterId?: string }) {
    wx.hideShareMenu();
    this.editOnOpen = q.section === "read" && /^\d+$/.test(q.chapterId ?? "");
    wx.setNavigationBarTitle?.({title: q.section === "media" ? "视频" : q.section === "updates" ? "修改与采用" : "章节"});
    if (/^story-web-[1-9]\d*-[a-f0-9]{32}$/.test(q.ref || ""))
      this.ref = q.ref!;
    this.setData({
      chapterId: /^\d+$/.test(q.chapterId ?? "") ? Number(q.chapterId) : -1,
      section:
        q.section === "media" || q.section === "updates" ? q.section : "read",
    });
  },
  onShow() {
    this.visible = true;
    if (!this.data.busy) void this.refresh();
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (
        !this.data.busy &&
        !this.data.editing &&
        !this.data.entryId &&
        !this.data.player && !this.playingFilm
      ) {
        void this.refresh(this.data.loaded);
      }
    }, 10000);
  },
  onHide() {
    this.visible = false;
    this.epoch++;
    clearInterval(this.timer);
    this.stop();
    this.clearView();
  },
  clearView() {
    this.playingFilm = false;
    this.exportTime = 0;
    this.filmPosition = 0;
    this.edit = null;
    this.setData({
      loaded: false,
      filmUrl: "",
      canSendFilm: false,
      lines: [],
      ...positionAt([], 0),
      resumeAt: 0,
      filmEndMs: 0,
      filmNotice: "",
      unread: false,
      conflict: false,
      cueId: "",
      editing: false,
      body: "",
      title: "",
      draft: "",
      latest: "",
      scope: "",
      chapters: [],
      cues: [],
      assets: [],
      cuts: [],
      filmPages: [],
      filmLength: "",
      shots: [],
      people: [],
      accessId: "",
      accessNote: "",
      review: [],
      reviewShots: [],
      entryId: "",
      notice: "",
    });
  },
  onUnload() {
    this.onHide();
  },
  async onPullDownRefresh() {
    try {
      await this.refresh();
    } finally {
      wx.stopPullDownRefresh();
    }
  },
  async request(op: string, fields: Record<string, unknown> = {}) {
    if (!this.ref) throw new Error("故事地址无效。");
    const response = await wx.cloud.callFunction({
      name: "drinkingTimeBridge",
      data: {
        action: "mailboxWorkspace",
        command: { op, ref: this.ref, ...fields },
      },
    });
    const value = response.result as Result;
    if (value?.status !== "ok")
      throw new Error(notice[value?.status] || "暂未同步，请下拉重试。");
    return value;
  },
  async refresh(quiet = false, requestedId?: number) {
    const chapterId = requestedId ?? this.data.chapterId;
    if (this.data.editing || this.data.busy || this.playingFilm) return;
    const seq = ++this.epoch;
    const section = this.data.section;
    if (!quiet) this.setData({ notice: "", loaded: false });
    try {
      const film = section === "media" ? readBookFilmState(this.ref).catch(() => null) : null;
      const info = section !== "read" && !this.data.title
        ? this.request("read").catch(() => null) : null;
      const r = await this.request(section);
      if (seq !== this.epoch) return;
      this.setData({ notice: "" });
      if (section === "read") {
        const active =
          chapterId < 0 ? r.chapters[0] : r.chapters.find(c => c.id === chapterId);
        if (chapterId >= 0 && !active) throw new Error("章节已变更，请返回目录重新选择。");
        if (!active) {
          this.setData({
            loaded: true,
            chapters: [],
            title: r.title,
            chapterId: -1,
            body: "",
          });
          return;
        }
        if (
          quiet &&
          active.id === this.data.chapterId &&
          active.version === this.data.version &&
          (active.scope ?? "") === this.data.scope
        ) {
          this.setData({ title: r.title, chapters: r.chapters });
          return;
        }
        const detail = await this.request("chapter", { chapterId: active.id });
        if (seq !== this.epoch) return;
        this.setData({
          loaded: true,
          title: r.title,
          chapters: r.chapters,
          chapterId: active.id,
          body: detail.text,
          scope: detail.scope ?? "",
          version: detail.version,
        });
        this.restore("");
        if (this.editOnOpen) {
          this.editOnOpen = false;
          this.begin({currentTarget:{dataset:{index:0}}});
        }
      } else if (section === "media") {
        const [state, story] = await Promise.all([film, info]);
        if (seq !== this.epoch || this.playingFilm) return;
        const current = state?.capabilities.canPlay ? state.film : null;
        const duration = state?.versions.find(v => v.createdAt === current?.exportedAt)?.durationSec;
        // A fresh signature on the same export must not reset a paused player.
        const keep = quiet && current?.exportedAt && this.exportTime === current.exportedAt &&
          this.data.filmUrl && Date.now() - this.urlTime < 15 * 60_000;
        if (!current?.exportedAt || this.exportTime !== current.exportedAt) this.filmPosition = 0;
        this.exportTime = current?.exportedAt ?? 0;
        if (!keep) this.urlTime = Date.now();
        const nextFilmUrl = keep ? this.data.filmUrl : current?.url ?? "";
        const nextFilmNotice = !state ? "成片读取失败，请下拉重试。" : current ? "" : "还没有可播放的成片。";
        const peerFilms = state?.peerFilms ?? [];
        const activePeer = this.data.activePeerClipId
          ? peerFilms.find(item => item.clipId === this.data.activePeerClipId) : undefined;
        const lines = current ? filmLines(r, current.shotRanges, duration) : [];
        this.setData({
          lines,
          ...positionAt(lines, this.filmPosition),
          loaded: true,
          title: story?.title || this.data.title,
          authorFilmUrl: nextFilmUrl,
          authorFilmNotice: nextFilmNotice,
          peerFilms,
          activePeerClipId: activePeer ? activePeer.clipId : "",
          filmUrl: activePeer ? activePeer.url : nextFilmUrl,
          canSendFilm: Boolean(current?.exportedAt && state?.capabilities.canShare),
          resumeAt: activePeer ? 0 : this.filmPosition,
          filmEndMs: duration && r.cues.some(c => c.startMs >= duration * 1000) ? duration * 1000 : 0,
          filmNotice: activePeer
            ? `${activePeer.authorName} · ${activePeer.durationLabel}${activePeer.note ? " · " + activePeer.note : ""} · 好友回传 · 未采用前原片与原稿不变`
            : nextFilmNotice,
          filmPages: current?.storyboard ?? [],
          filmLength: duration ? clock(duration * 1000) : "",
          shots: r.shots ?? [],
          assets: r.assets,
          cuts: r.cuts.map(timed),
          cues: r.cues.map(timed),
          timelineVersion: r.version,
        });
        for (const cue of r.cues) if (this.restore(cue.id)) break;
      } else {
        const story = await info;
        if (seq !== this.epoch) return;
        const people = peopleFor(r);
        this.setData({
          loaded: true,
          title: story?.title || this.data.title,
          unread: people.some(p => p.letter && !p.letter.seen),
          people,
          timelineVersion: r.version,
          entryId: "",
          review: [],
        });
        if (!quiet) await this.checkPeopleAccess(seq);
      }
    } catch (err) {
      if (seq === this.epoch) {
        this.stop();
        this.clearView();
        this.setData({
          notice: friendlyWebError(err, "暂未同步，请下拉重试。"),
        });
      }
    }
  },
  async checkPeopleAccess(seq: number) {
    // Only the book service can confirm invitation rights. A web reference,
    // display name or existing video collaboration alone grants no access.
    let accessId = "", accessNote = "";
    try {
      const book = await storySharing.people(this.ref);
      if (book.bookPeople && book.story.id === this.ref) accessId = book.story.id;
      else accessNote = "这部作品还没有关联人物权限。";
    } catch (error) {
      accessNote = (error as {code?: string})?.code === "STORY_ACCESS_DISABLED"
        ? "当前环境未开放新邀请。"
        : "暂时无法核对邀请权限，请下拉重试。";
    }
    if (this.epoch === seq && this.data.section === "updates")
      this.setData({ accessId, accessNote });
  },
  openPeople() {
    if (this.data.section !== "updates" || !this.data.accessId || this.data.accessId !== this.ref) return;
    const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
    const previous = pages[pages.length - 2];
    if (previous?.route === "pages/room/room" && previous.data.accessStoryId === this.ref) {
      wx.navigateBack();
      return;
    }
    wx.navigateTo({ url: "/pages/room/room?storyId=" + encodeURIComponent(this.data.accessId) });
  },
  select(e: Tap) {
    const chapter = this.data.chapters[e.currentTarget.dataset.index];
    if (chapter) void this.refresh(false, chapter.id);
  },
  key(cueId: string) {
    return (
      "workspace:" +
      this.ref +
      (cueId ? ":cue:" + cueId : ":chapter:" + this.data.chapterId)
    );
  },
  restore(cueId: string) {
    let stored: Draft | undefined;
    try {
      stored = wx.getStorageSync(this.key(cueId));
    } catch {
      return false;
    }
    if (!stored || typeof stored.text !== "string") return false;
    if (cueId && this.data.cues.find((c) => c.id === cueId)?.readOnly)
      return false;
    const current = cueId
      ? this.data.cues.find((c) => c.id === cueId)?.text
      : this.data.body;
    if (stored.text === current) {
      wx.removeStorageSync(this.key(cueId));
      return false;
    }
    this.edit = stored;
    const conflict =
      (!cueId && (stored.scope ?? "") !== this.data.scope) ||
      stored.version !==
        (cueId ? this.data.timelineVersion : this.data.version);
    this.setData({
      editing: true,
      cueId,
      draft: stored.text,
      conflict,
      latest: current ?? "",
      notice: conflict ? notice.conflict : "已找回本机草稿。",
    });
    return true;
  },
  begin(e: Tap) {
    if (this.data.busy || this.data.editing || !this.data.loaded) return;
    const cue =
      this.data.section === "media"
        ? this.data.cues[e.currentTarget.dataset.index]
        : undefined;
    if (this.data.section === "media" && (!cue || cue.readOnly)) return;
    this.stop();
    const text = cue?.text ?? this.data.body;
    if (text.length > 12000) {
      this.setData({ notice: "长章节请在网页编辑。" });
      return;
    }
    this.epoch++;
    this.edit = {
      text,
      original: text,
      ...(!cue && this.data.scope ? { scope: this.data.scope } : {}),
      version: cue ? this.data.timelineVersion : this.data.version,
      ...(cue ? { revision: cue.textRevision } : {}),
    };
    this.setData({
      editing: true,
      cueId: cue?.id ?? "",
      draft: text,
      conflict: false,
      latest: "",
      notice: "",
      player: null,
    });
  },
  input(e: { detail: { value: string } }) {
    if (!this.edit || this.data.busy) return;
    this.edit.text = e.detail.value;
    this.setData({ draft: this.edit.text });
    try {
      wx.setStorageSync(this.key(this.data.cueId), this.edit);
    } catch {
      this.setData({ notice: "本机空间不足，请先保存再退出。" });
    }
  },
  finish() {
    wx.removeStorageSync(this.key(this.data.cueId));
    this.edit = null;
    this.setData({
      editing: false,
      draft: "",
      cueId: "",
      notice: "",
      conflict: false,
      latest: "",
    });
  },
  async cancel() {
    const seq = this.epoch;
    if (
      this.edit &&
      this.edit.original !== this.edit.text &&
      !(
        await wx.showModal({
          title: "放弃本机草稿？",
          content: "已保存的版本不受影响。",
          confirmText: "放弃",
        })
      ).confirm
    )
      return;
    if (seq !== this.epoch || this.data.busy) return;
    this.finish();
    void this.refresh();
  },
  async save() {
    const d = this.edit;
    if (!d || this.data.busy || this.data.conflict) return;
    const seq = ++this.epoch;
    const { cueId, chapterId } = this.data;
    this.setData({ busy: true, notice: "" });
    try {
      await this.request(cueId ? "subtitle" : "write", {
        text: d.text,
        version: d.version,
        ...(d.scope ? { scope: d.scope } : {}),
        ...(cueId ? { cueId, textRevision: d.revision } : { chapterId }),
      });
      // On return, restore() compares the saved text with the private draft.
      // An earlier instance must not erase a newer draft or redisplay old data.
      if (seq !== this.epoch) return;
      this.finish();
      wx.showToast({ title: "已保存", icon: "success" });
    } catch (error) {
      if (seq !== this.epoch) return;
      const message =
        error instanceof Error ? error.message : "保存失败，草稿已保留。";
      this.setData({ notice: message });
      if (message === notice.conflict) {
        try {
          const fresh = await this.request(
            cueId ? "media" : "chapter",
            cueId ? {} : { chapterId },
          );
          if (seq !== this.epoch) return;
          const cue = cueId
            ? fresh.cues.find((c) => c.id === cueId)
            : undefined;
          if (cueId && !cue) return;
          const latest = cue?.text ?? fresh.text;
          if (latest === d.text) this.finish();
          else {
            this.setData({ conflict: true, latest });
            if (cue)
              this.setData({
                cues: fresh.cues.map(timed),
                timelineVersion: fresh.version,
              });
            else
              this.setData({
                scope: fresh.scope ?? "",
                version: fresh.version,
                body: fresh.text,
              });
          }
        } catch {
          /* retain the original save token */
        }
      }
    } finally {
      this.setData({ busy: false });
      if (!this.edit && this.visible) void this.refresh();
    }
  },
  async reconcile() {
    if (!this.edit || !this.data.conflict) return;
    const seq = this.epoch;
    if (!this.data.cueId && (this.edit.scope ?? "") !== this.data.scope) {
      this.setData({
        notice:
          "网页已切换发布版本或平台。请先在网页切回原稿，再打开这份草稿。",
      });
      return;
    }
    if (
      !(
        await wx.showModal({
          title: "以当前草稿继续编辑？",
          content:
            "请先把新版中需要保留的内容补到草稿。再次保存将更新这段内容。",
          confirmText: "继续编辑",
        })
      ).confirm
    )
      return;
    if (seq !== this.epoch || !this.edit) return;
    const cue = this.data.cues.find((c) => c.id === this.data.cueId);
    this.edit.version = cue ? this.data.timelineVersion : this.data.version;
    if (cue) this.edit.revision = cue.textRevision;
    else this.edit.scope = this.data.scope;
    this.edit.original = this.data.latest;
    this.setData({ conflict: false, notice: "请核对后保存。" });
    try {
      wx.setStorageSync(this.key(this.data.cueId), this.edit);
    } catch {
      this.setData({ notice: "本机空间不足，请先保存再退出。" });
    }
  },
  play(e: Tap) {
    const file = e.currentTarget.dataset.file;
    if (!file?.url) return;
    this.stop();
    if (file.kind === "image") {
      wx.previewImage({ urls: [file.url] });
      return;
    }
    this.epoch++;
    this.setData({ player: file, resumeAt: this.filmPosition });
    if (file.kind === "audio") {
      const sound = wx.createInnerAudioContext();
      this.sound = sound;
      sound.onEnded(() => {
        if (this.sound === sound) this.stop();
      });
      sound.onError(() => {
        if (this.sound === sound) this.playerFailed();
      });
      sound.startTime = file.sourceStart ?? 0;
      if (file.sourceEnd !== undefined)
        sound.onTimeUpdate(() => {
          if (this.sound === sound && sound.currentTime >= file.sourceEnd!)
            this.stop();
        });
      sound.src = file.url;
      sound.play();
    }
    wx.pageScrollTo({ scrollTop: 0, duration: 180 });
  },
  playerFailed() {
    this.stop();
    this.setData({
      notice: "播放地址已失效或不支持此格式，请下拉刷新后重试。",
    });
  },
  stop() {
    this.playingFilm = false;
    this.sound?.destroy();
    this.sound = null;
    this.setData({ player: null });
  },
  playback(e: { detail: { currentTime: number } }) {
    const file = this.data.player;
    if (!file?.durationMs) return;
    const end = Math.min(
      file.sourceEnd ?? Infinity,
      (file.sourceStart ?? 0) + file.durationMs / 1000,
    );
    if (e.detail.currentTime >= end) this.stop();
  },
  film() {
    wx.navigateTo({ url: ownedBookVideoPath(this.ref) });
  },
  selectFilmPeer(e: { currentTarget: { dataset: { clipId?: string } } }) {
    const clipId = String(e.currentTarget.dataset.clipId || "");
    if (!clipId) {
      this.playingFilm = false;
      this.setData({
        activePeerClipId: "",
        filmUrl: this.data.authorFilmUrl,
        filmNotice: this.data.authorFilmNotice,
        resumeAt: this.filmPosition,
      });
      return;
    }
    const peer = (this.data.peerFilms as PeerFilm[]).find(item => item.clipId === clipId);
    if (!peer) return;
    this.playingFilm = false;
    this.setData({
      activePeerClipId: peer.clipId,
      filmUrl: peer.url,
      resumeAt: 0,
      filmNotice: `${peer.authorName} · ${peer.durationLabel}${peer.note ? " · " + peer.note : ""} · 好友回传 · 未采用前原片与原稿不变`,
    });
  },
  sendFilm() {
    const { section, loaded, canSendFilm, filmUrl, activePeerClipId, player, editing, busy } = this.data;
    if (section !== "media" || !loaded || !canSendFilm || !filmUrl || activePeerClipId || !this.exportTime ||
        player || editing || busy || !this.ref) return;
    wx.navigateTo({ url: sendCardPath(this.ref, "film", this.exportTime) });
  },
  filmStarted() {
    this.playingFilm = true;
    this.epoch++;
  },
  filmPaused() {
    this.playingFilm = false;
  },
  filmTime(e: { detail: { currentTime: number } }) {
    if (this.data.player || !this.data.filmUrl) return;
    this.filmPosition = e.detail.currentTime;
    const next = positionAt(this.data.lines, this.filmPosition);
    if (next.activeShot !== this.data.activeShot || next.activeCue !== this.data.activeCue ||
        next.followId !== this.data.followId) this.setData(next);
  },
  seekLine(e: Tap) {
    const line = this.data.lines[e.currentTarget.dataset.index];
    if (!line || this.data.player || !this.data.filmUrl) return;
    const seconds = line.startMs / 1000;
    wx.createVideoContext("finished-film", this).seek(seconds);
    this.filmTime({ detail: { currentTime: seconds } });
  },
  filmEnded() {
    this.playingFilm = false;
    this.filmPosition = 0;
    this.setData({ activeCue: -1, activeShot: -1, followId: "line-0" });
  },
  filmFailed() {
    this.playingFilm = false;
    this.setData({ filmUrl: "", filmNotice: "无法播放成片，请下拉刷新后重试。" });
  },
  async preference(e: {
    currentTarget: { dataset: { field: string; thread: string } };
    detail: { value: boolean };
  }) {
    if (this.data.busy) return;
    const { field, thread } = e.currentTarget.dataset;
    this.epoch++;
    this.stop();
    this.setData({ busy: true });
    try {
      await this.request("prefs", {
        threadId: thread,
        field,
        enabled: e.detail.value,
      });
    } catch {
      wx.showToast({ title: "请核对更新设置", icon: "none" });
    } finally {
      this.setData({ busy: false });
      if (this.visible) await this.refresh();
    }
  },
  async review(e: Tap) {
    if (this.data.busy) return;
    const letter = this.data.people.find(p => p.threadId === e.currentTarget.dataset.thread)?.letter;
    if (!letter) return;
    const seq = ++this.epoch;
    this.setData({ busy: true, notice: "", entryId: "", review: [], reviewShots: [] });
    try {
      const r = await this.request("review", { entryId: letter.entryId });
      if (seq !== this.epoch) return;
      // 沿用文字回信那一块展开区，把好友镜头的新增/删除/缩短/移动并排读出来。
      this.setData({ entryId: letter.entryId, review: r.chapters as Review[],
        reviewShots: timelineLines(r.timeline) });
    } catch {
      if (seq === this.epoch)
        this.setData({ notice: "更新已失效或无法读取，请下拉刷新。" });
    } finally {
      this.setData({ busy: false });
      if (seq !== this.epoch) {
        this.clearView();
        if (this.visible) void this.refresh();
      }
    }
  },
  async decide(e: Tap) {
    if (this.data.busy) return;
    const { file, thread, index } = e.currentTarget.dataset;
    const chapter = this.data.review[index];
    const entryId = this.data.entryId;
    const seq = ++this.epoch;
    let saved = false;
    this.setData({ busy: true, notice: "" });
    try {
      if (file) {
        if (
          !(
            await wx.showModal({
              title: "采用到我的剪辑？",
              content: file.id.startsWith("asset:")
                ? "将素材放到时间线开头，原版本保留。"
                : "按好友的时间位置采用，原版本保留。",
              confirmText: "采用",
            })
          ).confirm
        )
          return;
        if (seq !== this.epoch) return;
        await this.request("place", {
          threadId: thread,
          clipId: file.id,
          revision: file.revision,
          version: this.data.timelineVersion,
        });
      } else if (chapter) {
        if (
          !(
            await wx.showModal({
              title: "采用这一章？",
              content: "只更新我的正文，原稿保留为历史版本。",
              confirmText: "采用",
            })
          ).confirm
        )
          return;
        if (seq !== this.epoch) return;
        await this.request("adopt", {
          entryId,
          chapterId: chapter.id,
          version: chapter.version,
          ...(chapter.scope ? { scope: chapter.scope } : {}),
        });
      } else await this.request("dismiss", { entryId });
      if (seq !== this.epoch) return;
      this.stop();
      saved = true;
    } catch {
      if (seq !== this.epoch) return;
      this.setData({
        notice: "版本或权限可能已变，未确认采用结果，请下拉刷新后核对。",
      });
    } finally {
      this.setData({ busy: false });
      if (this.visible && (saved || seq !== this.epoch)) await this.refresh();
    }
  },
});
