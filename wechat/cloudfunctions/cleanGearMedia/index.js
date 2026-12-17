// 云函数：cleanGearMedia — 一次性清理装备数据中的图片与价格字段
// 权限：仅超级管理员（admin_config.super_admins）
// 用法：
//   1) 预览：{} 或 { "dryRun": true }
//   2) 执行：{ "confirm": true }
//
// 清理内容：
//   gear_series：banner_image、images、price_min、price_max；
//                technologies[].logo_url / image_url；features[].image_url
//   gear_models：image、model_image、price_cn
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const PAGE = 100;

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

// 去掉对象里的指定字段，返回新对象
function strip(obj, keys) {
  const out = {};
  Object.keys(obj).forEach(k => {
    if (keys.indexOf(k) < 0) out[k] = obj[k];
  });
  return out;
}

async function fetchAll(name) {
  const all = [];
  for (let skip = 0; ; skip += PAGE) {
    const res = await db.collection(name).skip(skip).limit(PAGE).get();
    all.push.apply(all, res.data);
    if (res.data.length < PAGE) break;
  }
  return all;
}

async function cleanSeries(dryRun) {
  const list = await fetchAll('gear_series');
  let changed = 0;
  let techCleaned = 0;
  let featureCleaned = 0;

  for (const doc of list) {
    const data = {};
    if (doc.banner_image !== undefined) data.banner_image = _.remove();
    if (doc.images !== undefined) data.images = _.remove();
    if (doc.price_min !== undefined) data.price_min = _.remove();
    if (doc.price_max !== undefined) data.price_max = _.remove();

    if (Array.isArray(doc.technologies) && doc.technologies.length) {
      const cleaned = doc.technologies.map(t => {
        if (t && (t.logo_url || t.image_url)) techCleaned++;
        return strip(t, ['logo_url', 'image_url']);
      });
      data.technologies = cleaned;
    }

    if (Array.isArray(doc.features) && doc.features.length) {
      const cleaned = doc.features.map(f => {
        if (f && f.image_url) featureCleaned++;
        return strip(f, ['image_url']);
      });
      data.features = cleaned;
    }

    if (Object.keys(data).length === 0) continue;
    changed++;
    if (!dryRun) {
      await db.collection('gear_series').doc(doc._id).update({ data });
    }
  }

  return { total: list.length, changed, techCleaned, featureCleaned };
}

async function cleanModels(dryRun) {
  const list = await fetchAll('gear_models');
  let changed = 0;

  for (const doc of list) {
    const data = {};
    if (doc.image !== undefined) data.image = _.remove();
    if (doc.model_image !== undefined) data.model_image = _.remove();
    if (doc.price_cn !== undefined) data.price_cn = _.remove();

    if (Object.keys(data).length === 0) continue;
    changed++;
    if (!dryRun) {
      await db.collection('gear_models').doc(doc._id).update({ data });
    }
  }

  return { total: list.length, changed };
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  if (!(await isSuperAdmin(OPENID))) {
    return { ok: false, error: 'FORBIDDEN', message: '仅超级管理员可执行' };
  }

  const dryRun = event && event.confirm === true ? false : true;

  try {
    const series = await cleanSeries(dryRun);
    const models = await cleanModels(dryRun);
    return {
      ok: true,
      dryRun,
      series,
      models,
      tip: dryRun ? '预览模式，未写入；确认无误后传 { "confirm": true } 执行' : '已清理完成',
    };
  } catch (e) {
    return { ok: false, error: 'CLEAN_FAILED', message: e.message };
  }
};
