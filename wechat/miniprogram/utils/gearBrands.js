// utils/gearBrands.js — 装备品牌统一定义
// 列表筛选、卡片徽标、编辑页共用同一套映射，避免三处写死导致不一致
// 品牌统一用全大写展示（SHIMANO / DAIWA / MUYU），库里的历史值可能是首字母大写，
// 一律通过 brandLabel() 归一后再展示与比较。

// 列表页品牌筛选选项（含“全部”）；文案即展示文案（全大写）
const BRAND_OPTIONS = ['全部', 'SHIMANO', 'DAIWA', 'MUYU'];

// 品牌 → 无图时色块徽标首字
const BRAND_BADGE_CHAR = {
  SHIMANO: '喜',
  DAIWA: '达',
  MUYU: 'M',
};

// 品牌 → 徽标配色类名后缀（对应 gear.wxss 中 .brand-*）
const BRAND_BADGE_CLASS = {
  SHIMANO: 'shimano',
  DAIWA: 'daiwa',
  MUYU: 'muyu',
};

// 编辑页可选品牌（末位为“其他”，可手输自定义品牌）
const BRAND_EDIT_OPTIONS = ['SHIMANO', 'DAIWA', 'MUYU', '其他'];

// 已知品牌的规范写法：库里存的是旧值（Shimano / Daiwa）也能正确归一
const KNOWN_BRANDS = ['SHIMANO', 'DAIWA', 'MUYU'];

// 品牌展示/比较统一走这里：已知品牌转全大写，自定义品牌保持原样
function brandLabel(brand) {
  const s = String(brand == null ? '' : brand).trim();
  if (!s) return '';
  const upper = s.toUpperCase();
  return KNOWN_BRANDS.indexOf(upper) >= 0 ? upper : s;
}

// 两个品牌是否同一个（大小写不敏感）
function sameBrand(a, b) {
  return brandLabel(a) === brandLabel(b);
}

function brandBadgeChar(brand) {
  const label = brandLabel(brand);
  return BRAND_BADGE_CHAR[label] || (label ? label.charAt(0) : '装');
}

function brandBadgeClass(brand) {
  return BRAND_BADGE_CLASS[brandLabel(brand)] || 'other';
}

module.exports = {
  BRAND_OPTIONS,
  BRAND_BADGE_CHAR,
  BRAND_BADGE_CLASS,
  BRAND_EDIT_OPTIONS,
  brandLabel,
  sameBrand,
  brandBadgeChar,
  brandBadgeClass,
};
