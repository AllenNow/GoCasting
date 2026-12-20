// cloudfunctions/getWeatherBundle/lib/selftest.js
// 环境变量 / 上游 Key 自检（仅供排查，不返回任何密钥明文）
//
// 触发方式：调用 getWeatherBundle 时传 { "selftest": true }
// 检查内容：
//   1) 环境变量是否配置（QWEATHER_API_HOST / 凭据三件套或 API KEY / AMAP_KEY）
//   2) 私钥能否被 crypto 解析（JWT 模式最常见的坑）
//   3) 逐个真实请求和风接口 + 高德逆地理编码，确认 Key 有对应接口权限
// 说明：一次自检会发起 8 个上游请求（7 个和风 + 1 个高德），仅诊断用。

const crypto = require('crypto');
const fetch = require('node-fetch');
const { readConfig, apiGet } = require('./qweather');

// 探测坐标（北京）：和风与高德对任意陆地坐标都可用
const PROBE = { lat: 39.9042, lon: 116.4074 };

// 与应用内保持一致，允许环境变量覆盖
const PATHS = {
  sun: process.env.QWEATHER_API_SUN || '/v7/astronomy/sun',
  moon: process.env.QWEATHER_API_MOON || '/v7/astronomy/moon',
  indices: process.env.QWEATHER_API_INDICES || '/v7/indices/1d',
  warning: process.env.QWEATHER_API_WARNING || '/weatheralert/v1/current',
  minutely: process.env.QWEATHER_API_MINUTELY || '/v7/minutely/5m',
};

// 错误信息里可能带 key=xxx，统一脱敏
function maskSecret(s) {
  return String(s || '')
    .replace(/(key=)[^&\s]+/gi, '$1***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***');
}

function secretHint(v) {
  const s = String(v || '');
  if (!s) return '未配置';
  if (s.length <= 8) return `已配置（${s.length} 位）`;
  return `已配置（${s.length} 位，结尾 …${s.slice(-4)}）`;
}

// 北京时间的 YYYYMMDD（与业务侧 dateKey 口径一致）
function dateKeyBJ() {
  const t = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const p = n => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}`;
}

// 单个探测的硬超时：node-fetch 的 timeout 只覆盖 socket 空闲，
// DNS 卡住/TLS 握手挂死时不会触发，这里用 Promise.race 兜底，保证自检一定能在几秒内出结果
const PROBE_TIMEOUT_MS = 6000;

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} 超时（${ms}ms 无响应：域名不可达/DNS 或网络出口异常）`));
    }, ms);
  });
  return Promise.race([promise, timeout]).then(
    v => { clearTimeout(timer); return v; },
    e => { clearTimeout(timer); throw e; }
  );
}

async function probe(name, fn) {
  const t0 = Date.now();
  try {
    const note = await withTimeout(fn(), PROBE_TIMEOUT_MS, name);
    const extra = typeof note === 'string' && note ? ` · ${note}` : '';
    return { name, ok: true, detail: `可用（${Date.now() - t0}ms）${extra}` };
  } catch (e) {
    return { name, ok: false, detail: `失败：${maskSecret(e && e.message)}` };
  }
}

async function checkAmap() {
  const key = (process.env.AMAP_KEY || '').trim();
  if (!key) {
    return { name: 'AMAP_KEY（高德逆地理编码）', ok: false, detail: '未配置：城市名会被跳过，前端只能显示兜底城市' };
  }
  const url = `https://restapi.amap.com/v3/geocode/regeo` +
    `?location=${PROBE.lon},${PROBE.lat}&key=${encodeURIComponent(key)}&extensions=base&output=json`;
  const t0 = Date.now();
  try {
    const resp = await withTimeout(fetch(url, { timeout: 5000 }), PROBE_TIMEOUT_MS, '高德逆地理编码');
    const json = await withTimeout(resp.json(), PROBE_TIMEOUT_MS, '高德响应解析');
    const ok = !!(json && String(json.status) === '1' && json.regeocode);
    return {
      name: 'AMAP_KEY（高德逆地理编码）',
      ok,
      detail: ok
        ? `可用（${Date.now() - t0}ms，${secretHint(key)}）`
        : `不可用：status=${json && json.status} infocode=${json && json.infocode} ${json && json.info}`,
    };
  } catch (e) {
    return { name: 'AMAP_KEY（高德逆地理编码）', ok: false, detail: `请求失败：${maskSecret(e && e.message)}` };
  }
}

async function run(quick) {
  const t0 = Date.now();
  const checks = [];
  const host = String(process.env.QWEATHER_API_HOST || '').trim()
    .replace(/^https?:\/\//i, '').replace(/\/+$/, '');

  checks.push({
    name: 'QWEATHER_API_HOST',
    ok: !!host,
    // host 不是密钥，直接展示便于确认是否配错环境（如误填成 console 域名）
    detail: host ? `已配置：${host}` : '未配置：和风相关能力会整体降级（实况/天文/指数/预警全部为空）',
  });

  const cfg = readConfig();
  checks.push({
    name: 'QWEATHER 凭据',
    ok: !!cfg,
    detail: cfg
      ? `识别为 ${cfg.mode === 'jwt' ? 'JWT（私钥签名）' : 'API KEY'} 模式`
      : '未配置：需要 QWEATHER_PRIVATE_KEY + PROJECT_ID + KEY_ID，或 QWEATHER_API_KEY',
  });

  if (cfg && cfg.mode === 'jwt') {
    try {
      crypto.createPrivateKey(cfg.privateKey);
      checks.push({
        name: 'QWEATHER_PRIVATE_KEY',
        ok: true,
        detail: `PEM 解析成功（${cfg.privateKey.length} 字符）`,
      });
    } catch (e) {
      checks.push({
        name: 'QWEATHER_PRIVATE_KEY',
        ok: false,
        detail: `PEM 解析失败：${maskSecret(e && e.message)}`,
      });
    }
    const missing = [];
    if (!cfg.projectId) missing.push('QWEATHER_PROJECT_ID');
    if (!cfg.keyId) missing.push('QWEATHER_KEY_ID');
    if (!cfg.developerId) missing.push('QWEATHER_DEVELOPER_ID');
    checks.push({
      name: 'JWT 其余字段',
      ok: missing.length === 0,
      detail: missing.length ? `缺少：${missing.join(' / ')}（缺失时签名会被拒绝）` : 'PROJECT_ID / KEY_ID / DEVELOPER_ID 均已配置',
    });
  }

  // quick 模式只做本地检查（不发任何网络请求），通常几十毫秒返回，
  // 用于区分“环境变量问题”和“网络/上游问题”
  if (cfg && !quick) {
    const loc = `${PROBE.lon.toFixed(2)},${PROBE.lat.toFixed(2)}`;
    const pt = `${PROBE.lat.toFixed(2)}/${PROBE.lon.toFixed(2)}`;
    const today = dateKeyBJ();
    const warnPath = String(PATHS.warning).indexOf('/weatheralert/v1') >= 0
      ? `${PATHS.warning}/${PROBE.lat.toFixed(2)}/${PROBE.lon.toFixed(2)}?localTime=true&lang=zh`
      : `${PATHS.warning}?location=${loc}&lang=zh`;

    const jobs = [
      ['和风·天文 日出日落', async () => {
        const j = await apiGet(cfg, `${PATHS.sun}?location=${loc}&date=${today}`);
        return j && j.sunrise ? `sunrise=${j.sunrise}` : '返回为空';
      }],
      ['和风·天文 月升月落', async () => {
        const j = await apiGet(cfg, `${PATHS.moon}?location=${loc}&date=${today}`);
        return j && (j.moonrise || j.moonPhase) ? 'ok' : '返回为空';
      }],
      ['和风·生活指数（钓鱼）', async () => {
        const j = await apiGet(cfg, `${PATHS.indices}?type=4&location=${loc}`);
        const n = j && Array.isArray(j.daily) ? j.daily.length : 0;
        return n ? `daily=${n}` : '返回为空';
      }],
      ['和风·天气预警', async () => {
        const j = await apiGet(cfg, warnPath);
        if (j && j.metadata && j.metadata.zeroResult) return '无预警（正常）';
        const n = j && Array.isArray(j.alerts) ? j.alerts.length : 0;
        return n ? `alerts=${n}` : 'ok';
      }],
      ['和风·实况天气', async () => {
        const j = await apiGet(cfg, `/weather/v1/current/${pt}?localTime=true&lang=zh`);
        return j && j.condition ? (j.condition.text || 'ok') : '返回为空';
      }],
      ['和风·逐小时预报', async () => {
        const j = await apiGet(cfg, `/weather/v1/hourly/${pt}?hours=24&localTime=true&lang=zh`);
        const n = j && Array.isArray(j.hours) ? j.hours.length : 0;
        return n ? `hours=${n}` : '返回为空';
      }],
      ['和风·分钟级降水', async () => {
        const j = await apiGet(cfg, `${PATHS.minutely}?location=${loc}`);
        return j && j.summary ? j.summary.slice(0, 20) : 'ok';
      }],
    ];
    const results = await Promise.all(jobs.map(([name, fn]) => probe(name, fn)));
    checks.push.apply(checks, results);
  }

  if (!quick) checks.push(await checkAmap());

  const failed = checks.filter(c => !c.ok);
  return {
    allOk: failed.length === 0,
    quick: !!quick,
    elapsedMs: Date.now() - t0,
    checkedAt: new Date().toISOString(),
    mode: cfg ? cfg.mode : 'none',
    total: checks.length,
    failed: failed.length,
    checks,
    // 潮汐接口（/v7/ocean/tide）属于和风单独付费项，由 getMarineData 调用，
    // 同一套 QWEATHER_* 凭据但权限独立，本自检不消耗它的配额
    note: quick
      ? 'quick 模式：仅校验环境变量与本地解析，未发起任何网络请求'
      : '潮汐接口权限需在 getMarineData 中单独验证（同一凭据，付费项独立）',
  };
}

// 同一实例 60 秒内复用结果，避免被反复触发刷上游配额（quick 与全量分开缓存）
const slotCache = { quick: { at: 0, r: null }, full: { at: 0, r: null } };

async function runCached(quick) {
  const slot = quick ? slotCache.quick : slotCache.full;
  if (slot.r && Date.now() - slot.at < 60 * 1000) {
    return Object.assign({}, slot.r, { cached: true });
  }
  const r = await run(!!quick);
  slot.at = Date.now();
  slot.r = r;
  return r;
}

module.exports = { run: runCached };
