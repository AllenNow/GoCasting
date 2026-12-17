// pages/competition/competition.js — 比赛列表
var app = getApp();
var pullRefresh = require('../../utils/pullRefresh');
var perf = require('../../utils/perf');

var STATUS_MAP = {
  upcoming: { label: '即将开始', color: '#4a90d9' },
  ongoing:  { label: '进行中',   color: '#1a7f5a' },
  finished: { label: '已结束',   color: '#999999' },
};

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
  },

  onLoad: function() {
    // 榜单所有人可转发，用于拉新
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    this.loadCompetitions();
    this.checkPermission();
  },

  onShow: function() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().init();
    }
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
            description: c.description,
            status: c.status,
            entries: c.entries,
            statusLabel: statusInfo.label || c.status,
            statusColor: statusInfo.color || '#999',
            entryCount: list.length,
            podium: podium,
            timeHint: timeHint(derived, startDate, endDate),
          };
        }).sort(function(a, b) {
          // 进行中 → 即将开始 → 已结束；同状态按开始日期倒序
          var diff = (STATUS_ORDER[a.derivedStatus] || 0) - (STATUS_ORDER[b.derivedStatus] || 0);
          if (diff !== 0) return diff;
          return String(b.startDate).localeCompare(String(a.startDate));
        });

        // 顶部摘要 + 各状态数量（筛选标签直接显示，避免用户点进空列表）
        var counts = { all: competitions.length, ongoing: 0, upcoming: 0, finished: 0 };
        competitions.forEach(function(c) {
          counts[c.derivedStatus] = (counts[c.derivedStatus] || 0) + 1;
        });
        var filters = that.data.filters.map(function(f) {
          return { label: f.label, value: f.value, count: counts[f.value] || 0 };
        });
        var heroSub = competitions.length
          ? '共 ' + competitions.length + ' 个榜单 · ' + (counts.ongoing || 0) + ' 个进行中'
          : '钓友记录与荣誉榜';

        that.setData({
          competitions: competitions,
          counts: counts,
          filters: filters,
          heroSub: heroSub,
        });
        that._applyFilter();
        that.setData({ loading: false });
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
    var filterStatus = this.data.filterStatus;
    var filtered;
    
    if (filterStatus === 'all') {
      filtered = competitions;
    } else {
      filtered = competitions.filter(function(c) {
        return c.derivedStatus === filterStatus;
      });
    }
    this.setData({ filtered: filtered });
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
    return {
      title: this._shareTitle(),
      path: '/pages/competition/competition',
    };
  },

  onShareTimeline: function() {
    return {
      title: this._shareTitle(),
    };
  },
});
