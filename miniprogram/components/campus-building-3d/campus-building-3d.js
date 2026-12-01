const {
  BOXES,
  CAMERA_PRESETS,
  THEME_SCENERY,
  GROVE_SPOTS,
} = require("../../utils/campus-model-data");

const PERIOD_LABELS = {
  dawn: "晨光熹微",
  day: "晴昼朗朗",
  dusk: "暮色温柔",
  night: "华灯静夜",
};

function hexToRgb(hex) {
  const clean = String(hex || "#000000").replace("#", "");
  const num = parseInt(clean.length === 3 ? clean.replace(/(.)/g, "$1$1") : clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function mixRgb(c1, c2, t) {
  const k = clamp(t, 0, 1);
  return [
    Math.round(c1[0] + (c2[0] - c1[0]) * k),
    Math.round(c1[1] + (c2[1] - c1[1]) * k),
    Math.round(c1[2] + (c2[2] - c1[2]) * k),
  ];
}

function rgbStr(c, shade = 1) {
  const r = clamp(Math.round(c[0] * shade), 0, 255);
  const g = clamp(Math.round(c[1] * shade), 0, 255);
  const b = clamp(Math.round(c[2] * shade), 0, 255);
  return `rgb(${r},${g},${b})`;
}

function rgbaStr(c, a) {
  return `rgba(${clamp(Math.round(c[0]), 0, 255)},${clamp(Math.round(c[1]), 0, 255)},${clamp(Math.round(c[2]), 0, 255)},${clamp(a, 0, 1).toFixed(3)})`;
}

// 预生成轻量化夜间星点与两层折面远山模板（贴近网页端 cover.html 建筑山峦轮廓）
const STARS = Array.from({ length: 56 }, (_, i) => ({
  u: ((i * 73 + 19) % 100) / 100,
  v: ((i * 41 + 7) % 48) / 100,
  r: 0.65 + (i % 3) * 0.42,
  phase: i * 0.87,
}));

const MOUNTAIN_PEAKS = [
  // 后层更高远山
  [
    { u: -0.05, w: 0.28, h: 0.145 },
    { u: 0.17, w: 0.30, h: 0.175 },
    { u: 0.42, w: 0.34, h: 0.155 },
    { u: 0.68, w: 0.30, h: 0.185 },
    { u: 0.94, w: 0.28, h: 0.15 },
  ],
  // 前层柔和近山
  [
    { u: 0.06, w: 0.26, h: 0.095 },
    { u: 0.29, w: 0.28, h: 0.115 },
    { u: 0.56, w: 0.32, h: 0.092 },
    { u: 0.82, w: 0.28, h: 0.122 },
    { u: 1.04, w: 0.24, h: 0.088 },
  ],
];

// 南广场 6 盏路灯柱世界坐标 [x, z]
const PLAZA_LAMPS = [
  [-56, 46],
  [-12, 46],
  [36, 46],
  [-56, 74],
  [-12, 74],
  [36, 74],
];

// 每个 box 的 6 个面局部索引与外法线
const FACE_DEFS = [
  { idx: [4, 5, 6, 7], n: [0, 0, 1], axis: "z" },   // +Z front
  { idx: [1, 0, 3, 2], n: [0, 0, -1], axis: "z" },  // -Z back
  { idx: [5, 1, 2, 6], n: [1, 0, 0], axis: "x" },   // +X right
  { idx: [0, 4, 7, 3], n: [-1, 0, 0], axis: "x" },  // -X left
  { idx: [3, 2, 6, 7], n: [0, 1, 0], axis: "y" },   // +Y top
  { idx: [0, 1, 5, 4], n: [0, -1, 0], axis: "y" },  // -Y bottom
];

// 预先计算各体量各楼层的悬挑楼板中心，用于确定夜间灯带所属外墙法线
const SLAB_CENTERS = {};
for (let i = 0; i < BOXES.length; i += 1) {
  const b = BOXES[i];
  if (b[0] === 1) {
    SLAB_CENTERS[`${b[7]}|${b[8]}`] = { x: b[1], z: b[3] };
  }
}

// 启动时预计算所有建筑体块的静态几何包围盒与持久化顶点槽位，并按“场地 + 四大建筑体量/楼层”分桶
const SITE_BOXES = [];
const VOLUME_BUCKETS = [new Map(), new Map(), new Map(), new Map()];

for (let i = 0; i < BOXES.length; i += 1) {
  const b = BOXES[i];
  const matIdx = b[0];
  const px = b[1];
  const py = b[2];
  const pz = b[3];
  const hx = b[4] * 0.5;
  const hy = b[5] * 0.5;
  const hz = b[6] * 0.5;
  const groupIdx = b[7];
  const floor = b[8];
  const isAlongZ = b[4] < b[6];

  let lightNormal = [0, 0, 1];
  if (matIdx === 5) {
    const slabCenter = SLAB_CENTERS[`${groupIdx}|${floor}`] || { x: px, z: pz };
    if (isAlongZ) {
      lightNormal = [px < slabCenter.x ? -1 : 1, 0, 0];
    } else {
      lightNormal = [0, 0, pz < slabCenter.z ? -1 : 1];
    }
  }

  const boxObj = {
    matIdx,
    px,
    py,
    pz,
    hx,
    hy,
    hz,
    groupIdx,
    floor,
    isSiteFloor: groupIdx === 4 && floor < 0,
    isLight: matIdx === 5,
    isAlongZ,
    lightNormal,
    corners: [
      [px - hx, py - hy, pz - hz],
      [px + hx, py - hy, pz - hz],
      [px + hx, py + hy, pz - hz],
      [px - hx, py + hy, pz - hz],
      [px - hx, py - hy, pz + hz],
      [px + hx, py - hy, pz + hz],
      [px + hx, py + hy, pz + hz],
      [px - hx, py + hy, pz + hz],
    ],
    proj: Array.from({ length: 8 }, () => ({ x: 0, y: 0, z: 0, ok: false })),
  };

  if (boxObj.isSiteFloor) {
    SITE_BOXES.push(boxObj);
    continue;
  }

  const bucket = VOLUME_BUCKETS[groupIdx];
  if (!bucket) continue;
  let layer = bucket.get(floor);
  if (!layer) {
    layer = { floor, interiors: [], slabs: [], lights: [], roofs: [] };
    bucket.set(floor, layer);
  }
  if (matIdx === 0) layer.interiors.push(boxObj);
  else if (matIdx === 1) layer.slabs.push(boxObj);
  else if (matIdx === 5) layer.lights.push(boxObj);
  else layer.roofs.push(boxObj);
}

const SORTED_VOLUME_FLOORS = VOLUME_BUCKETS.map((bucket) =>
  Array.from(bucket.values()).sort((a, b) => a.floor - b.floor),
);

// 预先计算 4 大建筑体量的 XZ 平面包围盒，用于 360° 精准判断林木/路灯/花坛是否被体量遮挡
const VOLUME_BOUNDS = [0, 1, 2, 3].map(() => ({
  minX: Infinity,
  maxX: -Infinity,
  minZ: Infinity,
  maxZ: -Infinity,
}));
for (let i = 0; i < BOXES.length; i += 1) {
  const b = BOXES[i];
  const g = b[7];
  if (g < 0 || g > 3) continue;
  const vb = VOLUME_BOUNDS[g];
  const hx = b[4] * 0.5;
  const hz = b[6] * 0.5;
  if (b[1] - hx < vb.minX) vb.minX = b[1] - hx;
  if (b[1] + hx > vb.maxX) vb.maxX = b[1] + hx;
  if (b[3] - hz < vb.minZ) vb.minZ = b[3] - hz;
  if (b[3] + hz > vb.maxZ) vb.maxZ = b[3] + hz;
}

function segmentHitsBoxXZ(ax, az, bx, bz, box, pad) {
  let tmin = 0;
  let tmax = 1;
  const dx = bx - ax;
  const dz = bz - az;
  const xMin = box.minX - pad;
  const xMax = box.maxX + pad;
  const zMin = box.minZ - pad;
  const zMax = box.maxZ + pad;

  if (Math.abs(dx) < 1e-6) {
    if (ax < xMin || ax > xMax) return false;
  } else {
    let t1 = (xMin - ax) / dx;
    let t2 = (xMax - ax) / dx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return false;
  }

  if (Math.abs(dz) < 1e-6) {
    if (az < zMin || az > zMax) return false;
  } else {
    let t1 = (zMin - az) / dz;
    let t2 = (zMax - az) / dz;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return false;
  }

  return tmin < 0.999 && tmax > 0.001;
}

function getPropSlot(ex, ez, px, pz, pad, volumeOrder) {
  for (let k = 0; k < volumeOrder.length; k += 1) {
    if (segmentHitsBoxXZ(ex, ez, px, pz, VOLUME_BOUNDS[volumeOrder[k]], pad)) {
      return k;
    }
  }
  return 4;
}

const LIGHT_CENTER_SLOT = { x: 0, y: 0, z: 0, ok: false };

/**
 * 依据相机世界坐标确定 4 个建筑体量由远及近的绘制顺序，彻底消除跨楼层错层遮挡穿模：
 * 0: left 行政主楼，1: right 东侧副楼，2: link 中庭连廊，3: wing 沿街裙房
 */
function getVolumeOrder(ex, ez) {
  if (ez >= -13 && Math.abs(ex) < 22) {
    return [2, 3, 0, 1];
  }
  if (ex >= 0) {
    return [0, 2, 1, 3];
  }
  return [3, 1, 2, 0];
}

Component({
  properties: {
    themeKey: {
      type: String,
      value: "ocean",
      observer() {
        this._dirty = true;
      },
    },
    period: {
      type: String,
      value: "day",
      observer(val) {
        this.setData({ periodLabel: PERIOD_LABELS[val] || "晴昼朗朗" });
        this._dirty = true;
      },
    },
    active: {
      type: Boolean,
      value: true,
      observer(val) {
        if (val && !this.data.masked && !this.data.showPhoto) this.scheduleInitCanvas();
        else this.teardownCanvas();
      },
    },
    masked: {
      type: Boolean,
      value: false,
      observer(val) {
        if (val) this.teardownCanvas();
        else if (this.data.active && !this.data.showPhoto) this.scheduleInitCanvas();
      },
    },
  },

  data: {
    presets: CAMERA_PRESETS.map((p) => ({ key: p.key, label: p.label })),
    activePreset: "overview",
    periodLabel: "晴昼朗朗",
    paused: false,
    showPhoto: false,
    interacted: false,
  },

  lifetimes: {
    attached() {
      this._yaw = CAMERA_PRESETS[0].yaw;
      this._pitch = CAMERA_PRESETS[0].pitch;
      this._dist = CAMERA_PRESETS[0].dist;
      this._target = CAMERA_PRESETS[0].target.slice();

      this._velYaw = 0;
      this._velPitch = 0;
      this._introT = 0;
      this._introDone = false;
      this._anim = null;
      this._time = 0;
      this._dirty = true;
      this._forcePaused = false;
      this._hasMountedOnce = false;
      this._initSeq = 0;
      this._initTimer = null;
      this._rafId = null;
      this._canvas = null;
      this._ctx = null;
      this._width = 340;
      this._height = 220;
      this._lastTouch = null;
      this._lastPinch = 0;
    },

    ready() {
      if (this.data.active && !this.data.masked && !this.data.showPhoto) {
        this.scheduleInitCanvas();
      }
    },

    detached() {
      this._forcePaused = true;
      if (this._initTimer) {
        clearTimeout(this._initTimer);
        this._initTimer = null;
      }
      this.teardownCanvas();
    },
  },

  methods: {
    teardownCanvas() {
      this._initSeq += 1;
      if (this._initTimer) {
        clearTimeout(this._initTimer);
        this._initTimer = null;
      }
      this.stopLoop();
      if (this._ctx) {
        try {
          this._ctx.clearRect(0, 0, this._width || 600, this._height || 400);
        } catch (_) {}
      }
      this._canvas = null;
      this._ctx = null;
    },

    scheduleInitCanvas(delayMs) {
      if (!this.data.active || this.data.masked || this.data.showPhoto) return;
      this._initSeq += 1;
      const seq = this._initSeq;
      if (this._initTimer) {
        clearTimeout(this._initTimer);
        this._initTimer = null;
      }
      const run = () => {
        if (seq !== this._initSeq) return;
        this.initCanvas(seq, 0);
      };
      if (delayMs && delayMs > 0) {
        this._initTimer = setTimeout(run, delayMs);
      } else if (typeof wx !== "undefined" && typeof wx.nextTick === "function") {
        wx.nextTick(run);
      } else {
        this._initTimer = setTimeout(run, 30);
      }
    },

    initCanvas(expectedSeq, attempt) {
      if (expectedSeq && expectedSeq !== this._initSeq) return;
      if (!this.data.active || this.data.masked || this.data.showPhoto) return;
      const query = this.createSelectorQuery();
      query
        .select("#campus3d")
        .fields({ node: true, size: true })
        .exec((res) => {
          if (expectedSeq && expectedSeq !== this._initSeq) return;
          if (!this.data.active || this.data.masked || this.data.showPhoto) return;
          const item = res && res[0];
          if (!item || !item.node || !item.width || !item.height) {
            if ((attempt || 0) < 3) {
              this._initTimer = setTimeout(() => {
                this.initCanvas(expectedSeq, (attempt || 0) + 1);
              }, 60);
            }
            return;
          }
          const canvas = item.node;
          const ctx = canvas.getContext("2d");
          if (!ctx) return;
          const win = typeof wx !== "undefined" && wx.getWindowInfo ? wx.getWindowInfo() : null;
          const dpr = Math.min((win && win.pixelRatio) || 2, 2);
          canvas.width = Math.round(item.width * dpr);
          canvas.height = Math.round(item.height * dpr);
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          this._canvas = canvas;
          this._ctx = ctx;
          this._width = item.width;
          this._height = item.height;
          this._dirty = true;
          if (this._hasMountedOnce) {
            this._introDone = true;
          } else {
            this._hasMountedOnce = true;
          }
          if (!this._forcePaused) this.startLoop();
          else this.renderScene();
        });
    },

    pauseNow() {
      this._forcePaused = true;
      this.stopLoop();
    },

    resumeNow() {
      this._forcePaused = false;
      this._dirty = true;
      if (!this.data.active || this.data.masked || this.data.showPhoto) return;
      if (this._canvas) this.startLoop();
      else if (!this._initTimer) this.scheduleInitCanvas();
    },

    startLoop() {
      if (this._rafId || !this._canvas || !this.data.active || this.data.masked || this._forcePaused) return;
      this._lastFrameMs = Date.now();
      this._lastDrawMs = 0;
      const step = () => {
        if (!this._canvas || !this.data.active || this.data.masked || this._forcePaused) {
          this._rafId = null;
          return;
        }
        const now = Date.now();
        if (this.data.showPhoto) {
          this._lastFrameMs = now;
          this._rafId = this._canvas.requestAnimationFrame(step);
          return;
        }
        const isActiveMotion =
          !this._introDone ||
          Boolean(this._anim) ||
          Boolean(this._lastTouch) ||
          Math.abs(this._velYaw) > 0.001 ||
          Math.abs(this._velPitch) > 0.001 ||
          this._dirty;
        const minInterval = isActiveMotion ? 20 : 45;
        if (this._lastDrawMs && now - this._lastDrawMs < minInterval) {
          this._rafId = this._canvas.requestAnimationFrame(step);
          return;
        }
        const dt = Math.min(0.06, Math.max(0.008, (now - this._lastFrameMs) / 1000));
        this._lastFrameMs = now;
        this._lastDrawMs = now;
        this._dirty = false;
        this.tickCamera(dt);
        this.renderScene();
        this._rafId = this._canvas.requestAnimationFrame(step);
      };
      this._rafId = this._canvas.requestAnimationFrame(step);
    },

    stopLoop() {
      if (this._rafId && this._canvas && typeof this._canvas.cancelAnimationFrame === "function") {
        this._canvas.cancelAnimationFrame(this._rafId);
      }
      this._rafId = null;
    },

    tickCamera(dt) {
      if (!this.data.paused) {
        this._time += dt;
      }

      // 1. 开场沉稳推进至双楼标准低角建筑透视
      if (!this._introDone) {
        this._introT = Math.min(1, this._introT + dt / 1.5);
        const t = this._introT;
        const ease = t * t * t * (t * (t * 6 - 15) + 10);
        const base = CAMERA_PRESETS[0];
        this._yaw = lerp(base.yaw + 0.18, base.yaw, ease);
        this._pitch = lerp(0.24, base.pitch, ease);
        this._dist = lerp(base.dist * 1.16, base.dist, ease);
        this._target = base.target.slice();
        if (t >= 1) this._introDone = true;
        return;
      }

      // 2. 预设视角平滑插值
      if (this._anim) {
        this._anim.t = Math.min(1, this._anim.t + dt / 0.72);
        const k = 1 - Math.pow(1 - this._anim.t, 3);
        this._yaw = lerp(this._anim.fromYaw, this._anim.toYaw, k);
        this._pitch = lerp(this._anim.fromPitch, this._anim.toPitch, k);
        this._dist = lerp(this._anim.fromDist, this._anim.toDist, k);
        this._target = [
          lerp(this._anim.fromTarget[0], this._anim.toTarget[0], k),
          lerp(this._anim.fromTarget[1], this._anim.toTarget[1], k),
          lerp(this._anim.fromTarget[2], this._anim.toTarget[2], k),
        ];
        if (this._anim.t >= 1) this._anim = null;
        return;
      }

      // 3. 松手角速度惯性衰减
      if (!this._lastTouch && (Math.abs(this._velYaw) > 0.0002 || Math.abs(this._velPitch) > 0.0002)) {
        this._yaw += this._velYaw;
        this._pitch = clamp(this._pitch + this._velPitch, 0.06, 0.52);
        this._velYaw *= 0.91;
        this._velPitch *= 0.91;
      } else if (!this.data.paused && !this._lastTouch) {
        // 4. 柔和微幅呼吸摆动 / 手动交互后轻柔环绕
        if (!this.data.interacted) {
          const base = CAMERA_PRESETS.find((p) => p.key === this.data.activePreset) || CAMERA_PRESETS[0];
          this._yaw = base.yaw + Math.sin(this._time * 0.36) * 0.08;
          this._pitch = base.pitch + Math.cos(this._time * 0.28) * 0.014;
        } else {
          this._yaw += dt * 0.09;
        }
      }
    },

    onTouchStart(e) {
      if (this.data.showPhoto) return;
      const touches = e.touches || [];
      this._introDone = true;
      this._anim = null;
      this._velYaw = 0;
      this._velPitch = 0;

      if (!this.data.interacted) {
        this.setData({ interacted: true });
      }

      if (touches.length === 1) {
        this._lastTouch = { x: touches[0].clientX, y: touches[0].clientY };
        this._lastPinch = 0;
      } else if (touches.length >= 2) {
        const dx = touches[0].clientX - touches[1].clientX;
        const dy = touches[0].clientY - touches[1].clientY;
        this._lastPinch = Math.hypot(dx, dy);
        this._lastTouch = null;
      }
    },

    onTouchMove(e) {
      if (this.data.showPhoto) return;
      const touches = e.touches || [];
      if (touches.length === 1 && this._lastTouch) {
        const dx = touches[0].clientX - this._lastTouch.x;
        const dy = touches[0].clientY - this._lastTouch.y;
        const dyaw = -dx * 0.009;
        const dpitch = dy * 0.0052;
        this._yaw += dyaw;
        this._pitch = clamp(this._pitch + dpitch, 0.06, 0.52);
        this._velYaw = dyaw * 0.65;
        this._velPitch = dpitch * 0.65;
        this._lastTouch = { x: touches[0].clientX, y: touches[0].clientY };
      } else if (touches.length >= 2 && this._lastPinch > 0) {
        const dx = touches[0].clientX - touches[1].clientX;
        const dy = touches[0].clientY - touches[1].clientY;
        const pinch = Math.hypot(dx, dy);
        const ratio = this._lastPinch / Math.max(pinch, 10);
        this._dist = clamp(this._dist * ratio, 110, 290);
        this._lastPinch = pinch;
      }
    },

    onTouchEnd(e) {
      const touches = e.touches || [];
      if (touches.length === 1) {
        this._lastTouch = { x: touches[0].clientX, y: touches[0].clientY };
        this._lastPinch = 0;
      } else {
        this._lastTouch = null;
        this._lastPinch = 0;
      }
    },

    onSelectPreset(e) {
      const key = e.currentTarget.dataset.key;
      const targetPreset = CAMERA_PRESETS.find((p) => p.key === key);
      if (!targetPreset) return;
      this._introDone = true;
      this._velYaw = 0;
      this._velPitch = 0;
      let toYaw = targetPreset.yaw;
      const diff = ((toYaw - this._yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      toYaw = this._yaw + diff;

      this._anim = {
        t: 0,
        fromYaw: this._yaw,
        fromPitch: this._pitch,
        fromDist: this._dist,
        fromTarget: this._target.slice(),
        toYaw,
        toPitch: targetPreset.pitch,
        toDist: targetPreset.dist,
        toTarget: targetPreset.target.slice(),
      };
      this.setData({ activePreset: key, paused: false, interacted: true });
    },

    onTogglePause() {
      this.setData({ paused: !this.data.paused });
    },

    onResetView() {
      const overview = CAMERA_PRESETS[0];
      this._introDone = true;
      this._velYaw = 0;
      this._velPitch = 0;
      const diff = ((overview.yaw - this._yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      this._anim = {
        t: 0,
        fromYaw: this._yaw,
        fromPitch: this._pitch,
        fromDist: this._dist,
        fromTarget: this._target.slice(),
        toYaw: this._yaw + diff,
        toPitch: overview.pitch,
        toDist: overview.dist,
        toTarget: overview.target.slice(),
      };
      this.setData({ activePreset: "overview", paused: false, interacted: false });
    },

    onTogglePhoto() {
      const next = !this.data.showPhoto;
      if (next) {
        this.teardownCanvas();
        this.setData({ showPhoto: true });
      } else {
        this.setData({ showPhoto: false }, () => {
          this.scheduleInitCanvas();
        });
      }
    },

    getLightingMix(th) {
      const period = this.data.period || "day";
      let morning = 0;
      let dusk = 0;
      let night = 0;
      let lamp = 0;

      if (period === "dawn") {
        morning = 0.85;
        night = 0.14;
        lamp = 0.28;
      } else if (period === "dusk") {
        dusk = 0.9;
        night = 0.34;
        lamp = 0.86;
      } else if (period === "night") {
        night = 1.0;
        lamp = 1.0;
      }

      if (th.forceDark) {
        night = Math.max(0.76, night);
        lamp = Math.max(0.86, lamp);
      }
      return { morning, dusk, night, lamp };
    },

    renderScene() {
      const ctx = this._ctx;
      if (!ctx) return;
      const W = this._width;
      const H = this._height;

      const themeKey = this.data.themeKey || "ocean";
      const th = THEME_SCENERY[themeKey] || THEME_SCENERY.ocean;
      const { morning, dusk, night, lamp } = this.getLightingMix(th);

      // ── 1. 天空与四时段色彩渐变 ──
      const thTop = hexToRgb(th.top);
      const thMid = hexToRgb(th.mid);
      const thBot = hexToRgb(th.bot);
      const mornTop = hexToRgb("#88bde6");
      const mornBot = hexToRgb("#fbe8d3");
      const duskTop = hexToRgb("#4d6496");
      const duskMid = hexToRgb("#c88e84");
      const duskBot = hexToRgb("#f2c7a8");
      const nightTop = th.forceDark ? thTop : hexToRgb("#0d1c36");
      const nightMid = th.forceDark ? thMid : hexToRgb("#183258");
      const nightBot = th.forceDark ? thBot : hexToRgb("#294b76");

      const topCol = mixRgb(
        mixRgb(mixRgb(thTop, mornTop, morning * 0.45 * (th.forceDark ? 0.3 : 1)), duskTop, dusk * 0.55),
        nightTop,
        th.forceDark ? 0.25 : night * 0.84,
      );
      const midCol = mixRgb(
        mixRgb(mixRgb(thMid, mornBot, morning * 0.28 * (th.forceDark ? 0.2 : 1)), duskMid, dusk * 0.52),
        nightMid,
        th.forceDark ? 0.25 : night * 0.84,
      );
      const botCol = mixRgb(
        mixRgb(mixRgb(thBot, mornBot, morning * 0.55 * (th.forceDark ? 0.25 : 1)), duskBot, dusk * 0.58),
        nightBot,
        th.forceDark ? 0.25 : night * 0.84,
      );

      // ── 2. 精确透视相机坐标系（fov=35°，低角度建筑构图） ──
      const aspect = W / Math.max(H, 1);
      const zoomOut = aspect < 1.38 ? Math.min(1.24, 1.38 / Math.max(aspect, 0.9)) : 1;
      const effDist = this._dist * zoomOut;
      const cp = Math.cos(this._pitch);
      const sp = Math.sin(this._pitch);
      const sy = Math.sin(this._yaw);
      const cyw = Math.cos(this._yaw);
      const tx = this._target[0];
      const ty = this._target[1];
      const tz = this._target[2];

      const ex = tx + effDist * cp * sy;
      const ey = ty + effDist * sp;
      const ez = tz + effDist * cp * cyw;

      let fx = tx - ex;
      let fy = ty - ey;
      let fz = tz - ez;
      const flen = Math.hypot(fx, fy, fz) || 1;
      fx /= flen;
      fy /= flen;
      fz /= flen;

      let rx = -fz;
      let rz = fx;
      const rlen = Math.hypot(rx, rz) || 1;
      rx /= rlen;
      rz /= rlen;

      const ux = -rz * fy;
      const uy = rz * fx - rx * fz;
      const uz = rx * fy;

      const fovRad = (35 * Math.PI) / 180;
      const focal = (H * 0.5) / Math.tan(fovRad * 0.5);

      const projectInto = (slot, px, py, pz) => {
        const dx = px - ex;
        const dy = py - ey;
        const dz = pz - ez;
        const cz = dx * fx + dy * fy + dz * fz;
        if (cz <= 2) {
          slot.ok = false;
          return false;
        }
        const cx = dx * rx + dz * rz;
        const cy = dx * ux + dy * uy + dz * uz;
        slot.x = W * 0.5 + (cx / cz) * focal;
        slot.y = H * 0.5 - (cy / cz) * focal;
        slot.z = cz;
        slot.ok = true;
        return true;
      };

      const project = (px, py, pz) => {
        const dx = px - ex;
        const dy = py - ey;
        const dz = pz - ez;
        const cz = dx * fx + dy * fy + dz * fz;
        if (cz <= 2) return null;
        const cx = dx * rx + dz * rz;
        const cy = dx * ux + dy * uy + dz * uz;
        return {
          x: W * 0.5 + (cx / cz) * focal,
          y: H * 0.5 - (cy / cz) * focal,
          z: cz,
        };
      };

      // 精确数学地平线高度（消除原 * 0.62 导致的视平线错位）
      const horizonY = H * 0.5 + (fy / Math.max(0.15, Math.hypot(fx, fz))) * focal;
      const clampedHorizon = clamp(horizonY, H * 0.14, H * 0.78);

      const skyGrad = ctx.createLinearGradient(0, 0, 0, Math.max(clampedHorizon + 12, H * 0.62));
      skyGrad.addColorStop(0, rgbStr(topCol));
      skyGrad.addColorStop(0.58, rgbStr(midCol));
      skyGrad.addColorStop(1, rgbStr(botCol));
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, W, clampedHorizon + 2);

      // 夜间繁星与极光帷幕
      if (night > 0.2) {
        for (let i = 0; i < STARS.length; i += 1) {
          const s = STARS[i];
          const tw = 0.45 + 0.55 * Math.sin(this._time * 1.4 + s.phase);
          ctx.fillStyle = `rgba(236, 245, 255, ${(tw * night * 0.8).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(s.u * W, s.v * Math.max(clampedHorizon, H * 0.55), s.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (th.aurora) {
        const sway = Math.sin(this._time * 0.45) * W * 0.05;
        const ag = ctx.createLinearGradient(W * 0.1 + sway, H * 0.04, W * 0.88 - sway, clampedHorizon * 0.85);
        ag.addColorStop(0, "rgba(110, 235, 198, 0)");
        ag.addColorStop(0.35, "rgba(110, 235, 198, 0.24)");
        ag.addColorStop(0.68, "rgba(155, 130, 225, 0.18)");
        ag.addColorStop(1, "rgba(110, 235, 198, 0)");
        ctx.fillStyle = ag;
        ctx.fillRect(0, 0, W, clampedHorizon);
      }

      // ── 3. 两层折面低多边形远山（贴合 cover.html 建筑背景山峦质感） ──
      const fogCol = mixRgb(botCol, midCol, 0.32);
      for (let layer = 0; layer < MOUNTAIN_PEAKS.length; layer += 1) {
        const peaks = MOUNTAIN_PEAKS[layer];
        const baseHill = hexToRgb(th.hill[layer === 0 ? 2 : 1]);
        const hillCol = mixRgb(mixRgb(baseHill, duskMid, dusk * 0.24), botCol, night * 0.48);
        const litCol = mixRgb(hillCol, [255, 255, 255], layer === 0 ? 0.12 : 0.08);
        const shadeCol = mixRgb(hillCol, [18, 30, 46], layer === 0 ? 0.1 : 0.15);
        const parallax = ((this._yaw * (layer === 0 ? 0.08 : 0.14)) % 1 + 1) % 1;
        const alpha = layer === 0 ? 0.52 : 0.72;
        const baseY = clampedHorizon + 2;

        for (let p = 0; p < peaks.length; p += 1) {
          const pk = peaks[p];
          let cx = ((pk.u - parallax + 1.2) % 1.2 - 0.1) * W;
          const halfW = pk.w * W * 0.5;
          const peakY = baseY - pk.h * H;

          // 左受光折面
          ctx.fillStyle = rgbaStr(litCol, alpha);
          ctx.beginPath();
          ctx.moveTo(cx - halfW, baseY);
          ctx.lineTo(cx, peakY);
          ctx.lineTo(cx + halfW * 0.06, baseY);
          ctx.closePath();
          ctx.fill();

          // 右背光折面
          ctx.fillStyle = rgbaStr(shadeCol, alpha);
          ctx.beginPath();
          ctx.moveTo(cx, peakY);
          ctx.lineTo(cx + halfW * 0.06, baseY);
          ctx.lineTo(cx + halfW, baseY);
          ctx.closePath();
          ctx.fill();
        }
      }

      // 地平线柔雾过渡带 + 无缝远景大地底板（消除广场悬浮切割感）
      const groundTopCol = mixRgb(mixRgb(botCol, hexToRgb(th.hill[0]), 0.34), [24, 38, 56], night * 0.72);
      const groundBotCol = mixRgb(groundTopCol, [22, 34, 48], 0.28 + night * 0.22);
      const groundGrad = ctx.createLinearGradient(0, clampedHorizon, 0, H);
      groundGrad.addColorStop(0, rgbStr(mixRgb(groundTopCol, fogCol, 0.38)));
      groundGrad.addColorStop(0.28, rgbStr(groundTopCol));
      groundGrad.addColorStop(1, rgbStr(groundBotCol));
      ctx.fillStyle = groundGrad;
      ctx.fillRect(0, clampedHorizon - 1, W, H - clampedHorizon + 2);

      if (th.lakeOp > 0.02) {
        const lakeCol = mixRgb(hexToRgb(th.lake), botCol, 0.3);
        const lakeGrad = ctx.createLinearGradient(0, clampedHorizon, 0, clampedHorizon + 30);
        lakeGrad.addColorStop(0, rgbaStr(lakeCol, th.lakeOp * 0.72));
        lakeGrad.addColorStop(1, rgbaStr(lakeCol, 0));
        ctx.fillStyle = lakeGrad;
        ctx.fillRect(0, clampedHorizon, W, 30);
      }

      // ── 4. 真实时段太阳方位与天光色板 ──
      const period = this.data.period || "day";
      let sunRaw = [-0.45, 0.80, 0.39];
      if (period === "dawn") sunRaw = [-0.80, 0.38, 0.46];
      else if (period === "dusk") sunRaw = [0.76, 0.30, 0.57];
      else if (period === "night") sunRaw = [-0.36, 0.64, 0.67];
      const sunLen = Math.hypot(sunRaw[0], sunRaw[1], sunRaw[2]) || 1;
      const sunDir = [sunRaw[0] / sunLen, sunRaw[1] / sunLen, sunRaw[2] / sunLen];

      const celestialPos = project(tx + sunDir[0] * 780, ty + sunDir[1] * 780, tz + sunDir[2] * 780);
      if (celestialPos && celestialPos.y < clampedHorizon + 22) {
        const sunRgb =
          period === "night"
            ? [218, 232, 255]
            : period === "dusk"
              ? [255, 198, 140]
              : period === "dawn"
                ? [255, 224, 178]
                : [255, 248, 228];
        const haloR = period === "night" ? 28 : 40;
        const haloGrad = ctx.createRadialGradient(
          celestialPos.x,
          celestialPos.y,
          2,
          celestialPos.x,
          celestialPos.y,
          haloR,
        );
        haloGrad.addColorStop(0, rgbaStr(sunRgb, period === "night" ? 0.52 : 0.68));
        haloGrad.addColorStop(0.35, rgbaStr(sunRgb, period === "night" ? 0.16 : 0.24));
        haloGrad.addColorStop(1, rgbaStr(sunRgb, 0));
        ctx.fillStyle = haloGrad;
        ctx.beginPath();
        ctx.arc(celestialPos.x, celestialPos.y, haloR, 0, Math.PI * 2);
        ctx.fill();
      }

      const viewDir = [-fx, -fy, -fz];

      const matStone = mixRgb(hexToRgb("#e4e0d4"), mornBot, morning * 0.16);
      const matSoffit = mixRgb(
        mixRgb(matStone, hexToRgb("#ffd9b8"), dusk * 0.22),
        hexToRgb("#8a9ab0"),
        night * 0.45,
      );
      const matRoof = mixRgb(hexToRgb("#8b9187"), hexToRgb("#465260"), night * 0.52);
      const matGlassBase = mixRgb(
        mixRgb(hexToRgb("#3d5b6d"), midCol, 0.26),
        hexToRgb("#ffc480"),
        lamp * 0.34,
      );
      const matPaving = mixRgb(
        mixRgb(hexToRgb("#aeb4b6"), groundTopCol, 0.28),
        hexToRgb("#3a4a5e"),
        night * 0.62,
      );
      const matLawn = mixRgb(
        mixRgb(hexToRgb(th.treeB), groundTopCol, 0.42),
        [24, 42, 46],
        night * 0.58,
      );

      const treeA = mixRgb(hexToRgb(th.treeA), [22, 42, 48], night * 0.48);
      const treeB = mixRgb(hexToRgb(th.treeB), [28, 52, 58], night * 0.48);
      const treeBlossom = mixRgb(hexToRgb(th.blossom), [98, 110, 146], night * 0.35);

      // 计算面颜色与明暗的纯助手（增强向阳/背阴立体对比，避免灰平）
      const buildBoxFaces = (b, sortTopLast) => {
        const { matIdx, px, py, pz, hx, hy, hz, corners, proj, isSiteFloor } = b;
        for (let c = 0; c < 8; c += 1) {
          const pt = corners[c];
          projectInto(proj[c], pt[0], pt[1], pt[2]);
        }

        const faces = [];
        for (let f = 0; f < FACE_DEFS.length; f += 1) {
          const fd = FACE_DEFS[f];
          if (fd.n[1] < -0.5) continue;

          const fcx = px + fd.n[0] * hx;
          const fcy = py + fd.n[1] * hy;
          const fcz = pz + fd.n[2] * hz;
          const toEyeX = ex - fcx;
          const toEyeY = ey - fcy;
          const toEyeZ = ez - fcz;
          if (fd.n[0] * toEyeX + fd.n[1] * toEyeY + fd.n[2] * toEyeZ <= 0) {
            continue;
          }

          const q0 = proj[fd.idx[0]];
          const q1 = proj[fd.idx[1]];
          const q2 = proj[fd.idx[2]];
          const q3 = proj[fd.idx[3]];
          if (!q0.ok || !q1.ok || !q2.ok || !q3.ok) continue;

          const avgZ = (q0.z + q1.z + q2.z + q3.z) * 0.25;
          const fogT = isSiteFloor ? 0 : clamp((avgZ - 210) / 340, 0, 0.36);
          const sunDot = clamp(
            fd.n[0] * sunDir[0] + fd.n[1] * sunDir[1] + fd.n[2] * sunDir[2],
            -0.6,
            1,
          );
          const viewDot = clamp(
            fd.n[0] * viewDir[0] + fd.n[1] * viewDir[1] + fd.n[2] * viewDir[2],
            0,
            1,
          );
          const plazaGlow = (dusk * 0.14 + night * 0.20) * (fd.n[2] > 0.5 ? 1 : 0.4);
          // 拉开受光面与背阴面反差，增强双楼体块立体感
          const shade = clamp(
            0.56 + (sunDot >= 0 ? 0.48 * sunDot : 0.14 * sunDot) + 0.08 * viewDot - 0.15 * night + plazaGlow,
            0.34,
            1.18,
          );

          let baseRgb;
          let strokeColor = "";
          let strokeW = 0.6;

          if (matIdx === 0) {
            baseRgb = [
              clamp(Math.round(matGlassBase[0] * shade * 0.90), 0, 255),
              clamp(Math.round(matGlassBase[1] * shade * 0.90), 0, 255),
              clamp(Math.round(matGlassBase[2] * shade * 0.90), 0, 255),
            ];
            let fogged = fogT > 0 ? mixRgb(baseRgb, fogCol, fogT) : baseRgb;
            if (fd.axis !== "y") {
              fogged = mixRgb(fogged, topCol, 0.12);
            }
            strokeColor = rgbaStr(mixRgb(fogged, [216, 234, 246], 0.34), 0.28);
            baseRgb = fogged;
          } else if (matIdx === 1) {
            const effShade = fd.n[1] > 0.5 ? shade * 1.1 : shade * 0.94;
            baseRgb = [
              clamp(Math.round(matSoffit[0] * effShade), 0, 255),
              clamp(Math.round(matSoffit[1] * effShade), 0, 255),
              clamp(Math.round(matSoffit[2] * effShade), 0, 255),
            ];
            if (fogT > 0) baseRgb = mixRgb(baseRgb, fogCol, fogT);
            strokeColor =
              fd.n[1] > 0.5
                ? rgbaStr(mixRgb(baseRgb, [255, 255, 255], 0.45), 0.42)
                : rgbaStr(mixRgb(baseRgb, [30, 44, 58], 0.25), 0.22);
            strokeW = fd.n[1] > 0.5 ? 0.85 : 0.55;
          } else if (matIdx === 2) {
            baseRgb = [
              clamp(Math.round(matRoof[0] * shade), 0, 255),
              clamp(Math.round(matRoof[1] * shade), 0, 255),
              clamp(Math.round(matRoof[2] * shade), 0, 255),
            ];
            if (fogT > 0) baseRgb = mixRgb(baseRgb, fogCol, fogT);
          } else if (matIdx === 3) {
            baseRgb = [
              clamp(Math.round(matPaving[0] * shade * 0.96), 0, 255),
              clamp(Math.round(matPaving[1] * shade * 0.96), 0, 255),
              clamp(Math.round(matPaving[2] * shade * 0.96), 0, 255),
            ];
            if (isSiteFloor) strokeColor = "";
          } else {
            baseRgb = [
              clamp(Math.round(matLawn[0] * shade), 0, 255),
              clamp(Math.round(matLawn[1] * shade), 0, 255),
              clamp(Math.round(matLawn[2] * shade), 0, 255),
            ];
            if (isSiteFloor) strokeColor = "";
          }

          faces.push({
            kind: "face",
            z: avgZ,
            isTop: fd.n[1] > 0.5 ? 1 : 0,
            q0,
            q1,
            q2,
            q3,
            fillColor: rgbStr(baseRgb),
            strokeColor,
            strokeW,
            isGlass: matIdx === 0 && fd.axis !== "y",
            lamp,
            night,
          });
        }

        if (sortTopLast) {
          faces.sort((a, b) => (a.isTop !== b.isTop ? a.isTop - b.isTop : b.z - a.z));
        } else {
          faces.sort((a, b) => b.z - a.z);
        }
        return faces;
      };

      // ── 5. 先绘地面广场与草坪（零硬边框，融合远景大地） ──
      const siteQueue = [];
      for (let i = 0; i < SITE_BOXES.length; i += 1) {
        const faces = buildBoxFaces(SITE_BOXES[i], false);
        for (let k = 0; k < faces.length; k += 1) siteQueue.push(faces[k]);
      }
      siteQueue.sort((a, b) => b.z - a.z);
      for (let i = 0; i < siteQueue.length; i += 1) {
        this.drawFace(ctx, siteQueue[i]);
      }

      // 绘制南广场透视地砖分格线（让广场拥有纵深透视与地面锚定感）
      ctx.strokeStyle = rgbaStr(mixRgb(groundTopCol, [255, 255, 255], night > 0.5 ? 0.14 : 0.25), night > 0.5 ? 0.16 : 0.22);
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      for (let gx = -76; gx <= 80; gx += 26) {
        const p0 = project(gx, 0.04, 24);
        const p1 = project(gx, 0.04, 88);
        if (p0 && p1) {
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
        }
      }
      for (let gz = 28; gz <= 88; gz += 20) {
        const p0 = project(-78, 0.04, gz);
        const p1 = project(82, 0.04, gz);
        if (p0 && p1) {
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
        }
      }
      ctx.stroke();

      // ── 6. 建筑体量广场投影（贴地阴影，消除悬浮） ──
      const shadowScaleY = Math.max(0.28, sunDir[1]);
      const shOffX = clamp((-sunDir[0] / shadowScaleY) * 0.68, -1.25, 1.25);
      const shOffZ = clamp((-sunDir[2] / shadowScaleY) * 0.68, -1.25, 1.25);
      const shadowVols = [
        [-43, 2, 26, 21, 38],
        [36.5, -6.5, 20, 23, 35],
        [0, -13.25, 15, 10, 15],
        [69, 1.5, 11, 32, 12],
      ];
      const shAlpha = night > 0.55 ? 0.1 : 0.19 - dusk * 0.04;
      ctx.fillStyle = `rgba(12, 22, 36, ${shAlpha.toFixed(3)})`;
      for (let i = 0; i < shadowVols.length; i += 1) {
        const [cx, cz, hx, hz, h] = shadowVols[i];
        const dx = shOffX * h;
        const dz = shOffZ * h;
        const pts3d = [
          [cx - hx, 0.08, cz - hz],
          [cx + hx, 0.08, cz - hz],
          [cx + hx, 0.08, cz + hz],
          [cx - hx, 0.08, cz + hz],
          [cx - hx + dx, 0.08, cz - hz + dz],
          [cx + hx + dx, 0.08, cz - hz + dz],
          [cx + hx + dx, 0.08, cz + hz + dz],
          [cx - hx + dx, 0.08, cz + hz + dz],
        ];
        const pts2d = [];
        for (let k = 0; k < pts3d.length; k += 1) {
          const pr = project(pts3d[k][0], pts3d[k][1], pts3d[k][2]);
          if (pr) pts2d.push(pr);
        }
        if (pts2d.length < 3) continue;
        pts2d.sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
        const cross2 = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
        const lower = [];
        for (let p = 0; p < pts2d.length; p += 1) {
          while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], pts2d[p]) <= 0) {
            lower.pop();
          }
          lower.push(pts2d[p]);
        }
        const upper = [];
        for (let p = pts2d.length - 1; p >= 0; p -= 1) {
          while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], pts2d[p]) <= 0) {
            upper.pop();
          }
          upper.push(pts2d[p]);
        }
        lower.pop();
        upper.pop();
        const hull = lower.concat(upper);
        if (hull.length >= 3) {
          ctx.beginPath();
          ctx.moveTo(hull[0].x, hull[0].y);
          for (let k = 1; k < hull.length; k += 1) ctx.lineTo(hull[k].x, hull[k].y);
          ctx.closePath();
          ctx.fill();
        }
      }

      // ── 7. 校园林木、南广场路灯与花坛按射线-AABB 五槽位穿插分配（彻底解决 360° 透视穿模） ──
      const volumeOrder = getVolumeOrder(ex, ez);
      const propSlots = [[], [], [], [], []];
      const treeBlossomSolid = mixRgb(treeBlossom, treeB, 0.22);

      for (let i = 0; i < GROVE_SPOTS.length; i += 1) {
        const spot = GROVE_SPOTS[i];
        const sc = 0.85 + (i % 4) * 0.16;
        const centerP = project(spot[0], 5.2 * sc, spot[1]);
        const topP = project(spot[0], 8.6 * sc, spot[1]);
        const baseP = project(spot[0], 0, spot[1]);
        if (!centerP || !topP || !baseP) continue;
        const r = Math.max(2.2, Math.abs(baseP.y - topP.y) * 0.39);
        const fogT = clamp((centerP.z - 210) / 340, 0, 0.45);
        const rawCol = i % 7 === 0 ? treeBlossomSolid : i % 2 === 0 ? treeA : treeB;
        const col = fogT > 0 ? mixRgb(rawCol, fogCol, fogT) : rawCol;
        const slot = getPropSlot(ex, ez, spot[0], spot[1], 5.0, volumeOrder);
        propSlots[slot].push({
          kind: "tree",
          z: centerP.z,
          cx: centerP.x,
          cy: centerP.y,
          by: baseP.y,
          r,
          col,
        });
      }

      for (let i = 0; i < PLAZA_LAMPS.length; i += 1) {
        const [lx, lz] = PLAZA_LAMPS[i];
        const bP = project(lx, 0, lz);
        const tP = project(lx, 7.6, lz);
        if (!bP || !tP) continue;
        const slot = getPropSlot(ex, ez, lx, lz, 1.5, volumeOrder);
        propSlots[slot].push({
          kind: "pole",
          z: bP.z,
          bx: bP.x,
          by: bP.y,
          tx: tP.x,
          ty: tP.y,
        });
      }

      const flowerSpots = [
        [-10, 1.4, "#d97b84"],
        [-5, 1.4, "#4b8568"],
        [0, 1.4, "#e28d94"],
        [5, 1.4, "#529172"],
        [10, 1.4, "#d97b84"],
      ];
      for (let i = 0; i < flowerSpots.length; i += 1) {
        const [fxp, fyp, fcol] = flowerSpots[i];
        const p = project(fxp, fyp, 1.8);
        if (!p) continue;
        const slot = getPropSlot(ex, ez, fxp, 1.8, 1.5, volumeOrder);
        propSlots[slot].push({
          kind: "flower",
          z: p.z,
          x: p.x,
          y: p.y,
          r: clamp(360 / p.z, 1.8, 3.4),
          col: fcol,
        });
      }

      const drawPropItem = (item) => {
        if (item.kind === "tree") {
          // 1. 树底接地投影（严禁使用 ctx.ellipse）
          ctx.save();
          ctx.translate(item.cx, item.by);
          ctx.scale(1.18, 0.38);
          ctx.fillStyle = "rgba(18, 30, 38, 0.24)";
          ctx.beginPath();
          ctx.arc(0, 0, item.r * 0.88, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();

          // 2. 树干
          ctx.strokeStyle = "rgba(76, 60, 48, 0.90)";
          ctx.lineWidth = Math.max(1.2, item.r * 0.22);
          ctx.beginPath();
          ctx.moveTo(item.cx, item.by);
          ctx.lineTo(item.cx, item.cy + item.r * 0.35);
          ctx.stroke();

          // 3. 树冠暗部底座 + 主冠（带轻微轮廓描边）+ 左上受光高光
          ctx.fillStyle = rgbStr(item.col, 0.84);
          ctx.beginPath();
          ctx.arc(item.cx + item.r * 0.08, item.cy + item.r * 0.16, item.r * 0.92, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = rgbStr(item.col, 0.98);
          ctx.strokeStyle = rgbaStr(mixRgb(item.col, [18, 30, 38], 0.42), 0.36);
          ctx.lineWidth = 0.7;
          ctx.beginPath();
          ctx.arc(item.cx, item.cy, item.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = rgbStr(item.col, 1.14);
          ctx.beginPath();
          ctx.arc(item.cx - item.r * 0.26, item.cy - item.r * 0.24, item.r * 0.56, 0, Math.PI * 2);
          ctx.fill();
        } else if (item.kind === "pole") {
          ctx.strokeStyle = rgbaStr(night > 0.5 ? [140, 162, 184] : [82, 96, 108], 0.72);
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(item.bx, item.by);
          ctx.lineTo(item.tx, item.ty);
          ctx.stroke();
          if (lamp > 0.2) {
            ctx.fillStyle = `rgba(255, 222, 150, ${(lamp * 0.85).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(item.tx, item.ty, 2.2, 0, Math.PI * 2);
            ctx.fill();
          }
        } else if (item.kind === "flower") {
          ctx.fillStyle = "rgba(18, 30, 38, 0.22)";
          ctx.beginPath();
          ctx.arc(item.x, item.y + item.r * 0.35, item.r * 0.95, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = item.col;
          ctx.beginPath();
          ctx.arc(item.x, item.y, item.r, 0, Math.PI * 2);
          ctx.fill();
        }
      };

      // ── 8. 按建筑体量 + 逐层自底向上穿插绘制（彻底杜绝错层悬挑与树体穿模） ──
      const drawLightStrip = (b) => {
        if (lamp <= 0.05) return;
        const { px, py, pz, hx, hz, isAlongZ, lightNormal } = b;
        // 背面灯带法线剔除，防止夜间光带穿透建筑墙体
        if ((ex - px) * lightNormal[0] + (ez - pz) * lightNormal[2] <= 0) return;

        const p0 = isAlongZ ? project(px, py, pz - hz) : project(px - hx, py, pz);
        const p1 = isAlongZ ? project(px, py, pz + hz) : project(px + hx, py, pz);
        const okCenter = projectInto(LIGHT_CENTER_SLOT, px, py, pz);
        if (!p0 || !p1 || !okCenter) return;

        const alpha = clamp(lamp * (0.72 + night * 0.28), 0.15, 1);
        ctx.strokeStyle = `rgba(255, 144, 64, ${(alpha * 0.16).toFixed(3)})`;
        ctx.lineWidth = 6.2;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 176, 96, ${(alpha * 0.4).toFixed(3)})`;
        ctx.lineWidth = 3.4;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 224, 158, ${(alpha * 0.95).toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      };

      ctx.lineCap = "round";
      for (let v = 0; v < volumeOrder.length; v += 1) {
        const slotItems = propSlots[v];
        if (slotItems.length > 0) {
          slotItems.sort((a, b) => b.z - a.z);
          for (let i = 0; i < slotItems.length; i += 1) {
            drawPropItem(slotItems[i]);
          }
        }

        const volIdx = volumeOrder[v];
        const floors = SORTED_VOLUME_FLOORS[volIdx];
        for (let fIdx = 0; fIdx < floors.length; fIdx += 1) {
          const layer = floors[fIdx];

          // 1) 玻璃幕墙内芯（第 9 层多段玻璃体按相机 X 方位从远到近绘制）
          const interiors =
            layer.interiors.length > 1
              ? layer.interiors.slice().sort((a, b) => (ex >= -38 ? a.px - b.px : b.px - a.px))
              : layer.interiors;
          for (let i = 0; i < interiors.length; i += 1) {
            const faces = buildBoxFaces(interiors[i], false);
            for (let k = 0; k < faces.length; k += 1) this.drawFace(ctx, faces[k]);
          }

          // 2) 悬挑楼板（先画侧面，后画顶面 +Y）
          for (let i = 0; i < layer.slabs.length; i += 1) {
            const faces = buildBoxFaces(layer.slabs[i], true);
            for (let k = 0; k < faces.length; k += 1) this.drawFace(ctx, faces[k]);
          }

          // 3) 仅绘制正面可见的夜间灯带
          for (let i = 0; i < layer.lights.length; i += 1) {
            drawLightStrip(layer.lights[i]);
          }

          // 4) 该楼层屋顶构筑物 / 连庭露台铺装
          for (let i = 0; i < layer.roofs.length; i += 1) {
            const faces = buildBoxFaces(layer.roofs[i], true);
            for (let k = 0; k < faces.length; k += 1) this.drawFace(ctx, faces[k]);
          }
        }
      }

      // ── 9. 位于全部建筑前方的林木、路灯与花坛 ──
      const frontSlot = propSlots[4];
      if (frontSlot.length > 0) {
        frontSlot.sort((a, b) => b.z - a.z);
        for (let i = 0; i < frontSlot.length; i += 1) {
          drawPropItem(frontSlot[i]);
        }
      }
    },

    drawFace(ctx, item) {
      const { q0, q1, q2, q3 } = item;
      ctx.beginPath();
      ctx.moveTo(q0.x, q0.y);
      ctx.lineTo(q1.x, q1.y);
      ctx.lineTo(q2.x, q2.y);
      ctx.lineTo(q3.x, q3.y);
      ctx.closePath();
      ctx.fillStyle = item.fillColor;
      ctx.fill();

      if (item.strokeColor) {
        ctx.strokeStyle = item.strokeColor;
        ctx.lineWidth = item.strokeW || 0.6;
        ctx.stroke();
      }

      // 玻璃幕墙立面：干净的横向反光窗带 + 竖向金属窗棂线 + 夜间暖窗格点缀
      if (item.isGlass) {
        const edgeW = Math.hypot(q1.x - q0.x, q1.y - q0.y);
        const faceH = Math.hypot(q3.x - q0.x, q3.y - q0.y);
        if (edgeW > 18 && faceH > 3.5) {
          ctx.fillStyle =
            item.night > 0.4
              ? "rgba(186, 214, 240, 0.08)"
              : "rgba(244, 252, 255, 0.14)";
          ctx.beginPath();
          ctx.moveTo(lerp(q0.x, q3.x, 0.66), lerp(q0.y, q3.y, 0.66));
          ctx.lineTo(lerp(q1.x, q2.x, 0.66), lerp(q1.y, q2.y, 0.66));
          ctx.lineTo(q2.x, q2.y);
          ctx.lineTo(q3.x, q3.y);
          ctx.closePath();
          ctx.fill();

          const cols = Math.min(10, Math.max(3, Math.floor(edgeW / 11)));
          ctx.strokeStyle =
            item.night > 0.4
              ? "rgba(180, 210, 235, 0.20)"
              : "rgba(220, 238, 250, 0.22)";
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          for (let c = 1; c < cols; c += 1) {
            const k = c / cols;
            const bx = lerp(q0.x, q1.x, k);
            const by = lerp(q0.y, q1.y, k);
            const tx = lerp(q3.x, q2.x, k);
            const ty = lerp(q3.y, q2.y, k);
            ctx.moveTo(bx, by);
            ctx.lineTo(tx, ty);
          }
          ctx.stroke();

          if (item.lamp > 0.22 && cols >= 4) {
            ctx.fillStyle = `rgba(255, 214, 138, ${(item.lamp * 0.26).toFixed(3)})`;
            for (let c = 0; c < cols; c += 2) {
              const k0 = (c + 0.2) / cols;
              const k1 = (c + 0.8) / cols;
              const b0x = lerp(q0.x, q1.x, k0);
              const b0y = lerp(q0.y, q1.y, k0);
              const b1x = lerp(q0.x, q1.x, k1);
              const b1y = lerp(q0.y, q1.y, k1);
              const t0x = lerp(q3.x, q2.x, k0);
              const t0y = lerp(q3.y, q2.y, k0);
              const t1x = lerp(q3.x, q2.x, k1);
              const t1y = lerp(q3.y, q2.y, k1);
              ctx.beginPath();
              ctx.moveTo(lerp(b0x, t0x, 0.24), lerp(b0y, t0y, 0.24));
              ctx.lineTo(lerp(b1x, t1x, 0.24), lerp(b1y, t1y, 0.24));
              ctx.lineTo(lerp(b1x, t1x, 0.78), lerp(b1y, t1y, 0.78));
              ctx.lineTo(lerp(b0x, t0x, 0.78), lerp(b0y, t0y, 0.78));
              ctx.closePath();
              ctx.fill();
            }
          }
        }
      }
    },
  },
});
