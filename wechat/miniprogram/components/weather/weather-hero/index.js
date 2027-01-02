// 顶部实况卡：地点 / 潮汐状态 / 四格数据 / 今日洞察
// 数据全部由页面传入，交互仅向上抛出事件

const SkyScene = require('../../../utils/skyScene');

Component({
  // 具名 slot（页面把潮汐波形注入到卡片内部）必须在构造器里开启，写在 index.json 里不生效
  options: {
    multipleSlots: true,
  },
  properties: {
    // today=今天实况；forecast=查看未来某日（实时指标改为当日概览）
    mode: { type: String, value: 'today' },
    daySummary: { type: Object, value: null },
    weather: { type: Object, value: null },
    nearbyTip: { type: Object, value: null },
    currentData: { type: Object, value: null },
    seaLevelDatum: { type: String, value: 'msl' },
    nextTide: { type: Object, value: null },
    weatherAgeText: { type: String, value: '--' },
    marineAgeText: { type: String, value: '--' },
    updateAgeText: { type: String, value: '--' },
    refreshingFast: { type: Boolean, value: false },
    refreshingMarine: { type: Boolean, value: false },
    marineLoaded: { type: Boolean, value: false },
    moonInfo: { type: Object, value: null },
    moonTimes: { type: Object, value: null },
    tideTypeInfo: { type: Object, value: null },
    tideRange: { type: null, value: null },
    pressureNow: { type: null, value: null },
    pressureTrend: { type: String, value: '' },
    gangHaiScore: { type: Number, value: 0 },
    tideConfidence: { type: Object, value: null },
    tideMeta: { type: Object, value: null },
    daylight: { type: Object, value: null },
    // 四格指标：{ wave, waveNote, sst, sstNote, wind, windNote, score, scoreNote }
    metrics: { type: Object, value: null },
    // 出钓等级文案（条件较好 / 一般 / 偏弱），与 metrics.score 搭配成一句结论
    scoreLabel: { type: String, value: '' },
  },

  data: {
    skyDebug: false,
    skyDebugLabel: '动画:自动',
  },

  observers: {
    'mode, weather, daySummary, daylight, moonTimes'() {
      if (!this._scene) return;
      // 天气、日出日落或月出月落变化时，需要同步重算昼夜与月亮状态
      this._scene.refreshIfChanged();
      this._updateDebugLabel();
    },
  },

  lifetimes: {
    detached() {
      if (this._skyIO) { this._skyIO.disconnect(); this._skyIO = null; }
      if (this._scene) this._scene.destroy();
    },
  },

  pageLifetimes: {
    hide() { if (this._scene) this._scene.pause(); },
    show() { if (this._scene) this._scene.resume(); },
  },

  ready() {
    // 全屏天气动画（雨 / 雷雨 / 雪 / 云雾 / 晴昼 / 晴夜）
    this._scene = new SkyScene(this, {
      selector: '#heroSkyCanvas',
      // 今天用实况天气，其它日期用该日天气描述；没有天气记录时不播放天气动画
      getDesc: () => {
        if (this.data.mode === 'today') {
          return (this.data.weather && this.data.weather.desc) || '';
        }
        const s = this.data.daySummary || {};
        return (s.wxDesc && s.wxDesc !== '--') ? s.wxDesc : '';
      },
      getSun: () => {
        const dl = this.data.daylight || {};
        return { rise: dl.sunrise, set: dl.sunset };
      },
      getMoon: () => {
        // 月升月落只有今天的数据，其它日期不显示月亮
        if (this.data.mode !== 'today') return {};
        const mt = this.data.moonTimes || {};
        return { rise: mt.rise, set: mt.set };
      },
      onChange: () => this._updateDebugLabel(),
    });
    // 仅在开发者工具（develop）显示调试开关，体验版 / 预览 / 正式版一律隐藏
    try {
      const info = wx.getAccountInfoSync();
      const env = info && info.miniProgram ? info.miniProgram.envVersion : '';
      if (env === 'develop') {
        this.setData({ skyDebug: true });
        this._updateDebugLabel();
      }
    } catch (e) { /* 忽略 */ }
    this._scene.init();
    // 实况卡滚出视口后暂停 Canvas，减少后台绘制
    try {
      this._skyIO = this.createIntersectionObserver({ thresholds: [0] });
      this._skyIO.relativeToViewport().observe('.hero-card', (res) => {
        if (this._scene) this._scene.setVisible(res.intersectionRatio > 0);
      });
    } catch (e) { /* 低版本基础库忽略 */ }
  },

  methods: {
    // 调试开关文案：动画模式 + 当前昼夜状态
    _updateDebugLabel() {
      if (!this._scene || !this.data.skyDebug) return;
      this.setData({ skyDebugLabel: this._scene.label() });
    },

    // 调试：点击循环切换 自动 → 雨 → 雷雨 → 雪 → 云雾 → 晴
    onCycleSky() {
      if (!this._scene) return;
      this._scene.cycleMode();
      this._updateDebugLabel();
      wx.showToast({ title: this._scene.label(), icon: 'none', duration: 900 });
    },

    // 调试：长按强制夜/昼（自动 → 强制夜 → 强制昼 → 自动）
    onToggleSkyNight() {
      if (!this._scene) return;
      this._scene.toggleNight();
      this._updateDebugLabel();
      const f = this._scene.forceNight;
      wx.showToast({
        title: f === true ? '强制夜间' : f === false ? '强制白天' : '跟随时间',
        icon: 'none',
        duration: 900,
      });
    },

    onRefreshFast() { this.triggerEvent('refreshfast'); },
    onOpenDetail() { this.triggerEvent('opendetail'); },
    onRefreshMarine() { this.triggerEvent('refreshmarine'); },
    onTapScore() { this.triggerEvent('tapscore'); },
    onTapOcean() { this.triggerEvent('tapocean'); },
    onTapGanhai() { this.triggerEvent('tapganhai'); },
    onTapMetric(e) {
      this.triggerEvent('tapmetric', { key: (e.currentTarget.dataset || {}).key });
    },
  },
});
