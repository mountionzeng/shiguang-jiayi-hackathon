const cloud = require("wx-server-sdk");
const { run } = require("./sandbox");
cloud.init({env: cloud.DYNAMIC_CURRENT_ENV});
exports.main = event => {
  // Keep platform metadata outside the strictly validated payment request.
  return run(cloud.getWXContext(), event?.payment, process.env);
};
