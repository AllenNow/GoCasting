// pages/admin/accessory-edit.js — 配件商品新增 / 编辑（指套 / 天平 / 串钩等品牌单品）
const app = getApp();
const GUIDE = require('../../utils/lineGuide');
const {
  MAX_IMAGE_BYTES,
  getFileSize,
  compressImageToLimit,
  makeThumbnail,
} = require('../../utils/image');
const { BRAND_EDIT_OPTIONS, brandLabel } = require('../../utils/gearBrands');
const {
  isProductCategory,
  TIER_OPTIONS,
  tierValue,
  getAccessory,
  saveAccessory,
  deleteAccessory,
} = require('../../utils/gearAccessories');

const BRAND_CUSTOM_IDX = BRAND_EDIT_OPTIONS.indexOf('其他');
const MAX_DETAIL_IMAGES = 9;

// 可挂商品的分类（按 lineGuide 顶层顺序，排除钩型/结法/类型等知识页）
function categoryOptions() {
  return GUIDE
    .filter(g => !g.parent && isProductCategory(g.id))
    .map(g => ({ id: g.id, name: g.name }));
}

Page({
  data: {
    id: '',
    isCreate: true,
    saving: false,
    deleting: false,
    uploading: false,
    detailUploading: false,
    maxDetailImages: MAX_DETAIL_IMAGES,
    imageFileId: '',       // 主图 fileID
    imageThumbFileId: '',  // 列表缩略图 fileID
    detailImages: [],      // 细节图 fileID 列表
    categories: [],
    categoryIdx: 0,
    brandOptions: BRAND_EDIT_OPTIONS,
    brandIdx: 0,
    brandCustom: '',
    tierOptions: TIER_OPTIONS,
    form: {
      brand: '',
      name: '',
      model: '',
      summary: '',
      tier: 0,        // 价位等级：1 入门 / 2 进阶 / 3 高阶 / 4 旗舰，0 不展示
      sort: '',       // 排序权重，越小越靠前
      status: 'published',
      specs: [],      // 规格参数 [{ k, v }]
      usage: { headline: '', reason: '', tip: '' },
    },
  },

  onLoad(options) {
    if (app.globalData.role !== 'super_admin') { wx.navigateBack(); return; }
    const cats = categoryOptions();
    this.setData({ categories: cats });

    if (options && options.id) {
      wx.setNavigationBarTitle({ title: '编辑配件' });
      this.setData({ id: options.id, isCreate: false });
      this.loadAccessory(options.id);
      return;
    }

    wx.setNavigationBarTitle({ title: '新增配件' });
    let idx = 0;
    if (options && options.category) {
      const i = cats.findIndex(c => c.id === options.category);
      if (i >= 0) idx = i;
    }
    this.setData({ isCreate: true, categoryIdx: idx });
  },

  // 离开页面时清理本次上传但未保存的图片，避免云存储残留
  onUnload() {
    if (this._saved) return;
    const ids = this._uploadedIds || [];
    if (ids.length) wx.cloud.deleteFile({ fileList: ids }).catch(() => {});
  },

  async loadAccessory(id) {
    wx.showLoading({ title: '加载中…' });
    try {
      const a = await getAccessory(id);
      const cats = this.data.categories || [];
      let catIdx = cats.findIndex(c => c.id === a.category_id);
      if (catIdx < 0) catIdx = 0;

      const brand = brandLabel(a.brand || '');
      let brandIdx = BRAND_EDIT_OPTIONS.indexOf(brand);
      let brandCustom = '';
      if (brandIdx < 0) {
        brandIdx = BRAND_CUSTOM_IDX;
        brandCustom = brand;
      }

      const detailImages = Array.isArray(a.detail_images) ? a.detail_images.filter(Boolean) : [];

      this.setData({
        categoryIdx: catIdx,
        brandIdx,
        brandCustom,
        imageFileId: a.main_image || '',
        imageThumbFileId: a.main_thumb || '',
        detailImages,
        'form.brand': brand,
        'form.name': a.name || '',
        'form.model': a.model || '',
        'form.summary': a.summary || '',
        'form.tier': tierValue(a.tier),
        'form.sort': a.sort != null ? String(a.sort) : '',
        'form.status': a.status === 'hidden' ? 'hidden' : 'published',
        'form.specs': Array.isArray(a.specs)
          ? a.specs.map(s => ({ k: (s && s.k) || '', v: (s && s.v) || '' }))
          : [],
        'form.usage.headline': (a.usage && a.usage.headline) || '',
        'form.usage.reason': (a.usage && a.usage.reason) || '',
        'form.usage.tip': (a.usage && a.usage.tip) || '',
      });
      this._savedImageFileId = a.main_image || '';
      this._savedThumbFileId = a.main_thumb || '';
      this._savedDetailIds = detailImages.slice();
    } catch (e) {
      wx.showModal({
        title: '加载失败',
        content: (e && e.message) || '配件不存在或已删除',
        showCancel: false,
        success: () => wx.navigateBack(),
      });
    } finally {
      wx.hideLoading();
    }
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ [`form.${field}`]: e.detail.value });
  },

  onCategoryChange(e) {
    const idx = Number(e.detail && e.detail.value) || 0;
    this.setData({ categoryIdx: idx });
  },

  onBrandChange(e) {
    const idx = Number(e.detail && e.detail.value) || 0;
    const next = { brandIdx: idx };
    if (BRAND_EDIT_OPTIONS[idx] !== '其他') next['form.brand'] = BRAND_EDIT_OPTIONS[idx];
    this.setData(next);
  },

  selectStatus(e) {
    const v = e.currentTarget.dataset.val === 'hidden' ? 'hidden' : 'published';
    this.setData({ 'form.status': v });
  },

  // 价位等级：选中的值再点一次可取消，取消后前台不展示
  selectTier(e) {
    const v = Number(e.currentTarget.dataset.val) || 0;
    this.setData({ 'form.tier': this.data.form.tier === v ? 0 : v });
  },

  // ── 规格参数：自由键值对，逐行增删改 ──────────────────
  addSpec() {
    if ((this.data.form.specs || []).length >= 16) {
      wx.showToast({ title: '最多 16 行规格', icon: 'none' });
      return;
    }
    this.setData({ 'form.specs': (this.data.form.specs || []).concat([{ k: '', v: '' }]) });
  },

  removeSpec(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const list = (this.data.form.specs || []).slice();
    if (idx < 0 || idx >= list.length) return;
    list.splice(idx, 1);
    this.setData({ 'form.specs': list });
  },

  onSpecInput(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const field = e.currentTarget.dataset.field;
    this.setData({ [`form.specs[${idx}].${field}`]: e.detail.value });
  },

  // ──────────────────────────────────────────
  // 主图：选择 → 压缩 → 上传 → 内容安全检测 → 列表缩略图
  // ──────────────────────────────────────────
  async chooseMainImage() {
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
      const compressed = await compressImageToLimit(tempPath, MAX_IMAGE_BYTES);
      let size = 0;
      try { size = await getFileSize(compressed); } catch (e) {}
      if (size > MAX_IMAGE_BYTES) {
        toast = { title: '图片过大，请换一张', icon: 'none' };
        return;
      }

      const extMatch = compressed.match(/\.(png|jpe?g)$/i);
      const ext = extMatch ? extMatch[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
      const key = this.data.id || 'new';
      const up = await wx.cloud.uploadFile({
        cloudPath: `accessory_images/${key}_${Date.now()}.${ext}`,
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
        toast = { title: r.errMsg || '图片检测未通过', icon: 'none' };
        return;
      }

      // 列表用缩略图：小图直出原图会浪费 CDN 流量
      let thumbId = '';
      try {
        const thumb = await makeThumbnail(compressed, 480, 60);
        if (thumb.ok) {
          const tUp = await wx.cloud.uploadFile({
            cloudPath: `accessory_images/thumbs/${key}_${Date.now()}.jpg`,
            filePath: thumb.path,
          });
          thumbId = tUp.fileID;
          this._uploadedIds = (this._uploadedIds || []).concat(thumbId);
        }
      } catch (e) {
        console.warn('生成主图缩略图失败', e);
      }

      // 上一次上传但未保存的图片会记录在 _uploadedIds 中，保存/离开时统一清理；
      // 已保存的旧主图/缩略图由云函数在 update 时清理
      this.setData({ imageFileId: fileID, imageThumbFileId: thumbId });
      toast = { title: '主图已更新', icon: 'success' };
    } catch (e) {
      toast = { title: (e && e.message) || '图片上传失败', icon: 'none' };
    } finally {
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
          const key = this.data.id || 'new';
          const path = `accessory_images/details/${key}_${Date.now()}_${i}`;
          const fileID = await this._uploadCheckedImage(tempPaths[i], path);
          added.push(fileID);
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
  // 保存 / 删除
  // ──────────────────────────────────────────
  async submit() {
    if (this.data.saving) return;
    const cats = this.data.categories || [];
    const cat = cats[this.data.categoryIdx] || {};
    const form = this.data.form;

    const brand = BRAND_EDIT_OPTIONS[this.data.brandIdx] === '其他'
      ? String(form.brand || '').trim()
      : BRAND_EDIT_OPTIONS[this.data.brandIdx];
    const name = String(form.name || '').trim();

    if (!cat.id) { wx.showToast({ title: '请选择配件分类', icon: 'none' }); return; }
    if (!brand) { wx.showToast({ title: '请填写品牌', icon: 'none' }); return; }
    if (!name) { wx.showToast({ title: '请填写配件名称', icon: 'none' }); return; }

    const payload = {
      category_id: cat.id,
      brand,
      name,
      model: String(form.model || '').trim(),
      summary: String(form.summary || '').trim(),
      tier: form.tier || 0,
      sort: String(form.sort == null ? '' : form.sort).trim(),
      status: form.status === 'hidden' ? 'hidden' : 'published',
      specs: (form.specs || []).filter(r => r && (String(r.k || '').trim() || String(r.v || '').trim())),
      main_image: this.data.imageFileId || '',
      main_thumb: this.data.imageThumbFileId || '',
      detail_images: (this.data.detailImages || []).slice(),
      usage: form.usage || {},
    };

    this.setData({ saving: true });
    wx.showLoading({ title: '保存中…', mask: true });
    try {
      await saveAccessory(payload, this.data.isCreate ? '' : this.data.id);

      // 清理本次上传但最终没保存的图片（传完又移除/更换的），已保存的旧图由云函数清理
      const keep = {};
      [payload.main_image, payload.main_thumb]
        .concat(payload.detail_images || [])
        .forEach(id => { if (id) keep[id] = 1; });
      const dropped = (this._uploadedIds || [])
        .filter(id => id && !keep[id])
        .filter((v, i, a) => a.indexOf(v) === i);
      if (dropped.length) wx.cloud.deleteFile({ fileList: dropped }).catch(() => {});

      this._saved = true;
      wx.hideLoading();
      wx.showToast({ title: this.data.isCreate ? '已新增' : '已保存', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 400);
    } catch (e) {
      wx.hideLoading();
      wx.showModal({
        title: '保存失败',
        content: (e && e.message) || '请稍后重试',
        showCancel: false,
      });
    } finally {
      this.setData({ saving: false });
    }
  },

  async deleteItem() {
    if (this.data.deleting || this.data.isCreate) return;
    const confirm = await new Promise(resolve => {
      wx.showModal({
        title: '删除配件',
        content: '确认彻底删除该配件？主图与细节图会一并清理，不可恢复。',
        confirmText: '删除',
        confirmColor: '#c0392b',
        success: r => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;

    this.setData({ deleting: true });
    wx.showLoading({ title: '删除中…', mask: true });
    try {
      await deleteAccessory(this.data.id);
      this._saved = true; // 云函数已清理云存储文件，避免 onUnload 重复处理
      wx.hideLoading();
      wx.showToast({ title: '已删除', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 400);
    } catch (e) {
      wx.hideLoading();
      wx.showToast({ title: (e && e.message) || '删除失败', icon: 'none' });
    } finally {
      this.setData({ deleting: false });
    }
  },
});
