// utils/hourCurve.js
// 未来 24 小时温度曲线：数据整理 + SVG 曲线生成（首页「潮汐天气」使用）

const pad2 = n => String(n).padStart(2, '0');

const WX_ICONS = [
  [/雷/, '⛈️'], [/暴雨|大雨/, '🌧️'], [/中雨|小雨|阵雨|雨/, '🌦️'],
  [/雪/, '🌨️'], [/雾|霾/, '🌫️'], [/阴/, '☁️'], [/多云|少云/, '⛅'], [/晴/, '☀️'],
];

function labelIcon(label) {
  const s = String(label || '');
  for (const [re, icon] of WX_ICONS) {
    if (re.test(s)) return icon;
  }
  return '🌤️';
}

function dateKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// byDay: { "YYYY-MM-DD": [{hour, tempAir, wmoLabel, precip, pop, windSpeed, ...}] }
function buildHourly(byDay, nowInput) {
  if (!byDay) return [];
  const now = nowInput ? new Date(nowInput) : new Date();
  const todayKey = dateKey(now);
  const tomorrowKey = dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const rows = [];
  [todayKey, tomorrowKey].forEach(key => {
    (byDay[key] || []).forEach(r => rows.push(Object.assign({ _key: key }, r)));
  });
  const nowHour = now.getHours();
  return rows
    .filter(r => r._key !== todayKey || r.hour >= nowHour)
    .slice(0, 24)
    .map(r => ({
      key: `${r._key}-${r.hour}`,
      isNow: r._key === todayKey && r.hour === nowHour,
      label: r._key === todayKey
        ? (r.hour === nowHour ? '现在' : `${pad2(r.hour)}时`)
        : `明 ${pad2(r.hour)}时`,
      icon: labelIcon(r.wmoLabel),
      wxLabel: r.wmoLabel || '--',
      temp: r.tempAir,
      precip: r.precip,
    }));
}

// 指定日期整天（0-23 时）的逐小时数据：首页切换日期后使用
function buildHourlyOfDay(rows) {
  return (rows || []).map(r => ({
    key: `h-${r.hour}`,
    isNow: false,
    label: `${pad2(r.hour)}时`,
    icon: labelIcon(r.wmoLabel),
    wxLabel: r.wmoLabel || '--',
    temp: r.tempAir,
    precip: r.precip,
  }));
}

const HOUR_CELL_W = 112;
const HOUR_PAD_X = 90;
const HOUR_CHART_H = 206;
const HOUR_TOP = 62;
const HOUR_BOTTOM = 148;

// 平滑曲线：Catmull-Rom → 三次贝塞尔
function smoothLine(pts) {
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x} ${p2.y}`;
  }
  return d;
}

// opts：主题色（默认浅色卡片用绿色；深色实况卡传白色系）
function buildHourCurve(hourly, opts) {
  if (!hourly || !hourly.length) return null;
  const o = opts || {};
  const lineColor = o.lineColor || '#1a7f5a';
  const areaColor = o.areaColor || '#1a7f5a';
  const gridColor = o.gridColor || '#eef2ef';
  const dotFill = o.dotFill || '#fff';
  const withGrid = o.grid !== false;
  // 缩小渲染时（如塞进实况卡）按比例加粗线宽和圆点，否则线会细到看不见
  const sw = 2.5 * (o.strokeScale || 1);
  const dotR = (o.strokeScale || 1) > 1 ? 1.8 : 1;
  const n = hourly.length;
  const width = HOUR_PAD_X * 2 + n * HOUR_CELL_W;
  const temps = hourly.map(h => Number(h.temp)).filter(v => Number.isFinite(v));
  const minT = temps.length ? Math.min.apply(null, temps) : 0;
  const maxT = temps.length ? Math.max.apply(null, temps) : 1;
  const span = maxT - minT || 1;

  const pts = hourly.map((h, i) => {
    const t = Number(h.temp);
    const ratio = Number.isFinite(t) ? (t - minT) / span : 0.5;
    return {
      x: HOUR_PAD_X + i * HOUR_CELL_W + HOUR_CELL_W / 2,
      y: Math.round(HOUR_BOTTOM - ratio * (HOUR_BOTTOM - HOUR_TOP)),
    };
  });

  const line = smoothLine(pts);
  const area = `${line} L ${pts[n - 1].x} ${HOUR_CHART_H} L ${pts[0].x} ${HOUR_CHART_H} Z`;
  const grids = !withGrid ? '' : pts.map(p =>
    `<line x1="${p.x}" y1="26" x2="${p.x}" y2="${HOUR_CHART_H - 10}" stroke="${gridColor}" stroke-width="1"/>`
  ).join('');
  const hLines = !withGrid ? '' : [HOUR_TOP, HOUR_BOTTOM].map(y =>
    `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="${gridColor}" stroke-width="1" stroke-dasharray="6 8"/>`
  ).join('');
  const dots = pts.map((p, i) => i === 0
    ? `<circle cx="${p.x}" cy="${p.y}" r="${5 * dotR}" fill="${dotFill}" stroke="${lineColor}" stroke-width="${3 * (o.strokeScale || 1)}"/>`
    : `<circle cx="${p.x}" cy="${p.y}" r="${3 * dotR}" fill="${dotFill}" stroke="${lineColor}" stroke-width="${2 * (o.strokeScale || 1)}"/>`
  ).join('');

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${HOUR_CHART_H}" viewBox="0 0 ${width} ${HOUR_CHART_H}">` +
    `<defs><linearGradient id="f" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="${areaColor}" stop-opacity="0.30"/>` +
    `<stop offset="1" stop-color="${areaColor}" stop-opacity="0.02"/>` +
    `</linearGradient></defs>` +
    hLines + grids +
    `<path d="${area}" fill="url(#f)"/>` +
    `<path d="${line}" fill="none" stroke="${lineColor}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>` +
    dots +
    `</svg>`;

  return {
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    width,
    height: HOUR_CHART_H,
    cellW: HOUR_CELL_W,
    padX: HOUR_PAD_X,
    items: hourly.map((h, i) => Object.assign({}, h, {
      x: pts[i].x,
      y: pts[i].y,
      colX: pts[i].x - HOUR_CELL_W / 2,
    })),
  };
}

function hourTipOf(curve, idx) {
  if (!curve || !curve.items.length) return null;
  const i = Math.max(0, Math.min(curve.items.length - 1, idx));
  const it = curve.items[i];
  const parts = [it.label, it.wxLabel, it.temp != null ? `${it.temp}°` : ''].filter(Boolean);
  return {
    left: it.x,
    top: Math.max(4, it.y - 54),
    text: parts.join(' ').replace(/\s+/g, ' ').trim(),
  };
}

module.exports = { buildHourly, buildHourlyOfDay, buildHourCurve, hourTipOf, labelIcon };
