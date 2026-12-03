// Stage: draws a maze-tanks state with effects.
//
// Everything visual here is *derived* from engine state + events; nothing feeds
// back into the simulation. Effects: interpolated movement, rolling track plates,
// barrel recoil, muzzle flashes, solid shells with short motion streaks, ricochet
// sparks, last-bounce flicker, laser glow, missile smoke, explosions (flash +
// shockwave + fire + smoke + debris), screen shake, scorched wrecks with blown-off turrets, pulsing mines,
// floating crates, pickup rings. One fixed light direction (top-left) for all
// bevels and shadows, so rotating tanks never look glossy or flip their shading.

import { RULES } from '/maze-engine/engine/engine.js';
import { SIN, COS } from '/maze-engine/engine/detmath.js';

export const SEAT_COLORS = ['#ef6f53', '#4cb8cc', '#e8b84a', '#a98ce0'];
const SEAT_DARK = ['#8a3424', '#1f6573', '#86621a', '#5a4290'];
const SEAT_MID = ['#c4553d', '#3592a3', '#c09233', '#8468bd'];
const SEAT_LIGHT = ['#ffb3a0', '#a9e6f0', '#ffe2a0', '#d9c8ff'];
export const WEAPON_INFO = {
  gatling: { glyph: '⁂', name: '加特林', color: '#ffd166' },
  laser: { glyph: 'ϟ', name: '激光', color: '#ff5d8f' },
  frag: { glyph: '✸', name: '破片弹', color: '#ff9f43' },
  missile: { glyph: '➶', name: '导弹', color: '#7bdff2' },
  mine: { glyph: '◉', name: '地雷', color: '#c3f584' },
};

const HL = RULES.tankLength / 2, HW = RULES.tankWidth / 2;
const TAU = Math.PI * 2;
const rnd = (a, b) => a + Math.random() * (b - a); // visual only, never touches the sim
const lerpAngle = (a, b, t) => { let d = ((b - a + 2048) & 4095) - 2048; return a + d * t; };

export class Stage {
  constructor(canvas, { names = [], labels = true, pad = 16, top = null, skin = null } = {}) {
    this.cv = canvas;
    // skin：可选的「简笔皮肤」（首页用）。传了就换成纸面配色、去掉发光和立体阴影、震屏减弱；
    // 不传就是迷宫坦克页自己的原版画面，一处不变。
    this.S = skin;
    this.box = null;       // 首页用：{x, y, w, h, dpr}，画在别人画布里的这一块，不自己改画布尺寸
    this.padPx = pad;      // css px around the arena
    this.topPx = top;      // css px reserved at the top (null = room for the scoreboard)
    this.ctx = canvas.getContext('2d');
    this.names = names;
    this.labels = labels;
    this.dpr = 1;
    this.mazeRef = null;
    this.bg = null;
    this.particles = [];
    this.decals = [];        // scorch marks + wrecks for the current round
    this.trails = new Map(); // shot id -> [x,y,...]
    this.prevShots = new Map();
    this.prevTanks = [];
    this.tankFx = [];        // per seat: recoil, odometer, spawn
    this.floaters = [];      // floating text
    this.shake = 0;
    this.killPulse = 0;
    this.killSpot = null;
    this.time = 0;
    this.reveal = 1;         // round-start map reveal 0..1
    this.view = { scale: 1, ox: 0, oy: 0, w: 0, h: 0 };
  }

  setNames(names) { this.names = names; }
  setSkin(skin) { this.S = skin; this.bg = null; }

  /** Forget all transient effects (seeking, new match). */
  reset(state) {
    this.particles.length = 0;
    this.decals.length = 0;
    this.trails.clear();
    this.floaters.length = 0;
    this.shake = 0;
    this.killPulse = 0;
    this.killSpot = null;
    this.snapshot(state);
    for (const t of state.tanks) this.tankFx[t.seat] = { recoil: 0, odo: 0, spawn: 1, smoke: 0 };
    // rebuild wrecks of tanks already dead in this round
    for (const t of state.tanks) if (!t.alive) this.decals.push(wreckDecal(t.x, t.y, t.heading, t.seat, -999));
  }

  /** Remember positions before a tick so frames can interpolate. */
  snapshot(state) {
    this.prevTanks = state.tanks.map((t) => ({ x: t.x, y: t.y, h: t.heading, alive: t.alive }));
    this.prevShots = new Map(state.shots.map((s) => [s.id, { x: s.x, y: s.y, h: s.h, kind: s.kind, owner: s.owner, r: s.r }]));
  }

  /** Call right after engine.step(): spawns effects from the diff + events. */
  onTick(state, events, { fx = true } = {}) {
    const now = new Map(state.shots.map((s) => [s.id, s]));
    // shots that end in an event of their own get that event's effect instead of the generic puff
    const special = new Set();
    for (const e of events) {
      if (e.type === 'kill' && e.shot) special.add(e.shot);
      if (e.type === 'fizzle') special.add(e.id);
    }
    if (fx) {
      // new shots: muzzle flash + recoil
      for (const s of state.shots) {
        if (this.prevShots.has(s.id)) continue;
        if (s.kind === 'piece') continue;
        const t = state.tanks[s.owner];
        const mx = t.x + COS[t.heading] * (RULES.barrelLength + 2), my = t.y + SIN[t.heading] * (RULES.barrelLength + 2);
        this.flash(mx, my, s.owner, s.kind === 'gatling' ? 0.6 : 1);
        if (this.tankFx[s.owner]) this.tankFx[s.owner].recoil = 1;
      }
      // ricochets: heading changed since last tick
      for (const [id, p] of this.prevShots) {
        const s = now.get(id);
        if (!s) {
          // 导弹寿命耗尽也在空中炸开；普通子弹自然消散时轻散火星
          if (!special.has(id)) {
            if (p.kind === 'missile') this.explode(p.x, p.y, p.owner, 0.45);
            else if (p.kind !== 'piece' || Math.random() < 0.3) this.puff(p.x, p.y, p.owner);
          }
          continue;
        }
        if (s.h !== p.h && s.kind !== 'missile') {
          const isPiece = s.kind === 'piece', isGat = s.kind === 'gatling';
          const scale = isPiece ? 0.5 : isGat ? 0.65 : 1;
          const count = isPiece ? 2 : isGat ? 3 : 5;
          this.ricochet(s.x, s.y, count, s.owner, scale);
        }
      }
      // missile smoke
      for (const s of state.shots) {
        if (s.kind === 'missile') {
          this.particles.push({ k: 'smoke', x: s.x - COS[s.h] * 6, y: s.y - SIN[s.h] * 6, vx: rnd(-0.2, 0.2), vy: rnd(-0.2, 0.2), life: 0, max: rnd(30, 50), size: rnd(3, 5), grow: 0.12, c: '#9aa59e' });
        }
      }
    }
    // trails
    for (const s of state.shots) {
      let tr = this.trails.get(s.id);
      if (!tr) { tr = []; this.trails.set(s.id, tr); }
      tr.push(s.x, s.y);
      const keep = s.kind === 'piece' ? 6 : s.kind === 'gatling' ? 8 : 10;
      if (tr.length > keep) tr.splice(0, tr.length - keep);
    }
    for (const id of this.trails.keys()) if (!now.has(id)) this.trails.delete(id);

    // tank odometer + idle smoke from wrecks
    state.tanks.forEach((t, i) => {
      const fxs = this.tankFx[i] || (this.tankFx[i] = { recoil: 0, odo: 0, spawn: 1, smoke: 0 });
      const p = this.prevTanks[i];
      if (p && t.alive) {
        const d = Math.hypot(t.x - p.x, t.y - p.y);
        const fwd = (t.x - p.x) * COS[t.heading] + (t.y - p.y) * SIN[t.heading];
        fxs.odo += fwd >= 0 ? d : -d;
        if (fx && !this.S && d > 0.5 && Math.random() < 0.18) {
          // dust behind the treads
          const bx = t.x - COS[t.heading] * HL, by = t.y - SIN[t.heading] * HL;
          this.particles.push({ k: 'dust', x: bx + rnd(-4, 4), y: by + rnd(-4, 4), vx: rnd(-0.15, 0.15), vy: rnd(-0.15, 0.15), life: 0, max: rnd(18, 30), size: rnd(2, 3.5), grow: 0.08, c: '#6d7a70' });
        }
      }
    });

    for (const e of events) this.onEvent(state, e, fx);
  }

  onEvent(state, e, fx) {
    switch (e.type) {
      case 'kill': {
        this.decals.push({ kind: 'scorch', x: e.x, y: e.y, r: rnd(22, 28), rot: rnd(0, TAU), born: this.time, seat: e.victim });
        this.decals.push(wreckDecal(e.x, e.y, state.tanks[e.victim].heading, e.victim, this.time));
        // only deliberate shots count as trick shots: a gatling spray bouncing in is luck
        const nb = e.weapon === 'bullet' || e.weapon === 'laser' ? e.bounces || 0 : 0;
        const self = e.killer === e.victim;
        if (fx) {
          this.explode(e.x, e.y, e.victim, 1);
          this.killPulse = 1;
          this.killSpot = { x: e.x, y: e.y, seat: e.victim };
          const text = nb > 0 ? (self ? `自爆 · 反弹 ×${nb}` : `反弹 ×${nb} 击毁`) : self ? '自爆' : '击毁';
          this.floaters.push({ x: e.x, y: e.y - 20, text, color: SEAT_LIGHT[e.killer], s: e.killer, life: 0, max: nb > 1 ? 110 : 80, big: nb > 1 && !self });
        }
        break;
      }
      case 'fizzle':
        if (fx) {
          const prev = this.prevShots.get(e.id);
          const owner = prev ? prev.owner : (e.owner ?? -1);
          // 导弹撞墙直接触发中号爆炸特效（普通子弹消散保持轻巧反弹火花）
          if (prev && prev.kind === 'missile') {
            this.explode(e.x, e.y, owner, 0.58);
          } else if (this.S) {
            const scale = prev && prev.kind === 'piece' ? 0.5 : prev && prev.kind === 'gatling' ? 0.65 : 0.85;
            this.ricochet(e.x, e.y, 3, owner, scale);
          } else {
            for (let k = 0; k < 4; k++) this.particles.push({ k: 'smoke', x: e.x, y: e.y, vx: rnd(-0.35, 0.35), vy: rnd(-0.35, 0.35), life: 0, max: rnd(16, 26), size: rnd(1.5, 2.5), grow: 0.1, c: '#9aa49c' });
            this.ricochet(e.x, e.y, 3, owner);
            this.ring(e.x, e.y, '#c9d2ca', 7, 10, owner);
          }
        }
        break;
      case 'mineBoom':
        if (fx) this.explode(e.x, e.y, -1, 0.8);
        break;
      case 'missileIntercept':
        if (fx) {
          this.ring(e.x, e.y, '#7bdff2', 22, 16);
          this.flashAt(e.x, e.y, '#fff3c4', 18, 7);
          for (let k = 0; k < 10; k++) this.spark(e.x, e.y, k % 2 ? '#7bdff2' : '#fff4d6', 3.0);
          this.floaters.push({ x: e.x, y: e.y - 14, text: '拦截', color: '#7bdff2', life: 0, max: 50 });
        }
        break;
      case 'fragBoom':
        if (fx) {
          this.ring(e.x, e.y, '#ffb347', 34, 18);
          this.flashAt(e.x, e.y, '#ffd28a', 26, 8);
          this.shake = Math.max(this.shake, 4);
        }
        break;
      case 'laser':
        if (fx) this.shake = Math.max(this.shake, 3);
        break;
      case 'pickup':
        if (fx) {
          const t = state.tanks[e.seat];
          this.ring(t.x, t.y, WEAPON_INFO[e.weapon].color, 30, 22);
          this.floaters.push({ x: t.x, y: t.y - 20, text: WEAPON_INFO[e.weapon].name, color: WEAPON_INFO[e.weapon].color, life: 0, max: 60 });
        }
        break;
      case 'crate':
        if (fx) { this.ring(e.x, e.y, WEAPON_INFO[e.weapon].color, 22, 20); for (let k = 0; k < 8; k++) this.spark(e.x, e.y, WEAPON_INFO[e.weapon].color, 1.6); }
        break;
      case 'roundStart':
        this.decals.length = 0;
        this.trails.clear();
        this.reveal = 0;
        for (const t of state.tanks) this.tankFx[t.seat] = { recoil: 0, odo: 0, spawn: 0, smoke: 0 };
        break;
      default:
    }
  }

  // ------------------------------------------------------------ effect kit

  spark(x, y, color, speed = 2.5, seat = -1, hot = false) {
    const a = rnd(0, TAU), v = rnd(0.45, 1) * speed;
    this.particles.push({ k: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rnd(10, 20), size: rnd(1.1, 2), c: color, s: seat, hot, drag: 0.89 });
  }
  /** Wall hit: classic crisp thin sparks (sketch mode tints them to the bullet's own color and scales for gatling/piece). */
  ricochet(x, y, n, seat = -1, scale = 1) {
    if (this.S) {
      for (let k = 0; k < n; k++) {
        const a = rnd(0, TAU), v = rnd(0.4, 1) * 2.4 * scale;
        this.particles.push({
          k: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
          life: 0, max: rnd(10, 22) * (0.65 + 0.35 * scale),
          size: rnd(1, 2) * (0.55 + 0.45 * scale), c: '#fff4d6', s: seat, drag: 0.9,
        });
      }
      return;
    }
    for (let k = 0; k < n; k++) this.spark(x, y, k % 2 ? '#fff4d6' : '#ffd29a', 2.4);
    this.particles.push({ k: 'dust', x, y, vx: rnd(-0.2, 0.2), vy: rnd(-0.2, 0.2), life: 0, max: rnd(14, 22), size: rnd(1.5, 2.5), grow: 0.09, c: '#aab5ac' });
  }
  sparks(x, y, seat, n) { for (let k = 0; k < n; k++) this.spark(x, y, k % 2 ? '#fff4d6' : SEAT_LIGHT[seat] || '#fff', 2.8, seat); }
  puff(x, y, seat) {
    if (this.S) {
      for (let k = 0; k < 3; k++) this.spark(x, y, '#fff4d6', 1.4, seat);
      return;
    }
    for (let k = 0; k < 4; k++) this.particles.push({ k: 'smoke', x, y, vx: rnd(-0.3, 0.3), vy: rnd(-0.3, 0.3), life: 0, max: rnd(14, 24), size: rnd(1.5, 3), grow: 0.1, c: SEAT_LIGHT[seat] || '#ccc' });
  }
  flash(x, y, seat, power) {
    this.flashAt(x, y, SEAT_LIGHT[seat] || '#fff', 14 * power, 5, seat);
    if (!this.S) {
      for (let k = 0; k < 3; k++) this.particles.push({ k: 'smoke', x, y, vx: rnd(-0.4, 0.4), vy: rnd(-0.4, 0.4), life: 0, max: rnd(14, 22), size: rnd(2, 3), grow: 0.12, c: '#b8c0b8' });
    }
  }
  flashAt(x, y, color, r, life, s = -1) { this.particles.push({ k: 'flash', x, y, vx: 0, vy: 0, life: 0, max: life, size: r, c: color, s, seed: rnd(0, 10) }); }
  ring(x, y, color, r, life, s = -1, dashed = false) { this.particles.push({ k: 'ring', x, y, vx: 0, vy: 0, life: 0, max: life, size: r, c: color, s, dashed }); }
  explode(x, y, seat, power) {
    if (this.S) {
      // 简笔慢放爆破：极短干脆的白热爆心闪 + 单主环带轻余波 + 坦克装甲碎裂飞散 + 高速火星 + 淡墨烟团
      this.flashAt(x, y, '#fff2c6', 24 * power, 6, seat);
      this.ring(x, y, '', 40 * power, 22, seat >= 0 ? seat : 1, false);
      this.particles.push({ k: 'ring', x, y, vx: 0, vy: 0, life: 0, max: 28, size: 54 * power, c: '', s: -1, echo: true });
      for (let k = 0; k < 6 * power; k++) {
        const a = rnd(0, TAU), v = rnd(0.3, 1.1) * power;
        this.particles.push({ k: 'puff', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rnd(26, 42), size: rnd(6, 11), grow: 0.22, drag: 0.93 });
      }
      for (let k = 0; k < 14 * power; k++) {
        const a = (k * TAU) / (14 * power) + rnd(-0.16, 0.16), v = rnd(2.2, 5.2) * power;
        this.particles.push({ k: 'fire', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rnd(14, 22), size: rnd(1.3, 2.2), s: k % 3 === 0 ? seat : -1, drag: 0.84 });
      }
      for (let k = 0; k < 12; k++) {
        const a = k * 2.39996 + rnd(-0.18, 0.18), v = rnd(1.8, 4.8) * power;
        this.particles.push({ k: 'debris', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rnd(30, 48), size: rnd(2.6, 5.2), c: '', s: k % 3 === 0 ? -1 : seat, drag: 0.87, rot: rnd(0, TAU), vr: rnd(-0.32, 0.32) });
      }
      this.shake = Math.max(this.shake, 10 * power);
      return;
    }
    this.flashAt(x, y, '#fff2c6', 46 * power, 9);
    this.ring(x, y, '#ffd28a', 54 * power, 24);
    this.ring(x, y, seat >= 0 ? SEAT_COLORS[seat] : '#ff9f43', 34 * power, 32, seat);
    for (let k = 0; k < 30 * power; k++) {
      const a = rnd(0, TAU), v = rnd(0.6, 3.6) * power;
      this.particles.push({ k: 'fire', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rnd(18, 36), size: rnd(3, 7), c: k % 3 ? '#ff9f43' : '#ffd166', drag: 0.9, grow: -0.06 });
    }
    for (let k = 0; k < 16 * power; k++) {
      const a = rnd(0, TAU), v = rnd(0.2, 1.4);
      this.particles.push({ k: 'smoke', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rnd(50, 90), size: rnd(5, 9), grow: 0.16, c: '#59615b', drag: 0.95 });
    }
    if (seat >= 0) for (let k = 0; k < 10; k++) {
      const a = rnd(0, TAU), v = rnd(1.5, 4.2);
      this.particles.push({ k: 'debris', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rnd(30, 55), size: rnd(2, 4), c: k % 2 ? SEAT_COLORS[seat] : SEAT_DARK[seat], s: seat, drag: 0.9, rot: rnd(0, TAU), vr: rnd(-0.4, 0.4) });
    }
    for (let k = 0; k < 14; k++) this.spark(x, y, '#fff4d6', 5 * power);
    this.shake = Math.max(this.shake, 11 * power);
  }

  // ------------------------------------------------------------ layout

  fit(state) {
    if (this.box) return this.fitBox(state);
    const m = state.maze;
    const W = m.cols * m.cell, H = m.rows * m.cell;
    const rect = this.cv.getBoundingClientRect();
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const cw = Math.max(1, Math.round(rect.width * dpr)), ch = Math.max(1, Math.round(rect.height * dpr));
    if (this.cv.width !== cw || this.cv.height !== ch) { this.cv.width = cw; this.cv.height = ch; this.bg = null; }
    // leave room at the top for the DOM scoreboard that floats over the canvas
    const pad = this.padPx * dpr, top = (this.topPx ?? (rect.width < 520 ? 46 : 58)) * dpr;
    const scale = Math.min((cw - pad * 2) / W, (ch - pad - top) / H);
    const v = this.view;
    if (v.scale !== scale || this.mazeRef !== m || v.w !== cw || v.h !== ch) this.bg = null;
    v.scale = scale; v.w = cw; v.h = ch;
    v.ox = (cw - W * scale) / 2; v.oy = top + (ch - pad - top - H * scale) / 2;
    this.dpr = dpr;
  }

  /** Static layer: floor + walls, rendered once per maze/size. */
  buildBackground(state) {
    if (this.S) return this.buildSketchBackground(state);
    const m = state.maze, v = this.view;
    const c = document.createElement('canvas');
    c.width = v.w; c.height = v.h;
    const g = c.getContext('2d');
    // backdrop
    const grd = g.createRadialGradient(v.w / 2, v.h / 2, 0, v.w / 2, v.h / 2, Math.max(v.w, v.h) * 0.7);
    grd.addColorStop(0, '#1b2721'); grd.addColorStop(1, '#0b100d');
    g.fillStyle = grd; g.fillRect(0, 0, v.w, v.h);
    g.save();
    g.translate(v.ox, v.oy); g.scale(v.scale, v.scale);
    const W = m.cols * m.cell, H = m.rows * m.cell;
    // arena floor
    g.shadowColor = '#000'; g.shadowBlur = 30; g.fillStyle = '#18231e'; g.fillRect(0, 0, W, H); g.shadowBlur = 0;
    const fl = g.createLinearGradient(0, 0, W, H);
    fl.addColorStop(0, '#1f2c26'); fl.addColorStop(1, '#16201b');
    g.fillStyle = fl; g.fillRect(0, 0, W, H);
    // cell checker + fine grid
    for (let r = 0; r < m.rows; r++) for (let col = 0; col < m.cols; col++) {
      if ((r + col) % 2) { g.fillStyle = '#ffffff05'; g.fillRect(col * m.cell, r * m.cell, m.cell, m.cell); }
    }
    g.strokeStyle = '#ffffff0a'; g.lineWidth = 1 / v.scale;
    g.beginPath();
    for (let x = 0; x <= W; x += m.cell / 4) { g.moveTo(x, 0); g.lineTo(x, H); }
    for (let y = 0; y <= H; y += m.cell / 4) { g.moveTo(0, y); g.lineTo(W, y); }
    g.stroke();
    // walls: drop shadow, side, top face, rim light
    const walls = m.walls;
    g.fillStyle = '#00000066';
    for (const w of walls) g.fillRect(w[0] + 3, w[1] + 4, w[2] - w[0], w[3] - w[1]);
    for (const w of walls) {
      g.fillStyle = '#3c4c43';
      g.fillRect(w[0], w[1] + 1.5, w[2] - w[0], w[3] - w[1]);
    }
    for (const w of walls) {
      const top = g.createLinearGradient(w[0], w[1], w[2], w[3]);
      top.addColorStop(0, '#93a597'); top.addColorStop(1, '#6f8274');
      g.fillStyle = top;
      g.fillRect(w[0], w[1], w[2] - w[0], w[3] - w[1] - 1.5);
    }
    g.fillStyle = '#d5e3d61f';
    for (const w of walls) g.fillRect(w[0], w[1], w[2] - w[0], 1);
    g.restore();
    // vignette
    const vg = g.createRadialGradient(v.w / 2, v.h / 2, Math.min(v.w, v.h) * 0.35, v.w / 2, v.h / 2, Math.max(v.w, v.h) * 0.75);
    vg.addColorStop(0, '#0000'); vg.addColorStop(1, '#0007');
    g.fillStyle = vg; g.fillRect(0, 0, v.w, v.h);
    this.bg = c;
    this.mazeRef = m;
  }

  // ------------------------------------------------------------ frame

  /** alpha = fraction of the way from the previous tick to the current one. */
  draw(state, alpha = 1, dt = 1 / 60) {
    this.time += dt;
    this.fit(state);
    if (!this.bg || this.mazeRef !== state.maze) this.buildBackground(state);
    const g = this.ctx, v = this.view;
    const k = dt * 60; // effect speed in "60fps frames"
    this.reveal = Math.min(1, this.reveal + dt * 2.2);

    let sx = 0, sy = 0;
    if (this.shake > 0.05) {
      const amp = this.shake * v.scale * 0.5 * (this.S ? this.S.shake : 1);
      sx = rnd(-1, 1) * amp; sy = rnd(-1, 1) * amp;
      this.shake *= Math.pow(0.86, k);
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    if ((sx || sy) && !this.S) { g.fillStyle = '#0b100d'; g.fillRect(0, 0, v.w, v.h); }
    g.drawImage(this.bg, sx, sy);
    g.setTransform(v.scale, 0, 0, v.scale, v.ox + sx, v.oy + sy);

    const m = state.maze;
    // round reveal: a sweeping light across the floor
    if (this.reveal < 1 && !this.S) {
      const W = m.cols * m.cell, H = m.rows * m.cell;
      const x = -W * 0.3 + (W * 1.6) * this.reveal;
      const lg = g.createLinearGradient(x - 80, 0, x + 80, H);
      lg.addColorStop(0, '#fff0'); lg.addColorStop(0.5, '#e8f5e922'); lg.addColorStop(1, '#fff0');
      g.fillStyle = lg; g.fillRect(0, 0, W, H);
    }

    this.drawDecals(g);
    this.drawCrates(g, state);
    this.drawMines(g, state);
    this.drawTanks(g, state, alpha, k);
    this.drawShots(g, state, alpha);
    this.drawBeams(g, state);
    this.drawParticles(g, k);
    // 击杀瞬间的克制电影感聚焦：爆点一闪而过的极轻径向聚焦暗角（随慢放节奏退去）
    if (this.S && this.killPulse > 0.01 && this.killSpot) {
      const W = m.cols * m.cell, H = m.rows * m.cell;
      const kp = this.killPulse;
      g.save();
      g.beginPath(); g.rect(0, 0, W, H); g.clip();
      const rg = g.createRadialGradient(this.killSpot.x, this.killSpot.y, 26, this.killSpot.x, this.killSpot.y, Math.max(W, H) * 0.72);
      rg.addColorStop(0, 'rgba(0,0,0,0)');
      rg.addColorStop(1, hexA(this.S.ink, 0.14 * kp * kp));
      g.fillStyle = rg;
      g.fillRect(0, 0, W, H);
      g.restore();
      this.killPulse = Math.max(0, this.killPulse - dt * 2.1);
    }
    if (this.labels) this.drawLabels(g, state, alpha);
    this.drawFloaters(g, k);
  }

  drawDecals(g) {
    if (this.S) return this.sketchDecals(g);
    for (const d of this.decals) {
      if (d.kind === 'scorch') {
        const rg = g.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r);
        rg.addColorStop(0, '#000a'); rg.addColorStop(0.6, '#0005'); rg.addColorStop(1, '#0000');
        g.fillStyle = rg;
        g.beginPath(); g.arc(d.x, d.y, d.r, 0, TAU); g.fill();
      } else if (d.kind === 'wreck') {
        g.save();
        g.translate(d.x, d.y);
        drawTank(g, d.h * TAU / 4096, d.seat, 0, 0, true, d);
        g.restore();
        if (this.time - d.born < 6 && Math.random() < 0.25) {
          this.particles.push({ k: 'smoke', x: d.x + rnd(-5, 5), y: d.y + rnd(-5, 5), vx: rnd(-0.1, 0.25), vy: rnd(-0.35, -0.1), life: 0, max: rnd(40, 70), size: rnd(3, 5), grow: 0.12, c: '#4b524d', drag: 0.98 });
        }
      }
    }
  }

  drawCrates(g, state) {
    if (this.S) return this.sketchCrates(g, state);
    for (const c of state.crates) {
      const info = WEAPON_INFO[c.weapon];
      const bob = Math.sin(this.time * 3 + c.id) * 1.6;
      const x = c.x, y = c.y + bob;
      g.save();
      g.globalCompositeOperation = 'lighter';
      const halo = g.createRadialGradient(x, y, 0, x, y, 22);
      halo.addColorStop(0, info.color + '55'); halo.addColorStop(1, info.color + '00');
      g.fillStyle = halo; g.beginPath(); g.arc(x, y, 22, 0, TAU); g.fill();
      g.restore();
      g.fillStyle = '#0006'; roundRect(g, c.x - 9 + 2, c.y - 9 + 4, 18, 18, 4); g.fill();
      g.save();
      g.translate(x, y); g.rotate(Math.sin(this.time * 1.4 + c.id) * 0.12);
      const body = g.createLinearGradient(-9, -9, 9, 9);
      body.addColorStop(0, '#3a463f'); body.addColorStop(1, '#232b27');
      g.fillStyle = body; roundRect(g, -9, -9, 18, 18, 4); g.fill();
      g.strokeStyle = info.color; g.lineWidth = 1.4; roundRect(g, -9, -9, 18, 18, 4); g.stroke();
      g.fillStyle = info.color;
      g.font = 'bold 12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(info.glyph, 0, 0.5);
      g.restore();
    }
  }

  drawMines(g, state) {
    if (this.S) return this.sketchMines(g, state);
    for (const mn of state.mines) {
      const armed = mn.armIn <= 0;
      const col = SEAT_COLORS[mn.owner];
      g.fillStyle = '#0007'; g.beginPath(); g.arc(mn.x + 1.5, mn.y + 2, RULES.mineRadius * 0.55, 0, TAU); g.fill();
      g.fillStyle = '#2b312d'; g.beginPath(); g.arc(mn.x, mn.y, RULES.mineRadius * 0.55, 0, TAU); g.fill();
      g.strokeStyle = col; g.lineWidth = 1.5; g.beginPath(); g.arc(mn.x, mn.y, RULES.mineRadius * 0.55, 0, TAU); g.stroke();
      const blink = armed ? (Math.sin(this.time * 9 + mn.id) > 0 ? 1 : 0.25) : 0.3;
      g.save(); g.globalCompositeOperation = 'lighter';
      const lg = g.createRadialGradient(mn.x, mn.y, 0, mn.x, mn.y, 9);
      lg.addColorStop(0, `rgba(255,80,60,${0.9 * blink})`); lg.addColorStop(1, 'rgba(255,80,60,0)');
      g.fillStyle = lg; g.beginPath(); g.arc(mn.x, mn.y, 9, 0, TAU); g.fill();
      if (armed) {
        const pr = (this.time * 0.8 + mn.id * 0.13) % 1;
        g.strokeStyle = `rgba(255,120,90,${0.35 * (1 - pr)})`; g.lineWidth = 1;
        g.beginPath(); g.arc(mn.x, mn.y, RULES.mineRadius * (0.6 + pr * 0.9), 0, TAU); g.stroke();
      }
      g.restore();
    }
  }

  drawTanks(g, state, alpha, k) {
    if (this.S) return this.sketchTanks(g, state, alpha, k);
    for (const t of state.tanks) {
      if (!t.alive) continue;
      const p = this.prevTanks[t.seat];
      const x = p && p.alive ? p.x + (t.x - p.x) * alpha : t.x;
      const y = p && p.alive ? p.y + (t.y - p.y) * alpha : t.y;
      const h = p && p.alive ? lerpAngle(p.h, t.heading, alpha) : t.heading;
      const fxs = this.tankFx[t.seat] || { recoil: 0, odo: 0, spawn: 1 };
      fxs.spawn = Math.min(1, fxs.spawn + 0.05 * k);
      fxs.recoil *= Math.pow(0.8, k);
      const a = h * TAU / 4096;
      const sc = 0.7 + 0.3 * easeOut(fxs.spawn);

      // spawn beacon: a ring that closes in on the tank
      if (fxs.spawn < 1) {
        g.save();
        g.strokeStyle = hexA(SEAT_COLORS[t.seat], 0.8 * (1 - fxs.spawn)); g.lineWidth = 1.5;
        g.beginPath(); g.arc(x, y, 16 + 26 * (1 - easeOut(fxs.spawn)), 0, TAU); g.stroke();
        g.restore();
      }

      g.save();
      g.translate(x, y);
      g.scale(sc, sc);
      drawTank(g, a, t.seat, fxs.odo, fxs.recoil, false);
      // carried weapon: a small coloured lamp on the turret hatch
      const w = t.weapon || (t.burst > 0 ? 'gatling' : t.shellId ? 'frag' : null);
      if (w) {
        const pulse = 0.55 + 0.45 * Math.sin(this.time * 7);
        const lx = Math.cos(a) * -4 - Math.sin(a) * -2.2, ly = Math.sin(a) * -4 + Math.cos(a) * -2.2;
        g.save(); g.globalCompositeOperation = 'lighter';
        const lg = g.createRadialGradient(lx, ly, 0, lx, ly, 6);
        lg.addColorStop(0, hexA(WEAPON_INFO[w].color, 0.9 * pulse)); lg.addColorStop(1, hexA(WEAPON_INFO[w].color, 0));
        g.fillStyle = lg; g.beginPath(); g.arc(lx, ly, 6, 0, TAU); g.fill();
        g.restore();
        g.fillStyle = WEAPON_INFO[w].color; g.beginPath(); g.arc(lx, ly, 1.7, 0, TAU); g.fill();
      }
      g.restore();
    }
  }

  drawShots(g, state, alpha) {
    if (this.S) return this.sketchShots(g, state, alpha);
    g.save();
    g.lineCap = 'round';
    for (const s of state.shots) {
      const p = this.prevShots.get(s.id);
      // interpolate only if no bounce happened (heading unchanged)
      const x = p && p.h === s.h ? p.x + (s.x - p.x) * alpha : s.x;
      const y = p && p.h === s.h ? p.y + (s.y - p.y) * alpha : s.y;

      if (s.kind === 'missile') {
        g.save();
        g.translate(x, y); g.rotate(s.h * TAU / 4096);
        g.fillStyle = '#0007'; g.beginPath(); g.ellipse(1.5, 2.5, 7, 3, 0, 0, TAU); g.fill();
        g.fillStyle = '#d9e4dc'; g.beginPath(); g.moveTo(8, 0); g.lineTo(-5, -3.2); g.lineTo(-5, 3.2); g.closePath(); g.fill();
        g.strokeStyle = '#1a201c'; g.lineWidth = 0.8; g.stroke();
        g.fillStyle = SEAT_COLORS[s.owner]; g.fillRect(-6, -3.6, 3, 7.2);
        g.globalCompositeOperation = 'lighter';
        const fl = g.createRadialGradient(-8, 0, 0, -8, 0, 7);
        fl.addColorStop(0, '#fff3c4'); fl.addColorStop(0.4, '#ff9f43aa'); fl.addColorStop(1, '#ff6b0000');
        g.fillStyle = fl; g.beginPath(); g.arc(-8, 0, 6 + Math.random() * 2, 0, TAU); g.fill();
        g.restore();
        continue;
      }

      const piece = s.kind === 'piece', frag = s.kind === 'frag', gat = s.kind === 'gatling';
      const tone = piece ? '#ffb347' : gat ? '#ffd166' : SEAT_LIGHT[s.owner];
      const r = piece ? s.r * 0.9 : gat ? s.r : frag ? s.r * 0.95 : s.r * 0.92;

      // motion streak: a short tapered smear behind the shell (normal blending, no glow)
      const tr = this.trails.get(s.id);
      if (tr && tr.length >= 4) {
        const n = tr.length / 2;
        for (let i = 1; i < n; i++) {
          const f = i / n;
          const x0 = tr[(i - 1) * 2], y0 = tr[(i - 1) * 2 + 1];
          const x1 = i === n - 1 ? x : tr[i * 2], y1 = i === n - 1 ? y : tr[i * 2 + 1];
          g.strokeStyle = hexA(tone, 0.28 * f * f);
          g.lineWidth = r * 2 * (0.25 + 0.75 * f);
          g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        }
      }

      // last leg of any bounce-capped shot: it flickers, the next wall absorbs it
      const lastLeg = s.bounces === 0;
      const vis = lastLeg ? 0.55 + 0.45 * (Math.sin(this.time * 26) > 0 ? 1 : 0) : 1;

      // contact shadow (shells fly just above the floor)
      g.fillStyle = hexA('#000000', 0.45 * vis);
      g.beginPath(); g.arc(x + 1.3, y + 1.9, r, 0, TAU); g.fill();
      // shell: dark rim, team-tinted body, one specular glint from the top-left light
      g.globalAlpha = vis;
      g.fillStyle = '#0e1411';
      g.beginPath(); g.arc(x, y, r + 0.7, 0, TAU); g.fill();
      const body = g.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r);
      body.addColorStop(0, '#ffffff'); body.addColorStop(0.45, tone); body.addColorStop(1, piece || gat ? tone : SEAT_MID[s.owner]);
      g.fillStyle = frag ? '#2a302c' : body;
      g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
      if (frag) {
        // fused shell: dark casing, blinking fuse lamp, armed ring
        const blink = Math.sin(this.time * 14) > 0;
        g.fillStyle = blink ? '#ffb347' : '#7a4a1c';
        g.beginPath(); g.arc(x, y, r * 0.42, 0, TAU); g.fill();
        const pr = (this.time * 2.4) % 1;
        g.strokeStyle = hexA('#ffb347', 0.5 * (1 - pr)); g.lineWidth = 1;
        g.beginPath(); g.arc(x, y, r + 2 + pr * 9, 0, TAU); g.stroke();
      }
      g.globalAlpha = 1;
    }
    g.restore();
  }

  drawBeams(g, state) {
    if (this.S) return this.sketchBeams(g, state);
    const chargeBeams = state.chargeBeams || [];
    if (chargeBeams.length) {
      g.save();
      g.lineJoin = 'round'; g.lineCap = 'round';
      for (const b of chargeBeams) {
        if (!b.pts || b.pts.length < 4) continue;
        const p = 1 - b.fireIn / Math.max(1, RULES.laserChargeTicks || 18); // 0 -> 1 as fire approaches
        const pulse = 0.55 + 0.45 * Math.sin(this.time * (18 + p * 30));
        const col = SEAT_COLORS[b.owner] || '#ff5d8f';
        const path = () => { g.beginPath(); g.moveTo(b.pts[0], b.pts[1]); for (let i = 2; i < b.pts.length; i += 2) g.lineTo(b.pts[i], b.pts[i + 1]); };
        g.setLineDash([6, 4]);
        g.strokeStyle = hexA('#ff3b6b', (0.35 + 0.45 * p) * pulse);
        g.lineWidth = 1.4 + p * 1.4;
        path(); g.stroke();
        g.setLineDash([]);
        g.strokeStyle = hexA(col, (0.25 + 0.4 * p) * pulse);
        g.lineWidth = 4 * (0.4 + 0.6 * p);
        path(); g.stroke();
        // charging glow at tank origin
        const t = state.tanks[b.owner];
        if (t && t.alive) {
          const mx = t.x + COS[t.heading] * RULES.barrelLength, my = t.y + SIN[t.heading] * RULES.barrelLength;
          g.save(); g.globalCompositeOperation = 'lighter';
          const rg = g.createRadialGradient(mx, my, 0, mx, my, 5 + 8 * p);
          rg.addColorStop(0, `rgba(255,255,255,${0.5 + 0.5 * p})`);
          rg.addColorStop(0.5, hexA('#ff5d8f', 0.55 * p));
          rg.addColorStop(1, 'rgba(255,93,143,0)');
          g.fillStyle = rg; g.beginPath(); g.arc(mx, my, 5 + 8 * p, 0, TAU); g.fill();
          g.restore();
        }
      }
      g.restore();
    }
    if (!state.beams.length) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.lineJoin = 'round'; g.lineCap = 'round';
    for (const b of state.beams) {
      const f = b.ttl / RULES.laserShowTicks;
      const col = SEAT_COLORS[b.owner];
      const path = () => { g.beginPath(); g.moveTo(b.pts[0], b.pts[1]); for (let i = 2; i < b.pts.length; i += 2) g.lineTo(b.pts[i], b.pts[i + 1]); };
      for (const [w, a] of [[14, 0.12], [7, 0.3], [3, 0.7]]) { g.strokeStyle = hexA(col, a * f); g.lineWidth = w * (0.6 + 0.4 * f); path(); g.stroke(); }
      g.strokeStyle = `rgba(255,255,255,${0.95 * f})`; g.lineWidth = 1.2; path(); g.stroke();
      // bounce points glow
      for (let i = 2; i < b.pts.length - 2; i += 2) {
        const rg = g.createRadialGradient(b.pts[i], b.pts[i + 1], 0, b.pts[i], b.pts[i + 1], 8);
        rg.addColorStop(0, `rgba(255,255,255,${0.8 * f})`); rg.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = rg; g.beginPath(); g.arc(b.pts[i], b.pts[i + 1], 8, 0, TAU); g.fill();
      }
    }
    g.restore();
  }

  drawParticles(g, k) {
    const ps = this.particles;
    let w = 0;
    // smoke & dust & debris first (normal blending), then additive light
    for (const p of ps) {
      p.life += k;
      if (p.life >= p.max) continue;
      const d = p.drag ? Math.pow(p.drag, k) : 1;
      p.vx *= d; p.vy *= d;
      p.x += p.vx * k; p.y += p.vy * k;
      if (p.grow) p.size = Math.max(0.2, p.size + p.grow * k);
      if (p.vr) p.rot += p.vr * k;
      ps[w++] = p;
    }
    ps.length = w;
    if (this.S) { this.sketchParticles(g); if (ps.length > 1600) ps.splice(0, ps.length - 1600); return; }
    for (const p of ps) {
      const f = 1 - p.life / p.max;
      if (p.k === 'smoke' || p.k === 'dust') {
        g.fillStyle = hexA(p.c, (p.k === 'dust' ? 0.25 : 0.35) * f);
        g.beginPath(); g.arc(p.x, p.y, p.size, 0, TAU); g.fill();
      } else if (p.k === 'debris') {
        g.save(); g.translate(p.x, p.y); g.rotate(p.rot);
        g.fillStyle = hexA(p.c, Math.min(1, f * 1.5)); g.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.66);
        g.restore();
      }
    }
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const p of ps) {
      const f = 1 - p.life / p.max;
      if (p.k === 'fire') {
        const rg = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size * 1.6);
        rg.addColorStop(0, hexA('#fff3c4', 0.9 * f)); rg.addColorStop(0.4, hexA(p.c, 0.7 * f)); rg.addColorStop(1, hexA(p.c, 0));
        g.fillStyle = rg; g.beginPath(); g.arc(p.x, p.y, p.size * 1.6, 0, TAU); g.fill();
      } else if (p.k === 'spark') {
        g.strokeStyle = hexA(p.c, f); g.lineWidth = p.size;
        g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x - p.vx * 2.2, p.y - p.vy * 2.2); g.stroke();
      } else if (p.k === 'flash') {
        const r = p.size * (0.6 + 0.4 * f);
        const rg = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
        rg.addColorStop(0, hexA('#ffffff', f)); rg.addColorStop(0.3, hexA(p.c, 0.7 * f)); rg.addColorStop(1, hexA(p.c, 0));
        g.fillStyle = rg; g.beginPath(); g.arc(p.x, p.y, r, 0, TAU); g.fill();
      } else if (p.k === 'ring') {
        const e = easeOut(1 - f);
        g.strokeStyle = hexA(p.c, 0.8 * f); g.lineWidth = 1 + 3 * f;
        g.beginPath(); g.arc(p.x, p.y, p.size * e, 0, TAU); g.stroke();
      }
    }
    g.restore();
    if (ps.length > 1600) ps.splice(0, ps.length - 1600);
  }

  drawLabels(g, state, alpha) {
    g.save();
    g.font = '600 9px system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'bottom';
    for (const t of state.tanks) {
      if (!t.alive) continue;
      const p = this.prevTanks[t.seat];
      const x = p && p.alive ? p.x + (t.x - p.x) * alpha : t.x;
      const y = (p && p.alive ? p.y + (t.y - p.y) * alpha : t.y) - 21;
      const name = this.names[t.seat] || `P${t.seat + 1}`;
      const wd = g.measureText(name).width + 10;
      g.fillStyle = '#0b100dcc'; roundRect(g, x - wd / 2, y - 11, wd, 12, 6); g.fill();
      g.fillStyle = SEAT_LIGHT[t.seat]; g.fillText(name, x, y);
    }
    g.restore();
  }

  drawFloaters(g, k) {
    if (this.S) return this.sketchFloaters(g, k);
    const out = [];
    g.save();
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const f of this.floaters) {
      f.life += k;
      if (f.life >= f.max) continue;
      const t = f.life / f.max;
      const pop = f.big ? 1 + 0.35 * Math.max(0, 1 - t / 0.12) : 1;
      g.font = `700 ${(f.big ? 13 : 10.5) * pop}px system-ui, sans-serif`;
      g.globalAlpha = t < 0.12 ? t / 0.12 : 1 - Math.max(0, (t - 0.6) / 0.4);
      g.fillStyle = '#0009'; g.fillText(f.text, f.x + 1, f.y - t * 16 + 1);
      g.fillStyle = f.color; g.fillText(f.text, f.x, f.y - t * 16);
      out.push(f);
    }
    g.restore();
    this.floaters = out;
  }
  // ------------------------------------------------------------ 简笔皮肤（首页用）
  // 动画和特效的种类跟原版完全一样（插值、履带、后坐、开火、反弹火花、爆炸、烟、残骸、震屏、飘字），
  // 只是换了画法：纸面配色；不用叠加发光；不画立体阴影和渐变；烟是空心圈，火是几笔短线，
  // 闪光是放射线；震屏按 skin.shake 减弱。

  /** 首页用：画在别人画布里 box 那一块，不改画布尺寸。 */
  fitBox(state) {
    const m = state.maze, b = this.box, dpr = b.dpr || 1, v = this.view;
    const W = m.cols * m.cell, H = m.rows * m.cell, cw = this.cv.width, ch = this.cv.height;
    const scale = Math.min((b.w * dpr) / W, (b.h * dpr) / H);
    if (v.scale !== scale || this.mazeRef !== m || v.w !== cw || v.h !== ch) this.bg = null;
    v.scale = scale; v.w = cw; v.h = ch;
    v.ox = b.x * dpr + (b.w * dpr - W * scale) / 2;
    v.oy = b.y * dpr + (b.h * dpr - H * scale) / 2;
    this.dpr = dpr;
  }

  seatInk(i) { return (this.S.seats && this.S.seats[i]) || this.S.ink; }

  buildSketchBackground(state) {
    const m = state.maze, v = this.view, S = this.S;
    const c = document.createElement('canvas');
    c.width = v.w; c.height = v.h;
    const g = c.getContext('2d');
    g.translate(v.ox, v.oy); g.scale(v.scale, v.scale);
    const px = 1 / v.scale;
    const W = m.cols * m.cell, H = m.rows * m.cell;
    // 迷宫底板用微提亮的绘图纸色，与坦克大战/将军棋共享同一套沙盘质感
    g.fillStyle = S.bg;
    g.fillRect(0, 0, W, H);
    // 格子交点细微点阵
    g.fillStyle = S.grid;
    for (let r = 0; r <= m.rows; r++) for (let col = 0; col <= m.cols; col++) g.fillRect(col * m.cell - 1.5 * px, r * m.cell - 1.5 * px, 3 * px, 3 * px);
    // 墙：一块实心墨色，没有投影和斜面
    g.fillStyle = S.wall;
    for (const w of m.walls) g.fillRect(w[0], w[1], w[2] - w[0], w[3] - w[1]);
    // 四角外侧图纸裁切短线
    const gap = 3 * px, len = 5 * px;
    g.strokeStyle = hexA(S.ink, 0.22); g.lineWidth = px;
    g.beginPath();
    g.moveTo(-gap - len, 0); g.lineTo(-gap, 0); g.moveTo(0, -gap - len); g.lineTo(0, -gap);
    g.moveTo(W + gap, 0); g.lineTo(W + gap + len, 0); g.moveTo(W, -gap - len); g.lineTo(W, -gap);
    g.moveTo(-gap - len, H); g.lineTo(-gap, H); g.moveTo(0, H + gap); g.lineTo(0, H + gap + len);
    g.moveTo(W + gap, H); g.lineTo(W + gap + len, H); g.moveTo(W, H + gap); g.lineTo(W, H + gap + len);
    g.stroke();
    this.bg = c;
    this.mazeRef = m;
  }

  sketchDecals(g) {
    const S = this.S;
    for (const d of this.decals) {
      if (d.kind === 'scorch') {
        // 坦克被炸碎后不留笨重灰残骸，只留一块干净克制的地面焦印 + 败方本色细叉与 3 粒静止碎屑
        const col = Number.isInteger(d.seat) ? this.seatInk(d.seat) : S.faint;
        g.save();
        const rg = g.createRadialGradient(d.x, d.y, 1, d.x, d.y, d.r * 0.62);
        rg.addColorStop(0, hexA(S.ink, 0.13));
        rg.addColorStop(0.6, hexA(S.ink, 0.05));
        rg.addColorStop(1, hexA(S.ink, 0));
        g.fillStyle = rg;
        g.beginPath(); g.arc(d.x, d.y, d.r * 0.62, 0, TAU); g.fill();
        g.strokeStyle = hexA(col, 0.55); g.lineWidth = 1.25; g.lineCap = 'round';
        const cr = 4.2;
        g.beginPath();
        g.moveTo(d.x - cr, d.y - cr); g.lineTo(d.x + cr, d.y + cr);
        g.moveTo(d.x + cr, d.y - cr); g.lineTo(d.x - cr, d.y + cr);
        g.stroke();
        // 3 粒极小的静止焦炭微粒，交代爆点又不显得脏乱
        g.fillStyle = hexA(col, 0.38);
        for (let k = 0; k < 3; k++) {
          const a = d.rot + k * 2.15, dist = 7.5 + (k % 2) * 3.5;
          g.fillRect(d.x + Math.cos(a) * dist - 1, d.y + Math.sin(a) * dist - 1, 2, 2);
        }
        g.restore();
      }
    }
  }

  sketchCrates(g, state) {
    const S = this.S;
    for (const c of state.crates) {
      const info = WEAPON_INFO[c.weapon];
      g.save();
      g.translate(c.x, c.y + Math.sin(this.time * 3 + c.id) * 1.6); g.rotate(Math.sin(this.time * 1.4 + c.id) * 0.12);
      g.fillStyle = S.bg; roundRect(g, -9, -9, 18, 18, 4); g.fill();
      g.strokeStyle = S.ink; g.lineWidth = 1.3; g.stroke();
      g.fillStyle = S.ink;
      g.font = 'bold 12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(info.glyph, 0, 0.5);
      g.restore();
    }
  }

  sketchMines(g, state) {
    const S = this.S, r0 = RULES.mineRadius * 0.55;
    for (const mn of state.mines) {
      const armed = mn.armIn <= 0, col = this.seatInk(mn.owner);
      g.fillStyle = S.bg; g.beginPath(); g.arc(mn.x, mn.y, r0, 0, TAU); g.fill();
      g.strokeStyle = col; g.lineWidth = 1.5; g.stroke();
      const on = armed && Math.sin(this.time * 9 + mn.id) > 0;
      g.fillStyle = on ? S.accent : col; g.beginPath(); g.arc(mn.x, mn.y, 2.2, 0, TAU); g.fill();
      if (armed) {
        const pr = (this.time * 0.8 + mn.id * 0.13) % 1;
        g.strokeStyle = hexA(S.faint, 0.5 * (1 - pr)); g.lineWidth = 1;
        g.beginPath(); g.arc(mn.x, mn.y, RULES.mineRadius * (0.6 + pr * 0.9), 0, TAU); g.stroke();
      }
    }
  }

  sketchTanks(g, state, alpha, k) {
    const S = this.S;
    for (const t of state.tanks) {
      if (!t.alive) continue;
      const p = this.prevTanks[t.seat];
      const x = p && p.alive ? p.x + (t.x - p.x) * alpha : t.x;
      const y = p && p.alive ? p.y + (t.y - p.y) * alpha : t.y;
      const h = p && p.alive ? lerpAngle(p.h, t.heading, alpha) : t.heading;
      const fxs = this.tankFx[t.seat] || { recoil: 0, odo: 0, spawn: 1 };
      fxs.spawn = Math.min(1, fxs.spawn + 0.05 * k);
      fxs.recoil *= Math.pow(0.8, k);
      const a = h * TAU / 4096;
      const sc = 0.7 + 0.3 * easeOut(fxs.spawn);
      if (fxs.spawn < 1) {
        g.strokeStyle = hexA(this.seatInk(t.seat), 0.8 * (1 - fxs.spawn)); g.lineWidth = 1.5;
        g.beginPath(); g.arc(x, y, 16 + 26 * (1 - easeOut(fxs.spawn)), 0, TAU); g.stroke();
      }
      g.save();
      g.translate(x, y);
      g.scale(sc, sc);
      drawTankSketch(g, a, t.seat, fxs.odo, fxs.recoil, false, null, S);
      // 带着特殊武器：圆形炮塔正中点一枚高反差纸色小圆芯（黑车和红车上都一眼可见）
      const w = t.weapon || (t.burst > 0 ? 'gatling' : t.shellId ? 'frag' : null);
      if (w) {
        const lx = Math.cos(a) * -1.0, ly = Math.sin(a) * -1.0;
        g.fillStyle = S.bg; g.beginPath(); g.arc(lx, ly, 2.2, 0, TAU); g.fill();
      }
      g.restore();
    }
  }

  sketchShots(g, state, alpha) {
    const S = this.S;
    g.save();
    g.lineCap = 'round';
    for (const s of state.shots) {
      const p = this.prevShots.get(s.id);
      const x = p && p.h === s.h ? p.x + (s.x - p.x) * alpha : s.x;
      const y = p && p.h === s.h ? p.y + (s.y - p.y) * alpha : s.y;
      const col = this.seatInk(s.owner);
      if (s.kind === 'missile') {
        g.save();
        g.translate(x, y); g.rotate(s.h * TAU / 4096);
        g.fillStyle = S.bg; g.strokeStyle = S.ink; g.lineWidth = 1;
        g.beginPath(); g.moveTo(8, 0); g.lineTo(-5, -3.2); g.lineTo(-5, 3.2); g.closePath(); g.fill(); g.stroke();
        g.fillStyle = col; g.fillRect(-6, -3.6, 3, 7.2);
        const fl = 4 + Math.random() * 3;
        g.strokeStyle = S.accent; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(-7, -1.6); g.lineTo(-7 - fl, 0); g.lineTo(-7, 1.6); g.stroke();
        g.restore();
        continue;
      }
      const piece = s.kind === 'piece', frag = s.kind === 'frag', gat = s.kind === 'gatling';
      const r = piece ? s.r * 0.9 : gat ? s.r : frag ? s.r * 0.95 : s.r * 0.92;
      // 拖尾：同一种画法，只是用席位色、不发光
      const tr = this.trails.get(s.id);
      if (tr && tr.length >= 4) {
        const n = tr.length / 2;
        for (let i = 1; i < n; i++) {
          const f = i / n;
          const x0 = tr[(i - 1) * 2], y0 = tr[(i - 1) * 2 + 1];
          const x1 = i === n - 1 ? x : tr[i * 2], y1 = i === n - 1 ? y : tr[i * 2 + 1];
          g.strokeStyle = hexA(col, 0.32 * f * f);
          g.lineWidth = r * 2 * (0.25 + 0.75 * f);
          g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        }
      }
      const lastLeg = s.bounces === 0;
      g.globalAlpha = lastLeg ? 0.55 + 0.45 * (Math.sin(this.time * 26) > 0 ? 1 : 0) : 1;
      if (frag) {
        g.fillStyle = S.bg; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
        g.strokeStyle = col; g.lineWidth = 1.3; g.stroke();
        g.fillStyle = Math.sin(this.time * 14) > 0 ? S.accent : col;
        g.beginPath(); g.arc(x, y, r * 0.42, 0, TAU); g.fill();
        const pr = (this.time * 2.4) % 1;
        g.strokeStyle = hexA(S.accent, 0.5 * (1 - pr)); g.lineWidth = 1;
        g.beginPath(); g.arc(x, y, r + 2 + pr * 9, 0, TAU); g.stroke();
      } else {
        g.fillStyle = col; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
      }
      g.globalAlpha = 1;
    }
    g.restore();
  }

  sketchBeams(g, state) {
    g.save();
    g.lineJoin = 'round'; g.lineCap = 'round';
    const path = (pts) => { g.beginPath(); g.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]); };
    for (const b of state.chargeBeams || []) {
      if (!b.pts || b.pts.length < 4) continue;
      const p = 1 - b.fireIn / Math.max(1, RULES.laserChargeTicks || 18);
      g.setLineDash([6, 4]);
      g.strokeStyle = hexA(this.seatInk(b.owner), 0.3 + 0.5 * p); g.lineWidth = 1 + p;
      path(b.pts); g.stroke();
      g.setLineDash([]);
    }
    for (const b of state.beams) {
      const f = b.ttl / RULES.laserShowTicks, col = this.seatInk(b.owner);
      g.strokeStyle = hexA(col, 0.9 * f); g.lineWidth = 1 + 2.5 * f;
      path(b.pts); g.stroke();
      g.fillStyle = hexA(col, f);
      for (let i = 2; i < b.pts.length - 2; i += 2) { g.beginPath(); g.arc(b.pts[i], b.pts[i + 1], 2.5, 0, TAU); g.fill(); }
    }
    g.restore();
  }

  sketchParticles(g) {
    const S = this.S;
    g.save();
    g.lineCap = 'round';
    for (const p of this.particles) {
      const f = 1 - p.life / p.max;
      if (p.k === 'puff' || p.k === 'smoke') {
        // 柔墨烟雾：极淡的实心晕染云团，不再画空心肥皂泡
        g.fillStyle = hexA(S.faint, (p.k === 'puff' ? 0.14 : 0.1) * f * f);
        g.beginPath(); g.arc(p.x, p.y, p.size, 0, TAU); g.fill();
      } else if (p.k === 'dust') {
        // 微型方形尘粒
        const s = Math.max(1, p.size * 0.55 * f);
        g.fillStyle = hexA(S.faint, 0.35 * f);
        g.fillRect(p.x - s / 2, p.y - s / 2, s, s);
      } else if (p.k === 'debris') {
        const dCol = p.s >= 0 ? ((S.armors && S.armors[p.s]) || this.seatInk(p.s)) : (S.hardware || S.ink);
        g.save(); g.translate(p.x, p.y); g.rotate(p.rot);
        g.fillStyle = hexA(dCol, Math.min(1, f * 1.45));
        g.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.66);
        g.restore();
      } else if (p.k === 'fire') {
        // 爆破弹片火线：顺速度拖尾，朱红与受害方装甲色交错
        const col = p.s >= 0 ? ((S.armors && S.armors[p.s]) || this.seatInk(p.s)) : S.accent;
        g.strokeStyle = hexA(col, 0.92 * f); g.lineWidth = Math.max(0.9, (p.size || 1.6) * f);
        g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x - p.vx * 3.1, p.y - p.vy * 3.1); g.stroke();
      } else if (p.k === 'spark') {
        // 还原最开始那版干脆细火星，只是颜色随子弹本色（橙弹橙火星、黑弹墨火星）
        const col = p.s >= 0 ? this.seatInk(p.s) : S.ink;
        g.strokeStyle = hexA(col, f); g.lineWidth = Math.max(0.8, p.size * 0.7);
        g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x - p.vx * 2.2, p.y - p.vy * 2.2); g.stroke();
      } else if (p.k === 'flash') {
        // 炮口/爆炸瞬闪：干脆利落的白热核+本色边缘（去掉廉价的 16 角静止锯齿星）
        const q = 1 - f;
        const col = p.s >= 0 ? ((S.armors && S.armors[p.s]) || this.seatInk(p.s)) : S.accent;
        if (p.size <= 18) {
          const r = p.size * (0.45 + 0.55 * easeOut(q)) * (1 - q * 0.35);
          g.fillStyle = hexA(col, 0.85 * f);
          g.beginPath();
          g.moveTo(p.x, p.y - r * 0.55); g.lineTo(p.x + r * 0.55, p.y);
          g.lineTo(p.x, p.y + r * 0.55); g.lineTo(p.x - r * 0.55, p.y);
          g.closePath(); g.fill();
        } else {
          const r = p.size * (0.35 + 0.65 * easeOut(q));
          g.fillStyle = hexA(S.bg, 0.92 * f);
          g.beginPath(); g.arc(p.x, p.y, r, 0, TAU); g.fill();
          g.strokeStyle = hexA(col, 0.95 * f); g.lineWidth = Math.max(1.2, 3.2 * f);
          g.stroke();
        }
      } else if (p.k === 'ring') {
        const e = easeOut(1 - f);
        const col = p.s >= 0 ? ((S.armors && S.armors[p.s]) || this.seatInk(p.s)) : S.ink;
        if (p.echo) {
          g.strokeStyle = hexA(col, 0.34 * f); g.lineWidth = Math.max(0.7, 1.1 * f);
        } else {
          g.strokeStyle = hexA(col, 0.88 * f); g.lineWidth = Math.max(0.7, 0.6 + 2.1 * f);
        }
        g.beginPath(); g.arc(p.x, p.y, Math.max(1, p.size * e), 0, TAU); g.stroke();
      }
    }
    g.restore();
  }

  sketchFloaters(g, k) {
    const S = this.S, out = [];
    g.save();
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const f of this.floaters) {
      f.life += k;
      if (f.life >= f.max) continue;
      const t = f.life / f.max;
      const pop = f.big ? 1 + 0.35 * Math.max(0, 1 - t / 0.12) : 1;
      g.font = `700 ${(f.big ? 13 : 10.5) * pop}px MiSans, system-ui, sans-serif`;
      g.globalAlpha = t < 0.12 ? t / 0.12 : 1 - Math.max(0, (t - 0.6) / 0.4);
      g.fillStyle = Number.isInteger(f.s) ? this.seatInk(f.s) : S.ink;
      g.fillText(f.text, f.x, f.y - t * 16);
      out.push(f);
    }
    g.restore();
    this.floaters = out;
  }

}

// ---------------------------------------------------------------- helpers

/** A wreck remembers where its turret landed (blown off, rotated) and how charred it is. */
function wreckDecal(x, y, h, seat, born) {
  const ang = rnd(0, TAU), dist = rnd(9, 15);
  return { kind: 'wreck', x, y, h, seat, born, tx: Math.cos(ang) * dist, ty: Math.sin(ang) * dist, tr: rnd(-1.6, 1.6) };
}

/** Light comes from the top-left of the screen: return a local-space gradient axis for rotation a. */
function lightAxis(a, len) {
  // world direction (-1,-1)/sqrt2 rotated into the tank's frame
  const c = Math.cos(-a), s = Math.sin(-a), wx = -Math.SQRT1_2, wy = -Math.SQRT1_2;
  const lx = wx * c - wy * s, ly = wx * s + wy * c;
  return [lx * len, ly * len, -lx * len, -ly * len];
}

/**
 * Top-down tank, facing +x after rotation a, origin at the hull centre.
 * Proportions follow the hitbox (tankLength x tankWidth): two track runs, a
 * hull with a sloped glacis and an engine deck, a low turret set slightly
 * back, a barrel with a muzzle brake. wreck = charred colours, turret blown off.
 */
function drawTank(g, a, seat, odo, recoil, wreck, d) {
  const col = wreck ? '#3b3f3b' : SEAT_COLORS[seat];
  const mid = wreck ? '#2e322f' : SEAT_MID[seat];
  const dark = wreck ? '#1d201e' : SEAT_DARK[seat];
  const light = wreck ? '#4a4f4a' : SEAT_LIGHT[seat];

  // soft contact shadow, world-space offset (light from top-left)
  g.save();
  g.translate(2.2, 3.2); g.rotate(a);
  g.fillStyle = '#00000038'; roundRect(g, -HL - 1.5, -HW - 1.5, HL * 2 + 3, HW * 2 + 3, 6); g.fill();
  g.fillStyle = '#00000055'; roundRect(g, -HL, -HW, HL * 2, HW * 2, 4); g.fill();
  g.restore();

  g.save();
  g.rotate(a);
  const TW = 5.6; // track width
  // tracks
  for (const side of [-1, 1]) {
    const y0 = side < 0 ? -HW : HW - TW;
    g.fillStyle = wreck ? '#151716' : '#161a18';
    roundRect(g, -HL, y0, HL * 2, TW, 2.4); g.fill();
    g.save();
    roundRect(g, -HL, y0, HL * 2, TW, 2.4); g.clip();
    g.fillStyle = wreck ? '#262927' : '#353d38';
    const off = ((odo % 3.2) + 3.2) % 3.2;
    for (let xx = -HL - 3.2 + off; xx < HL; xx += 3.2) g.fillRect(xx, y0 + 0.7, 1.7, TW - 1.4);
    g.restore();
  }
  // hull: sloped front corners, rounded rear
  const x0 = -HL + 1, x1 = HL - 1, y0 = -HW + 3.2, y1 = HW - 3.2, ch = 3.4;
  const hull = () => {
    g.beginPath();
    g.moveTo(x0 + 2, y0);
    g.lineTo(x1 - ch, y0); g.lineTo(x1, y0 + ch);
    g.lineTo(x1, y1 - ch); g.lineTo(x1 - ch, y1);
    g.lineTo(x0 + 2, y1); g.quadraticCurveTo(x0, y1, x0, y1 - 2);
    g.lineTo(x0, y0 + 2); g.quadraticCurveTo(x0, y0, x0 + 2, y0);
    g.closePath();
  };
  const [ax, ay, bx, by] = lightAxis(a, HL);
  const hg = g.createLinearGradient(ax, ay, bx, by);
  hg.addColorStop(0, light); hg.addColorStop(0.45, col); hg.addColorStop(1, mid);
  hull(); g.fillStyle = hg; g.fill();
  g.strokeStyle = dark; g.lineWidth = 0.9; g.stroke();
  // glacis plate line + engine deck slats
  g.strokeStyle = hexA('#000000', wreck ? 0.35 : 0.22); g.lineWidth = 0.8;
  g.beginPath(); g.moveTo(x1 - ch - 1.5, y0 + 1.2); g.lineTo(x1 - ch - 1.5, y1 - 1.2); g.stroke();
  for (let i = 0; i < 3; i++) { const xx = x0 + 2.6 + i * 1.9; g.beginPath(); g.moveTo(xx, -4.6); g.lineTo(xx, 4.6); g.stroke(); }

  if (wreck) {
    // a trace of team paint survives, so you can still tell whose wreck it is
    hull(); g.fillStyle = hexA(SEAT_DARK[seat], 0.4); g.fill();
    // scorched cracks; the turret lies where the blast threw it
    g.strokeStyle = '#0b0d0c'; g.lineWidth = 1.2;
    g.beginPath(); g.moveTo(-5, -3); g.lineTo(1, 1); g.lineTo(-1, 5); g.moveTo(4, -5); g.lineTo(2, 0); g.stroke();
    g.restore();
    if (d) {
      g.save();
      g.translate(d.tx, d.ty); g.rotate(a + d.tr);
      drawTurret(g, a + d.tr, '#2c302d', '#373b38', '#181a19', 0, true);
      g.restore();
    }
    return;
  }
  // barrel + turret (turret drawn over the barrel root)
  g.restore();
  g.save();
  g.rotate(a);
  drawTurret(g, a, col, light, dark, recoil, false, mid);
  g.restore();
}

function drawTurret(g, a, col, light, dark, recoil, wreck, mid = dark) {
  const rec = recoil * 3.2;
  const bl = RULES.barrelLength;
  // barrel: gunmetal tube with a top highlight, muzzle brake at the tip
  g.fillStyle = '#121614';
  roundRect(g, 2 - rec, -2.1, bl - 1.5, 4.2, 1.2); g.fill();
  g.fillStyle = wreck ? '#2a2d2b' : '#4a534d';
  roundRect(g, 2.6 - rec, -1.5, bl - 2.7, 3, 1); g.fill();
  g.fillStyle = hexA('#ffffff', wreck ? 0.06 : 0.18);
  g.fillRect(3 - rec, -1.3, bl - 4, 0.8);
  g.fillStyle = '#121614';
  roundRect(g, bl - 3.2 - rec, -2.7, 3.6, 5.4, 1); g.fill();
  g.fillStyle = wreck ? '#2a2d2b' : '#3b433e';
  g.fillRect(bl - 2.6 - rec, -2.1, 2.4, 4.2);
  // turret: low rounded block set back from centre, world-lit bevel
  const tx = -2.4, tw = 12.6, th = 11.4;
  const [ax, ay, bx, by] = lightAxis(a, 7);
  const tg = g.createLinearGradient(ax + tx, ay, bx + tx, by);
  tg.addColorStop(0, light); tg.addColorStop(0.5, col); tg.addColorStop(1, mid);
  g.fillStyle = '#0000004d'; roundRect(g, tx - tw / 2 + 0.8, -th / 2 + 1.1, tw, th, 3.6); g.fill();
  g.fillStyle = tg; roundRect(g, tx - tw / 2, -th / 2, tw, th, 3.6); g.fill();
  g.strokeStyle = dark; g.lineWidth = 0.9; roundRect(g, tx - tw / 2, -th / 2, tw, th, 3.6); g.stroke();
  // mantlet where the barrel enters, and the commander's hatch
  g.fillStyle = hexA('#000000', 0.25); g.fillRect(tx + tw / 2 - 1.6, -2.6, 1.6, 5.2);
  g.strokeStyle = hexA('#000000', 0.3); g.lineWidth = 0.8;
  g.beginPath(); g.arc(tx - 1.6, -2.2, 2, 0, TAU); g.stroke();
}

/**
 * 简笔皮肤坦克（极简坦克动荡 Tank Trouble 风格）：
 * 只留 4 个干净利落的几何块——两侧实心窄履带 + 纯色圆角车体 + 直炮管 + 居中圆炮塔，
 * 去掉琐碎齿缝、双层白边和多余小装饰，小尺寸下干净锐利、一眼像坦克动荡。
 */
function drawTankSketch(g, a, seat, odo, recoil, wreck, d, S) {
  // 装甲色（石墨灰 vs 朱红）与机械深色件（履带/炮管/外描边）彻底分离，黑方与橙方同样精致利落
  const col = (S.armors && S.armors[seat]) || (S.seats && S.seats[seat]) || S.ink;
  const hw = S.hardware || S.ink;
  g.save();
  g.rotate(a);
  // 1. 两侧实心窄履带
  const TW = 3.8;
  g.fillStyle = hw;
  roundRect(g, -HL + 0.5, -HW + 0.5, HL * 2 - 1, TW, 1.6); g.fill();
  roundRect(g, -HL + 0.5, HW - TW - 0.5, HL * 2 - 1, TW, 1.6); g.fill();
  // 2. 纯色圆角车体
  const bx = -HL + 1.6, bw = HL * 2 - 3.2, by = -HW + 2.8, bh = (HW - 2.8) * 2;
  g.fillStyle = col;
  roundRect(g, bx, by, bw, bh, 2.8); g.fill();
  g.strokeStyle = hw; g.lineWidth = 1.25; g.stroke();
  // 3. 直炮管（随开火轻微后坐）+ 居中圆形炮塔
  const rec = recoil * 2.8, bl = RULES.barrelLength;
  const tx = -0.8, tr = 5.4;
  g.fillStyle = hw;
  roundRect(g, tx + 1 - rec, -2.0, bl - tx - 0.6, 4.0, 1.2); g.fill();
  g.fillStyle = col;
  g.beginPath(); g.arc(tx, 0, tr, 0, TAU); g.fill();
  g.strokeStyle = hw; g.lineWidth = 1.25; g.stroke();
  g.restore();
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
const hexCache = new Map();
function hexA(hex, a) {
  let rgb = hexCache.get(hex);
  if (!rgb) {
    const h = hex.length === 4 ? hex.replace(/./g, (c, i) => (i ? c + c : c)) : hex;
    rgb = [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
    hexCache.set(hex, rgb);
  }
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a < 0 ? 0 : a > 1 ? 1 : a})`;
}
