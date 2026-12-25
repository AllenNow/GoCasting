// pages/profile/profile.js — 个人中心 (ES5 兼容版)
var app = getApp();
var goScoreService = require('../../utils/goScoreService');
var perf = require('../../utils/perf');

Page({
  data: {
    lowPerf: perf.isLowPerf(),
    userInfo: null,
    role: 'viewer', // 'super_admin' | 'competition_admin' | 'viewer'
    permissions: {},
    pendingCount: 0, // 待审核申请数量（超管可见）
    feedbackCount: 0, // 待处理数据反馈数量（赛事管理员 / 超管可见）
    isAdmin: false, // 兼容旧逻辑
    todayScore: '--',
    scoreColor: '#1a7f5a',
    scoreReady: false,
    scoreSub: '点击查看详情',
    hasProfile: false, // 头像与昵称是否都已设置
    showProfileGuide: false, // 资料完善引导（一次性）
    versionText: '', // 底部版本号（三层兜底，见 _resolveVersionText）
  },

  onLoad: function() {
    this.setData({ versionText: this._resolveVersionText() });
    var info = app.globalData.userInfo || wx.getStorageSync('userInfo');
    if (info) {
      // 旧版本可能把本地临时路径存进缓存，重启后已失效，先清掉等云端资料补回
      var url = String(info.avatarUrl || '');
      if (url && url.indexOf('cloud://') !== 0 && !/^https:\/\//i.test(url)) {
        info.avatarUrl = '';
      }
      this.setData({ userInfo: info });
    }
    // 若本地无资料，先等云端资料回来再决定是否展示引导，避免已有云端资料的用户闪现提示
    this._guideReady = false;
    this._updateProfileState();
  },

  // 版本号三层兜底：线上包真实版本 → 环境标识 → 硬编码兜底
  // 说明：wx.getAccountInfoSync().miniProgram.version 仅在正式版有值，
  // 开发版/体验版返回空串，因此需要按 envVersion 给出可读文案。
  _resolveVersionText: function() {
    var cv = (app.globalData && app.globalData.clientVersion) || null;
    if (!cv && typeof app._getClientVersion === 'function') {
      try { cv = app._getClientVersion(); } catch (e) {}
    }
    cv = cv || {};
    if (cv.ver) return '版本 ' + cv.ver;
    if (cv.env === 'trial') return '体验版';
    if (cv.env === 'develop') return '开发版';
    return '版本 2.2.0';
  },

  // 资料完整度判断 + 引导展示逻辑
  _updateProfileState: function() {
    var info = this.data.userInfo || {};
    var hasName = !!String(info.nickName || '').trim();
    var hasProfile = !!info.avatarUrl && hasName;
    var dismissed = false;
    try {
      dismissed = !!wx.getStorageSync('profileGuideDone');
    } catch (e) {}
    this.setData({
      hasProfile: hasProfile,
      showProfileGuide: !!this._guideReady && !hasProfile && !dismissed,
    });
  },

  // 关闭资料引导，之后不再自动弹出
  dismissProfileGuide: function() {
    try {
      wx.setStorageSync('profileGuideDone', 1);
    } catch (e) {}
    this.setData({ showProfileGuide: false });
  },

  onShow: function() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().init();
    }
    wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    this.checkPermission();
    this.loadTodayScore();
    // 云端资料只需拉一次：换设备/清缓存后靠它恢复头像昵称
    if (!this._profileLoaded) {
      this._profileLoaded = true;
      this.loadProfileFromCloud();
    }
  },

  // ── 用户资料云端同步 ──────────────────────────────────
  // 云端读取：昵称 + 头像 fileID，读到后覆盖本地缓存
  loadProfileFromCloud: function() {
    var that = this;
    return wx.cloud.callFunction({ name: 'userProfile', data: { action: 'get' } })
      .then(function(res) {
        var r = (res && res.result) || {};
        if (!r.success || !r.data) return;
        var current = that.data.userInfo || {};
        var merged = {
          nickName: r.data.nickName || current.nickName || '',
          avatarFileID: r.data.avatarFileID || current.avatarFileID || '',
          avatarUrl: current.avatarUrl || '',
        };
        that._saveUserInfo(merged);
        if (merged.avatarFileID) that._resolveAvatarUrl(merged.avatarFileID);
      })
      .catch(function(err) {
        console.warn('云端资料读取失败，沿用本地缓存', err);
      })
      .then(function() {
        that._guideReady = true;
        that._updateProfileState();
      });
  },

  // 头像 fileID → 可展示链接（<image> 也支持 cloud://，取不到临时链接时直接退回 fileID）
  _resolveAvatarUrl: function(fileID) {
    var that = this;
    wx.cloud.getTempFileURL({ fileList: [fileID] }).then(function(res) {
      var f = (res.fileList || [])[0];
      var url = f && f.status === 0 && f.tempFileURL ? f.tempFileURL : fileID;
      var current = that.data.userInfo || {};
      if (current.avatarFileID !== fileID) return;
      that._saveUserInfo({
        nickName: current.nickName || '',
        avatarFileID: fileID,
        avatarUrl: url,
      });
    }).catch(function() {
      var current = that.data.userInfo || {};
      if (current.avatarFileID !== fileID) return;
      that._saveUserInfo({
        nickName: current.nickName || '',
        avatarFileID: fileID,
        avatarUrl: fileID,
      });
    });
  },

  // 写入云端：返回 Promise<boolean>，失败由调用方决定是否提示
  _saveProfileToCloud: function(patch) {
    return wx.cloud.callFunction({
      name: 'userProfile',
      data: {
        action: 'save',
        nickName: patch.nickName || '',
        avatarFileID: patch.avatarFileID || '',
      },
    }).then(function(res) {
      var r = (res && res.result) || {};
      if (!r.success) console.warn('资料同步失败:', r.error);
      return !!r.success;
    }).catch(function(err) {
      console.warn('资料同步失败:', err);
      return false;
    });
  },

  // 今日出钓指数：与首页、评分页共用同一服务与缓存
  loadTodayScore: function() {
    var that = this;
    goScoreService.getTodayScore().then(function(r) {
      if (!r) return;
      var d = new Date(r.updatedAt || Date.now());
      var hh = String(d.getHours()).padStart(2, '0');
      var mm = String(d.getMinutes()).padStart(2, '0');
      that.setData({
        todayScore: r.score,
        scoreColor: r.level.color,
        scoreReady: true,
        scoreSub: r.level.short + ' · 更新于 ' + hh + ':' + mm,
      });
    }).catch(function() {
      that.setData({ scoreSub: '点击查看详情' });
    });
  },

  // 检查用户权限
  checkPermission: function() {
    var that = this;
    wx.cloud.callFunction({ name: 'checkPermission' })
      .then(function(res) {
        if (res.result) {
          var result = res.result;
          that.setData({
            role: result.role || 'viewer',
            permissions: result.permissions || {},
            pendingCount: result.pendingCount || 0,
            isAdmin: result.isAdmin || false
          });
          // 同步到 globalData
          app.globalData.isAdmin = result.isAdmin || false;
          app.globalData.role = result.role || 'viewer';
          app.globalData.permissions = result.permissions || {};
          if (result.isAdmin) {
            wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
          } else {
            wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
          }
          if (result.role && result.role !== 'viewer') that.loadFeedbackCount();
        }
      })
      .catch(function(err) {
        console.error('checkPermission error:', err);
      });
  },

  // 点头像：先排查静默失败的两个原因（基础库过低 / 隐私未授权），避免点了毫无反应
  onAvatarTap: function() {
    try {
      if (wx.canIUse && !wx.canIUse('button.open-type.chooseAvatar')) {
        wx.showToast({ title: '微信版本过低，请升级后再修改头像', icon: 'none' });
        return;
      }
    } catch (e) {}
    if (!wx.getPrivacySetting) return;
    wx.getPrivacySetting({
      success: function(res) {
        if (!res || !res.needAuthorization) return; // 已授权，交给 chooseAvatar 弹出选择面板
        if (!wx.requirePrivacyAuthorize) {
          wx.showToast({ title: '请先在隐私提示中点击同意并继续', icon: 'none' });
          return;
        }
        wx.requirePrivacyAuthorize({
          success: function() {
            wx.showToast({ title: '已同意隐私指引，请再点一次头像', icon: 'none' });
          },
          fail: function() {
            wx.showToast({ title: '需同意隐私保护指引后才能修改头像', icon: 'none' });
          },
        });
      },
    });
  },

  // 选择头像：先传云存储，再写云端资料，换设备也能恢复
  onChooseAvatar: function(e) {
    var that = this;
    var tempPath = e.detail && e.detail.avatarUrl;
    if (!tempPath) return;

    var prev = this.data.userInfo || {};
    var extMatch = String(tempPath).match(/\.[a-zA-Z0-9]+$/);
    var ext = extMatch ? extMatch[0] : '.png';

    wx.showLoading({ title: '上传中', mask: true });
    wx.cloud.uploadFile({
      cloudPath: 'user_avatars/' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + ext,
      filePath: tempPath,
    }).then(function(res) {
      var fileID = res.fileID;
      // 本地先更新，避免等云端返回时还显示旧头像
      that._saveUserInfo({
        nickName: prev.nickName || '',
        avatarFileID: fileID,
        avatarUrl: tempPath,
      });
      return that._saveProfileToCloud({ avatarFileID: fileID }).then(function(ok) {
        if (!ok) throw new Error('cloud save failed');
        // 换头像后清理旧文件，避免云存储堆积
        if (prev.avatarFileID && prev.avatarFileID !== fileID) {
          wx.cloud.deleteFile({ fileList: [prev.avatarFileID] }).catch(function() {});
        }
      });
    }).then(function() {
      wx.hideLoading();
      wx.showToast({ title: '头像已同步', icon: 'success' });
    }).catch(function(err) {
      wx.hideLoading();
      console.error('头像保存失败', err);
      that._saveUserInfo(prev);
      wx.showToast({ title: '头像上传失败，请重试', icon: 'none' });
    });
  },

  // 昵称输入
  onNicknameInput: function(e) {
    this._pendingNickname = e.detail.value;
  },

  // 昵称确认：本地先存，再同步云端
  onNicknameBlur: function() {
    var nick = (this._pendingNickname || '').trim();
    if (!nick) return;
    var current = this.data.userInfo || {};
    if (nick === current.nickName) return;

    this._saveUserInfo({
      nickName: nick,
      avatarFileID: current.avatarFileID || '',
      avatarUrl: current.avatarUrl || '',
    });
    this._saveProfileToCloud({ nickName: nick }).then(function(ok) {
      wx.showToast({
        title: ok ? '昵称已同步' : '已保存到本地，云端同步失败',
        icon: ok ? 'success' : 'none',
      });
    });
  },

  // 保存用户信息（本地缓存 + 全局态，供其他页面复用）
  _saveUserInfo: function(info) {
    app.globalData.userInfo = info;
    wx.setStorageSync('userInfo', info);
    this.setData({ userInfo: info });
    this._updateProfileState();
  },

  // 分享小程序
  onShareAppMessage: function() {
    return {
      title: '沙滩远投助手 - 潮汐天气与钓鱼榜单',
      path: '/pages/competition/competition',
    };
  },

  // 今天适不适合出钓
  goGoScore: function() {
    wx.navigateTo({ url: '/pages/go-score/go-score' });
  },

  // 鱼种图鉴
  goSpecies: function() {
    wx.navigateTo({ url: '/pages/species/species' });
  },

  // 隐私政策
  goPrivacyPolicy: function() {
    wx.navigateTo({ url: '/pages/privacy/privacy' });
  },

  // 免责声明
  goDisclaimer: function() {
    wx.navigateTo({ url: '/pages/disclaimer/disclaimer' });
  },

  // 权限管理（超管专用）
  goPermissionManage: function() {
    wx.navigateTo({ url: '/pages/permission/manage' });
  },

  // API 用量与费用（超管专用）
  goApiUsage: function() {
    wx.navigateTo({ url: '/pages/admin/api-usage' });
  },

  // 数据反馈审核（赛事管理员 / 超管）
  goFeedbackReview: function() {
    wx.navigateTo({ url: '/pages/admin/feedback-review' });
  },

  // 待处理反馈数量，用于入口角标
  loadFeedbackCount: function() {
    var that = this;
    wx.cloud.callFunction({ name: 'competitionFeedback', data: { action: 'pendingCount' } })
      .then(function(res) {
        var r = (res && res.result) || {};
        if (r.success) that.setData({ feedbackCount: r.count || 0 });
      })
      .catch(function() {});
  },

  // 获取角色显示文本
  getRoleName: function(role) {
    var names = {
      'super_admin': '超级管理员',
      'competition_admin': '榜单管理员',
      'viewer': '普通用户'
    };
    return names[role] || '普通用户';
  }
});
