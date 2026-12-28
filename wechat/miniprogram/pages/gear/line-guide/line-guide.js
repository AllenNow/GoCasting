// pages/gear/line-guide/line-guide.js — 线组与配件介绍详情
const app = getApp();
const GUIDE = require('../../../utils/lineGuide');
const {
  fetchGuideOverrides,
  mergeGuide,
  saveGuideImage,
  removeGuideImage,
  chooseAndUpload,
  isUserCancel,
} = require('../../../utils/guideImages');
const { brandLabel, brandBadgeChar } = require('../../../utils/gearBrands');
const { fetchPublicAccessories, tierValue, tierLabel } = require('../../../utils/gearAccessories');

Page({
  data: {
    item: null,
    imageFileId: '',
    isAdmin: false,
    children: [],
    accessories: [],   // 本分类下的品牌配件（没有时不展示该区块）
  },

  onLoad(options) {
    const id = (options && options.id) || '';
    const base = GUIDE.find(g => g.id === id) || GUIDE[0];
    this._id = base.id;
    this._base = base;
    // 子类型列表：details 页只展示名称与一句话说明，点击进入独立页面
    const children = GUIDE
      .filter(g => g.parent === base.id)
      .map(g => ({ id: g.id, name: g.name, tagline: g.tagline }));
    // 仅超级管理员可编辑配件内容与配图
    this.setData({ isAdmin: app.globalData.role === 'super_admin', item: base, children });
    wx.setNavigationBarTitle({ title: base.name });
    this.refreshContent();
    this.loadAccessories();
  },

  onShow() {
    this.setData({ isAdmin: app.globalData.role === 'super_admin' });
    // 从编辑页返回时刷新文案与配图
    if (this._shownOnce) {
      this.refreshContent();
      this.loadAccessories();
    }
    this._shownOnce = true;
  },

  // 内置内容 + 云端覆盖（文案/配图）
  async refreshContent() {
    const overrides = await fetchGuideOverrides();
    const item = mergeGuide(this._base, overrides[this._id]);
    this.setData({ item, imageFileId: item.image_fileid || '' });
    wx.setNavigationBarTitle({ title: item.name });
  },

  // 本分类下的品牌配件（gear_accessories，只读已发布）
  async loadAccessories() {
    const id = this._id;
    if (!id) return;
    const data = await fetchPublicAccessories();
    const rows = (data.byCategory[id] || []).map(a => {
      const specs = (Array.isArray(a.specs) ? a.specs : []).filter(s => s && (s.k || s.v));
      return {
        _id: a._id,
        brand: brandLabel(a.brand || ''),
        name: a.name || '',
        thumb: a.main_thumb || a.main_image || '',
        badge_char: brandBadgeChar(a.brand || ''),
        tier: tierValue(a.tier),
        tier_label: tierLabel(a.tier),
        spec_text: specs.slice(0, 2)
          .map(s => [s.k, s.v].filter(Boolean).join(' '))
          .filter(Boolean)
          .join(' · '),
      };
    });
    this.setData({ accessories: rows });
  },

  // 进入配件详情
  onGoAccessory(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/gear/gear-accessory?id=' + id });
  },

  // 超级管理员：进入内容编辑页
  goEditContent() {
    if (!this._id) return;
    wx.navigateTo({ url: '/pages/admin/guide-edit/guide-edit?id=' + this._id });
  },

  // 进入某个具体类型页
  onGoChild(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/gear/line-guide/line-guide?id=' + id });
  },

  // 配图预览（cloud:// fileID 需先换临时链接）
  previewCover() {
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

  // 管理员：上传 / 更换配图（压缩 → 检测 → 上传 → 存映射）
  async onAdminUpload() {
    if (!this.data.item || this._uploading) return;
    this._uploading = true;

    let toast = null;
    try {
      const fileID = await chooseAndUpload(
        this.data.item.id,
        () => wx.showLoading({ title: '处理图片…', mask: true })
      );
      const saved = await saveGuideImage(this.data.item.id, fileID);
      if (!saved) {
        await wx.cloud.deleteFile({ fileList: [fileID] }).catch(() => {});
        throw new Error('保存失败，请稍后重试');
      }
      this.setData({ imageFileId: fileID });
      toast = { title: '图片已更新', icon: 'success' };
    } catch (e) {
      if (!isUserCancel(e)) {
        toast = { title: e.message || '上传失败', icon: 'none' };
      }
    } finally {
      wx.hideLoading();
      this._uploading = false;
      if (toast) wx.showToast(toast);
    }
  },

  // 管理员：移除配图
  onAdminRemove() {
    if (!this.data.item) return;
    wx.showModal({
      title: '移除配图',
      content: '移除后该品类回到纯文字展示，确定吗？',
      confirmText: '移除',
      confirmColor: '#c2453a',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '移除中…', mask: true });
        const ok = await removeGuideImage(this.data.item.id);
        wx.hideLoading();
        if (ok) {
          this.setData({ imageFileId: '' });
          wx.showToast({ title: '已移除', icon: 'success' });
        } else {
          wx.showToast({ title: '移除失败', icon: 'error' });
        }
      },
    });
  },
});
