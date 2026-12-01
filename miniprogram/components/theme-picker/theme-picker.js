Component({
  properties: {
    visible: {
      type: Boolean,
      value: false,
    },
    current: {
      type: String,
      value: "ocean",
    },
    themes: {
      type: Array,
      value: [],
    },
    themeClass: {
      type: String,
      value: "theme-ocean",
    },
  },
  methods: {
    onMaskTap() {
      this.triggerEvent("close");
    },
    noop() {},
    onSelect(e) {
      const key = e.currentTarget.dataset.key;
      if (!key) return;
      this.triggerEvent("select", { key });
    },
  },
});
