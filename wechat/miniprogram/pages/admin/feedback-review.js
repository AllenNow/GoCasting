// pages/admin/feedback-review.js — 榜单数据反馈审核（赛事管理员 / 超管）
var app = getApp();

var REASON_LABELS = {
  wrong_length: '长度/重量有误',
  wrong_player: '钓手信息有误',
  wrong_photo: '鱼获图不对',
  duplicate: '重复记录',
  other: '其他问题',
};

function pad(n) {
  return n < 10 ? '0' + n : '' + n;
}

function formatTime(ts) {
  if (!ts) return '';
  var d = new Date(ts);
  return (d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

Page({
  data: {
    loading: true,
    tab: 'pending',
    list: [],
    role: 'viewer',
    pendingCount: 0,
  },

  onLoad: function() {
    this._checkRole();
  },

  onShow: function() {
    if (this._allowed) this.loadList();
  },

  _checkRole: function() {
    var that = this;
    wx.cloud.callFunction({ name: 'checkPermission' })
      .then(function(res) {
        var result = (res && res.result) || {};
        var role = result.role || 'viewer';
        if (role === 'super_admin' || role === 'competition_admin') {
          that._allowed = true;
          that.setData({ role: role });
          that.loadList();
        } else {
          wx.showToast({ title: '仅赛事管理员可审核', icon: 'none' });
          setTimeout(function() { wx.navigateBack(); }, 800);
        }
      })
      .catch(function() {
        wx.showToast({ title: '权限校验失败', icon: 'none' });
        setTimeout(function() { wx.navigateBack(); }, 800);
      });
  },

  loadList: function() {
    var that = this;
    this.setData({ loading: true });
    wx.cloud.callFunction({
      name: 'competitionFeedback',
      data: { action: 'list', status: this.data.tab },
    }).then(function(res) {
      var r = (res && res.result) || {};
      if (!r.success) {
        wx.showToast({ title: r.error || '加载失败', icon: 'none' });
        that.setData({ loading: false });
        return;
      }
      var list = (r.list || []).map(function(item) {
        return {
          _id: item._id,
          competition_id: item.competition_id,
          competition_name: item.competition_name || '未命名榜单',
          entry_player_name: item.entry_player_name || '未知钓友',
          entry_length_cm: item.entry_length_cm,
          reasonLabel: REASON_LABELS[item.reason_type] || '其他问题',
          reason_text: item.reason_text || '',
          status: item.status,
          createdText: formatTime(item.created_at),
          reviewNote: item.review_note || '',
          reviewedText: formatTime(item.reviewed_at),
        };
      });
      that.setData({
        list: list,
        loading: false,
        pendingCount: that.data.tab === 'pending' ? list.length : that.data.pendingCount,
      });
    }).catch(function(err) {
      console.error('加载反馈失败', err);
      wx.showToast({ title: '加载失败', icon: 'none' });
      that.setData({ loading: false });
    });
  },

  switchTab: function(e) {
    var tab = e.currentTarget.dataset.tab;
    if (tab === this.data.tab) return;
    this.setData({ tab: tab, list: [] });
    this.loadList();
  },

  // 审核：approved = 属实待改，rejected = 驳回
  review: function(e) {
    var that = this;
    var id = e.currentTarget.dataset.id;
    var result = e.currentTarget.dataset.result;
    if (!id) return;

    wx.showModal({
      title: result === 'approved' ? '标记为属实' : '驳回该反馈',
      content: result === 'approved'
        ? '标记后请前往榜单编辑修正数据，用户不会收到通知。'
        : '确认这条反馈不需要处理？',
      confirmText: result === 'approved' ? '属实' : '驳回',
      confirmColor: result === 'approved' ? '#1a7f5a' : '#e85555',
      success: function(res) {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中', mask: true });
        wx.cloud.callFunction({
          name: 'competitionFeedback',
          data: { action: 'review', id: id, result: result },
        }).then(function(r) {
          wx.hideLoading();
          var rr = (r && r.result) || {};
          if (!rr.success) {
            wx.showToast({ title: rr.error || '操作失败', icon: 'none' });
            return;
          }
          wx.showToast({ title: '已处理', icon: 'success' });
          that.loadList();
        }).catch(function(err) {
          console.error('审核失败', err);
          wx.hideLoading();
          wx.showToast({ title: '操作失败', icon: 'none' });
        });
      },
    });
  },

  // 直接跳到对应榜单，方便核实后修改
  goCompetition: function(e) {
    var id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/competition/competition-detail?id=' + id });
  },
});
