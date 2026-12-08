// pages/tide-forecast/tide-forecast.js — 潮汐预报（按日切换：天气/海况/潮汐/日月）
const apiCache = require('../../utils/apiCache');
const fishScore = require('../../utils/fishScore');
const tideUtils = require('../../utils/tideUtils');
const { buildCurveSvg } = require('../../utils/tideChart');

// 定位不可用时的兜底地点（与潮汐首页保持一致）
const DEFAULT_PLACE = { name: '厦门市', lat: 24.4798, lon: 118.0894 };

// ── 月相（朔望月近似算法）──────────────────────────────────
const SYNODIC_MONTH = 29.530588853;
const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);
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

function getMoonInfo(date) {
  const days = (date.getTime() - KNOWN_NEW_MOON) / 86400000;
  let age = days % SYNODIC_MONTH;
  if (age < 0) age += SYNODIC_MONTH;
  const phase = age / SYNODIC_MONTH;
  const idx = Math.floor(((phase + 1 / 16) % 1) * 8);
  return { ...MOON_PHASES[idx], age: parseFloat(age.toFixed(1)) };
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

// ── 本地日出日落（NOAA 简化式，按日期推算）──────────────────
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
  if (cosHa > 1 || cosHa < -1) return null;
  const ha = deg(Math.acos(cosHa));
  return {
    sunrise: minToHHMM(720 - 4 * (lon + ha) - eqtime + 480),
    sunset:  minToHHMM(720 - 4 * (lon - ha) - eqtime + 480),
  };
}

// ── 图表几何（与潮汐首页的曲线完全一致）───────────────────
const CHART_H_RPX  = 360;
const CHART_W_RPX  = 682;
const CHART_X_PAD  = 2;
const CHART_PAD_TOP_RPX    = 76;
const CHART_PAD_BOTTOM_RPX = 80;
const AXIS_PAD_RATIO = 0.02;

function calcAxis(minL, maxL) {
  const span = maxL - minL;
  if (span <= 0.01) {
    const flatMin = Math.max(0, Math.floor((minL - 0.5) * 10) / 10);
    const flatMax = Math.ceil((maxL + 0.5) * 10) / 10;
    return { axisMin: flatMin, axisMax: flatMax > flatMin ? flatMax : flatMin + 0.1 };
  }
  const pad = span * AXIS_PAD_RATIO;
  let axisMin = Math.floor((minL - pad) * 10) / 10;
  const axisMax = Math.ceil((maxL + pad) * 10) / 10;
  if (minL >= 0 && axisMin < 0) axisMin = 0;
  return { axisMin, axisMax: axisMax > axisMin ? axisMax : axisMin + 0.1 };
}

function buildChartPoints(tideChart24h) {
  if (!tideChart24h || tideChart24h.length === 0) return { points: [], axisMin: 0, axisMax: 6 };
  const levels = tideChart24h.map(t => t.level).filter(v => v != null);
  if (!levels.length) return { points: [], axisMin: 0, axisMax: 6 };
  const minL = Math.min(...levels), maxL = Math.max(...levels);
  const { axisMin, axisMax } = calcAxis(minL, maxL);
  const range = axisMax - axisMin;
  const PLOT_H = CHART_H_RPX - CHART_PAD_TOP_RPX - CHART_PAD_BOTTOM_RPX;
  const n = tideChart24h.length - 1;
  const points = tideChart24h.map((t, i) => {
    const yPx = CHART_PAD_TOP_RPX + (1 - (t.level - axisMin) / range) * PLOT_H;
    return {
      x: parseFloat((CHART_X_PAD + (i / n) * (100 - CHART_X_PAD * 2)).toFixed(2)),
      y: parseFloat((yPx / CHART_H_RPX * 100).toFixed(2)),
      timeStr: t.timeStr, level: t.level,
    };
  });
  return { points, axisMin, axisMax, minLevel: minL, maxLevel: maxL };
}

function markExtremePoints(chartPoints, extremes) {
  return (extremes || []).map(ext => {
    const match = chartPoints.reduce((best, pt) =>
      Math.abs(pt.level - ext.level) < Math.abs((best?.level ?? 999) - ext.level) ? pt : best, null);
    if (!match) return null;
    const edge = match.x < 12 ? 'chart-extreme-start' : (match.x > 88 ? 'chart-extreme-end' : '');
    return { ...ext, x: match.x, y: match.y, edge };
  }).filter(Boolean);
}

function isValidMarine(d) {
  return !!(d && d.currentData && Array.isArray(d.tideChart24h) &&
    Array.isArray(d.allDays) && d.allDays.length > 0);
}

// 未来 7 天里综合鱼口最好的 3 天
function buildWeekBestDays(allDays, atmosByDay) {
  if (!Array.isArray(allDays)) return [];
  const list = [];
  allDays.forEach(day => {
    if (!day || !Array.isArray(day.hourly) || !day.hourly.length) return;
    const { dayGrade } = fishScore.calcDayScores(day.hourly, atmosByDay[day.date] || []);
    if (!dayGrade) return;
    list.push({
      date:      day.date,
      dateLabel: day.dateLabel,
      weekLabel: day.weekLabel,
      avgScore:  dayGrade.avgScore,
      label:     dayGrade.label,
      color:     dayGrade.color,
      isToday:   !!day.isToday,
    });
  });
  return list.sort((a, b) => b.avgScore - a.avgScore).slice(0, 3);
}

Page({
  data: {
    loading: true,
    errorMsg: '',
    days: [],
    selectedIdx: 0,
    selectedDate: '',
    weatherByDate: {},
    weekBestDays: [],
    day: null,
    dayHasTide: false,
    summary: null,
    dayChartPoints: [],
    dayCurveSrc: '',
    dayExtremePoints: [],
    dayChartAxisMin: 0,
    dayChartAxisMax: 6,
    dayCurrentPointX: -1,
    tideSource: '',
    bestWindows: [],
    heatmap: [],
    dayGrade: null,
    probeVisible: false,
    probeX: 0,
    probePointY: 0,
    probeTooltip: null,
    refreshedAt: '',
  },

  onLoad() {
    this._geo = this._resolveGeo();
    this._atmos = {};
    this.load(false);
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().init();
    }
    this._chartRect = null;
    // 首页切换了地点：同步重新加载
    const geo = this._resolveGeo();
    if (this._geo && (geo.lat !== this._geo.lat || geo.lon !== this._geo.lon)) {
      this._geo = geo;
      this.setData({ days: [], selectedIdx: 0, day: null, summary: null, dayChartPoints: [] });
      this.load(true);
      return;
    }
  },

  onPullDownRefresh() {
    // 只强制刷新天气/气压（免费），海况保持缓存，避免重复计费
    const { lat, lon } = this._geo || {};
    if (lat != null) {
      apiCache.remove(apiCache.geoKey('weather', lat, lon));
      apiCache.remove(apiCache.geoKey('atmos', lat, lon));
    }
    this.load(true).finally(() => wx.stopPullDownRefresh());
  },

  _resolveGeo() {
    const g = wx.getStorageSync('lastGeo');
    if (g && g.lat != null && g.lon != null) return { lat: g.lat, lon: g.lon };
    return { lat: DEFAULT_PLACE.lat, lon: DEFAULT_PLACE.lon };
  },

  async load(force) {
    if (this._loading) return;
    this._loading = true;
    const { lat, lon } = this._geo || {};
    if (lat == null) {
      this._loading = false;
      this.setData({ loading: false, errorMsg: '暂无定位信息，请先到潮汐页获取定位' });
      return;
    }
    if (!this.data.days.length) this.setData({ loading: true, errorMsg: '' });

    try {
      const marineKey  = apiCache.geoKey('marine', lat, lon);
      const weatherKey = apiCache.geoKey('weather', lat, lon);
      const atmosKey   = apiCache.geoKey('atmos', lat, lon);

      let mEntry = apiCache.getEntry(marineKey);
      if (mEntry && (!isValidMarine(mEntry.data) || !apiCache.isMarineToday(mEntry.data))) {
        apiCache.remove(marineKey);
        mEntry = null;
      }
      const wEntry = apiCache.getEntry(weatherKey);
      const aEntry = apiCache.getEntry(atmosKey);

      const tasks = [];
      if (!mEntry) {
        tasks.push({ key: 'marine', fn: wx.cloud.callFunction({ name: 'getMarineData', data: { lat, lon, tideDays: 7 } }) });
      }
      if (force || !wEntry) {
        tasks.push({ key: 'weather', fn: wx.cloud.callFunction({ name: 'getWeather', data: { lat, lon } }) });
      }
      if (force || !aEntry) {
        tasks.push({ key: 'atmos', fn: wx.cloud.callFunction({ name: 'getWeatherForecast', data: { lat, lon } }) });
      }

      let marine = mEntry ? mEntry.data : null;
      let weather = wEntry ? wEntry.data : null;
      let atmos = aEntry ? aEntry.data : null;

      if (tasks.length) {
        const results = await Promise.allSettled(tasks.map(t => t.fn));
        results.forEach((r, i) => {
          if (r.status !== 'fulfilled' || !r.value?.result?.success) return;
          const d = r.value.result.data;
          if (d == null) return;
          const key = tasks[i].key;
          if (key === 'marine') {
            if (isValidMarine(d)) {
              marine = d;
              if (apiCache.isMarineToday(d)) apiCache.set(marineKey, d, apiCache.TTL.marine);
            }
          } else if (key === 'weather') {
            weather = d;
            apiCache.set(weatherKey, d, apiCache.TTL.weather_live);
          } else if (key === 'atmos') {
            atmos = d;
            apiCache.set(atmosKey, d, apiCache.TTL.atmos);
          }
        });
      }

      if (!isValidMarine(marine)) {
        this.setData({ loading: false, errorMsg: '海况数据加载失败，请下拉刷新重试' });
        return;
      }

      const all = marine.allDays || [];
      const todayIdx = marine.todayIdx >= 0 ? marine.todayIdx : 0;
      const todayStr = (all[todayIdx] && all[todayIdx].date) || '';
      // 过去 7 天 + 今天 + 未来 6 天：历史日期直接用服务端返回（或本地缓存）的数据，
      // 没有潮汐记录时由 _applyDay 标记为空态，不额外请求
      const annotated = tideUtils.annotateDayTideTypes(all);

      const forecast = (weather && weather.forecast) || [];
      const byDate = {};
      forecast.forEach(f => { if (f.dateStr) byDate[f.dateStr] = f; });

      const days = annotated.map(d => {
        const w = byDate[d.date];
        return Object.assign({}, d, {
          wIcon: w ? w.icon : '',
          wDesc: w ? w.desc : '',
          wHigh: w && w.tempHigh != null ? w.tempHigh : null,
          wLow:  w && w.tempLow  != null ? w.tempLow  : null,
        });
      });

      this._atmos = (atmos && atmos.byDay) || {};
      if (!this.data.days.length) this.setData({ loading: false, errorMsg: '' });
      this.setData({
        days,
        // 推荐出钓日只看今天及未来
        weekBestDays: buildWeekBestDays(days.filter(d => d.date >= todayStr), this._atmos),
        weatherByDate: byDate,
        refreshedAt: this._nowText(),
      });

      // 默认选中今天（历史日期仅在用户主动切换时展示）
      let idx = Math.max(0, days.findIndex(d => d.date === todayStr));
      const cur = this.data.selectedDate;
      if (cur) {
        const ci = days.findIndex(d => d.date === cur);
        if (ci >= 0) idx = ci;
      }
      this._applyDay(idx);
    } catch (e) {
      console.warn('[tide-forecast] load 失败:', e && (e.errMsg || e.message));
      if (!this.data.days.length) {
        this.setData({ loading: false, errorMsg: '加载失败，请下拉刷新重试' });
      }
    } finally {
      this._loading = false;
      this.setData({ loading: false });
    }
  },

  _nowText() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} 更新`;
  },

  // 选择日期
  selectDay(e) {
    const idx = parseInt(e.currentTarget.dataset.idx, 10);
    if (!(idx >= 0) || idx === this.data.selectedIdx) return;
    this._applyDay(idx);
  },

  // 推荐出钓日：点击直接定位到对应日期
  selectWeekBest(e) {
    const date = e.detail && e.detail.date;
    if (!date || date === this.data.selectedDate) return;
    const idx = (this.data.days || []).findIndex(d => d.date === date);
    if (idx >= 0) this._applyDay(idx);
  },

  // 潮高基准说明：点「?」按需展示，替代常驻提示行
  onTideSourceHelp() {
    const src = this.data.tideSource;
    const content = src === 'model'
      ? '该日无验潮站数据，潮高为模型推算值（MSL 基准），仅适合与同为模型推算的日期互相比较。'
      : '潮高来自当地验潮站，采用当地基准面，可与相邻验潮站日直接比较。';
    wx.showModal({
      title: '潮高数据说明',
      content,
      showCancel: false,
      confirmText: '知道了',
    });
  },

  // 前一天 / 后一天
  prevDay() {
    if (this.data.selectedIdx > 0) this._applyDay(this.data.selectedIdx - 1);
  },

  nextDay() {
    if (this.data.selectedIdx < this.data.days.length - 1) this._applyDay(this.data.selectedIdx + 1);
  },

  _applyDay(idx) {
    const days = this.data.days || [];
    const day = days[idx];
    if (!day) return;

    const tideChart = day.tideChart || [];
    const extremes  = day.extremes  || [];
    const hourly    = day.hourly    || [];

    const { points, axisMin, axisMax } = buildChartPoints(tideChart);
    const hasTide = points.length > 0;
    const dayCurveSrc = hasTide
      ? buildCurveSvg(points, {
        width: CHART_W_RPX,
        height: CHART_H_RPX,
        strokeWidth: 3,
      })
      : '';
    const extremePoints = hasTide ? markExtremePoints(points, extremes) : [];

    const highs = extremes.filter(e => e.type === 'high').map(e => e.level).filter(Number.isFinite);
    const lows  = extremes.filter(e => e.type === 'low').map(e => e.level).filter(Number.isFinite);
    const highTide = highs.length ? Math.max(...highs) : (day.tideLevelMax != null ? day.tideLevelMax : null);
    const lowTide  = lows.length  ? Math.min(...lows)  : (day.tideLevelMin != null ? day.tideLevelMin : null);
    const tideRange = (highTide != null && lowTide != null) ? parseFloat((highTide - lowTide).toFixed(2)) : null;

    // 今天才显示"现在"游标
    const nowHour = new Date().getHours();
    const dayCurrentPointX = day.isToday
      ? parseFloat((CHART_X_PAD + (Math.min(nowHour, 23) / 23) * (100 - CHART_X_PAD * 2)).toFixed(1))
      : -1;

    // 天气 / 日月 / 海况概览
    const w = this.data.weatherByDate[day.date] || null;
    const dObj = new Date(`${day.date}T12:00:00`);
    const sun = localSunTimes(dObj, this._geo.lat, this._geo.lon);
    const moon = getMoonInfo(dObj);
    const sr = sun ? hhmmToMin(sun.sunrise) : null;
    const ss = sun ? hhmmToMin(sun.sunset) : null;

    const summary = {
      dateTitle: day.isToday ? `今天 · ${day.weekLabel}` : `${day.dateLabel} ${day.weekLabel}`,
      fullDate: day.date,
      weatherIcon: w ? w.icon : '🌤️',
      weatherDesc: w ? (w.desc || '—') : '暂无预报',
      hasWeather: !!w,
      tempText: w && w.tempHigh != null && w.tempLow != null
        ? `${w.tempHigh}° / ${w.tempLow}°` : '—',
      sunrise: sun ? sun.sunrise : '--:--',
      sunset:  sun ? sun.sunset  : '--:--',
      dayLength: (sr != null && ss != null) ? durationText(ss - sr) : '--',
      moonIcon: moon.icon,
      moonName: moon.name,
      moonAge: moon.age,
      waveText:  day.waveHeightMax != null ? `${day.waveHeightMax}m` : '—',
      swellText: day.swellHeightMax != null ? `${day.swellHeightMax}m` : '—',
      periodText: day.wavePeriodMax != null ? `${day.wavePeriodMax}s` : '—',
      windText: day.waveDirStr || '—',
      highTide,
      lowTide,
      tideRange,
      tideType: day.tideTypeLabel || '—',
      tideTypeClass: day.tideTypeLabel === '大潮' ? 'big' : day.tideTypeLabel === '小潮' ? 'small' : 'mid',
      tideSource: day.tideSource || 'model',
    };

    // 鱼口评分
    const atmosHourly = this._atmos[day.date] || [];
    const { heatmap, bestWindows, dayGrade } = fishScore.calcDayScores(hourly, atmosHourly);

    this.setData({
      selectedIdx: idx,
      selectedDate: day.date,
      day,
      summary,
      dayHasTide: hasTide,
      dayChartPoints: points,
      dayCurveSrc,
      dayExtremePoints: extremePoints,
      dayChartAxisMin: axisMin,
      dayChartAxisMax: axisMax,
      dayCurrentPointX,
      tideSource: day.tideSource || 'model',
      bestWindows: bestWindows || [],
      heatmap: heatmap || [],
      dayGrade: dayGrade || null,
      probeVisible: false,
      probeTooltip: null,
    });
    this._chartRect = null;
  },

  // ── 图表探针（按压滑动查看任意时刻潮高）──────────────────
  onChartTouchStart(e) {
    if (this._chartRect) {
      this._updateProbe(e);
      return;
    }
    wx.createSelectorQuery().in(this)
      .select('.tide-chart-body')
      .boundingClientRect(rect => {
        if (!rect || !rect.width) return;
        this._chartRect = rect;
        this._updateProbe(e);
      })
      .exec();
  },

  onChartTouchMove(e) {
    if (!this._chartRect) return;
    this._updateProbe(e);
  },

  onChartTouchEnd() {},

  _updateProbe(e) {
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    if (!t || !this._chartRect) return;
    const rect = this._chartRect;
    let pct = ((t.clientX - rect.left) / rect.width) * 100;
    pct = Math.max(0, Math.min(100, pct));

    const pts = this.data.dayChartPoints || [];
    if (!pts.length) return;
    let best = pts[0];
    let bi = 0;
    for (let i = 1; i < pts.length; i++) {
      if (Math.abs(pts[i].x - pct) < Math.abs(best.x - pct)) { best = pts[i]; bi = i; }
    }
    const prev = pts[Math.max(0, bi - 1)];
    const next = pts[Math.min(pts.length - 1, bi + 1)];
    const state = prev.level == null || next.level == null ? ''
      : (next.level > prev.level ? '涨潮' : next.level < prev.level ? '落潮' : '平潮');

    this.setData({
      probeVisible: true,
      probeX: best.x,
      probePointY: best.y,
      probeTooltip: { timeStr: best.timeStr, level: best.level, tideState: state },
    });
  },

  // 建议垂钓时段 → 手机日历
  addTideWindowToCalendar(e) {
    const rawIdx = e.detail && e.detail.idx != null
      ? e.detail.idx
      : (e.currentTarget && e.currentTarget.dataset.idx);
    const idx = parseInt(rawIdx, 10);
    const win = (this.data.bestWindows || [])[idx];
    const day = this.data.day;
    if (!win || !day || !day.date) return;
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
      success: () => wx.showToast({ title: '已加入手机日历', icon: 'none' }),
      fail: () => wx.showToast({ title: '添加失败，请检查日历权限', icon: 'none' }),
    });
  },
});
