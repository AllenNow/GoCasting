// 内容反馈（榜单单条成绩「赞」、钓况实录「有用」）云函数封装
function call(data, name) {
  return wx.cloud.callFunction({ name: 'contentLike', data: data }).then(function (res) {
    var r = (res && res.result) || {};
    if (!r.success) {
      var err = new Error(r.error || '操作失败');
      err.code = r.code || '';
      throw err;
    }
    return r.data || {};
  });
}

function fetchOverview(params) {
  var payload = Object.assign({ action: 'overview' }, params || {});
  return call(payload).catch(function (err) {
    console.warn('[contentLike] overview failed', err);
    return null;
  });
}

function setLike(params) {
  var payload = Object.assign({ action: 'set' }, params || {});
  return call(payload);
}

function adminLogs(params) {
  var payload = Object.assign({ action: 'adminLogs' }, params || {});
  return call(payload);
}

function adminTargetLikes(params) {
  var payload = Object.assign({ action: 'adminTargetLikes' }, params || {});
  return call(payload);
}

module.exports = {
  fetchOverview: fetchOverview,
  setLike: setLike,
  adminLogs: adminLogs,
  adminTargetLikes: adminTargetLikes,
};
