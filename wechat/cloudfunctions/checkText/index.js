// 云函数：checkText — 文本内容安全检测（msgSecCheck v2）
// 说明：v1 已不再保证可用，必须带 version/scene/openid；
// 检测服务本身异常（限频、下线、网络）时降级放行并打日志，交由后台复审，避免用户无法保存。
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

// scene：1 资料 / 2 评论 / 3 论坛 / 4 社交日志；钓况与榜单属公开展示的社区内容
const SCENE = 3;

exports.main = async (event) => {
  const content = String((event && event.content) || '').trim();
  if (!content) return { safe: true, checked: true }; // 空文本无需检测

  const { OPENID } = cloud.getWXContext();

  try {
    const result = await cloud.openapi.security.msgSecCheck({
      version: 2,
      openid: OPENID,
      scene: SCENE,
      content: content.slice(0, 2500), // 接口限制长度
    });

    if (result.errCode === 0) {
      const suggest = (result.result && result.result.suggest) || 'pass';
      if (suggest === 'pass') return { safe: true, checked: true };
      if (suggest === 'review') {
        return { safe: false, checked: true, errCode: 0, errMsg: '文本内容需人工复核，请修改后重试' };
      }
      return { safe: false, checked: true, errCode: 87014, errMsg: '文本内容包含违规信息' };
    }

    if (result.errCode === 87014) {
      return { safe: false, checked: true, errCode: 87014, errMsg: '文本内容包含违规信息' };
    }

    // 服务异常（限频 / 接口调整 / 配额）：降级放行，checked 仍为 true 以兼容线上旧客户端
    console.warn('[checkText] 检测服务异常，降级放行', result.errCode, result.errMsg);
    return {
      safe: true,
      checked: true,
      degraded: true,
      errCode: result.errCode,
      errMsg: '检测服务异常，已放行待复审',
    };
  } catch (err) {
    if (err && err.errCode === 87014) {
      return { safe: false, checked: true, errCode: 87014, errMsg: '文本内容包含违规信息' };
    }
    console.error('[checkText] 检测异常，降级放行:', err && (err.errMsg || err.message));
    return {
      safe: true,
      checked: true,
      degraded: true,
      errMsg: '检测服务异常，已放行待复审',
    };
  }
};
