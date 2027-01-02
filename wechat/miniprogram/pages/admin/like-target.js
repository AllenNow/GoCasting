// 超级管理员：某一条榜单成绩 / 某一个钓况实录 的点赞（有用）名单
var contentLike = require('../../utils/contentLike');

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatTime(ms) {
  if (!ms) return '--';
  var d = new Date(Number(ms) + 8 * 3600000);
  if (isNaN(d.getTime())) return '--';
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate())
    + ' ' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
}

function dec(v) {
  if (!v) return '';
  try { return decodeURIComponent(v); } catch (e) { return String(v); }
}

function decorate(it, type) {
  var name = it.nickName || '微信用户';
  var activeLabel = type === 'fishing_log' ? '有用中' : (type === 'competition' ? '已顶' : '点赞中');
  return Object.assign({}, it, {
    displayName: name,
    avatarText: name.slice(0, 1),
    showOpenid: false,
    likedAtText: formatTime(it.likedAt),
    cancelledAtText: it.cancelledAt ? formatTime(it.cancelledAt) : '',
    statusText: it.active ? activeLabel : '已取消',
    statusClass: it.active ? 'is-active' : 'is-cancelled',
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
    isFishing: false,
    isCompetition: false,
    typeLabel: '榜单成绩',
    actionNoun: '点赞',
    noteText: '',
    emptyActiveText: '',
    tabs: [],
    tab: 'active',
    targetSnapshot: null,
    activeCount: 0,
    cancelledCount: 0,
  },

  onLoad: function (options) {
    var type = dec(options && options.targetType);
    var isFishing = type === 'fishing_log';
    var isCompetition = type === 'competition';
    this._target = {
      targetType: type,
      competitionId: dec(options && options.competitionId),
      entryId: dec(options && options.entryId),
      targetId: dec(options && options.targetId),
    };
    var typeLabel = isFishing ? '钓况实录' : (isCompetition ? '榜单' : '榜单成绩');
    var actionNoun = isFishing ? '有用' : (isCompetition ? '顶' : '点赞');
    var activeTab = isFishing ? '有用中' : (isCompetition ? '已顶' : '点赞中');
    var noteText = isFishing
      ? '「有用」仅代表钓况有参考价值，不影响任何排名。'
      : (isCompetition ? '「顶」仅代表钓友支持，不影响比赛名次。' : '「赞」仅代表钓友认可，不影响比赛名次。');
    var emptyActiveText = isFishing
      ? '暂无用户标记有用'
      : (isCompetition ? '暂无用户顶过' : '暂无用户点赞');
    this.setData({
      isFishing: isFishing,
      isCompetition: isCompetition,
      typeLabel: typeLabel,
      actionNoun: actionNoun,
      noteText: noteText,
      emptyActiveText: emptyActiveText,
      tabs: [
        { key: 'active', label: activeTab },
        { key: 'cancelled', label: '已取消' },
        { key: 'all', label: '全部' },
      ],
      tab: 'active',
    });
    wx.setNavigationBarTitle({
      title: isFishing ? '有用记录' : (isCompetition ? '顶记录' : '点赞明细'),
    });
    this.reload();
  },

  onPullDownRefresh: function () {
    this.reload().then(function () {
      wx.stopPullDownRefresh();
    }).catch(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    this.loadMore();
  },

  onReloadTap: function () {
    this.reload();
  },

  reload: function () {
    this.setData({
      loading: true,
      loadingMore: false,
      errorMsg: '',
      list: [],
      nextCursor: null,
      hasMore: false,
    });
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
    var target = this._target || {};
    var params = {
      targetType: target.targetType,
      competitionId: target.competitionId,
      entryId: target.entryId,
      targetId: target.targetId,
      status: this.data.tab,
      limit: 20,
    };
    if (!reset && this.data.nextCursor) params.cursor = this.data.nextCursor;
    return contentLike.adminTargetLikes(params).then(function (data) {
      if (seq !== that._seq) return;
      var type = target.targetType;
      var incoming = (data.list || []).map(function (it) { return decorate(it, type); });
      var list = reset ? incoming : that.data.list.concat(incoming);
      that.setData({
        targetSnapshot: data.targetSnapshot || (reset ? null : that.data.targetSnapshot),
        activeCount: Math.max(0, Number(data.activeCount) || 0),
        cancelledCount: Math.max(0, Number(data.cancelledCount) || 0),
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

  onTabTap: function (e) {
    var key = e.currentTarget.dataset.key || 'active';
    if (key === this.data.tab) return;
    this.setData({ tab: key });
    this.reload();
  },

  toggleOpenid: function (e) {
    var idx = Number(e.currentTarget.dataset.idx);
    if (isNaN(idx) || !this.data.list[idx]) return;
    var patch = {};
    patch['list[' + idx + '].showOpenid'] = !this.data.list[idx].showOpenid;
    this.setData(patch);
  },
});
