const auth = require("../../utils/auth");
const themeUtil = require("../../utils/theme");
const ambient = require("../../utils/ambient");

Page({
  data: {
    themeKey: themeUtil.DEFAULT_THEME_KEY,
    themeClass: "theme-ocean",
    themeImage: "/assets/themes/ocean.jpg",
    themeMeta: themeUtil.getTheme(themeUtil.DEFAULT_THEME_KEY),
    themes: themeUtil.THEMES,
    showThemePicker: false,
    pageActive: true,

    mode: "login",
    username: "",
    password: "",
    showPassword: false,
    loading: false,
    errorMsg: "",
  },

  pauseAmbient() {
    const amb = this.selectComponent && this.selectComponent("#ambientCanvas");
    if (amb && typeof amb.pauseNow === "function") amb.pauseNow();
  },

  onLoad() {
    themeUtil.applyTheme(this);

    if (auth.isLoggedIn()) {
      auth
        .fetchSession()
        .then((session) => {
          if (session && session.user) {
            const app = getApp();
            if (app) app.globalData.user = session.user;
            this.pauseAmbient();
            this.setData({ pageActive: false });
            wx.switchTab({ url: "/pages/focus/focus" });
          }
        })
        .catch(() => {});
    }
  },

  onShow() {
    themeUtil.applyTheme(this);
    this.setData({ pageActive: true });
    const amb = this.selectComponent && this.selectComponent("#ambientCanvas");
    if (amb && typeof amb.resumeNow === "function") amb.resumeNow();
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

  backToCover() {
    wx.navigateBack({
      fail() {
        wx.reLaunch({ url: "/pages/cover/cover" });
      },
    });
  },

  switchMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode !== "login" && mode !== "register") return;
    this.setData({ mode, errorMsg: "" });
    wx.setNavigationBarTitle({
      title: mode === "login" ? "登录学习空间" : "创建学习空间账号",
    });
  },

  onUsernameInput(e) {
    this.setData({ username: e.detail.value, errorMsg: "" });
  },

  onPasswordInput(e) {
    this.setData({ password: e.detail.value, errorMsg: "" });
  },

  togglePassword() {
    this.setData({ showPassword: !this.data.showPassword });
  },

  onSubmit() {
    if (this._submittingLock || this.data.loading) return;
    const { mode, username, password } = this.data;
    const validationErr = auth.validateCredentials(username, password);
    if (validationErr) {
      this.setData({ errorMsg: validationErr });
      return;
    }

    this._submittingLock = true;
    this.setData({ loading: true, errorMsg: "" });
    const action = mode === "login" ? auth.signIn(username, password) : auth.signUp(username, password);
    action
      .then((res) => {
        const app = getApp();
        if (app) app.globalData.user = res.user;
        this.pauseAmbient();
        this.setData({ pageActive: false });
        wx.switchTab({
          url: "/pages/focus/focus",
          complete: () => {
            this._submittingLock = false;
            this.setData({ loading: false });
          },
        });
      })
      .catch((err) => {
        this._submittingLock = false;
        this.setData({
          loading: false,
          errorMsg: (err && err.message) || "登录失败，请核对后重试",
        });
      });
  },
});
