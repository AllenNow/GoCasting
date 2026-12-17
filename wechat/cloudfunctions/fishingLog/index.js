// 云函数：fishingLog — 钓况实录（管理员录入、公开展示）
// 权限：管理员可录入/编辑；超级管理员可发布、补录、删除。
// 时效：出钓结束时间距提交不得超过 24 小时（超级管理员可历史补录）。
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const COLL = 'fishing_logs';
const HOUR = 60 * 60 * 1000;
const BJ_OFFSET = 8 * HOUR;
const LATE_LIMIT = 24 * HOUR;      // 24 小时内录入
const DATA_WINDOW = 7 * 24 * HOUR; // 数据源可回溯 7 天

async function getRole(openid) {
  let config = {};
  try {
    const res = await db.collection('admin_config').limit(1).get();
    config = res.data[0] || {};
  } catch (e) {
    config = {};
  }
  const superAdmins = config.super_admins || config.admins || [];
  const competitionAdmins = config.competition_admins || [];
  const isSuperAdmin = superAdmins.indexOf(openid) >= 0;
  const isCompetitionAdmin = competitionAdmins.indexOf(openid) >= 0;
  return {
    isSuperAdmin: isSuperAdmin,
    isCompetitionAdmin: isCompetitionAdmin,
    isAdmin: isSuperAdmin || isCompetitionAdmin,
  };
}

function str(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max);
}

function num(v, min, max, digits) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  if (!isFinite(n)) return null;
  if (n < min || n > max) return null;
  return digits != null ? parseFloat(n.toFixed(digits)) : n;
}

function parseHM(v) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim());
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const mi = parseInt(m[2], 10);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

// 北京时间「日期 + 时刻」→ 绝对时间戳
function endTimestamp(date, hhmm) {
  const dm = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(date || '').trim());
  const mins = parseHM(hhmm);
  if (!dm || mins == null) return null;
  return Date.UTC(
    parseInt(dm[1], 10),
    parseInt(dm[2], 10) - 1,
    parseInt(dm[3], 10),
    Math.floor(mins / 60),
    mins % 60
  ) - BJ_OFFSET;
}

function windDirText(deg) {
  if (typeof deg !== 'number' || !isFinite(deg)) return '';
  const dirs = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  return dirs[Math.round(((deg % 360) + 360) % 360 / 45) % 8] + '风';
}

function inSession(h, startMin, endMin) {
  const m = /(\d{1,2}):(\d{2})/.exec((h && (h.time || h.timeStr)) || '');
  if (!m) return false;
  const v = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  if (endMin <= startMin) return v >= startMin || v <= endMin;
  return v >= startMin && v <= endMin;
}

// 出钓时段内的海况汇总：只统计真正在钓的那几个小时，避免用全天数据误导
function buildSummary(environment, session, result) {
  const env = environment || {};
  const hourly = Array.isArray(env.hourly) ? env.hourly : [];
  const startMin = parseHM(session && session.start);
  const endMin = parseHM(session && session.end);
  const inRange = (startMin != null && endMin != null)
    ? hourly.filter(function(h) { return inSession(h, startMin, endMin); })
    : hourly;
  const rows = inRange.length ? inRange : hourly;

  const waves = rows.map(function(h) { return h.wave; }).filter(function(v) { return typeof v === 'number'; });
  const temps = rows.map(function(h) { return h.waterTemp; }).filter(function(v) { return typeof v === 'number'; });
  const winds = rows.map(function(h) { return h.windSpeed; }).filter(function(v) { return typeof v === 'number'; });
  const dirs = rows.map(function(h) { return h.windDir; }).filter(function(v) { return typeof v === 'number'; });

  const avg = function(list) {
    if (!list.length) return null;
    return list.reduce(function(a, b) { return a + b; }, 0) / list.length;
  };
  const dirCount = {};
  dirs.forEach(function(d) { const k = windDirText(d); dirCount[k] = (dirCount[k] || 0) + 1; });
  let dominant = '';
  let maxCount = 0;
  Object.keys(dirCount).forEach(function(k) {
    if (dirCount[k] > maxCount) { maxCount = dirCount[k]; dominant = k; }
  });

  return {
    tideType: str(env.tideType, 6),
    waveMax: waves.length ? parseFloat(Math.max.apply(null, waves).toFixed(1)) : null,
    waterTemp: temps.length ? parseFloat(avg(temps).toFixed(1)) : null,
    windSpeed: winds.length ? parseFloat(avg(winds).toFixed(1)) : null,
    windDir: dominant,
    airTemp: rows.length
      ? (function() {
          const ts = rows.map(function(h) { return h.airTemp; }).filter(function(v) { return typeof v === 'number'; });
          return ts.length ? parseFloat(avg(ts).toFixed(1)) : null;
        })()
      : null,
    sunrise: (env.sun && env.sun.sunrise) || '',
    sunset: (env.sun && env.sun.sunset) || '',
    species: str(result && result.species, 20),
    count: num(result && result.count, 0, 9999) || 0,
    distance: num(result && result.max_distance, 0, 400),
  };
}

// 图片只接受云存储 fileID，避免外部链接与非法内容混入
function cloudFileId(v) {
  const s = str(v, 300);
  return /^cloud:\/\//.test(s) ? s : '';
}

function normalizeImages(input) {
  const img = input || {};
  return {
    catch: cloudFileId(img.catch),
    scene: cloudFileId(img.scene),
    spot: cloudFileId(img.spot),
  };
}

function fileListOf(images) {
  const img = images || {};
  return [img.catch, img.scene, img.spot].filter(Boolean);
}

async function removeFiles(list) {
  if (!list || !list.length) return;
  try {
    await cloud.deleteFile({ fileList: list });
  } catch (e) {
    console.warn('[fishingLog] 删除图片失败', e && (e.errMsg || e.message));
  }
}

function normalizeEnvironment(input) {  const env = input || {};
  const hourly = (Array.isArray(env.hourly) ? env.hourly : []).slice(0, 24).map(function(h) {
    return {
      time: str(h && h.time, 5),
      tide: num(h && h.tide, -20, 20, 2),
      wave: num(h && h.wave, 0, 30, 2),
      swell: num(h && h.swell, 0, 30, 2),
      waterTemp: num(h && h.waterTemp, -5, 45, 1),
      current: num(h && h.current, 0, 20, 1),
      windSpeed: num(h && h.windSpeed, 0, 60, 1),
      windDir: num(h && h.windDir, 0, 360),
      airTemp: num(h && h.airTemp, -30, 50, 1),
      precip: num(h && h.precip, 0, 200, 1),
    };
  });
  const extremes = (Array.isArray(env.extremes) ? env.extremes : []).slice(0, 8).map(function(e) {
    return {
      type: e && e.type === 'high' ? 'high' : 'low',
      time: str(e && (e.time || e.timeStr), 5),
      level: num(e && e.level, -20, 20, 2),
    };
  });
  return {
    tideType: str(env.tideType, 6),
    tideSource: str(env.tideSource, 30),
    weatherSource: str(env.weatherSource, 30),
    sun: {
      sunrise: str(env.sun && env.sun.sunrise, 5),
      sunset: str(env.sun && env.sun.sunset, 5),
    },
    extremes: extremes,
    hourly: hourly,
  };
}

async function checkTextSafe(content) {
  const text = String(content || '').trim();
  if (!text) return { safe: true };
  try {
    const res = await cloud.openapi.security.msgSecCheck({ content: text.slice(0, 2500) });
    if (res.errCode === 0) return { safe: true };
    if (res.errCode === 87014) return { safe: false, error: '内容包含违规信息，无法保存' };
    return { safe: false, error: '内容安全检测暂不可用，请稍后重试' };
  } catch (err) {
    if (err && err.errCode === 87014) return { safe: false, error: '内容包含违规信息，无法保存' };
    return { safe: false, error: '内容安全检测暂不可用，请稍后重试' };
  }
}

function buildRecord(input) {
  const place = input.place || {};
  const session = input.session || {};
  const bite = input.bite_window || {};
  const result = input.result || {};
  const contributor = input.contributor || {};
  const environment = normalizeEnvironment(input.environment);

  const record = {
    date: str(input.date, 10),
    place: {
      city: str(place.city, 20),
      name: str(place.name, 40),
      lat: num(place.lat, -90, 90, 5),
      lon: num(place.lon, -180, 180, 5),
    },
    session: { start: str(session.start, 5), end: str(session.end, 5) },
    bite_window: { start: str(bite.start, 5), end: str(bite.end, 5) },
    environment: environment,
    result: {
      species: str(result.species, 30),
      count: num(result.count, 0, 9999) || 0,
      max_size: num(result.max_size, 0, 300, 1),
      cast_min: num(result.cast_min, 0, 400, 1),
      max_distance: num(result.max_distance, 0, 400, 1),
    },
    copy_points: (Array.isArray(input.copy_points) ? input.copy_points : [])
      .map(function(p) { return str(p, 80); })
      .filter(Boolean)
      .slice(0, 6),
    note: str(input.note, 500),
    images: normalizeImages(input.images),
    contributor: {
      nickname: str(contributor.nickname, 20),
      authorized: !!contributor.authorized,
    },
  };
  record.summary = buildSummary(record.environment, record.session, record.result);
  return record;
}

function validateTime(record, isSuperAdmin) {
  let endMs = endTimestamp(record.date, record.session.end);
  const startMs = endTimestamp(record.date, record.session.start);
  if (endMs == null) return { error: '请填写有效的出钓结束时间' };
  // 跨零点时段按次日结束计算
  if (startMs != null && endMs <= startMs) endMs += 24 * HOUR;
  const now = Date.now();
  if (endMs > now + 5 * 60 * 1000) return { error: '出钓时间不能晚于当前时间' };
  const ago = now - endMs;
  if (ago > DATA_WINDOW) {
    return { error: '已超出 7 天数据窗口，无法自动获取当日潮汐与天气' };
  }
  if (ago > LATE_LIMIT && !isSuperAdmin) {
    return { error: '为保证潮汐与天气数据准确，仅支持录入 24 小时内的钓况' };
  }
  return { late: ago > LATE_LIMIT, endMs: endMs };
}

function validateRecord(record) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(record.date)) return '请选择出钓日期';
  if (!record.place.name) return '请填写沙滩名称';
  if (!record.session.start || !record.session.end) return '请填写出钓时段';
  if (!record.result.species) return '请填写鱼种';
  if (!record.environment.hourly.length) return '缺少当日潮汐与天气数据，请重新获取';
  return null;
}

exports.main = async function(event) {
  const { OPENID } = cloud.getWXContext();
  const action = event.action || 'list';
  const role = await getRole(OPENID);

  try {
    // ===== 列表（公开只读已发布；管理员可见草稿）=====
    if (action === 'list') {
      const pageSize = Math.min(50, Math.max(1, parseInt(event.pageSize, 10) || 20));
      const page = Math.max(0, parseInt(event.page, 10) || 0);
      const where = {};
      if (!role.isAdmin || event.onlyPublished) where.status = 'published';
      if (event.city) where['place.city'] = str(event.city, 20);
      if (event.place) where['place.name'] = str(event.place, 40);

      let list = [];
      try {
        let query = db.collection(COLL);
        if (Object.keys(where).length) query = query.where(where);
        const res = await query
          .orderBy('date', 'desc')
          .skip(page * pageSize)
          .limit(pageSize)
          .field({ environment: false })
          .get();
        list = (res.data || []).sort(function(a, b) {
          return String(b.date).localeCompare(String(a.date));
        });
      } catch (e) {
        if (e && (e.errCode === -502005 || String(e.errMsg || e.message || '').indexOf('not exist') >= 0)) {
          return { success: true, data: [], needInit: true, isAdmin: role.isAdmin };
        }
        throw e;
      }
      return { success: true, data: list, isAdmin: role.isAdmin };
    }

    // ===== 详情 =====
    if (action === 'detail') {
      if (!event.id) return { success: false, error: '缺少记录 ID' };
      const res = await db.collection(COLL).doc(event.id).get();
      const doc = res.data;
      if (!doc) return { success: false, error: '记录不存在' };
      if (doc.status !== 'published' && !role.isAdmin) {
        return { success: false, error: '该钓况尚未发布' };
      }
      return { success: true, data: doc, isAdmin: role.isAdmin };
    }

    // ===== 保存（新建 / 编辑）=====
    if (action === 'save') {
      if (!role.isAdmin) return { success: false, error: '仅管理员可录入钓况' };

      const record = buildRecord(event.record || {});
      const invalid = validateRecord(record);
      if (invalid) return { success: false, error: invalid };

      const timeCheck = validateTime(record, role.isSuperAdmin);
      if (timeCheck.error) return { success: false, error: timeCheck.error };

      const checkText = [
        record.place.city,
        record.place.name,
        record.result.species,
        record.note,
        record.copy_points.join(' '),
      ].join('\n');
      const safeRes = await checkTextSafe(checkText);
      if (!safeRes.safe) return { success: false, error: safeRes.error };

      const wantPublish = !!event.publish;
      if (wantPublish && !role.isSuperAdmin) {
        return { success: false, error: '仅超级管理员可发布钓况' };
      }

      const patch = Object.assign({}, record, {
        late_import: !!timeCheck.late,
        updated_at: db.serverDate(),
        updated_by: OPENID,
      });

      if (event.id) {
        const old = await db.collection(COLL).doc(event.id).get();
        if (!old.data) return { success: false, error: '记录不存在' };
        // 普通管理员编辑已发布内容时保持发布状态，只有超级管理员可主动改变状态
        let nextStatus = old.data.status === 'published' ? 'published' : 'draft';
        if (role.isSuperAdmin && wantPublish) nextStatus = 'published';
        patch.status = nextStatus;
        if (nextStatus === 'published') patch.published_at = old.data.published_at || db.serverDate();
        await db.collection(COLL).doc(event.id).update({ data: patch });
        // 被替换或移除的旧图同步从云存储删除，避免孤儿文件堆积
        const keep = fileListOf(record.images);
        const dropped = fileListOf(old.data.images).filter(function(id) { return keep.indexOf(id) < 0; });
        await removeFiles(dropped);
        return { success: true, id: event.id, status: nextStatus };
      }

      patch.created_by = OPENID;
      patch.created_at = db.serverDate();
      patch.status = role.isSuperAdmin && wantPublish ? 'published' : 'draft';
      if (patch.status === 'published') patch.published_at = db.serverDate();
      // 集合首次使用时自动创建，避免云端报 collection not exists
      let added;
      try {
        added = await db.collection(COLL).add({ data: patch });
      } catch (e) {
        if (e && e.errCode === -502005) {
          try { await db.createCollection(COLL); } catch (_) {}
          added = await db.collection(COLL).add({ data: patch });
        } else {
          throw e;
        }
      }
      return { success: true, id: added._id, status: patch.status };
    }

    // ===== 发布 / 下架 =====
    if (action === 'publish' || action === 'unpublish') {
      if (!role.isSuperAdmin) return { success: false, error: '仅超级管理员可发布或下架钓况' };
      if (!event.id) return { success: false, error: '缺少记录 ID' };
      const published = action === 'publish';
      const data = { status: published ? 'published' : 'draft', updated_at: db.serverDate(), updated_by: OPENID };
      if (published) data.published_at = db.serverDate();
      await db.collection(COLL).doc(event.id).update({ data: data });
      return { success: true, status: data.status };
    }

    // ===== 删除 =====
    if (action === 'remove') {
      if (!role.isSuperAdmin) return { success: false, error: '仅超级管理员可删除钓况' };
      if (!event.id) return { success: false, error: '缺少记录 ID' };
      let files = [];
      try {
        const docRes = await db.collection(COLL).doc(event.id).get();
        files = fileListOf(docRes.data && docRes.data.images);
      } catch (e) {}
      await db.collection(COLL).doc(event.id).remove();
      await removeFiles(files);
      return { success: true };
    }

    return { success: false, error: '未知操作：' + action };
  } catch (err) {
    console.error('[fishingLog] error:', action, err && (err.errMsg || err.message || err));
    return { success: false, error: '服务异常，请稍后重试' };
  }
};
