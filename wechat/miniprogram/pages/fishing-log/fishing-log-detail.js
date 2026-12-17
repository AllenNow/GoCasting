// pages/fishing-log/fishing-log-detail.js — 钓况实录详情
var chartUtil = require('../../utils/fishingLogChart');
var sunUtil = require('../../utils/sun');
var { isSinglePageMode, isSinglePageError } = require('../../utils/singlePage');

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
    singlePage: false,
    isAdmin: false,
    view: {},
    chart: {},
    sessionBand: null,
    biteBand: null,
  },

  onLoad: function(options) {
    this.id = options.id || '';
    // 单页模式（未打开过小程序的用户点开分享卡片）：云开发不可用，直接展示引导
    if (isSinglePageMode()) {
      this.setData({ singlePage: true, loading: false });
      return;
    }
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
      // 单页模式下云调用必然失败，转为「前往小程序」引导而非报错
      if (isSinglePageError(err)) {
        that.setData({ loading: false, singlePage: true });
        return;
      }
      console.error('[fishing-log-detail] 加载失败', err);
      that.setData({ loading: false, errorMsg: '加载失败，请稍后重试' });
    });
  },

  _render: function(doc, isAdmin) {
    var env = doc.environment || {};
    var session = doc.session || {};
    var bite = doc.bite_window || {};
    var result = doc.result || {};
    var summary = doc.summary || {};
    var place = doc.place || {};
    var chart = chartUtil.buildDayChart(env);

    // 钓点坐标：仅当经纬度都有效时展示地图与导航入口
    var lat = place.lat != null ? Number(place.lat) : null;
    var lon = place.lon != null ? Number(place.lon) : null;
    var hasGeo = lat != null && lon != null
      && isFinite(lat) && isFinite(lon)
      && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

    var sessionBand = chartUtil.bandOf(session.start, session.end);
    var biteBand = (bite.start && bite.end) ? chartUtil.bandOf(bite.start, bite.end) : null;

    // 抛投距离范围（不再展示竿/轮/线组等装备明细）
    var castMin = doc.result && doc.result.cast_min;
    var castMax = doc.result && doc.result.max_distance;
    var distText = '';
    if (castMin && castMax) distText = castMin + '–' + castMax + ' m';
    else if (castMax) distText = '最远 ' + castMax + ' m';
    else if (castMin) distText = '最短 ' + castMin + ' m';

    var gearRows = distText ? [{ label: '抛投距离', value: distText }] : [];

    // 现场图片：鱼获 / 环境全景 / 垂钓位置，缺图自动跳过
    var imgs = doc.images || {};
    var gallery = [
      { key: 'catch', label: '鱼获' },
      { key: 'scene', label: '环境全景' },
      { key: 'spot', label: '垂钓位置' },
    ].map(function(it) {
      return { key: it.key, label: it.label, fileID: imgs[it.key] || '' };
    }).filter(function(it) {
      return !!it.fileID;
    });

    this.setData({
      loading: false,
      isAdmin: !!isAdmin,
      chart: chart,
      sessionBand: sessionBand,
      biteBand: biteBand,
      view: {
        dateText: dateText(doc.date),
        placeText: [place.city, place.name].filter(Boolean).join(' · ') || '未填写地点',
        placeName: place.name || '',
        placeCity: place.city || '',
        hasGeo: hasGeo,
        latitude: hasGeo ? lat : 0,
        longitude: hasGeo ? lon : 0,
        mapMarkers: hasGeo
          ? [{ id: 1, latitude: lat, longitude: lon, width: 28, height: 28 }]
          : [],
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
        images: gallery,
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

  // 打开地图导航（地图卡片或「导航」按钮点击）
  onNavigate: function() {
    var v = this.data.view || {};
    if (!v.hasGeo) return;
    wx.openLocation({
      latitude: v.latitude,
      longitude: v.longitude,
      name: v.placeName || v.placeText || '钓点',
      address: v.placeText || '',
      scale: 16,
      fail: function(err) {
        console.error('[fishing-log-detail] 打开地图失败', err);
        wx.showToast({ title: '打开地图失败', icon: 'none' });
      },
    });
  },

  // 现场图片预览：cloud:// 需先换临时链接，支持左右滑动
  onPreviewImage: function(e) {
    var idx = Number(e.currentTarget.dataset.idx) || 0;
    var list = (this.data.view && this.data.view.images) || [];
    if (!list.length) return;
    wx.cloud.getTempFileURL({
      fileList: list.map(function(it) { return it.fileID; }),
    }).then(function(res) {
      var urls = (res.fileList || []).map(function(f) {
        return f && f.tempFileURL;
      }).filter(Boolean);
      if (!urls.length) {
        wx.showToast({ title: '图片加载失败', icon: 'none' });
        return;
      }
      wx.previewImage({ current: urls[idx] || urls[0], urls: urls });
    }).catch(function() {
      wx.showToast({ title: '图片加载失败', icon: 'none' });
    });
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
    return { title: this._shareTitle(), query: 'id=' + this.id };
  },
});
