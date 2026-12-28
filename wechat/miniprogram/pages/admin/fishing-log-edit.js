// pages/admin/fishing-log-edit.js — 管理员：录入 / 编辑钓况实录
var chartUtil = require('../../utils/fishingLogChart');
var sunUtil = require('../../utils/sun');
var tideUtils = require('../../utils/tideUtils');
var imageUtil = require('../../utils/image');
var { fetchBundle } = require('../../utils/weatherApi');
var { CITY_OPTIONS, DEFAULT_CITY } = require('../../utils/cities');

var DEFAULT_LAT = 24.4798;
var DEFAULT_LON = 118.0894;
var WIND_DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

function pad2(n) { return String(n).padStart(2, '0'); }

// 设备时区未必是北京时间：统一按 UTC+8 取「今天 / 现在」，与云函数校验口径一致
function bjDateStr(offsetDays) {
  var t = new Date(Date.now() + 8 * 3600 * 1000 - (offsetDays || 0) * 86400000);
  return t.getUTCFullYear() + '-' + pad2(t.getUTCMonth() + 1) + '-' + pad2(t.getUTCDate());
}

function todayStr() {
  return bjDateStr(0);
}

function nowHHMM() {
  var t = new Date(Date.now() + 8 * 3600 * 1000);
  return pad2(t.getUTCHours()) + ':' + pad2(t.getUTCMinutes());
}

function shiftHHMM(hhmm, deltaMin) {
  var hm = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
  if (!hm) return hhmm;
  var total = ((parseInt(hm[1], 10) * 60 + parseInt(hm[2], 10) + deltaMin) % 1440 + 1440) % 1440;
  return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
}

// 北京时间「日期 + 时刻」→ 时间戳（云函数用同一口径校验）
function bjTimestamp(date, hhmm) {
  var dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
  var hm = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
  if (!dm || !hm) return null;
  return Date.UTC(+dm[1], +dm[2] - 1, +dm[3], +hm[1], +hm[2]) - 8 * 3600 * 1000;
}

function windText(deg) {
  if (typeof deg !== 'number' || !isFinite(deg)) return '';
  return WIND_DIRS[Math.round(((deg % 360) + 360) % 360 / 45) % 8] + '风';
}

function avg(list) {
  var valid = list.filter(function(v) { return typeof v === 'number' && isFinite(v); });
  if (!valid.length) return null;
  return valid.reduce(function(a, b) { return a + b; }, 0) / valid.length;
}

Page({
  data: {
    authorized: false,
    isEdit: false,
    isSuperAdmin: false,
    editId: '',
    today: '',
    // 城市：与列表页筛选共用同一套选项，保证取值一致
    cityOptions: CITY_OPTIONS,
    cityIndex: 0,
    saving: false,
    envState: 'idle',       // idle | loading | ready | error | empty
    envError: '',
    envTip: '',
    summary: {},
    chart: {},
    sessionBand: null,
    biteBand: null,
    timeWarn: '',
    timeWarnLevel: '',      // warn | error
    form: {
      date: '',
      city: DEFAULT_CITY,
      placeName: '',
      lat: DEFAULT_LAT,
      lon: DEFAULT_LON,
      sessionStart: '05:30',
      sessionEnd: '09:00',
      biteStart: '',
      biteEnd: '',
      castMin: '',
      species: '',
      count: '',
      maxSize: '',
      maxDistance: '',
      points: '',
      note: '',
      nickname: '',
      authorized: true,
    },
    // 现场图片：一张鱼获、一张环境全景、一张垂钓位置
    images: { catch: '', scene: '', spot: '' },
    imageSlots: [
      { field: 'catch', label: '鱼获图' },
      { field: 'scene', label: '环境全景' },
      { field: 'spot', label: '垂钓位置' },
    ],
    uploadingField: '',
  },

  onLoad: function(options) {
    var that = this;
    // 已落库图片 / 本次新上传图片分开记录，退出或替换时只清理未保存的临时文件
    this._savedImages = [];
    this._uploadedIds = [];
    // 默认时段：结束时间取当前时刻，开始时间往前推 4 小时，避免一进页面就被判定为未来时间
    // 凌晨 0–4 点会跨零点（如 21:30–01:30），此时出钓实际从前一天开始，日期要回退一天
    var endDefault = nowHHMM();
    var startDefault = shiftHHMM(endDefault, -240);
    var crossedMidnight = startDefault > endDefault;
    this.setData({
      today: todayStr(),
      'form.date': crossedMidnight ? bjDateStr(1) : todayStr(),
      'form.sessionStart': startDefault,
      'form.sessionEnd': endDefault,
    });
    this._checkAccess(function() {
      that.setData({ authorized: true });
      if (options && options.id) {
        that._loadDoc(options.id);
      } else {
        wx.setNavigationBarTitle({ title: '录入钓况' });
        that._refreshTimeState();
      }
    });
  },

  _deny: function(message) {
    wx.showModal({
      title: '无权限',
      content: message,
      showCancel: false,
      confirmText: '知道了',
      success: function() {
        wx.navigateBack({
          fail: function() { wx.switchTab({ url: '/pages/fishing-log/fishing-log' }); }
        });
      },
    });
  },

  _checkAccess: function(onAllowed) {
    var that = this;
    wx.cloud.callFunction({ name: 'checkPermission' }).then(function(res) {
      var r = res.result || {};
      var perms = r.permissions || {};
      if (r.isAdmin || perms.canCreateCompetition || perms.canEditCompetition) {
        that.setData({ isSuperAdmin: r.role === 'super_admin' });
        onAllowed();
      } else {
        that._deny('仅管理员可录入钓况实录');
      }
    }).catch(function() {
      that._deny('权限校验失败，请稍后重试');
    });
  },

  // ===== 载入已有记录 =====
  _loadDoc: function(id) {
    var that = this;
    wx.showLoading({ title: '加载中…' });
    wx.cloud.callFunction({ name: 'fishingLog', data: { action: 'detail', id: id } })
      .then(function(res) {
        var result = res.result || {};
        if (!result.success || !result.data) {
          wx.showToast({ title: result.error || '加载失败', icon: 'none' });
          return;
        }
        var doc = result.data;
        var place = doc.place || {};
        var r = doc.result || {};
        var session = doc.session || {};
        var bite = doc.bite_window || {};
        var contributor = doc.contributor || {};
        var nextImages = {
          catch: (doc.images && doc.images.catch) || '',
          scene: (doc.images && doc.images.scene) || '',
          spot: (doc.images && doc.images.spot) || '',
        };
        that._savedImages = [nextImages.catch, nextImages.scene, nextImages.spot].filter(Boolean);

        var editCity = place.city || DEFAULT_CITY;
        var editCityIndex = CITY_OPTIONS.indexOf(editCity);
        if (editCityIndex < 0) {
          editCity = DEFAULT_CITY;
          editCityIndex = 0;
        }
        that.setData({
          isEdit: true,
          editId: id,
          images: nextImages,
          cityIndex: editCityIndex,
          form: {
            date: doc.date || todayStr(),
            city: editCity,
            placeName: place.name || '',
            lat: place.lat != null ? place.lat : DEFAULT_LAT,
            lon: place.lon != null ? place.lon : DEFAULT_LON,
            sessionStart: session.start || '05:30',
            sessionEnd: session.end || '09:00',
            biteStart: bite.start || '',
            biteEnd: bite.end || '',
            castMin: r.cast_min != null ? String(r.cast_min) : '',
            species: r.species || '',
            count: r.count != null ? String(r.count) : '',
            maxSize: r.max_size != null ? String(r.max_size) : '',
            maxDistance: r.max_distance != null ? String(r.max_distance) : '',
            points: (doc.copy_points || []).join('\n'),
            note: doc.note || '',
            nickname: contributor.nickname || '',
            authorized: contributor.authorized !== false,
          },
        });
        wx.setNavigationBarTitle({ title: '编辑钓况' });
        // 已冻结的环境数据直接复用，不重新请求，保证历史记录不漂移
        that._env = doc.environment || null;
        // 记住原始日期与原始环境：超出 7 天窗口时靠它沿用历史快照
        that._originDate = doc.date || '';
        that._originEnv = doc.environment || null;
        that._applyEnv(that._env);
        if (!that._env) that.loadEnv();
        that._refreshTimeState();
      })
      .catch(function(err) {
        console.error('[fishing-log-edit] 加载失败', err);
        wx.showToast({ title: '加载失败', icon: 'error' });
      })
      .finally(function() {
        wx.hideLoading();
      });
  },

  // ===== 输入 =====
  onFieldInput: function(e) {
    var field = e.currentTarget.dataset.field;
    var obj = {};
    obj['form.' + field] = e.detail.value;
    this.setData(obj);
  },

  onDateChange: function(e) {
    var next = e.detail.value;
    var changed = next !== this.data.form.date;
    this.setData({ 'form.date': next });
    this._refreshTimeState();
    // 日期变了，历史潮汐不再对应当天，必须重算；定位/城市/文案等其他编辑沿用历史快照
    if (changed) {
      if (this.data.isEdit) wx.showToast({ title: '日期已变更，重新获取当日潮汐', icon: 'none' });
      this.loadEnv();
    }
  },

  onCityChange: function(e) {
    var idx = Number(e.detail.value);
    this.setData({
      cityIndex: idx,
      'form.city': CITY_OPTIONS[idx],
    });
  },

  onTimeChange: function(e) {
    var field = e.currentTarget.dataset.field;
    var obj = {};
    obj['form.' + field] = e.detail.value;
    this.setData(obj);
    this._refreshTimeState();
    this._refreshBands();
  },

  onPickLocation: function() {
    var that = this;
    wx.chooseLocation({
      success: function(res) {
        that.setData({
          'form.lat': res.latitude,
          'form.lon': res.longitude,
          // 以选点返回的地名更新钓点名称；万一没返回名称才保留原值
          'form.placeName': res.name || that.data.form.placeName || '',
        });
        // 编辑已有钓况：定位可更新，但潮汐沿用已冻结的历史快照，不重算
        if (that.data.isEdit) {
          wx.showToast({ title: '定位已更新，潮汐沿用历史数据', icon: 'none' });
          that._refreshBands();
        } else {
          that.loadEnv();
        }
      },
      fail: function(err) {
        if (err && err.errMsg && err.errMsg.indexOf('cancel') >= 0) return;
        wx.showToast({ title: '选点失败，可手动填写沙滩名', icon: 'none' });
      },
    });
  },

  // ===== 现场图片：压缩 → 上传 → 内容安全检测 → 通过保留 =====
  onChooseImage: async function(e) {
    var field = e.currentTarget.dataset.field;
    if (!field || this.data.uploadingField) return;

    var tempPath = '';
    try {
      var res = await wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        sizeType: ['compressed'],
      });
      var file = res.tempFiles && res.tempFiles[0];
      tempPath = (file && file.tempFilePath) || '';
    } catch (err) {
      return; // 用户取消
    }
    if (!tempPath) return;

    this.setData({ uploadingField: field });
    wx.showLoading({ title: '处理图片…', mask: true });
    var toast = null;
    try {
      // 1. 压缩到检测接口限制以内
      var compressed = await imageUtil.compressImageToLimit(tempPath, imageUtil.MAX_IMAGE_BYTES);
      var size = 0;
      try { size = await imageUtil.getFileSize(compressed); } catch (err) {}
      if (size > imageUtil.MAX_IMAGE_BYTES) {
        toast = { title: '图片过大，请换一张', icon: 'none' };
        return;
      }

      // 2. 上传到云存储（内容检测需要 fileID）
      var extMatch = compressed.match(/\.(png|jpe?g)$/i);
      var ext = extMatch ? extMatch[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
      var cloudPath = 'fishing_logs/' + (this.data.editId || 'new') + '_' + field + '_' + Date.now() + '.' + ext;
      var up = await wx.cloud.uploadFile({ cloudPath: cloudPath, filePath: compressed });
      var fileID = up.fileID;
      this._uploadedIds = (this._uploadedIds || []).concat(fileID);

      // 3. 内容安全检测，不通过立即删除刚上传的文件
      var check = await wx.cloud.callFunction({ name: 'checkImage', data: { fileID: fileID } });
      var r = (check && check.result) || {};
      if (!(r.safe === true && r.checked !== false)) {
        await wx.cloud.deleteFile({ fileList: [fileID] }).catch(function() {});
        this._uploadedIds = (this._uploadedIds || []).filter(function(id) { return id !== fileID; });
        toast = { title: r.errMsg || '图片检测未通过', icon: 'none' };
        return;
      }

      var prev = (this.data.images || {})[field] || '';
      var patch = {};
      patch['images.' + field] = fileID;
      this.setData(patch);
      // 被替换且尚未落库的临时文件直接清掉
      if (prev && (this._savedImages || []).indexOf(prev) < 0) this._cleanupUploaded([prev]);
      toast = { title: '图片已就绪', icon: 'success' };
    } catch (err) {
      console.error('[fishing-log-edit] 图片上传失败', err);
      toast = { title: '图片上传失败', icon: 'error' };
    } finally {
      wx.hideLoading();
      this.setData({ uploadingField: '' });
      if (toast) wx.showToast(toast);
    }
  },

  onPreviewImage: function(e) {
    var fileID = e.currentTarget.dataset.src;
    if (!fileID) return;
    wx.cloud.getTempFileURL({ fileList: [fileID] }).then(function(res) {
      var item = res.fileList && res.fileList[0];
      if (item && item.tempFileURL) wx.previewImage({ urls: [item.tempFileURL] });
    }).catch(function() {});
  },

  onRemoveImage: function(e) {
    var field = e.currentTarget.dataset.field;
    var cur = (this.data.images || {})[field] || '';
    if (!field || !cur) return;
    var patch = {};
    patch['images.' + field] = '';
    this.setData(patch);
    if ((this._savedImages || []).indexOf(cur) < 0) this._cleanupUploaded([cur]);
  },

  _cleanupUploaded: function(list) {
    if (!list || !list.length) return;
    this._uploadedIds = (this._uploadedIds || []).filter(function(id) {
      return list.indexOf(id) < 0;
    });
    wx.cloud.deleteFile({ fileList: list }).catch(function() {});
  },

  onUnload: function() {
    // 未保存的上传文件不留在云存储
    var saved = this._savedImages || [];
    var leftovers = (this._uploadedIds || []).filter(function(id) {
      return saved.indexOf(id) < 0;
    });
    if (leftovers.length) wx.cloud.deleteFile({ fileList: leftovers }).catch(function() {});
  },

  // ===== 拉取当日 24 小时潮汐 / 海况 / 天气 =====
  loadEnv: function() {
    var that = this;
    var form = this.data.form;
    if (!form.date) return;
    this.setData({ envState: 'loading', envError: '', envTip: '' });

    Promise.all([
      wx.cloud.callFunction({ name: 'getMarineData', data: { lat: form.lat, lon: form.lon, tideDays: 7 } }),
      fetchBundle({ lat: form.lat, lon: form.lon, withWeather: false, withAtmos: true, withExtra: false }),
    ]).then(function(res) {
      var marine = (res[0] && res[0].result && res[0].result.data) || null;
      var atmosRes = res[1];
      var atmos = (atmosRes && atmosRes.ok && atmosRes.result && atmosRes.result.data
        && atmosRes.result.data.atmos) || null;

      if (!marine || !Array.isArray(marine.allDays) || !marine.allDays.length) {
        that.setData({ envState: 'error', envError: '海况数据获取失败，请重试' });
        return;
      }

      var annotated = tideUtils.annotateDayTideTypes(marine.allDays);
      var day = null;
      for (var i = 0; i < annotated.length; i++) {
        if (annotated[i].date === form.date) { day = annotated[i]; break; }
      }
      if (!day || !day.hourly || !day.hourly.length) {
        // 编辑已有记录：超出窗口时潮汐保持历史快照，不因重新获取失败而丢失
        if (that.data.isEdit) {
          var frozen = that._originEnv || that._env || null;
          if (frozen && frozen.hourly && frozen.hourly.length) {
            that._env = frozen;
            that.setData({
              envState: 'ready',
              envError: '',
              envTip: '该日期已超出 7 天窗口，潮汐沿用历史快照',
            });
          } else {
            that.setData({
              envState: 'ready',
              envError: '',
              envTip: '该日期超出 7 天窗口，无潮汐数据可沿用',
            });
          }
          that._applyEnv(that._env);
          that._refreshTimeState();
          return;
        }
        that.setData({
          envState: 'empty',
          envError: '',
          envTip: '该日期不在数据窗口内（仅支持近 7 天），无法自动获取当日潮汐与天气',
        });
        that._env = null;
        that._applyEnv(null);
        return;
      }

      var atmosHourly = (atmos && atmos.byDay && atmos.byDay[form.date]) || [];
      var hourly = day.hourly.map(function(h, idx) {
        var a = atmosHourly[idx] || {};
        return {
          time: h.timeStr,
          tide: h.tideLevel,
          wave: h.waveHeight,
          swell: h.swellHeight,
          waterTemp: h.sst,
          current: h.currentSpeed,
          windSpeed: a.windSpeed != null ? a.windSpeed : null,
          windDir: a.windDir != null ? a.windDir : null,
          airTemp: a.tempAir != null ? a.tempAir : null,
          precip: a.precip != null ? a.precip : null,
        };
      });

      var sun = sunUtil.sunTimes(new Date(form.date + 'T12:00:00'), form.lat, form.lon);
      that._env = {
        tideType: day.tideTypeLabel || '',
        tideSource: day.tideSource || 'model',
        weatherSource: atmos ? 'open-meteo' : '',
        sun: sun || { sunrise: '', sunset: '' },
        extremes: (day.extremes || []).map(function(e) {
          return { type: e.type, time: e.timeStr, level: e.level };
        }),
        hourly: hourly,
      };
      that._applyEnv(that._env);
    }).catch(function(err) {
      console.error('[fishing-log-edit] 环境数据加载失败', err);
      that.setData({ envState: 'error', envError: '数据加载失败，请重试' });
    });
  },

  _applyEnv: function(env) {
    if (!env) {
      this.setData({ envState: this.data.envState === 'loading' ? 'empty' : this.data.envState, chart: {}, summary: {} });
      return;
    }
    var chart = chartUtil.buildDayChart(env);
    var hourly = env.hourly || [];
    var waves = hourly.map(function(h) { return h.wave; });
    var temps = hourly.map(function(h) { return h.waterTemp; });
    var winds = hourly.map(function(h) { return h.windSpeed; });
    var dirs = hourly.map(function(h) { return h.windDir; });
    var dirCount = {};
    dirs.forEach(function(d) {
      var k = windText(d);
      if (k) dirCount[k] = (dirCount[k] || 0) + 1;
    });
    var dominant = '';
    var maxCount = 0;
    Object.keys(dirCount).forEach(function(k) {
      if (dirCount[k] > maxCount) { maxCount = dirCount[k]; dominant = k; }
    });
    var waveMax = waves.filter(function(v) { return typeof v === 'number'; });
    var windAvg = avg(winds);
    var sun = env.sun || {};

    this.setData({
      envState: 'ready',
      envError: '',
      chart: chart,
      summary: {
        tideType: env.tideType || '--',
        waveMax: waveMax.length ? Math.max.apply(null, waveMax).toFixed(1) : '--',
        waterTemp: avg(temps) != null ? avg(temps).toFixed(1) : '--',
        windText: dominant ? dominant + (windAvg != null ? ' ' + windAvg.toFixed(1) + 'm/s' : '') : '--',
        sunText: (sun.sunrise || '--:--') + ' / ' + (sun.sunset || '--:--'),
      },
    });
    this._refreshBands();
  },

  _refreshBands: function() {
    var form = this.data.form;
    this.setData({
      sessionBand: chartUtil.bandOf(form.sessionStart, form.sessionEnd),
      biteBand: (form.biteStart && form.biteEnd) ? chartUtil.bandOf(form.biteStart, form.biteEnd) : null,
    });
  },

  // ===== 24 小时时效提示 =====
  _refreshTimeState: function() {
    var form = this.data.form;
    var endMs = bjTimestamp(form.date, form.sessionEnd);
    var startMs = bjTimestamp(form.date, form.sessionStart);
    // 跨零点时段（如 22:00–01:00）按次日结束计算
    var crossedMidnight = endMs != null && startMs != null && endMs <= startMs;
    if (crossedMidnight) endMs += 24 * 3600 * 1000;
    this._refreshBands();
    if (endMs == null) {
      this.setData({ timeWarn: '请填写有效的出钓时段', timeWarnLevel: 'error' });
      return;
    }
    var now = Date.now();
    var ago = now - endMs;
    if (ago < -5 * 60 * 1000) {
      this.setData({
        timeWarn: (crossedMidnight
          ? '出钓时间不能晚于当前时间（时段跨零点时，日期请填出钓开始那天）'
          : '出钓时间不能晚于当前时间') + '，当前北京时间 ' + nowHHMM(),
        timeWarnLevel: 'error',
      });
      this._timeBlocked = true;
      return;
    }
    this._timeBlocked = false;
    if (ago > 7 * 24 * 3600 * 1000) {
      // 编辑已有记录：超出窗口就不再重算潮汐，继续保存其他信息的修改
      if (this.data.isEdit) {
        this.setData({
          timeWarn: '超出 7 天数据窗口，潮汐保持历史快照不重算，可继续保存',
          timeWarnLevel: 'warn',
        });
        this._timeBlocked = false;
        this._late = false;
        return;
      }
      this.setData({ timeWarn: '已超出 7 天数据窗口，潮汐与天气无法回溯', timeWarnLevel: 'error' });
      this._timeBlocked = true;
      return;
    }
    if (ago > 24 * 3600 * 1000) {
      this.setData({
        timeWarn: this.data.isSuperAdmin
          ? '已超过 24 小时，将标记为「补录」，前台单独标注'
          : '已超过 24 小时，仅超级管理员可补录',
        timeWarnLevel: this.data.isSuperAdmin ? 'warn' : 'error',
      });
      this._late = true;
      return;
    }
    this._late = false;
    var left = Math.max(0, 24 * 60 - Math.round(ago / 60000));
    this.setData({
      timeWarn: '距录入时限还剩 ' + Math.floor(left / 60) + ' 小时 ' + (left % 60) + ' 分',
      timeWarnLevel: '',
    });
  },

  // ===== 保存 =====
  onSaveDraft: function() { this._save(false); },
  onPublish: function() { this._save(true); },

  _save: function(publish) {
    var that = this;
    if (this.data.saving) return;

    var form = this.data.form;
    if (!form.placeName.trim()) {
      wx.showToast({ title: '请填写钓点名称', icon: 'none' });
      return;
    }
    if (!form.species.trim()) {
      wx.showToast({ title: '请填写鱼种', icon: 'none' });
      return;
    }
    if (this._timeBlocked) {
      wx.showToast({ title: this.data.timeWarn, icon: 'none' });
      return;
    }
    if (this._late && !this.data.isSuperAdmin) {
      wx.showToast({ title: '超过 24 小时，仅超级管理员可补录', icon: 'none' });
      return;
    }
    // 新增记录必须有潮汐；编辑历史记录允许无潮汐，保存时沿用原快照
    if (!this.data.isEdit && (!this._env || !this._env.hourly || !this._env.hourly.length)) {
      wx.showToast({ title: '缺少当日潮汐与天气，请先获取数据', icon: 'none' });
      return;
    }
    if (publish && !this.data.isSuperAdmin) {
      wx.showToast({ title: '仅超级管理员可发布', icon: 'none' });
      return;
    }

    var record = {
      date: form.date,
      place: {
        city: form.city.trim(),
        name: form.placeName.trim(),
        lat: form.lat,
        lon: form.lon,
      },
      session: { start: form.sessionStart, end: form.sessionEnd },
      bite_window: { start: form.biteStart, end: form.biteEnd },
      environment: this._env,
      result: {
        species: form.species.trim(),
        count: form.count,
        max_size: form.maxSize,
        cast_min: form.castMin,
        max_distance: form.maxDistance,
      },
      copy_points: String(form.points || '').split('\n').map(function(s) {
        return s.trim();
      }).filter(Boolean),
      note: form.note.trim(),
      images: {
        catch: this.data.images.catch || '',
        scene: this.data.images.scene || '',
        spot: this.data.images.spot || '',
      },
      contributor: {
        nickname: form.nickname.trim(),
        authorized: !!form.authorized,
      },
    };

    this.setData({ saving: true });
    wx.showLoading({ title: publish ? '发布中…' : '保存中…' });

    wx.cloud.callFunction({
      name: 'fishingLog',
      data: {
        action: 'save',
        id: this.data.editId || undefined,
        publish: publish,
        record: record,
      },
    }).then(function(res) {
      var result = res.result || {};
      if (!result.success) {
        wx.showToast({ title: result.error || '保存失败', icon: 'none' });
        return;
      }
      // 已落库的图片不再作为临时文件清理
      that._savedImages = [
        that.data.images.catch, that.data.images.scene, that.data.images.spot,
      ].filter(Boolean);
      that._uploadedIds = [];
      wx.showToast({ title: publish ? '已发布' : '已保存', icon: 'success' });
      setTimeout(function() {
        if (that.data.isEdit) {
          wx.navigateBack();
        } else {
          wx.redirectTo({ url: '/pages/fishing-log/fishing-log-detail?id=' + result.id });
        }
      }, 800);
    }).catch(function(err) {
      console.error('[fishing-log-edit] 保存失败', err);
      wx.showToast({ title: '保存失败，请重试', icon: 'error' });
    }).finally(function() {
      wx.hideLoading();
      that.setData({ saving: false });
    });
  },

  onRemove: function() {
    var that = this;
    if (!this.data.isEdit) return;
    wx.showModal({
      title: '删除钓况',
      content: '删除后无法恢复，确定删除这条钓况吗？',
      confirmText: '删除',
      confirmColor: '#e85555',
      success: function(r) {
        if (!r.confirm) return;
        wx.cloud.callFunction({
          name: 'fishingLog',
          data: { action: 'remove', id: that.data.editId },
        }).then(function(res) {
          var result = res.result || {};
          if (!result.success) {
            wx.showToast({ title: result.error || '删除失败', icon: 'none' });
            return;
          }
          wx.showToast({ title: '已删除', icon: 'success' });
          setTimeout(function() { wx.navigateBack(); }, 600);
        }).catch(function() {
          wx.showToast({ title: '删除失败', icon: 'error' });
        });
      },
    });
  },
});
