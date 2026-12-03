const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * 兼容微信小程序运行时（无原生 atob / TextDecoder / Buffer）的 UTF-8 Base64 解码器。
 */
function decodeBase64Utf8(b64) {
  const clean = String(b64 || "")
    .trim()
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .replace(/[^A-Za-z0-9+/=]/g, "");
  if (!clean) return "";

  const bytes = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c1 = B64_CHARS.indexOf(clean[i]);
    const c2 = B64_CHARS.indexOf(clean[i + 1]);
    const ch3 = clean[i + 2];
    const ch4 = clean[i + 3];
    if (c1 < 0 || c2 < 0) return "";
    const c3 = ch3 && ch3 !== "=" ? B64_CHARS.indexOf(ch3) : -1;
    const c4 = ch4 && ch4 !== "=" ? B64_CHARS.indexOf(ch4) : -1;

    bytes.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) {
      bytes.push(((c2 & 15) << 4) | (c3 >> 2));
      if (c4 >= 0) {
        bytes.push(((c3 & 3) << 6) | c4);
      }
    }
  }

  let out = "";
  let idx = 0;
  while (idx < bytes.length) {
    const b1 = bytes[idx++];
    if (b1 < 0x80) {
      out += String.fromCharCode(b1);
    } else if ((b1 & 0xe0) === 0xc0 && idx < bytes.length) {
      const b2 = bytes[idx++];
      out += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f));
    } else if ((b1 & 0xf0) === 0xe0 && idx + 1 < bytes.length) {
      const b2 = bytes[idx++];
      const b3 = bytes[idx++];
      out += String.fromCharCode(((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
    } else if ((b1 & 0xf8) === 0xf0 && idx + 2 < bytes.length) {
      const b2 = bytes[idx++];
      const b3 = bytes[idx++];
      const b4 = bytes[idx++];
      const cp =
        (((b1 & 0x07) << 18) | ((b2 & 0x3f) << 12) | ((b3 & 0x3f) << 6) | (b4 & 0x3f)) -
        0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

/** 解析后端 X-Agent-Actions 响应头为动作回执列表，失败时安全返回空数组。 */
function decodeAgentActionsHeader(rawHeader) {
  if (!rawHeader || typeof rawHeader !== "string") return [];
  try {
    const jsonText = decodeBase64Utf8(rawHeader);
    if (!jsonText) return [];
    const parsed = JSON.parse(jsonText);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === "object" && item.label)
      .map((item) => {
        const out = {
          tool: String(item.tool || ""),
          ok: Boolean(item.ok),
          label: String(item.label || ""),
        };
        if (typeof item.target === "string" && item.target) {
          out.target = item.target;
        }
        if (typeof item.planId === "string" && item.planId) {
          out.planId = item.planId;
        }
        if (typeof item.minutes === "number" && Number.isInteger(item.minutes)) {
          out.minutes = item.minutes;
        }
        return out;
      });
  } catch (e) {
    return [];
  }
}

/** 生成回执卡片右侧的直达提示文案 */
function getActionHint(act) {
  if (!act || !act.ok || !act.target) return "";
  if (act.target === "plan-detail") return "查看计划 ›";
  if (act.target === "plans") return "计划列表 ›";
  if (act.target === "schedule") return "看课表 ›";
  if (act.target === "focus") {
    return typeof act.minutes === "number" ? "去专注 ›" : "看待办 ›";
  }
  return "";
}

module.exports = {
  decodeBase64Utf8,
  decodeAgentActionsHeader,
  getActionHint,
};
