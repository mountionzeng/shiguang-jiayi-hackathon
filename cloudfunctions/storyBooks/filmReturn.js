// Keep the association on the existing private invitation. Neither a client
// supplied project reference nor a matching title establishes provenance.
const { randomBytes } = require("node:crypto");
const { assertSpaceOwner, aliasIdFor, identityError } = require("./identity");
const { grantIdFor, evaluateStoryAccess } = require("./access");
const { recipientInvitation } = require("./invitations");
const { decisionFor } = require("./updatePrefs");
const { webId } = require("./webBook");

function check(value) {
  if (!value) throw identityError();
}

async function authorized(tx, ctx, input, id, owner) {
  await assertSpaceOwner(tx, ctx);
  check(typeof id === "string" && /^[a-f0-9]{64}$/.test(id));
  const inv = await tx.get("story_invitations", id);
  check(
    inv?.status === "approved" &&
      inv.storyId === input.storyId &&
      webId.test(inv.storyId) &&
      inv.familyId === input.familyId &&
      (owner
        ? ctx.familyId === inv.familyId &&
          ctx.principalId === inv.ownerPrincipalId
        : ctx.principalId === inv.recipientPrincipalId),
  );
  const filmId = owner ? inv.returnedFilm?.filmId : input.filmId;
  check(
    typeof filmId === "string" && /^chapter-film-[1-9]\d{0,15}$/.test(filmId),
  );
  const principalId = inv.recipientPrincipalId;
  const grant = await tx.get(
    "story_grants",
    grantIdFor(inv.familyId, inv.storyId, principalId),
  );
  check(
    grant?.invitationId === id &&
      evaluateStoryAccess({
        principalId,
        ownerPrincipalId: inv.ownerPrincipalId,
        grant,
        action: "copy",
        chapterIds: [filmId],
        story: { id: inv.storyId, familyId: inv.familyId },
      }),
  );
  return { inv, filmId };
}

async function recordFilmCopy(repo, ctx, id, input, filmId, ref) {
  await repo.transaction(async (tx) => {
    const { inv } = await authorized(tx, ctx, { ...input, filmId }, id, false);
    if (inv.filmCopies?.[filmId]) {
      check(
        inv.filmCopies[filmId].ref === ref &&
          inv.filmCopies[filmId].familyId === ctx.familyId,
      );
      return;
    }
    const copies = {
      ...inv.filmCopies,
      [filmId]: { ref, familyId: ctx.familyId },
    };
    await tx.set("story_invitations", id, { ...inv, filmCopies: copies });
  });
}

async function filmReturn(repo, ctx, input, options, canary) {
  const { op, storyId, familyId, exportedAt } = input;
  const owner = ["preview", "adopt", "decline"].includes(op);
  check(owner || op === "list" || op === "send");
  const id = owner
    ? input.invitationId
    : (await recipientInvitation(repo, ctx, familyId, storyId, canary))?.id;
  // The caller can choose a timestamp only on their own retained copy.
  // Decisions always refer to the exact offer that was previewed.
  const scope = async (tx) => {
    const { inv, filmId } = await authorized(tx, ctx, input, id, owner);
    const copy = inv.filmCopies?.[filmId];
    check(copy && webId.test(copy.ref) && canary.has(copy.familyId));
    const decision = decisionFor(inv, false);
    if (!decision.deliver && decision.reason !== "sender-ask")
      throw new Error("当前人物设置已暂停收发。");
    if (owner) check(inv.returnedFilm?.id === input.offerId);
    else check(copy.familyId === ctx.familyId);
    return { inv, filmId, copy };
  };
  const start = await repo.transaction(scope);
  const { copy, filmId } = start;
  if (!owner) {
    if (start.inv.returnedFilm) throw new Error("上一版还在等待对方处理。");
    if (op === "send")
      check(
        input.confirmed === true &&
          Number.isSafeInteger(exportedAt) &&
          exportedAt > 0,
      );
    const sender = { APPID: ctx.appId, OPENID: ctx.verifiedOpenid };
    const catalog = await options.webFilm(
      sender,
      copy.ref,
      op === "send" ? exportedAt : undefined,
    );
    const versions = catalog.versions
      .filter((v) => Number.isSafeInteger(v.createdAt) && v.createdAt > 0)
      .map(({ createdAt, durationSec }) => ({ createdAt, durationSec }));
    if (op === "list") return { versions };
    check(
      catalog.film?.exportedAt === exportedAt &&
        /^https:\/\//.test(catalog.film.url) &&
        versions.some((v) => v.createdAt === exportedAt),
    );
    const offer = { id: randomBytes(16).toString("hex"), filmId, exportedAt };
    return repo.transaction(async (tx) => {
      const current = await scope(tx);
      check(!current.inv.returnedFilm && current.copy.ref === copy.ref);
      await tx.set("story_invitations", id, {
        ...current.inv,
        returnedFilm: offer,
      });
      return { ok: true };
    });
  }
  const update = (fn) =>
    repo.transaction(async (tx) => {
      const { inv } = await scope(tx);
      fn(inv);
      await tx.set("story_invitations", id, inv);
      return { ok: true };
    });
  if (op === "decline")
    return update((inv) => {
      check(!inv.returnedFilm.adopting);
      delete inv.returnedFilm;
    });
  const sender = await repo.transaction(async (tx) => {
    const { inv } = await scope(tx);
    const family = await tx.get("families", copy.familyId);
    const APPID = options.bootstrapAppId,
      OPENID = family?._openid;
    check(APPID && OPENID);
    await assertSpaceOwner(tx, {
      familyId: copy.familyId,
      principalId: inv.recipientPrincipalId,
      accountId: family.ownerAccountId,
      appId: APPID,
      aliasId: aliasIdFor(APPID, OPENID),
    });
    return { APPID, OPENID };
  });
  const stamp = start.inv.returnedFilm.exportedAt;
  if (op === "preview") {
    const { film } = await options.webFilm(sender, copy.ref, stamp);
    check(film?.exportedAt === stamp && /^https:\/\//.test(film.url));
    await update((inv) => {
      inv.returnedFilm.previewed = true;
    });
    return { url: film.url };
  }
  // Claim this decision before leaving the transaction. A lost response can
  // retry the same idempotent import, never decline a committed import.
  await update((inv) => {
    check(inv.returnedFilm.previewed === true);
    inv.returnedFilm.adopting = true;
  });
  const result = await options.keepFilm(
    { APPID: ctx.appId, OPENID: ctx.verifiedOpenid },
    sender,
    copy.ref,
    stamp,
    storyId,
  );
  check(result?.ref === storyId);
  return update((inv) => {
    delete inv.returnedFilm;
  });
}
module.exports = { filmReturn, recordFilmCopy };
