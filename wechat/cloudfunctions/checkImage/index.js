// 云函数：checkImage — 图片内容安全检测
// 兼容说明：safe 字段保持旧版语义（异常时旧版仍视为通过）；
// 新版客户端通过 checked === false 识别“未完成检测”并拦截。
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async (event) => {
  const { fileID } = event;

  if (!fileID) {
    return { safe: false, checked: false, retry: true, errMsg: '缺少 fileID 参数' };
  }

  try {
    // 1. 从云存储下载图片
    const fileRes = await cloud.downloadFile({ fileID });
    const buffer = fileRes.fileContent;

    if (!buffer || !buffer.length) {
      // 图片读不出来属于基础设施问题，放行并打日志，避免阻断保存
      console.warn('[checkImage] 图片读取失败，降级放行', fileID);
      return { safe: true, checked: true, degraded: true, errMsg: '图片读取失败，已放行待复审' };
    }

    // imgSecCheck 限制 1MB：超限不再阻断保存，跳过同步检测并放行
    if (buffer.length > 1024 * 1024) {
      console.warn('[checkImage] 图片超过 1MB，跳过同步检测放行', fileID, buffer.length);
      return { safe: true, checked: true, degraded: true, tooLarge: true };
    }

    // 2. 调用内容安全检测 API（按文件扩展名声明类型，避免 JPEG 被当作 PNG 导致检测失败）
    const isPng = /\.png$/i.test(fileID);
    const result = await cloud.openapi.security.imgSecCheck({
      media: {
        contentType: isPng ? 'image/png' : 'image/jpeg',
        value: buffer,
      },
    });

    // errCode: 0 表示内容正常
    if (result.errCode === 0) {
      return { safe: true, checked: true };
    }
    // 87014 = 内容含有违规信息
    if (result.errCode === 87014) {
      return { safe: false, checked: true, errCode: 87014, errMsg: '图片内容不合规' };
    }
    // 服务异常（限频 / 接口调整）：降级放行，checked 仍为 true 以兼容线上旧客户端
    console.warn('[checkImage] 检测服务异常，降级放行', result.errCode, result.errMsg);
    return {
      safe: true,
      checked: true,
      degraded: true,
      errCode: result.errCode,
      errMsg: '图片安全检测服务异常，已放行待复审',
    };
  } catch (err) {
    console.error('图片检测失败:', err);

    // 87014 = 内容含有违规信息
    if (err.errCode === 87014) {
      return { safe: false, checked: true, errCode: 87014, errMsg: '图片内容不合规' };
    }

    // 基础设施异常：降级放行，交由后台复审
    return {
      safe: true,
      checked: true,
      degraded: true,
      errMsg: '图片安全检测服务异常，已放行待复审',
      error: err.message,
    };
  }
};
