// pages/competition/competition.js — 比赛列表
var app = getApp();
var pullRefresh = require('../../utils/pullRefresh');
var perf = require('../../utils/perf');
var { CITY_OPTIONS, ALL_CITY, DEFAULT_CITY, cityKey, inferCity } = require('../../utils/cities');
var contentLike = require('../../utils/contentLike');

var STATUS_MAP = {
  upcoming: { label: '即将开始', color: '#4a90d9' },
  ongoing:  { label: '进行中',   color: '#1a7f5a' },
  finished: { label: '已结束',   color: '#999999' },
};

// 分享/朋友圈封面：临时链接约 2 小时有效，超过 110 分钟不再复用，避免卡片图裂
var coverCache = { url: '', ts: 0 };
var COVER_TTL = 110 * 60 * 1000;

function todayStr() {
  var d = new Date();
  var m = String(d.getMonth() + 1).padStart(2, '0');
  var day = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + m + '-' + day;
}

// 根据起止日期推导状态；结束时间缺失时沿用后台手选状态
function deriveStatus(start, end, fallback) {
  var t = todayStr();
  if (start && t < start) return 'upcoming';
  if (end) return t > end ? 'finished' : 'ongoing';
  // 已开始但未填结束时间：不再显示“即将开始”，其余沿用后台手选状态
  if (start && fallback === 'upcoming') return 'ongoing';
  return fallback || 'ongoing';
}

function formatPeriod(start, end) {
  if (!start) return '时间待定';
  if (!end || end === start) return start;
  return start + ' ~ ' + end;
}

// 列表页排序权重：进行中置顶，其次即将开始，最后已结束
var STATUS_ORDER = { ongoing: 0, upcoming: 1, finished: 2 };

function daysBetween(from, to) {
  var a = new Date(from + 'T00:00:00');
  var b = new Date(to + 'T00:00:00');
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return null;
  return Math.round((b - a) / 86400000);
}

// 时间紧迫感提示：进行中看剩余天数，即将开始看还有几天开赛
function timeHint(status, start, end) {
  var t = todayStr();
  if (status === 'ongoing' && end) {
    var left = daysBetween(t, end);
    if (left == null || left < 0) return '';
    if (left === 0) return '今天结束';
    if (left === 1) return '明天结束';
    return '还剩 ' + left + ' 天';
  }
  if (status === 'upcoming' && start) {
    var wait = daysBetween(t, start);
    if (wait == null || wait < 0) return '';
    if (wait === 0) return '今天开始';
    if (wait === 1) return '明天开始';
    return wait + ' 天后开始';
  }
  return '';
}

Page({
  data: {
    pullVisible: false,
    pullState: 'idle',
    pullOffset: 0,
    pullOpacity: 0,
    pullText: '',
    lowPerf: perf.isLowPerf(),
    competitions: [],
    filtered: [],
    loading: true,
    isAdmin: false,
    filterStatus: 'all',
    heroSub: '钓友记录与荣誉榜',
    counts: { all: 0, ongoing: 0, upcoming: 0, finished: 0 },
    filters: [
      { label: '全部',     value: 'all' },
      { label: '进行中',   value: 'ongoing' },
      { label: '即将开始', value: 'upcoming' },
      { label: '已结束',   value: 'finished' },
    ],
    // 城市维度：默认厦门
    cities: CITY_OPTIONS.concat([ALL_CITY]),
    city: DEFAULT_CITY,
  },

  onLoad: function() {
    // 榜单所有人可转发，用于拉新
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    this.loadCompetitions();
    this.checkPermission();
  },

  onShow: function() {
    this.checkPermission();
    this.loadCompetitions();
  },

  checkPermission: function() {
    var that = this;
    wx.cloud.callFunction({ name: 'checkPermission' }).then(function(res) {
      if (res.result) {
        var permissions = res.result.permissions || {};
        var isAdmin = res.result.isAdmin;
        that.setData({ 
          isAdmin: isAdmin || permissions.canCreateCompetition || false
        });
        app.globalData.isAdmin = isAdmin;
        app.globalData.permissions = res.result.permissions;
      }
    }).catch(function(err) {
      console.error('checkPermission error:', err);
    });
  },

  loadCompetitions: function() {
    var that = this;
    this.setData({ loading: true });
    
    var db = app.globalData.db;
    return db.collection('competitions')
      .orderBy('date', 'desc')
      .limit(50)
      .get()
      .then(function(res) {
        var competitions = res.data.map(function(c) {
          var startDate = c.start_date || c.date || '';
          var endDate = c.end_date || '';
          var derived = deriveStatus(startDate, endDate, c.status);
          var statusInfo = STATUS_MAP[derived] || {};
          // 前三名预览：按钓获长度排序取前三
          var list = (c.entries || []).filter(function(e) { return !e.deleted; });
          var medalIcons = ['🥇', '🥈', '🥉'];
          var podium = list.slice()
            .sort(function(a, b) { return (b.length_cm || 0) - (a.length_cm || 0); })
            .slice(0, 3)
            .map(function(e, i) {
              return {
                rank: i + 1,
                medal: medalIcons[i],
                name: e.player_name || '钓友',
                length: e.length_cm ? e.length_cm + ' cm' : '',
              };
            });
          return {
            _id: c._id,
            name: c.name,
            date: c.date,
            startDate: startDate,
            endDate: endDate,
            periodText: formatPeriod(startDate, endDate),
            derivedStatus: derived,
            location: c.location,
            // 兼容历史数据：没有 city 字段时按地点文本推断，兜底厦门
            city: inferCity(c.city, c.location),
            description: c.description,
            status: c.status,
            entries: c.entries,
            statusLabel: statusInfo.label || c.status,
            statusColor: statusInfo.color || '#999',
            entryCount: list.length,
            podium: podium,
            timeHint: timeHint(derived, startDate, endDate),
            topCount: 0,
            topped: false,
            topBusy: false,
          };
        }).sort(function(a, b) {
          // 进行中 → 即将开始 → 已结束；同状态按开始日期倒序
          var diff = (STATUS_ORDER[a.derivedStatus] || 0) - (STATUS_ORDER[b.derivedStatus] || 0);
          if (diff !== 0) return diff;
          return String(b.startDate).localeCompare(String(a.startDate));
        });

        // 状态数量与摘要统一在 _applyFilter 里按「当前城市」计算
        that.setData({ competitions: competitions });
        that._applyFilter();
        that.setData({ loading: false });
        that._loadTopStates(competitions);
        that._prepareShareCover(competitions);
      })
      .catch(function(err) {
        if (err.errCode === -502005 || (err.message || '').indexOf('not exist') >= 0) {
          console.warn('competitions 集合尚未创建，请在云开发控制台新建');
        } else {
          console.error('加载比赛列表失败', err);
          wx.showToast({ title: '加载失败', icon: 'error' });
        }
        that.setData({ loading: false });
      });
  },

  _applyFilter: function() {
    var competitions = this.data.competitions;
    var city = this.data.city;
    var filterStatus = this.data.filterStatus;

    // 先按城市过滤，再叠加状态筛选
    var inCity = city === ALL_CITY ? competitions : competitions.filter(function(c) {
      return cityKey(c.city) === cityKey(city);
    });
    var filtered = filterStatus === 'all' ? inCity : inCity.filter(function(c) {
      return c.derivedStatus === filterStatus;
    });

    // 状态数量随城市联动，避免点进空列表
    var counts = { all: inCity.length, ongoing: 0, upcoming: 0, finished: 0 };
    inCity.forEach(function(c) {
      counts[c.derivedStatus] = (counts[c.derivedStatus] || 0) + 1;
    });
    var filters = this.data.filters.map(function(f) {
      return { label: f.label, value: f.value, count: counts[f.value] || 0 };
    });
    var cityText = city === ALL_CITY ? '全部城市' : city;
    var heroSub = inCity.length
      ? cityText + ' · 共 ' + inCity.length + ' 个榜单 · ' + (counts.ongoing || 0) + ' 个进行中'
      : cityText + ' · 暂无榜单';

    this.setData({ filtered: filtered, counts: counts, filters: filters, heroSub: heroSub });
  },

  // ===== 榜单「顶」：仅内容认可，不影响比赛排名 =====
  _loadTopStates: function(list) {
    if (!list || !list.length) return;
    var that = this;
    var ids = list.map(function(c) { return c._id; }).filter(Boolean);
    if (!ids.length) return;
    contentLike.fetchOverview({ targetType: 'competition', targetIds: ids }).then(function(res) {
      if (!res) return;
      var counts = res.counts || {};
      var likedMap = {};
      (res.likedIds || []).forEach(function(id) { likedMap[id] = true; });
      var patched = (that.data.competitions || []).map(function(c) {
        return Object.assign({}, c, {
          topCount: Math.max(0, Number(counts[c._id]) || 0),
          topped: !!likedMap[c._id],
        });
      });
      that.setData({ competitions: patched });
      that._applyFilter();
    });
  },

  _applyTopPatch: function(id, patch) {
    var patched = (this.data.competitions || []).map(function(c) {
      return c._id === id ? Object.assign({}, c, patch) : c;
    });
    this.setData({ competitions: patched });
    this._applyFilter();
  },

  onTopTap: function(e) {
    var id = (e.detail && e.detail.id)
      || (e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.id : '');
    if (!id) return;
    var comps = this.data.competitions || [];
    var target = null;
    for (var i = 0; i < comps.length; i++) {
      if (comps[i]._id === id) { target = comps[i]; break; }
    }
    if (!target || target.topBusy) return;
    var prevTopped = !!target.topped;
    var prevCount = Math.max(0, Number(target.topCount) || 0);
    var desired = !!(e.detail && e.detail.liked);
    if (prevTopped === desired) return;
    var optCount = Math.max(0, prevCount + (desired ? 1 : -1));
    this._applyTopPatch(id, { topped: desired, topCount: optCount, topBusy: true });
    var that = this;
    contentLike.setLike({ targetType: 'competition', targetId: id, liked: desired }).then(function(res) {
      that._applyTopPatch(id, {
        topped: !!res.liked,
        topCount: Math.max(0, Number(res.likeCount) || 0),
        topBusy: false,
      });
    }).catch(function(err) {
      that._applyTopPatch(id, { topped: prevTopped, topCount: prevCount, topBusy: false });
      wx.showToast({ title: (err && err.message) || '操作失败，请重试', icon: 'none' });
    });
  },

  // 切换城市
  onCityTap: function(e) {
    var city = e.currentTarget.dataset.city;
    if (city === this.data.city) return;
    this.setData({ city: city });
    this._applyFilter();
  },

  onFilterTap: function(e) {
    var status = e.currentTarget.dataset.status;
    this.setData({ filterStatus: status });
    this._applyFilter();
  },

  // 空状态里的「查看全部」：回到全部筛选
  onResetFilter: function() {
    this.setData({ filterStatus: 'all' });
    this._applyFilter();
  },

  onCompetitionTap: function(e) {
    var id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/competition/competition-detail?id=' + id });
  },

  addCompetition: function() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '仅管理员可创建榜单', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/admin/competition-edit' });
  },

  // 自定义下拉刷新（原生指示器已在 json 中关闭）
  onPageScroll: function(e) { pullRefresh.onPageScroll(this, e); },
  onPullTouchStart: function(e) { pullRefresh.onTouchStart(this, e); },
  onPullTouchMove: function(e) { pullRefresh.onTouchMove(this, e); },
  onPullTouchEnd: function() { pullRefresh.onTouchEnd(this, this.onPullDownRefresh); },

  onPullDownRefresh: function() {
    return Promise.resolve(this.loadCompetitions());
  },

  // 榜单列表页没有单条鱼获详情，这里取第一条带图的上榜记录作为分享封面，
  // cloud:// 需先换成 https 临时链接（分享卡片 / 朋友圈都只认 https）
  _prepareShareCover: function(list) {
    if (coverCache.url && Date.now() - coverCache.ts < COVER_TTL) return;
    var fileId = '';
    for (var i = 0; i < (list || []).length; i++) {
      var entries = list[i].entries || [];
      for (var j = 0; j < entries.length; j++) {
        if (entries[j].deleted) continue;
        var url = entries[j].catch_photo_url || entries[j].photo_url || '';
        if (/^https:\/\//i.test(url)) {
          coverCache.url = url;
          coverCache.ts = Date.now();
          return;
        }
        if (/^cloud:\/\//.test(url)) { fileId = url; break; }
      }
      if (fileId) break;
    }
    if (!fileId) return;
    wx.cloud.getTempFileURL({ fileList: [fileId] }).then(function(res) {
      var f = (res.fileList || [])[0];
      if (f && f.status === 0 && /^https:\/\//i.test(f.tempFileURL || '')) {
        coverCache.url = f.tempFileURL;
        coverCache.ts = Date.now();
      }
    }).catch(function() {});
  },

  _shareImage: function() {
    if (coverCache.url && Date.now() - coverCache.ts < COVER_TTL) return coverCache.url;
    return '';
  },

  // 分享文案：优先用正在打榜的赛事，带上榜首，比通用文案更有传播力
  _shareTitle: function() {
    var list = this.data.competitions || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].derivedStatus === 'ongoing') {
        var title = '🏆 「' + list[i].name + '」正在打榜';
        if (list[i].podium && list[i].podium.length) title += '，榜首 ' + list[i].podium[0].name;
        return title;
      }
    }
    return '🏆 钓鱼榜单 · 看看本期排名';
  },

  onShareAppMessage: function() {
    var payload = {
      title: this._shareTitle(),
      path: '/pages/competition/competition',
    };
    var img = this._shareImage();
    if (img) payload.imageUrl = img;
    return payload;
  },

  // 朋友圈分享必须带图：优先用榜单鱼获图，没有则交给微信截取当前页
  onShareTimeline: function() {
    var payload = {
      title: this._shareTitle(),
    };
    var img = this._shareImage();
    if (img) payload.imageUrl = img;
    return payload;
  },
});
