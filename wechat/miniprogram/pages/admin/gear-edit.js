// pages/admin/gear-edit.js — 装备系列在线编辑
const app = getApp();
const {
  MAX_IMAGE_BYTES,
  getFileSize,
  compressImageToLimit,
} = require('../../utils/image');
const { BRAND_EDIT_OPTIONS } = require('../../utils/gearBrands');

// 定位级别，与前台 TIER_LABELS 保持一致
const TIER_OPTIONS = [
  { v: 1, l: '入门' },
  { v: 2, l: '进阶' },
  { v: 3, l: '中端' },
  { v: 4, l: '高阶' },
  { v: 5, l: '旗舰' },
];

// 品牌「其他」选项下标（用于手输自定义品牌）
const BRAND_CUSTOM_IDX = BRAND_EDIT_OPTIONS.indexOf('其他');

Page({
  data: {
    seriesId: '',
    saving: false,
    uploading: false,
    imageFileId: '',   // 当前选中的系列图（cloud:// fileID）
    tierOptions: TIER_OPTIONS,
    brandOptions: BRAND_EDIT_OPTIONS,
    brandIdx: 0,
    brandCustom: '',
    form: {
      series_name: '',
      brand: '',
      description: '',
      official_url: '',
      price_tier: 1,
      year: '',
    },
  },

  onLoad(options) {
    if (app.globalData.role !== 'super_admin') { wx.navigateBack(); return; }
    if (options.id) {
      this.setData({ seriesId: options.id });
      this.loadSeries(options.id);
    }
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

      const brand = s.brand || '';
      let brandIdx = BRAND_EDIT_OPTIONS.indexOf(brand);
      let brandCustom = '';
      if (brandIdx < 0) {
        brandIdx = BRAND_CUSTOM_IDX;
        brandCustom = brand;
      }

      this.setData({
        imageFileId: s.image_fileid || '',
        brandIdx,
        brandCustom,
        'form.series_name': s.series_name || '',
        'form.brand':       brand,
        'form.description': s.description || '',
        'form.official_url': s.official_url || '',
        'form.price_tier':  s.price_tier  || 1,
        'form.year':        s.year        != null ? String(s.year) : '',
      });
      this._savedImageFileId = s.image_fileid || '';
      wx.setNavigationBarTitle({ title: '编辑：' + s.series_name });
    } catch (e) {
      wx.showToast({ title: '加载失败', icon: 'error' });
    } finally {
      wx.hideLoading();
    }
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    const patch = { [`form.${field}`]: e.detail.value };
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

      this.setData({ imageFileId: fileID });
      // 多次更换时，清掉此前上传但已弃用的文件
      const leftovers = (this._uploadedIds || []).filter(
        id => id !== fileID && id !== this._savedImageFileId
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
    this.setData({ imageFileId: '' });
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
        brand: form.brand.trim(),
        description: form.description,
        official_url: officialUrl,
        price_tier: form.price_tier,
        year: form.year ? Number(form.year) : null,
        image_fileid: this.data.imageFileId || '',
        updated_at: app.globalData.db.serverDate(),
      };

      await app.globalData.db.collection('gear_series').doc(this.data.seriesId).update({
        data: updateData,
      });

      // 图片被替换或移除后，删除旧文件
      const oldFileId = this._savedImageFileId;
      if (oldFileId && oldFileId !== updateData.image_fileid) {
        wx.cloud.deleteFile({ fileList: [oldFileId] }).catch(() => {});
      }
      this._saved = true;

      wx.showToast({ title: '保存成功', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 1200);
    } catch (e) {
      console.error('保存失败', e);
      wx.showToast({ title: '保存失败', icon: 'error' });
    } finally {
      wx.hideLoading();
      this.setData({ saving: false });
    }
  },
});
