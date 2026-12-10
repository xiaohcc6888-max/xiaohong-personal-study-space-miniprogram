const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Lightweight in-memory wx mock for unit tests
const memStore = new Map();
global.wx = {
  getStorageSync(key) {
    return memStore.has(key) ? memStore.get(key) : "";
  },
  setStorageSync(key, val) {
    memStore.set(key, val);
  },
  removeStorageSync(key) {
    memStore.delete(key);
  },
  reLaunch() {},
};

const MP_ROOT = path.resolve(__dirname, "../miniprogram");
const config = require(path.join(MP_ROOT, "utils/config.js"));
const api = require(path.join(MP_ROOT, "utils/api.js"));
const auth = require(path.join(MP_ROOT, "utils/auth.js"));
const timer = require(path.join(MP_ROOT, "utils/timer.js"));
const campusDay = require(path.join(MP_ROOT, "utils/campus-day.js"));
const stats = require(path.join(MP_ROOT, "utils/stats.js"));
const markdown = require(path.join(MP_ROOT, "utils/markdown.js"));

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

test("miniprogram structure: zero web-view, valid JSON/JS, all pages and tab icons exist", () => {
  const allFiles = walkFiles(MP_ROOT);
  assert.ok(allFiles.length >= 30, `Expected native miniprogram files, found ${allFiles.length}`);

  for (const file of allFiles) {
    if (/\.(wxml|js|json|wxss)$/i.test(file)) {
      const content = fs.readFileSync(file, "utf8");
      assert.doesNotMatch(content, /<\s*web-view\b/i, `Found forbidden <web-view> in ${file}`);
    }
    if (file.endsWith(".json")) {
      assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, "utf8")), `Invalid JSON in ${file}`);
    }
    if (file.endsWith(".js")) {
      const code = fs.readFileSync(file, "utf8");
      assert.doesNotThrow(() => new vm.Script(code, { filename: file }), `JS syntax error in ${file}`);
    }
  }

  const appJson = JSON.parse(fs.readFileSync(path.join(MP_ROOT, "app.json"), "utf8"));
  assert.ok(Array.isArray(appJson.pages) && appJson.pages.length >= 7);
  for (const page of appJson.pages) {
    for (const ext of [".js", ".json", ".wxml", ".wxss"]) {
      const p = path.join(MP_ROOT, `${page}${ext}`);
      assert.ok(fs.existsSync(p), `Missing page asset: ${p}`);
    }
  }

  assert.equal(appJson.tabBar.list.length, 5);
  for (const tab of appJson.tabBar.list) {
    for (const key of ["iconPath", "selectedIconPath"]) {
      const iconFile = path.join(MP_ROOT, tab[key]);
      assert.ok(fs.existsSync(iconFile), `Missing tab icon: ${iconFile}`);
      const buf = fs.readFileSync(iconFile);
      assert.equal(buf[0], 0x89, `Not a PNG file: ${iconFile}`);
      assert.equal(buf[1], 0x50, `Not a PNG file: ${iconFile}`);
    }
  }

  // Ensure style:v2 button:not([size='mini']) override exists and no WXML mixes wx:for & wx:if on same tag
  const appWxss = fs.readFileSync(path.join(MP_ROOT, "app.wxss"), "utf8");
  assert.match(appWxss, /button:not\(\[size=['"]mini['"]\]\)/, "app.wxss must override style:v2 button default width/margin");
  for (const file of allFiles) {
    if (file.endsWith(".wxml")) {
      const wxml = fs.readFileSync(file, "utf8");
      const tags = wxml.match(/<[^>]+>/g) || [];
      for (const tag of tags) {
        assert.ok(
          !(tag.includes("wx:for=") && tag.includes("wx:if=")),
          `Avoid combining wx:for and wx:if on the same tag in ${file}: ${tag}`,
        );
      }
    }
  }
});

test("config and auth utilities match web frontend contract", () => {
  assert.equal(config.normalizeBaseUrl(" 13.78.42.103/// "), "http://13.78.42.103");
  assert.equal(config.normalizeBaseUrl("https://study.example.com/"), "https://study.example.com");
  assert.equal(config.normalizeBaseUrl(""), config.DEFAULT_API_BASE);
  assert.equal(config.isHttpUrl("http://13.78.42.103"), true);
  assert.equal(config.isHttpUrl("https://study.example.com"), false);

  // Must match web/src/lib/auth-client.ts usernameToEmail byte-for-byte!
  assert.equal(auth.usernameToEmail("晓红"), "user-6653-7ea2@local.study");
  assert.equal(auth.usernameToEmail("ab"), "user-61-62@local.study");

  assert.equal(auth.validateCredentials("晓红", "12345678"), "");
  assert.equal(auth.validateCredentials("user_01.a-b", "password123"), "");
  assert.notEqual(auth.validateCredentials("a", "12345678"), "");
  assert.notEqual(auth.validateCredentials("晓红", "1234567"), "");
  assert.notEqual(auth.validateCredentials("bad name", "12345678"), "");
});

test("api error formatting, case-insensitive headers, and 401 session clear", async () => {
  assert.equal(
    api.getHeaderCaseInsensitive({ "x-conversation-id": "conv-123" }, "X-Conversation-Id"),
    "conv-123",
  );
  assert.match(
    api.formatNetworkError({ errMsg: "request:fail url not in domain list" }, "http://13.78.42.103"),
    /不校验合法域名/,
  );
  assert.equal(
    api.extractErrorMessage(503, '{"error":"AI 服务尚未配置"}'),
    "AI 服务尚未配置",
  );

  auth.saveSession("tok-secret", { id: "u1", name: "测试" });
  assert.equal(auth.getToken(), "tok-secret");
  let seenAuthHeader = "";
  await assert.rejects(
    () =>
      api.request({
        path: "/api/todos",
        transport: async (opts) => {
          seenAuthHeader = opts.header.Authorization;
          return { statusCode: 401, data: { error: "请先登录" }, header: {} };
        },
      }),
    /请先登录/,
  );
  assert.equal(seenAuthHeader, "Bearer tok-secret");
  assert.equal(auth.getToken(), "");
});

test("wx.request method compatibility: PATCH translates to POST + X-HTTP-Method-Override", async () => {
  const WECHAT_LEGAL_METHODS = new Set(["OPTIONS", "GET", "HEAD", "POST", "PUT", "DELETE", "TRACE", "CONNECT"]);
  auth.saveSession("tok-patch", { id: "u1", name: "测试" });
  const observed = [];
  await api.patch(
    "/api/todos/t1",
    { completed: true },
    {
      transport: async (opts) => {
        observed.push(opts);
        return { statusCode: 200, data: { todo: { id: "t1", completed: true } }, header: {} };
      },
    },
  );
  assert.equal(observed.length, 1);
  assert.equal(observed[0].method, "POST");
  assert.ok(WECHAT_LEGAL_METHODS.has(observed[0].method));
  assert.equal(observed[0].header["X-HTTP-Method-Override"], "PATCH");
  assert.equal(observed[0].header["Content-Type"], "application/json");
});

test("account switch and signOut clear account-scoped storage (no cross-account leak)", async () => {
  auth.saveSession("tok-a", { id: "user-a", name: "甲" });
  config.writeStorage(config.STORAGE_KEYS.CONVERSATION_ID, "conv-a");
  timer.enqueuePendingFocus({ durationMinutes: 25, sessionId: "focus-mp-user-a" });
  assert.equal(config.readStorage(config.STORAGE_KEYS.CONVERSATION_ID), "conv-a");

  // Switching to a different user must wipe previous user's conversation, timer, and pending focus queue
  auth.saveSession("tok-b", { id: "user-b", name: "乙" });
  assert.equal(config.readStorage(config.STORAGE_KEYS.CONVERSATION_ID), "");
  assert.equal(config.readStorage(config.STORAGE_KEYS.PENDING_FOCUS), "");

  // signOut must also wipe account-scoped state
  config.writeStorage(config.STORAGE_KEYS.CONVERSATION_ID, "conv-b");
  timer.enqueuePendingFocus({ durationMinutes: 45, sessionId: "focus-mp-user-b" });
  await auth.signOut({
    transport: async () => ({ statusCode: 200, data: { success: true }, header: {} }),
  });
  assert.equal(auth.getToken(), "");
  assert.equal(config.readStorage(config.STORAGE_KEYS.CONVERSATION_ID), "");
  assert.equal(config.readStorage(config.STORAGE_KEYS.PENDING_FOCUS), "");
});

test("pomodoro timer state machine, deadline recovery, and pending sync queue", async () => {
  const t0 = 1700000000000;
  let st = timer.createInitialState(25, t0);
  assert.equal(timer.formatCountdown(st.remaining), "25:00");
  assert.equal(timer.computeProgressPercent(st), 0);

  // Invalid preset is ignored, while custom 5-240 minute durations (e.g. 120-min exam) work
  assert.equal(timer.isValidFocusMinutes(5), true);
  assert.equal(timer.isValidFocusMinutes(120), true);
  assert.equal(timer.isValidFocusMinutes(240), true);
  assert.equal(timer.isValidFocusMinutes(4), false);
  assert.equal(timer.isValidFocusMinutes(241), false);
  assert.equal(timer.isValidFocusMinutes(12.5), false);

  st = timer.selectPreset(st, 3, t0);
  assert.equal(st.focusMinutes, 25);
  st = timer.selectPreset(st, 120, t0);
  assert.equal(st.focusMinutes, 120);
  assert.equal(st.remaining, 7200);
  assert.equal(timer.formatCountdown(st.remaining), "120:00");
  timer.enqueuePendingFocus({ durationMinutes: 120, sessionId: "focus-exam-120" });
  assert.equal(memStore.get(config.STORAGE_KEYS.PENDING_FOCUS).length, 1);
  memStore.delete(config.STORAGE_KEYS.PENDING_FOCUS);

  const focusWxmlSrc = fs.readFileSync(path.join(MP_ROOT, "pages/focus/focus.wxml"), "utf8");
  const focusJsSrc = fs.readFileSync(path.join(MP_ROOT, "pages/focus/focus.js"), "utf8");
  assert.ok(focusWxmlSrc.includes("custom-focus-panel") && focusWxmlSrc.includes("onApplyCustomMinutes"), "focus.wxml must include custom duration UI");
  assert.ok(focusJsSrc.includes("applyCustomFocusMinutes"), "focus.js must handle custom duration validation and selection");

  st = timer.selectPreset(st, 45, t0);
  assert.equal(st.focusMinutes, 45);
  assert.equal(st.remaining, 2700);

  st = timer.startTimer(st, t0);
  assert.equal(st.isRunning, true);
  // Halfway tick
  let rec = timer.reconcileState(st, t0 + 600 * 1000);
  assert.equal(rec.completedSession, null);
  assert.equal(rec.state.remaining, 2100);
  assert.equal(timer.computeProgressPercent(rec.state), 22);

  // Expire focus while backgrounded -> emits completedSession & switches to break
  rec = timer.reconcileState(rec.state, t0 + 2705 * 1000);
  assert.ok(rec.completedSession);
  assert.equal(rec.completedSession.durationMinutes, 45);
  assert.match(rec.completedSession.sessionId, /^focus-/);
  assert.equal(rec.state.mode, "break");
  assert.equal(rec.state.completed, 1);
  assert.equal(rec.state.isRunning, false);

  // Pending focus queue retry semantics
  memStore.delete(config.STORAGE_KEYS.PENDING_FOCUS);
  timer.enqueuePendingFocus(rec.completedSession);
  timer.enqueuePendingFocus(rec.completedSession); // deduplicated
  let attempts = 0;
  const failRes = await timer.flushPendingFocus(async () => {
    attempts += 1;
    throw new Error("network down");
  });
  assert.equal(attempts, 1);
  assert.equal(failRes.synced, 0);
  assert.equal(failRes.remaining, 1);

  const okRes = await timer.flushPendingFocus(async () => ({ ok: true }));
  assert.equal(okRes.synced, 1);
  assert.equal(okRes.remaining, 0);
});

test("campus-day schedule grouping, status, and FastAPI-aligned validation", () => {
  const courses = [
    { id: "1", weekday: 5, courseName: "数据结构", period: "第1-2节", startTime: "08:05", endTime: "09:35", classroom: "恕园21-103" },
    { id: "2", weekday: 5, courseName: "计算机网络", period: "第3-4节", startTime: "09:45", endTime: "11:15", classroom: "勤园12-201" },
  ];
  // 2026-11-13 is Friday (weekday=5)
  const ongoing = campusDay.getTodayCourseStatus(courses, Date.parse("2026-11-13T08:30:00+08:00"));
  assert.equal(ongoing.status, "ongoing");
  assert.match(ongoing.title, /数据结构/);

  const upcoming = campusDay.getTodayCourseStatus(courses, Date.parse("2026-11-13T09:40:00+08:00"));
  assert.equal(upcoming.status, "upcoming");
  assert.match(upcoming.title, /计算机网络/);
  assert.match(upcoming.detail, /5分钟后/);

  const finished = campusDay.getTodayCourseStatus(courses, Date.parse("2026-11-13T21:00:00+08:00"));
  assert.equal(finished.status, "finished");

  assert.equal(
    campusDay.validateCourseInput({ weekday: 1, courseName: "高等数学", period: "第1-2节", startTime: "08:05", endTime: "09:35" }),
    "",
  );
  assert.notEqual(
    campusDay.validateCourseInput({ weekday: 1, courseName: "第1-2节", period: "第1-2节", startTime: "08:05", endTime: "09:35" }),
    "",
  );
  assert.notEqual(
    campusDay.validateCourseInput({ weekday: 1, courseName: "高等数学", period: "第1-2节", startTime: "10:00", endTime: "09:35" }),
    "",
  );
});

test("statistics aggregation, plan task markdown append, and markdown parser", () => {
  const nowMs = Date.parse("2026-11-22T15:00:00+08:00");
  const viewData = {
    plans: [
      { id: "p1", name: "高数复习", totalTasks: 4, completedTasks: 3, progress: 75 },
    ],
    focusRecords: [
      { id: "r1", date: "2026-11-22T02:00:00Z", totalMinutes: 25, checkinId: "focus-a" },
      { id: "r2", date: "2026-11-21T02:00:00Z", totalMinutes: 45, checkinId: "focus-b" },
      { id: "r3", date: "2026-11-22T03:00:00Z", totalMinutes: 99, checkinId: "not-focus" },
    ],
  };
  const summary = stats.summarizeStatistics(viewData, { stats: { courses: 3, documents: 2 } }, nowMs);
  assert.equal(summary.totalMinutes, 70);
  assert.equal(summary.todayMinutes, 25);
  assert.equal(summary.weekMinutes, 70);
  assert.equal(summary.activeDays7, 2);
  assert.equal(summary.streakDays, 2);
  assert.equal(summary.overallProgress, 75);
  assert.equal(summary.recent7Days.length, 7);
  assert.equal(summary.recent7Days[6].isToday, true);
  assert.equal(summary.recent7Days[6].minutes, 25);

  // Streak calculation edge cases
  assert.equal(stats.computeFocusStreak([], nowMs), 0);
  assert.equal(
    stats.computeFocusStreak(
      [
        { id: "y1", date: "2026-11-21T02:00:00Z", totalMinutes: 25, checkinId: "focus-y1" },
        { id: "y2", date: "2026-11-20T02:00:00Z", totalMinutes: 25, checkinId: "focus-y2" },
        { id: "gap", date: "2026-11-18T02:00:00Z", totalMinutes: 25, checkinId: "focus-gap" },
      ],
      nowMs,
    ),
    2,
  );
  assert.equal(
    stats.computeFocusStreak(
      [{ id: "old", date: "2026-11-19T02:00:00Z", totalMinutes: 25, checkinId: "focus-old" }],
      nowMs,
    ),
    0,
  );

  const doc = "# 计划\n\n## 目标\n通过考试\n\n## 任务安排\n- [x] 第一章\n\n## 复盘\n每周总结\n";
  const updated = stats.appendTaskToPlanDocument(doc, "- [ ] 第二章刷题", "计划");
  assert.ok(updated.includes("- [x] 第一章\n- [ ] 第二章刷题\n\n## 复盘"));

  const blocks = markdown.parseMarkdownBlocks("# 标题\n## 小节\n- [x] 已做\n- 普通项\n1. 第一条\n```js\nconst a = 1;\n```\n**加粗**文本");
  assert.equal(blocks[0].type, "h1");
  assert.equal(blocks[2].type, "task");
  assert.equal(blocks[2].done, true);
  assert.equal(blocks[5].type, "code");
  assert.equal(blocks[6].text, "加粗文本");

  // iOS-safe date parsing for space-separated and microsecond ISO timestamps
  assert.equal(stats.toBeijingDateKey("2026-11-22T02:00:00.123456Z"), "2026-11-22");
  assert.equal(stats.toBeijingDateKey("2026-11-22 02:00:00"), "2026-11-22");

  // Chronological plan task sorting by week & weekday
  const sortedTasks = stats.sortPlanTasks([
    { id: "t1", title: "第5周 周四（晚上）：写作套句最后默写检查", weekNumber: 1, dayNumber: 1 },
    { id: "t2", title: "第3周 周三（晚上）：听力突破", weekNumber: 1, dayNumber: 1 },
    { id: "t3", title: "第1周 周三（晚上）：复盘阅读错题", weekNumber: 1, dayNumber: 1 },
    { id: "t4", title: "第1周 周二（晚上）：完成阅读真题", weekNumber: 1, dayNumber: 1 },
  ]);
  assert.deepEqual(
    sortedTasks.map((t) => t.id),
    ["t4", "t3", "t2", "t1"],
  );
});

test("6-theme engine, HZNU campus cover registration, bundled JPG assets, and <1.8MB cap", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const mpRoot = path.resolve(__dirname, "..", "miniprogram");
  const themeUtil = require("../miniprogram/utils/theme");

  assert.equal(themeUtil.THEMES.length, 6);
  assert.deepEqual(
    themeUtil.THEMES.map((t) => t.key),
    ["ocean", "books", "stars", "aurora", "mist", "khaki"],
  );

  // Unknown theme key falls back cleanly to ocean
  assert.equal(themeUtil.getTheme("unknown-palette").key, "ocean");
  config.writeStorage(themeUtil.THEME_STORAGE_KEY, "does-not-exist");
  assert.equal(themeUtil.getThemeKey(), "ocean");

  // Theme selection persists
  assert.equal(themeUtil.setThemeKey("aurora"), "aurora");
  assert.equal(themeUtil.getThemeKey(), "aurora");

  // applyTheme updates page state and invokes WeChat navigation/tabBar styling APIs
  const prevNav = global.wx.setNavigationBarColor;
  const prevTab = global.wx.setTabBarStyle;
  const navCalls = [];
  const tabCalls = [];
  global.wx.setNavigationBarColor = (opts) => navCalls.push(opts);
  global.wx.setTabBarStyle = (opts) => tabCalls.push(opts);
  try {
    let pageState = null;
    const mockPage = { setData: (d) => { pageState = d; } };
    const applied = themeUtil.applyTheme(mockPage, "stars");
    assert.equal(applied.key, "stars");
    assert.equal(pageState.themeKey, "stars");
    assert.equal(pageState.themeClass, "theme-stars theme-dark");
    assert.equal(pageState.themeImage, "/assets/themes/stars.jpg");
    assert.equal(pageState.themes.length, 6);
    assert.equal(navCalls.length, 1);
    assert.equal(navCalls[0].frontColor, "#ffffff");
    assert.equal(tabCalls.length, 1);
    assert.equal(tabCalls[0].selectedColor, "#dce997");
  } finally {
    global.wx.setNavigationBarColor = prevNav;
    global.wx.setTabBarStyle = prevTab;
    config.removeStorage(themeUtil.THEME_STORAGE_KEY);
  }

  // Beijing time-of-day lighting calculation
  assert.equal(themeUtil.getPeriodInfo(Date.parse("2026-11-22T06:30:00+08:00")).key, "dawn");
  assert.equal(themeUtil.getPeriodInfo(Date.parse("2026-11-22T12:00:00+08:00")).key, "day");
  assert.equal(themeUtil.getPeriodInfo(Date.parse("2026-11-22T17:30:00+08:00")).key, "dusk");
  const night = themeUtil.getPeriodInfo(Date.parse("2026-11-22T22:15:09+08:00"));
  assert.equal(night.key, "night");
  assert.equal(night.clockText, "22:15:09");
  assert.equal(night.shortTimeText, "22:15");
  assert.equal(night.dateText, "11月22日 周日");

  // app.json registers cover as pages[0] and theme-picker globally
  const appJson = JSON.parse(fs.readFileSync(path.join(mpRoot, "app.json"), "utf8"));
  assert.equal(appJson.pages[0], "pages/cover/cover");
  assert.ok(appJson.usingComponents && appJson.usingComponents["theme-picker"]);
  for (const ext of ["js", "json", "wxml", "wxss"]) {
    assert.ok(fs.existsSync(path.join(mpRoot, `pages/cover/cover.${ext}`)), `missing cover.${ext}`);
  }

  // All 8 bundled JPGs exist and start with valid JPEG magic bytes (0xFF 0xD8)
  const expectedAssets = [
    "assets/themes/ocean.jpg",
    "assets/themes/books.jpg",
    "assets/themes/stars.jpg",
    "assets/themes/aurora.jpg",
    "assets/themes/mist.jpg",
    "assets/themes/khaki.jpg",
    "assets/campus/hznu-crest.jpg",
    "assets/campus/building.jpg",
  ];
  for (const rel of expectedAssets) {
    const full = path.join(mpRoot, rel);
    assert.ok(fs.existsSync(full), `missing asset ${rel}`);
    const buf = fs.readFileSync(full);
    assert.ok(buf.length > 1000, `${rel} unexpectedly small`);
    assert.equal(buf[0], 0xff, `${rel} invalid JPEG byte 0`);
    assert.equal(buf[1], 0xd8, `${rel} invalid JPEG byte 1`);
  }

  // Total miniprogram/ footprint stays safely below 1.8 MB and free of unsupported color-mix() or <web-view>
  let totalBytes = 0;
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        const stat = fs.statSync(full);
        totalBytes += stat.size;
        if (entry.name.endsWith(".wxss")) {
          const css = fs.readFileSync(full, "utf8");
          assert.ok(!css.includes("color-mix("), `color-mix() not allowed in ${full}`);
        }
        if (entry.name.endsWith(".wxml")) {
          const wxml = fs.readFileSync(full, "utf8");
          assert.ok(!/<web-view\b/i.test(wxml), `<web-view> not allowed in ${full}`);
          assert.ok(!/wx:for=[^>]*wx:if=|wx:if=[^>]*wx:for=/.test(wxml), `wx:for + wx:if on same element in ${full}`);
        }
      }
    }
  }
  walk(mpRoot);
  assert.ok(totalBytes < 1887436, `miniprogram size ${totalBytes} exceeds 1.8MB cap`);
});

test("3D building model data, ambient/3D components, UI cleanup, and OCR features", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const mpRoot = path.resolve(__dirname, "..", "miniprogram");
  const modelData = require("../miniprogram/utils/campus-model-data");
  const ambient = require("../miniprogram/utils/ambient");

  // 3D building dataset
  assert.ok(Array.isArray(modelData.BOXES) && modelData.BOXES.length > 100);
  const matCodes = new Set(modelData.BOXES.map((b) => b[0]));
  assert.ok(matCodes.has(0), "missing interior glass boxes");
  assert.ok(matCodes.has(1), "missing soffit slab boxes");
  assert.ok(matCodes.has(5), "missing light ribbon boxes");
  assert.equal(modelData.CAMERA_PRESETS.length, 4);
  for (const k of ["ocean", "books", "stars", "aurora", "mist", "khaki"]) {
    assert.ok(modelData.THEME_SCENERY[k], `missing scenery for ${k}`);
  }
  assert.equal(modelData.GROVE_SPOTS.length, 24);

  // Component files and global registration
  const appJson = JSON.parse(fs.readFileSync(path.join(mpRoot, "app.json"), "utf8"));
  assert.ok(appJson.usingComponents["ambient-canvas"]);
  assert.ok(appJson.usingComponents["campus-building-3d"]);
  for (const comp of ["ambient-canvas", "campus-building-3d"]) {
    for (const ext of ["js", "json", "wxml", "wxss"]) {
      assert.ok(
        fs.existsSync(path.join(mpRoot, "components", comp, `${comp}.${ext}`)),
        `missing component file ${comp}.${ext}`,
      );
    }
  }

  // Ambient touch extractor handles touches and detail coordinates
  assert.deepEqual(ambient.extractTouchPoint({ touches: [{ clientX: 120, clientY: 240 }] }), { x: 120, y: 240 });
  assert.deepEqual(ambient.extractTouchPoint({ detail: { x: 42, y: 84 } }), { x: 42, y: 84 });

  // UI cleanup & native enhancements verified in templates
  const authWxml = fs.readFileSync(path.join(mpRoot, "pages/auth/auth.wxml"), "utf8");
  assert.ok(!authWxml.includes("体验版调试提示"));
  assert.ok(!authWxml.includes("切换服务器"));

  const statsWxml = fs.readFileSync(path.join(mpRoot, "pages/stats/stats.wxml"), "utf8");
  assert.ok(!statsWxml.includes("HTTP 调试"));
  assert.ok(!statsWxml.includes("当前接口："));

  const scheduleWxml = fs.readFileSync(path.join(mpRoot, "pages/schedule/schedule.wxml"), "utf8");
  assert.ok(scheduleWxml.includes("识图导入"));
  assert.ok(scheduleWxml.includes("课表识图导入"));

  const focusWxml = fs.readFileSync(path.join(mpRoot, "pages/focus/focus.wxml"), "utf8");
  assert.ok(focusWxml.includes("preset-slider"));
  assert.ok(focusWxml.includes("长按退出沉浸"));

  const coverWxml = fs.readFileSync(path.join(mpRoot, "pages/cover/cover.wxml"), "utf8");
  assert.ok(coverWxml.includes("<campus-building-3d"));
});

test("api.uploadFile / upload multipart OCR transport, 401 session clear, and 429 error", async () => {
  auth.saveSession("tok-ocr", { id: "u-ocr", name: "测试同学" });
  const observed = [];
  const data = await api.upload("/api/schedule/import", "/tmp/timetable.jpg", {
    transport: async (opts) => {
      observed.push(opts);
      return {
        statusCode: 200,
        header: {},
        data: JSON.stringify({
          courses: [{ weekday: 1, courseName: "高数", period: "第1-2节", startTime: "08:05", endTime: "09:35" }],
          warnings: [],
        }),
      };
    },
  });
  assert.equal(observed.length, 1);
  assert.equal(observed[0].header.Authorization, "Bearer tok-ocr");
  assert.equal(observed[0].name, "file");
  assert.equal(observed[0].filePath, "/tmp/timetable.jpg");
  assert.equal(data.courses.length, 1);
  assert.equal(data.courses[0].courseName, "高数");

  // 429 rate-limit message propagates cleanly
  await assert.rejects(
    () =>
      api.uploadFile({
        path: "/api/schedule/import",
        filePath: "/tmp/timetable.jpg",
        transport: async () => ({
          statusCode: 429,
          header: {},
          data: JSON.stringify({ detail: "识别请求过多，请稍后重试" }),
        }),
      }),
    /识别请求过多/,
  );

  // 401 clears stored session token
  assert.equal(auth.getToken(), "tok-ocr");
  await assert.rejects(
    () =>
      api.uploadFile({
        path: "/api/schedule/import",
        filePath: "/tmp/timetable.jpg",
        transport: async () => ({
          statusCode: 401,
          header: {},
          data: JSON.stringify({ detail: "登录已失效" }),
        }),
      }),
    /登录已失效/,
  );
  assert.equal(auth.getToken(), "");
});

test("web theme parity: --mp-fx, --mp-title-font, blur(6px), cover lightweight canvas, and calm transitions", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const mpRoot = path.resolve(__dirname, "..", "miniprogram");

  const appWxss = fs.readFileSync(path.join(mpRoot, "app.wxss"), "utf8");
  assert.ok(appWxss.includes("--mp-fx:"), "missing per-theme --mp-fx glow layer");
  assert.ok(appWxss.includes("--mp-title-font:"), "missing per-theme --mp-title-font");
  assert.ok(appWxss.includes("backdrop-filter: blur(6px);"), "expected 60fps blur(6px)");
  assert.ok(!appWxss.includes("blur(12px)"), "blur(12px) should be reduced to blur(6px)");
  assert.ok(!appWxss.includes("1.56"), "bouncy 1.56 overshoot must not exist");

  const coverWxml = fs.readFileSync(path.join(mpRoot, "pages/cover/cover.wxml"), "utf8");
  assert.ok(coverWxml.includes("lightweight"), "cover ambient-canvas should enable lightweight mode");

  const pickerWxml = fs.readFileSync(path.join(mpRoot, "components/theme-picker/theme-picker.wxml"), "utf8");
  assert.ok(pickerWxml.includes("theme-mini-ui"), "theme-picker should show mini UI preview pill");
});

test("rolling digits, calm-loader, serene focus/immersive theme orb, and smooth canvas navigation", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const mpRoot = path.resolve(__dirname, "..", "miniprogram");

  // 1. calm-loader component files & registration
  const appJson = JSON.parse(fs.readFileSync(path.join(mpRoot, "app.json"), "utf8"));
  assert.ok(appJson.usingComponents["calm-loader"], "app.json must register calm-loader");
  for (const ext of ["js", "json", "wxml", "wxss"]) {
    assert.ok(
      fs.existsSync(path.join(mpRoot, "components/calm-loader", `calm-loader.${ext}`)),
      `missing calm-loader.${ext}`,
    );
  }
  for (const page of ["focus", "schedule", "plans", "plan-detail", "stats"]) {
    const wxml = fs.readFileSync(path.join(mpRoot, `pages/${page}/${page}.wxml`), "utf8");
    assert.ok(wxml.includes("<calm-loader"), `${page}.wxml should use <calm-loader>`);
  }

  // 2. focus page serene countdown transition, auto-immersive on start, & redesigned immersive mode
  const focusJs = fs.readFileSync(path.join(mpRoot, "pages/focus/focus.js"), "utf8");
  assert.ok(focusJs.includes("timeAnimPhase"), "focus.js must track timeAnimPhase for smooth countdown transition");
  assert.match(
    focusJs,
    /onToggleTimer\(\)\s*\{[\s\S]*?!this\.data\.immersive\s*&&\s*current\.mode\s*===\s*"focus"[\s\S]*?this\.enterImmersive\(\)/,
    "focus.js onToggleTimer must automatically enter immersive mode when starting focus",
  );

  const focusWxml = fs.readFileSync(path.join(mpRoot, "pages/focus/focus.wxml"), "utf8");
  assert.ok(!focusWxml.includes("digit-reel"), "focus.wxml should not use cluttered vertical digit-reel");
  assert.ok(focusWxml.includes("{{countdownText}}"), "focus.wxml must render single crisp countdownText");
  assert.ok(focusWxml.includes("time-glide-a"), "focus.wxml must wire calm glide animation class");
  assert.ok(focusWxml.includes("preset-slider"), "focus.wxml must preserve preset-slider");
  assert.ok(focusWxml.includes("长按退出沉浸"), "focus.wxml must preserve 长按退出沉浸");
  assert.ok(!focusWxml.includes("imm-bar-wrap"), "imm-bar-wrap redundant bar must be removed");
  assert.ok(!focusWxml.includes("换主题"), "immersive mode should use subtle corner orb instead of 换主题 text pill");

  const focusWxss = fs.readFileSync(path.join(mpRoot, "pages/focus/focus.wxss"), "utf8");
  assert.ok(focusWxss.includes("timeGlideA"), "focus.wxss must define timeGlideA keyframe");
  assert.ok(focusWxss.includes("timeGlideB"), "focus.wxss must define timeGlideB keyframe");

  // 3. zero per-face linearGradient in 3D drawFace, fast canvas pause hooks, and zero auth setTimeout delay
  const buildingJs = fs.readFileSync(path.join(mpRoot, "components/campus-building-3d/campus-building-3d.js"), "utf8");
  const drawFaceMatch = buildingJs.match(/drawFace\s*\([\s\S]*$/);
  assert.ok(drawFaceMatch, "drawFace method should exist");
  assert.ok(!drawFaceMatch[0].includes("createLinearGradient"), "drawFace must not allocate per-face gradients");
  assert.ok(buildingJs.includes("pauseNow("), "campus-building-3d should expose pauseNow");
  assert.ok(buildingJs.includes("resumeNow("), "campus-building-3d should expose resumeNow");

  const ambientCompJs = fs.readFileSync(path.join(mpRoot, "components/ambient-canvas/ambient-canvas.js"), "utf8");
  assert.ok(ambientCompJs.includes("burst("), "ambient-canvas must implement burst()");
  assert.ok(ambientCompJs.includes("trail("), "ambient-canvas must implement trail()");
  assert.ok(ambientCompJs.includes("pauseNow("), "ambient-canvas must expose pauseNow()");
  assert.ok(ambientCompJs.includes("resumeNow("), "ambient-canvas must expose resumeNow()");

  const coverJs = fs.readFileSync(path.join(mpRoot, "pages/cover/cover.js"), "utf8");
  assert.ok(coverJs.includes("pauseCanvases"), "cover.js should pause canvases before navigating");

  const authJs = fs.readFileSync(path.join(mpRoot, "pages/auth/auth.js"), "utf8");
  assert.ok(!/setTimeout\([\s\S]*switchTab[\s\S]*250/.test(authJs), "auth.js must not delay switchTab by 250ms");

  // 4. Unified compact theme-pill-chevron & calm CSS across all pages
  const wxssFiles = walkFiles(MP_ROOT).filter((f) => f.endsWith(".wxss"));
  for (const file of wxssFiles) {
    const css = fs.readFileSync(file, "utf8");
    assert.ok(!css.includes("color-mix("), `color-mix() forbidden in ${file}`);
    assert.ok(!css.includes("blur(12px)"), `blur(12px) should be blur(6px) in ${file}`);
    assert.ok(!css.includes("1.56"), `1.56 bouncy curve forbidden in ${file}`);
  }
  const appWxss = fs.readFileSync(path.join(mpRoot, "app.wxss"), "utf8");
  assert.ok(appWxss.includes("theme-pill-chevron"), "app.wxss must define compact theme-pill-chevron");
  assert.ok(!/\.page-shell--show\s*\{[^}]*transform\s*:/.test(appWxss), ".page-shell--show must not retain transform");
});

test("native 3D canvas containment, pure-CSS ambient layer, and root-level modals", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const mpRoot = path.resolve(__dirname, "..", "miniprogram");

  // 1. campus-building-3d must unmount <canvas> when masked/photo and avoid backdrop-filter/transform ancestors
  const buildingWxml = fs.readFileSync(path.join(mpRoot, "components/campus-building-3d/campus-building-3d.wxml"), "utf8");
  assert.match(buildingWxml, /<canvas[\s\S]*?wx:if="\{\{[^}]*!masked[^}]*!showPhoto/, "campus-building-3d <canvas> must unmount when masked or showing photo");

  const buildingWxss = fs.readFileSync(path.join(mpRoot, "components/campus-building-3d/campus-building-3d.wxss"), "utf8");
  assert.ok(!buildingWxss.includes("backdrop-filter"), "campus-building-3d.wxss must not use backdrop-filter over native canvas");

  const coverWxml = fs.readFileSync(path.join(mpRoot, "pages/cover/cover.wxml"), "utf8");
  assert.match(coverWxml, /<campus-building-3d[\s\S]*?masked="\{\{showThemePicker/, "cover.wxml must pass masked prop tied to showThemePicker");
  assert.match(coverWxml, /<view class="building-wrap">/, "building-wrap must not carry anim-enter transform class");
  assert.match(coverWxml, /<ambient-canvas[\s\S]*?!showThemePicker/, "cover.wxml must hide ambient-canvas when showThemePicker is open");

  // 2. ambient-canvas must be pure GPU CSS with zero <canvas> element & zero bleed-through
  const ambientWxml = fs.readFileSync(path.join(mpRoot, "components/ambient-canvas/ambient-canvas.wxml"), "utf8");
  assert.ok(!/<canvas\b/i.test(ambientWxml), "ambient-canvas.wxml must use pure CSS layers with zero <canvas>");
  assert.ok(ambientWxml.includes("amb-ripple"), "ambient-canvas.wxml must render amb-ripple");

  // 3. Modals sit outside .page-shell / .ai-page alongside <theme-picker>
  for (const page of ["schedule", "plans", "stats", "ai"]) {
    const wxml = fs.readFileSync(path.join(mpRoot, `pages/${page}/${page}.wxml`), "utf8");
    const themePickerIdx = wxml.indexOf("<theme-picker");
    const lastModalIdx = wxml.lastIndexOf('class="modal-mask"');
    assert.ok(lastModalIdx > 0 && themePickerIdx > lastModalIdx, `${page}.wxml modals should be before <theme-picker>`);
    const beforeModal = wxml.slice(0, lastModalIdx);
    const tailAfterShell = beforeModal.lastIndexOf(page === "ai" ? '<view class="ai-page' : '<view class="page-shell');
    assert.ok(tailAfterShell >= 0, `expected shell marker in ${page}.wxml`);
    const closingTagBeforeModal = wxml.lastIndexOf("</view>", lastModalIdx);
    assert.ok(closingTagBeforeModal > tailAfterShell, `${page}.wxml must close page shell before .modal-mask`);
  }

  for (const page of ["auth", "focus", "schedule", "plans", "plan-detail", "stats", "ai"]) {
    const wxml = fs.readFileSync(path.join(mpRoot, `pages/${page}/${page}.wxml`), "utf8");
    assert.match(wxml, /<ambient-canvas[\s\S]*?!showThemePicker/, `${page}.wxml must hide ambient-canvas when showThemePicker is open`);
  }

  // 4. Clean cover -> focus transition without lingering 3D canvas or pageReady opacity flash
  const buildingJs = fs.readFileSync(path.join(mpRoot, "components/campus-building-3d/campus-building-3d.js"), "utf8");
  const teardownMatch = buildingJs.match(/teardownCanvas\s*\(\)\s*\{[\s\S]*?\n\s{4}\},/);
  assert.ok(teardownMatch && teardownMatch[0].includes("clearRect("), "teardownCanvas must clearRect before releasing canvas");

  const coverJs = fs.readFileSync(path.join(mpRoot, "pages/cover/cover.js"), "utf8");
  const enterMatch = coverJs.match(/enterSpace\s*\([\s\S]*?\n\s{2}\},/);
  assert.ok(enterMatch, "cover.js must define enterSpace");
  assert.match(enterMatch[0], /setData\(\s*\{[^}]*entering:\s*true[^}]*\},\s*\(\)\s*=>/, "enterSpace must wait for setData callback before navigating");
  assert.ok(!enterMatch[0].includes("nextTick"), "enterSpace must not race wx.nextTick before canvas unmount");

  const focusJs = fs.readFileSync(path.join(mpRoot, "pages/focus/focus.js"), "utf8");
  assert.match(focusJs, /pageReady:\s*true/, "focus.js must initialize pageReady: true");
  assert.ok(!/onShow\s*\([^)]*\)\s*\{[\s\S]*?pageReady:\s*false/.test(focusJs), "focus.js onShow must not blank the page with pageReady: false");
});

test("audit fixes: TabBar retry, HZNU bells, OCR dual-teacher + edit, timer flush lock, break UI & password modal", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const mpRoot = path.resolve(__dirname, "..", "miniprogram");
  const themeUtil = require("../miniprogram/utils/theme");

  // 1. TabBar cache only updates on wx.setTabBarStyle success (does not stay stuck if cover/non-tab call fails)
  const prevTab = global.wx.setTabBarStyle;
  const prevNav = global.wx.setNavigationBarColor;
  const prevBg = global.wx.setBackgroundColor;
  let tabAttempt = 0;
  global.wx.setNavigationBarColor = () => {};
  global.wx.setBackgroundColor = () => {};
  global.wx.setTabBarStyle = (opts) => {
    tabAttempt += 1;
    if (tabAttempt === 1) {
      if (opts.fail) opts.fail({ errMsg: "setTabBarStyle:fail not TabBar page" });
    } else if (opts.success) {
      opts.success({});
    }
  };
  try {
    themeUtil._resetTabBarCache();
    themeUtil.applyTheme({ setData() {} }, "aurora");
    assert.equal(tabAttempt, 1);
    themeUtil.applyTheme({ setData() {} }, "aurora");
    assert.equal(tabAttempt, 2, "must retry setTabBarStyle after non-tabBar failure");
    themeUtil.applyTheme({ setData() {} }, "aurora");
    assert.equal(tabAttempt, 2, "must cache once setTabBarStyle succeeds");
  } finally {
    themeUtil._resetTabBarCache();
    global.wx.setTabBarStyle = prevTab;
    global.wx.setNavigationBarColor = prevNav;
    global.wx.setBackgroundColor = prevBg;
  }

  // 2. HZNU exact bell schedule presets
  const presetMap = Object.fromEntries(campusDay.PERIOD_PRESETS.map((p) => [p.label, `${p.startTime}-${p.endTime}`]));
  assert.equal(presetMap["第1-3节"], "08:05-10:30");
  assert.equal(presetMap["第3-4节"], "09:45-11:25");
  assert.equal(presetMap["第4-5节"], "10:40-12:10");
  assert.equal(presetMap["第6-7节"], "13:20-14:55");
  assert.equal(presetMap["第8-9节"], "15:05-16:40");
  assert.equal(presetMap["第10-12节"], "18:00-20:25");

  // 3. timer.selectPreset during break restores focus mode; concurrent flushPendingFocus calls share 1 POST
  let st = timer.createInitialState(25, 1700000000000);
  st = timer.skipPhase(st, 1700000001000);
  assert.equal(st.mode, "break");
  st = timer.selectPreset(st, 45, 1700000002000);
  assert.equal(st.mode, "focus");
  assert.equal(st.remaining, 2700);

  memStore.delete(config.STORAGE_KEYS.PENDING_FOCUS);
  timer.enqueuePendingFocus({ durationMinutes: 25, sessionId: "focus-mp-concurrent-1" });
  let concurrentCalls = 0;
  let releasePost = null;
  const postFn = () => {
    concurrentCalls += 1;
    return new Promise((resolve) => {
      releasePost = resolve;
    });
  };
  const p1 = timer.flushPendingFocus(postFn);
  const p2 = timer.flushPendingFocus(postFn);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(concurrentCalls, 1, "concurrent flushPendingFocus calls must share one request");
  releasePost({ ok: true });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.synced, 1);
  assert.equal(r2.synced, 1);

  // 4. schedule OCR dedup preserves dual-teacher same-period classes and supports inline edit
  const scheduleJs = fs.readFileSync(path.join(mpRoot, "pages/schedule/schedule.js"), "utf8");
  assert.match(scheduleJs, /dedupeKey\s*=\s*`\$\{weekday\}\|\$\{period\}\|\$\{startTime\}\|\$\{endTime\}\|\$\{courseName\}\|\$\{classroom\}\|\$\{teacher\}`/);
  assert.ok(scheduleJs.includes("onEditOcrCourse("), "schedule.js must support inline editing of OCR courses");
  const scheduleWxml = fs.readFileSync(path.join(mpRoot, "pages/schedule/schedule.wxml"), "utf8");
  assert.ok(scheduleWxml.includes("bindinput=\"onEditOcrCourse\""), "schedule.wxml must wire OCR inline editing inputs");

  // 5. focus.wxml hides 0% seam arcs and renders break-mode copy
  const focusWxml = fs.readFileSync(path.join(mpRoot, "pages/focus/focus.wxml"), "utf8");
  assert.ok(focusWxml.includes("progressPercent > 0"), "focus.wxml must guard right arc on progressPercent > 0");
  assert.ok(focusWxml.includes("progressPercent > 50"), "focus.wxml must guard left arc on progressPercent > 50");
  assert.ok(focusWxml.includes("开始休息"), "focus.wxml must display 开始休息 when paused in break mode");

  // 6. stats password modal sits outside .page-shell before <theme-picker> and calls /api/auth/change-password
  const statsJs = fs.readFileSync(path.join(mpRoot, "pages/stats/stats.js"), "utf8");
  assert.ok(statsJs.includes("/api/auth/change-password"), "stats.js must call /api/auth/change-password");
  const statsWxml = fs.readFileSync(path.join(mpRoot, "pages/stats/stats.wxml"), "utf8");
  const pwdIdx = statsWxml.indexOf('wx:if="{{showPwdModal}}"');
  const themeIdx = statsWxml.indexOf("<theme-picker");
  const shellCloseIdx = statsWxml.lastIndexOf("</view>", pwdIdx);
  const shellOpenIdx = statsWxml.indexOf('<view class="page-shell');
  assert.ok(pwdIdx > shellCloseIdx && shellCloseIdx > shellOpenIdx && pwdIdx < themeIdx, "showPwdModal must sit after </view> shell close and before <theme-picker>");
});

test("study-room UI polish: pure-CSS calm micro-interactions, reduced-motion, zero SVG & zero added vibration", () => {
  const readMp = (rel) => fs.readFileSync(path.join(MP_ROOT, rel), "utf8");

  const appWxss = readMp("app.wxss");
  assert.ok(appWxss.includes("@keyframes progressSheen"), "app.wxss must define progressSheen");
  assert.ok(appWxss.includes(".empty-medallion"), "app.wxss must define .empty-medallion");
  assert.ok(appWxss.includes("prefers-reduced-motion: reduce"), "app.wxss must respect prefers-reduced-motion");

  const focusJs = readMp("pages/focus/focus.js");
  const focusWxml = readMp("pages/focus/focus.wxml");
  const focusWxss = readMp("pages/focus/focus.wxss");
  assert.ok(focusJs.includes("quoteAnimPhase"), "focus.js must track quoteAnimPhase");
  assert.ok(focusWxml.includes("quote-fade-a") && focusWxml.includes("quote-fade-b"), "focus.wxml must toggle quote fade classes");
  assert.ok(focusWxml.includes("status-live-dot"), "focus.wxml must render live course status dot");
  assert.ok(focusWxml.includes("ctrl-main--running"), "focus.wxml must bind running glow class");
  assert.ok(focusWxml.includes("empty-medallion"), "focus.wxml must render empty-medallion in empty todo state");
  assert.ok(focusWxss.includes("@keyframes quoteFadeA") && focusWxss.includes("@keyframes quoteFadeB"), "focus.wxss must define quoteFadeA/B");
  assert.ok(focusWxss.includes("@keyframes checkAura") && focusWxss.includes("@keyframes checkReveal"), "focus.wxss must define todo checkAura/checkReveal");

  const aiWxml = readMp("pages/ai/ai.wxml");
  const aiWxss = readMp("pages/ai/ai.wxss");
  assert.ok(aiWxml.includes("send-plane") && aiWxml.includes("send-spinner"), "ai.wxml must include pure-CSS send-plane and send-spinner");
  assert.ok(aiWxml.includes("send-btn--ready") && aiWxml.includes("send-btn--sending"), "ai.wxml must bind ready/sending send button states");
  assert.ok(aiWxml.includes("msg-bubble--enter") && aiWxml.includes("thinking-shimmer"), "ai.wxml must include msg-bubble--enter and thinking-shimmer");
  assert.ok(aiWxss.includes("@keyframes planeGlideOut") && aiWxss.includes("@keyframes thinkingSweep"), "ai.wxss must define planeGlideOut and thinkingSweep");

  const scheduleWxml = readMp("pages/schedule/schedule.wxml");
  const scheduleWxss = readMp("pages/schedule/schedule.wxss");
  const plansWxml = readMp("pages/plans/plans.wxml");
  const planDetailWxss = readMp("pages/plan-detail/plan-detail.wxss");
  const statsWxss = readMp("pages/stats/stats.wxss");
  assert.ok(scheduleWxml.includes("empty-medallion"), "schedule.wxml must render empty-medallion in empty views");
  assert.ok(plansWxml.includes("empty-medallion"), "plans.wxml must render empty-medallion in empty plans view");
  assert.ok(scheduleWxss.includes("@keyframes cardSoftIn"), "schedule.wxss must define cardSoftIn");
  assert.ok(planDetailWxss.includes("@keyframes taskCheckAura") && planDetailWxss.includes("@keyframes taskTickIn"), "plan-detail.wxss must define taskCheckAura and taskTickIn");
  assert.ok(statsWxss.includes(".bar-fill--today::after"), "stats.wxss must render luminous cap on today bar");

  // Guardrails across all MiniProgram files: zero <svg>, zero <web-view>, zero color-mix/blur(12px)/overshoot, zero UI vibration
  const walk = (dir) => {
    let files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) files = files.concat(walk(full));
      else files.push(full);
    }
    return files;
  };
  let vibrateMatches = 0;
  for (const file of walk(MP_ROOT)) {
    const content = fs.readFileSync(file, "utf8");
    if (file.endsWith(".wxml")) {
      assert.equal(/<svg\b/i.test(content), false, `${file} must not use inline <svg>`);
      assert.equal(/<web-view\b/i.test(content), false, `${file} must not use <web-view>`);
    }
    if (file.endsWith(".wxss")) {
      assert.equal(/color-mix\(/i.test(content), false, `${file} must not use color-mix()`);
      assert.equal(/blur\(12px\)/i.test(content), false, `${file} must not exceed blur(6px)`);
      assert.equal(/1\.56/.test(content), false, `${file} must not use 1.56 spring overshoot`);
    }
    if (file.endsWith(".js")) {
      const matches = content.match(/\bvibrate\w*\s*\(/g) || [];
      vibrateMatches += matches.length;
    }
  }
  assert.equal(vibrateMatches, 2, "Only the 2 pre-existing timer-phase-completion vibrations in focus.js are permitted");
});

test("4-category robustness & edge-case boundaries across forms, network/retry, invalid inputs & double-submit locks", async () => {
  const validate = require(path.join(MP_ROOT, "utils/validate.js"));
  const readMp = (rel) => fs.readFileSync(path.join(MP_ROOT, rel), "utf8");

  // 1. 空输入校验
  assert.equal(auth.validateCredentials("", "12345678"), "请输入用户名");
  assert.equal(auth.validateCredentials("晓红", ""), "请输入密码");
  assert.equal(campusDay.validateCourseInput({ weekday: 1, courseName: "   ", period: "第1-2节", startTime: "08:05", endTime: "09:35" }), "请填写课程名称");
  assert.equal(validate.validateTodoTitle("   "), "请输入待办内容");
  assert.equal(validate.validateTaskTitle(""), "请输入任务内容");
  assert.equal(validate.validateAiMessage("  \n "), "请输入想咨询的内容");
  assert.equal(validate.validatePlanManual({ name: "", goal: "目标" }), "请输入计划名称");
  assert.equal(validate.validatePlanAi({ name: "高数", goal: "", weeks: "4", hoursPerDay: "1.5" }), "请输入学习目标");
  assert.equal(validate.validateProfile({ name: "  ", bio: "" }), "昵称不能为空");
  assert.equal(validate.validatePasswordChange({ currentPassword: "", newPassword: "newpassword", confirmPassword: "newpassword" }), "请输入当前密码");

  // ai.js 空输入弹出提示而非静默无响应
  const aiJs = readMp("pages/ai/ai.js");
  assert.ok(aiJs.includes("validate.validateAiMessage") && aiJs.includes("wx.showToast"), "ai.js must warn user on empty or invalid message");
  assert.ok(aiJs.includes("retryLoadInitial()"), "ai.js must expose retryLoadInitial handler");

  // 2. 网络失败 / 超时与 6 个数据页一键重试入口
  const apiJs = readMp("utils/api.js");
  assert.match(apiJs, /timeout\s*=\s*15000/, "api.js default request timeout should be 15000ms");
  assert.match(api.formatNetworkError({ errMsg: "request:fail timeout" }, "http://13.78.42.103"), /请求超时/);
  await assert.rejects(
    () =>
      api.request({
        path: "/api/todos",
        auth: false,
        transport: async () => {
          throw { errMsg: "request:fail timeout" };
        },
      }),
    /请求超时/,
  );

  for (const pageWxml of [
    "pages/focus/focus.wxml",
    "pages/schedule/schedule.wxml",
    "pages/plans/plans.wxml",
    "pages/plan-detail/plan-detail.wxml",
    "pages/ai/ai.wxml",
    "pages/stats/stats.wxml",
  ]) {
    const content = readMp(pageWxml);
    assert.ok(content.includes("alert-error--row") && content.includes("retry-inline"), `${pageWxml} must provide clickable retry-inline in error banner`);
  }

  // 3. 非法与超长输入拦截 + 特殊字符 / Emoji 安全容错
  assert.match(validate.validateTodoTitle("学习\x07打卡"), /控制字符/);
  assert.match(validate.validateTodoTitle("学".repeat(201)), /不能超过 200 字/);
  assert.match(validate.validateTaskTitle("写".repeat(201)), /不能超过 200 字/);
  assert.match(validate.validateAiMessage("问".repeat(2001)), /不能超过 2000 字/);
  assert.match(validate.validatePlanManual({ name: "计".repeat(81), goal: "" }), /不能超过 80 字/);
  assert.match(validate.validatePlanAi({ name: "复习", goal: "过线", weeks: "0", hoursPerDay: "2" }), /1–52/);
  assert.match(validate.validatePlanAi({ name: "复习", goal: "过线", weeks: "abc", hoursPerDay: "2" }), /1–52/);
  assert.match(validate.validatePlanAi({ name: "复习", goal: "过线", weeks: "4", hoursPerDay: "24" }), /0\.5–16/);
  assert.match(validate.validateProfile({ name: "名".repeat(41), bio: "" }), /不能超过 40 字/);
  assert.match(validate.validateProfile({ name: "晓红", bio: "志".repeat(121) }), /不能超过 120 字/);
  assert.match(validate.validatePasswordChange({ currentPassword: "password123", newPassword: "password123", confirmPassword: "password123" }), /不能与当前密码相同/);
  assert.match(campusDay.validateCourseInput({ weekday: 1, courseName: "高数\x00", period: "第1-2节", startTime: "08:05", endTime: "09:35" }), /控制字符/);
  assert.match(campusDay.validateCourseInput({ weekday: 1, courseName: "高等数学", period: "第1-2节", startTime: "08:05", endTime: "09:35", classroom: "楼".repeat(81) }), /80 字/);
  assert.match(campusDay.validateCourseInput({ weekday: 1, courseName: "高等数学", period: "第1-2节", startTime: "08:05", endTime: "09:35", teacher: "师".repeat(41) }), /40 字/);

  // 正常特殊字符、数学符号与 Emoji 允许安全提交不崩溃
  assert.equal(validate.validateTodoTitle("完成 <script> 错题 & 集合 A∩B 整理 🎯"), "");
  assert.equal(validate.validateAiMessage("请帮我复习 ∫f(x)dx & C++ 指针 ✨"), "");
  assert.equal(validate.validatePasswordChange({ currentPassword: "oldPassword1", newPassword: "newPassword2", confirmPassword: "newPassword2" }), "");

  // 4. 重复提交防抖同步锁全覆盖核查
  const lockExpectations = [
    ["pages/auth/auth.js", ["_submittingLock"]],
    ["pages/focus/focus.js", ["_addingTodoLock", "_togglingTodoIds", "_deletingTodoIds"]],
    ["pages/schedule/schedule.js", ["_ocrSavingLock", "_submittingCourseLock", "_deletingCourseIds"]],
    ["pages/plans/plans.js", ["_submittingPlanLock"]],
    ["pages/plan-detail/plan-detail.js", ["_togglingTaskIds", "_addingTaskLock", "_changingStatusLock", "_deletingPlanLock"]],
    ["pages/ai/ai.js", ["_sendingLock", "_deletingConvIds"]],
    ["pages/stats/stats.js", ["_savingProfileLock", "_savingPwdLock"]],
  ];
  for (const [relPath, locks] of lockExpectations) {
    const src = readMp(relPath);
    for (const lockName of locks) {
      assert.ok(src.includes(lockName), `${relPath} must guard repeated submissions with ${lockName}`);
    }
  }
});

test("campus-building-3d perspective framing, deterministic volume/floor occlusion, and cover parity", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const mpRoot = path.resolve(__dirname, "..", "miniprogram");
  const modelData = require(path.join(mpRoot, "utils/campus-model-data.js"));

  const overview = modelData.CAMERA_PRESETS.find((p) => p.key === "overview");
  assert.ok(overview, "overview camera preset must exist");
  assert.ok(overview.pitch <= 0.2, `overview pitch (${overview.pitch}) should be <= 0.2 for grounded architectural perspective`);
  assert.ok(overview.dist <= 210, `overview dist (${overview.dist}) should be <= 210 for fuller building framing`);

  const buildingJs = fs.readFileSync(path.join(mpRoot, "components/campus-building-3d/campus-building-3d.js"), "utf8");
  assert.ok(buildingJs.includes("getVolumeOrder") && buildingJs.includes("SORTED_VOLUME_FLOORS"), "campus-building-3d must render by deterministic volume & floor buckets");
  assert.ok(
    buildingJs.includes("VOLUME_BOUNDS") &&
      buildingJs.includes("segmentHitsBoxXZ") &&
      buildingJs.includes("getPropSlot") &&
      buildingJs.includes("propSlots"),
    "campus-building-3d must assign props to 5-slot interstitial volume buckets via ray-AABB checks",
  );
  assert.ok(!buildingJs.includes("buildingPivotZ"), "campus-building-3d must not use single-plane buildingPivotZ split for props");
  assert.ok(!buildingJs.includes("sceneQueue"), "campus-building-3d must not mix all boxes into a single flat avgZ queue");
  assert.ok(!buildingJs.includes("ctx.ellipse("), "campus-building-3d must not draw cartoon ellipse clouds");
  assert.ok(buildingJs.includes("MOUNTAIN_PEAKS") && buildingJs.includes("PLAZA_LAMPS"), "campus-building-3d must render faceted mountains and plaza lamps");

  const drawFaceMatch = buildingJs.match(/drawFace\s*\([\s\S]*$/);
  assert.ok(drawFaceMatch && !drawFaceMatch[0].includes("createLinearGradient"), "drawFace must not allocate per-face gradients");
  const teardownMatch = buildingJs.match(/teardownCanvas\s*\(\)\s*\{[\s\S]*?\n\s{4}\},/);
  assert.ok(teardownMatch && teardownMatch[0].includes("clearRect("), "teardownCanvas must clearRect");

  const buildingWxss = fs.readFileSync(path.join(mpRoot, "components/campus-building-3d/campus-building-3d.wxss"), "utf8");
  assert.match(buildingWxss, /\.b3d-stage\s*\{[^}]*height:\s*416rpx/, ".b3d-stage height should be 416rpx for architectural framing");
});

test("course phone calendar reminders, imminent 20-min highlight, and error fallbacks", async () => {
  const reminder = require(path.join(MP_ROOT, "utils/reminder.js"));
  const readMp = (rel) => fs.readFileSync(path.join(MP_ROOT, rel), "utf8");

  const sampleCourse = {
    id: "c1",
    weekday: 5, // Friday
    courseName: "计算机网络",
    period: "第3-4节",
    startTime: "09:45",
    endTime: "11:15",
    classroom: "勤园12-201",
    teacher: "张老师",
  };

  // 1. campus-day imminent flag (<= 20 min vs > 20 min)
  const imminentStatus = campusDay.getTodayCourseStatus([sampleCourse], Date.parse("2026-11-13T09:30:00+08:00"));
  assert.equal(imminentStatus.status, "upcoming");
  assert.equal(imminentStatus.imminent, true);
  assert.equal(imminentStatus.minutesToNext, 15);
  assert.match(imminentStatus.title, /^即将上课 · 计算机网络$/);

  const farStatus = campusDay.getTodayCourseStatus([sampleCourse], Date.parse("2026-11-13T08:00:00+08:00"));
  assert.equal(farStatus.imminent, false);
  assert.equal(farStatus.minutesToNext, 105);
  assert.match(farStatus.title, /^下一节 · 计算机网络$/);

  // 2. computeNextCourseWindow (same day future vs already started postpones +7 days)
  const beforeClass = reminder.computeNextCourseWindow(sampleCourse, Date.parse("2026-11-13T08:00:00+08:00"));
  assert.equal(beforeClass.dayOffset, 0);
  assert.equal(beforeClass.startTime, Math.floor(Date.parse("2026-11-13T09:45:00+08:00") / 1000));
  assert.equal(beforeClass.endTime, Math.floor(Date.parse("2026-11-13T11:15:00+08:00") / 1000));
  assert.equal(beforeClass.repeatEndTime - beforeClass.startTime, 16 * 7 * 86400);

  const afterStart = reminder.computeNextCourseWindow(sampleCourse, Date.parse("2026-11-13T09:50:00+08:00"));
  assert.equal(afterStart.dayOffset, 7);
  assert.equal(afterStart.startTime, Math.floor(Date.parse("2026-11-20T09:45:00+08:00") / 1000));

  // 3. buildCourseCalendarPayload includes classroom, 900s alarmOffset, weekly repeat
  const payload = reminder.buildCourseCalendarPayload(sampleCourse, Date.parse("2026-11-13T08:00:00+08:00"));
  assert.ok(payload.title.includes("计算机网络") && payload.title.includes("勤园12-201"));
  assert.equal(payload.location, "勤园12-201");
  assert.equal(payload.alarm, true);
  assert.equal(payload.alarmOffset, 900);
  assert.equal(payload.repeatInterval, "week");

  // 4. addCourseCalendarReminder: repeat success, single fallback, denied auth, unsupported devtools
  let seenRepeat = null;
  const repeatRes = await reminder.addCourseCalendarReminder(sampleCourse, {
    nowMs: Date.parse("2026-11-13T08:00:00+08:00"),
    wx: {
      addPhoneRepeatCalendar(opts) {
        seenRepeat = opts;
        opts.success();
      },
    },
  });
  assert.equal(repeatRes.ok, true);
  assert.equal(repeatRes.mode, "repeat");
  assert.equal(seenRepeat.alarmOffset, 900);

  let seenSingle = null;
  const singleRes = await reminder.addCourseCalendarReminder(sampleCourse, {
    nowMs: Date.parse("2026-11-13T08:00:00+08:00"),
    wx: {
      addPhoneCalendar(opts) {
        seenSingle = opts;
        opts.success();
      },
    },
  });
  assert.equal(singleRes.ok, true);
  assert.equal(singleRes.mode, "single");
  assert.equal("repeatInterval" in seenSingle, false);

  const deniedRes = await reminder.addCourseCalendarReminder(sampleCourse, {
    wx: {
      addPhoneRepeatCalendar(opts) {
        opts.fail({ errMsg: "addPhoneRepeatCalendar:fail auth deny" });
      },
    },
  });
  assert.equal(deniedRes.ok, false);
  assert.equal(deniedRes.reason, "denied");

  const unsupportedRes = await reminder.addCourseCalendarReminder(sampleCourse, { wx: {} });
  assert.equal(unsupportedRes.ok, false);
  assert.equal(unsupportedRes.reason, "unsupported");

  // 5. WXML bindings in schedule & focus pages + real-device badge & wrap regressions
  const scheduleWxml = readMp("pages/schedule/schedule.wxml");
  assert.ok(scheduleWxml.includes("onRemindNextOrDay") && scheduleWxml.includes("onRemindCourse"), "schedule.wxml must wire calendar reminder buttons");
  assert.ok(scheduleWxml.includes("status-strip--imminent"), "schedule.wxml must support imminent status highlight");
  assert.ok(scheduleWxml.includes("week-sub-row") && scheduleWxml.includes("week-sub-item"), "schedule.wxml must wrap week meta tokens via week-sub-row/week-sub-item");

  const plansWxml = readMp("pages/plans/plans.wxml");
  assert.match(plansWxml, /<text class="badge[^"]*">\{\{item\.statusLabel\}\}<\/text>/, "plans.wxml status badge text must stay single-line to prevent phantom blank rows on iOS");

  const focusWxml = readMp("pages/focus/focus.wxml");
  assert.ok(focusWxml.includes("onRemindNextCourse") && focusWxml.includes("course-banner--imminent"), "focus.wxml must wire imminent banner and next-course reminder");
});

test("ai study agent action header decoding, enableAgent flag, and receipt card binding", () => {
  const agentActions = require(path.join(MP_ROOT, "utils/agent-actions.js"));
  const readMp = (rel) => fs.readFileSync(path.join(MP_ROOT, rel), "utf8");

  const sample = [
    { tool: "add_todo", ok: true, label: "已添加待办：今晚背 50 个六级单词" },
    { tool: "delete_all", ok: false, label: "已拦截未授权操作：删除类动作请手动确认" },
  ];
  const encoded = Buffer.from(JSON.stringify(sample), "utf8").toString("base64");
  const decoded = agentActions.decodeAgentActionsHeader(encoded);
  assert.deepEqual(decoded, sample);

  // Malformed or empty inputs must safely return []
  assert.deepEqual(agentActions.decodeAgentActionsHeader(""), []);
  assert.deepEqual(agentActions.decodeAgentActionsHeader("not-valid-base64!!!"), []);
  assert.deepEqual(agentActions.decodeAgentActionsHeader(Buffer.from("{}", "utf8").toString("base64")), []);

  // Extended navigation metadata & hint helpers
  const extended = [
    { tool: "create_plan", ok: true, label: "已新建计划「英语六级真题冲刺」（含 3 项任务）", target: "plan-detail", planId: "plan-123" },
    { tool: "prepare_focus", ok: true, label: "已准备好 120 分钟专注计时", target: "focus", minutes: 120 },
  ];
  const extEncoded = Buffer.from(JSON.stringify(extended), "utf8").toString("base64");
  const extDecoded = agentActions.decodeAgentActionsHeader(extEncoded);
  assert.deepEqual(extDecoded, extended);
  assert.equal(agentActions.getActionHint(extDecoded[0]), "查看计划 ›");
  assert.equal(agentActions.getActionHint(extDecoded[1]), "去专注 ›");
  assert.equal(agentActions.getActionHint({ tool: "add_todo", ok: true, label: "ok", target: "focus" }), "看待办 ›");

  const quoteBlocks = markdown.parseMarkdownBlocks("> 本周内完成一套真题\n正文内容");
  assert.equal(quoteBlocks[0].type, "quote");
  assert.equal(quoteBlocks[0].text, "本周内完成一套真题");

  const aiJs = readMp("pages/ai/ai.js");
  assert.ok(aiJs.includes("enableAgent: true"), "ai.js must enable controlled study agent actions");
  assert.ok(aiJs.includes("X-Agent-Actions"), "ai.js must read X-Agent-Actions header");
  assert.ok(aiJs.includes("onTapAgentAction") && aiJs.includes("AGENT_FOCUS_PRESET"), "ai.js must support clickable receipt navigation and focus handoff");
  assert.ok(aiJs.includes("chooseMessageFile") && aiJs.includes("/api/documents") && aiJs.includes("documentId"), "ai.js must support Word/PDF upload and documentId analysis");
  assert.ok(aiJs.includes("openAuditDrawer") && aiJs.includes("/api/agent/decisions"), "ai.js must support AI audit drawer");
  assert.ok(aiJs.includes("openDocReader") && aiJs.includes("deleteSavedDoc"), "ai.js must support reading and deleting saved documents");

  const aiWxml = readMp("pages/ai/ai.wxml");
  assert.ok(aiWxml.includes("agent-actions-box") && aiWxml.includes("agent-action-pill"), "ai.wxml must render agent execution receipt cards");
  assert.ok(aiWxml.includes("onTapAgentAction") && aiWxml.includes("blk.type === 'quote'"), "ai.wxml must bind receipt click navigation and quote block rendering");
  assert.ok(aiWxml.includes("todoPendingCount"), "ai.wxml must render todoPendingCount pill");
  assert.ok(aiWxml.includes("onOpenDocMenu") && aiWxml.includes("attached-doc-bar") && aiWxml.includes("showDocPicker"), "ai.wxml must render Word/PDF upload trigger, attached bar and doc picker");
  assert.ok(aiWxml.includes("showAuditDrawer") && aiWxml.includes("showDocReader"), "ai.wxml must render root-level audit & document reader drawers");

  const scheduleJs = readMp("pages/schedule/schedule.js");
  assert.ok(scheduleJs.includes("openEditModal") && scheduleJs.includes("/api/schedule/"), "schedule.js must support editing courses via PATCH /api/schedule/{id}");
  const scheduleWxml = readMp("pages/schedule/schedule.wxml");
  assert.ok(scheduleWxml.includes("openEditModal") && scheduleWxml.includes("editingCourseId"), "schedule.wxml must bind course edit trigger and modal state");

  const statsJs = readMp("pages/stats/stats.js");
  assert.ok(statsJs.includes("openDocsInAi") && statsJs.includes("openAuditInAi") && statsJs.includes("AI_OPEN_PANEL"), "stats.js must link to AI docs & audit drawers");
  assert.ok(statsJs.includes("onGenerateWeeklyReport") && statsJs.includes("AI_PENDING_PROMPT") && statsJs.includes("onShareAppMessage"), "stats.js must support AI weekly report & share");
  const statsWxml = readMp("pages/stats/stats.wxml");
  assert.ok(statsWxml.includes("streakDays") && statsWxml.includes("onGenerateWeeklyReport"), "stats.wxml must render streak badge & weekly report button");

  const focusJs = readMp("pages/focus/focus.js");
  assert.ok(focusJs.includes("applyAgentFocusPresetIfNeeded") && focusJs.includes("AGENT_FOCUS_PRESET"), "focus.js must consume AI focus duration presets");
  assert.ok(focusJs.includes("FOCUS_TARGET") && focusJs.includes("openTaskBindModal") && focusJs.includes("promptCompleteBoundTask") && focusJs.includes("onShareAppMessage"), "focus.js must support bound task completion & share");
  const focusWxmlSrc2 = readMp("pages/focus/focus.wxml");
  assert.ok(focusWxmlSrc2.includes("showTaskBindModal") && focusWxmlSrc2.includes("imm-target-pill") && focusWxmlSrc2.includes("focus-target-bar"), "focus.wxml must render task binding UI and root modal");

  const coverJs = readMp("pages/cover/cover.js");
  assert.ok(coverJs.includes("onShareAppMessage"), "cover.js must support native share");
  assert.ok(aiJs.includes("AI_PENDING_PROMPT"), "ai.js must consume pending weekly report prompt");
  assert.ok(aiJs.includes("AI_ATTACH_DOC"), "ai.js must consume attached doc handoff from plans/docs tab");

  // 计划页双段切换（学习计划 | 学习文档）完整管理
  const validate = require(path.join(MP_ROOT, "utils/validate.js"));
  assert.equal(validate.validateDocumentForm({ title: "  ", content: "正文" }), "请输入文档标题");
  assert.match(validate.validateDocumentForm({ title: "题".repeat(121), content: "" }), /120 字/);
  assert.match(validate.validateDocumentForm({ title: "笔记\x00", content: "" }), /控制字符/);
  assert.equal(validate.validateDocumentForm({ title: "高数笔记 #1", content: "# 极限\n- [ ] 刷题 🎯" }), "");

  assert.ok(config.STORAGE_KEYS.PLANS_OPEN_TAB && config.STORAGE_KEYS.AI_ATTACH_DOC);
  config.writeStorage(config.STORAGE_KEYS.PLANS_OPEN_TAB, "docs");
  config.writeStorage(config.STORAGE_KEYS.AI_ATTACH_DOC, { id: "doc-1", title: "测试文档" });
  auth.saveSession("tok-c", { id: "user-c", name: "丙" });
  auth.saveSession("tok-d", { id: "user-d", name: "丁" });
  assert.equal(config.readStorage(config.STORAGE_KEYS.PLANS_OPEN_TAB), "");
  assert.equal(config.readStorage(config.STORAGE_KEYS.AI_ATTACH_DOC), "");

  const plansWxmlDocs = readMp("pages/plans/plans.wxml");
  assert.ok(plansWxmlDocs.includes("view-seg-slider") && plansWxmlDocs.includes("学习计划") && plansWxmlDocs.includes("学习文档"), "plans.wxml must render dual-segment toggle");
  assert.ok(plansWxmlDocs.includes("chooseAndUploadDocument") && plansWxmlDocs.includes("openNewDocModal") && plansWxmlDocs.includes("doc-search-input"), "plans.wxml must support upload, create, and search");
  assert.ok(plansWxmlDocs.includes("showDocReader") && plansWxmlDocs.includes("showDocEditor"), "plans.wxml must render doc reader and editor modals");

  const plansJs = readMp("pages/plans/plans.js");
  assert.ok(plansJs.includes("_savingDocLock") && plansJs.includes("_deletingDocIds"), "plans.js must protect doc create/edit/delete with locks");
  assert.ok(plansJs.includes("/api/documents") && plansJs.includes("AI_ATTACH_DOC") && plansJs.includes("PLANS_OPEN_TAB"), "plans.js must wire document CRUD and AI handoff");

  assert.ok(
    aiJs.includes("formatBeijingClock") && aiJs.includes("toBeijingDateKey") && aiJs.includes("convDay !== todayDay"),
    "ai.js must inject live Beijing clock and skip cross-day auto-restore of CONVERSATION_ID",
  );
});
