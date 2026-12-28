// pages/gear/gear.js — 装备列表页（系列卡片浏览 + 筛选）
const app = getApp();
const LINE_GUIDE = require('../../utils/lineGuide');
const { fetchGuideOverrides, mergeGuide } = require('../../utils/guideImages');
const { brandLabel, sameBrand, brandOptionsFor } = require('../../utils/gearBrands');
const { fetchPublicAccessories } = require('../../utils/gearAccessories');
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
// tier 5 与 tier 6 统一归为「顶级」，后续数据会统一到 6
const TIER_LABELS = {
  1: '入门',
  2: '进阶',
  3: '中端',
  4: '高阶',
  5: '顶级',
  6: '顶级',
};
// 定位级别筛选：与卡片徽标一一对应
const LEVEL_OPTIONS = [
  { label: '全部', values: [] },
  { label: '入门', values: [1] },
  { label: '进阶', values: [2] },
  { label: '中端', values: [3] },
  { label: '高阶', values: [4] },
  { label: '顶级', values: [5, 6] },
];

// 导环材质筛选：按系列级「最大导环」材质匹配，混合配置也能被对应材质筛出
const GUIDE_OPTIONS = [
  { label: '全部', value: '' },
  { label: '钛合金', value: '钛合金' },
  { label: '不锈钢', value: '不锈钢' },
  { label: 'AGS', value: 'AGS（碳纤维支架）' },
];

// 轮座位置筛选：型号级 reel_seat_mm（轮座到竿尾距离，mm），按区间归档
const REEL_SEAT_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤700mm', value: 'short' },
  { label: '701-800mm', value: 'mid' },
  { label: '>800mm', value: 'long' },
];

// 轮座位置归档：short ≤700 / mid 701-800 / long >800
function seatBucket(mm) {
  const v = Number(mm);
  if (!isFinite(v) || v <= 0) return '';
  if (v <= 700) return 'short';
  if (v <= 800) return 'mid';
  return 'long';
}

// 全长筛选：型号级 length_m（米），四档按实际跳档分布划分
const ROD_LENGTH_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤3.9m', value: 's' },
  { label: '4.0-4.2m', value: 'm' },
  { label: '4.3-4.5m', value: 'l' },
  { label: '>4.5m', value: 'xl' },
];

function lengthBucket(m) {
  const v = Number(m);
  if (!isFinite(v) || v <= 0) return '';
  if (v <= 3.9) return 's';
  if (v <= 4.2) return 'm';
  if (v <= 4.5) return 'l';
  return 'xl';
}

// 收竿长度筛选：型号级 closed_length_cm（厘米）
const CLOSED_LENGTH_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤110cm', value: 's' },
  { label: '111-130cm', value: 'm' },
  { label: '131-150cm', value: 'l' },
  { label: '>150cm', value: 'xl' },
];

function closedBucket(cm) {
  const v = Number(cm);
  if (!isFinite(v) || v <= 0) return '';
  if (v <= 110) return 's';
  if (v <= 130) return 'm';
  if (v <= 150) return 'l';
  return 'xl';
}

// 先径筛选：型号级 tip_diameter_mm（毫米），越细越灵敏、越粗越吃重铅
const TIP_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤2.4mm', value: 'thin' },
  { label: '2.5-2.8mm', value: 'mid' },
  { label: '≥2.9mm', value: 'thick' },
];

function tipBucket(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '';
  if (n <= 2.4) return 'thin';
  if (n <= 2.8) return 'mid';
  return 'thick';
}

// 元径筛选：型号级 butt_diameter_mm（毫米）
const BUTT_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤22mm', value: 'slim' },
  { label: '23-25mm', value: 'mid' },
  { label: '≥26mm', value: 'thick' },
];

function buttBucket(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '';
  if (n <= 22) return 'slim';
  if (n <= 25) return 'mid';
  return 'thick';
}

// 铅坠负荷筛选：按型号的负荷区间（如 25-35）是否覆盖所选号段判断
// 用户意图通常是「我要投 30 号铅」，需要竿子能覆盖 30 号，而不是恰好标注 30
const SINKER_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤25号', value: 'a' },
  { label: '26-30号', value: 'b' },
  { label: '31-35号', value: 'c' },
  { label: '≥36号', value: 'd' },
];

const SINKER_BANDS = { a: [0, 25], b: [26, 30], c: [31, 35], d: [36, 999] };

// 解析负荷区间：优先 sinker_load（"25-35"），否则退回 standard_sinker 单值
function parseSinkerRange(m) {
  const s = String((m && m.sinker_load) || '').trim();
  const hit = s.match(/^(\d+(?:\.\d+)?)\s*[-~至]\s*(\d+(?:\.\d+)?)$/);
  if (hit) return [Number(hit[1]), Number(hit[2])];
  const one = Number(m && m.standard_sinker);
  if (isFinite(one) && one > 0) return [one, one];
  return null;
}

function sinkerBandHit(range, band) {
  if (!range) return false;
  const b = SINKER_BANDS[band];
  if (!b) return true;
  return range[0] <= b[1] && range[1] >= b[0];
}

// 含碳量筛选：型号级 carbon_percent（%）
const CARBON_OPTIONS = [
  { label: '全部', value: '' },
  { label: '<90%', value: 'low' },
  { label: '90-99%', value: 'mid' },
  { label: '100%', value: 'full' },
];

function carbonBucket(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '';
  if (n < 90) return 'low';
  if (n < 100) return 'mid';
  return 'full';
}

// 结果卡上的"为什么匹配"说明：命中型号名，最多两个，其余计数
function buildMatchText(hitModels) {
  if (!hitModels || !hitModels.length) return '';
  const names = hitModels.slice(0, 2).map(m => m.name).filter(Boolean);
  if (!names.length) return '';
  const more = hitModels.length > 2 ? ' 等 ' + hitModels.length + ' 款' : '';
  return '匹配 ' + names.join(' / ') + more;
}

// ── 渔竿：重量与节数 ──────────────────────────────
const ROD_WEIGHT_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤350g', value: 'light' },
  { label: '351-450g', value: 'mid' },
  { label: '>450g', value: 'heavy' },
];

function rodWeightBucket(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '';
  if (n <= 350) return 'light';
  if (n <= 450) return 'mid';
  return 'heavy';
}

const PIECES_OPTIONS = [
  { label: '全部', value: '' },
  { label: '3节', value: '3' },
  { label: '4节', value: '4' },
  { label: '5节', value: '5' },
];

function piecesBucket(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '';
  if (n <= 3) return '3';
  if (n <= 4) return '4';
  return '5';
}

// ── 渔轮：齿轮比 / 刹车力 / 重量 / 收线长 / 轴承数 ──────────
const GEAR_RATIO_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤3.5', value: 'low' },
  { label: '3.6-4.0', value: 'mid' },
  { label: '≥4.1', value: 'high' },
];

function gearRatioBucket(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '';
  if (n <= 3.5) return 'low';
  if (n <= 4.0) return 'mid';
  return 'high';
}

const DRAG_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤15kg', value: 'low' },
  { label: '16-19kg', value: 'mid' },
  { label: '≥20kg', value: 'high' },
];

function dragBucket(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '';
  if (n <= 15) return 'low';
  if (n <= 19) return 'mid';
  return 'high';
}

const REEL_WEIGHT_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤450g', value: 'light' },
  { label: '451-550g', value: 'mid' },
  { label: '>550g', value: 'heavy' },
];

function reelWeightBucket(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '';
  if (n <= 450) return 'light';
  if (n <= 550) return 'mid';
  return 'heavy';
}

const RETRIEVE_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤80cm', value: 'low' },
  { label: '81-85cm', value: 'mid' },
  { label: '>85cm', value: 'high' },
];

function retrieveBucket(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '';
  if (n <= 80) return 'low';
  if (n <= 85) return 'mid';
  return 'high';
}

const BEARING_OPTIONS = [
  { label: '全部', value: '' },
  { label: '≤6', value: 'low' },
  { label: '7-9', value: 'mid' },
  { label: '≥10', value: 'high' },
];

// 轴承数兼容两种存法：数字 9 或字符串 "9/1"（9 个轴承 + 1 个单向轴承）
function parseBearings(v) {
  const s = String(v == null ? '' : v).trim();
  const hit = s.match(/^(\d+)/);
  const n = hit ? Number(hit[1]) : Number(v);
  return isFinite(n) && n > 0 ? n : 0;
}

function bearingBucket(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '';
  if (n <= 6) return 'low';
  if (n <= 9) return 'mid';
  return 'high';
}

// ── 场景标签（多选，系列级） ─────────────────────
const SCENARIO_TAGS = ['沙滩远投', '防波堤', '竞技', '置竿', '矶石'];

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
    guideIdx: 0,
    guideOtherIdx: 0,
    seatIdx: 0,
    lengthIdx: 0,
    closedIdx: 0,
    tipIdx: 0,
    buttIdx: 0,
    sinkerIdx: 0,
    carbonIdx: 0,
    rodWeightIdx: 0,
    piecesIdx: 0,
    gearRatioIdx: 0,
    dragIdx: 0,
    reelWeightIdx: 0,
    retrieveIdx: 0,
    bearingIdx: 0,
    scenarioSel: [],        // 场景标签多选（数组，任一命中即显示）
    specExpanded: false,    // 竿身规格分组是否展开（面板太长，默认收起）
    reelSpecExpanded: false,// 渔轮规格分组是否展开
    specFilterCount: 0,     // 竿身规格已选维度数，收起时显示摘要
    reelSpecFilterCount: 0, // 渔轮规格已选维度数
    keyword: '',

    // 筛选选项
    brands: brandOptionsFor('rod'),
    types: ROD_TYPE_OPTIONS,
    markets: MARKET_OPTIONS,
    levels: LEVEL_OPTIONS,
    rodLengths: ROD_LENGTH_OPTIONS,
    closedLengths: CLOSED_LENGTH_OPTIONS,
    tipOptions: TIP_OPTIONS,
    buttOptions: BUTT_OPTIONS,
    sinkerOptions: SINKER_OPTIONS,
    carbonOptions: CARBON_OPTIONS,
    rodWeightOptions: ROD_WEIGHT_OPTIONS,
    piecesOptions: PIECES_OPTIONS,
    gearRatioOptions: GEAR_RATIO_OPTIONS,
    dragOptions: DRAG_OPTIONS,
    reelWeightOptions: REEL_WEIGHT_OPTIONS,
    retrieveOptions: RETRIEVE_OPTIONS,
    bearingOptions: BEARING_OPTIONS,
    scenarioTags: SCENARIO_TAGS,
    guides: GUIDE_OPTIONS,
    seats: REEL_SEAT_OPTIONS,

    // UI 状态
    loading: true,
    singlePage: false,
    seeded: true,
    dirtyCount: 0,       // 资料缺失（无系列名）的脏文档数量，仅超管可见提示
    showAuditSheet: false, // 超管：数据体检报告弹层
    auditLines: [],        // 体检摘要行 [{ k, v, warn }]
    auditDetail: [],       // 体检明细（重复/空壳/缺字段等）
    auditRemoved: [],      // 已删除（不再同步）的系列 id，可逐个恢复
    auditOrphans: [],      // 种子外残留的系列 id，可逐个删除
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
    // 配件配图可能在详情页被管理员更换，返回时静默刷新；
    // 管理员在编辑页保存 / 删除系列后也会置标记，返回列表时同步刷新
    if (this._shownOnce && (this.data.activeTab === 'line' || app.globalData.gearDirty)) {
      app.globalData.gearDirty = false;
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
      brands: brandOptionsFor(isLine ? 'line' : (isReel ? 'reel' : 'rod')),
      brandIdx: 0,
      typeIdx: 0,
      marketIdx: 0,
      levelIdx: 0,
      guideIdx: 0,
      guideOtherIdx: 0,
      seatIdx: 0,
      lengthIdx: 0,
      closedIdx: 0,
      tipIdx: 0,
      buttIdx: 0,
      sinkerIdx: 0,
      carbonIdx: 0,
      rodWeightIdx: 0,
      piecesIdx: 0,
      gearRatioIdx: 0,
      dragIdx: 0,
      reelWeightIdx: 0,
      retrieveIdx: 0,
      bearingIdx: 0,
      scenarioSel: [],
      keyword: '',
      showTypePill: !isReel && !isLine, // 渔轮/线组隐藏竿型筛选
      showFilterSheet: false,
    });
    this.loadData();
  },

  // 分页拉全某分类下的型号（单次查询有上限，rod 已超过 100 条）
  async _fetchAllModels(db, category) {
    const PAGE = 100;
    const all = [];
    for (let skip = 0; skip < 1000; skip += PAGE) {
      const r = await db.collection('gear_models')
        .where({ category })
        .skip(skip)
        .limit(PAGE)
        .get();
      const rows = (r && r.data) || [];
      for (let i = 0; i < rows.length; i++) all.push(rows[i]);
      if (rows.length < PAGE) break;
    }
    return all;
  },

  // ──────────────────────────────────────────
  // 数据加载
  // ──────────────────────────────────────────
  async loadData(silent) {
    if (!silent) this.setData({ loading: true });

    // 配件（线组、竿架、钓箱等）：本地介绍内容 + 云端配图/文案覆盖 + 品牌配件数量
    if (this.data.activeTab === 'line') {
      const [overrides, accData] = await Promise.all([
        fetchGuideOverrides(),
        fetchPublicAccessories(),
      ]);
      const accByCat = (accData && accData.byCategory) || {};
      // 子类型（带 parent）只在所属类型页内展示，不进列表
      const list = LINE_GUIDE
        .filter(item => !item.parent)
        .map(item => {
          const merged = mergeGuide(item, overrides[item.id]);
          // 子类型名参与搜索，搜「丸世」也能找到鱼钩类型
          merged.childNames = LINE_GUIDE
            .filter(g => g.parent === item.id)
            .map(g => g.name);
          // 本分类下的品牌配件数量（0 时列表不显示角标）
          merged.accessory_count = (accByCat[item.id] || []).length;
          return merged;
        });
      this.setData({ seriesList: list, recentList: [], seeded: true, dirtyCount: 0, loading: false });
      this.applyFilters();
      return;
    }

    try {
      const db = app.globalData.db;
      const category = this.data.activeTab === 'reel' ? 'reel' : 'rod';

      // 并行查询系列与型号：型号用于按「型号名」搜索匹配与轮座位置筛选
      // 型号数据会超过单次查询上限（rod 已 130+ 条），必须分页拉全，否则索引缺数据会漏筛
      const [res, modelRows] = await Promise.all([
        db.collection('gear_series').where({ category }).limit(100).get(),
        this._fetchAllModels(db, category),
      ]);
      const modelsRes = { data: modelRows };

      // 构建 series_id → 型号名(小写) 索引，供搜索匹配
      const modelsBySeries = {};
      // 构建 series_id → 型号规格数组：规格类筛选必须落在同一型号上，
      // 不能出现「A 型号满足长度、B 型号满足先径」这种跨型号假匹配
      const modelSpecsBySeries = {};
      (modelsRes.data || []).forEach(m => {
        const sid = m.series_id;
        if (!sid) return;
        (modelsBySeries[sid] = modelsBySeries[sid] || []).push(String(m.model || '').toLowerCase());
        (modelSpecsBySeries[sid] = modelSpecsBySeries[sid] || []).push({
          name: String(m.model || ''),
          // 渔竿规格
          length_m: Number(m.length_m) || 0,
          closed_length_cm: Number(m.closed_length_cm) || 0,
          tip_diameter_mm: Number(m.tip_diameter_mm) || 0,
          butt_diameter_mm: Number(m.butt_diameter_mm) || 0,
          carbon_percent: Number(m.carbon_percent) || 0,
          weight_g: Number(m.weight_g) || 0,
          pieces: Number(m.pieces) || 0,
          reel_seat_mm: Number(m.reel_seat_mm) || 0,
          sinkerRange: parseSinkerRange(m),
          // 渔轮规格
          gear_ratio: Number(m.gear_ratio) || 0,
          max_drag_kg: Number(m.max_drag_kg) || 0,
          max_retrieve_cm: Number(m.max_retrieve_cm) || 0,
          bearings: parseBearings(m.bearings),
        });
      });
      this._modelsBySeries = modelsBySeries;
      this._modelSpecsBySeries = modelSpecsBySeries;

      const seeded = res.data.length > 0;

      // 读取本地浏览记录
      const views = wx.getStorageSync('gear_views') || {};

      // 附加定位级别文案、竿型标签、场景标签与品牌徽标（仅作品级参考，不展示价格）
      res.data.forEach(item => {
        item.tier_label = TIER_LABELS[item.price_tier] || '';
        // 优先使用后台维护的类型标签，缺省时按 type 映射兜底
        item.type_label = item.type_label || ROD_TYPE_LABELS[item.type] || '';
        item.scenario = item.scenario || [];
        // 品牌统一按全大写展示（库里历史值可能是 Shimano / Daiwa）
        item.brand_label = brandLabel(item.brand);
        // 型号数按实际 gear_models 实时统计，避免增删型号后列表数量停在旧值
        // 没有型号时统一落到 0，避免卡片上出现「个型号」
        const counted = (modelsBySeries[item.series_id] || []).length;
        item.model_count = counted > 0 ? counted : (Number(item.model_count) || 0);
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
        // 脏数据里 brand 可能缺失，直接用 undefined 调 localeCompare 会抛错导致整页空白
        return String(a.brand || '').localeCompare(String(b.brand || ''));
      });

      // 脏数据兜底：没有系列名的文档不参与展示（否则会出现无标题、无徽标的幽灵卡片），
      // 数量提示给超管，便于用「修复装备数据」处理
      const clean = sorted.filter(item => String(item.series_name || '').trim());
      const dirtyCount = sorted.length - clean.length;

      // 最近浏览：当前分类下看过的系列，按浏览次数降序取前 5
      const recent = clean
        .filter(item => (views[item.series_id] || 0) > 0)
        .sort((a, b) => (views[b.series_id] || 0) - (views[a.series_id] || 0))
        .slice(0, 5);

      this.setData({
        seriesList: clean,
        recentList: recent,
        dirtyCount,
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

  onGuideChange(e) {
    this.setData({ guideIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  // 组合筛选：其余导环材质（与「最大导环」取交集）
  onGuideOtherChange(e) {
    this.setData({ guideOtherIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  onSeatChange(e) {
    this.setData({ seatIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  // 全长区间
  onLengthChange(e) {
    this.setData({ lengthIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  // 收竿长度区间
  onClosedChange(e) {
    this.setData({ closedIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  // 先径区间
  onTipChange(e) {
    this.setData({ tipIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  // 元径区间
  onButtChange(e) {
    this.setData({ buttIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  // 铅坠负荷号段（按型号负荷区间覆盖判断）
  onSinkerChange(e) {
    this.setData({ sinkerIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  // 含碳量区间
  onCarbonChange(e) {
    this.setData({ carbonIdx: Number(e.currentTarget.dataset.idx) });
    this.applyFilters();
  },

  // 展开/收起「竿身规格」分组：默认收起，避免筛选面板过长
  toggleSpecGroup() {
    this.setData({ specExpanded: !this.data.specExpanded });
  },

  resetFilters() {
    this.setData({
      brandIdx: 0, typeIdx: 0, marketIdx: 0, levelIdx: 0,
      guideIdx: 0, guideOtherIdx: 0, seatIdx: 0,
      lengthIdx: 0, closedIdx: 0, tipIdx: 0, buttIdx: 0,
      sinkerIdx: 0, carbonIdx: 0, keyword: '',
    });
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
    const { seriesList, brandIdx, typeIdx, marketIdx, levelIdx, guideIdx, guideOtherIdx, seatIdx, lengthIdx, closedIdx, tipIdx, buttIdx, sinkerIdx, carbonIdx, keyword } = this.data;
    const brand = this.data.brands[brandIdx] || '全部';
    const type = ROD_TYPE_OPTIONS[typeIdx].value;
    const market = MARKET_OPTIONS[marketIdx].value;
    const levelValues = LEVEL_OPTIONS[levelIdx].values;
    const guide = GUIDE_OPTIONS[guideIdx].value;
    const guideOther = GUIDE_OPTIONS[guideOtherIdx].value;
    const seat = REEL_SEAT_OPTIONS[seatIdx].value;
    const rodLen = ROD_LENGTH_OPTIONS[lengthIdx].value;
    const closedLen = CLOSED_LENGTH_OPTIONS[closedIdx].value;
    const tip = TIP_OPTIONS[tipIdx].value;
    const butt = BUTT_OPTIONS[buttIdx].value;
    const sinker = SINKER_OPTIONS[sinkerIdx].value;
    const carbon = CARBON_OPTIONS[carbonIdx].value;
    const kw = keyword.trim().toLowerCase();

    // 竿身规格条件：全部条件必须由同一个型号同时满足
    const specConditions = [];
    if (rodLen) specConditions.push(s => lengthBucket(s.length_m) === rodLen);
    if (closedLen) specConditions.push(s => closedBucket(s.closed_length_cm) === closedLen);
    if (tip) specConditions.push(s => tipBucket(s.tip_diameter_mm) === tip);
    if (butt) specConditions.push(s => buttBucket(s.butt_diameter_mm) === butt);
    if (sinker) specConditions.push(s => sinkerBandHit(s.sinkerRange, sinker));
    if (carbon) specConditions.push(s => carbonBucket(s.carbon_percent) === carbon);
    const hasSpec = specConditions.length > 0;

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

    const filtered = [];
    seriesList.forEach(item => {
      // 品牌筛选（大小写不敏感，兼容库里的旧值 Shimano / Daiwa）
      if (brand !== '全部' && !sameBrand(item.brand, brand)) return;
      // 类型筛选（仅渔竿）
      if (type && item.type !== type) return;
      // 市场筛选
      if (market && item.market !== market) return;
      // 定位级别筛选
      if (levelValues.length && levelValues.indexOf(item.price_tier) < 0) return;
      // 导环材质组合筛选：最大导环与其余导环分别匹配（两者都选时为交集）
      if (guide && item.guide_main !== guide) return;
      if (guideOther && item.guide_other !== guideOther) return;

      const specs = this._modelSpecsBySeries[item.series_id] || [];

      // 轮座位置筛选：系列内任一型号落在所选区间即算匹配
      if (seat && !specs.some(s => seatBucket(s.reel_seat_mm) === seat)) return;

      // 竿身规格：所有已选条件由同一型号同时满足，命中的型号回传到卡片上说明原因
      let hitModels = null;
      if (hasSpec) {
        hitModels = specs.filter(s => specConditions.every(fn => fn(s)));
        if (!hitModels.length) return;
      }

      // 关键词搜索 — 匹配系列名或该系列下的型号名
      if (kw) {
        const nameHit = (item.series_name || '').toLowerCase().includes(kw);
        const models = this._modelsBySeries[item.series_id] || [];
        const modelHit = models.some(m => m.indexOf(kw) >= 0);
        if (!nameHit && !modelHit) return;
      }

      // 有规格筛选时带上「匹配型号」说明；无筛选时清空，避免平时干扰
      if (hasSpec && hitModels) {
        filtered.push(Object.assign({}, item, { matchText: buildMatchText(hitModels) }));
      } else {
        filtered.push(item.matchText ? Object.assign({}, item, { matchText: '' }) : item);
      }
    });

    this.setData({ filteredList: filtered });

    // 竿身规格已选维度数（折叠时显示摘要）
    const specFilterCount =
      (lengthIdx > 0 ? 1 : 0) +
      (closedIdx > 0 ? 1 : 0) +
      (tipIdx > 0 ? 1 : 0) +
      (buttIdx > 0 ? 1 : 0) +
      (sinkerIdx > 0 ? 1 : 0) +
      (carbonIdx > 0 ? 1 : 0);

    // 筛选面板角标数量（不含关键词搜索）
    const activeFilterCount =
      (brandIdx > 0 ? 1 : 0) +
      (typeIdx > 0 ? 1 : 0) +
      (marketIdx > 0 ? 1 : 0) +
      (levelIdx > 0 ? 1 : 0) +
      (guideIdx > 0 ? 1 : 0) +
      (guideOtherIdx > 0 ? 1 : 0) +
      (seatIdx > 0 ? 1 : 0) +
      specFilterCount;
    this.setData({ activeFilterCount, specFilterCount });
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

  // 超管：新增系列（按当前 tab 预选品类），保存后自动进入详情页录型号
  createSeries() {
    const category = this.data.activeTab === 'rod' ? 'rod' : 'reel';
    wx.navigateTo({ url: `/pages/admin/gear-edit?mode=create&category=${category}` });
  },

  // 超管：已删除系列管理页
  openRemoved() {
    wx.navigateTo({ url: '/pages/admin/gear-removed' });
  },

  // 超管：配件管理页（指套 / 天平 / 串钩等品牌单品）
  openAccessories() {
    wx.navigateTo({ url: '/pages/admin/accessory-list' });
  },

  // 超管：删除「种子外残留」系列（不在种子里，不需要写删除台账）
  async deleteOrphan(e) {
    const sid = (e.currentTarget.dataset || {}).sid;
    if (!sid || this._purging) return;
    const confirm = await new Promise(resolve => {
      wx.showModal({
        title: '删除残留系列',
        content: `该系列不在内置种子中（可能是早期数据或手动新增）。确认彻底删除「${sid}」及其全部型号？`,
        confirmText: '删除',
        confirmColor: '#c0392b',
        success: r => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;

    this._purging = true;
    try {
      const res = await wx.cloud.callFunction({
        name: 'gearModelService',
        data: { action: 'deleteSeries', seriesId: sid, skipLedger: true },
      });
      const r = (res && res.result) || {};
      if (!r.ok) throw new Error(r.message || '删除失败');
      wx.showToast({ title: `已删除，含 ${r.deletedModels || 0} 个型号`, icon: 'none' });
      this.setData({ showAuditSheet: false });
      this.loadData();
    } catch (err) {
      console.error('deleteOrphan 失败', err);
      wx.showToast({ title: (err && err.message) || '删除失败', icon: 'none', duration: 2500 });
    } finally {
      this._purging = false;
    }
  },

  // ──────────────────────────────────────────
  // 超管：装备数据维护（体检 / 修复 / 同步）全部在小程序内完成
  // ──────────────────────────────────────────
  _callSeed(payload, loadingText) {
    wx.showLoading({ title: loadingText, mask: true });
    return wx.cloud.callFunction({ name: 'seedGearData', data: payload || {} })
      .then(res => {
        wx.hideLoading();
        return (res && res.result) || {};
      })
      .catch(err => {
        wx.hideLoading();
        throw err;
      });
  },

  // 体检：只读，不写任何数据；报告在页内弹层展示，可复制
  async auditData() {
    if (this._auditing) return;
    this._auditing = true;
    try {
      const r = await this._callSeed({ audit: true }, '体检中…');
      if (!r.success) throw new Error(r.error || '体检失败');
      const a = r.audit || {};

      const lines = [
        { k: '系列 / 型号', v: (a.seriesTotal || 0) + ' / ' + (a.modelTotal || 0) },
        { k: '唯一系列', v: (a.seriesUnique || 0) + ' 个' },
        { k: '重复系列', v: (a.duplicateGroups || 0) + ' 组', warn: a.duplicateGroups > 0 },
        {
          k: '空壳文档',
          v: (a.shellCount || 0) + ' 条（可删 ' + (a.removableShellCount || 0) + ' 条）',
          warn: a.shellCount > 0,
        },
        { k: '缺字段文档', v: (a.missingFieldDocCount || 0) + ' 条', warn: a.missingFieldDocCount > 0 },
        { k: '品牌写法不规范', v: (a.brandCaseCount || 0) + ' 条', warn: a.brandCaseCount > 0 },
        { k: '无型号系列', v: (a.noModelSeriesCount || 0) + ' 个' },
        {
          k: '孤儿型号系列',
          v: ((a.orphanModelSeries || []).length) + ' 个',
          warn: (a.orphanModelSeries || []).length > 0,
        },
        {
          k: '种子缺失（会新增）',
          v: ((a.seedNotInDb || []).length) + ' 个',
          warn: (a.seedNotInDb || []).length > 0,
        },
        {
          k: '库里多出（种子没有）',
          v: ((a.dbNotInSeed || []).length) + ' 个',
          warn: (a.dbNotInSeed || []).length > 0,
        },
        {
          k: '已删除（同步不再写回）',
          v: (a.removedSeedCount || 0) + ' 个',
        },
      ];

      // 明细：只列前几条，便于一眼看出是哪些系列
      const detail = [];
      (a.duplicates || []).slice(0, 5).forEach(d => {
        detail.push('重复：' + d.series_id + ' × ' + d.count);
      });
      (a.shells || []).slice(0, 5).forEach(s => {
        detail.push('空壳：' + s.series_id + (s.removable ? '（无型号，可删）' : '（有型号，建议先看数据）'));
      });
      (a.missingFields || []).slice(0, 5).forEach(s => {
        detail.push('缺字段：' + s.series_id + ' → ' + (s.missing || []).join('/'));
      });
      (a.brandCase || []).slice(0, 5).forEach(id => detail.push('品牌大小写：' + id));
      (a.seedNotInDb || []).slice(0, 5).forEach(id => detail.push('种子新增：' + id));
      (a.dbNotInSeed || []).slice(0, 5).forEach(id => detail.push('种子外残留：' + id));
      (a.removedSeedIds || []).slice(0, 5).forEach(id => detail.push('已删除：' + id));
      // 已删除但库里又被重建的：同步时会自动解除台账，这里提示一下
      (a.removedRebuiltIds || []).slice(0, 5).forEach(id => {
        detail.push('已删除但已重建：' + id + '（同步时自动解除）');
      });

      this.setData({
        auditLines: lines,
        auditDetail: detail,
        auditRemoved: a.removedSeedIds || [],
        auditOrphans: a.dbNotInSeed || [],
        showAuditSheet: true,
      });
    } catch (err) {
      console.error('auditData 失败', err);
      wx.showToast({ title: (err && err.message) || '体检失败', icon: 'none', duration: 2500 });
    } finally {
      this._auditing = false;
    }
  },

  closeAuditSheet() {
    this.setData({ showAuditSheet: false });
  },

  copyAudit() {
    const lines = (this.data.auditLines || []).map(l => l.k + '：' + l.v);
    const detail = this.data.auditDetail || [];
    wx.setClipboardData({ data: lines.concat(detail).join('\n') });
  },

  // 从体检报告直接去修复
  repairFromAudit() {
    this.setData({ showAuditSheet: false });
    this.repairData();
  },

  // 恢复某个已删除的系列：解除删除台账 → 按内置数据写回
  async restoreSeries(e) {
    const sid = (e.currentTarget.dataset || {}).sid;
    if (!sid || this._restoring) return;
    const confirm = await new Promise(resolve => {
      wx.showModal({
        title: '恢复系列',
        content: `将把「${sid}」从删除台账中移除，并按内置数据重新写回（含型号）。`,
        confirmText: '恢复',
        success: r => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;

    this._restoring = true;
    try {
      const res = await wx.cloud.callFunction({
        name: 'gearModelService',
        data: { action: 'restoreSeries', seriesId: sid },
      });
      const r = (res && res.result) || {};
      if (!r.ok) throw new Error(r.message || '恢复失败');

      const s = await this._callSeed({}, '写回中…');
      if (!s.success) throw new Error(s.error || '写回失败');
      wx.showModal({ title: '已恢复', content: s.message || '已按内置数据写回', showCancel: false });
      this.setData({ showAuditSheet: false });
      this.loadData();
    } catch (err) {
      console.error('restoreSeries 失败', err);
      wx.showToast({ title: (err && err.message) || '恢复失败', icon: 'none', duration: 2500 });
    } finally {
      this._restoring = false;
    }
  },

  // 同步：不存在则新增，已存在则只补空缺字段
  async seedData() {
    if (this._seeding) return;
    const confirm = await new Promise(resolve => {
      wx.showModal({
        title: '同步装备数据',
        content: '将按内置数据同步：缺失的系列/型号会新增；已存在的只补齐空缺字段，不覆盖已有内容。',
        confirmText: '开始同步',
        success: r => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;

    this._seeding = true;
    try {
      const r = await this._callSeed({}, '同步中…');
      if (!r.success) throw new Error(r.error || '未知错误');
      wx.showModal({ title: '同步完成', content: r.message || '内置数据已同步', showCancel: false });
      this.loadData();
    } catch (err) {
      console.error('seedData 失败', err);
      wx.showToast({ title: (err && err.message) || '同步失败', icon: 'none', duration: 2500 });
    } finally {
      this._seeding = false;
    }
  },

  // 修复：合并重复系列 → 删除空壳 → 品牌统一大写 → 增量同步 → 重算型号数
  async repairData() {
    if (this._repairing) return;
    const confirm = await new Promise(resolve => {
      wx.showModal({
        title: '修复装备数据',
        content: '将合并重复系列（保留资料最全的一条）、删除没有系列名且没有型号的空壳文档，再把品牌统一为大写并按内置数据补齐。已有内容不会被覆盖。',
        confirmText: '开始修复',
        success: r => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;

    this._repairing = true;
    try {
      const r = await this._callSeed({ repair: true }, '修复中…');
      if (!r.success) throw new Error(r.error || '未知错误');
      wx.showModal({ title: '修复完成', content: r.message || '已修复', showCancel: false });
      this.loadData();
    } catch (err) {
      console.error('repairData 失败', err);
      wx.showToast({ title: (err && err.message) || '修复失败', icon: 'none', duration: 2500 });
    } finally {
      this._repairing = false;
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
