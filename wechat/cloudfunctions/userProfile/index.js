// cloudfunctions/userProfile/index.js
// 用户资料（昵称 / 头像）云端同步，以 openid 作为文档 _id，天然一人一条
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

// 与 CastingAPI 的 users（后台账号表）区分开，避免两套用户模型混在一张表
const COLLECTION = 'user_profiles';

function normalizeNickName(v) {
  if (typeof v !== 'string') return '';
  return v.trim().slice(0, 20);
}

// 只接受云存储 fileID，避免把任意 URL 写进库
function normalizeFileID(v) {
  if (typeof v !== 'string') return '';
  if (v.indexOf('cloud://') !== 0) return '';
  return v.slice(0, 512);
}

// 集合可能还没建：首次写入时自动创建，失败则交给上层报错
async function ensureCollection(db) {
  try {
    await db.createCollection(COLLECTION);
  } catch (e) {
    // 已存在或权限不足，忽略
  }
}

exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) return { success: false, error: '未获取到用户身份' };

  const db = cloud.database();
  const users = db.collection(COLLECTION);
  const action = event.action || 'get';
  console.log('[userProfile]', action, 'cv=', JSON.stringify(event._cv || null));

  try {
    if (action === 'get') {
      const res = await users.doc(OPENID).get().catch(() => null);
      const data = res && res.data;
      return {
        success: true,
        data: data
          ? {
              nickName: data.nickName || '',
              avatarFileID: data.avatarFileID || '',
              updatedAt: data.updatedAt || null,
            }
          : null,
      };
    }

    if (action === 'save') {
      const nickName = normalizeNickName(event.nickName);
      const avatarFileID = normalizeFileID(event.avatarFileID);
      if (!nickName && !avatarFileID) return { success: false, error: '没有要保存的内容' };

      const now = Date.now();
      const payload = { _openid: OPENID, updatedAt: now };
      if (nickName) payload.nickName = nickName;
      if (avatarFileID) payload.avatarFileID = avatarFileID;

      const exist = await users.doc(OPENID).get().catch(() => null);
      if (exist && exist.data) {
        await users.doc(OPENID).update({ data: payload });
      } else {
        try {
          await users.doc(OPENID).set({ data: Object.assign({ createdAt: now }, payload) });
        } catch (e) {
          // 集合不存在时补建后重试一次
          await ensureCollection(db);
          await users.doc(OPENID).set({ data: Object.assign({ createdAt: now }, payload) });
        }
      }

      return {
        success: true,
        data: {
          nickName: nickName || (exist && exist.data && exist.data.nickName) || '',
          avatarFileID: avatarFileID || (exist && exist.data && exist.data.avatarFileID) || '',
        },
      };
    }

    return { success: false, error: '未知操作' };
  } catch (err) {
    console.error('userProfile error:', err);
    return { success: false, error: String((err && err.errMsg) || err) };
  }
};
