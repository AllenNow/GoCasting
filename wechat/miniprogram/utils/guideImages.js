// utils/guideImages.js — 配件介绍（线组/竿架/钓箱等）的配图与文案覆盖
// 读取：云函数 gearGuideMedia 的 list 动作，返回 guideId → { image_fileid, content }
const {
  MAX_IMAGE_BYTES,
  getFileSize,
  compressImageToLimit,
} = require('./image');

const FN = 'gearGuideMedia';
let _cache = null;

// 读取覆盖映射；同一会话内复用缓存，force 可强制刷新
function fetchGuideOverrides(force) {
  if (_cache && !force) return Promise.resolve(_cache);
  return wx.cloud.callFunction({ name: FN, data: { action: 'list' } })
    .then(res => {
      const r = (res && res.result) || {};
      const map = {};
      (r.data || []).forEach(d => {
        if (!d || !d.guide_id) return;
        const ov = {};
        if (d.image_fileid) ov.image_fileid = d.image_fileid;
        if (d.content) ov.content = d.content;
        if (ov.image_fileid || ov.content) map[d.guide_id] = ov;
      });
      _cache = map;
      return map;
    })
    .catch(() => _cache || {});
}

function clearGuideCache() {
  _cache = null;
}

// 内置内容 + 云端覆盖，合并成展示用条目
function mergeGuide(base, ov) {
  const out = Object.assign({}, base, {
    image_fileid: (ov && ov.image_fileid) || '',
  });
  const c = ov && ov.content;
  if (!c) return out;

  if (c.name) out.name = c.name;
  if (typeof c.en === 'string') out.en = c.en;
  if (typeof c.tagline === 'string') out.tagline = c.tagline;
  if (Array.isArray(c.tags)) out.tags = c.tags;
  if (Array.isArray(c.quick)) out.quick = c.quick;
  if (Array.isArray(c.sections) && c.sections.length) out.sections = c.sections;
  return out;
}

function saveGuideImage(guideId, fileID) {
  clearGuideCache();
  return wx.cloud.callFunction({ name: FN, data: { action: 'save', guideId, fileID } })
    .then(res => !!(res && res.result && res.result.ok))
    .catch(() => false);
}

function removeGuideImage(guideId) {
  clearGuideCache();
  return wx.cloud.callFunction({ name: FN, data: { action: 'remove', guideId } })
    .then(res => !!(res && res.result && res.result.ok))
    .catch(() => false);
}

function saveGuideContent(guideId, content) {
  clearGuideCache();
  return wx.cloud.callFunction({ name: FN, data: { action: 'saveContent', guideId, content } })
    .then(res => (res && res.result) || { ok: false })
    .catch(e => ({ ok: false, message: e.message }));
}

function resetGuideContent(guideId) {
  clearGuideCache();
  return wx.cloud.callFunction({ name: FN, data: { action: 'resetContent', guideId } })
    .then(res => !!(res && res.result && res.result.ok))
    .catch(() => false);
}

function isUserCancel(err) {
  const msg = (err && (err.errMsg || err.message)) || '';
  return /cancel/i.test(msg);
}

// 选图 → 压缩 → 上传云存储 → 内容安全检测，返回 fileID；检测不通过会删除刚上传的文件
async function chooseAndUpload(guideId, onPicked) {
  const res = await wx.chooseMedia({
    count: 1,
    mediaType: ['image'],
    sourceType: ['album', 'camera'],
    sizeType: ['compressed'],
  });
  const file = res.tempFiles && res.tempFiles[0];
  const tempPath = (file && file.tempFilePath) || '';
  if (!tempPath) throw new Error('未选择图片');

  // 选完再开 loading，避免遮罩盖住系统相册
  if (typeof onPicked === 'function') onPicked();

  const compressed = await compressImageToLimit(tempPath, MAX_IMAGE_BYTES);
  let size = 0;
  try { size = await getFileSize(compressed); } catch (e) {}
  if (size > MAX_IMAGE_BYTES) throw new Error('图片过大，请换一张');

  const extMatch = compressed.match(/\.(png|jpe?g)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
  const cloudPath = `guide_images/${guideId}_${Date.now()}.${ext}`;
  const up = await wx.cloud.uploadFile({ cloudPath, filePath: compressed });
  const fileID = up.fileID;

  let r = {};
  try {
    const check = await wx.cloud.callFunction({ name: 'checkImage', data: { fileID } });
    r = (check && check.result) || {};
  } catch (e) {
    await wx.cloud.deleteFile({ fileList: [fileID] }).catch(() => {});
    throw new Error('检测服务暂不可用，请稍后重试');
  }
  if (!(r.safe === true && r.checked !== false)) {
    await wx.cloud.deleteFile({ fileList: [fileID] }).catch(() => {});
    throw new Error(r.errMsg || '图片检测未通过');
  }
  return fileID;
}

module.exports = {
  fetchGuideOverrides,
  clearGuideCache,
  mergeGuide,
  saveGuideImage,
  removeGuideImage,
  saveGuideContent,
  resetGuideContent,
  chooseAndUpload,
  isUserCancel,
};
