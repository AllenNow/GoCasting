// utils/tideChart.js — 潮汐曲线平滑（单调三次贝塞尔，输出 SVG 图片）

// 单调三次插值（Fritsch–Carlson）：曲线圆润且不会冲出数据极值
function monotoneTangents(pts) {
  const n = pts.length;
  const dx = [];
  const slopes = [];
  const tangents = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1].x - pts[i].x;
    slopes[i] = dx[i] === 0 ? 0 : (pts[i + 1].y - pts[i].y) / dx[i];
  }
  tangents[0] = slopes[0] || 0;
  tangents[n - 1] = slopes[n - 2] || 0;
  for (let i = 1; i < n - 1; i++) {
    const s0 = slopes[i - 1];
    const s1 = slopes[i];
    if (s0 * s1 <= 0) {
      tangents[i] = 0;
      continue;
    }
    const w1 = 2 * dx[i] + dx[i - 1];
    const w2 = dx[i] + 2 * dx[i - 1];
    tangents[i] = (w1 + w2) / (w1 / s0 + w2 / s1);
  }
  return tangents;
}

// 生成平滑曲线路径（像素坐标）
function curvePathD(points, tx, ty) {
  const f = v => v.toFixed(2);
  const tangents = monotoneTangents(points);
  let d = `M ${f(tx(points[0].x))} ${f(ty(points[0].y))}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const h = p1.x - p0.x;
    const c1x = p0.x + h / 3;
    const c1y = p0.y + (tangents[i] * h) / 3;
    const c2x = p1.x - h / 3;
    const c2y = p1.y - (tangents[i + 1] * h) / 3;
    d += ` C ${f(tx(c1x))} ${f(ty(c1y))}, ${f(tx(c2x))} ${f(ty(c2y))}, ${f(tx(p1.x))} ${f(ty(p1.y))}`;
  }
  return d;
}

// 把百分比坐标点转成一条平滑的 SVG 路径图片（可被 <image> 直接渲染）
// opts: { width, height, strokeWidth, color }，width/height/strokeWidth 使用同一单位
function buildCurveSvg(points, options) {
  if (!points || points.length < 2) return '';
  const opts = options || {};
  const W = opts.width || 682;
  const H = opts.height || 360;
  const sw = opts.strokeWidth || 3;
  const color = opts.color || '#1a7f5a';

  const tx = v => (v / 100) * W;
  const ty = v => (v / 100) * H;
  const d = curvePathD(points, tx, ty);

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw}" ` +
    `stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

// 按 x 百分比线性插值出曲线上的 y 百分比（用于把游标/水位线贴到曲线上）
function yAtX(points, xPct) {
  if (!points || !points.length) return null;
  if (points.length === 1) return points[0].y;
  if (xPct <= points[0].x) return points[0].y;
  const last = points[points.length - 1];
  if (xPct >= last.x) return last.y;
  let i = 0;
  while (i < points.length - 2 && points[i + 1].x < xPct) i++;
  const p1 = points[i];
  const p2 = points[i + 1];
  const t = p2.x === p1.x ? 0 : (xPct - p1.x) / (p2.x - p1.x);
  return parseFloat((p1.y + (p2.y - p1.y) * t).toFixed(2));
}

// 浪高 → 海面动画参数：振幅（rpx）与周期（s）
// 数值刻意保守：浪花只作为水面暗示，不抢曲线本身
function seaWaveSpec(waveHeight) {
  const h = Number(waveHeight);
  if (!Number.isFinite(h) || h <= 0) return { amp: 12, dur: 4.5 };
  if (h <= 0.5) return { amp: 12, dur: 4.5 };
  if (h <= 1.0) return { amp: 18, dur: 3.8 };
  if (h <= 1.5) return { amp: 26, dur: 3.0 };
  return { amp: 36, dur: 2.4 };
}

module.exports = { buildCurveSvg, yAtX, seaWaveSpec };
