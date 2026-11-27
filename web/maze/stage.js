// Stage: draws a maze-tanks state with effects.
//
// Everything visual here is *derived* from engine state + events; nothing feeds
// back into the simulation. Effects: interpolated movement, tread marks, barrel
// recoil, muzzle flashes, glowing tracer trails, ricochet sparks, laser glow,
// missile smoke, explosions (flash + shockwave + fire + smoke + debris), screen
// shake, scorched wrecks, pulsing mines, floating crates, pickup rings.

import { RULES } from '/maze-engine/engine/engine.js';
import { SIN, COS } from '/maze-engine/engine/detmath.js';

export const SEAT_COLORS = ['#ef6f53', '#4cb8cc', '#e8b84a', '#a98ce0'];
const SEAT_DARK = ['#8a3424', '#1f6573', '#86621a', '#5a4290'];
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
  constructor(canvas, { names = [], labels = true, pad = 16, top = null } = {}) {
    this.cv = canvas;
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
    this.time = 0;
    this.reveal = 1;         // round-start map reveal 0..1
    this.view = { scale: 1, ox: 0, oy: 0, w: 0, h: 0 };
  }

  setNames(names) { this.names = names; }

  /** Forget all transient effects (seeking, new match). */
  reset(state) {
    this.particles.length = 0;
    this.decals.length = 0;
    this.trails.clear();
    this.floaters.length = 0;
    this.shake = 0;
    this.snapshot(state);
    for (const t of state.tanks) this.tankFx[t.seat] = { recoil: 0, odo: 0, spawn: 1, smoke: 0 };
    // rebuild wrecks of tanks already dead in this round
    for (const t of state.tanks) if (!t.alive) this.decals.push({ kind: 'wreck', x: t.x, y: t.y, h: t.heading, seat: t.seat, born: -999 });
  }

  /** Remember positions before a tick so frames can interpolate. */
  snapshot(state) {
    this.prevTanks = state.tanks.map((t) => ({ x: t.x, y: t.y, h: t.heading, alive: t.alive }));
    this.prevShots = new Map(state.shots.map((s) => [s.id, { x: s.x, y: s.y, h: s.h, kind: s.kind, owner: s.owner, r: s.r }]));
  }

  /** Call right after engine.step(): spawns effects from the diff + events. */
  onTick(state, events, { fx = true } = {}) {
    const now = new Map(state.shots.map((s) => [s.id, s]));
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
          // gone without a kill nearby: fizzle
          if (p.kind !== 'piece' || Math.random() < 0.3) this.puff(p.x, p.y, p.owner);
          continue;
        }
        if (s.h !== p.h && s.kind !== 'missile') this.sparks(s.x, s.y, s.owner, s.kind === 'piece' ? 3 : 7);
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
      const keep = s.kind === 'piece' ? 8 : s.kind === 'gatling' ? 10 : 18;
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
        if (fx && d > 0.5 && Math.random() < 0.18) {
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
      case 'kill':
        this.decals.push({ kind: 'scorch', x: e.x, y: e.y, r: rnd(22, 28), rot: rnd(0, TAU), born: this.time });
        this.decals.push({ kind: 'wreck', x: e.x, y: e.y, h: state.tanks[e.victim].heading, seat: e.victim, born: this.time });
        if (fx) {
          this.explode(e.x, e.y, e.victim, 1);
          const who = e.killer === e.victim ? '自爆' : '击毁';
          this.floaters.push({ x: e.x, y: e.y - 18, text: who, color: SEAT_COLORS[e.killer], life: 0, max: 70 });
        }
        break;
      case 'mineBoom':
        if (fx) this.explode(e.x, e.y, -1, 0.8);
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

  spark(x, y, color, speed = 2.5) {
    const a = rnd(0, TAU), v = rnd(0.4, 1) * speed;
    this.particles.push({ k: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rnd(10, 22), size: rnd(1, 2), c: color, drag: 0.9 });
  }
  sparks(x, y, seat, n) { for (let k = 0; k < n; k++) this.spark(x, y, k % 2 ? '#fff4d6' : SEAT_LIGHT[seat] || '#fff', 2.8); }
  puff(x, y, seat) {
    for (let k = 0; k < 4; k++) this.particles.push({ k: 'smoke', x, y, vx: rnd(-0.3, 0.3), vy: rnd(-0.3, 0.3), life: 0, max: rnd(14, 24), size: rnd(1.5, 3), grow: 0.1, c: SEAT_LIGHT[seat] || '#ccc' });
  }
  flash(x, y, seat, power) {
    this.flashAt(x, y, SEAT_LIGHT[seat] || '#fff', 14 * power, 5);
    for (let k = 0; k < 3; k++) this.particles.push({ k: 'smoke', x, y, vx: rnd(-0.4, 0.4), vy: rnd(-0.4, 0.4), life: 0, max: rnd(14, 22), size: rnd(2, 3), grow: 0.12, c: '#b8c0b8' });
  }
  flashAt(x, y, color, r, life) { this.particles.push({ k: 'flash', x, y, vx: 0, vy: 0, life: 0, max: life, size: r, c: color }); }
  ring(x, y, color, r, life) { this.particles.push({ k: 'ring', x, y, vx: 0, vy: 0, life: 0, max: life, size: r, c: color }); }
  explode(x, y, seat, power) {
    this.flashAt(x, y, '#fff2c6', 46 * power, 9);
    this.ring(x, y, '#ffd28a', 54 * power, 24);
    this.ring(x, y, seat >= 0 ? SEAT_COLORS[seat] : '#ff9f43', 34 * power, 32);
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
      this.particles.push({ k: 'debris', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rnd(30, 55), size: rnd(2, 4), c: k % 2 ? SEAT_COLORS[seat] : SEAT_DARK[seat], drag: 0.9, rot: rnd(0, TAU), vr: rnd(-0.4, 0.4) });
    }
    for (let k = 0; k < 14; k++) this.spark(x, y, '#fff4d6', 5 * power);
    this.shake = Math.max(this.shake, 11 * power);
  }

  // ------------------------------------------------------------ layout

  fit(state) {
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
      sx = rnd(-1, 1) * this.shake * v.scale * 0.5; sy = rnd(-1, 1) * this.shake * v.scale * 0.5;
      this.shake *= Math.pow(0.86, k);
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (sx || sy) { g.fillStyle = '#0b100d'; g.fillRect(0, 0, v.w, v.h); }
    g.drawImage(this.bg, sx, sy);
    g.setTransform(v.scale, 0, 0, v.scale, v.ox + sx, v.oy + sy);

    const m = state.maze;
    // round reveal: a sweeping light across the floor
    if (this.reveal < 1) {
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
    if (this.labels) this.drawLabels(g, state, alpha);
    this.drawFloaters(g, k);
  }

  drawDecals(g) {
    for (const d of this.decals) {
      if (d.kind === 'scorch') {
        const rg = g.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r);
        rg.addColorStop(0, '#000a'); rg.addColorStop(0.6, '#0005'); rg.addColorStop(1, '#0000');
        g.fillStyle = rg;
        g.beginPath(); g.arc(d.x, d.y, d.r, 0, TAU); g.fill();
      } else if (d.kind === 'wreck') {
        g.save();
        g.translate(d.x, d.y); g.rotate(d.h * TAU / 4096);
        g.fillStyle = '#2a2f2b';
        roundRect(g, -HL + 1, -HW + 1, HL * 2 - 2, HW * 2 - 2, 4); g.fill();
        g.fillStyle = SEAT_DARK[d.seat] + '88';
        roundRect(g, -HL + 4, -HW + 4, HL * 2 - 8, HW * 2 - 8, 3); g.fill();
        g.strokeStyle = '#111'; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(-6, -4); g.lineTo(4, 6); g.moveTo(5, -6); g.lineTo(-3, 3); g.stroke();
        g.restore();
        if (this.time - d.born < 6 && Math.random() < 0.25) {
          this.particles.push({ k: 'smoke', x: d.x + rnd(-5, 5), y: d.y + rnd(-5, 5), vx: rnd(-0.1, 0.25), vy: rnd(-0.35, -0.1), life: 0, max: rnd(40, 70), size: rnd(3, 5), grow: 0.12, c: '#4b524d', drag: 0.98 });
        }
      }
    }
  }

  drawCrates(g, state) {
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
      const sc = 0.6 + 0.4 * easeOut(fxs.spawn);
      const col = SEAT_COLORS[t.seat], dark = SEAT_DARK[t.seat], light = SEAT_LIGHT[t.seat];

      // spawn beacon
      if (fxs.spawn < 1) {
        g.save(); g.globalCompositeOperation = 'lighter';
        g.strokeStyle = col; g.globalAlpha = 1 - fxs.spawn; g.lineWidth = 2;
        g.beginPath(); g.arc(x, y, 14 + 30 * fxs.spawn, 0, TAU); g.stroke();
        g.restore();
      }

      g.save();
      g.translate(x, y);
      // shadow
      g.save(); g.translate(3, 4); g.rotate(a); g.scale(sc, sc);
      g.fillStyle = '#0000008c'; roundRect(g, -HL - 1, -HW - 1, HL * 2 + 2, HW * 2 + 2, 5); g.fill();
      g.restore();
      g.rotate(a); g.scale(sc, sc);

      // treads
      for (const side of [-1, 1]) {
        const ty = side * (HW - 3.2);
        g.fillStyle = '#1b201d';
        roundRect(g, -HL - 0.5, ty - 3.4, HL * 2 + 1, 6.8, 2.5); g.fill();
        g.strokeStyle = '#3d4741'; g.lineWidth = 1;
        g.beginPath();
        const off = ((fxs.odo % 4) + 4) % 4;
        for (let s = -HL + off; s < HL; s += 4) { g.moveTo(s, ty - 3); g.lineTo(s, ty + 3); }
        g.stroke();
      }
      // hull
      const hull = g.createLinearGradient(-HL, -HW, HL, HW);
      hull.addColorStop(0, light); hull.addColorStop(0.35, col); hull.addColorStop(1, dark);
      g.fillStyle = hull;
      roundRect(g, -HL + 2, -HW + 4.5, HL * 2 - 4, HW * 2 - 9, 3.5); g.fill();
      g.strokeStyle = '#0006'; g.lineWidth = 1; roundRect(g, -HL + 2, -HW + 4.5, HL * 2 - 4, HW * 2 - 9, 3.5); g.stroke();
      // front plate highlight
      g.fillStyle = '#ffffff30'; g.fillRect(HL - 6, -HW + 5.5, 3, HW * 2 - 11);
      // barrel (with recoil)
      const rec = fxs.recoil * 3.5;
      g.fillStyle = '#222924';
      roundRect(g, 2 - rec, -2.4, RULES.barrelLength - 1, 4.8, 1.5); g.fill();
      g.fillStyle = dark;
      roundRect(g, 3 - rec, -1.6, RULES.barrelLength - 3, 3.2, 1); g.fill();
      g.fillStyle = '#2a312c'; g.fillRect(RULES.barrelLength - 1.5 - rec, -2.8, 3, 5.6);
      // turret
      const tur = g.createRadialGradient(-1.5, -1.5, 0.5, 0, 0, 7.5);
      tur.addColorStop(0, light); tur.addColorStop(0.5, col); tur.addColorStop(1, dark);
      g.fillStyle = tur; g.beginPath(); g.arc(0, 0, 7, 0, TAU); g.fill();
      g.strokeStyle = '#0007'; g.lineWidth = 1; g.beginPath(); g.arc(0, 0, 7, 0, TAU); g.stroke();
      // weapon indicator on the turret
      const w = t.weapon || (t.burst > 0 ? 'gatling' : t.shellId ? 'frag' : null);
      if (w) {
        g.save(); g.globalCompositeOperation = 'lighter';
        const pulse = 0.6 + 0.4 * Math.sin(this.time * 8);
        g.fillStyle = WEAPON_INFO[w].color; g.globalAlpha = pulse;
        g.beginPath(); g.arc(0, 0, 3, 0, TAU); g.fill();
        g.restore();
      }
      g.restore();
    }
  }

  drawShots(g, state, alpha) {
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    for (const s of state.shots) {
      const p = this.prevShots.get(s.id);
      // interpolate only if no bounce happened (heading unchanged)
      const x = p && p.h === s.h ? p.x + (s.x - p.x) * alpha : s.x;
      const y = p && p.h === s.h ? p.y + (s.y - p.y) * alpha : s.y;
      const col = s.kind === 'piece' ? '#ffb347' : SEAT_COLORS[s.owner];
      const tr = this.trails.get(s.id);
      if (tr && tr.length >= 4 && s.kind !== 'missile') {
        const n = tr.length / 2;
        for (let i = 1; i < n; i++) {
          const f = i / n;
          g.strokeStyle = hexA(col, 0.55 * f * f);
          g.lineWidth = s.r * (0.6 + 1.2 * f);
          g.beginPath(); g.moveTo(tr[(i - 1) * 2], tr[(i - 1) * 2 + 1]);
          g.lineTo(i === n - 1 ? x : tr[i * 2], i === n - 1 ? y : tr[i * 2 + 1]);
          g.stroke();
        }
      }
      if (s.kind === 'missile') {
        g.restore(); g.save();
        g.translate(x, y); g.rotate(s.h * TAU / 4096);
        g.fillStyle = '#d9e4dc'; g.beginPath(); g.moveTo(8, 0); g.lineTo(-5, -3.2); g.lineTo(-5, 3.2); g.closePath(); g.fill();
        g.fillStyle = SEAT_COLORS[s.owner]; g.fillRect(-6, -3.6, 3, 7.2);
        g.globalCompositeOperation = 'lighter';
        const fl = g.createRadialGradient(-8, 0, 0, -8, 0, 7);
        fl.addColorStop(0, '#fff3c4'); fl.addColorStop(0.4, '#ff9f43aa'); fl.addColorStop(1, '#ff6b0000');
        g.fillStyle = fl; g.beginPath(); g.arc(-8, 0, 7 + Math.random() * 2, 0, TAU); g.fill();
        g.restore(); g.save(); g.globalCompositeOperation = 'lighter'; g.lineCap = 'round';
        continue;
      }
      const glowR = s.kind === 'frag' ? 14 : s.r * 3.2;
      const gl = g.createRadialGradient(x, y, 0, x, y, glowR);
      gl.addColorStop(0, hexA(col, 0.8)); gl.addColorStop(1, hexA(col, 0));
      g.fillStyle = gl; g.beginPath(); g.arc(x, y, glowR, 0, TAU); g.fill();
      g.fillStyle = s.kind === 'frag' ? '#ffd8a8' : '#fffaf0';
      g.beginPath(); g.arc(x, y, s.kind === 'frag' ? s.r * 0.9 : s.r * 0.75, 0, TAU); g.fill();
      if (s.kind === 'frag') {
        const pr = (this.time * 3) % 1;
        g.strokeStyle = hexA('#ffb347', 0.6 * (1 - pr)); g.lineWidth = 1.2;
        g.beginPath(); g.arc(x, y, s.r + 3 + pr * 10, 0, TAU); g.stroke();
      }
    }
    g.restore();
  }

  drawBeams(g, state) {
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
    const out = [];
    g.save();
    g.font = '700 11px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const f of this.floaters) {
      f.life += k;
      if (f.life >= f.max) continue;
      const t = f.life / f.max;
      g.globalAlpha = t < 0.15 ? t / 0.15 : 1 - Math.max(0, (t - 0.6) / 0.4);
      g.fillStyle = '#0009'; g.fillText(f.text, f.x + 1, f.y - t * 16 + 1);
      g.fillStyle = f.color; g.fillText(f.text, f.x, f.y - t * 16);
      out.push(f);
    }
    g.restore();
    this.floaters = out;
  }
}

// ---------------------------------------------------------------- helpers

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
