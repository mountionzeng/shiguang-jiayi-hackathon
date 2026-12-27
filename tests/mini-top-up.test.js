const test = require("node:test");
const assert = require("node:assert/strict");
const { handleTopUp } = require("../cloudfunctions/getOpenId/miniTopUp");
const vm = require("node:vm");
const fs = require("node:fs");
const ts = require("typescript");
const path = require.resolve("../miniprogram/components/compute-topup/index.ts");
const source = ts.transpileModule(fs.readFileSync(path, "utf8"), {
  compilerOptions: {target: ts.ScriptTarget.ES2020, module:ts.ModuleKind.CommonJS},
}).outputText;

test("cloud only forwards trusted payer, never caller credit or settlement flags", async t => {
  const before = process.env.SHIGUANG_COMPUTE_ENABLED;
  t.after(() => {
    if (before === undefined) delete process.env.SHIGUANG_COMPUTE_ENABLED;
    else process.env.SHIGUANG_COMPUTE_ENABLED = before;
  });
  process.env.SHIGUANG_COMPUTE_ENABLED = "true";
  const context = { OPENID:"payer", APPID:"wx86ae3e9d507ce52d" };
  const post = async (_, action, fields) => ({action,fields});
  const event = {op:"create",openid:"forged",units:10,code:"login",paid:true,userId:1};
  assert.deepEqual(await handleTopUp(context,event,post),{
    action:"topup", fields:{payment:{op:"create",openid:"payer",units:10,code:"login"}},
  });
  for(const invalid of [{op:"settle"},{units:1.1},{units:10001},{units:0}])
    assert.equal((await handleTopUp(context,{...event,...invalid},post)).status,"invalid");
});

function mount(outcome, status, platform = "android", iosEnabled = false) {
  let options;
  const events=[], calls=[];
  const orderId = "12345678-1234-4567-8123-123456789012";
  const wx = {
    getSystemInfoSync:()=>({platform,version:"8.0.68"}),setStorageSync(){},
    login: async () => ({code:"login"}),
    getStorageSync(){},removeStorageSync(){},
    requestVirtualPayment(args){
      if (outcome==="cancel") args.fail({errCode:-2});
      else args.success();
    },
    cloud:{callFunction: async ({data}) => {
      calls.push(data.op);
      if(data.op==="list") return {result:{status:"ready",enabled:true,iosEnabled,orders:[{orderId,units:10,status:"pending"}]}};
      if(data.op==="check") return {result:{status}};
      return {result:{status:"created",orderId,signature:"user",paySig:"pay",
        signData:JSON.stringify({buyQuantity:10,goodsPrice:100,currencyType:"CNY",outTradeNo:orderId.replaceAll("-","")})}};
    }},
  };
  vm.runInNewContext(source,{ wx, Component:o=>options=o, exports:{}, setTimeout:fn=>fn() });
  const page = {...options.methods,data:{...options.data,enabled:true},
    setData(fields){Object.assign(this.data,fields)}, triggerEvent(e){events.push(e)}};
  return {page,events,calls};
}
test("iOS preserves orders while IAP is disabled and only offers checkout after enablement", async()=>{
  for (const enabled of [false,true]) {
    const {page,calls}=mount("success","paid","ios",enabled);
    await page.loadOrders(false);
    assert.equal(page.data.enabled,enabled);
    assert.equal(page.data.orders.length,1);
    if (!enabled) {
      await page.purchase();
      assert.deepEqual(calls,["list"]);
    }
  }
});

test("double tap starts one checkout; only verified payment refreshes wallet",async()=>{
  const {page,calls,events}=mount("success","paid");
  await Promise.all([page.purchase(),page.purchase()]);
  assert.equal(calls.filter(c=>c==="create").length,1);
  assert.deepEqual(events,["credited"]);
});
test("cancel and pending never credit on the client",async()=>{
  for (const outcome of ["success","cancel"]) {
    const {page,events}=mount(outcome,"pending");
    await page.purchase();
    assert.deepEqual(events,[]);
    assert.equal(page.data.busy,false);
    if(outcome==="cancel") assert.match(page.data.message,/取消/);
  }
});
test("reopening checks pending order without starting checkout",async()=>{
  const {page,calls,events}=mount("success","paid");
  await page.loadOrders(true);
  assert.deepEqual(calls,["list","check","list"]);
  assert.deepEqual(events,["credited"]);
});
