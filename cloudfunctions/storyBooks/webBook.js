// A request-local view for the existing invitation, read and retained-copy services.
// Never persist a second owner manuscript or trust a caller-supplied owner identity.
const { createHash } = require("node:crypto");
const {
  FAMILY_ID,
  aliasIdFor,
  assertCurrentIdentity,
  identityError,
} = require("./identity");
const { evaluateStoryAccess, grantIdFor } = require("./access");
const core = require("./core");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const webId = /^story-web-[1-9]\d{0,14}-[a-f0-9]{32}$/;
function requireValid(ok) {
  if (!ok) throw identityError();
}

async function webBook(repo, ctx, input, options, canary) {
  const action = input.action;
  const copy = action === "copyReceive",
    keeping = action === "keepGrantedFilm",
    reading = action === "sharedRead" || copy || keeping;
  let familyId = copy ? input.sourceFamilyId : input.familyId;
  let id = copy ? input.sourceStoryId : input.storyId;
  let invitation;
  if (
    ["inviteGet", "inviteApply", "inviteAccept"].includes(action) &&
    /^[a-f0-9]{48}$/.test(input.token || "")
  ) {
    invitation = await repo.get("story_invitations", hash(input.token));
    if (!invitation) return repo;
    ({ familyId, storyId: id } = invitation);
  } else if (
    ["inviteGet", "inviteApply", "inviteAccept"].includes(action) &&
    /^i_[a-f0-9]{20}$/.test(input.sceneCode || "")
  ) {
    const scene = await repo.get("story_invite_scenes", input.sceneCode);
    if (!scene || scene.revoked === true || !/^[a-f0-9]{64}$/.test(scene.invitationId || "")) return repo;
    invitation = await repo.get("story_invitations", scene.invitationId);
    if (!invitation || invitation.familyId !== scene.familyId || invitation.storyId !== scene.storyId) return repo;
    ({ familyId, storyId: id } = invitation);
  }
  if (
    !webId.test(id || "") ||
    ["inviteSetPrefs", "inviteLeave", "inviteRevoke"].includes(action)
  )
    return repo;
  if (
    options.peoplePilot &&
    ((Array.isArray(options.webBookFamilyIds) && options.webBookFamilyIds.length > 0) ||
      options.webBookPublicRollout === true) &&
    !options.webBookPublicRollout &&
    !options.webBookFamilyIds.includes(ctx.familyId)
  )
    throw identityError("STORY_ACCESS_DISABLED");
  if (
    typeof options.webRead !== "function" ||
    typeof options.webFilm !== "function"
  )
    throw identityError("STORY_ACCESS_DISABLED");
  requireValid(FAMILY_ID.test(familyId || "") && canary.has(familyId));
  const family = await repo.get("families", familyId);
  const space = await repo.get("story_principal_spaces", familyId);
  const openid = family?._openid,
    appId = options.bootstrapAppId;
  requireValid(
    appId &&
      openid &&
      space?.status === "active" &&
      family.ownerAccountId === space.accountId,
  );
  const owner = space.principalId;
  const story = {
    familyId,
    id,
    memoryIds: [],
    writingMode: "objective",
    webBook: true,
  };
  let ids;
  if (reading) {
    const grant = await repo.get(
      "story_grants",
      grantIdFor(familyId, id, ctx.principalId),
    );
    ids = input.chapterIds ?? grant?.scope?.chapterIds;
    requireValid(
      Array.isArray(ids) &&
        evaluateStoryAccess({
          principalId: ctx.principalId,
          ownerPrincipalId: owner,
          story,
          grant,
          action: copy || keeping ? "copy" : "read",
          chapterIds: ids,
          nowMs: Date.now(),
        }),
    );
  } else if (invitation) {
    requireValid(
      invitation.ownerPrincipalId === owner &&
        invitation.status !== "revoked" &&
        (invitation.status === "approved"
          ? invitation.recipientPrincipalId === ctx.principalId
          : invitation.expiresAtMs > Date.now()),
    );
  } else {
    requireValid(
      ctx.principalId === owner &&
        ctx.familyId === familyId &&
        [
          "inviteManage",
          "inviteCreate",
          "inviteSetAccess",
          "inviteDecide",
        ].includes(action),
    );
    requireValid(
      !input.resendAccepted &&
        !input.permissions?.edit &&
        !input.permissions?.forward,
    );
  }
  const ownerCtx = {
    aliasId: aliasIdFor(appId, openid),
    appId,
    principalId: owner,
    accountId: space.accountId,
    familyId,
  };
  await assertCurrentIdentity(repo, ownerCtx);
  const read = async (command) => {
    const result = await options.webRead(
      { APPID: appId, OPENID: openid },
      { ...command, ref: id },
    );
    requireValid(result?.status === "ok");
    return result;
  };
  const { title, chapters: rows } = await read({ op: "read" });
  requireValid(
    typeof title === "string" &&
      Array.isArray(rows) &&
      rows.length >= 0 &&
      rows.length <= 30,
  );
  const chapters = [];
  for (const row of rows) {
    requireValid(
      Number.isSafeInteger(row.id) &&
        row.id >= 0 &&
        typeof row.title === "string" &&
        Number.isSafeInteger(row.version),
    );
    if (row.id === 0) requireValid(/^[a-f0-9]{64}$/.test(row.scope || ""));
    const key =
      "chapter-web-" + (row.id === 0 ? row.scope.slice(0, 40) : row.id);
    const content = [];
    if (reading && ids.includes(key)) {
      const detail = await read({ op: "chapter", chapterId: row.id });
      requireValid(
        detail.version === row.version &&
          detail.title === row.title &&
          typeof detail.text === "string" &&
          (row.id !== 0 || detail.scope === row.scope),
      );
      content.push({ text: detail.text });
    }
    chapters.push({ id: key, title: row.title, memoryIds: [], content });
  }
  const film = (exportedAt) =>
    options.webFilm({ APPID: appId, OPENID: openid }, id, exportedAt);
  // Invitations need the verified scope list, not a playable film. A text-only
  // web story has a valid empty film scope, but bookFilm can return unavailable.
  let catalog;
  let fullProjectAvailable = false;
  let fullFilm = null;
  if (!reading) {
    const context = await read({ op: "sendContext" });
    requireValid(context.linked === true && context.ref === id);
    catalog = { versions: context.scopes?.films };
    fullProjectAvailable = context.fullProjectAvailable === true;
  } else {
    fullProjectAvailable = ids.includes("chapter-full-project");
    if (ids.some((key) => key.startsWith("chapter-film-"))) {
      catalog = await film();
    } else if (fullProjectAvailable) {
      catalog = { versions: [] };
      try {
        const latest = await film();
        if (latest?.film && /^https:\/\//.test(latest.film.url || "")) {
          fullFilm = latest.film;
        }
      } catch {
        // 文本工程或暂无成片时照常返回完整工程共创入口。
      }
    } else {
      catalog = { versions: [] };
    }
  }
  requireValid(Array.isArray(catalog.versions));
  const versions = new Map();
  for (const v of catalog.versions) {
    if (!Number.isSafeInteger(v.createdAt) || v.createdAt <= 0) continue;
    const key = "chapter-film-" + v.createdAt;
    const date = new Date(v.createdAt + 8 * 3600000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    versions.set(key, {
      id: key,
      title: "视频 · " + date + " · " + Math.round(v.durationSec || 0) + "秒",
      content: [],
      memoryIds: [],
    });
  }
  requireValid(action === "inviteManage" || rows.length > 0 || versions.size > 0 || fullProjectAvailable);
  if (copy) requireValid(ids.every((key) => key.startsWith("chapter-web-")));
  const draft = { title, chapters, ...core.flatten(chapters) };
  core.validateDraft(draft, story);
  const fullEntry = fullProjectAvailable && !copy
    ? [{
        id: "chapter-full-project",
        title: "完整工程共创（含分镜、素材与时间线）",
        content: [{ text: "已获得完整工程共创权限。可直接观看成片，或在电脑网页端登录拾光家忆逐镜编辑分镜、音轨与字幕并寄回。" }],
        memoryIds: [],
      }]
    : [];
  if (!copy) draft.chapters = [...chapters, ...versions.values(), ...fullEntry];
  const revisionId = "revision-web-" + hash(JSON.stringify([id, title, rows]));
  Object.assign(story, {
    title,
    currentRevisionId: revisionId,
    version: Math.max(1, ...rows.map((r) => r.version)),
  });
  const record = {
    familyId,
    storyId: id,
    revision: { id: revisionId, storyId: id, draft },
  };
  const view = (tx) => ({
    ...tx,
    async get(table, key) {
      if (table === "stories" && key === familyId + "_" + id) return story;
      if (table === "biography_drafts" && key === familyId + "_" + revisionId)
        return record;
      return tx.get(table, key);
    },
  });
  return {
    ...view(repo),
    async keepFilm() {
      requireValid(
        keeping &&
          ids.length === 1 &&
          versions.has(ids[0]) &&
          typeof options.keepFilm === "function",
      );
      const result = await options.keepFilm(
        { APPID: ctx.appId, OPENID: ctx.verifiedOpenid },
        { APPID: appId, OPENID: openid },
        id,
        Number(ids[0].slice("chapter-film-".length)),
      );
      requireValid(webId.test(result?.ref || ""));
      return { ref: result.ref };
    },
    async attachFilms(result) {
      for (const chapter of result.chapters) {
        if (chapter.id === "chapter-full-project" && fullFilm) {
          chapter.filmUrl = fullFilm.url;
          continue;
        }
        if (!versions.has(chapter.id)) continue;
        const stamp = Number(chapter.id.slice("chapter-film-".length));
        const selected =
          catalog.film?.exportedAt === stamp ? catalog : await film(stamp);
        requireValid(
          selected.film?.exportedAt === stamp &&
            /^https:\/\//.test(selected.film.url),
        );
        chapter.filmUrl = selected.film.url;
        chapter.canKeepFilm =
          result.capabilities.copy === true &&
          typeof options.keepFilm === "function";
      }
      if (!result.chapters.some((c) => !c.filmUrl))
        result.capabilities.copy = false;
    },
    transaction: (fn) =>
      repo.transaction(async (tx) => {
        await assertCurrentIdentity(tx, ownerCtx);
        requireValid(!(await tx.get("stories", familyId + "_" + id)));
        return fn(view(tx));
      }),
  };
}
module.exports = { webBook, webId };
