const storage = "sgSandboxOnly";
const messages = {
  invalid:"沙箱请求格式不匹配", denied:"未取得授权的小程序登录信息", unavailable:"微信服务请求未完成，请重试",
  not_allowed:"未配置本测试账号", unconfigured:"云端沙箱凭据未配置",
  login_failed:"登录校验失败", token_failed:"微信令牌获取失败", query_failed:"微信查单失败",
  delivery_failed:"沙箱发货确认失败", invalid_receipt:"订单不匹配，已停止",
  closed:"订单已关闭", pending:"等待沙箱付款", confirming:"等待微信确认发货",
  verified:"沙箱已支付并发货，测试权益 10 算力，正式余额不变",
};
function diagnostic(e) {
  const message = String(e.errMsg || e.message || "");
  const codes = message.match(/-\d{3,8}\b/g) || [];
  const reason = message.match(/timeout|timed out|invalid env|not found|permission denied|function execution error|cannot find module|syntaxerror|referenceerror|typeerror|network|not defined|not supported|fail to connect|fetch failed|unexpected token|not initialized|not enabled|未登录|未开通|超时/ig) || [];
  const hints=message.match(/TimeLimitExceeded|ResourceNotFound|FUNCTIONS_[A-Z_]+|FUNCTION_[A-Z_]+|[a-zA-Z.]+Error\b|[a-zA-Z.]+Exception\b|timelimit|out of memory|timedout|memory limit|resource exhausted|execution time|exceed|限额|超时|资源|欠费|额度|套餐|环境|执行失败|调用失败|冻结|不存在|暂停|无权限|未授权|失败|不可用|异常|错误|未找到|版本|依赖|内存|权限|未启用|过期|格式|域名/ig)||[];
  return [Number(e.errCode)||"未知",...new Set(codes.concat(reason,hints))].join(" ");
}

async function call(payment) {
  const response = await wx.cloud.callFunction({name:"xpaySandbox",data:{payment}});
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
  onReady(){
    if (this.data.supported) void this.probe();
  },
  show(result){
    this.setData({message:(messages[result.status]||"未通过验证")+(result.code?" ("+result.code+")":""),
      tester:result.tester||""});
  },
  async probe(){
    if (this.data.busy) return;
    this.setData({busy:true,message:"检查云端测试权限…",tester:""});
    try {
      const result=await call({op:"probe"});
      if (result.status==="configured") this.setData({message:"已通过账号和凭据存在性检查，尚未验证密钥"});
      else this.show(result);
    } catch(e) { this.setData({message:"云函数连接失败 "+diagnostic(e)}); }
    finally { this.setData({busy:false}); }
  },
  async start(){
    if (this.data.busy || !this.data.supported) return;
    this.setData({busy:true,message:"正在获取沙箱签名…"});
    let stage="微信登录";
    try {
      const {code} = await wx.login({});
      stage="云端签名";
      const result = await call({op:"create",code});
      if (result.status!=="signed") return this.show(result);
      if (!valid(result)) return this.setData({message:"沙箱参数错误，已拦截"});
      wx.setStorageSync(storage,result.orderId);
      this.setData({orderId:result.orderId,message:"等待沙箱收银台…"});
      stage="微信沙箱收银台";
      await new Promise((success,fail)=>wx.requestVirtualPayment({
        mode:"short_series_goods",signData:result.signData,paySig:result.paySig,signature:result.signature,
        success,fail,
      }));
      stage="查单";
      await this.poll();
    } catch (e) {
      this.setData({message:Number(e.errCode)===-2?"已取消，未确认到账":stage+"未完成 "+diagnostic(e)});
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
