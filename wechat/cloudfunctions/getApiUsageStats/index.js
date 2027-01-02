// cloudfunctions/getApiUsageStats/index.js
// 第三方 API 用量与费用统计（仅超级管理员可调用）
// 数据源：api_usage_logs（各云函数在真实回源第三方接口时写入）
// 口径：埋点只在缓存未命中、真正请求上游时写入，因此等同于「第三方实际调用量」

const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

// ── 价目与分组（依据和风天气开发服务「按量计费定价」）──────────
// 和风计费规则：
//   1) 计价单位是一次 HTTP 请求；非 2xx 不计请求次数、不计费 → 费用必须按 success（2xx）算
//   2) 免费额度按「价格分组」内各项请求量总和累进，不是每个接口单独一份
//      · 天气和基础服务：每月 0–50,000 次免费，之后 0.0007 元/次起阶梯降价
//      · 台风和海洋（潮汐）：0–1,000,000 次 0.003 元/次，之后阶梯降价
//   3) 按量计费项目每小时应计不足 0.01 元按 0.01 元计（这里为月度预估，不含小时取整）
const PRICE_GROUPS = {
  qweather_weather: {
    label: '天气和基础服务',
    freeQuota: 50000,
    tiers: [
      { width: 950000,        price: 0.0007 },
      { width: 4000000,       price: 0.0005 },
      { width: 5000000,       price: 0.00035 },
      { width: 40000000,      price: 0.00015 },
      { width: 50000000,      price: 0.0001 },
      { width: Infinity,      price: 0.0001 },
    ],
  },
  qweather_ocean: {
    label: '台风和海洋',
    freeQuota: 0,
    tiers: [
      { width: 1000000,       price: 0.003 },
      { width: 4000000,       price: 0.0025 },
      { width: 5000000,       price: 0.0015 },
      { width: Infinity,      price: 0.0015 },
    ],
  },
};

const PRICE_TABLE = {
  'amap:regeo':                { label: '高德 · 逆地理编码',   note: '免费额度内（15万/月）' },
  'amap:weather_live':         { label: '高德 · 天气实况',     note: '免费额度内（15万/月）' },
  'amap:weather_forecast':     { label: '高德 · 天气预报',     note: '免费额度内（15万/月）' },
  'amap:place_text':           { label: '高德 · POI 搜索',     note: '免费额度内（15万/月）' },
  'amap:district':             { label: '高德 · 行政区划',     note: '免费额度内（15万/月）' },
  'open_meteo:marine':         { label: 'Open-Meteo · 海浪',   note: '完全免费' },
  'open_meteo:atmos_forecast': { label: 'Open-Meteo · 气压预报', note: '完全免费' },
  'qweather:extra_astro':      { label: '和风 · 天文',         group: 'qweather_weather', note: '日出、月升两次 HTTP 请求分别计数' },
  'qweather:extra_indices':    { label: '和风 · 生活指数',     group: 'qweather_weather', note: '共享天气基础服务免费额度' },
  'qweather:extra_warning':    { label: '和风 · 灾害预警',     group: 'qweather_weather', note: '共享天气基础服务免费额度' },
  'qweather:extra_minutely':   { label: '和风 · 分钟降水',     group: 'qweather_weather', note: '共享天气基础服务免费额度' },
  'qweather:tide':             { label: '和风 · 潮汐',         group: 'qweather_ocean',   unit: 0.003, note: '按成功请求计费（非 2xx 不计）' },
  'qweather:geo_api':          { label: '和风 · GeoAPI 找站',  group: 'qweather_weather', note: '共享天气基础服务免费额度' },
  'qweather:weather_now_7d':   { label: '和风 · 天气预报',     group: 'qweather_weather', note: '实况与逐天预报各算一次请求' },
  'qweather:weather_atmos':    { label: '和风 · 逐小时天气',   group: 'qweather_weather', note: '实况与逐小时各算一次请求' },
};

// ── 错误归类与脱敏：把上游原始报错收敛成有限类别，便于聚合与展示 ──
const ERROR_PATTERNS = [
  { key: 'timeout',  label: '请求超时',   re: /timeout|timed out|ETIMEDOUT|ESOCKETTIMEDOUT|aborted|ECONNRESET|socket hang up/i },
  { key: 'rate',     label: '限流/配额',  re: /429|too many requests|rate.?limit|quota|exceed|超额|限流/i },
  { key: 'auth',     label: '鉴权/套餐',  re: /401|403|unauthorized|forbidden|invalid (api )?key|token|permission|套餐/i },
  { key: 'param',    label: '参数错误',   re: /400|invalid[- ]?parameter|bad request|参数错误/i },
  { key: 'upstream', label: '上游异常',   re: /HTTP 5\d\d|internal server|bad gateway|service unavailable|ECONNREFUSED|ENOTFOUND|fetch failed|network error|接口失败/i },
  { key: 'empty',    label: '响应为空',   re: /返回为空|响应为空|字段为空|empty|no data|无数据/i },
  { key: 'parse',    label: '解析失败',   re: /JSON|parse|unexpected token|syntax/i },
];

function classifyError(raw) {
  const text = String(raw || '');
  for (let i = 0; i < ERROR_PATTERNS.length; i++) {
    if (ERROR_PATTERNS[i].re.test(text)) {
      return { key: ERROR_PATTERNS[i].key, label: ERROR_PATTERNS[i].label };
    }
  }
  return { key: 'other', label: '其他错误' };
}

// 去掉完整 URL（含 location/date 等参数与文档链接），只保留可读摘要
function sanitizeError(raw) {
  let s = String(raw || '');
  s = s.replace(/https?:\/\/[^\s"')\]}]+/gi, '[接口地址]');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > 160) s = s.slice(0, 160) + '…';
  return s || '未知错误';
}

const round4 = v => Number(Number(v || 0).toFixed(4));

function priceOf(apiGroup, apiName) {
  const key = `${apiGroup}:${apiName}`;
  const p = PRICE_TABLE[key];
  if (p) return Object.assign({ key: key }, p);
  return { key: key, label: `${apiGroup} · ${apiName}`, unit: 0, freeQuota: 0, note: '未配置单价' };
}

// 按分组阶梯价计算费用：先扣分组免费额度，剩余请求量分段累进
function tieredCost(freeQuota, tiers, successCalls) {
  let remain = Math.max(0, (successCalls || 0) - (freeQuota || 0));
  let cost = 0;
  for (let i = 0; i < tiers.length && remain > 0; i++) {
    const take = Math.min(remain, tiers[i].width);
    cost += take * tiers[i].price;
    remain -= take;
  }
  return cost;
}

function fmtNum(v) {
  return String(v == null ? 0 : v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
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
  const groupDay = {};   // 价格分组 → 按天的成功请求数（用于费用按天分摊）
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

    const pg = priceOf(g, n).group;
    if (pg) {
      if (!groupDay[pg]) groupDay[pg] = {};
      groupDay[pg][d] = (groupDay[pg][d] || 0) + succ;
    }
  });

  // ── 第二次遍历：按价格分组计费（成功请求计费、组内共享免费额度+阶梯价）──
  let totalCost = 0;
  let totalBilled = 0;

  const groupAgg = {};
  Object.keys(apiMap).forEach(key => {
    const api = apiMap[key];
    const price = priceOf(api.apiGroup, api.apiName);
    if (!price.group) return;
    if (!groupAgg[price.group]) groupAgg[price.group] = { calls: 0, success: 0 };
    groupAgg[price.group].calls += api.calls;
    groupAgg[price.group].success += api.success;
  });

  const groupInfo = {};
  Object.keys(groupAgg).forEach(gk => {
    const def = PRICE_GROUPS[gk];
    if (!def) return;
    const agg = groupAgg[gk];
    const billed = Math.max(0, agg.success - (def.freeQuota || 0));
    const cost = tieredCost(def.freeQuota, def.tiers, agg.success);
    groupInfo[gk] = {
      key: gk,
      label: def.label,
      calls: agg.calls,
      success: agg.success,
      freeQuota: def.freeQuota || 0,
      quotaPct: def.freeQuota ? Math.min(100, Math.round((agg.success / def.freeQuota) * 100)) : 0,
      billed: billed,
      cost: cost,
    };
    totalBilled += billed;
    totalCost += cost;
  });

  const items = Object.keys(apiMap).map(key => {
    const api = apiMap[key];
    const price = priceOf(api.apiGroup, api.apiName);
    const gdef = price.group ? PRICE_GROUPS[price.group] : null;
    const grp = price.group ? groupInfo[price.group] : null;

    let billed = 0;
    let cost = 0;
    let quotaText = '';
    let unitText = price.unit > 0
      ? ('¥' + price.unit + '/次')
      : ((price.freeQuota || 0) > 0 ? ('免费额度 ' + fmtNum(price.freeQuota) + '/月') : '免费');

    if (grp && gdef) {
      // 分组内按成功请求占比分摊组费用（免费额度内费用为 0）
      if (grp.success > 0 && grp.billed > 0) {
        billed = Math.round(grp.billed * api.success / grp.success);
        cost = grp.cost * api.success / grp.success;
      }
      if (gdef.freeQuota > 0) {
        quotaText = '共享「' + gdef.label + '」每月 ' + fmtNum(gdef.freeQuota) + ' 次免费额度 · 本期已用 '
          + grp.quotaPct + '%（' + fmtNum(grp.success) + ' / ' + fmtNum(gdef.freeQuota) + ' 次）';
        unitText = grp.billed > 0
          ? ('超出免费额度 ¥' + gdef.tiers[0].price + '/次起')
          : ('共享 ' + fmtNum(gdef.freeQuota) + ' 次/月免费额度');
      } else {
        unitText = '¥' + (price.unit || 0) + '/次';
      }
    } else if ((price.freeQuota || 0) > 0) {
      const over = Math.max(0, api.success - price.freeQuota);
      billed = over;
      cost = over * (price.unit || 0);
      quotaText = '已用 ' + Math.min(100, Math.round((api.success / price.freeQuota) * 100)) + '%（'
        + fmtNum(api.success) + ' / ' + fmtNum(price.freeQuota) + ' 次）';
    } else if ((price.unit || 0) > 0) {
      billed = api.success;
      cost = api.success * price.unit;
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
      unit: price.unit || 0,               // 单次费用（元）
      freeQuota: price.freeQuota || 0,
      priceGroup: price.group || '',
      billed: billed,                      // 产生费用的请求次数（按成功请求计）
      cost: round4(cost),                  // 本期预估费用（元）
      note: price.note || '',
      unitText: unitText,
      quotaText: quotaText,
    };
  }).sort((a, b) => (b.cost - a.cost) || (b.calls - a.calls) || (b.success - a.success));

  // 分组费用按当天成功请求占比分摊到天
  Object.keys(groupInfo).forEach(gk => {
    const gi = groupInfo[gk];
    if (!gi.cost || !gi.success) return;
    const dm = groupDay[gk] || {};
    Object.keys(dm).forEach(d => {
      if (dayMap[d]) dayMap[d].cost += gi.cost * (dm[d] / gi.success);
    });
  });

  const groups = Object.keys(groupInfo).map(gk => {
    const gi = groupInfo[gk];
    return {
      key: gi.key,
      label: gi.label,
      calls: gi.calls,
      success: gi.success,
      freeQuota: gi.freeQuota,
      quotaPct: gi.quotaPct,
      billed: gi.billed,
      cost: round4(gi.cost),
    };
  });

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

  // ── 异常 Top：本月失败调用按「接口 + 错误类别」聚合 ─────────
  // 先按原始 error 文案聚合，再在内存里归类合并：同一接口的同一类错误（如多种 400 文案）合为一条，
  // 避免被单一接口的多种文案占满 Top，同时把完整 URL / 文档链接脱敏成可读摘要。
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
      .limit(300)
      .end();
    const errMap = {};
    (res.list || []).forEach(r => {
      const id = r._id || {};
      const cat = classifyError(id.e);
      const key = `${id.g}:${id.n}:${cat.key}`;
      const count = r.count || 0;
      if (!errMap[key]) {
        const price = priceOf(id.g, id.n);
        errMap[key] = {
          apiGroup: id.g,
          apiName: id.n,
          label: price.label,
          category: cat.key,
          categoryLabel: cat.label,
          count: 0,
          detail: '',
          _detailCount: -1,
        };
      }
      const item = errMap[key];
      item.count += count;
      // 取该类别里出现最多的原始文案作为详情示例
      if (count > item._detailCount) {
        item._detailCount = count;
        item.detail = sanitizeError(id.e);
      }
    });
    errors = Object.keys(errMap)
      .map(k => {
        const it = errMap[k];
        return {
          apiGroup: it.apiGroup,
          apiName: it.apiName,
          label: it.label,
          category: it.category,
          categoryLabel: it.categoryLabel,
          count: it.count,
          detail: it.detail,
          // 兼容旧版后台页面：仍从 error 字段读取错误文案
          error: it.detail,
        };
      })
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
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
    groups: groups,
    items: items,
    days: days,
    updatedAt: new Date().toISOString(),
  };
};
