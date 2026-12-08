const auth = require("../../utils/auth");
const api = require("../../utils/api");
const timerUtil = require("../../utils/timer");
const campusDay = require("../../utils/campus-day");
const themeUtil = require("../../utils/theme");
const ambient = require("../../utils/ambient");
const { STORAGE_KEYS, readStorage, writeStorage, removeStorage } = require("../../utils/config");
const validate = require("../../utils/validate");
const reminder = require("../../utils/reminder");

const FOCUS_QUOTES = [
  "把这一段时间留给眼前的事，专注会慢慢长出形状。",
  "沉入此刻的安静里，每一分钟都会变成扎实的前行。",
  "不必一次做完所有事，先温柔而坚定地走好这 25 分钟。",
  "风吹过仓前校园的树梢，学习也在静水深流地生长。",
];

Page({
  data: {
    authReady: false,
    pageReady: true,
    themeKey: themeUtil.DEFAULT_THEME_KEY,
    themeClass: "theme-ocean",
    themeImage: "/assets/themes/ocean.jpg",
    themeMeta: themeUtil.getTheme(themeUtil.DEFAULT_THEME_KEY),
    themes: themeUtil.THEMES,
    showThemePicker: false,
    pageActive: true,

    presets: timerUtil.FOCUS_PRESETS,
    customPresets: timerUtil.EXAM_CUSTOM_PRESETS,
    presetIndex: 0,
    isCustomPreset: false,
    showCustomPanel: false,
    customMinutesInput: "120",
    timeAnimPhase: 0,
    completedDots: [],
    timer: timerUtil.createInitialState(timerUtil.DEFAULT_FOCUS_MINUTES),
    countdownText: "25:00",
    progressPercent: 0,
    rightArcDeg: -135,
    leftArcDeg: -135,
    immersive: false,
    holdExiting: false,
    quoteIdx: 0,
    quoteAnimPhase: 0,
    currentQuote: FOCUS_QUOTES[0],
    pendingSyncCount: 0,

    dateLabel: "",
    timeText: "",
    greeting: { title: "你好，进入学习节奏", subtitle: "" },
    courseStatus: {
      title: "正在读取今日课表…",
      detail: "",
      todayCount: 0,
    },
    todayFocusMinutes: 0,
    courses: [],

    todos: [],
    pendingTodoCount: 0,
    doneTodoCount: 0,
    newTodoTitle: "",
    loadingTodos: false,
    addingTodo: false,
    errorMsg: "",
    boundTask: null,
    showTaskBindModal: false,
    pendingTodosForBind: [],
    pendingPlanTasks: [],
  },

  _tickHandle: null,
  _clockHandle: null,
  _holdTimer: null,
  _justLoaded: false,

  onLoad() {
    this._justLoaded = true;
    themeUtil.applyTheme(this);
    const savedTarget = readStorage(STORAGE_KEYS.FOCUS_TARGET);
    this.setData({
      authReady: auth.isLoggedIn(),
      pageReady: true,
      boundTask: savedTarget && savedTarget.id ? savedTarget : null,
    });
    this.syncTimerFromStorage();
    this.updateClock();
  },

  onShow() {
    const fromLoad = this._justLoaded;
    this._justLoaded = false;
    if (!fromLoad) {
      themeUtil.applyTheme(this);
    }
    const savedTarget = readStorage(STORAGE_KEYS.FOCUS_TARGET);
    this.setData({
      pageActive: true,
      pageReady: true,
      boundTask: savedTarget && savedTarget.id ? savedTarget : null,
    });
    if (!auth.ensureLoggedIn()) {
      if (this.data.authReady) this.setData({ authReady: false });
      return;
    }
    if (!this.data.authReady) {
      this.setData({ authReady: true });
    }
    if (!fromLoad) {
      this.syncTimerFromStorage();
      this.updateClock();
    }
    this.applyAgentFocusPresetIfNeeded();
    wx.setKeepScreenOn({ keepScreenOn: Boolean(this.data.timer.isRunning) });
    if (this.data.immersive) {
      this.setTabBarVisible(false);
    }
    this.startIntervals();
    this.loadDashboardData();
    this.retrySyncFocus(true);
  },

  onHide() {
    this.setData({ pageActive: false, holdExiting: false });
    this.clearHoldTimer();
    this.stopIntervals();
  },

  onUnload() {
    this.setData({ pageActive: false });
    this.clearHoldTimer();
    this.stopIntervals();
    if (this.data.immersive) {
      this.setTabBarVisible(true);
    }
  },

  onBgTap(e) {
    ambient.burstOnPage(this, e);
  },

  onBgTouchMove(e) {
    ambient.trailOnPage(this, e);
  },

  setTabBarVisible(visible) {
    const fn = visible ? wx.showTabBar : wx.hideTabBar;
    if (typeof fn === "function") {
      fn({ animation: false, fail() {} });
    }
  },

  onPullDownRefresh() {
    if (!auth.ensureLoggedIn()) {
      wx.stopPullDownRefresh();
      return;
    }
    this.loadDashboardData().finally(() => {
      wx.stopPullDownRefresh();
    });
  },

  startIntervals() {
    this.stopIntervals();
    this._tickHandle = setInterval(() => {
      if (this.data.timer.isRunning) {
        this.tickTimer();
      }
    }, 500);
    this._clockHandle = setInterval(() => {
      this.updateClock();
    }, 15000);
  },

  stopIntervals() {
    if (this._tickHandle) {
      clearInterval(this._tickHandle);
      this._tickHandle = null;
    }
    if (this._clockHandle) {
      clearInterval(this._clockHandle);
      this._clockHandle = null;
    }
  },

  updateClock() {
    const parts = campusDay.getBeijingParts(Date.now());
    this.setData({
      dateLabel: `${parts.monthDayText} ${parts.weekdayLabel}`,
      timeText: parts.timeText,
      greeting: campusDay.getDayGreeting(parts.totalMinutes),
      courseStatus: campusDay.getTodayCourseStatus(this.data.courses, Date.now()),
    });
  },

  applyTimerState(state, animateChange) {
    timerUtil.saveTimerState(state);
    const pending = readStorage(STORAGE_KEYS.PENDING_FOCUS);
    const pct = timerUtil.computeProgressPercent(state);
    const clampedPct = Math.max(0, Math.min(100, pct));
    const idx = timerUtil.FOCUS_PRESETS.indexOf(Number(state.focusMinutes));
    const isCustomPreset = idx < 0;
    const dotCount = Math.min(Math.max(0, Number(state.completed) || 0), 8);
    const completedDots = [];
    for (let i = 0; i < dotCount; i += 1) {
      completedDots.push(i);
    }
    const nextData = {
      timer: state,
      presetIndex: isCustomPreset ? 3 : idx,
      isCustomPreset,
      completedDots,
      countdownText: timerUtil.formatCountdown(state.remaining),
      progressPercent: pct,
      rightArcDeg: -135 + Math.min(clampedPct, 50) * 3.6,
      leftArcDeg: -135 + Math.max(0, clampedPct - 50) * 3.6,
      pendingSyncCount: Array.isArray(pending) ? pending.length : 0,
    };
    if (animateChange === true) {
      nextData.timeAnimPhase = this.data.timeAnimPhase === 1 ? 2 : 1;
    }
    this.setData(nextData);
  },

  syncTimerFromStorage() {
    const loaded = timerUtil.loadTimerState(Date.now());
    const result = timerUtil.reconcileState(loaded, Date.now());
    this.applyTimerState(result.state);
    if (result.completedSession) {
      this.handleCompletedFocus(result.completedSession);
    }
  },

  applyAgentFocusPresetIfNeeded() {
    const preset = readStorage(STORAGE_KEYS.AGENT_FOCUS_PRESET);
    if (!preset || typeof preset !== "object") return;
    removeStorage(STORAGE_KEYS.AGENT_FOCUS_PRESET);
    const minutes = Number(preset.minutes);
    if (!timerUtil.isValidFocusMinutes(minutes)) return;
    if (this.data.timer.isRunning) {
      wx.showToast({ title: "专注进行中，请暂停后再切换时长", icon: "none" });
      return;
    }
    this.applyTimerState(timerUtil.selectPreset(this.data.timer, minutes, Date.now()), true);
    this.setData({
      showCustomPanel: false,
      customMinutesInput: String(minutes),
    });
    wx.showToast({ title: `已设为 ${minutes} 分钟专注，点击开始即可进入沉浸模式`, icon: "none", duration: 2200 });
  },

  tickTimer() {
    const result = timerUtil.reconcileState(this.data.timer, Date.now());
    if (result.state.remaining !== this.data.timer.remaining || result.completedSession || result.finishedBreak) {
      this.applyTimerState(result.state);
    }
    if (result.completedSession) {
      wx.vibrateLong({});
      this.handleCompletedFocus(result.completedSession);
    } else if (result.finishedBreak) {
      wx.vibrateShort({ type: "medium" });
      wx.showToast({ title: "休息结束，准备下一轮专注", icon: "none" });
    }
  },

  handleCompletedFocus(session) {
    timerUtil.enqueuePendingFocus(session);
    if (this.data.immersive) {
      this.setData({ immersive: false });
      this.setTabBarVisible(true);
    }
    wx.setKeepScreenOn({ keepScreenOn: false });
    wx.showToast({
      title: `完成 ${session.durationMinutes} 分钟专注！`,
      icon: "success",
      duration: 2000,
    });
    this.retrySyncFocus(false);
    this.promptCompleteBoundTask(session);
  },

  promptCompleteBoundTask(session) {
    const target = this.data.boundTask;
    if (!target || !target.id) return;
    wx.showModal({
      title: "专注目标已完成？",
      content: `刚结束 ${session.durationMinutes} 分钟专注，是否将「${target.title}」标为已完成？`,
      confirmText: "标为完成",
      cancelText: "暂不",
      success: (res) => {
        if (!res.confirm) return;
        const req =
          target.kind === "plan_task" && target.planId
            ? api.patch(`/api/plans/${encodeURIComponent(target.planId)}/tasks`, {
                taskId: target.id,
                status: "done",
              })
            : api.patch(`/api/todos/${encodeURIComponent(target.id)}`, { completed: true });
        req
          .then(() => {
            removeStorage(STORAGE_KEYS.FOCUS_TARGET);
            this.setData({ boundTask: null });
            this.loadDashboardData();
            wx.showToast({ title: "已勾选完成目标任务", icon: "success" });
          })
          .catch((err) => {
            wx.showToast({ title: (err && err.message) || "同步任务状态失败", icon: "none" });
          });
      },
    });
  },

  retrySyncFocus(silent) {
    // WXML bindtap 会传入事件对象作为第一个参数，仅严格 === true 时视作静默同步
    const isSilent = silent === true;
    timerUtil.flushPendingFocus(api.post).then((res) => {
      const pending = readStorage(STORAGE_KEYS.PENDING_FOCUS);
      const pendingCount = Array.isArray(pending) ? pending.length : 0;
      this.setData({
        pendingSyncCount: pendingCount,
      });
      if (res.synced > 0) {
        this.loadDashboardData();
        if (!isSilent) {
          wx.showToast({ title: "专注记录已同步云端", icon: "success" });
        }
      } else if (!isSilent && pendingCount > 0) {
        wx.showToast({ title: "同步失败，请检查网络后重试", icon: "none" });
      }
    });
  },

  onSelectPreset(e) {
    const minutes = Number(e.currentTarget.dataset.minutes);
    if (this.data.timer.isRunning) {
      wx.showToast({ title: "请先暂停再切换时长", icon: "none" });
      return;
    }
    if (this.data.showCustomPanel) {
      this.setData({ showCustomPanel: false });
    }
    if (minutes === this.data.timer.focusMinutes) return;
    this.applyTimerState(timerUtil.selectPreset(this.data.timer, minutes, Date.now()), true);
  },

  onOpenCustomPreset() {
    if (this.data.timer.isRunning) {
      wx.showToast({ title: "请先暂停再切换时长", icon: "none" });
      return;
    }
    const nextOpen = !this.data.showCustomPanel;
    const prefill = String(this.data.isCustomPreset ? this.data.timer.focusMinutes : 120);
    this.setData({
      showCustomPanel: nextOpen,
      customMinutesInput: prefill,
    });
  },

  onCustomMinutesInput(e) {
    this.setData({ customMinutesInput: e.detail.value });
  },

  onPickCustomQuick(e) {
    const minutes = Number(e.currentTarget.dataset.minutes);
    this.applyCustomFocusMinutes(minutes);
  },

  onApplyCustomMinutes() {
    const raw = String(this.data.customMinutesInput || "").trim();
    const minutes = /^\d+$/.test(raw) ? Number(raw) : NaN;
    this.applyCustomFocusMinutes(minutes);
  },

  applyCustomFocusMinutes(minutes) {
    if (this.data.timer.isRunning) {
      wx.showToast({ title: "请先暂停再切换时长", icon: "none" });
      return;
    }
    if (!timerUtil.isValidFocusMinutes(minutes)) {
      wx.showToast({ title: "请输入 5–240 分钟的整数", icon: "none" });
      return;
    }
    this.applyTimerState(timerUtil.selectPreset(this.data.timer, minutes, Date.now()), true);
    this.setData({
      showCustomPanel: false,
      customMinutesInput: String(minutes),
    });
  },

  onToggleTimer() {
    const current = this.data.timer;
    if (current.isRunning) {
      this.applyTimerState(timerUtil.pauseTimer(current, Date.now()));
      wx.setKeepScreenOn({ keepScreenOn: false });
    } else if (!this.data.immersive && current.mode === "focus") {
      this.enterImmersive();
    } else {
      this.applyTimerState(timerUtil.startTimer(current, Date.now()));
      wx.setKeepScreenOn({ keepScreenOn: true });
    }
  },

  onResetTimer() {
    this.applyTimerState(timerUtil.resetTimer(this.data.timer, Date.now()), true);
    wx.setKeepScreenOn({ keepScreenOn: false });
  },

  onSkipPhase() {
    this.applyTimerState(timerUtil.skipPhase(this.data.timer, Date.now()), true);
    wx.setKeepScreenOn({ keepScreenOn: false });
  },

  enterImmersive() {
    if (!this.data.timer.isRunning) {
      this.applyTimerState(timerUtil.startTimer(this.data.timer, Date.now()));
    }
    wx.setKeepScreenOn({ keepScreenOn: true });
    this.setTabBarVisible(false);
    const nextIdx = (this.data.quoteIdx + 1) % FOCUS_QUOTES.length;
    this.setData({
      immersive: true,
      holdExiting: false,
      quoteIdx: nextIdx,
      currentQuote: FOCUS_QUOTES[nextIdx],
    });
  },

  exitImmersive() {
    this.clearHoldTimer();
    this.setTabBarVisible(true);
    this.setData({ immersive: false, holdExiting: false });
  },

  nextQuote() {
    const nextIdx = (this.data.quoteIdx + 1) % FOCUS_QUOTES.length;
    this.setData({
      quoteIdx: nextIdx,
      quoteAnimPhase: this.data.quoteAnimPhase === 1 ? 2 : 1,
      currentQuote: FOCUS_QUOTES[nextIdx],
    });
  },

  clearHoldTimer() {
    if (this._holdTimer) {
      clearTimeout(this._holdTimer);
      this._holdTimer = null;
    }
  },

  onHoldExitStart() {
    this.clearHoldTimer();
    this.setData({ holdExiting: true });
    this._holdTimer = setTimeout(() => {
      this._holdTimer = null;
      this.exitImmersive();
    }, 1200);
  },

  onHoldExitEnd() {
    if (this._holdTimer) {
      clearTimeout(this._holdTimer);
      this._holdTimer = null;
      this.setData({ holdExiting: false });
    }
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

  goSchedule() {
    wx.switchTab({ url: "/pages/schedule/schedule" });
  },

  onRemindNextCourse() {
    if (this._remindingNextLock) return;
    const course = this.data.courseStatus && this.data.courseStatus.nextCourse;
    if (!course) {
      wx.showToast({ title: "当前没有待提醒的下一节课", icon: "none" });
      return;
    }
    this._remindingNextLock = true;
    reminder
      .addCourseCalendarReminder(course)
      .then((res) => {
        this._remindingNextLock = false;
        if (res.ok) {
          wx.showToast({ title: `已设「${course.courseName}」每周日历提醒`, icon: "success" });
        } else if (res.reason !== "cancel") {
          wx.showToast({ title: res.message, icon: "none", duration: 2600 });
        }
      })
      .catch(() => {
        this._remindingNextLock = false;
        wx.showToast({ title: "写入日历失败，请在真机重试", icon: "none" });
      });
  },

  loadDashboardData() {
    this.setData({ loadingTodos: true, errorMsg: "" });
    return Promise.all([
      api.get("/api/todos"),
      api.get("/api/schedule").catch(() => ({ courses: [] })),
      api.get("/api/companion/context").catch(() => null),
    ])
      .then(([todoRes, scheduleRes, ctxRes]) => {
        const todos = (todoRes && todoRes.todos) || [];
        const courses = (scheduleRes && scheduleRes.courses) || [];
        const doneCount = todos.filter((t) => t.completed).length;
        const pendingPlanTasks = (ctxRes && ctxRes.today && ctxRes.today.pendingTasks) || [];
        this.setData({
          todos,
          pendingTodosForBind: todos.filter((t) => !t.completed),
          pendingPlanTasks,
          doneTodoCount: doneCount,
          pendingTodoCount: todos.length - doneCount,
          courses,
          courseStatus: campusDay.getTodayCourseStatus(courses, Date.now()),
          todayFocusMinutes: (ctxRes && ctxRes.today && ctxRes.today.focusMinutes) || 0,
          loadingTodos: false,
        });
      })
      .catch((err) => {
        this.setData({
          loadingTodos: false,
          errorMsg: (err && err.message) || "加载今日数据失败",
        });
      });
  },

  onTodoInput(e) {
    this.setData({ newTodoTitle: e.detail.value });
  },

  onAddTodo() {
    if (this._addingTodoLock || this.data.addingTodo) return;
    const validErr = validate.validateTodoTitle(this.data.newTodoTitle);
    if (validErr) {
      wx.showToast({ title: validErr, icon: "none" });
      return;
    }
    const title = String(this.data.newTodoTitle || "").trim();
    this._addingTodoLock = true;
    this.setData({ addingTodo: true, errorMsg: "" });
    api
      .post("/api/todos", { title, completed: false })
      .then((res) => {
        this._addingTodoLock = false;
        const created = res && res.todo;
        const nextTodos = created ? [created, ...this.data.todos] : this.data.todos;
        const doneCount = nextTodos.filter((t) => t.completed).length;
        this.setData({
          todos: nextTodos,
          pendingTodosForBind: nextTodos.filter((t) => !t.completed),
          doneTodoCount: doneCount,
          pendingTodoCount: nextTodos.length - doneCount,
          newTodoTitle: "",
          addingTodo: false,
        });
      })
      .catch((err) => {
        this._addingTodoLock = false;
        this.setData({
          addingTodo: false,
          errorMsg: (err && err.message) || "添加待办失败",
        });
      });
  },

  onToggleTodo(e) {
    const id = e.currentTarget.dataset.id;
    this._togglingTodoIds = this._togglingTodoIds || {};
    if (!id || this._togglingTodoIds[id]) return;
    const target = this.data.todos.find((t) => t.id === id);
    if (!target) return;
    this._togglingTodoIds[id] = true;
    const prevCompleted = Boolean(target.completed);
    const nextCompleted = !prevCompleted;
    const updated = this.data.todos
      .map((t) => (t.id === id ? Object.assign({}, t, { completed: nextCompleted }) : t))
      .sort((a, b) => Number(a.completed) - Number(b.completed));
    const doneCount = updated.filter((t) => t.completed).length;
    const patch = {
      todos: updated,
      pendingTodosForBind: updated.filter((t) => !t.completed),
      doneTodoCount: doneCount,
      pendingTodoCount: updated.length - doneCount,
    };
    if (nextCompleted && this.data.boundTask && this.data.boundTask.kind === "todo" && this.data.boundTask.id === id) {
      patch.boundTask = null;
      removeStorage(STORAGE_KEYS.FOCUS_TARGET);
    }
    this.setData(patch);
    api
      .patch(`/api/todos/${id}`, { completed: nextCompleted })
      .then(() => {
        delete this._togglingTodoIds[id];
      })
      .catch((err) => {
        delete this._togglingTodoIds[id];
        // 仅回滚失败的那一条，避免并发点击多条待办时互相覆盖
        const reverted = this.data.todos
          .map((t) => (t.id === id ? Object.assign({}, t, { completed: prevCompleted }) : t))
          .sort((a, b) => Number(a.completed) - Number(b.completed));
        const revDone = reverted.filter((t) => t.completed).length;
        this.setData({
          todos: reverted,
          doneTodoCount: revDone,
          pendingTodoCount: reverted.length - revDone,
        });
        wx.showToast({ title: (err && err.message) || "更新失败", icon: "none" });
      });
  },

  onDeleteTodo(e) {
    const id = e.currentTarget.dataset.id;
    this._deletingTodoIds = this._deletingTodoIds || {};
    if (!id || this._deletingTodoIds[id]) return;
    wx.showModal({
      title: "删除待办",
      content: "确定要删除这条待办事项吗？",
      confirmColor: "#cf3a47",
      success: (res) => {
        if (!res.confirm || this._deletingTodoIds[id]) return;
        this._deletingTodoIds[id] = true;
        api
          .del(`/api/todos/${id}`)
          .then(() => {
            delete this._deletingTodoIds[id];
            const nextTodos = this.data.todos.filter((t) => t.id !== id);
            const doneCount = nextTodos.filter((t) => t.completed).length;
            const patch = {
              todos: nextTodos,
              pendingTodosForBind: nextTodos.filter((t) => !t.completed),
              doneTodoCount: doneCount,
              pendingTodoCount: nextTodos.length - doneCount,
            };
            if (this.data.boundTask && this.data.boundTask.kind === "todo" && this.data.boundTask.id === id) {
              patch.boundTask = null;
              removeStorage(STORAGE_KEYS.FOCUS_TARGET);
            }
            this.setData(patch);
          })
          .catch((err) => {
            delete this._deletingTodoIds[id];
            wx.showToast({ title: (err && err.message) || "删除失败", icon: "none" });
          });
      },
    });
  },

  noop() {},

  openTaskBindModal() {
    this.setData({
      showTaskBindModal: true,
      pendingTodosForBind: (this.data.todos || []).filter((t) => !t.completed),
    });
  },

  closeTaskBindModal() {
    this.setData({ showTaskBindModal: false });
  },

  onBindTask(e) {
    const { kind, id, planId, title } = (e && e.currentTarget && e.currentTarget.dataset) || {};
    if (!id || !title) return;
    const boundTask = {
      kind: kind || "todo",
      id,
      planId: planId || "",
      title,
    };
    writeStorage(STORAGE_KEYS.FOCUS_TARGET, boundTask);
    this.setData({
      boundTask,
      showTaskBindModal: false,
    });
    wx.showToast({ title: "已绑定专注目标", icon: "success" });
  },

  onClearBoundTask() {
    removeStorage(STORAGE_KEYS.FOCUS_TARGET);
    this.setData({ boundTask: null });
  },

  onShareAppMessage() {
    const mins = this.data.todayFocusMinutes || 0;
    const target = this.data.boundTask;
    const title = target
      ? `正在专注「${target.title}」· 今日已专注 ${mins} 分钟`
      : `今日已专注 ${mins} 分钟，一起保持节奏｜个人学习空间`;
    return {
      title,
      path: "/pages/cover/cover",
    };
  },
});
