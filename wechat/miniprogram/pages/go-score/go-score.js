// pages/go-score/go-score.js — 出钓指数详情（统一数据服务）
const service = require('../../utils/goScoreService');
const perf = require('../../utils/perf');
const pullRefresh = require('../../utils/pullRefresh');

const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];

function fmtTime(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

Page({
  data: {
    lowPerf: perf.isLowPerf(),
    loading: true,
    today: '',
    currentScore: 0,
    scoreLevel: '',
    scoreRangeText: '',
    bestWindowText: '',
    factors: [],
    hourlyScores: [],
    vetoTip: '',
    scoreHourText: '',
    trendTip: '',
    tripPlans: [],
    windows: [],
    trendOpen: false,
    weather: null,
    errorMsg: '',
    updatedAtText: '',
    sourceText: '',
    history: [],
    pullVisible: false,
    pullState: 'idle',
    pullOffset: 0,
    pullOpacity: 0,
    pullText: '',
  },

  onLoad() {
    const now = new Date();
    this.setData({
      today: `${now.getMonth() + 1}月${now.getDate()}日 周${WEEKDAY[now.getDay()]}`,
    });
    this.loadScore();
  },

  // P0：每次回到页面都校验，跨小时/超时自动重取（命中 30 分钟缓存时无网络请求）
  onShow() {
    if (!this.data.today) return;
    const now = new Date();
    this.setData({ today: `${now.getMonth() + 1}月${now.getDate()}日 周${WEEKDAY[now.getDay()]}` });
    this.loadScore();
  },

  onPullDownRefresh() {
    return this.loadScore(true);
  },

  // 自定义下拉刷新（原生指示器已在 json 中关闭）
  onPageScroll(e) { pullRefresh.onPageScroll(this, e); },
  onPullTouchStart(e) { pullRefresh.onTouchStart(this, e); },
  onPullTouchMove(e) { pullRefresh.onTouchMove(this, e); },
  onPullTouchEnd() { pullRefresh.onTouchEnd(this, this.onPullDownRefresh); },

  async loadScore(force) {
    const firstLoad = this.data.loading;
    if (firstLoad) this.setData({ loading: true, errorMsg: '' });

    try {
      const r = await service.getTodayScore({ force: !!force });
      const plans = (r.tripPlans || []).filter(p => p && p.plan);
      const isStation = r.source && String(r.source.tide).indexOf('qweather') === 0;
      const srcTide = isStation ? '验潮站' : '模型推算';
      const srcLoc = r.source && r.source.location === 'default' ? '默认地点' : '当前定位';
      const rg = r.scoreRange;
      const scoreRangeText = rg
        ? (Math.abs(rg.max - rg.min) < 0.05
          ? `${Number(rg.max).toFixed(1)} 分`
          : `${Number(rg.min).toFixed(1)}–${Number(rg.max).toFixed(1)} 分`)
        : '';
      const bw = r.bestWindow || (r.windows && r.windows[0]) || null;
      const bestWindowText = bw
        ? (bw.isAllDay
          ? '全天'
          : `${String(bw.startText || bw.startTime || '').slice(0, 2)}–${String(bw.endText || bw.endTime || '').slice(0, 2)}时`)
        : '';
      this.setData({
        loading: false,
        currentScore: r.score,
        scoreLevel: r.level.label,
        scoreRangeText,
        bestWindowText,
        factors: r.factors,
        hourlyScores: r.hourlyScores,
        scoreHourText: (function(){
          const h = new Date().getHours();
          return '当前时段 ' + String(h).padStart(2, '0') + ':00–' + String((h + 1) % 24).padStart(2, '0') + ':00';
        })(),
        vetoTip: (((r.hourlyScores || [])[0] || {}).vetoes || [])[0] || '',
        trendTip: '',
        tripPlans: plans,
        windows: r.windows || [],
        weather: r.weather,
        updatedAtText: fmtTime(r.updatedAt || Date.now()),
        sourceText: `${srcTide} · ${srcLoc}`,
        errorMsg: r.errorMsg || (isStation ? '' : '当前为模型推算潮汐，仅供参考'),
        history: service.getHistory().slice(-7).map(h => ({
          date: h.date,
          score: h.score,
          label: String(h.date || '').slice(5),
        })),
      });
    } catch (e) {
      this.setData({
        loading: false,
        errorMsg: '评分计算失败，请下拉刷新重试',
      });
    }
  },

  onTrendTap(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const row = this.data.hourlyScores[idx];
    if (!row) return;
    this.setData({ trendTip: `${row.hour} ${row.main || ''} · ${row.score} 分` });
  },

  // 逐小时趋势默认收起，避免抢走「行程 + 窗口」的决策主线
  toggleTrend() {
    this.setData({ trendOpen: !this.data.trendOpen });
  },

  onShareAppMessage() {
    const { currentScore, scoreLevel, today } = this.data;
    return {
      title: `今天出钓指数 ${currentScore} 分 — ${scoreLevel}！${today}`,
      path: '/pages/go-score/go-score',
    };
  },
});
