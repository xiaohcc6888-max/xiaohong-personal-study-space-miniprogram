const { STORAGE_KEYS, readStorage, removeStorage, getApiBaseUrl } = require("./config");

let authRedirecting = false;

function getHeaderCaseInsensitive(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const target = String(name || "").toLowerCase();
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i].toLowerCase() === target) {
      return headers[keys[i]] || "";
    }
  }
  return "";
}

function formatNetworkError(err, baseUrl) {
  const raw = String((err && err.errMsg) || (err && err.message) || "");
  const lower = raw.toLowerCase();
  if (lower.includes("domain list") || lower.includes("not in domain") || lower.includes("合法域名")) {
    return "微信拦截了当前 HTTP 地址：开发工具/真机调试请在右上角「详情」勾选「不校验合法域名」；体验版与正式版需配置已备案的 HTTPS 域名。";
  }
  if (lower.includes("timeout")) {
    return "请求超时，请检查网络或服务器响应状态后重试。";
  }
  if (lower.includes("ssl") || lower.includes("cert") || lower.includes("tls")) {
    return "HTTPS 证书校验失败，请检查服务器证书配置。";
  }
  return `无法连接服务器（${baseUrl}），请检查网络或接口地址设置。`;
}

function extractErrorMessage(statusCode, data, fallback) {
  if (data && typeof data === "object") {
    const msg = data.message || data.error || data.detail;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
  }
  if (typeof data === "string" && data.trim()) {
    try {
      const parsed = JSON.parse(data);
      const msg = parsed && (parsed.message || parsed.error || parsed.detail);
      if (typeof msg === "string" && msg.trim()) return msg.trim();
    } catch (e) {
      /* raw text error */
    }
  }
  if (statusCode === 401) return "登录已失效，请重新登录";
  if (statusCode === 403) return "请求来源未获授权，请检查服务器 ALLOWED_ORIGINS 配置";
  if (statusCode === 404) return "请求的记录不存在或已被删除";
  if (statusCode === 409) return "数据已在其他端更新，请下拉刷新后重试";
  if (statusCode === 422) return "输入内容格式不正确，请核对后重试";
  if (statusCode === 429) return "操作过于频繁，请稍后再试";
  if (statusCode >= 500) return "服务暂时繁忙，请稍后重试";
  return fallback || "请求失败，请稍后重试";
}

function clearStoredSession() {
  removeStorage(STORAGE_KEYS.TOKEN);
  removeStorage(STORAGE_KEYS.USER);
  removeStorage(STORAGE_KEYS.CONVERSATION_ID);
}

function redirectToAuth() {
  if (typeof wx === "undefined" || typeof getCurrentPages !== "function") return;
  const pages = getCurrentPages();
  const top = pages && pages.length ? pages[pages.length - 1] : null;
  if (top && top.route === "pages/auth/auth") return;
  if (authRedirecting) return;
  authRedirecting = true;
  wx.reLaunch({
    url: "/pages/auth/auth",
    complete() {
      setTimeout(() => {
        authRedirecting = false;
      }, 600);
    },
  });
}

function request(options) {
  const {
    path,
    method = "GET",
    data,
    auth = true,
    dataType = "json",
    timeout = 15000,
    baseUrl: customBaseUrl,
    token: customToken,
    transport,
    skipAuthRedirect = false,
  } = options || {};

  const baseUrl = customBaseUrl || getApiBaseUrl();
  const url = `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  const rawMethod = String(method || "GET").toUpperCase();
  // 微信小程序 wx.request 原生不支持 PATCH（仅支持 OPTIONS/GET/HEAD/POST/PUT/DELETE/TRACE/CONNECT），
  // 统一转换为 POST + X-HTTP-Method-Override: PATCH，与后端 MethodOverrideMiddleware 配套。
  const wireMethod = rawMethod === "PATCH" ? "POST" : rawMethod;
  const header = {
    Accept: dataType === "text" ? "text/plain, application/json" : "application/json",
  };
  if (rawMethod === "PATCH") {
    header["X-HTTP-Method-Override"] = "PATCH";
  }
  if (wireMethod !== "GET" && wireMethod !== "HEAD") {
    header["Content-Type"] = "application/json";
  }
  if (auth) {
    const token = customToken !== undefined ? customToken : readStorage(STORAGE_KEYS.TOKEN);
    if (token) {
      header.Authorization = `Bearer ${token}`;
    }
  }

  const exec =
    transport ||
    ((reqOpts) =>
      new Promise((resolve, reject) => {
        wx.request({
          url: reqOpts.url,
          method: reqOpts.method,
          data: reqOpts.data,
          header: reqOpts.header,
          dataType: reqOpts.dataType,
          timeout: reqOpts.timeout,
          success: resolve,
          fail: reject,
        });
      }));

  return exec({ url, method: wireMethod, data, header, dataType, timeout }).then(
    (res) => {
      const statusCode = res.statusCode || 0;
      const headers = res.header || {};
      if (statusCode >= 200 && statusCode < 300) {
        return {
          statusCode,
          data: res.data,
          headers,
        };
      }
      if (statusCode === 401 && auth && !skipAuthRedirect) {
        clearStoredSession();
        redirectToAuth();
      }
      const message = extractErrorMessage(statusCode, res.data);
      const err = new Error(message);
      err.statusCode = statusCode;
      err.data = res.data;
      throw err;
    },
    (err) => {
      const wrapped = new Error(formatNetworkError(err, baseUrl));
      wrapped.isNetworkError = true;
      wrapped.rawError = err;
      throw wrapped;
    },
  );
}

function get(path, opts) {
  return request(Object.assign({}, opts, { path, method: "GET" })).then((r) => r.data);
}

function post(path, data, opts) {
  return request(Object.assign({}, opts, { path, method: "POST", data })).then((r) => r.data);
}

function patch(path, data, opts) {
  return request(Object.assign({}, opts, { path, method: "PATCH", data })).then((r) => r.data);
}

function del(path, opts) {
  return request(Object.assign({}, opts, { path, method: "DELETE" })).then((r) => r.data);
}

function parseUploadBody(raw) {
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch (e) {
    return raw;
  }
}

function uploadFile(options) {
  const {
    path,
    filePath,
    name = "file",
    formData,
    auth = true,
    timeout = 90000,
    baseUrl: customBaseUrl,
    token: customToken,
    transport,
    skipAuthRedirect = false,
  } = options || {};

  const baseUrl = customBaseUrl || getApiBaseUrl();
  const url = `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  const header = {
    Accept: "application/json",
  };
  if (auth) {
    const token = customToken !== undefined ? customToken : readStorage(STORAGE_KEYS.TOKEN);
    if (token) {
      header.Authorization = `Bearer ${token}`;
    }
  }

  const exec =
    transport ||
    ((upOpts) =>
      new Promise((resolve, reject) => {
        wx.uploadFile({
          url: upOpts.url,
          filePath: upOpts.filePath,
          name: upOpts.name,
          formData: upOpts.formData,
          header: upOpts.header,
          timeout: upOpts.timeout,
          success: resolve,
          fail: reject,
        });
      }));

  return exec({ url, filePath, name, formData, header, timeout }).then(
    (res) => {
      const statusCode = res.statusCode || 0;
      const headers = res.header || {};
      const parsed = parseUploadBody(res.data);
      if (statusCode >= 200 && statusCode < 300) {
        return {
          statusCode,
          data: parsed,
          headers,
        };
      }
      if (statusCode === 401 && auth && !skipAuthRedirect) {
        clearStoredSession();
        redirectToAuth();
      }
      const message = extractErrorMessage(statusCode, parsed);
      const err = new Error(message);
      err.statusCode = statusCode;
      err.data = parsed;
      throw err;
    },
    (err) => {
      const wrapped = new Error(formatNetworkError(err, baseUrl));
      wrapped.isNetworkError = true;
      wrapped.rawError = err;
      throw wrapped;
    },
  );
}

function upload(path, filePath, opts) {
  return uploadFile(Object.assign({}, opts, { path, filePath })).then((r) => r.data);
}

module.exports = {
  request,
  uploadFile,
  upload,
  get,
  post,
  patch,
  del,
  getHeaderCaseInsensitive,
  formatNetworkError,
  extractErrorMessage,
  clearStoredSession,
  redirectToAuth,
};
