let lastTrailAt = 0;

function extractTouchPoint(e) {
  if (!e) return null;
  const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
  if (t && typeof t.clientX === "number" && typeof t.clientY === "number") {
    return { x: t.clientX, y: t.clientY };
  }
  if (e.detail && typeof e.detail.x === "number" && typeof e.detail.y === "number") {
    return { x: e.detail.x, y: e.detail.y };
  }
  return null;
}

/** 轻点页面任意位置触发全屏氛围画布主题涟漪与 ClickSpark 星芒 */
function burstOnPage(page, e) {
  if (!page || typeof page.selectComponent !== "function") return;
  const pt = extractTouchPoint(e);
  if (!pt) return;
  const comp = page.selectComponent("#ambientCanvas");
  if (comp && typeof comp.burst === "function") {
    comp.burst(pt.x, pt.y);
  }
}

/** 手指滑动页面时按 45ms 节流生成柔光微粒尾迹 */
function trailOnPage(page, e) {
  const now = Date.now();
  if (now - lastTrailAt < 45) return;
  lastTrailAt = now;
  if (!page || typeof page.selectComponent !== "function") return;
  const pt = extractTouchPoint(e);
  if (!pt) return;
  const comp = page.selectComponent("#ambientCanvas");
  if (comp && typeof comp.trail === "function") {
    comp.trail(pt.x, pt.y);
  }
}

module.exports = {
  extractTouchPoint,
  burstOnPage,
  trailOnPage,
};
