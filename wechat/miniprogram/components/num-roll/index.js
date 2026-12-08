// 数字滚动组件：用 CSS 纵向数字条位移实现，数值变化时平滑滚动到位
const perf = require('../../utils/perf');

function toChars(v) {
  const s = (v === null || v === undefined || v === '') ? '--' : String(v);
  const chars = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (/^\d$/.test(ch)) {
      chars.push({ key: i, ch, digit: Number(ch), isNum: true });
    } else {
      chars.push({ key: i, ch, digit: 0, isNum: false });
    }
  }
  return chars;
}

Component({
  properties: {
    value: { type: null, value: null },
    duration: { type: Number, value: 450 },
  },

  data: {
    lowPerf: perf.isLowPerf(),
    text: '--',
    chars: toChars(null),
    digits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  },

  observers: {
    value(v) {
      // 低端机直接输出纯文本，避免每位 10 个节点带来的渲染压力
      if (this.data.lowPerf) {
        this.setData({ text: (v === null || v === undefined || v === '') ? '--' : String(v) });
        return;
      }
      this.setData({ chars: toChars(v) });
    },
  },
});
