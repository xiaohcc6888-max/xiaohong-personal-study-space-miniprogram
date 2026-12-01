const auth = require("../../utils/auth");
const api = require("../../utils/api");
const themeUtil = require("../../utils/theme");
const ambient = require("../../utils/ambient");
const validate = require("../../utils/validate");

const STATUS_LABELS = {
  active: "进行中",
  paused: "已暂停",
  completed: "已完成",
  archived: "已归档",
};

Page({
  data: {
    themeKey: themeUtil.DEFAULT_THEME_KEY,
    themeClass: "theme-ocean",
    themeImage: "/assets/themes/ocean.jpg",
    themeMeta: themeUtil.getTheme(themeUtil.DEFAULT_THEME_KEY),
    themes: themeUtil.THEMES,
    showThemePicker: false,
    pageActive: true,
    pageReady: true,

    plans: [],
    loading: false,
    errorMsg: "",
    showCreateModal: false,
    showAiModal: false,
    submitting: false,
    modalError: "",
    manualForm: { name: "", goal: "", initialTasks: "" },
    aiForm: { name: "", goal: "", weeks: "4", hoursPerDay: "1.5", notes: "" },
  },

  onLoad() {
    themeUtil.applyTheme(this);
  },

  onShow() {
    themeUtil.applyTheme(this);
    this.setData({ pageActive: true, pageReady: true });
    if (!auth.ensureLoggedIn()) return;
    this.loadPlans();
  },

  onHide() {
    this.setData({ pageActive: false });
  },

  onUnload() {
    this.setData({ pageActive: false });
  },

  onBgTap(e) {
    ambient.burstOnPage(this, e);
  },

  onBgTouchMove(e) {
    ambient.trailOnPage(this, e);
  },

  openThemePicker() {
    this.setData({ showThemePicker: true });
  },

  closeThemePicker() {
    this.setData({ showThemePicker: false });
  },

  onSelectTheme(e) {
    const key = e.detail && e.detail.key;
    if (!key) return;
    themeUtil.setThemeKey(key);
    themeUtil.applyTheme(this, key);
    this.setData({ showThemePicker: false });
  },

  onPullDownRefresh() {
    if (!auth.ensureLoggedIn()) {
      wx.stopPullDownRefresh();
      return;
    }
    this.loadPlans().finally(() => wx.stopPullDownRefresh());
  },

  loadPlans() {
    this.setData({ loading: true, errorMsg: "" });
    return api
      .get("/api/plans")
      .then((res) => {
        const list = ((res && res.plans) || []).map((p) =>
          Object.assign({}, p, {
            statusLabel: STATUS_LABELS[p.status] || "进行中",
          }),
        );
        this.setData({ plans: list, loading: false });
      })
      .catch((err) => {
        this.setData({
          loading: false,
          errorMsg: (err && err.message) || "加载计划失败",
        });
      });
  },

  openDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: `/pages/plan-detail/plan-detail?id=${encodeURIComponent(id)}` });
  },

  openCreateModal() {
    this.setData({
      showCreateModal: true,
      showAiModal: false,
      modalError: "",
      manualForm: { name: "", goal: "", initialTasks: "" },
    });
  },

  openAiModal() {
    this.setData({
      showAiModal: true,
      showCreateModal: false,
      modalError: "",
      aiForm: { name: "", goal: "", weeks: "4", hoursPerDay: "1.5", notes: "" },
    });
  },

  closeModals() {
    if (this.data.submitting) return;
    this.setData({ showCreateModal: false, showAiModal: false, modalError: "" });
  },

  noop() {},

  onFormInput(e) {
    const { form, field } = e.currentTarget.dataset;
    this.setData({ [`${form}.${field}`]: e.detail.value, modalError: "" });
  },

  onCreateManual() {
    if (this._submittingPlanLock || this.data.submitting) return;
    const validErr = validate.validatePlanManual(this.data.manualForm);
    if (validErr) {
      this.setData({ modalError: validErr });
      return;
    }
    const { name, goal, initialTasks } = this.data.manualForm;
    const cleanName = String(name || "").trim();
    const taskLines = String(initialTasks || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `- [ ] ${line}`)
      .join("\n");

    const document = `# ${cleanName}\n\n## 目标\n${String(goal || "").trim() || "填写学习目标"}\n\n## 计划说明\n\n## 学习指导\n\n## 任务安排\n${taskLines ? taskLines + "\n" : ""}`;

    this._submittingPlanLock = true;
    this.setData({ submitting: true, modalError: "" });
    api
      .post("/api/plans", {
        name: cleanName,
        goal: String(goal || "").trim(),
        document,
      })
      .then((res) => {
        this._submittingPlanLock = false;
        this.setData({ submitting: false, showCreateModal: false });
        wx.showToast({ title: "计划已创建", icon: "success" });
        const createdId = res && res.plan && res.plan.id;
        if (createdId) {
          wx.navigateTo({ url: `/pages/plan-detail/plan-detail?id=${encodeURIComponent(createdId)}` });
        } else {
          this.loadPlans();
        }
      })
      .catch((err) => {
        this._submittingPlanLock = false;
        this.setData({
          submitting: false,
          modalError: (err && err.message) || "创建计划失败",
        });
      });
  },

  onGenerateAiPlan() {
    if (this._submittingPlanLock || this.data.submitting) return;
    const validErr = validate.validatePlanAi(this.data.aiForm);
    if (validErr) {
      this.setData({ modalError: validErr });
      return;
    }
    const { name, goal, weeks, hoursPerDay, notes } = this.data.aiForm;
    const cleanName = String(name || "").trim();
    const cleanGoal = String(goal || "").trim();
    const weeksNum = Number(String(weeks).trim());
    const hoursNum = Number(String(hoursPerDay).trim());

    this._submittingPlanLock = true;
    this.setData({ submitting: true, modalError: "" });
    api
      .post(
        "/api/plans/ai",
        {
          name: cleanName,
          goal: cleanGoal,
          weeks: weeksNum,
          hoursPerDay: hoursNum,
          notes: String(notes || "").trim() || undefined,
        },
        { timeout: 65000 },
      )
      .then((res) => {
        this._submittingPlanLock = false;
        this.setData({ submitting: false, showAiModal: false });
        wx.showToast({ title: "AI 计划已生成", icon: "success" });
        const createdId = res && res.plan && res.plan.id;
        if (createdId) {
          wx.navigateTo({ url: `/pages/plan-detail/plan-detail?id=${encodeURIComponent(createdId)}` });
        } else {
          this.loadPlans();
        }
      })
      .catch((err) => {
        this._submittingPlanLock = false;
        this.setData({
          submitting: false,
          modalError: (err && err.message) || "AI 生成计划失败，请稍后重试",
        });
      });
  },
});
