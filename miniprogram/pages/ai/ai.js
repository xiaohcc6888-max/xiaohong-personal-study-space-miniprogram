const auth = require("../../utils/auth");
const api = require("../../utils/api");
const markdown = require("../../utils/markdown");
const themeUtil = require("../../utils/theme");
const ambient = require("../../utils/ambient");
const { STORAGE_KEYS, readStorage, writeStorage, removeStorage } = require("../../utils/config");
const validate = require("../../utils/validate");
const agentActions = require("../../utils/agent-actions");
const timerUtil = require("../../utils/timer");

const DEFAULT_SUGGESTIONS = ["今天先做什么", "帮我安排今晚", "新建一个复习计划", "设一个2小时专注计时"];

function decorateMessage(msg) {
  const rawActions = Array.isArray(msg.actions) ? msg.actions : [];
  const actions = rawActions.map((act) =>
    Object.assign({}, act, {
      hint: agentActions.getActionHint(act),
    }),
  );
  return {
    id: msg.id || `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role: msg.role,
    content: msg.content || "",
    pending: Boolean(msg.pending),
    actions,
    blocks: msg.role === "assistant" && !msg.pending ? markdown.parseMarkdownBlocks(msg.content || "") : [],
  };
}

function buildContextSummary(ctx) {
  if (!ctx) return "";
  const today = ctx.today || {};
  const courses = today.courses || [];
  const courseStr = courses.length
    ? courses.map((c) => `${c.courseName}(${c.startTime}-${c.endTime})`).join("、")
    : "今天没有课程";
  const pending = today.pendingTasks || [];
  const pendingStr = pending.length ? pending.map((t) => t.title).join("、") : "暂无待办";
  return `今天是 ${ctx.date || ""} 周${ctx.weekday || ""}。${courseStr}。待办：${pendingStr}。今日已完成 ${today.completedCount || 0} 项，专注 ${today.focusMinutes || 0} 分钟。`;
}

Page({
  data: {
    themeKey: themeUtil.DEFAULT_THEME_KEY,
    themeClass: "theme-ocean",
    themeImage: "/assets/themes/ocean.jpg",
    themeMeta: themeUtil.getTheme(themeUtil.DEFAULT_THEME_KEY),
    themes: themeUtil.THEMES,
    showThemePicker: false,
    pageActive: true,
    pageReady: true,

    context: null,
    suggestions: DEFAULT_SUGGESTIONS,
    conversations: [],
    conversationId: "",
    activeTitle: "新对话",
    messages: [],
    inputText: "",
    sending: false,
    loadingMessages: false,
    errorMsg: "",
    showHistory: false,
    scrollAnchor: "",
  },

  onLoad() {
    themeUtil.applyTheme(this);
  },

  onShow() {
    themeUtil.applyTheme(this);
    this.setData({ pageActive: true, pageReady: true });
    if (!auth.ensureLoggedIn()) return;
    this.loadInitial();
  },

  onHide() {
    this.setData({ pageActive: false });
  },

  onUnload() {
    this.setData({ pageActive: false });
  },

  onBgTap(e) {
    ambient.burstOnPage(this, e);
  },

  onBgTouchMove(e) {
    ambient.trailOnPage(this, e);
  },

  openThemePicker() {
    this.setData({ showThemePicker: true });
  },

  closeThemePicker() {
    this.setData({ showThemePicker: false });
  },

  onSelectTheme(e) {
    const key = e.detail && e.detail.key;
    if (!key) return;
    themeUtil.setThemeKey(key);
    themeUtil.applyTheme(this, key);
    this.setData({ showThemePicker: false });
  },

  loadInitial() {
    const savedId = readStorage(STORAGE_KEYS.CONVERSATION_ID) || "";
    this.setData({ errorMsg: "" });
    let ctxFailed = null;
    let convFailed = null;
    return Promise.all([
      api.get("/api/companion/context").catch((err) => {
        ctxFailed = err;
        return null;
      }),
      api.get("/api/conversations").catch((err) => {
        convFailed = err;
        return { conversations: [] };
      }),
    ]).then(([ctx, convRes]) => {
      const conversations = (convRes && convRes.conversations) || [];
      const nextData = {
        context: ctx,
        suggestions: (ctx && ctx.suggestions && ctx.suggestions.length ? ctx.suggestions : DEFAULT_SUGGESTIONS),
        conversations,
      };
      if (ctxFailed && convFailed) {
        nextData.errorMsg =
          (convFailed && convFailed.message) ||
          (ctxFailed && ctxFailed.message) ||
          "加载 AI 助手上下文失败";
      }
      this.setData(nextData);

      const activeId = this.data.conversationId;
      if (activeId && !this.data.sending && !conversations.some((c) => c.id === activeId)) {
        this.startNewChat();
        return;
      }

      const currentId = activeId || savedId;
      const found = conversations.find((c) => c.id === currentId);
      if (found && !this.data.messages.length) {
        this.loadConversationMessages(found.id, found.title);
      }
    });
  },

  retryLoadInitial() {
    if (this.data.conversationId) {
      this.loadConversationMessages(this.data.conversationId, this.data.activeTitle);
      return;
    }
    this.loadInitial();
  },

  scrollToBottom() {
    // 先置空再赋值，保证连续多次切会话或发消息时 scroll-into-view 始终触发滚动
    this.setData({ scrollAnchor: "" }, () => {
      this.setData({ scrollAnchor: "msg-bottom" });
    });
  },

  loadConversationMessages(id, title) {
    if (!id) return;
    this.setData({
      conversationId: id,
      activeTitle: title || "对话记录",
      loadingMessages: true,
      errorMsg: "",
    });
    writeStorage(STORAGE_KEYS.CONVERSATION_ID, id);
    api
      .get(`/api/conversations/${id}`)
      .then((res) => {
        const list = ((res && res.messages) || []).map(decorateMessage);
        this.setData({ messages: list, loadingMessages: false }, () => this.scrollToBottom());
      })
      .catch((err) => {
        this.setData({
          loadingMessages: false,
          errorMsg: (err && err.message) || "加载历史消息失败",
        });
      });
  },

  onInput(e) {
    this.setData({ inputText: e.detail.value });
  },

  onTapSuggestion(e) {
    const text = e.currentTarget.dataset.text;
    if (!text || this._sendingLock || this.data.sending) return;
    this.sendMessage(text);
  },

  onSend() {
    if (this._sendingLock || this.data.sending) return;
    const validErr = validate.validateAiMessage(this.data.inputText);
    if (validErr) {
      wx.showToast({ title: validErr, icon: "none" });
      return;
    }
    this.sendMessage(String(this.data.inputText || "").trim());
  },

  sendMessage(text) {
    if (this._sendingLock || this.data.sending) return;
    this._sendingLock = true;
    const prevMessages = this.data.messages;
    const userMsg = decorateMessage({ role: "user", content: text });
    const pendingAi = decorateMessage({ role: "assistant", content: "", pending: true });
    const nextHistory = prevMessages.concat([userMsg]);

    this.setData({
      inputText: "",
      sending: true,
      errorMsg: "",
      messages: nextHistory.concat([pendingAi]),
      scrollAnchor: `msg-${pendingAi.id}`,
    });

    const payload = {
      messages: nextHistory.slice(-8).map((m) => ({ role: m.role, content: m.content })),
      conversationId: this.data.conversationId || undefined,
      studioContext: {
        kind: "companion",
        enableAgent: true,
        document: buildContextSummary(this.data.context),
      },
    };

    api
      .request({
        path: "/api/ai",
        method: "POST",
        data: payload,
        dataType: "text",
        timeout: 90000,
      })
      .then((res) => {
        this._sendingLock = false;
        const replyText = String(res.data || "").trim() || "AI 暂时没有返回内容，请再试一次。";
        const nextConvId =
          api.getHeaderCaseInsensitive(res.headers, "X-Conversation-Id") || this.data.conversationId;
        const executedActions = agentActions.decodeAgentActionsHeader(
          api.getHeaderCaseInsensitive(res.headers, "X-Agent-Actions"),
        );
        if (nextConvId) {
          writeStorage(STORAGE_KEYS.CONVERSATION_ID, nextConvId);
        }
        const finalAi = decorateMessage({
          id: pendingAi.id,
          role: "assistant",
          content: replyText,
          actions: executedActions,
        });
        const finalMessages = nextHistory.concat([finalAi]);
        this.setData(
          {
            conversationId: nextConvId || "",
            activeTitle: this.data.conversationId ? this.data.activeTitle : text.slice(0, 24),
            messages: finalMessages,
            sending: false,
          },
          () => this.scrollToBottom(),
        );
        if (executedActions.some((a) => a.ok)) {
          api
            .get("/api/companion/context")
            .then((ctx) => {
              if (ctx) {
                this.setData({
                  context: ctx,
                  suggestions: ctx.suggestions && ctx.suggestions.length ? ctx.suggestions : DEFAULT_SUGGESTIONS,
                });
              }
            })
            .catch(() => {});
        }
        api
          .get("/api/conversations")
          .then((convRes) => {
            this.setData({ conversations: (convRes && convRes.conversations) || [] });
          })
          .catch(() => {});
      })
      .catch((err) => {
        this._sendingLock = false;
        // 发送失败时恢复消息列表与用户输入，方便一键重试
        this.setData({
          messages: prevMessages,
          inputText: text,
          sending: false,
          errorMsg: (err && err.message) || "AI 暂时没有回应，请稍后重试",
        });
      });
  },

  startNewChat() {
    if (this.data.sending) return;
    removeStorage(STORAGE_KEYS.CONVERSATION_ID);
    this.setData({
      conversationId: "",
      activeTitle: "新对话",
      messages: [],
      errorMsg: "",
    });
  },

  openHistory() {
    this.setData({ showHistory: true });
    api
      .get("/api/conversations")
      .then((res) => {
        this.setData({ conversations: (res && res.conversations) || [] });
      })
      .catch(() => {});
  },

  closeHistory() {
    this.setData({ showHistory: false });
  },

  noop() {},

  selectConversation(e) {
    const { id, title } = e.currentTarget.dataset;
    this.setData({ showHistory: false });
    this.loadConversationMessages(id, title);
  },

  deleteConversation(e) {
    const id = e.currentTarget.dataset.id;
    this._deletingConvIds = this._deletingConvIds || {};
    if (!id || this._deletingConvIds[id]) return;
    wx.showModal({
      title: "删除对话",
      content: "确定要删除这条历史对话吗？",
      confirmColor: "#cf3a47",
      success: (res) => {
        if (!res.confirm || this._deletingConvIds[id]) return;
        this._deletingConvIds[id] = true;
        api
          .del(`/api/conversations?id=${encodeURIComponent(id)}`)
          .then(() => {
            delete this._deletingConvIds[id];
            const nextList = this.data.conversations.filter((c) => c.id !== id);
            this.setData({ conversations: nextList });
            if (this.data.conversationId === id) {
              this.startNewChat();
            }
            wx.showToast({ title: "已删除", icon: "success" });
          })
          .catch((err) => {
            delete this._deletingConvIds[id];
            wx.showToast({ title: (err && err.message) || "删除失败", icon: "none" });
          });
      },
    });
  },

  onTapAgentAction(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const ok = dataset.ok === true || dataset.ok === "true";
    const target = dataset.target || "";
    const planId = dataset.planId || "";
    const minutes = Number(dataset.minutes);
    if (!ok || !target) return;

    if (target === "plan-detail" && planId) {
      wx.navigateTo({ url: `/pages/plan-detail/plan-detail?id=${encodeURIComponent(planId)}` });
      return;
    }
    if (target === "plans" || target === "plan-detail") {
      wx.switchTab({ url: "/pages/plans/plans" });
      return;
    }
    if (target === "schedule") {
      wx.switchTab({ url: "/pages/schedule/schedule" });
      return;
    }
    if (target === "focus") {
      if (timerUtil.isValidFocusMinutes(minutes)) {
        writeStorage(STORAGE_KEYS.AGENT_FOCUS_PRESET, { minutes, ts: Date.now() });
      }
      wx.switchTab({ url: "/pages/focus/focus" });
    }
  },

  copyText(e) {
    const text = e.currentTarget.dataset.text || "";
    if (!text) return;
    wx.setClipboardData({
      data: text,
      success() {
        wx.showToast({ title: "已复制", icon: "success" });
      },
    });
  },
});
