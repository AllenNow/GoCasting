// pages/competition/competition-detail.js — 比赛详情 & 榜单
const app = getApp();
const {
  MAX_IMAGE_BYTES,
  getFileSize,
  compressImageToLimit,
} = require('../../utils/image');
const pullRefresh = require('../../utils/pullRefresh');
const { isSinglePageMode, isSinglePageError } = require('../../utils/singlePage');
const contentLike = require('../../utils/contentLike');

const STATUS_MAP = {
  upcoming: { label: '即将开始', color: '#4a90d9' },
  ongoing:  { label: '进行中',   color: '#1a7f5a' },
  finished: { label: '已结束',   color: '#999999' },
};

const MEDAL = ['🥇', '🥈', '🥉'];

function todayStr() {
  var d = new Date();
  var m = String(d.getMonth() + 1).padStart(2, '0');
  var day = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + m + '-' + day;
}

// 根据起止日期推导状态；结束时间缺失时沿用后台手选状态
function deriveStatus(start, end, fallback) {
  var t = todayStr();
  if (start && t < start) return 'upcoming';
  if (end) return t > end ? 'finished' : 'ongoing';
  if (start && fallback === 'upcoming') return 'ongoing';
  return fallback || 'ongoing';
}

function formatPeriod(start, end) {
  if (!start) return '时间待定';
  if (!end || end === start) return start;
  return start + ' ~ ' + end;
}

function daysBetween(from, to) {
  var a = new Date(from + 'T00:00:00');
  var b = new Date(to + 'T00:00:00');
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return null;
  return Math.round((b - a) / 86400000);
}

// 与列表页一致的时间紧迫感文案
function timeHint(status, start, end) {
  var t = todayStr();
  if (status === 'ongoing' && end) {
    var left = daysBetween(t, end);
    if (left == null || left < 0) return '';
    if (left === 0) return '今天结束';
    if (left === 1) return '明天结束';
    return '还剩 ' + left + ' 天';
  }
  if (status === 'upcoming' && start) {
    var wait = daysBetween(t, start);
    if (wait == null || wait < 0) return '';
    if (wait === 0) return '今天开始';
    if (wait === 1) return '明天开始';
    return wait + ' 天后开始';
  }
  return '';
}

// 只保留可稳定加载的图片地址；本地临时路径（wxfile://、http://tmp/…）重进页面后必然失效
function normalizePhoto(v) {
  if (!v) return '';
  v = String(v);
  if (v.indexOf('cloud://') === 0) return v;
  if (/^https:\/\//i.test(v)) return v;
  return '';
}

// 图片预览字段：编辑面板用 _display 承载临时链接，表单仍保存原始 cloud:// fileID
var PHOTO_DISPLAY_KEYS = {
  catch_photo_url: 'catchPhotoDisplay',
  spot_photo1_url: 'spotPhoto1Display',
  spot_photo2_url: 'spotPhoto2Display',
};

Page({
  data: {
    pullVisible: false,
    pullState: 'idle',
    pullOffset: 0,
    pullOpacity: 0,
    pullText: '',
    competition: null,
    fixedSpecies: '',
    top3: [],
    rest: [],
    myEntry: null,   // 与当前用户匹配上的榜单记录
    topCount: 0,     // 榜单「顶」数量
    topped: false,
    topBusy: false,
    claimList: [],   // 待审核的认领申请（管理员）
    claimLoading: false,
    loading: true,
    singlePage: false,
    isAdmin: false,
    canEdit: false,
    canDelete: false,
    canAssign: false,
    isCreator: false,
    isSuperAdmin: false,
    showEntryPanel: false,
    editingEntryId: null,
    // 详情查看面板
    showDetailPanel: false,
    // 数据纠错反馈
    showFeedbackPanel: false,
    feedbackEntry: null,
    feedbackReason: '',
    feedbackText: '',
    feedbackSubmitting: false,
    feedbackReasons: [
      { value: 'wrong_length', label: '长度/重量有误' },
      { value: 'wrong_player', label: '钓手信息有误' },
      { value: 'wrong_photo', label: '鱼获图不对' },
      { value: 'duplicate', label: '重复记录' },
      { value: 'other', label: '其他问题' },
    ],
    detailEntry: null,
    saving: false,
    entryForm: {
      player_name: '',
      best_species: '',
      length_cm: '',
      total_weight_g: '',
      spot: '',
      note: '',
      photo_url: '',
      catch_photo_url: '',
      spot_photo1_url: '',
      spot_photo2_url: '',
      catch_date: '',
      catch_time: '',
      tide_direction: '',
      tide_score: '',
      tide_type: '',
      spot_lat: '',
      spot_lon: '',
    },
    photoTempPath: '',
    // 三张图片的临时路径
    catchPhotoTemp: '',
    spotPhoto1Temp: '',
    spotPhoto2Temp: '',
    // 编辑面板图片预览地址（cloud:// 转临时链接或本地临时路径）
    catchPhotoDisplay: '',
    spotPhoto1Display: '',
    spotPhoto2Display: '',
    // 潮水选择
    tideDirectionOptions: [
      { label: '涨潮', value: 'rising' },
      { label: '退潮', value: 'falling' },
    ],
    tideTypeOptions: [
      { label: '大潮', value: 'big' },
      { label: '中潮', value: 'medium' },
      { label: '小潮', value: 'small' },
    ],
    tideScoreOptions: [1,2,3,4,5,6,7,8,9,10],
    // 审核面板
    showReviewPanel: false,
    pendingList: [],
    reviewLoading: false,
    lastDeleted: null,
    showUndoBar: false,
    highlightEntryId: '',
    TIDE_DIRECTION_MAP: { rising: '涨潮', falling: '退潮' },
    TIDE_TYPE_MAP: { big: '大潮', medium: '中潮', small: '小潮' },
  },

  onLoad: function(options) {
    // 单页模式（未打开过小程序的用户点开分享卡片）：云开发不可用，直接展示引导
    if (isSinglePageMode()) {
      this.setData({ singlePage: true, loading: false });
      return;
    }
    var id = options.id;
    if (!id) {
      wx.showToast({ title: '参数错误', icon: 'error' });
      wx.navigateBack();
      return;
    }
    this._id = id;
    // 从「某个名次」的分享卡片进入时，定位并高亮这一条记录
    this._focusEntryId = options.entry || '';
    // 榜单所有人可转发，用于拉新
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    this.loadCompetition(id);
  },

  onShow: function() {
    if (!this._id) return;
    this.checkCompetitionPermission();
    // 从编辑页返回时静默刷新，避免停留在旧数据
    if (this._shownOnce) this.loadCompetition(this._id, true);
    this._shownOnce = true;
  },

  // 自定义下拉刷新（原生指示器已在 json 中关闭）
  onPageScroll: function(e) { pullRefresh.onPageScroll(this, e); },
  onPullTouchStart: function(e) {
    // 面板打开时手势属于面板内部滚动，不接管
    if (this.data.showEntryPanel || this.data.showDetailPanel || this.data.showReviewPanel || this.data.showFeedbackPanel) return;
    pullRefresh.onTouchStart(this, e);
  },
  onPullTouchMove: function(e) { pullRefresh.onTouchMove(this, e); },
  onPullTouchEnd: function() { pullRefresh.onTouchEnd(this, this.onPullDownRefresh); },

  onPullDownRefresh: function() {
    if (!this._id) return Promise.resolve();
    return Promise.resolve(this.loadCompetition(this._id, true));
  },

  checkCompetitionPermission: function() {
    var that = this;
    wx.cloud.callFunction({
      name: 'updateCompetition',
      data: {
        action: 'checkPermission',
        competitionId: this._id
      }
    }).then(function(res) {
      if (res.result && res.result.success) {
        that.setData({
          canEdit: res.result.canEdit,
          canDelete: res.result.canDelete,
          canAssign: res.result.canAssign,
          isCreator: res.result.isCreator,
          isSuperAdmin: res.result.isSuperAdmin,
          isAdmin: res.result.canEdit
        });
        wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
      }
    }).catch(function(err) {
      console.error('checkCompetitionPermission error:', err);
    });
  },

  loadCompetition: function(id, silent) {
    var that = this;
    if (!silent) this.setData({ loading: true });
    
    var db = app.globalData.db;
    // 先取当前用户的认领关系：approved 才算「我的记录」，优先于昵称匹配
    var claimsPromise = wx.cloud.callFunction({
      name: 'updateCompetition',
      data: { action: 'getMyClaims', competitionId: id },
    }).then(function(r) {
      return (r && r.result && r.result.success) ? (r.result.list || []) : [];
    }).catch(function() { return []; });

    return claimsPromise.then(function(claimRows) {
    var claimMap = {};
    (claimRows || []).forEach(function(c) { claimMap[c.entry_id] = c.status; });

    return db.collection('competitions').doc(id).get().then(function(res) {
      var competition = res.data;
      var competitionName = competition.name || '';
      var speciesText = (competition.target_species || '') + ' ' + competitionName;
      var fixedSpecies = '';
      if (/沙尖之王|沙尖鱼|梭子鱼|沙梭|金梭鱼|kisu/i.test(speciesText)) {
        fixedSpecies = '沙尖鱼';
      } else if (/黄鳍鲷|黄刺鱼|大黄/.test(speciesText)) {
        fixedSpecies = '黄鳍鲷';
      }
      wx.setNavigationBarTitle({ title: competition.name });

      var entries = (competition.entries || []).filter(function(e) { return !e.deleted; });
      // 当前用户昵称：榜单记录由管理员录入，按「钓友昵称」与微信昵称匹配出「我的成绩」
      var info = app.globalData.userInfo || wx.getStorageSync('userInfo') || {};
      var myName = String(info.nickName || info.nickname || '').trim();
      var sorted = entries.sort(function(a, b) {
        var lenA = a.length_cm || 0;
        var lenB = b.length_cm || 0;
        if (lenB !== lenA) return lenB - lenA;
        return (b.total_weight_g || 0) - (a.total_weight_g || 0);
      }).map(function(e, i) {
        return {
          id: e.id,
          player_name: e.player_name,
          best_species: e.best_species,
          length_cm: e.length_cm,
          total_weight_g: e.total_weight_g,
          spot: e.spot,
          note: e.note,
          photo_url: normalizePhoto(e.catch_photo_url || e.photo_url),
          catch_photo_url: normalizePhoto(e.catch_photo_url || e.photo_url),
          spot_photo1_url: normalizePhoto(e.spot_photo1_url),
          spot_photo2_url: normalizePhoto(e.spot_photo2_url),
          catch_date: e.catch_date,
          catch_time: e.catch_time,
          catchTimeDisplay: (function() {
            if (e.catch_date && e.catch_time) return e.catch_date + ' ' + e.catch_time;
            if (e.catch_date) return e.catch_date;
            if (e.catch_time) return e.catch_time;
            return '';
          })(),
          tide_direction: e.tide_direction,
          tide_score: e.tide_score,
          tide_type: e.tide_type,
          spot_lat: e.spot_lat,
          spot_lon: e.spot_lon,
          rank: i + 1,
          medal: i < 3 ? MEDAL[i] : String(i + 1),
          lengthDisplay: e.length_cm ? e.length_cm + ' cm' : '—',
          weightDisplay: e.total_weight_g
            ? (e.total_weight_g >= 1000 ? (e.total_weight_g / 1000).toFixed(2) + ' kg' : e.total_weight_g + ' g')
            : '待定',
          tideDisplay: (function() {
            var parts = [];
            if (e.tide_direction) parts.push(e.tide_direction === 'rising' ? '涨' : '退');
            if (e.tide_score) parts.push(e.tide_score + '分');
            if (e.tide_type) parts.push(e.tide_type === 'big' ? '大潮' : (e.tide_type === 'medium' ? '中潮' : '小潮'));
            return parts.join('·');
          })(),
          isTop3: i < 3,
          claimStatus: claimMap[e.id] || '',
          // 认领通过（openid 绑定）优先；未认领时退回昵称匹配
          isMe: claimMap[e.id] === 'approved'
            || (!claimMap[e.id] && !!myName && String(e.player_name || '').trim() === myName),
          like_count: 0,
          liked: false,
          likeBusy: false,
        };
      });

      // 我的成绩卡：名次 + 与上一名的差距（同长度视为并列）
      var myIdx = -1;
      for (var mi = 0; mi < sorted.length; mi++) {
        if (sorted[mi].isMe) { myIdx = mi; break; }
      }
      var myEntry = null;
      if (myIdx >= 0) {
        var mine = sorted[myIdx];
        var gapText = '暂列第一';
        if (myIdx > 0) {
          var prev = sorted[myIdx - 1];
          var diff = (prev.length_cm || 0) - (mine.length_cm || 0);
          gapText = diff > 0 ? '距上一名 ' + diff.toFixed(1) + ' cm' : '与上一名并列';
        }
        myEntry = {
          id: mine.id,
          rank: mine.rank,
          lengthDisplay: mine.lengthDisplay,
          weightDisplay: mine.weightDisplay,
          gapText: gapText,
        };
      }

      competition.entries = sorted;
      var startDate = competition.start_date || competition.date || '';
      var endDate = competition.end_date || '';
      competition.startDate = startDate;
      competition.endDate = endDate;
      competition.periodText = formatPeriod(startDate, endDate);
      competition.derivedStatus = deriveStatus(startDate, endDate, competition.status);
      competition.timeHint = timeHint(competition.derivedStatus, startDate, endDate);
      var statusInfo = STATUS_MAP[competition.derivedStatus] || {};
      competition.statusLabel = statusInfo.label || competition.status;
      competition.statusColor = statusInfo.color || '#999';

      that.setData({
        competition: competition,
        fixedSpecies: fixedSpecies,
        top3: sorted.slice(0, 3),
        rest: sorted.slice(3),
        myEntry: myEntry,
        loading: false,
      });

      that._focusEntry();

      that._attachPhotoTempUrls(sorted);

      that.checkCompetitionPermission();
      that._loadEntryLikes(sorted);
      that._loadTopState();
    }).catch(function(err) {
      // 单页模式下取不到云端数据，转为「前往小程序」引导而非报错
      if (isSinglePageError(err)) {
        that.setData({ singlePage: true, loading: false });
        return;
      }
      console.error('加载比赛详情失败', err);
      if (!silent) wx.showToast({ title: '加载失败', icon: 'error' });
      that.setData({ loading: false });
    });
    });
  },

  // ===== 榜单「顶」：针对整个榜单，不影响比赛名次 =====
  _loadTopState: function() {
    if (!this._id || this.data.singlePage) return;
    var that = this;
    var cid = this._id;
    contentLike.fetchOverview({ targetType: 'competition', targetIds: [cid] }).then(function(res) {
      if (!res || that._id !== cid) return;
      that.setData({
        topCount: Math.max(0, Number((res.counts || {})[cid]) || 0),
        topped: (res.likedIds || []).indexOf(cid) >= 0,
      });
    });
  },

  onTopTap: function(e) {
    if (this.data.topBusy || !this._id) return;
    var desired = !!(e.detail && e.detail.liked);
    var prevTopped = !!this.data.topped;
    var prevCount = Math.max(0, Number(this.data.topCount) || 0);
    if (prevTopped === desired) return;
    var optCount = Math.max(0, prevCount + (desired ? 1 : -1));
    var that = this;
    this.setData({ topped: desired, topCount: optCount, topBusy: true });
    contentLike.setLike({ targetType: 'competition', targetId: this._id, liked: desired }).then(function(res) {
      that.setData({
        topped: !!res.liked,
        topCount: Math.max(0, Number(res.likeCount) || 0),
        topBusy: false,
      });
    }).catch(function(err) {
      that.setData({ topped: prevTopped, topCount: prevCount, topBusy: false });
      wx.showToast({ title: (err && err.message) || '操作失败，请重试', icon: 'none' });
    });
  },

  openTopAdmin: function() {
    if (!this._id || !this.data.isSuperAdmin) return;
    wx.navigateTo({
      url: '/pages/admin/like-target?targetType=competition&targetId=' + encodeURIComponent(this._id),
    });
  },

  // ===== 榜单成绩点赞（排名仍按比赛规则，不读取点赞数）=====
  _applyEntryLikePatch: function(id, patch) {
    var comp = this.data.competition;
    if (!comp || !comp.entries) return;
    var entries = comp.entries.map(function(e) {
      return e.id === id ? Object.assign({}, e, patch) : e;
    });
    var dataPatch = {
      competition: Object.assign({}, comp, { entries: entries }),
      top3: entries.slice(0, 3),
      rest: entries.slice(3),
    };
    if (this.data.detailEntry && this.data.detailEntry.id === id) {
      dataPatch.detailEntry = Object.assign({}, this.data.detailEntry, patch);
    }
    this.setData(dataPatch);
  },

  _loadEntryLikes: function(entries) {
    if (!entries || !entries.length || this.data.singlePage) return;
    var that = this;
    var cid = this._id;
    var ids = entries.map(function(e) { return e.id; });
    contentLike.fetchOverview({
      targetType: 'competition_entry',
      competitionId: cid,
      targetIds: ids,
    }).then(function(res) {
      if (!res || that._id !== cid) return;
      var counts = res.counts || {};
      var likedMap = {};
      (res.likedIds || []).forEach(function(id) { likedMap[id] = true; });
      var comp = that.data.competition;
      if (!comp || !comp.entries) return;
      var patched = comp.entries.map(function(e) {
        return Object.assign({}, e, {
          like_count: Math.max(0, Number(counts[e.id]) || 0),
          liked: !!likedMap[e.id],
        });
      });
      var patch = {
        competition: Object.assign({}, comp, { entries: patched }),
        top3: patched.slice(0, 3),
        rest: patched.slice(3),
      };
      if (that.data.detailEntry) {
        var curId = that.data.detailEntry.id;
        for (var i = 0; i < patched.length; i++) {
          if (patched[i].id === curId) {
            patch.detailEntry = Object.assign({}, that.data.detailEntry, {
              like_count: patched[i].like_count,
              liked: patched[i].liked,
            });
            break;
          }
        }
      }
      that.setData(patch);
    });
  },

  _toggleEntryLike: function(id, desired) {
    var comp = this.data.competition;
    if (!comp || !comp.entries) return;
    var entry = null;
    for (var i = 0; i < comp.entries.length; i++) {
      if (comp.entries[i].id === id) { entry = comp.entries[i]; break; }
    }
    if (!entry || entry.likeBusy) return;
    var prevLiked = !!entry.liked;
    var prevCount = Math.max(0, Number(entry.like_count) || 0);
    if (prevLiked === !!desired) return;
    var optCount = Math.max(0, prevCount + (desired ? 1 : -1));
    this._applyEntryLikePatch(id, { liked: !!desired, like_count: optCount, likeBusy: true });
    var that = this;
    contentLike.setLike({
      targetType: 'competition_entry',
      competitionId: this._id,
      entryId: id,
      liked: !!desired,
    }).then(function(res) {
      that._applyEntryLikePatch(id, {
        liked: !!res.liked,
        like_count: Math.max(0, Number(res.likeCount) || 0),
        likeBusy: false,
      });
    }).catch(function(err) {
      that._applyEntryLikePatch(id, {
        liked: prevLiked,
        like_count: prevCount,
        likeBusy: false,
      });
      wx.showToast({ title: (err && err.message) || '操作失败，请重试', icon: 'none' });
    });
  },

  onEntryLike: function(e) {
    var id = (e.detail && e.detail.id)
      || (e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.id : '');
    if (!id) return;
    this._toggleEntryLike(id, !!(e.detail && e.detail.liked));
  },

  onDetailLike: function(e) {
    var entry = this.data.detailEntry;
    if (!entry) return;
    this._toggleEntryLike(entry.id, !!(e.detail && e.detail.liked));
  },

  openEntryLikeAdmin: function() {
    var entry = this.data.detailEntry;
    if (!entry || !this._id || !this.data.isSuperAdmin) return;
    wx.navigateTo({
      url: '/pages/admin/like-target?targetType=competition_entry&competitionId='
        + encodeURIComponent(this._id) + '&entryId=' + encodeURIComponent(entry.id),
    });
  },

  // 批量把 cloud:// fileID 转成可稳定展示的临时 URL（仅内存缓存，不回写数据库）
  _attachPhotoTempUrls: function(entries) {
    var that = this;
    // 每次加载重置：拿不到新链接时，分享卡片宁可不带图，也不用过期链接
    that._photoTs = 0;
    var ids = [];
    (entries || []).forEach(function(e) {
      ['catch_photo_url', 'spot_photo1_url', 'spot_photo2_url'].forEach(function(k) {
        if (e[k] && String(e[k]).indexOf('cloud://') === 0) ids.push(e[k]);
      });
    });
    if (!ids.length) return;
    var uniq = Array.from(new Set(ids));
    // getTempFileURL 单次最多 50 个 fileID，分批请求
    var batches = [];
    for (var s = 0; s < uniq.length; s += 50) batches.push(uniq.slice(s, s + 50));
    Promise.all(batches.map(function(batch) {
      return wx.cloud.getTempFileURL({ fileList: batch }).then(function(res) {
        return res.fileList || [];
      }).catch(function() { return []; });
    })).then(function(list) {
      var map = {};
      list.forEach(function(fileList) {
        fileList.forEach(function(f) {
          if (f.status === 0 && f.tempFileURL) map[f.fileID] = f.tempFileURL;
        });
      });
      var patch = {};
      entries.forEach(function(e, i) {
        var base = i < 3 ? 'top3[' + i + ']' : 'rest[' + (i - 3) + ']';
        ['catch_photo_url', 'spot_photo1_url', 'spot_photo2_url'].forEach(function(k) {
          var url = map[e[k]];
          // 分享卡片与 <image> 只认 https，cloud:// 一律不落地成展示地址
          if (!e[k] || !url || !/^https:\/\//i.test(url)) return;
          patch[base + '.' + k + '_display'] = url;
          // 榜单列表按 competition.entries 渲染，打开详情面板也取自这里，需同步
          patch['competition.entries[' + i + '].' + k + '_display'] = url;
        });
      });
      if (Object.keys(patch).length) {
        that.setData(patch);
        that._photoTs = Date.now();
      }
    }).catch(function(err) {
      console.warn('鱼获图临时链接获取失败', err);
    });
  },

  editCompetition: function() {
    if (!this.data.canEdit) {
      wx.showToast({ title: '仅管理员可编辑榜单', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/admin/competition-edit?id=' + this._id });
  },

  deleteCompetition: function() {
    var that = this;
    if (!this.data.canDelete) {
      wx.showToast({ title: '无权限删除榜单', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '删除榜单',
      content: '确定删除这个榜单？所有成绩将一并删除，不可恢复。',
      confirmColor: '#e85555',
      success: function(res) {
        if (!res.confirm) return;
        wx.cloud.callFunction({
          name: 'updateCompetition',
          data: { action: 'delete', competitionId: that._id },
        }).then(function(result) {
          if (result.result && result.result.success) {
            wx.showToast({ title: '已删除', icon: 'success' });
            setTimeout(function() { wx.navigateBack(); }, 1000);
          } else {
            wx.showToast({ title: (result.result && result.result.error) || '删除失败', icon: 'none' });
          }
        }).catch(function() {
          wx.showToast({ title: '删除失败', icon: 'error' });
        });
      },
    });
  },

  openAddEntry: function() {
    if (!this.data.canEdit) {
      wx.showToast({ title: '仅管理员可添加记录', icon: 'none' });
      return;
    }
    this.setData({
      showEntryPanel: true,
      editingEntryId: null,
      catchPhotoTemp: '',
      spotPhoto1Temp: '',
      spotPhoto2Temp: '',
      catchPhotoDisplay: '',
      spotPhoto1Display: '',
      spotPhoto2Display: '',
      entryForm: this._emptyForm(),
    });
  },

  _emptyForm: function() {
    return {
      player_name: '', best_species: this.data.fixedSpecies || '', length_cm: '', total_weight_g: '',
      spot: '', note: '', photo_url: '',
      catch_photo_url: '', spot_photo1_url: '', spot_photo2_url: '',
      catch_date: '', catch_time: '', tide_direction: '', tide_score: '', tide_type: '',
      spot_lat: '', spot_lon: '',
    };
  },

  openEditEntry: function(e) {
    if (!this.data.canEdit) {
      wx.showToast({ title: '仅管理员可编辑记录', icon: 'none' });
      return;
    }
    var id = e.currentTarget.dataset.id;
    var entries = this.data.competition.entries || [];
    var entry = null;
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].id === id) { entry = entries[i]; break; }
    }
    if (!entry) return;
    this.setData({
      showEntryPanel: true,
      editingEntryId: id,
      catchPhotoTemp: '',
      spotPhoto1Temp: '',
      spotPhoto2Temp: '',
      entryForm: {
        player_name: entry.player_name || '',
        best_species: entry.best_species || '',
        length_cm: entry.length_cm ? String(entry.length_cm) : '',
        total_weight_g: entry.total_weight_g ? String(entry.total_weight_g) : '',
        spot: entry.spot || '',
        note: entry.note || '',
        photo_url: entry.catch_photo_url || entry.photo_url || '',
        catch_photo_url: entry.catch_photo_url || entry.photo_url || '',
        spot_photo1_url: entry.spot_photo1_url || '',
        spot_photo2_url: entry.spot_photo2_url || '',
        catch_date: entry.catch_date || '',
        catch_time: entry.catch_time || '',
        tide_direction: entry.tide_direction || '',
        tide_score: entry.tide_score ? String(entry.tide_score) : '',
        tide_type: entry.tide_type || '',
        spot_lat: entry.spot_lat ? String(entry.spot_lat) : '',
        spot_lon: entry.spot_lon ? String(entry.spot_lon) : '',
      },
    });
    this._attachEntryFormPhotoUrls(entry);
  },

  // 编辑面板里的图片同样不能直接依赖 cloud:// 渲染，统一换成可展示地址
  _attachEntryFormPhotoUrls: function(entry) {
    var that = this;
    Object.keys(PHOTO_DISPLAY_KEYS).forEach(function(k) {
      var displayKey = PHOTO_DISPLAY_KEYS[k];
      var raw = that.data.entryForm[k];
      if (!raw) {
        var clear = {};
        clear[displayKey] = '';
        that.setData(clear);
        return;
      }
      // 列表阶段已换取过临时链接，直接复用
      var cached = entry && entry[k + '_display'];
      var init = {};
      init[displayKey] = cached || (raw.indexOf('cloud://') === 0 ? '' : raw);
      that.setData(init);
      if (cached || raw.indexOf('cloud://') !== 0) return;
      that._resolvePhotoUrl(raw).then(function(url) {
        if (!url) return;
        var patch = {};
        patch[displayKey] = url;
        that.setData(patch);
      });
    });
  },

  // 单个图片地址转可展示链接（cloud:// → 临时 URL）
  _resolvePhotoUrl: function(url) {
    if (!url) return Promise.resolve('');
    var s = String(url);
    if (s.indexOf('cloud://') !== 0) return Promise.resolve(s);
    return wx.cloud.getTempFileURL({ fileList: [s] }).then(function(res) {
      var f = (res.fileList || [])[0];
      if (!f || f.status !== 0 || !f.tempFileURL) return '';
      return /^https:\/\//i.test(f.tempFileURL) ? f.tempFileURL : '';
    }).catch(function(err) {
      console.warn('图片临时链接获取失败', err);
      return '';
    });
  },

  closeEntryPanel: function() {
    this.setData({ showEntryPanel: false });
  },

  stopPropagation: function() {},

  // 选择图片：type = 'catch' | 'spot1' | 'spot2'
  choosePhoto: function(e) {
    var that = this;
    var type = e.currentTarget.dataset.type;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: function(res) {
        var tempPath = res.tempFiles[0].tempFilePath;

        wx.showLoading({ title: '处理图片中…' });
        compressImageToLimit(tempPath).then(function(compressed) {
          return getFileSize(compressed).then(function(size) {
            wx.hideLoading();
            if (size > MAX_IMAGE_BYTES) {
              wx.showToast({ title: '图片超过 1MB，请更换', icon: 'none' });
              return;
            }
            that._setPhoto(type, compressed);
          });
        }).catch(function(err) {
          wx.hideLoading();
          console.error('图片处理失败:', err);
          wx.showToast({ title: '图片处理失败，请重试', icon: 'none' });
        });
      },
    });
  },

  _setPhoto: function(type, path) {
    var obj = {};
    if (type === 'catch') {
      obj['catchPhotoTemp'] = path;
      obj['entryForm.catch_photo_url'] = path;
      obj['catchPhotoDisplay'] = path;
    } else if (type === 'spot1') {
      obj['spotPhoto1Temp'] = path;
      obj['entryForm.spot_photo1_url'] = path;
      obj['spotPhoto1Display'] = path;
    } else if (type === 'spot2') {
      obj['spotPhoto2Temp'] = path;
      obj['entryForm.spot_photo2_url'] = path;
      obj['spotPhoto2Display'] = path;
    }
    this.setData(obj);
  },

  removePhoto: function(e) {
    var type = e.currentTarget.dataset.type;
    var obj = {};
    if (type === 'catch') {
      obj['catchPhotoTemp'] = '';
      obj['entryForm.catch_photo_url'] = '';
      obj['catchPhotoDisplay'] = '';
    } else if (type === 'spot1') {
      obj['spotPhoto1Temp'] = '';
      obj['entryForm.spot_photo1_url'] = '';
      obj['spotPhoto1Display'] = '';
    } else if (type === 'spot2') {
      obj['spotPhoto2Temp'] = '';
      obj['entryForm.spot_photo2_url'] = '';
      obj['spotPhoto2Display'] = '';
    }
    this.setData(obj);
  },

  // 上传单张图片到云存储；失败必须 reject，避免把失败静默存成 null
  _uploadOne: function(tempPath) {
    return new Promise(function(resolve, reject) {
      if (!tempPath) { resolve(''); return; }
      // 已经是云文件或外部链接，直接复用，避免重复上传
      if (tempPath.indexOf('cloud://') === 0 || /^https:\/\//i.test(tempPath)) { resolve(tempPath); return; }
      var parts = tempPath.split('.');
      var ext = (parts[parts.length - 1] || 'jpg').split('?')[0];
      if (!/^[a-zA-Z0-9]{2,5}$/.test(ext)) ext = 'jpg';
      var cloudPath = 'leaderboard_photos/' + Date.now() + '_' + Math.random().toString(36).slice(2) + '.' + ext;
      wx.cloud.uploadFile({
        cloudPath: cloudPath,
        filePath: tempPath,
      }).then(function(res) {
        if (!res || !res.fileID) {
          reject(new Error('uploadFile 未返回 fileID'));
          return;
        }
        resolve(res.fileID);
      }).catch(function(err) {
        console.error('图片上传失败', err);
        reject(err);
      });
    });
  },

  // 上传所有图片，返回 {catch_photo_url, spot_photo1_url, spot_photo2_url}
  uploadAllPhotos: function() {
    var that = this;
    that._uploadedFileIds = [];
    function upload(path) {
      return that._uploadOne(path).catch(function(err) {
        var e = err || new Error('图片上传失败');
        e.uploadFailed = true;
        throw e;
      }).then(function(url) {
        // 记录本次新上传的文件，后续检测不通过或保存失败时清理
        if (url && url.indexOf('cloud://') === 0 && path.indexOf('cloud://') !== 0) {
          that._uploadedFileIds.push(url);
        }
        return url;
      });
    }
    return Promise.all([
      upload(this.data.catchPhotoTemp || this.data.entryForm.catch_photo_url),
      upload(this.data.spotPhoto1Temp || this.data.entryForm.spot_photo1_url),
      upload(this.data.spotPhoto2Temp || this.data.entryForm.spot_photo2_url),
    ]).then(function(urls) {
      return {
        catch_photo_url: urls[0] || '',
        spot_photo1_url: urls[1] || '',
        spot_photo2_url: urls[2] || '',
      };
    }).catch(function(err) {
      // 部分图片上传失败时，已上传的也要清掉，避免云存储残留
      return that._cleanupUploaded().then(function() { return Promise.reject(err); });
    });
  },

  // 删除本次新上传、但未通过检测的图片
  _cleanupUploaded: function() {
    var ids = this._uploadedFileIds || [];
    this._uploadedFileIds = [];
    if (!ids.length) return Promise.resolve();
    return wx.cloud.deleteFile({ fileList: ids }).catch(function() {});
  },

  // 管理员录入榜单时选择钓获位置
  chooseLocation: function() {
    var that = this;
    wx.chooseLocation({
      success: function(res) {
        that.setData({
          'entryForm.spot': res.name || res.address || '',
          'entryForm.spot_lat': String(res.latitude),
          'entryForm.spot_lon': String(res.longitude),
        });
      },
      fail: function(err) {
        if (err.errMsg && err.errMsg.indexOf('cancel') === -1) {
          wx.showToast({ title: '请授权位置权限', icon: 'none' });
        }
      }
    });
  },

  onTideDirectionChange: function(e) {
    var idx = Number(e.detail.value);
    var val = this.data.tideDirectionOptions[idx] ? this.data.tideDirectionOptions[idx].value : '';
    this.setData({ 'entryForm.tide_direction': val });
  },
  onTideTypeChange: function(e) {
    var idx = Number(e.detail.value);
    var val = this.data.tideTypeOptions[idx] ? this.data.tideTypeOptions[idx].value : '';
    this.setData({ 'entryForm.tide_type': val });
  },
  onTideScoreChange: function(e) {
    var idx = Number(e.detail.value);
    var val = this.data.tideScoreOptions[idx] ? this.data.tideScoreOptions[idx] : '';
    this.setData({ 'entryForm.tide_score': String(val) });
  },
  onCatchDateChange: function(e) {
    this.setData({ 'entryForm.catch_date': e.detail.value });
  },
  onCatchTimeChange: function(e) {
    this.setData({ 'entryForm.catch_time': e.detail.value });
  },

  previewImage: function(e) {
    var url = e.currentTarget.dataset.url;
    if (url) wx.previewImage({ urls: [url], current: url });
  },

  onEntryInput: function(e) {
    var field = e.currentTarget.dataset.field;
    var obj = {};
    obj['entryForm.' + field] = e.detail.value;
    this.setData(obj);
  },

  // 文本内容安全检测（昵称/鱼种/钓点/备注等）
  _checkTextSafe: function(content) {
    return new Promise(function(resolve) {
      if (!content || !content.trim()) { resolve({ safe: true }); return; }
      wx.cloud.callFunction({
        name: 'checkText',
        data: { content: content },
      }).then(function(res) {
        var r = res.result || {};
        var checked = r.checked !== false;
        resolve({ safe: r.safe === true && checked, retry: r.retry === true || !checked });
      }).catch(function() {
        resolve({ safe: false, retry: true }); // 严格先审后存
      });
    });
  },

  // 单张图片安全检测（仅检测云存储图片）
  _checkImageSafe: function(fileID) {
    return new Promise(function(resolve) {
      if (!fileID || fileID.indexOf('cloud://') !== 0) { resolve({ safe: true }); return; }
      wx.cloud.callFunction({
        name: 'checkImage',
        data: { fileID: fileID },
      }).then(function(res) {
        var r = res.result || {};
        var checked = r.checked !== false;
        resolve({
          safe: r.safe === true && checked,
          retry: r.retry === true || !checked,
          tooLarge: r.tooLarge === true,
        });
      }).catch(function() {
        resolve({ safe: false, retry: true });
      });
    });
  },

  // 检测所有上传图片，返回首个未通过的结果
  _checkAllImages: function(photos) {
    var that = this;
    var urls = [photos.catch_photo_url, photos.spot_photo1_url, photos.spot_photo2_url];
    return Promise.all(urls.map(function(u) { return that._checkImageSafe(u); }))
      .then(function(results) {
        return results.find(function(r) { return !r.safe; }) || { safe: true };
      });
  },

  saveEntry: function() {
    if (this.data.saving) return;
    if (!this.data.canEdit) {
      wx.showToast({ title: '仅管理员可保存记录', icon: 'none' });
      return;
    }
    var that = this;
    var entryForm = this.data.entryForm;
    var editingEntryId = this.data.editingEntryId;

    if (!entryForm.player_name.trim()) {
      wx.showToast({ title: '请输入钓友昵称', icon: 'none' });
      return;
    }
    // 渔获尺寸图必填
    if (!entryForm.catch_photo_url && !entryForm.photo_url) {
      wx.showToast({ title: '请上传渔获尺寸图', icon: 'none' });
      return;
    }

    this.setData({ saving: true });
    wx.showLoading({ title: '内容安全检测…' });

    // 1. 文字内容安全检测
    var textToCheck = [entryForm.player_name, entryForm.best_species, entryForm.spot, entryForm.note].join(' ');
    this._checkTextSafe(textToCheck).then(function(textResult) {
      if (!textResult.safe) {
        wx.hideLoading();
        that.setData({ saving: false });
        wx.showToast({
          title: textResult.retry ? '检测服务暂不可用，请稍后重试' : '文字含违规信息，请修改',
          icon: 'none',
        });
        return Promise.reject({ handled: true });
      }
      // 2. 上传图片：仅当本次真的选了本地新图；已有图片直接复用，不重复上传
      var hasNewLocal = !!(that.data.catchPhotoTemp || that.data.spotPhoto1Temp || that.data.spotPhoto2Temp);
      if (!hasNewLocal) {
        return {
          reused: true,
          catch_photo_url: entryForm.catch_photo_url || '',
          spot_photo1_url: entryForm.spot_photo1_url || '',
          spot_photo2_url: entryForm.spot_photo2_url || '',
        };
      }
      wx.showLoading({ title: '上传图片…' });
      return that.uploadAllPhotos();
    }).then(function(photos) {
      // 上传结果必须是云文件或已托管的外部链接，否则入库后无法展示
      var catchUrl = photos.catch_photo_url || '';
      var validUrl = catchUrl.indexOf('cloud://') === 0 || /^https:\/\//i.test(catchUrl);
      if (!validUrl) {
        wx.hideLoading();
        that.setData({ saving: false });
        wx.showToast({ title: '图片上传失败，请重试', icon: 'none' });
        return Promise.reject({ handled: true });
      }
      // 3. 图片内容安全检测：复用的已有图片初次上传时已检测过，无需重复检测
      if (photos.reused) return photos;
      return that._checkAllImages(photos).then(function(imgResult) {
        if (!imgResult.safe) {
          // 未通过检测的图片不能留在云存储
          return that._cleanupUploaded().then(function() {
            wx.hideLoading();
            that.setData({ saving: false });
            var tip = '图片含违规内容，请更换';
            if (imgResult.tooLarge) tip = '图片超过 1MB，请更换';
            else if (imgResult.retry) tip = '检测服务暂不可用，请稍后重试';
            wx.showToast({ title: tip, icon: 'none' });
            return Promise.reject({ handled: true });
          });
        }
        return photos;
      });
    }).then(function(photos) {
      wx.showLoading({ title: '保存中…' });
      var entry = {
        player_name: entryForm.player_name.trim(),
        best_species: (that.data.fixedSpecies || entryForm.best_species).trim(),
        length_cm: entryForm.length_cm ? Number(entryForm.length_cm) : null,
        total_weight_g: entryForm.total_weight_g ? Number(entryForm.total_weight_g) : null,
        spot: entryForm.spot.trim(),
        note: entryForm.note.trim(),
        catch_photo_url: photos.catch_photo_url,
        spot_photo1_url: photos.spot_photo1_url,
        spot_photo2_url: photos.spot_photo2_url,
        catch_date: entryForm.catch_date || null,
        catch_time: entryForm.catch_time || null,
        tide_direction: entryForm.tide_direction || null,
        tide_score: entryForm.tide_score ? Number(entryForm.tide_score) : null,
        tide_type: entryForm.tide_type || null,
        spot_lat: entryForm.spot_lat ? Number(entryForm.spot_lat) : null,
        spot_lon: entryForm.spot_lon ? Number(entryForm.spot_lon) : null,
      };

      return wx.cloud.callFunction({
        name: 'updateCompetition',
        data: {
          action: editingEntryId ? 'updateEntry' : 'addEntry',
          competitionId: that._id,
          entry: entry,
          entryId: editingEntryId,
        },
      });
    }).then(function(res) {
      wx.hideLoading();
      that.setData({ saving: false });
      if (res.result.success) {
        wx.showToast({ title: res.result.message || '保存成功', icon: 'success' });
        that.setData({
          showEntryPanel: false,
          catchPhotoTemp: '',
          spotPhoto1Temp: '',
          spotPhoto2Temp: '',
          catchPhotoDisplay: '',
          spotPhoto1Display: '',
          spotPhoto2Display: '',
        });
        that.loadCompetition(that._id);
      } else {
        wx.showToast({ title: res.result.error || '保存失败', icon: 'none' });
      }
    }).catch(function(err) {
      wx.hideLoading();
      that.setData({ saving: false });
      if (err && err.handled) return; // 检测不通过已提示
      console.error('保存失败', err);
      wx.showToast({
        title: err && err.uploadFailed ? '图片上传失败，请重试' : '保存失败，请重试',
        icon: 'none',
      });
    });
  },

  // ===== 查看详情面板（所有用户）=====
  openEntryDetail: function(e) {
    var that = this;
    var id = e.currentTarget.dataset.id;
    var entries = this.data.competition.entries || [];
    var entry = null;
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].id === id) { entry = entries[i]; break; }
    }
    if (!entry) return;

    // 仅展示文字信息，不展示坐标与地图
    var detailEntry = Object.assign({}, entry);
    this.setData({
      showDetailPanel: true,
      detailEntry: detailEntry,
    });

    // 列表阶段的批量换链失败时，这里按条兜底再换一次
    Object.keys(PHOTO_DISPLAY_KEYS).forEach(function(k) {
      if (!detailEntry[k] || detailEntry[k + '_display']) return;
      that._resolvePhotoUrl(detailEntry[k]).then(function(url) {
        if (!url) return;
        var patch = {};
        patch['detailEntry.' + k + '_display'] = url;
        that.setData(patch);
      });
    });
  },

  closeDetailPanel: function() {
    this.setData({ showDetailPanel: false, detailEntry: null });
  },

  // ── 数据纠错反馈 ──────────────────────────────────────
  openFeedbackPanel: function() {
    var entry = this.data.detailEntry;
    if (!entry) return;
    this.setData({
      showFeedbackPanel: true,
      feedbackEntry: entry,
      feedbackReason: '',
      feedbackText: '',
      feedbackSubmitting: false,
    });
  },

  closeFeedbackPanel: function() {
    if (this.data.feedbackSubmitting) return;
    this.setData({ showFeedbackPanel: false });
  },

  onPickFeedbackReason: function(e) {
    this.setData({ feedbackReason: e.currentTarget.dataset.value });
  },

  onFeedbackInput: function(e) {
    this.setData({ feedbackText: e.detail.value });
  },

  submitFeedback: function() {
    var that = this;
    if (this.data.feedbackSubmitting) return;

    var reason = this.data.feedbackReason;
    if (!reason) {
      wx.showToast({ title: '请选择问题类型', icon: 'none' });
      return;
    }

    var entry = this.data.feedbackEntry || {};
    var competition = this.data.competition || {};

    this.setData({ feedbackSubmitting: true });
    wx.showLoading({ title: '提交中', mask: true });

    wx.cloud.callFunction({
      name: 'competitionFeedback',
      data: {
        action: 'submit',
        competitionId: this._id,
        competitionName: competition.name || '',
        entryId: entry.id,
        entryPlayerName: entry.player_name || '',
        entryLengthCm: entry.length_cm,
        reasonType: reason,
        reasonText: this.data.feedbackText,
      },
    }).then(function(res) {
      var r = (res && res.result) || {};
      wx.hideLoading();
      that.setData({ feedbackSubmitting: false });
      if (!r.success) {
        wx.showToast({ title: r.error || '提交失败', icon: 'none' });
        return;
      }
      that.setData({ showFeedbackPanel: false });
      wx.showToast({ title: r.duplicate ? '已反馈过，等待处理' : '已提交，感谢反馈', icon: 'success' });
    }).catch(function(err) {
      console.error('提交反馈失败', err);
      wx.hideLoading();
      that.setData({ feedbackSubmitting: false });
      wx.showToast({ title: '提交失败，请重试', icon: 'none' });
    });
  },

  // 从详情面板进入编辑（管理员）
  editFromDetail: function() {
    var entry = this.data.detailEntry;
    if (!entry) return;
    this.setData({ showDetailPanel: false });
    this.openEditEntry({ currentTarget: { dataset: { id: entry.id } } });
  },

  // 从详情面板删除（管理员）
  deleteFromDetail: function() {
    var entry = this.data.detailEntry;
    if (!entry) return;
    this.setData({ showDetailPanel: false });
    this.deleteEntry({ currentTarget: { dataset: { id: entry.id } } });
  },

  deleteEntry: function(e) {
    var that = this;
    if (!this.data.canEdit) {
      wx.showToast({ title: '仅管理员可删除记录', icon: 'none' });
      return;
    }
    var id = e.currentTarget.dataset.id;
    var entries = this.data.competition.entries || [];
    var entry = null;
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].id === id) {
        entry = entries[i];
        break;
      }
    }
    
    var playerName = entry ? entry.player_name : '';
    wx.showModal({
      title: '删除记录',
      content: '确定删除 ' + playerName + ' 的记录吗？',
      confirmColor: '#e85555',
      success: function(res) {
        if (!res.confirm) return;
        wx.cloud.callFunction({
          name: 'updateCompetition',
          data: {
            action: 'deleteEntry',
            competitionId: that._id,
            entryId: id,
          },
        }).then(function(result) {
          if (result.result.success) {
            that.setData({
              lastDeleted: Object.assign({}, entry, { competitionId: that._id }),
              showUndoBar: true,
            });
            clearTimeout(that._undoTimer);
            that._undoTimer = setTimeout(function() {
              that.setData({ showUndoBar: false, lastDeleted: null });
            }, 5000);
            that.loadCompetition(that._id);
          } else {
            wx.showToast({ title: result.result.error || '删除失败', icon: 'error' });
          }
        }).catch(function() {
          wx.showToast({ title: '删除失败', icon: 'error' });
        });
      },
    });
  },

  // ===== 管理员审核面板 =====
  // 认领「这条记录是我」：提交后等管理员确认，确认后 openid 与记录绑定
  claimEntry: function() {
    var that = this;
    var entry = this.data.detailEntry;
    if (!entry) return;
    if (entry.claimStatus === 'pending') {
      wx.showToast({ title: '已提交，等待管理员确认', icon: 'none' });
      return;
    }
    var info = app.globalData.userInfo || wx.getStorageSync('userInfo') || {};
    var nickname = String(info.nickName || info.nickname || '').trim();
    wx.showModal({
      title: '认领这条记录',
      content: '确认「' + entry.player_name + ' · ' + entry.lengthDisplay + '」是你本人的成绩？提交后需管理员确认。',
      confirmText: '提交认领',
      success: function(res) {
        if (!res.confirm) return;
        wx.showLoading({ title: '提交中…' });
        wx.cloud.callFunction({
          name: 'updateCompetition',
          data: { action: 'claimEntry', competitionId: that._id, entryId: entry.id, nickname: nickname },
        }).then(function(r) {
          wx.hideLoading();
          var rr = (r && r.result) || {};
          if (!rr.success) {
            wx.showToast({ title: rr.error || '提交失败', icon: 'none', duration: 2500 });
            return;
          }
          wx.showToast({
            title: rr.duplicated && rr.status === 'approved' ? '你已经认领过了' : '已提交，等待确认',
            icon: 'none',
          });
          that.closeDetailPanel();
          that.loadCompetition(that._id, true);
        }).catch(function(err) {
          console.error('claimEntry 失败', err);
          wx.hideLoading();
          wx.showToast({ title: '提交失败', icon: 'none' });
        });
      }
    });
  },

  openReviewPanel: function() {
    this.setData({ showReviewPanel: true, pendingList: [], claimList: [] });
    this.loadPendingEntries();
    this.loadPendingClaims();
  },
  closeReviewPanel: function() { this.setData({ showReviewPanel: false }); },

  // 待审核的「这条是我」认领申请
  loadPendingClaims: function() {
    var that = this;
    this.setData({ claimLoading: true });
    wx.cloud.callFunction({
      name: 'updateCompetition',
      data: { action: 'getPendingClaims', competitionId: this._id },
    }).then(function(res) {
      var r = (res && res.result) || {};
      that.setData({
        claimLoading: false,
        claimList: r.success ? (r.list || []) : [],
      });
    }).catch(function() { that.setData({ claimLoading: false, claimList: [] }); });
  },

  approveClaim: function(e) {
    var that = this;
    var id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '确认认领',
      content: '确认该记录属于此用户？确认后他的详情页会显示「我的成绩」。',
      success: function(res) {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中…' });
        wx.cloud.callFunction({
          name: 'updateCompetition',
          data: { action: 'reviewClaim', competitionId: that._id, claimId: id, approved: true },
        }).then(function(r) {
          wx.hideLoading();
          var rr = (r && r.result) || {};
          if (rr.success) {
            wx.showToast({ title: '已确认', icon: 'success' });
            that.loadPendingClaims();
          } else {
            wx.showToast({ title: rr.error || '操作失败', icon: 'none' });
          }
        }).catch(function() { wx.hideLoading(); wx.showToast({ title: '操作失败', icon: 'none' }); });
      }
    });
  },

  rejectClaim: function(e) {
    var that = this;
    var id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '拒绝认领',
      editable: true,
      placeholderText: '请输入原因（可选）',
      success: function(res) {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中…' });
        wx.cloud.callFunction({
          name: 'updateCompetition',
          data: { action: 'reviewClaim', competitionId: that._id, claimId: id, approved: false, reason: res.content || '' },
        }).then(function(r) {
          wx.hideLoading();
          var rr = (r && r.result) || {};
          if (rr.success) {
            wx.showToast({ title: '已拒绝', icon: 'none' });
            that.loadPendingClaims();
          } else {
            wx.showToast({ title: rr.error || '操作失败', icon: 'none' });
          }
        }).catch(function() { wx.hideLoading(); wx.showToast({ title: '操作失败', icon: 'none' }); });
      }
    });
  },

  loadPendingEntries: function() {
    var that = this;
    this.setData({ reviewLoading: true });
    wx.cloud.callFunction({
      name: 'submissionService',
      data: { action: 'getPendingEntries', competitionId: this._id },
    }).then(function(res) {
      that.setData({ reviewLoading: false });
      if (res.result.success) {
        var list = (res.result.list || []).map(function(item) {
          var e = item.entry || {};
          return {
            _id: item._id, status: item.status, rejection_reason: item.rejection_reason,
            player_name: e.player_name, best_species: e.best_species,
            length_cm: e.length_cm, total_weight_g: e.total_weight_g,
            spot: e.spot, note: e.note,
            catch_photo_url: e.catch_photo_url || e.photo_url,
            spot_photo1_url: e.spot_photo1_url, spot_photo2_url: e.spot_photo2_url,
            catch_time: e.catch_time, tide_direction: e.tide_direction,
            tide_score: e.tide_score, tide_type: e.tide_type,
            spot_lat: e.spot_lat, spot_lon: e.spot_lon,
            submitted_at: item.submitted_at,
          };
        });
        that.setData({ pendingList: list });
      }
    }).catch(function() { that.setData({ reviewLoading: false }); });
  },

  approveEntry: function(e) {
    var that = this;
    var id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '审核通过', content: '确认通过该上报记录并加入榜单？',
      success: function(res) {
        if (!res.confirm) return;
        wx.showLoading({ title: '审核中…' });
        wx.cloud.callFunction({
          name: 'submissionService',
          data: { action: 'reviewEntry', competitionId: that._id, pendingId: id, approved: true },
        }).then(function(r) {
          wx.hideLoading();
          if (r.result.success) {
            wx.showToast({ title: '已通过', icon: 'success' });
            that.loadPendingEntries();
            that.loadCompetition(that._id);
          } else {
            wx.showToast({ title: r.result.error || '操作失败', icon: 'none' });
          }
        }).catch(function() { wx.hideLoading(); wx.showToast({ title: '操作失败', icon: 'error' }); });
      }
    });
  },

  rejectEntry: function(e) {
    var that = this;
    var id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '拒绝上报', editable: true, placeholderText: '请输入拒绝原因（可选）',
      success: function(res) {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中…' });
        wx.cloud.callFunction({
          name: 'submissionService',
          data: { action: 'reviewEntry', competitionId: that._id, pendingId: id, approved: false, reason: res.content || '不符合要求' },
        }).then(function(r) {
          wx.hideLoading();
          if (r.result.success) { wx.showToast({ title: '已拒绝', icon: 'success' }); that.loadPendingEntries(); }
          else { wx.showToast({ title: r.result.error || '操作失败', icon: 'none' }); }
        }).catch(function() { wx.hideLoading(); wx.showToast({ title: '操作失败', icon: 'error' }); });
      }
    });
  },

  manageAdmins: function() {
    if (!this.data.canAssign) {
      wx.showToast({ title: '无权限管理', icon: 'none' });
      return;
    }

    var that = this;
    wx.showLoading({ title: '加载中…' });
    wx.cloud.callFunction({
      name: 'updateCompetition',
      data: {
        action: 'getAdmins',
        competitionId: this._id
      }
    }).then(function(res) {
      wx.hideLoading();
      if (res.result && res.result.success) {
        var admins = res.result.admins || [];
        var creatorNote = res.result.creatorNote || '创建者';
        
        var content = '创建者：' + creatorNote + '\n';
        if (admins.length > 0) {
          content += '\n已授权管理员：\n';
          for (var i = 0; i < admins.length; i++) {
            content += (i + 1) + '. ' + admins[i].note + '\n';
          }
        } else {
          content += '\n暂无其他管理员';
        }

        wx.showModal({
          title: '榜单权限管理',
          content: content,
          confirmText: '添加管理员',
          cancelText: '关闭',
          success: function(modalRes) {
            if (modalRes.confirm) {
              that.addCompetitionAdmin();
            }
          }
        });
      } else {
        var errMsg = (res.result && res.result.error) ? res.result.error : '加载失败';
        wx.showToast({ title: errMsg, icon: 'none' });
      }
    }).catch(function(err) {
      wx.hideLoading();
      console.error('manageAdmins error:', err);
      wx.showToast({ title: '加载失败', icon: 'none' });
    });
  },

  addCompetitionAdmin: function() {
    var that = this;
    wx.showModal({
      title: '添加管理员',
      editable: true,
      placeholderText: '请输入用户的 OpenID',
      success: function(res) {
        if (!res.confirm || !res.content) return;
        
        var targetOpenid = res.content.trim();
        if (!targetOpenid) {
          wx.showToast({ title: '请输入有效的 OpenID', icon: 'none' });
          return;
        }

        wx.showLoading({ title: '授权中…' });
        wx.cloud.callFunction({
          name: 'updateCompetition',
          data: {
            action: 'assignAdmin',
            competitionId: that._id,
            targetOpenid: targetOpenid
          }
        }).then(function(result) {
          wx.hideLoading();
          if (result.result && result.result.success) {
            wx.showToast({ title: '授权成功', icon: 'success' });
          } else {
            var errMsg = (result.result && result.result.error) ? result.result.error : '授权失败';
            wx.showToast({ title: errMsg, icon: 'none' });
          }
        }).catch(function() {
          wx.hideLoading();
          wx.showToast({ title: '授权失败', icon: 'none' });
        });
      }
    });
  },

  undoDelete: function() {
    var that = this;
    var lastDeleted = this.data.lastDeleted;
    if (!lastDeleted) return;

    wx.showLoading({ title: '恢复中…' });
    // 软删除恢复：调用 restoreEntry 取消 deleted 标记
    wx.cloud.callFunction({
      name: 'updateCompetition',
      data: {
        action: 'restoreEntry',
        competitionId: lastDeleted.competitionId,
        entryId: lastDeleted.id,
      },
    }).then(function(res) {
      wx.hideLoading();
      if (res.result.success) {
        wx.showToast({ title: '已恢复', icon: 'success' });
        that.setData({ showUndoBar: false, lastDeleted: null });
        clearTimeout(that._undoTimer);
        that.loadCompetition(that._id);
      } else {
        wx.showToast({ title: res.result.error || '恢复失败', icon: 'error' });
      }
    }).catch(function() {
      wx.hideLoading();
      wx.showToast({ title: '恢复失败', icon: 'error' });
    });
  },

  dismissUndoBar: function() {
    this.setData({ showUndoBar: false, lastDeleted: null });
    clearTimeout(this._undoTimer);
  },

  exportImage: function() {
    var that = this;
    var competition = this.data.competition;
    if (!competition) return;

    var total = (competition.entries || []).length;
    if (total === 0) {
      wx.showToast({ title: '暂无榜单数据', icon: 'none' });
      return;
    }

    wx.showModal({
      title: '导出条数',
      editable: true,
      placeholderText: '留空则导出全部（共' + total + '条）',
      success: function(res) {
        if (!res.confirm) return;
        var input = (res.content || '').trim();
        var limit = total;
        if (input) {
          var num = parseInt(input, 10);
          if (!num || num <= 0) {
            wx.showToast({ title: '请输入有效条数', icon: 'none' });
            return;
          }
          limit = Math.min(num, total);
        }
        that._renderExportImage(limit);
      },
    });
  },

  _renderExportImage: function(limit) {
    var that = this;
    var competition = this.data.competition;
    if (!competition) return;

    wx.showLoading({ title: '生成图片…', mask: true });

    var entries = (competition.entries || []).slice(0, limit);
    var entryCount = entries.length;
    var W = 750;
    var headerH = 160;
    var rowH = 60;
    var footerH = 80;
    var H = headerH + entryCount * rowH + footerH;

    wx.createSelectorQuery()
      .select('#exportCanvas')
      .fields({ node: true, size: true })
      .exec(function(res) {
        if (!res[0] || !res[0].node) {
          wx.hideLoading();
          wx.showToast({ title: '生成失败', icon: 'error' });
          return;
        }

        var canvas = res[0].node;
        var ctx = canvas.getContext('2d');
        var dpr = wx.getSystemInfoSync().pixelRatio;
        canvas.width = W * dpr;
        canvas.height = H * dpr;
        ctx.scale(dpr, dpr);

        ctx.fillStyle = '#f4f6f4';
        ctx.fillRect(0, 0, W, H);

        var grad = ctx.createLinearGradient(0, 0, W, headerH);
        grad.addColorStop(0, '#1a7f5a');
        grad.addColorStop(1, '#0d5c42');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, headerH);

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 36px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(competition.name, W / 2, 60);

        ctx.font = '24px sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.8)';
        var subtitle = (competition.periodText || competition.date || '') + ' · ' + (competition.location || '');
        ctx.fillText(subtitle, W / 2, 100);

        ctx.font = '20px sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.6)';
        ctx.fillText('排名规则：长度优先，长度相同按重量', W / 2, 135);

        ctx.textAlign = 'left';
        var startY = headerH + 20;

        for (var i = 0; i < entries.length; i++) {
          var entry = entries[i];
          var y = startY + i * rowH;

          ctx.fillStyle = (i % 2 === 0) ? '#ffffff' : '#f9f9f9';
          ctx.fillRect(20, y, W - 40, rowH - 4);

          if (i < 3) {
            ctx.fillStyle = (i === 0) ? '#fff8e6' : ((i === 1) ? '#f5f5f5' : '#fff5ee');
            ctx.fillRect(20, y, W - 40, rowH - 4);
          }

          ctx.fillStyle = (i < 3) ? '#d4a000' : '#666666';
          ctx.font = (i < 3) ? 'bold 28px sans-serif' : '26px sans-serif';
          var medal = (i === 0) ? '🥇' : ((i === 1) ? '🥈' : ((i === 2) ? '🥉' : String(i + 1)));
          ctx.fillText(medal, 40, y + 38);

          ctx.fillStyle = '#1a1a1a';
          ctx.font = (i < 3) ? 'bold 26px sans-serif' : '26px sans-serif';
          ctx.fillText(entry.player_name || '—', 100, y + 38);

          ctx.fillStyle = '#999999';
          ctx.font = '20px sans-serif';
          var metaArr = [];
          if (entry.best_species) metaArr.push(entry.best_species);
          if (entry.spot) metaArr.push(entry.spot);
          ctx.fillText(metaArr.join(' · '), 280, y + 38);

          ctx.textAlign = 'right';
          ctx.fillStyle = '#1a7f5a';
          ctx.font = 'bold 26px sans-serif';
          var lengthStr = entry.length_cm ? (entry.length_cm + ' cm') : '—';
          ctx.fillText(lengthStr, W - 140, y + 32);

          ctx.fillStyle = '#999999';
          ctx.font = '20px sans-serif';
          var weightStr = entry.total_weight_g 
            ? (entry.total_weight_g >= 1000 ? ((entry.total_weight_g / 1000).toFixed(1) + 'kg') : (entry.total_weight_g + 'g'))
            : '待定';
          ctx.fillText(weightStr, W - 40, y + 32);

          ctx.textAlign = 'left';
        }

        ctx.textAlign = 'center';
        ctx.fillStyle = '#999999';
        ctx.font = '22px sans-serif';
        ctx.fillText('沙滩远投助手', W / 2, H - 30);

        wx.canvasToTempFilePath({
          canvas: canvas,
          fileType: 'png',
          quality: 1,
          success: function(r) {
            wx.hideLoading();
            var tempPath = r.tempFilePath;
            wx.showActionSheet({
              itemList: ['保存到相册', '分享给好友'],
              success: function(actionRes) {
                if (actionRes.tapIndex === 0) {
                  wx.saveImageToPhotosAlbum({
                    filePath: tempPath,
                    success: function() { wx.showToast({ title: '已保存到相册', icon: 'success' }); },
                    fail: function() {
                      wx.showModal({
                        title: '需要相册权限',
                        content: '请在设置中允许“保存到相册”。',
                        confirmText: '去设置',
                        success: function(m) { if (m.confirm) wx.openSetting(); },
                      });
                    },
                  });
                } else if (actionRes.tapIndex === 1) {
                  wx.shareFileMessage({
                    filePath: tempPath,
                    fileName: competition.name + '_榜单.png',
                    fail: function() { wx.previewImage({ urls: [tempPath] }); },
                  });
                }
              },
            });
          },
          fail: function() {
            wx.hideLoading();
            wx.showToast({ title: '生成失败', icon: 'error' });
          },
        });
      });
  },

  // 阻止名次上的分享按钮把点击冒泡到列表行（否则会同时打开详情）
  noop: function() {},

  // 按 id 取列表中的记录（含已解析出的 https 图片地址）
  _entryById: function(id) {
    var entries = (this.data.competition && this.data.competition.entries) || [];
    for (var i = 0; i < entries.length; i++) {
      if (String(entries[i].id) === String(id)) return entries[i];
    }
    return null;
  },

  // 定位到分享卡片带来的名次：高亮 + 滚动到可视区
  _focusEntry: function() {
    var id = this._focusEntryId;
    if (!id) return;
    var entry = this._entryById(id);
    if (!entry) return;
    this.setData({ highlightEntryId: entry.id });
    setTimeout(function() {
      wx.createSelectorQuery()
        .select('#entry-' + id)
        .boundingClientRect(function(rect) {
          if (rect) wx.pageScrollTo({ scrollTop: Math.max(0, rect.top - 120), duration: 300 });
        })
        .exec();
    }, 400);
  },

  // 分享卡片图：取第一条真正有图的记录；临时链接有效期约 2 小时，超 110 分钟不再使用，避免卡片图裂
  _shareImage: function() {
    if (!this._photoTs || Date.now() - this._photoTs > 110 * 60 * 1000) return '';
    var entries = (this.data.competition && this.data.competition.entries) || [];
    for (var i = 0; i < entries.length; i++) {
      var url = entries[i].catch_photo_url_display;
      if (url && /^https:\/\//i.test(url)) return url;
    }
    return '';
  },

  onShareAppMessage: function(res) {
    var competition = this.data.competition;
    var path = '/pages/competition/competition-detail?id=' + this._id;

    // 从「某个名次」的分享按钮触发：卡片只带这一条记录，并跳到该名次
    if (res && res.from === 'button' && res.target && res.target.dataset && res.target.dataset.entryId) {
      var ds = res.target.dataset || {};
      var entry = this._entryById(ds.entryId);
      var rank = entry ? entry.rank : (parseInt(ds.rank, 10) || 0);
      var player = (entry && entry.player_name) || ds.player || '钓友';
      var lenText = (entry && entry.lengthDisplay) || ds.length || '';

      var entryTitle = '🏆 ' + ((competition && competition.name) || '钓鱼榜单') + ' · 第' + rank + '名 ' + player;
      if (lenText && lenText !== '—') entryTitle += ' ' + lenText;

      var entryPayload = {
        title: entryTitle,
        path: path + '&entry=' + encodeURIComponent(ds.entryId),
      };
      // 优先用这条记录自己的鱼获图，没有才退回榜单首图
      var entryImg = (entry && entry.catch_photo_url_display) || '';
      if (!/^https:\/\//i.test(entryImg)) entryImg = this._shareImage();
      if (entryImg) entryPayload.imageUrl = entryImg;
      return entryPayload;
    }

    if (!competition) {
      return { title: '钓鱼榜单 · 看看本期排名', path: path };
    }

    var top1 = (competition.entries || [])[0];
    var title = '🏆 ' + competition.name;
    if (top1 && top1.player_name) {
      title += ' | 榜首 ' + top1.player_name + (top1.length_cm ? ' ' + top1.length_cm + 'cm' : '');
    } else {
      title += ' | 快来围观排名';
    }

    var payload = { title: title, path: path };
    // 分享卡片用鱼获图（必须是 https 临时链接，cloud:// 不被分享卡片支持）
    var img = this._shareImage();
    if (img) payload.imageUrl = img;
    return payload;
  },

  onShareTimeline: function() {
    var competition = this.data.competition;
    if (!competition) {
      return {
        title: '钓鱼榜单 - 看看本期排名',
        query: 'id=' + this._id,
      };
    }

    var top1 = (competition.entries || [])[0];
    var title = '🏆 ' + competition.name;
    if (top1 && top1.player_name) {
      title += ' | 榜首：' + top1.player_name;
      if (top1.length_cm) title += ' ' + top1.length_cm + 'cm';
    }

    var payload = { title: title, query: 'id=' + this._id };
    var img = this._shareImage();
    if (img) payload.imageUrl = img;
    return payload;
  },
});
