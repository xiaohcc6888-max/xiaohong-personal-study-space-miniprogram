const auth = require("../../utils/auth");
const api = require("../../utils/api");
const themeUtil = require("../../utils/theme");
const ambient = require("../../utils/ambient");
const validate = require("../../utils/validate");
const markdown = require("../../utils/markdown");
const { STORAGE_KEYS, readStorage, writeStorage, removeStorage } = require("../../utils/config");

const STATUS_LABELS = {
  active: "进行中",
  paused: "已暂停",
  completed: "已完成",
  archived: "已归档",
};

const MAX_DOC_UPLOAD_BYTES = 10 * 1024 * 1024;

function formatDocTime(iso) {
  if (!iso) return "";
  let raw = String(iso).trim().replace(" ", "T");
  raw = raw.replace(/(\.\d{3})\d+/, "$1");
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    raw = `${raw}Z`;
  }
  const ts = Date.parse(raw);
  if (Number.isNaN(ts)) return "";
  const bj = new Date(ts + 8 * 3600000);
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`;
}

function filterDocs(docs, query) {
  const list = Array.isArray(docs) ? docs : [];
  const q = String(query || "").trim().toLowerCase();
  if (!q) return list.slice();
  return list.filter((d) => String(d.title || "").toLowerCase().includes(q));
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

    activeTab: "plans",
    plans: [],
    loading: false,
    errorMsg: "",
    showCreateModal: false,
    showAiModal: false,
    submitting: false,
    modalError: "",
    manualForm: { name: "", goal: "", initialTasks: "" },
    aiForm: { name: "", goal: "", weeks: "4", hoursPerDay: "1.5", notes: "" },

    docs: [],
    filteredDocs: [],
    docQuery: "",
    loadingDocs: false,
    uploadingDoc: false,
    showDocReader: false,
    loadingDocContent: false,
    readingDoc: null,
    readingDocBlocks: [],
    showDocEditor: false,
    editingDocId: "",
    editingBaseUpdatedAt: "",
    savingDoc: false,
    docForm: { title: "", content: "" },
  },

  onLoad() {
    themeUtil.applyTheme(this);
  },

  onShow() {
    themeUtil.applyTheme(this);
    this.setData({ pageActive: true, pageReady: true });
    if (!auth.ensureLoggedIn()) return;

    const pendingTab = readStorage(STORAGE_KEYS.PLANS_OPEN_TAB);
    if (pendingTab) removeStorage(STORAGE_KEYS.PLANS_OPEN_TAB);

    const nextTab = pendingTab === "docs" || pendingTab === "plans" ? pendingTab : this.data.activeTab || "plans";
    if (nextTab !== this.data.activeTab) {
      this.setData({ activeTab: nextTab, errorMsg: "" });
    }

    if (nextTab === "docs") {
      this.loadDocs();
    } else {
      this.loadPlans();
    }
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

  onPullDownRefresh() {
    if (!auth.ensureLoggedIn()) {
      wx.stopPullDownRefresh();
      return;
    }
    const loader = this.data.activeTab === "docs" ? this.loadDocs() : this.loadPlans();
    loader.finally(() => wx.stopPullDownRefresh());
  },

  switchTab(e) {
    const tab = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.tab;
    if ((tab !== "plans" && tab !== "docs") || tab === this.data.activeTab) return;
    this.setData({ activeTab: tab, errorMsg: "" });
    if (tab === "docs") {
      this.loadDocs();
    } else {
      this.loadPlans();
    }
  },

  retryLoadCurrent() {
    if (this.data.activeTab === "docs") {
      this.loadDocs();
    } else {
      this.loadPlans();
    }
  },

  loadPlans() {
    this.setData({ loading: true, errorMsg: "" });
    return api
      .get("/api/plans")
      .then((res) => {
        const list = ((res && res.plans) || []).map((p) =>
          Object.assign({}, p, {
            statusLabel: STATUS_LABELS[p.status] || "进行中",
          }),
        );
        this.setData({ plans: list, loading: false });
      })
      .catch((err) => {
        this.setData({
          loading: false,
          errorMsg: (err && err.message) || "加载计划失败",
        });
      });
  },

  loadDocs() {
    this.setData({ loadingDocs: true, errorMsg: "" });
    return api
      .get("/api/documents")
      .then((res) => {
        const list = ((res && res.documents) || []).map((d) => ({
          id: d.id,
          title: d.title || "未命名文档",
          createdAt: d.createdAt || "",
          updatedAt: d.updatedAt || "",
          updatedLabel: formatDocTime(d.updatedAt || d.createdAt),
        }));
        this.setData({
          docs: list,
          filteredDocs: filterDocs(list, this.data.docQuery),
          loadingDocs: false,
        });
      })
      .catch((err) => {
        this.setData({
          loadingDocs: false,
          errorMsg: (err && err.message) || "加载文档失败",
        });
      });
  },

  onDocSearchInput(e) {
    const val = (e && e.detail && e.detail.value) || "";
    this.setData({
      docQuery: val,
      filteredDocs: filterDocs(this.data.docs, val),
    });
  },

  clearDocSearch() {
    this.setData({
      docQuery: "",
      filteredDocs: this.data.docs.slice(),
    });
  },

  chooseAndUploadDocument() {
    if (this.data.uploadingDoc) return;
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
            this.setData({ uploadingDoc: false });
            wx.showToast({
              title: meta.charCount ? `已导入并解析 ${meta.charCount} 字` : "文档已导入",
              icon: "success",
            });
            this.loadDocs();
            this.openDocReaderById(doc.id);
          })
          .catch((err) => {
            this.setData({ uploadingDoc: false });
            wx.showToast({ title: (err && err.message) || "解析导入失败", icon: "none", duration: 2800 });
          });
      },
    });
  },

  openDocReader(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    if (!id) return;
    this.openDocReaderById(id);
  },

  openDocReaderById(id) {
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
            updatedAt: doc.updatedAt || "",
            updatedLabel: formatDocTime(doc.updatedAt || doc.createdAt),
            readOnly: Boolean(res && res.readOnly),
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

  openNewDocModal() {
    this.setData({
      showDocEditor: true,
      showDocReader: false,
      showCreateModal: false,
      showAiModal: false,
      editingDocId: "",
      editingBaseUpdatedAt: "",
      modalError: "",
      docForm: { title: "", content: "" },
    });
  },

  openEditDocFromReader() {
    const doc = this.data.readingDoc;
    if (!doc || !doc.id) return;
    if (doc.readOnly) {
      wx.showToast({ title: "索引文档暂不支持编辑", icon: "none" });
      return;
    }
    this.setData({
      showDocReader: false,
      showDocEditor: true,
      editingDocId: doc.id,
      editingBaseUpdatedAt: doc.updatedAt || "",
      modalError: "",
      docForm: { title: doc.title || "", content: doc.content || "" },
    });
  },

  openEditDocFromList(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    if (!id) return;
    wx.showLoading({ title: "加载文档…" });
    api
      .get(`/api/documents/${encodeURIComponent(id)}`)
      .then((res) => {
        wx.hideLoading();
        if (res && res.readOnly) {
          wx.showToast({ title: "索引文档暂不支持编辑", icon: "none" });
          return;
        }
        const doc = (res && res.document) || {};
        this.setData({
          showDocEditor: true,
          showDocReader: false,
          editingDocId: doc.id || id,
          editingBaseUpdatedAt: doc.updatedAt || "",
          modalError: "",
          docForm: { title: doc.title || "", content: doc.content || "" },
        });
      })
      .catch((err) => {
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || "加载文档失败", icon: "none" });
      });
  },

  onInsertMdSnippet(e) {
    const snippet = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.snippet) || "";
    if (!snippet) return;
    const current = String((this.data.docForm && this.data.docForm.content) || "");
    const prefix = current && !current.endsWith("\n") ? "\n" : "";
    this.setData({
      "docForm.content": `${current}${prefix}${snippet}`,
      modalError: "",
    });
  },

  onSaveDoc() {
    if (this._savingDocLock || this.data.savingDoc) return;
    const validErr = validate.validateDocumentForm(this.data.docForm);
    if (validErr) {
      this.setData({ modalError: validErr });
      return;
    }
    const cleanTitle = String(this.data.docForm.title || "").trim();
    const content = String(this.data.docForm.content || "");
    const editingId = this.data.editingDocId;
    const baseUpdatedAt = this.data.editingBaseUpdatedAt;

    this._savingDocLock = true;
    this.setData({ savingDoc: true, modalError: "" });

    const req = editingId
      ? api.patch(`/api/documents/${encodeURIComponent(editingId)}`, {
          title: cleanTitle,
          content,
          baseUpdatedAt: baseUpdatedAt || undefined,
        })
      : api.post("/api/documents", {
          title: cleanTitle,
          content,
        });

    req
      .then(() => {
        this._savingDocLock = false;
        this.setData({
          savingDoc: false,
          showDocEditor: false,
          editingDocId: "",
          editingBaseUpdatedAt: "",
        });
        wx.showToast({ title: editingId ? "已保存修改" : "文档已创建", icon: "success" });
        this.loadDocs();
      })
      .catch((err) => {
        this._savingDocLock = false;
        this.setData({
          savingDoc: false,
          modalError: (err && err.message) || "保存文档失败",
        });
      });
  },

  deleteDoc(e) {
    const { id, title } = (e && e.currentTarget && e.currentTarget.dataset) || {};
    this._deletingDocIds = this._deletingDocIds || {};
    if (!id || this._deletingDocIds[id]) return;
    wx.showModal({
      title: "删除文档",
      content: `确定永久删除《${title || "该文档"}》吗？此操作不可恢复。`,
      confirmColor: "#cf3a47",
      success: (res) => {
        if (!res.confirm) return;
        this._deletingDocIds[id] = true;
        api
          .del(`/api/documents/${encodeURIComponent(id)}`)
          .then(() => {
            delete this._deletingDocIds[id];
            const nextDocs = (this.data.docs || []).filter((d) => d.id !== id);
            const patch = {
              docs: nextDocs,
              filteredDocs: filterDocs(nextDocs, this.data.docQuery),
            };
            if (this.data.readingDoc && this.data.readingDoc.id === id) {
              patch.showDocReader = false;
              patch.readingDoc = null;
              patch.readingDocBlocks = [];
            }
            this.setData(patch);
            wx.showToast({ title: "已删除", icon: "success" });
          })
          .catch((err) => {
            delete this._deletingDocIds[id];
            wx.showToast({ title: (err && err.message) || "删除失败", icon: "none" });
          });
      },
    });
  },

  askAiWithDoc(e) {
    const { id, title } = (e && e.currentTarget && e.currentTarget.dataset) || {};
    if (!id) return;
    writeStorage(STORAGE_KEYS.AI_ATTACH_DOC, {
      id,
      title: title || "学习文档",
      sourceType: "DOC",
      charCount: 0,
    });
    wx.switchTab({ url: "/pages/ai/ai" });
  },

  askAiWithReadingDoc() {
    const doc = this.data.readingDoc;
    if (!doc || !doc.id) return;
    writeStorage(STORAGE_KEYS.AI_ATTACH_DOC, {
      id: doc.id,
      title: doc.title || "学习文档",
      sourceType: "DOC",
      charCount: doc.charCount || 0,
    });
    this.setData({ showDocReader: false });
    wx.switchTab({ url: "/pages/ai/ai" });
  },

  openDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: `/pages/plan-detail/plan-detail?id=${encodeURIComponent(id)}` });
  },

  openCreateModal() {
    this.setData({
      showCreateModal: true,
      showAiModal: false,
      modalError: "",
      manualForm: { name: "", goal: "", initialTasks: "" },
    });
  },

  openAiModal() {
    this.setData({
      showAiModal: true,
      showCreateModal: false,
      modalError: "",
      aiForm: { name: "", goal: "", weeks: "4", hoursPerDay: "1.5", notes: "" },
    });
  },

  closeModals() {
    if (this.data.submitting || this.data.savingDoc) return;
    this.setData({
      showCreateModal: false,
      showAiModal: false,
      showDocEditor: false,
      showDocReader: false,
      modalError: "",
    });
  },

  noop() {},

  onFormInput(e) {
    const { form, field } = e.currentTarget.dataset;
    this.setData({ [`${form}.${field}`]: e.detail.value, modalError: "" });
  },

  onCreateManual() {
    if (this._submittingPlanLock || this.data.submitting) return;
    const validErr = validate.validatePlanManual(this.data.manualForm);
    if (validErr) {
      this.setData({ modalError: validErr });
      return;
    }
    const { name, goal, initialTasks } = this.data.manualForm;
    const cleanName = String(name || "").trim();
    const taskLines = String(initialTasks || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `- [ ] ${line}`)
      .join("\n");

    const document = `# ${cleanName}\n\n## 目标\n${String(goal || "").trim() || "填写学习目标"}\n\n## 计划说明\n\n## 学习指导\n\n## 任务安排\n${taskLines ? taskLines + "\n" : ""}`;

    this._submittingPlanLock = true;
    this.setData({ submitting: true, modalError: "" });
    api
      .post("/api/plans", {
        name: cleanName,
        goal: String(goal || "").trim(),
        document,
      })
      .then((res) => {
        this._submittingPlanLock = false;
        this.setData({ submitting: false, showCreateModal: false });
        wx.showToast({ title: "计划已创建", icon: "success" });
        const createdId = res && res.plan && res.plan.id;
        if (createdId) {
          wx.navigateTo({ url: `/pages/plan-detail/plan-detail?id=${encodeURIComponent(createdId)}` });
        } else {
          this.loadPlans();
        }
      })
      .catch((err) => {
        this._submittingPlanLock = false;
        this.setData({
          submitting: false,
          modalError: (err && err.message) || "创建计划失败",
        });
      });
  },

  onGenerateAiPlan() {
    if (this._submittingPlanLock || this.data.submitting) return;
    const validErr = validate.validatePlanAi(this.data.aiForm);
    if (validErr) {
      this.setData({ modalError: validErr });
      return;
    }
    const { name, goal, weeks, hoursPerDay, notes } = this.data.aiForm;
    const cleanName = String(name || "").trim();
    const cleanGoal = String(goal || "").trim();
    const weeksNum = Number(String(weeks).trim());
    const hoursNum = Number(String(hoursPerDay).trim());

    this._submittingPlanLock = true;
    this.setData({ submitting: true, modalError: "" });
    api
      .post(
        "/api/plans/ai",
        {
          name: cleanName,
          goal: cleanGoal,
          weeks: weeksNum,
          hoursPerDay: hoursNum,
          notes: String(notes || "").trim() || undefined,
        },
        { timeout: 65000 },
      )
      .then((res) => {
        this._submittingPlanLock = false;
        this.setData({ submitting: false, showAiModal: false });
        wx.showToast({ title: "AI 计划已生成", icon: "success" });
        const createdId = res && res.plan && res.plan.id;
        if (createdId) {
          wx.navigateTo({ url: `/pages/plan-detail/plan-detail?id=${encodeURIComponent(createdId)}` });
        } else {
          this.loadPlans();
        }
      })
      .catch((err) => {
        this._submittingPlanLock = false;
        this.setData({
          submitting: false,
          modalError: (err && err.message) || "AI 生成计划失败，请稍后重试",
        });
      });
  },
});
