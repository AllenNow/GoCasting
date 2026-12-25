// 云函数：speciesService — 鱼种图鉴资料维护（species）
// list：所有用户可读（页面展示）
// detail / save / seed：仅超级管理员（admin_config.super_admins / admins）
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const COLL = 'species';

// 科目枚举（前端分组 Tab 与这里保持一致）
const CATEGORIES = ['鱚科', '石首鱼科', '鲷科', '鲻科', '鲾科', '隆头鱼科', '其他'];

// 展示字段白名单：与 species 页面（列表卡 + 详情弹窗）展示的字段一一对应
const TEXT_FIELDS = [
  'name', 'en', 'pinyin', 'latin', 'icon', 'category', 'color',
  'habitat', 'season', 'size', 'weight',
  'bait', 'rig', 'rodPower', 'tips', 'alias',
  'image', 'imageCredit', 'imageSource',
];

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

// 只接受白名单字段，全部按字符串存储；category 不在枚举内时归到「其他」
function sanitize(raw) {
  const data = {};
  TEXT_FIELDS.forEach(key => {
    if (raw && raw[key] !== undefined) {
      data[key] = raw[key] == null ? '' : String(raw[key]).trim();
    }
  });
  if (data.category !== undefined && CATEGORIES.indexOf(data.category) < 0) {
    data.category = '其他';
  }
  const order = Number(raw && raw.sort_order);
  if (isFinite(order)) data.sort_order = Math.round(order);
  return data;
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const action = (event && event.action) || 'list';
  const isSuper = await isSuperAdmin(OPENID);

  // ── 列表：公开读取 ──────────────────────────────────────
  if (action === 'list') {
    let list = [];
    let missing = false;
    try {
      const res = await db.collection(COLL).orderBy('sort_order', 'asc').limit(200).get();
      list = res.data || [];
    } catch (e) {
      // 集合尚未创建：前端回退到内置数据，由超管触发导入
      missing = true;
    }
    return { ok: true, list, missing, isSuper, categories: CATEGORIES };
  }

  // ── 以下动作仅超管 ──────────────────────────────────────
  if (!isSuper) {
    return { ok: false, error: 'NO_PERMISSION', message: '仅超级管理员可编辑鱼种资料' };
  }

  // ── 单条详情 ────────────────────────────────────────────
  if (action === 'detail') {
    const id = Number(event && event.id);
    if (!id) return { ok: false, error: 'BAD_PARAM', message: '缺少鱼种 ID' };
    try {
      const res = await db.collection(COLL).where({ id }).limit(1).get();
      return { ok: true, item: (res.data || [])[0] || null, categories: CATEGORIES };
    } catch (e) {
      return { ok: true, item: null, categories: CATEGORIES };
    }
  }

  // ── 保存单条 ────────────────────────────────────────────
  if (action === 'save') {
    const id = Number(event && event.id);
    if (!id) return { ok: false, error: 'BAD_PARAM', message: '缺少鱼种 ID' };

    const patch = sanitize(event && event.data);
    if (patch.name !== undefined && !patch.name) {
      return { ok: false, error: 'BAD_PARAM', message: '名称不能为空' };
    }
    if (!Object.keys(patch).length) {
      return { ok: false, error: 'BAD_PARAM', message: '没有需要更新的字段' };
    }
    patch.updatedAt = db.serverDate();
    patch.updatedBy = OPENID || '';

    try {
      const upd = await db.collection(COLL).where({ id }).update({ data: patch });
      if (upd && upd.stats && upd.stats.updated > 0) return { ok: true, created: false };
    } catch (e) {
      // 集合不存在，走下面的新增分支
    }

    // 云端还没有这条记录（未导入过）：按当前编辑内容新建
    const doc = Object.assign({ id }, patch, { createdAt: db.serverDate() });
    doc._id = 'sp_' + id;
    try {
      await db.collection(COLL).add({ data: doc });
      return { ok: true, created: true };
    } catch (e) {
      try {
        await ensureCollection();
        await db.collection(COLL).add({ data: doc });
        return { ok: true, created: true };
      } catch (e2) {
        return { ok: false, error: 'WRITE_FAILED', message: e2.message || String(e2) };
      }
    }
  }

  // ── 初始数据导入：以 id 去重，已存在则跳过 ─────────────────
  if (action === 'seed') {
    const items = Array.isArray(event && event.items) ? event.items : [];
    if (!items.length) return { ok: false, error: 'BAD_PARAM', message: '没有可导入的数据' };

    await ensureCollection();
    let existIds = {};
    try {
      const existRes = await db.collection(COLL).limit(200).field({ id: true }).get();
      (existRes.data || []).forEach(d => { existIds[String(d.id)] = true; });
    } catch (e) {}

    let inserted = 0;
    let skipped = 0;
    for (let i = 0; i < items.length; i++) {
      const raw = items[i] || {};
      const id = Number(raw.id);
      if (!id || existIds[String(id)]) { skipped++; continue; }
      const data = sanitize(raw);
      data.id = id;
      data._id = 'sp_' + id;
      if (data.sort_order === undefined) data.sort_order = i + 1;
      try {
        await db.collection(COLL).add({ data });
        inserted++;
      } catch (e) {
        skipped++;
      }
    }
    return { ok: true, inserted, skipped, total: items.length };
  }

  return { ok: false, error: 'BAD_ACTION', message: '未知操作：' + action };
};
