// 云函数：gearGuideMedia — 配件介绍（线组/竿架/钓箱等静态内容）的配图与文案覆盖
// list：公开读取 { guide_id, image_fileid, content }
// save / remove / saveContent / resetContent：仅管理员（admin_config.super_admins / admins）
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const COLL = 'gear_guide_images';

// 文案长度上限，防止误粘贴超长内容
const LIMITS = {
  name: 40,
  en: 60,
  tagline: 160,
  tags: 10,
  tag: 24,
  quick: 8,
  quickKey: 24,
  quickValue: 60,
  sections: 8,
  sectionTitle: 60,
  sectionBody: 3000,
};

function cleanStr(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max);
}

function sanitizeContent(raw) {
  const c = raw || {};
  const content = {
    name: cleanStr(c.name, LIMITS.name),
    en: cleanStr(c.en, LIMITS.en),
    tagline: cleanStr(c.tagline, LIMITS.tagline),
    tags: [],
    quick: [],
    sections: [],
  };

  (Array.isArray(c.tags) ? c.tags : []).slice(0, LIMITS.tags).forEach(t => {
    const v = cleanStr(t, LIMITS.tag);
    if (v) content.tags.push(v);
  });

  (Array.isArray(c.quick) ? c.quick : []).slice(0, LIMITS.quick).forEach(row => {
    const k = cleanStr(row && row.k, LIMITS.quickKey);
    const v = cleanStr(row && row.v, LIMITS.quickValue);
    if (k || v) content.quick.push({ k, v });
  });

  (Array.isArray(c.sections) ? c.sections : []).slice(0, LIMITS.sections).forEach(sec => {
    const title = cleanStr(sec && sec.title, LIMITS.sectionTitle);
    const body = cleanStr(sec && sec.body, LIMITS.sectionBody);
    if (title || body) content.sections.push({ title, body });
  });

  return content;
}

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

async function readDoc(guideId) {
  try {
    const res = await db.collection(COLL).doc(guideId).get();
    return res.data;
  } catch (e) {
    return null;
  }
}

exports.main = async (event) => {
  const action = (event && event.action) || 'list';

  if (action === 'list') {
    try {
      const res = await db.collection(COLL).limit(100).get();
      return {
        ok: true,
        data: res.data.map(d => ({
          guide_id: d._id,
          image_fileid: d.image_fileid || '',
          content: d.content || null,
        })),
      };
    } catch (e) {
      // 集合尚未创建时按无图无覆盖处理
      return { ok: true, data: [] };
    }
  }

  const { OPENID } = cloud.getWXContext();
  if (!(await isSuperAdmin(OPENID))) {
    return { ok: false, error: 'FORBIDDEN', message: '仅管理员可操作' };
  }

  const guideId = String((event && event.guideId) || '').trim();
  if (!guideId || guideId.length > 64) {
    return { ok: false, error: 'BAD_PARAM', message: '缺少 guideId' };
  }

  if (action === 'save') {
    const fileID = String((event && event.fileID) || '');
    if (fileID.indexOf('cloud://') !== 0) {
      return { ok: false, error: 'BAD_PARAM', message: '缺少 fileID' };
    }

    const old = await readDoc(guideId);
    await ensureCollection();
    // set 会覆盖整条文档，需保留已有的自定义文案
    const data = { image_fileid: fileID, updated_at: db.serverDate() };
    if (old && old.content) data.content = old.content;
    await db.collection(COLL).doc(guideId).set({ data });

    if (old && old.image_fileid && old.image_fileid !== fileID) {
      cloud.deleteFile({ fileList: [old.image_fileid] }).catch(() => {});
    }
    return { ok: true, fileID };
  }

  if (action === 'remove') {
    const old = await readDoc(guideId);
    if (!old) return { ok: true };

    if (old.content) {
      // 只移除图片，保留自定义文案
      await db.collection(COLL).doc(guideId).update({
        data: { image_fileid: _.remove(), updated_at: db.serverDate() },
      });
    } else {
      try {
        await db.collection(COLL).doc(guideId).remove();
      } catch (e) {
        // 文档不存在视为已移除
      }
    }
    if (old.image_fileid) {
      cloud.deleteFile({ fileList: [old.image_fileid] }).catch(() => {});
    }
    return { ok: true };
  }

  if (action === 'saveContent') {
    const content = sanitizeContent(event && event.content);
    if (!content.name) {
      return { ok: false, error: 'BAD_PARAM', message: '名称不能为空' };
    }
    if (!content.sections.length) {
      return { ok: false, error: 'BAD_PARAM', message: '至少保留一段正文' };
    }

    const old = await readDoc(guideId);
    await ensureCollection();
    const data = { content, updated_at: db.serverDate() };
    if (old && old.image_fileid) data.image_fileid = old.image_fileid;
    await db.collection(COLL).doc(guideId).set({ data });
    return { ok: true };
  }

  if (action === 'resetContent') {
    const old = await readDoc(guideId);
    if (!old) return { ok: true };

    if (old.image_fileid) {
      // 保留图片，仅清除文案覆盖
      await db.collection(COLL).doc(guideId).update({
        data: { content: _.remove(), updated_at: db.serverDate() },
      });
    } else {
      try {
        await db.collection(COLL).doc(guideId).remove();
      } catch (e) {
        // 文档不存在视为已重置
      }
    }
    return { ok: true };
  }

  return { ok: false, error: 'UNKNOWN_ACTION', message: '未知操作' };
};
