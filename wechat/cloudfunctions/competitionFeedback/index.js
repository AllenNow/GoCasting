// cloudfunctions/competitionFeedback/index.js
// 榜单数据纠错反馈：用户提交 → 赛事管理员/超管审核
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const COLLECTION = 'competition_feedback';
// 只接受白名单里的问题类型，避免脏数据
const REASON_TYPES = ['wrong_length', 'wrong_player', 'wrong_photo', 'duplicate', 'other'];

function getRole(openid) {
  return cloud.database().collection('admin_config').limit(1).get()
    .then(function(res) {
      if (!res.data.length) return 'viewer';
      const config = res.data[0];
      const superAdmins = config.super_admins || config.admins || [];
      if (superAdmins.indexOf(openid) >= 0) return 'super_admin';
      if ((config.competition_admins || []).indexOf(openid) >= 0) return 'competition_admin';
      return 'viewer';
    })
    .catch(function() { return 'viewer'; });
}

exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext();
  const db = cloud.database();
  const action = event.action || '';
  console.log('[competitionFeedback]', action, 'cv=', JSON.stringify(event._cv || null));

  try {
    // ── 用户提交反馈（所有人）──────────────────────────────
    if (action === 'submit') {
      if (!OPENID) return { success: false, error: '未获取到用户身份' };

      const competitionId = String(event.competitionId || '');
      const entryId = String(event.entryId || '');
      const reasonType = REASON_TYPES.indexOf(event.reasonType) >= 0 ? event.reasonType : '';

      if (!competitionId || !entryId) return { success: false, error: '缺少榜单或记录信息' };
      if (!reasonType) return { success: false, error: '请选择问题类型' };

      // 同一用户对同一条记录只保留一条待处理反馈，避免刷屏
      const dup = await db.collection(COLLECTION).where({
        _openid: OPENID,
        competition_id: competitionId,
        entry_id: entryId,
        status: 'pending',
      }).limit(1).get();
      if (dup.data.length) return { success: true, duplicate: true };

      const payload = {
        competition_id: competitionId,
        competition_name: String(event.competitionName || '').slice(0, 50),
        entry_id: entryId,
        entry_player_name: String(event.entryPlayerName || '').slice(0, 30),
        entry_length_cm: Number(event.entryLengthCm) || null,
        reason_type: reasonType,
        reason_text: String(event.reasonText || '').slice(0, 200),
        status: 'pending',
        created_at: Date.now(),
        reviewer_openid: '',
        review_note: '',
        reviewed_at: null,
      };

      try {
        await db.collection(COLLECTION).add({ data: payload });
      } catch (e) {
        // 集合不存在时补建后重试一次（首次使用无需手动建表）
        try { await db.createCollection(COLLECTION); } catch (e2) {}
        await db.collection(COLLECTION).add({ data: payload });
      }
      return { success: true };
    }

    const role = await getRole(OPENID);
    const canReview = role === 'super_admin' || role === 'competition_admin';

    // ── 审核列表（赛事管理员 / 超管）──────────────────────
    if (action === 'list') {
      if (!canReview) return { success: false, error: '无审核权限' };

      const done = event.status === 'done';
      const where = done
        ? { status: db.command.in(['approved', 'rejected']) }
        : { status: 'pending' };
      const res = await db.collection(COLLECTION)
        .where(where)
        .orderBy('created_at', 'desc')
        .limit(50)
        .get();

      return {
        success: true,
        canReview: true,
        role: role,
        list: res.data,
        pendingCount: done ? null : res.data.length,
      };
    }

    // ── 审核（赛事管理员 / 超管）──────────────────────────
    if (action === 'review') {
      if (!canReview) return { success: false, error: '无审核权限' };

      const id = String(event.id || '');
      const result = event.result === 'approved' ? 'approved' : 'rejected';
      if (!id) return { success: false, error: '参数错误' };

      await db.collection(COLLECTION).doc(id).update({
        data: {
          status: result,
          reviewer_openid: OPENID,
          review_note: String(event.note || '').slice(0, 200),
          reviewed_at: Date.now(),
        },
      });
      return { success: true };
    }

    // ── 待处理数量（入口角标用）────────────────────────────
    if (action === 'pendingCount') {
      if (!canReview) return { success: true, count: 0 };
      const r = await db.collection(COLLECTION).where({ status: 'pending' }).count();
      return { success: true, count: r.total || 0 };
    }

    return { success: false, error: '未知操作' };
  } catch (err) {
    console.error('competitionFeedback error:', err);
    return { success: false, error: String((err && err.errMsg) || err) };
  }
};
