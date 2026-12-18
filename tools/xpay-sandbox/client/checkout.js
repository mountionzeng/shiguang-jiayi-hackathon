const storage = "sgSandboxOnly";
const messages = {
  not_allowed:"未配置本测试账号", unconfigured:"云端沙箱凭据未配置",
  login_failed:"登录校验失败", token_failed:"微信令牌获取失败", query_failed:"微信查单失败",
  delivery_failed:"沙箱发货确认失败", invalid_receipt:"订单不匹配，已停止",
  closed:"订单已关闭", pending:"等待沙箱付款", confirming:"等待微信确认发货",
  verified:"沙箱已支付并发货，测试权益 10 算力，正式余额不变",
};
async function call(data) {
  const response = await wx.cloud.callFunction({name:"xpaySandbox",data});
  return response.result;
}
function valid(result) {
  const d = JSON.parse(result.signData);
  return d.env===1 && d.offerId==="1450720281" && d.buyQuantity===10 &&
    d.productId==="compute_unit" && d.currencyType==="CNY" && d.goodsPrice===100 &&
    d.outTradeNo===result.orderId && /^sb[0-9a-f]{30}$/.test(result.orderId);
}
Page({
  data:{busy:false,supported:false,orderId:"",message:"",tester:""},
  onLoad(){
    const info = wx.getSystemInfoSync();
    const account = wx.getAccountInfoSync().miniProgram;
    const supported = account.envVersion==="develop" && account.appId==="wx86ae3e9d507ce52d" &&
      ["android","windows","ohos","harmonyos","devtools"].includes(info.platform) &&
      typeof wx.requestVirtualPayment==="function";
    this.setData({supported,orderId:wx.getStorageSync(storage)||"",
      message:supported?"":"请使用安卓微信开发版，苹果 IAP 不支持沙箱。"});
  },
  show(result){
    this.setData({message:(messages[result.status]||"未通过验证")+(result.code?" ("+result.code+")":""),
      tester:result.tester||""});
  },
  async start(){
    if (this.data.busy || !this.data.supported) return;
    this.setData({busy:true,message:"正在获取沙箱签名…"});
    try {
      const {code} = await wx.login({});
      const result = await call({op:"create",code});
      if (result.status!=="signed") return this.show(result);
      if (!valid(result)) return this.setData({message:"沙箱参数错误，已拦截"});
      wx.setStorageSync(storage,result.orderId);
      this.setData({orderId:result.orderId,message:"等待沙箱收银台…"});
      await new Promise((success,fail)=>wx.requestVirtualPayment({
        mode:"short_series_goods",signData:result.signData,paySig:result.paySig,signature:result.signature,
        success,fail,
      }));
      await this.poll();
    } catch (e) {
      this.setData({message:Number(e.errCode)===-2?"已取消，未确认到账":"沙箱调用未完成，请查单。错误码 "+(Number(e.errCode)||"未知")});
    } finally { this.setData({busy:false}); }
  },
  async check(){
    if (this.data.busy || !this.data.orderId) return;
    this.setData({busy:true});
    try { await this.poll(); } catch { this.setData({message:"查单连接失败"}); }
    finally { this.setData({busy:false}); }
  },
  async poll(){
    for(let n=0;n<4;n++){
      if (n) await new Promise(resolve=>setTimeout(resolve,n*1000));
      const result = await call({op:"check",orderId:this.data.orderId});
      this.show(result);
      if (!["pending","confirming"].includes(result.status)) break;
    }
  },
});
