// 天光与黄金档：日出日落弧线 + 黄金档 + 月升月落 + 出钓指数
Component({
  properties: {
    // today=今天；forecast=查看未来某日（无当前太阳位置）
    mode: { type: String, value: 'today' },
    daylight: { type: Object, value: null },
    astroAgeText: { type: String, value: '--' },
    moonTimes: { type: Object, value: null },
    minutelyText: { type: String, value: '' },
    minutelyHasRain: { type: Boolean, value: false },
    goldenActive: { type: String, value: '' },
  },

  methods: {
    onGoldenTap(e) {
      const key = e.currentTarget.dataset.key;
      if (!key) return;
      this.triggerEvent('goldentap', { key });
    },
  },
});
