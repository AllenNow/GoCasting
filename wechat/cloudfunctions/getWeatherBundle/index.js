// cloudfunctions/getWeatherBundle/index.js
// 聚合云函数：一次调用返回「实况+预报」（getWeather）、「气压/逐小时」（getWeatherForecast）、
// 「天文/指数/预警」（getWeatherExtra）三份数据，把天气首页的云函数调用次数从 3 次压到 1 次。
//
// 兼容性约定：
//   · 三个旧云函数保持原样部署，旧版本客户端（V2.1.0）继续单独调用，行为完全不变；
//   · 本函数内部复用旧函数的实现（lib/ 下为逐字拷贝，仅把 exports.main 改为 exports.run），
//     缓存 key、上游接口、返回结构三者与旧函数完全一致；
//   · 新增可选参数 withWeather / withAtmos / withExtra（默认 true）用于按需裁剪，
//     缺省时等价于三份全取；needRain 与 getWeatherExtra 语义一致。

const cloud = require('wx-server-sdk');
const weather = require('./lib/weather');
const atmos = require('./lib/atmos');
const extra = require('./lib/extra');
const selftest = require('./lib/selftest');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const bool = v => v === true || v === 'true';

// 统一包一层：子函数异常不应拖垮整次调用，失败的那份交给客户端回退单独调用
async function safe(name, fn) {
  try {
    const r = await fn();
    if (!r || typeof r !== 'object') return { name, ok: false, result: null };
    return { name, ok: !!r.success, result: r };
  } catch (e) {
    console.warn(`[bundle] ${name} 失败:`, e && e.message);
    return { name, ok: false, result: null };
  }
}

exports.main = async (event, context) => {
  const ev = event || {};

  // 自检模式：{ "selftest": true } —— 逐项验证环境变量与上游 Key 是否可用，
  // 不返回任何密钥明文；普通请求不会进入这条分支，零影响。
  // 加 "quick": true 则只做本地检查（不发网络请求），用于区分配置问题与网络问题。
  if (ev.selftest === true || ev.selftest === 'true') {
    const quick = ev.quick === true || ev.quick === 'true';
    return { success: true, selftest: await selftest.run(quick) };
  }

  const { lat, lon } = ev;
  if (typeof lat !== 'number' || typeof lon !== 'number') {
    return { success: false, error: '缺少坐标参数' };
  }

  const wantWeather = ev.withWeather !== false;
  const wantAtmos = ev.withAtmos !== false;
  const wantExtra = ev.withExtra !== false;
  const needRain = bool(ev.needRain);

  const tasks = [];
  if (wantWeather) tasks.push(safe('weather', () => weather.run(ev, context)));
  if (wantAtmos) tasks.push(safe('atmos', () => atmos.run(ev, context)));
  if (wantExtra) tasks.push(safe('extra', () => extra.run(Object.assign({}, ev, { needRain }), context)));

  const settled = tasks.length ? await Promise.all(tasks) : [];
  const byName = {};
  settled.forEach(x => { byName[x.name] = x; });

  const pick = name => {
    const x = byName[name];
    return x && x.ok && x.result ? x.result : null;
  };
  const wRes = pick('weather');
  const aRes = pick('atmos');
  const eRes = pick('extra');

  const modules = {
    weather: !wantWeather ? 'skipped' : (wRes && wRes.data ? 'ok' : 'fail'),
    atmos: !wantAtmos ? 'skipped' : (aRes && aRes.data ? 'ok' : 'fail'),
    extra: !wantExtra ? 'skipped' : (eRes && eRes.data ? (eRes.data.source === 'none' ? 'none' : 'ok') : 'fail'),
  };

  // 三份都失败才算整体失败，只要有一份可用就让客户端先渲染
  if (!wRes && !aRes && !eRes) {
    const err = (byName.weather && byName.weather.result && byName.weather.result.error) ||
      (byName.atmos && byName.atmos.result && byName.atmos.result.error) ||
      (byName.extra && byName.extra.result && byName.extra.result.error) ||
      '聚合数据为空';
    return { success: false, error: String(err), modules };
  }

  return {
    success: true,
    data: {
      weather: wRes ? wRes.data : null,
      atmos: aRes ? aRes.data : null,
      extra: eRes ? eRes.data : null,
    },
    modules,
    _fromCache: {
      weather: wRes ? !!wRes._fromCache : null,
      atmos: aRes ? !!aRes._fromCache : null,
      extra: eRes ? !!eRes._fromCache : null,
    },
    _cachedAt: {
      weather: wRes ? (wRes._cachedAt || null) : null,
      atmos: aRes ? (aRes._cachedAt || null) : null,
      extra: eRes ? (eRes._cachedAt || null) : null,
    },
    // extra 的分模块缓存命中（astro/indices/now），客户端据此决定“更新于”文案
    _cache: { extra: eRes ? (eRes._cache || null) : null },
    // 便于排查：本函数需要与 getWeather / getWeatherExtra 相同的环境变量
    // （云函数环境变量不跨函数继承，部署时需在本函数上单独配置）
    _env: {
      qweather: !!String(process.env.QWEATHER_API_HOST || '').trim(),
      amap: !!String(process.env.AMAP_KEY || '').trim(),
    },
  };
};
