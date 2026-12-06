// 云开发环境配置
// 与 wechat 小程序共用同一云环境，必须显式写死，禁止留空跟随开发者工具当前环境，
// 否则容易误写到 wechat 线上环境。CastingStore 的数据全部落在 casting_ 前缀集合里。
export const ENV_ID = 'cloud1-d4gkci99i21e9bfe9';
// 统一入口云函数名（与 wechat 的云函数名错开，避免互相覆盖）
export const CLOUD_FUNCTION = 'CastingAPI';
// 业务常量
export const CATEGORIES = ['鱼竿', '渔轮', '鱼线', '铅坠', '钓组', '配件', '其他'];
export const PLATFORMS = ['淘宝', '抖音', '闲鱼', '私域', '线下', '微店'];
export const FULFILL_MODES = ['自仓发货', '供应商代发'];
export const FULFILL_VALUES = ['自仓', '代发'];
export const AFTER_SALE_TYPES = ['退货退款', '仅退款'];
export const ORDER_STATUS = ['待付款', '待发货', '已发货', '已完成', '退款中', '已退款', '已取消'];
export const SUPPLIER_TYPES = ['1688', '厂家', '批发市场', '代发', '其他'];
export const SETTLEMENTS = ['现结', '账期', '平台担保'];
export const ITEM_TYPES = ['整竿', '二手竿', '配件'];
export const BIZ_TYPES = ['普通', '以旧换新'];
