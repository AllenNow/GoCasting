// utils/weatherApi.js — 天气数据聚合请求
//
// 实况 / 气压逐小时 / 扩展数据统一由 getWeatherBundle 提供（服务端复用同一套实现
// 与缓存），天气首页进页只需 1 次调用；海况潮汐仍由 getMarineData 单独提供。
//
// 旧云函数 getWeather / getWeatherForecast / getWeatherExtra 已下线，
// 聚合函数调用失败（未部署、超时等）时记录 6 小时标记，期间直接跳过网络请求。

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

module.exports = {
  fetchBundle,
  isBroken,
  markBroken,
};
