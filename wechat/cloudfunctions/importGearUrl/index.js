// 云函数：importGearUrl — 按 CSV 批量写入装备系列的官网链接
//
// 使用流程：
//   1) 编辑本目录下 urls.csv，只需填写「官网链接」列（其他列请勿改动）
//   2) 上传并部署本云函数（CSV 会随函数一起上传）
//   3) 云控制台测试传 {} → 预览哪些行会被写入
//   4) 传 { "confirm": true } → 真正写入
//
// 权限：仅 admin_config.super_admins
const cloud = require('wx-server-sdk');
const fs = require('fs');
const path = require('path');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const CSV_FILE = path.join(__dirname, 'urls.csv');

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

// 支持双引号包裹与转义的简易 CSV 解析
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuote) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') { inQuote = false; }
      else { cell += ch; }
    } else if (ch === '"') { inQuote = true; }
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') { cell += ch; }
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function readRecords() {
  const raw = fs.readFileSync(CSV_FILE, 'utf8').replace(/^\uFEFF/, '');
  const rows = parseCsv(raw);
  if (rows.length < 2) return [];

  const header = rows[0].map(h => h.trim());
  const iId = header.indexOf('series_id');
  const iUrl = header.indexOf('官网链接');
  const iName = header.indexOf('系列名');
  if (iId < 0 || iUrl < 0) {
    throw new Error('CSV 表头缺少 series_id 或 官网链接 列');
  }

  const records = [];
  const invalid = [];
  const seen = new Set();

  rows.slice(1).forEach((r, idx) => {
    if (!r || !r.length) return;
    const seriesId = (r[iId] || '').trim();
    const url = (r[iUrl] || '').trim();
    if (!seriesId || !url) return;            // 未填写则跳过
    if (seen.has(seriesId)) return;           // 重复行只取第一条
    seen.add(seriesId);
    if (!/^https?:\/\//i.test(url)) {
      invalid.push({ line: idx + 2, seriesId, url, reason: '需以 http(s):// 开头' });
      return;
    }
    records.push({ seriesId, url, name: (r[iName] || '').trim() });
  });

  return { records, invalid };
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  if (!(await isSuperAdmin(OPENID))) {
    return { ok: false, error: 'FORBIDDEN', message: '仅超级管理员可执行' };
  }

  const dryRun = event && event.confirm === true ? false : true;
  let parsed;
  try {
    parsed = readRecords();
  } catch (e) {
    return { ok: false, error: 'CSV_PARSE_FAILED', message: e.message };
  }

  const { records, invalid } = parsed;
  if (!records.length) {
    return { ok: true, dryRun, updated: 0, missing: [], invalid, tip: 'CSV 中还没有填写任何官网链接' };
  }

  const updated = [];
  const missing = [];
  const failed = [];

  for (const rec of records) {
    try {
      const res = await db.collection('gear_series').where({ series_id: rec.seriesId }).get();
      if (!res.data.length) {
        missing.push(rec.seriesId);
        continue;
      }
      const doc = res.data[0];
      if (!dryRun) {
        await db.collection('gear_series').doc(doc._id).update({
          data: {
            official_url: rec.url,
            updated_at: db.serverDate(),
          },
        });
      }
      updated.push({ seriesId: rec.seriesId, name: rec.name || doc.series_name, url: rec.url });
    } catch (e) {
      failed.push({ seriesId: rec.seriesId, message: e.message });
    }
  }

  return {
    ok: true,
    dryRun,
    updatedCount: updated.length,
    missing,
    invalid,
    failed,
    updated: updated.slice(0, 20),
    tip: dryRun
      ? '预览模式，未写入；确认后传 { "confirm": true } 执行'
      : '已写入',
  };
};
