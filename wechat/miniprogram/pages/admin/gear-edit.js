// pages/admin/gear-edit.js — 装备系列在线编辑
const app = getApp();
const {
  MAX_IMAGE_BYTES,
  getFileSize,
  compressImageToLimit,
  makeThumbnail,
} = require('../../utils/image');
const { BRAND_EDIT_OPTIONS, brandLabel } = require('../../utils/gearBrands');

// 定位级别，与前台 TIER_LABELS 保持一致
const TIER_OPTIONS = [
  { v: 1, l: '入门' },
  { v: 2, l: '进阶' },
  { v: 3, l: '中端' },
  { v: 4, l: '高阶' },
  { v: 6, l: '顶级' },
];

// 品牌「其他」选项下标（用于手输自定义品牌）
const BRAND_CUSTOM_IDX = BRAND_EDIT_OPTIONS.indexOf('其他');

// 导环材质枚举：首项为空表示未填写（详情页不展示该项）
const GUIDE_MATERIALS = ['未填写', '不锈钢', '钛合金', 'AGS（碳纤维支架）'];

// 细节图上限：主图之外最多再传 9 张
const MAX_DETAIL_IMAGES = 9;

Page({
  data: {
    seriesId: '',
    isCreate: false,      // 新增模式：不走 updateSeries，改调 createSeries
    category: 'reel',     // 新增时的品类
    categoryOptions: [{ v: 'reel', l: '渔轮' }, { v: 'rod', l: '渔竿' }],
    categoryIdx: 0,
    seriesIdInput: '',    // 自定义系列 ID（可留空自动生成）
    saving: false,
    deleting: false,
    uploading: false,
    imageFileId: '',   // 当前选中的系列主图（cloud:// fileID）
    imageThumbFileId: '', // 列表用缩略图（cloud:// fileID），没有时列表回退原图
    detailImages: [],      // 细节图 fileID 列表（多张，按顺序展示）
    detailUploading: false,
    maxDetailImages: MAX_DETAIL_IMAGES,
    tierOptions: TIER_OPTIONS,
    brandOptions: BRAND_EDIT_OPTIONS,
    brandIdx: 0,
    brandCustom: '',
    guideMaterials: GUIDE_MATERIALS,
    guideMainIdx: 0,
    guideOtherIdx: 0,
    isRod: false,     // 仅渔竿展示导环配置
    form: {
      series_name: '',
      brand: '',
      description: '',
      official_url: '',
      price_tier: 1,
      year: '',
      type_label: '',   // 类型标签（如「振出」「远投专用轮」），列表卡片展示
      market: 'CN',     // 市场版本：CN=中国行货 / JDM=日版
      sort_order: '',   // 列表排序权重，数字越小越靠前
      features: [],     // 产品特性：[{ name }]，渔竿详情页展示
      technologies: [], // 产品技术：[{ name, description }]，渔轮详情页展示
      documents: [],    // 资料下载：[{ title, type, url }]
      // 导环配置（系列级统一规格）：混合配置 = 两个材质字段不同
      guide_main: '',
      guide_other: '',
      guide_count: '',
      guide_note: '',
      // 钓友怎么用（主观经验）：结论 / 原因 / 打法提示
      usage: { headline: '', reason: '', tip: '' },
    },
  },

  onLoad(options) {
    if (app.globalData.role !== 'super_admin') { wx.navigateBack(); return; }
    // 新增模式：空表单，只填系列资料；保存后跳详情页直接录型号
    if (options.mode === 'create') {
      const category = options.category === 'rod' ? 'rod' : 'reel';
      const categoryIdx = category === 'rod' ? 1 : 0;
      wx.setNavigationBarTitle({ title: '新增系列' });
      this.setData({
        isCreate: true,
        category,
        categoryIdx,
        isRod: category === 'rod',
      });
      return;
    }
    if (options.id) {
      this.setData({ seriesId: options.id });
      this.loadSeries(options.id);
    }
  },

  onCategoryChange(e) {
    // 兼容两种触发：picker 的 detail.value / 芯片的 dataset.value
    const raw = (e.detail && e.detail.value !== undefined && e.detail.value !== null)
      ? e.detail.value
      : e.currentTarget.dataset.value;
    const idx = Number(raw) || 0;
    const category = (this.data.categoryOptions[idx] || {}).v || 'reel';
    this.setData({ categoryIdx: idx, category, isRod: category === 'rod' });
  },

  // 离开页面时清理本次上传但未保存的图片，避免云存储残留
  onUnload() {
    if (this._saved) return;
    const ids = this._uploadedIds || [];
    if (ids.length) {
      wx.cloud.deleteFile({ fileList: ids }).catch(() => {});
    }
  },

  async loadSeries(id) {
    wx.showLoading({ title: '加载中…' });
    try {
      const db = app.globalData.db;
      const res = await db.collection('gear_series').doc(id).get();
      const s = res.data;

      // 库里历史品牌可能是 Shimano / Daiwa，先归一再匹配选项，否则会落到「其他」
      const brand = brandLabel(s.brand || '');
      let brandIdx = BRAND_EDIT_OPTIONS.indexOf(brand);
      let brandCustom = '';
      if (brandIdx < 0) {
        brandIdx = BRAND_CUSTOM_IDX;
        brandCustom = brand;
      }

      const detailImages = Array.isArray(s.detail_images) ? s.detail_images.filter(Boolean) : [];
      this.setData({
        imageFileId: s.image_fileid || '',
        imageThumbFileId: s.image_thumb_fileid || '',
        detailImages,
        brandIdx,
        brandCustom,
        'form.series_name': s.series_name || '',
        'form.brand':       brand,
        'form.description': s.description || '',
        'form.official_url': s.official_url || '',
        'form.price_tier':  s.price_tier  || 1,
        'form.year':        s.year        != null ? String(s.year) : '',
        'form.type_label':  s.type_label || '',
        'form.market':      s.market || 'CN',
        'form.sort_order':  s.sort_order != null ? String(s.sort_order) : '',
        'form.features': Array.isArray(s.features)
          ? s.features.map(f => ({ name: (f && f.name) || '' }))
          : [],
        'form.technologies': Array.isArray(s.technologies)
          ? s.technologies.map(t => ({
              name: (t && t.name) || '',
              description: (t && t.description) || '',
              tech_id: (t && t.tech_id) || '',
              logo_url: (t && t.logo_url) || '',
              image_url: (t && t.image_url) || '',
            }))
          : [],
        'form.documents': Array.isArray(s.documents)
          ? s.documents.map(d => ({
              title: (d && d.title) || '',
              type: (d && d.type) === 'link' ? 'link' : 'pdf',
              url: (d && d.url) || '',
            }))
          : [],
        'form.guide_main': s.guide_main || '',
        'form.guide_other': s.guide_other || '',
        'form.guide_count': s.guide_count != null ? String(s.guide_count) : '',
        'form.guide_note': s.guide_note || '',
        'form.usage.headline': (s.usage && s.usage.headline) || '',
        'form.usage.reason': (s.usage && s.usage.reason) || '',
        'form.usage.tip': (s.usage && s.usage.tip) || '',
        guideMainIdx: Math.max(0, GUIDE_MATERIALS.indexOf(s.guide_main || '')),
        guideOtherIdx: Math.max(0, GUIDE_MATERIALS.indexOf(s.guide_other || '')),
        isRod: s.category === 'rod',
      });
      this._savedImageFileId = s.image_fileid || '';
      this._savedThumbFileId = s.image_thumb_fileid || '';
      this._savedDetailIds = detailImages.slice();
      wx.setNavigationBarTitle({ title: '编辑：' + s.series_name });
    } catch (e) {
      wx.showToast({ title: '加载失败', icon: 'error' });
    } finally {
      wx.hideLoading();
    }
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    // 非表单字段（如新增模式的自定义系列 ID）直接写在顶层
    const patch = field === 'seriesIdInput'
      ? { seriesIdInput: e.detail.value }
      : { [`form.${field}`]: e.detail.value };
    if (field === 'brand') patch.brandCustom = e.detail.value;
    this.setData(patch);
  },

  onBrandChange(e) {
    const idx = Number(e.detail.value);
    const val = BRAND_EDIT_OPTIONS[idx];
    this.setData({
      brandIdx: idx,
      'form.brand': val === '其他' ? this.data.brandCustom : val,
    });
  },

  selectTier(e) {
    this.setData({ 'form.price_tier': Number(e.currentTarget.dataset.val) });
  },

  // 导环材质选择：field = guide_main（最大导环）/ guide_other（其余导环）
  onGuideChange(e) {
    const field = e.currentTarget.dataset.field;
    const idx = Number(e.detail.value);
    const val = idx > 0 ? GUIDE_MATERIALS[idx] : '';
    if (field === 'guide_other') {
      this.setData({ guideOtherIdx: idx, 'form.guide_other': val });
    } else {
      this.setData({ guideMainIdx: idx, 'form.guide_main': val });
    }
  },

  selectMarket(e) {
    this.setData({ 'form.market': e.currentTarget.dataset.val });
  },

  // ── 产品特性：逐条增删改 ──────────────────────────────
  addFeature() {
    const list = (this.data.form.features || []).concat([{ name: '' }]);
    this.setData({ 'form.features': list });
  },

  removeFeature(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const list = (this.data.form.features || []).slice();
    list.splice(idx, 1);
    this.setData({ 'form.features': list });
  },

  onFeatureInput(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    this.setData({ [`form.features[${idx}].name`]: e.detail.value });
  },

  // ── 产品技术（渔轮）：名称 + 说明 ─────────────────────
  addTech() {
    this.setData({ 'form.technologies': (this.data.form.technologies || []).concat([{ name: '', description: '' }]) });
  },

  removeTech(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const list = (this.data.form.technologies || []).slice();
    list.splice(idx, 1);
    this.setData({ 'form.technologies': list });
  },

  onTechInput(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const field = e.currentTarget.dataset.field;
    this.setData({ [`form.technologies[${idx}].${field}`]: e.detail.value });
  },

  // ── 资料下载：标题 + 类型 + 链接 ──────────────────────
  addDoc() {
    this.setData({ 'form.documents': (this.data.form.documents || []).concat([{ title: '', type: 'pdf', url: '' }]) });
  },

  removeDoc(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const list = (this.data.form.documents || []).slice();
    list.splice(idx, 1);
    this.setData({ 'form.documents': list });
  },

  onDocInput(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const field = e.currentTarget.dataset.field;
    this.setData({ [`form.documents[${idx}].${field}`]: e.detail.value });
  },

  selectDocType(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    this.setData({ [`form.documents[${idx}].type`]: e.currentTarget.dataset.type });
  },

  // ──────────────────────────────────────────
  // 系列图：选择 → 压缩 → 上传 → 内容安全检测
  // ──────────────────────────────────────────
  async chooseSeriesImage() {
    if (this.data.uploading) return;

    let tempPath = '';
    try {
      const res = await wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        sizeType: ['compressed'],
      });
      const file = res.tempFiles && res.tempFiles[0];
      tempPath = (file && file.tempFilePath) || '';
    } catch (e) {
      return; // 用户取消
    }
    if (!tempPath) return;

    this.setData({ uploading: true });
    wx.showLoading({ title: '处理图片…', mask: true });

    let toast = null;
    try {
      // 1. 压缩到检测接口限制以内
      const compressed = await compressImageToLimit(tempPath, MAX_IMAGE_BYTES);
      let size = 0;
      try { size = await getFileSize(compressed); } catch (e) {}
      if (size > MAX_IMAGE_BYTES) {
        toast = { title: '图片过大，请换一张', icon: 'none' };
        return;
      }

      // 2. 上传到云存储（检测接口需要 fileID）
      const extMatch = compressed.match(/\.(png|jpe?g)$/i);
      const ext = extMatch ? extMatch[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
      const cloudPath = `gear_images/${this.data.seriesId}_${Date.now()}.${ext}`;
      const up = await wx.cloud.uploadFile({ cloudPath, filePath: compressed });
      const fileID = up.fileID;
      this._uploadedIds = (this._uploadedIds || []).concat(fileID);

      // 3. 内容安全检测，未通过则删除刚上传的文件
      const check = await wx.cloud.callFunction({ name: 'checkImage', data: { fileID } });
      const r = (check && check.result) || {};
      if (!(r.safe === true && r.checked !== false)) {
        await wx.cloud.deleteFile({ fileList: [fileID] }).catch(() => {});
        this._uploadedIds = (this._uploadedIds || []).filter(id => id !== fileID);
        toast = { title: r.errMsg || '图片检测未通过', icon: 'none' };
        return;
      }

      // 4. 列表缩略图：列表卡片只显示小图，原图直出会白白消耗 CDN 流量
      let thumbId = '';
      try {
        const thumb = await makeThumbnail(compressed, 480, 60);
        if (thumb.ok) {
          const tPath = `gear_images/thumbs/${this.data.seriesId}_${Date.now()}.jpg`;
          const tUp = await wx.cloud.uploadFile({ cloudPath: tPath, filePath: thumb.path });
          thumbId = tUp.fileID || '';
          if (thumbId) this._uploadedIds = (this._uploadedIds || []).concat(thumbId);
        }
      } catch (e) {
        console.warn('[gear-edit] 缩略图生成失败，列表将回退原图:', e && e.message);
      }

      // 缩略图失败时置空，避免列表继续展示上一张图的缩略图
      this.setData({ imageFileId: fileID, imageThumbFileId: thumbId });
      // 多次更换时，清掉此前上传但已弃用的文件
      const leftovers = (this._uploadedIds || []).filter(
        id => id !== fileID && id !== thumbId &&
          id !== this._savedImageFileId && id !== this._savedThumbFileId
      );
      if (leftovers.length) {
        wx.cloud.deleteFile({ fileList: leftovers }).catch(() => {});
        this._uploadedIds = this._uploadedIds.filter(id => leftovers.indexOf(id) === -1);
      }
      toast = { title: '图片已就绪', icon: 'success' };
    } catch (e) {
      console.error('上传系列图失败', e);
      toast = { title: '图片上传失败', icon: 'error' };
    } finally {
      // loading 与 toast 共用同一浮层，先关 loading 再弹提示
      wx.hideLoading();
      this.setData({ uploading: false });
      if (toast) wx.showToast(toast);
    }
  },

  removeImage() {
    this.setData({ imageFileId: '', imageThumbFileId: '' });
  },

  previewImage() {
    const fileID = this.data.imageFileId;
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

  // ──────────────────────────────────────────
  // 细节图（多张）：选几张传几张 → 压缩 → 上传 → 内容安全检测
  // ──────────────────────────────────────────
  async chooseDetailImages() {
    if (this.data.detailUploading) return;
    const current = this.data.detailImages || [];
    const remain = MAX_DETAIL_IMAGES - current.length;
    if (remain <= 0) {
      wx.showToast({ title: `最多 ${MAX_DETAIL_IMAGES} 张细节图`, icon: 'none' });
      return;
    }

    let tempPaths = [];
    try {
      const res = await wx.chooseMedia({
        count: remain,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        sizeType: ['compressed'],
      });
      tempPaths = (res.tempFiles || []).map(f => (f && f.tempFilePath) || '').filter(Boolean);
    } catch (e) {
      return; // 用户取消
    }
    if (!tempPaths.length) return;

    this.setData({ detailUploading: true });
    wx.showLoading({ title: '处理图片…', mask: true });

    const added = [];
    let failMsg = '';
    try {
      for (let i = 0; i < tempPaths.length; i++) {
        try {
          const path = `gear_images/details/${this.data.seriesId}_${Date.now()}_${i}`;
          const fileID = await this._uploadCheckedImage(tempPaths[i], path);
          added.push(fileID);
          // 每传完一张就刷新，多图上传时界面有进度反馈
          this.setData({ detailImages: current.concat(added) });
        } catch (e) {
          failMsg = (e && e.message) || '图片上传失败';
        }
      }
    } finally {
      wx.hideLoading();
      this.setData({ detailUploading: false });
    }

    if (added.length) {
      wx.showToast({
        title: failMsg ? `已添加 ${added.length} 张，其余失败` : `已添加 ${added.length} 张细节图`,
        icon: failMsg ? 'none' : 'success',
      });
    } else if (failMsg) {
      wx.showToast({ title: failMsg, icon: 'none' });
    }
  },

  // 压缩 → 上传云存储 → 内容安全检测，返回 fileID；失败抛出带提示文案的错误
  async _uploadCheckedImage(tempPath, cloudPathNoExt) {
    const compressed = await compressImageToLimit(tempPath, MAX_IMAGE_BYTES);
    let size = 0;
    try { size = await getFileSize(compressed); } catch (e) {}
    if (size > MAX_IMAGE_BYTES) throw new Error('图片过大，请换一张');

    const extMatch = compressed.match(/\.(png|jpe?g)$/i);
    const ext = extMatch ? extMatch[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
    const up = await wx.cloud.uploadFile({
      cloudPath: `${cloudPathNoExt}.${ext}`,
      filePath: compressed,
    });
    const fileID = up.fileID;
    this._uploadedIds = (this._uploadedIds || []).concat(fileID);

    // 内容安全检测，未通过则删除刚上传的文件
    const check = await wx.cloud.callFunction({ name: 'checkImage', data: { fileID } });
    const r = (check && check.result) || {};
    if (!(r.safe === true && r.checked !== false)) {
      await wx.cloud.deleteFile({ fileList: [fileID] }).catch(() => {});
      this._uploadedIds = (this._uploadedIds || []).filter(id => id !== fileID);
      throw new Error(r.errMsg || '图片检测未通过');
    }
    return fileID;
  },

  removeDetailImage(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const list = (this.data.detailImages || []).slice();
    if (idx < 0 || idx >= list.length) return;
    list.splice(idx, 1);
    this.setData({ detailImages: list });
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

  async submit() {
    if (this.data.saving) return;
    const { form } = this.data;
    if (!form.series_name.trim()) {
      wx.showToast({ title: '系列名不能为空', icon: 'none' }); return;
    }
    const officialUrl = form.official_url.trim();
    if (officialUrl && !/^https?:\/\//i.test(officialUrl)) {
      wx.showToast({ title: '官网链接需以 http(s):// 开头', icon: 'none' }); return;
    }

    this.setData({ saving: true });
    wx.showLoading({ title: '保存中…', mask: true });
    try {
      const updateData = {
        series_name: form.series_name.trim(),
        brand: brandLabel(form.brand.trim()),
        description: form.description,
        official_url: officialUrl,
        price_tier: form.price_tier,
        year: form.year ? Number(form.year) : null,
        type_label: form.type_label.trim(),
        market: form.market,
        sort_order: form.sort_order === '' ? 0 : Number(form.sort_order),
        // 产品特性：空名称条目在云函数侧会被过滤
        features: (form.features || []).map(f => ({ name: (f.name || '').trim() })),
        technologies: (form.technologies || []).map(t => ({
          tech_id: t.tech_id || '',
          name: (t.name || '').trim(),
          description: (t.description || '').trim(),
          logo_url: t.logo_url || '',
          image_url: t.image_url || '',
        })),
        documents: (form.documents || []).map(d => ({
          title: (d.title || '').trim(),
          type: d.type === 'link' ? 'link' : 'pdf',
          url: (d.url || '').trim(),
        })),
        image_fileid: this.data.imageFileId || '',
        image_thumb_fileid: this.data.imageThumbFileId || '',
        // 细节图（选填）：空数组表示未上传，详情页不展示该区域
        detail_images: (this.data.detailImages || []).slice(),
        // 导环配置（系列级）：空串表示未填写
        guide_main: form.guide_main || '',
        guide_other: form.guide_other || '',
        guide_count: (form.guide_count === '' || !isFinite(Number(form.guide_count)))
          ? null : Number(form.guide_count),
        guide_note: (form.guide_note || '').trim(),
        // 钓友怎么用（主观经验）：三项全空时存 null，详情页不展示该卡片
        usage: (() => {
          const u = form.usage || {};
          const out = {
            headline: (u.headline || '').trim(),
            reason: (u.reason || '').trim(),
            tip: (u.tip || '').trim(),
          };
          return (out.headline || out.reason) ? out : null;
        })(),
      };

      // gear_series 前端仅有读权限，直接 update 会命中 0 条且不报错，
      // 因此统一由 gearModelService 以服务端身份写入（含超管校验）
      if (this.data.isCreate) {
        const payload = Object.assign({}, updateData, { category: this.data.category });
        const sid = (this.data.seriesIdInput || '').trim();
        if (sid) payload.series_id = sid;
        const res = await wx.cloud.callFunction({
          name: 'gearModelService',
          data: { action: 'createSeries', data: payload },
        });
        const r = (res && res.result) || {};
        if (!r.ok) throw new Error(r.message || '创建失败');

        // 创建成功后，清理本次上传但最终没用上的图片（如传完又移除的细节图）
        const keepCreate = {};
        [updateData.image_fileid, updateData.image_thumb_fileid]
          .concat(updateData.detail_images || [])
          .forEach(id => { if (id) keepCreate[id] = 1; });
        const dropped = (this._uploadedIds || []).filter(id => id && !keepCreate[id]);
        if (dropped.length) wx.cloud.deleteFile({ fileList: dropped }).catch(() => {});

        this._saved = true;
        app.globalData.gearDirty = true;
        wx.hideLoading();
        wx.showToast({ title: '已创建，请录入型号', icon: 'none', duration: 1500 });
        // 直接进详情页并自动打开规格编辑，接着录型号
        setTimeout(() => {
          wx.redirectTo({ url: `/pages/gear/gear-detail?id=${r.id}&spec=1` });
        }, 800);
        return;
      }

      const res = await wx.cloud.callFunction({
        name: 'gearModelService',
        data: { action: 'updateSeries', id: this.data.seriesId, data: updateData },
      });
      const r = (res && res.result) || {};
      if (!r.ok) {
        throw new Error(r.message || '保存失败');
      }

      // 图片被替换或移除后，删除云存储里的旧文件（主图 / 缩略图 / 细节图）
      const keep = {};
      [updateData.image_fileid, updateData.image_thumb_fileid]
        .concat(updateData.detail_images || [])
        .forEach(id => { if (id) keep[id] = 1; });
      const candidates = [this._savedImageFileId, this._savedThumbFileId]
        .concat(this._savedDetailIds || [])
        .concat(this._uploadedIds || [])
        .filter(id => id && !keep[id]);
      const leftovers = candidates.filter((id, i) => candidates.indexOf(id) === i);
      if (leftovers.length) {
        wx.cloud.deleteFile({ fileList: leftovers }).catch(() => {});
      }
      this._saved = true;
      // 让装备列表返回时静默刷新，避免继续显示旧数据
      app.globalData.gearDirty = true;

      wx.showToast({ title: '保存成功', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 1200);
    } catch (e) {
      console.error('保存失败', e);
      // 权限不足等异常会被静默吞掉的 toast 掩盖，这里用弹窗把原始错误显示出来
      const msg = (e && (e.errMsg || e.message)) || '未知错误';
      wx.showModal({
        title: '保存失败',
        content: String(msg).slice(0, 140),
        showCancel: false,
      });
    } finally {
      wx.hideLoading();
      this.setData({ saving: false });
    }
  },

  // ──────────────────────────────────────────
  // 彻底删除整个系列（含全部型号数据，不可恢复）
  // ──────────────────────────────────────────
  async deleteSeries() {
    if (this.data.deleting || this.data.saving) return;
    const name = (this.data.form.series_name || '').trim() || '该系列';

    const confirm = await new Promise(resolve => {
      wx.showModal({
        title: '删除整个系列',
        content: `将彻底删除「${name}」及其全部型号数据（物理删除，不留标记），同时从「同步装备数据」的种子里剔除，删除后无法恢复。`,
        confirmText: '彻底删除',
        confirmColor: '#c0392b',
        success: r => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;

    // 二次确认：物理删除不可恢复
    const again = await new Promise(resolve => {
      wx.showModal({
        title: '再次确认',
        content: '删除后该系列会立即从装备列表消失，之后的「同步装备数据」也不会再写回。确定继续？',
        confirmText: '确定删除',
        confirmColor: '#c0392b',
        success: r => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!again) return;

    this.setData({ deleting: true });
    wx.showLoading({ title: '删除中…', mask: true });
    try {
      const res = await wx.cloud.callFunction({
        name: 'gearModelService',
        data: { action: 'deleteSeries', seriesId: this.data.seriesId },
      });
      const r = (res && res.result) || {};
      if (!r.ok) throw new Error(r.message || '删除失败');

      // 数据删掉后，云存储里的主图 / 缩略图 / 细节图一并清理，避免留下孤儿文件
      const files = [this.data.imageFileId, this.data.imageThumbFileId]
        .concat(this.data.detailImages || [])
        .filter(id => id && String(id).indexOf('cloud://') === 0);
      if (files.length) {
        wx.cloud.deleteFile({ fileList: files }).catch(() => {});
      }
      // onUnload 还会清理未保存的图片，这里标记成已处理，避免重复删除
      this._saved = true;
      // 让装备列表返回时静默刷新，删掉的系列不应继续显示
      app.globalData.gearDirty = true;

      wx.hideLoading();
      wx.showModal({
        title: '已删除',
        content: `「${name}」及其 ${r.deletedModels || 0} 个型号已删除`
          + (r.seedRemoval ? '，同步时也不会再写回' : '；但删除台账写入失败，下次同步可能会恢复该系列'),
        showCancel: false,
      });
      setTimeout(() => wx.navigateBack(), 1000);
    } catch (e) {
      console.error('删除系列失败', e);
      wx.hideLoading();
      wx.showModal({
        title: '删除失败',
        content: String((e && (e.errMsg || e.message)) || '未知错误').slice(0, 140),
        showCancel: false,
      });
    } finally {
      this.setData({ deleting: false });
    }
  },
});
