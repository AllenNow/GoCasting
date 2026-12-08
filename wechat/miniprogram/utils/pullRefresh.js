// utils/pullRefresh.js — 自定义下拉刷新（浪花/水滴指示器）
// 用法：页面 JSON 关闭 enablePullDownRefresh，根节点绑定
// bindtouchstart/bindtouchmove/bindtouchend/bindtouchcancel 四个事件

// 设计稿按 rpx 取值，运行时换算为 px，保证不同屏宽手感一致
function rpx2px(v) {
  try {
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    return v * (info.windowWidth / 750);
  } catch (e) {
    return v / 2;
  }
}

const START_DY = 14;                // 触发下拉判定的最小纵向位移（px）
const THRESHOLD = Math.round(rpx2px(92));  // 松手刷新阈值（约 46px @375）
const MAX_DIST = Math.round(rpx2px(184));  // 指示器最大位移（约 92px @375）

function reset(page) {
  page._pull = null;
  if (!page.data.pullVisible && page.data.pullState === 'idle') return;
  page.setData({
    pullVisible: false,
    pullState: 'idle',
    pullOffset: 0,
    pullOpacity: 0,
    pullText: '',
  });
}

function onPageScroll(page, e) {
  page._scrollTop = (e && e.scrollTop) || 0;
}

function onTouchStart(page, e) {
  if (page.data.pullState === 'loading') return;
  if ((page._scrollTop || 0) > 0) return;
  const t = e.touches && e.touches[0];
  if (!t) return;
  page._pull = { startY: t.clientY, startX: t.clientX, active: false };
}

function onTouchMove(page, e) {
  const p = page._pull;
  if (!p || page.data.pullState === 'loading') return;
  if ((page._scrollTop || 0) > 0) { reset(page); return; }
  const t = e.touches && e.touches[0];
  if (!t) return;
  const dy = t.clientY - p.startY;
  const dx = Math.abs(t.clientX - p.startX);
  if (!p.active) {
    // 只在明确的纵向下拉时接管，避免误伤图表横向拖动
    if (dy < START_DY || dy < dx * 1.5) return;
    p.active = true;
  }
  const dist = Math.max(0, Math.min(MAX_DIST, dy * 0.5));
  const ready = dist >= THRESHOLD;
  const next = {
    pullVisible: true,
    pullState: ready ? 'ready' : 'pull',
    pullOffset: Math.round(dist),
    pullOpacity: Math.min(1, dist / 30 + 0.15),
    pullText: ready ? '松开刷新' : '下拉刷新',
  };
  const cur = page.data;
  if (cur.pullVisible && cur.pullState === next.pullState &&
      cur.pullText === next.pullText && Math.abs(cur.pullOffset - next.pullOffset) < 2) return;
  page.setData(next);
}

function onTouchEnd(page, doRefresh) {
  const p = page._pull;
  page._pull = null;
  if (!p || !p.active) { reset(page); return; }
  if (page.data.pullState !== 'ready') { reset(page); return; }

  page.setData({
    pullState: 'loading',
    pullText: '正在更新…',
    pullOffset: THRESHOLD,
    pullOpacity: 1,
  });

  let ret = null;
  try {
    ret = doRefresh ? doRefresh.call(page) : null;
  } catch (err) {
    reset(page);
    return;
  }
  if (ret && typeof ret.finally === 'function') {
    Promise.resolve(ret).catch(() => {}).finally(() => reset(page));
  } else {
    setTimeout(() => reset(page), 900);
  }
}

module.exports = { onPageScroll, onTouchStart, onTouchMove, onTouchEnd, reset };
