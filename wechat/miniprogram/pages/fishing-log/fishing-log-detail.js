// pages/fishing-log/fishing-log-detail.js — 钓况实录详情
var chartUtil = require('../../utils/fishingLogChart');
var sunUtil = require('../../utils/sun');

var WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function dateText(date) {
  if (!date) return '';
  var d = new Date(date + 'T12:00:00');
  if (isNaN(d.getTime())) return date;
  return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + WEEK[d.getDay()];
}

Page({
  data: {
    loading: true,
    errorMsg: '',
    isAdmin: false,
    view: {},
    chart: {},
    sessionBand: null,
    biteBand: null,
  },

  onLoad: function(options) {
    this.id = options.id || '';
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    if (!this.id) {
      this.setData({ loading: false, errorMsg: '缺少钓况 ID' });
      return;
    }
    this.load();
  },

  load: function() {
    var that = this;
    this.setData({ loading: true, errorMsg: '' });
    wx.cloud.callFunction({
      name: 'fishingLog',
      data: { action: 'detail', id: this.id },
    }).then(function(res) {
      var result = res.result || {};
      if (!result.success || !result.data) {
        that.setData({ loading: false, errorMsg: result.error || '钓况不存在' });
        return;
      }
      that._render(result.data, result.isAdmin);
    }).catch(function(err) {
      console.error('[fishing-log-detail] 加载失败', err);
      that.setData({ loading: false, errorMsg: '加载失败，请稍后重试' });
    });
  },

  _render: function(doc, isAdmin) {
    var env = doc.environment || {};
    var session = doc.session || {};
    var bite = doc.bite_window || {};
    var gear = doc.gear || {};
    var result = doc.result || {};
    var summary = doc.summary || {};
    var place = doc.place || {};
    var chart = chartUtil.buildDayChart(env);

    var sessionBand = chartUtil.bandOf(session.start, session.end);
    var biteBand = (bite.start && bite.end) ? chartUtil.bandOf(bite.start, bite.end) : null;

    var gearRows = [
      { label: '鱼竿', value: gear.rod },
      { label: '渔轮', value: gear.reel },
      { label: '线组', value: gear.line },
      { label: '铅重', value: gear.lead },
      { label: '抛投', value: gear.cast_style },
    ].filter(function(r) { return !!r.value; });

    this.setData({
      loading: false,
      isAdmin: !!isAdmin,
      chart: chart,
      sessionBand: sessionBand,
      biteBand: biteBand,
      view: {
        dateText: dateText(doc.date),
        placeText: [place.city, place.name].filter(Boolean).join(' · ') || '未填写地点',
        sessionText: session.start && session.end
          ? session.start + '–' + session.end + (sessionBand ? '（' + sunUtil.durationText(sessionBand.minutes) + '）' : '')
          : '',
        biteText: bite.start && bite.end ? bite.start + '–' + bite.end : '',
        tideType: summary.tideType || '',
        waveText: summary.waveMax != null ? summary.waveMax + ' m' : '--',
        waterTempText: summary.waterTemp != null ? summary.waterTemp + ' °C' : '--',
        windText: summary.windDir
          ? summary.windDir + (summary.windSpeed != null ? ' ' + summary.windSpeed + ' m/s' : '')
          : '--',
        airTempText: summary.airTemp != null ? summary.airTemp + ' °C' : '--',
        sunText: (summary.sunrise || '--:--') + ' / ' + (summary.sunset || '--:--'),
        species: result.species || '—',
        countText: result.count ? result.count + ' 尾' : '',
        maxSizeText: result.max_size != null ? result.max_size + ' cm' : '',
        distanceText: result.max_distance != null ? result.max_distance + ' m' : '',
        gearRows: gearRows,
        copyPoints: doc.copy_points || [],
        note: doc.note || '',
        contributor: doc.contributor || {},
        isDraft: doc.status !== 'published',
        late: !!doc.late_import,
        tideSource: env.tideSource || '',
      },
    });
  },

  onEdit: function() {
    wx.navigateTo({ url: '/pages/admin/fishing-log-edit?id=' + this.id });
  },

  _shareTitle: function() {
    var v = this.data.view || {};
    var parts = ['🎣 钓况实录'];
    if (v.placeText) parts.push(v.placeText);
    if (v.species && v.species !== '—') parts.push(v.species + (v.countText ? ' ' + v.countText : ''));
    if (v.distanceText) parts.push('最远 ' + v.distanceText);
    return parts.join(' · ');
  },

  onShareAppMessage: function() {
    return {
      title: this._shareTitle(),
      path: '/pages/fishing-log/fishing-log-detail?id=' + this.id,
    };
  },

  onShareTimeline: function() {
    return { title: this._shareTitle() };
  },
});
