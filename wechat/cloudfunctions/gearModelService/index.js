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

function sanitizeModel(raw, seriesId, category) {
  const fields = SPEC_FIELDS[category] || [];
  const data = {
    series_id: seriesId,
    category,
    model: String(raw && raw.model != null ? raw.model : '').trim(),
  };
  fields.forEach(key => {
    if (raw && raw[key] !== undefined) {
      data[key] = parseValue(key, raw[key], category);
    }
  });
  return data;
}

exports.main = async (event) => {
  const action = (event && event.action) || '';
  if (action !== 'saveSpecs') {
    return { ok: false, error: 'UNKNOWN_ACTION', message: '未知操作' };
  }

  const { OPENID } = cloud.getWXContext();
  if (!(await isSuperAdmin(OPENID))) {
    return { ok: false, error: 'FORBIDDEN', message: '仅管理员可操作' };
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
  const cleaned = models.map(raw => {
    const data = sanitizeModel(raw, seriesId, category);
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
