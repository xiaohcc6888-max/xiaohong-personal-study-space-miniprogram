/**
 * 统一输入边界校验工具（纯函数，支持 Node 单元测试与小程序页面复用）。
 * 覆盖空输入、控制字符（非法输入）与长度/数值范围拦截，允许正常中文、标点、公式符号及 Emoji。
 */

const CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

function hasControlChars(str) {
  return CONTROL_CHAR_RE.test(String(str || ""));
}

function checkTextField(raw, options) {
  const { label, maxLen, required = false, emptyMsg, rawForLength = false } = options;
  const rawStr = String(raw == null ? "" : raw);
  const trimmed = rawStr.trim();
  if (required && !trimmed) {
    return emptyMsg || `请输入${label}`;
  }
  if (hasControlChars(rawStr)) {
    return `${label}包含不支持的控制字符`;
  }
  const len = rawForLength ? rawStr.length : trimmed.length;
  if (maxLen && len > maxLen) {
    return `${label}不能超过 ${maxLen} 字`;
  }
  return "";
}

function validateTodoTitle(raw) {
  return checkTextField(raw, {
    label: "待办内容",
    maxLen: 200,
    required: true,
    emptyMsg: "请输入待办内容",
  });
}

function validateTaskTitle(raw) {
  return checkTextField(raw, {
    label: "任务内容",
    maxLen: 200,
    required: true,
    emptyMsg: "请输入任务内容",
  });
}

function validateAiMessage(raw) {
  return checkTextField(raw, {
    label: "消息内容",
    maxLen: 2000,
    required: true,
    emptyMsg: "请输入想咨询的内容",
  });
}

function validatePlanManual(form) {
  const f = form || {};
  return (
    checkTextField(f.name, { label: "计划名称", maxLen: 80, required: true, emptyMsg: "请输入计划名称" }) ||
    checkTextField(f.goal, { label: "学习目标", maxLen: 500, required: false }) ||
    checkTextField(f.initialTasks, { label: "首批任务", maxLen: 1000, required: false, rawForLength: true })
  );
}

function validatePlanAi(form) {
  const f = form || {};
  const basicErr =
    checkTextField(f.name, { label: "计划名称", maxLen: 80, required: true, emptyMsg: "请输入计划名称" }) ||
    checkTextField(f.goal, { label: "学习目标", maxLen: 500, required: true, emptyMsg: "请输入学习目标" });
  if (basicErr) return basicErr;

  const weeksStr = String(f.weeks == null ? "" : f.weeks).trim();
  if (!/^\d+$/.test(weeksStr)) {
    return "计划周期需为 1–52 之间的整数（周）";
  }
  const weeksNum = Number(weeksStr);
  if (weeksNum < 1 || weeksNum > 52) {
    return "计划周期需为 1–52 之间的整数（周）";
  }

  const hoursStr = String(f.hoursPerDay == null ? "" : f.hoursPerDay).trim();
  if (!/^\d+(\.\d+)?$/.test(hoursStr)) {
    return "每日学习时长需在 0.5–16 小时之间";
  }
  const hoursNum = Number(hoursStr);
  if (!Number.isFinite(hoursNum) || hoursNum < 0.5 || hoursNum > 16) {
    return "每日学习时长需在 0.5–16 小时之间";
  }

  return checkTextField(f.notes, { label: "补充说明", maxLen: 500, required: false });
}

function validateProfile(form) {
  const f = form || {};
  return (
    checkTextField(f.name, { label: "昵称", maxLen: 40, required: true, emptyMsg: "昵称不能为空" }) ||
    checkTextField(f.bio, { label: "学习签名", maxLen: 120, required: false })
  );
}

function validatePasswordChange(form) {
  const f = form || {};
  const currentPassword = String(f.currentPassword == null ? "" : f.currentPassword);
  const newPassword = String(f.newPassword == null ? "" : f.newPassword);
  const confirmPassword = String(f.confirmPassword == null ? "" : f.confirmPassword);

  if (!currentPassword) {
    return "请输入当前密码";
  }
  if (!newPassword) {
    return "请输入新密码";
  }
  if (hasControlChars(newPassword)) {
    return "新密码包含不支持的控制字符";
  }
  if (newPassword.length < 8 || newPassword.length > 128) {
    return "新密码长度需为 8–128 位";
  }
  if (newPassword !== confirmPassword) {
    return "两次输入的新密码不一致";
  }
  if (newPassword === currentPassword) {
    return "新密码不能与当前密码相同";
  }
  return "";
}

function validateDocumentForm(form) {
  const f = form || {};
  return (
    checkTextField(f.title, {
      label: "文档标题",
      maxLen: 120,
      required: true,
      emptyMsg: "请输入文档标题",
    }) ||
    checkTextField(f.content, {
      label: "文档内容",
      maxLen: 500000,
      required: false,
      rawForLength: true,
    })
  );
}

module.exports = {
  hasControlChars,
  validateTodoTitle,
  validateTaskTitle,
  validateAiMessage,
  validatePlanManual,
  validatePlanAi,
  validateProfile,
  validatePasswordChange,
  validateDocumentForm,
};
