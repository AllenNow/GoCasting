// components/privacy-popup/index.js — 首次使用隐私提示
const app = getApp();

// 用户主动拒绝后，24 小时内不再自动弹出，避免反复打扰
const DECLINE_COOLDOWN = 24 * 60 * 60 * 1000;

Component({
  data: {
    show: false,
    contractName: '',
  },

  lifetimes: {
    attached() {
      // 隐私环节结束：通知 app 可以继续展示版本提示等被挂起的弹层
      const finish = () => {
        if (typeof app.resolvePrivacy === 'function') app.resolvePrivacy();
      };

      if (!wx.getPrivacySetting) return finish();  // 低版本基础库不拦截隐私接口
      if (app.globalData.privacyPrompted) return finish();  // 本次启动已由其他页面负责提示
      app.globalData.privacyPrompted = true;

      // 同一启动周期内只由一个页面负责提示
      const declinedAt = wx.getStorageSync('privacy_declined_at') || 0;
      if (declinedAt && Date.now() - declinedAt < DECLINE_COOLDOWN) return finish();

      const agreedAt = wx.getStorageSync('privacy_agreed_at') || 0;

      wx.getPrivacySetting({
        success: (res) => {
          // 平台侧待授权，或本机从未同意过，都展示首次使用提示
          if (res.needAuthorization || !agreedAt) {
            app.globalData.privacyShowing = true;
            this.setData({
              show: true,
              contractName: res.privacyContractName || '',
            });
          } else {
            finish();
          }
        },
        fail: () => {
          if (!agreedAt) {
            app.globalData.privacyShowing = true;
            this.setData({ show: true });
          } else {
            finish();
          }
        },
      });
    },

    // 弹窗未处理时页面被销毁，避免阻塞后续提示
    detached() {
      if (!this.data.show) return;
      app.globalData.privacyShowing = false;
      if (typeof app.resolvePrivacy === 'function') app.resolvePrivacy();
    },
  },

  methods: {
    // 用户点击“同意并继续”（open-type=agreePrivacyAuthorization 已同步给微信）
    handleAgree() {
      if (this._agreed) return;   // bindtap 与 bindagreeprivacyauthorization 可能同时触发
      this._agreed = true;
      try {
        wx.setStorageSync('privacy_agreed_at', Date.now());
        wx.removeStorageSync('privacy_declined_at');
      } catch (e) {}
      app.globalData.privacyAgreed = true;
      this.setData({ show: false });
      this._releasePrivacy();
      this.triggerEvent('agree');
    },

    handleDecline() {
      try {
        wx.setStorageSync('privacy_declined_at', Date.now());
      } catch (e) {}
      this.setData({ show: false });
      this._releasePrivacy();
      this.triggerEvent('decline');
      wx.showToast({
        title: '可先浏览，使用定位或照片时会再次提示',
        icon: 'none',
        duration: 2500,
      });
    },

    // 关闭弹窗后解除阻塞，让挂起的版本更新提示可以展示
    _releasePrivacy() {
      app.globalData.privacyShowing = false;
      if (typeof app.resolvePrivacy === 'function') app.resolvePrivacy();
    },

    openLocalPolicy() {
      wx.navigateTo({ url: '/pages/privacy/privacy' });
    },

    openOfficialPolicy() {
      if (wx.openPrivacyContract) {
        wx.openPrivacyContract({
          fail: () => this.openLocalPolicy(),
        });
      } else {
        this.openLocalPolicy();
      }
    },

    noop() {},
  },
});
