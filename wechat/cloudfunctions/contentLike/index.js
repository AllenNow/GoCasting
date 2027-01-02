// 内容反馈：榜单单条成绩「赞」、钓况实录「有用」
// 数据：content_likes（用户状态）/ content_like_counters（聚合计数）/ content_like_logs（操作日志）
// 排名规则不读取任何点赞数据；点赞/有用数量仅用于展示。
const cloud = require('wx-server-sdk');
const crypto = require('crypto');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const LIKE_COLL = 'content_likes';
const COUNTER_COLL = 'content_like_counters';
const AUDIT_COLL = 'content_like_logs';
const PROFILE_COLL = 'user_profiles';
const COMP_COLL = 'competitions';
const FISH_COLL = 'fishing_logs';

let _collectionsReady = false;

function str(v, max) {
  const s = String(v == null ? '' : v).trim();
  return max ? s.slice(0, max) : s;
}

function isMissingCollection(e) {
  const msg = String((e && (e.errMsg || e.message)) || '');
  const code = e && e.errCode;
  return code === -502005 || /not exist|collection.*not.*found|DATABASE_COLLECTION_NOT_EXIST/i.test(msg);
}

async function ensureCollection(name) {
  try {
    await db.createCollection(name);
  } catch (e) {
    // 已存在或无权限创建时忽略
  }
}

async function ensureCoreCollections() {
  if (_collectionsReady) return;
  for (const name of [LIKE_COLL, COUNTER_COLL, AUDIT_COLL]) {
    await ensureCollection(name);
  }
  _collectionsReady = true;
}

async function getDoc(coll, id) {
  if (!id) return null;
  try {
    const res = await db.collection(coll).doc(id).get();
    return res && res.data ? res.data : null;
  } catch (e) {
    return null;
  }
}

function openidHash(openid) {
  return crypto.createHash('md5').update(String(openid || '')).digest('hex').slice(0, 16);
}

function buildTarget(params) {
  const type = String((params && (params.targetType || params.target_type)) || '');
  if (type === 'competition_entry') {
    const competitionId = str(params.competitionId || params.competition_id, 80);
    const entryId = str(params.entryId || params.entry_id, 80);
    if (!competitionId || !entryId) return null;
    return {
      target_type: type,
      competition_id: competitionId,
      entry_id: entryId,
      target_id: entryId,
      target_key: 'ce_' + competitionId + '_' + entryId,
    };
  }
  if (type === 'fishing_log') {
    const targetId = str(params.targetId || params.target_id || params.logId, 80);
    if (!targetId) return null;
    return {
      target_type: type,
      competition_id: '',
      entry_id: '',
      target_id: targetId,
      target_key: 'fl_' + targetId,
    };
  }
  if (type === 'competition') {
    const competitionId = str(params.targetId || params.target_id || params.competitionId || params.competition_id, 80);
    if (!competitionId) return null;
    return {
      target_type: type,
      competition_id: competitionId,
      entry_id: '',
      target_id: competitionId,
      target_key: 'cmp_' + competitionId,
    };
  }
  return null;
}

async function buildSnapshot(target) {
  if (target.target_type === 'competition') {
    const comp = await getDoc(COMP_COLL, target.target_id);
    if (!comp) return { exists: false, snapshot: null };
    const entries = Array.isArray(comp.entries)
      ? comp.entries.filter(function (e) { return e && !e.deleted; })
      : [];
    const startDate = str(comp.start_date || comp.date, 20);
    const endDate = str(comp.end_date, 20);
    const period = startDate ? (endDate && endDate !== startDate ? startDate + ' ~ ' + endDate : startDate) : '';
    const bits = [];
    if (period) bits.push(period);
    if (comp.location) bits.push(str(comp.location, 40));
    bits.push(entries.length + ' 条成绩');
    const title = str(comp.name, 80) || '榜单';
    return {
      exists: true,
      snapshot: {
        type: 'competition',
        competitionId: target.competition_id,
        targetId: target.target_id,
        title: title,
        sub: bits.join(' · '),
      },
    };
  }
  if (target.target_type === 'competition_entry') {
    const comp = await getDoc(COMP_COLL, target.competition_id);
    if (!comp) return { exists: false, snapshot: null };
    const entries = Array.isArray(comp.entries)
      ? comp.entries.filter(function (e) { return e && !e.deleted; })
      : [];
    const entry = entries.find(function (e) { return e.id === target.entry_id; });
    if (!entry) return { exists: false, snapshot: null };
    const sorted = entries.slice().sort(function (a, b) {
      const lenA = Number(a.length_cm) || 0;
      const lenB = Number(b.length_cm) || 0;
      if (lenB !== lenA) return lenB - lenA;
      return (Number(b.total_weight_g) || 0) - (Number(a.total_weight_g) || 0);
    });
    const rank = sorted.findIndex(function (e) { return e.id === entry.id; }) + 1;
    const playerName = str(entry.player_name, 30) || '钓友';
    const species = str(entry.best_species, 30);
    const len = entry.length_cm != null && entry.length_cm !== '' ? Number(entry.length_cm) : null;
    const weight = entry.total_weight_g != null && entry.total_weight_g !== '' ? Number(entry.total_weight_g) : null;
    const weightText = weight
      ? (weight >= 1000 ? (weight / 1000).toFixed(2) + ' kg' : weight + ' g')
      : '';
    const bits = ['第' + (rank || '?') + '名', playerName];
    if (species) bits.push(species);
    if (len) bits.push(len + ' cm');
    if (weightText) bits.push(weightText);
    return {
      exists: true,
      snapshot: {
        type: 'competition_entry',
        competitionId: target.competition_id,
        competitionName: str(comp.name, 80),
        entryId: target.entry_id,
        rank: rank || null,
        playerName: playerName,
        species: species,
        lengthCm: len,
        lengthText: len ? len + ' cm' : '',
        weightText: weightText,
        spot: str(entry.spot, 40),
        catchDate: str(entry.catch_date, 20),
        title: str(comp.name, 80) || '榜单成绩',
        sub: bits.join(' · '),
      },
    };
  }

  const doc = await getDoc(FISH_COLL, target.target_id);
  if (!doc) return { exists: false, snapshot: null };
  const place = doc.place || {};
  const result = doc.result || {};
  const placeText = [place.city, place.name].filter(Boolean).join(' · ') || '未填写地点';
  const species = str(result.species, 30) || '—';
  const count = Number(result.count) || 0;
  const contrib = (doc.contributor && doc.contributor.authorized && doc.contributor.nickname)
    ? str(doc.contributor.nickname, 30)
    : '';
  const bits = [str(doc.date, 20), placeText, species];
  if (count) bits.push(count + ' 尾');
  if (contrib) bits.push('供稿 ' + contrib);
  return {
    exists: true,
    published: doc.status === 'published',
    snapshot: {
      type: 'fishing_log',
      targetId: target.target_id,
      date: str(doc.date, 20),
      placeText: placeText,
      species: species,
      countText: count ? count + ' 尾' : '',
      contributor: contrib,
      title: placeText,
      sub: bits.filter(Boolean).join(' · '),
    },
  };
}

async function isSuperAdmin(openid) {
  if (!openid) return false;
  try {
    const res = await db.collection('admin_config').limit(1).get();
    const cfg = (res.data && res.data[0]) || {};
    const list = cfg.super_admins || cfg.admins || [];
    return Array.isArray(list) && list.indexOf(openid) >= 0;
  } catch (e) {
    return false;
  }
}

async function resolveProfiles(openids) {
  const uniq = Array.from(new Set((openids || []).filter(Boolean)));
  if (!uniq.length) return {};
  let docs = [];
  try {
    const res = await db.collection(PROFILE_COLL)
      .where({ _id: _.in(uniq.slice(0, 100)) })
      .limit(100)
      .get();
    docs = res.data || [];
  } catch (e) {
    docs = [];
  }
  const map = {};
  const fileIds = [];
  docs.forEach(function (d) {
    map[d._id] = {
      nickName: str(d.nickName, 20),
      avatarFileID: d.avatarFileID || '',
      avatarUrl: '',
    };
    if (d.avatarFileID) fileIds.push(d.avatarFileID);
  });
  if (fileIds.length) {
    try {
      const r = await cloud.getTempFileURL({ fileList: fileIds.slice(0, 50) });
      const urlMap = {};
      (r.fileList || []).forEach(function (f) {
        if (f.fileID && f.tempFileURL) urlMap[f.fileID] = f.tempFileURL;
      });
      Object.keys(map).forEach(function (k) {
        map[k].avatarUrl = urlMap[map[k].avatarFileID] || '';
      });
    } catch (e) {
      // 头像临时链接失败不影响主流程，前端降级为默认头像
    }
  }
  return map;
}

function decorateUser(openid, profileMap) {
  const p = (profileMap && profileMap[openid]) || {};
  const id = openid || '';
  const tail = id.slice(-6);
  return {
    openid: id,
    openidTail: tail,
    openidMasked: id ? (id.slice(0, 4) + '***' + tail) : '',
    nickName: p.nickName || '',
    avatarUrl: p.avatarUrl || '',
  };
}

async function addDocSafe(coll, data) {
  try {
    await db.collection(coll).add({ data: data });
    return { ok: true };
  } catch (e) {
    if (isMissingCollection(e)) {
      await ensureCollection(coll);
      try {
        await db.collection(coll).add({ data: data });
        return { ok: true };
      } catch (e2) {
        return { ok: false, error: e2 };
      }
    }
    return { ok: false, error: e };
  }
}

async function updateWhere(coll, where, data) {
  try {
    const res = await db.collection(coll).where(where).update({ data: data });
    return !!(res && res.stats && res.stats.updated > 0);
  } catch (e) {
    if (isMissingCollection(e)) {
      await ensureCollection(coll);
      return false;
    }
    console.error('[contentLike] updateWhere error', e);
    return false;
  }
}

async function readCounter(targetKey) {
  const doc = await getDoc(COUNTER_COLL, targetKey);
  const n = doc && Number(doc.like_count);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

async function incCounter(target, delta) {
  const key = target.target_key;
  const now = Date.now();
  try {
    await ensureCoreCollections();
    try {
      await db.collection(COUNTER_COLL).add({
        data: {
          _id: key,
          target_type: target.target_type,
          competition_id: target.competition_id || '',
          entry_id: target.entry_id || '',
          target_id: target.target_id,
          like_count: 0,
          updated_at: now,
        },
      });
    } catch (e) {
      // 计数文档已存在
    }
    await db.collection(COUNTER_COLL).doc(key).update({
      data: { like_count: _.inc(delta), updated_at: now },
    });
  } catch (e) {
    console.error('[contentLike] incCounter error', e);
  }
  return readCounter(key);
}

async function appendLog(event, target, openid, snapshot, now) {
  const searchText = [
    target.target_key,
    target.competition_id,
    target.entry_id,
    target.target_id,
    openid,
    snapshot && snapshot.title,
    snapshot && snapshot.sub,
    snapshot && snapshot.playerName,
    snapshot && snapshot.species,
  ].filter(Boolean).join(' ').toLowerCase();
  const res = await addDocSafe(AUDIT_COLL, {
    event: event,
    target_type: target.target_type,
    competition_id: target.competition_id || '',
    entry_id: target.entry_id || '',
    target_id: target.target_id,
    target_key: target.target_key,
    openid: openid,
    target_snapshot: snapshot || null,
    search_text: searchText,
    created_at: now,
  });
  if (!res.ok) console.error('[contentLike] appendLog failed', res.error);
}

async function handleSet(event, openid) {
  await ensureCoreCollections();
  const target = buildTarget(event);
  if (!target) return { success: false, error: '参数不完整' };
  const desired = !!event.liked;
  const built = await buildSnapshot(target);
  if (!built.exists) return { success: false, error: '内容不存在或已删除' };
  if (target.target_type === 'fishing_log' && built.published === false) {
    return { success: false, error: '该钓况尚未发布' };
  }
  const snapshot = built.snapshot;
  const likeId = target.target_key + '_' + openidHash(openid);
  const now = Date.now();
  const existing = await getDoc(LIKE_COLL, likeId);
  let likedNow = desired;

  if (desired) {
    if (existing && existing.active) {
      likedNow = true;
    } else if (existing) {
      const upd = await updateWhere(LIKE_COLL, { _id: likeId, active: false }, {
        active: true,
        liked_at: now,
        cancelled_at: null,
        updated_at: now,
        like_times: _.inc(1),
        target_snapshot: snapshot,
        target_type: target.target_type,
        competition_id: target.competition_id || '',
        entry_id: target.entry_id || '',
        target_id: target.target_id,
      });
      if (upd) {
        await incCounter(target, 1);
        await appendLog('like', target, openid, snapshot, now);
      }
      likedNow = true;
    } else {
      const addRes = await addDocSafe(LIKE_COLL, {
        _id: likeId,
        target_type: target.target_type,
        competition_id: target.competition_id || '',
        entry_id: target.entry_id || '',
        target_id: target.target_id,
        target_key: target.target_key,
        openid: openid,
        active: true,
        like_times: 1,
        first_liked_at: now,
        liked_at: now,
        cancelled_at: null,
        updated_at: now,
        target_snapshot: snapshot,
      });
      if (addRes.ok) {
        await incCounter(target, 1);
        await appendLog('like', target, openid, snapshot, now);
      }
      likedNow = true;
    }
  } else {
    if (existing && existing.active) {
      const upd = await updateWhere(LIKE_COLL, { _id: likeId, active: true }, {
        active: false,
        cancelled_at: now,
        updated_at: now,
      });
      if (upd) {
        await incCounter(target, -1);
        await appendLog('unlike', target, openid, existing.target_snapshot || snapshot, now);
      }
    }
    likedNow = false;
  }

  const likeCount = await readCounter(target.target_key);
  return { success: true, data: { liked: likedNow, likeCount: likeCount } };
}

async function handleOverview(event, openid) {
  const type = String(event.targetType || '');
  const ids = Array.isArray(event.targetIds)
    ? event.targetIds.map(function (id) { return str(id, 80); }).filter(Boolean).slice(0, 60)
    : [];
  const out = { counts: {}, likedIds: [] };
  if (!ids.length) return { success: true, data: out };

  if (type !== 'competition_entry' && type !== 'fishing_log' && type !== 'competition') {
    return { success: true, data: out };
  }
  const competitionId = type === 'competition_entry' ? str(event.competitionId, 80) : '';
  if (type === 'competition_entry' && !competitionId) return { success: true, data: out };

  const keys = ids.map(function (id) {
    if (type === 'competition_entry') return 'ce_' + competitionId + '_' + id;
    if (type === 'competition') return 'cmp_' + id;
    return 'fl_' + id;
  });

  try {
    const res = await db.collection(COUNTER_COLL).where({ _id: _.in(keys) }).limit(keys.length).get();
    (res.data || []).forEach(function (doc) {
      const id = type === 'competition_entry' ? doc.entry_id : doc.target_id;
      if (id) out.counts[id] = Math.max(0, Number(doc.like_count) || 0);
    });
  } catch (e) {
    // 集合尚未创建时按 0 处理
  }

  if (openid) {
    const likeIds = keys.map(function (k) { return k + '_' + openidHash(openid); });
    try {
      const res = await db.collection(LIKE_COLL)
        .where({ _id: _.in(likeIds), active: true })
        .limit(likeIds.length)
        .get();
      (res.data || []).forEach(function (doc) {
        if (!doc.active) return;
        const id = type === 'competition_entry' ? doc.entry_id : doc.target_id;
        if (id) out.likedIds.push(id);
      });
    } catch (e) {
      // 集合尚未创建时按未操作处理
    }
  }

  return { success: true, data: out };
}

function buildLogWhere(base, days, cursor) {
  const where = Object.assign({}, base);
  const dayNum = parseInt(days, 10) || 0;
  let timeCond = null;
  if (dayNum > 0) timeCond = _.gte(Date.now() - dayNum * 86400000);
  if (cursor) {
    const lt = _.lt(Number(cursor));
    timeCond = timeCond ? timeCond.and(lt) : lt;
  }
  if (timeCond) where.created_at = timeCond;
  return where;
}

async function queryLogs(base, days, cursor, limit) {
  const where = buildLogWhere(base, days, cursor);
  let q = db.collection(AUDIT_COLL);
  if (Object.keys(where).length) q = q.where(where);
  const res = await q.orderBy('created_at', 'desc').limit(limit).get();
  return res.data || [];
}

async function decorateLogs(items) {
  const profiles = await resolveProfiles((items || []).map(function (it) { return it.openid; }));
  return (items || []).map(function (it) {
    const snap = it.target_snapshot || {};
    const u = decorateUser(it.openid, profiles);
    return {
      _id: it._id,
      event: it.event,
      targetType: it.target_type,
      competitionId: it.competition_id || '',
      entryId: it.entry_id || '',
      targetId: it.target_id || '',
      time: it.created_at || 0,
      openid: u.openid,
      openidTail: u.openidTail,
      openidMasked: u.openidMasked,
      nickName: u.nickName,
      avatarUrl: u.avatarUrl,
      targetSnapshot: snap,
    };
  });
}

async function handleAdminLogs(event, openid) {
  if (!(await isSuperAdmin(openid))) {
    return { success: false, error: '仅超级管理员可查看', code: 'FORBIDDEN' };
  }
  const limit = Math.min(50, Math.max(1, parseInt(event.limit, 10) || 20));
  const type = (event.targetType === 'competition_entry' || event.targetType === 'fishing_log' || event.targetType === 'competition')
    ? event.targetType
    : '';
  const ev = (event.event === 'like' || event.event === 'unlike') ? event.event : '';
  const base = {};
  if (type) base.target_type = type;
  if (ev) base.event = ev;
  const keyword = str(event.keyword, 40).toLowerCase();

  try {
    if (!keyword) {
      const batch = await queryLogs(base, event.days, event.cursor, limit);
      const list = await decorateLogs(batch);
      const nextCursor = batch.length >= limit ? (batch[batch.length - 1].created_at || null) : null;
      return { success: true, data: { list: list, nextCursor: nextCursor } };
    }

    let scanCursor = event.cursor || 0;
    let nextCursor = null;
    const collected = [];
    for (let round = 0; round < 6 && collected.length < limit; round++) {
      const batch = await queryLogs(base, event.days, scanCursor, 50);
      if (!batch.length) {
        nextCursor = null;
        break;
      }
      const decorated = await decorateLogs(batch);
      decorated.forEach(function (it) {
        if (collected.length >= limit) return;
        const snap = it.targetSnapshot || {};
        const hay = [
          it.openid,
          it.nickName,
          snap.title,
          snap.sub,
          it.targetType === 'fishing_log' ? '钓况实录 有用' : '榜单成绩 赞',
        ].join(' ').toLowerCase();
        if (hay.indexOf(keyword) >= 0) collected.push(it);
      });
      scanCursor = batch[batch.length - 1].created_at;
      nextCursor = batch.length >= 50 ? scanCursor : null;
      if (batch.length < 50) break;
    }
    return { success: true, data: { list: collected, nextCursor: nextCursor } };
  } catch (e) {
    if (isMissingCollection(e)) {
      return { success: true, data: { list: [], nextCursor: null } };
    }
    throw e;
  }
}

async function handleAdminTargetLikes(event, openid) {
  if (!(await isSuperAdmin(openid))) {
    return { success: false, error: '仅超级管理员可查看', code: 'FORBIDDEN' };
  }
  const target = buildTarget(event);
  if (!target) return { success: false, error: '目标参数不完整' };

  const status = event.status === 'cancelled' ? 'cancelled' : (event.status === 'all' ? 'all' : 'active');
  const limit = Math.min(50, Math.max(1, parseInt(event.limit, 10) || 20));
  const base = { target_type: target.target_type };
  if (target.target_type === 'competition_entry') {
    base.competition_id = target.competition_id;
    base.entry_id = target.entry_id;
  } else {
    base.target_id = target.target_id;
  }

  const where = Object.assign({}, base);
  if (status === 'active') where.active = true;
  else if (status === 'cancelled') where.active = false;
  if (event.cursor) where.updated_at = _.lt(Number(event.cursor));

  let rows = [];
  let nextCursor = null;
  try {
    const res = await db.collection(LIKE_COLL)
      .where(where)
      .orderBy('updated_at', 'desc')
      .limit(limit)
      .get();
    rows = res.data || [];
    if (rows.length >= limit) nextCursor = rows[rows.length - 1].updated_at || null;
  } catch (e) {
    if (!isMissingCollection(e)) throw e;
    rows = [];
  }

  const profiles = await resolveProfiles(rows.map(function (r) { return r.openid; }));
  const list = rows.map(function (doc) {
    const u = decorateUser(doc.openid, profiles);
    return {
      _id: doc._id,
      active: !!doc.active,
      openid: u.openid,
      openidTail: u.openidTail,
      openidMasked: u.openidMasked,
      nickName: u.nickName,
      avatarUrl: u.avatarUrl,
      likedAt: doc.liked_at || 0,
      firstLikedAt: doc.first_liked_at || 0,
      cancelledAt: doc.cancelled_at || 0,
      updatedAt: doc.updated_at || 0,
      likeTimes: Number(doc.like_times) || 1,
    };
  });

  let activeCount = 0;
  try { activeCount = await readCounter(target.target_key); } catch (e) {}
  let cancelledCount = 0;
  try {
    const cRes = await db.collection(LIKE_COLL)
      .where(Object.assign({}, base, { active: false }))
      .count();
    cancelledCount = (cRes && cRes.total) || 0;
  } catch (e) {}

  let snapshot = null;
  if (rows.length && rows[0].target_snapshot) snapshot = rows[0].target_snapshot;
  if (!snapshot) {
    try {
      const anyRes = await db.collection(LIKE_COLL)
        .where(base)
        .orderBy('updated_at', 'desc')
        .limit(1)
        .get();
      if (anyRes.data && anyRes.data[0] && anyRes.data[0].target_snapshot) {
        snapshot = anyRes.data[0].target_snapshot;
      }
    } catch (e) {}
  }
  if (!snapshot) {
    const built = await buildSnapshot(target);
    if (built.exists) snapshot = built.snapshot;
  }

  return {
    success: true,
    data: {
      targetSnapshot: snapshot,
      activeCount: activeCount,
      cancelledCount: cancelledCount,
      list: list,
      nextCursor: nextCursor,
    },
  };
}

exports.main = async function (event) {
  const { OPENID } = cloud.getWXContext();
  const action = (event && event.action) || '';
  try {
    if (action === 'overview') return await handleOverview(event, OPENID);
    if (action === 'set') {
      if (!OPENID) return { success: false, error: '未获取到用户身份' };
      return await handleSet(event, OPENID);
    }
    if (action === 'adminLogs') return await handleAdminLogs(event, OPENID);
    if (action === 'adminTargetLikes') return await handleAdminTargetLikes(event, OPENID);
    return { success: false, error: '未知操作' };
  } catch (e) {
    console.error('[contentLike] error', action, e);
    return { success: false, error: String((e && (e.errMsg || e.message)) || e) };
  }
};
