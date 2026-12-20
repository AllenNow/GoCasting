const getTide = require('./apis/getTide');

// 只有在真正的小程序 AI 环境中才注册，避免普通启动时报错
if (wx.modelContext && typeof wx.modelContext.createSkill === 'function') {
  const skill = wx.modelContext.createSkill('/ai-skill/tideSkill');
  skill.registerAPI('getTide', getTide);
}
