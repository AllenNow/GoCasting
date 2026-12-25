// 已删除系列管理：展示删除台账，支持单个/批量恢复（恢复后台账解除，同步会按种子写回）
const app = getApp();

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

function fmtTime(v) {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(v);
  if (!d || isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

Page({
  data: {
    loading: true,
    list: [],
    busy: false,
  },

  onLoad() {
    if (app.globalData.role !== 'super_admin') { wx.navigateBack(); return; }
    this.loadList();
  },

  async loadList() {
    this.setData({ loading: true });
    try {
      const res = await wx.cloud.callFunction({
        name: 'gearModelService',
        data: { action: 'listRemovals' },
      });
      const r = (res && res.result) || {};
      if (!r.ok) throw new Error(r.message || '加载失败');
      const list = (r.list || []).map(it => ({
        series_id: it.series_id,
        series_name: it.series_name || '',
        time_text: fmtTime(it.removed_at),
      }));
      this.setData({ list, loading: false });
    } catch (e) {
      console.error('加载已删除系列失败', e);
      this.setData({ loading: false });
      wx.showToast({ title: (e && e.message) || '加载失败', icon: 'none' });
    }
  },

  // 恢复：解除台账 → 触发同步按种子写回
  async restore(e) {
    const sid = (e.currentTarget.dataset || {}).sid;
    if (!sid || this.data.busy) return;
    const confirm = await new Promise(resolve => {
      wx.showModal({
        title: '恢复系列',
        content: `确认恢复「${sid}」？恢复后「同步装备数据」会按内置数据把它写回。`,
        confirmText: '恢复',
        success: r => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;
    await this._doRestore([sid]);
  },

  async restoreAll() {
    if (this.data.busy || !this.data.list.length) return;
    const ids = this.data.list.map(it => it.series_id);
    const confirm = await new Promise(resolve => {
      wx.showModal({
        title: '恢复全部',
        content: `将恢复 ${ids.length} 个已删除系列，并按内置数据写回（你手动改过的字段不会被覆盖）。`,
        confirmText: '全部恢复',
        success: r => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;
    await this._doRestore(ids);
  },

  async _doRestore(ids) {
    this.setData({ busy: true });
    wx.showLoading({ title: '恢复中…', mask: true });
    try {
      const res = await wx.cloud.callFunction({
        name: 'gearModelService',
        data: { action: 'restoreSeries', seriesIds: ids },
      });
      const r = (res && res.result) || {};
      if (!r.ok) throw new Error(r.message || '恢复失败');

      // 解除台账后跑一次同步，把系列和型号写回
      const seedRes = await wx.cloud.callFunction({ name: 'seedGearData', data: {} });
      const s = (seedRes && seedRes.result) || {};
      wx.hideLoading();
      wx.showModal({
        title: '已恢复',
        content: s.success
          ? `已解除 ${r.removed || 0} 条删除记录；${s.message || ''}`
          : '已解除删除记录，但同步失败，请到装备页点「同步」重试',
        showCancel: false,
      });
      app.globalData.gearDirty = true;
      this.loadList();
    } catch (err) {
      console.error('恢复失败', err);
      wx.hideLoading();
      wx.showModal({
        title: '恢复失败',
        content: String((err && (err.errMsg || err.message)) || '未知错误').slice(0, 140),
        showCancel: false,
      });
    } finally {
      this.setData({ busy: false });
    }
  },
});
