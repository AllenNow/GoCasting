// utils/goScore.js — 出钓指数算法（统一版·逐小时环境驱动）
// 满分 10 分：潮汐 3.5 + 风 2.5 + 浪涌 1.5 + 降水 1.0 + 气压趋势 0.8 + 水温 0.4 + 时段 0.3
// 所有入口（首页、我的、钓况、评分详情）共用本模块，保证同一小时同一地点分数一致。
//
// 关键点：天气与海况必须逐小时传入，禁止把「当前天气」复制给未来 24 小时。

const MOON_CYCLE = 29.53058867;
const RAD = Math.PI / 180;

const W = {
  TIDE: 3.5,
  WIND: 2.5,
  WAVE: 1.5,
  RAIN: 1.0,
  PRESSURE: 0.8,
  SST: 0.4,
  TIME: 0.3,
};

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

// ── 月相（保留展示用，不再参与打分）────────────────────────
function moonInfo(date) {
  const d = date || new Date();
  const year = d.getFullYear();
  const month = d.getMonth() + 1;
  const day = d.getDate() + (d.getHours() + d.getMinutes() / 60) / 24;
  const jd = 367 * year - Math.floor(7 * (year + Math.floor((month + 9) / 12)) / 4) +
    Math.floor(275 * month / 9) + day + 1721013.5;
  const cycle = (jd - 2451549.5) / MOON_CYCLE;
  const phase = cycle - Math.floor(cycle);
  const illum = (1 - Math.cos(2 * Math.PI * phase)) / 2;

  let label = '残月';
  let icon = '🌘';
  if (phase < 0.03 || phase > 0.97) { label = '新月'; icon = '🌑'; }
  else if (phase < 0.22) { label = '峨眉月'; icon = '🌒'; }
  else if (phase < 0.28) { label = '上弦月'; icon = '🌓'; }
  else if (phase < 0.47) { label = '渐盈凸月'; icon = '🌔'; }
  else if (phase < 0.53) { label = '满月'; icon = '🌕'; }
  else if (phase < 0.72) { label = '渐亏凸月'; icon = '🌖'; }
  else if (phase < 0.78) { label = '下弦月'; icon = '🌗'; }

  const score = clamp(0.5 + 1.0 * Math.abs(Math.cos(2 * Math.PI * phase)), 0.5, 1.5);
  return { phase, illum, label, icon, score };
}

// ── 潮汐：连续潮速 + 潮位位置 ─────────────────────────────
function tideStats(series, index) {
  const list = (series || []).filter(p => p && p.level != null);
  if (!list.length) {
    return { state: 'unknown', label: '暂无潮汐', icon: '🌊', score: 1.8, rate: 0, desc: '缺潮汐数据' };
  }
  const i = clamp(index, 0, list.length - 1);
  const cur = list[i].level;
  const prev = list[Math.max(0, i - 1)].level;
  const next = list[Math.min(list.length - 1, i + 1)].level;
  const rate = i === 0 ? (next - cur) : i === list.length - 1 ? (cur - prev) : (next - prev) / 2;
  const levels = list.map(p => p.level);
  const min = Math.min.apply(null, levels);
  const max = Math.max.apply(null, levels);
  const pos = max > min ? (cur - min) / (max - min) : 0.5;

  let state = 'rising';
  let label = '涨潮';
  let icon = '🌊';
  if (rate > 0.03) { state = 'rising'; label = '涨潮'; icon = '🌊'; }
  else if (rate < -0.03) { state = 'falling'; label = '退潮'; icon = '↘️'; }
  else if (pos >= 0.5) { state = 'high'; label = '高平潮'; icon = '⬆️'; }
  else { state = 'low'; label = '低平潮'; icon = '⬇️'; }

  const speedScore = Math.min(1, Math.abs(rate) / 0.7);
  const posScore = 1 - Math.abs(2 * pos - 1);
  const score = clamp(0.5 + 2.1 * speedScore + 0.9 * posScore, 0.4, W.TIDE);
  const desc = `${label} · 潮速 ${Math.abs(rate).toFixed(2)}m/h`;

  return { state, label, icon, score, rate, pos, desc, cur, min, max, index: i };
}

// ── 风速：入参统一为 m/s；按蒲福风级评分 ───────────────────
// 沙滩远投对 4 级以上风很敏感：4 级抛投距离与线控明显受限，5 级起不适合远投
function windScore(env) {
  const ms = env && env.windMs != null ? Number(env.windMs) : null;
  const gust = env && env.gustMs != null ? Number(env.gustMs) : null;
  if (ms == null) return { score: W.WIND * 0.6, desc: '风力数据缺失', level: null, veto: null };

  const level = beaufort(ms);
  let score;
  let veto = null;
  if (level <= 2) score = W.WIND;                 // ≤2 级：理想
  else if (level === 3) score = W.WIND * 0.8;     // 3 级（3.4–5.5m/s）：轻微影响
  else if (level === 4) score = W.WIND * 0.28;    // 4 级（5.5–8.0m/s）：远投明显受限
  else if (level === 5) {                         // 5 级（8.0–10.8m/s）：不适合远投
    score = W.WIND * 0.1;
    veto = '风力偏大';
  } else {                                        // ≥6 级：不建议出钓
    score = W.WIND * 0.02;
    veto = '风力过大';
  }

  if (gust != null && beaufort(gust) >= 6) {      // 阵风 ≥6 级（10.8m/s）
    score = Math.min(score, W.WIND * 0.1);
    veto = veto || '阵风偏大';
  }

  const desc = `${level} 级 · ${ms.toFixed(1)}m/s` + (level >= 4 ? ' · 不利于远投' : '');
  return { score, desc, level, veto };
}

function beaufort(ms) {
  const t = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];
  for (let i = 0; i < t.length; i++) {
    if (ms < t[i]) return i;
  }
  return 12;
}

// ── 浪高 ──────────────────────────────────────────────────
function waveScoreOf(env) {
  const w = env && env.waveHeight != null ? Number(env.waveHeight) : null;
  if (w == null) return { score: W.WAVE * 0.6, desc: '浪高数据缺失', veto: null };
  let score;
  let veto = null;
  if (w >= 0.3 && w <= 0.8) score = W.WAVE;
  else if (w < 0.3) score = W.WAVE * 0.8;
  else if (w <= 1.2) score = W.WAVE * 0.6;
  else if (w <= 1.5) score = W.WAVE * 0.27;
  else if (w <= 2.0) score = W.WAVE * 0.1;
  else { score = W.WAVE * 0.03; veto = '浪高偏大'; }
  return { score, desc: `${w.toFixed(1)}m`, veto };
}

// ── 降水与雷暴 ────────────────────────────────────────────
function rainScoreOf(env) {
  const label = String((env && env.wmoLabel) || '');
  const precip = env && env.precip != null ? Number(env.precip) : 0;
  let score = W.RAIN;
  let veto = null;
  if (/雷/.test(label)) { score = W.RAIN * 0.05; veto = '雷电天气'; }
  else if (/暴雨/.test(label) || precip >= 8) score = W.RAIN * 0.05;
  else if (/大雨/.test(label) || precip >= 4) score = W.RAIN * 0.2;
  else if (/中雨/.test(label) || precip >= 1) score = W.RAIN * 0.45;
  else if (/小雨|阵雨|雨/.test(label) || precip > 0) score = W.RAIN * 0.75;
  const desc = label || '无降水';
  return { score, desc, veto };
}

// ── 气压趋势：看 3 小时变化，不看绝对值 ────────────────────
function pressureScoreOf(env) {
  const p = env && env.pressure != null ? Number(env.pressure) : null;
  const d = env && env.pressureDelta != null ? Number(env.pressureDelta) : null;
  if (p == null) return { score: W.PRESSURE * 0.75, desc: '气压数据缺失' };
  if (d == null) return { score: W.PRESSURE * 0.75, desc: `${Math.round(p)}hPa` };

  let score;
  if (d <= -3) score = W.PRESSURE * 0.18;
  else if (d < -1.5) score = W.PRESSURE * 0.5;
  else if (d <= 1) score = W.PRESSURE * 0.88;
  else score = W.PRESSURE;

  const trend = d <= -1.5 ? '下降' : d >= 1 ? '上升' : '平稳';
  return { score, desc: `${Math.round(p)}hPa · ${trend}` };
}

// ── 水温 ──────────────────────────────────────────────────
function sstScoreOf(env) {
  const t = env && env.sst != null ? Number(env.sst) : null;
  if (t == null) return { score: W.SST * 0.6, desc: '水温数据缺失' };
  let score;
  if (t >= 20 && t <= 26) score = W.SST;
  else if (t >= 18 && t <= 28) score = W.SST * 0.75;
  else if (t >= 15 && t <= 30) score = W.SST * 0.5;
  else if (t >= 10 && t <= 32) score = W.SST * 0.25;
  else score = 0;
  return { score, desc: `${t.toFixed(1)}°C` };
}

// ── 时段：黎明与黄昏双峰 ──────────────────────────────────
function timeScore(hour) {
  const h = hour + 0.5;
  const dawn = Math.exp(-Math.pow(h - 6.0, 2) / 8);
  const dusk = Math.exp(-Math.pow(h - 18.5, 2) / 8);
  return clamp(0.5 * W.TIME + W.TIME * Math.max(dawn, dusk), W.TIME * 0.5, W.TIME);
}

// ── 等级 ──────────────────────────────────────────────────
function gradeOf(score) {
  if (score >= 8.2) return { grade: 'excellent', label: '很好', color: '#1a7f5a', emoji: '🔥' };
  if (score >= 6.6) return { grade: 'good', label: '较好', color: '#2dce89', emoji: '✅' };
  if (score >= 5.0) return { grade: 'ok', label: '一般', color: '#e6a817', emoji: '🌤' };
  return { grade: 'poor', label: '偏弱', color: '#8b988f', emoji: '⚠️' };
}

// 首页文案层级：与等级同源，但保留“条件…”的参考性表述
function levelOf(score) {
  const g = gradeOf(score);
  const map = {
    excellent: '条件很好',
    good: '条件较好',
    ok: '一般，可参考',
    poor: '条件偏弱',
  };
  return { label: map[g.grade], color: g.color, short: g.label };
}

// ── 单小时评分（核心）────────────────────────────────────
// ctx: { tideSeries, tideIndex, hour, env }
// env: { windMs, gustMs, waveHeight, wmoLabel, precip, pressure, pressureDelta, sst }
function calcScore(ctx) {
  const hour = ctx.hour != null ? ctx.hour : new Date().getHours();
  const tideIndex = ctx.tideIndex != null ? ctx.tideIndex : (hour % 24);
  const env = ctx.env || {};

  const tide = tideStats(ctx.tideSeries, tideIndex);
  const wind = windScore(env);
  const wave = waveScoreOf(env);
  const rain = rainScoreOf(env);
  const pres = pressureScoreOf(env);
  const sst = sstScoreOf(env);
  const time = timeScore(hour);

  const total = clamp(
    tide.score + wind.score + wave.score + rain.score + pres.score + sst.score + time,
    0, 10
  );
  const score = Math.round(total * 10) / 10;
  const level = levelOf(score);
  const vetoes = [wind.veto, wave.veto, rain.veto].filter(Boolean);

  const star = (v, max) => clamp(Math.round(v / max * 3), 1, 3);
  const factors = [
    { key: 'tide', icon: tide.icon, label: '潮汐', desc: tide.desc, stars: star(tide.score, W.TIDE), weight: '35%' },
    { key: 'wind', icon: '💨', label: '风力', desc: wind.desc, stars: star(wind.score, W.WIND), weight: '25%' },
    { key: 'wave', icon: '🌊', label: '浪涌', desc: wave.desc, stars: star(wave.score, W.WAVE), weight: '15%' },
    { key: 'rain', icon: '🌧️', label: '降水', desc: rain.desc, stars: star(rain.score, W.RAIN), weight: '10%' },
    { key: 'pressure', icon: '📉', label: '气压', desc: pres.desc, stars: star(pres.score, W.PRESSURE), weight: '8%' },
    { key: 'sst', icon: '🌡️', label: '水温', desc: sst.desc, stars: star(sst.score, W.SST), weight: '4%' },
    { key: 'time', icon: hour >= 5 && hour <= 8 ? '🌅' : hour >= 17 && hour <= 20 ? '🌇' : '🕒', label: '时段', desc: `${String(hour).padStart(2, '0')}:00`, stars: star(time, W.TIME), weight: '3%' },
  ];

  return { score, level, factors, tide, vetoes, env, weatherScore: wind.score + wave.score + rain.score + pres.score };
}

// ── 逐小时环境转评分行（供首页热力图/详情页使用）──────────
function scoreRow(hour, tideSeries, tideIndex, env) {
  const r = calcScore({ tideSeries, tideIndex, hour, env });
  const g = gradeOf(r.score);
  return {
    hour,
    timeStr: `${String(hour).padStart(2, '0')}:00`,
    score: r.score,
    grade: g.grade,
    label: g.label,
    color: g.color,
    emoji: g.emoji,
    tideState: r.tide.state,
    tideIcon: r.tide.icon,
    pressure: env && env.pressure != null ? env.pressure : null,
    wmoLabel: (env && env.wmoLabel) || '',
    windLevel: windScore(env).level,
    vetoes: r.vetoes,
    factors: r.factors,
  };
}

// 把一天的 marineHourly + atmosHourly 合成 env（同步、无网络）
// marineHourly[i]: { tideLevel, waveHeight, sst }
// atmosHourly[i]:  { pressure, wmoLabel, precip, windSpeed(km/h), windGust(km/h) }
function buildDayEnv(marineHourly, atmosHourly) {
  const mh = Array.isArray(marineHourly) ? marineHourly : [];
  const ah = Array.isArray(atmosHourly) ? atmosHourly : [];
  return mh.map((m, i) => {
    const a = ah[i] || {};
    const p3 = ah[i - 3] ? ah[i - 3].pressure : null;
    const pNow = a.pressure != null ? a.pressure : null;
    return {
      windMs: a.windSpeed != null ? a.windSpeed / 3.6 : null,
      gustMs: a.windGust != null ? a.windGust / 3.6 : null,
      waveHeight: m.waveHeight != null ? m.waveHeight : null,
      sst: m.sst != null ? m.sst : null,
      wmoLabel: a.wmoLabel || '',
      precip: a.precip != null ? a.precip : 0,
      pressure: pNow,
      pressureDelta: pNow != null && p3 != null ? pNow - p3 : null,
    };
  });
}

// 一天的评分：与 fishScore.calcDayScores 同构，供首页/详情统一使用
function scoreDay(marineHourly, atmosHourly) {
  const mh = (marineHourly || []).filter(Boolean);
  if (!mh.length) return { scores: [], heatmap: [], bestWindows: [], dayGrade: null };

  const series = mh.map(m => ({ level: m.tideLevel != null ? m.tideLevel : null }));
  const envs = buildDayEnv(mh, atmosHourly);
  const scores = [];

  for (let i = 0; i < mh.length; i++) {
    const row = scoreRow(i, series, i, envs[i]);
    if (mh[i].timeStr) row.timeStr = mh[i].timeStr;
    scores.push(row);
  }

  const heatmap = scores.map(s => Object.assign({}, s, {
    heightPct: Math.max(5, Math.round(s.score * 10)),
  }));

  const bestWindows = findWindows(scores);
  const dayAvg = scores.reduce((sum, s) => sum + s.score, 0) / scores.length;
  const dayScores = scores.map(s => s.score);
  const dayMin = Math.min.apply(null, dayScores);
  const dayMax = Math.max.apply(null, dayScores);
  const bestWin = bestWindows[0] || null;
  // 等级按最佳窗口（无窗口时按区间上沿）判定，避免全天均分掩盖真正可出钓的窗口
  const topScore = bestWin ? bestWin.avgScore : dayMax;
  const g = gradeOf(topScore);

  return {
    scores,
    heatmap,
    bestWindows,
    scoreRange: scoreRange(scores),
    dayGrade: Object.assign({}, g, {
      avgScore: parseFloat(dayAvg.toFixed(1)),
      minScore: parseFloat(dayMin.toFixed(1)),
      maxScore: parseFloat(dayMax.toFixed(1)),
      bestScore: parseFloat(topScore.toFixed(1)),
      bestWindow: bestWin,
    }),
  };
}

// 逐小时分数的区间：一天里每个小时指数都不同，首页/详情展示「最差–最好」而不是单一均值
function scoreRange(rows) {
  const list = (rows || []).filter(r => r && Number.isFinite(r.score));
  if (!list.length) return null;
  let min = list[0].score;
  let max = list[0].score;
  list.forEach(r => {
    if (r.score < min) min = r.score;
    if (r.score > max) max = r.score;
  });
  return { min: parseFloat(min.toFixed(1)), max: parseFloat(max.toFixed(1)) };
}

// 连续 ≥6.6 的时段，最多 3 个
function findWindows(scores, minScore) {
  const MIN = minScore != null ? minScore : 6.6;
  const wins = [];
  let start = null;
  scores.forEach((s, i) => {
    if (s.score >= MIN) {
      if (start === null) start = i;
      const last = i === scores.length - 1 || scores[i + 1].score < MIN;
      if (last) {
        const slice = scores.slice(start, i + 1);
        const duration = slice.length;
        const avg = slice.reduce((a, b) => a + b.score, 0) / duration;
        const isAllDay = duration >= 20;
        wins.push({
          startHour: start,
          endHour: i,
          startTime: scores[start].timeStr,
          endTime: isAllDay ? '' : `${String(i + 1).padStart(2, '0')}:00`,
          startText: scores[start].timeStr || '',
          endText: isAllDay ? '' : `${String(i + 1).padStart(2, '0')}:00`,
          isAllDay,
          timeText: isAllDay ? '全天' : `${scores[start].timeStr}–${String(i + 1).padStart(2, '0')}:00`,
          duration,
          avgScore: parseFloat(avg.toFixed(1)),
          grade: gradeOf(avg).grade,
          label: gradeOf(avg).label,
          emoji: gradeOf(avg).emoji,
          reason: windowReason(slice),
        });
        start = null;
      }
    } else {
      start = null;
    }
  });
  return wins.sort((a, b) => b.avgScore - a.avgScore).slice(0, 3);
}

function windowReason(slice) {
  const mid = slice[Math.floor(slice.length / 2)];
  const tide = mid.tideState === 'rising' ? '涨潮' : mid.tideState === 'falling' ? '退潮' : '平潮';
  const wind = mid.windLevel != null ? `风 ${mid.windLevel} 级` : '';
  const wave = mid.factors ? (mid.factors.find(f => f.key === 'wave') || {}).desc : '';
  return [tide, wind, wave ? `浪 ${wave}` : ''].filter(Boolean).join(' · ');
}

// ── 未来 24 小时评分（service 用）：env 必须逐小时传入 ────
// ctx: { tideSeries, startHour, hourlyEnv: env[] }，hourlyEnv[i] 对应 startHour+i
function buildTimeline(ctx) {
  const startHour = ctx.startHour != null ? ctx.startHour : new Date().getHours();
  const envs = ctx.hourlyEnv || [];
  const rows = [];
  for (let i = 0; i < 24; i++) {
    const hour = (startHour + i) % 24;
    const env = envs[i] || ctx.env || {};
    const r = calcScore({
      tideSeries: ctx.tideSeries,
      hour,
      tideIndex: startHour + i,
      env,
    });
    rows.push({
      hour: `${String(hour).padStart(2, '0')}:00`,
      hourLabel: String(hour).padStart(2, '0'),
      score: r.score,
      tideIcon: r.tide.icon,
      windLevel: windScore(env).level,
      vetoes: r.vetoes,
      main: r.vetoes.length
        ? r.vetoes[0]
        : (r.score >= 7.5 ? '条件较好' : worstFactor(r.factors)),
      offset: i,
    });
  }
  return rows;
}

// 找出拉低分数最多的因子，作为该小时的一句话原因
function worstFactor(factors) {
  if (!factors || !factors.length) return '';
  let worst = null;
  let gap = -1;
  factors.forEach(f => {
    const w = parseFloat(f.weight) || 0;
    const g = w * (3 - (f.stars || 3));
    if (g > gap) { gap = g; worst = f; }
  });
  if (!worst || gap <= 0) return '条件平稳';
  return `${worst.label} ${worst.desc}`;
}

// ── 窗口与行程：逐小时评分只作为底层数据，展示层按「窗口 + 时长」组织 ──

function pad2(n) { return String(n).padStart(2, '0'); }

function hourNumOf(row) {
  if (!row) return NaN;
  if (row.hourLabel != null && row.hourLabel !== '') return Number(row.hourLabel);
  if (typeof row.hour === 'number') return row.hour;
  return Number(String(row.hour || row.timeStr || '').slice(0, 2));
}

function rowReason(row) {
  if (!row) return '';
  if (row.vetoes && row.vetoes.length) return row.vetoes[0];
  if (row.main) return row.main;
  return worstFactor(row.factors);
}

// 连续 ≥ 阈值的窗口：给出起止、持续小时与均分，最多 3 个
function findRuns(rows, minScore) {
  const MIN = minScore != null ? minScore : 6.6;
  const list = (rows || []).filter(r => r && Number.isFinite(r.score));
  const runs = [];
  let start = null;

  list.forEach((row, i) => {
    if (row.score >= MIN) {
      if (start === null) start = i;
      const isLast = i === list.length - 1 || list[i + 1].score < MIN;
      if (!isLast) return;

      const slice = list.slice(start, i + 1);
      const duration = slice.length;
      const avg = slice.reduce((s, r) => s + r.score, 0) / duration;
      const g = gradeOf(avg);
      const from = hourNumOf(slice[0]);
      const to = hourNumOf(slice[duration - 1]);
      const isAllDay = duration >= 20;
      runs.push({
        duration,
        startText: Number.isFinite(from) ? `${pad2(from)}:00` : '',
        endText: Number.isFinite(to) ? `${pad2(to + 1 === 24 ? 24 : (to + 1) % 24)}:00` : '',
        timeText: isAllDay
          ? '全天'
          : `${Number.isFinite(from) ? pad2(from) + ':00' : '--'}–${Number.isFinite(to) ? pad2(to + 1 === 24 ? 24 : (to + 1) % 24) + ':00' : '--'}`,
        isAllDay,
        avgScore: Math.round(avg * 10) / 10,
        grade: g.grade,
        label: g.label,
        color: g.color,
        reason: rowReason(slice[Math.floor(duration / 2)]),
        offset: start,
      });
      start = null;
    } else {
      start = null;
    }
  });

  return runs.sort((a, b) => b.avgScore - a.avgScore).slice(0, 3);
}

// 行程推荐：连续 N 小时均分最高的出发时刻（不推荐凌晨 4 点前出发或跨零点行程）
function findTripPlan(rows, hours, opts) {
  const list = (rows || []).filter(r => r && Number.isFinite(r.score));
  if (!hours || list.length < hours) return null;
  const startMin = opts && opts.startMin != null ? opts.startMin : 4;

  // 逐小时序列从「现在」开始时会在某处跨零点，用于标注「次日」
  let wrapAt = -1;
  for (let i = 1; i < list.length; i++) {
    const prev = hourNumOf(list[i - 1]);
    const cur = hourNumOf(list[i]);
    if (Number.isFinite(prev) && Number.isFinite(cur) && cur < prev) { wrapAt = i; break; }
  }

  let best = null;
  for (let i = 0; i + hours <= list.length; i++) {
    const startHour = hourNumOf(list[i]);
    if (!Number.isFinite(startHour) || startHour < startMin || startHour + hours > 24) continue;
    let sum = 0;
    for (let k = 0; k < hours; k++) sum += list[i + k].score;
    const avg = sum / hours;
    if (!best || avg > best.avg) best = { start: i, startHour, avg };
  }
  if (!best) return null;

  const slice = list.slice(best.start, best.start + hours);
  const g = gradeOf(best.avg);
  const endHour = best.startHour + hours;
  return {
    hours,
    startText: `${pad2(best.startHour)}:00`,
    endText: `${pad2(endHour === 24 ? 24 : endHour % 24)}:00`,
    isNextDay: wrapAt >= 0 && best.start >= wrapAt,
    avgScore: Math.round(best.avg * 10) / 10,
    grade: g.grade,
    label: g.label,
    color: g.color,
    reason: rowReason(slice[Math.floor(slice.length / 2)]),
  };
}

// 半天 / 全天两种常见行程
function buildTripPlans(rows) {
  return [
    { key: 'half', label: '半天', hours: 4, plan: findTripPlan(rows, 4) },
    { key: 'full', label: '全天', hours: 8, plan: findTripPlan(rows, 8) },
  ];
}

// 把两天的逐小时潮位拼成 48 点（index 0 = 今天 00:00）
function mergeTideSeries(todayChart, tomorrowChart) {
  const a = (todayChart || []).filter(p => p && p.level != null);
  const b = (tomorrowChart || []).filter(p => p && p.level != null);
  return a.concat(b);
}

module.exports = {
  W,
  moonInfo,
  tideStats,
  timeScore,
  levelOf,
  gradeOf,
  calcScore,
  buildTimeline,
  findRuns,
  findTripPlan,
  buildTripPlans,
  mergeTideSeries,
  buildDayEnv,
  scoreDay,
  scoreRange,
  worstFactor,
  beaufort,
};
