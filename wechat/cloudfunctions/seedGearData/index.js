// cloudfunctions/seedGearData/index.js
// 装备数据初始化 — 写入 gear_series + gear_models
//
// 默认「增量同步」：缺失的系列 / 型号新增；已存在的只补空缺字段——
//   · 与库内一致 → 跳过；
//   · 库内已有值 → 一律保留，不覆盖；
//   · 库内为空 → 补齐。
// 图片、官网链接等种子之外的字段永不触碰。
// 传 { force: true } 才是全量重建：先清空两个集合，再按种子数据整体写入。
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const { SERIES_DATA, SERIES_DATA_RODS } = require('./data/series');
const { MODELS_DATA, MODELS_DATA_RODS, MODELS_DATA_SPIN_POWER, MODELS_DATA_AXELSPIN, MODELS_DATA_FLIEGEN, MODELS_DATA_SURF_LANDER_JOINT, MODELS_DATA_SURF_LANDER_TELE, MODELS_DATA_SURF_GAZER_CN, MODELS_DATA_SURF_CHASER_CN, MODELS_DATA_SPINJOY_CN, MODELS_DATA_ACTIVECAST_CN, MODELS_DATA_PRIME_SURF_CN, MODELS_DATA_PRIME_SURF_JDM } = require('./data/models');
const { SCENARIO_MAP } = require('./data/scenarios');
const { USAGE_MAP } = require('./data/usage');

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

// 已被彻底删除的系列（gear_seed_removals）：同步时要从种子里剔除，
// 否则内置数据会在下次同步时被重新写回，删除形同虚设
async function loadSeedRemovals(db) {
  const set = new Set();
  try {
    const rows = await fetchAll(db, 'gear_seed_removals', ['series_id']);
    rows.forEach(r => { if (r && r.series_id) set.add(r.series_id); });
  } catch (e) {
    // 台账集合还不存在（从未删除过），按空处理
  }
  return set;
}

// 「删了又重新新增」的处理：库里重新出现同 series_id 的系列，说明是人工重建，
// 立即解除删除台账，让它重新纳入种子同步（否则同步永远跳过它、字段也不再补齐）
async function releaseRestoredRemovals(db, removals) {
  if (!removals.size) return [];
  const rows = await fetchAll(db, 'gear_series', ['series_id']);
  const present = new Set(rows.map(r => r.series_id).filter(Boolean));
  const released = [];
  for (const sid of [...removals]) {
    if (!present.has(sid)) continue;
    try {
      const res = await db.collection('gear_seed_removals').where({ series_id: sid }).get();
      for (const d of res.data) {
        await db.collection('gear_seed_removals').doc(d._id).remove();
      }
      removals.delete(sid);
      released.push(sid);
    } catch (e) {
      console.warn('解除删除台账失败: ' + sid, e && e.message);
    }
  }
  return released;
}

// 一次性迁移：KISU SPECIAL 裸竿（ST）不再独立成一个「品」，
// 型号并入标准并继系列并补 (ST) 后缀（与 SPIN POWER 的 ST 版命名一致），随后删除裸竿系列。
async function mergeStripSeries(db) {
  const FROM = 'shimano_kisu_special_strip_rod_cn';
  const TO = 'shimano_kisu_special_rod_cn';

  const fromRes = await db.collection('gear_series').where({ series_id: FROM }).limit(1).get();
  if (!fromRes.data.length) return { merged: 0, skipped: 'no-source' };

  const toRes = await db.collection('gear_series').where({ series_id: TO }).limit(1).get();
  if (!toRes.data.length) return { merged: 0, skipped: 'no-target' };

  const rows = await fetchAll(db, 'gear_models');
  const mine = rows.filter(r => r.series_id === FROM);
  let merged = 0;
  for (let i = 0; i < mine.length; i++) {
    const m = mine[i];
    const model = String(m.model || '');
    const next = /[（(]ST[）)]/i.test(model) ? model : model + '(ST)';
    await db.collection('gear_models').doc(m._id).update({
      data: { series_id: TO, model: next },
    });
    merged += 1;
  }
  await db.collection('gear_series').doc(fromRes.data[0]._id).remove();
  return { merged, removedSeries: FROM };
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
//   · 库内已有值 → 一律保留（人工或历史同步的结果都不再覆盖）
//   · 库内为空（含缺失）→ 补齐种子值
// 需要把种子里的最新文案 / 规格强制写回时，走 { force: true } 全量重建。
function buildPatch(doc, seed) {
  const patch = {};
  Object.keys(seed).forEach(key => {
    const next = seed[key];
    const prev = doc ? doc[key] : undefined;
    if (sameVal(next, prev)) return;
    if (!isEmptyVal(prev)) return;
    patch[key] = next;
  });
  return patch;
}

// 文档完整度评分：非空字段越多越完整。库里出现同一 series_id 的多条文档时，
// 用它挑出「留哪条」，其余条目的非空字段合并过去后删除，避免空壳长期占位。
function docScore(doc) {
  if (!doc) return -1;
  let n = 0;
  Object.keys(doc).forEach(k => {
    if (k === '_id') return;
    if (!isEmptyVal(doc[k])) n += 1;
  });
  return n;
}

// 按 series_id 分组（保持插入顺序，便于结果可读）
function groupBySeriesId(rows) {
  const groups = new Map();
  rows.forEach(r => {
    if (!r || !r.series_id) return;
    if (!groups.has(r.series_id)) groups.set(r.series_id, []);
    groups.get(r.series_id).push(r);
  });
  return groups;
}

// 只读体检：不改任何数据，只报告库里的不一致
//   · 重复系列：同一 series_id 多条文档
//   · 空壳系列：缺 series_name 的文档（其中没有型号的可直接删）
//   · 缺字段：brand / price_tier / market / sort_order / category 为空
//   · 无型号系列：卡片会显示「0个型号」
//   · 孤儿型号：型号的 series_id 找不到对应系列
//   · 与种子对比：库里缺哪些、库里多出哪些
async function auditGear(db, removals) {
  const series = await fetchAll(db, 'gear_series');
  const models = await fetchAll(db, 'gear_models', ['series_id', 'model', 'category']);

  const groups = groupBySeriesId(series);
  const modelCount = new Map();
  models.forEach(m => {
    if (!m.series_id) return;
    modelCount.set(m.series_id, (modelCount.get(m.series_id) || 0) + 1);
  });

  const duplicates = [];
  const shells = [];
  const missingFields = [];
  const noModels = [];
  const brandCase = [];

  groups.forEach((list, sid) => {
    const mc = modelCount.get(sid) || 0;
    if (list.length > 1) {
      duplicates.push({
        series_id: sid,
        count: list.length,
        docs: list.map(d => ({ _id: d._id, series_name: d.series_name || '', score: docScore(d) })),
      });
    }
    if (!mc) noModels.push(sid);
    list.forEach(d => {
      if (isEmptyVal(d.series_name)) {
        shells.push({ _id: d._id, series_id: sid, models: mc, removable: mc === 0 });
      }
      const miss = [];
      if (isEmptyVal(d.brand)) miss.push('brand');
      if (isEmptyVal(d.price_tier)) miss.push('price_tier');
      if (isEmptyVal(d.market)) miss.push('market');
      if (isEmptyVal(d.sort_order)) miss.push('sort_order');
      if (isEmptyVal(d.category)) miss.push('category');
      if (miss.length) missingFields.push({ _id: d._id, series_id: sid, missing: miss });
      // 品牌写法不规范（如 Shimano）——修复会统一成 SHIMANO
      if (!isEmptyVal(d.brand) && brandLabel(d.brand) !== d.brand) brandCase.push(sid);
    });
  });

  const orphanModels = [];
  const orphanSids = new Set();
  models.forEach(m => {
    if (m.series_id && !groups.has(m.series_id)) orphanSids.add(m.series_id);
  });
  orphanSids.forEach(sid => orphanModels.push(sid));

  const allSeedIds = ALL_SERIES.map(s => s.series_id);
  const removedSeedIds = allSeedIds.filter(id => removals.has(id));
  const seedIds = new Set(allSeedIds.filter(id => !removals.has(id)));
  const dbIds = new Set(groups.keys());
  // 已删除但库里又被重建的：同步时会自动解除台账
  const removedRebuilt = removedSeedIds.filter(id => dbIds.has(id));
  const seedNotInDb = [...seedIds].filter(id => !dbIds.has(id));
  const dbNotInSeed = [...dbIds].filter(id => !seedIds.has(id) && !removals.has(id));

  return {
    seriesTotal: series.length,
    modelTotal: models.length,
    seriesUnique: groups.size,
    duplicateGroups: duplicates.length,
    shellCount: shells.length,
    removableShellCount: shells.filter(s => s.removable).length,
    missingFieldDocCount: missingFields.length,
    noModelSeriesCount: noModels.length,
    brandCaseCount: brandCase.length,
    removedSeedCount: removedSeedIds.length,
    removedSeedIds: removedSeedIds.slice(0, 30),
    removedRebuiltCount: removedRebuilt.length,
    removedRebuiltIds: removedRebuilt.slice(0, 30),
    orphanModelSeries: orphanModels,
    seedNotInDb,
    dbNotInSeed,
    duplicates: duplicates.slice(0, 30),
    shells: shells.slice(0, 30),
    missingFields: missingFields.slice(0, 30),
    noModels: noModels.slice(0, 60),
    brandCase: brandCase.slice(0, 30),
  };
}

// 修复：合并重复系列 → 删除可删的空壳 → 按实际型号数重算 model_count
// 不做新增/覆盖（补种子内容交给后续的增量同步）
async function repairGear(db) {
  const series = await fetchAll(db, 'gear_series');
  const models = await fetchAll(db, 'gear_models', ['series_id', 'model']);
  const groups = groupBySeriesId(series);

  const modelCount = new Map();
  models.forEach(m => {
    if (!m.series_id) return;
    modelCount.set(m.series_id, (modelCount.get(m.series_id) || 0) + 1);
  });

  let dupGroups = 0;
  let removedDup = 0;
  let removedShell = 0;
  const removedShellIds = [];
  const removedIds = new Set();   // 已被删除的文档 _id，后续步骤跳过

  // 1) 重复系列：保留最完整的一条，其余条目的非空字段只补空合并过去，然后删除
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    dupGroups += 1;
    let best = list[0];
    list.forEach(d => { if (docScore(d) > docScore(best)) best = d; });

    const patch = {};
    list.forEach(d => {
      if (d._id === best._id) return;
      Object.keys(d).forEach(k => {
        if (k === '_id') return;
        if (isEmptyVal(best[k]) && !isEmptyVal(d[k])) patch[k] = d[k];
      });
    });
    if (Object.keys(patch).length) {
      await db.collection('gear_series').doc(best._id).update({ data: patch });
    }
    for (const d of list) {
      if (d._id === best._id) continue;
      await db.collection('gear_series').doc(d._id).remove();
      removedIds.add(d._id);
      removedDup += 1;
    }
  }

  // 2) 空壳删除：没有系列名且没有任何型号的文档（删掉后由增量同步按种子重建）
  const shells = series.filter(d => isEmptyVal(d.series_name) && !(modelCount.get(d.series_id) || 0));
  for (const d of shells) {
    await db.collection('gear_series').doc(d._id).remove();
    removedIds.add(d._id);
    removedShell += 1;
    removedShellIds.push(d.series_id);
  }

  // 3) 品牌统一全大写：库里历史值可能是 Shimano / Daiwa，与筛选、种子保持同一写法
  let fixedBrand = 0;
  for (const d of series) {
    if (removedIds.has(d._id)) continue;
    const label = brandLabel(d.brand);
    if (label && label !== d.brand) {
      fixedBrand += 1;
      await db.collection('gear_series').doc(d._id).update({ data: { brand: label } });
    }
  }

  // 4) model_count 在同步之后统一重算（见 recountModelCount），避免与种子写入互相覆盖

  return { dupGroups, removedDup, removedShell, removedShellIds, fixedBrand };
}

// 品牌规范写法：已知品牌转全大写，自定义品牌保持原样（与小程序 utils/gearBrands.js 一致）
const KNOWN_BRANDS = ['SHIMANO', 'DAIWA', 'MUYU', '八色达人'];
function brandLabel(brand) {
  const s = String(brand == null ? '' : brand).trim();
  if (!s) return '';
  const upper = s.toUpperCase();
  return KNOWN_BRANDS.indexOf(upper) >= 0 ? upper : s;
}

// 按实际型号数重算所有系列的 model_count：一次得到最终一致值
async function recountModelCount(db) {
  const series = await fetchAll(db, 'gear_series', ['series_id', 'model_count']);
  const models = await fetchAll(db, 'gear_models', ['series_id']);
  const count = new Map();
  models.forEach(m => {
    if (!m.series_id) return;
    count.set(m.series_id, (count.get(m.series_id) || 0) + 1);
  });

  let fixed = 0;
  const done = new Set();
  for (const d of series) {
    if (!d.series_id || done.has(d.series_id)) continue;
    done.add(d.series_id);
    const real = count.get(d.series_id) || 0;
    if (Number(d.model_count) !== real) {
      fixed += 1;
      await db.collection('gear_series').doc(d._id).update({ data: { model_count: real } });
    }
  }
  return { fixed };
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

    // 已彻底删除的系列：从种子里剔除，避免同步把删掉的系列写回来
    const removals = await loadSeedRemovals(db);

    // 只读体检：传 { audit: true } 只返回库里的一致性问题，不写任何数据
    if (event.audit === true) {
      const report = await auditGear(db, removals);
      return { success: true, mode: 'audit', audit: report };
    }

    // 删了又重建的系列：先解除台账，让它重新纳入种子维护
    const released = await releaseRestoredRemovals(db, removals);
    if (released.length) console.log('已解除删除台账:', released);

    const activeSeries = removals.size
      ? ALL_SERIES.filter(s => !removals.has(s.series_id))
      : ALL_SERIES;
    const activeModels = removals.size
      ? ALL_MODELS.filter(m => !removals.has(m.series_id))
      : ALL_MODELS;

    // 修复：合并重复系列 + 删除空壳 + 重算型号数，随后继续走增量同步补齐种子内容
    let repairStat = null;
    if (!force && event.repair === true) {
      repairStat = await repairGear(db);
    }

    // 一次性迁移：把 KISU SPECIAL 裸竿系列并入标准并继系列。
    // 必须发生在读取系列/型号索引之前，否则同步仍会按旧的 series_id 比对。
    let stripMerge = null;
    if (!force) {
      try {
        stripMerge = await mergeStripSeries(db);
      } catch (e) {
        console.warn('裸竿系列合并失败（不影响后续同步）', e);
      }
    }

    if (force) {
      await clearCollection(db, 'gear_series');
      await clearCollection(db, 'gear_models');
    }

    // 增量模式：读出库里已有的系列 / 型号（整份文档，用于逐字段比对）
    // 同一 series_id 出现多条文档时，只维护最完整的那条，并记录重复情况
    const seriesMap = new Map(); // series_id -> doc
    const modelMap = new Map();  // series_id::model -> doc
    const dupSeries = [];
    const dupModels = [];
    if (!force) {
      const sRows = await fetchAll(db, 'gear_series');
      const groups = groupBySeriesId(sRows);
      groups.forEach((list, sid) => {
        if (list.length > 1) dupSeries.push({ series_id: sid, count: list.length });
        let best = list[0];
        list.forEach(d => { if (docScore(d) > docScore(best)) best = d; });
        seriesMap.set(sid, best);
      });
      const mRows = await fetchAll(db, 'gear_models');
      const mSeen = new Set();
      mRows.forEach(r => {
        if (!r.series_id || !r.model) return;
        const k = modelKey(r);
        if (mSeen.has(k)) { dupModels.push(k); return; }
        mSeen.add(k);
        modelMap.set(k, r);
      });
    }

    // 按业务键同步：缺失则新增；已存在则只补空缺字段
    //   · 与库内一致 → 跳过（不做无谓写入）
    //   · 库内已有值 → 一律保留
    //   · 库内为空 → 补齐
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
      delete out.detail_images;   // 细节图由后台维护，同步不覆盖
      delete out.price_min;
      delete out.price_max;
      out.scenario = SCENARIO_MAP[s.series_id] || [];
      // 钓友怎么用（主观经验）：种子里有就带上，库内已有值不会被覆盖
      const usage = USAGE_MAP[s.series_id];
      if (usage) out.usage = usage;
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

    const seriesStat = await batchSync('gear_series', activeSeries, s => s.series_id, seriesMap, stripSeries);
    const modelStat  = await batchSync('gear_models', activeModels, modelKey, modelMap, stripModel);

    // 修复模式下再按实际型号数统一重算一次 model_count（放在同步之后，一次得到最终值）
    let recount = null;
    if (repairStat) {
      recount = await recountModelCount(db);
      repairStat.recountedModelCount = recount.fixed;
    }

    const seriesCount = seriesStat.added + seriesStat.updated;
    const modelCount  = modelStat.added + modelStat.updated;

    return {
      success: true,
      mode: force ? 'rebuild' : (repairStat ? 'repair' : 'sync'),
      stripMerge,
      repair: repairStat,
      seedRemovals: removals.size,
      released,
      dupSeries,
      dupModels: dupModels.slice(0, 20),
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
        : (released.length ? `已恢复 ${released.length} 个此前删除过的系列（重新纳入同步）；` : '')
          + (repairStat
            ? `修复完成：合并重复系列 ${repairStat.dupGroups} 组（删除 ${repairStat.removedDup} 条）/ 删除空壳 ${repairStat.removedShell} 条 / 品牌统一大写 ${repairStat.fixedBrand} 条 / 校正型号数 ${repairStat.recountedModelCount} 条；`
            : '')
          + `同步完成：系列 新增 ${seriesStat.added} / 补齐 ${seriesStat.updated} / 无变化 ${seriesStat.unchanged}；`
          + `型号 新增 ${modelStat.added} / 补齐 ${modelStat.updated} / 无变化 ${modelStat.unchanged}`
    };
  } catch (err) {
    console.error('seedGearData error:', err);
    return { success: false, error: String(err) };
  }
};
