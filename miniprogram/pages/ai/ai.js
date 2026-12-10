const auth = require("../../utils/auth");
const api = require("../../utils/api");
const markdown = require("../../utils/markdown");
const themeUtil = require("../../utils/theme");
const ambient = require("../../utils/ambient");
const { STORAGE_KEYS, readStorage, writeStorage, removeStorage } = require("../../utils/config");
const validate = require("../../utils/validate");
const agentActions = require("../../utils/agent-actions");
const timerUtil = require("../../utils/timer");
const statsUtil = require("../../utils/stats");

const DEFAULT_SUGGESTIONS = ["今天先做什么", "帮我安排今晚", "新建一个复习计划", "设一个2小时专注计时"];
const DOC_SUGGESTIONS = ["总结这份文档的核心重点", "提炼考前复习要点与自测题", "根据这份文档建一个复习计划", "逐章梳理知识框架"];
const MAX_DOC_UPLOAD_BYTES = 10 * 1024 * 1024;

const AUDIT_TOOL_LABELS = {
  "tool:create_plan": "新建计划",
  "tool:add_plan_task": "追加任务",
  "tool:update_plan_task": "修改任务",
  "tool:toggle_plan_task": "勾选任务",
  "tool:add_todo": "新增待办",
  "tool:update_todo": "修改待办",
  "tool:toggle_todo": "勾选待办",
  "tool:add_course": "添加课程",
  "tool:prepare_focus": "专注预设",
  "tool:read_document": "读取文档",
  PLAN_ADJUST: "计划调整",
  TASK_CREATE: "新建任务",
  REMINDER: "提醒",
  ANALYSIS: "分析",
};

function formatAuditTime(iso) {
  if (!iso) return "";
  const raw = String(iso).trim();
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw}Z`;
  const ts = Date.parse(normalized);
  if (Number.isNaN(ts)) return "";
  const bj = new Date(ts + 8 * 3600000);
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`;
}

function mapAuditItem(item) {
  const status = item.status || "executed";
  const rawType = String(item.type || "");
  const isRejected = status === "rejected";
  const toolLabel = AUDIT_TOOL_LABELS[rawType] || (isRejected ? "安全拦截" : "智能操作");
  return {
    id: item.id,
    status,
    isExecuted: status === "executed",
    isRejected,
    toolLabel,
    statusText: isRejected ? "已拦截" : "已执行",
    reason: item.reason || toolLabel,
    timeText: formatAuditTime(item.createdAt),
  };
}

function filterAuditItems(items, filterKey) {
  if (filterKey === "executed") return items.filter((i) => i.isExecuted);
  if (filterKey === "rejected") return items.filter((i) => i.isRejected);
  return items;
}

function inferDocExt(filename) {
  const m = /\.([a-z0-9]+)$/i.exec(String(filename || "").trim());
  return m ? m[1].toUpperCase() : "DOC";
}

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

function formatBeijingClock(nowMs) {
  const ts = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const bj = new Date(ts + 8 * 3600000);
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`;
}

function buildContextSummary(ctx) {
  const clockPrefix = `当前时间（北京时间）：${formatBeijingClock(Date.now())}。`;
  if (!ctx) return clockPrefix;
  const today = ctx.today || {};
  const courses = today.courses || [];
  const courseStr = courses.length
    ? courses.map((c) => `${c.courseName}(${c.startTime}-${c.endTime})`).join("、")
    : "今天没有课程";
  const pending = today.pendingTasks || [];
  const pendingStr = pending.length ? pending.map((t) => t.title).join("、") : "暂无待办";
  return `${clockPrefix}今天是 ${ctx.date || ""} 周${ctx.weekday || ""}。${courseStr}。待办：${pendingStr}。今日已完成 ${today.completedCount || 0} 项，专注 ${today.focusMinutes || 0} 分钟。`;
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
    attachedDoc: null,
    uploadingDoc: false,
    showDocPicker: false,
    userDocs: [],
    loadingDocs: false,
    showDocReader: false,
    loadingDocContent: false,
    readingDoc: null,
    readingDocBlocks: [],
    showAuditDrawer: false,
    loadingAudit: false,
    auditFilter: "all",
    auditItems: [],
    filteredAuditItems: [],
    auditStats: { total: 0, executed: 0, rejected: 0 },
  },

  onLoad() {
    themeUtil.applyTheme(this);
  },

  onShow() {
    themeUtil.applyTheme(this);
    this.setData({ pageActive: true, pageReady: true });
    if (!auth.ensureLoggedIn()) return;
    const pendingPanel = readStorage(STORAGE_KEYS.AI_OPEN_PANEL);
    const pendingPrompt = readStorage(STORAGE_KEYS.AI_PENDING_PROMPT);
    const pendingAttachDoc = readStorage(STORAGE_KEYS.AI_ATTACH_DOC);
    if (pendingPanel) removeStorage(STORAGE_KEYS.AI_OPEN_PANEL);
    if (pendingPrompt) removeStorage(STORAGE_KEYS.AI_PENDING_PROMPT);
    if (pendingAttachDoc) removeStorage(STORAGE_KEYS.AI_ATTACH_DOC);

    this.loadInitial().then(() => {
      if (pendingAttachDoc && pendingAttachDoc.id) {
        const title = pendingAttachDoc.title || "学习文档";
        this.setData({
          showDocPicker: false,
          showDocReader: false,
          showAuditDrawer: false,
          attachedDoc: {
            id: pendingAttachDoc.id,
            title,
            sourceType: pendingAttachDoc.sourceType || "DOC",
            charCount: Number(pendingAttachDoc.charCount) || 0,
            pageCount: null,
          },
          inputText:
            this.data.inputText ||
            `请帮我总结《${title}》的核心重点，并给出可执行的复习建议`,
          suggestions: DOC_SUGGESTIONS,
        });
        wx.showToast({ title: "已挂载文档，可直接发送提问", icon: "none" });
      } else if (pendingPanel === "docs") {
        this.openSavedDocsPicker();
      } else if (pendingPanel === "audit") {
        this.openAuditDrawer();
      } else if (pendingPrompt) {
        if (!this._sendingLock && !this.data.sending) {
          this.sendMessage(pendingPrompt);
        } else {
          this.setData({ inputText: pendingPrompt });
        }
      }
    });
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
        conversations,
      };
      if (!this.data.attachedDoc) {
        nextData.suggestions = ctx && ctx.suggestions && ctx.suggestions.length ? ctx.suggestions : DEFAULT_SUGGESTIONS;
      }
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
        if (!activeId) {
          const convDay = statsUtil.toBeijingDateKey(found.updatedAt || found.createdAt);
          const todayDay = statsUtil.toBeijingDateKey(Date.now());
          if (convDay && todayDay && convDay !== todayDay) {
            removeStorage(STORAGE_KEYS.CONVERSATION_ID);
            return;
          }
        }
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

    const studioContext = {
      kind: "companion",
      enableAgent: true,
      document: buildContextSummary(this.data.context),
    };
    if (this.data.attachedDoc && this.data.attachedDoc.id) {
      studioContext.documentId = this.data.attachedDoc.id;
    }

    const payload = {
      messages: nextHistory.slice(-8).map((m) => ({ role: m.role, content: m.content })),
      conversationId: this.data.conversationId || undefined,
      studioContext,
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
                const nextCtxData = { context: ctx };
                if (!this.data.attachedDoc) {
                  nextCtxData.suggestions = ctx.suggestions && ctx.suggestions.length ? ctx.suggestions : DEFAULT_SUGGESTIONS;
                }
                this.setData(nextCtxData);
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

  onOpenDocMenu() {
    if (this.data.sending || this.data.uploadingDoc) return;
    wx.showActionSheet({
      itemList: ["从微信聊天导入 Word / PDF / MD", "选择已导入的学习文档"],
      success: (res) => {
        if (res.tapIndex === 0) {
          this.chooseAndUploadDocument();
        } else if (res.tapIndex === 1) {
          this.openSavedDocsPicker();
        }
      },
    });
  },

  chooseAndUploadDocument() {
    if (typeof wx.chooseMessageFile !== "function") {
      wx.showToast({ title: "当前微信版本暂不支持选择聊天文件", icon: "none" });
      return;
    }
    wx.chooseMessageFile({
      count: 1,
      type: "file",
      extension: ["docx", "pdf", "md", "markdown", "txt"],
      success: (res) => {
        const file = res && res.tempFiles && res.tempFiles[0];
        if (!file || !file.path) return;
        if (typeof file.size === "number" && file.size > MAX_DOC_UPLOAD_BYTES) {
          wx.showToast({ title: "文件不能超过 10MB", icon: "none" });
          return;
        }
        this.setData({ uploadingDoc: true, errorMsg: "" });
        api
          .upload("/api/documents", file.path, {
            name: "file",
            formData: { filename: file.name || "学习文档" },
            timeout: 90000,
          })
          .then((data) => {
            const doc = (data && data.document) || {};
            const meta = (data && data.meta) || {};
            if (!doc.id) {
              throw new Error("文档解析失败，请重试");
            }
            const sourceType = (meta.sourceType || inferDocExt(file.name)).toUpperCase();
            const nextInput = this.data.inputText
              ? this.data.inputText
              : `请帮我总结《${doc.title}》的核心重点，并给出可执行的复习建议`;
            this.setData({
              uploadingDoc: false,
              showDocPicker: false,
              attachedDoc: {
                id: doc.id,
                title: doc.title || file.name || "未命名文档",
                sourceType,
                charCount: Number(meta.charCount) || 0,
                pageCount: meta.pageCount || null,
              },
              inputText: nextInput,
              suggestions: DOC_SUGGESTIONS,
            });
            wx.showToast({
              title: meta.charCount ? `已解析 ${meta.charCount} 字` : "文档已导入并挂载",
              icon: "success",
            });
          })
          .catch((err) => {
            this.setData({ uploadingDoc: false });
            wx.showToast({ title: (err && err.message) || "解析导入失败", icon: "none", duration: 2800 });
          });
      },
    });
  },

  openSavedDocsPicker() {
    this.setData({ showDocPicker: true, loadingDocs: true });
    api
      .get("/api/documents")
      .then((res) => {
        this.setData({
          userDocs: (res && res.documents) || [],
          loadingDocs: false,
        });
      })
      .catch((err) => {
        this.setData({ loadingDocs: false });
        wx.showToast({ title: (err && err.message) || "读取文档列表失败", icon: "none" });
      });
  },

  closeDocPicker() {
    this.setData({ showDocPicker: false });
  },

  selectSavedDoc(e) {
    const { id, title } = e.currentTarget.dataset || {};
    if (!id) return;
    this.setData({
      showDocPicker: false,
      attachedDoc: {
        id,
        title: title || "学习文档",
        sourceType: "DOC",
        charCount: 0,
        pageCount: null,
      },
      suggestions: DOC_SUGGESTIONS,
    });
    if (!this.data.inputText) {
      this.setData({ inputText: `请帮我分析文档《${title || "学习文档"}》的核心重点` });
    }
    wx.showToast({ title: "已挂载到当前对话", icon: "success" });
  },

  clearAttachedDoc() {
    const ctx = this.data.context;
    this.setData({
      attachedDoc: null,
      suggestions: ctx && ctx.suggestions && ctx.suggestions.length ? ctx.suggestions : DEFAULT_SUGGESTIONS,
    });
  },

  openDocReader(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    if (!id) return;
    this.setData({
      showDocReader: true,
      loadingDocContent: true,
      readingDoc: null,
      readingDocBlocks: [],
    });
    api
      .get(`/api/documents/${encodeURIComponent(id)}`)
      .then((res) => {
        const doc = (res && res.document) || {};
        const content = String(doc.content || "");
        this.setData({
          loadingDocContent: false,
          readingDoc: {
            id: doc.id,
            title: doc.title || "未命名文档",
            content,
            charCount: content.length,
          },
          readingDocBlocks: markdown.parseMarkdownBlocks(content || "（文档内容为空）"),
        });
      })
      .catch((err) => {
        this.setData({ loadingDocContent: false, showDocReader: false });
        wx.showToast({ title: (err && err.message) || "读取文档失败", icon: "none" });
      });
  },

  closeDocReader() {
    this.setData({ showDocReader: false });
  },

  copyReadingDoc() {
    const content = this.data.readingDoc && this.data.readingDoc.content;
    if (!content) return;
    wx.setClipboardData({
      data: content,
      success() {
        wx.showToast({ title: "已复制全文", icon: "success" });
      },
    });
  },

  askAiWithReadingDoc() {
    const doc = this.data.readingDoc;
    if (!doc || !doc.id) return;
    this.setData({
      showDocReader: false,
      showDocPicker: false,
      attachedDoc: {
        id: doc.id,
        title: doc.title,
        sourceType: "DOC",
        charCount: doc.charCount || 0,
        pageCount: null,
      },
      inputText: this.data.inputText || `请帮我总结《${doc.title}》的核心重点并梳理复习建议`,
      suggestions: DOC_SUGGESTIONS,
    });
    wx.showToast({ title: "已挂载，可点击发送提问", icon: "none" });
  },

  deleteSavedDoc(e) {
    const { id, title } = (e && e.currentTarget && e.currentTarget.dataset) || {};
    this._deletingDocIds = this._deletingDocIds || {};
    if (!id || this._deletingDocIds[id]) return;
    wx.showModal({
      title: "删除文档",
      content: `确定要删除「${title || "该文档"}」吗？删除后无法恢复。`,
      confirmColor: "#cf3a47",
      success: (res) => {
        if (!res.confirm || this._deletingDocIds[id]) return;
        this._deletingDocIds[id] = true;
        api
          .del(`/api/documents/${encodeURIComponent(id)}`)
          .then(() => {
            delete this._deletingDocIds[id];
            const nextDocs = (this.data.userDocs || []).filter((d) => d.id !== id);
            const patch = { userDocs: nextDocs };
            if (this.data.attachedDoc && this.data.attachedDoc.id === id) {
              patch.attachedDoc = null;
              const ctx = this.data.context;
              patch.suggestions = ctx && ctx.suggestions && ctx.suggestions.length ? ctx.suggestions : DEFAULT_SUGGESTIONS;
            }
            if (this.data.readingDoc && this.data.readingDoc.id === id) {
              patch.showDocReader = false;
              patch.readingDoc = null;
            }
            this.setData(patch);
            wx.showToast({ title: "文档已删除", icon: "success" });
          })
          .catch((err) => {
            delete this._deletingDocIds[id];
            wx.showToast({ title: (err && err.message) || "删除失败", icon: "none" });
          });
      },
    });
  },

  openAuditDrawer() {
    this.setData({ showAuditDrawer: true, loadingAudit: true });
    api
      .get("/api/agent/decisions?limit=60")
      .then((res) => {
        const rawList = (res && res.decisions) || [];
        const items = rawList.map(mapAuditItem);
        const stats = (res && res.stats) || {
          total: items.length,
          executed: items.filter((i) => i.isExecuted).length,
          rejected: items.filter((i) => i.isRejected).length,
        };
        const filterKey = this.data.auditFilter || "all";
        this.setData({
          loadingAudit: false,
          auditItems: items,
          filteredAuditItems: filterAuditItems(items, filterKey),
          auditStats: {
            total: Number(stats.total) || 0,
            executed: Number(stats.executed) || 0,
            rejected: Number(stats.rejected) || items.filter((i) => i.isRejected).length,
          },
        });
      })
      .catch((err) => {
        this.setData({ loadingAudit: false });
        wx.showToast({ title: (err && err.message) || "加载操作审计失败", icon: "none" });
      });
  },

  closeAuditDrawer() {
    this.setData({ showAuditDrawer: false });
  },

  onSelectAuditFilter(e) {
    const filterKey = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.filter) || "all";
    this.setData({
      auditFilter: filterKey,
      filteredAuditItems: filterAuditItems(this.data.auditItems || [], filterKey),
    });
  },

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
