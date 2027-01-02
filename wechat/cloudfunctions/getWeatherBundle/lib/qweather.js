// cloudfunctions/getWeatherExtra/qweather.js
// 和风天气鉴权与请求封装（JWT / API KEY 二选一）
// 与 getMarineData/qweather-tide.js 保持相同的环境变量约定

const crypto = require('crypto');
const fetch  = require('node-fetch');

// 环境变量里的私钥常见问题：换行丢失/被引号包裹/END 与正文粘连/CRLF 混合，
// 统一还原成标准 PEM（每行 64 字符），避免 crypto 报 "bad end line"
function normalizePrivateKey(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/^['"`]+/, '').replace(/['"`]+$/, '');
  s = s.replace(/\\r/g, '').replace(/\\n/g, '\n').replace(/\r/g, '');
  const m = s.match(/-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/);
  if (!m) return s;
  const body = m[2].replace(/[^A-Za-z0-9+/=]/g, '');
  const lines = body.match(/.{1,64}/g) || [];
  return `-----BEGIN ${m[1]}-----\n${lines.join('\n')}\n-----END ${m[1]}-----\n`;
}

function readConfig() {
  const host = (process.env.QWEATHER_API_HOST || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  if (!host) return null;

  const privateKey  = normalizePrivateKey(process.env.QWEATHER_PRIVATE_KEY);
  const projectId   = (process.env.QWEATHER_PROJECT_ID || '').trim();
  const keyId       = (process.env.QWEATHER_KEY_ID || '').trim();
  const developerId = (process.env.QWEATHER_DEVELOPER_ID || '').trim();

  if (privateKey && projectId && keyId) {
    return { host, mode: 'jwt', privateKey, projectId, keyId, developerId };
  }

  const apiKey = (process.env.QWEATHER_API_KEY || '').trim();
  if (apiKey) return { host, mode: 'key', apiKey };

  return null;
}

function b64url(buf) {
  return buf.toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function signJwt(cfg) {
  const iat = Math.floor(Date.now() / 1000) - 30;
  // 和风 JWT 规范：alg 必须为 EdDSA，payload 需要 iss（开发者 ID），有效期 15 分钟
  if (!cfg.developerId) {
    console.warn('[qweather] 缺少 QWEATHER_DEVELOPER_ID，JWT 可能被拒绝');
  }
  const header  = { alg: 'EdDSA', kid: cfg.keyId };
  const payload = { iss: cfg.developerId, sub: cfg.projectId, iat, exp: iat + 900 };
  const signingInput = `${b64url(Buffer.from(JSON.stringify(header)))}.${b64url(Buffer.from(JSON.stringify(payload)))}`;
  let key;
  try {
    key = crypto.createPrivateKey(cfg.privateKey);
  } catch (e) {
    // 只输出结构信息，不输出私钥内容，便于判断是格式问题还是粘贴不完整
    const k = String(cfg.privateKey || '');
    const diag = `len=${k.length},BEGIN=${k.includes('-----BEGIN')},END=${k.includes('-----END')},lines=${k.split('\n').length}`;
    throw new Error(`QWEATHER_PRIVATE_KEY 无法解析（${e.message}；${diag}）：请确认环境变量含完整的 BEGIN/END 私钥`);
  }
  const signature = crypto.sign(null, Buffer.from(signingInput), key);
  return `${signingInput}.${b64url(signature)}`;
}

// ── 用量埋点（由调用方注入）──────────────────────────────────
// 每条记录对应一次真实 HTTP 回源，成功/失败口径与和风后台一致：
// 2xx 计入请求量并计费，非 2xx 不计次数、不计费。
let usageReporter = null;
function setUsageReporter(fn) {
  usageReporter = typeof fn === 'function' ? fn : null;
}
function reportUsage(opts) {
  if (!usageReporter) return;
  try { usageReporter(opts); } catch (e) { /* 埋点失败不影响业务 */ }
}

// 调用方未显式指定时，按路径归类到统计项（天文每次业务会请求 sun + moon 两次）
function usageNameOf(path) {
  const p = String(path || '');
  if (p.indexOf('/weatheralert/') >= 0) return 'extra_warning';
  if (p.indexOf('/astronomy/') >= 0) return 'extra_astro';
  if (p.indexOf('/indices/') >= 0) return 'extra_indices';
  if (p.indexOf('/minutely/') >= 0) return 'extra_minutely';
  if (p.indexOf('/weather/v1/hourly') >= 0) return 'weather_atmos';
  if (p.indexOf('/weather/v1/') >= 0) return 'weather_now_7d';
  return 'other';
}

async function apiGet(cfg, path, usageName) {
  const t0 = Date.now();
  const apiName = usageName || usageNameOf(path);
  const endpoint = `https://${cfg.host}${String(path).split('?')[0]}`;
  let url = `https://${cfg.host}${path}`;
  const headers = {};
  if (cfg.mode === 'jwt') {
    headers.Authorization = `Bearer ${signJwt(cfg)}`;
  } else {
    url += `${path.includes('?') ? '&' : '?'}key=${encodeURIComponent(cfg.apiKey)}`;
  }

  try {
    const resp = await fetch(url, { headers, timeout: 8000 });
    // 204 = 该地区无数据，属于 2xx 成功请求（和风按 2xx 计入请求量）
    if (resp.status === 204) {
      reportUsage({ apiGroup: 'qweather', apiName, endpoint, success: true, latencyMs: Date.now() - t0 });
      return {};
    }
    const text = await resp.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new Error(`QWeather 返回非 JSON（HTTP ${resp.status}）: ${text.slice(0, 120)}`);
    }
    if (!resp.ok) {
      const errObj = json && json.error;
      const msg = (errObj && (errObj.detail || errObj.title || errObj.message)) || text.slice(0, 120);
      throw new Error(`QWeather HTTP ${resp.status}: ${msg}`);
    }
    // 旧版 v7 用 code 表示业务状态；v1 响应没有 code 字段
    if (json.code && json.code !== '200' && json.code !== '204') {
      throw new Error(`QWeather code ${json.code}: ${json.message || '请求失败'}`);
    }
    reportUsage({ apiGroup: 'qweather', apiName, endpoint, success: true, latencyMs: Date.now() - t0 });
    return json;
  } catch (e) {
    reportUsage({
      apiGroup: 'qweather', apiName, endpoint, success: false,
      latencyMs: Date.now() - t0,
      error: String((e && e.message) || e),
    });
    throw e;
  }
}

module.exports = { readConfig, apiGet, setUsageReporter };
