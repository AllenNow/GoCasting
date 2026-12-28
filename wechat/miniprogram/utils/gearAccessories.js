// utils/gearAccessories.js — 配件商品（gear_accessories）读取与缓存
// 云函数 gearAccessoryService：公开 list/get；管理 listAll/create/update/delete
const FN = 'gearAccessoryService';

// 这几个是「钩型 / 结法 / 铅坠类型」等知识类型页，不挂商品
const NON_PRODUCT_CATEGORIES = [
  'leader_knots',
  'sinker_types',
  'spreader_types',
  'hook_types',
  'owner_hooks',
];

// 是否为可挂商品的配件分类
function isProductCategory(categoryId) {
  return !!categoryId && NON_PRODUCT_CATEGORIES.indexOf(categoryId) < 0;
}

// 价位等级（只展示等级，不展示具体价格；0 = 未标注）
// 文案与渔竿/渔轮的定位级别保持一致：入门 / 进阶 / 高阶 / 旗舰
const TIER_OPTIONS = [
  { v: 1, l: '入门' },
  { v: 2, l: '进阶' },
  { v: 3, l: '高阶' },
  { v: 4, l: '旗舰' },
];

// 合法档位归一：1~4 有效，其余按 0（未标注）
function tierValue(tier) {
  const t = Number(tier) || 0;
  return (t === 1 || t === 2 || t === 3 || t === 4) ? t : 0;
}

function tierLabel(tier) {
  const t = tierValue(tier);
  const hit = TIER_OPTIONS.find(o => o.v === t);
  return hit ? hit.l : '';
}

let _cache = null; // { list, byCategory }

function clearAccessoryCache() {
  _cache = null;
}

// 公开：全部已发布配件（带缓存），返回 { list, byCategory }
function fetchPublicAccessories(force) {
  if (_cache && !force) return Promise.resolve(_cache);
  return wx.cloud.callFunction({ name: FN, data: { action: 'list' } })
    .then(res => {
      const r = (res && res.result) || {};
      const list = (r.ok && Array.isArray(r.list)) ? r.list : [];
      const byCategory = {};
      list.forEach(it => {
        if (!it || !it.category_id) return;
        (byCategory[it.category_id] = byCategory[it.category_id] || []).push(it);
      });
      _cache = { list, byCategory };
      return _cache;
    })
    .catch(() => _cache || { list: [], byCategory: {} });
}

// 后台：全部配件（含隐藏状态）
function fetchAllAccessories() {
  return wx.cloud.callFunction({ name: FN, data: { action: 'listAll' } })
    .then(res => {
      const r = (res && res.result) || {};
      if (!r.ok) throw new Error(r.message || '加载失败');
      return r.list || [];
    });
}

// 单个配件详情（隐藏状态仅管理员可读）
function getAccessory(id) {
  return wx.cloud.callFunction({ name: FN, data: { action: 'get', id } })
    .then(res => {
      const r = (res && res.result) || {};
      if (!r.ok) throw new Error(r.message || '加载失败');
      return r.data;
    });
}

// 新增（id 为空）或更新
function saveAccessory(payload, id) {
  clearAccessoryCache();
  const data = id
    ? { action: 'update', id, data: payload }
    : { action: 'create', data: payload };
  return wx.cloud.callFunction({ name: FN, data })
    .then(res => {
      const r = (res && res.result) || {};
      if (!r.ok) throw new Error(r.message || '保存失败');
      return r;
    });
}

function deleteAccessory(id) {
  clearAccessoryCache();
  return wx.cloud.callFunction({ name: FN, data: { action: 'delete', id } })
    .then(res => {
      const r = (res && res.result) || {};
      if (!r.ok) throw new Error(r.message || '删除失败');
      return r;
    });
}

module.exports = {
  FN,
  NON_PRODUCT_CATEGORIES,
  isProductCategory,
  TIER_OPTIONS,
  tierValue,
  tierLabel,
  fetchPublicAccessories,
  fetchAllAccessories,
  getAccessory,
  saveAccessory,
  deleteAccessory,
  clearAccessoryCache,
};
