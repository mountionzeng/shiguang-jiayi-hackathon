/**
 * 文章篇幅档位（短/中/长），沿用网页版 300/800/1500 口径。
 * 只负责展示与回调；实际透传在页面/服务层完成，不传时服务层保持旧 500 字契约。
 */
Component({
  properties: {
    value: { type: String, value: "medium" },
  },
  data: {
    options: [
      { key: "short", label: "短篇 · 约 300 字" },
      { key: "medium", label: "中篇 · 约 800 字" },
      { key: "long", label: "长篇 · 约 1500 字" },
    ],
  },
  methods: {
    choose(event: { currentTarget: { dataset: { key?: string } } }) {
      const length = event.currentTarget.dataset.key;
      if (!length || length === this.data.value) return;
      this.triggerEvent("pick", { length });
    },
  },
});
