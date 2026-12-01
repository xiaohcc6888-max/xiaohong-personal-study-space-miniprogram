const campusDay = require("./campus-day");

const DEFAULT_ALARM_OFFSET_SEC = 900;
const DEFAULT_REPEAT_WEEKS = 16;

/**
 * 按北京时间（UTC+8）计算某门固定周课表课程的下一次开课窗口与 16 周重复截止时间（秒级时间戳）。
 * 若当天已到或已过该课开课时间，则自动顺延至下周同一天。
 */
function computeNextCourseWindow(course, nowMs, weeks = DEFAULT_REPEAT_WEEKS) {
  if (!course || !String(course.courseName || "").trim()) return null;
  const targetWeekday = Number(course.weekday);
  if (!Number.isInteger(targetWeekday) || targetWeekday < 1 || targetWeekday > 7) return null;

  const startMin = campusDay.parseMinutes(course.startTime);
  const endMin = campusDay.parseMinutes(course.endTime);
  if (startMin < 0 || endMin <= startMin) return null;

  const parts = campusDay.getBeijingParts(nowMs || Date.now());
  let dayOffset = (targetWeekday - parts.weekday + 7) % 7;
  if (dayOffset === 0 && parts.totalMinutes >= startMin) {
    dayOffset = 7;
  }

  const todayMidnightUtcMs = Date.UTC(parts.year, parts.month - 1, parts.day) - 8 * 3600 * 1000;
  const startMs = todayMidnightUtcMs + dayOffset * 86400000 + startMin * 60000;
  const endMs = todayMidnightUtcMs + dayOffset * 86400000 + endMin * 60000;
  const startTime = Math.floor(startMs / 1000);
  const endTime = Math.floor(endMs / 1000);
  const totalWeeks = Math.max(1, Number(weeks) || DEFAULT_REPEAT_WEEKS);
  const repeatEndTime = startTime + totalWeeks * 7 * 86400;

  return {
    startTime,
    endTime,
    repeatEndTime,
    dayOffset,
  };
}

/**
 * 组装微信小程序 `wx.addPhoneRepeatCalendar` / `wx.addPhoneCalendar` 所需参数。
 */
function buildCourseCalendarPayload(course, nowMs, opts) {
  const win = computeNextCourseWindow(course, nowMs, opts && opts.weeks);
  if (!win) return null;

  const o = opts || {};
  const rawOffset = Number(o.alarmOffset);
  const alarmOffset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : DEFAULT_ALARM_OFFSET_SEC;
  const courseName = String(course.courseName || "").trim();
  const classroom = String(course.classroom || "").trim();
  const teacher = String(course.teacher || "").trim();
  const period = String(course.period || "").trim();
  const alarmMinutes = Math.round(alarmOffset / 60);

  const title = classroom ? `上课提醒：${courseName}（${classroom}）` : `上课提醒：${courseName}`;
  const description = [
    period ? `节次：${period}` : "",
    classroom ? `地点：${classroom}` : "",
    teacher ? `教师：${teacher}` : "",
    `由「我的学习空间」课表生成（提前 ${alarmMinutes} 分钟提醒）`,
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    title,
    startTime: win.startTime,
    endTime: win.endTime,
    location: classroom,
    description,
    alarm: true,
    alarmOffset,
    repeatInterval: "week",
    repeatEndTime: win.repeatEndTime,
  };
}

function classifyCalendarError(err) {
  const raw = String((err && (err.errMsg || err.message)) || "").toLowerCase();
  if (raw.includes("cancel")) {
    return { ok: false, reason: "cancel", message: "已取消添加到手机日历" };
  }
  if (raw.includes("auth") || raw.includes("deny") || raw.includes("permission")) {
    return {
      ok: false,
      reason: "denied",
      message: "未授予日历权限，请在微信右上角「设置」中允许使用日历",
    };
  }
  if (raw.includes("not support") || raw.includes("not implemented") || raw.includes("devtools")) {
    return {
      ok: false,
      reason: "unsupported",
      message: "模拟器暂不支持写入系统日历，请在手机真机体验课表提醒",
    };
  }
  return {
    ok: false,
    reason: "error",
    message: "写入手机日历失败，请在真机确认系统日历权限后重试",
  };
}

/**
 * 将单门课程写入手机系统日历（优先每周重复日程，旧版基础库自动降级单次日程）。
 */
function addCourseCalendarReminder(course, opts) {
  const o = opts || {};
  const wxObj = o.wx || (typeof wx !== "undefined" ? wx : null);
  const payload = buildCourseCalendarPayload(course, o.nowMs || Date.now(), o);
  if (!payload) {
    return Promise.resolve({
      ok: false,
      reason: "invalid",
      message: "课程名称或时间不完整，无法添加日历提醒",
    });
  }

  const hasRepeat = wxObj && typeof wxObj.addPhoneRepeatCalendar === "function";
  const hasSingle = wxObj && typeof wxObj.addPhoneCalendar === "function";
  if (!hasRepeat && !hasSingle) {
    return Promise.resolve({
      ok: false,
      reason: "unsupported",
      message: "当前环境不支持写入手机日历，请在手机真机预览中使用",
    });
  }

  return new Promise((resolve) => {
    const mode = hasRepeat ? "repeat" : "single";
    const callFn = hasRepeat ? wxObj.addPhoneRepeatCalendar : wxObj.addPhoneCalendar;
    const reqPayload = hasRepeat
      ? payload
      : {
          title: payload.title,
          startTime: payload.startTime,
          endTime: payload.endTime,
          location: payload.location,
          description: payload.description,
          alarm: payload.alarm,
          alarmOffset: payload.alarmOffset,
        };

    try {
      callFn(
        Object.assign({}, reqPayload, {
          success() {
            resolve({
              ok: true,
              mode,
              payload,
              message:
                mode === "repeat"
                  ? "已写入手机日历（每周提前 15 分钟提醒）"
                  : "已写入手机日历（提前 15 分钟提醒）",
            });
          },
          fail(err) {
            resolve(classifyCalendarError(err));
          },
        }),
      );
    } catch (err) {
      resolve(classifyCalendarError(err));
    }
  });
}

module.exports = {
  DEFAULT_ALARM_OFFSET_SEC,
  DEFAULT_REPEAT_WEEKS,
  computeNextCourseWindow,
  buildCourseCalendarPayload,
  addCourseCalendarReminder,
};
