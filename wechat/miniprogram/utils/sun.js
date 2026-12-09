// utils/sun.js — 本地日出日落计算（NOAA 简化式，不依赖第三方接口）

function hhmmToMin(str) {
  if (typeof str !== 'string') return null;
  var m = str.match(/(\d{1,2}):(\d{2})/);
  return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
}

function minToHHMM(min) {
  var v = ((Math.round(min) % 1440) + 1440) % 1440;
  return (v < 600 ? '0' : '') + Math.floor(v / 60) + ':' + String(v % 60).padStart(2, '0');
}

function durationText(min) {
  if (min == null || min <= 0) return '--';
  var h = Math.floor(min / 60);
  var m = Math.round(min % 60);
  if (!h) return m + '分钟';
  return h + '小时' + (m ? m + '分' : '');
}

/**
 * 计算某日某地的日出日落（北京时间）
 * @param {Date} date 目标日期
 * @param {number} lat 纬度
 * @param {number} lon 经度
 * @returns {{sunrise:string, sunset:string}|null}
 */
function sunTimes(date, lat, lon) {
  if (!date || typeof lat !== 'number' || typeof lon !== 'number') return null;
  var rad = function(d) { return (d * Math.PI) / 180; };
  var deg = function(r) { return (r * 180) / Math.PI; };
  var start = Date.UTC(date.getFullYear(), 0, 1);
  var n = Math.floor((date.getTime() - start) / 86400000) + 1;
  var gamma = (2 * Math.PI / 365) * (n - 1 + 0.5);
  var eqtime = 229.18 * (
    0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma)
    - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma)
  );
  var decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma)
    - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma)
    - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);
  var latR = rad(lat);
  var cosHa = Math.cos(rad(90.833)) / (Math.cos(latR) * Math.cos(decl))
    - Math.tan(latR) * Math.tan(decl);
  if (cosHa > 1 || cosHa < -1) return null;
  var ha = deg(Math.acos(cosHa));
  return {
    sunrise: minToHHMM(720 - 4 * (lon + ha) - eqtime + 480),
    sunset: minToHHMM(720 - 4 * (lon - ha) - eqtime + 480),
  };
}

module.exports = { sunTimes, hhmmToMin, minToHHMM, durationText };
