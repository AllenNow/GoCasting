// pages/fishing-log/fishing-log.js — 钓况实录列表
var pullRefresh = require('../../utils/pullRefresh');
var perf = require('../../utils/perf');
var { isSinglePageMode, isSinglePageError } = require('../../utils/singlePage');
var { CITY_OPTIONS, ALL_CITY, DEFAULT_CITY } = require('../../utils/cities');

var WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function dateText(date) {
  if (!date) return '';
  var d = new Date(date + 'T12:00:00');
  if (isNaN(d.getTime())) return date;
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + WEEK[d.getDay()];
}

Page({
  data: {
    pullVisible: false,
    pullState: 'idle',
    pullOffset: 0,
    pullOpacity: 0,
    pullText: '',
    lowPerf: perf.isLowPerf(),
    logs: [],
    loading: true,
    singlePage: false,
    isAdmin: false,
    // 钓友出没地（近 30 天片区热度）
    hotspots: [],
    activeSpot: '',
    // 城市维度：默认厦门
    cities: CITY_OPTIONS.concat([ALL_CITY]),
    city: DEFAULT_CITY,
    heroSub: '钓友供稿 · 管理员整理，可作出钓参照',
    emptyText: '暂无钓况实录',
    emptySub: '钓友供稿经管理员整理后在此展示',
  },

  onLoad: function() {
    // 单页模式（未打开过小程序的用户点开分享卡片）：云开发不可用，直接展示引导
    if (isSinglePageMode()) {
      this.setData({ singlePage: true, loading: false });
      return;
    }
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
  },

  onShow: function() {
    if (this.data.singlePage) return;
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().init();
    }
    this.loadLogs();
    this.loadHotspots();
  },

  // 钓友出没地：近 30 天按片区聚合，只展示片区名与热度（不含坐标）
  loadHotspots: function() {
    var that = this;
    var payload = { action: 'hotspots', days: 30 };
    if (this.data.city && this.data.city !== ALL_CITY) payload.city = this.data.city;
    return wx.cloud.callFunction({ name: 'fishingLog', data: payload })
      .then(function(res) {
        var r = (res && res.result) || {};
        if (!r.success) return;
        var list = (r.data || []).map(function(it) {
          var name = it.name || '';
          return {
            name: name,
            displayName: /一带$|沿海$/.test(name) ? name : name + '一带',
            heatText: '近 30 天 ' + (it.count || 0) + ' 条',
            metaText: it.avgDistance ? '均距 ' + it.avgDistance + 'm' : '',
          };
        });
        that.setData({ hotspots: list });
      })
      .catch(function(err) {
        console.warn('[fishing-log] 出没地加载失败', err);
      });
  },

  // 点片区：只看该片区，再点一次取消
  onSpotTap: function(e) {
    var name = e.currentTarget.dataset.name || '';
    var next = this.data.activeSpot === name ? '' : name;
    this.setData({ activeSpot: next, logs: [], loading: true });
    this.loadLogs();
  },

  loadLogs: function() {
    var that = this;
    if (!this.data.logs.length) this.setData({ loading: true });
    var payload = { action: 'list', pageSize: 30 };
    if (this.data.city && this.data.city !== ALL_CITY) payload.city = this.data.city;
    if (this.data.activeSpot) payload.place = this.data.activeSpot;
    return wx.cloud.callFunction({
      name: 'fishingLog',
      data: payload,
    }).then(function(res) {
      var result = res.result || {};
      if (!result.success) {
        wx.showToast({ title: result.error || '加载失败', icon: 'none' });
        that.setData({ loading: false });
        return;
      }
      var list = (result.data || []).map(function(item) { return that._toCard(item); });
      var cityText = that.data.city === ALL_CITY ? '全部城市' : that.data.city;
      var scopeText = that.data.activeSpot ? that.data.activeSpot + '一带' : cityText;
      that.setData({
        logs: list,
        loading: false,
        isAdmin: !!result.isAdmin,
        heroSub: list.length
          ? scopeText + ' · 共 ' + list.length + ' 条钓况'
          : '钓友供稿 · 管理员整理，可作出钓参照',
        emptyText: that.data.activeSpot
          ? '该片区暂无钓况实录'
          : (that.data.city === ALL_CITY ? '暂无钓况实录' : cityText + '暂无钓况实录'),
        emptySub: that.data.city === ALL_CITY
          ? '钓友供稿经管理员整理后在此展示'
          : '可切换其他城市看看',
      });
    }).catch(function(err) {
      // 单页模式下云调用必然失败，转为「前往小程序」引导而非报错
      if (isSinglePageError(err)) {
        that.setData({ loading: false, singlePage: true });
        return;
      }
      console.error('[fishing-log] 列表加载失败', err);
      that.setData({ loading: false });
      wx.showToast({ title: '加载失败', icon: 'error' });
    });
  },

  _toCard: function(item) {
    var s = item.summary || {};
    var place = item.place || {};
    var session = item.session || {};
    var bits = [];
    if (s.windDir) bits.push(s.windDir + (s.windSpeed != null ? ' ' + s.windSpeed + 'm/s' : ''));
    if (s.waveMax != null) bits.push('浪 ' + s.waveMax + 'm');
    if (s.waterTemp != null) bits.push('水温 ' + s.waterTemp + '°');

    return {
      _id: item._id,
      dateText: dateText(item.date),
      placeText: [place.city, place.name].filter(Boolean).join(' · ') || '未填写地点',
      tideType: s.tideType || '',
      sessionText: session.start && session.end ? session.start + '–' + session.end : '',
      speciesText: s.species || '—',
      countText: s.count ? s.count + ' 尾' : '',
      distanceText: s.distance != null ? '最远 ' + s.distance + 'm' : '',
      envText: bits.join(' · '),
      isDraft: item.status !== 'published',
      late: !!item.late_import,
      contributor: (item.contributor && item.contributor.authorized && item.contributor.nickname)
        ? item.contributor.nickname
        : '',
    };
  },

  onCardTap: function(e) {
    var id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/fishing-log/fishing-log-detail?id=' + id });
  },

  // 切换城市：清空列表重新拉取
  onCityTap: function(e) {
    var city = e.currentTarget.dataset.city;
    if (city === this.data.city) return;
    this.setData({ city: city, logs: [], loading: true, activeSpot: '' });
    this.loadLogs();
    this.loadHotspots();
  },

  addLog: function() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '仅管理员可录入钓况', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/admin/fishing-log-edit' });
  },

  // 自定义下拉刷新
  onPageScroll: function(e) { pullRefresh.onPageScroll(this, e); },
  onPullTouchStart: function(e) { pullRefresh.onTouchStart(this, e); },
  onPullTouchMove: function(e) { pullRefresh.onTouchMove(this, e); },
  onPullTouchEnd: function() { pullRefresh.onTouchEnd(this, this.onPullDownRefresh); },

  onPullDownRefresh: function() {
    if (this.data.singlePage) return Promise.resolve();
    return Promise.all([this.loadLogs(), this.loadHotspots()]);
  },

  _shareTitle: function() {
    var first = (this.data.logs || [])[0];
    if (!first) return '🎣 钓况实录 · 钓友实战记录';
    var parts = ['🎣 ' + first.placeText];
    if (first.speciesText && first.speciesText !== '—') {
      parts.push(first.speciesText + (first.countText ? ' ' + first.countText : ''));
    }
    if (first.distanceText) parts.push(first.distanceText);
    return parts.join(' · ');
  },

  onShareAppMessage: function() {
    return { title: this._shareTitle(), path: '/pages/fishing-log/fishing-log' };
  },

  onShareTimeline: function() {
    return { title: this._shareTitle() };
  },
});
