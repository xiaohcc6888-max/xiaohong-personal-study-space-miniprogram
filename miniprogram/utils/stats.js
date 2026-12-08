const { WEEKDAY_SHORT, getBeijingParts } = require("./campus-day");

/** 兼容 iOS JSCore 与 Android V8 的安全时间解析（兼容空格分隔与微秒级小数）。 */
function parseIsoMs(isoOrMs) {
  if (typeof isoOrMs === "number") return Number.isFinite(isoOrMs) ? isoOrMs : NaN;
  const raw = String(isoOrMs || "").trim();
  if (!raw) return NaN;
  const direct = Date.parse(raw);
  if (Number.isFinite(direct)) return direct;
  const normalized = raw
    .replace(" ", "T")
    .replace(/(\.\d{3})\d+/, "$1");
  const parsed = Date.parse(normalized);
  if (Number.isFinite(parsed)) return parsed;
  return Date.parse(normalized.endsWith("Z") ? normalized : `${normalized}Z`);
}

function toBeijingDateKey(isoOrMs) {
  const ms = parseIsoMs(isoOrMs);
  if (!Number.isFinite(ms)) return "";
  return getBeijingParts(ms).dateText;
}

function isFocusRecord(record) {
  return Boolean(record && typeof record.checkinId === "string" && record.checkinId.startsWith("focus-"));
}

/** 按北京时间自然日计算连续专注打卡天数（今天有则从今天倒推，今天尚未打卡但昨天有则从昨天倒推）。 */
function computeFocusStreak(focusRecords, nowMs) {
  const now = nowMs || Date.now();
  const activeDates = new Set();
  (Array.isArray(focusRecords) ? focusRecords : []).forEach((rec) => {
    if (!isFocusRecord(rec) || (Number(rec.totalMinutes) || 0) <= 0) return;
    const key = toBeijingDateKey(rec.date);
    if (key) activeDates.add(key);
  });
  if (!activeDates.size) return 0;

  const todayKey = getBeijingParts(now).dateText;
  const startOffset = activeDates.has(todayKey) ? 0 : 1;
  let streak = 0;
  for (let offset = startOffset; offset < 365; offset += 1) {
    const dayKey = getBeijingParts(now - offset * 86400 * 1000).dateText;
    if (activeDates.has(dayKey)) {
      streak += 1;
    } else {
      break;
    }
  }
  return streak;
}

function buildRecent7Days(focusRecords, nowMs) {
  const now = nowMs || Date.now();
  const todayParts = getBeijingParts(now);
  const byDate = {};

  (Array.isArray(focusRecords) ? focusRecords : []).forEach((rec) => {
    if (!isFocusRecord(rec)) return;
    const key = toBeijingDateKey(rec.date);
    if (!key) return;
    byDate[key] = (byDate[key] || 0) + (Number(rec.totalMinutes) || 0);
  });

  const days = [];
  let maxMinutes = 0;
  for (let offset = 6; offset >= 0; offset -= 1) {
    const dayMs = now - offset * 86400 * 1000;
    const parts = getBeijingParts(dayMs);
    const minutes = Math.round(byDate[parts.dateText] || 0);
    if (minutes > maxMinutes) maxMinutes = minutes;
    days.push({
      dateKey: parts.dateText,
      shortDate: `${parts.month}/${parts.day}`,
      weekdayText: parts.dateText === todayParts.dateText ? "今天" : `周${WEEKDAY_SHORT[parts.weekday - 1]}`,
      minutes,
      isToday: parts.dateText === todayParts.dateText,
    });
  }

  return days.map((item) =>
    Object.assign({}, item, {
      barPercent: maxMinutes > 0 ? Math.max(item.minutes > 0 ? 12 : 4, Math.round((item.minutes / maxMinutes) * 100)) : 4,
    }),
  );
}

function summarizeStatistics(viewData, statsData, nowMs) {
  const focusRecords = Array.isArray(viewData && viewData.focusRecords)
    ? viewData.focusRecords.filter(isFocusRecord)
    : [];
  const plans = Array.isArray(viewData && viewData.plans) ? viewData.plans : [];
  const todayKey = getBeijingParts(nowMs).dateText;

  let totalMinutes = 0;
  let todayMinutes = 0;
  focusRecords.forEach((rec) => {
    const mins = Number(rec.totalMinutes) || 0;
    totalMinutes += mins;
    if (toBeijingDateKey(rec.date) === todayKey) {
      todayMinutes += mins;
    }
  });

  const totalTasks = plans.reduce((sum, p) => sum + (Number(p.totalTasks) || 0), 0);
  const completedTasks = plans.reduce((sum, p) => sum + (Number(p.completedTasks) || 0), 0);
  const recent7Days = buildRecent7Days(focusRecords, nowMs);
  const weekMinutes = recent7Days.reduce((sum, d) => sum + d.minutes, 0);
  const activeDays7 = recent7Days.filter((d) => d.minutes > 0).length;
  const streakDays = computeFocusStreak(focusRecords, nowMs);

  const recentFocusList = focusRecords.slice(0, 12).map((rec) => {
    const ms = parseIsoMs(rec.date);
    const parts = Number.isFinite(ms) ? getBeijingParts(ms) : null;
    return {
      id: rec.id,
      durationMinutes: Math.round(Number(rec.totalMinutes) || 0),
      dateLabel: parts ? `${parts.monthDayText} ${parts.timeText}` : "",
    };
  });

  const s = (statsData && statsData.stats) || {};
  return {
    totalMinutes: Math.round(totalMinutes),
    totalHoursText: (totalMinutes / 60).toFixed(1),
    todayMinutes: Math.round(todayMinutes),
    weekMinutes: Math.round(weekMinutes),
    activeDays7,
    streakDays,
    sessionCount: focusRecords.length,
    totalPlans: plans.length,
    totalTasks,
    completedTasks,
    overallProgress: totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0,
    coursesCount: Number(s.courses) || 0,
    documentsCount: Number(s.documents) || 0,
    recent7Days,
    recentFocusList,
    planBars: plans.slice(0, 8).map((p) => ({
      id: p.id,
      name: p.name,
      progress: Number(p.progress) || 0,
      completedTasks: Number(p.completedTasks) || 0,
      totalTasks: Number(p.totalTasks) || 0,
    })),
  };
}

/**
 * 向计划 Markdown 文档的 `## 任务安排`（或 `## 任务清单`）小节追加一条未完成任务。
 * 后端 PATCH /api/plans/:id 会自动调用 sync_tasks() 双向同步到 PlanTask 表。
 */
function appendTaskToPlanDocument(documentText, taskTitle, planName) {
  const cleanTitle = String(taskTitle || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/^[-*+]\s+\[[ xX]\]\s+/, "")
    .trim();
  if (!cleanTitle) {
    throw new Error("请输入任务内容");
  }
  const baseDoc = String(documentText || "").trim();
  if (!baseDoc) {
    return `# ${planName || "学习计划"}\n\n## 目标\n\n## 计划说明\n\n## 学习指导\n\n## 任务安排\n- [ ] ${cleanTitle}\n`;
  }

  const lines = baseDoc.split(/\r?\n/);
  let sectionStart = -1;
  let sectionLevel = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(#{1,6})\s+(.*?)\s*$/.exec(lines[i].trim());
    if (m && /^(任务安排|任务清单)$/.test(m[2])) {
      sectionStart = i;
      sectionLevel = m[1].length;
      break;
    }
  }

  if (sectionStart === -1) {
    return `${baseDoc}\n\n## 任务安排\n- [ ] ${cleanTitle}\n`;
  }

  let insertAt = lines.length;
  for (let j = sectionStart + 1; j < lines.length; j += 1) {
    const m = /^(#{1,6})\s+/.exec(lines[j].trim());
    if (m && m[1].length <= sectionLevel) {
      insertAt = j;
      break;
    }
  }
  // 跳过插入点前的空行，让新任务紧接在已有清单之后
  while (insertAt > sectionStart + 1 && lines[insertAt - 1].trim() === "") {
    insertAt -= 1;
  }
  lines.splice(insertAt, 0, `- [ ] ${cleanTitle}`);
  return lines.join("\n") + "\n";
}

const WEEKDAY_CN_MAP = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

function extractTaskScheduleOrder(task) {
  const title = String((task && task.title) || "");
  const weekMatch = /第\s*(\d{1,2})\s*周/.exec(title) || /\bweek\s*(\d{1,2})\b/i.exec(title);
  const dayCnMatch = /(?:周|星期)\s*([一二三四五六日天])/.exec(title);
  const dayNumMatch = /第\s*(\d{1,2})\s*天/.exec(title) || /\bday\s*(\d{1,2})\b/i.exec(title);

  let week = weekMatch ? Number(weekMatch[1]) : Number(task && task.weekNumber);
  if (!Number.isFinite(week) || week < 1) week = 9999;

  let day = 9999;
  if (dayCnMatch && WEEKDAY_CN_MAP[dayCnMatch[1]]) {
    day = WEEKDAY_CN_MAP[dayCnMatch[1]];
  } else if (dayNumMatch) {
    day = Number(dayNumMatch[1]);
  } else if (Number.isFinite(Number(task && task.dayNumber)) && Number(task.dayNumber) >= 1) {
    day = Number(task.dayNumber);
  }
  return { week, day };
}

/** 按任务标题中的周次与星期（回退 weekNumber/dayNumber）稳定升序排列学习计划任务。 */
function sortPlanTasks(tasks) {
  if (!Array.isArray(tasks)) return [];
  return tasks
    .map((task, index) => ({
      task,
      index,
      order: extractTaskScheduleOrder(task),
    }))
    .sort((a, b) => {
      if (a.order.week !== b.order.week) return a.order.week - b.order.week;
      if (a.order.day !== b.order.day) return a.order.day - b.order.day;
      return a.index - b.index;
    })
    .map((item) => item.task);
}

module.exports = {
  parseIsoMs,
  toBeijingDateKey,
  isFocusRecord,
  buildRecent7Days,
  computeFocusStreak,
  summarizeStatistics,
  appendTaskToPlanDocument,
  sortPlanTasks,
};
