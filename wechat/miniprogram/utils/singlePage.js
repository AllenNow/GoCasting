// utils/singlePage.js — 单页模式（分享卡片半屏预览）判定
// 单页模式下微信禁用云开发：wx.cloud 可能不存在，或调用直接失败，
// 此时页面无法取到云端数据，应引导用户点击底部「前往小程序」。

function isSinglePageMode() {
  return typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.callFunction !== 'function';
}

// 云调用失败是否由单页模式/云能力不可用导致
function isSinglePageError(err) {
  if (isSinglePageMode()) return true;
  const msg = String((err && (err.errMsg || err.message)) || '');
  return /单页|single\s*page|not\s*supported|不支持/i.test(msg);
}

module.exports = { isSinglePageMode, isSinglePageError };
