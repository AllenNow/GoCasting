// 云函数：gearModelService — 装备型号规格维护（gear_models）
// saveSpecs：仅管理员（admin_config.super_admins / admins）
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const COLL = 'gear_models';

// 各品类允许写入的规格字段（白名单，防止注入无关字段）
const SPEC_FIELDS = {
  rod: ['length_m', 'pieces', 'closed_length_cm', 'weight_g', 'tip_diameter_mm', 'sinker_load', 'standard_sinker', 'reel_seat_mm', 'carbon_percent'],
  reel: ['gear_ratio', 'max_drag_kg', 'weight_g', 'spool_spec', 'line_capacity_nylon', 'line_capacity_pe', 'max_retrieve_cm', 'handle_length_mm', 'bearings'],
};

// 数值型字段：空值转 null，其余转 number
const NUMERIC_FIELDS = {
  rod: ['length_m', 'pieces', 'closed_length_cm', 'weight_g', 'tip_diameter_mm', 'standard_sinker', 'reel_seat_mm', 'carbon_percent'],
  reel: ['gear_ratio', 'max_drag_kg', 'weight_g', 'max_retrieve_cm', 'handle_length_mm'],
};

async function isSuperAdmin(openid) {
  try {
    const res = await db.collection('admin_config').limit(1).get();
    const config = res.data[0] || {};
    const list = config.super_admins || config.admins || [];
    return list.indexOf(openid) >= 0;
  } catch (e) {
    return false;
  }
}

async function ensureCollection() {
  try {
    await db.createCollection(COLL);
  } catch (e) {
    // 已存在会抛错，忽略
  }
}

function parseValue(key, val, category) {
  if (val === null || val === undefined) return null;
  const numeric = NUMERIC_FIELDS[category] || [];
  if (numeric.indexOf(key) >= 0) {
    if (typeof val === 'number') return isNaN(val) ? null : val;
    const s = String(val).trim();
    if (s === '') return null;
    const n = Number(s);
    return isNaN(n) ? null : n;
  }
  return String(val).trim();
}

function sanitizeModel(raw, seriesId, category, orderIdx) {
  const fields = SPEC_FIELDS[category] || [];
  const data = {
    series_id: seriesId,
    category,
    model: String(raw && raw.model != null ? raw.model : '').trim(),
  };
  // 展示顺序：优先用前端传来的 sort_order，缺省用数组下标
  const rawOrder = Number(raw && raw.sort_order);
  data.sort_order = isFinite(rawOrder) ? Math.round(rawOrder)
    : (orderIdx != null ? orderIdx : 0);
  fields.forEach(key => {
    if (raw && raw[key] !== undefined) {
      data[key] = parseValue(key, raw[key], category);
    }
  });
  return data;
}

// 系列资料更新：前端数据库为只读权限，写入统一走服务端
async function updateSeries(event) {
  const id = String((event && event.id) || '').trim();
  if (!id) return { ok: false, error: 'BAD_PARAM', message: '缺少系列 ID' };

  const src = (event && event.data) || {};
  const str = v => (v == null ? '' : String(v));
  const patch = {};

  if (src.series_name !== undefined) {
    const name = str(src.series_name).trim();
    if (!name) return { ok: false, error: 'BAD_PARAM', message: '系列名不能为空' };
    patch.series_name = name;
  }
  if (src.brand !== undefined) patch.brand = str(src.brand).trim();
  if (src.type_label !== undefined) patch.type_label = str(src.type_label).trim();
  if (src.market !== undefined) {
    const m = str(src.market).trim().toUpperCase();
    patch.market = (m === 'CN' || m === 'JDM') ? m : 'CN';
  }
  if (src.sort_order !== undefined) {
    const n = Number(src.sort_order);
    patch.sort_order = isFinite(n) ? Math.round(n) : 0;
  }
  if (src.description !== undefined) patch.description = str(src.description).trim();
  if (src.official_url !== undefined) patch.official_url = str(src.official_url).trim();
  if (src.image_fileid !== undefined) patch.image_fileid = str(src.image_fileid).trim();
  if (src.image_thumb_fileid !== undefined) patch.image_thumb_fileid = str(src.image_thumb_fileid).trim();
  if (src.price_tier !== undefined) {
    const t = Number(src.price_tier);
    patch.price_tier = (t >= 1 && t <= 5) ? Math.round(t) : 1;
  }
  if (src.year !== undefined) {
    const y = Number(src.year);
    patch.year = (src.year === '' || src.year == null || !isFinite(y)) ? null : Math.round(y);
  }
  // 产品特性：只保留有名称的条目，最多 30 条
  if (Array.isArray(src.features)) {
    patch.features = src.features
      .map(f => ({ name: str(f && f.name).trim() }))
      .filter(f => f.name)
      .slice(0, 30);
  }
  // 产品技术（渔轮）：名称 + 说明，保留 logo/图 链接
  if (Array.isArray(src.technologies)) {
    patch.technologies = src.technologies
      .map((t, i) => {
        const name = str(t && t.name).trim();
        if (!name) return null;
        return {
          tech_id: str(t && t.tech_id).trim() || ('tech_' + (i + 1)),
          name,
          description: str(t && t.description).trim(),
          logo_url: str(t && t.logo_url).trim(),
          image_url: str(t && t.image_url).trim(),
        };
      })
      .filter(Boolean)
      .slice(0, 50);
  }
  // 资料下载：标题 + 类型(pdf/link) + 链接
  if (Array.isArray(src.documents)) {
    patch.documents = src.documents
      .map(d => {
        const title = str(d && d.title).trim();
        if (!title) return null;
        return {
          title,
          type: str(d && d.type).trim() === 'link' ? 'link' : 'pdf',
          url: str(d && d.url).trim(),
        };
      })
      .filter(Boolean)
      .slice(0, 20);
  }

  if (!Object.keys(patch).length) {
    return { ok: false, error: 'BAD_PARAM', message: '没有需要更新的字段' };
  }
  // 人工维护标记：种子同步时只补空字段，不覆盖这里保存的值
  patch.manual_edited = true;
  patch.updated_at = db.serverDate();

  const res = await db.collection('gear_series').doc(id).update({ data: patch });
  const updated = (res && res.stats && res.stats.updated) || 0;
  if (!updated) {
    return { ok: false, error: 'NOT_FOUND', message: '未找到该系列记录，请返回重新进入后再试' };
  }
  return { ok: true, updated };
}

exports.main = async (event) => {
  const action = (event && event.action) || '';
  if (action !== 'saveSpecs' && action !== 'updateSeries') {
    return { ok: false, error: 'UNKNOWN_ACTION', message: '未知操作' };
  }

  const { OPENID } = cloud.getWXContext();
  if (!(await isSuperAdmin(OPENID))) {
    return { ok: false, error: 'FORBIDDEN', message: '仅管理员可操作' };
  }

  if (action === 'updateSeries') {
    return updateSeries(event);
  }

  const seriesId = String((event && event.seriesId) || '').trim();
  const category = String((event && event.category) || '').trim();
  if (!seriesId || (category !== 'rod' && category !== 'reel')) {
    return { ok: false, error: 'BAD_PARAM', message: '参数错误' };
  }

  const models = Array.isArray(event.models) ? event.models : [];
  const deletedIds = Array.isArray(event.deletedIds) ? event.deletedIds : [];
  if (models.length > 200) {
    return { ok: false, error: 'TOO_MANY', message: '型号过多' };
  }

  // 先清洗并校验型号名
  const cleaned = models.map((raw, idx) => {
    const data = sanitizeModel(raw, seriesId, category, idx);
    const id = raw && raw._id ? String(raw._id) : '';
    return { id, data };
  });
  for (let i = 0; i < cleaned.length; i++) {
    if (!cleaned[i].data.model) {
      return { ok: false, error: 'BAD_PARAM', message: '第 ' + (i + 1) + ' 个型号名不能为空' };
    }
  }

  await ensureCollection();

  let added = 0, updated = 0, removed = 0;
  for (const item of cleaned) {
    // 人工编辑标记：seedGearData 同步时只补空字段，不覆盖这里保存的规格
    item.data.manual_edited = true;
    if (item.id) {
      await db.collection(COLL).doc(item.id).update({ data: item.data });
      updated++;
    } else {
      await db.collection(COLL).add({ data: item.data });
      added++;
    }
  }

  for (const id of deletedIds) {
    try {
      await db.collection(COLL).doc(String(id)).remove();
      removed++;
    } catch (e) {
      // 不存在视为已删除
    }
  }

  return { ok: true, added, updated, removed };
};
