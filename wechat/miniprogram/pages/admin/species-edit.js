// pages/admin/species-edit.js — 鱼种资料编辑（仅超级管理员）
// 覆盖鱼种图鉴页面上展示的全部字段
const { MAX_IMAGE_BYTES, getFileSize, compressImageToLimit } = require('../../utils/image');

const DEFAULT_CATEGORIES = ['鱚科', '石首鱼科', '鲷科', '鲻科', '鲾科', '隆头鱼科', '其他'];

// 与云函数 speciesService 的白名单保持一致
const FIELDS = [
  'name', 'en', 'pinyin', 'latin', 'icon', 'category', 'color',
  'habitat', 'season', 'size', 'weight',
  'bait', 'rig', 'rodPower', 'tips', 'alias',
  'image', 'imageCredit', 'imageSource',
];

// 主题色预设：沿用现有鱼种的配色
const COLOR_PRESETS = [
  '#b8a060', '#c0c8b0', '#2d3a4a', '#d4a030', '#4a7a5a',
  '#3a6a8a', '#8a6080', '#5a4a3a', '#a07840', '#6a8870',
];

Page({
  data: {
    id: 0,
    loading: true,
    saving: false,
    uploading: false,
    categories: DEFAULT_CATEGORIES,
    catIdx: 0,
    colorPresets: COLOR_PRESETS,
    form: {},
  },

  onLoad(options) {
    const id = Number(options && options.id);
    if (!id) {
      wx.showToast({ title: '缺少鱼种 ID', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 800);
      return;
    }
    this.setData({ id });
    this._uploadedIds = [];
    this._saved = false;
    this._load(id);
  },

  onUnload() {
    // 没保存就离开：清掉本次上传的图片，避免云存储堆积
    if (!this._saved && this._uploadedIds && this._uploadedIds.length) {
      wx.cloud.deleteFile({ fileList: this._uploadedIds }).catch(() => {});
    }
  },

  async _load(id) {
    wx.showLoading({ title: '加载中', mask: true });
    try {
      const res = await wx.cloud.callFunction({
        name: 'speciesService',
        data: { action: 'detail', id },
      });
      const r = (res && res.result) || {};
      if (!r.ok) throw new Error(r.message || '加载失败');

      const categories = (r.categories && r.categories.length) ? r.categories : DEFAULT_CATEGORIES;
      const item = r.item || {};
      const form = {};
      FIELDS.forEach(k => { form[k] = item[k] == null ? '' : String(item[k]); });
      form.sort_order = item.sort_order == null ? String(id) : String(item.sort_order);

      let catIdx = categories.indexOf(item.category || '其他');
      if (catIdx < 0) catIdx = categories.length - 1;

      this.setData({ categories, catIdx, form, loading: false });
    } catch (e) {
      console.error('鱼种资料加载失败', e);
      this.setData({ loading: false });
      wx.showToast({ title: e.message || '加载失败', icon: 'none' });
    } finally {
      wx.hideLoading();
    }
  },

  // ── 文本字段 ──
  onInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ ['form.' + field]: e.detail.value });
  },

  onCategoryChange(e) {
    this.setData({ catIdx: Number(e.detail.value) });
  },

  selectColor(e) {
    const color = e.currentTarget.dataset.color;
    if (!color) return;
    this.setData({ 'form.color': color });
  },

  // ── 实拍图：选择 → 压缩 → 上传 → 内容安全检测 ──
  async chooseImage() {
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
      const cloudPath = `species_images/${this.data.id}_${Date.now()}.${ext}`;
      const up = await wx.cloud.uploadFile({ cloudPath, filePath: compressed });
      const fileID = up.fileID;
      this._uploadedIds = (this._uploadedIds || []).concat(fileID);

      const check = await wx.cloud.callFunction({ name: 'checkImage', data: { fileID } });
      const cr = (check && check.result) || {};
      if (!(cr.safe === true && cr.checked !== false)) {
        await wx.cloud.deleteFile({ fileList: [fileID] }).catch(() => {});
        this._uploadedIds = (this._uploadedIds || []).filter(x => x !== fileID);
        toast = { title: cr.errMsg || '图片检测未通过', icon: 'none' };
        return;
      }

      this.setData({ 'form.image': fileID });
      toast = { title: '图片已就绪', icon: 'success' };
    } catch (e) {
      console.error('上传鱼种图片失败', e);
      toast = { title: '图片上传失败', icon: 'error' };
    } finally {
      wx.hideLoading();
      this.setData({ uploading: false });
      if (toast) wx.showToast(toast);
    }
  },

  removeImage() {
    this.setData({ 'form.image': '' });
  },

  previewImage() {
    const fileID = this.data.form.image;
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

  // ── 保存 ──
  async submit() {
    if (this.data.saving) return;
    const f = this.data.form;

    if (!String(f.name || '').trim()) {
      wx.showToast({ title: '名称不能为空', icon: 'none' });
      return;
    }
    const color = String(f.color || '').trim();
    if (color && !/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(color)) {
      wx.showToast({ title: '主题色需为 #RRGGBB 格式', icon: 'none' });
      return;
    }
    const order = Number(f.sort_order);
    if (f.sort_order !== '' && (!isFinite(order))) {
      wx.showToast({ title: '排序需为数字', icon: 'none' });
      return;
    }

    const data = {};
    FIELDS.forEach(k => { data[k] = String(f[k] == null ? '' : f[k]).trim(); });
    data.category = this.data.categories[this.data.catIdx];
    data.sort_order = isFinite(order) ? Math.round(order) : this.data.id;

    this.setData({ saving: true });
    wx.showLoading({ title: '保存中…', mask: true });
    try {
      const res = await wx.cloud.callFunction({
        name: 'speciesService',
        data: { action: 'save', id: this.data.id, data },
      });
      const r = (res && res.result) || {};
      if (!r.ok) throw new Error(r.message || '保存失败');
      this._saved = true;
      wx.hideLoading();
      wx.showToast({ title: '已保存', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 600);
    } catch (e) {
      wx.hideLoading();
      console.error('鱼种资料保存失败', e);
      wx.showToast({ title: e.message || '保存失败', icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  },
});
