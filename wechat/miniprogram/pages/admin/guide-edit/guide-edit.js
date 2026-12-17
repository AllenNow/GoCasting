// pages/admin/guide-edit/guide-edit.js — 超级管理员编辑配件介绍内容
const app = getApp();
const GUIDE = require('../../utils/lineGuide');
const {
  fetchGuideOverrides,
  mergeGuide,
  saveGuideContent,
  resetGuideContent,
} = require('../../utils/guideImages');

const QUICK_ROWS = 4;
const SECTION_ROWS = 3;

function padQuick(list) {
  const rows = (list || []).slice(0, QUICK_ROWS).map(r => ({
    k: (r && r.k) || '',
    v: (r && r.v) || '',
  }));
  while (rows.length < QUICK_ROWS) rows.push({ k: '', v: '' });
  return rows;
}

function padSections(list) {
  const rows = (list || []).slice(0, SECTION_ROWS).map(s => ({
    title: (s && s.title) || '',
    body: (s && s.body) || '',
  }));
  while (rows.length < SECTION_ROWS) rows.push({ title: '', body: '' });
  return rows;
}

function buildForm(item) {
  return {
    name: item.name || '',
    en: item.en || '',
    tagline: item.tagline || '',
    tagsText: (item.tags || []).join('，'),
    quick: padQuick(item.quick),
    sections: padSections(item.sections),
  };
}

Page({
  data: {
    guideId: '',
    saving: false,
    defaultName: '',
    form: {
      name: '',
      en: '',
      tagline: '',
      tagsText: '',
      quick: [],
      sections: [],
    },
  },

  async onLoad(options) {
    if (app.globalData.role !== 'super_admin') {
      wx.showToast({ title: '仅超级管理员可编辑', icon: 'none' });
      wx.navigateBack();
      return;
    }

    const id = (options && options.id) || '';
    const base = GUIDE.find(g => g.id === id);
    if (!base) {
      wx.showToast({ title: '配件不存在', icon: 'error' });
      wx.navigateBack();
      return;
    }

    this.setData({ guideId: id, defaultName: base.name, form: buildForm(base) });
    wx.setNavigationBarTitle({ title: '编辑：' + base.name });

    const overrides = await fetchGuideOverrides();
    const item = mergeGuide(base, overrides[id]);

    this.setData({ form: buildForm(item) });
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ [`form.${field}`]: e.detail.value });
  },

  onQuickInput(e) {
    const { idx, field } = e.currentTarget.dataset;
    this.setData({ [`form.quick[${idx}].${field}`]: e.detail.value });
  },

  onSectionInput(e) {
    const { idx, field } = e.currentTarget.dataset;
    this.setData({ [`form.sections[${idx}].${field}`]: e.detail.value });
  },

  async submit() {
    if (this.data.saving) return;
    const { form } = this.data;

    const name = form.name.trim();
    if (!name) {
      wx.showToast({ title: '名称不能为空', icon: 'none' });
      return;
    }

    const tags = form.tagsText
      .split(/[,，、]/)
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 10);

    const quick = form.quick
      .map(r => ({ k: (r.k || '').trim(), v: (r.v || '').trim() }))
      .filter(r => r.k || r.v);

    const sections = form.sections
      .map(s => ({ title: (s.title || '').trim(), body: (s.body || '').trim() }))
      .filter(s => s.title || s.body);

    if (!sections.length) {
      wx.showToast({ title: '至少保留一段正文', icon: 'none' });
      return;
    }

    this.setData({ saving: true });
    wx.showLoading({ title: '保存中…', mask: true });

    const res = await saveGuideContent(this.data.guideId, {
      name,
      en: form.en.trim(),
      tagline: form.tagline.trim(),
      tags,
      quick,
      sections,
    });

    wx.hideLoading();
    this.setData({ saving: false });

    if (res && res.ok) {
      wx.showToast({ title: '已保存', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 900);
    } else {
      wx.showToast({ title: (res && res.message) || '保存失败，请重试', icon: 'none' });
    }
  },

  // 清除自定义文案，恢复内置介绍（配图不受影响）
  resetToDefault() {
    wx.showModal({
      title: '恢复内置内容',
      content: '将清除该配件自定义的文案，恢复为内置介绍；配图不受影响。',
      confirmText: '恢复',
      confirmColor: '#c2453a',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '恢复中…', mask: true });
        const ok = await resetGuideContent(this.data.guideId);
        wx.hideLoading();
        if (ok) {
          wx.showToast({ title: '已恢复内置内容', icon: 'success' });
          setTimeout(() => wx.navigateBack(), 900);
        } else {
          wx.showToast({ title: '操作失败', icon: 'error' });
        }
      },
    });
  },
});
