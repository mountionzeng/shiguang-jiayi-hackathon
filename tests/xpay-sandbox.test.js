const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {run,mac}=require("../cloudfunctions/xpaySandbox/sandbox");
const ctx={APPID:"wx86ae3e9d507ce52d",OPENID:"fake_tester"};
const cfg={XPAY_TESTER_HASH:crypto.createHash("sha256").update(ctx.APPID+":"+ctx.OPENID).digest("hex"),
  XPAY_SANDBOX_KEY:"test-only", WECHAT_APP_SECRET:"test-secret"};
const start={op:"create",code:"mock-login"};

test("matches WeChat developer guide payment and session signature vectors",()=>{
  const body='{"openid": "xxx", "user_ip": "127.0.0.1", "env": 0}';
  assert.equal(mac("12345","/xpay/query_user_balance&"+body),"c37809f27c6d7fd1837ad2500a04512b66b34fd793a39a385fade56dca89a4b5");
  assert.equal(mac("9hAb/NEYUlkaMBEsmFgzig==",body),"089d9e8dc5d308977360c4b79ec600a93d736802802a807d634192328032f6c7");
});
test("rejects missing credentials, wrong tester, tampered requests and login mismatch",async()=>{
  const unused=()=>{throw Error("unexpected")};
  assert.equal((await run(ctx,start,{...cfg,XPAY_SANDBOX_KEY:""},unused)).status,"unconfigured");
  assert.equal((await run({...ctx,OPENID:"other"},start,cfg,unused)).status,"not_allowed");
  for (const change of [{env:0},{units:1},{openid:"other"},{productId:"other"}])
    assert.equal((await run(ctx,{...start,...change},cfg,unused)).status,"invalid");
  assert.equal((await run(ctx,start,cfg,async()=>({openid:"other",session_key:"wrong"}))).status,"login_failed");
});
test("probe validates tester and configuration without making any WeChat request",async()=>{
  const unused=()=>assert.fail("probe must not call WeChat");
  assert.deepEqual(await run(ctx,{op:"probe"},cfg,unused),{status:"configured"});
  assert.deepEqual(await run(ctx,{op:"probe"},{...cfg,XPAY_SANDBOX_KEY:""},unused),{status:"unconfigured"});
  assert.equal((await run(ctx,{op:"probe"},{},unused)).status,"not_allowed");
});

async function fixture(change={}) {
  let deliveries=0;
  let queriedId;
  const calls=[];
  async function send(path,query,raw){
    calls.push(path);
    if(path==="/sns/jscode2session") return {openid:ctx.OPENID,session_key:"test-session"};
    if(path==="/cgi-bin/stable_token") return {access_token:"test-token"};
    const body=JSON.parse(raw);
    assert.equal(body.env,1);
    assert.equal(query.access_token,"test-token");
    assert.equal(query.pay_sig,mac(cfg.XPAY_SANDBOX_KEY,path+"&"+raw));
    if(path==="/xpay/query_order"){
      queriedId=body.order_id;
      return {errcode:0,order:{order_id:body.order_id,env_type:2,order_type:0,wx_order_id:"wx",
        paid_time:123,status:deliveries?4:2,order_fee:1000,paid_fee:1000,left_fee:1000,...change}};
    }
    assert.equal(path,"/xpay/notify_provide_goods");
    assert.deepEqual(body,{env:1,order_id:queriedId});
    deliveries++;
    return {errcode:0};
  }
  const signed=await run(ctx,start,cfg,send);
  const check=(orderId=signed.orderId)=>run(ctx,{op:"check",orderId},cfg,send);
  return {signed,check,calls,deliveries:()=>deliveries,send};
}
test("sandbox-only 10 unit order checks delivery and has no repeat credit",async()=>{
  const {signed,check,deliveries,calls}=await fixture();
  assert.equal(signed.status,"signed");
  assert.equal(signed.signature,mac("test-session",signed.signData));
  assert.equal(signed.paySig,mac(cfg.XPAY_SANDBOX_KEY,"requestVirtualPayment&"+signed.signData));
  assert.equal((await check("sb"+"0".repeat(30))).status,"invalid");
  assert.equal(calls.length,1);
  assert.equal((await check()).status,"confirming");
  for(let n=0;n<2;n++) assert.deepEqual(await check(),{status:"verified",orderId:signed.orderId,testUnits:10});
  assert.equal(deliveries(),1);
});
test("no delivery for production, underpayment, refund, wrong order, closed or pending",async()=>{
  for(const change of [{env_type:1},{paid_fee:1},{order_fee:1},{left_fee:0},{refund_fee:10},{order_type:7},
    {order_id:"forged"},{status:6},{status:1}]) {
    const f=await fixture(change);
    assert.notEqual((await f.check()).status,"verified");
    assert.equal(f.deliveries(),0);
  }
});
function entry(send,context=ctx) {
  const src=require("node:fs").readFileSync(require.resolve("../cloudfunctions/xpaySandbox/index.js"),"utf8");
  const handler={};
  require("node:vm").runInNewContext(src,{exports:handler,process:{env:cfg},require(name){
    if(name==="wx-server-sdk") return {init(){},getWXContext:()=>context};
    assert.equal(name,"./sandbox");
    return {run:(c,event,config)=>run(c,event,config,send)};
  }});
  return handler.main;
}
test("cloud metadata cannot override sandbox identity or request fields",async()=>{
  const main=entry(()=>assert.fail("no network"));
  const event={payment:{op:"probe"},userInfo:{openId:"other"},extraMetadata:true};
  assert.equal((await main(event)).status,"configured");
  assert.equal((await main({payment:{...start,env:0}})).status,"invalid");
  assert.equal((await main(start)).status,"denied");
  assert.equal((await entry(null,{...ctx,OPENID:"other"})({...event,userInfo:{openId:ctx.OPENID}})).status,"not_allowed");
});
test("isolated client calls only sandbox function and blocks a live signed payload", async()=>{
  const src=require("node:fs").readFileSync(require.resolve("../tools/xpay-sandbox/client/checkout.js"),"utf8");
  for(const mode of ["success","wrong-env","cancel","ios"]){
    const f=await fixture();
    let page, launched=0;
    const wx={getAccountInfoSync:()=>({miniProgram:{envVersion:"develop",appId:ctx.APPID}}),
      getSystemInfoSync:()=>({platform:mode==="ios"?"ios":"android"}),
      getStorageSync(){},setStorageSync(){},login:async()=>({code:"mock-login"}),
      cloud:{callFunction:async({name,data})=>{
        assert.equal(name,"xpaySandbox");
        const result=await entry(f.send)({...data,userInfo:{},extraMetadata:true});
        if(mode==="wrong-env" && result.signData) result.signData=JSON.stringify({...JSON.parse(result.signData),env:0});
        return {result};
      }},
      requestVirtualPayment(args){
        launched++;
        assert.equal(JSON.parse(args.signData).env,1);
        if(mode==="cancel") args.fail({errCode:-2}); else args.success();
      }};
    require("node:vm").runInNewContext(src,{wx,Page:o=>page=o,setTimeout:fn=>fn()});
    page.setData=fields=>Object.assign(page.data,fields);
    page.onLoad();
    await page.probe();
    assert.match(page.data.message,/已通过账号/);
    await Promise.all([page.start(),page.start()]);
    assert.equal(launched,mode==="wrong-env"||mode==="ios"?0:1);
    assert.equal(f.deliveries(),mode==="success"?1:0);
    assert.equal(page.data.message.includes("已支付并发货"),mode==="success");
  }
});
