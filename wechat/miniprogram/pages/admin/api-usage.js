// pages/admin/api-usage.js — 第三方 API 用量与费用（超管专用）
var app = getApp();

function pad2(n) {
  return String(n).padStart(2, '0');
}

function currentMonth() {
  var d = new Date();
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
}

// 北京时间的今天（与云函数日活口径一致，不依赖设备时区）
function bjToday() {
  var t = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return t.getUTCFullYear() + '-' + pad2(t.getUTCMonth() + 1) + '-' + pad2(t.getUTCDate());
}

// "2026-12-21" → "12月21日"
function dayLabel(dateKey, isToday) {
  var parts = String(dateKey || '').split('-');
  var text = Number(parts[1]) + '月' + Number(parts[2]) + '日';
  return isToday ? '今天 · ' + text : text;
}

function monthLabel(month) {
  return month.slice(0, 4) + '年' + Number(month.slice(5, 7)) + '月';
}

// 数字千分位
function fmtNum(v) {
  return String(v == null ? 0 : v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// 费用展示：小于 0.01 元时保留 4 位，避免显示成 0.00
function fmtCost(v) {
  var n = Number(v || 0);
  if (n === 0) return '0.00';
  if (n < 0.01) return n.toFixed(4);
  return n.toFixed(2);
}

Page({
  data: {
    loading: false,
    month: currentMonth(),
    monthLabel: monthLabel(currentMonth()),
    collectionMissing: false,
    totals: {
      callsText: '0',
      successRate: 0,
      failed: 0,
      billedText: '0',
      apiCount: 0,
      costText: '0.00',
    },
    items: [],
    days: [],
    // ── 日活 ──
    todayKey: bjToday(),
    dauDate: bjToday(),
    dauDateLabel: dayLabel(bjToday(), true),
    dau: {
      isToday: true,
      usersText: '0',
      visitsText: '0',
      avgVisits: 0,
      missing: false,
    },
    dauTrend: [],
    // ── 当日成本效率 ──
    dayStats: {
      callsText: '0',
      callsPerDau: 0,
      costPerDau: '0.0000',
    },
    // ── 增长：新增与次日留存 ──
    cohort: {
      newUsersText: '0',
      retentionRate: 0,
      prevNewText: '0',
      prevRetainedText: '0',
      windowDays: 30,
      truncated: false,
      missing: false,
    },
    // ── 版本 / 基础库分布 ──
    versions: [],
    // ── 本月异常 Top ──
    errors: [],
  },

  onLoad: function() {
    this._checkSuperAdmin();
  },

  onShow: function() {
    this.setData({ todayKey: bjToday() });
    this._startAutoRefresh();
  },

  onHide: function() {
    this._stopAutoRefresh();
  },

  onUnload: function() {
    this._stopAutoRefresh();
  },

  // 查看「今天」时每 30 秒静默刷新，保证日活数字准实时
  _startAutoRefresh: function() {
    var that = this;
    this._stopAutoRefresh();
    if (this.data.dauDate !== this.data.todayKey) return;
    this._autoTimer = setInterval(function() {
      if (that.data.loading) return;
      that.loadStats(true);
    }, 30000);
  },

  _stopAutoRefresh: function() {
    if (this._autoTimer) {
      clearInterval(this._autoTimer);
      this._autoTimer = null;
    }
  },

  // 仅超级管理员可查看
  _checkSuperAdmin: function() {
    var that = this;
    wx.cloud.callFunction({ name: 'checkPermission' })
      .then(function(res) {
        var result = (res && res.result) || {};
        if (result.success && result.role === 'super_admin') {
          that.loadStats();
        } else {
          that._denyAccess();
        }
      })
      .catch(function() {
        that._denyAccess();
      });
  },

  _denyAccess: function() {
    this._stopAutoRefresh();
    wx.showModal({
      title: '无权限',
      content: '仅超级管理员可查看 API 用量与费用',
      showCancel: false,
      confirmText: '知道了',
      success: function() {
        wx.navigateBack({
          fail: function() {
            wx.switchTab({ url: '/pages/profile/profile' });
          }
        });
      }
    });
  },

  onMonthChange: function(e) {
    var v = e.detail.value;
    if (!/^\d{4}-\d{2}$/.test(v)) return;
    this.setData({ month: v, monthLabel: monthLabel(v) });
    this.loadStats();
  },

  // 切换日活查看的日期（今天 / 历史某天），月份同步到该日期所在月，
  // 保证当日调用量与费用取到同一月的分摊数据
  onDauDateChange: function(e) {
    var v = e.detail.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
    if (v > this.data.todayKey) v = this.data.todayKey;
    var m = v.slice(0, 7);
    this.setData({ dauDate: v, month: m, monthLabel: monthLabel(m) });
    this._startAutoRefresh();
    this.loadStats();
  },

  onPullDownRefresh: function() {
    var that = this;
    this.loadStats(true);
    setTimeout(function() { wx.stopPullDownRefresh(); }, 600);
  },

  loadStats: function(silent) {
    var that = this;
    var isSilent = silent === true;
    if (this.data.loading) return;
    this.setData({ loading: true });

    wx.cloud.callFunction({
      name: 'getApiUsageStats',
      data: { month: this.data.month, day: this.data.dauDate },
    })
      .then(function(res) {
        var r = (res && res.result) || {};
        if (!r.success) {
          that.setData({ loading: false });
          if (r.error === '无权限') {
            that._denyAccess();
          } else if (!isSilent) {
            wx.showToast({ title: r.error || '加载失败', icon: 'none' });
          }
          return;
        }
        that._render(r);
      })
      .catch(function(err) {
        console.error('getApiUsageStats error:', err);
        that.setData({ loading: false });
        if (!isSilent) wx.showToast({ title: '加载失败', icon: 'none' });
      });
  },

  _render: function(r) {
    var totals = r.totals || {};
    var items = (r.items || []).map(function(it) {
      return {
        key: it.key,
        label: it.label,
        callsText: fmtNum(it.calls),
        costText: '¥ ' + fmtCost(it.cost),
        unitText: it.unit > 0 ? ('¥' + it.unit + '/次') : '免费',
        successRate: it.successRate,
        avgLatencyText: it.avgLatency + 'ms',
        note: it.note,
      };
    });

    var days = r.days || [];
    var maxCalls = 0;
    days.forEach(function(d) { if (d.calls > maxCalls) maxCalls = d.calls; });
    var dayItems = days.map(function(d) {
      var h = maxCalls ? Math.round((d.calls / maxCalls) * 100) : 0;
      return {
        date: d.date,
        day: d.day,
        calls: d.calls,
        height: d.calls > 0 ? Math.max(h, 3) : 0,
      };
    });

    // ── 日活：最近 7 天（以所选日期为终点）──────
    var dau = r.dau || {};
    var trend = r.dauTrend || [];
    var maxUsers = 0;
    trend.forEach(function(d) { if (d.users > maxUsers) maxUsers = d.users; });
    var dauTrend = trend.map(function(d) {
      var h = maxUsers ? Math.round((d.users / maxUsers) * 100) : 0;
      return {
        date: d.date,
        x: String(d.date || '').slice(5).replace('-', '/'),
        users: d.users || 0,
        height: d.users > 0 ? Math.max(h, 3) : 0,
      };
    });

    // ── 当日成本效率 ──
    var ds = r.dayStats || {};
    var dayStats = {
      callsText: fmtNum(ds.calls || 0),
      callsPerDau: ds.callsPerDau || 0,
      costPerDau: Number(ds.costPerDau || 0).toFixed(4),
    };

    // ── 增长：新增与次日留存 ──
    var co = r.cohort || {};
    var cohort = {
      newUsersText: fmtNum(co.newUsers || 0),
      retentionRate: co.retentionRate || 0,
      prevNewText: fmtNum(co.prevNew || 0),
      prevRetainedText: fmtNum(co.prevRetained || 0),
      windowDays: co.windowDays || 30,
      truncated: !!co.truncated,
      missing: !!co.missing,
    };

    // ── 版本 / 基础库分布 ──
    var versions = (r.versions || []).map(function(v, i) {
      return {
        key: (v.ver || '') + '|' + (v.env || '') + '|' + (v.sdk || '') + '|' + i,
        label: v.label || v.ver || '未知',
        sdk: v.sdk || '',
        usersText: fmtNum(v.users || 0),
        rate: v.rate || 0,
        width: Math.max(v.rate || 0, 2),
      };
    });

    // ── 本月异常 Top（最多 5 条）──
    var errors = (r.errors || []).slice(0, 5).map(function(e, i) {
      return {
        key: (e.apiGroup || '') + ':' + (e.apiName || '') + ':' + i,
        label: e.label || (e.apiGroup + ' · ' + e.apiName),
        countText: fmtNum(e.count || 0),
        error: e.error || '未知错误',
      };
    });

    this.setData({
      loading: false,
      collectionMissing: !!r.collectionMissing,
      dauDate: r.day || this.data.dauDate,
      dauDateLabel: dayLabel(r.day || this.data.dauDate, !!dau.isToday),
      dau: {
        isToday: !!dau.isToday,
        usersText: fmtNum(dau.users || 0),
        visitsText: fmtNum(dau.visits || 0),
        avgVisits: dau.avgVisits || 0,
        missing: !!dau.missing,
      },
      dauTrend: dauTrend,
      dayStats: dayStats,
      cohort: cohort,
      versions: versions,
      errors: errors,
      totals: {
        callsText: fmtNum(totals.calls || 0),
        successRate: totals.successRate || 0,
        failed: totals.failed || 0,
        billedText: fmtNum(totals.billed || 0),
        apiCount: totals.apiCount || 0,
        costText: fmtCost(totals.cost || 0),
      },
      items: items,
      days: dayItems,
    });
  },
});
