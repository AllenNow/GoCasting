// utils/perf.js — 设备性能分级（用于动效降级）
// Android 通过 benchmarkLevel 判断；iOS 返回 -1（无法获取）按高性能处理
let cached = null;

function isLowPerf() {
  if (cached !== null) return cached;
  try {
    const info = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync();
    const level = info && typeof info.benchmarkLevel === 'number' ? info.benchmarkLevel : -1;
    cached = level > 0 && level <= 10;
  } catch (e) {
    cached = false;
  }
  return cached;
}

module.exports = { isLowPerf };
