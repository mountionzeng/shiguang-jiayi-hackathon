const {createHash, createHmac, randomBytes} = require("node:crypto");
const appid = "wx86ae3e9d507ce52d";
const mac = (key, value) => createHmac("sha256",key).update(value).digest("hex");

const https = require("node:https");
const agent = new https.Agent({keepAlive:true, maxSockets:4});
function request(path, query, body) {
  return new Promise((resolve,reject)=>{
    const req = https.request({
      hostname:"api.weixin.qq.com", path:path+"?"+new URLSearchParams(query),
      agent, method:body?"POST":"GET", headers:{"content-type":"application/json"},
    }, res=>{
      const chunks=[];
      let size=0;
      res.on("error",reject);
      res.on("data",chunk=>{
        size+=chunk.length;
        if(size>65536) res.destroy(Error());
        else chunks.push(chunk);
      });
      res.on("end",()=>{
        if(res.statusCode!==200) return reject(Error());
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
        catch { reject(Error()); }
      });
    });
    const deadline=setTimeout(()=>req.destroy(Error()),2200);
    req.on("close",()=>clearTimeout(deadline));
    req.on("error",reject);
    req.end(body);
  });
}

async function run(context, event, config, send = request) {
  const openid = context.OPENID;
  if (context.APPID !== appid || !openid || !event) return {status:"denied"};
  const tester = createHash("sha256").update(appid+":"+openid).digest("hex");
  const {XPAY_SANDBOX_KEY:key, WECHAT_APP_SECRET:secret, XPAY_TESTER_HASH} = config;
  if (tester !== XPAY_TESTER_HASH) return {status:"not_allowed",tester};
  if (!key || !secret) return {status:"unconfigured"};
  if (event.op === "probe" && Object.keys(event).length === 1) return {status:"configured"};
  // Reject overrides, including env, price, product and account fields.
  const create = event.op === "create";
  if ((!create && event.op !== "check") ||
      Object.keys(event).some(k=>k!=="op" && k!==(create?"code":"orderId")))
    return {status:"invalid"};
  const bind = prefix => prefix + mac(key,"sandbox:compute_unit:10:"+openid+":"+prefix).slice(0,20);
  try {
    if (create) {
      if (typeof event.code !== "string" || !/^[\w-]{1,512}$/.test(event.code)) return {status:"invalid"};
      const session = await send("/sns/jscode2session",{appid, secret, js_code:event.code, grant_type:"authorization_code"});
      if (session.errcode || session.openid !== openid || !session.session_key) return {status:"login_failed"};
      const orderId = bind("sb"+randomBytes(5).toString("hex"));
      const signData = JSON.stringify({offerId:"1450720281",buyQuantity:10,env:1,currencyType:"CNY",
        productId:"compute_unit",goodsPrice:100,outTradeNo:orderId,attach:"sandbox-only"});
      return {status:"signed",orderId,signData,paySig:mac(key,"requestVirtualPayment&"+signData),
        signature:mac(session.session_key,signData)};
    }
    const id = event.orderId;
    if (typeof id !== "string" || !/^sb[0-9a-f]{30}$/.test(id) || bind(id.slice(0,12)) !== id)
      return {status:"invalid"};
    const token = await send("/cgi-bin/stable_token",{},JSON.stringify({
      grant_type:"client_credential",appid,secret,force_refresh:false,
    }));
    if (!token.access_token) return {status:"token_failed",code:Number(token.errcode)||0};
    const path = "/xpay/query_order";
    const body = JSON.stringify({openid,env:1,order_id:id});
    const result = await send(path,{access_token:token.access_token,pay_sig:mac(key,path+"&"+body)},body);
    if (result.errcode !== 0) return {status:"query_failed",code:Number(result.errcode)||0};
    const order = result.order;
    if (!order || order.order_id !== id || order.env_type !== 2 || order.order_type !== 0)
      return {status:"invalid_receipt"};
    if ([0,1].includes(order.status)) return {status:"pending"};
    if (order.status===6) return {status:"closed"};
    if (![2,3,4].includes(order.status) || !order.wx_order_id || !order.paid_time ||
        order.order_fee!==1000 || order.paid_fee!==1000 || order.left_fee!==1000 || order.refund_fee)
      return {status:"invalid_receipt"};
    // Treat the verified sandbox order as a single 10-unit test entitlement.
    // No real balance, ledger, or production bridge is touched.
    if (order.status!==4) {
      const ack = await send("/xpay/notify_provide_goods",{access_token:token.access_token},
        JSON.stringify({order_id:id,env:1}));
      if (ack.errcode!==0) return {status:"delivery_failed",code:Number(ack.errcode)||0};
      return {status:"confirming"};
    }
    return {status:"verified",orderId:id,testUnits:10};
  } catch { return {status:"unavailable"}; }
}
module.exports={run,mac};
