const auth = require("../../utils/auth");
const api = require("../../utils/api");
const campusDay = require("../../utils/campus-day");
const themeUtil = require("../../utils/theme");
const ambient = require("../../utils/ambient");
const reminder = require("../../utils/reminder");

const SUBJECT_COLORS = ["#e11d48", "#0284c7", "#059669", "#d97706", "#7c3aed", "#0891b2", "#ea580c"];

function getSubjectAccent(courseName) {
  const text = String(courseName || "");
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  }
  return SUBJECT_COLORS[hash % SUBJECT_COLORS.length];
}

function buildDefaultForm(day) {
  return {
    weekday: day || 1,
    courseName: "",
    period: "第1-2节",
    startTime: "08:05",
    endTime: "09:35",
    classroom: "",
    teacher: "",
  };
}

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

    weekdayLabels: campusDay.WEEKDAY_LABELS,
    periodPresets: campusDay.PERIOD_PRESETS,
    todayWeekday: 1,
    selectedDay: 1,
    viewMode: "day",
    courses: [],
    dayTabs: [],
    activeDayCourses: [],
    activeDayLabel: "周一",
    weekSections: [],
    todayStatus: { title: "正在加载…", detail: "" },
    loading: false,
    errorMsg: "",

    showAddModal: false,
    editingCourseId: "",
    submitting: false,
    formError: "",
    form: buildDefaultForm(1),

    showOcrModal: false,
    ocrBusy: false,
    ocrSaving: false,
    ocrStatus: "",
    ocrError: "",
    ocrCourses: [],
    validOcrCount: 0,
  },

  onLoad() {
    themeUtil.applyTheme(this);
    const today = campusDay.getBeijingParts(Date.now()).weekday;
    this.setData({
      todayWeekday: today,
      selectedDay: today,
      activeDayLabel: campusDay.WEEKDAY_LABELS[today - 1],
      form: buildDefaultForm(today),
    });
  },

  onShow() {
    themeUtil.applyTheme(this);
    this.setData({ pageActive: true, pageReady: true });
    if (!auth.ensureLoggedIn()) return;
    this.loadSchedule();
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
    this.loadSchedule().finally(() => wx.stopPullDownRefresh());
  },

  computeViews(courses, selectedDay) {
    const decorated = (courses || []).map((c) =>
      Object.assign({}, c, { accentColor: getSubjectAccent(c.courseName) }),
    );
    const grouped = campusDay.groupCoursesByWeekday(decorated);
    const today = campusDay.getBeijingParts(Date.now()).weekday;
    const dayTabs = campusDay.WEEKDAY_SHORT.map((shortLabel, idx) => {
      const day = idx + 1;
      return {
        day,
        shortLabel,
        isToday: day === today,
        count: (grouped[day] || []).length,
      };
    });
    const weekSections = campusDay.WEEKDAY_LABELS.map((label, idx) => ({
      day: idx + 1,
      label,
      courses: grouped[idx + 1] || [],
    }));
    this.setData({
      courses: decorated,
      todayWeekday: today,
      selectedDay,
      dayTabs,
      weekSections,
      activeDayCourses: grouped[selectedDay] || [],
      activeDayLabel: campusDay.WEEKDAY_LABELS[selectedDay - 1],
      todayStatus: campusDay.getTodayCourseStatus(decorated, Date.now()),
    });
  },

  loadSchedule() {
    this.setData({ loading: true, errorMsg: "" });
    return api
      .get("/api/schedule")
      .then((res) => {
        const list = (res && res.courses) || [];
        this.computeViews(list, this.data.selectedDay);
        this.setData({ loading: false });
      })
      .catch((err) => {
        this.setData({
          loading: false,
          errorMsg: (err && err.message) || "加载课表失败",
        });
      });
  },

  retryLoad() {
    this.loadSchedule();
  },

  onRemindCourse(e) {
    if (this._remindingLock) return;
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const course = (this.data.courses || []).find((c) => c.id === id);
    if (!course) return;
    this._remindingLock = true;
    reminder
      .addCourseCalendarReminder(course)
      .then((res) => {
        this._remindingLock = false;
        if (res.ok) {
          wx.showToast({ title: res.message, icon: "success" });
        } else if (res.reason !== "cancel") {
          wx.showToast({ title: res.message, icon: "none", duration: 2600 });
        }
      })
      .catch(() => {
        this._remindingLock = false;
        wx.showToast({ title: "写入日历失败，请在真机重试", icon: "none" });
      });
  },

  async onRemindNextOrDay() {
    if (this._remindingLock) return;
    const nextCourse = this.data.todayStatus && this.data.todayStatus.nextCourse;
    const list = nextCourse ? [nextCourse] : this.data.activeDayCourses || [];
    if (!list.length) {
      wx.showToast({ title: "当前暂无可设提醒的课程", icon: "none" });
      return;
    }
    this._remindingLock = true;
    let added = 0;
    let lastFail = null;
    try {
      for (let i = 0; i < list.length; i += 1) {
        const res = await reminder.addCourseCalendarReminder(list[i]);
        if (res.ok) {
          added += 1;
        } else {
          lastFail = res;
          if (res.reason === "unsupported" || res.reason === "denied" || res.reason === "cancel") {
            break;
          }
        }
      }
    } finally {
      this._remindingLock = false;
    }
    if (added > 0 && !lastFail) {
      wx.showToast({
        title: added === 1 ? `已为「${list[0].courseName}」设置每周提醒` : `已添加 ${added} 门课至手机日历`,
        icon: "success",
      });
    } else if (added > 0) {
      wx.showToast({ title: `已添加 ${added} 门课程日历提醒`, icon: "none" });
    } else if (lastFail && lastFail.reason !== "cancel") {
      wx.showToast({ title: lastFail.message, icon: "none", duration: 2600 });
    }
  },

  selectDay(e) {
    const day = Number(e.currentTarget.dataset.day);
    this.computeViews(this.data.courses, day);
  },

  switchViewMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode !== "day" && mode !== "week") return;
    if (mode === this.data.viewMode) return;
    this.setData({ viewMode: mode });
  },

  toggleViewMode() {
    this.setData({
      viewMode: this.data.viewMode === "day" ? "week" : "day",
    });
  },

  openAddModal() {
    this.setData({
      showAddModal: true,
      editingCourseId: "",
      formError: "",
      form: buildDefaultForm(this.data.selectedDay),
    });
  },

  openEditModal(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const course = (this.data.courses || []).find((c) => c.id === id);
    if (!course) return;
    this.setData({
      showAddModal: true,
      editingCourseId: course.id,
      formError: "",
      form: {
        weekday: Number(course.weekday) || 1,
        courseName: course.courseName || "",
        period: course.period || "第1-2节",
        startTime: course.startTime || "08:05",
        endTime: course.endTime || "09:35",
        classroom: course.classroom || "",
        teacher: course.teacher || "",
      },
    });
  },

  closeAddModal() {
    this.setData({ showAddModal: false, editingCourseId: "", formError: "" });
  },

  openOcrModal() {
    this.setData({
      showOcrModal: true,
      ocrError: "",
      ocrStatus: "",
    });
  },

  closeOcrModal() {
    if (this.data.ocrBusy || this.data.ocrSaving) return;
    this.setData({ showOcrModal: false, ocrError: "" });
  },

  onChooseMediaOcr() {
    if (this.data.ocrBusy || this.data.ocrSaving) return;
    if (typeof wx.chooseMedia === "function") {
      wx.chooseMedia({
        count: 3,
        mediaType: ["image"],
        sourceType: ["album", "camera"],
        sizeType: ["original", "compressed"],
        success: (res) => {
          const files = (res && res.tempFiles) || [];
          const paths = files.map((f) => f.tempFilePath).filter(Boolean);
          if (paths.length) this.processOcrFiles(paths);
        },
        fail: (err) => {
          if (err && err.errMsg && !err.errMsg.includes("cancel")) {
            this.setData({ ocrError: "无法打开相册或相机，请检查微信权限设置" });
          }
        },
      });
      return;
    }

    if (typeof wx.chooseImage === "function") {
      wx.chooseImage({
        count: 3,
        sizeType: ["original", "compressed"],
        sourceType: ["album", "camera"],
        success: (res) => {
          const paths = (res && res.tempFilePaths) || [];
          if (paths.length) this.processOcrFiles(paths);
        },
        fail: (err) => {
          if (err && err.errMsg && !err.errMsg.includes("cancel")) {
            this.setData({ ocrError: "选择图片失败，请重试" });
          }
        },
      });
      return;
    }

    this.setData({ ocrError: "当前微信版本不支持选图，请升级微信客户端" });
  },

  onChooseMessageFileOcr() {
    if (this.data.ocrBusy || this.data.ocrSaving) return;
    if (typeof wx.chooseMessageFile !== "function") {
      this.setData({ ocrError: "当前环境不支持从微信聊天选文件，请使用上方「拍照/相册选图」" });
      return;
    }
    wx.chooseMessageFile({
      count: 3,
      type: "file",
      extension: ["pdf", "jpg", "jpeg", "png"],
      success: (res) => {
        const files = (res && res.tempFiles) || [];
        const paths = files.map((f) => f.path).filter(Boolean);
        if (paths.length) this.processOcrFiles(paths);
      },
      fail: (err) => {
        if (err && err.errMsg && !err.errMsg.includes("cancel")) {
          this.setData({ ocrError: "读取微信文件失败，可先将图片保存到手机相册再选取" });
        }
      },
    });
  },

  async processOcrFiles(filePaths) {
    const list = (filePaths || []).slice(0, 3);
    if (!list.length) return;

    this.setData({
      ocrBusy: true,
      ocrError: "",
      ocrCourses: [],
      ocrStatus: `正在上传并识图第 1 / ${list.length} 个文件（通常需 5–15 秒）…`,
    });

    const merged = [];
    const seenKeys = new Set();
    const warnings = [];
    let rateLimited = false;

    for (let i = 0; i < list.length; i += 1) {
      this.setData({
        ocrStatus: `正在云端 OCR 识别第 ${i + 1} / ${list.length} 个文件…`,
      });
      try {
        const res = await api.uploadFile({
          path: "/api/schedule/import",
          filePath: list[i],
          name: "file",
          timeout: 90000,
        });
        const data = (res && res.data) || {};
        if (Array.isArray(data.warnings)) {
          data.warnings.forEach((w) => {
            if (w) warnings.push(w);
          });
        }
        const rawCourses = Array.isArray(data.courses) ? data.courses : [];
        for (let j = 0; j < rawCourses.length; j += 1) {
          const item = rawCourses[j] || {};
          const weekday = Number(item.weekday) || 1;
          const period = String(item.period || "").trim() || "第1-2节";
          const startTime = String(item.startTime || "08:05").trim();
          const endTime = String(item.endTime || "09:35").trim();
          const courseName = String(item.courseName || "").trim();
          const classroom = item.classroom ? String(item.classroom).trim() : "";
          const teacher = item.teacher ? String(item.teacher).trim() : "";
          const dedupeKey = `${weekday}|${period}|${startTime}|${endTime}|${courseName}|${classroom}|${teacher}`;
          if (!courseName || seenKeys.has(dedupeKey)) continue;
          seenKeys.add(dedupeKey);

          merged.push({
            weekday,
            courseName,
            period,
            startTime,
            endTime,
            classroom,
            teacher,
          });
        }
      } catch (err) {
        if (err && err.statusCode === 429) {
          rateLimited = true;
          warnings.push("识别请求太频繁，请 1 分钟后再试");
          break;
        }
        warnings.push((err && err.message) || `第 ${i + 1} 个文件识别失败`);
      }
    }

    if (!merged.length) {
      this.setData({
        ocrBusy: false,
        ocrCourses: [],
        validOcrCount: 0,
        ocrStatus: "",
        ocrError:
          warnings.join("；") ||
          (rateLimited ? "识别请求太频繁，请 1 分钟后再试" : "未能从图片识别出有效课程，请尝试裁剪清晰的教务课表截图后重试"),
      });
      return;
    }

    const warnSuffix = warnings.length ? `（部分提示：${warnings.join("；")}）` : "";
    this.updateOcrCourses(merged, {
      ocrBusy: false,
      ocrError: "",
      ocrStatus: `已识别出 ${merged.length} 门课程，可直接修改名称、教室或教师后保存${warnSuffix}`,
    });
  },

  updateOcrCourses(list, extraData) {
    let validOcrCount = 0;
    const decorated = (list || []).map((item) => {
      const candidate = {
        weekday: Number(item.weekday) || 1,
        courseName: String(item.courseName || "").trim(),
        period: String(item.period || "").trim() || "第1-2节",
        startTime: String(item.startTime || "08:05").trim(),
        endTime: String(item.endTime || "09:35").trim(),
        classroom: item.classroom ? String(item.classroom).trim() : "",
        teacher: item.teacher ? String(item.teacher).trim() : "",
      };
      const invalidReason = campusDay.validateCourseInput(candidate) || "";
      if (!invalidReason) validOcrCount += 1;
      return Object.assign({}, item, {
        weekdayText: campusDay.WEEKDAY_SHORT[Math.max(0, Math.min(6, candidate.weekday - 1))],
        accentColor: getSubjectAccent(candidate.courseName || item.courseName),
        invalidReason,
      });
    });
    this.setData(Object.assign({ ocrCourses: decorated, validOcrCount }, extraData || {}));
  },

  onEditOcrCourse(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const field = e.currentTarget.dataset.field;
    if (Number.isNaN(idx) || !["courseName", "classroom", "teacher"].includes(field)) return;
    const list = (this.data.ocrCourses || []).slice();
    if (!list[idx]) return;
    list[idx] = Object.assign({}, list[idx], { [field]: e.detail.value });
    this.updateOcrCourses(list, { ocrError: "" });
  },

  onRemoveOcrCourse(e) {
    const idx = Number(e.currentTarget.dataset.index);
    if (Number.isNaN(idx)) return;
    const next = this.data.ocrCourses.filter((_, i) => i !== idx);
    this.updateOcrCourses(next, { ocrError: "" });
  },

  async onSaveOcrCourses() {
    if (this._ocrSavingLock || this.data.ocrBusy || this.data.ocrSaving) return;
    const allList = this.data.ocrCourses || [];
    const validList = [];
    const invalidRemaining = [];
    for (let i = 0; i < allList.length; i += 1) {
      if (!campusDay.validateCourseInput(allList[i])) {
        validList.push(allList[i]);
      } else {
        invalidRemaining.push(allList[i]);
      }
    }
    if (!validList.length) {
      this.setData({ ocrError: "没有可保存的有效课程，请修正异常项或移除后再保存" });
      return;
    }

    this._ocrSavingLock = true;
    this.setData({ ocrSaving: true, ocrError: "" });
    let savedCount = 0;
    const failedRemaining = [];
    const failNames = [];

    try {
      for (let i = 0; i < validList.length; i += 1) {
        const c = validList[i];
        this.setData({
          ocrStatus: `正在保存第 ${i + 1} / ${validList.length} 门课程…`,
        });
        try {
          await api.post("/api/schedule", {
            weekday: Number(c.weekday),
            courseName: c.courseName.trim(),
            period: c.period.trim(),
            startTime: c.startTime.trim(),
            endTime: c.endTime.trim(),
            classroom: c.classroom ? c.classroom.trim() : null,
            teacher: c.teacher ? c.teacher.trim() : null,
          });
          savedCount += 1;
        } catch (err) {
          failedRemaining.push(c);
          failNames.push(c.courseName);
        }
      }

      await this.loadSchedule();
      const leftover = failedRemaining.concat(invalidRemaining);
      if (!leftover.length) {
        this.setData({
          ocrSaving: false,
          showOcrModal: false,
          ocrCourses: [],
          validOcrCount: 0,
          ocrStatus: "",
        });
        wx.showToast({ title: `已导入 ${savedCount} 门课程`, icon: "success" });
      } else {
        const errorParts = [];
        if (failedRemaining.length) {
          errorParts.push(`已保存 ${savedCount} 门，另有 ${failNames.join("、")} 保存失败`);
        } else {
          errorParts.push(`已保存 ${savedCount} 门有效课程，另有 ${invalidRemaining.length} 门待修正或移除`);
        }
        this.updateOcrCourses(leftover, {
          ocrSaving: false,
          ocrError: errorParts.join("；"),
        });
      }
    } finally {
      this._ocrSavingLock = false;
    }
  },

  noop() {},

  onFormInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({
      [`form.${field}`]: e.detail.value,
      formError: "",
    });
  },

  onWeekdayChange(e) {
    this.setData({ "form.weekday": Number(e.detail.value) + 1, formError: "" });
  },

  onSelectPeriodPreset(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const preset = this.data.periodPresets[idx];
    if (!preset) return;
    this.setData({
      "form.period": preset.label,
      "form.startTime": preset.startTime,
      "form.endTime": preset.endTime,
      formError: "",
    });
  },

  onStartTimeChange(e) {
    this.setData({ "form.startTime": e.detail.value, formError: "" });
  },

  onEndTimeChange(e) {
    this.setData({ "form.endTime": e.detail.value, formError: "" });
  },

  onSubmitCourse() {
    if (this._submittingCourseLock || this.data.submitting) return;
    const form = this.data.form;
    const err = campusDay.validateCourseInput(form);
    if (err) {
      this.setData({ formError: err });
      return;
    }

    this._submittingCourseLock = true;
    this.setData({ submitting: true, formError: "" });
    const payload = {
      weekday: Number(form.weekday),
      courseName: form.courseName.trim(),
      period: form.period.trim(),
      startTime: form.startTime.trim(),
      endTime: form.endTime.trim(),
      classroom: form.classroom.trim() || null,
      teacher: form.teacher.trim() || null,
    };

    const editingId = this.data.editingCourseId || "";
    const reqPromise = editingId
      ? api.patch(`/api/schedule/${encodeURIComponent(editingId)}`, payload)
      : api.post("/api/schedule", payload);

    reqPromise
      .then((res) => {
        this._submittingCourseLock = false;
        const saved = res && res.course;
        let nextList = this.data.courses;
        if (saved) {
          nextList = editingId
            ? this.data.courses.map((c) => (c.id === editingId ? saved : c))
            : this.data.courses.concat([saved]);
        }
        this.computeViews(nextList, payload.weekday);
        this.setData({ submitting: false, showAddModal: false, editingCourseId: "" });
        wx.showToast({ title: editingId ? "课程修改已保存" : "课程已保存", icon: "success" });
      })
      .catch((apiErr) => {
        this._submittingCourseLock = false;
        this.setData({
          submitting: false,
          formError: (apiErr && apiErr.message) || "保存课程失败",
        });
      });
  },

  onDeleteCourse(e) {
    const { id, name } = e.currentTarget.dataset;
    this._deletingCourseIds = this._deletingCourseIds || {};
    if (!id || this._deletingCourseIds[id]) return;
    wx.showModal({
      title: "删除课程",
      content: `确定要删除「${name}」吗？`,
      confirmColor: "#cf3a47",
      success: (res) => {
        if (!res.confirm || this._deletingCourseIds[id]) return;
        this._deletingCourseIds[id] = true;
        api
          .del(`/api/schedule/${id}`)
          .then(() => {
            delete this._deletingCourseIds[id];
            const nextList = this.data.courses.filter((c) => c.id !== id);
            this.computeViews(nextList, this.data.selectedDay);
            wx.showToast({ title: "已删除", icon: "success" });
          })
          .catch((err) => {
            delete this._deletingCourseIds[id];
            wx.showToast({ title: (err && err.message) || "删除失败", icon: "none" });
          });
      },
    });
  },
});
