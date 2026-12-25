// cloudfunctions/getApiUsageStats/index.js
// 第三方 API 用量与费用统计（仅超级管理员可调用）
// 数据源：api_usage_logs（各云函数在真实回源第三方接口时写入）
// 口径：埋点只在缓存未命中、真正请求上游时写入，因此等同于「第三方实际调用量」

const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

// ── 价目表（元/次）────────────────────────────────────────────
// unit: 单次费用；freeQuota: 每月免费调用次数（超出部分才计费）
const PRICE_TABLE = {
  'amap:regeo':                { label: '高德 · 逆地理编码',   unit: 0,      freeQuota: 0,     note: '免费额度内（15万/月）' },
  'amap:weather_live':         { label: '高德 · 天气实况',     unit: 0,      freeQuota: 0,     note: '免费额度内（15万/月）' },
  'amap:weather_forecast':     { label: '高德 · 天气预报',     unit: 0,      freeQuota: 0,     note: '免费额度内（15万/月）' },
  'amap:place_text':           { label: '高德 · POI 搜索',     unit: 0,      freeQuota: 0,     note: '免费额度内（15万/月）' },
  'amap:district':             { label: '高德 · 行政区划',     unit: 0,      freeQuota: 0,     note: '免费额度内（15万/月）' },
  'open_meteo:marine':         { label: 'Open-Meteo · 海浪',   unit: 0,      freeQuota: 0,     note: '完全免费' },
  'open_meteo:atmos_forecast': { label: 'Open-Meteo · 气压预报', unit: 0,    freeQuota: 0,     note: '完全免费' },
  'qweather:extra_astro':      { label: '和风 · 天文',         unit: 0,      freeQuota: 0,     note: '套餐内（不计单次）' },
  'qweather:extra_indices':    { label: '和风 · 生活指数',     unit: 0,      freeQuota: 0,     note: '套餐内（不计单次）' },
  'qweather:extra_warning':    { label: '和风 · 灾害预警',     unit: 0,      freeQuota: 0,     note: '套餐内（不计单次）' },
  'qweather:extra_minutely':   { label: '和风 · 分钟降水',     unit: 0,      freeQuota: 0,     note: '套餐内（不计单次）' },
  'qweather:tide':             { label: '和风 · 潮汐',         unit: 0.003,  freeQuota: 0,     note: '按次计费 0.003 元' },
  'qweather:geo_api':          { label: '和风 · GeoAPI 找站',  unit: 0.0007, freeQuota: 50000, note: '每月前 5 万次免费，超出 0.0007 元/次' },
  'qweather:weather_now_7d':   { label: '和风 · 实况+7天预报', unit: 0,      freeQuota: 0,     note: '套餐内（不计单次）' },
  'qweather:weather_atmos':    { label: '和风 · 逐小时大气',   unit: 0,      freeQuota: 0,     note: '套餐内（不计单次）' },
};

const round4 = v => Number(Number(v || 0).toFixed(4));

function priceOf(apiGroup, apiName) {
  const key = `${apiGroup}:${apiName}`;
  const p = PRICE_TABLE[key];
  if (p) return Object.assign({ key: key }, p);
  return { key: key, label: `${apiGroup} · ${apiName}`, unit: 0, freeQuota: 0, note: '未配置单价' };
}

// 按调用量计算计费次数与费用（免费额度按月扣除）
function calcCost(price, calls) {
  const billed = Math.max(0, calls - (price.freeQuota || 0));
  return { billed: billed, cost: billed * (price.unit || 0) };
}

function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// ── 北京时间日期工具（与 checkPermission 的日活口径保持一致）──
const BJ_OFFSET = 8 * 60 * 60 * 1000;

function bjDateKey(date) {
  const t = new Date((date ? date.getTime() : Date.now()) + BJ_OFFSET);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

function shiftDateKey(key, deltaDays) {
  const p = key.split('-').map(Number);
  const t = new Date(Date.UTC(p[0], p[1] - 1, p[2]) + deltaDays * 86400000);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const db = cloud.database();
  const _ = db.command;

  // ── 超级管理员校验 ─────────────────────────────────────────
  let isSuper = false;
  try {
    const cfgRes = await db.collection('admin_config').limit(1).get();
    if (cfgRes.data.length) {
      const cfg = cfgRes.data[0];
      const supers = cfg.super_admins || cfg.admins || [];
      isSuper = supers.indexOf(OPENID) >= 0;
    }
  } catch (e) {
    console.warn('[getApiUsageStats] 读取 admin_config 失败:', e.message);
  }
  if (!isSuper) return { success: false, error: '无权限' };

  // ── 月份参数 ───────────────────────────────────────────────
  let month = (event && event.month) || currentMonth();
  if (!/^\d{4}-\d{2}$/.test(month)) month = currentMonth();

  const year = Number(month.slice(0, 4));
  const mon  = Number(month.slice(5, 7));
  const start = `${month}-01`;
  const next  = mon === 12
    ? `${year + 1}-01-01`
    : `${year}-${String(mon + 1).padStart(2, '0')}-01`;

  // ── 日活参数（北京时间自然日，支持查看今天与历史某天）──────
  const todayKey = bjDateKey();
  let day = (event && event.day) || todayKey;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) day = todayKey;
  if (day > todayKey) day = todayKey; // ISO 日期字符串可直接比较，禁止选未来
  const trendStart = shiftDateKey(day, -6);

  // ── 聚合：按 天 + API 分组 ─────────────────────────────────
  let rows = [];
  let collectionMissing = false;
  try {
    const $ = db.command.aggregate;
    const res = await db.collection('api_usage_logs').aggregate()
      .match({ dateKey: _.gte(start).and(_.lt(next)) })
      .group({
        _id: { d: '$dateKey', g: '$apiGroup', n: '$apiName' },
        calls:   $.sum(1),
        success: $.sum($.cond({ if: $.eq(['$success', true]), then: 1, else: 0 })),
        latency: $.sum('$latencyMs'),
      })
      .limit(2000)
      .end();
    rows = res.list || [];
  } catch (e) {
    console.warn('[getApiUsageStats] 聚合失败:', e.message);
    collectionMissing = true;
  }

  // ── 第一次遍历：API 汇总 + 按天调用量 ──────────────────────
  const apiMap = {};
  const dayMap = {};
  let totalCalls = 0;
  let totalSuccess = 0;

  rows.forEach(r => {
    const d = r._id.d, g = r._id.g, n = r._id.n;
    const calls = r.calls || 0;
    const succ  = r.success || 0;
    const lat   = r.latency || 0;

    totalCalls   += calls;
    totalSuccess += succ;

    const key = `${g}:${n}`;
    if (!apiMap[key]) {
      apiMap[key] = { apiGroup: g, apiName: n, calls: 0, success: 0, latency: 0, days: {} };
    }
    const api = apiMap[key];
    api.calls += calls;
    api.success += succ;
    api.latency += lat;
    api.days[d] = (api.days[d] || 0) + calls;

    if (!dayMap[d]) dayMap[d] = { date: d, calls: 0, success: 0, cost: 0 };
    dayMap[d].calls += calls;
    dayMap[d].success += succ;
  });

  // ── 第二次遍历：按 API 计费，并按天分摊费用 ────────────────
  let totalCost = 0;
  let totalBilled = 0;

  const items = Object.keys(apiMap).map(key => {
    const api = apiMap[key];
    const price = priceOf(api.apiGroup, api.apiName);
    const billedInfo = calcCost(price, api.calls);

    totalCost   += billedInfo.cost;
    totalBilled += billedInfo.billed;

    // 费用按天分摊（免费额度已在月维度扣除，按调用占比分摊到天）
    if (api.calls > 0 && billedInfo.cost > 0) {
      Object.keys(api.days).forEach(d => {
        const share = api.days[d] / api.calls;
        if (dayMap[d]) dayMap[d].cost += billedInfo.cost * share;
      });
    }

    return {
      key: key,
      apiGroup: api.apiGroup,
      apiName: api.apiName,
      label: price.label,
      calls: api.calls,
      success: api.success,
      failed: api.calls - api.success,
      successRate: api.calls ? Number(((api.success / api.calls) * 100).toFixed(1)) : 0,
      avgLatency: api.calls ? Math.round(api.latency / api.calls) : 0,
      unit: price.unit,               // 单次费用（元）
      freeQuota: price.freeQuota,
      billed: billedInfo.billed,      // 计费次数
      cost: round4(billedInfo.cost),  // 本期费用（元）
      note: price.note,
    };
  }).sort((a, b) => (b.cost - a.cost) || (b.calls - a.calls));

  // ── 按天序列（补齐整月，便于画柱状图）──────────────────────
  const daysInMonth = new Date(year, mon, 0).getDate();
  const days = [];
  for (let i = 1; i <= daysInMonth; i++) {
    const dk = `${month}-${String(i).padStart(2, '0')}`;
    const d = dayMap[dk] || { calls: 0, success: 0, cost: 0 };
    days.push({
      date: dk,
      day: i,
      calls: d.calls,
      success: d.success,
      cost: round4(d.cost),
    });
  }

  // ── 日活：daily_active_users 一天一个用户一条（_id = dateKey_openid）──
  // 数据由 checkPermission 在每次小程序启动/调用时写入，因此包含旧版本客户端
  let dauMissing = false;
  const dauMap = {};
  try {
    const $ = db.command.aggregate;
    const res = await db.collection('daily_active_users').aggregate()
      .match({ dateKey: _.gte(trendStart).and(_.lte(day)) })
      .group({ _id: '$dateKey', users: $.sum(1), visits: $.sum('$visits') })
      .limit(400)
      .end();
    (res.list || []).forEach(r => {
      dauMap[r._id] = { users: r.users || 0, visits: r.visits || 0 };
    });
  } catch (e) {
    console.warn('[getApiUsageStats] 日活聚合失败:', e.message);
    dauMissing = true;
  }

  const dauTrend = [];
  for (let i = 6; i >= 0; i--) {
    const dk = shiftDateKey(day, -i);
    const row = dauMap[dk] || { users: 0, visits: 0 };
    dauTrend.push({ date: dk, users: row.users, visits: row.visits });
  }
  const dauDay = dauMap[day] || { users: 0, visits: 0 };

  // ── 当日成本效率：复用按月分摊的当日数据（需 day 与 month 同月）──
  const dayAgg = dayMap[day] || { calls: 0, success: 0, cost: 0 };
  const dayCost = round4(dayAgg.cost);
  const dayStats = {
    calls: dayAgg.calls,
    success: dayAgg.success,
    failed: dayAgg.calls - dayAgg.success,
    cost: dayCost,
    callsPerDau: dauDay.users ? Number((dayAgg.calls / dauDay.users).toFixed(1)) : 0,
    costPerDau: dauDay.users ? Number((dayCost / dauDay.users).toFixed(4)) : 0,
  };

  // ── 新增 / 次日留存 ────────────────────────────────────────
  // 口径：近 30 天内「首次出现」视为新增（更早的老用户无法从当日数据反推，
  // 窗口首日的人群会被误判为新增，因此只取窗口内非首日的统计）。
  const COHORT_DAYS = 30;
  const cohortStart = shiftDateKey(day, -(COHORT_DAYS - 1));
  const prevDay = shiftDateKey(day, -1);
  const cohort = {
    windowDays: COHORT_DAYS,
    newUsers: 0,
    prevNew: 0,
    prevRetained: 0,
    retentionRate: 0,
    truncated: false,
    missing: dauMissing,
  };
  try {
    const $ = db.command.aggregate;
    const res = await db.collection('daily_active_users').aggregate()
      .match({ dateKey: _.gte(cohortStart).and(_.lte(day)) })
      .group({ _id: '$openid', first: $.min('$dateKey'), last: $.max('$dateKey') })
      .limit(5000)
      .end();
    const list = res.list || [];
    let newUsers = 0;
    let prevNew = 0;
    let prevRetained = 0;
    list.forEach(r => {
      if (r.first === day) newUsers++;
      if (r.first === prevDay) {
        prevNew++;
        if (r.last === day) prevRetained++; // 窗口终点是 day，last 等于 day 即在 day 活跃
      }
    });
    cohort.newUsers = newUsers;
    cohort.prevNew = prevNew;
    cohort.prevRetained = prevRetained;
    cohort.retentionRate = prevNew ? Number(((prevRetained / prevNew) * 100).toFixed(1)) : 0;
    cohort.truncated = list.length >= 5000;
  } catch (e) {
    console.warn('[getApiUsageStats] 留存聚合失败:', e.message);
    cohort.missing = true;
  }

  // ── 版本 / 基础库分布（当日活跃用户）────────────────────────
  const ENV_LABELS = { develop: '开发版', trial: '体验版', release: '正式版' };
  let versions = [];
  try {
    const $ = db.command.aggregate;
    const res = await db.collection('daily_active_users').aggregate()
      .match({ dateKey: day })
      .group({ _id: { v: '$ver', e: '$env', s: '$sdk' }, users: $.sum(1) })
      .sort({ users: -1 })
      .limit(30)
      .end();
    versions = (res.list || []).map(r => {
      const v = (r._id && r._id.v) || 'unknown';
      const env = (r._id && r._id.e) || 'unknown';
      const sdk = (r._id && r._id.s) || '';
      const unknown = v === 'unknown';
      return {
        ver: v,
        env: env,
        sdk: sdk,
        users: r.users || 0,
        rate: dauDay.users ? Number((((r.users || 0) / dauDay.users) * 100).toFixed(1)) : 0,
        label: unknown ? '未上报（旧版本）' : `v${v} · ${ENV_LABELS[env] || env}`,
      };
    });
  } catch (e) {
    console.warn('[getApiUsageStats] 版本分布聚合失败:', e.message);
  }

  // ── 异常 Top：本月失败调用按接口 + 原因分组 ─────────────────
  let errors = [];
  try {
    const $ = db.command.aggregate;
    const res = await db.collection('api_usage_logs').aggregate()
      .match({ dateKey: _.gte(start).and(_.lt(next)), success: false })
      .group({
        _id: { g: '$apiGroup', n: '$apiName', e: '$error' },
        count: $.sum(1),
      })
      .sort({ count: -1 })
      .limit(20)
      .end();
    errors = (res.list || []).map(r => {
      const id = r._id || {};
      const price = priceOf(id.g, id.n);
      return {
        apiGroup: id.g,
        apiName: id.n,
        label: price.label,
        error: String(id.e || '未知错误').slice(0, 120),
        count: r.count || 0,
      };
    });
  } catch (e) {
    console.warn('[getApiUsageStats] 异常聚合失败:', e.message);
  }

  return {
    success: true,
    month: month,
    day: day,
    collectionMissing: collectionMissing,
    dau: {
      date: day,
      isToday: day === todayKey,
      users: dauDay.users,
      visits: dauDay.visits,
      avgVisits: dauDay.users ? Number((dauDay.visits / dauDay.users).toFixed(1)) : 0,
      missing: dauMissing,
    },
    dauTrend: dauTrend,
    dayStats: dayStats,
    cohort: cohort,
    versions: versions,
    errors: errors,
    totals: {
      calls: totalCalls,
      success: totalSuccess,
      failed: totalCalls - totalSuccess,
      successRate: totalCalls ? Number(((totalSuccess / totalCalls) * 100).toFixed(1)) : 0,
      billed: totalBilled,
      cost: round4(totalCost),
      apiCount: items.length,
    },
    items: items,
    days: days,
    updatedAt: new Date().toISOString(),
  };
};
