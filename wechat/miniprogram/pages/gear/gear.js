// pages/gear/gear.js — 装备列表页（系列卡片浏览 + 筛选）
const app = getApp();
const LINE_GUIDE = require('../../utils/lineGuide');
const { fetchGuideOverrides, mergeGuide } = require('../../utils/guideImages');
const { BRAND_OPTIONS } = require('../../utils/gearBrands');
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
  { label: '日版', value: 'JDM' },
];
// 定位级别（依据官方产品线排序，仅作品级参考，不展示价格）
const TIER_LABELS = {
  1: '入门',
  2: '进阶',
  3: '中端',
  4: '高阶',
  5: '旗舰',
};
// 定位级别筛选（price_tier 1-5 归并为三档，避免选项过多换行留白）
const LEVEL_OPTIONS = [
  { label: '全部', values: [] },
  { label: '入门', values: [1] },
  { label: '进阶', values: [2, 3] },
  { label: '高端', values: [4, 5] },
];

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
    levelIdx: 0,
    keyword: '',

    // 筛选选项
    brands: BRAND_OPTIONS,
    types: ROD_TYPE_OPTIONS,
    markets: MARKET_OPTIONS,
    levels: LEVEL_OPTIONS,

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

  // 角色由 app.onLaunch 的 checkPermission 异步返回，未就绪时短暂轮询，
  // 避免「装备」作为启动页时超管入口（同步装备数据）一直不出现
  _syncRole(tries) {
    const n = tries || 0;
    if (app.globalData.permissionLoaded || n >= 20) {
      this.setData({ isSuperAdmin: app.globalData.role === 'super_admin' });
      return;
    }
    setTimeout(() => this._syncRole(n + 1), 250);
  },

  onLoad() {
    // 单页模式（未打开过小程序的用户点开分享卡片）：云开发不可用，直接展示引导
    if (isSinglePageMode()) {
      this.setData({ singlePage: true, loading: false });
      return;
    }
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    this._syncRole();
    this.loadData();
  },

  onShow() {
    if (this.data.singlePage) return;
    // 同步装备数据入口仅超级管理员可见
    this._syncRole();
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
      levelIdx: 0,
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
      // 子类型（带 parent）只在所属类型页内展示，不进列表
      const list = LINE_GUIDE
        .filter(item => !item.parent)
        .map(item => {
          const merged = mergeGuide(item, overrides[item.id]);
          // 子类型名参与搜索，搜「丸世」也能找到鱼钩类型
          merged.childNames = LINE_GUIDE
            .filter(g => g.parent === item.id)
            .map(g => g.name);
          return merged;
        });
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
        // 优先使用后台维护的类型标签，缺省时按 type 映射兜底
        item.type_label = item.type_label || ROD_TYPE_LABELS[item.type] || '';
        item.scenario = item.scenario || [];
        // 型号数按实际 gear_models 实时统计，避免增删型号后列表数量停在旧值
        const counted = (modelsBySeries[item.series_id] || []).length;
        if (counted > 0) item.model_count = counted;
        // 列表优先用缩略图（体积约为原图的 1/20），没有缩略图时回退原图
        item.image_show = item.image_thumb_fileid || item.image_fileid || '';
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

  onLevelChange(e) {
    this.setData({ levelIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  resetFilters() {
    this.setData({ brandIdx: 0, typeIdx: 0, marketIdx: 0, levelIdx: 0, keyword: '' });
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
    const { seriesList, brandIdx, typeIdx, marketIdx, levelIdx, keyword } = this.data;
    const brand = BRAND_OPTIONS[brandIdx];
    const type = ROD_TYPE_OPTIONS[typeIdx].value;
    const market = MARKET_OPTIONS[marketIdx].value;
    const levelValues = LEVEL_OPTIONS[levelIdx].values;
    const kw = keyword.trim().toLowerCase();

    // 配件：只按名称/英文/标签/简介搜索
    if (this.data.activeTab === 'line') {
      const filtered = this.data.seriesList.filter(item => {
        if (!kw) return true;
        return item.name.toLowerCase().includes(kw)
          || item.en.toLowerCase().includes(kw)
          || item.tagline.toLowerCase().includes(kw)
          || (item.childNames || []).some(n => n.toLowerCase().includes(kw))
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
      // 定位级别筛选
      if (levelValues.length && levelValues.indexOf(item.price_tier) < 0) return false;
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
      (marketIdx > 0 ? 1 : 0) +
      (levelIdx > 0 ? 1 : 0);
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

  // 缩略图加载失败（被清理/权限异常）时回退到原图，避免出现破图
  onThumbError(e) {
    const sid = e.currentTarget && e.currentTarget.dataset
      ? e.currentTarget.dataset.sid : '';
    if (!sid) return;
    const patch = {};
    const fix = (list, name) => {
      (list || []).forEach((it, i) => {
        if (it.series_id === sid && it.image_show !== it.image_fileid) {
          patch[`${name}[${i}].image_show`] = it.image_fileid || '';
        }
      });
    };
    fix(this.data.seriesList, 'seriesList');
    fix(this.data.recentList, 'recentList');
    if (Object.keys(patch).length) this.setData(patch);
  },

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
  // 同步装备数据（超管）：不存在则新增，已存在则按内置数据更新
  // ──────────────────────────────────────────
  async seedData() {
    if (this._seeding) return;
    const confirm = await new Promise(resolve => {
      wx.showModal({
        title: '同步装备数据',
        content: '将按内置数据同步：缺失的系列/型号新增，已存在的会更新为内置规格（后台手工改过的规格会被覆盖）。',
        confirmText: '开始同步',
        success: r => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;

    this._seeding = true;
    wx.showLoading({ title: '同步中…', mask: true });
    try {
      const res = await wx.cloud.callFunction({ name: 'seedGearData' });
      const r = (res && res.result) || {};
      if (r.success) {
        wx.hideLoading();
        wx.showModal({
          title: '同步完成',
          content: r.message || '内置数据已同步',
          showCancel: false,
        });
        this.loadData();
      } else {
        throw new Error(r.error || '未知错误');
      }
    } catch (err) {
      console.error('seedData 失败', err);
      wx.hideLoading();
      wx.showToast({ title: (err && err.message) || '同步失败', icon: 'none', duration: 2500 });
    } finally {
      this._seeding = false;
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
