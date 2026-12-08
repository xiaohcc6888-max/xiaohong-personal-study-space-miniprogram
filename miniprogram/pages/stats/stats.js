const auth = require("../../utils/auth");
const api = require("../../utils/api");
const statsUtil = require("../../utils/stats");
const themeUtil = require("../../utils/theme");
const ambient = require("../../utils/ambient");
const validate = require("../../utils/validate");
const { STORAGE_KEYS, writeStorage } = require("../../utils/config");

Page({
  data: {
    user: {},
    avatarInitial: "学",
    summary: statsUtil.summarizeStatistics(null, null, Date.now()),
    errorMsg: "",
    loading: false,
    hasLoaded: false,
    pageActive: true,
    pageReady: true,

    showProfileModal: false,
    savingProfile: false,
    profileError: "",
    profileForm: { name: "", bio: "" },

    showPwdModal: false,
    savingPwd: false,
    pwdError: "",
    pwdForm: { currentPassword: "", newPassword: "", confirmPassword: "" },

    themeKey: themeUtil.DEFAULT_THEME_KEY,
    themeClass: `theme-${themeUtil.DEFAULT_THEME_KEY}`,
    themeImage: "/assets/themes/ocean.jpg",
    themeMeta: themeUtil.getTheme(themeUtil.DEFAULT_THEME_KEY),
    themes: themeUtil.THEMES,
    showThemePicker: false,
  },

  onLoad() {
    themeUtil.applyTheme(this);
  },

  onShow() {
    themeUtil.applyTheme(this);
    this.setData({ pageActive: true, pageReady: true });
    if (!auth.ensureLoggedIn()) return;
    const cachedUser = auth.getCachedUser() || {};
    this.setData({
      user: cachedUser,
      avatarInitial: ((cachedUser.name || cachedUser.username || "学").trim()[0] || "学").toUpperCase(),
    });
    this.loadStats();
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

  onPullDownRefresh() {
    if (!auth.ensureLoggedIn()) {
      wx.stopPullDownRefresh();
      return;
    }
    this.loadStats().finally(() => wx.stopPullDownRefresh());
  },

  loadStats() {
    this.setData({ loading: true, errorMsg: "" });
    return Promise.all([api.get("/api/views/statistics"), api.get("/api/stats")])
      .then(([viewData, statsData]) => {
        const user = (viewData && viewData.user) || auth.getCachedUser() || {};
        if (user && user.id) {
          auth.saveSession(auth.getToken(), user);
        }
        const summary = statsUtil.summarizeStatistics(viewData, statsData, Date.now());
        this.setData({
          user,
          avatarInitial: ((user.name || user.username || "学").trim()[0] || "学").toUpperCase(),
          summary,
          loading: false,
          hasLoaded: true,
        });
      })
      .catch((err) => {
        this.setData({
          loading: false,
          hasLoaded: true,
          errorMsg: (err && err.message) || "加载学习统计失败",
        });
      });
  },

  goPlans() {
    writeStorage(STORAGE_KEYS.PLANS_OPEN_TAB, "plans");
    wx.switchTab({ url: "/pages/plans/plans" });
  },

  openDocsInAi() {
    writeStorage(STORAGE_KEYS.PLANS_OPEN_TAB, "docs");
    wx.switchTab({ url: "/pages/plans/plans" });
  },

  openAuditInAi() {
    writeStorage(STORAGE_KEYS.AI_OPEN_PANEL, "audit");
    wx.switchTab({ url: "/pages/ai/ai" });
  },

  onGenerateWeeklyReport() {
    const s = this.data.summary || {};
    const prompt = `请根据我的近期学习数据做一次简洁的本周复盘与下周改进建议：近 7 天共专注 ${s.weekMinutes || 0} 分钟（活跃 ${s.activeDays7 || 0}/7 天），连续打卡 ${s.streakDays || 0} 天，累计完成计划任务 ${s.completedTasks || 0}/${s.totalTasks || 0} 项（总进度 ${s.overallProgress || 0}%）。请指出值得肯定的亮点和1–2个可执行优化点。`;
    writeStorage(STORAGE_KEYS.AI_PENDING_PROMPT, prompt);
    wx.switchTab({ url: "/pages/ai/ai" });
  },

  onShareAppMessage() {
    const s = this.data.summary || {};
    return {
      title: `累计专注 ${s.totalMinutes || 0} 分钟，连续打卡 ${s.streakDays || 0} 天｜我的学习空间`,
      path: "/pages/cover/cover",
    };
  },

  openPlan(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: `/pages/plan-detail/plan-detail?id=${encodeURIComponent(id)}` });
  },

  openProfileModal() {
    const u = this.data.user || {};
    this.setData({
      showProfileModal: true,
      profileError: "",
      profileForm: { name: u.name || "", bio: u.bio || "" },
    });
  },

  closeProfileModal() {
    if (this.data.savingProfile) return;
    this.setData({ showProfileModal: false, profileError: "" });
  },

  noop() {},

  onProfileInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ [`profileForm.${field}`]: e.detail.value, profileError: "" });
  },

  onSaveProfile() {
    if (this._savingProfileLock || this.data.savingProfile) return;
    const validErr = validate.validateProfile(this.data.profileForm);
    if (validErr) {
      this.setData({ profileError: validErr });
      return;
    }
    const name = String(this.data.profileForm.name || "").trim();
    const bio = String(this.data.profileForm.bio || "").trim();
    this._savingProfileLock = true;
    this.setData({ savingProfile: true, profileError: "" });
    api
      .patch("/api/user/profile", { name, bio })
      .then((res) => {
        this._savingProfileLock = false;
        const updated = (res && res.user) || Object.assign({}, this.data.user, { name, bio });
        auth.saveSession(auth.getToken(), updated);
        this.setData({
          user: updated,
          avatarInitial: ((updated.name || updated.username || "学").trim()[0] || "学").toUpperCase(),
          savingProfile: false,
          showProfileModal: false,
        });
        wx.showToast({ title: "资料已更新", icon: "success" });
      })
      .catch((err) => {
        this._savingProfileLock = false;
        const msg = (err && err.message) || "保存失败";
        this.setData({ savingProfile: false, profileError: msg });
        wx.showToast({ title: msg, icon: "none" });
      });
  },

  openThemePicker() {
    this.setData({ showThemePicker: true });
  },

  closeThemePicker() {
    this.setData({ showThemePicker: false });
  },

  onSelectTheme(e) {
    const key = e && e.detail ? e.detail.key : "";
    if (!key) return;
    themeUtil.setThemeKey(key);
    themeUtil.applyTheme(this);
    this.setData({ showThemePicker: false });
  },

  openPwdModal() {
    this.setData({
      showPwdModal: true,
      pwdError: "",
      pwdForm: { currentPassword: "", newPassword: "", confirmPassword: "" },
    });
  },

  closePwdModal() {
    if (this.data.savingPwd) return;
    this.setData({ showPwdModal: false, pwdError: "" });
  },

  onPwdInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ [`pwdForm.${field}`]: e.detail.value, pwdError: "" });
  },

  onSavePwd() {
    if (this._savingPwdLock || this.data.savingPwd) return;
    const validErr = validate.validatePasswordChange(this.data.pwdForm);
    if (validErr) {
      this.setData({ pwdError: validErr });
      return;
    }
    const { currentPassword, newPassword } = this.data.pwdForm;
    this._savingPwdLock = true;
    this.setData({ savingPwd: true, pwdError: "" });
    api
      .post("/api/auth/change-password", { currentPassword, newPassword })
      .then(() => {
        this._savingPwdLock = false;
        this.setData({ savingPwd: false, showPwdModal: false });
        wx.showToast({ title: "密码已更新", icon: "success" });
      })
      .catch((err) => {
        this._savingPwdLock = false;
        this.setData({
          savingPwd: false,
          pwdError: (err && err.message) || "修改密码失败，请核对当前密码",
        });
      });
  },

  goCover() {
    wx.reLaunch({ url: "/pages/cover/cover" });
  },

  onSignOut() {
    wx.showModal({
      title: "退出登录",
      content: "确定要退出当前学习空间账号吗？",
      confirmColor: "#cf3a47",
      success: (res) => {
        if (!res.confirm) return;
        auth.signOut().finally(() => {
          const app = getApp();
          if (app) app.globalData.user = null;
          wx.reLaunch({ url: "/pages/auth/auth" });
        });
      },
    });
  },
});
