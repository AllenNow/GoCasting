// utils/goScoreService.js — 出钓指数统一数据服务
// 首页 / 我的 / 评分详情 都从这里取分，保证同一时刻同一地点分数完全一致
// 数据来源：getMarineData（验潮站潮汐）+ getWeatherBundle（实况），复用现有 apiCache

const apiCache = require('./apiCache');
const gs = require('./goScore');
const { fetchBundle } = require('./weatherApi');

const SCORE_TTL = 30 * 60 * 1000;      // 同一地点、同一小时 30 分钟
const DEFAULT_GEO = { lat: 24.479, lon: 118.089, source: 'default' }; // 厦门

function pad(n) { return String(n).padStart(2, '0'); }

function hourKey(date) {
  return `${apiCache.todayKeyBJ()}_${pad(date.getHours())}`;
}

function scoreCacheKey(lat, lon, date) {
  return `apicache_goScore_${hourKey(date)}_${lat.toFixed(1)}_${lon.toFixed(1)}`;
}

// ── 定位：优先显式坐标，其次最近一次定位，最后默认地点 ──
function resolveLocation(options) {
  if (options && options.lat != null && options.lon != null) {
    return Promise.resolve({ lat: options.lat, lon: options.lon, source: 'given' });
  }
  const last = wx.getStorageSync('lastGeo');
  if (last && last.lat != null && Date.now() - (last.ts || 0) < 30 * 86400000) {
    return Promise.resolve({ lat: last.lat, lon: last.lon, source: 'cached' });
  }
  return new Promise(resolve => {
    const fallback = () => resolve(
      last && last.lat != null
        ? { lat: last.lat, lon: last.lon, source: 'cached' }
        : DEFAULT_GEO
    );
    // app.json 声明的是 getFuzzyLocation（与 getLocation 互斥），城市级精度足够算潮汐天气
    if (!wx.getFuzzyLocation) return fallback();
    wx.getFuzzyLocation({
      type: 'gcj02',
      success: res => {
        const geo = { lat: res.latitude, lon: res.longitude, source: 'fuzzy' };
        try { wx.setStorageSync('lastGeo', { lat: geo.lat, lon: geo.lon, ts: Date.now() }); } catch (e) {}
        resolve(geo);
      },
      fail: fallback,
    });
  });
}

// ── 读取海况（优先缓存，否则调云函数）──────────────────
async function loadMarine(lat, lon, errors) {
  const key = apiCache.geoKey('marine', lat, lon);
  const cached = apiCache.get(key);
  if (cached && apiCache.isMarineToday(cached)) return cached;

  try {
    const res = await wx.cloud.callFunction({
      name: 'getMarineData',
      data: { lat, lon, needTide: true, tideDays: 7 },
    });
    const data = res.result && res.result.data;
    if (data && data.allDays && data.allDays.length) {
      if (apiCache.isMarineToday(data)) apiCache.set(key, data, apiCache.TTL.marine);
      return data;
    }
    errors.push('海况数据为空');
  } catch (e) {
    errors.push('海况获取失败');
  }
  return null;
}

// ── 读取天气（实况 + 逐小时大气；评分用的风速/气压/降水/天气现象都在 atmos.byDay 里）──
async function loadWeather(lat, lon, errors) {
  const key = apiCache.geoKey('scoreWeather', lat, lon);
  const cached = apiCache.get(key);
  if (cached && cached.current && cached.byDay) return cached;

  try {
    const b = await fetchBundle({ lat, lon, withWeather: true, withAtmos: true, withExtra: false });
    const d = b && b.ok && b.result && b.result.data ? b.result.data : null;
    const w = d && d.weather;
    const a = d && d.atmos;
    const data = w && w.current
      ? { current: w.current, forecast: w.forecast, source: w.source, byDay: (a && a.byDay) || {} }
      : null;
    if (data) {
      apiCache.set(key, data, apiCache.TTL.atmos);
      return data;
    }
    errors.push('天气数据为空');
  } catch (e) {
    errors.push('天气获取失败');
  }
  return null;
}

function saveHistory(payload) {
  try {
    const list = wx.getStorageSync('goScoreHistory') || [];
    const date = apiCache.todayKeyBJ();
    const item = { date, score: payload.score, level: payload.level.short, updatedAt: payload.updatedAt };
    const idx = list.findIndex(x => x.date === date);
    if (idx >= 0) list[idx] = item; else list.push(item);
    wx.setStorageSync('goScoreHistory', list.slice(-14));
  } catch (e) {}
}

// ── 逐小时环境：把未来 24 小时的天气与海况按绝对时间对齐 ──
function dateKeyOf(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function pickHour(byDay, days, ts) {
  const d = new Date(ts);
  const key = dateKeyOf(d);
  const hour = d.getHours();
  const wx = (byDay[key] || []).find(x => x.hour === hour) || null;
  const day = days.find(x => x.date === key);
  const mh = day && day.hourly ? day.hourly[hour] : null;
  return { wx, mh };
}

function buildHourlyEnv(marine, weatherPayload, now) {
  const byDay = (weatherPayload && weatherPayload.byDay) || {};
  const days = (marine && marine.allDays) || [];
  const envs = [];
  for (let i = 0; i < 24; i++) {
    const ts = now.getTime() + i * 3600000;
    const cur = pickHour(byDay, days, ts);
    const prev = pickHour(byDay, days, ts - 3 * 3600000);
    const wx = cur.wx || {};
    const mh = cur.mh || {};
    const pNow = wx.pressure != null ? wx.pressure : null;
    const pPrev = prev.wx && prev.wx.pressure != null ? prev.wx.pressure : null;
    envs.push({
      windMs: wx.windSpeed != null ? wx.windSpeed / 3.6 : null,
      gustMs: wx.windGust != null ? wx.windGust / 3.6 : null,
      waveHeight: mh.waveHeight != null ? mh.waveHeight : null,
      sst: mh.sst != null ? mh.sst : null,
      wmoLabel: wx.wmoLabel || '',
      precip: wx.precip != null ? wx.precip : 0,
      pressure: pNow,
      pressureDelta: pNow != null && pPrev != null ? pNow - pPrev : null,
    });
  }
  return envs;
}

function buildPayload(marine, weatherPayload, geo) {
  const now = new Date();
  const errors = [];
  const days = marine ? marine.allDays : [];
  const todayIdx = marine ? marine.todayIdx : -1;
  const today = todayIdx >= 0 ? days[todayIdx] : null;
  const tomorrow = todayIdx >= 0 ? days[todayIdx + 1] : null;

  const tideSeries = gs.mergeTideSeries(today && today.tideChart, tomorrow && tomorrow.tideChart);
  const hour = now.getHours();
  const hourlyEnv = buildHourlyEnv(marine, weatherPayload, now);

  const base = gs.calcScore({
    tideSeries,
    hour,
    tideIndex: hour,
    env: hourlyEnv[0] || {},
  });

  const hourlyScores = tideSeries.length
    ? gs.buildTimeline({
      tideSeries,
      startHour: hour,
      hourlyEnv,
    })
    : [];
  const windows = gs.findRuns(hourlyScores);
  const tripPlans = gs.buildTripPlans(hourlyScores);
  const scoreRange = gs.scoreRange(hourlyScores);

  const tideSource = (today && today.tideSource) ||
    (marine && marine.tideMeta && marine.tideMeta.source) || 'model';
  const payload = {
    score: base.score,
    level: base.level,
    factors: base.factors,
    hourlyScores,
    windows,
    bestWindow: windows[0] || null,
    scoreRange,
    tripPlans,
    weather: weatherPayload ? weatherPayload.current : null,
    tide: { state: base.tide.state, label: base.tide.label, icon: base.tide.icon },
    source: {
      tide: tideSource,
      weather: weatherPayload ? (weatherPayload.source || 'qweather') : 'none',
      location: geo.source,
    },
    location: { lat: geo.lat, lon: geo.lon },
    updatedAt: now.getTime(),
    errorMsg: errors.join('；'),
  };
  return payload;
}

/**
 * 获取今日出钓指数（所有页面共用）
 * @param {{lat?:number, lon?:number, force?:boolean}} options
 */
async function getTodayScore(options) {
  const opts = options || {};
  const now = new Date();
  const geo = await resolveLocation(opts);
  const key = scoreCacheKey(geo.lat, geo.lon, now);

  if (!opts.force) {
    const entry = apiCache.getEntry(key);
    if (entry && entry.data) {
      return Object.assign({}, entry.data, {
        fromCache: true,
        cachedAt: entry.cachedAt,
      });
    }
  }

  const errors = [];
  const [marine, weatherPayload] = await Promise.all([
    loadMarine(geo.lat, geo.lon, errors),
    loadWeather(geo.lat, geo.lon, errors),
  ]);

  const payload = buildPayload(marine, weatherPayload, geo);
  payload.errorMsg = [payload.errorMsg].concat(errors).filter(Boolean).join('；');

  // 只有拿到有效潮汐时才缓存，避免把降级结果固化 30 分钟
  if (marine) {
    apiCache.set(key, payload, SCORE_TTL);
    saveHistory(payload);
  }
  return Object.assign({}, payload, { fromCache: false, cachedAt: null });
}

// 定位或日期变化时清掉当天分数缓存
function invalidateScoreCache() {
  apiCache.invalidateByName('goScore');
}

function getHistory() {
  try { return wx.getStorageSync('goScoreHistory') || []; } catch (e) { return []; }
}

module.exports = {
  getTodayScore,
  invalidateScoreCache,
  getHistory,
};
