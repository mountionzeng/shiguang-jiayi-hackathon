type Order = { orderId: string; units: number; status: string };
type Result = {
  status: string; enabled?: boolean; iosEnabled?: boolean; orders?: Order[];
  orderId?: string; signData?: string; paySig?: string; signature?: string;
};
async function call(op: string, fields: Record<string, unknown> = {}): Promise<Result> {
  try {
    const result = await wx.cloud.callFunction({ name: "getOpenId", data: { action: "miniTopUp", op, ...fields } });
    return result.result as Result || { status: "unavailable" };
  } catch { return { status: "unavailable" }; }
}

function supportsCheckout(iosEnabled = false) {
  if (typeof wx.requestVirtualPayment !== "function") return false;
  const info = wx.getSystemInfoSync();
  if (info.platform !== "ios") return true;
  if (!iosEnabled) return false;
  const [major, minor, patch] = info.version.split(".").map(Number);
  return major > 8 || (major === 8 && (minor > 0 || (minor === 0 && patch >= 68)));
}

function pay(result: Result, units: number) {
  if (!result.signData || !result.signature || !result.paySig || !result.orderId) throw Error();
  const data = JSON.parse(result.signData);
  if (data.buyQuantity !== units || data.goodsPrice !== 100 || data.currencyType !== "CNY" ||
    data.outTradeNo !== result.orderId.replace(/-/g, "")) throw Error();
  return new Promise<string>(resolve => wx.requestVirtualPayment({
    // WeChat requires the original signed JSON string despite the object type in the SDK.
    signData: result.signData as unknown as WechatMiniprogram.RequestVirtualPaymentOption["signData"],
    paySig: result.paySig!, signature: result.signature!, mode: "short_series_goods",
    success: () => resolve("submitted"),
    fail: error => resolve(Number(error.errCode) === -2 || /cancel/i.test(error.errMsg) ? "cancel" : "unknown"),
  }));
}

const gone = new WeakSet<object>();
const loading = new WeakSet<object>();
Component({
  data: {
    expanded: false, enabled: false, choices: [10, 30, 100], quantity: "10", valid: true,
    busy: false, message: "", orders: [] as (Order & { tail: string })[],
  },
  pageLifetimes: { show() { void this.loadOrders(true); } },
  lifetimes: { attached() { void this.loadOrders(true); }, detached() { gone.add(this); } },
  methods: {
    toggle() { this.setData({ expanded: !this.data.expanded }); },
    choose(e: WechatMiniprogram.TouchEvent) {
      if (!this.data.busy) this.setData({ quantity: String(e.currentTarget.dataset.units), valid: true });
    },
    edit(e: WechatMiniprogram.Input) {
      const quantity = e.detail.value;
      this.setData({ quantity, valid: /^[1-9]\d{0,4}$/.test(quantity) && Number(quantity) <= 10000 });
    },
    async loadOrders(recover: boolean) {
      if (loading.has(this) || gone.has(this) || (recover && this.data.busy)) return;
      loading.add(this);
      const result = await call("list");
      loading.delete(this);
      if (gone.has(this)) return;
      if (result.status !== "ready") {
        if (result.status !== "unavailable") this.setData({ enabled: false, orders: [] });
        return;
      }
      const orders = (result.orders || []).map(order => ({ ...order, tail: order.orderId.slice(-6) }));
      this.setData({ enabled: !!result.enabled && supportsCheckout(result.iosEnabled), orders });
      const ack = wx.getStorageSync("xpayAck");
      const pending = orders.find(o => o.orderId === ack) || orders.find(o => o.status === "pending");
      if (recover && pending && !this.data.busy) await this.verify(pending.orderId, false);
    },
    async check(e: WechatMiniprogram.TouchEvent) {
      if (!this.data.busy) await this.verify(String(e.currentTarget.dataset.id), true);
    },
    async verify(orderId: string, explicit: boolean) {
      this.setData({ busy: true });
      try {
        for (let n = 0; n < (explicit ? 4 : 1); n++) {
          if (n) await new Promise(resolve => setTimeout(resolve, n * 1000));
          if (gone.has(this)) return;
          const result = await call("check", { orderId });
          if (gone.has(this)) return;
          if (result.status === "paid" || result.status === "retry_ack") {
            if (result.status === "retry_ack") wx.setStorageSync("xpayAck", orderId);
            else if (wx.getStorageSync("xpayAck") === orderId) wx.removeStorageSync("xpayAck");
            this.setData({ message: "算力已到账" });
            this.triggerEvent("credited");
            await this.loadOrders(false);
            return;
          }
          if (result.status === "closed") {
            this.setData({ orders: this.data.orders.map(o => o.orderId === orderId ? { ...o, status: "closed" } : o) });
            if (explicit) this.setData({ message: "订单已关闭" });
            return;
          }
          if (result.status !== "pending") break;
        }
        if (explicit) this.setData({ message: "暂未确认到账。如已扣款，请稍后查到账情况，勿重复付款。" });
      } finally { if (!gone.has(this)) this.setData({ busy: false }); }
    },
    async purchase() {
      if (this.data.busy || !this.data.valid || !this.data.enabled) return;
      const units = Number(this.data.quantity);
      this.setData({ busy: true, message: "" });
      try {
        const { code } = await wx.login({});
        const result = await call("create", { code, units });
        if (gone.has(this)) return;
        if (result.status !== "created" || !result.orderId) throw Error();
        const outcome = await pay(result, units);
        if (gone.has(this)) return;
        if (outcome !== "cancel") wx.setStorageSync("xpayAck", result.orderId);
        await this.loadOrders(false);
        if (outcome === "cancel") this.setData({ message: "已取消支付" });
        else await this.verify(result.orderId, true);
      } catch {
        this.setData({ message: "暂时无法发起支付，请检查微信版本或稍后重试。" });
      } finally { if (!gone.has(this)) this.setData({ busy: false }); }
    },
  },
});
