// 管理员菜单：统一收纳原「我的」页散落的管理员功能入口
Page({
  data: {
    role: 'viewer', // 'super_admin' | 'competition_admin' | 'viewer'
    pendingCount: 0, // 待审核权限申请（超管）
    feedbackCount: 0, // 待处理数据反馈（管理员 / 超管）
  },

  onShow: function () {
    this.refreshRole();
  },

  refreshRole: function () {
    var that = this;
    wx.cloud.callFunction({ name: 'checkPermission' })
      .then(function (res) {
        var r = (res && res.result) || {};
        var role = r.role || 'viewer';
        that.setData({
          role: role,
          pendingCount: r.pendingCount || 0,
        });
        if (role !== 'viewer') {
          wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
          that.loadFeedbackCount();
        } else {
          wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
        }
      })
      .catch(function () {
        that.setData({ role: 'viewer' });
        wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
      });
  },

  loadFeedbackCount: function () {
    var that = this;
    wx.cloud.callFunction({ name: 'competitionFeedback', data: { action: 'pendingCount' } })
      .then(function (res) {
        var r = (res && res.result) || {};
        if (r.success) that.setData({ feedbackCount: r.count || 0 });
      })
      .catch(function () {});
  },

  goFeedbackReview: function () {
    wx.navigateTo({ url: '/pages/admin/feedback-review' });
  },

  goLikeRecords: function () {
    wx.navigateTo({ url: '/pages/admin/like-records' });
  },

  goApiUsage: function () {
    wx.navigateTo({ url: '/pages/admin/api-usage' });
  },

  goPermissionManage: function () {
    wx.navigateTo({ url: '/pages/permission/manage' });
  },

  onShareAppMessage: function () {
    return {
      title: '沙滩远投助手 - 潮汐天气与钓鱼榜单',
      path: '/pages/competition/competition',
    };
  },
});
