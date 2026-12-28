// app.js — GoCasting 小程序入口

// 会产生服务端写入的云函数：低于最低版本时拦截，只读能力不受影响
const WRITE_FUNCTIONS = [
  'updateCompetition',
  'competitionFeedback',
  'userProfile',
  'submissionService',
  'manageAdmin',
  'applyPermission',
  'reviewPermission',
  'importShajianEntries',
  'seedGearData',
  'gearModelService',
  'gearAccessoryService',
  'seedLeaderboard',
  'initAdminConfig',
  'migrateAdminConfig',
  'CastingAPI',
];

// 写入类函数里仍需放行的只读动作
const READ_ONLY_ACTIONS = {
  updateCompetition: ['checkPermission', 'getAdmins'],
  competitionFeedback: ['list', 'pendingCount'],
  userProfile: ['get'],
  // 配件商品的公开读取（列表 / 详情）低版本也要放行
  gearAccessoryService: ['list', 'get'],
};

App({
  onLaunch() {
    if (!wx.cloud) {
      console.error('请使用 2.2.3 或以上的基础库以使用云能力');
      return;
    }
    wx.cloud.init({
      env: 'cloud1-d4gkci99i21e9bfe9',
      traceUser: true,
    });

    this.globalData.db = wx.cloud.database();

    // 小程序 AI 页面接力：原子接口返回的 handoff 数据先按 pageId 缓存，
    // 由目标页面在 onLoad 时取用（官方示例的标准做法）
    if (typeof wx.onAgentHandoff === 'function') {
      wx.onAgentHandoff(({ pageId, path, query, payload }) => {
        this.globalData.agentHandoffs = this.globalData.agentHandoffs || {};
        this.globalData.agentHandoffs[pageId] = { path, query, payload };
      });
    }

    // 统一为所有云函数调用注入客户端版本标识 _cv，便于在云函数日志中定位是哪个客户端版本出的问题
    this._injectClientVersion();

    // 检测新版本，下载完成后提示重启
    this._initUpdateManager();

    // 隐私弹窗优先：等隐私提示处理完再弹版本相关提示；2.5 秒仍未出现隐私弹窗则视为无弹窗
    setTimeout(() => {
      this.resolvePrivacy();
    }, 2500);

    // 从本地缓存恢复用户信息（免去每次重新授权）
    const cached = wx.getStorageSync('userInfo');
    if (cached) this.globalData.userInfo = cached;

    // 通过 checkPermission 云函数获取 openid + 权限信息
    wx.cloud.callFunction({ name: 'checkPermission' })
      .then(res => {
        console.log('===== 当前用户 openid:', res.result.openid, '=====');
        console.log('===== 用户角色:', res.result.role, '=====');
        console.log('===== 权限:', res.result.permissions, '=====');
        this.globalData.openid = res.result.openid;
        this.globalData.role = res.result.role;
        this.globalData.permissions = res.result.permissions;
        this.globalData.isAdmin = res.result.isAdmin === true;
        this.globalData.permissionLoaded = true;

        // 版本门禁：低于服务端返回的最低版本时，暂停写入类操作
        this._applyVersionGate(res.result.minVersion, res.result.updateTip);

        // 检查用户是否被封禁（使用 openid 精确查询）
        if (res.result.openid) {
          this.globalData.db.collection('users')
            .where({ _openid: res.result.openid })
            .limit(1)
            .get()
            .then(r => {
              if (r.data.length > 0 && r.data[0].banned) {
                wx.showModal({
                  title: '账号已被封禁',
                  content: '您的账号因违规已被封禁，如有疑问请联系管理员。',
                  showCancel: false,
                  confirmText: '知道了',
                });
              }
            })
            .catch(() => {});
        }
      })
      .catch(err => {
        this.globalData.permissionLoaded = true;
        console.warn('checkPermission 失败', err);
      });
  },

  // 读取小程序版本信息：线上为提审版本号，开发/体验版为对应环境标识
  _getClientVersion() {
    let ver = '';
    let env = '';
    try {
      const acc = wx.getAccountInfoSync();
      const mp = (acc && acc.miniProgram) || {};
      ver = mp.version || '';
      env = mp.envVersion || '';
    } catch (e) {}
    let sdk = '';
    try {
      sdk = (wx.getAppBaseInfo ? wx.getAppBaseInfo().SDKVersion : wx.getSystemInfoSync().SDKVersion) || '';
    } catch (e) {}
    return { ver, env, sdk };
  },

  // 包装 wx.cloud.callFunction，调用时自动带上 _cv；调用方显式传了 _cv 则以调用方为准
  _injectClientVersion() {
    const cv = this._getClientVersion();
    this.globalData.clientVersion = cv;

    if (!wx.cloud || typeof wx.cloud.callFunction !== 'function') return;
    if (wx.cloud._cvWrapped) return;

    const rawCall = wx.cloud.callFunction.bind(wx.cloud);
    const self = this;
    const wrapped = function (options) {
      const opts = options || {};
      const data = opts.data || {};
      if (!data._cv) opts.data = Object.assign({ _cv: cv }, data);
      if (self.globalData.needUpdate && self._isBlockedWrite(opts.name, opts.data || {})) {
        self._showForceUpdate();
        return Promise.reject(new Error('NEED_UPDATE'));
      }
      return rawCall(opts);
    };
    try {
      wx.cloud.callFunction = wrapped;
      wx.cloud._cvWrapped = true;
    } catch (e) {
      // 部分基础库下 cloud 对象只读，包装失败不影响原有调用
      console.warn('云函数版本标识注入失败', e);
    }
  },

  // 是否属于「低版本需要拦截的写入操作」
  _isBlockedWrite(name, data) {
    if (WRITE_FUNCTIONS.indexOf(name) < 0) return false;
    const readOnly = READ_ONLY_ACTIONS[name] || [];
    return readOnly.indexOf((data && data.action) || '') < 0;
  },

  // 版本门禁：开发版/真机调试跳过；预览、体验版、正式版都会校验
  _applyVersionGate(minVersion, updateTip) {
    const cv = this.globalData.clientVersion || {};
    const force = this._forceVersionGate();
    this.globalData.minVersion = minVersion || '';
    console.log('[versionGate] cv=', cv, 'min=', minVersion || '(空)', 'force=', force);
    if (!minVersion) return;
    if (!force && cv.env === 'develop') return;
    if (!force && !cv.ver) return;
    const ver = cv.ver || '0.0.0';
    if (this._compareVersion(ver, minVersion) >= 0) return;
    this.globalData.needUpdate = true;
    this.globalData.updateTip = updateTip || '';
    this._showForceUpdate();
  },

  // 临时调试开关：控制台执行 wx.setStorageSync('__forceVersionGate', 1) 可强制走门禁
  _forceVersionGate() {
    try {
      return !!wx.getStorageSync('__forceVersionGate');
    } catch (e) {
      return false;
    }
  },

  // 逐段比较版本号：2.0.10 大于 2.0.9
  _compareVersion(v1, v2) {
    const toArr = function (v) {
      return String(v || '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
    };
    const a = toArr(v1);
    const b = toArr(v2);
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const x = a[i] || 0;
      const y = b[i] || 0;
      if (x > y) return 1;
      if (x < y) return -1;
    }
    return 0;
  },

  // 监听新版本：下载完成后提示重启（只有一个按钮，不给用户忽略选项）
  _initUpdateManager() {
    if (!wx.getUpdateManager) return;
    const um = wx.getUpdateManager();
    this._updateManager = um;
    um.onUpdateReady(() => {
      this._showUpdateReadyModal();
    });
    um.onUpdateFailed(function () {
      console.warn('新版本下载失败，继续使用当前版本');
    });
  },

  // 新版本已就绪提示：隐私弹窗未处理完时先挂起
  _showUpdateReadyModal() {
    if (!this.globalData.privacyResolved) {
      this._pendingUpdateReady = true;
      return;
    }
    const um = this._updateManager;
    wx.showModal({
      title: '发现新版本',
      content: '新版本已下载完成，重启小程序后生效。',
      showCancel: false,
      confirmText: '立即重启',
      success: function (res) {
        if (res.confirm && um) um.applyUpdate();
      },
    });
  },

  // 隐私环节结束（同意 / 拒绝 / 无需弹窗）后，再展示挂起的版本提示
  resolvePrivacy() {
    if (this.globalData.privacyShowing) return; // 弹窗还在，等它关闭后再来
    if (this.globalData.privacyResolved) return;
    this.globalData.privacyResolved = true;

    if (this._pendingUpdateReady) {
      this._pendingUpdateReady = false;
      this._showUpdateReadyModal();
      return;
    }
    if (this._pendingForceUpdate) {
      this._pendingForceUpdate = false;
      this._showForceUpdate();
    }
  },

  // 低版本提示：不可取消，只能重启更新
  _showForceUpdate() {
    if (!this.globalData.privacyResolved) {
      this._pendingForceUpdate = true;
      return;
    }
    if (this._updateModalShown) return;
    this._updateModalShown = true;
    wx.showModal({
      title: '需要更新版本',
      content: this.globalData.updateTip || '当前版本过低，部分功能已暂停使用，请重启小程序更新到最新版本。',
      showCancel: false,
      confirmText: '立即重启',
      success: (res) => {
        this._updateModalShown = false;
        if (res.confirm) this._applyUpdate();
      },
      fail: () => {
        // 系统弹窗（如定位授权）占用时可能失败，稍后重试一次
        this._updateModalShown = false;
        if (this._updateRetried) return;
        this._updateRetried = true;
        setTimeout(() => {
          if (this.globalData.needUpdate) this._showForceUpdate();
        }, 1500);
      },
    });
  },

  _applyUpdate() {
    const um = this._updateManager || (wx.getUpdateManager && wx.getUpdateManager());
    if (um && um.applyUpdate) {
      um.applyUpdate();
      return;
    }
    wx.showToast({ title: '请退出小程序后重新进入', icon: 'none' });
  },

  globalData: {
    db: null,
    userInfo: null,
    openid: null,
    role: 'viewer',
    permissions: {},
    isAdmin: false,
    permissionLoaded: false,
    weatherCache: null,
    catchesNeedRefresh: false,
    clientVersion: null,
    minVersion: '',
    updateTip: '',
    needUpdate: false,
    privacyShowing: false,   // 隐私弹窗是否正在展示
    privacyResolved: false,  // 隐私环节是否已处理完（同意/拒绝/无需弹窗）
  },
});
