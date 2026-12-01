const ROUTE_META = {
  focus: { title: "自习空间", subtitle: "汇聚专注节奏与今日安排" },
  schedule: { title: "课程表", subtitle: "展开本周课节与日程坐标" },
  plans: { title: "学习计划", subtitle: "梳理阶段目标与任务路径" },
  "plan-detail": { title: "学习路径详情", subtitle: "正在展开任务清单与正文" },
  stats: { title: "学习统计", subtitle: "汇总专注曲线与成长轨迹" },
  ai: { title: "AI 学习伙伴", subtitle: "正在同步今日学习上下文" },
  default: { title: "学习空间", subtitle: "正在静谧呈现" },
};

function resolveIconKind(variant) {
  if (variant === "schedule") return "schedule";
  if (variant === "plans" || variant === "plan-detail") return "plans";
  if (variant === "stats") return "stats";
  if (variant === "ai") return "ai";
  return "focus";
}

Component({
  properties: {
    variant: {
      type: String,
      value: "default",
    },
    title: {
      type: String,
      value: "",
    },
    subtitle: {
      type: String,
      value: "",
    },
    compact: {
      type: Boolean,
      value: false,
    },
    showSkeleton: {
      type: Boolean,
      value: true,
    },
  },

  data: {
    iconKind: "focus",
    displayTitle: ROUTE_META.default.title,
    displaySubtitle: ROUTE_META.default.subtitle,
  },

  lifetimes: {
    attached() {
      this.syncDisplay();
    },
  },

  observers: {
    "variant, title, subtitle"() {
      this.syncDisplay();
    },
  },

  methods: {
    syncDisplay() {
      const variant = this.data.variant || "default";
      const meta = ROUTE_META[variant] || ROUTE_META.default;
      const customTitle = String(this.data.title || "").trim();
      const customSubtitle = String(this.data.subtitle || "").trim();
      this.setData({
        iconKind: resolveIconKind(variant),
        displayTitle: customTitle || meta.title,
        displaySubtitle: customSubtitle || meta.subtitle,
      });
    },
  },
});
