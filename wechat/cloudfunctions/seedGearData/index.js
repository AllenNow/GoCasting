// cloudfunctions/seedGearData/index.js
// 装备数据初始化 — 写入 gear_series + gear_models
//
// 默认「增量同步」：缺失的系列 / 型号新增；已存在的只写必要字段——
//   · 与库内一致 → 跳过；
//   · 库内为空 → 补齐；
//   · 文档带 manual_edited 且库内已有值 → 保留人工修改，不覆盖。
// 图片、官网链接等种子之外的字段永不触碰。
// 传 { force: true } 才是全量重建：先清空两个集合，再按种子数据整体写入。
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const { SERIES_DATA, SERIES_DATA_RODS } = require('./data/series');
const { MODELS_DATA, MODELS_DATA_RODS, MODELS_DATA_SPIN_POWER, MODELS_DATA_AXELSPIN, MODELS_DATA_FLIEGEN, MODELS_DATA_SURF_LANDER_JOINT, MODELS_DATA_SURF_LANDER_TELE, MODELS_DATA_SURF_GAZER_CN, MODELS_DATA_SURF_CHASER_CN, MODELS_DATA_SPINJOY_CN, MODELS_DATA_ACTIVECAST_CN, MODELS_DATA_PRIME_SURF_CN, MODELS_DATA_PRIME_SURF_JDM } = require('./data/models');
const { SCENARIO_MAP } = require('./data/scenarios');

// 合并渔轮 + 渔竿数据
const ALL_SERIES = [...SERIES_DATA, ...SERIES_DATA_RODS];
const ALL_MODELS = [...MODELS_DATA, ...MODELS_DATA_RODS, ...MODELS_DATA_SPIN_POWER, ...MODELS_DATA_AXELSPIN, ...MODELS_DATA_FLIEGEN, ...MODELS_DATA_SURF_LANDER_JOINT, ...MODELS_DATA_SURF_LANDER_TELE, ...MODELS_DATA_SURF_GAZER_CN, ...MODELS_DATA_SURF_CHASER_CN, ...MODELS_DATA_SPINJOY_CN, ...MODELS_DATA_ACTIVECAST_CN, ...MODELS_DATA_PRIME_SURF_CN, ...MODELS_DATA_PRIME_SURF_JDM];

// 批量删除 collection 中所有记录（并发删除，每批 10 条）
async function clearCollection(db, collectionName) {
  let deleted = 0;
  while (true) {
    const res = await db.collection(collectionName).limit(100).get();
    if (res.data.length === 0) break;
    await Promise.all(res.data.map(doc => db.collection(collectionName).doc(doc._id).remove()));
    deleted += res.data.length;
  }
  return deleted;
}

// 分页读取整张表（云函数端单次 get 最多 100 条）
// 传 fields 时只取指定字段；不传则取完整文档（增量比对需要逐字段取值）
async function fetchAll(db, collectionName, fields) {
  const PAGE = 100;
  let projection = null;
  if (fields && fields.length) {
    projection = { _id: true };
    fields.forEach(f => { projection[f] = true; });
  }
  const out = [];
  for (let skip = 0; ; skip += PAGE) {
    let query = db.collection(collectionName);
    if (projection) query = query.field(projection);
    const res = await query.skip(skip).limit(PAGE).get();
    out.push(...res.data);
    if (res.data.length < PAGE) break;
  }
  return out;
}

// 型号去重键：同一系列下型号名唯一
function modelKey(m) {
  return `${m.series_id}::${m.model}`;
}

// 空值：null / undefined / 空串 / 空数组，统一视为「库里还没有值」
function isEmptyVal(v) {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

// 浅比较：数组/对象按 JSON 比较，其余按严格相等
function sameVal(a, b) {
  if (isEmptyVal(a) && isEmptyVal(b)) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return a === b;
}

// 计算需要写入的字段：
//   · 与库内一致 → 不写
//   · 库内为空（含缺失）→ 补齐，即使文档被人工标记过
//   · 文档带 manual_edited 且库内已有值 → 视为人工维护，保留不覆盖
function buildPatch(doc, seed) {
  const patch = {};
  const manualEdited = !!(doc && doc.manual_edited === true);
  Object.keys(seed).forEach(key => {
    const next = seed[key];
    const prev = doc ? doc[key] : undefined;
    if (sameVal(next, prev)) return;
    if (manualEdited && !isEmptyVal(prev)) return;
    patch[key] = next;
  });
  return patch;
}

exports.main = async (event, context) => {
  const db = cloud.database();
  const { OPENID } = cloud.getWXContext();

  try {
    // 仅超级管理员可初始化或清空装备参考数据
    let configRes;
    try {
      configRes = await db.collection('admin_config').limit(1).get();
    } catch (e) {
      configRes = { data: [] };
    }
    const config = configRes.data[0] || {};
    const superAdmins = config.super_admins || config.admins || [];
    if (!superAdmins.includes(OPENID)) {
      return { success: false, error: '仅管理员可初始化装备数据' };
    }

    // 强制模式：清空旧数据后全量重建（会丢失后台手工修改，谨慎使用）
    const force = !!event.force;
    if (force) {
      await clearCollection(db, 'gear_series');
      await clearCollection(db, 'gear_models');
    }

    // 增量模式：读出库里已有的系列 / 型号（整份文档，用于逐字段比对）
    const seriesMap = new Map(); // series_id -> doc
    const modelMap = new Map();  // series_id::model -> doc
    if (!force) {
      const sRows = await fetchAll(db, 'gear_series');
      sRows.forEach(r => { if (r.series_id) seriesMap.set(r.series_id, r); });
      const mRows = await fetchAll(db, 'gear_models');
      mRows.forEach(r => { if (r.series_id && r.model) modelMap.set(modelKey(r), r); });
    }

    // 按业务键同步：缺失则新增；已存在则只写必要字段
    //   · 与库内一致 → 跳过（不做无谓写入）
    //   · 库内为空 → 补齐
    //   · 文档带 manual_edited 且库内已有值 → 保留人工修改
    async function batchSync(collection, items, keyOf, docMap, transform) {
      const BATCH = 10;
      let added = 0;
      let updated = 0;
      let unchanged = 0;
      for (let i = 0; i < items.length; i += BATCH) {
        const chunk = items.slice(i, i + BATCH);
        await Promise.all(chunk.map(item => {
          const data = transform(item);
          const doc = docMap.get(keyOf(item));
          if (!doc) {
            added += 1;
            return db.collection(collection).add({ data });
          }
          const patch = buildPatch(doc, data);
          if (!Object.keys(patch).length) {
            unchanged += 1;
            return null;
          }
          updated += 1;
          return db.collection(collection).doc(doc._id).update({ data: patch });
        }));
      }
      return { added, updated, unchanged };
    }

    // 只保留参数与定位：剔除图片与价格字段，避免重新引入版权素材
    function stripSeries(s) {
      const out = Object.assign({}, s);
      delete out.banner_image;
      delete out.images;
      delete out.price_min;
      delete out.price_max;
      out.scenario = SCENARIO_MAP[s.series_id] || [];
      if (Array.isArray(out.technologies)) {
        out.technologies = out.technologies.map(t => {
          const c = Object.assign({}, t);
          delete c.logo_url;
          delete c.image_url;
          return c;
        });
      }
      if (Array.isArray(out.features)) {
        out.features = out.features.map(f => {
          const c = Object.assign({}, f);
          delete c.image_url;
          return c;
        });
      }
      return out;
    }
    function stripModel(m) {
      const out = Object.assign({}, m);
      delete out.image;
      delete out.model_image;
      delete out.price_cn;
      return out;
    }

    const seriesStat = await batchSync('gear_series', ALL_SERIES, s => s.series_id, seriesMap, stripSeries);
    const modelStat  = await batchSync('gear_models', ALL_MODELS, modelKey, modelMap, stripModel);

    const seriesCount = seriesStat.added + seriesStat.updated;
    const modelCount  = modelStat.added + modelStat.updated;

    return {
      success: true,
      mode: force ? 'rebuild' : 'sync',
      seriesCount,
      modelCount,
      seriesAdded: seriesStat.added,
      seriesUpdated: seriesStat.updated,
      seriesUnchanged: seriesStat.unchanged,
      modelAdded: modelStat.added,
      modelUpdated: modelStat.updated,
      modelUnchanged: modelStat.unchanged,
      message: force
        ? `已全量重建：写入 ${seriesCount} 个系列 + ${modelCount} 个型号`
        : `同步完成：系列 新增 ${seriesStat.added} / 更新 ${seriesStat.updated} / 无变化 ${seriesStat.unchanged}；`
          + `型号 新增 ${modelStat.added} / 更新 ${modelStat.updated} / 无变化 ${modelStat.unchanged}`
    };
  } catch (err) {
    console.error('seedGearData error:', err);
    return { success: false, error: String(err) };
  }
};
