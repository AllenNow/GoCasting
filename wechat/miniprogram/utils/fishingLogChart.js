// utils/fishingLogChart.js — 钓况实录单日图表数据
// 统一时间轴：0~24 时，x 轴百分比 = 时刻 / 24h * 100。
// 曲线、时段带、日出日落、高低潮点共用这一套换算，保证不错位。

const { buildCurveSvg } = require('./tideChart');
const { hhmmToMin, minToHHMM } = require('./sun');

const CHART_W = 682;
const CHART_H = 360;
const PAD_TOP = 48;
const PAD_BOTTOM = 56;
const PLOT_H = CHART_H - PAD_TOP - PAD_BOTTOM;

function hourOf(item, fallback) {
  if (item && typeof item.hour === 'number') return item.hour;
  const m = /(\d{1,2}):(\d{2})/.exec((item && (item.time || item.timeStr)) || '');
  if (!m) return fallback;
  return parseInt(m[1], 10) + parseInt(m[2], 10) / 60;
}

// 时刻（HH:MM）→ 时间轴百分比
function pctOfTime(hhmm) {
  const min = hhmmToMin(hhmm);
  if (min == null) return null;
  return parseFloat((Math.min(1440, Math.max(0, min)) / 1440 * 100).toFixed(2));
}

// 时段 → 色带定位；跨零点时截到当天 24:00
function bandOf(start, end) {
  const s = hhmmToMin(start);
  let e = hhmmToMin(end);
  if (s == null || e == null) return null;
  if (e <= s) e = 1440;
  return {
    left: parseFloat((s / 1440 * 100).toFixed(2)),
    width: parseFloat(((e - s) / 1440 * 100).toFixed(2)),
    text: (typeof start === 'string' ? start : '') + '–' + (typeof end === 'string' ? end : ''),
    minutes: e - s,
  };
}

function sunMarkersOf(sun) {
  if (!sun) return [];
  const out = [];
  const sr = pctOfTime(sun.sunrise);
  const ss = pctOfTime(sun.sunset);
  if (sr != null) out.push({ type: 'sunrise', icon: '🌅', time: sun.sunrise, left: sr });
  if (ss != null) out.push({ type: 'sunset', icon: '🌇', time: sun.sunset, left: ss });
  return out;
}

function hourTicks() {
  return [0, 3, 6, 9, 12, 15, 18, 21, 24].map(function(h) {
    return { label: (h < 10 ? '0' : '') + h + ':00', left: h / 24 * 100 };
  });
}

/**
 * 构建单日图表
 * @param {Object} env environment 快照 { hourly, extremes, sun }
 * @returns {Object}
 */
function buildDayChart(env) {
  const hourly = (env && env.hourly) || [];
  const levels = hourly.map(function(h) { return h.tide; })
    .filter(function(v) { return typeof v === 'number' && isFinite(v); });

  const empty = {
    hasTide: false,
    curveSrc: '',
    axisMin: 0,
    axisMax: 6,
    extremeMarks: [],
    waveBars: [],
    waveMax: 0,
    sunMarkers: sunMarkersOf(env && env.sun),
    hourTicks: hourTicks(),
  };
  if (levels.length < 2) return empty;

  const minL = Math.min.apply(null, levels);
  const maxL = Math.max.apply(null, levels);
  const span = maxL - minL;
  const pad = span > 0.01 ? span * 0.08 : 0.3;
  let axisMin = Math.floor((minL - pad) * 10) / 10;
  const axisMax = Math.ceil((maxL + pad) * 10) / 10;
  if (minL >= 0 && axisMin < 0) axisMin = 0;
  const range = Math.max(0.1, axisMax - axisMin);

  const points = hourly.map(function(h, i) {
    const hour = hourOf(h, i);
    const level = typeof h.tide === 'number' ? h.tide : axisMin;
    const yPx = PAD_TOP + (1 - (level - axisMin) / range) * PLOT_H;
    return {
      x: parseFloat((hour / 24 * 100).toFixed(2)),
      y: parseFloat((yPx / CHART_H * 100).toFixed(2)),
      level: level,
    };
  });

  const curveSrc = buildCurveSvg(points, {
    width: CHART_W,
    height: CHART_H,
    strokeWidth: 3,
  });

  // 高低潮标记：按时刻定位到时间轴，纵向贴到曲线上
  const extremeMarks = ((env && env.extremes) || []).map(function(e) {
    const left = pctOfTime(e.time || e.timeStr);
    if (left == null) return null;
    let y = null;
    for (let i = 0; i < points.length; i++) {
      if (Math.abs(points[i].x - left) < 1.2) { y = points[i].y; break; }
    }
    return {
      type: e.type,
      timeStr: minToHHMM(hhmmToMin(e.time || e.timeStr)),
      level: e.level,
      left: left,
      y: y == null ? 50 : y,
    };
  }).filter(Boolean);

  // 浪高柱：按当次最大浪高归一
  const waves = hourly.map(function(h) {
    return typeof h.wave === 'number' ? h.wave : 0;
  });
  const waveMax = Math.max(0.1, Math.max.apply(null, waves.concat([0])));
  const waveBars = waves.map(function(w, i) {
    return {
      h: parseFloat(Math.max(4, (w / waveMax) * 100).toFixed(1)),
      v: w,
      time: (hourly[i] && (hourly[i].time || hourly[i].timeStr)) || (String(i).padStart(2, '0') + ':00'),
    };
  });

  return {
    hasTide: true,
    curveSrc: curveSrc,
    axisMin: axisMin,
    axisMax: axisMax,
    extremeMarks: extremeMarks,
    waveBars: waveBars,
    waveMax: parseFloat(waveMax.toFixed(1)),
    sunMarkers: sunMarkersOf(env && env.sun),
    hourTicks: hourTicks(),
  };
}

module.exports = { buildDayChart, pctOfTime, bandOf, sunMarkersOf, hourTicks };
