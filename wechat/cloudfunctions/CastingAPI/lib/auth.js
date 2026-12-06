const { isFixedOwner } = require('./owner')

// GoCasting 与本模块共用同一云环境，但 openid 按 appid 隔离。
// 迁移后旧的 casting_users 记录（CastingStore appid 的 openid）不再匹配，
// 因此把 GoCasting 的超级管理员作为身份桥接：命中 admin_config 即自动补 owner。
async function isGoCastingSuperAdmin(cloud, openid) {
  if (!openid || !cloud) return false
  try {
    const db = cloud.database()
    const res = await db.collection('admin_config').limit(1).get()
    const config = res.data[0]
    if (!config) return false
    const admins = config.super_admins || config.admins || []
    return admins.indexOf(openid) >= 0
  } catch (err) {
    return false
  }
}

async function getUser(db, openid, allowAutoOwner = false) {
  let found = null
  try {
    const res = await db.collection('users').where({ openid }).limit(1).get()
    found = res.data[0] || null
  } catch (err) {
    found = null
  }
  if (found) return found
  // 固定管理员 / GoCasting 超管首次进入时自动补一条 owner 文档，避免“有权限但用户列表里查不到”
  if (isFixedOwner(openid) || allowAutoOwner) return ensureOwner(db, openid)
  return null
}

async function ensureOwner(db, openid) {
  const doc = {
    openid,
    name: '老板',
    role: 'owner',
    status: 'active',
    created_at: new Date(),
  }
  try {
    const res = await db.collection('users').add({ data: doc })
    return Object.assign({ _id: res._id }, doc)
  } catch (err) {
    // 集合还没建（未初始化）时不伪造身份，让页面继续引导初始化
    return null
  }
}

module.exports = { getUser, isGoCastingSuperAdmin }
