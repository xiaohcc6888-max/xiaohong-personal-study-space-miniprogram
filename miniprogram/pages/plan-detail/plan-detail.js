const auth = require("../../utils/auth");
const api = require("../../utils/api");
const statsUtil = require("../../utils/stats");
const markdown = require("../../utils/markdown");
const themeUtil = require("../../utils/theme");
const ambient = require("../../utils/ambient");
const validate = require("../../utils/validate");

const STATUS_OPTIONS = [
  { value: "active", label: "进行中" },
  { value: "paused", label: "已暂停" },
  { value: "completed", label: "已完成" },
];

const STATUS_MAP = {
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

    planId: "",
    plan: null,
    tasks: [],
    completedCount: 0,
    progress: 0,
    statusLabel: "进行中",
    statusOptions: STATUS_OPTIONS,
    docBlocks: [],
    docExpanded: false,
    newTaskTitle: "",
    addingTask: false,
    loading: false,
    errorMsg: "",
  },

  onLoad(query) {
    themeUtil.applyTheme(this);
    const id = query && query.id ? decodeURIComponent(query.id) : "";
    this.setData({ planId: id });
  },

  onShow() {
    themeUtil.applyTheme(this);
    this.setData({ pageActive: true, pageReady: true });
    if (!auth.ensureLoggedIn()) return;
    if (this.data.planId) {
      this.loadDetail();
    }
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
    this.loadDetail().finally(() => wx.stopPullDownRefresh());
  },

  applyTaskMetrics(tasks) {
    const completedCount = tasks.filter((t) => t.status === "done").length;
    const progress = tasks.length ? Math.round((completedCount / tasks.length) * 100) : 0;
    this.setData({ tasks, completedCount, progress });
  },

  loadDetail() {
    const id = this.data.planId;
    if (!id) return Promise.resolve();
    this.setData({ loading: true, errorMsg: "" });
    return Promise.all([api.get(`/api/plans/${id}`), api.get(`/api/plans/${id}/tasks`)])
      .then(([plan, taskRes]) => {
        const tasks = statsUtil.sortPlanTasks((taskRes && taskRes.tasks) || []);
        this.setData({
          plan,
          statusLabel: STATUS_MAP[plan.status] || "进行中",
          docBlocks: markdown.parseMarkdownBlocks(plan.document || ""),
          loading: false,
        });
        this.applyTaskMetrics(tasks);
        wx.setNavigationBarTitle({ title: plan.name || "计划详情" });
      })
      .catch((err) => {
        this.setData({
          loading: false,
          errorMsg: (err && err.message) || "加载计划详情失败",
        });
      });
  },

  onToggleTask(e) {
    const taskId = e.currentTarget.dataset.id;
    this._togglingTaskIds = this._togglingTaskIds || {};
    if (!taskId || this._togglingTaskIds[taskId]) return;
    const target = this.data.tasks.find((t) => t.id === taskId);
    if (!target) return;
    this._togglingTaskIds[taskId] = true;
    const prevStatus = target.status;
    const nextStatus = prevStatus === "done" ? "pending" : "done";
    const nextTasks = this.data.tasks.map((t) =>
      t.id === taskId ? Object.assign({}, t, { status: nextStatus }) : t,
    );
    this.applyTaskMetrics(nextTasks);

    api
      .patch(`/api/plans/${this.data.planId}/tasks`, {
        taskId,
        status: nextStatus,
      })
      .then(() => {
        delete this._togglingTaskIds[taskId];
        // 同步刷新计划文档块，保证勾选框一致
        return api.get(`/api/plans/${this.data.planId}`).then((plan) => {
          this.setData({
            plan,
            docBlocks: markdown.parseMarkdownBlocks(plan.document || ""),
          });
        });
      })
      .catch((err) => {
        delete this._togglingTaskIds[taskId];
        const reverted = this.data.tasks.map((t) =>
          t.id === taskId ? Object.assign({}, t, { status: prevStatus }) : t,
        );
        this.applyTaskMetrics(reverted);
        wx.showToast({ title: (err && err.message) || "更新任务失败", icon: "none" });
      });
  },

  onTaskInput(e) {
    this.setData({ newTaskTitle: e.detail.value });
  },

  onAddTask() {
    if (this._addingTaskLock || this.data.addingTask || !this.data.plan) return;
    const validErr = validate.validateTaskTitle(this.data.newTaskTitle);
    if (validErr) {
      wx.showToast({ title: validErr, icon: "none" });
      return;
    }
    const title = String(this.data.newTaskTitle || "").trim();
    this._addingTaskLock = true;
    this.setData({ addingTask: true, errorMsg: "" });
    let nextDoc = "";
    try {
      nextDoc = statsUtil.appendTaskToPlanDocument(
        this.data.plan.document,
        title,
        this.data.plan.name,
      );
    } catch (e) {
      this._addingTaskLock = false;
      this.setData({ addingTask: false });
      wx.showToast({ title: e.message || "格式不正确", icon: "none" });
      return;
    }

    api
      .patch(`/api/plans/${this.data.planId}`, {
        document: nextDoc,
        baseUpdatedAt: this.data.plan.updatedAt,
      })
      .then(() => {
        this._addingTaskLock = false;
        this.setData({ newTaskTitle: "", addingTask: false });
        return this.loadDetail();
      })
      .catch((err) => {
        this._addingTaskLock = false;
        this.setData({
          addingTask: false,
          errorMsg: (err && err.message) || "新增任务失败",
        });
        if (err && err.statusCode === 409) {
          wx.showToast({ title: "计划已在其他端更新，已自动刷新", icon: "none" });
          this.loadDetail();
        }
      });
  },

  onChangeStatus(e) {
    const status = e.currentTarget.dataset.status;
    if (this._changingStatusLock || !this.data.plan || this.data.plan.status === status) return;
    this._changingStatusLock = true;
    api
      .patch(`/api/plans/${this.data.planId}`, {
        status,
        baseUpdatedAt: this.data.plan.updatedAt,
      })
      .then((updated) => {
        this._changingStatusLock = false;
        this.setData({
          plan: updated,
          statusLabel: STATUS_MAP[updated.status] || "进行中",
        });
        wx.showToast({ title: `状态已切换为「${STATUS_MAP[status]}」`, icon: "none" });
      })
      .catch((err) => {
        this._changingStatusLock = false;
        if (err && err.statusCode === 409) {
          wx.showToast({ title: "计划已在其他端更新，已自动刷新", icon: "none" });
          this.loadDetail();
          return;
        }
        wx.showToast({ title: (err && err.message) || "修改状态失败", icon: "none" });
      });
  },

  goPlans() {
    wx.switchTab({ url: "/pages/plans/plans" });
  },

  toggleDocExpanded() {
    this.setData({ docExpanded: !this.data.docExpanded });
  },

  onDeletePlan() {
    if (this._deletingPlanLock) return;
    wx.showModal({
      title: "删除计划",
      content: `确定要删除「${(this.data.plan && this.data.plan.name) || "此计划"}」及其所有任务吗？`,
      confirmColor: "#cf3a47",
      success: (res) => {
        if (!res.confirm || this._deletingPlanLock) return;
        this._deletingPlanLock = true;
        api
          .del(`/api/plans/${this.data.planId}`)
          .then(() => {
            this._deletingPlanLock = false;
            wx.showToast({ title: "计划已删除", icon: "success" });
            setTimeout(() => {
              wx.navigateBack({
                fail() {
                  wx.switchTab({ url: "/pages/plans/plans" });
                },
              });
            }, 400);
          })
          .catch((err) => {
            this._deletingPlanLock = false;
            wx.showToast({ title: (err && err.message) || "删除失败", icon: "none" });
          });
      },
    });
  },
});
