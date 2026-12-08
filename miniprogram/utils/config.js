const DEFAULT_API_BASE = "http://13.78.42.103";

const STORAGE_KEYS = {
  API_BASE: "study_mp_api_base",
  TOKEN: "study_mp_auth_token",
  USER: "study_mp_auth_user",
  TIMER: "study_mp_pomodoro_state",
  PENDING_FOCUS: "study_mp_pending_focus",
  CONVERSATION_ID: "study_mp_conversation_id",
  AGENT_FOCUS_PRESET: "study_mp_agent_focus_preset",
  AI_OPEN_PANEL: "study_mp_ai_open_panel",
  FOCUS_TARGET: "study_mp_focus_target",
  AI_PENDING_PROMPT: "study_mp_ai_pending_prompt",
  PLANS_OPEN_TAB: "study_mp_plans_open_tab",
  AI_ATTACH_DOC: "study_mp_ai_attach_doc",
};

function readStorage(key) {
  if (typeof wx !== "undefined" && typeof wx.getStorageSync === "function") {
    try {
      return wx.getStorageSync(key);
    } catch (e) {
      return null;
    }
  }
  return null;
}

function writeStorage(key, value) {
  if (typeof wx !== "undefined" && typeof wx.setStorageSync === "function") {
    try {
      wx.setStorageSync(key, value);
    } catch (e) {
      /* ignore storage errors */
    }
  }
}

function removeStorage(key) {
  if (typeof wx !== "undefined" && typeof wx.removeStorageSync === "function") {
    try {
      wx.removeStorageSync(key);
    } catch (e) {
      /* ignore */
    }
  }
}

function normalizeBaseUrl(raw) {
  if (!raw || typeof raw !== "string") return DEFAULT_API_BASE;
  let cleaned = raw.trim().replace(/\/+$/, "");
  if (!cleaned) return DEFAULT_API_BASE;
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = "http://" + cleaned;
  }
  return cleaned;
}

function isHttpUrl(url) {
  return /^http:\/\//i.test(String(url || ""));
}

function getApiBaseUrl() {
  const saved = readStorage(STORAGE_KEYS.API_BASE);
  return normalizeBaseUrl(saved || DEFAULT_API_BASE);
}

function setApiBaseUrl(raw) {
  const normalized = normalizeBaseUrl(raw);
  writeStorage(STORAGE_KEYS.API_BASE, normalized);
  return normalized;
}

function resetApiBaseUrl() {
  removeStorage(STORAGE_KEYS.API_BASE);
  return DEFAULT_API_BASE;
}

module.exports = {
  DEFAULT_API_BASE,
  STORAGE_KEYS,
  readStorage,
  writeStorage,
  removeStorage,
  normalizeBaseUrl,
  isHttpUrl,
  getApiBaseUrl,
  setApiBaseUrl,
  resetApiBaseUrl,
};
