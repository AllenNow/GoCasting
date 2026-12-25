// cloudfunctions/checkPermission/index.js
// 检查用户角色和权限
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const COLLECTION = 'daily_active_users';
const BJ_OFFSET = 8 * 60 * 60 * 1000;

// 北京时间的 YYYY-MM-DD（不依赖云函数运行环境时区）
function bjDateKey(date) {
  const t = new Date((date ? date.getTime() : Date.now()) + BJ_OFFSET);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

// 日活埋点：小程序启动即调用本函数，用它当作「活跃」信号，
// 因此无需客户端改动即可统计全部在网版本（含线上 V2.1.0）的日活。
// 口径：北京自然日 + openid 去重，_id 固定为 `${dateKey}_${openid}`，
// 同一用户当天多次进入只累加 visits，DAU 始终按文档数统计。
// 同时记录客户端版本（app.js 注入的 _cv）：旧版本不传，记为 unknown，
// 正好用来量化「还有多少用户停留在旧版本」。
async function trackDailyActive(db, openid, cv) {
  if (!openid) return;
  const dateKey = bjDateKey();
  const id = `${dateKey}_${openid}`;
  const coll = db.collection(COLLECTION);
  const _ = db.command;
  const ver = (cv && cv.ver) || 'unknown';
  const env = (cv && cv.env) || 'unknown';
  const sdk = (cv && cv.sdk) || '';

  const patch = {
    visits: _.inc(1),
    lastAt: db.serverDate(),
    ver: ver,
    env: env,
    sdk: sdk,
  };
  try {
    const res = await coll.doc(id).update({ data: patch });
    if (res && res.stats && res.stats.updated > 0) return;
  } catch (e) {
    // 集合或文档不存在，落到下面的新增分支
  }

  const doc = {
    _id: id,
    openid,
    dateKey,
    visits: 1,
    ver: ver,
    env: env,
    sdk: sdk,
    firstAt: db.serverDate(),
    lastAt: db.serverDate(),
  };
  try {
    await coll.add({ data: doc });
  } catch (e) {
    // 集合不存在时自动建表后重试一次；并发下重复插入直接忽略
    try {
      await db.createCollection(COLLECTION);
      await coll.add({ data: doc });
    } catch (e2) {}
  }
}

exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext();
  const db = cloud.database();

  try {
    // 获取权限配置
    let configRes;
    try {
      configRes = await db.collection('admin_config').limit(1).get();
    } catch (e) {
      // admin_config 集合不存在时使用默认值
      configRes = { data: [] };
    }
    
    let role = 'viewer';
    // 最低可用版本：后台可在 admin_config 里改 min_version 动态收紧，无需发版
    let minVersion = '2.0.1';
    let updateTip = '';
    let permissions = {
      canCreateCompetition: false,
      canEditCompetition: false,
      canManageLeaderboard: false,
      canReviewApplication: false,
      canManageAdmin: false
    };

    if (configRes.data.length > 0) {
      const config = configRes.data[0];
      const superAdmins = config.super_admins || config.admins || [];
      const competitionAdmins = config.competition_admins || [];
      minVersion = config.min_version || minVersion;
      updateTip = config.update_tip || '';

      if (superAdmins.includes(OPENID)) {
        role = 'super_admin';
        permissions = {
          canCreateCompetition: true,
          canEditCompetition: true,
          canManageLeaderboard: true,
          canReviewApplication: true,
          canManageAdmin: true
        };
      } else if (competitionAdmins.includes(OPENID)) {
        role = 'competition_admin';
        permissions = {
          canCreateCompetition: true,
          canEditCompetition: true,
          canManageLeaderboard: true,
          canReviewApplication: false,
          canManageAdmin: false
        };
      }
    }

    // 获取用户的申请状态
    let applicationStatus = null;
    if (role === 'viewer') {
      try {
        const appRes = await db.collection('permission_requests')
          .where({ _openid: OPENID })
          .orderBy('created_at', 'desc')
          .limit(1)
          .get();
        
        if (appRes.data.length > 0) {
          applicationStatus = appRes.data[0].status;
        }
      } catch (e) {
        // permission_requests 集合不存在时静默忽略
        console.log('permission_requests collection not exists');
      }
    }

    // 获取待审核数量（仅超级管理员需要）
    let pendingCount = 0;
    if (role === 'super_admin') {
      try {
        const countRes = await db.collection('permission_requests')
          .where({ status: 'pending' })
          .count();
        pendingCount = countRes.total;
      } catch (e) {
        // permission_requests 集合不存在时静默忽略
        console.log('permission_requests collection not exists');
      }
    }

    // 日活埋点：失败不影响权限返回值
    try {
      await trackDailyActive(db, OPENID, (event && event._cv) || null);
    } catch (e) {
      console.warn('[checkPermission] 日活埋点失败:', e.message || e);
    }

    return {
      success: true,
      openid: OPENID,
      role,
      permissions,
      applicationStatus,
      pendingCount,
      minVersion,
      updateTip,
      // 兼容旧版 checkAdmin
      isAdmin: role !== 'viewer'
    };
  } catch (err) {
    console.error('checkPermission error:', err);
    return {
      success: false,
      error: String(err),
      openid: OPENID,
      role: 'viewer',
      permissions: {
        canCreateCompetition: false,
        canEditCompetition: false,
        canManageLeaderboard: false,
        canReviewApplication: false,
        canManageAdmin: false
      },
      isAdmin: false
    };
  }
};
