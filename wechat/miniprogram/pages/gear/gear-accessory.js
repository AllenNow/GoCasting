// pages/gear/gear-accessory.js — 配件商品详情（指套 / 天平 / 串钩等品牌单品）
const GUIDE = require('../../utils/lineGuide');
const { brandLabel, brandBadgeChar } = require('../../utils/gearBrands');
const { getAccessory, tierValue, tierLabel } = require('../../utils/gearAccessories');

Page({
  data: {
    loading: true,
    notFound: false,
    errMsg: '',
    acc: null,          // { _id, name, brand, model, summary }
    category: null,     // { id, name }
    heroSrc: '',        // 主图（未上传不展示）
    detailImages: [],   // 细节图（未上传不展示）
    tierLabel: '',      // 价位等级文案（入门 / 进阶 / 高阶 / 旗舰，空=不展示）
    badgeChar: '',
    specs: [],
    usage: null,
  },

  onLoad(options) {
    const id = (options && options.id) || '';
    if (!id) {
      this.setData({ loading: false, notFound: true, errMsg: '缺少配件 ID' });
      return;
    }
    this._id = id;
    this.loadDetail(id);
  },

  async loadDetail(id) {
    this.setData({ loading: true, notFound: false });
    try {
      const a = await getAccessory(id);
      const base = GUIDE.find(g => g.id === a.category_id) || null;

      const detailImages = (Array.isArray(a.detail_images) ? a.detail_images : [])
        .filter(v => v && typeof v === 'string');
      const specs = (Array.isArray(a.specs) ? a.specs : [])
        .filter(s => s && (s.k || s.v));
      const u = a.usage || {};
      const usage = (u.headline || u.reason || u.tip) ? u : null;

      this.setData({
        loading: false,
        acc: {
          _id: a._id,
          name: a.name || '',
          brand: brandLabel(a.brand || ''),
          model: a.model || '',
          summary: a.summary || '',
          tier: tierValue(a.tier),
        },
        category: base ? { id: base.id, name: base.name } : null,
        heroSrc: a.main_image || '',
        detailImages,
        tierLabel: tierLabel(a.tier),
        badgeChar: brandBadgeChar(a.brand || ''),
        specs,
        usage,
      });
      wx.setNavigationBarTitle({ title: a.name || '配件详情' });
    } catch (e) {
      this.setData({
        loading: false,
        notFound: true,
        errMsg: (e && e.message) || '配件不存在或已下架',
      });
    }
  },

  goBack() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack();
    } else {
      wx.switchTab({ url: '/pages/gear/gear' });
    }
  },

  // 跳到所属分类的通用知识页（是什么 / 怎么选）
  goCategory() {
    const c = this.data.category;
    if (!c || !c.id) return;
    wx.navigateTo({ url: '/pages/gear/line-guide/line-guide?id=' + c.id });
  },

  // 主图预览
  previewHero() {
    const fileID = this.data.heroSrc;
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
});
