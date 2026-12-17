// pages/gear/gear.js — 装备列表页（系列卡片浏览 + 筛选）
const app = getApp();
const LINE_GUIDE = require('../../utils/lineGuide');
const { fetchGuideOverrides, mergeGuide } = require('../../utils/guideImages');
const { BRAND_OPTIONS, brandBadgeChar, brandBadgeClass } = require('../../utils/gearBrands');
const { isSinglePageMode, isSinglePageError } = require('../../utils/singlePage');
const ROD_TYPE_OPTIONS = [
  { label: '全部', value: '' },
  { label: '振出', value: 'telescopic' },
  { label: '并继', value: 'put-in_joint' },
];
const ROD_TYPE_LABELS = {};
ROD_TYPE_OPTIONS.forEach(o => { if (o.value) ROD_TYPE_LABELS[o.value] = o.label; });
const MARKET_OPTIONS = [
  { label: '全部', value: '' },
  { label: '中国行货', value: 'CN' },
  { label: 'JDM', value: 'JDM' },
];
// 定位级别（依据官方产品线排序，仅作品级参考，不展示价格）
const TIER_LABELS = {
  1: '入门',
  2: '进阶',
  3: '中端',
  4: '高阶',
  5: '旗舰',
};

Page({
  data: {
    // Tab 状态
    activeTab: 'rod', // 'rod' | 'reel' | 'line'

    // 数据
    seriesList: [],      // 当前 Tab 原始数据
    filteredList: [],    // 筛选后的数据
    recentList: [],      // 最近浏览（独立于主列表排序）

    // 筛选状态
    brandIdx: 0,
    typeIdx: 0,
    marketIdx: 0,
    keyword: '',

    // 筛选选项
    brands: BRAND_OPTIONS,
    types: ROD_TYPE_OPTIONS,
    markets: MARKET_OPTIONS,

    // UI 状态
    loading: true,
    singlePage: false,
    seeded: true,
    showTypePill: true, // 默认渔竿，显示类型筛选
    showFilterSheet: false,
    activeFilterCount: 0,
  },

  // 搜索防抖计时器
  _searchTimer: null,

  onLoad() {
    // 单页模式（未打开过小程序的用户点开分享卡片）：云开发不可用，直接展示引导
    if (isSinglePageMode()) {
      this.setData({ singlePage: true, loading: false });
      return;
    }
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    this.setData({ isSuperAdmin: app.globalData.role === 'super_admin' });
    this.loadData();
  },

  onShow() {
    if (this.data.singlePage) return;
    // 数据初始化按钮仅超级管理员可见
    this.setData({ isSuperAdmin: app.globalData.role === 'super_admin' });
    // 自定义 tabBar 高亮
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().init();
    }
    // 配件配图可能在详情页被管理员更换，返回时静默刷新
    if (this._shownOnce && this.data.activeTab === 'line') {
      this.loadData(true);
    }
    this._shownOnce = true;
  },

  onPullDownRefresh() {
    if (this.data.singlePage) {
      wx.stopPullDownRefresh();
      return;
    }
    this.loadData().finally(() => wx.stopPullDownRefresh());
  },

  // ──────────────────────────────────────────
  // Tab 切换
  // ──────────────────────────────────────────
  switchTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (tab === this.data.activeTab) return;

    // 切换 Tab 时重置筛选
    const isReel = tab === 'reel';
    const isLine = tab === 'line';
    this.setData({
      activeTab: tab,
      brandIdx: 0,
      typeIdx: 0,
      marketIdx: 0,
      keyword: '',
      showTypePill: !isReel && !isLine, // 渔轮/线组隐藏竿型筛选
      showFilterSheet: false,
    });
    this.loadData();
  },

  // ──────────────────────────────────────────
  // 数据加载
  // ──────────────────────────────────────────
  async loadData(silent) {
    if (!silent) this.setData({ loading: true });

    // 配件（线组、竿架、钓箱等）：本地介绍内容 + 云端配图/文案覆盖
    if (this.data.activeTab === 'line') {
      const overrides = await fetchGuideOverrides();
      const list = LINE_GUIDE.map(item => mergeGuide(item, overrides[item.id]));
      this.setData({ seriesList: list, recentList: [], seeded: true, loading: false });
      this.applyFilters();
      return;
    }

    try {
      const db = app.globalData.db;
      const category = this.data.activeTab === 'reel' ? 'reel' : 'rod';

      // 并行查询系列与型号：型号用于按「型号名」搜索匹配
      const [res, modelsRes] = await Promise.all([
        db.collection('gear_series').where({ category }).limit(100).get(),
        db.collection('gear_models').where({ category }).limit(100).get(),
      ]);

      // 构建 series_id → 型号名(小写) 索引，供搜索匹配
      const modelsBySeries = {};
      (modelsRes.data || []).forEach(m => {
        const sid = m.series_id;
        if (!sid) return;
        (modelsBySeries[sid] = modelsBySeries[sid] || []).push(String(m.model || '').toLowerCase());
      });
      this._modelsBySeries = modelsBySeries;

      const seeded = res.data.length > 0;

      // 读取本地浏览记录
      const views = wx.getStorageSync('gear_views') || {};

      // 附加定位级别文案、竿型标签、场景标签与品牌徽标（仅作品级参考，不展示价格）
      res.data.forEach(item => {
        item.tier_label = TIER_LABELS[item.price_tier] || '';
        item.type_label = ROD_TYPE_LABELS[item.type] || '';
        item.scenario = item.scenario || [];
        item.badge_char = brandBadgeChar(item.brand);
        item.brand_class = brandBadgeClass(item.brand);
      });

      // 排序规则：
      //   主键：sort_order（升序）— 保持官方系列展示顺序
      //   次键：品牌字母（升序）
      const sorted = res.data.slice().sort((a, b) => {
        const sa = a.sort_order || 0;
        const sb = b.sort_order || 0;
        if (sa !== sb) return sa - sb;
        return a.brand.localeCompare(b.brand);
      });

      // 最近浏览：当前分类下看过的系列，按浏览次数降序取前 5
      const recent = res.data
        .filter(item => (views[item.series_id] || 0) > 0)
        .sort((a, b) => (views[b.series_id] || 0) - (views[a.series_id] || 0))
        .slice(0, 5);

      this.setData({
        seriesList: sorted,
        recentList: recent,
        seeded,
        loading: false,
        showTypePill: this.data.activeTab !== 'reel' && this.data.activeTab !== 'line',
      });
      this.applyFilters();
    } catch (err) {
      // 单页模式下取不到云端数据，转为「前往小程序」引导而非报错
      if (isSinglePageError(err)) {
        this.setData({ singlePage: true, loading: false });
        return;
      }
      console.error('加载装备系列失败', err);
      this.setData({ loading: false, seeded: false });
    }
  },

  // ──────────────────────────────────────────
  // 筛选逻辑
  // ──────────────────────────────────────────
  onBrandChange(e) {
    this.setData({ brandIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  onTypeChange(e) {
    this.setData({ typeIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  onMarketChange(e) {
    this.setData({ marketIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  resetFilters() {
    this.setData({ brandIdx: 0, typeIdx: 0, marketIdx: 0, keyword: '' });
    this.applyFilters();
  },

  onSearchInput(e) {
    const val = e.detail.value;
    this.setData({ keyword: val });
    // 300ms 防抖
    if (this._searchTimer) clearTimeout(this._searchTimer);
    this._searchTimer = setTimeout(() => {
      this.applyFilters();
    }, 300);
  },

  applyFilters() {
    const { seriesList, brandIdx, typeIdx, marketIdx, keyword } = this.data;
    const brand = BRAND_OPTIONS[brandIdx];
    const type = ROD_TYPE_OPTIONS[typeIdx].value;
    const market = MARKET_OPTIONS[marketIdx].value;
    const kw = keyword.trim().toLowerCase();

    // 配件：只按名称/英文/标签/简介搜索
    if (this.data.activeTab === 'line') {
      const filtered = this.data.seriesList.filter(item => {
        if (!kw) return true;
        return item.name.toLowerCase().includes(kw)
          || item.en.toLowerCase().includes(kw)
          || item.tagline.toLowerCase().includes(kw)
          || item.tags.some(t => t.toLowerCase().includes(kw));
      });
      this.setData({ filteredList: filtered, activeFilterCount: 0 });
      return;
    }

    let filtered = seriesList.filter(item => {
      // 品牌筛选
      if (brand !== '全部' && item.brand !== brand) return false;
      // 类型筛选（仅渔竿）
      if (type && item.type !== type) return false;
      // 市场筛选
      if (market && item.market !== market) return false;
      // 关键词搜索 — 匹配系列名或该系列下的型号名
      if (kw) {
        const nameHit = (item.series_name || '').toLowerCase().includes(kw);
        const models = this._modelsBySeries[item.series_id] || [];
        const modelHit = models.some(m => m.indexOf(kw) >= 0);
        if (!nameHit && !modelHit) return false;
      }
      return true;
    });

    this.setData({ filteredList: filtered });

    // 筛选面板角标数量（不含关键词搜索）
    const activeFilterCount =
      (brandIdx > 0 ? 1 : 0) +
      (typeIdx > 0 ? 1 : 0) +
      (marketIdx > 0 ? 1 : 0);
    this.setData({ activeFilterCount });
  },

  // ──────────────────────────────────────────
  // 筛选面板
  // ──────────────────────────────────────────
  openFilterSheet() {
    this.setData({ showFilterSheet: true });
  },

  closeFilterSheet() {
    this.setData({ showFilterSheet: false });
  },

  noop() {},

  // ──────────────────────────────────────────
  // 卡片点击 → 跳转详情
  // ──────────────────────────────────────────
  onCardTap(e) {
    const id = e.currentTarget.dataset.id;
    if (this.data.activeTab === 'line') {
      wx.navigateTo({ url: `/pages/gear/line-guide/line-guide?id=${id}` });
      return;
    }
    wx.navigateTo({
      url: `/pages/gear/gear-detail?id=${id}`,
    });
  },

  // ──────────────────────────────────────────
  // 初始化数据（数据库为空时）
  // ──────────────────────────────────────────
  async seedData() {
    wx.showLoading({ title: '初始化数据…', mask: true });
    try {
      const res = await wx.cloud.callFunction({ name: 'seedGearData' });
      if (res.result && res.result.success) {
        wx.showToast({
          title: `✅ 数据初始化成功`,
          icon: 'none',
          duration: 2000,
        });
        this.loadData();
      } else {
        throw new Error(res.result?.error || '未知错误');
      }
    } catch (err) {
      console.error('seedData 失败', err);
      wx.showToast({ title: '初始化失败', icon: 'error' });
    } finally {
      wx.hideLoading();
    }
  },

  // ──────────────────────────────────────────
  // 分享
  // ──────────────────────────────────────────
  onShareAppMessage() {
    return {
      title: 'GoCasting 装备参考',
      path: '/pages/gear/gear',
    };
  },

  onShareTimeline() {
    return {
      title: 'GoCasting 装备参考',
      query: '',
    };
  },
});
