const { postCompute } = require("./computeGateway");

async function handleTopUp(context, event, post = postCompute) {
  if (context.APPID !== "wx86ae3e9d507ce52d" || !context.OPENID ||
      process.env.SHIGUANG_COMPUTE_ENABLED !== "true") return { status: "disabled" };
  const payment = { openid: context.OPENID, op: event.op };
  if (event.op === "create") {
    if (!Number.isSafeInteger(event.units) || event.units < 1 || event.units > 10000 ||
        typeof event.code !== "string" || !/^[\w-]{1,512}$/.test(event.code)) return { status: "invalid" };
    payment.units = event.units;
    payment.code = event.code;
  } else if (event.op === "check") {
    if (typeof event.orderId !== "string" || event.orderId.length !== 36) return { status: "invalid" };
    payment.orderId = event.orderId;
  } else if (event.op !== "list") return { status: "invalid" };
  try {
    const result = await post(context, "topup", { payment });
    if (event.op === "list" && result.status === "ready") {
      return { ...result, iosEnabled: process.env.SHIGUANG_XPAY_IOS_ENABLED === "true" };
    }
    return result;
  } catch {
    return { status: "unavailable" };
  }
}
module.exports = { handleTopUp };
