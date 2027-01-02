// 通用反馈按钮：榜单成绩「赞」/ 钓况实录「有用」
// 只负责展示与抛出 change 事件，网络请求与乐观更新由页面处理
Component({
  properties: {
    liked: { type: Boolean, value: false },
    count: { type: Number, value: 0 },
    label: { type: String, value: '赞' },
    activeLabel: { type: String, value: '已赞' },
    disabled: { type: Boolean, value: false },
    small: { type: Boolean, value: false },
    itemId: { type: String, value: '' },
  },

  data: {
    text: '赞',
  },

  observers: {
    'liked, count, label, activeLabel': function (liked, count, label, activeLabel) {
      this._syncText(liked, count, label, activeLabel);
    },
  },

  lifetimes: {
    attached: function () {
      this._syncText(this.data.liked, this.data.count, this.data.label, this.data.activeLabel);
    },
  },

  methods: {
    _syncText: function (liked, count, label, activeLabel) {
      var n = Math.max(0, Number(count) || 0);
      var base = liked ? (activeLabel || label || '已赞') : (label || '赞');
      var text = n > 0 ? base + ' ' + n : base;
      if (text !== this.data.text) this.setData({ text: text });
    },

    onTap: function () {
      if (this.data.disabled) return;
      this.triggerEvent('change', { liked: !this.data.liked, id: this.data.itemId || '' });
    },
  },
});
