// cloudfunctions/getWeatherExtra/index.js
// 和风天气扩展数据（按变化频率拆成三份缓存）：
//   天文 API  → 日出日落、月升月落、月相（12 小时）
//   生活指数  → 钓鱼指数（6 小时）
//   预警 + 分钟级降水（10 分钟，分钟降水按需请求）
// 任一子接口失败都不影响其它数据；未配置凭据时返回 source:'none'，由前端降级为本地算法。

const cloud = require('wx-server-sdk');
const { readConfig, apiGet } = require('./qweather');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

// ── 接口路径集中配置 ─────────────────────────────────────────
// 和风版本现状（2026-11）：
//   预警      → 已迁移到 Weather Alert v1（旧 /v7/warning/now 官方已废弃）
//   天文      → 官方仅提供 /v7/astronomy，无 v1
//   生活指数  → 官方仅提供 /v7/indices，无 v1
//   分钟降水  → 官方仅提供 /v7/minutely，无 v1
// 因此这里只把预警切到 v1；其余三类仍用 v7，但路径统一收口，
// 后续官方若发布 v1，只需改这里的默认值（或设置同名环境变量）即可切换。
const API_PATHS = {
  sun:      process.env.QWEATHER_API_SUN      || '/v7/astronomy/sun',
  moon:     process.env.QWEATHER_API_MOON     || '/v7/astronomy/moon',
  indices:  process.env.QWEATHER_API_INDICES  || '/v7/indices/1d',
  warning:  process.env.QWEATHER_API_WARNING  || '/weatheralert/v1/current',
  minutely: process.env.QWEATHER_API_MINUTELY || '/v7/minutely/5m',
};

// 按数据变化频率分层的 TTL
const ASTRO_TTL_MS   = 12 * 60 * 60 * 1000;   // 12 小时：日出日落/月相按天变
const ASTRO_SOFT_MS  = 11 * 60 * 60 * 1000;
const INDEX_TTL_MS   = 6 * 60 * 60 * 1000;    // 6 小时：生活指数按天变
const INDEX_SOFT_MS  = 5 * 60 * 60 * 1000;
const NOW_TTL_MS     = 15 * 60 * 1000;        // 15 分钟：预警/分钟降水（与客户端 extra_now 对齐）
const NOW_SOFT_MS    = 12 * 60 * 1000;
// 天文失败负缓存：天文接口成功率偏低（实测约 6 成），失败后 30 分钟内不再重试，
// 避免每次进页都重复打失败请求；前端缺数据时用本地算法兜底日出日落
const ASTRO_FAIL_TTL_MS = 30 * 60 * 1000;
// 生活指数失败负缓存：指数接口偶发返回空，缺少负缓存时每次进页都会重复打一次失败请求
const INDEX_FAIL_TTL_MS = 60 * 60 * 1000;
// 预警失败短负缓存：预警失败时不写正常缓存（避免把“无预警”固化 15 分钟），
// 但需要短时抑制重试，否则上游异常期间每次进页都回源并写一条失败日志，失败量被成倍放大
const WARN_FAIL_TTL_MS = 3 * 60 * 1000;

// ── 云端缓存：软过期 + 单飞锁 ───────────────────────────────
const LOCK_TTL_MS = 60 * 1000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function cacheGet(db, key) {
  try {
    const res = await db.collection('api_cache').where({ _id: key }).limit(1).get();
    if (!res.data.length) return null;
    const entry = res.data[0];
    let data, meta;
    if (entry.cachedAt || entry.softExpireAt || entry.expireAt) {
      // 云数据库写入后字段平铺在文档顶层：{ data: 业务数据, cachedAt, softExpireAt, expireAt }
      data = entry.data;
      meta = entry;
    } else if (entry.data && typeof entry.data === 'object' && entry.data.data !== undefined) {
      // 兼容历史嵌套结构：{ data: { data: 业务数据, cachedAt, ... } }
      data = entry.data.data;
      meta = entry.data;
    } else {
      data = entry.data;
      meta = entry;
    }
    if (data == null) return null;
    if (meta.expireAt && new Date(meta.expireAt).getTime() < Date.now()) {
      db.collection('api_cache').doc(entry._id).remove().catch(() => {});
      return null;
    }
    return {
      data,
      cachedAt: meta.cachedAt || null,
      expireAt: meta.expireAt || null,
      softExpireAt: meta.softExpireAt || meta.expireAt || null,
    };
  } catch (e) { return null; }
}

async function cacheSet(db, key, data, ttlMs, softTtlMs) {
  const now = Date.now();
  const jitter = Math.floor(Math.random() * 60 * 1000);
  const soft = softTtlMs || Math.round(ttlMs * 0.75);
  try {
    await db.collection('api_cache').doc(key).set({
      // 业务数据内不能再带 _id，否则云数据库会报 -501007
      data: {
        data,
        cachedAt: new Date(now).toISOString(),
        softExpireAt: new Date(now + soft + jitter).toISOString(),
        expireAt: new Date(now + ttlMs + jitter).toISOString(),
      },
    });
    return {
      cachedAt: new Date(now).toISOString(),
      expireAt: new Date(now + ttlMs + jitter).toISOString(),
    };
  } catch (e) {
    console.warn('[cache] extra 写入失败:', e.message);
    return null;
  }
}

// 抢占刷新锁：'locked' 抢到 / 'busy' 别人在刷 / 'off' 锁不可用（降级直连）
async function tryLock(db, key) {
  const now = Date.now();
  const coll = db.collection('api_cache_lock');
  const lockData = { _id: key, until: new Date(now + LOCK_TTL_MS).toISOString() };
  try {
    await coll.add({ data: lockData });
    return 'locked';
  } catch (e) {
    try {
      const r = await coll.where({ _id: key }).limit(1).get();
      const doc = r.data[0];
      if (doc) {
        if (new Date(doc.until).getTime() < now) {
          await coll.doc(key).remove();
          await coll.add({ data: lockData });
          return 'locked';
        }
        return 'busy';
      }
      return 'off';
    } catch (_) {
      return 'off';
    }
  }
}

async function releaseLock(db, key) {
  try { await db.collection('api_cache_lock').doc(key).remove(); } catch (_) {}
}

async function withCache(db, key, ttlMs, softTtlMs, fetcher) {
  const hit = await cacheGet(db, key);
  const now = Date.now();

  if (hit) {
    const softAt = hit.softExpireAt ? new Date(hit.softExpireAt).getTime() : 0;
    if (now < softAt) {
      return { data: hit.data, fromCache: true, stale: false, cachedAt: hit.cachedAt, expireAt: hit.expireAt };
    }
    const lock = await tryLock(db, key);
    if (lock === 'locked' || lock === 'off') {
      try {
        const fresh = await fetcher();
        if (fresh != null) {
          const at = await cacheSet(db, key, fresh, ttlMs, softTtlMs);
          return { data: fresh, fromCache: false, stale: false, cachedAt: at && at.cachedAt, expireAt: at && at.expireAt };
        }
        return { data: hit.data, fromCache: true, stale: true, cachedAt: hit.cachedAt, expireAt: hit.expireAt };
      } catch (e) {
        console.warn('[cache] 刷新失败，沿用旧数据:', key, e.message);
        return { data: hit.data, fromCache: true, stale: true, cachedAt: hit.cachedAt, expireAt: hit.expireAt };
      } finally {
        releaseLock(db, key);
      }
    }
    return { data: hit.data, fromCache: true, stale: true, cachedAt: hit.cachedAt, expireAt: hit.expireAt };
  }

  let lock = await tryLock(db, key);
  if (lock === 'busy') {
    for (let i = 0; i < 8; i++) {
      await sleep(150);
      const again = await cacheGet(db, key);
      if (again) return { data: again.data, fromCache: true, stale: false, cachedAt: again.cachedAt, expireAt: again.expireAt };
    }
    lock = await tryLock(db, key);
  }
  try {
    const fresh = await fetcher();
    if (fresh == null) return { data: null, fromCache: false, stale: false, cachedAt: null, expireAt: null };
    const at = await cacheSet(db, key, fresh, ttlMs, softTtlMs);
    return { data: fresh, fromCache: false, stale: false, cachedAt: at && at.cachedAt, expireAt: at && at.expireAt };
  } finally {
    if (lock === 'locked') releaseLock(db, key);
  }
}

// ── 工具 ─────────────────────────────────────────────────────
const pad2 = n => String(n).padStart(2, '0');

// "2026-11-20T06:23+08:00" → "06:23"
function fxTimeToHHMM(fxTime) {
  if (typeof fxTime !== 'string' || fxTime.length < 16) return null;
  return fxTime.slice(11, 16);
}

// 云函数运行时区为 UTC：显式取北京时间日期（yyyyMMdd）。
// 天文接口只支持「未来 60 天（含今天）」，若用 UTC 日期，北京 00:00–08:00 会传入「昨天」导致 400 invalid-parameter
function dateKey(d) {
  const t = new Date((d ? d.getTime() : Date.now()) + 8 * 60 * 60 * 1000);
  return `${t.getUTCFullYear()}${pad2(t.getUTCMonth() + 1)}${pad2(t.getUTCDate())}`;
}

const WARN_COLORS = {
  Blue:   { colorClass: 'blue',   icon: '🔵', rank: 1 },
  Yellow: { colorClass: 'yellow', icon: '🟡', rank: 2 },
  Orange: { colorClass: 'orange', icon: '🟠', rank: 3 },
  Red:    { colorClass: 'red',    icon: '🔴', rank: 4 },
};

function warnColorOf(raw) {
  const key = String(raw || '').charAt(0).toUpperCase() + String(raw || '').slice(1).toLowerCase();
  return WARN_COLORS[key] || WARN_COLORS.Yellow;
}

// 旧版 v7 预警结构（/v7/warning/now），保留以便通过环境变量切回
function normalizeWarningsV7(json) {
  if (!json || !Array.isArray(json.warning)) return [];
  return json.warning
    .filter(w => !w.status || w.status === 'active' || w.status === 'update')
    .sort((a, b) => warnColorOf(b.severityColor).rank - warnColorOf(a.severityColor).rank)
    .slice(0, 3)
    .map(w => {
      const c = warnColorOf(w.severityColor);
      return {
        id:        w.id || '',
        title:     w.title || `${w.typeName || ''}预警`,
        typeName:  w.typeName || '',
        level:     w.level || '',
        severity:  w.severity || '',
        colorClass: c.colorClass,
        icon:      c.icon,
        text:      w.text || '',
        pubTime:   fxTimeToHHMM(w.pubTime),
        expireTime: '',
      };
    });
}

// v1 预警结构（GET /weatheralert/v1/current/{lat}/{lon}）
// alerts: [{ id, senderName, issuedTime, eventType:{name,code}, severity,
//            color:{code}, expireTime, headline, description, instruction }]
function normalizeWarningsV1(json) {
  if (!json) return [];
  if (json.metadata && json.metadata.zeroResult) return [];
  const list = Array.isArray(json.alerts) ? json.alerts : [];
  const now = Date.now();
  return list
    .filter(a => {
      if (!a) return false;
      // 已过期的预警不再展示
      if (a.expireTime) {
        const t = new Date(a.expireTime).getTime();
        if (Number.isFinite(t) && t < now) return false;
      }
      return true;
    })
    .sort((a, b) => warnColorOf(b.color && b.color.code).rank - warnColorOf(a.color && a.color.code).rank)
    .slice(0, 3)
    .map(a => {
      const evName = (a.eventType && a.eventType.name) || '';
      const c = warnColorOf(a.color && a.color.code);
      const text = [a.description, a.instruction]
        .filter(Boolean)
        .join('\n');
      return {
        id:         a.id || '',
        title:      a.headline || (evName ? `${evName}预警` : '天气预警'),
        typeName:   evName,
        level:      a.severity || '',
        severity:   a.severity || '',
        colorClass: c.colorClass,
        icon:       c.icon,
        text,
        pubTime:    fxTimeToHHMM(a.issuedTime),
        expireTime: a.expireTime || '',
        senderName: a.senderName || '',
      };
    });
}

// 按配置的路径选择解析器，便于日后切换版本
function normalizeWarnings(json) {
  return String(API_PATHS.warning).indexOf('/weatheralert/v1') >= 0
    ? normalizeWarningsV1(json)
    : normalizeWarningsV7(json);
}

function normalizeSun(json) {
  if (!json) return null;
  const sunrise = fxTimeToHHMM(json.sunrise);
  const sunset  = fxTimeToHHMM(json.sunset);
  if (!sunrise && !sunset) return null;
  return { sunrise, sunset };
}

function normalizeMoon(json) {
  if (!json) return null;
  const phase = Array.isArray(json.moonPhase) && json.moonPhase.length
    ? json.moonPhase[0] : null;
  const moonrise = fxTimeToHHMM(json.moonrise);
  const moonset  = fxTimeToHHMM(json.moonset);
  if (!moonrise && !moonset && !phase) return null;
  return {
    moonrise,
    moonset,
    phase: phase ? {
      value: phase.value != null ? parseFloat(phase.value) : null,
      name:  phase.name || null,
      icon:  phase.icon || null,
      illum: phase.illum != null ? parseFloat(phase.illum) : null,
    } : null,
  };
}

function normalizeFishing(json) {
  const d = json && Array.isArray(json.daily) ? json.daily[0] : null;
  if (!d) return null;
  return {
    level:    d.level || null,
    category: d.category || null,
    text:     d.text || null,
  };
}

function normalizeMinutely(json) {
  if (!json || !json.summary) return null;
  const list = Array.isArray(json.minutely) ? json.minutely : [];
  let nextRainMin = null;
  for (let i = 0; i < list.length; i++) {
    if (parseFloat(list[i].precip) > 0) { nextRainMin = i * 5; break; }
  }
  return {
    summary: json.summary,
    hasRain: nextRainMin != null,
    nextRainMin,
  };
}

exports.run = async (event, context) => {
  const { lat, lon } = event || {};
  const needRain = event && (event.needRain === true || event.needRain === 'true');
  const db = cloud.database();

  if (typeof lat !== 'number' || typeof lon !== 'number') {
    return { success: false, error: '缺少坐标参数' };
  }

  // 0.1° 网格（≈11km），同城用户共享缓存
  const sLat = (Math.round(lat / 0.1) * 0.1).toFixed(1);
  const sLon = (Math.round(lon / 0.1) * 0.1).toFixed(1);
  const astroKey = `wextra_astro_${sLat}_${sLon}`;
  const indexKey = `wextra_idx_${sLat}_${sLon}`;
  // 有降水时才请求分钟级，缓存 key 区分，避免“晴天缓存”挡住雨天数据
  const nowKey = `wextra_now_${needRain ? 'rain' : 'dry'}_${sLat}_${sLon}`;

  const cfg = readConfig();
  if (!cfg) {
    // 未配置凭据：不写缓存，配置后立即生效
    return { success: true, data: { source: 'none', reason: '未配置和风天气凭据' } };
  }

  // 和风 v7 接口要求经度,纬度最多两位小数（分钟级降水等接口超精度会报参数错误）
  const loc = `${lon.toFixed(2)},${lat.toFixed(2)}`;
  const today = dateKey(new Date());

  // 超级管理员强刷：只清目标模块的缓存（并只跑该模块，避免顺带触发其他和风请求）
  const onlyScope = String(event && event.onlyScope || '');
  const wantAstro = !onlyScope || onlyScope === 'astro';
  const wantIndex = !onlyScope || onlyScope === 'indices';
  const wantNow = !onlyScope || onlyScope === 'warning';

  try {
    const removeKey = key => db.collection('api_cache').doc(key).remove().catch(() => {});
    if (onlyScope === 'astro') {
      await removeKey(astroKey);
      await removeKey(`wextra_astro_fail_${sLat}_${sLon}`);
    } else if (onlyScope === 'indices') {
      await removeKey(indexKey);
      await removeKey(`wextra_idx_fail_${sLat}_${sLon}`);
    } else if (onlyScope === 'warning') {
      await removeKey(`wextra_now_dry_${sLat}_${sLon}`);
      await removeKey(`wextra_now_rain_${sLat}_${sLon}`);
      await removeKey(`wextra_warn_fail_${sLat}_${sLon}`);
    }

    // ── 天文：12 小时缓存 ────────────────────────────────────
    const astroFailKey = `wextra_astro_fail_${sLat}_${sLon}`;
    let astro = { data: null, fromCache: false, stale: false, cachedAt: null, expireAt: null };
    if (wantAstro) {
      const astroFailHit = await cacheGet(db, astroFailKey);
      if (astroFailHit) {
        // 负缓存生效期内直接跳过，前端用本地算法兜底
        astro = { data: null, fromCache: false, stale: false, cachedAt: null, expireAt: null };
      } else {
        astro = await withCache(db, astroKey, ASTRO_TTL_MS, ASTRO_SOFT_MS, async () => {
          const [sunRes, moonRes] = await Promise.allSettled([
            apiGet(cfg, `${API_PATHS.sun}?location=${loc}&date=${today}`),
            apiGet(cfg, `${API_PATHS.moon}?location=${loc}&date=${today}`),
          ]);
          const sun  = sunRes.status === 'fulfilled' ? normalizeSun(sunRes.value) : null;
          const moon = moonRes.status === 'fulfilled' ? normalizeMoon(moonRes.value) : null;
          // 用量埋点已下沉到 qweather.apiGet（sun/moon 两次 HTTP 分别记录）
          if (!sun && !moon) return null;   // 失败由外层写负缓存，短时内不再重试
          return { sun, moon, fetchedAt: new Date().toISOString() };
        });
        if (!astro.data) {
          await cacheSet(db, astroFailKey, { failed: true }, ASTRO_FAIL_TTL_MS, ASTRO_FAIL_TTL_MS);
        }
      }
    }

    // ── 生活指数：6 小时缓存 ────────────────────────────────
    const indexFailKey = `wextra_idx_fail_${sLat}_${sLon}`;
    let index = { data: null, fromCache: false, stale: false, cachedAt: null, expireAt: null };
    if (wantIndex) {
      const indexFailHit = await cacheGet(db, indexFailKey);
      if (indexFailHit) {
        // 负缓存生效期内不再回源，前端用本地算法/空态兜底
        index = { data: null, fromCache: false, stale: false, cachedAt: null, expireAt: null };
      } else {
        index = await withCache(db, indexKey, INDEX_TTL_MS, INDEX_SOFT_MS, async () => {
          try {
            const json = await apiGet(cfg, `${API_PATHS.indices}?type=4&location=${loc}`);
            const fishing = normalizeFishing(json);
            if (!fishing) return null;
            return { fishing, fetchedAt: new Date().toISOString() };
          } catch (e) {
            return null;
          }
        });
        if (!index.data) {
          await cacheSet(db, indexFailKey, { failed: true }, INDEX_FAIL_TTL_MS, INDEX_FAIL_TTL_MS);
        }
      }
    }

    // ── 预警 + 分钟降水：15 分钟缓存 ─────────────────────────
    // 预警：v1 使用路径参数 lat/lon（不是 location 查询参数）
    const warnPath = String(API_PATHS.warning).indexOf('/weatheralert/v1') >= 0
      ? `${API_PATHS.warning}/${lat.toFixed(2)}/${lon.toFixed(2)}?localTime=true&lang=zh`
      : `${API_PATHS.warning}?location=${loc}&lang=zh`;
    const warnFailKey = `wextra_warn_fail_${sLat}_${sLon}`;
    let now = { data: null, fromCache: false, stale: false, cachedAt: null, expireAt: null };
    if (wantNow) {
      const warnFailHit = await cacheGet(db, warnFailKey);
      now = await withCache(db, nowKey, NOW_TTL_MS, NOW_SOFT_MS, async () => {
        // 预警短负缓存生效中：跳过预警回源（不再重复打失败请求、放大失败日志），分钟降水照常请求
        const skipWarn = !!warnFailHit;
        const reqs = [];
        if (!skipWarn) reqs.push(apiGet(cfg, warnPath));
        if (needRain) reqs.push(apiGet(cfg, `${API_PATHS.minutely}?location=${loc}`));

        const settled = await Promise.allSettled(reqs);
        const warnRes = skipWarn ? null : settled[0];
        const warnOk = !!(warnRes && warnRes.status === 'fulfilled');
        const warnings = warnOk ? normalizeWarnings(warnRes.value) : [];
        const rainRes = needRain ? settled[skipWarn ? 0 : 1] : null;
        const rainOk = !needRain || !!(rainRes && rainRes.status === 'fulfilled');
        const minutely = needRain && rainOk ? normalizeMinutely(rainRes.value) : null;

        // 预警失败写短负缓存，避免上游故障期间每次用户请求都重试一次；
        // 用量埋点已下沉到 qweather.apiGet（按每次真实 HTTP 请求记录真实失败原因）
        if (!skipWarn && !warnOk) {
          const warnErr = (warnRes && warnRes.reason && (warnRes.reason.message || String(warnRes.reason))) || 'unknown';
          await cacheSet(db, warnFailKey, { failed: true, reason: String(warnErr).slice(0, 200) }, WARN_FAIL_TTL_MS, WARN_FAIL_TTL_MS);
        }

        // 预警失败时不写合并缓存，避免把“无预警”错误固化 15 分钟；失败态由短负缓存兜住
        if (!warnOk) return null;
        return {
          warnings,
          minutely,
          minutelyRequested: needRain,
          warnOk: true,
          rainOk,
          fetchedAt: new Date().toISOString(),
        };
      });
    }

    const sun      = astro.data ? astro.data.sun : null;
    const moon     = astro.data ? astro.data.moon : null;
    const fishing  = index.data ? index.data.fishing : null;
    const warnings = now.data ? now.data.warnings : [];
    const minutely = now.data ? now.data.minutely : null;

    const result = {
      // 任一模块成功即视为有和风数据；分模块状态见 modules
      source: ((wantAstro && (sun || moon)) || (wantIndex && fishing) || (wantNow && now.data && now.data.warnOk))
        ? 'qweather' : 'none',
      sun,
      moon,
      fishing,
      warnings,
      minutely,
      minutelyRequested: needRain,
      fetchedAt: new Date().toISOString(),
      // 分模块状态：ok 成功 / fail 失败 / skipped 未请求
      // 前端据此只对失败的模块展示空态与重试，不掩盖其它模块
      modules: {
        astro:    !wantAstro ? 'skipped' : ((sun || moon) ? 'ok' : 'fail'),
        indices:  !wantIndex ? 'skipped' : (fishing ? 'ok' : 'fail'),
        warning:  !wantNow ? 'skipped' : ((now.data && now.data.warnOk) ? 'ok' : 'fail'),
        minutely: (!wantNow || !needRain) ? 'skipped' : ((now.data && now.data.rainOk) ? 'ok' : 'fail'),
      },
      // 各模块的缓存时间与过期时间，客户端用于展示“更新于”并对齐 TTL
      cachedAt: {
        astro:   astro.cachedAt,
        indices: index.cachedAt,
        now:     now.cachedAt,
      },
      expiresAt: {
        astro:   astro.expireAt || null,
        indices: index.expireAt || null,
        now:     now.expireAt || null,
      },
    };

    return {
      success: true,
      data: result,
      _fromCache: astro.fromCache && index.fromCache && now.fromCache,
      _cache: {
        astro:   astro.fromCache,
        indices: index.fromCache,
        now:     now.fromCache,
      },
    };
  } catch (err) {
    console.error('getWeatherExtra error:', err);
    return { success: false, error: String(err) };
  }
};
