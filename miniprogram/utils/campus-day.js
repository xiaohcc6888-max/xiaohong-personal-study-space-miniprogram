const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const WEEKDAY_SHORT = ["一", "二", "三", "四", "五", "六", "日"];

const PERIOD_PRESETS = [
  { label: "第1-2节", startTime: "08:05", endTime: "09:35" },
  { label: "第1-3节", startTime: "08:05", endTime: "10:30" },
  { label: "第3-4节", startTime: "09:45", endTime: "11:25" },
  { label: "第4-5节", startTime: "10:40", endTime: "12:10" },
  { label: "第3-5节", startTime: "09:45", endTime: "12:10" },
  { label: "第6-7节", startTime: "13:20", endTime: "14:55" },
  { label: "第8-9节", startTime: "15:05", endTime: "16:40" },
  { label: "第10-11节", startTime: "18:00", endTime: "19:35" },
  { label: "第10-12节", startTime: "18:00", endTime: "20:25" },
];

function getBeijingParts(nowMs) {
  const d = new Date((nowMs || Date.now()) + 8 * 3600 * 1000);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const utcDay = d.getUTCDay(); // 0=Sun..6=Sat
  const weekday = utcDay === 0 ? 7 : utcDay; // 1=Mon..7=Sun
  return {
    year,
    month,
    day,
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
    weekday,
    weekdayLabel: WEEKDAY_LABELS[weekday - 1],
    dateText: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    monthDayText: `${month}月${day}日`,
    timeText: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  };
}

function getDayGreeting(totalMinutes) {
  if (totalMinutes < 300) {
    return { phase: "night", title: "夜深了，早点休息", subtitle: "收尾今天的小目标，养足精神迎接明天" };
  }
  if (totalMinutes < 480) {
    return { phase: "dawn", title: "早安，新的一天", subtitle: "趁思路最清醒，先挑一件最重要的事" };
  }
  if (totalMinutes < 690) {
    return { phase: "morning", title: "上午好，进入学习节奏", subtitle: "留出一段完整专注时间，效率最高" };
  }
  if (totalMinutes < 840) {
    return { phase: "noon", title: "午间小憩片刻", subtitle: "补充能量，下午继续保持稳健步伐" };
  }
  if (totalMinutes < 1020) {
    return { phase: "afternoon", title: "下午好，稳步推进", subtitle: "把复杂任务拆成 25 分钟一个番茄钟" };
  }
  if (totalMinutes < 1140) {
    return { phase: "evening", title: "傍晚了，整理今日收获", subtitle: "看看已完成的进展，再决定今晚的轻量收尾" };
  }
  if (totalMinutes < 1320) {
    return { phase: "night", title: "晚上好，静心复盘", subtitle: "适合轻量复习、梳理明日计划与待办" };
  }
  return { phase: "night", title: "夜深了，注意休息", subtitle: "把未完的事写进待办，明天再继续" };
}

function parseMinutes(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m) return -1;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return -1;
  return h * 60 + min;
}

function sortCourses(courses) {
  return (Array.isArray(courses) ? courses.slice() : []).sort((a, b) => {
    if ((a.weekday || 0) !== (b.weekday || 0)) return (a.weekday || 0) - (b.weekday || 0);
    return String(a.startTime || "").localeCompare(String(b.startTime || ""));
  });
}

function groupCoursesByWeekday(courses) {
  const map = {};
  for (let d = 1; d <= 7; d += 1) map[d] = [];
  sortCourses(courses).forEach((course) => {
    const d = Number(course.weekday);
    if (d >= 1 && d <= 7) map[d].push(course);
  });
  return map;
}

function getTodayCourseStatus(courses, nowMs) {
  const parts = getBeijingParts(nowMs);
  const todayCourses = sortCourses((courses || []).filter((c) => Number(c.weekday) === parts.weekday));
  if (!todayCourses.length) {
    return {
      status: "free",
      imminent: false,
      minutesToNext: null,
      title: parts.weekday >= 6 ? "周末自主安排" : "今日暂无排课",
      detail: "可以自由安排番茄专注与学习计划",
      todayCount: 0,
      currentCourse: null,
      nextCourse: null,
    };
  }
  for (let i = 0; i < todayCourses.length; i += 1) {
    const c = todayCourses[i];
    const start = parseMinutes(c.startTime);
    const end = parseMinutes(c.endTime);
    if (start >= 0 && end >= 0 && parts.totalMinutes >= start && parts.totalMinutes < end) {
      return {
        status: "ongoing",
        imminent: false,
        minutesToNext: null,
        title: `正在上课 · ${c.courseName}`,
        detail: `${c.startTime}-${c.endTime}${c.classroom ? ` · ${c.classroom}` : ""}`,
        todayCount: todayCourses.length,
        currentCourse: c,
        nextCourse: todayCourses[i + 1] || null,
      };
    }
    if (start >= 0 && parts.totalMinutes < start) {
      const diff = start - parts.totalMinutes;
      const imminent = diff <= 20;
      const hint = diff >= 60 ? `${Math.floor(diff / 60)}小时${diff % 60}分钟后` : `${diff}分钟后`;
      return {
        status: "upcoming",
        imminent,
        minutesToNext: diff,
        title: imminent ? `即将上课 · ${c.courseName}` : `下一节 · ${c.courseName}`,
        detail: `${hint}（${c.startTime}-${c.endTime}${c.classroom ? ` · ${c.classroom}` : ""}）`,
        todayCount: todayCourses.length,
        currentCourse: null,
        nextCourse: c,
      };
    }
  }
  return {
    status: "finished",
    imminent: false,
    minutesToNext: null,
    title: "今日课程已全部结束",
    detail: `共 ${todayCourses.length} 节课，适合复盘或专注收尾`,
    todayCount: todayCourses.length,
    currentCourse: null,
    nextCourse: null,
  };
}

const { hasControlChars } = require("./validate");

/** 与 FastAPI CourseInput 保持一致的客户端校验 */
function validateCourseInput(input) {
  const weekday = Number(input && input.weekday);
  const courseName = String((input && input.courseName) || "").trim();
  const period = String((input && input.period) || "").trim();
  const startTime = String((input && input.startTime) || "").trim();
  const endTime = String((input && input.endTime) || "").trim();
  const classroom = String((input && input.classroom) || "").trim();
  const teacher = String((input && input.teacher) || "").trim();
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
    return "请选择星期一至星期日";
  }
  if (!courseName) {
    return "请填写课程名称";
  }
  if (
    hasControlChars(courseName) ||
    hasControlChars(period) ||
    hasControlChars(classroom) ||
    hasControlChars(teacher)
  ) {
    return "课程信息包含不支持的控制字符";
  }
  if (courseName.length > 80) {
    return "请填写有效的课程名称（1–80 字）";
  }
  if (
    /^第\s*\d*\s*(?:[-—至]\s*\d*\s*)?节?$/.test(courseName) ||
    /周数|校区|场地|教师|教学班|学班/.test(courseName)
  ) {
    return "课程名称不完整，请填写实际课程名";
  }
  if (!period || period.length > 40) {
    return "请填写节次，例如「第1-2节」";
  }
  if (classroom.length > 80) {
    return "教室名称不能超过 80 字";
  }
  if (teacher.length > 40) {
    return "教师姓名不能超过 40 字";
  }
  const startMin = parseMinutes(startTime);
  const endMin = parseMinutes(endTime);
  if (startMin < 0 || endMin < 0) {
    return "时间格式需为 HH:MM（如 08:05）";
  }
  if (endMin <= startMin) {
    return "结束时间必须晚于开始时间";
  }
  return "";
}

module.exports = {
  WEEKDAY_LABELS,
  WEEKDAY_SHORT,
  PERIOD_PRESETS,
  getBeijingParts,
  getDayGreeting,
  parseMinutes,
  sortCourses,
  groupCoursesByWeekday,
  getTodayCourseStatus,
  validateCourseInput,
};
