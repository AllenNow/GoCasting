// 固定超级管理员：把本人的 openid 填进 OWNER_OPENIDS，
// 命中后即使数据库里没有用户文档，也会自动获得 owner（全部权限）。
// 留空表示不启用白名单，此时由第一个点「初始化系统」的人成为老板。
const OWNER_OPENIDS = []

function isFixedOwner(openid) {
  return !!openid && OWNER_OPENIDS.indexOf(openid) >= 0
}

module.exports = { OWNER_OPENIDS, isFixedOwner }
