// utils/image.js — 图片压缩与大小探测（内容安全检测前使用）
const MAX_IMAGE_BYTES = 950 * 1024; // 留出余量，微信 imgSecCheck 限制为 1MB

function getFileSize(filePath) {
  return new Promise((resolve, reject) => {
    const fs = wx.getFileSystemManager();
    if (fs && fs.getFileInfo) {
      fs.getFileInfo({
        filePath,
        success: (res) => resolve(res.size),
        fail: reject,
      });
      return;
    }
    wx.getFileInfo({
      filePath,
      success: (res) => resolve(res.size),
      fail: reject,
    });
  });
}

function compressOnce(src, quality) {
  return new Promise((resolve, reject) => {
    wx.compressImage({
      src,
      quality,
      success: (res) => resolve(res.tempFilePath),
      fail: reject,
    });
  });
}

// 逐档压缩，直到小于 limit；无法压缩时返回原图，由调用方决定是否拦截
async function compressImageToLimit(srcPath, limit = MAX_IMAGE_BYTES) {
  let size = 0;
  try {
    size = await getFileSize(srcPath);
  } catch (e) {}
  if (size && size <= limit) return srcPath;

  let current = srcPath;
  const qualities = [80, 60, 40, 20];
  for (let i = 0; i < qualities.length; i++) {
    try {
      current = await compressOnce(current, qualities[i]);
      const nextSize = await getFileSize(current);
      if (nextSize <= limit) return current;
    } catch (e) {
      break; // 不支持压缩的格式（如部分 png）直接返回原图
    }
  }
  return current;
}

function getImageInfo(src) {
  return new Promise((resolve, reject) => {
    wx.getImageInfo({ src, success: resolve, fail: reject });
  });
}

/**
 * 生成列表用缩略图：长边压到 maxWidth 以内再按 quality 压缩
 * 列表卡片只需要 100rpx 左右的小图，用原图会白白消耗 CDN 流量。
 * 依赖 wx.compressImage 的 compressedWidth/compressedHeight（基础库 2.26+），
 * 不支持时返回 ok:false，调用方跳过缩略图、继续用原图，不影响功能。
 * @param {string} srcPath
 * @param {number} maxWidth - 目标最大宽度（px）
 * @param {number} quality
 * @returns {Promise<{path:string, ok:boolean}>}
 */
async function makeThumbnail(srcPath, maxWidth = 480, quality = 60) {
  let info = null;
  try {
    info = await getImageInfo(srcPath);
  } catch (e) {
    return { path: srcPath, ok: false };
  }
  const w = (info && info.width) || 0;
  const h = (info && info.height) || 0;
  if (!w || !h) return { path: srcPath, ok: false };

  // 原图本就不大：仅按质量压缩
  if (w <= maxWidth) {
    try {
      return { path: await compressOnce(srcPath, quality), ok: true };
    } catch (e) {
      return { path: srcPath, ok: false };
    }
  }

  const targetW = maxWidth;
  const targetH = Math.max(1, Math.round((h * maxWidth) / w));
  try {
    const path = await new Promise((resolve, reject) => {
      wx.compressImage({
        src: srcPath,
        quality,
        compressedWidth: targetW,
        compressedHeight: targetH,
        success: (res) => resolve(res.tempFilePath),
        fail: reject,
      });
    });
    return { path, ok: true };
  } catch (e) {
    return { path: srcPath, ok: false };
  }
}

module.exports = {
  MAX_IMAGE_BYTES,
  getFileSize,
  compressImageToLimit,
  makeThumbnail,
};
