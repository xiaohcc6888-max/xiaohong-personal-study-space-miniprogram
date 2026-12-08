const auth = require("../../utils/auth");
const themeUtil = require("../../utils/theme");
const ambient = require("../../utils/ambient");

const LIGHTING_OPTIONS = [
  { key: "auto", label: "跟随此刻" },
  { key: "dawn", label: "晨光" },
  { key: "day", label: "晴昼" },
  { key: "dusk", label: "暮色" },
  { key: "night", label: "华灯" },
];

const CLOCK_MODES = [
  { key: "crest", label: "校徽" },
  { key: "orbital", label: "星轨" },
  { key: "minimal", label: "极简" },
];

const PERIOD_LABELS = {
  dawn: "晨光熹微",
  day: "晴昼朗朗",
  dusk: "暮色温柔",
  night: "华灯静夜",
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

    clockModes: CLOCK_MODES,
    clockMode: "crest",
    lightingOptions: LIGHTING_OPTIONS,
    lightingOverride: "auto",

    livePeriod: "day",
    effectivePeriod: "day",
    effectivePeriodLabel: "晴昼朗朗",
    clockText: "08:00:00",
    dateText: "今日",
    hourDeg: 0,
    minDeg: 0,
    secDeg: 0,
    loggedIn: false,
    entering: false,
  },

  _clockTimer: null,
  _navTimer: null,

  clearNavTimer() {
    if (this._navTimer) {
      clearTimeout(this._navTimer);
      this._navTimer = null;
    }
  },

  pauseCanvases() {
    const building = this.selectComponent && this.selectComponent("#campus3d");
    if (building && typeof building.pauseNow === "function") building.pauseNow();
    const amb = this.selectComponent && this.selectComponent("#ambientCanvas");
    if (amb && typeof amb.pauseNow === "function") amb.pauseNow();
  },

  resumeCanvases() {
    const building = this.selectComponent && this.selectComponent("#campus3d");
    if (building && typeof building.resumeNow === "function") building.resumeNow();
    const amb = this.selectComponent && this.selectComponent("#ambientCanvas");
    if (amb && typeof amb.resumeNow === "function") amb.resumeNow();
  },

  onLoad() {
    themeUtil.applyTheme(this);
    this.updateClock();
  },

  onShow() {
    themeUtil.applyTheme(this);
    this.updateClock();
    this.startClockTimer();
    this.setData({ loggedIn: auth.isLoggedIn(), pageActive: true, entering: false }, () => {
      this.resumeCanvases();
    });
  },

  onHide() {
    this.clearNavTimer();
    this.setData({ pageActive: false, entering: false });
    this.pauseCanvases();
    this.stopClockTimer();
  },

  onUnload() {
    this.clearNavTimer();
    this.setData({ pageActive: false, entering: false });
    this.pauseCanvases();
    this.stopClockTimer();
  },

  onBgTap(e) {
    ambient.burstOnPage(this, e);
  },

  onBgTouchMove(e) {
    ambient.trailOnPage(this, e);
  },

  startClockTimer() {
    this.stopClockTimer();
    this._clockTimer = setInterval(() => {
      this.updateClock();
    }, 1000);
  },

  stopClockTimer() {
    if (this._clockTimer) {
      clearInterval(this._clockTimer);
      this._clockTimer = null;
    }
  },

  updateClock() {
    const info = themeUtil.getPeriodInfo(Date.now());
    const override = this.data.lightingOverride;
    const effective = override === "auto" ? info.key : override;
    const effectiveLabel = PERIOD_LABELS[effective] || info.label;
    const patch = {};
    if (this.data.livePeriod !== info.key) patch.livePeriod = info.key;
    if (this.data.effectivePeriod !== effective) patch.effectivePeriod = effective;
    if (this.data.effectivePeriodLabel !== effectiveLabel) patch.effectivePeriodLabel = effectiveLabel;
    if (this.data.clockText !== info.clockText) patch.clockText = info.clockText;
    if (this.data.dateText !== info.dateText) patch.dateText = info.dateText;
    if (this.data.clockMode !== "minimal") {
      if (this.data.hourDeg !== info.hourDeg) patch.hourDeg = info.hourDeg;
      if (this.data.minDeg !== info.minDeg) patch.minDeg = info.minDeg;
      if (this.data.secDeg !== info.secDeg) patch.secDeg = info.secDeg;
    }
    if (Object.keys(patch).length) {
      this.setData(patch);
    }
  },

  selectClockMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode || mode === this.data.clockMode) return;
    this.setData({ clockMode: mode });
  },

  selectLighting(e) {
    const key = e.currentTarget.dataset.key;
    if (!key) return;
    const effective = key === "auto" ? this.data.livePeriod : key;
    this.setData({
      lightingOverride: key,
      effectivePeriod: effective,
      effectivePeriodLabel: PERIOD_LABELS[effective] || "晴昼朗朗",
    });
  },

  openThemePicker() {
    this.pauseCanvases();
    this.setData({ showThemePicker: true });
  },

  closeThemePicker() {
    this.setData({ showThemePicker: false }, () => {
      this.resumeCanvases();
    });
  },

  onSelectTheme(e) {
    const key = e.detail && e.detail.key;
    if (!key) return;
    themeUtil.setThemeKey(key);
    themeUtil.applyTheme(this, key);
    this.setData({ showThemePicker: false }, () => {
      this.resumeCanvases();
    });
  },

  enterSpace() {
    if (this.data.entering) return;
    this.clearNavTimer();
    this.stopClockTimer();
    this.pauseCanvases();
    const building = this.selectComponent && this.selectComponent("#campus3d");
    if (building && typeof building.teardownCanvas === "function") {
      building.teardownCanvas();
    }
    this.setData({ entering: true, pageActive: false }, () => {
      this._navTimer = setTimeout(() => {
        this._navTimer = null;
        const onFail = () => this.setData({ entering: false, pageActive: true });
        if (auth.isLoggedIn()) {
          wx.switchTab({ url: "/pages/focus/focus", fail: onFail });
        } else {
          wx.navigateTo({ url: "/pages/auth/auth", fail: onFail });
        }
      }, 100);
    });
  },

  onShareAppMessage() {
    return {
      title: "杭师大个人学习空间｜3D 校园封面 · 课表 · 计划 · AI 助教",
      path: "/pages/cover/cover",
    };
  },
});
