// 配件管理：汇总所有配件分类下的品牌单品，支持新增 / 编辑 / 隐藏 / 删除
const app = getApp();
const GUIDE = require('../../utils/lineGuide');
const { brandLabel, brandBadgeChar } = require('../../utils/gearBrands');
const {
  isProductCategory,
  fetchAllAccessories,
  saveAccessory,
  deleteAccessory,
  tierValue,
  tierLabel,
} = require('../../utils/gearAccessories');

// 可挂商品的分类（按 lineGuide 顶层顺序，排除钩型/结法/类型等知识页）
function categoryList() {
  return GUIDE
    .filter(g => !g.parent && isProductCategory(g.id))
    .map(g => ({ id: g.id, name: g.name }));
}

Page({
  data: {
    loading: true,
    groups: [],
    total: 0,
    busy: false,
  },

  onLoad() {
    if (app.globalData.role !== 'super_admin') { wx.navigateBack(); return; }
    this._cats = categoryList();
  },

  onShow() {
    if (app.globalData.role !== 'super_admin') return;
    this.loadList();
  },

  async loadList() {
    this.setData({ loading: true });
    try {
      const rows = await fetchAllAccessories();
      const cats = this._cats || categoryList();
      const nameMap = {};
      cats.forEach(c => { nameMap[c.id] = c.name; });

      const byCat = {};
      rows.forEach(d => {
        const cid = d.category_id || '';
        if (!byCat[cid]) byCat[cid] = [];
        byCat[cid].push({
          _id: d._id,
          brand: brandLabel(d.brand || ''),
          name: d.name || '',
          thumb: d.main_thumb || d.main_image || '',
          badge_char: brandBadgeChar(d.brand || ''),
          tier: tierValue(d.tier),
          tier_text: tierLabel(d.tier),
          spec_text: (d.specs || []).slice(0, 2)
            .map(s => [s && s.k, s && s.v].filter(Boolean).join(' '))
            .filter(Boolean)
            .join(' · '),
          hidden: (d.status || 'published') !== 'published',
        });
      });

      // 按 lineGuide 分类顺序分组，未归类/未知分类放最后
      const groups = [];
      cats.forEach(c => {
        if (byCat[c.id] && byCat[c.id].length) {
          groups.push({ id: c.id, name: c.name, items: byCat[c.id] });
          delete byCat[c.id];
        }
      });
      Object.keys(byCat).forEach(cid => {
        if (byCat[cid].length) {
          groups.push({ id: cid || 'unknown', name: nameMap[cid] || '未分类', items: byCat[cid] });
        }
      });

      this.setData({ groups, total: rows.length, loading: false });
    } catch (e) {
      console.error('加载配件失败', e);
      this.setData({ loading: false });
      wx.showToast({ title: (e && e.message) || '加载失败', icon: 'none' });
    }
  },

  addAccessory() {
    wx.navigateTo({ url: '/pages/admin/accessory-edit?mode=create' });
  },

  onEdit(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/admin/accessory-edit?id=' + id });
  },

  // 隐藏 / 恢复显示（只影响前台展示，不删数据）
  async toggleStatus(e) {
    const ds = e.currentTarget.dataset || {};
    const id = ds.id;
    const hidden = ds.hidden === true || ds.hidden === 'true';
    if (!id || this.data.busy) return;
    this.setData({ busy: true });
    try {
      await saveAccessory({ status: hidden ? 'published' : 'hidden' }, id);
      wx.showToast({ title: hidden ? '已恢复显示' : '已隐藏', icon: 'success' });
      await this.loadList();
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '操作失败', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async removeAccessory(e) {
    const ds = e.currentTarget.dataset || {};
    const id = ds.id;
    const name = ds.name || '该配件';
    if (!id || this.data.busy) return;
    const confirm = await new Promise(resolve => {
      wx.showModal({
        title: '删除配件',
        content: `确认彻底删除「${name}」？主图与细节图会一并清理，不可恢复。`,
        confirmText: '删除',
        confirmColor: '#c0392b',
        success: r => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;
    this.setData({ busy: true });
    wx.showLoading({ title: '删除中…', mask: true });
    try {
      await deleteAccessory(id);
      wx.hideLoading();
      wx.showToast({ title: '已删除', icon: 'success' });
      await this.loadList();
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: (err && err.message) || '删除失败', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
