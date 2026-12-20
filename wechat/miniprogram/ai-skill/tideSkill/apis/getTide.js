// ai-skill/tideSkill/apis/getTide.js
// 潮汐查询原子接口。
// 独立分包不能引用主包代码，因此云开发初始化与地点解析都在本文件内自包含；
// 数据来源复用已有的 searchPlace / getMarineData 云函数，不新增服务端逻辑。

const ENV_ID = 'cloud1-d4gkci99i21e9bfe9';
const DEFAULT_PLACE = { name: '厦门市', lat: 24.4798, lon: 118.0894 };

let cloudReady = false;

function ensureCloud() {
  if (cloudReady) return;
  cloudReady = true;
  try {
    if (wx.cloud && typeof wx.cloud.init === 'function') {
      wx.cloud.init({ env: ENV_ID, traceUser: true });
    }
  } catch (e) {
    // 重复初始化会抛错，忽略即可
  }
}

async function callFn(name, data) {
  ensureCloud();
  if (!wx.cloud || typeof wx.cloud.callFunction !== 'function') {
    throw new Error('云开发不可用');
  }
  const res = await wx.cloud.callFunction({ name, data });
  return (res && res.result) || {};
}

function isNum(v) {
  return typeof v === 'number' && isFinite(v);
}

// 地点解析优先级：经纬度 > 关键词搜索 > 默认地点
async function resolvePlace(args) {
  const { location, lat, lon } = args || {};
  if (isNum(lat) && isNum(lon)) {
    return { name: String(location || '').trim() || '指定坐标', lat, lon, exact: true };
  }
  const kw = String(location || '').trim();
  if (kw) {
    try {
      const r = await callFn('searchPlace', { keyword: kw });
      const list = (r && r.data && r.data.results) || [];
      const hit = list.find(x => x && isNum(x.lat) && isNum(x.lon));
      if (hit) return { name: hit.name || kw, lat: hit.lat, lon: hit.lon, exact: true };
    } catch (e) {
      // 搜索失败时走兜底，避免整个查询失败
    }
  }
  return { ...DEFAULT_PLACE, exact: false };
}

function errResult(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

function fmtExtreme(e) {
  const label = e.type === 'high' ? '高潮' : '低潮';
  const level = isNum(e.level) ? ` ${e.level}m` : '';
  return `${label}${e.timeStr ? ' ' + e.timeStr : ''}${level}`;
}

module.exports = async function getTide(args) {
  const days = Math.min(10, Math.max(1, parseInt(args && args.days, 10) || 7));

  let place;
  try {
    place = await resolvePlace(args || {});
  } catch (e) {
    place = { ...DEFAULT_PLACE, exact: false };
  }

  let res;
  try {
    res = await callFn('getMarineData', {
      lat: place.lat,
      lon: place.lon,
      tideDays: days,
      compact: true,
    });
  } catch (e) {
    return errResult('潮汐服务暂时不可用（网络或云函数异常），请稍后重试。');
  }

  if (!res || res.success !== true || !res.data) {
    return errResult(`潮汐服务返回异常：${(res && res.error) || '数据为空'}，请稍后重试。`);
  }

  const d = res.data;
  const allDays = Array.isArray(d.allDays) ? d.allDays : [];
  if (!allDays.length) {
    return errResult('未获取到该地点的潮汐数据，请确认地点后重试。');
  }

  const todayIdx = typeof d.todayIdx === 'number' && d.todayIdx >= 0 ? d.todayIdx : 0;
  const picked = allDays.slice(todayIdx, todayIdx + days).map(day => ({
    date: day.date,
    dateLabel: day.dateLabel || day.date,
    weekLabel: day.weekLabel || '',
    extremes: (day.extremes || []).map(e => ({
      type: e.type === 'high' ? 'high' : 'low',
      timeStr: e.timeStr || '',
      level: isNum(e.level) ? e.level : null,
    })),
    tideLevelMax: isNum(day.tideLevelMax) ? day.tideLevelMax : null,
    tideLevelMin: isNum(day.tideLevelMin) ? day.tideLevelMin : null,
    waveHeightMax: isNum(day.waveHeightMax) ? day.waveHeightMax : null,
    waveDesc: day.waveDesc || '',
    waveDirStr: day.waveDirStr || '',
  }));

  const today = picked[0] || {};
  const cur = d.currentData || {};
  const tideRange = (isNum(today.tideLevelMax) && isNum(today.tideLevelMin))
    ? parseFloat((today.tideLevelMax - today.tideLevelMin).toFixed(2))
    : null;

  const structuredContent = {
    place: place.name,
    lat: place.lat,
    lon: place.lon,
    tideSource: (d.tideMeta && d.tideMeta.label) || '',
    today: {
      level: isNum(cur.seaLevelMSL) ? cur.seaLevelMSL : null,
      waveHeight: isNum(cur.waveHeight) ? cur.waveHeight : null,
      tideRange,
    },
    days: picked,
  };

  let note = '';
  if (!place.exact) {
    note = `未识别到明确地点，已按${place.name}展示，请向用户确认地点。`;
    structuredContent.note = note;
  }

  const exStr = (today.extremes || []).map(fmtExtreme).join('、');
  const text = exStr
    ? `${place.name}${today.dateLabel || ''}潮汐：${exStr}。`
    : `${place.name}已返回潮汐数据，当天暂无验潮站极值，仅有模型推算。`;

  return {
    isError: false,
    content: [{ type: 'text', text: `${text}${note ? ' ' + note : ''}` }],
    structuredContent,
    // 页面接力：点击小程序卡片后进入潮汐页，并用这里的地点重新加载完整数据
    handoff: () => ({
      query: `lat=${place.lat}&lon=${place.lon}&name=${encodeURIComponent(place.name)}&from=agent`,
      payload: {
        place: { name: place.name, lat: place.lat, lon: place.lon },
      },
    }),
  };
};
