// pages/fishing-log/fishing-log-detail.js — 钓况实录详情
var chartUtil = require('../../utils/fishingLogChart');
var sunUtil = require('../../utils/sun');
var { isSinglePageMode, isSinglePageError } = require('../../utils/singlePage');
var contentLike = require('../../utils/contentLike');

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
    single: { title: '', meta: '' },
    isAdmin: false,
    isSuperAdmin: false,
    usefulCount: 0,
    usefulLiked: false,
    usefulBusy: false,
    view: {},
    chart: {},
    sessionBand: null,
    biteBand: null,
  },

  onLoad: function(options) {
    this.id = (options && options.id) || '';
    // 单页模式（未打开过小程序的用户点开分享卡片/朋友圈）：云开发不可用，
    // 只能用分享时带过来的参数渲染摘要
    if (isSinglePageMode()) {
      this.setData({
        singlePage: true,
        loading: false,
        single: this._singleFromQuery(options),
      });
      return;
    }
    // 朋友圈分享只支持右上角菜单触发，这里同时开启两个菜单项
    this._timelineReady = this._supportTimeline();
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    if (!this.id) {
      this.setData({ loading: false, errorMsg: '缺少钓况 ID' });
      return;
    }
    this.load();
  },

  // 朋友圈分享需要基础库 2.11.3+
  _supportTimeline: function() {
    try {
      var sdk = (wx.getAppBaseInfo ? wx.getAppBaseInfo().SDKVersion : wx.getSystemInfoSync().SDKVersion) || '';
      var p = sdk.split('.').map(function(n) { return parseInt(n, 10) || 0; });
      if (p[0] > 2) return true;
      if (p[0] < 2) return false;
      if (p[1] > 11) return true;
      if (p[1] < 11) return false;
      return p[2] >= 3;
    } catch (e) {
      return false;
    }
  },

  // 单页模式的参数摘要：p=地点 d=日期 s=鱼种与数量
  _singleFromQuery: function(options) {
    var o = options || {};
    var dec = function(v) {
      if (!v) return '';
      try { return decodeURIComponent(v); } catch (e) { return String(v); }
    };
    var p = dec(o.p);
    var d = dec(o.d);
    var s = dec(o.s);
    return {
      title: [p, s].filter(Boolean).join(' · ') || '钓况实录',
      meta: [d, s].filter(Boolean).join(' · '),
    };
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
      that._render(result.data, result.isAdmin, result.hotspot, result.isSuperAdmin);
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

  _render: function(doc, isAdmin, hotspot, isSuperAdmin) {
    var env = doc.environment || {};
    var session = doc.session || {};
    var bite = doc.bite_window || {};
    var result = doc.result || {};
    var summary = doc.summary || {};
    var place = doc.place || {};
    var chart = chartUtil.buildDayChart(env);

    // 定位：经纬度都有效时提供地图查看与导航入口
    var lat = place.lat != null ? Number(place.lat) : null;
    var lon = place.lon != null ? Number(place.lon) : null;
    var hasGeo = lat != null && lon != null
      && isFinite(lat) && isFinite(lon)
      && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

    // 出没地：片区文字 + 热度；同时在有坐标时提供定位入口
    var areaText = '';
    if (place.name) {
      areaText = /一带$|沿海$/.test(place.name) ? place.name : place.name + '一带';
    } else if (place.city) {
      areaText = place.city + '沿海';
    }
    var spotHeatText = (hotspot && hotspot.count)
      ? '近 ' + (hotspot.days || 30) + ' 天 ' + hotspot.count + ' 条钓况'
      : '';

    var sessionBand = chartUtil.bandOf(session.start, session.end);
    var biteBand = (bite.start && bite.end) ? chartUtil.bandOf(bite.start, bite.end) : null;

    // 抛投距离范围（不再展示竿/轮/线组等装备明细）
    var castMin = doc.result && doc.result.cast_min;
    var castMax = doc.result && doc.result.max_distance;
    var distText = '';
    if (castMin && castMax) distText = castMin + '–' + castMax + ' m';
    else if (castMax) distText = castMax + ' m';
    else if (castMin) distText = castMin + ' m';
    var headDistText = '';
    if (castMin && castMax) headDistText = '抛投 ' + castMin + '–' + castMax + ' m';
    else if (castMax) headDistText = '最远 ' + castMax + ' m';
    else if (castMin) headDistText = '最近 ' + castMin + ' m';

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
      isSuperAdmin: !!isSuperAdmin,
      chart: chart,
      sessionBand: sessionBand,
      biteBand: biteBand,
      view: {
        dateText: dateText(doc.date),
        placeText: [place.city, place.name].filter(Boolean).join(' · ') || '未填写地点',
        placeName: place.name || '',
        placeCity: place.city || '',
        // 出没地：片区文字 + 热度
        areaText: areaText,
        spotHeatText: spotHeatText,
        hasGeo: hasGeo,
        latitude: hasGeo ? lat : 0,
        longitude: hasGeo ? lon : 0,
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
        maxSizeText: result.max_size != null && Number(result.max_size) > 0 ? result.max_size + ' cm' : '',
        distanceText: result.max_distance != null ? result.max_distance + ' m' : '',
        headDistanceText: headDistText,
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
    this._prepareShareImage(gallery);
    this._loadUsefulState();
  },

  // 单条钓况「有用」状态
  _loadUsefulState: function() {
    if (!this.id) return;
    var that = this;
    contentLike.fetchOverview({ targetType: 'fishing_log', targetIds: [this.id] }).then(function(res) {
      if (!res) return;
      var count = Math.max(0, Number((res.counts || {})[that.id]) || 0);
      var liked = (res.likedIds || []).indexOf(that.id) >= 0;
      that.setData({ usefulCount: count, usefulLiked: liked });
    });
  },

  onUsefulTap: function(e) {
    if (this.data.usefulBusy) return;
    var desired = !!(e.detail && e.detail.liked);
    var prevLiked = !!this.data.usefulLiked;
    var prevCount = Math.max(0, Number(this.data.usefulCount) || 0);
    if (prevLiked === desired) return;
    var optCount = Math.max(0, prevCount + (desired ? 1 : -1));
    var that = this;
    this.setData({ usefulLiked: desired, usefulCount: optCount, usefulBusy: true });
    contentLike.setLike({
      targetType: 'fishing_log',
      targetId: this.id,
      liked: desired,
    }).then(function(res) {
      that.setData({
        usefulLiked: !!res.liked,
        usefulCount: Math.max(0, Number(res.likeCount) || 0),
        usefulBusy: false,
      });
    }).catch(function(err) {
      that.setData({ usefulLiked: prevLiked, usefulCount: prevCount, usefulBusy: false });
      wx.showToast({ title: (err && err.message) || '操作失败，请重试', icon: 'none' });
    });
  },

  onAdminUsefulRecords: function() {
    if (!this.id || !this.data.isSuperAdmin) return;
    wx.navigateTo({
      url: '/pages/admin/like-target?targetType=fishing_log&targetId=' + encodeURIComponent(this.id),
    });
  },

  onEdit: function() {
    wx.navigateTo({ url: '/pages/admin/fishing-log-edit?id=' + this.id });
  },

  // 定位：打开微信内置地图，可直接查看位置并导航
  onNavigate: function() {
    var v = this.data.view || {};
    if (!v.hasGeo) return;
    wx.openLocation({
      latitude: v.latitude,
      longitude: v.longitude,
      name: v.placeName || v.areaText || '钓点位置',
      address: v.placeText || '',
      scale: 15,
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
    if (v.headDistanceText) parts.push(v.headDistanceText);
    else if (v.distanceText) parts.push(v.distanceText);
    return parts.join(' · ');
  },

  // 朋友圈卡片图：用首张鱼获照的 https 临时链接（fileID 不支持直接作为分享图）
  _prepareShareImage: function(images) {
    var that = this;
    var first = (images || [])[0];
    if (!first || !first.fileID) return;
    var fid = first.fileID;
    if (fid.indexOf('cloud://') !== 0) {
      that._shareImage = fid;
      return;
    }
    wx.cloud.getTempFileURL({ fileList: [fid] }).then(function(res) {
      var f = (res.fileList || [])[0];
      if (f && f.tempFileURL) that._shareImage = f.tempFileURL;
    }).catch(function() {});
  },

  // 微信限制：朋友圈分享只能由右上角菜单触发，按钮只能做引导
  onTimelineShareTap: function() {
    if (!this._timelineReady) {
      wx.showModal({
        title: '当前微信版本不支持',
        content: '分享到朋友圈需要微信 7.0.9 及以上版本，请升级微信后再试。',
        showCancel: false,
        confirmText: '知道了',
      });
      return;
    }
    wx.showModal({
      title: '分享到朋友圈',
      content: '微信不支持按钮直接唤起朋友圈分享。请点击右上角「···」，选择「分享到朋友圈」。',
      showCancel: false,
      confirmText: '知道了',
    });
  },

  onShareAppMessage: function() {
    var payload = {
      title: this._shareTitle(),
      path: '/pages/fishing-log/fishing-log-detail?id=' + this.id,
    };
    if (this._shareImage) payload.imageUrl = this._shareImage;
    return payload;
  },

  onShareTimeline: function() {
    var v = this.data.view || {};
    var q = 'id=' + this.id;
    // 朋友圈打开是单页模式，云开发不可用，摘要靠参数带过去
    if (v.placeText) q += '&p=' + encodeURIComponent(v.placeText);
    if (v.dateText) q += '&d=' + encodeURIComponent(v.dateText);
    if (v.species && v.species !== '—') {
      q += '&s=' + encodeURIComponent(v.species + (v.countText ? ' ' + v.countText : ''));
    }
    var payload = { title: this._shareTitle(), query: q };
    if (this._shareImage) payload.imageUrl = this._shareImage;
    return payload;
  },
});
