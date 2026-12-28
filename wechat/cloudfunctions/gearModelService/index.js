// 云函数：gearModelService — 装备型号规格维护（gear_models）
// saveSpecs：仅管理员（admin_config.super_admins / admins）
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const COLL = 'gear_models';

// 各品类允许写入的规格字段（白名单，防止注入无关字段）
const SPEC_FIELDS = {
  rod: ['length_m', 'pieces', 'closed_length_cm', 'weight_g', 'tip_diameter_mm', 'butt_diameter_mm', 'sinker_load', 'standard_sinker', 'reel_seat_mm', 'carbon_percent'],
  reel: ['gear_ratio', 'max_drag_kg', 'weight_g', 'spool_spec', 'line_capacity_nylon', 'line_capacity_pe', 'max_retrieve_cm', 'handle_length_mm', 'bearings'],
};

// 数值型字段：空值转 null，其余转 number
const NUMERIC_FIELDS = {
  rod: ['length_m', 'pieces', 'closed_length_cm', 'weight_g', 'tip_diameter_mm', 'butt_diameter_mm', 'standard_sinker', 'reel_seat_mm', 'carbon_percent'],
  reel: ['gear_ratio', 'max_drag_kg', 'weight_g', 'max_retrieve_cm', 'handle_length_mm'],
};

// 导环材质枚举（与前端 picker / 筛选保持一致）
const GUIDE_MATERIALS = ['不锈钢', '钛合金', 'AGS（碳纤维支架）'];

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

// 系列字段白名单清洗（updateSeries / createSeries 共用）
// 返回 { patch } 或 { error }；未提供的字段不会出现在 patch 中
function buildSeriesPatch(src) {
  const str = v => (v == null ? '' : String(v));
  const patch = {};

  if (src.series_name !== undefined) {
    const name = str(src.series_name).trim();
    if (!name) return { error: '系列名不能为空' };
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
  // 细节图（选填）：主图之外的多张实拍，按传入顺序保存，最多 9 张；未上传时保存为空数组
  if (src.detail_images !== undefined) {
    const out = [];
    (Array.isArray(src.detail_images) ? src.detail_images : []).forEach(v => {
      const id = str(v).trim();
      if (!id || out.indexOf(id) >= 0) return;
      if (id.indexOf('cloud://') !== 0 && !/^https:\/\//i.test(id)) return;
      if (out.length < 9) out.push(id);
    });
    patch.detail_images = out;
  }
  if (src.price_tier !== undefined) {
    const t = Number(src.price_tier);
    // 定位级别 1~6：5 与 6 前台都显示「顶级」，编辑页提供的是 6，不能被截回 1
    patch.price_tier = (t >= 1 && t <= 6) ? Math.round(t) : 1;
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

  // 导环配置（系列级统一规格）：最大导环 / 其余导环材质 + 数量 + 备注
  // 混合配置就体现在两个材质字段不同，例如「最大 钛合金 + 其余 不锈钢」
  if (src.guide_main !== undefined) {
    const v = str(src.guide_main).trim();
    patch.guide_main = GUIDE_MATERIALS.indexOf(v) >= 0 ? v : '';
  }
  if (src.guide_other !== undefined) {
    const v = str(src.guide_other).trim();
    patch.guide_other = GUIDE_MATERIALS.indexOf(v) >= 0 ? v : '';
  }
  if (src.guide_count !== undefined) {
    const n = Number(src.guide_count);
    patch.guide_count = (src.guide_count === '' || src.guide_count == null || !isFinite(n) || n <= 0)
      ? null : Math.min(Math.round(n), 40);
  }
  if (src.guide_note !== undefined) {
    patch.guide_note = str(src.guide_note).trim().slice(0, 300);
  }

  // 钓友怎么用（主观经验）：一句结论 + 原因 + 可选打法提示
  // 三项都为空时存 null，详情页据此不展示该卡片
  if (src.usage !== undefined) {
    const u = src.usage || {};
    const usage = {
      headline: str(u.headline).trim().slice(0, 60),
      reason: str(u.reason).trim().slice(0, 300),
      tip: str(u.tip).trim().slice(0, 120),
    };
    patch.usage = (usage.headline || usage.reason) ? usage : null;
  }

  if (!Object.keys(patch).length) {
    return { error: '没有需要更新的字段' };
  }
  return { patch };
}

// 系列资料更新：前端数据库为只读权限，写入统一走服务端
async function updateSeries(event) {
  const id = String((event && event.id) || '').trim();
  if (!id) return { ok: false, error: 'BAD_PARAM', message: '缺少系列 ID' };

  const built = buildSeriesPatch((event && event.data) || {});
  if (built.error) return { ok: false, error: 'BAD_PARAM', message: built.error };
  const patch = built.patch;
  patch.updated_at = db.serverDate();

  const res = await db.collection('gear_series').doc(id).update({ data: patch });
  const updated = (res && res.stats && res.stats.updated) || 0;
  if (!updated) {
    return { ok: false, error: 'NOT_FOUND', message: '未找到该系列记录，请返回重新进入后再试' };
  }
  return { ok: true, updated };
}

// 彻底删除整个系列：系列文档 + 该系列下全部型号（物理删除，不留软删标记）
// 同 series_id 若存在多条重复文档，一并删除
// 同时把系列 id 记入「已删除系列」台账，seedGearData 同步时会跳过它，
// 否则内置系列会在下次同步时被重新写入（云函数无法改写自身种子源码，只能落库）
const REMOVAL_COLL = 'gear_seed_removals';

async function recordRemoval(seriesId, openid, seriesName) {
  try {
    const res = await db.collection(REMOVAL_COLL).where({ series_id: seriesId }).limit(1).get();
    if (res.data.length) {
      await db.collection(REMOVAL_COLL).doc(res.data[0]._id).update({
        data: {
          removed_at: db.serverDate(),
          removed_by: openid || '',
          series_name: seriesName || '',
        },
      });
      return;
    }
  } catch (e) {
    // 集合还不存在：先创建，再写入
    try { await db.createCollection(REMOVAL_COLL); } catch (err) {}
  }
  await db.collection(REMOVAL_COLL).add({
    data: {
      series_id: seriesId,
      series_name: seriesName || '',
      removed_at: db.serverDate(),
      removed_by: openid || '',
    },
  });
}

async function deleteSeries(event, openid) {
  const seriesId = String((event && event.seriesId) || '').trim();
  if (!seriesId) return { ok: false, error: 'BAD_PARAM', message: '缺少系列 ID' };

  async function purge(collection) {
    let removed = 0;
    for (let round = 0; round < 50; round++) {
      const res = await db.collection(collection).where({ series_id: seriesId }).limit(100).get();
      if (!res.data.length) break;
      let inRound = 0;
      for (const doc of res.data) {
        const r = await db.collection(collection).doc(doc._id).remove();
        if ((r && r.stats && r.stats.removed) || 0) { removed += 1; inRound += 1; }
      }
      // 一条都没删掉说明权限或环境异常，避免死循环
      if (!inRound) break;
    }
    return removed;
  }

  // 台账里记一下系列名，已删除列表展示时不用再回查
  let seriesName = '';
  try {
    const head = await db.collection('gear_series').where({ series_id: seriesId }).limit(1).get();
    seriesName = (head.data[0] && head.data[0].series_name) || '';
  } catch (e) {}

  const deletedSeries = await purge('gear_series');
  const deletedModels = await purge(COLL);
  if (!deletedSeries && !deletedModels) {
    return { ok: false, error: 'NOT_FOUND', message: '没有找到该系列的记录' };
  }

  // skipLedger：清理「种子外残留」时用，这类系列本来不在种子里，不需要台账
  const skipLedger = !!(event && event.skipLedger);
  let seedRemoval = false;
  if (!skipLedger) {
    try {
      await recordRemoval(seriesId, openid, seriesName);
      seedRemoval = true;
    } catch (e) {
      console.error('写入删除台账失败', e);
    }
  }

  return { ok: true, seriesId, seriesName, deletedSeries, deletedModels, seedRemoval };
}

// 恢复已删除的系列：只解除删除台账，系列/型号数据由随后的「同步」按种子写回
// 支持单个（seriesId）或批量（seriesIds）
async function restoreSeries(event) {
  const ids = (Array.isArray(event && event.seriesIds) && event.seriesIds.length)
    ? event.seriesIds.map(String)
    : [String((event && event.seriesId) || '').trim()].filter(Boolean);
  if (!ids.length) return { ok: false, error: 'BAD_PARAM', message: '缺少系列 ID' };

  let removed = 0;
  const done = [];
  for (const sid of ids) {
    try {
      const res = await db.collection(REMOVAL_COLL).where({ series_id: sid }).get();
      for (const d of res.data) {
        await db.collection(REMOVAL_COLL).doc(d._id).remove();
        removed += 1;
      }
      done.push(sid);
    } catch (e) {
      // 台账集合还不存在，视为没有可恢复的记录
    }
  }
  return { ok: true, removed, seriesIds: done };
}

// 已删除系列列表（删除台账），供「已删除系列」管理页展示
async function listRemovals() {
  const COLL2 = REMOVAL_COLL;
  let rows = [];
  try {
    // 按删除时间倒序；没有索引或字段缺失时退回普通查询，保证列表不空
    const res = await db.collection(COLL2).orderBy('removed_at', 'desc').limit(200).get();
    rows = res.data;
  } catch (e) {
    try {
      const res2 = await db.collection(COLL2).limit(200).get();
      rows = res2.data;
    } catch (e2) {
      return { ok: true, list: [] };
    }
  }
  const list = rows.map(d => ({
    series_id: d.series_id,
    series_name: d.series_name || '',
    removed_at: d.removed_at || null,
    removed_by: d.removed_by || '',
  }));
  return { ok: true, list };
}

// 新建系列（可同时录入型号）。系列 ID 不给则自动生成 custom_xxx
async function createSeries(event) {
  const src = (event && event.data) || {};
  const built = buildSeriesPatch(src);
  if (built.error) return { ok: false, error: 'BAD_PARAM', message: built.error };
  const patch = built.patch;

  if (!patch.series_name) return { ok: false, error: 'BAD_PARAM', message: '系列名不能为空' };
  const category = String(src.category || '').trim();
  if (category !== 'rod' && category !== 'reel') {
    return { ok: false, error: 'BAD_PARAM', message: '品类必须是渔竿或渔轮' };
  }

  let seriesId = String(src.series_id || '').trim();
  if (seriesId) {
    if (!/^[a-z0-9_]{3,64}$/.test(seriesId)) {
      return { ok: false, error: 'BAD_PARAM', message: '系列 ID 只能用小写字母、数字、下划线' };
    }
    const dup = await db.collection('gear_series').where({ series_id: seriesId }).limit(1).get();
    if (dup.data.length) {
      return { ok: false, error: 'DUPLICATE', message: '该系列 ID 已存在，请换一个' };
    }
  } else {
    seriesId = 'custom_' + Date.now().toString(36);
  }

  // 型号（可选）：清洗后随系列一起写入
  const models = (Array.isArray(src.models) ? src.models : [])
    .map((m, idx) => sanitizeModel(m, seriesId, category, idx))
    .filter(m => m.model);

  // 补默认值：新建的系列必须字段齐全，列表/详情才不会出现空档
  patch.category = category;
  patch.type = String(src.type || '').trim();
  patch.type_label = patch.type_label || '';
  patch.market = patch.market || 'CN';
  patch.price_tier = patch.price_tier || 1;
  patch.sort_order = (patch.sort_order === undefined ? 9999 : patch.sort_order);
  if (patch.description === undefined) patch.description = '';
  if (!patch.technologies) patch.technologies = [];
  if (!patch.features) patch.features = [];
  if (!patch.documents) patch.documents = [];
  patch.model_count = models.length;
  patch.created_at = db.serverDate();

  await ensureCollection();
  const addRes = await db.collection('gear_series').add({
    data: Object.assign({ series_id: seriesId }, patch),
  });

  for (const m of models) {
    await db.collection(COLL).add({ data: m });
  }

  // 新建即视为「重新添加」：同 id 的删除台账要清掉，否则同步会继续跳过它
  try {
    const old = await db.collection(REMOVAL_COLL).where({ series_id: seriesId }).get();
    for (const d of old.data) {
      await db.collection(REMOVAL_COLL).doc(d._id).remove();
    }
  } catch (e) {}

  return { ok: true, id: addRes._id, seriesId, modelCount: models.length };
}

exports.main = async (event) => {
  const action = (event && event.action) || '';
  if (action !== 'saveSpecs' && action !== 'updateSeries'
    && action !== 'deleteSeries' && action !== 'restoreSeries'
    && action !== 'listRemovals' && action !== 'createSeries') {
    return { ok: false, error: 'UNKNOWN_ACTION', message: '未知操作' };
  }

  const { OPENID } = cloud.getWXContext();
  if (!(await isSuperAdmin(OPENID))) {
    return { ok: false, error: 'FORBIDDEN', message: '仅管理员可操作' };
  }

  if (action === 'updateSeries') {
    return updateSeries(event);
  }
  if (action === 'deleteSeries') {
    return deleteSeries(event, OPENID);
  }
  if (action === 'restoreSeries') {
    return restoreSeries(event);
  }
  if (action === 'listRemovals') {
    return listRemovals();
  }
  if (action === 'createSeries') {
    return createSeries(event);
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

  // 型号增删后重算系列型号数，避免列表卡片显示过期数量
  let modelCount = null;
  try {
    let total = 0;
    for (let skip = 0; skip < 1000; skip += 100) {
      const page = await db.collection(COLL).where({ series_id: seriesId }).skip(skip).limit(100).get();
      total += page.data.length;
      if (page.data.length < 100) break;
    }
    modelCount = total;
    const seriesRows = await db.collection('gear_series').where({ series_id: seriesId }).get();
    for (const s of seriesRows.data) {
      await db.collection('gear_series').doc(s._id).update({ data: { model_count: modelCount } });
    }
  } catch (e) {
    console.warn('重算型号数失败', e && e.message);
  }

  return { ok: true, added, updated, removed, modelCount };
};
