// utils/gearBrands.js — 装备品牌统一定义
// 列表筛选、卡片徽标、编辑页共用同一套映射，避免三处写死导致不一致
// 品牌统一用全大写展示（SHIMANO / DAIWA / MUYU），库里的历史值可能是首字母大写，
// 一律通过 brandLabel() 归一后再展示与比较。

// 列表页品牌筛选选项（含“全部”）；文案即展示文案（全大写）
const BRAND_OPTIONS = ['全部', 'SHIMANO', 'DAIWA', 'MUYU', '八色达人'];

// 品牌 → 无图时色块徽标首字
const BRAND_BADGE_CHAR = {
  SHIMANO: '喜',
  DAIWA: '达',
  MUYU: 'M',
  '八色达人': '八',
};

// 品牌 → 徽标配色类名后缀（对应 gear.wxss 中 .brand-*）
const BRAND_BADGE_CLASS = {
  SHIMANO: 'shimano',
  DAIWA: 'daiwa',
  MUYU: 'muyu',
  '八色达人': 'basese',
};

// 品牌 → 实际有货的分类（rod 钓竿 / reel 渔轮 / line 配件）
// 未列出的品牌视为各分类都有货；列出的品牌只在这些分类下出现在筛选项中
const BRAND_CATEGORIES = {
  MUYU: ['rod'],
  '八色达人': ['line'],
};

// 编辑页可选品牌（末位为“其他”，可手输自定义品牌）
const BRAND_EDIT_OPTIONS = ['SHIMANO', 'DAIWA', 'MUYU', '八色达人', '其他'];

// 已知品牌的规范写法：库里存的是旧值（Shimano / Daiwa）也能正确归一
const KNOWN_BRANDS = ['SHIMANO', 'DAIWA', 'MUYU', '八色达人'];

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

// 该品牌在指定分类下是否有货（用于按 Tab 生成品牌筛选项）
function brandInCategory(brand, category) {
  const cats = BRAND_CATEGORIES[brandLabel(brand)];
  if (!cats) return true;
  return cats.indexOf(category) >= 0;
}

// 某个 Tab 可展示的品牌筛选项（含“全部”）
function brandOptionsFor(category) {
  return BRAND_OPTIONS.filter(b => b === '全部' || brandInCategory(b, category));
}

module.exports = {
  BRAND_OPTIONS,
  BRAND_BADGE_CHAR,
  BRAND_BADGE_CLASS,
  BRAND_EDIT_OPTIONS,
  brandLabel,
  sameBrand,
  brandInCategory,
  brandOptionsFor,
  brandBadgeChar,
  brandBadgeClass,
};
