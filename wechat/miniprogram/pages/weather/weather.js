// pages/weather/weather.js — 潮汐+海洋仪表板
// 功能：6区块展示 + 地点切换（搜索/定位/收藏）+ 客户端/云端双层缓存
// 新增：鱼口预测（逐小时评分热力图 + 最佳垂钓窗口）

const app = getApp();
const apiCache    = require('../../utils/apiCache');
const savedPlaces = require('../../utils/savedPlaces');
const scoreCore   = require('../../utils/goScore');
const tideUtils   = require('../../utils/tideUtils');
const goScoreService = require('../../utils/goScoreService');
const { buildCurveSvg, yAtX, seaWaveSpec, withDayClose } = require('../../utils/tideChart');
const pullRefresh = require('../../utils/pullRefresh');
const perf = require('../../utils/perf');
const hourCurveUtil = require('../../utils/hourCurve');
const weatherApi = require('../../utils/weatherApi');

// 定位不可用时的兜底地点（不写入收藏，用户可随时切换）
const DEFAULT_PLACE = {
  name: '厦门市',
  lat: 24.4798,
  lon: 118.0894,
  typeIcon: '🏙️',
  isDefault: true,
};

// 上次使用的城市快照（坐标 + 城市名）：默认一直沿用，不再按时间过期
const LAST_GEO_TTL_MS = 30 * 60 * 1000;
// 后台定位与上次城市相距超过该距离才认为「可能换了城市」，询问用户是否切换（米）
const CITY_SWITCH_PROMPT_M = 8000;
// 用户选择「保持当前」后，同一位置的重复提示抑制半径（米）
const CITY_SWITCH_SKIP_M = 5000;

// ── 月相（朔望月近似算法，不依赖接口）──────────────────────
const SYNODIC_MONTH = 29.530588853;       // 朔望月天数
const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14); // 2000-01-06 18:14 UTC 新月

const MOON_PHASES = [
  { name: '新月', icon: '🌑' },
  { name: '娥眉月', icon: '🌒' },
  { name: '上弦月', icon: '🌓' },
  { name: '盈凸月', icon: '🌔' },
  { name: '满月', icon: '🌕' },
  { name: '亏凸月', icon: '🌖' },
  { name: '下弦月', icon: '🌗' },
  { name: '残月', icon: '🌘' },
];

// ── 出钓分展示辅助：一天各小时分数不同，主值用区间，副标题给最佳窗口 ──
function heroRangeText(rg) {
  if (!rg || rg.min == null || rg.max == null) return null;
  const a = Number(rg.min).toFixed(1);
  const b = Number(rg.max).toFixed(1);
  return a === b ? b : `${a}–${b}`;
}
function heroWindowShort(best) {
  if (!best) return '';
  if (best.isAllDay) return '全天';
  const s = String(best.startText || best.startTime || '').slice(0, 2);
  const e = String(best.endText || best.endTime || '').slice(0, 2);
  return s && e ? `${s}–${e}时` : '';
}
function heroScoreTone(v) {
  if (v == null || !Number.isFinite(Number(v))) return 'na';
  const n = Number(v);
  return n >= 7 ? 'good' : n >= 4 ? 'ok' : 'bad';
}

// 潮汐状态单字简写：顶部胶囊只展示「涨 / 退 / 高 / 低」+ 潮高
const TIDE_SHORT = { rising: '涨', falling: '退', high: '高', low: '低' };
function tideShortOf(state) {
  const st = state || {};
  return st.short || TIDE_SHORT[st.value] || (st.label ? String(st.label).slice(0, 1) : '');
}

function getMoonInfo(date) {
  const days = (date.getTime() - KNOWN_NEW_MOON) / 86400000;
  let age = days % SYNODIC_MONTH;
  if (age < 0) age += SYNODIC_MONTH;
  const phase = age / SYNODIC_MONTH;                 // 0~1
  const idx = Math.floor(((phase + 1 / 16) % 1) * 8); // 取最近的月相
  return {
    ...MOON_PHASES[idx],
    age: parseFloat(age.toFixed(1)),
    // 朔望附近潮差最大（大潮期）
    isSpring: phase < 0.07 || phase > 0.93 || Math.abs(phase - 0.5) < 0.07,
  };
}

// ── 气压与 3 小时变化趋势 ──────────────────────────────────
function getPressureInfo(atmosHourly, nowHour) {
  if (!atmosHourly || !atmosHourly.length) return { now: null, trendText: '', delta: null };
  const idx  = Math.min(nowHour, atmosHourly.length - 1);
  const prevIdx = Math.max(0, idx - 3);
  const cur  = atmosHourly[idx] || {};
  const prev = atmosHourly[prevIdx] || {};
  const now  = cur.pressure != null ? cur.pressure : null;
  if (now == null) return { now: null, trendText: '', delta: null };
  const hours = idx - prevIdx;
  if (prev.pressure == null || hours < 2) return { now, trendText: '变化 --', delta: null };
  const d = now - prev.pressure;
  let trendText = `${hours}h 持平`;
  if (d >= 1.5)       trendText = `${hours}h ↑${d.toFixed(1)}`;
  else if (d <= -1.5) trendText = `${hours}h ↓${Math.abs(d).toFixed(1)}`;
  return { now, trendText, delta: parseFloat(d.toFixed(1)) };
}

// ══════════════════════════════════════════════════════════════
// 纯函数工具
// ══════════════════════════════════════════════════════════════

// 定位错误：保留微信返回的原始文案与错误码，便于区分配置 / 授权 / 系统问题
function locateErrText(e, fallback) {
  const msg = (e && e.errMsg) || fallback;
  const no = e && (e.errno != null ? e.errno : e.errCode);
  return no != null ? `${msg} (errno ${no})` : msg;
}

// 定位失败分类：隐私合规未声明(112) > 隐私未同意 > 用户拒绝 > 系统定位关闭 > 其它
function classifyLocateErr(msg) {
  const s = String(msg || '');
  if (/api scope is not declared|errno\s*:?\s*112/i.test(s)) return 'PRIVACY';
  if (/privacy/i.test(s)) return 'PRIVACY_DENIED';
  if (/deny|denied|拒绝/i.test(s)) return 'DENIED';
  if (/system|permission|location service|定位服务/i.test(s)) return 'SYSTEM';
  return 'LOCATE_FAIL';
}

// ── 下一高低潮倒计时：今天剩余极值优先，不足时顺延到明天 ──
function buildNextTide(todayExtremes, tomorrowExtremes, now) {
  const nowMs = now.getTime();
  const list = []
    .concat((todayExtremes || []).map(e => ({ ...e, dayOffset: 0 })))
    .concat((tomorrowExtremes || []).map(e => ({ ...e, dayOffset: 1 })));

  let best = null;
  list.forEach(e => {
    const m = hhmmToMin(e.timeStr);
    if (m == null) return;
    // 用手机系统时间构造目标时刻，倒计时可以按秒推进
    const target = new Date(now);
    target.setHours(0, 0, 0, 0);
    target.setDate(target.getDate() + e.dayOffset);
    target.setMinutes(m);
    const diffMs = target.getTime() - nowMs;
    if (diffMs >= 0 && (!best || diffMs < best.diffMs)) {
      best = { ...e, diffMs, targetAt: target.getTime() };
    }
  });
  if (!best) return null;

  const isHigh = best.type === 'high';
  return {
    type:    best.type,
    label:   isHigh ? '高潮' : '低潮',
    icon:    isHigh ? '⬆️' : '⬇️',
    timeStr: best.timeStr,
    level:   best.level,
    isTomorrow: best.dayOffset === 1,
    targetAt: best.targetAt,
    inText:  countdownText(best.diffMs),
  };
}

// ── 数据置信度：验潮站距离越近越高；模型推算统一标为低置信 ──
function buildTideConfidence(tideMeta) {
  if (!tideMeta || !tideMeta.source || tideMeta.source === 'model') {
    return {
      level:  'low',
      tag:    '低置信',
      label:  '模型推算',
      detail: (tideMeta && tideMeta.reason) || '附近无可用验潮站',
      siteName: '',
      distanceKm: null,
      interpolatedDays: 0,
    };
  }
  const dist = tideMeta.distanceKm;
  const level = dist == null ? 'mid' : (dist <= 50 ? 'high' : dist <= 150 ? 'mid' : 'low');
  const parts = [];
  if (dist != null) parts.push(`距 ${dist} km`);
  if (tideMeta.interpolatedDays > 0) parts.push('部分时段插值');
  return {
    level,
    tag:    level === 'high' ? '高置信' : level === 'mid' ? '中置信' : '低置信',
    label:  `${tideMeta.siteName || '验潮站'}验潮站`,
    detail: parts.join(' · '),
    siteName: tideMeta.siteName || '',
    distanceKm: dist != null ? dist : null,
    interpolatedDays: tideMeta.interpolatedDays || 0,
  };
}

// ── 推荐出钓日（参考）：复用逐小时鱼口算法，给出未来 7 天前三名 ──
// 图表几何：必须与 weather.wxss 中 .tide-chart-body 的高度、卡片内容宽度一致。
// 曲线由 utils/tideChart.js 做单调三次贝塞尔插值，生成 SVG 图片渲染，天然平滑。
const CHART_H_RPX  = 360;   // .tide-chart-body height
const CHART_W_RPX  = 682;   // 750 - 卡片左右 margin 32 - padding 36
const CHART_X_PAD  = 2;     // 左右留白(%)：首尾点不贴边，避免被 overflow 裁掉
const CHART_PAD_TOP_RPX    = 76;  // 顶部留白：容纳高潮时间/潮高标注（标注高约 65rpx）
const CHART_PAD_BOTTOM_RPX = 80;  // 底部留白：容纳低潮时间/潮高标注
const AXIS_PAD_RATIO = 0.02;      // Y 轴只留 2% 数据幅度，尽量放大波形纵向差
// 非今天的日期没有“此刻”，海面动画固定取 12 时位置作基准
const SEA_REF_HOUR = 12;

// 逐小时天气带几何：每小时一格，格心同时是图标中心、温度折点与整点刻度
const STRIP_CELL_W_RPX = 112;
// 左右只留一点点边距：卡片本身已有一层内边距，留太多会在 0 时前面空出一大块
const STRIP_PAD_X_RPX  = 8;
// 折点纵向范围：上方要留出「图标 + 温度」贴标的高度，下方留出圆点半径
const STRIP_BAND_TOP    = 60;
const STRIP_BAND_BOTTOM = 128;

// rpx → px（曲线图层宽度必须用 px 写死，rpx 在 scroll-view 内容里偶发解析异常）
let _pxPerRpx = 0;
function pxOfRpx(v) {
  if (!_pxPerRpx) {
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    _pxPerRpx = ((info && info.windowWidth) || 375) / 750;
  }
  return Math.round(v * _pxPerRpx * 100) / 100;
}

// 小时（0-24）→ 曲线横轴百分比（与 buildChartPoints、x 轴刻度共用 24 小时口径）
function xOfHour(hour) {
  const h = Math.max(0, Math.min(24, hour));
  return parseFloat((CHART_X_PAD + (h / 24) * (100 - CHART_X_PAD * 2)).toFixed(1));
}

// Y 轴固定从 0 起（潮高绝对值可直接读出），顶部仍留 2% 数据幅度避免贴边；
// 当地基准面出现负潮高时，为避免曲线被裁掉，仍向下扩到负值
function calcAxis(minL, maxL) {
  const span = Math.max(maxL - minL, 0);
  const pad = span * AXIS_PAD_RATIO;
  const axisMin = minL < 0 ? Math.floor((minL - pad) * 10) / 10 : 0;
  const axisMax = Math.max(Math.ceil((maxL + pad) * 10) / 10, axisMin + 0.1);
  return { axisMin, axisMax };
}

function buildChartPoints(tideChart24h) {
  if (!tideChart24h || tideChart24h.length === 0) return { points: [], axisMin: 0, axisMax: 6 };
  const levels = tideChart24h.map(t => t.level).filter(v => v != null);
  if (!levels.length) return { points: [], axisMin: 0, axisMax: 6 };
  const minL = Math.min(...levels), maxL = Math.max(...levels);
  const { axisMin, axisMax } = calcAxis(minL, maxL);
  const range = axisMax - axisMin;
  // 曲线只画在预留标注区之间的高度内，避免高低潮标注被 overflow 裁掉
  const PLOT_H = CHART_H_RPX - CHART_PAD_TOP_RPX - CHART_PAD_BOTTOM_RPX;
  const points = tideChart24h.map((t, i) => {
    const yPx = CHART_PAD_TOP_RPX + (1 - (t.level - axisMin) / range) * PLOT_H;
    // 横坐标按真实时刻落在 0-24 小时轴上（24 个整点是 00:00-23:00，不能拉满整天）
    const mins = hhmmToMin(t.timeStr);
    const hour = mins != null ? mins / 60 : i;
    return {
      x: parseFloat((CHART_X_PAD + (Math.max(0, Math.min(24, hour)) / 24) * (100 - CHART_X_PAD * 2)).toFixed(2)),
      y: parseFloat((yPx / CHART_H_RPX * 100).toFixed(2)),
      timeStr: t.timeStr, level: t.level,
    };
  });
  return { points, axisMin, axisMax, minLevel: minL, maxLevel: maxL };
}

// 曲线纵向百分比 → 潮高（与 buildChartPoints 的 y 映射互逆，保证读数与曲线交点一致）
const CHART_PLOT_H_RPX = CHART_H_RPX - CHART_PAD_TOP_RPX - CHART_PAD_BOTTOM_RPX;
function levelFromY(yPct, axisMin, axisMax) {
  if (yPct == null || axisMin == null || axisMax == null) return null;
  const yPx = (yPct / 100) * CHART_H_RPX;
  const ratio = (yPx - CHART_PAD_TOP_RPX) / CHART_PLOT_H_RPX;
  return parseFloat((axisMin + (1 - ratio) * (axisMax - axisMin)).toFixed(2));
}

function markExtremePoints(chartPoints, extremes) {
  return (extremes || []).map(ext => {
    // 极值标注按「极值时刻」落在曲线上；按潮高找最近整点会把标注画到相邻整点，
    // 与真实时间相差最多半小时（如 12:23 的低潮被画到 12:00）
    const mins = hhmmToMin(ext.timeStr);
    if (mins == null || !chartPoints || !chartPoints.length) return null;
    const x = xOfHour(mins / 60);
    const y = yAtX(chartPoints, x);
    if (y == null) return null;
    // 靠近左右边缘时改变标注对齐方式，避免时间/潮高被图表裁掉
    const edge = x < 12 ? 'chart-extreme-start' : (x > 88 ? 'chart-extreme-end' : '');
    return { ...ext, x, y, edge };
  }).filter(Boolean);
}

// ── 时间工具 ──────────────────────────────────────────────
function hhmmToMin(str) {
  if (typeof str !== 'string') return null;
  const m = str.match(/(\d{1,2}):(\d{2})/);
  return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
}

function minToHHMM(min) {
  const v = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
}

function durationText(min) {
  if (min == null || min <= 0) return '--';
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (!h) return `${m}分钟`;
  return `${h}小时${m ? m + '分' : ''}`;
}

// 「距下一潮」倒计时文案（按剩余毫秒，精确到分钟）：
// ≥1 分钟显示「X小时X分 / X分钟」，最后不到 1 分钟显示「即将」。
function countdownText(ms) {
  if (ms <= 0) return '即将';
  const totalMin = Math.floor(ms / 60000);
  if (totalMin <= 0) return '即将';
  return durationText(totalMin);
}

// ── 本地日出日落（NOAA 简化式，和风天文不可用时兜底）────────
function localSunTimes(date, lat, lon) {
  const rad = d => (d * Math.PI) / 180;
  const deg = r => (r * 180) / Math.PI;
  const start = Date.UTC(date.getFullYear(), 0, 1);
  const n = Math.floor((date.getTime() - start) / 86400000) + 1;
  const gamma = (2 * Math.PI / 365) * (n - 1 + 0.5);
  const eqtime = 229.18 * (
    0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma)
    - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma)
  );
  const decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma)
    - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma)
    - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);
  const latR = rad(lat);
  const cosHa = Math.cos(rad(90.833)) / (Math.cos(latR) * Math.cos(decl))
    - Math.tan(latR) * Math.tan(decl);
  if (cosHa > 1 || cosHa < -1) return null;  // 极昼 / 极夜
  const ha = deg(Math.acos(cosHa));
  // 分钟（UTC）→ 东八区
  return {
    sunrise: minToHHMM(720 - 4 * (lon + ha) - eqtime + 480),
    sunset:  minToHHMM(720 - 4 * (lon - ha) - eqtime + 480),
  };
}

// 解析 "YYYY-MM-DD" 为本地日期（避免 iOS 把纯日期按 UTC 解析）
function parseDateKey(key) {
  const m = String(key || '').match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

// 未来某日的天光：日出日落可按日期推算，太阳位置只在今天有意义
function buildDaylightForDate(date, lat, lon) {
  const s = localSunTimes(date, lat, lon);
  if (!s || !s.sunrise || !s.sunset) return null;
  const sr = hhmmToMin(s.sunrise);
  const ss = hhmmToMin(s.sunset);
  if (sr == null || ss == null || ss <= sr) return null;
  return {
    sunrise: s.sunrise,
    sunset:  s.sunset,
    sunriseMin: sr,
    sunsetMin:  ss,
    isDay: true,
    sunPct: null,   // 未来日没有“当前太阳位置”
    sunArcY: null,
    dayLengthText: durationText(ss - sr),
    statusText: `白天 ${durationText(ss - sr)}`,
    golden: [
      { key: 'dawn', icon: '🌅', label: '晨间黄金档', start: s.sunrise, end: minToHHMM(sr + 60) },
      { key: 'dusk', icon: '🌇', label: '傍晚黄金档', start: minToHHMM(ss - 60), end: s.sunset },
    ],
    sourceLabel: '本地推算',
  };
}

// ── 天光：日出日落、太阳位置、黄金档 ────────────────────────
function buildDaylight({ sun, now, lat, lon }) {
  let s = sun;
  let fallback = false;
  if (!s || !s.sunrise || !s.sunset) {
    s = localSunTimes(now, lat, lon);
    fallback = true;
  }
  if (!s || !s.sunrise || !s.sunset) return null;

  const sr = hhmmToMin(s.sunrise);
  const ss = hhmmToMin(s.sunset);
  if (sr == null || ss == null || ss <= sr) return null;

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const isDay = nowMin >= sr && nowMin <= ss;
  const p = Math.max(0, Math.min(1, isDay ? (nowMin - sr) / (ss - sr) : (nowMin < sr ? 0 : 1)));
  // 半椭圆轨迹：容器高 132rpx、弧线底边距 36rpx，太阳点按椭圆参数方程定位
  const arcY = 23 + Math.round(92 * 2 * Math.sqrt(Math.max(0, p * (1 - p))));

  return {
    sunrise: s.sunrise,
    sunset:  s.sunset,
    sunriseMin: sr,
    sunsetMin:  ss,
    isDay,
    sunPct:  parseFloat((p * 100).toFixed(1)),
    sunArcY: arcY,
    dayLengthText: durationText(ss - sr),
    statusText: isDay
      ? `距日落 ${durationText(ss - nowMin)}${nowMin - sr < 60 ? ' · 晨间黄金档' : ''}`
      : (nowMin < sr
        ? `距日出 ${durationText(sr - nowMin)}`
        : '已日落 · 夜间注意安全'),
    golden: [
      { key: 'dawn', icon: '🌅', label: '晨间黄金档', start: s.sunrise, end: minToHHMM(sr + 60) },
      { key: 'dusk', icon: '🌇', label: '傍晚黄金档', start: minToHHMM(ss - 60), end: s.sunset },
    ],
    sourceLabel: fallback ? '本地推算' : '天文',
  };
}

// ── 今日节奏时间轴：天光段 + 黄金档 + 鱼口窗口 + 高低潮 ──────
// now 传 null 表示查看的是未来某日，不显示“现在”游标
function buildTimeline({ daylight, extremes, bestWindows, now }) {
  if (!daylight) return null;
  const dayStartPct = (daylight.sunriseMin / 1440) * 100;
  const dayEndPct   = (daylight.sunsetMin / 1440) * 100;
  const nowMin      = now ? now.getHours() * 60 + now.getMinutes() : -1;

  const marks = (extremes || [])
    .map(e => {
      const m = hhmmToMin(e.timeStr);
      if (m == null) return null;
      return { ...e, x: parseFloat(((m / 1440) * 100).toFixed(2)) };
    })
    .filter(Boolean);

  const fishBands = (bestWindows || []).map(w => ({
    key: w.startTime,
    left: parseFloat(((w.startHour / 24) * 100).toFixed(2)),
    width: parseFloat((((w.endHour + 1 - w.startHour) / 24) * 100).toFixed(2)),
    label: w.timeText || `${w.startTime}–${w.endTime}`,
    score: w.avgScore,
  }));

  const goldenBands = daylight.golden.map(g => {
    const a = hhmmToMin(g.start) || 0;
    const b = hhmmToMin(g.end) || 0;
    return {
      key: g.key,
      left: parseFloat(((a / 1440) * 100).toFixed(2)),
      width: parseFloat((Math.max(0, b - a) / 1440 * 100).toFixed(2)),
    };
  });

  return {
    dayStartPct: parseFloat(dayStartPct.toFixed(2)),
    dayEndPct:   parseFloat(dayEndPct.toFixed(2)),
    nowPct:      nowMin >= 0 ? parseFloat(((nowMin / 1440) * 100).toFixed(2)) : -1,
    marks,
    fishBands,
    goldenBands,
  };
}

// ── 波形带上叠加的天光区间：白昼（日出→日落）+ 月照（月出→月落，可跨零点）──
// 返回百分比区间数组，供 tide-chart-body 内绝对定位的色带使用
function buildSkyBands(daylight, moonTimes) {
  // 与潮汐曲线共用同一套 0-24h 横轴映射（含左右 2% 留白），色带边界才对得上时间点
  const pct = m => parseFloat((CHART_X_PAD + (Math.max(0, Math.min(1440, m)) / 1440) * (100 - CHART_X_PAD * 2)).toFixed(2));
  const wPct = m => parseFloat(((Math.max(0, Math.min(1440, m)) / 1440) * (100 - CHART_X_PAD * 2)).toFixed(2));
  const bands = [];

  const sr = daylight && daylight.sunriseMin;
  const ss = daylight && daylight.sunsetMin;
  if (sr != null && ss != null && ss > sr) {
    bands.push({ key: 'sun', type: 'sun', left: pct(sr), width: wPct(ss - sr) });
  }

  const rise = hhmmToMin(moonTimes && moonTimes.rise);
  const set  = hhmmToMin(moonTimes && moonTimes.set);
  if (rise != null && set != null) {
    if (set > rise) {
      bands.push({ key: 'moon', type: 'moon', left: pct(rise), width: wPct(set - rise) });
    } else if (set < rise) {
      // 跨零点：拆成 00:00→月落 与 月出→24:00 两段
      bands.push({ key: 'moon-a', type: 'moon', left: pct(0), width: wPct(set) });
      bands.push({ key: 'moon-b', type: 'moon', left: pct(rise), width: wPct(1440 - rise) });
    }
  }
  return bands;
}

function build48hLinePoints(hourlyForecast48h, field) {
  if (!hourlyForecast48h?.length) return [];
  const vals = hourlyForecast48h.map(t => t[field]).filter(v => v != null);
  if (!vals.length) return [];
  const minV = Math.min(...vals), maxV = Math.max(...vals);
  const range = maxV - minV || 0.1;
  return hourlyForecast48h.map((t, i) => ({
    x: parseFloat(((i / (hourlyForecast48h.length - 1)) * 100).toFixed(2)),
    y: parseFloat((100 - (((t[field] - minV) / range) * 70 + 15)).toFixed(2)),
    val: t[field], timeStr: t.timeStr, date: t.date,
  }));
}

// 48h 柱状图自适应量程：按 0.5m 步长向上取整，避免小浪时柱体全挤在底部
function computeWaveBarScale(list) {
  if (!list?.length) return 0.5;
  let max = 0;
  list.forEach(t => {
    if (t.waveHeight != null) max = Math.max(max, t.waveHeight);
    if (t.swellHeight != null) max = Math.max(max, t.swellHeight);
  });
  return Math.max(0.5, Math.ceil(max * 2) / 2);
}

// ── 更新时间文案 ────────────────────────────────────────────
function ageText(ts) {
  if (!ts) return '--';
  // 跨天数据直接给出日期，避免“25 小时前”看不出是否已过期
  const bj = new Date(ts + 8 * 3600 * 1000);
  const dayKey = `${bj.getUTCFullYear()}-${String(bj.getUTCMonth() + 1).padStart(2, '0')}-${String(bj.getUTCDate()).padStart(2, '0')}`;
  if (dayKey !== apiCache.todayKeyBJ()) {
    return `${String(bj.getUTCMonth() + 1).padStart(2, '0')}-${String(bj.getUTCDate()).padStart(2, '0')} ${String(bj.getUTCHours()).padStart(2, '0')}:${String(bj.getUTCMinutes()).padStart(2, '0')}`;
  }
  const min = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (min <= 0) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  return `${Math.floor(min / 60)} 小时前`;
}

// 未来 6 小时是否有降水（用于决定是否请求和风分钟级降水）
function needRainSoon(atmosData, weatherData) {
  const byDay = (atmosData && atmosData.byDay) || {};
  const d = new Date();
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const hours = byDay[key] || [];
  const h0 = d.getHours();
  if (hours.some(h => h.hour >= h0 && h.hour <= h0 + 6 && (h.precip || 0) > 0)) return true;
  const descs = ((weatherData && weatherData.forecast) || [])
    .slice(0, 2).map(f => f.desc || '').join('');
  return /雨|雪|雷/.test(descs);
}

// 临近天气提示：未来 1~2 小时天气转变（转雨 / 转晴），基于逐小时预报
function buildNearbyTip(atmosByDay, weather, now) {
  const d = now || new Date();
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const list = (atmosByDay && atmosByDay[key]) || [];
  const h0 = d.getHours();
  const ahead = list.filter(h => h.hour > h0 && h.hour <= h0 + 2);
  if (!ahead.length) return null;

  const wetOf = h => (h.precip || 0) > 0 || /雨|雪|雷/.test(String(h.wmoLabel || ''));
  const nowWet = /雨|雪|雷/.test(String((weather && weather.desc) || ''));
  const wetHour = ahead.find(wetOf);

  if (!nowWet && wetHour) {
    const label = String(wetHour.wmoLabel || '');
    const kind = /雪/.test(label) ? '雪' : /雷/.test(label) ? '雷雨' : '雨';
    return {
      type: 'rain',
      icon: kind === '雪' ? '🌨️' : kind === '雷雨' ? '⛈️' : '🌧️',
      text: `未来1-2小时有${kind}`,
    };
  }
  if (nowWet && ahead.every(h => !wetOf(h))) {
    return { type: 'clear', icon: '🌤️', text: '未来1-2小时转晴' };
  }
  return null;
}

// ── 未来 7 天：日预报 → 列表行（温度区间色条 / 点击展开详情）──
const WEEK_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function uvLabel(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  if (n <= 2) return '弱';
  if (n <= 4) return '较弱';
  if (n <= 6) return '中等';
  if (n <= 9) return '强';
  return '很强';
}

// 温度色条取色：0 冷（蓝）→ 1 暖（橙）
function tempBarColor(t) {
  const stops = [
    [0,    [92, 156, 240]],
    [0.35, [110, 203, 183]],
    [0.62, [242, 205, 105]],
    [1,    [245, 133, 62]],
  ];
  const x = Math.min(1, Math.max(0, t));
  let a = stops[0];
  let b = stops[stops.length - 1];
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) { a = stops[i - 1]; b = stops[i]; break; }
  }
  const k = (x - a[0]) / ((b[0] - a[0]) || 1);
  const rgb = a[1].map((v, i) => Math.round(v + (b[1][i] - v) * k));
  return `rgb(${rgb.join(',')})`;
}

// 高德 regeo 在部分坐标（近海/水域）会返回 city: []，统一收敛成字符串
function cleanCityName(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function buildDailyRows(forecast) {
  const rows = (forecast || []).slice(0, 7).map((f, i) => {
    const dateStr = f.dateStr || '';
    // 风力可能返回区间（如 "3-4"），取最大值判断是否需要警示（≥4 级不利于远投）
    const scaleNums = (String(f.windScaleDay || '').match(/\d+/g) || []).map(Number);
    const windScaleMax = scaleNums.length ? Math.max.apply(null, scaleNums) : null;
    return {
      ...f,
      key: dateStr || `d${i}`,
      isToday: i === 0,
      dateLabel: dateStr ? `${Number(dateStr.slice(5, 7))}/${Number(dateStr.slice(8, 10))}` : '',
      week: dateStr ? WEEK_LABELS[new Date(`${dateStr}T12:00:00`).getDay()] : '',
      uvLabel: uvLabel(f.uvIndex),
      windText: [f.windDirDay || '', f.windScaleDay ? `${f.windScaleDay}级` : ''].filter(Boolean).join(' '),
      windWarn: windScaleMax != null && windScaleMax >= 4,
      tideType: '',
      scoreText: '',
      scoreTone: '',
    };
  });

  // 所有天共用同一温度区间，色条长度可直接横向比较
  const lows = rows.map(d => Number(d.tempLow)).filter(Number.isFinite);
  const highs = rows.map(d => Number(d.tempHigh)).filter(Number.isFinite);
  const gMin = lows.length ? Math.min(...lows) : null;
  const gMax = highs.length ? Math.max(...highs) : null;
  const gSpan = gMin != null && gMax != null && gMax > gMin ? gMax - gMin : 1;
  rows.forEach(d => {
    const lo = Number(d.tempLow);
    const hi = Number(d.tempHigh);
    if (gMin == null || !Number.isFinite(lo) || !Number.isFinite(hi)) {
      d.barLeft = 0;
      d.barWidth = 0;
      d.barColor = '#cfd8d3';
      return;
    }
    const left = ((lo - gMin) / gSpan) * 100;
    let width = Math.max(((hi - lo) / gSpan) * 100, 5);   // 极小温差也能看到色段
    width = Math.min(width, 100 - left);
    d.barLeft = Math.round(left * 10) / 10;
    d.barWidth = Math.round(width * 10) / 10;
    d.barColor = tempBarColor(((lo + hi) / 2 - gMin) / gSpan);
  });
  return rows;
}

// 实况细项：前 4 项为核心（体感/湿度/降水/能见度），其余折叠进「展开更多」
function buildWeatherMetrics(w) {
  if (!w) return [];
  const vis = w.visibility && w.visibility !== '—' ? w.visibility : (w.vis != null ? w.vis : null);
  return [
    // 核心：钓鱼决策最相关，默认一行展示
    { key: 'feels',    label: '体感',   value: w.feelsLike, unit: '°C' },
    { key: 'hum',      label: '湿度',   value: w.humidity,  unit: '%' },
    { key: 'precip',   label: '降水',   value: w.precip,    unit: 'mm' },
    { key: 'vis',      label: '能见度', value: vis,         unit: 'km' },
    // 折叠：与顶部实况卡重复或低频的指标
    { key: 'cloud',    label: '云量',   value: w.cloud,     unit: '%' },
    { key: 'dew',      label: '露点',   value: w.dew,       unit: '°C' },
    { key: 'pressure', label: '气压',   value: w.pressure,  unit: 'hPa' },
    { key: 'wind',     label: '风速',   value: w.windSpeed, unit: 'km/h' },
  ].filter(m => m.value != null && m.value !== '');
}

// ══════════════════════════════════════════════════════════════
// Page
// ══════════════════════════════════════════════════════════════
Page({
  data: {
    // ── 自定义下拉刷新 ────────────────────────────────────
    pullVisible: false,
    pullState: 'idle',
    pullOffset: 0,
    pullOpacity: 0,
    pullText: '',
    lowPerf: perf.isLowPerf(),
    // ── 自定义导航栏（左上角切换城市）────────────────────
    statusBarH: 20,
    navContentH: 44,
    navBarH: 64,
    capsuleReserve: 100,
    // ── 顶部轻提示 / 错误条退场 ───────────────────────────
    alertToast: '',
    alertToastShow: false,
    errorClosing: false,
    // ── 页面状态 ──────────────────────────────────────────
    showBackTop: false,     // 滚动超过一屏后显示回到顶部
    loading: true,
    marineLoaded: false,
    weatherLoaded: false,
    errorMsg: '',
    // ── 各模块更新时间（展示“更新于”与局部刷新）──────────
    weatherUpdatedAt: null,
    marineUpdatedAt: null,
    weatherAgeText: '--',
    marineAgeText: '--',
    updateAgeText: '--',   // 实况/海况合并后的更新时长（取较早的一次）
    astroAgeText: '--',
    refreshingFast: false,
    refreshingMarine: false,

    // ── 当前地点 ──────────────────────────────────────────
    // activePlace: null = 使用定位；否则 { name, lat, lon, address, typeIcon }
    activePlace: null,
    city: '定位中…',
    isLocating: false,      // 正在定位中（转圈动画）
    locateDenied: false,    // 定位权限被拒绝，展示“去开启”入口
    locatePrivacy: false,   // 隐私保护指引未同意，展示“去同意”入口

    // ── 地点选择面板 ──────────────────────────────────────
    placePanel: false,       // 面板是否展开
    keyboardHeight: 0,       // 键盘高度（px），用于把地点面板顶到键盘上方
    panelKeyboardStyle: '',  // 键盘弹出时面板的 bottom/max-height 内联样式
    searchKeyword: '',
    searchLoading: false,
    searchResults: [],       // 搜索结果列表
    savedList: [],           // 收藏列表（从 Storage 读取）
    savedMax: savedPlaces.MAX_COUNT,

    // ── 评分 ──────────────────────────────────────────────
    currentData: null,

    // ── 今日洞察（首屏）────────────────────────────────────
    todayBestWindows: [],   // 今日鱼口窗口（服务分未就绪时作为节奏条的回退数据）
    nextTide: null,         // 下一高低潮 { label, timeStr, inText, isTomorrow }
    tideConfidence: null,   // 潮汐数据置信度 { level, tag, label, detail }
    moonInfo: null,         // 月相 { name, icon, age, isSpring }
    tideTypeInfo: null,     // 潮型 { label, range }
    tideRange: null,        // 今日潮差（m）
    pressureNow: null,      // 当前气压（hPa）
    pressureTrend: '',      // 3 小时气压变化文案
    pressureDelta: null,    // 3 小时气压变化数值

    // ── 折线图 ────────────────────────────────────────────
    tideChart24h: [],
    chartPoints: [],
    extremePoints: [],
    chartMinLevel: 0,
    chartMaxLevel: 0,
    chartAxisMin: 0,
    chartAxisMax: 6,
    currentPointX: 0,

    // ── 探针 ──────────────────────────────────────────────
    probeVisible: false,
    probeX: 50,
    probeTooltip: null,
    probePointY: 50,

    // ── 高低潮 ────────────────────────────────────────────
    todayExtremes: [],
    tomorrowExtremes: [],

    // ── 48h浪况 ──────────────────────────────────────────
    hourlyForecast48h: [],
    waveBarScale: 0.5,

    // ── 7天日历 → 14天日历 ───────────────────────────────
    allDays: [],            // 14天完整数据（-7~+6）
    todayIdx: 7,            // 今天在 allDays 中的索引
    selectedDayIdx: 7,      // 当前选中的天（默认今天）
    selectedDayData: null,  // 选中天的详情（tideChart/extremes/hourly）
    // 选中天的折线图（独立于首屏折线图，避免互相覆盖）
    dayChartPoints: [],
    dayCurveSrc: '',
    curveAnimKey: 0,        // 曲线入场动画交替键（切换日期时重新触发）
    dayExtremePoints: [],
    dayHighTide: null,      // 选中天真实高潮（取 extremes）
    dayLowTide: null,       // 选中天真实低潮（取 extremes）
    dayDatumMixed: false,   // 选中天与全局基准面不一致（模型 MSL 混在验潮站数据里）
    seaLevelDatum: 'msl',   // 当前潮高实际基准面：station | msl
    tideDays: 7,            // 已加载的验潮站潮汐天数（默认 7，滑到远端按需扩到 10）
    waveExpanded: false,    // 逐小时浪况默认收起
    dayChartAxisMin: 0,
    dayChartAxisMax: 6,
    dayWave24hPoints: [],   // 选中天24h浪高折线
    dayCurrentPointX: 0,    // 选中天当前时刻游标（仅今天显示）
    dayCurrentPointY: null, // 游标圆点在曲线上的纵向位置（%）
    seaLevelY: null,        // 海面动画的纵向位置（%）
    seaWaveAmp: 12,          // 海面波浪振幅（rpx）
    seaWaveDur: 3,          // 海面波浪周期（s）
    dailyForecast: [],

    // ── 鱼口预测 ─────────────────────────────────────────
    hourCurve: null,        // 未来 24 小时温度曲线
    hourTip: null,
    dayFishHeatmap: [],     // 选中天逐小时热力图 [{hour,score,grade,color,heightPct}]
    dayBestWindows: [],     // 选中天最佳垂钓窗口 [{startTime,endTime,duration,avgScore,reason}]
    dayGrade: null,         // 选中天综合评级 {grade,label,color,emoji,avgScore}

    // ── 天气 ──────────────────────────────────────────────
    weather: null,
    forecast: [],
    dailyRows: [],          // 未来 7 天列表行（含温度区间色条）
    selectedDaily: null,    // 选中日对应的天气概览（从 7 天里拆出）
    weatherMetrics: [],     // 实况细项全部指标
    weatherMetricsCore: [], // 实况细项核心 4 项（默认展示）
    weatherMetricsMore: [], // 实况细项折叠项（展开更多）
    metricsExpanded: false, // 实况细项是否展开
    nearbyTip: null,        // 临近天气提示 { type, icon, text }
    gangHaiScore: 0,

    // ── 缓存状态 ──────────────────────────────────────────
    marineFromCache: false,
    weatherFromCache: false,

    // ── 潮汐数据来源 ──────────────────────────────────────
    // null=未知；{ source:'qweather'|'model', siteName, distanceKm, datum, ... }
    tideMeta: null,

    // ── 和风扩展：天光 / 月相 / 预警 / 降水 ────────────────
    daylight: null,         // 日出日落 + 太阳位置 + 黄金档
    moonTimes: null,        // { rise, set }
    skyBands: [],           // 波形带上的天光色带（白昼 / 月照区间）
    qweatherFishing: null,  // 和风钓鱼指数 { level, category, text }（官方参考，不直接展示）
    goScore: null,          // 出钓指数（统一服务，页面唯一来源）
    goScoreLevel: '',
    goScoreLabel: '加载中…', // 等级 · 潮型，供海洋环境卡展示
    goScoreReady: false,
    goScoreRange: null,     // 今日剩余 24h 出钓分区间 { min, max }
    goScoreBest: null,      // 今日最佳窗口（副标题用）
    hourBand: [],           // 未来 12 小时出钓时机色带
    bandOpen: false,        // 逐小时色带默认收起，行程卡在前
    tripPlans: [],          // 半天 / 全天行程推荐
    vetoTip: '',            // 当前小时否决项（雷电/大风/大浪）
    bandTip: '',            // 点按色带后的原因
    metricSheet: null,      // 顶部指标弹层：浪高 / 水温 / 洋流
    warnings: [],           // 天气预警
    warnModalShow: false,   // 预警详情弹窗开关
    extraFailed: false,     // 扩展数据（天文/指数/预警）部分失败
    minutelyText: '',       // 分钟级降水提示
    minutelyHasRain: false,
    timeline: null,         // 今日节奏时间轴
    timelineTip: null,      // 时间轴点按详情
    tipHourScores: [],      // 当前选中日逐小时鱼口分（时间轴探针用）
    goldenActive: '',       // 高亮的黄金档

    // ── 日期条：全页跟随选中日 ────────────────────────────
    dayView: 'today',       // today=今天实况；forecast=选中未来日
    dayViewLabel: '',       // 选中日文案（例：明天 · 10/20）
    waveTitle: '',          // 波形带标题（如：明天 潮差 3.2米 高 5.1/低 1.9）
    heroMetrics: null,      // 四格指标（今天/未来同构：浪高/水温/风力/出钓）
    dayViewDate: '',        // 选中日日期（YYYY-MM-DD），用于匹配 7 天里的当日预报
    dayStripAnchor: '',     // 日期条滚动定位 id
    stripDays: [],          // 日期条（含过去 7 天 + 今天及以后）
    daySummary: null,       // 未来日的概览数据（替代实时指标）
    dayScore: null,         // 选中日综合出钓指数（全天均分）
    dayScoreLabel: '',      // 选中日出钓等级（按最佳窗口/区间上沿判定）
    dayScoreRange: null,    // 选中日全天出钓分区间 { min, max }
    dayScoreBest: null,     // 选中日最佳窗口
    weatherStrip: null,     // 逐小时天气带：{ width, cellW, padX, items, curveSrc, curveW, curveH, dots }
  },

  onLoad() {
    // 大气逐日数据只在逻辑层使用，放在实例字段避免 64KB 级别数据进入 setData
    this._atmosByDay = {};
    this._computeNavBar();
    // 读取收藏列表
    this.setData({ savedList: savedPlaces.getAll() });
    // 隐私授权由 _ensurePrivacyAgreed 预检，定位授权由 wx.getLocation 触发
    // 从小程序 AI 接力进入时，先用原子接口带来的地点，避免再走一次定位
    this._applyAgentHandoff();
    this.loadAll();
  },

  // 小程序 AI 页面接力：读取 app.js 缓存的 handoff 数据。
  // 只取地点坐标（payload.place），后续数据仍走正常的 loadAll 流程，
  // 避免把原子接口的精简结构直接塞进页面渲染。
  _applyAgentHandoff() {
    try {
      const gd = (getApp() && getApp().globalData) || {};
      const store = gd.agentHandoffs || {};
      let handoff = null;

      // 优先按当前页面实例 ID 精确匹配
      const pageId = typeof this.getPageId === 'function' ? this.getPageId() : '';
      if (pageId && store[pageId]) {
        handoff = store[pageId];
        delete store[pageId];
      }
      // 兜底：按页面路径匹配（部分容器下 pageId 可能不匹配）
      if (!handoff) {
        const pages = getCurrentPages();
        const route = pages.length ? pages[pages.length - 1].route : '';
        Object.keys(store).forEach(k => {
          if (!handoff && store[k] && store[k].path === route) {
            handoff = store[k];
            delete store[k];
          }
        });
      }
      if (!handoff) return;

      const place = (handoff.payload && handoff.payload.place) || {};
      const lat = Number(place.lat);
      const lon = Number(place.lon);
      if (!isFinite(lat) || !isFinite(lon)) return;

      this.setData({
        activePlace: {
          name: place.name || '潮汐地点',
          lat,
          lon,
          typeIcon: '📍',
        },
      });
    } catch (e) {
      console.warn('[weather] 处理 AI 接力数据失败:', e && e.message);
    }
  },

  // 自定义导航栏：按状态栏 + 胶囊按钮实际位置计算高度，避免压住系统胶囊
  _computeNavBar() {
    let statusBarH = 20;
    let windowWidth = 375;
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      statusBarH = info.statusBarHeight || 20;
      windowWidth = info.windowWidth || 375;
    } catch (e) { /* 取不到就用默认值 */ }

    let navContentH = 44;
    let capsuleReserve = 100;
    try {
      const rect = wx.getMenuButtonBoundingClientRect();
      if (rect && rect.height) {
        // 内容行与胶囊垂直居中对齐
        navContentH = (rect.top - statusBarH) * 2 + rect.height;
        // 右侧留给系统胶囊（··· ◎），避免标题/控件被遮挡
        capsuleReserve = windowWidth - rect.left;
      }
    } catch (e) { /* 胶囊信息取不到时用默认值 */ }

    this.setData({
      statusBarH,
      navContentH,
      navBarH: statusBarH + navContentH,
      capsuleReserve,
    });
  },

  onPrivacyAgree() {
    this._privacyDeclined = false;
    // 当前若是兜底地点，同意后重新尝试定位
    if (this.data.activePlace && this.data.activePlace.isDefault) {
      this.setData({ activePlace: null });
    }
    this.loadAll();
  },

  onPrivacyDecline() {
    // 用户明确拒绝隐私授权：不调用受保护接口，直接使用兜底地点
    this._privacyDeclined = true;
    this.loadAll();
  },

  onShow() {
    // 开启「转发给好友 / 分享到朋友圈」菜单
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    // 恢复「距下一潮」倒计时
    this._startNextTideTimer();
    // 从天气详情页点“切换城市”返回：直接展开地点面板
    if (app.globalData && app.globalData.openPlacePanel) {
      app.globalData.openPlacePanel = false;
      this.openPlacePanel();
    }
    // 跨天：潮汐日历的 todayIdx / “今天”标签在数据生成时固化，日期一变必须整页重建
    if (this.data.marineLoaded && this._marineDayKey &&
        this._marineDayKey !== apiCache.todayKeyBJ()) {
      this._rollOverDay();
      return;
    }
    // 回到页面时刷新太阳位置、时间轴游标与出钓指数
    if (this.data.daylight) this._applyExtra(this._extraRaw);
    this.loadTodayScore();

    // 离开超过 10 分钟：静默刷新快变数据（实况 + 预警/降水）
    if (this.data.weatherLoaded && this._lastLoadAt &&
        Date.now() - this._lastLoadAt > 10 * 60 * 1000) {
      this.refreshFast(true);
    }
  },

  // 离开页面时暂停倒计时，避免后台空转
  onHide() {
    this._stopNextTideTimer();
  },

  onUnload() {
    this._stopNextTideTimer();
    clearTimeout(this._alertTimer);
    clearTimeout(this._errTimer);
  },

  // 自定义下拉刷新（原生指示器已在 json 中关闭）
  onPageScroll(e) {
    pullRefresh.onPageScroll(this, e);
    const show = e.scrollTop > 800;
    if (show !== this.data.showBackTop) this.setData({ showBackTop: show });
  },

  onBackTop() {
    wx.pageScrollTo({ scrollTop: 0, duration: 280 });
  },
  onPullTouchStart(e) {
    if (this.data.placePanel) return;
    pullRefresh.onTouchStart(this, e);
  },
  onPullTouchMove(e) {
    if (this.data.placePanel) return;
    pullRefresh.onTouchMove(this, e);
  },
  onPullTouchEnd() { pullRefresh.onTouchEnd(this, this.onPullDownRefresh); },
  // 在导航栏上滑动时不滚动页面、也不触发下拉刷新（与原生导航栏一致）
  onNavTouchMove() {},

  // 下拉刷新：客户端忽略本地缓存，但尊重云端 TTL（软刷新）
  // 不清理其他城市的缓存，也不强制刷新海况（计费接口）
  onPullDownRefresh() {
    return this.loadAll(true).finally(() => {
      wx.showToast({
        title: this._refreshWasCached
          ? `已是最新 · ${this.data.weatherAgeText}更新`
          : '已更新',
        icon: 'none',
      });
    });
  },

  // ══════════════════════════════════════════════════════════
  // 核心加载
  // ══════════════════════════════════════════════════════════
  // 统一兜底：任何未捕获异常都必须关闭首屏 loading，
  // 否则页面会停在“一直转圈”的状态，且看不到任何错误提示。
  async loadAll(forceRefresh = false) {
    try {
      return await this._loadAll(forceRefresh);
    } catch (e) {
      console.error('[weather] loadAll 异常:', e);
      this.setData({
        loading: false,
        errorMsg: '数据加载失败，请下拉刷新重试',
        errorClosing: false,
      });
    }
  },

  async _loadAll(forceRefresh = false) {
    // 请求序号：快速切换地点/连续下拉时，旧请求的响应不再回写，避免旧城市数据覆盖新城市
    const seq = (this._loadSeq = (this._loadSeq || 0) + 1);
    const isStale = () => this._loadSeq !== seq;
    // 只有首屏才全屏 loading；刷新时保留旧内容，避免白屏和跳回顶部
    const firstLoad = !this.data.marineLoaded && !this.data.weatherLoaded;
    this.setData({
      loading: firstLoad,
      errorClosing: false, locateDenied: false, locatePrivacy: false,
    });
    this._clearError();
    // 控制本地缓存条目数：写满 Storage 会导致缓存写入失败、反复回源
    apiCache.prune(80);

    // 确定坐标来源：收藏地点 or 定位
    let lat, lon, displayCity;
    const { activePlace } = this.data;

    if (activePlace) {
      // 使用选定地点坐标
      ({ lat, lon } = activePlace);
      displayCity = activePlace.name;
    } else if (this._privacyDeclined) {
      // 用户已拒绝隐私授权：不调用定位，直接展示兜底地点
      lat = DEFAULT_PLACE.lat;
      lon = DEFAULT_PLACE.lon;
      displayCity = DEFAULT_PLACE.name;
      this.setData({
        activePlace: DEFAULT_PLACE,
        city: DEFAULT_PLACE.name,
        isLocating: false,
        locateDenied: false,
        errorClosing: false,
        errorMsg: `未同意隐私授权，已显示${DEFAULT_PLACE.name}；可点击上方地点搜索其他城市`,
      });
    } else {
      // 默认沿用上次使用的城市（坐标 + 城市名都持久化），首屏不等定位；
      // 只有用户确认切换（_pendingGeo）时才改用新坐标
      const pending = this._pendingGeo;
      this._pendingGeo = null;
      // 用户主动点「使用当前定位」时跳过城市快照，强制走 GPS
      const forceLocate = this._forceLocate;
      this._forceLocate = false;
      const cachedPlace = forceLocate ? null : (pending || this._readLastPlace() || this._readLastGeo());
      if (cachedPlace) {
        lat = cachedPlace.lat;
        lon = cachedPlace.lon;
        displayCity = cachedPlace.name || null;
        this.setData({
          isLocating: false,
          city: cachedPlace.name || this.data.city || '定位中…',
        });
        // 每个页面实例只校正一次；后台发现跨城市才询问用户，不自动切换
        if (!this._geoCorrected && !pending) {
          this._geoCorrected = true;
          this._refreshGeoInBackground(seq, lat, lon);
        }
      } else {
        // GPS 定位
        this.setData({ isLocating: true, city: '定位中…' });
        try {
          const pos = await this._getLocation();
          lat = pos.latitude;
          lon = pos.longitude;
          displayCity = null;  // 由 getWeatherBundle 返回城市名
          // 记录真实定位，供首页/我的出钓指数复用，避免两地数据不一致
          try { wx.setStorageSync('lastGeo', { lat, lon, ts: Date.now() }); } catch (e) {}
          this._privacyDeclined = false;
        } catch (err) {
          console.error('[weather] 定位失败:', err && err.code, err && err.message);
          // 定位不可用时兜底默认城市，保证页面有数据
          lat = DEFAULT_PLACE.lat;
          lon = DEFAULT_PLACE.lon;
          displayCity = DEFAULT_PLACE.name;
          this._handleLocateFail(err);
        }
        this.setData({ isLocating: false });
      }
    }

    // 定位期间用户已切换地点：本次结果作废
    if (isStale()) return;

    // ── 本地缓存 key ──────────────────────────────────────
    this._coords = { lat, lon };
    const coordKey = `${lat.toFixed(3)},${lon.toFixed(3)}`;
    if (this._timesKey !== coordKey) {
      this._times = {};
      this._timesKey = coordKey;
    }
    this._times = this._times || {};

    const marineKey  = apiCache.geoKey('marine',  lat, lon);
    const marine10Key = apiCache.geoKey('marine10', lat, lon);
    const weatherKey = apiCache.geoKey('weather', lat, lon);
    const atmosKey   = apiCache.geoKey('atmos',   lat, lon);
    const astroKey   = apiCache.geoKey('astro',   lat, lon);
    const indexKey   = apiCache.geoKey('indices', lat, lon);
    const nowKey     = apiCache.geoKey('extra_now', lat, lon);

    let mEntry       = apiCache.getEntry(marineKey);
    const m10Entry   = apiCache.getEntry(marine10Key);
    const wEntry     = apiCache.getEntry(weatherKey);
    const aEntry     = apiCache.getEntry(atmosKey);
    let astroEntry   = apiCache.getEntry(astroKey);
    let idxEntry     = apiCache.getEntry(indexKey);
    const nowEntry   = apiCache.getEntry(nowKey);

    // 日出日落/月相（12h）、钓鱼指数（6h）按天变化，跨天后整体错一天，直接丢弃重取
    if (astroEntry && !apiCache.isSameDayBJ(astroEntry.cachedAt)) {
      apiCache.remove(astroKey);
      astroEntry = null;
    }
    if (idxEntry && !apiCache.isSameDayBJ(idxEntry.cachedAt)) {
      apiCache.remove(indexKey);
      idxEntry = null;
    }

    // 旧版本缓存可能缺少字段，直接丢弃，避免渲染时崩溃；
    // 跨天的海况缓存整体错一天，同样丢弃并重取
    if (mEntry && (!this._isValidMarine(mEntry.data) || !apiCache.isMarineToday(mEntry.data))) {
      apiCache.remove(marineKey);
      mEntry = null;
    }

    // 已扩到 10 天的海况缓存优先使用：扩天是计费请求，不应每次滑动都重新拉
    if (m10Entry && this._isValidMarine(m10Entry.data) && apiCache.isMarineToday(m10Entry.data)) {
      mEntry = m10Entry;
      // 出钓指数（goScoreService）只读 marine key：同步写一份，
      // 否则会为同一份海况再发起一次 2.5s 级别的计费调用
      if (!apiCache.getEntry(marineKey)) {
        apiCache.set(marineKey, m10Entry.data, apiCache.TTL.marine);
      }
      if (this.data.tideDays < 10) this.setData({ tideDays: 10 });
    } else if (m10Entry) {
      apiCache.remove(marine10Key);
    }

    // 下拉只强制刷新快变数据；海况（计费）与气压（1小时）仍优先走缓存
    const cachedMarine  = mEntry ? mEntry.data : null;
    const cachedWeather = (!forceRefresh && wEntry) ? wEntry.data : null;
    const cachedAtmos   = aEntry ? aEntry.data : null;

    // 扩展数据（天文/指数/预警）是否还缺：失败负缓存也算“已有”，避免反复重试
    const needWeather = !cachedWeather;
    const needAtmos   = !cachedAtmos;
    const needExtra   = !astroEntry || !idxEntry || !nowEntry;
    // 分钟级降水按需请求：用缓存里的气压/预报先判断，够了才多花一次上游调用
    const needRain = needExtra && needRainSoon(
      { byDay: (cachedAtmos && cachedAtmos.byDay) || this._atmosByDay || {} },
      { forecast: (cachedWeather && cachedWeather.forecast) || this.data.forecast }
    );

    // ── 第一段：海况 / 实况+气压+扩展（并行）────────────────
    // 实况、气压、扩展合并成一次 getWeatherBundle 调用（旧版为 3 次独立调用）
    const tasks = [];
    if (!cachedMarine) {
      tasks.push({
        key: 'marine',
        fn: wx.cloud.callFunction({
          name: 'getMarineData',
          data: { lat, lon, tideDays: this.data.tideDays, compact: true },
        }),
      });
    }
    const needBundle = needWeather || needAtmos || needExtra;
    if (needBundle) {
      tasks.push({
        key: 'bundle',
        fn: weatherApi.fetchBundle({ lat, lon, withWeather: needWeather, withAtmos: needAtmos, withExtra: needExtra, needRain }),
      });
    }

    let freshMarine = null, freshWeather = null, freshAtmos = null, freshExtra = null;
    const fromCloudCache = { marine: false, weather: false, atmos: false, extra: false };
    const cloudCachedAt  = { marine: null, weather: null, atmos: null, extra: null };

    if (tasks.length) {
      const results = await Promise.allSettled(tasks.map(t => t.fn));
      results.forEach((r, i) => {
        if (r.status !== 'fulfilled') return;
        const key = tasks[i].key;
        if (key === 'bundle') {
          const b = r.value;
          if (!b || !b.ok || !b.result) return;
          const br = b.result;
          const d  = br.data || {};
          const fc = br._fromCache || {};
          const ca = br._cachedAt || {};
          fromCloudCache.weather = !!fc.weather;
          fromCloudCache.atmos   = !!fc.atmos;
          fromCloudCache.extra   = !!fc.extra;
          cloudCachedAt.weather = ca.weather || null;
          cloudCachedAt.atmos   = ca.atmos || null;
          cloudCachedAt.extra   = ca.extra || null;
          if (d.weather) freshWeather = d.weather;
          if (d.atmos)   freshAtmos = d.atmos;
          if (d.extra) {
            // 附上聚合函数带来的分模块缓存标记，后续与旧函数的 _cache 用法保持一致
            freshExtra = Object.assign({}, d.extra, { _cache: (br._cache && br._cache.extra) || null });
          }
          return;
        }
        const res = r.value && r.value.result;
        if (!res || !res.success) return;
        const d = res.data;
        if (d == null) return;
        fromCloudCache[key] = !!res._fromCache;
        cloudCachedAt[key]  = res._cachedAt || null;
        if (key === 'marine') {
          if (this._isValidMarine(d)) {
            freshMarine = d;
            // 只缓存“今天”的数据，避免跨天旧快照被复用；
            // 已扩到 10 天时写入独立 key，下次直接复用、不再重复付费拉取
            if (apiCache.isMarineToday(d)) {
              apiCache.set(marineKey, d, apiCache.TTL.marine);
              if (this.data.tideDays >= 10) apiCache.set(marine10Key, d, apiCache.TTL.marine);
            }
          }
        } else if (key === 'weather') {
          freshWeather = d;
        } else if (key === 'atmos') {
          freshAtmos = d;
        } else if (key === 'extra') {
          freshExtra = d;
        }
      });
    }

    // 聚合函数没拿到的那部分直接按失败处理（旧云函数已下线，不再回退）

    if (freshWeather) apiCache.set(weatherKey, freshWeather, apiCache.TTL.weather_live);
    if (freshAtmos)   apiCache.set(atmosKey, freshAtmos, apiCache.TTL.atmos);

    const marineData  = freshMarine  || cachedMarine;
    const weatherData = freshWeather || cachedWeather;
    const atmosData   = freshAtmos   || cachedAtmos;
    // 期间用户又切了地点：丢弃这批响应，交给最新一次 loadAll 渲染
    if (isStale()) return;
    const marineFromCache  = !freshMarine && !!cachedMarine;
    // 云端也可能返回缓存，这种情况下同样算“缓存数据”
    const weatherFromCache = !freshWeather && (!!cachedWeather || (forceRefresh && fromCloudCache.weather));

    const nowMs = Date.now();
    const tsOf = iso => (iso ? new Date(iso).getTime() : nowMs);

    if (freshMarine) {
      this._times.marine = fromCloudCache.marine ? tsOf(cloudCachedAt.marine) : nowMs;
    } else if (mEntry?.cachedAt) {
      this._times.marine = mEntry.cachedAt;
    }
    if (freshWeather) {
      this._times.weather = fromCloudCache.weather ? tsOf(cloudCachedAt.weather) : nowMs;
    } else if (wEntry?.cachedAt) {
      this._times.weather = wEntry.cachedAt;
    }
    if (freshAtmos) {
      this._times.atmos = fromCloudCache.atmos ? tsOf(cloudCachedAt.atmos) : nowMs;
    } else if (aEntry?.cachedAt) {
      this._times.atmos = aEntry.cachedAt;
    }

    // ── 应用数据 ──────────────────────────────────────────
    if (marineData) {
      this._applyMarineData(marineData, atmosData);
    } else {
      this.setData({ errorMsg: '海洋数据加载失败，请下拉刷新重试', errorClosing: false });
    }

    if (weatherData) {
      // 城市名兜底：天气数据可能来自旧缓存/缺字段响应，不能让已有的城市名被空值覆盖
      const city = cleanCityName(displayCity) || cleanCityName(weatherData.city)
        || cleanCityName(this.data.city) || '当前位置';
      const wm = buildWeatherMetrics(weatherData.current);
      this.setData({
        city,
        weather: weatherData.current,
        forecast: weatherData.forecast,
        dailyRows: this._enrichDailyRows(buildDailyRows(weatherData.forecast)),
        weatherMetrics: wm,
        weatherMetricsCore: wm.slice(0, 4),
        weatherMetricsMore: wm.slice(4),
        weatherLoaded: true,
      });
      // 记住当前城市（坐标 + 名称），下次打开直接沿用
      if (!this.data.activePlace && city && city !== '当前位置') {
        this._writeLastPlace({ lat, lon, name: city });
      }
      this._syncSelectedDaily();
      this._refreshNearbyTip(atmosData ? atmosData.byDay : {});
    } else {
      this.setData({ city: cleanCityName(displayCity) || cleanCityName(this.data.city) || '当前位置' });
    }

    // 出钓指数：页面唯一来源，海况就绪后按本次请求的坐标重算
    // 传入 lat/lon，防止算分时 this._coords 已被下一次切城覆盖
    if (marineData) this.loadTodayScore({ force: true, lat, lon });

    // 核心数据已就绪：先解除首屏 loading，天光等扩展数据随后补齐
    if (firstLoad) this.setData({ loading: false });

    // ── 第二段：天光/指数/预警（已随第一段聚合请求取回，不再单独调用）──
    let extraData = {
      sun:      astroEntry ? astroEntry.data.sun      : null,
      moon:     astroEntry ? astroEntry.data.moon     : null,
      fishing:  idxEntry   ? idxEntry.data.fishing    : null,
      warnings: nowEntry   ? (nowEntry.data.warnings || []) : [],
      minutely: nowEntry   ? (nowEntry.data.minutely || null) : null,
      minutelyRequested: nowEntry ? !!nowEntry.data.minutelyRequested : false,
      modules:  nowEntry   ? (nowEntry.data.modules || null) : null,
    };
    // 失败负缓存没有真实数据，不要把它当“更新于”时间展示
    if (astroEntry?.cachedAt && !apiCache.isFailed(astroEntry)) this._times.astro = astroEntry.cachedAt;
    if (idxEntry?.cachedAt   && !apiCache.isFailed(idxEntry))   this._times.indices = idxEntry.cachedAt;
    if (nowEntry?.cachedAt)   this._times.now = nowEntry.cachedAt;

    let extraFailed = false;
    // 缓存里记录了上次的分模块状态，失败状态要延续展示
    const cachedMods = extraData.modules || {};
    if (['astro', 'indices', 'warning'].some(k => cachedMods[k] === 'fail')) extraFailed = true;

    if (freshExtra && freshExtra.source !== 'none') {
      const d = freshExtra;
      extraData = {
        sun:      d.sun || extraData.sun,
        moon:     d.moon || extraData.moon,
        fishing:  d.fishing || extraData.fishing,
        warnings: Array.isArray(d.warnings) ? d.warnings : extraData.warnings,
        minutely: d.minutely !== undefined ? d.minutely : extraData.minutely,
        minutelyRequested: needRain,
        modules: d.modules || null,
      };
      // 分模块失败：只提示，不掩盖其它模块的数据
      const mods = d.modules || {};
      extraFailed = ['astro', 'indices', 'warning'].some(k => mods[k] === 'fail') ||
        (needRain && mods.minutely === 'fail');
      const at = d.cachedAt || {};
      const exAt = d.expiresAt || {};
      const cacheFlag = d._cache || {};
      if (d.sun || d.moon) {
        apiCache.set(astroKey, { sun: d.sun, moon: d.moon }, apiCache.ttlUntil(exAt.astro, apiCache.TTL.astro));
        this._times.astro = cacheFlag.astro === false ? nowMs : tsOf(at.astro);
      } else {
        // 天文接口失败：写 30 分钟负缓存，避免每次进页重复请求同一批失败接口
        // （日出日落仍由本地 NOAA 算法兜底，界面不空）
        apiCache.setFailed(astroKey, 30 * 60 * 1000);
      }
      if (d.fishing) {
        apiCache.set(indexKey, { fishing: d.fishing }, apiCache.ttlUntil(exAt.indices, apiCache.TTL.indices));
        this._times.indices = cacheFlag.indices === false ? nowMs : tsOf(at.indices);
      } else {
        apiCache.setFailed(indexKey, 60 * 60 * 1000);
      }
      apiCache.set(nowKey, {
        warnings: extraData.warnings,
        minutely: extraData.minutely,
        minutelyRequested: needRain,
        modules: d.modules || null,
      }, apiCache.ttlUntil(exAt.now, apiCache.TTL.extra_now));
      this._times.now = cacheFlag.now === false ? nowMs : tsOf(at.now);
    } else if (needExtra && !freshExtra) {
      // 聚合与回退都没拿到扩展数据：不阻塞主流程，标记失败态交给用户手动重试
      extraFailed = true;
    }

    // 首屏冷启动时还没有逐小时预报，分钟降水可能漏判：这种情况不写预警缓存，
    // 让下一次静默刷新（此时已拿到气压/预报）再补一次，避免首屏多打一次上游调用
    if (freshExtra && !needRain && needRainSoon(atmosData, weatherData)) {
      apiCache.remove(nowKey);
    }

    // 扩展数据返回时用户已切地点：不再回写旧城市的日出日落/预警
    if (isStale()) return;
    this._extraRaw = extraData;
    // 和风扩展（失败时用本地日出日落兜底，不阻塞主流程）
    this._applyExtra(extraData);

    // ── 缓存状态仅在下拉刷新时以 toast 提示 ───────────────
    this._refreshWasCached = weatherFromCache;
    this._lastLoadAt = Date.now();

    this.setData({
      loading: false,
      marineFromCache,
      weatherFromCache,
      extraFailed,
      marineUpdatedAt:  this._times.marine  || null,
      weatherUpdatedAt: this._times.weather || null,
      marineAgeText:  ageText(this._times.marine),
      weatherAgeText: ageText(this._times.weather),
      updateAgeText:  this._updateAgeText(),
      astroAgeText:   ageText(this._times.astro),
    });
  },

  // ── 局部刷新：实况 + 预警/降水（快变数据）─────────────────
  async refreshFast(silent) {
    const isSilent = silent === true;   // 兼容 WXML 事件对象
    if (this._refreshingFast) return;
    // 手动刷新节流：1 分钟内重复点击只提示
    const last = this._times && this._times.weather;
    if (!isSilent && last && Date.now() - last < 60 * 1000) {
      wx.showToast({ title: '刚刚已更新', icon: 'none' });
      return;
    }
    const { lat, lon } = this._coords || {};
    if (lat == null) return;

    const wKey = apiCache.geoKey('weather', lat, lon);
    const nowKey = apiCache.geoKey('extra_now', lat, lon);
    const wEntry = apiCache.getEntry(wKey);
    const nowEntry = apiCache.getEntry(nowKey);
    // 静默刷新：实况与预警缓存都还新鲜，就没有必要再发云函数调用
    if (isSilent && wEntry && nowEntry) return;

    this._refreshingFast = true;
    if (!isSilent) this.setData({ refreshingFast: true });
    try {
      // 静默刷新时实况仍新鲜：跳过实况，只补预警/降水
      const needWeatherCall = !isSilent || !wEntry;
      const needExtraCall = !nowEntry;
      // 分钟级降水按需请求：未来 6 小时有降水才花这次上游调用
      const needRain = needExtraCall
        ? needRainSoon({ byDay: this._atmosByDay }, { forecast: this.data.forecast })
        : false;

      // 实况 + 预警/降水合并成一次聚合调用（旧版是 2 次），失败时回退到旧云函数
      let weatherRes = null;
      let extraRes = null;
      if (needWeatherCall || needExtraCall) {
        const b = await weatherApi.fetchBundle({
          lat, lon,
          withWeather: needWeatherCall,
          withAtmos: false,
          withExtra: needExtraCall,
          needRain,
        });
        if (b.ok) {
          const bd = b.result.data || {};
          const bf = b.result._fromCache || {};
          const bc = b.result._cachedAt || {};
          if (bd.weather) {
            weatherRes = { success: true, data: bd.weather, _fromCache: !!bf.weather, _cachedAt: bc.weather || null };
          }
          if (bd.extra) {
            extraRes = {
              success: true,
              data: Object.assign({}, bd.extra, { _cache: (b.result._cache && b.result._cache.extra) || null }),
            };
          }
        }
        // 期间切了城市：丢弃旧坐标的响应
        if (!this._sameCoords(lat, lon)) return;
      }

      if (weatherRes) {
        const r = weatherRes;
        if (r?.success && r.data) {
          const d = r.data;
          apiCache.set(wKey, d, apiCache.TTL.weather_live);
          this._times = this._times || {};
          this._times.weather = r._fromCache && r._cachedAt
            ? new Date(r._cachedAt).getTime() : Date.now();
          const nextForecast = d.forecast || this.data.forecast;
          const wm = buildWeatherMetrics(d.current || this.data.weather);
          this.setData({
            weather: d.current || this.data.weather,
            forecast: nextForecast,
            dailyRows: this._enrichDailyRows(buildDailyRows(nextForecast)),
            weatherMetrics: wm,
            weatherMetricsCore: wm.slice(0, 4),
            weatherMetricsMore: wm.slice(4),
            weatherUpdatedAt: this._times.weather,
            weatherAgeText: ageText(this._times.weather),
            updateAgeText: this._updateAgeText(),
          });
          this._syncSelectedDaily();
          this._refreshNearbyTip();
          this.loadTodayScore({ force: true });
        }
      }

      // 预警/分钟降水：本地缓存未过期就不请求
      if (extraRes) {
        const er = extraRes;
        if (er.success && er.data && er.data.source !== 'none') {
          const d = er.data;
          const nowData = {
            warnings: Array.isArray(d.warnings) ? d.warnings : [],
            minutely: d.minutely || null,
            minutelyRequested: needRain,
            modules: d.modules || null,
          };
          apiCache.set(nowKey, nowData, apiCache.ttlUntil(
            d.expiresAt && d.expiresAt.now, apiCache.TTL.extra_now));
          this._times = this._times || {};
          const cacheFlag = d._cache || {};
          this._times.now = cacheFlag.now === false
            ? Date.now() : (d.cachedAt?.now ? new Date(d.cachedAt.now).getTime() : Date.now());
          const mods = d.modules || {};
          const extraFailed = ['astro', 'indices', 'warning'].some(k => mods[k] === 'fail') ||
            (needRain && mods.minutely === 'fail');
          this._extraRaw = Object.assign({}, this._extraRaw || {}, {
            warnings: nowData.warnings || [],
            minutely: d.minutely || null,
            minutelyRequested: needRain || !!(this._extraRaw && this._extraRaw.minutelyRequested),
          });
          this.setData({
            warnings: nowData.warnings,
            minutelyText: (d.minutely && d.minutely.summary) ||
              (needRain ? '未来两小时无明显降水' : ''),
            minutelyHasRain: !!(d.minutely && d.minutely.hasRain),
            warnModalShow: false,
            extraFailed,
          });
          this._notifyNewWarning(nowData.warnings);
        }
      }

      if (!isSilent) {
        wx.showToast({
          title: this.data.weatherAgeText === '刚刚' ? '已更新' : `已更新 · ${this.data.weatherAgeText}`,
          icon: 'none',
        });
      }
    } catch (e) {
      console.warn('[weather] refreshFast 失败:', e && (e.errMsg || e.message));
      if (!isSilent) wx.showToast({ title: '刷新失败，请稍后再试', icon: 'none' });
    } finally {
      this._refreshingFast = false;
      if (!isSilent) this.setData({ refreshingFast: false });
    }
  },

  // ── 局部刷新：仅海况（计费接口，10 分钟内不重复请求）──────
  // silent: 静默扩展潮汐天数，不弹 toast、不受 10 分钟限制、不写客户端缓存
  async refreshMarine(silent, tideDays) {
    const isSilent = silent === true;
    const days = Math.min(10, Math.max(7, parseInt(tideDays, 10) || this.data.tideDays || 7));
    if (this.data.refreshingMarine) return;
    const last = this._times && this._times.marine;
    if (!isSilent && last && Date.now() - last < 10 * 60 * 1000) {
      wx.showToast({ title: `海况${ageText(last)}已更新`, icon: 'none' });
      return;
    }
    const { lat, lon } = this._coords || {};
    if (lat == null) return;

    if (!isSilent) this.setData({ refreshingMarine: true });
    try {
      const res = await wx.cloud.callFunction({
        name: 'getMarineData',
        data: { lat, lon, tideDays: days, compact: true },
      });
      // 期间切了城市：旧坐标的海况不再回写
      if (!this._sameCoords(lat, lon)) return;
      const r = res.result;
      if (r?.success && this._isValidMarine(r.data)) {
        if (apiCache.isMarineToday(r.data)) {
          // 扩到 10 天的结果也缓存（独立 key），避免每次滑到远端日期都重新请求计费接口
          // 同时同步一份 7 天 key：出钓指数只读 marine，缺这份会再触发一次计费调用
          apiCache.set(
            apiCache.geoKey('marine', lat, lon),
            r.data,
            apiCache.TTL.marine
          );
          if (days >= 10) {
            apiCache.set(apiCache.geoKey('marine10', lat, lon), r.data, apiCache.TTL.marine);
          }
        }
        this._times = this._times || {};
        this._times.marine = r._fromCache && r._cachedAt
          ? new Date(r._cachedAt).getTime() : Date.now();
        this._applyMarineData(r.data, { byDay: this._atmosByDay });
        // 用户主动刷新海况：指数按新数据重算（静默扩天不影响今天，跳过）
        if (!isSilent) this.loadTodayScore({ force: true });
        this.setData({
          marineUpdatedAt: this._times.marine,
          marineAgeText: ageText(this._times.marine),
          updateAgeText: this._updateAgeText(),
        });
        if (!isSilent) {
          wx.showToast({
            title: r._fromCache ? '已读取最近一次海况' : '海况已更新',
            icon: 'none',
          });
        }
      } else if (!isSilent) {
        wx.showToast({ title: '海况刷新失败', icon: 'none' });
      }
    } catch (e) {
      console.warn('[weather] refreshMarine 失败:', e && (e.errMsg || e.message));
      if (!isSilent) wx.showToast({ title: '海况刷新失败', icon: 'none' });
    } finally {
      if (!isSilent) this.setData({ refreshingMarine: false });
    }
  },

  // 校验海况数据结构（兼容旧版本缓存 / 云端返回异常）
  _isValidMarine(d) {
    return !!(d && d.currentData &&
      Array.isArray(d.tideChart24h) &&
      Array.isArray(d.allDays) && d.allDays.length > 0);
  },

  // 临近天气提示：实况或逐小时预报变化时刷新，文案不变则不触发渲染
  _refreshNearbyTip(byDay) {
    const map = byDay || this._atmosByDay || {};
    const tip = buildNearbyTip(map, this.data.weather, new Date());
    // 曲线只在「今天」视图下刷新，避免覆盖选中未来日时展示的当日曲线
    const isTodayView = this.data.dayView === 'today';
    const hourCurve = isTodayView
      ? hourCurveUtil.buildHourCurve(hourCurveUtil.buildHourly(map, Date.now()))
      : this.data.hourCurve;
    const prev = this.data.nearbyTip;
    const sameTip = (!prev && !tip) || (prev && tip && prev.text === tip.text);
    const nextSrc = (hourCurve && hourCurve.src) || '';
    const sameList = nextSrc === ((this.data.hourCurve && this.data.hourCurve.src) || '');
    if (sameTip && sameList) return;
    this.setData({ nearbyTip: tip || null, hourCurve });
  },

  _applyMarineData(d, atmosData) {
    // 数据不完整时直接跳过，避免渲染崩溃
    if (!this._isValidMarine(d)) {
      console.warn('[weather] 海况数据不完整，已跳过渲染:', d && Object.keys(d));
      return;
    }
    const {
      currentData, tideChart24h, todayExtremes, tomorrowExtremes,
      dailyForecast, hourlyForecast48h,
      allDays = [], todayIdx = 0, tideMeta = null,
    } = d;

    // 云端 compact 响应省掉了两份派生数据，这里从 allDays 还原，兼容旧版完整响应
    const days48 = (Array.isArray(hourlyForecast48h) && hourlyForecast48h.length)
      ? hourlyForecast48h
      : [].concat(
        (allDays[todayIdx] && allDays[todayIdx].hourly) || [],
        (allDays[todayIdx + 1] && allDays[todayIdx + 1].hourly) || []
      );
    const dailyList = (Array.isArray(dailyForecast) && dailyForecast.length)
      ? dailyForecast
      : allDays.filter(day => day && !day.isPast).map(day => ({
        date:           day.date,
        dateLabel:      day.dateLabel,
        waveHeightMax:  day.waveHeightMax,
        waveDesc:       day.waveDesc,
        waveDirStr:     day.waveDirStr,
        wavePeriodMax:  day.wavePeriodMax,
        swellHeightMax: day.swellHeightMax,
      }));

    // 补次日 00:00 作为 24:00 终点，曲线铺满 0–24 时轴（逐时表本身只有 00–23 整点）
    const nextTideFirst = allDays[todayIdx + 1] && allDays[todayIdx + 1].tideChart && allDays[todayIdx + 1].tideChart[0];
    const tideChartDisplay = withDayClose(tideChart24h, nextTideFirst ? nextTideFirst.level : null);
    const {
      points: chartPoints,
      axisMin, axisMax, minLevel, maxLevel,
    } = buildChartPoints(tideChartDisplay);
    const levels = tideChartDisplay.map(t => t.level).filter(v => v != null);
    const extremePoints  = markExtremePoints(chartPoints, todayExtremes);

    // “现在”按数据快照时刻计算，跨天/陈旧数据时不会把当前钟点套到旧曲线上
    const snapTs         = (this._times && this._times.marine) || Date.now();
    const nowHour        = new Date(snapTs).getHours();
    const msl            = currentData?.seaLevelMSL ?? 0;
    const todayDay       = allDays[todayIdx] || {};
    const todayIsStation = String(todayDay.tideSource || '').indexOf('qweather') === 0;
    // 当前潮高的真实基准面：优先用服务端标记，旧缓存按当天数据源推断
    const seaLevelDatum  = currentData?.seaLevelDatum ||
      ((tideMeta && tideMeta.datum === 'station' && todayIsStation) ? 'station' : 'msl');
    // 同一天内的刷新保留用户选中的日期，只有跨天时才归位到今天
    const prevDayKey = this._marineDayKey;
    this._marineDayKey = todayDay.date || null;
    const dayChanged = !!prevDayKey && prevDayKey !== todayDay.date;

    // 赶海指数：模型数据按 MSL 绝对潮位；验潮站数据按当日潮位区间相对位置
    let ganHaiScore;
    if (tideMeta && tideMeta.datum === 'station' && levels.length) {
      const minL = Math.min(...levels), maxL = Math.max(...levels);
      const rel = maxL > minL ? (msl - minL) / (maxL - minL) : 0.5;
      ganHaiScore = rel < 0.15 ? 5 : rel < 0.3 ? 4 : rel < 0.5 ? 3 : rel < 0.75 ? 2 : 1;
    } else {
      ganHaiScore = msl < -0.8 ? 5 : msl < -0.5 ? 4 : msl < -0.2 ? 3 : msl < 0.2 ? 2 : 1;
    }

    // 大气数据按日期分组存储
    const atmosByDay = atmosData?.byDay || {};

    // 今日洞察：最佳窗口、月相、潮型、气压
    const today       = allDays[todayIdx] || {};
    const todayAtmos  = atmosByDay[today.date] || [];
    const todayScores = scoreCore.scoreDay(today.hourly || [], todayAtmos);
    const moonInfo    = getMoonInfo(new Date());
    const tideType    = tideUtils.getTideType(allDays, todayIdx);
    const pressure    = getPressureInfo(todayAtmos, nowHour);
    // 本次 payload 实际覆盖的验潮站天数（连续算到第一个模型日为止）
    let stationDays = 0;
    for (let i = todayIdx; i < allDays.length; i++) {
      if (String(allDays[i].tideSource || '').indexOf('qweather') === 0) stationDays++;
      else break;
    }

    // 刷新（onShow 静默刷新/下拉/补拉验潮站）不应把选中日期拉回今天；
    // 按「日期」而不是数组下标恢复选中，避免 allDays 变化时错位到别的天
    const prevSelected = this.data.selectedDayIdx;
    const prevSelectedDate = this._selectedDate ||
      (allDays[prevSelected] && allDays[prevSelected].date);
    let selectedIdx = todayIdx;
    if (!dayChanged && this.data.marineLoaded && prevSelectedDate) {
      const byDate = allDays.findIndex(d => d.date === prevSelectedDate);
      if (byDate >= 0) selectedIdx = byDate;
    }
    this._selectedDate = allDays[selectedIdx] ? allDays[selectedIdx].date : null;
    // 日历格需要每天的大/中/小潮标记，统一在渲染前补上
    const allDaysAnnotated = tideUtils.annotateDayTideTypes(allDays);
    // 日期条含历史：过去 7 天只有潮汐/浪况，天气维度没有回算数据
    const stripDays = [];
    for (let i = 0; i < allDaysAnnotated.length; i++) {
      const d = allDaysAnnotated[i];
      if (!d || !d.date) continue;
      // 当日天气：逐小时大气数据（含气温）聚合出 天气图标 + 高/低温；
      // 历史日没有回算天气，留空即可
      const atmosRows = Array.isArray(atmosByDay[d.date]) ? atmosByDay[d.date] : null;
      let wxText = '';
      if (atmosRows && atmosRows.length) {
        const temps = atmosRows.map(r => Number(r.tempAir)).filter(Number.isFinite);
        const midRow = atmosRows[Math.min(12, atmosRows.length - 1)] || atmosRows[0];
        const icon = hourCurveUtil.labelIcon(midRow && midRow.wmoLabel) || '';
        const tempTxt = temps.length
          ? `${Math.round(Math.max.apply(null, temps))}°/${Math.round(Math.min.apply(null, temps))}°`
          : '';
        wxText = icon && tempTxt ? `${icon} ${tempTxt}` : (icon || tempTxt);
      }
      stripDays.push({
        idx: i,
        key: d.date,
        weekText: i === todayIdx ? '今天' : (d.weekLabel || ''),
        dateText: `${Number(d.date.slice(5, 7))}/${Number(d.date.slice(8, 10))}`,
        wxText,
        tideText: d.tideTypeLabel || '',
        isPast: !!d.isPast,
      });
    }

    // 大气逐日数据只存实例字段（不参与渲染）
    this._atmosByDay = atmosByDay;
    // 兼容旧缓存 / 旧云函数返回的 tideState（没有 short 字段）
    const curData = currentData
      ? Object.assign({}, currentData, {
          tideState: Object.assign({}, currentData.tideState || {}, {
            short: tideShortOf(currentData.tideState),
          }),
        })
      : currentData;

    this.setData({
      currentData: curData, tideChart24h: tideChartDisplay, chartPoints, extremePoints,
      seaLevelDatum,
      tideDays: Math.max(7, Math.min(10, stationDays)),
      // 潮高使用当地潮汐基准面，Y 轴从 0 起
      chartMinLevel: minLevel != null ? minLevel : 0,
      chartMaxLevel: maxLevel != null ? maxLevel : 0,
      chartAxisMin:  axisMin,
      chartAxisMax:  axisMax,
      currentPointX:  xOfHour(nowHour),
      todayExtremes, tomorrowExtremes,
      dailyForecast: dailyList, hourlyForecast48h: days48,
      waveBarScale: computeWaveBarScale(days48),
      gangHaiScore:   ganHaiScore,
      marineLoaded: true,
      allDays: allDaysAnnotated, todayIdx,
      // 潮汐就绪后补全未来 7 天行的潮型与出钓等级
      dailyRows: this._enrichDailyRows(this.data.dailyRows, allDaysAnnotated),
      stripDays,
      // 首次渲染把「今天」滚到日期条可视区，历史日在左侧
      dayStripAnchor: this.data.dayStripAnchor || `ds-${todayIdx}`,
      tideMeta,
      selectedDayIdx: selectedIdx,
      todayBestWindows: todayScores.bestWindows || [],
      moonInfo,
      tideTypeInfo:     tideType,
      tideRange:        tideType ? tideType.range : null,
      pressureNow:      pressure.now != null ? Math.round(pressure.now) : null,
      // 无 3 小时变化时不展示占位文案，避免「变化 --」噪声
      pressureTrend:    pressure.delta == null ? '' : pressure.trendText,
      updateAgeText:    this._updateAgeText(),
      pressureDelta:    pressure.delta,
      nextTide:         buildNextTide(todayExtremes, tomorrowExtremes, new Date()),
      tideConfidence:   buildTideConfidence(tideMeta),
    });

    this._applyDayChart(selectedIdx, allDaysAnnotated, selectedIdx === todayIdx ? nowHour : -1, atmosByDay);
    this._applyDayView(selectedIdx);
    this._chartRect = null;
    this._refreshNearbyTip(atmosByDay);
    this._startNextTideTimer();
  },

  // ── 「距下一潮」倒计时：随手机系统时间每秒校准 ──────────────
  _startNextTideTimer() {
    this._stopNextTideTimer();
    const hasChart = (this.data.tideChart24h || []).length > 1;
    if (!hasChart && !this.data.nextTide) return;
    this._nextTideTimer = setInterval(() => {
      this._syncNowTide();
      this._tickNextTide();
    }, 1000);
  },

  _stopNextTideTimer() {
    if (this._nextTideTimer) {
      clearInterval(this._nextTideTimer);
      this._nextTideTimer = null;
    }
  },

  // 跨天重载：零点后应用仍停留在前台时，也要整页重建，
  // 让「今天」滚到新日期，「现在」游标从昨天的 24:00 归位到新一天曲线的 0:00
  _rollOverDay() {
    if (this._dayRolling) return;
    // 重载失败时避免每秒重试：跨天重载每 60 秒最多触发一次
    const now = Date.now();
    if (this._lastRollAt && now - this._lastRollAt < 60 * 1000) return;
    this._lastRollAt = now;
    this._dayRolling = true;
    this.loadAll().finally(() => {
      this._dayRolling = false;
      // 重载后强制下一拍按当前分钟重算游标与当前潮高
      this._lastNowMinute = -1;
    });
  },

  _tickNextTide() {
    // 跨天检测（每秒执行）：应用一直在前台跨过零点时也要及时重载
    if (this.data.marineLoaded && this._marineDayKey &&
        this._marineDayKey !== apiCache.todayKeyBJ()) {
      this._rollOverDay();
      return;
    }
    // 每分钟校准一次临近天气提示（跨整点后 1-2 小时窗口会变化）
    const minute = new Date().getMinutes();
    if (minute !== this._lastTipMinute) {
      this._lastTipMinute = minute;
      this._refreshNearbyTip();
    }
    const nt = this.data.nextTide;
    if (!nt || !nt.targetAt) {
      // 没有下一潮数据时，若仍有潮汐曲线，保持计时器以继续刷新当前潮高
      if ((this.data.tideChart24h || []).length < 2) this._stopNextTideTimer();
      return;
    }
    const remain = nt.targetAt - Date.now();
    if (remain <= 0) {
      // 已到潮时：重新计算下一次高低潮，继续倒计时
      const next = buildNextTide(this.data.todayExtremes, this.data.tomorrowExtremes, new Date());
      this.setData({ nextTide: next });
      if (!next || !next.targetAt) this._stopNextTideTimer();
      return;
    }
    const inText = countdownText(remain);
    if (inText !== nt.inText) this.setData({ 'nextTide.inText': inText });
  },

  // 当前潮高随系统时间推进：按分钟在 24h 潮汐曲线上线性插值
  // 仅当曲线所属日期就是今天时生效；跨天旧数据保持快照值，避免把今天的钟点套到昨天曲线上
  _syncNowTide() {
    // 拖动探针时不重算游标，避免打断查看
    if (this.data.probeVisible) return;
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    if (minutes === this._lastNowMinute) return;
    this._lastNowMinute = minutes;

    const day = this.data.selectedDayData;
    const arr = this.data.tideChart24h || [];
    if (!day || !day.isToday || !this.data.currentData || arr.length < 2) return;
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (day.date !== todayKey) return;

    // 24 个整点按 0-23 时均匀排列：分钟 → 时间索引应直接按小时算，
    // 不能用 minutes/1440*(n-1)（会把 24 小时压缩到 23 小时，整点间少读约半小时）
    const n = arr.length;
    const hourF = Math.min(minutes / 60, n - 1);
    const idx = Math.min(n - 2, Math.floor(hourF));
    const a = arr[idx] && arr[idx].level;
    const b = arr[idx + 1] && arr[idx + 1].level;
    if (a == null || b == null) return;
    // 「现在」游标同步按分钟推进（0-24h 轴，与 x 轴刻度一致）
    const x = xOfHour(Math.min(minutes / 60, 24));
    const y = yAtX(this.data.dayChartPoints, x);
    // 当前潮高直接取曲线交点对应的潮高，保证顶部数值与图上红点完全一致
    const levelCurve = this._levelAtX(x);
    const level = levelCurve != null
      ? levelCurve
      : parseFloat((a + (b - a) * (hourF - idx)).toFixed(2));
    const diff = b - a;
    // 平潮段按前一段走势判断是「高平潮」还是「低平潮」；不能看潮高正负，
    // 验潮站基准面下低潮也常为正值
    const prevLv = idx > 0 && arr[idx - 1] ? arr[idx - 1].level : null;
    const isLowFlat = prevLv != null ? a < prevLv : level <= 0;
    const state = diff > 0.08
      ? { label: '涨潮', short: '涨', icon: '🌊', value: 'rising' }
      : diff < -0.08
        ? { label: '退潮', short: '退', icon: '↘️', value: 'falling' }
        : (isLowFlat
          ? { label: '低平潮', short: '低', icon: '⬇️', value: 'low' }
          : { label: '高平潮', short: '高', icon: '⬆️', value: 'high' });

    this.setData({
      'currentData.seaLevelMSL': level,
      'currentData.tideState': state,
      dayCurrentPointX: x,
      // 游标圆点与海面波浪都贴着曲线上的交点
      dayCurrentPointY: y,
      seaLevelY: y,
    });
  },

  // 潮高基准说明：点「?」按需展示，替代常驻提示行；站点/距离/插值等元信息收进这里
  onTideSourceHelp() {
    const src = (this.data.selectedDayData || {}).tideSource;
    const conf = this.data.tideConfidence || {};
    let content;
    if (src === 'model') {
      content = '该日无验潮站数据，潮高为模型推算值（MSL 基准），仅适合与同为模型推算的日期互相比较。';
    } else {
      content = '潮高来自当地验潮站，采用当地基准面，可与相邻验潮站日直接比较。';
      const parts = [];
      if (conf.siteName) parts.push(`${conf.siteName}验潮站`);
      if (conf.distanceKm != null) parts.push(`距当前位置 ${conf.distanceKm} km`);
      if (conf.interpolatedDays > 0) parts.push('部分时段插值');
      if (parts.length) content += `\n${parts.join(' · ')}${conf.tag ? `（${conf.tag}）` : ''}`;
    }
    wx.showModal({
      title: '潮高数据说明',
      content,
      showCancel: false,
      confirmText: '知道了',
    });
  },

  // 应用和风扩展数据（天文/指数/预警/降水），失败时降级为本地推算
  _applyExtra(extra) {
    const coords = this._coords || { lat: DEFAULT_PLACE.lat, lon: DEFAULT_PLACE.lon };
    const now = new Date();
    const daylight = buildDaylight({
      sun: extra && extra.sun,
      now,
      lat: coords.lat,
      lon: coords.lon,
    });

    const { allDays, todayIdx, todayExtremes } = this.data;
    const today = allDays[todayIdx];
    const timeline = buildTimeline({
      daylight,
      // 优先用和风验潮站极值，回退到模型极值
      extremes: today && today.extremes && today.extremes.length
        ? today.extremes : todayExtremes,
      bestWindows: this._todayFishBands(),
      now,
    });

    // 预警按颜色从高到低排序：橙色/红色置顶（服务端已排序，兼容旧缓存再排一次）
    const WARN_RANK = { red: 4, orange: 3, yellow: 2, blue: 1 };
    const warnings = ((extra && extra.warnings) || [])
      .slice()
      .sort((a, b) => (WARN_RANK[b.colorClass] || 0) - (WARN_RANK[a.colorClass] || 0));
    const minutely = extra && extra.minutely;
    // 无雨时给出平静空态，而不是整块消失；请求过但无数据则说明暂不可用
    let minutelyText = '';
    if (minutely) {
      minutelyText = minutely.summary || (minutely.hasRain ? '近期有降水' : '未来两小时无明显降水');
    } else if (extra && extra.minutelyRequested) {
      minutelyText = '分钟级降水暂不可用';
    }

    // 记住今天的天光：切回今天时 _applyDayView 直接复用，不重新推算
    this._extraDaylight = daylight;
    const isForecast = this.data.dayView === 'forecast';
    const moonTimes = extra && extra.moon
      ? { rise: extra.moon.moonrise || '--', set: extra.moon.moonset || '--' }
      : null;
    const patch = {
      moonTimes,
      skyBands: buildSkyBands(daylight, moonTimes),
      qweatherFishing: (extra && extra.fishing) || null,
      warnings,
      minutelyText,
      minutelyHasRain: !!(minutely && minutely.hasRain),
      warnModalShow: false,
    };
    // 正在查看未来日：天光/节奏由 _applyDayView 按该日期重算，不能被今天的数据覆盖
    if (!isForecast) {
      patch.daylight = daylight;
      patch.timeline = timeline;
      patch.timelineTip = null;
    }
    this.setData(patch);
    if (isForecast) this._applyDayView(this.data.selectedDayIdx);
    this._notifyNewWarning(warnings);
  },

  // 新预警轻提示：首次渲染不提示，之后预警从无到有或内容变化时弹出
  _notifyNewWarning(warnings) {
    const top = warnings && warnings[0];
    const key = top ? (top.id || top.title || '') : '';
    if (!this._warnInit) {
      this._warnInit = true;
      this._lastWarnKey = key;
      return;
    }
    if (!key || key === this._lastWarnKey) {
      this._lastWarnKey = key;
      return;
    }
    this._lastWarnKey = key;
    this.setData({
      alertToast: `${top.icon || '⚠️'} ${top.title || '天气预警更新'}`,
      alertToastShow: true,
    });
    clearTimeout(this._alertTimer);
    this._alertTimer = setTimeout(() => {
      this.setData({ alertToastShow: false });
    }, 3200);
  },

  // 错误条退场：先播放收起动画再清空
  _clearError() {
    if (!this.data.errorMsg || this.data.errorClosing) return;
    this.setData({ errorClosing: true });
    clearTimeout(this._errTimer);
    this._errTimer = setTimeout(() => {
      if (this.data.errorClosing) this.setData({ errorMsg: '', errorClosing: false });
    }, 220);
  },

  // 预警详情弹窗：点预警条打开，点遮罩 / 关闭按钮关闭
  openWarnModal() {
    if (!this.data.warnings || !this.data.warnings.length) return;
    this.setData({ warnModalShow: true });
  },

  closeWarnModal() {
    if (!this.data.warnModalShow) return;
    this.setData({ warnModalShow: false });
  },

  // ══════════════════════════════════════════════════════════
  // 推荐出钓日已移到「潮汐预报」Tab
  // ══════════════════════════════════════════════════════════

  // 扩展数据部分失败后的手动重试（不影响海况/实况）
  async retryExtra() {
    if (this._retryingExtra) return;
    const { lat, lon } = this._coords || {};
    if (lat == null) return;
    this._retryingExtra = true;
    try {
      const needRain = needRainSoon({ byDay: this._atmosByDay }, { forecast: this.data.forecast });
      const b = await weatherApi.fetchBundle({
        lat, lon,
        withWeather: false,
        withAtmos: false,
        withExtra: true,
        needRain,
      });
      const r = b && b.ok ? b.result : null;
      const d = r && r.data && r.data.extra;
      if (!d || d.source === 'none') {
        this.setData({ extraFailed: true });
        wx.showToast({ title: '扩展数据暂不可用', icon: 'none' });
        return;
      }
      const extraData = {
        sun: d.sun || null,
        moon: d.moon || null,
        fishing: d.fishing || null,
        warnings: Array.isArray(d.warnings) ? d.warnings : [],
        minutely: d.minutely !== undefined ? d.minutely : null,
        minutelyRequested: needRain,
        modules: d.modules || null,
      };
      const at = d.cachedAt || {};
      const exAt = d.expiresAt || {};
      if (d.sun || d.moon) {
        apiCache.set(apiCache.geoKey('astro', lat, lon),
          { sun: d.sun, moon: d.moon }, apiCache.ttlUntil(exAt.astro, apiCache.TTL.astro));
        this._times.astro = at.astro ? new Date(at.astro).getTime() : Date.now();
      }
      if (d.fishing) {
        apiCache.set(apiCache.geoKey('indices', lat, lon),
          { fishing: d.fishing }, apiCache.ttlUntil(exAt.indices, apiCache.TTL.indices));
        this._times.indices = at.indices ? new Date(at.indices).getTime() : Date.now();
      }
      apiCache.set(apiCache.geoKey('extra_now', lat, lon), {
        warnings: extraData.warnings,
        minutely: extraData.minutely,
        minutelyRequested: needRain,
        modules: d.modules || null,
      }, apiCache.ttlUntil(exAt.now, apiCache.TTL.extra_now));
      this._times.now = at.now ? new Date(at.now).getTime() : Date.now();

      const mods = d.modules || {};
      const failed = ['astro', 'indices', 'warning'].some(k => mods[k] === 'fail') ||
        (needRain && mods.minutely === 'fail');
      this._extraRaw = extraData;
      this._applyExtra(extraData);
      this.setData({ extraFailed: failed, astroAgeText: ageText(this._times.astro) });
      wx.showToast({ title: failed ? '部分数据仍不可用' : '扩展数据已更新', icon: 'none' });
    } catch (e) {
      console.warn('[weather] retryExtra 失败:', e && (e.errMsg || e.message));
      this.setData({ extraFailed: true });
      wx.showToast({ title: '重试失败，请稍后再试', icon: 'none' });
    } finally {
      this._retryingExtra = false;
    }
  },

  // 把建议垂钓窗口写入系统日历（提前 30 分钟提醒）
  addTideWindowToCalendar(e) {
    // 兼容：组件通过 detail.idx 抛出，旧写法从 dataset 取
    const rawIdx = e.detail && e.detail.idx != null
      ? e.detail.idx
      : (e.currentTarget && e.currentTarget.dataset.idx);
    const idx = parseInt(rawIdx, 10);
    const win = (this.data.dayBestWindows || [])[idx];
    const day = this.data.selectedDayData;
    if (!win || !day || !day.date) return;
    if (day.isPast) {
      wx.showToast({ title: '过去的日期无法添加提醒', icon: 'none' });
      return;
    }
    if (typeof wx.addPhoneCalendar !== 'function') {
      wx.showToast({ title: '当前微信版本不支持日历提醒', icon: 'none' });
      return;
    }

    const [y, m, d] = day.date.split('-').map(Number);
    const start = new Date(y, m - 1, d, win.startHour, 0, 0);
    const endH = Math.min(23, win.endHour + 1);
    const endM = win.endHour + 1 >= 24 ? 59 : 0;
    const end = new Date(y, m - 1, d, endH, endM, 0);
    if (end.getTime() <= start.getTime()) end.setTime(start.getTime() + 60 * 60 * 1000);

    wx.addPhoneCalendar({
      title: `出钓提醒 · ${win.timeText}`,
      startTime: Math.floor(start.getTime() / 1000),
      endTime: Math.floor(end.getTime() / 1000),
      alarm: true,
      alarmOffset: 30 * 60,
      description: `沙滩远投助手建议垂钓时段，综合评分 ${win.avgScore}/10（${win.reason || '综合条件较好'}）`,
      success: () => wx.showToast({ title: '已加入系统日历', icon: 'success' }),
      fail: (err) => {
        const msg = (err && err.errMsg) || '';
        if (msg.indexOf('cancel') >= 0) return;
        wx.showToast({ title: '添加失败，请重试', icon: 'none' });
      },
    });
  },

  // 出钓指数：统一取自 goScoreService，页面不再本地并行计算
  loadTodayScore(opts) {
    const o = opts || {};
    const base = this._coords || {};
    // 允许调用方显式传入坐标（loadAll 用本次请求的坐标，避免切城后被覆盖）
    const lat = o.lat != null ? o.lat : base.lat;
    const lon = o.lon != null ? o.lon : base.lon;
    const force = !!o.force;
    goScoreService.getTodayScore({ lat, lon, force }).then(r => {
      if (!r) return;
      // 显式传入坐标时校验是否已切城，旧城市返回的分数直接丢弃，避免覆盖当前展示
      if (o.lat != null && o.lon != null && !this._sameCoords(o.lat, o.lon)) return;
      const tideLabel = (r.tide && r.tide.label) || '';
      const rows = (r.hourlyScores || []).slice(0, 12);
      const hourBand = rows.map((row, i) => {
        const g = scoreCore.gradeOf(row.score);
        return {
          hour: row.hour,
          label: i === 0 ? '现在' : row.hour.slice(0, 2),
          score: row.score.toFixed(1),
          color: g.color,
          h: Math.max(16, Math.round(row.score * 7)),
          main: row.main || g.label,
          isNow: i === 0,
        };
      });
      const vetoTip = (rows[0] && rows[0].vetoes && rows[0].vetoes[0]) || '';
      this._todayVetoTip = vetoTip;
      this._todayHourBand = hourBand;
      this._todayTripPlans = (r.tripPlans || []).filter(p => p && p.plan);
      // 服务端逐小时序列（从此刻起 24 小时）：今日节奏上的鱼口色带也用它，保证与「逐小时鱼口」同源
      this._serviceRows = r.hourlyScores || [];
      this._serviceFishBands = this._buildServiceFishBands(this._serviceRows);
      const bestWin = r.bestWindow || (r.windows && r.windows[0]) || null;
      const scoreRange = r.scoreRange || null;
      const patch = {
        goScore: r.score,
        goScoreLevel: r.level.short,
        goScoreLabel: tideLabel ? `${r.level.label} · ${tideLabel}` : r.level.label,
        goScoreReady: true,
        goScoreRange: scoreRange,
        goScoreBest: bestWin,
      };
      // 只有正在看今天时，今天的色带与行程才覆盖展示
      if (this.data.dayView === 'today') {
        patch.hourBand = hourBand;
        patch.vetoTip = vetoTip;
        patch.bandTip = '';
        patch.tripPlans = this._todayTripPlans;
        // 首屏 _applyDayView 时评分尚未返回（heroMetrics 里 score 为 null）：
        // 分数到达后同步回填四格里的出钓指数区间与副标题，否则会一直停在「-- / 当前分 ›」
        if (this.data.heroMetrics) {
          const winText = heroWindowShort(bestWin);
          patch.heroMetrics = Object.assign({}, this.data.heroMetrics, {
            score: heroRangeText(scoreRange) || r.score,
            scoreNote: winText ? `当前${r.score} · 最佳${winText} ›` : `当前 ${r.level.short} ›`,
            scoreTone: heroScoreTone(scoreRange ? scoreRange.max : r.score),
          });
        }
        // 服务分到达后重算今日节奏，让鱼口色带切换到服务口径
        if (this._serviceFishBands.length && this.data.daylight) {
          const tl = buildTimeline({
            daylight: this.data.daylight,
            extremes: this.data.selectedDayData && this.data.selectedDayData.extremes &&
              this.data.selectedDayData.extremes.length
              ? this.data.selectedDayData.extremes
              : this.data.todayExtremes,
            bestWindows: this._serviceFishBands,
            now: new Date(),
          });
          if (tl) patch.timeline = tl;
        }
      }
      this.setData(patch);
    }).catch(() => {});
  },

  // 坐标是否仍是页面当前使用的坐标：切城后旧请求的响应直接丢弃
  _sameCoords(lat, lon) {
    const c = this._coords || {};
    return Math.abs((c.lat || 0) - lat) < 1e-6 && Math.abs((c.lon || 0) - lon) < 1e-6;
  },

  // 实况与海况通常同批更新：合并成一条「更新 X 前」，取较早的时间保证不夸大新鲜度
  _updateAgeText() {
    const t = this._times || {};
    const stamps = [t.weather, t.marine].filter(v => v);
    if (!stamps.length) return '--';
    return ageText(Math.min.apply(null, stamps));
  },

  // 逐小时天气 + 浪况合并带：一条可横滑的 0–24 时轨道。
  // 上排是天气图标与温度曲线，下排是同一时刻的浪高柱（柱上标风力等级），
  // 两排共用同一套格子坐标（每小时一格 112rpx），滑动时必然对齐。
  _buildWeatherStrip(atmosHourly, waveHourly) {
    const rows = (atmosHourly && atmosHourly.length)
      ? hourCurveUtil.buildHourlyOfDay(atmosHourly)
      : [];
    const waveByHour = {};
    (waveHourly || []).forEach(h => {
      const hourNum = parseInt(String((h && h.timeStr) || '').slice(0, 2), 10);
      if (Number.isFinite(hourNum) && h.waveHeight != null) {
        waveByHour[hourNum] = Number(h.waveHeight);
      }
    });
    if (!rows.length && !Object.keys(waveByHour).length) return null;
    // 按小时数重排成连续序列：曲线折点、图标、整点标签、浪高柱都用「小时数」定位，不依赖数组顺序
    const byHour = {};
    rows.forEach(r => {
      const h = parseInt(String(r.key).replace('h-', ''), 10);
      if (Number.isFinite(h)) byHour[h] = r;
    });
    // 风力等级取自逐小时大气数据（km/h → 蒲福风级）
    const windByHour = {};
    (atmosHourly || []).forEach(r => {
      if (!r) return;
      const h = parseInt(r.hour, 10);
      if (Number.isFinite(h) && r.windSpeed != null) {
        windByHour[h] = scoreCore.beaufort(r.windSpeed / 3.6);
      }
    });
    const seq = [];
    let lastRow = null;
    for (let h = 0; h <= 24; h++) {
      const r = byHour[h] || lastRow || byHour[0] || rows[0] || null;
      if (r) lastRow = r;
      const t = r && r.temp != null ? Number(r.temp) : null;
      // 24 时格沿用 23 时的浪况与风力，与天气格沿用末行的口径一致
      const waveHour = h === 24 ? 23 : h;
      const wave = waveByHour[waveHour] != null ? waveByHour[waveHour] : null;
      const windLevel = h === 24 ? windByHour[23] : windByHour[h];
      seq.push({
        key: `h-${h}`,
        hour: h,
        icon: r ? r.icon : '',
        temp: Number.isFinite(t) ? Math.round(t) : null,
        wave: wave != null ? parseFloat(wave.toFixed(1)) : null,
        windLevel: windLevel != null ? windLevel : null,
      });
    }

    const cellW = STRIP_CELL_W_RPX;
    const padX  = STRIP_PAD_X_RPX;
    const width = padX * 2 + seq.length * cellW;

    // 温度 → 曲线带内的 y（只按有效温度算量程）
    const temps = seq.map(s => s.temp).filter(v => v != null);
    const minT = temps.length ? Math.min.apply(null, temps) : 0;
    const maxT = temps.length ? Math.max.apply(null, temps) : 1;
    const spanT = maxT - minT || 1;
    // 浪高柱高按当日最大浪高向上取 0.5m 归一
    const waveVals = seq.map(s => s.wave).filter(v => v != null);
    const waveMax = waveVals.length ? Math.max.apply(null, waveVals) : null;
    const waveScale = waveMax != null ? Math.max(0.5, Math.ceil(waveMax * 2) / 2) : 0.5;
    const items = seq.map((s, i) => ({
      key: s.key,
      hour: s.hour,
      icon: s.icon,
      temp: s.temp,
      x: padX + i * cellW + cellW / 2,
      y: s.temp == null
        ? null
        : parseFloat((STRIP_BAND_BOTTOM - ((s.temp - minT) / spanT) * (STRIP_BAND_BOTTOM - STRIP_BAND_TOP)).toFixed(1)),
      wave: s.wave,
      // 柱高直接用 rpx：满量程 54rpx；浪高标在柱上，风力等级标在柱下
      barH: s.wave != null ? Math.max(3, Math.round((s.wave / waveScale) * 54)) : 0,
      windLevel: s.windLevel,
    }));

    // 曲线：Catmull-Rom 切线 → 三次贝塞尔，直接拼成一条 SVG 路径。
    // 用 background-image 铺在一个显式 px 尺寸的图层上：整条曲线只有一个图层，
    // 不存在逐段拼接的接缝/锯齿，也不依赖 rpx 宽度绑定。
    const CH = 138;
    const n = items.length;
    const slopeAt = i => {
      const a = items[i];
      const b = items[i + 1];
      if (!a || !b || a.y == null || b.y == null) return null;
      return (b.y - a.y) / (b.x - a.x);
    };
    const slopes = [];
    for (let i = 0; i < n - 1; i++) slopes.push(slopeAt(i));
    // 等距点位的 Catmull-Rom 切线 = 相邻两段斜率的算术平均，峰谷保持圆润
    const tangentAt = i => {
      const s0 = slopes[i - 1];
      const s1 = slopes[i];
      if (s0 == null && s1 == null) return null;
      if (s0 == null) return s1;
      if (s1 == null) return s0;
      return (s0 + s1) / 2;
    };
    let path = '';
    let drawing = false;
    for (let i = 0; i < n - 1; i++) {
      const p1 = items[i];
      const p2 = items[i + 1];
      if (p1.y == null || p2.y == null) { drawing = false; continue; }  // 缺测小时留断口
      const h = p2.x - p1.x;
      const m1 = tangentAt(i);
      const m2 = tangentAt(i + 1);
      if (!drawing) {
        path += ` M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
        drawing = true;
      }
      path += ` C ${(p1.x + h / 3).toFixed(1)} ${(p1.y + (m1 * h) / 3).toFixed(1)},`
        + ` ${(p2.x - h / 3).toFixed(1)} ${(p2.y - (m2 * h) / 3).toFixed(1)},`
        + ` ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    }
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${CH}" viewBox="0 0 ${width} ${CH}" preserveAspectRatio="none">`
      + `<path d="${path.trim()}" fill="none" stroke="#ffffff" stroke-opacity="0.95" stroke-width="4"`
      + ` stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision"/></svg>`;
    const curveSrc = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    const dots = items.filter(it => it.y != null);
    const hasWave = waveMax != null;
    // 轨道高度随内容收缩：历史日没有天气时只留整点刻度 + 浪况行，不留空白
    // 浪况行 = 76rpx 柱体区 + 6rpx 间距 + 48rpx 风力图标/等级（含 2rpx 行间距）
    const scrollH = dots.length && hasWave ? 292 : (hasWave ? 154 : 160);

    return {
      width,
      cellW,
      padX,
      items,
      // 曲线图层：宽高直接用 px，避免 rpx 在 scroll-view 里解析异常
      curveSrc,
      curveW: pxOfRpx(width),
      curveH: pxOfRpx(CH),
      dots,
      hasWave,
      waveMax,
      scrollH,
    };
  },

  // 服务端逐小时评分 → 今日节奏上的鱼口色带（只取今天这一段，跨零点即止）
  _buildServiceFishBands(rows) {
    const MIN = 6.6;   // 与 scoreCore.findRuns 的默认阈值保持一致
    const todayRows = [];
    let wrapped = false;
    (rows || []).forEach(row => {
      if (wrapped) return;
      const hour = parseInt(String((row && row.hour) || '').slice(0, 2), 10);
      if (!Number.isFinite(hour)) return;
      // 序列从「此刻」开始，小时数回落说明已跨到明天，今天部分到此为止
      if (todayRows.length && hour < todayRows[todayRows.length - 1].hour) {
        wrapped = true;
        return;
      }
      todayRows.push({ hour, score: row.score });
    });

    const bands = [];
    let cur = null;
    const push = b => {
      const avg = b.sum / b.n;
      bands.push({
        startHour: b.startHour,
        endHour: b.endHour,
        startTime: `${String(b.startHour).padStart(2, '0')}:00`,
        timeText: `${String(b.startHour).padStart(2, '0')}:00–${String(b.endHour + 1).padStart(2, '0')}:00`,
        avgScore: Math.round(avg * 10) / 10,
      });
    };
    todayRows.forEach(r => {
      if (r.score >= MIN) {
        if (!cur) cur = { startHour: r.hour, endHour: r.hour, sum: r.score, n: 1 };
        else { cur.endHour = r.hour; cur.sum += r.score; cur.n += 1; }
      } else if (cur) {
        push(cur);
        cur = null;
      }
    });
    if (cur) push(cur);
    return bands;
  },

  // 今日鱼口窗口：优先服务分（与「逐小时鱼口」同源），服务未就绪时回退本地评分
  _todayFishBands() {
    return (this._serviceFishBands && this._serviceFishBands.length)
      ? this._serviceFishBands
      : (this.data.todayBestWindows || []);
  },

  // 逐小时色带默认收起，需要细看时再展开
  toggleBand() {
    this.setData({ bandOpen: !this.data.bandOpen });
  },

  // 色带点按：显示该小时的主要原因
  onBandTap(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const item = this.data.hourBand[idx];
    if (!item) return;
    this.setData({ bandTip: `${item.hour} ${item.main} · ${item.score} 分` });
  },

  goGoScore() {
    wx.navigateTo({ url: '/pages/go-score/go-score' });
  },

  // 24 小时温度曲线：滑动优先，只有“点按”（位移很小）才弹出气泡
  onHourTouchStart(e) {
    const t = e.touches && e.touches[0];
    if (!t) return;
    this._hourTouch = {
      x: t.clientX,
      y: t.clientY,
      idx: e.currentTarget.dataset.idx,
    };
  },

  onHourTouchEnd(e) {
    const start = this._hourTouch;
    this._hourTouch = null;
    if (!start) return;
    const t = e.changedTouches && e.changedTouches[0];
    const dx = t ? Math.abs(t.clientX - start.x) : 99;
    const dy = t ? Math.abs(t.clientY - start.y) : 99;
    // 横向滚动时位移明显，不触发气泡；顺带收起已有气泡
    if (dx > 10 || dy > 10) {
      if (this.data.hourTip) this.setData({ hourTip: null });
      return;
    }
    const idx = Number(start.idx);
    if (!Number.isFinite(idx)) return;
    this.setData({ hourTip: hourCurveUtil.hourTipOf(this.data.hourCurve, idx) });
  },

  // ── 顶部指标弹层：浪高 / 水温 / 洋流 ──────────────────────
  onMetricTap(e) {
    // 四格已统一为范围口径；指标详情面板仍基于实况构建，未来日先不响应
    if (this.data.dayView && this.data.dayView !== 'today') return;
    const key = (e.detail || {}).key;
    const c = this.data.currentData || {};
    const today = this.data.allDays[this.data.todayIdx] || {};
    const tomorrow = this.data.allDays[this.data.todayIdx + 1] || {};
    const hours = (today.hourly || []).concat(tomorrow.hourly || []);
    const nowHour = new Date().getHours();

    if (key === 'wave') {
      const wh = c.waveHeight;
      const level = wh == null ? '' : wh <= 0.5 ? '平静' : wh <= 1.0 ? '轻微' : wh <= 1.5 ? '中等' : '较大';
      this.setData({
        metricSheet: {
          key,
          icon: '🌊',
          title: '浪高',
          value: wh != null ? wh : '--',
          unit: 'm',
          rows: [
            {
              label: '风浪 / 涌浪',
              value: `${c.windWaveHeight != null ? c.windWaveHeight + ' m' : '--'} / ${c.swellWaveHeight != null ? c.swellWaveHeight + ' m' : '--'}`,
            },
            { label: '周期', value: c.wavePeriod != null ? `${c.wavePeriod} s` : '--' },
            { label: '浪向', value: c.waveDirectionStr || '--' },
            { label: '浪况', value: level || '--' },
          ],
          note: wh == null
            ? '暂无实时浪高数据。'
            : (wh > 1.5
              ? '浪高偏大，岸钓注意安全，优先选择背风、有遮挡的钓点。'
              : '浪高适中，注意岸边湿滑与涌浪间歇，涉水务必穿救生衣。'),
          action: '查看逐小时浪况',
        },
      });
      return;
    }

    if (key === 'sst') {
      const sst = c.sst;
      const later = hours[Math.min(nowHour + 12, hours.length - 1)];
      const laterSst = later && later.sst != null ? later.sst : null;
      const delta = sst != null && laterSst != null
        ? Math.round((laterSst - sst) * 10) / 10
        : null;
      const range = sst == null ? '' : sst < 15 ? '偏冷' : sst <= 25 ? '适宜' : '偏暖';
      this.setData({
        metricSheet: {
          key,
          icon: '🌡️',
          title: '水温',
          value: sst != null ? sst : '--',
          unit: '°C',
          rows: [
            { label: '12 小时后', value: laterSst != null ? `${laterSst} °C` : '--' },
            { label: '变化', value: delta != null ? `${delta > 0 ? '+' : ''}${delta} °C` : '--' },
            { label: '鱼口区间', value: range || '--' },
          ],
          note: sst == null
            ? '暂无水温数据。'
            : (range === '适宜'
              ? '水温处于多数海鱼活跃区间，早晚窗口更容易有口。'
              : range === '偏冷'
                ? '水温偏低，鱼活性下降，建议放慢节奏、缩小饵型。'
                : '水温偏高，鱼多在中下层或阴影处，注意调整泳层。'),
        },
      });
      return;
    }

    if (key === 'wind') {
      const w = this.data.weather || {};
      const cur = w.windSpeed != null ? w.windSpeed : null;
      const curLevel = cur != null
        ? scoreCore.beaufort(cur / 3.6)
        : (w.windScale != null ? w.windScale : null);
      const today = this.data.allDays[this.data.todayIdx] || {};
      const atmosToday = (this._atmosByDay || {})[today.date] || [];
      const windVals = atmosToday.map(a => a.windSpeed).filter(Number.isFinite);
      const maxWind = windVals.length ? Math.max.apply(null, windVals) : null;
      this.setData({
        metricSheet: {
          key,
          icon: '💨',
          title: '风力',
          value: curLevel != null ? curLevel : '--',
          unit: '级',
          rows: [
            { label: '风速', value: cur != null ? `${cur} km/h` : '--' },
            { label: '风向', value: w.windDir || '--' },
            { label: '今日最大', value: maxWind != null ? `${Math.round(maxWind)} km/h` : '--' },
          ],
          note: curLevel == null
            ? '暂无实时风力数据。'
            : (curLevel >= 5
              ? '风力偏大，抛投困难且浪况易恶化，建议选背风、有遮挡的钓点。'
              : (curLevel >= 3
                ? '风力适中，注意侧风对抛投与走线的影响。'
                : '风力较小，适合精细作钓。')),
        },
      });
      return;
    }

    if (key === 'current') {
      const v = c.currentVelocity;
      const level = v == null ? '' : v < 0.5 ? '缓' : v < 1.5 ? '适中' : '较强';
      this.setData({
        metricSheet: {
          key,
          icon: '🌀',
          title: '洋流',
          value: v != null ? v : '--',
          unit: 'km/h',
          rows: [
            { label: '流向', value: c.currentDirectionStr || '--' },
            { label: '流速', value: level || '--' },
          ],
          note: v == null
            ? '暂无洋流数据。'
            : (level === '较强'
              ? '流速较快，饵料漂移明显，建议加重铅坠、缩短子线。'
              : '流速适中，可顺着流向放饵，让饵自然漂移。'),
        },
      });
    }
  },

  closeMetricSheet() {
    this.setData({ metricSheet: null });
  },

  // 实况细项：展开 / 收起折叠指标
  toggleWeatherMetrics() {
    this.setData({ metricsExpanded: !this.data.metricsExpanded });
  },

  // 顶部海况行点击：打开「海况与洋流」弹层（替代原海洋环境详情卡）
  onTapOcean() {
    if (this.data.dayView && this.data.dayView !== 'today') return;
    const c = this.data.currentData || {};
    const wh = c.waveHeight;
    const v = c.currentVelocity;
    const curLevel = v == null ? '' : v < 0.5 ? '缓' : v < 1.5 ? '适中' : '较强';
    this.setData({
      metricSheet: {
        key: 'ocean',
        icon: '🌊',
        title: '海况与洋流',
        value: wh != null ? wh : '--',
        unit: 'm',
        rows: [
          {
            label: '风浪 / 涌浪',
            value: `${c.windWaveHeight != null ? c.windWaveHeight + ' m' : '--'} / ${c.swellWaveHeight != null ? c.swellWaveHeight + ' m' : '--'}`,
          },
          { label: '浪况', value: c.waveDesc || '--' },
          { label: '浪向 · 周期', value: `${c.waveDirectionStr || '--'} · ${c.wavePeriod != null ? c.wavePeriod + ' s' : '--'}` },
          { label: '流速 · 流向', value: `${v != null ? v + ' km/h' : '--'} · ${c.currentDirectionStr || '--'}` },
          { label: '赶海指数', value: this.data.gangHaiScore ? `${this.data.gangHaiScore}/5` : '--' },
        ],
        note: wh == null
          ? '暂无实时海况数据。'
          : (wh > 1.5
            ? '浪高偏大，岸钓注意安全，优先选择背风、有遮挡的钓点。'
            : (curLevel === '较强'
              ? '流速较快，饵料漂移明显，建议加重铅坠、缩短子线。'
              : '浪高适中，注意岸边湿滑与涌浪间歇，涉水务必穿救生衣。')),
      },
    });
  },

  // 赶海指数 chip 点击：说明弹层
  onTapGanhai() {
    if (this.data.dayView && this.data.dayView !== 'today') return;
    const c = this.data.currentData || {};
    const tide = c.tideState || {};
    this.setData({
      metricSheet: {
        key: 'ganhai',
        icon: '🦀',
        title: '赶海指数',
        value: this.data.gangHaiScore ? this.data.gangHaiScore : '--',
        unit: '/ 5',
        rows: [
          { label: '当前潮高', value: c.seaLevelMSL != null ? `${c.seaLevelMSL} m` : '--' },
          { label: '潮汐状态', value: tide.label || '--' },
          { label: '潮型', value: (this.data.tideTypeInfo && this.data.tideTypeInfo.label) || '--' },
        ],
        note: '赶海指数按当前潮位在当日潮差区间中的相对位置估算，潮位越低越适合下滩；仅供参考，请以现场潮汐与安全提示为准。',
      },
    });
  },

  // 指标弹层底部按钮：定位到合并后的逐小时天气/浪况轨道
  onMetricAction() {
    this.setData({ metricSheet: null });
    wx.pageScrollTo({ selector: '#wx-strip', duration: 300 });
  },

  noop() {},

  // ── 今日节奏时间轴：点按查看该时刻潮高与鱼口 ──────────────
  onTimelineTap(e) {
    const touch = (e.changedTouches && e.changedTouches[0]) || (e.touches && e.touches[0]);
    if (!touch) return;
    this._updateTimelineTip(touch.clientX);
    clearTimeout(this._timelineHideTimer);
    this._timelineHideTimer = setTimeout(() => this.setData({ timelineTip: null }), 4000);
  },

  _updateTimelineTip(x) {
    wx.createSelectorQuery()
      .select('#timeline-track')
      .boundingClientRect(rect => {
        if (!rect || !rect.width) return;
        const pct = Math.max(0, Math.min(100, ((x - rect.left) / rect.width) * 100));
        const min = (pct / 100) * 1440;
        const hour = Math.min(23, Math.floor(min / 60));
        const { tideChart24h, tipHourScores } = this.data;
        const n = tideChart24h.length;

        // 潮高：按小时线性插值
        let level = null, tideState = '';
        if (n > 1) {
          const idx = Math.min(n - 2, Math.floor((min / 1440) * (n - 1)));
          const frac = (min / 1440) * (n - 1) - idx;
          const a = tideChart24h[idx] && tideChart24h[idx].level;
          const b = tideChart24h[idx + 1] && tideChart24h[idx + 1].level;
          if (a != null && b != null) {
            level = parseFloat((a + (b - a) * frac).toFixed(2));
            const slope = b - a;
            tideState = slope > 0.05 ? '⬆ 涨潮' : slope < -0.05 ? '⬇ 退潮' : '— 平潮';
          }
        }

        const hs = tipHourScores[hour];
        this.setData({
          timelineTip: {
            xPct: parseFloat(pct.toFixed(1)),
            timeStr: `${String(hour).padStart(2, '0')}:${String(Math.floor(min % 60)).padStart(2, '0')}`,
            level,
            tideState,
            score: hs ? hs.score : null,
            scoreLabel: hs ? hs.label : '',
            scoreColor: hs ? hs.color : '',
          },
        });
      })
      .exec();
  },

  // 黄金档 chip → 滚动到时间轴并高亮对应时段
  onGoldenTap(e) {
    // 兼容：组件通过 detail 抛出，旧写法从 dataset 取
    const key = (e.detail && e.detail.key) || (e.currentTarget && e.currentTarget.dataset.key);
    if (!key) return;
    this.setData({ goldenActive: key });
    wx.pageScrollTo({ selector: '#timeline-card', duration: 300 });
    clearTimeout(this._goldenTimer);
    this._goldenTimer = setTimeout(() => this.setData({ goldenActive: '' }), 2400);
  },

  // 出钓指数统一由 goScoreService 计算（见 loadTodayScore）

  // 隐私授权预检：平台仍要求同意时不再直接调用受保护接口（否则会静默返回 errno 112），
  // 交给页面内的隐私弹窗或用户点「去同意」完成授权
  async _ensurePrivacyAgreed() {
    if (this._privacyDeclined) {
      throw this._locateError('PRIVACY_DENIED', '用户暂未同意隐私保护指引');
    }
    if (!wx.getPrivacySetting) return;
    const info = await new Promise(r =>
      wx.getPrivacySetting({ success: r, fail: () => r(null) })
    );
    if (info && info.needAuthorization) {
      throw this._locateError('PRIVACY_DENIED', '隐私保护指引待用户同意');
    }
  },

  // 读取上次定位快照（有效期内的坐标）；没有或已过期返回 null
  _readLastGeo() {
    try {
      const g = wx.getStorageSync('lastGeo');
      if (!g || typeof g.lat !== 'number' || typeof g.lon !== 'number') return null;
      if (!g.ts || Date.now() - g.ts > LAST_GEO_TTL_MS) return null;
      return g;
    } catch (e) {
      return null;
    }
  },

  // 读取上次使用的城市快照（坐标 + 城市名）：默认一直沿用，不受 30 分钟限制
  _readLastPlace() {
    try {
      const p = wx.getStorageSync('lastPlace');
      if (!p || typeof p.lat !== 'number' || typeof p.lon !== 'number') return null;
      return p;
    } catch (e) {
      return null;
    }
  },

  // 持久化当前城市（坐标 + 名称），作为下次打开时的默认城市
  _writeLastPlace(p) {
    if (!p || typeof p.lat !== 'number' || typeof p.lon !== 'number') return;
    try {
      wx.setStorageSync('lastPlace', {
        lat: p.lat, lon: p.lon, name: p.name || '', ts: Date.now(),
      });
    } catch (e) {}
  },

  // 后台定位：同城小幅移动只静默更新坐标快照；跨城市则询问用户是否切换
  _refreshGeoInBackground(seq, usedLat, usedLon) {
    this._getLocation().then(pos => {
      const lat = pos.latitude;
      const lon = pos.longitude;
      this._privacyDeclined = false;

      // 期间已切换地点 / 已发起新的加载批次：以用户操作为准，不打断
      if (this._loadSeq !== seq || this.data.activePlace) return;

      // 粗略距离（米），城市级精度足够判断是否需要询问
      const dLat = (lat - usedLat) * 111000;
      const dLon = (lon - usedLon) * 111000 * Math.cos((lat * Math.PI) / 180);
      const dist = Math.sqrt(dLat * dLat + dLon * dLon);

      // 同城小幅移动：仅更新坐标快照，不打断当前展示、不重拉数据
      if (dist < CITY_SWITCH_PROMPT_M) {
        try { wx.setStorageSync('lastGeo', { lat, lon, ts: Date.now() }); } catch (e) {}
        return;
      }

      // 用户已在附近选择过「保持当前」：本次会话不再重复打扰
      const skip = this._geoSkip;
      if (skip) {
        const sLat = (lat - skip.lat) * 111000;
        const sLon = (lon - skip.lon) * 111000 * Math.cos((lat * Math.PI) / 180);
        if (Math.sqrt(sLat * sLat + sLon * sLon) < CITY_SWITCH_SKIP_M) return;
      }

      this._promptCitySwitch(lat, lon);
    }).catch(err => {
      // 后台校正失败不影响首屏：继续用缓存城市的数据
      console.warn('[weather] 后台定位校正失败，沿用上次城市:', err && err.code);
    });
  },

  // 跨城市：由用户决定是否切换，切换后才改坐标并重新加载
  _promptCitySwitch(lat, lon) {
    if (this._switchingPrompt) return;
    this._switchingPrompt = true;
    wx.showModal({
      title: '检测到位置变化',
      content: '当前定位已不在上次查看的城市，是否切换为这里的天气？',
      confirmText: '切换',
      cancelText: '保持当前',
      success: r => {
        this._switchingPrompt = false;
        if (!r.confirm) {
          // 记住用户的「保持当前」，避免每次打开都弹窗
          this._geoSkip = { lat, lon };
          return;
        }
        this._geoCorrected = false;
        this._pendingGeo = { lat, lon };
        this.setData({ activePlace: null });
        this.loadAll();
      },
      fail: () => { this._switchingPrompt = false; },
    });
  },

  async _getLocation() {
    // 0) 隐私授权预检：未同意时直接抛 PRIVACY_DENIED，由页面弹窗/「去同意」完成授权
    await this._ensurePrivacyAgreed();

    // 1) 已明确拒绝过位置权限：只能引导去设置
    const setting = await new Promise(r =>
      wx.getSetting({ success: r, fail: () => r({ authSetting: {} }) })
    );
    const authorized = setting.authSetting['scope.userLocation'];
    if (authorized === false) {
      throw this._locateError('DENIED', 'scope.userLocation 已被拒绝');
    }

    // 2) 取坐标：app.json 声明的是 getFuzzyLocation（与 getLocation 互斥），城市级精度足够
    // 不再调用 wx.authorize：该接口会额外做隐私声明校验（errno 112），
    // 而 getFuzzyLocation 自身会拉起授权，直接调用即可
    if (!wx.getFuzzyLocation) {
      throw this._locateError('LOCATE_FAIL', '当前微信版本不支持模糊定位，请升级微信或手动选择城市');
    }
    try {
      return await new Promise((res, rej) =>
        wx.getFuzzyLocation({ type: 'gcj02', success: res, fail: rej })
      );
    } catch (e) {
      const msg = locateErrText(e, 'getFuzzyLocation:fail');
      throw this._locateError(classifyLocateErr(msg), msg);
    }
  },

  _locateError(code, detail) {
    const err = new Error(detail || code);
    err.code = code;
    return err;
  },

  // 定位失败统一处理：切换到兜底地点，并区分是否需要引导开启权限
  _handleLocateFail(err) {
    const code = err && err.code;
    // 只有小程序侧拒绝授权才能用 openSetting 修复；系统级关闭需去手机设置
    const denied = code === 'DENIED';
    const systemOff = code === 'SYSTEM';
    const privacyDenied = code === 'PRIVACY_DENIED';
    // 隐私保护指引未声明位置信息 / 地理位置接口未开通：openSetting 也无法解决
    if (code === 'PRIVACY') {
      // 打印运行身份，便于确认是不是同一个 AppID / 环境（开发版、体验版、正式版）
      try {
        const acc = wx.getAccountInfoSync();
        console.warn('[weather] 运行环境:', acc && acc.miniProgram);
      } catch (e) {}
      wx.getSetting({
        success: r => console.warn('[weather] 授权状态 authSetting:', r && r.authSetting),
        fail: () => {},
      });
      if (wx.getPrivacySetting) {
        wx.getPrivacySetting({
          success: r => console.warn('[weather] 当前隐私协议状态:', r),
          fail: e => console.warn('[weather] 读取隐私协议状态失败:', e),
        });
      }
      console.warn('[weather] 定位接口在隐私协议中不可用：请检查小程序后台「用户隐私保护指引 → 位置信息」是否已声明并通过审核、版本是否已发布，以及「开发管理 → 接口设置 → 获取模糊地理位置」是否已开通。原始错误：', err && err.message);
    }
    this.setData({
      activePlace: DEFAULT_PLACE,
      city: DEFAULT_PLACE.name,
      isLocating: false,
      locateDenied: denied,
      locatePrivacy: privacyDenied,
      errorClosing: false,
      errorMsg: code === 'PRIVACY'
        ? `定位服务暂不可用，已显示${DEFAULT_PLACE.name}；可点击上方地点搜索其他城市`
        : privacyDenied
          ? `需同意隐私保护指引后才能定位，已显示${DEFAULT_PLACE.name}；可点“去同意”或搜索其他城市`
          : systemOff
            ? `系统定位服务未开启，已显示${DEFAULT_PLACE.name}；请在手机设置中允许微信使用定位`
            : denied
              ? `未开启定位权限，已显示${DEFAULT_PLACE.name}；可点“去开启”授权，或搜索其他城市`
              : `无法获取位置，已显示${DEFAULT_PLACE.name}；可点击上方地点搜索其他城市`,
    });
  },

  // 用户点击“去同意”：由用户手势拉起微信隐私授权弹窗
  openPrivacyAuthorize() {
    if (!wx.requirePrivacyAuthorize) {
      wx.showToast({ title: '当前微信版本不支持，请升级后重试', icon: 'none' });
      return;
    }
    wx.requirePrivacyAuthorize({
      success: () => {
        this._privacyDeclined = false;
        this.setData({ locatePrivacy: false, errorClosing: false });
        this._clearError();
        if (this.data.activePlace && this.data.activePlace.isDefault) {
          this.setData({ activePlace: null });
        }
        this.loadAll();
      },
      fail: () => {
        wx.showToast({ title: '未同意隐私保护指引，已保留当前城市', icon: 'none' });
      },
    });
  },

  // 用户主动点击“去开启”后才调用 openSetting（微信要求必须由用户点击触发）
  openLocationSetting() {
    const that = this;
    wx.openSetting({
      success(s) {
        if (s.authSetting['scope.userLocation']) {
          that._privacyDeclined = false;
          that.setData({ locateDenied: false, errorClosing: false });
          that._clearError();
          // 当前是兜底地点时，清空以便重新定位
          if (that.data.activePlace && that.data.activePlace.isDefault) {
            that.setData({ activePlace: null });
          }
          that.loadAll();
        } else {
          // 设置页为空：通常是隐私指引未生效、从未成功请求过定位，或系统级定位关闭
          wx.showModal({
            title: '设置中暂无定位项',
            content: '可到系统设置检查微信的定位权限，或直接手动选择城市。开发者工具内的设置页为空属正常，请用真机验证。',
            confirmText: '系统设置',
            cancelText: '手动选城市',
            success(r) {
              if (r.confirm) that.openAppAuthSetting();
              else that.openPlacePanel();
            },
          });
        }
      },
      fail() {
        wx.showToast({ title: '打开设置失败，请到系统设置中开启', icon: 'none' });
      },
    });
  },

  // 系统级权限页（定位总开关、精确位置等）
  openAppAuthSetting() {
    if (!wx.openAppAuthorizeSetting) {
      wx.showToast({ title: '请到手机设置中允许微信使用定位', icon: 'none' });
      return;
    }
    wx.openAppAuthorizeSetting({
      fail: () => wx.showToast({ title: '请到手机设置中允许微信使用定位', icon: 'none' }),
    });
  },

  // ══════════════════════════════════════════════════════════
  // 地点面板
  // ══════════════════════════════════════════════════════════

  openPlacePanel() {
    this.setData({
      placePanel: true,
      searchKeyword: '',
      searchResults: [],
      savedList: savedPlaces.getAll(),
    });
  },

  closePlacePanel() {
    this.setData({
      placePanel: false, searchResults: [], searchKeyword: '',
      keyboardHeight: 0, panelKeyboardStyle: '',
    });
  },

  // 键盘高度变化：把底部面板抬到键盘上方，避免搜索列表被遮挡
  onKeyboardHeightChange(e) {
    const h = Math.max(0, Math.round((e.detail && e.detail.height) || 0));
    if (h === this.data.keyboardHeight) return;
    this.setData({
      keyboardHeight: h,
      panelKeyboardStyle: h
        ? `bottom:${h}px;max-height:calc(100vh - ${h}px - 80rpx);`
        : '',
    });
  },

  // 遮罩点击关闭
  onMaskTap() {
    this.closePlacePanel();
  },

  // 防止面板内点击穿透
  onPanelTap() {},

  // ── 搜索输入（防抖 400ms）────────────────────────────────
  onSearchInput(e) {
    const kw = e.detail.value || '';
    this.setData({ searchKeyword: kw });
    clearTimeout(this._searchTimer);
    if (!kw.trim()) {
      this.setData({ searchResults: [] });
      return;
    }
    this._searchTimer = setTimeout(() => this._doSearch(kw.trim()), 400);
  },

  onSearchConfirm(e) {
    const kw = e.detail.value?.trim();
    if (kw) this._doSearch(kw);
  },

  async _doSearch(kw) {
    this.setData({ searchLoading: true, searchResults: [] });
    try {
      const res = await wx.cloud.callFunction({
        name: 'searchPlace',
        data: { keyword: kw },
      });
      if (res.result?.success) {
        // 补充 isSaved 标记
        const results = (res.result.data.results || []).map(p => ({
          ...p,
          isSaved: savedPlaces.isSaved(p),
        }));
        this.setData({ searchResults: results });
      } else {
        this.setData({ searchResults: [] });
        wx.showToast({ title: '搜索失败', icon: 'none' });
      }
    } catch (e) {
      wx.showToast({ title: '搜索出错', icon: 'none' });
    } finally {
      this.setData({ searchLoading: false });
    }
  },

  // ── 选择地点（搜索结果 or 收藏）─────────────────────────
  selectPlace(e) {
    const place = e.currentTarget.dataset.place;
    if (!place?.lat || !place?.lon) return;
    this.setData({
      activePlace: place,
      placePanel: false,
      searchResults: [],
      searchKeyword: '',
      city: cleanCityName(place.name) || '当前位置',
      keyboardHeight: 0,
      panelKeyboardStyle: '',
    });
    // 与出钓指数共享“最近使用地点”，避免天气页选点后指数仍用旧位置
    try {
      wx.setStorageSync('lastGeo', { lat: place.lat, lon: place.lon, ts: Date.now() });
    } catch (err) {}
    // 城市快照同步更新：下次打开默认就是这个城市
    this._writeLastPlace({ lat: place.lat, lon: place.lon, name: place.name });
    // 不清空缓存：目标地点若有未过期缓存直接复用，缺失的模块再请求云端
    this.loadAll();
  },

  // ── 使用当前定位 ─────────────────────────────────────────
  useCurrentLocation() {
    this.setData({
      activePlace: null,
      placePanel: false,
      searchResults: [],
      searchKeyword: '',
      keyboardHeight: 0,
      panelKeyboardStyle: '',
    });
    // 用户主动点“使用当前定位”：重新允许定位尝试
    this._privacyDeclined = false;
    this._forceLocate = true;
    this.loadAll();
  },

  // ── 收藏/取消收藏 ────────────────────────────────────────
  toggleSave(e) {
    const place = e.currentTarget.dataset.place;
    if (!place) return;
    let newList;
    if (savedPlaces.isSaved(place)) {
      const id = savedPlaces.getSavedId(place);
      newList = savedPlaces.remove(id);
      wx.showToast({ title: '已取消收藏', icon: 'none' });
    } else {
      newList = savedPlaces.add(place);
      wx.showToast({ title: '已收藏', icon: 'success' });
    }
    // 更新搜索结果里的 isSaved 状态
    const searchResults = this.data.searchResults.map(p => ({ ...p, isSaved: savedPlaces.isSaved(p) }));
    this.setData({ savedList: newList, searchResults });
  },

  // ── 删除收藏 ─────────────────────────────────────────────
  removeSaved(e) {
    const id = e.currentTarget.dataset.id;
    const newList = savedPlaces.remove(id);
    this.setData({ savedList: newList });
  },

  // ══════════════════════════════════════════════════════════
  // 14天日历
  // ══════════════════════════════════════════════════════════

  // 数据快照时刻的整点（0-23），用于“现在”游标
  _marineHour() {
    const ts = this._times && this._times.marine;
    return new Date(ts || Date.now()).getHours();
  },

  selectDay(e) {
    const idx = parseInt(e.currentTarget.dataset.idx);
    if (isNaN(idx)) return;
    this._selectDayByIndex(idx);
  },

  _selectDayByIndex(idx) {
    const { allDays, todayIdx } = this.data;
    const atmosByDay = this._atmosByDay || {};
    // 记录选中「日期」而非下标：后续任何一次数据重载都按日期恢复选中，避免错位
    this._selectedDate = allDays[idx] ? allDays[idx].date : null;
    this.setData({ selectedDayIdx: idx, dayStripAnchor: `ds-${idx}` });
    this._applyDayChart(idx, allDays, idx === todayIdx ? this._marineHour() : -1, atmosByDay);
    this._applyDayView(idx);
    // 选中日期超出已加载的验潮站天数时，按需补拉
    this._ensureTideDays(idx);
  },

  // 未来 7 天列表补潮型与出钓等级（依赖潮汐 allDays 与逐小时大气，任一数据到达后重算）
  _enrichDailyRows(rows, allDaysList) {
    const list = rows || [];
    if (!list.length) return list;
    const allDays = allDaysList || this.data.allDays || [];
    const atmosByDay = this._atmosByDay || {};
    return list.map(r => {
      const d = allDays.find(x => x.date === r.dateStr);
      const tideType = d ? (d.tideTypeLabel || '') : (r.tideType || '');
      let scoreText = '';
      let scoreTone = '';
      const ah = r.dateStr && atmosByDay[r.dateStr] ? atmosByDay[r.dateStr] : [];
      if (d && ah.length) {
        const sc = scoreCore.scoreDay(d.hourly || [], ah);
        const g = sc && sc.dayGrade;
        if (g && g.bestScore != null) {
          scoreText = `${Number(g.bestScore).toFixed(1)} ${g.label || ''}`.trim();
          scoreTone = g.bestScore >= 7 ? 'good' : g.bestScore >= 4 ? 'ok' : 'bad';
        }
      }
      return Object.assign({}, r, { tideType, scoreText, scoreTone });
    });
  },

  // 未来 7 天：点选某天 → 联动日期条 / 实况卡 / 逐小时预报，并滚回页面顶部查看该天
  onTapForecastDay(e) {
    const dateStr = e.currentTarget.dataset.date;
    if (!dateStr) return;
    const idx = this.data.allDays.findIndex(d => d.date === dateStr);
    if (idx < 0) return;
    this._selectDayByIndex(idx);
    wx.pageScrollTo({ scrollTop: 0, duration: 300 });
  },

  // 回到今天：日期条点「今天」等价操作，同时把页面滚回顶部
  backToToday() {
    this.selectDay({ currentTarget: { dataset: { idx: this.data.todayIdx } } });
    wx.pageScrollTo({ scrollTop: 0, duration: 300 });
  },

  toggleWave() {
    this.setData({ waveExpanded: !this.data.waveExpanded });
  },

  // 按需加载：仅当选中日超出已加载的验潮站天数时，才把潮汐从 7 天扩到 10 天
  _ensureTideDays(idx) {
    const { allDays, todayIdx, tideDays } = this.data;
    // tideDays 是「从今天起已覆盖的天数」，idx 是 allDays 绝对下标，必须换算成相对偏移
    const offset = idx - todayIdx;
    if (offset < tideDays) return;
    const date = allDays[idx] ? allDays[idx].date : null;
    if (!date) return;
    // 补拉进行中：只更新“最终要选中的日期”，保证最后一次点击生效
    if (this._tideExtending) { this._pendingSelectDate = date; return; }
    this._tideExtending = true;
    this._pendingSelectDate = date;
    this.refreshMarine(true, 10).then(() => {
      const target = this._pendingSelectDate;
      this._pendingSelectDate = null;
      if (!target) return;
      const { allDays: list, todayIdx: tIdx } = this.data;
      const i = list.findIndex(d => d.date === target);
      if (i < 0) return;
      this._selectedDate = target;
      this.setData({ selectedDayIdx: i });
      this._applyDayChart(i, list, i === tIdx ? this._marineHour() : -1, this._atmosByDay || {});
    }).finally(() => { this._tideExtending = false; });
  },

  // 计算选中天的折线图 + 极值 + 浪况趋势 + 鱼口评分
  _applyDayChart(idx, allDays, currentHour = -1, atmosByDay = {}) {
    const day = allDays[idx];
    if (!day) return;

    // 曲线用次日 00:00 补 24:00 终点（仅用于绘图/探针，不改原始 24 整点数据）
    const nextChartFirst = allDays[idx + 1] && allDays[idx + 1].tideChart && allDays[idx + 1].tideChart[0];
    const tideChart = withDayClose(day.tideChart || [], nextChartFirst ? nextChartFirst.level : null);
    const extremes  = day.extremes  || [];
    const hourly    = day.hourly    || [];

    // 折线图
    const { points, axisMin, axisMax, minLevel, maxLevel } = buildChartPoints(tideChart);
    const dayCurveSrc = buildCurveSvg(points, {
      // 2 倍分辨率渲染再缩放到 682rpx，避免放大时出现阶梯状锯齿
      width: CHART_W_RPX * 2,
      height: CHART_H_RPX * 2,
      strokeWidth: 6,
      // 曲线嵌在天气动画卡（深色）里，用浅薄荷色保证对比度
      color: '#6ee7b7',
    });
    const extremePoints = markExtremePoints(points, extremes);
    // 图例优先展示真实高低潮极值，缺失时回退到曲线最大/最小值
    const highs = extremes.filter(e => e.type === 'high').map(e => e.level).filter(Number.isFinite);
    const lows  = extremes.filter(e => e.type === 'low').map(e => e.level).filter(Number.isFinite);
    const dayHighTide = highs.length ? Math.max(...highs) : maxLevel;
    const dayLowTide  = lows.length  ? Math.min(...lows)  : minLevel;
    const metaStation = !!(this.data.tideMeta && this.data.tideMeta.datum === 'station');
    const dayDatumMixed = metaStation && String(day.tideSource || '').indexOf('qweather') !== 0;
    const dayWave24hPoints = build48hLinePoints(hourly, 'waveHeight');
    // “现在”游标：今天按分钟定位到曲线上（与 _syncNowTide 的推进口径一致）
    let dayCurrentPointX = -1;
    if (currentHour >= 0) {
      const snap = new Date((this._times && this._times.marine) || Date.now());
      const snapMin = snap.getHours() * 60 + snap.getMinutes();
      dayCurrentPointX = xOfHour(Math.min(snapMin / 60, 24));
    }
    const dayCurrentPointY = dayCurrentPointX >= 0 && points.length
      ? yAtX(points, dayCurrentPointX)
      : null;
    const nowLevel = dayCurrentPointY != null
      ? levelFromY(dayCurrentPointY, axisMin, axisMax)
      : null;
    // 海面波浪：只要该日有潮汐曲线就渲染。今天跟随当前时刻，其它日固定 12 时
    const seaHour = currentHour >= 0 ? Math.min(currentHour, 23) : SEA_REF_HOUR;
    const seaWaveRow = hourly[Math.min(seaHour, hourly.length - 1)] || null;
    const seaWave = seaWaveSpec(
      seaWaveRow && seaWaveRow.waveHeight != null
        ? seaWaveRow.waveHeight
        : (currentHour >= 0 && this.data.currentData ? this.data.currentData.waveHeight : null)
    );
    const seaLevelY = points.length
      ? (dayCurrentPointX >= 0 ? dayCurrentPointY : yAtX(points, xOfHour(SEA_REF_HOUR)))
      : null;

    // ── 鱼口评分 ──────────────────────────────────────────
    const atmosHourly = atmosByDay[day.date] || [];
    const { heatmap, bestWindows, dayGrade } = scoreCore.scoreDay(hourly, atmosHourly);

    this.setData({
      selectedDayData:  Object.assign({}, day, { tideChart }),
      dayChartPoints:   points,
      dayCurveSrc,
      curveAnimKey:     dayCurveSrc !== this.data.dayCurveSrc ? (this.data.curveAnimKey === 0 ? 1 : 0) : this.data.curveAnimKey,
      dayExtremePoints: extremePoints,
      dayHighTide,
      dayLowTide,
      dayDatumMixed,
      dayChartAxisMin:  axisMin,
      dayChartAxisMax:  axisMax,
      dayWave24hPoints,
      dayCurrentPointX,
      dayCurrentPointY,
      seaLevelY,
      // 首屏当前潮高就取曲线交点值，避免先显示服务端整点值、随后再跳变
      ...(nowLevel != null && this.data.currentData
        ? { 'currentData.seaLevelMSL': nowLevel }
        : {}),
      seaWaveAmp: seaWave.amp,
      seaWaveDur: seaWave.dur,
      // 鱼口
      dayFishHeatmap:  heatmap,
      dayBestWindows:  bestWindows,
      dayGrade,
    });
    this.setData({ probeVisible: false });
    this._chartRect = null;
  },

  // ── 全页跟随日期：重算所有「随日期变化」的展示数据 ──────────
  // 实况卡、海洋环境等只在今天有意义的区块由 dayView 控制显隐/换数据
  _applyDayView(idx) {
    const { allDays, todayIdx } = this.data;
    const day = allDays[idx];
    if (!day) return;
    const isToday = idx === todayIdx;
    const isPast = idx < todayIdx;
    const coords = this._coords || { lat: DEFAULT_PLACE.lat, lon: DEFAULT_PLACE.lon };
    const atmosByDay = this._atmosByDay || {};
    const atmosHourly = atmosByDay[day.date] || [];
    // 和风逐小时只覆盖预报窗口，历史日通常没有天气数据，此时不给出钓分
    const hasWeather = atmosHourly.length > 0;
    const scores = scoreCore.scoreDay(day.hourly || [], atmosHourly);
    const snapTs = (this._times && this._times.marine) || Date.now();

    // 天光：今天沿用和风天文数据，其它日按该日期本地推算日出日落
    const daylight = isToday
      ? (this._extraDaylight ||
          buildDaylight({ sun: null, now: new Date(), lat: coords.lat, lon: coords.lon }))
      : buildDaylightForDate(parseDateKey(day.date) || new Date(), coords.lat, coords.lon);

    const timeline = buildTimeline({
      daylight,
      extremes: (day.extremes && day.extremes.length)
        ? day.extremes
        : (isToday ? this.data.todayExtremes : []),
      // 今天用服务分（与「逐小时鱼口」同源）；历史日缺少逐小时天气，不在节奏条上展示
      bestWindows: isToday
        ? this._todayFishBands()
        : (hasWeather && !isPast ? scores.bestWindows : []),
      now: isToday ? new Date() : null,
    });

    // 温度曲线：今天跨天 24 小时；其它日取该日 0–23 时
    const hourCurve = isToday
      ? hourCurveUtil.buildHourCurve(hourCurveUtil.buildHourly(atmosByDay, snapTs))
      : hourCurveUtil.buildHourCurve(hourCurveUtil.buildHourlyOfDay(atmosHourly));

    const daySummary = isToday ? null : this._buildDaySummary(day, atmosHourly, scores, hasWeather);
    // 四格永远用同一套口径（今天也用同一 builder 算范围；风力按「今日剩余」统计）
    const heroMetrics = this._buildHeroMetrics(
      daySummary || this._buildDaySummary(
        day, atmosHourly, scores, hasWeather,
        isToday ? new Date().getHours() : null
      ),
      isToday
    );

    const patch = {
      dayView: isToday ? 'today' : (isPast ? 'past' : 'forecast'),
      dayViewLabel: isToday ? '今天' : this._dayLabelOf(day),
      heroMetrics,
      // 波形带标题：今天/明天这类相对词不再拼日期，其余日期显示 月/日；含潮差与高低潮
      waveTitle: this._buildWaveTitle(day, isToday, daySummary),
      dayViewDate: day.date,
      // 选中日的天气概览：从「未来 7 天」里拆出来，随选中日显示在逐小时区块
      selectedDaily: isToday ? null
        : ((this.data.dailyRows || []).find(r => r.dateStr === day.date) || null),
      dayStripAnchor: `ds-${idx}`,
      daylight,
      // 月出月落只有今天有真实数据，其它日期只画白昼色带
      skyBands: buildSkyBands(daylight, isToday ? this.data.moonTimes : null),
      timeline,
      timelineTip: null,
      hourCurve,
      hourTip: null,
      tipHourScores: scores.scores || [],
      dayScore: hasWeather && scores.dayGrade ? scores.dayGrade.avgScore : null,
      dayScoreLabel: hasWeather && scores.dayGrade ? scores.dayGrade.label : '',
      dayScoreRange: hasWeather && scores.scoreRange ? scores.scoreRange : null,
      dayScoreBest: hasWeather && scores.bestWindows && scores.bestWindows.length
        ? scores.bestWindows[0]
        : null,
      // 逐小时天气与逐小时浪况合并成同一条横滑轨道
      weatherStrip: this._buildWeatherStrip(atmosHourly, day.hourly),
      daySummary,
      tripPlans: isToday
        ? (this._todayTripPlans || [])
        : (hasWeather && !isPast
          ? scoreCore.buildTripPlans(scores.scores || []).filter(p => p && p.plan)
          : []),
      bandTip: '',
    };

    if (isToday) {
      // 今天的 12 小时色带来自服务端跨天序列，这里恢复它与否决提示
      patch.hourBand = this._todayHourBand || [];
      patch.vetoTip = this._todayVetoTip || '';
    } else {
      // 历史日缺天气，评分口径不完整，直接不给色带
      patch.hourBand = hasWeather ? this._buildDayBand(scores.scores || []) : [];
      patch.vetoTip = '';
      patch.goldenActive = '';
    }
    this.setData(patch);
  },

  // 天气数据刷新后，同步「选中日概览」（7 天列表可能晚于海况到达）
  _syncSelectedDaily() {
    const { dailyRows, dayView, dayViewDate } = this.data;
    const hit = dayView && dayView !== 'today' && dayViewDate
      ? ((dailyRows || []).find(r => r.dateStr === dayViewDate) || null)
      : null;
    this.setData({ selectedDaily: hit });
  },

  // 选中日文案：今天/明天这类相对说法后面补上具体日期（统一用「M月D日」更直观）
  _dayLabelOf(day) {
    if (!day || !day.date) return '';
    const md = `${Number(day.date.slice(5, 7))}月${Number(day.date.slice(8, 10))}日`;
    const t = day.dateLabel;
    return (t && t !== '今天' && t !== '昨天' && t !== '明天') ? md : `${t} · ${md}`;
  },

  // 波形带标题：如「今天 潮差 3.85米 高 5.37/低 1.52」；相对日期词不再叠日期
  _buildWaveTitle(day, isToday, summary) {
    if (!day) return '';
    const md = day.date ? `${Number(day.date.slice(5, 7))}/${Number(day.date.slice(8, 10))}` : '';
    const rel = ['前天', '昨天', '今天', '明天', '后天'];
    const t = day.dateLabel;
    const head = isToday ? '今天' : (rel.indexOf(t) >= 0 ? t : md);

    const extremes = Array.isArray(day.extremes) && day.extremes.length
      ? day.extremes
      : (isToday ? (this.data.todayExtremes || []) : []);
    const highs = extremes.filter(e => e.type === 'high').map(e => e.level).filter(Number.isFinite);
    const lows = extremes.filter(e => e.type === 'low').map(e => e.level).filter(Number.isFinite);
    const range = summary && summary.tideRange != null
      ? summary.tideRange
      : (day.tideRangeValue != null ? day.tideRangeValue : (isToday ? this.data.tideRange : null));
    const high = summary && summary.highTide != null
      ? summary.highTide
      : (highs.length ? Math.max.apply(null, highs) : null);
    const low = summary && summary.lowTide != null
      ? summary.lowTide
      : (lows.length ? Math.min.apply(null, lows) : null);
    const fmt = v => (v != null ? `${v}米` : '--');
    return `${head} 潮差 ${fmt(range)} 高 ${fmt(high)}/低 ${fmt(low)}`;
  },

  // 未来某日的出钓色带：取 06–18 时共 12 格，与今天的 12 格视觉对齐
  _buildDayBand(scores) {
    return (scores || [])
      .filter(s => s.hour >= 6 && s.hour <= 17)
      .map(row => {
        const g = scoreCore.gradeOf(row.score);
        return {
          hour: row.timeStr || `${String(row.hour).padStart(2, '0')}:00`,
          label: String(row.hour).padStart(2, '0'),
          score: row.score.toFixed(1),
          color: g.color,
          h: Math.max(16, Math.round(row.score * 7)),
          main: (row.vetoes && row.vetoes.length)
            ? row.vetoes[0]
            : scoreCore.worstFactor(row.factors),
          isNow: false,
        };
      });
  },

  // 未来/历史某日的概览：实况卡里只有“此刻”才成立的指标改用当日统计量
  // fromHour：只看该小时之后的风（今天用「今日剩余」口径），其它日期不传
  _buildDaySummary(day, atmosHourly, scores, hasWeather, fromHour = null) {
    const hourly = day.hourly || [];
    const extremes = day.extremes || [];
    const nums = field => atmosHourly
      .map(a => a[field])
      .filter(v => Number.isFinite(v));
    const max = arr => (arr.length ? Math.max.apply(null, arr) : null);
    const min = arr => (arr.length ? Math.min.apply(null, arr) : null);

    const highs = extremes.filter(e => e.type === 'high');
    const lows = extremes.filter(e => e.type === 'low');
    const highTide = max(highs.map(e => e.level).filter(Number.isFinite));
    const lowTide = min(lows.map(e => e.level).filter(Number.isFinite));
    const tideRange = highTide != null && lowTide != null
      ? parseFloat((highTide - lowTide).toFixed(2))
      : (day.tideRangeValue != null ? day.tideRangeValue : null);

    const temps = nums('tempAir');
    // 逐小时风：今天只统计当前小时之后，副标题的「今日剩余」才不会与全天最值矛盾
    const restHours = fromHour == null
      ? atmosHourly
      : atmosHourly.filter(a => a.hour != null && a.hour >= fromHour);
    const winds = (restHours.length ? restHours : atmosHourly)
      .map(a => a.windSpeed)
      .filter(v => Number.isFinite);
    const waves = hourly.map(h => h.waveHeight).filter(Number.isFinite);
    const ssts = hourly.map(h => h.sst).filter(Number.isFinite);
    const mid = atmosHourly.length ? atmosHourly[Math.min(12, atmosHourly.length - 1)] : null;
    const windMax = max(winds);
    const windMin = min(winds);

    return {
      dateLabel: day.dateLabel || '',
      weekLabel: day.weekLabel || '',
      wxIcon: hourCurveUtil.labelIcon(mid && mid.wmoLabel),
      wxDesc: (mid && mid.wmoLabel) || '--',
      tempHigh: max(temps),
      tempLow: min(temps),
      windMax: windMax == null ? null : Math.round(windMax),
      windLevel: windMax == null ? null : scoreCore.beaufort(windMax / 3.6),
      windLevelMin: windMin == null ? null : scoreCore.beaufort(windMin / 3.6),
      pop: max(nums('pop')),
      waveMin: min(waves),
      waveMax: max(waves),
      sstMin: min(ssts),
      sstMax: max(ssts),
      tideRange,
      highTide,
      lowTide,
      tideTypeLabel: day.tideTypeLabel || '',
      bestWindow: hasWeather ? ((scores.bestWindows || [])[0] || null) : null,
      dayGrade: hasWeather ? (scores.dayGrade || null) : null,
      note: hasWeather ? '' : (day.isPast ? '历史数据 · 仅潮汐与浪况' : '天气数据待更新'),
      moon: scoreCore.moonInfo(parseDateKey(day.date) || new Date()),
    };
  },

  // 四格指标：主值统一为「当日范围」，副标题只补主值没有的信息（当前值 / 口径 / 入口）
  // 整个卡片本来就按选中日展示，副标题里不再重复「今日 / 当日」
  _buildHeroMetrics(summary, isToday) {
    const s = summary || {};
    const cur = this.data.currentData || {};
    const fmt = (v, d) => (v == null ? '--' : Number(v).toFixed(d));
    const range = (a, b, unit, d) => {
      if (a == null || b == null) return '--';
      const same = Math.abs(Number(a) - Number(b)) < Math.pow(10, -d) / 2;
      return same ? `${fmt(b, d)}${unit}` : `${fmt(a, d)}–${fmt(b, d)}${unit}`;
    };
    const lvl = (a, b) => {
      if (a == null || b == null) return '--';
      return a === b ? `${b}级` : `${a}–${b}级`;
    };
    const curWind = this.data.weather && this.data.weather.windSpeed != null
      ? this.data.weather.windSpeed : null;
    const curLevel = curWind == null ? null : scoreCore.beaufort(curWind / 3.6);
    // 出钓指数：一天里各小时分数不同，主值用区间（最差–最好），副标题给最佳窗口；
    // 今天同时保留当前分，未来日补等级，避免单一均值掩盖真正能出钓的窗口
    let scoreVal = null;
    let scoreNote = '';
    let scoreTone = 'na';
    if (isToday) {
      const rg = this.data.goScoreRange;
      const best = this.data.goScoreBest;
      const curScore = this.data.goScore;
      scoreVal = heroRangeText(rg);
      if (scoreVal == null && curScore != null) scoreVal = curScore;
      const win = heroWindowShort(best);
      if (curScore != null && win) scoreNote = `当前${curScore} · 最佳${win} ›`;
      else if (curScore != null) scoreNote = this.data.goScoreLevel ? `当前 ${this.data.goScoreLevel} ›` : '当前分 ›';
      else scoreNote = '当前分 ›';
      scoreTone = heroScoreTone(rg ? rg.max : curScore);
    } else {
      const rg = this.data.dayScoreRange;
      const best = this.data.dayScoreBest;
      scoreVal = heroRangeText(rg);
      if (scoreVal == null && this.data.dayScore != null) scoreVal = this.data.dayScore;
      const win = heroWindowShort(best);
      if (win) scoreNote = `最佳${win} · ${this.data.dayScoreLabel || '可参考'} ›`;
      else scoreNote = this.data.dayScoreLabel ? `均分 ${this.data.dayScoreLabel} ›` : '均分 ›';
      scoreTone = heroScoreTone(rg ? rg.max : this.data.dayScore);
    }
    return {
      wave: range(s.waveMin, s.waveMax, 'm', 2),
      waveNote: isToday && cur.waveHeight != null ? `当前 ${cur.waveHeight}m` : '',
      sst: range(s.sstMin, s.sstMax, '°', 1),
      // 水温格同时给出气温：主值是水温范围，副标题补气温高低温，省掉单独的气温格
      sstNote: s.tempHigh != null && s.tempLow != null
        ? `气温 ${Math.round(s.tempHigh)}°/${Math.round(s.tempLow)}°`
        : '水温',
      wind: lvl(s.windLevelMin, s.windLevel),
      windNote: isToday
        ? (curLevel != null ? `当前 ${curLevel}级` : '')
        : (s.windMax != null ? `最大 ${s.windMax}km/h` : ''),
      score: scoreVal,
      scoreNote: scoreNote,
      scoreTone: scoreTone,
    };
  },

  // ══════════════════════════════════════════════════════════
  // 探针游标
  // ══════════════════════════════════════════════════════════
  onChartTouchStart(e) { this._chartProbeUpdate(e); },
  onChartTouchMove(e)  { this._chartProbeUpdate(e); },
  onChartTouchEnd() {
    clearTimeout(this._probeHideTimer);
    this._probeHideTimer = setTimeout(() => this.setData({
      probeVisible: false,
      seaLevelY: this._currentSeaLevelY(),
    }), 1500);
  },

  // 曲线上某横坐标（%）对应的潮高（与图上曲线严格一致）
  _levelAtX(xPct) {
    const pts = this.data.dayChartPoints || [];
    if (!pts.length) return null;
    return levelFromY(yAtX(pts, xPct), this.data.dayChartAxisMin, this.data.dayChartAxisMax);
  },

  // 拖动结束 / 隐藏探针后恢复海面高度：今天回当前时刻，其它日回 12 时基准
  _currentSeaLevelY() {
    const { dayChartPoints, dayCurrentPointX, selectedDayData } = this.data;
    if (!selectedDayData || !dayChartPoints.length) return null;
    const x = selectedDayData.isToday ? dayCurrentPointX : xOfHour(SEA_REF_HOUR);
    if (x < 0) return null;
    return yAtX(dayChartPoints, x);
  },

  _chartProbeUpdate(e) {
    const touch = e.touches[0];
    if (!touch) return;
    // 优先使用选中天的数据（日历模式），否则用今日数据
    const { selectedDayData, tideChart24h, dayChartPoints, chartPoints } = this.data;
    const tideChart = selectedDayData?.tideChart?.length ? selectedDayData.tideChart : tideChart24h;
    const cPoints   = dayChartPoints?.length ? dayChartPoints : chartPoints;
    if (!tideChart || tideChart.length < 2) return;
    clearTimeout(this._probeHideTimer);

    const doUpdate = (rect) => {
      if (!rect) return;
      const xPct = Math.max(0, Math.min(100, ((touch.clientX - rect.left) / rect.width) * 100));
      // 与 buildChartPoints 的左右留白和 24h 轴口径保持一致，探针才会落在曲线点上
      const rel = Math.max(0, Math.min(1, (xPct - CHART_X_PAD) / (100 - CHART_X_PAD * 2)));
      const n = tideChart.length;
      const rawIdx = Math.min(n - 1, rel * 24);
      const i0 = Math.min(Math.floor(rawIdx), n - 2);
      const i1 = i0 + 1;
      const frac = rawIdx - i0;
      const d0 = tideChart[i0], d1 = tideChart[i1];
      const linearLevel = d0.level + (d1.level - d0.level) * frac;
      const t0m = parseInt(d0.timeStr.split(':')[0]) * 60 + parseInt(d0.timeStr.split(':')[1]);
      const t1m = parseInt(d1.timeStr.split(':')[0]) * 60 + parseInt(d1.timeStr.split(':')[1]);
      const tMin = t0m + (t1m - t0m) * frac;
      const tMinR = Math.round(tMin);
      const timeStr = tMinR >= 1440
        ? '24:00'
        : `${String(Math.floor(tMinR / 60)).padStart(2,'0')}:${String(tMinR % 60).padStart(2,'0')}`;
      const slope = d1.level - d0.level;
      const px = parseFloat((CHART_X_PAD + rel * (100 - CHART_X_PAD * 2)).toFixed(1));
      const py = cPoints.length ? yAtX(cPoints, px) : null;
      // 探针读数同样取曲线交点值，避免与目测位置差几厘米
      const useDayPts = !!(dayChartPoints && dayChartPoints.length);
      const axisMin = useDayPts ? this.data.dayChartAxisMin : this.data.chartAxisMin;
      const axisMax = useDayPts ? this.data.dayChartAxisMax : this.data.chartAxisMax;
      const curveLevel = py != null ? levelFromY(py, axisMin, axisMax) : null;
      const level = curveLevel != null ? curveLevel : linearLevel;
      const hs = (this.data.dayFishHeatmap || [])[i0];
      this.setData({
        probeVisible: true,
        probeX: px,
        probePointY: py != null ? py : 50,
        // 海水填充跟随拖动值
        seaLevelY: py != null ? py : 50,
        probeTooltip: {
          timeStr, level: parseFloat(Number(level).toFixed(2)),
          tideState: slope > 0.05 ? '⬆ 涨潮' : slope < -0.05 ? '⬇ 退潮' : '— 平潮',
          hourIdx: i0,
          score: hs ? hs.score : null,
          scoreLabel: hs ? hs.label : '',
          scoreColor: hs ? hs.color : '',
        },
      });
    };

    if (this._chartRect) {
      doUpdate(this._chartRect);
    } else {
      wx.createSelectorQuery()
        .select('.tide-chart-body')
        .boundingClientRect(rect => { this._chartRect = rect; doUpdate(rect); })
        .exec();
    }
  },

  // ══════════════════════════════════════════════════════════
  // 天气详情（已并入首页）
  // ══════════════════════════════════════════════════════════
  // 实况卡「预报 / 详情」：滚动到「未来 7 天」区块，避开吸顶导航与日期条
  scrollToWeekForecast() {
    wx.pageScrollTo({
      selector: '#weather-forecast',
      offsetTop: -(this.data.navBarH + 60),
      duration: 300,
    });
  },

  onShareAppMessage() {
    const { city, goScore } = this.data;
    const head = city ? `${city}今日潮汐` : '今日潮汐';
    return {
      title: goScore != null ? `${head} · 出钓指数 ${goScore} 分` : `${head} · 海况与出钓指数`,
      path: '/pages/weather/weather',
    };
  },

  onShareTimeline() {
    const { city, goScore } = this.data;
    const head = city ? `${city}今日潮汐` : '今日潮汐';
    return {
      title: goScore != null ? `${head} · 出钓指数 ${goScore} 分` : `${head} · 海况与出钓指数`,
    };
  },
});
