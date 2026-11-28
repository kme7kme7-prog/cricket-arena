// Canvas renderer. Reads engine state, never writes it.

import { COS, SIN } from '../engine/detmath.js';
import { RULES } from '../engine/rules.js';

export const SEAT_COLORS = ['#d94a3d', '#3f9a4a', '#3b6fd1', '#d6a21e'];
const WEAPON_LETTER = { gatling: 'G', laser: 'L', frag: 'F', missile: 'M', mine: 'X' };

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.fx = []; // transient effects {x, y, r, color, t, life}
  }

  /** Feed engine events (kills, explosions) to spawn visual effects. */
  addEvents(events) {
    for (const e of events) {
      if (e.type === 'kill') this.fx.push({ x: e.x, y: e.y, r: 34, color: SEAT_COLORS[e.victim], t: 0, life: 40 });
      else if (e.type === 'mineBoom') this.fx.push({ x: e.x, y: e.y, r: 40, color: '#ff8c1a', t: 0, life: 30 });
      else if (e.type === 'fragBoom') this.fx.push({ x: e.x, y: e.y, r: 22, color: '#ffb347', t: 0, life: 18 });
      else if (e.type === 'missileIntercept') this.fx.push({ x: e.x, y: e.y, r: 18, color: '#45b7d1', t: 0, life: 16 });
    }
  }

  draw(state, names = []) {
    const { canvas, ctx } = this;
    const maze = state.maze;
    const W = maze.cols * maze.cell, H = maze.rows * maze.cell;
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    }
    const pad = 16;
    const s = Math.min((cw - pad * 2) / W, (ch - pad * 2) / H);
    const ox = (cw - W * s) / 2, oy = (ch - H * s) / 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#e9e6df';
    ctx.fillRect(0, 0, cw, ch);
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);

    // floor
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#f0eee9';
    ctx.lineWidth = 1;
    for (let c = 1; c < maze.cols; c++) { ctx.beginPath(); ctx.moveTo(c * maze.cell, 0); ctx.lineTo(c * maze.cell, H); ctx.stroke(); }
    for (let r = 1; r < maze.rows; r++) { ctx.beginPath(); ctx.moveTo(0, r * maze.cell); ctx.lineTo(W, r * maze.cell); ctx.stroke(); }

    // crates
    for (const c of state.crates) {
      ctx.fillStyle = '#c9b48a';
      ctx.strokeStyle = '#7a6a48';
      ctx.lineWidth = 1.5;
      ctx.fillRect(c.x - 11, c.y - 11, 22, 22);
      ctx.strokeRect(c.x - 11, c.y - 11, 22, 22);
      ctx.fillStyle = '#3b3125';
      ctx.font = 'bold 14px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(WEAPON_LETTER[c.weapon] || '?', c.x, c.y + 1);
    }

    // mines
    for (const m of state.mines) {
      ctx.globalAlpha = m.armIn > 0 ? 0.35 : 0.85;
      ctx.fillStyle = SEAT_COLORS[m.owner];
      ctx.beginPath(); ctx.arc(m.x, m.y, RULES.mineRadius - 2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#222';
      ctx.beginPath(); ctx.arc(m.x, m.y, 3, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
    }

    // walls
    ctx.fillStyle = '#4a4a4a';
    for (const w of maze.walls) ctx.fillRect(w[0], w[1], w[2] - w[0], w[3] - w[1]);

    // tanks
    for (const t of state.tanks) this.drawTank(t);

    // projectiles
    for (const p of state.shots) {
      if (p.kind === 'missile') {
        const dx = COS[p.h], dy = SIN[p.h];
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(Math.atan2(dy, dx));
        ctx.fillStyle = '#ff7b00'; ctx.beginPath(); ctx.moveTo(-6, -2); ctx.lineTo(-11 - Math.random() * 4, 0); ctx.lineTo(-6, 2); ctx.fill();
        ctx.fillStyle = SEAT_COLORS[p.owner];
        ctx.beginPath(); ctx.moveTo(7, 0); ctx.lineTo(-6, -4); ctx.lineTo(-6, 4); ctx.closePath(); ctx.fill();
        ctx.restore();
        continue;
      }
      ctx.fillStyle = p.kind === 'frag' ? '#5a3d1e' : p.kind === 'piece' ? '#8a5a2b' : '#1d1d1d';
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
    }

    // laser charge telegraphs
    for (const b of state.chargeBeams || []) {
      if (!b.pts || b.pts.length < 4) continue;
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = '#ff2a55';
      ctx.lineWidth = 1.5; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(b.pts[0], b.pts[1]);
      for (let k = 2; k < b.pts.length; k += 2) ctx.lineTo(b.pts[k], b.pts[k + 1]);
      ctx.stroke();
      ctx.restore();
    }

    // laser beams
    for (const b of state.beams) {
      ctx.globalAlpha = Math.min(1, b.ttl / RULES.laserShowTicks + 0.2);
      ctx.strokeStyle = SEAT_COLORS[b.owner];
      ctx.lineWidth = 3; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(b.pts[0], b.pts[1]);
      for (let k = 2; k < b.pts.length; k += 2) ctx.lineTo(b.pts[k], b.pts[k + 1]);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // effects
    this.fx = this.fx.filter((f) => f.t < f.life);
    for (const f of this.fx) {
      const k = f.t / f.life;
      ctx.globalAlpha = 1 - k;
      ctx.fillStyle = f.color;
      ctx.beginPath(); ctx.arc(f.x, f.y, f.r * (0.3 + k), 0, Math.PI * 2); ctx.fill();
      f.t++;
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  drawTank(t) {
    const ctx = this.ctx;
    const L = RULES.tankLength, Wd = RULES.tankWidth;
    ctx.save();
    ctx.translate(t.x, t.y);
    ctx.rotate(Math.atan2(SIN[t.heading], COS[t.heading]));
    if (!t.alive) {
      ctx.globalAlpha = 0.25;
    }
    const col = SEAT_COLORS[t.seat];
    // treads
    ctx.fillStyle = '#333';
    ctx.fillRect(-L / 2, -Wd / 2, L, 4);
    ctx.fillRect(-L / 2, Wd / 2 - 4, L, 4);
    // body
    ctx.fillStyle = col;
    ctx.fillRect(-L / 2 + 1, -Wd / 2 + 3, L - 2, Wd - 6);
    // turret + barrel
    ctx.fillStyle = shade(col);
    ctx.beginPath(); ctx.arc(-1, 0, 6.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillRect(0, -2, RULES.barrelLength + 1, 4);
    if (t.weapon || t.burst > 0) {
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 8px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(WEAPON_LETTER[t.weapon] || 'G', -1, 0.5);
    }
    ctx.restore();
    if (!t.alive) {
      ctx.strokeStyle = '#333'; ctx.lineWidth = 2; ctx.globalAlpha = 0.6;
      ctx.beginPath(); ctx.moveTo(t.x - 8, t.y - 8); ctx.lineTo(t.x + 8, t.y + 8); ctx.moveTo(t.x + 8, t.y - 8); ctx.lineTo(t.x - 8, t.y + 8); ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }
}

function shade(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) * 0.7 | 0, g = ((n >> 8) & 255) * 0.7 | 0, b = (n & 255) * 0.7 | 0;
  return `rgb(${r},${g},${b})`;
}
