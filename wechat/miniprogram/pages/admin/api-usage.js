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

// 北京时间今天起偏移 N 天的 YYYY-MM-DD
function bjDateOffset(days) {
  var t = new Date(Date.now() + 8 * 60 * 60 * 1000 + (days || 0) * 86400000);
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
      failedText: '0',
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
    alarm: null,

    // ── 超级管理员强刷（和风 API 单请求级） ──
    forceMode: 'tide',
    forceLoading: false,
    forceTideBy: 'location',   // location=按城市/定位反查验潮站 | station=直接指定验潮站
    forceTideStation: '',
    forceTideCity: '',
    forceTideLat: '24.4798',
    forceTideLon: '118.0894',
    forceTideDate: bjToday(),
    forceDateEnd: bjDateOffset(9),
    forceCityLat: '24.4798',
    forceCityLon: '118.0894',
    forceCityScopes: [
      { value: 'weather', label: '城市实况 + 7天预报' },
      { value: 'atmos', label: '气压 / 逐小时天气' },
      { value: 'astro', label: '天文（日出日落/月出月落）' },
      { value: 'indices', label: '生活指数（钓鱼指数）' },
      { value: 'warning', label: '灾害预警' },
    ],
    forceCityScopeIndex: 0,
    forceCityScopeLabel: '城市实况 + 7天预报',
    forceResult: null,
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
    var totalFailed = totals.failed || 0;
    var items = (r.items || []).map(function(it) {
      var calls = it.calls || 0;
      var failed = it.failed != null ? it.failed : Math.max(0, calls - (it.success || 0));
      var rate = calls ? failed / calls : 0;
      var hasQuota = it.freeQuota > 0;
      var quotaPct = hasQuota ? Math.min(100, Math.round((calls / it.freeQuota) * 100)) : 0;
      return {
        key: it.key,
        label: it.label,
        calls: calls,
        callsText: fmtNum(calls),
        failed: failed,
        failedText: fmtNum(failed),
        // 失败 >= 5 次且失败率 >= 10% 判为异常接口，明细里标红
        isBad: failed >= 5 && rate >= 0.1,
        cost: it.cost || 0,
        costText: (it.cost || 0) > 0 ? ('¥ ' + fmtCost(it.cost)) : '免费',
        unitText: it.unitText || (it.unit > 0
          ? ('¥' + it.unit + '/次')
          : (hasQuota ? ('免费额度 ' + fmtNum(it.freeQuota) + '/月') : '免费')),
        successRate: it.successRate,
        avgLatencyText: it.avgLatency + 'ms',
        note: it.note || '',
        quotaText: it.quotaText || (hasQuota ? ('已用 ' + quotaPct + '%（' + fmtNum(calls) + ' / ' + fmtNum(it.freeQuota) + ' 次）') : ''),
      };
    });

    // 告警：有异常接口时置顶提示，管理员进页先看到问题而不是先翻明细
    var badApis = items.filter(function(it) { return it.isBad; })
      .sort(function(a, b) { return b.failed - a.failed; });
    var alarm = null;
    if (badApis.length) {
      var worst = badApis[0];
      var ratePct = worst.calls ? Math.round((worst.failed / worst.calls) * 1000) / 10 : 0;
      alarm = {
        text: worst.label + ' 失败 ' + worst.failedText + ' 次（失败率 ' + ratePct + '%）' +
          (badApis.length > 1 ? '，另有 ' + (badApis.length - 1) + ' 个接口异常' : '') + '，建议排查',
      };
    }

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

    // ── 本月异常 Top（按接口 + 错误类别归并，最多 8 条）──
    var errors = (r.errors || []).slice(0, 8).map(function(e, i) {
      var count = e.count || 0;
      return {
        key: (e.apiGroup || '') + ':' + (e.apiName || '') + ':' + (e.category || '') + ':' + i,
        label: e.label || (e.apiGroup + ' · ' + e.apiName),
        category: e.category || 'other',
        categoryLabel: e.categoryLabel || '其他错误',
        countText: fmtNum(count),
        ratioText: totalFailed ? ((Math.round(count / totalFailed * 1000) / 10) + '%') : '',
        detail: e.detail || '未知错误',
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
      alarm: alarm,
      totals: {
        callsText: fmtNum(totals.calls || 0),
        successRate: totals.successRate || 0,
        failed: totals.failed || 0,
        failedText: fmtNum(totals.failed || 0),
        billedText: fmtNum(totals.billed || 0),
        apiCount: totals.apiCount || 0,
        costText: fmtCost(totals.cost || 0),
      },
      items: items,
      days: dayItems,
    });
  },

  // ═══════════════════════════════════════════════════
  // 超级管理员强刷：和风 API 单请求级
  //   · 验潮站：指定验潮站 + 日期，只重拉这 1 次 /v7/ocean/tide 请求
  //   · 城市：指定经纬度 + 数据类型，只清该城市对应缓存并重拉
  // ═══════════════════════════════════════════════════
  onForceModeTap: function(e) {
    var mode = (e.currentTarget.dataset || {}).mode;
    if (!mode || mode === this.data.forceMode) return;
    this.setData({ forceMode: mode, forceResult: null });
  },

  onForceTideByTap: function(e) {
    var by = (e.currentTarget.dataset || {}).by;
    if (!by || by === this.data.forceTideBy) return;
    this.setData({ forceTideBy: by, forceResult: null });
  },

  onForceTideStationInput: function(e) {
    this.setData({ forceTideStation: e.detail.value });
  },

  onForceTideCityInput: function(e) {
    this.setData({ forceTideCity: e.detail.value });
  },

  onForceTideLocInput: function(e) {
    var field = (e.currentTarget.dataset || {}).field;
    if (field !== 'lat' && field !== 'lon') return;
    var patch = {};
    patch[field === 'lat' ? 'forceTideLat' : 'forceTideLon'] = e.detail.value;
    this.setData(patch);
  },

  onForceUseLocation: function() {
    var that = this;
    if (!wx.getFuzzyLocation) {
      wx.showToast({ title: '当前版本不支持定位，请手填经纬度', icon: 'none' });
      return;
    }
    wx.getFuzzyLocation({
      type: 'gcj02',
      success: function(res) {
        that.setData({
          forceTideLat: Number(res.latitude).toFixed(4),
          forceTideLon: Number(res.longitude).toFixed(4),
        });
        wx.showToast({ title: '已填入当前位置', icon: 'none' });
      },
      fail: function() {
        wx.showToast({ title: '定位失败，请手动填写经纬度', icon: 'none' });
      },
    });
  },

  onForceChooseLocation: function() {
    var that = this;
    wx.chooseLocation({
      success: function(res) {
        var patch = {
          forceTideLat: Number(res.latitude).toFixed(4),
          forceTideLon: Number(res.longitude).toFixed(4),
        };
        if (res.name) patch.forceTideCity = res.name;
        that.setData(patch);
      },
      fail: function() {},
    });
  },

  onForceTideDateChange: function(e) {
    this.setData({ forceTideDate: e.detail.value });
  },

  onForceCityInput: function(e) {
    var field = (e.currentTarget.dataset || {}).field;
    if (field !== 'lat' && field !== 'lon') return;
    var patch = {};
    patch[field === 'lat' ? 'forceCityLat' : 'forceCityLon'] = e.detail.value;
    this.setData(patch);
  },

  onForceCityScopeChange: function(e) {
    var idx = Number(e.detail.value) || 0;
    var sc = (this.data.forceCityScopes || [])[idx] || {};
    this.setData({ forceCityScopeIndex: idx, forceCityScopeLabel: sc.label || '' });
  },

  onForceTideTap: async function() {
    var that = this;
    if (this.data.forceLoading) return;
    var date = this.data.forceTideDate || bjToday();
    var by = this.data.forceTideBy;
    var payload = { date: date };

    if (by === 'station') {
      var sid = String(this.data.forceTideStation || '').trim().toUpperCase();
      if (!/^[A-Za-z0-9_-]{2,24}$/.test(sid)) {
        wx.showToast({ title: '请输入验潮站编号，如 P2929', icon: 'none' });
        return;
      }
      payload.stationId = sid;
    }

    this.setData({ forceLoading: true, forceResult: null });
    try {
      if (by !== 'station') {
        var city = String(this.data.forceTideCity || '').trim();
        var lat = parseFloat(this.data.forceTideLat);
        var lon = parseFloat(this.data.forceTideLon);
        // 填了城市名：先用现有地点搜索解析坐标（优先行政区结果）
        if (city) {
          var sr = await wx.cloud.callFunction({ name: 'searchPlace', data: { keyword: city } });
          var list = (sr && sr.result && sr.result.results) || [];
          var hit = list.find(function(x) {
            return x && x.lat != null && x.lon != null && (x.type === 'district' || x.type === 'city');
          }) || list.find(function(x) { return x && x.lat != null && x.lon != null; });
          if (!hit) throw new Error('未找到城市「' + city + '」，可尝试填写经纬度或站点编号');
          lat = Number(hit.lat);
          lon = Number(hit.lon);
          that.setData({ forceTideLat: lat.toFixed(4), forceTideLon: lon.toFixed(4) });
        }
        if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
          throw new Error('请输入合法经纬度，或填写城市名称');
        }
        payload.lat = lat;
        payload.lon = lon;
      }

      var res = await wx.cloud.callFunction({
        name: 'getMarineData',
        data: { adminForceTide: payload },
      });
      var r = (res && res.result) || {};
      if (!r.success) {
        that.setData({
          forceLoading: false,
          forceResult: { ok: false, title: '潮汐强刷失败', meta: '', lines: [r.error || '未知错误'] },
        });
        return;
      }
      var d = r.data || {};
      var lines = [];
      if (d.resolvedBy === 'location') {
        lines.push('按位置匹配：' + Number(d.inputLat).toFixed(2) + ', ' + Number(d.inputLon).toFixed(2) +
          ' → 网格 ' + (d.grid || '-') + ' → 验潮站 ' + (d.stationId || '') +
          (d.stationName ? '（' + d.stationName + '）' : '') +
          (d.distanceKm != null ? ' · 距输入点 ' + d.distanceKm + ' km' : ''));
        lines.push('日期：' + (d.date || date));
      } else {
        lines.push('验潮站：' + (d.stationId || payload.stationId) +
          (d.stationName ? '（' + d.stationName + '）' : '') + ' · ' + (d.date || date));
      }
      if (d.empty) {
        lines.push('和风返回空数据（该站该日无潮汐表，已写 1 小时负缓存）');
      } else {
        var ex = d.extremes || [];
        lines.push('极值 ' + ex.length + ' 个 · 逐小时 ' + (d.hourlyCount || 0) + ' 个');
        ex.slice(0, 6).forEach(function(x) {
          lines.push((x.type === 'high' ? '▲ 高潮 ' : '▼ 低潮 ') +
            (x.timeStr || '') + ' · ' + Number(x.level || 0).toFixed(2) + ' m');
        });
      }
      lines.push('耗时 ' + (d.elapsedMs || 0) + ' ms · 已清理关联海况缓存 ' + (d.purgedMarineCaches || 0) + ' 个');
      lines.push('回首页下拉刷新即可看到最新数据');
      that.setData({
        forceLoading: false,
        forceResult: {
          ok: true,
          title: '潮汐单请求强刷成功',
          meta: '已写回该站该日缓存',
          lines: lines,
        },
      });
    } catch (err) {
      console.error('adminForceTide error:', err);
      var msg = (err && err.message) ? err.message : '云函数调用失败，请稍后重试';
      that.setData({
        forceLoading: false,
        forceResult: { ok: false, title: '潮汐强刷失败', meta: '', lines: [msg] },
      });
    }
  },

  onForceCityTap: function() {
    var that = this;
    if (this.data.forceLoading) return;
    var lat = parseFloat(this.data.forceCityLat);
    var lon = parseFloat(this.data.forceCityLon);
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      wx.showToast({ title: '请输入合法经纬度', icon: 'none' });
      return;
    }
    var scopes = this.data.forceCityScopes || [];
    var sc = scopes[this.data.forceCityScopeIndex] || scopes[0];
    this.setData({ forceLoading: true, forceResult: null });
    wx.cloud.callFunction({
      name: 'getWeatherBundle',
      data: { adminForceCity: { lat: lat, lon: lon, scope: sc.value } },
    }).then(function(res) {
      var r = (res && res.result) || {};
      if (!r.success) {
        that.setData({
          forceLoading: false,
          forceResult: { ok: false, title: '城市强刷失败', meta: '', lines: [r.error || '未知错误'] },
        });
        return;
      }
      var d = r.data || {};
      var s = d.summary || {};
      var lines = [];
      lines.push('目标：' + Number(d.lat).toFixed(2) + ', ' + Number(d.lon).toFixed(2) +
        ' · 类型：' + sc.label);
      if (d.scope === 'weather') {
        lines.push('城市：' + (s.city || '未知') + ' · 实况：' +
          (s.temp != null ? s.temp + '℃ ' : '') + (s.desc || '—'));
        lines.push('未来预报：' + (s.forecastCount || 0) + ' 天 · 数据源：' + (s.source || '—'));
      } else if (d.scope === 'atmos') {
        lines.push('逐小时：' + (s.days || 0) + ' 天 / ' + (s.hours || 0) + ' 小时');
      } else if (d.scope === 'astro') {
        lines.push('太阳：' + (s.sun ? ('日出 ' + (s.sun.sunrise || '--') + ' · 日落 ' + (s.sun.sunset || '--')) : '无数据'));
        lines.push('月亮：' + (s.moon ? ('月出 ' + (s.moon.moonrise || '--') + ' · 月落 ' + (s.moon.moonset || '--')) : '无数据'));
      } else if (d.scope === 'indices') {
        lines.push('钓鱼指数：' + (s.fishing
          ? ([s.fishing.level, s.fishing.category, s.fishing.text].filter(Boolean).join(' · ') || '已有数据')
          : '无数据'));
      } else if (d.scope === 'warning') {
        lines.push('当前生效预警：' + (s.warningsCount || 0) + ' 条');
      }
      lines.push('耗时 ' + (d.elapsedMs || 0) + ' ms · 已清除该城市对应缓存');
      lines.push('回首页下拉刷新即可看到最新数据');
      that.setData({
        forceLoading: false,
        forceResult: {
          ok: true,
          title: '城市强刷成功',
          meta: r.force === 'city' ? '和风城市级请求已重拉' : '',
          lines: lines,
        },
      });
    }).catch(function(err) {
      console.error('adminForceCity error:', err);
      that.setData({
        forceLoading: false,
        forceResult: { ok: false, title: '城市强刷失败', meta: '', lines: ['云函数调用失败，请稍后重试'] },
      });
    });
  },

  // 点击异常项：查看脱敏后的完整错误摘要
  onErrorTap: function(e) {
    var idx = Number((e.currentTarget.dataset || {}).index);
    var item = this.data.errors[idx];
    if (!item) return;
    wx.showModal({
      title: item.label + ' · ' + item.categoryLabel,
      content: '失败 ' + item.countText + ' 次' +
        (item.ratioText ? '，占本月失败 ' + item.ratioText : '') +
        '\n' + item.detail,
      showCancel: false,
      confirmText: '知道了',
    });
  },
});
