Component({
  properties: {
    themeKey: {
      type: String,
      value: "ocean",
    },
    active: {
      type: Boolean,
      value: true,
      observer(val) {
        if (!val) {
          this.clearTimers();
          if (this.data.ripples.length || this.data.trails.length) {
            this.setData({ ripples: [], trails: [] });
          }
        }
      },
    },
    dense: {
      type: Boolean,
      value: false,
    },
    lightweight: {
      type: Boolean,
      value: false,
    },
  },

  data: {
    paused: false,
    ripples: [],
    trails: [],
  },

  lifetimes: {
    attached() {
      this._seq = 0;
      this._lastTrailAt = 0;
      this._timers = new Set();
    },

    detached() {
      this.clearTimers();
    },
  },

  methods: {
    clearTimers() {
      if (!this._timers) return;
      this._timers.forEach((id) => clearTimeout(id));
      this._timers.clear();
    },

    pauseNow() {
      if (!this.data.paused) {
        this.setData({ paused: true });
      }
    },

    resumeNow() {
      if (this.data.paused) {
        this.setData({ paused: false });
      }
    },

    /** 宁静同心双圈水波涟漪（纯 GPU CSS 动画，零原生 canvas 层渗透） */
    burst(x, y) {
      if (!this.data.active || this.data.paused) return;
      if (typeof x !== "number" || typeof y !== "number") return;
      const id = ++this._seq;
      const next = this.data.ripples.slice(-3);
      next.push({ id, x: Math.round(x), y: Math.round(y) });
      this.setData({ ripples: next });

      const tid = setTimeout(() => {
        if (this._timers) this._timers.delete(tid);
        const filtered = (this.data.ripples || []).filter((item) => item.id !== id);
        if (filtered.length !== (this.data.ripples || []).length) {
          this.setData({ ripples: filtered });
        }
      }, 900);
      if (this._timers) this._timers.add(tid);
    },

    /** 手指滑动产生克制柔光微尘（100ms 节流，低开销） */
    trail(x, y) {
      if (!this.data.active || this.data.paused) return;
      if (typeof x !== "number" || typeof y !== "number") return;
      const now = Date.now();
      if (now - this._lastTrailAt < 100) return;
      this._lastTrailAt = now;

      const id = ++this._seq;
      const next = this.data.trails.slice(-4);
      next.push({ id, x: Math.round(x), y: Math.round(y) });
      this.setData({ trails: next });

      const tid = setTimeout(() => {
        if (this._timers) this._timers.delete(tid);
        const filtered = (this.data.trails || []).filter((item) => item.id !== id);
        if (filtered.length !== (this.data.trails || []).length) {
          this.setData({ trails: filtered });
        }
      }, 680);
      if (this._timers) this._timers.add(tid);
    },
  },
});
