// 超级管理员：榜单点赞 / 钓况有用 记录（全站流水）
var contentLike = require('../../utils/contentLike');

function pad2(n) {
  return String(n).padStart(2, '0');
}

// 北京时间 YYYY-MM-DD HH:mm
function formatTime(ms) {
  if (!ms) return '--';
  var d = new Date(Number(ms) + 8 * 3600000);
  if (isNaN(d.getTime())) return '--';
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate())
    + ' ' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
}

function decorate(it) {
  var snap = it.targetSnapshot || {};
  var isLog = it.targetType === 'fishing_log';
  var isComp = it.targetType === 'competition';
  var wasLike = it.event === 'like';
  var name = it.nickName || '微信用户';
  var actionText = isLog
    ? (wasLike ? '标记有用' : '取消有用')
    : (isComp
      ? (wasLike ? '顶了' : '取消顶')
      : (wasLike ? '赞了' : '取消赞'));
  var typeLabel = isLog ? '钓况实录' : (isComp ? '榜单' : '榜单成绩');
  return Object.assign({}, it, {
    timeText: formatTime(it.time),
    actionText: actionText,
    actionClass: wasLike ? 'is-like' : 'is-cancel',
    typeLabel: typeLabel,
    displayName: name,
    avatarText: name.slice(0, 1),
    targetTitle: snap.title || typeLabel,
    targetSub: snap.sub || '',
  });
}

Page({
  data: {
    loading: false,
    loadingMore: false,
    list: [],
    nextCursor: null,
    hasMore: false,
    errorMsg: '',
    typeOptions: [
      { key: '', label: '全部' },
      { key: 'competition', label: '榜单' },
      { key: 'competition_entry', label: '榜单成绩' },
      { key: 'fishing_log', label: '钓况实录' },
    ],
    eventOptions: [
      { key: '', label: '全部行为' },
      { key: 'like', label: '赞 / 顶 / 有用' },
      { key: 'unlike', label: '取消' },
    ],
    dayOptions: [
      { key: 0, label: '全部时间' },
      { key: 7, label: '近 7 天' },
      { key: 30, label: '近 30 天' },
    ],
    type: '',
    event: '',
    days: 0,
    keyword: '',
  },

  onLoad: function () {
    this.reload();
  },

  onPullDownRefresh: function () {
    var that = this;
    this.reload().then(function () {
      wx.stopPullDownRefresh();
    }).catch(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    this.loadMore();
  },

  onRefreshTap: function () {
    this.reload();
  },

  reload: function () {
    this.setData({ loading: true, loadingMore: false, errorMsg: '', list: [], nextCursor: null, hasMore: false });
    return this._fetch(true);
  },

  loadMore: function () {
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore) return;
    this.setData({ loadingMore: true });
    this._fetch(false);
  },

  _fetch: function (reset) {
    var that = this;
    var seq = (this._seq || 0) + 1;
    this._seq = seq;
    var params = { limit: 20 };
    if (this.data.type) params.targetType = this.data.type;
    if (this.data.event) params.event = this.data.event;
    if (this.data.days) params.days = this.data.days;
    if (this.data.keyword) params.keyword = String(this.data.keyword).trim();
    if (!reset && this.data.nextCursor) params.cursor = this.data.nextCursor;
    return contentLike.adminLogs(params).then(function (data) {
      if (seq !== that._seq) return;
      var incoming = (data.list || []).map(decorate);
      var list = reset ? incoming : that.data.list.concat(incoming);
      that.setData({
        list: list,
        nextCursor: data.nextCursor || null,
        hasMore: !!data.nextCursor,
        loading: false,
        loadingMore: false,
      });
    }).catch(function (err) {
      if (seq !== that._seq) return;
      that.setData({
        loading: false,
        loadingMore: false,
        errorMsg: (err && err.message) || '加载失败',
      });
      if (!reset) wx.showToast({ title: (err && err.message) || '加载失败', icon: 'none' });
    });
  },

  onTypeTap: function (e) {
    var key = e.currentTarget.dataset.key || '';
    if (key === this.data.type) return;
    this.setData({ type: key });
    this.reload();
  },

  onEventTap: function (e) {
    var key = e.currentTarget.dataset.key || '';
    if (key === this.data.event) return;
    this.setData({ event: key });
    this.reload();
  },

  onDayTap: function (e) {
    var key = Number(e.currentTarget.dataset.key) || 0;
    if (key === this.data.days) return;
    this.setData({ days: key });
    this.reload();
  },

  onKeywordInput: function (e) {
    this.setData({ keyword: e.detail.value || '' });
  },

  onSearchTap: function () {
    this.setData({ list: [], nextCursor: null, hasMore: false });
    this.reload();
  },

  openTarget: function (e) {
    var ds = (e.currentTarget && e.currentTarget.dataset) || {};
    var type = ds.targettype || '';
    if (!type) return;
    var url = '/pages/admin/like-target?targetType=' + encodeURIComponent(type);
    if (type === 'competition_entry') {
      url += '&competitionId=' + encodeURIComponent(ds.competition || '')
        + '&entryId=' + encodeURIComponent(ds.entry || '');
    } else {
      url += '&targetId=' + encodeURIComponent(ds.target || '');
    }
    wx.navigateTo({ url: url });
  },
});
