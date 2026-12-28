// utils/apiCache.js — 客户端本地缓存工具
// 基于 wx.Storage，支持 TTL 过期、坐标归一化、命中率统计
// 所有操作同步执行，不阻塞主流程

const CACHE_PREFIX = 'apicache_';

// ── TTL 配置（毫秒）─────────────────────────────────────────
// 与云端缓存对齐：客户端 TTL 不小于云端 TTL，避免“本地过期后
// 调云函数又拿到同一份云端缓存”的无谓调用。
const TTL = {
  regeo:            30 * 24 * 60 * 60 * 1000,  // 30天（城市名几乎不变）
  weather_live:     15 * 60 * 1000,             // 15分钟（与 getWeatherBundle 实况缓存对齐）
  weather_forecast:  3 * 60 * 60 * 1000,        // 3小时
  marine:           60 * 60 * 1000,             // 1小时（潮汐逐小时更新）
  atmos:            60 * 60 * 1000,             // 1小时（气压/鱼口，与云端对齐）
  astro:            12 * 60 * 60 * 1000,        // 12小时（日出日落/月相按天变）
  indices:           6 * 60 * 60 * 1000,        // 6小时（钓鱼指数按天变）
  extra_now:        15 * 60 * 1000,             // 15分钟（预警/分钟降水，与云端对齐）
  extra:            15 * 60 * 1000,             // 兼容旧版聚合缓存
};

// ── 坐标归一化：减少缓存 key 碎片 ────────────────────────────
// regeo/weather/atmos/astro/indices：0.1°（≈11km），与云端一致
// marine：0.5°（≈55km），海洋数据大范围均匀
const GEO_PRECISION = {
  regeo:     0.1,
  marine:    0.5,
  marine10:  0.5,   // 扩到 10 天的海况单独缓存，避免重复为扩天付费
  weather:   0.1,
  atmos:     0.1,
  astro:     0.1,
  indices:   0.1,
  extra_now: 0.1,
};

/**
 * 把浮点坐标归一化到指定精度网格
 * @param {number} val - 原始坐标值
 * @param {number} precision - 精度（如 0.1、0.5）
 * @returns {number} 归一化后的值
 */
function snapCoord(val, precision) {
  return Math.round(val / precision) * precision;
}

/**
 * 生成坐标类缓存 key
 * @param {string} apiName - 接口名
 * @param {number} lat
 * @param {number} lon
 * @returns {string} 缓存 key
 */
function geoKey(apiName, lat, lon) {
  const prec = GEO_PRECISION[apiName] || 0.1;
  const sLat = snapCoord(lat, prec).toFixed(1);
  const sLon = snapCoord(lon, prec).toFixed(1);
  return `${CACHE_PREFIX}${apiName}_${sLat}_${sLon}`;
}

/**
 * 生成 adcode 类缓存 key（高德天气用）
 * @param {string} apiName
 * @param {string} adcode
 */
function adcodeKey(apiName, adcode) {
  return `${CACHE_PREFIX}${apiName}_${adcode}`;
}

// ── 读缓存（带元信息）───────────────────────────────────────
/**
 * 读取缓存条目，同时返回写入时间，供 UI 展示“更新于”
 * @param {string} key
 * @returns {{data:any, cachedAt:number|null, expireAt:number|null}|null}
 */
function getEntry(key) {
  try {
    const raw = wx.getStorageSync(key);
    if (!raw) return null;
    const entry = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!entry || !entry.expireAt) return null;
    if (Date.now() > entry.expireAt) {
      // 过期，异步删除（不阻塞）
      wx.removeStorage({ key });
      return null;
    }
    return {
      data: entry.data,
      cachedAt: entry.cachedAt || null,
      expireAt: entry.expireAt,
    };
  } catch (e) {
    return null;
  }
}

/**
 * 读取缓存数据
 * @param {string} key
 * @returns {any|null} 有效则返回 data，过期或不存在返回 null
 */
function get(key) {
  const entry = getEntry(key);
  return entry ? entry.data : null;
}

// ── 写缓存 ──────────────────────────────────────────────────
/**
 * 云函数返回的 expiresAt（ISO）→ 客户端 TTL
 * 云端 TTL 优先；缺失或已过期时回退到默认 TTL，避免写入 0 秒缓存
 * @param {string} expireAtIso
 * @param {number} fallbackMs
 * @returns {number}
 */
function ttlUntil(expireAtIso, fallbackMs) {
  if (!expireAtIso) return fallbackMs;
  const t = new Date(expireAtIso).getTime();
  if (!Number.isFinite(t)) return fallbackMs;
  const remain = t - Date.now();
  return remain > 0 ? remain : fallbackMs;
}

/**
 * 写入缓存条目
 * @param {string} key
 * @param {any}    data
 * @param {number} ttlMs - 生存时间（毫秒）
 */
function set(key, data, ttlMs) {
  const now = Date.now();
  try {
    wx.setStorageSync(key, {
      data,
      expireAt: now + ttlMs,
      cachedAt: now,
    });
  } catch (e) {
    // Storage 写满时静默忽略
    console.warn('[apiCache] 写入失败:', key, e.message);
  }
}

// ── 删除单个缓存 ────────────────────────────────────────────
function remove(key) {
  try {
    wx.removeStorageSync(key);
  } catch (e) {}
}

// ── 失败负缓存 ──────────────────────────────────────────────
// 天文/生活指数等接口偶发失败时，用一条带 __failed 标记的空缓存顶一段时间，
// 避免“没有数据 → 认为缓存缺失 → 每次进页都重新请求”的循环。
function setFailed(key, ttlMs) {
  set(key, { __failed: true }, ttlMs);
}

function isFailed(entry) {
  return !!(entry && entry.data && entry.data.__failed === true);
}

// ── 强制失效（仅用于彻底重置，如切换账号）──────────────────
/**
 * 清除所有 apiCache 相关的缓存键（含旧版 atmos_ 前缀）
 */
function invalidateAll() {
  try {
    const info = wx.getStorageInfoSync();
    const keys  = (info.keys || []).filter(
      k => k.startsWith(CACHE_PREFIX) || k.startsWith('atmos_')
    );
    keys.forEach(k => wx.removeStorageSync(k));
    console.log(`[apiCache] 已清除 ${keys.length} 条缓存`);
  } catch (e) {
    console.warn('[apiCache] 清除失败:', e.message);
  }
}

/**
 * 清除指定 apiName 相关缓存
 * @param {string} apiName
 */
function invalidateByName(apiName) {
  try {
    const info = wx.getStorageInfoSync();
    const prefix = `${CACHE_PREFIX}${apiName}_`;
    const keys  = (info.keys || []).filter(k => k.startsWith(prefix));
    keys.forEach(k => wx.removeStorageSync(k));
  } catch (e) {}
}

// ── 缓存清理：控制占用，避免 Storage 写满后静默失败 ─────────
/**
 * 仅在占用超过水位时清理（默认 6MB），按 cachedAt 删掉最旧的一部分
 * 平时只做一次 getStorageInfoSync，不读取大对象
 * @param {number} maxEntries - 条数上限（超出也触发）
 * @param {number} maxKB - 占用水位（KB）
 * @returns {number} 删除条数
 */
function prune(maxEntries = 80, maxKB = 6 * 1024) {
  try {
    const info = wx.getStorageInfoSync();
    const keys = (info.keys || []).filter(k => k.startsWith(CACHE_PREFIX));
    if (!keys.length) return 0;
    if ((info.currentSize || 0) < maxKB && keys.length <= maxEntries) return 0;

    const rows = keys.map(k => {
      let at = 0;
      try {
        const e = wx.getStorageSync(k);
        at = (e && e.cachedAt) || 0;
      } catch (_) {}
      return { k, at };
    }).sort((a, b) => a.at - b.at);

    // 占用超标时删到 60% 水位，避免每次加载都触发全量扫描
    const overSize = (info.currentSize || 0) >= maxKB;
    const keep = overSize
      ? Math.max(1, Math.floor(keys.length * 0.6))
      : maxEntries;
    const drop = rows.slice(0, Math.max(0, rows.length - keep));
    drop.forEach(r => {
      try { wx.removeStorageSync(r.k); } catch (_) {}
    });
    return drop.length;
  } catch (e) {
    return 0;
  }
}

// ── 缓存状态查询（给 UI 展示用）─────────────────────────────
/**
 * 返回当前所有 apiCache 条目的摘要信息
 * @returns {{ key, apiName, cachedAt, cachedAtMs, expireAt, remainMs, expired }[]}
 */
function getStats() {
  try {
    const info = wx.getStorageInfoSync();
    const keys  = (info.keys || []).filter(
      k => k.startsWith(CACHE_PREFIX) || k.startsWith('atmos_')
    );
    const now   = Date.now();
    return keys.map(k => {
      try {
        const entry = wx.getStorageSync(k);
        const e = typeof entry === 'string' ? JSON.parse(entry) : entry;
        const cachedAtMs = e?.cachedAt || null;
        return {
          key:        k.replace(CACHE_PREFIX, ''),
          cachedAt:   cachedAtMs ? new Date(cachedAtMs).toLocaleTimeString() : '—',
          cachedAtMs,
          expireAt:   e?.expireAt ? new Date(e.expireAt).toLocaleTimeString() : '—',
          remainMs:   e?.expireAt ? Math.max(0, e.expireAt - now) : 0,
          expired:    e?.expireAt ? now > e.expireAt : true,
        };
      } catch (_) {
        return { key: k, expired: true };
      }
    });
  } catch (e) {
    return [];
  }
}

/**
 * 北京时间的 YYYY-MM-DD（潮汐按天生成，跨天后 old payload 的 todayIdx 会错一天）
 * 不依赖设备时区，与云函数的口径一致
 */
function todayKeyBJ() {
  const t = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const m = String(t.getUTCMonth() + 1).padStart(2, '0');
  const d = String(t.getUTCDate()).padStart(2, '0');
  return `${t.getUTCFullYear()}-${m}-${d}`;
}

/**
 * 海况 payload 是否属于北京时间今天
 * @param {any} data - getMarineData 返回的 data
 */
function isMarineToday(data) {
  if (!data || !Array.isArray(data.allDays)) return false;
  const day = data.allDays[data.todayIdx];
  return !!day && day.date === todayKeyBJ();
}

/**
 * 时间戳是否落在北京时间今天（按天变化的数据跨天后需整体作废）
 * @param {number} ms - 缓存写入时间
 */
function isSameDayBJ(ms) {
  if (!ms) return false;
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const t   = new Date(ms + 8 * 60 * 60 * 1000);
  return t.getUTCFullYear() === now.getUTCFullYear()
    && t.getUTCMonth() === now.getUTCMonth()
    && t.getUTCDate() === now.getUTCDate();
}

module.exports = {
  TTL,
  get,
  getEntry,
  set,
  ttlUntil,
  remove,
  setFailed,
  isFailed,
  geoKey,
  adcodeKey,
  invalidateAll,
  invalidateByName,
  prune,
  getStats,
  todayKeyBJ,
  isMarineToday,
  isSameDayBJ,
};
