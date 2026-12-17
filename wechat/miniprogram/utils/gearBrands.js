// utils/gearBrands.js — 装备品牌统一定义
// 列表筛选、卡片徽标、编辑页共用同一套映射，避免三处写死导致不一致

// 列表页品牌筛选选项（含“全部”）
const BRAND_OPTIONS = ['全部', 'Shimano', 'Daiwa'];

// 品牌 → 无图时色块徽标首字
const BRAND_BADGE_CHAR = {
  Shimano: '喜',
  Daiwa: '达',
};

// 品牌 → 徽标配色类名后缀（对应 gear.wxss 中 .brand-*）
const BRAND_BADGE_CLASS = {
  Shimano: 'shimano',
  Daiwa: 'daiwa',
};

// 编辑页可选品牌（末位为“其他”，可手输自定义品牌）
const BRAND_EDIT_OPTIONS = ['Shimano', 'Daiwa', '其他'];

function brandBadgeChar(brand) {
  return BRAND_BADGE_CHAR[brand] || (brand ? brand.charAt(0) : '装');
}

function brandBadgeClass(brand) {
  return BRAND_BADGE_CLASS[brand] || 'other';
}

module.exports = {
  BRAND_OPTIONS,
  BRAND_BADGE_CHAR,
  BRAND_BADGE_CLASS,
  BRAND_EDIT_OPTIONS,
  brandBadgeChar,
  brandBadgeClass,
};
