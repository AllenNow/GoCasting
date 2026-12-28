// pages/gear/gear-detail.js — 系列详情页
const app = getApp();
const { isSinglePageMode, isSinglePageError } = require('../../utils/singlePage');
const { brandLabel } = require('../../utils/gearBrands');

// 定位级别（依据官方产品线排序，仅作品级参考，不展示价格）
const TIER_LABELS = {
  1: '入门',
  2: '进阶',
  3: '中端',
  4: '高阶',
  5: '顶级',
  6: '顶级',
};

// 规格字段中的数值型字段（保存时转 number，空值转 null），其余按字符串处理
const NUMERIC_FIELDS = {
  rod: ['length_m', 'pieces', 'closed_length_cm', 'weight_g', 'tip_diameter_mm', 'butt_diameter_mm', 'standard_sinker', 'reel_seat_mm', 'carbon_percent'],
  reel: ['gear_ratio', 'max_drag_kg', 'weight_g', 'max_retrieve_cm', 'handle_length_mm'],
};

Page({
  data: {
    // 系列数据
    series: null,
    models: [],
    seriesId: '',
    heroSrc: '',          // 顶部实拍图（优先缩略图，失败回退原图）
    detailImages: [],     // 细节图列表（未上传时为空数组，页面不展示该区域）

    // 页面状态
    loading: true,
    singlePage: false,
    isAdmin: false,

    // 描述展开
    descExpanded: false,

    // 内部 Tab: 0=产品技术, 1=产品阵容/特性, 2=产品规格
    detailTab: 0,
    detailTabs: [],

    // 技术 Tab
    activeTechIdx: 0,

    // 规格表列配置
    specColumns: [],

    // 导环配置（系列级）
    guideText: '',

    // 规格编辑（仅超管）
    specEditing: false,
    editModels: [],
    draggingIdx: -1,   // 规格编辑时正在拖动的行下标
    savingSpec: false,

    // 规格对比（任意用户，选 2-3 个型号并排）
    compareMode: false,
    compareIds: [],
    compareModels: [],
  },

  onLoad(options) {
    // 单页模式（未打开过小程序的用户点开分享卡片）：云开发不可用，直接展示引导
    if (isSinglePageMode()) {
      this.setData({ singlePage: true, loading: false });
      return;
    }
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    this.setData({ isAdmin: app.globalData.role === 'super_admin' });
    if (options.id) {
      this.setData({ seriesId: options.id });
      this._recordView(options.id);   // 记录浏览
      const p = this.loadDetail(options.id);
      // 从「新增系列」跳过来：加载完直接进入规格编辑，接着录型号
      if (options.spec === '1' && app.globalData.role === 'super_admin') {
        (p || Promise.resolve()).then(() => {
          if (!this.data.series) return;
          this.startSpecEdit();
          if (!this.data.models.length) this.addModelRow();
        });
      }
    }
  },

  onShow() {
    // 从编辑页返回后刷新数据
    this.setData({ isAdmin: app.globalData.role === 'super_admin' });
    if (this.data.series && this.data.seriesId) {
      this.loadDetail(this.data.seriesId);
    }
  },

  // 管理员编辑入口
  goEdit() {
    if (!this.data.series || !this.data.series._id) return;
    wx.navigateTo({ url: '/pages/admin/gear-edit?id=' + this.data.series._id });
  },

  // 将浏览次数写入本地存储（key: gear_views）
  _recordView(seriesId) {
    try {
      const views = wx.getStorageSync('gear_views') || {};
      views[seriesId] = (views[seriesId] || 0) + 1;
      wx.setStorageSync('gear_views', views);
    } catch (e) {
      // 缓存读写失败不影响主流程
    }
  },

  // ──────────────────────────────────────────
  // 数据加载
  // ──────────────────────────────────────────
  async loadDetail(seriesId) {
    this.setData({ loading: true });
    try {
      const db = app.globalData.db;

      // 并行查询系列和型号
      const [seriesRes, modelsRes] = await Promise.all([
        db.collection('gear_series').where({ series_id: seriesId }).get(),
        db.collection('gear_models').where({ series_id: seriesId }).orderBy('sort_order', 'asc').limit(100).get(),
      ]);

      if (seriesRes.data.length === 0) {
        wx.showToast({ title: '系列不存在', icon: 'error' });
        this.setData({ loading: false });
        return;
      }

      // 同一 series_id 若存在多条记录（种子数据重复插入过），优先取已配置实拍图的那条
      const list = seriesRes.data;
      const series = list.find(s => s.image_fileid) || list[0];
      // 型号按 sort_order 升序（缺字段的排到最后，前端再兜一层，不依赖数据库排序稳定性）
      const models = (modelsRes.data || []).slice().sort((a, b) => {
        const sa = a.sort_order == null ? Number.MAX_SAFE_INTEGER : a.sort_order;
        const sb = b.sort_order == null ? Number.MAX_SAFE_INTEGER : b.sort_order;
        return sa - sb;
      });
      if (models.length && models.every(m => m.sort_order == null)) {
        console.warn('[spec] 型号均无 sort_order：云函数未部署新版本，或保存时顺序未写入');
      }
      series.scenario = series.scenario || [];
      // 钓友怎么用（主观经验）：只保留有内容的字段，没内容时整块不展示
      series.usage = this._normalizeUsage(series.usage);
      // 细节图（可选）：未上传或数据为空时页面不展示该区域
      const detailImages = (Array.isArray(series.detail_images) ? series.detail_images : [])
        .filter(v => v && typeof v === 'string');
      // 品牌统一全大写展示（库里历史值可能是 Shimano / Daiwa）
      series.brand_label = brandLabel(series.brand);

      // 导环配置（系列级统一规格，渔轮不展示）
      const guideText = this._buildGuideText(series);

      // 设置导航栏标题
      wx.setNavigationBarTitle({ title: series.series_name });

      // 根据类别配置详情 Tab 和规格列
      const isReel = series.category === 'reel';
      const detailTabs = isReel
        ? ['产品技术', '产品阵容', '产品规格']
        : ['产品技术', '产品特性', '产品规格'];

      const specColumns = isReel
        ? this._getReelColumns()
        : this._getRodColumns();

      this.setData({
        series,
        // 顶部实拍图：缩略图优先（体积约为原图 1/20），没有缩略图时回退原图
        heroSrc: series.image_thumb_fileid || series.image_fileid || '',
        detailImages,
        models,
        tierLabel: TIER_LABELS[series.price_tier] || '',
        guideText,
        detailTabs,
        specColumns,
        loading: false,
        specEditing: false,
        editModels: [],
        compareMode: false,
        compareIds: [],
        compareModels: [],
      });
    } catch (err) {
      // 单页模式下取不到云端数据，转为「前往小程序」引导而非报错
      if (isSinglePageError(err)) {
        this.setData({ singlePage: true, loading: false });
        return;
      }
      console.error('加载系列详情失败', err);
      wx.showToast({ title: '加载失败', icon: 'error' });
      this.setData({ loading: false });
    }
  },

  // 导环配置文案：共 N 个 · 最大导环 X · 其余 Y（无数据时返回空串，页面不展示）
  _buildGuideText(series) {
    const parts = [];
    if (series.guide_count) parts.push('共 ' + series.guide_count + ' 个');
    if (series.guide_main) parts.push('最大导环 ' + series.guide_main);
    if (series.guide_other) parts.push('其余 ' + series.guide_other);
    return parts.join(' · ');
  },

  // 钓友怎么用：headline / reason / tip 三个字段，全空则返回 null，页面不展示该卡片
  _normalizeUsage(usage) {
    const u = usage || {};
    const pick = v => String(v == null ? '' : v).trim();
    const out = { headline: pick(u.headline), reason: pick(u.reason), tip: pick(u.tip) };
    return (out.headline || out.reason) ? out : null;
  },

  // ──────────────────────────────────────────
  // 描述展开/收起
  // ──────────────────────────────────────────
  toggleDesc() {
    this.setData({ descExpanded: !this.data.descExpanded });
  },

  // ──────────────────────────────────────────
  // 详情 Tab 切换
  // ──────────────────────────────────────────
  onDetailTabChange(e) {
    this.setData({ detailTab: Number(e.currentTarget.dataset.idx) });
  },

  // ──────────────────────────────────────────
  // 产品技术
  // ──────────────────────────────────────────
  onTechTap(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    this.setData({ activeTechIdx: idx });
  },

  // 点击"规格对比"按钮 → 切换到规格 Tab 并进入对比选择
  onGoToSpec() {
    const patch = { detailTab: 2, specEditing: false };
    if (this.data.models.length >= 2) {
      patch.compareMode = true;
      patch.compareIds = [];
      patch.models = this.data.models.map(m => Object.assign({}, m, { _checked: false }));
    }
    this.setData(patch);
  },

  // 品牌官网入口：复制链接，由用户在浏览器打开
  onCopyOfficialUrl() {
    const url = this.data.series && this.data.series.official_url;
    if (!url) return;
    wx.setClipboardData({
      data: url,
      success: () => wx.showToast({ title: '链接已复制，请在浏览器打开', icon: 'none' }),
    });
  },

  // 顶部实拍图：缩略图加载失败时回退原图，原图也失败则隐藏整块
  onHeroError() {
    const s = this.data.series || {};
    if (s.image_fileid && this.data.heroSrc !== s.image_fileid) {
      this.setData({ heroSrc: s.image_fileid });
      return;
    }
    this.setData({ heroSrc: '' });
  },

  // 系列图预览（cloud:// fileID 需先换临时链接）
  previewSeriesImage() {
    const fileID = this.data.series && this.data.series.image_fileid;
    if (!fileID) return;
    if (fileID.indexOf('cloud://') !== 0) {
      wx.previewImage({ urls: [fileID] });
      return;
    }
    wx.cloud.getTempFileURL({ fileList: [fileID] }).then(res => {
      const item = res.fileList && res.fileList[0];
      if (item && item.tempFileURL) wx.previewImage({ urls: [item.tempFileURL] });
    }).catch(() => {});
  },

  // 细节图预览：cloud:// 先换临时链接，支持左右滑动看全部
  previewDetailImage(e) {
    const list = this.data.detailImages || [];
    const idx = Number(e.currentTarget.dataset.idx) || 0;
    if (!list.length) return;
    const cloudIds = list.filter(id => id.indexOf('cloud://') === 0);
    if (!cloudIds.length) {
      wx.previewImage({ urls: list, current: list[idx] });
      return;
    }
    wx.cloud.getTempFileURL({ fileList: cloudIds }).then(res => {
      const map = {};
      (res.fileList || []).forEach((f, i) => {
        if (f && f.tempFileURL) map[cloudIds[i]] = f.tempFileURL;
      });
      const urls = list.map(id => map[id] || id);
      wx.previewImage({ urls, current: urls[idx] });
    }).catch(() => {});
  },

  // ──────────────────────────────────────────
  // 规格列配置
  // ──────────────────────────────────────────
  _getRodColumns() {
    return [
      { key: 'model', label: '型号', sticky: true },
      { key: 'length_m', label: '全长(m)' },
      { key: 'pieces', label: '节数' },
      { key: 'closed_length_cm', label: '收竿长度(cm)' },
      { key: 'weight_g', label: '重量(g)' },
      { key: 'tip_diameter_mm', label: '先径(mm)' },
      { key: 'butt_diameter_mm', label: '元径(mm)' },
      { key: 'sinker_load', label: '铅坠负荷(号)' },
      { key: 'standard_sinker', label: '标准铅坠(号)' },
      { key: 'reel_seat_mm', label: '渔轮座(mm)' },
      { key: 'carbon_percent', label: '碳纤维(%)' },
    ];
  },

  _getReelColumns() {
    return [
      { key: 'model', label: '型号', sticky: true },
      { key: 'gear_ratio', label: '齿轮比' },
      { key: 'max_drag_kg', label: '最大耐久力(kg)' },
      { key: 'weight_g', label: '重量(g)' },
      { key: 'spool_spec', label: '线杯径/一转(mm)' },
      { key: 'line_capacity_nylon', label: '尼龙线容量(号-m)' },
      { key: 'line_capacity_pe', label: 'PE线容量(号-m)' },
      { key: 'max_retrieve_cm', label: '最大收线长(cm)' },
      { key: 'handle_length_mm', label: '手把长度(mm)' },
      { key: 'bearings', label: '培林数/罗拉' },
    ];
  },

  // ──────────────────────────────────────────
  // 规格编辑（仅超管）
  // ──────────────────────────────────────────
  startSpecEdit() {
    if (!this.data.isAdmin) return;
    const { models, specColumns } = this.data;
    this._editKeySeq = models.length;
    const editModels = models.map((m, i) => {
      const c = { _key: 'k' + i, _id: m._id };
      specColumns.forEach(col => {
        c[col.key] = this._fieldToInput(m[col.key]);
      });
      return c;
    });
    this.setData({ specEditing: true, editModels });
  },

  _fieldToInput(v) {
    if (v === null || v === undefined) return '';
    return String(v);
  },

  onSpecInput(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const field = e.currentTarget.dataset.field;
    this.setData({ [`editModels[${idx}].${field}`]: e.detail.value });
  },

  // ── 规格编辑：按住手柄上下拖动调整型号顺序 ──────────
  onRowDragStart(e) {
    this._dragIdx = Number(e.currentTarget.dataset.idx);
    this._dragY = e.touches[0].clientY;
    // 数据行固定 80rpx（输入 64 + 上下各 8），换算为 px
    const win = wx.getSystemInfoSync();
    this._rowH = Math.max(24, (win.windowWidth / 750) * 80);
    this.setData({ draggingIdx: this._dragIdx });
  },

  onRowDragMove(e) {
    if (this._dragIdx == null) return;
    const steps = Math.round((e.touches[0].clientY - this._dragY) / this._rowH);
    if (!steps) return;
    const len = this.data.editModels.length;
    const target = Math.max(0, Math.min(len - 1, this._dragIdx + steps));
    if (target === this._dragIdx) return;
    // 把当前行插到目标位置，重置基准点避免连续抖动
    const list = this.data.editModels.slice();
    const moved = list.splice(this._dragIdx, 1)[0];
    list.splice(target, 0, moved);
    this._dragIdx = target;
    this._dragY = e.touches[0].clientY;
    this.setData({ editModels: list, draggingIdx: target });
  },

  onRowDragEnd() {
    this._dragIdx = null;
    this._dragY = 0;
    this.setData({ draggingIdx: -1 });
  },

  addModelRow() {
    const blank = {
      _key: 'k' + (this._editKeySeq++),
      series_id: this.data.seriesId,
      category: this.data.series.category,
      model: '',
    };
    this.data.specColumns.forEach(col => {
      if (col.key !== 'model') blank[col.key] = '';
    });
    this.setData({ editModels: this.data.editModels.concat([blank]) });
  },

  removeModelRow(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const editModels = this.data.editModels.slice();
    editModels.splice(idx, 1);
    this.setData({ editModels });
  },

  cancelSpecEdit() {
    this.setData({ specEditing: false, editModels: [] });
  },

  async saveSpecEdit() {
    if (this.data.savingSpec) return;
    const { series, seriesId, editModels, specColumns } = this.data;
    const category = series.category;

    // 校验：型号名不能为空
    for (let i = 0; i < editModels.length; i++) {
      if (!String(editModels[i].model || '').trim()) {
        wx.showToast({ title: '第 ' + (i + 1) + ' 个型号名不能为空', icon: 'none' });
        return;
      }
    }

    this.setData({ savingSpec: true });
    wx.showLoading({ title: '保存中…', mask: true });
    try {
      // 组装规格数据（_parseFieldValue 完成数值/字符串归一化）
      const payload = editModels.map((m, idx) => {
        // 数组顺序即展示顺序：写入 sort_order 供查询排序，拖动排序后重进仍保持
        const data = { series_id: seriesId, category, sort_order: idx };
        specColumns.forEach(col => {
          const key = col.key;
          if (key === 'model') {
            data.model = String(m.model || '').trim();
          } else {
            data[key] = this._parseFieldValue(key, m[key], category);
          }
        });
        if (m._id) data._id = m._id;
        return data;
      });

      const originalIds = this.data.models.map(m => m._id);
      const keptIds = editModels.map(m => m._id).filter(Boolean);
      const deletedIds = originalIds.filter(id => keptIds.indexOf(id) < 0);

      const res = await wx.cloud.callFunction({
        name: 'gearModelService',
        data: { action: 'saveSpecs', seriesId, category, models: payload, deletedIds },
      });
      const r = res.result || {};
      if (!r.ok) {
        throw new Error(r.message || '保存失败');
      }

      this.setData({ specEditing: false, editModels: [], savingSpec: false });
      wx.showToast({ title: '规格已保存', icon: 'success' });
      this.loadDetail(seriesId);
    } catch (err) {
      console.error('保存规格失败', err);
      wx.showToast({ title: err.message || '保存失败', icon: 'error' });
      this.setData({ savingSpec: false });
    } finally {
      wx.hideLoading();
    }
  },

  _parseFieldValue(key, val, category) {
    const s = String(val == null ? '' : val).trim();
    if (s === '') return null;
    const numericFields = NUMERIC_FIELDS[category] || [];
    if (numericFields.indexOf(key) >= 0) {
      const n = Number(s);
      return isNaN(n) ? null : n;
    }
    return s;
  },

  // ──────────────────────────────────────────
  // 规格对比（选 2-3 个型号并排）
  // ──────────────────────────────────────────
  toggleCompare() {
    if (this.data.compareMode) {
      this.setData({ compareMode: false, compareIds: [] });
    } else {
      const models = this.data.models.map(m => Object.assign({}, m, { _checked: false }));
      this.setData({ compareMode: true, compareIds: [], models });
    }
  },

  onToggleCompareModel(e) {
    const id = e.currentTarget.dataset.id;
    const models = this.data.models.map(m => {
      if (m._id !== id) return m;
      return Object.assign({}, m, { _checked: !m._checked });
    });
    const ids = models.filter(m => m._checked).map(m => m._id);
    if (ids.length > 3) {
      wx.showToast({ title: '最多选择 3 个型号', icon: 'none' });
      return;
    }
    this.setData({ models, compareIds: ids });
  },

  startCompare() {
    const { compareIds, models } = this.data;
    if (compareIds.length < 2) {
      wx.showToast({ title: '至少选择 2 个型号', icon: 'none' });
      return;
    }
    const compareModels = models.filter(m => compareIds.indexOf(m._id) >= 0);
    this.setData({ compareMode: false, compareModels });
  },

  closeCompare() {
    this.setData({ compareModels: [] });
  },

  // ──────────────────────────────────────────
  // 补充资料点击
  // ──────────────────────────────────────────
  onDocTap(e) {
    const doc = e.currentTarget.dataset.doc;
    if (doc && doc.url) {
      wx.setClipboardData({
        data: doc.url,
        success: () => wx.showToast({ title: '链接已复制', icon: 'none' }),
      });
    }
  },

  // ──────────────────────────────────────────
  // 分享
  // ──────────────────────────────────────────
  onShareAppMessage() {
    const s = this.data.series;
    return {
      title: s ? s.series_name + ' · 装备参考' : 'GoCasting 装备参考',
      path: '/pages/gear/gear-detail?id=' + (this.data.seriesId || ''),
    };
  },

  onShareTimeline() {
    const s = this.data.series;
    return {
      title: s ? s.series_name + ' · 装备参考' : 'GoCasting 装备参考',
      query: 'id=' + (this.data.seriesId || ''),
    };
  },

});
