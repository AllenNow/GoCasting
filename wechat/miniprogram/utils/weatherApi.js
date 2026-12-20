// utils/weatherApi.js — 天气数据聚合请求
//
// 背景：天气首页原先并发调用 getMarineData / getWeather / getWeatherForecast /
// getWeatherExtra 四个云函数，一次进页消耗 4 次调用额度。这里把后三个合并到
// getWeatherBundle（服务端内部复用同一套实现与缓存），进页降到 2 次。
//
// 兼容性：
//   · 聚合函数未部署或调用失败时，自动回退到三个旧云函数，行为与旧版一致；
//   · 连续失败（函数不存在）会记一个 6 小时标记，期间直接走旧路径，避免每次进页
//     都白跑一次必然失败的调用。

const BROKEN_KEY = 'wx_bundle_broken_at';
const BROKEN_TTL_MS = 6 * 60 * 60 * 1000;

function isBroken() {
  try {
    const at = wx.getStorageSync(BROKEN_KEY) || 0;
    if (!at) return false;
    if (Date.now() - at > BROKEN_TTL_MS) {
      wx.removeStorageSync(BROKEN_KEY);
      return false;
    }
    return true;
  } catch (e) {
    return false;
  }
}

function markBroken() {
  try { wx.setStorageSync(BROKEN_KEY, Date.now()); } catch (e) {}
}

// 云函数不存在（未部署）时 callFunction 会抛 -501000 / FunctionName，这类错误才值得长期降级
function isMissingFunction(e) {
  const s = String((e && (e.errMsg || e.message || e.errCode)) || '');
  return /FunctionName|not found|does not exist|-501000|-404011/i.test(s);
}

/**
 * 调用聚合云函数
 * @param {{lat:number, lon:number, withWeather?:boolean, withAtmos?:boolean, withExtra?:boolean, needRain?:boolean}} opts
 * @returns {Promise<{ok:boolean, result?:object, reason?:string}>}
 */
async function fetchBundle(opts) {
  const o = opts || {};
  if (isBroken()) return { ok: false, reason: 'broken' };
  try {
    const res = await wx.cloud.callFunction({
      name: 'getWeatherBundle',
      data: {
        lat: o.lat,
        lon: o.lon,
        withWeather: o.withWeather !== false,
        withAtmos: o.withAtmos !== false,
        withExtra: o.withExtra !== false,
        needRain: o.needRain === true,
      },
    });
    const r = res && res.result;
    if (!r || !r.success) {
      if (r && isMissingFunction({ errMsg: String(r.error || '') })) markBroken();
      return { ok: false, reason: 'bad_result', result: r || null };
    }
    return { ok: true, result: r };
  } catch (e) {
    if (isMissingFunction(e)) markBroken();
    return { ok: false, reason: 'error', error: e };
  }
}

/**
 * 回退路径：分别调用旧的三个云函数（返回结构与本模块 fetchBundle 的 result.data 保持一致）
 * @returns {Promise<{weather:object|null, atmos:object|null, extra:object|null}>}
 */
async function callSingles(opts) {
  const o = opts || {};
  const tasks = [];
  if (o.needWeather) {
    tasks.push({ key: 'weather', fn: wx.cloud.callFunction({ name: 'getWeather', data: { lat: o.lat, lon: o.lon } }) });
  }
  if (o.needAtmos) {
    tasks.push({ key: 'atmos', fn: wx.cloud.callFunction({ name: 'getWeatherForecast', data: { lat: o.lat, lon: o.lon } }) });
  }
  if (o.needExtra) {
    tasks.push({
      key: 'extra',
      fn: wx.cloud.callFunction({ name: 'getWeatherExtra', data: { lat: o.lat, lon: o.lon, needRain: o.needRain === true } }),
    });
  }
  const out = { weather: null, atmos: null, extra: null };
  if (!tasks.length) return out;
  const results = await Promise.allSettled(tasks.map(t => t.fn));
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled') return;
    const res = r.value && r.value.result;
    if (!res || !res.success || !res.data) return;
    out[tasks[i].key] = res;
  });
  return out;
}

module.exports = {
  fetchBundle,
  callSingles,
  isBroken,
  markBroken,
};
