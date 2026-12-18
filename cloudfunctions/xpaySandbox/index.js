const cloud = require("wx-server-sdk");
const { run } = require("./sandbox");
cloud.init({env: cloud.DYNAMIC_CURRENT_ENV});
exports.main = event => {
  // DevTools may add userInfo. Never use event-supplied identity.
  const { userInfo, ...fields } = event || {};
  return run(cloud.getWXContext(), fields, process.env);
};
