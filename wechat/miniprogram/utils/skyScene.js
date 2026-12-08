// utils/skyScene.js
// 天空天气动画（Canvas 2D）：雨 / 雷雨 / 雪 / 云雾 / 晴昼 / 晴夜
// 首页实况卡（components/weather/weather-hero）与天气详情页共用

const SYNODIC_MONTH = 29.530588853;                  // 朔望月天数
const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14); // 2000-01-06 18:14 UTC 新月

const perf = require('./perf');

const SKY_MODES = ['auto', 'rain', 'thunder', 'snow', 'fog', 'clear'];
const SKY_LABEL = {
  auto: '动画:自动',
  rain: '动画:雨',
  thunder: '动画:雷雨',
  snow: '动画:雪',
  fog: '动画:云雾',
  clear: '动画:晴',
};

// 天气文字 → 天空动画模式
function skyModeOf(desc) {
  const s = String(desc || '');
  if (!s) return 'none';
  if (/雷/.test(s)) return 'thunder';
  if (/雨/.test(s)) return 'rain';
  if (/雪/.test(s)) return 'snow';
  if (/雾|霾|阴|云/.test(s)) return 'fog';
  if (/晴/.test(s)) return 'clear';
  return 'none';
}

// 'HH:MM' 或分钟数 → 分钟数
function toMin(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

class SkyScene {
  /**
   * @param {Object} host 页面或组件实例（需提供 createSelectorQuery）
   * @param {Object} options
   *   selector  画布选择器，默认 '#heroSkyCanvas'
   *   getDesc   返回当前天气文字
   *   getSun    返回 { rise, set }（'HH:MM' 或分钟数）
   *   getMoon   返回 { rise, set }（'HH:MM' 或分钟数）
   *   onChange  场景状态变化回调（用于调试文案刷新）
   */
  constructor(host, options) {
    const opts = options || {};
    this.host = host;
    this.selector = opts.selector || '#heroSkyCanvas';
    this.getDesc = opts.getDesc || (() => '');
    this.getSun = opts.getSun || (() => null);
    this.getMoon = opts.getMoon || (() => null);
    this.onChange = opts.onChange || null;

    this.forceMode = 'auto';
    this.forceNight = undefined;
    // 可见性 / 低端机降级状态
    this._paused = false;
    this._visible = true;
    this.lowFps = perf.isLowPerf();
    this.lastDrawAt = 0;

    this.mode = this.effectiveMode();
    this.night = this.isNight();
    this.moonSig = this.moonSignature();

    this.sky = null;
    this.parts = [];
    this.stars = null;
    this.running = false;
    this.flashAt = 0;
    this.bolt = null;
    this.nextFlash = 0;
    this.nightCheckAt = 0;
  }

  // ── 状态 ────────────────────────────────────────────────
  effectiveMode() {
    const force = this.forceMode;
    if (force && force !== 'auto') return force;
    return skyModeOf(this.getDesc());
  }

  sunTimes() {
    const s = this.getSun() || {};
    const rise = toMin(s.rise);
    const set = toMin(s.set);
    if (rise == null || set == null || set <= rise) return null;
    return { rise, set };
  }

  moonAge() {
    let age = ((Date.now() - KNOWN_NEW_MOON) / 86400000) % SYNODIC_MONTH;
    if (age < 0) age += SYNODIC_MONTH;
    return age;
  }

  // 昼夜判定：日落后至次日日出前视为夜间
  isNight() {
    if (this.forceNight === true) return true;
    if (this.forceNight === false) return false;
    const st = this.sunTimes();
    const rise = st ? st.rise : 360;   // 06:00
    const set = st ? st.set : 1110;    // 18:30
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    return nowMin < rise || nowMin >= set;
  }

  // 月相 0~1（0 新月、0.25 上弦、0.5 满月、0.75 下弦）
  moonPhase() {
    return this.moonAge() / SYNODIC_MONTH;
  }

  moonSignature() {
    const m = this.getMoon() || {};
    return `${m.rise || '--'}|${m.set || '--'}|${this.moonAge().toFixed(1)}`;
  }

  label() {
    const base = SKY_LABEL[this.forceMode || 'auto'];
    let extra;
    if (this.forceNight === true) extra = '强制夜';
    else if (this.forceNight === false) extra = '强制昼';
    else extra = this.isNight() ? '夜' : '昼';
    return `${base}·${extra}`;
  }

  // 天气 / 昼夜 / 月出月落变化时重建场景
  refreshIfChanged() {
    const mode = this.effectiveMode();
    const night = this.isNight();
    const sig = this.moonSignature();
    if (mode === this.mode && night === this.night && sig === this.moonSig) return false;
    this.mode = mode;
    this.night = night;
    this.moonSig = sig;
    this.init();
    return true;
  }

  // 调试：循环切换 自动 → 雨 → 雷雨 → 雪 → 云雾 → 晴
  cycleMode() {
    const cur = SKY_MODES.indexOf(this.forceMode || 'auto');
    this.forceMode = SKY_MODES[(cur + 1) % SKY_MODES.length];
    this.mode = this.effectiveMode();
    this.init();
    return this.forceMode;
  }

  // 调试：强制夜/昼（自动 → 强制夜 → 强制昼 → 自动）
  toggleNight() {
    const cur = this.forceNight;
    this.forceNight = cur === undefined ? true : (cur === true ? false : undefined);
    this.night = this.isNight();
    if (this.sky) this.reset();
    else this.init();
    return this.forceNight;
  }

  // ── 画布生命周期 ────────────────────────────────────────
  init() {
    const host = this.host;
    if (!host || typeof host.createSelectorQuery !== 'function') return;
    host.createSelectorQuery()
      .select(this.selector)
      .fields({ node: true, size: true })
      .exec(res => {
        const item = res && res[0];
        if (!item || !item.node) return;
        let dpr = 2;
        try {
          const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
          dpr = info.pixelRatio || 2;
        } catch (e) { /* 拿不到就用默认值 */ }
        const canvas = item.node;
        canvas.width = item.width * dpr;
        canvas.height = item.height * dpr;
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        this.sky = { canvas, ctx, w: item.width, h: item.height };
        this.reset();
      });
  }

  reset() {
    const sky = this.sky;
    if (!sky) return;
    this.stop();
    const mode = this.mode;
    const night = this.isNight();
    this.night = night;
    this.moonSig = this.moonSignature();
    this.stars = null;
    const { w, h } = sky;
    const rnd = (a, b) => a + Math.random() * (b - a);
    this.flashAt = 0;
    this.bolt = null;
    this.nextFlash = Date.now() + 2500 + Math.random() * 4000;

    if (mode === 'rain' || mode === 'thunder') {
      const n = perf.isLowPerf()
        ? Math.max(24, Math.round(w / 6))
        : Math.max(40, Math.min(120, Math.round(w / 3.2)));
      this.parts = Array.from({ length: n }, () => ({
        x: rnd(0, w), y: rnd(-h, h), len: rnd(8, 18),
        v: rnd(360, 620), drift: rnd(30, 80), a: rnd(0.10, 0.32),
      }));
    } else if (mode === 'snow') {
      const n = perf.isLowPerf()
        ? Math.max(14, Math.round(w / 12))
        : Math.max(24, Math.min(80, Math.round(w / 6)));
      this.parts = Array.from({ length: n }, () => ({
        x: rnd(0, w), y: rnd(-h, h), r: rnd(1, 2.6),
        v: rnd(16, 42), sway: rnd(6, 18), phase: rnd(0, Math.PI * 2), a: rnd(0.30, 0.70),
      }));
    } else if (mode === 'fog') {
      // 云雾：由多个软边圆团拼成一朵蓬松的云
      this.parts = Array.from({ length: 7 }, (_, i) => {
        const scale = rnd(0.8, 1.3);
        const puffs = [];
        for (let k = 0; k < 5; k++) {
          puffs.push({
            dx: (k - 2) * 26 * scale + rnd(-6, 6),
            dy: rnd(-8, 6) * scale + (k === 2 ? -10 * scale : 0),
            r: rnd(20, 30) * scale,
          });
        }
        return {
          x: rnd(-w * 0.2, w),
          y: h * (0.16 + (i % 4) * 0.18),
          v: rnd(5, 11),
          a: rnd(0.10, 0.18),
          bob: rnd(0, Math.PI * 2),
          span: 26 * scale * 2 + 30 * scale,
          puffs,
        };
      });
    } else if (mode === 'clear') {
      if (night) {
        // 夜间：满天星 + 一颗月亮
        const starN = perf.isLowPerf()
          ? Math.max(16, Math.round(w / 12))
          : Math.max(28, Math.min(72, Math.round(w / 7)));
        this.stars = Array.from({ length: starN }, () => ({
          x: rnd(0, w),
          y: rnd(0, h * 0.74),
          r: rnd(0.6, 1.7),
          a: rnd(0.35, 0.9),
          phase: rnd(0, Math.PI * 2),
          tw: rnd(0.6, 1.6),
        }));
        this.parts = [{
          x: w * 0.84,
          y: h * 0.18,
          r: Math.min(w, h) * 0.082,
          phase: 0,
        }];
      } else {
        // 晴天：右上角一颗太阳 + 光晕，缓慢呼吸
        this.parts = [{
          x: w * 0.84,
          y: h * 0.18,
          r: Math.min(w, h) * 0.1,
          phase: 0,
        }];
      }
    } else {
      this.parts = [];
      sky.ctx.clearRect(0, 0, w, h);
      return;
    }
    this.start();
  }

  start() {
    const sky = this.sky;
    if (!sky || this.running) return;
    if (!this.parts || !this.parts.length) return;
    if (this._paused || !this._visible) return;
    this.running = true;
    let last = Date.now();
    const tick = () => {
      if (!this.running || !this.sky) return;
      const now = Date.now();
      // 低端机限制约 30fps，减少 Canvas 绘制压力
      if (this.lowFps && now - this.lastDrawAt < 32) {
        sky.raf = sky.canvas.requestAnimationFrame(tick);
        return;
      }
      this.lastDrawAt = now;
      // 跨过日出/日落时自动切换昼夜画面（每 30 秒检查一次）
      if (now > this.nightCheckAt) {
        this.nightCheckAt = now + 30000;
        if (this.isNight() !== this.night) {
          this.reset();
          if (this.onChange) this.onChange();
          return;
        }
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      this.draw(dt, now);
      sky.raf = sky.canvas.requestAnimationFrame(tick);
    };
    tick();
  }

  stop() {
    this.running = false;
    const sky = this.sky;
    if (sky && sky.raf != null) {
      try { sky.canvas.cancelAnimationFrame(sky.raf); } catch (e) { /* ignore */ }
      sky.raf = null;
    }
  }

  pause() { this._paused = true; this.stop(); }

  resume() {
    this._paused = false;
    if (!this._visible) return;
    if (this.sky) this.reset();
    else this.init();
  }

  // 实况卡滚出/进入视口时暂停或恢复绘制
  setVisible(visible) {
    const v = !!visible;
    if (v === this._visible) return;
    this._visible = v;
    if (!v) this.stop();
    else if (!this._paused) this.start();
  }

  destroy() {
    this.stop();
    this.sky = null;
  }

  // ── 位置推算 ────────────────────────────────────────────
  // 太阳位置按日出日落推进：右侧为东（日出），左侧为西（日落），正午最高
  sunPos(p) {
    const { w, h } = this.sky;
    const st = this.sunTimes();
    const rise = st ? st.rise : 360;
    const set = st ? st.set : 1080;
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const t = Math.max(0, Math.min(1, (nowMin - rise) / (set - rise)));
    p.x = w * (0.88 - t * 0.76);
    p.y = h * (0.30 - Math.sin(t * Math.PI) * 0.17);
  }

  // 无月出月落数据、或月亮在地平线以下时：按夜间进程在夜空弧线上示意
  nightArcPos(p) {
    const { w, h } = this.sky;
    const st = this.sunTimes();
    const sr = st ? st.rise : 360;
    const ss = st ? st.set : 1110;
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const span = (1440 - ss) + sr;
    const elapsed = nowMin >= ss ? nowMin - ss : nowMin + 1440 - ss;
    const t = Math.max(0, Math.min(1, elapsed / span));
    p.x = w * (0.86 - t * 0.72);
    p.y = h * (0.30 - Math.sin(t * Math.PI) * 0.16);
  }

  // 月亮位置根据当日月出月落推进：右侧为东（月出），左侧为西（月落）
  moonPos(p) {
    const { w, h } = this.sky;
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const m = this.getMoon() || {};
    const rise = toMin(m.rise);
    const set = toMin(m.set);

    if (rise == null || set == null || rise === set) {
      this.nightArcPos(p);
      return;
    }

    let elapsed;
    let span;
    if (rise < set) {
      // 当日月出、当日月落：仅在这段时间内月亮在天上
      if (nowMin < rise || nowMin >= set) {
        // 月亮已落下 / 尚未升起：夜间仍按夜空弧线示意，避免整夜没有月亮
        this.nightArcPos(p);
        return;
      }
      elapsed = nowMin - rise;
      span = set - rise;
    } else {
      // 夜间升起、次日凌晨落下（跨零点）
      if (nowMin >= set && nowMin < rise) {
        this.nightArcPos(p);
        return;
      }
      span = (1440 - rise) + set;
      elapsed = nowMin >= rise ? nowMin - rise : nowMin + 1440 - rise;
    }
    const t = Math.max(0, Math.min(1, elapsed / span));
    p.x = w * (0.86 - t * 0.72);
    p.y = h * (0.30 - Math.sin(t * Math.PI) * 0.16);
  }

  makeBolt() {
    const { w, h } = this.sky;
    const seg = (x0, y0, x1, y1, steps) => {
      const pts = [];
      let x = x0;
      let y = y0;
      for (let i = 0; i <= steps; i++) {
        pts.push({ x, y });
        const t = (i + 1) / steps;
        x = x0 + (x1 - x0) * t + (Math.random() - 0.5) * w * 0.07;
        y = y0 + (y1 - y0) * t;
      }
      return pts;
    };
    const topX = w * (0.25 + Math.random() * 0.5);
    const main = seg(topX, 0, topX + (Math.random() - 0.5) * w * 0.25, h * 0.72, 8);
    // 两条分叉，让电光更像真实闪电
    const a = main[3];
    const b1 = seg(a.x, a.y, a.x + (Math.random() - 0.5) * w * 0.28, a.y + h * 0.26, 4);
    const b = main[5];
    const b2 = seg(b.x, b.y, b.x + (Math.random() - 0.5) * w * 0.22, b.y + h * 0.18, 3);
    return [main, b1, b2];
  }

  // ── 绘制 ────────────────────────────────────────────────
  draw(dt, now) {
    const { ctx, w, h } = this.sky;
    ctx.clearRect(0, 0, w, h);
    const mode = this.mode;
    const night = !!this.night;
    const parts = this.parts || [];

    // 夜间：整块天色压暗，突出星月与雨雪电光
    if (night) {
      const ng = ctx.createLinearGradient(0, 0, 0, h);
      ng.addColorStop(0, 'rgba(6, 20, 44, 0.34)');
      ng.addColorStop(1, 'rgba(6, 20, 44, 0.12)');
      ctx.fillStyle = ng;
      ctx.fillRect(0, 0, w, h);
    }

    if (mode === 'rain' || mode === 'thunder') {
      ctx.lineCap = 'round';
      ctx.lineWidth = 1.2;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        p.y += p.v * dt;
        p.x += p.drift * dt * 0.35;
        if (p.y > h + p.len) { p.y = -p.len; p.x = Math.random() * w; }
        if (p.x > w + 8) p.x = -8;
        const alpha = night ? Math.min(1, p.a * 1.25) : p.a;
        ctx.strokeStyle = `rgba(205, 236, 255, ${alpha})`;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.drift * 0.02, p.y + p.len);
        ctx.stroke();
      }
      if (mode === 'thunder') {
        if (now > this.nextFlash) {
          this.flashAt = now;
          this.bolt = this.makeBolt();
          this.nextFlash = now + 3000 + Math.random() * 5000;
        }
        const age = now - (this.flashAt || 0);
        // 900ms 的一次闪电：三次脉冲闪白 + 约 300ms 电光，随后余晖衰减
        if (age >= 0 && age < 900) {
          let intensity;
          if (age < 70) intensity = 1;
          else if (age < 150) intensity = 0.28;
          else if (age < 260) intensity = 1;
          else if (age < 340) intensity = 0.32;
          else intensity = Math.max(0, 0.55 * (1 - (age - 340) / 560));

          ctx.fillStyle = `rgba(232, 244, 255, ${intensity * 0.45})`;
          ctx.fillRect(0, 0, w, h);

          if (this.bolt && age < 320) {
            const a = 0.45 + intensity * 0.55;
            ctx.save();
            ctx.shadowColor = 'rgba(190, 225, 255, 0.95)';
            ctx.shadowBlur = 22;
            ctx.lineCap = 'round';
            this.bolt.forEach((path, i) => {
              ctx.strokeStyle = `rgba(255, 255, 255, ${i === 0 ? a : a * 0.6})`;
              ctx.lineWidth = i === 0 ? 3.4 : 1.8;
              ctx.beginPath();
              path.forEach((pt, j) => (j ? ctx.lineTo(pt.x, pt.y) : ctx.moveTo(pt.x, pt.y)));
              ctx.stroke();
            });
            ctx.restore();
          }
        }
      }
      return;
    }

    if (mode === 'snow') {
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        p.y += p.v * dt;
        p.phase += dt * 0.9;
        if (p.y > h + 4) { p.y = -4; p.x = Math.random() * w; }
        const x = p.x + Math.sin(p.phase) * p.sway;
        ctx.fillStyle = `rgba(255, 255, 255, ${p.a})`;
        ctx.beginPath();
        ctx.arc(x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }

    if (mode === 'fog') {
      // 夜间云体转为偏冷的月光灰，避免白得刺眼
      const cloudRgb = night ? '208, 222, 242' : '255, 255, 255';
      const shadeRgb = night ? '122, 144, 178' : '206, 222, 232';
      const cloudAmp = night ? 0.78 : 1;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        p.x -= p.v * dt;
        p.bob += dt * 0.4;
        if (p.x + p.span < 0) p.x = w + p.span * 0.3;
        const cx = p.x;
        const cy = p.y + Math.sin(p.bob) * 5;
        // 云体：多个软边圆团叠加，形成蓬松轮廓
        for (let k = 0; k < p.puffs.length; k++) {
          const pf = p.puffs[k];
          const px = cx + pf.dx;
          const py = cy + pf.dy;
          // 低端机用纯色平涂替代逐帧径向渐变，避免每帧创建数十个渐变对象
          if (this.lowFps) {
            ctx.globalAlpha = p.a * cloudAmp * 0.55;
            ctx.fillStyle = `rgb(${cloudRgb})`;
            ctx.beginPath();
            ctx.arc(px, py, pf.r, 0, Math.PI * 2);
            ctx.fill();
            continue;
          }
          const g = ctx.createRadialGradient(px, py, 0, px, py, pf.r);
          g.addColorStop(0, `rgba(${cloudRgb}, ${p.a * cloudAmp})`);
          g.addColorStop(0.65, `rgba(${cloudRgb}, ${p.a * cloudAmp * 0.5})`);
          g.addColorStop(1, `rgba(${cloudRgb}, 0)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(px, py, pf.r, 0, Math.PI * 2);
          ctx.fill();
        }
        // 云底淡影，补一点体积感（低端机跳过）
        if (this.lowFps) {
          ctx.globalAlpha = 1;
          continue;
        }
        const shade = ctx.createRadialGradient(cx, cy + 14, 0, cx, cy + 14, p.span * 0.45);
        shade.addColorStop(0, `rgba(${shadeRgb}, ${p.a * 0.35})`);
        shade.addColorStop(1, `rgba(${shadeRgb}, 0)`);
        ctx.fillStyle = shade;
        ctx.beginPath();
        ctx.ellipse(cx, cy + 14, p.span * 0.45, 10, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }

    if (mode === 'clear') {
      const p = parts[0];
      if (!p) return;

      if (night) {
        // 夜间：闪烁的星空
        const stars = this.stars || [];
        for (let i = 0; i < stars.length; i++) {
          const s = stars[i];
          s.phase += dt * s.tw;
          const a = s.a * (0.55 + 0.45 * Math.sin(s.phase));
          ctx.fillStyle = `rgba(226, 240, 255, ${a})`;
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
          ctx.fill();
        }

        // 月亮：位置按当日月出月落推进，落山后按夜空弧线示意
        p.phase += dt * 0.5;
        this.moonPos(p);
        const breathe = 1 + 0.04 * Math.sin(p.phase);
        const cx = p.x;
        const cy = p.y;
        const mr = p.r * breathe;

        // 月相：0 新月、0.25 上弦、0.5 满月、0.75 下弦
        const phase = this.moonPhase();
        // 视觉保底：贴近新月时实际亮面不足 1%，画布上几乎不可见，保留最小可见月牙宽度
        const cosP = Math.max(Math.min(Math.cos(phase * Math.PI * 2), 0.86), -0.995);
        const illum = (1 - cosP) / 2;        // 被照亮比例
        const waxing = phase < 0.5;          // 上半月右侧亮，下半月左侧亮
        const rx = mr * cosP;                // 明暗界线椭圆的横向半径（带符号）
        const buildLitPath = () => {
          ctx.beginPath();
          if (waxing) {
            ctx.arc(cx, cy, mr, -Math.PI / 2, Math.PI / 2, false);            // 右半圆
          } else {
            ctx.arc(cx, cy, mr, -Math.PI / 2, Math.PI / 2, true);             // 左半圆
          }
          // 明暗界线：横向缩放的圆弧（避免依赖 canvas ellipse 接口）
          const rxAbs = Math.abs(rx);
          if (rxAbs > mr * 0.01) {
            ctx.save();
            ctx.translate(cx, cy);
            ctx.scale(rxAbs / mr, 1);
            ctx.arc(0, 0, mr, Math.PI / 2, -Math.PI / 2, waxing ? rx > 0 : rx < 0);
            ctx.restore();
          }
          ctx.closePath();
        };

        // 光晕随月相强弱变化：满月最亮，新月几乎无光晕
        const haloA = 0.04 + 0.26 * illum;
        const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, mr * 5.2);
        halo.addColorStop(0, `rgba(206, 226, 255, ${haloA})`);
        halo.addColorStop(0.4, `rgba(190, 214, 250, ${haloA * 0.36})`);
        halo.addColorStop(1, 'rgba(190, 214, 250, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(cx, cy, mr * 5.2, 0, Math.PI * 2);
        ctx.fill();

        // 地照：未被照亮的部分保留一层很淡的月面轮廓
        ctx.fillStyle = 'rgba(38, 52, 80, 0.4)';
        ctx.beginPath();
        ctx.arc(cx, cy, mr, 0, Math.PI * 2);
        ctx.fill();

        // 亮部：按相位裁出月牙 / 凸月 / 满月
        const disc = ctx.createRadialGradient(
          cx - mr * 0.3, cy - mr * 0.3, mr * 0.1,
          cx, cy, mr
        );
        disc.addColorStop(0, 'rgba(252, 253, 255, 0.98)');
        disc.addColorStop(0.75, 'rgba(230, 240, 252, 0.92)');
        disc.addColorStop(1, 'rgba(198, 216, 240, 0.55)');
        buildLitPath();
        ctx.fillStyle = disc;
        ctx.fill();

        // 环形山（裁剪在亮部内）
        const craters = [
          { dx: -0.32, dy: -0.18, r: 0.22 },
          { dx: 0.24, dy: -0.30, r: 0.14 },
          { dx: 0.12, dy: 0.22, r: 0.26 },
          { dx: -0.18, dy: 0.34, r: 0.12 },
          { dx: 0.42, dy: 0.06, r: 0.10 },
        ];
        ctx.save();
        buildLitPath();
        ctx.clip();
        craters.forEach(c => {
          ctx.fillStyle = 'rgba(178, 196, 222, 0.32)';
          ctx.beginPath();
          ctx.arc(cx + c.dx * mr, cy + c.dy * mr, c.r * mr, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.restore();
        return;
      }

      // 白天：外圈光晕 + 缓慢旋转的光芒 + 明暗呼吸的日面
      p.phase += dt * 0.6;
      this.sunPos(p);
      const breathe = 1 + 0.05 * Math.sin(p.phase);
      const cx = p.x;
      const cy = p.y;

      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, p.r * 5.5);
      glow.addColorStop(0, 'rgba(255, 240, 200, 0.30)');
      glow.addColorStop(0.35, 'rgba(255, 236, 190, 0.12)');
      glow.addColorStop(1, 'rgba(255, 236, 190, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, p.r * 5.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(p.phase * 0.15);
      for (let i = 0; i < 12; i++) {
        ctx.rotate(Math.PI / 6);
        ctx.fillStyle = 'rgba(255, 248, 220, 0.055)';
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(p.r * 1.7, -p.r * 0.1);
        ctx.lineTo(p.r * 1.7, p.r * 0.1);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      const disc = ctx.createRadialGradient(cx, cy, 0, cx, cy, p.r * breathe);
      disc.addColorStop(0, 'rgba(255, 250, 225, 0.95)');
      disc.addColorStop(0.7, 'rgba(255, 240, 195, 0.85)');
      disc.addColorStop(1, 'rgba(255, 226, 160, 0)');
      ctx.fillStyle = disc;
      ctx.beginPath();
      ctx.arc(cx, cy, p.r * breathe, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

module.exports = SkyScene;
