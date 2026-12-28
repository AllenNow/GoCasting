// 云函数：gearAccessoryService — 配件商品维护（gear_accessories：指套 / 天平 / 串钩等品牌单品）
// list / get：公开读取（仅已发布）；listAll / create / update / delete：仅管理员（admin_config.super_admins / admins）
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const COLL = 'gear_accessories';

// 细节图上限，与装备系列保持一致
const MAX_DETAIL_IMAGES = 9;

const str = v => (v == null ? '' : String(v));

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

// 首次写入时自动建集合，避免手动到控制台创建
async function ensureCollection() {
  try {
    await db.createCollection(COLL);
  } catch (e) {
    // 已存在会抛错，忽略
  }
}

function isFileId(v) {
  const id = str(v).trim();
  return id.indexOf('cloud://') === 0 || /^https:\/\//i.test(id);
}

function cleanFileList(arr) {
  const out = [];
  (Array.isArray(arr) ? arr : []).forEach(v => {
    const id = str(v).trim();
    if (!id || out.indexOf(id) >= 0 || !isFileId(id)) return;
    if (out.length < MAX_DETAIL_IMAGES) out.push(id);
  });
  return out;
}

// 字段清洗（create / update 共用）：返回 { patch } 或 { error }；未提供的字段不写入
function buildPatch(src) {
  const patch = {};

  if (src.category_id !== undefined) {
    const cid = str(src.category_id).trim();
    if (!cid) return { error: '请选择配件分类' };
    patch.category_id = cid.slice(0, 64);
  }
  if (src.brand !== undefined) {
    const brand = str(src.brand).trim();
    if (!brand) return { error: '品牌不能为空' };
    patch.brand = brand.slice(0, 40);
  }
  if (src.name !== undefined) {
    const name = str(src.name).trim();
    if (!name) return { error: '配件名称不能为空' };
    patch.name = name.slice(0, 60);
  }
  if (src.model !== undefined) patch.model = str(src.model).trim().slice(0, 60);
  if (src.summary !== undefined) patch.summary = str(src.summary).trim().slice(0, 300);

  // 规格参数：自由键值对（不同品类字段不同，后台按行录入）
  if (src.specs !== undefined) {
    const out = [];
    (Array.isArray(src.specs) ? src.specs : []).forEach(row => {
      const k = str(row && row.k).trim().slice(0, 24);
      const v = str(row && row.v).trim().slice(0, 80);
      if ((k || v) && out.length < 16) out.push({ k, v });
    });
    patch.specs = out;
  }

  // 价位等级：1 入门 / 2 进阶 / 3 高阶 / 4 旗舰；0 表示未标注（前台不展示）
  if (src.tier !== undefined) {
    const t = Number(src.tier);
    patch.tier = (t === 1 || t === 2 || t === 3 || t === 4) ? t : 0;
  }

  // 价格为历史字段：仅保留兼容接收，前台不再展示
  if (src.price !== undefined) {
    const n = Number(src.price);
    const ok = src.price !== '' && src.price != null && isFinite(n) && n >= 0;
    patch.price = ok ? Math.round(n * 100) / 100 : 0;
  }

  if (src.tags !== undefined) {
    const out = [];
    (Array.isArray(src.tags) ? src.tags : []).forEach(v => {
      const t = str(v).trim().slice(0, 16);
      if (t && out.indexOf(t) < 0 && out.length < 8) out.push(t);
    });
    patch.tags = out;
  }

  if (src.main_image !== undefined) {
    const id = str(src.main_image).trim();
    patch.main_image = isFileId(id) ? id : '';
  }
  if (src.main_thumb !== undefined) {
    const id = str(src.main_thumb).trim();
    patch.main_thumb = isFileId(id) ? id : '';
  }
  if (src.detail_images !== undefined) patch.detail_images = cleanFileList(src.detail_images);

  // 钓友怎么用（主观经验）：三项全空存 null，前台整块不展示
  if (src.usage !== undefined) {
    const u = src.usage || {};
    const usage = {
      headline: str(u.headline).trim().slice(0, 80),
      reason: str(u.reason).trim().slice(0, 300),
      tip: str(u.tip).trim().slice(0, 120),
    };
    patch.usage = (usage.headline || usage.reason || usage.tip) ? usage : null;
  }

  if (src.sort !== undefined) {
    const n = Number(src.sort);
    patch.sort = isFinite(n) ? Math.round(n) : 0;
  }
  if (src.status !== undefined) {
    patch.status = src.status === 'hidden' ? 'hidden' : 'published';
  }

  return { patch };
}

// 展示字段裁剪（不把内部字段整条返回）
function publicView(d) {
  return {
    _id: d._id,
    category_id: d.category_id || '',
    brand: d.brand || '',
    name: d.name || '',
    model: d.model || '',
    summary: d.summary || '',
    specs: Array.isArray(d.specs) ? d.specs : [],
    tier: Number(d.tier) || 0,
    price: Number(d.price) || 0,
    main_image: d.main_image || '',
    main_thumb: d.main_thumb || '',
    detail_images: Array.isArray(d.detail_images) ? d.detail_images : [],
    usage: d.usage || null,
    tags: Array.isArray(d.tags) ? d.tags : [],
    sort: Number(d.sort) || 0,
    status: d.status || 'published',
    created_at: d.created_at || null,
    updated_at: d.updated_at || null,
  };
}

function timeVal(v) {
  if (!v) return 0;
  const d = v instanceof Date ? v : new Date(v);
  const t = d.getTime();
  return isNaN(t) ? 0 : t;
}

function sortList(list) {
  return list.sort((a, b) => {
    if ((a.sort || 0) !== (b.sort || 0)) return (a.sort || 0) - (b.sort || 0);
    return timeVal(b.created_at) - timeVal(a.created_at);
  });
}

// 分页拉全（单次 get 上限 100）
async function fetchAll(where) {
  const rows = [];
  for (let skip = 0; skip < 2000; skip += 100) {
    const col = db.collection(COLL);
    const q = where ? col.where(where) : col;
    const res = await q.skip(skip).limit(100).get();
    rows.push(...res.data);
    if (res.data.length < 100) break;
  }
  return rows;
}

exports.main = async (event) => {
  const action = (event && event.action) || 'list';

  // ── 公开接口：前台列表 / 详情（只读已发布） ──
  if (action === 'list' || action === 'get') {
    if (action === 'list') {
      try {
        const categoryId = str(event && event.categoryId).trim();
        const where = categoryId
          ? { category_id: categoryId, status: 'published' }
          : { status: 'published' };
        const rows = await fetchAll(where);
        return { ok: true, list: sortList(rows.map(publicView)) };
      } catch (e) {
        // 集合尚未创建时按无数据返回
        return { ok: true, list: [] };
      }
    }

    // get：隐藏的配件仅管理员可查看（防止通过 URL 直接打开隐藏项）
    const id = str(event && event.id).trim();
    if (!id) return { ok: false, error: 'BAD_PARAM', message: '缺少配件 ID' };
    let doc = null;
    try {
      doc = (await db.collection(COLL).doc(id).get()).data;
    } catch (e) {
      doc = null;
    }
    if (!doc) return { ok: false, error: 'NOT_FOUND', message: '配件不存在或已删除' };
    if ((doc.status || 'published') !== 'published') {
      const { OPENID } = cloud.getWXContext();
      if (!(await isSuperAdmin(OPENID))) {
        return { ok: false, error: 'NOT_FOUND', message: '配件不存在或已删除' };
      }
    }
    return { ok: true, data: publicView(doc) };
  }

  // ── 管理接口：需超管 ──
  const { OPENID } = cloud.getWXContext();
  if (!(await isSuperAdmin(OPENID))) {
    return { ok: false, error: 'FORBIDDEN', message: '仅管理员可操作' };
  }

  if (action === 'listAll') {
    try {
      const rows = await fetchAll(null);
      return { ok: true, list: sortList(rows.map(publicView)) };
    } catch (e) {
      return { ok: true, list: [] };
    }
  }

  if (action === 'create') {
    const src = (event && event.data) || {};
    const built = buildPatch(src);
    if (built.error) return { ok: false, error: 'BAD_PARAM', message: built.error };
    const patch = built.patch;
    if (!patch.category_id) return { ok: false, error: 'BAD_PARAM', message: '请选择配件分类' };
    if (!patch.brand) return { ok: false, error: 'BAD_PARAM', message: '品牌不能为空' };
    if (!patch.name) return { ok: false, error: 'BAD_PARAM', message: '配件名称不能为空' };

    // 补默认值，保证新文档字段齐全
    patch.model = patch.model || '';
    patch.summary = patch.summary || '';
    patch.specs = patch.specs || [];
    patch.tier = patch.tier || 0;
    patch.price = patch.price || 0;
    patch.tags = patch.tags || [];
    patch.main_image = patch.main_image || '';
    patch.main_thumb = patch.main_thumb || '';
    patch.detail_images = patch.detail_images || [];
    patch.usage = patch.usage !== undefined ? patch.usage : null;
    patch.sort = patch.sort === undefined ? 0 : patch.sort;
    patch.status = patch.status || 'published';
    patch.created_at = db.serverDate();
    patch.updated_at = db.serverDate();

    await ensureCollection();
    const addRes = await db.collection(COLL).add({ data: patch });
    return { ok: true, id: addRes._id };
  }

  if (action === 'update') {
    const id = str(event && event.id).trim();
    if (!id) return { ok: false, error: 'BAD_PARAM', message: '缺少配件 ID' };
    const built = buildPatch((event && event.data) || {});
    if (built.error) return { ok: false, error: 'BAD_PARAM', message: built.error };
    const patch = built.patch;
    if (!Object.keys(patch).length) {
      return { ok: false, error: 'BAD_PARAM', message: '没有可更新的内容' };
    }
    patch.updated_at = db.serverDate();

    let old = null;
    try {
      old = (await db.collection(COLL).doc(id).get()).data;
    } catch (e) {
      old = null;
    }
    if (!old) return { ok: false, error: 'NOT_FOUND', message: '配件不存在或已删除' };

    await db.collection(COLL).doc(id).update({ data: patch });

    // 主图 / 细节图被替换或移除后，清理云存储里的旧文件
    const keep = {};
    const nextMain = patch.main_image !== undefined ? patch.main_image : (old.main_image || '');
    const nextThumb = patch.main_thumb !== undefined ? patch.main_thumb : (old.main_thumb || '');
    const nextDetails = patch.detail_images !== undefined
      ? patch.detail_images
      : (Array.isArray(old.detail_images) ? old.detail_images : []);
    [nextMain, nextThumb].concat(nextDetails).forEach(v => { if (v) keep[v] = 1; });
    const oldIds = [old.main_image, old.main_thumb]
      .concat(Array.isArray(old.detail_images) ? old.detail_images : [])
      .filter(v => v && String(v).indexOf('cloud://') === 0 && !keep[v]);
    const dropped = oldIds.filter((v, i) => oldIds.indexOf(v) === i);
    if (dropped.length) cloud.deleteFile({ fileList: dropped }).catch(() => {});

    return { ok: true };
  }

  if (action === 'delete') {
    const id = str(event && event.id).trim();
    if (!id) return { ok: false, error: 'BAD_PARAM', message: '缺少配件 ID' };
    let old = null;
    try {
      old = (await db.collection(COLL).doc(id).get()).data;
    } catch (e) {
      old = null;
    }
    try {
      await db.collection(COLL).doc(id).remove();
    } catch (e) {
      // 不存在视为已删除
    }
    if (old) {
      const files = [old.main_image, old.main_thumb]
        .concat(Array.isArray(old.detail_images) ? old.detail_images : [])
        .filter(v => v && String(v).indexOf('cloud://') === 0);
      const uniq = files.filter((v, i) => files.indexOf(v) === i);
      if (uniq.length) cloud.deleteFile({ fileList: uniq }).catch(() => {});
    }
    return { ok: true };
  }

  return { ok: false, error: 'UNKNOWN_ACTION', message: '未知操作' };
};
