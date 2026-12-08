const { STORAGE_KEYS, readStorage, writeStorage, removeStorage } = require("./config");
const api = require("./api");

/** 与 Web 端完全一致的内部邮箱编码，保证同账号无缝互通。 */
function usernameToEmail(username) {
  const encoded = Array.from(String(username || ""))
    .map((char) => {
      const cp = char.codePointAt(0);
      return cp !== undefined ? cp.toString(16) : "";
    })
    .join("-");
  return `user-${encoded}@local.study`;
}

function getToken() {
  return readStorage(STORAGE_KEYS.TOKEN) || "";
}

function getCachedUser() {
  const user = readStorage(STORAGE_KEYS.USER);
  return user && typeof user === "object" ? user : null;
}

function clearAccountScopedData() {
  removeStorage(STORAGE_KEYS.CONVERSATION_ID);
  removeStorage(STORAGE_KEYS.TIMER);
  removeStorage(STORAGE_KEYS.PENDING_FOCUS);
  removeStorage(STORAGE_KEYS.AGENT_FOCUS_PRESET);
  removeStorage(STORAGE_KEYS.AI_OPEN_PANEL);
  removeStorage(STORAGE_KEYS.FOCUS_TARGET);
  removeStorage(STORAGE_KEYS.AI_PENDING_PROMPT);
  removeStorage(STORAGE_KEYS.PLANS_OPEN_TAB);
  removeStorage(STORAGE_KEYS.AI_ATTACH_DOC);
}

function saveSession(token, user) {
  const prevUser = getCachedUser();
  if (prevUser && user && prevUser.id && user.id && prevUser.id !== user.id) {
    clearAccountScopedData();
  }
  if (token) writeStorage(STORAGE_KEYS.TOKEN, token);
  if (user) writeStorage(STORAGE_KEYS.USER, user);
}

function clearSession() {
  api.clearStoredSession();
}

function isLoggedIn() {
  return Boolean(getToken());
}

function validateCredentials(username, password) {
  const name = String(username || "").trim();
  const pwd = String(password || "");
  if (!name) {
    return "请输入用户名";
  }
  if (name.length < 2 || name.length > 30) {
    return "用户名长度需在 2–30 个字符之间";
  }
  if (!/^[\w\u4e00-\u9fff\u3400-\u4dbf.-]+$/.test(name)) {
    return "用户名仅支持中文、字母、数字、下划线、点或连字符";
  }
  if (!pwd) {
    return "请输入密码";
  }
  if (pwd.length < 8 || pwd.length > 128) {
    return "密码长度至少需要 8 位";
  }
  return "";
}

function signIn(username, password, opts) {
  const name = String(username || "").trim();
  return api
    .post(
      "/api/auth/sign-in/username",
      { username: name, password: String(password || "") },
      Object.assign({ auth: false, skipAuthRedirect: true }, opts),
    )
    .then((data) => {
      if (!data || !data.token || !data.user) {
        throw new Error("登录响应缺少凭证，请稍后重试");
      }
      saveSession(data.token, data.user);
      return data;
    });
}

function signUp(username, password, opts) {
  const name = String(username || "").trim();
  return api
    .post(
      "/api/auth/sign-up/email",
      {
        username: name,
        password: String(password || ""),
        name,
        email: usernameToEmail(name),
      },
      Object.assign({ auth: false, skipAuthRedirect: true }, opts),
    )
    .then((data) => {
      if (!data || !data.token || !data.user) {
        throw new Error("注册响应缺少凭证，请稍后重试");
      }
      saveSession(data.token, data.user);
      return data;
    });
}

function fetchSession(opts) {
  if (!getToken()) return Promise.resolve(null);
  return api
    .get("/api/auth/get-session", Object.assign({ skipAuthRedirect: true }, opts))
    .then((data) => {
      if (data && data.user) {
        saveSession(getToken(), data.user);
        return data;
      }
      clearSession();
      return null;
    })
    .catch((err) => {
      if (err && err.statusCode === 401) {
        clearSession();
        return null;
      }
      throw err;
    });
}

function signOut(opts) {
  const token = getToken();
  const req = token
    ? api.post("/api/auth/sign-out", {}, Object.assign({ skipAuthRedirect: true }, opts)).catch(() => null)
    : Promise.resolve(null);
  return req.finally(() => {
    clearAccountScopedData();
    clearSession();
  });
}

function ensureLoggedIn() {
  if (isLoggedIn()) return true;
  api.redirectToAuth();
  return false;
}

module.exports = {
  usernameToEmail,
  validateCredentials,
  getToken,
  getCachedUser,
  saveSession,
  clearSession,
  isLoggedIn,
  signIn,
  signUp,
  fetchSession,
  signOut,
  ensureLoggedIn,
};
