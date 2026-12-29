// Same signed mailbox protocol as drinkingTimeBridge. The service supplies
// verified identities and export IDs, never a caller-provided URL or payload.
const { post, subjectFor } = require("./webBookTransport");
const TRANSIENT_BRIDGE = /bridge_timeout|bridge_unavailable|bridge_response_aborted|ECONNRESET|ETIMEDOUT|socket hang up/i;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isIdempotentRead = (payload) =>
  payload.action === "bookFilm" ||
  (payload.action === "workspace" && payload.command?.op !== "write");

function webBookClient(env, transport = post, retryDelayMs = 250) {
  const base = env.DRINKING_TIME_BRIDGE_BASE_URL;
  const secret = env.STORY_WEB_PEOPLE_SECRET;
  if (
    env.STORY_WEB_PEOPLE_ENABLED !== "true" ||
    !/^https:\/\//.test(base) ||
    !secret ||
    secret.length < 32
  )
    return {};
  async function request({ APPID, OPENID }, payload) {
    const canRetry = isIdempotentRead(payload);
    let lastError;
    for (let attempt = 0; attempt < (canRetry ? 2 : 1); attempt++) {
      try {
        return await transport(
          base,
          "/mailbox",
          { subject: subjectFor(APPID, OPENID), ...payload },
          secret,
          (type) =>
            /^application\/json/i.test(type || "") ? "" : "invalid_response",
          1024 * 1024,
        );
      } catch (error) {
        lastError = error;
        const message = String(error?.message || error?.code || "");
        if (attempt === 0 && canRetry && TRANSIENT_BRIDGE.test(message)) {
          if (retryDelayMs > 0) await delay(retryDelayMs);
          continue;
        }
        break;
      }
    }
    const raw = String(lastError?.message || lastError?.code || "unknown");
    const kind = TRANSIENT_BRIDGE.test(raw) ? "transient" : "unavailable";
    console.warn("[service-failure]", {
      service: "storyBooks",
      phase: "webBookClient",
      kind,
    });
    throw Object.assign(new Error("网页作品暂时无法读取，请稍后再试"), {
      code: "STORY_ACCESS_NOT_READY",
    });
  }
  return {
    keepFilm: (ctx, owner, storyId, exportedAt, destinationRef) =>
      request(ctx, {
        action: "keepGrantedFilm",
        ...(destinationRef ? { destinationRef } : {}),
        owner: subjectFor(owner.APPID, owner.OPENID),
        storyId,
        exportedAt,
      }),
    webRead: (ctx, command) => request(ctx, { action: "workspace", command }),
    webFilm: (ctx, storyId, exportedAt) =>
      request(ctx, { action: "bookFilm", storyId, exportedAt }),
  };
}
module.exports = { webBookClient };
