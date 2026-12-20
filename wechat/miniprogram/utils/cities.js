// utils/cities.js — 城市维度：岸钓内容按城市组织，默认厦门
const CITY_OPTIONS = ['厦门市', '漳州市', '泉州市', '福州市'];
const ALL_CITY = '全部';
const DEFAULT_CITY = '厦门市';

// 归一：厦门 / 厦门市 视为同一城市
function cityKey(name) {
  return String(name || '').trim().replace(/市$/, '');
}

// 兜底推断：优先用记录里的 city，其次从地点文本里找城市名，最后默认厦门
function inferCity(city, text) {
  if (city) return city;
  const s = String(text || '');
  for (let i = 0; i < CITY_OPTIONS.length; i++) {
    if (s.indexOf(cityKey(CITY_OPTIONS[i])) >= 0) return CITY_OPTIONS[i];
  }
  return DEFAULT_CITY;
}

module.exports = { CITY_OPTIONS, ALL_CITY, DEFAULT_CITY, cityKey, inferCity };
