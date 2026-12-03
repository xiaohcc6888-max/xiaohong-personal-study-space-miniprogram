const { STORAGE_KEYS, readStorage, writeStorage } = require("./config");

const FOCUS_PRESETS = [25, 45, 60];
const EXAM_CUSTOM_PRESETS = [90, 120, 150, 180];
const MIN_FOCUS_MINUTES = 5;
const MAX_FOCUS_MINUTES = 240;
const DEFAULT_FOCUS_MINUTES = 25;
const DEFAULT_BREAK_MINUTES = 5;
let _inFlightFlush = null;

function isValidFocusMinutes(minutes) {
  return (
    typeof minutes === "number" &&
    Number.isInteger(minutes) &&
    minutes >= MIN_FOCUS_MINUTES &&
    minutes <= MAX_FOCUS_MINUTES
  );
}

function createSessionId(nowMs) {
  const ts = (nowMs || Date.now()).toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  return `focus-mp-${ts}-${rand}`;
}

function createInitialState(focusMinutes, nowMs) {
  const mins = isValidFocusMinutes(focusMinutes) ? focusMinutes : DEFAULT_FOCUS_MINUTES;
  return {
    mode: "focus",
    round: 1,
    completed: 0,
    focusMinutes: mins,
    breakMinutes: DEFAULT_BREAK_MINUTES,
    isRunning: false,
    remaining: mins * 60,
    expiresAt: null,
    sessionId: createSessionId(nowMs),
  };
}

function secondsUntil(expiresAt, nowMs) {
  return Math.max(0, Math.ceil((expiresAt - (nowMs || Date.now())) / 1000));
}

function formatCountdown(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function computeProgressPercent(state) {
  const total = (state.mode === "focus" ? state.focusMinutes : state.breakMinutes) * 60;
  if (!total) return 0;
  const done = Math.max(0, Math.min(total, total - state.remaining));
  return Math.round((done / total) * 100);
}

function isValidState(raw) {
  if (!raw || typeof raw !== "object") return false;
  if (raw.mode !== "focus" && raw.mode !== "break") return false;
  if (!isValidFocusMinutes(raw.focusMinutes)) return false;
  if (!Number.isInteger(raw.round) || raw.round < 1) return false;
  if (!Number.isInteger(raw.completed) || raw.completed < 0) return false;
  if (!Number.isInteger(raw.remaining) || raw.remaining < 0) return false;
  if (typeof raw.isRunning !== "boolean") return false;
  return true;
}

function loadTimerState(nowMs) {
  const saved = readStorage(STORAGE_KEYS.TIMER);
  if (!isValidState(saved)) {
    return createInitialState(DEFAULT_FOCUS_MINUTES, nowMs);
  }
  return Object.assign({}, saved, {
    breakMinutes: saved.breakMinutes || DEFAULT_BREAK_MINUTES,
    sessionId:
      typeof saved.sessionId === "string" && saved.sessionId.startsWith("focus-")
        ? saved.sessionId
        : createSessionId(nowMs),
  });
}

function saveTimerState(state) {
  writeStorage(STORAGE_KEYS.TIMER, state);
}

/**
 * 依据绝对时间戳恢复或推进状态。
 * 若专注倒计时自然归零，返回 completedSession = { durationMinutes, sessionId } 供调用方提交后端。
 */
function reconcileState(state, nowMs) {
  const now = nowMs || Date.now();
  if (!state.isRunning) {
    return { state, completedSession: null, finishedBreak: false };
  }
  const deadline = state.expiresAt || now + state.remaining * 1000;
  const rem = secondsUntil(deadline, now);
  if (rem > 0) {
    return {
      state: Object.assign({}, state, { remaining: rem, expiresAt: deadline }),
      completedSession: null,
      finishedBreak: false,
    };
  }

  const wasFocus = state.mode === "focus";
  const nextMode = wasFocus ? "break" : "focus";
  const nextRound = wasFocus ? state.round : state.round + 1;
  const nextCompleted = wasFocus ? state.completed + 1 : state.completed;
  const nextRemaining = (nextMode === "focus" ? state.focusMinutes : state.breakMinutes) * 60;
  const completedSession = wasFocus
    ? { durationMinutes: state.focusMinutes, sessionId: state.sessionId }
    : null;

  const nextState = Object.assign({}, state, {
    mode: nextMode,
    round: nextRound,
    completed: nextCompleted,
    isRunning: false,
    remaining: nextRemaining,
    expiresAt: null,
    sessionId: wasFocus ? state.sessionId : createSessionId(now),
  });
  return { state: nextState, completedSession, finishedBreak: !wasFocus };
}

function startTimer(state, nowMs) {
  const now = nowMs || Date.now();
  const seconds =
    state.remaining > 0
      ? state.remaining
      : (state.mode === "focus" ? state.focusMinutes : state.breakMinutes) * 60;
  return Object.assign({}, state, {
    isRunning: true,
    remaining: seconds,
    expiresAt: now + seconds * 1000,
    sessionId:
      state.mode === "focus" && (!state.sessionId || !state.sessionId.startsWith("focus-"))
        ? createSessionId(now)
        : state.sessionId,
  });
}

function pauseTimer(state, nowMs) {
  const now = nowMs || Date.now();
  const rem = state.expiresAt ? secondsUntil(state.expiresAt, now) : state.remaining;
  return Object.assign({}, state, {
    isRunning: false,
    remaining: rem,
    expiresAt: null,
  });
}

function resetTimer(state, nowMs) {
  return Object.assign({}, state, {
    mode: "focus",
    round: 1,
    isRunning: false,
    remaining: state.focusMinutes * 60,
    expiresAt: null,
    sessionId: createSessionId(nowMs),
  });
}

function skipPhase(state, nowMs) {
  const nextMode = state.mode === "focus" ? "break" : "focus";
  const nextRound = state.mode === "break" ? state.round + 1 : state.round;
  const nextRemaining = (nextMode === "focus" ? state.focusMinutes : state.breakMinutes) * 60;
  return Object.assign({}, state, {
    mode: nextMode,
    round: nextRound,
    isRunning: false,
    remaining: nextRemaining,
    expiresAt: null,
    sessionId: nextMode === "focus" ? createSessionId(nowMs) : state.sessionId,
  });
}

function selectPreset(state, minutes, nowMs) {
  if (!isValidFocusMinutes(minutes)) return state;
  return Object.assign({}, state, {
    mode: "focus",
    focusMinutes: minutes,
    isRunning: false,
    remaining: minutes * 60,
    expiresAt: null,
    sessionId: createSessionId(nowMs),
  });
}

function loadPendingQueue() {
  const list = readStorage(STORAGE_KEYS.PENDING_FOCUS);
  return Array.isArray(list) ? list : [];
}

function savePendingQueue(list) {
  writeStorage(STORAGE_KEYS.PENDING_FOCUS, Array.isArray(list) ? list : []);
}

function enqueuePendingFocus(session) {
  if (!session || !isValidFocusMinutes(session.durationMinutes) || !session.sessionId) return;
  const queue = loadPendingQueue();
  if (!queue.some((item) => item.sessionId === session.sessionId)) {
    queue.push({ durationMinutes: session.durationMinutes, sessionId: session.sessionId });
    savePendingQueue(queue);
  }
}

function flushPendingFocus(postFn) {
  if (_inFlightFlush) return _inFlightFlush;
  const queue = loadPendingQueue();
  if (!queue.length) return Promise.resolve({ synced: 0, remaining: 0 });
  const remaining = [];
  let synced = 0;

  _inFlightFlush = queue
    .reduce((chain, item) => {
      return chain.then(() =>
        postFn("/api/focus/sessions", {
          durationMinutes: item.durationMinutes,
          sessionId: item.sessionId,
        })
          .then(() => {
            synced += 1;
          })
          .catch((err) => {
            // 400 说明格式非法不可重试，其他网络/5xx 保留待下次同步
            if (!err || err.statusCode !== 400) {
              remaining.push(item);
            }
          }),
      );
    }, Promise.resolve())
    .then(() => {
      savePendingQueue(remaining);
      return { synced, remaining: remaining.length };
    })
    .finally(() => {
      _inFlightFlush = null;
    });
  return _inFlightFlush;
}

module.exports = {
  FOCUS_PRESETS,
  EXAM_CUSTOM_PRESETS,
  MIN_FOCUS_MINUTES,
  MAX_FOCUS_MINUTES,
  DEFAULT_FOCUS_MINUTES,
  DEFAULT_BREAK_MINUTES,
  isValidFocusMinutes,
  createSessionId,
  createInitialState,
  secondsUntil,
  formatCountdown,
  computeProgressPercent,
  loadTimerState,
  saveTimerState,
  reconcileState,
  startTimer,
  pauseTimer,
  resetTimer,
  skipPhase,
  selectPreset,
  enqueuePendingFocus,
  flushPendingFocus,
};
