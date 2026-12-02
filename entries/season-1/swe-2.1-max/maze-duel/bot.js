const U = (Math.PI * 2) / 4096;
const ANG = 4096, AM = 4095, HALF = 2048, QT = 1024;
const SIN = new Float64Array(ANG), COS = new Float64Array(ANG);
function tsin(x) {
  const x2 = x * x;
  let term = x, sum = x;
  for (let n = 1; n <= 14; n++) { term = -term * x2 / ((2 * n) * (2 * n + 1)); sum += term; }
  return sum;
}
for (let k = 0; k <= QT; k++) SIN[k] = tsin(k * U);
SIN[QT] = 1;
for (let k = QT + 1; k < HALF; k++) SIN[k] = SIN[HALF - k];
for (let k = HALF; k < ANG; k++) SIN[k] = -SIN[k - HALF];
SIN[0] = 0; SIN[HALF] = 0;
for (let k = 0; k < ANG; k++) COS[k] = SIN[(k + QT) & AM];
let mem = null;
export const name = 'swe2-1-max';
export function reset(info) {
  mem = { seat: info.seat, round: 0, lastX: 0, lastY: 0, stuck: 0, unstick: 0 };
}
function hd(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function angTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }
function d2(ax, ay, bx, by) { const x = ax - bx, y = ay - by; return x * x + y * y; }
function qhead(base, want) { return (base + Math.round(hd(base, want) / 64) * 64) & AM; }
function aimAt(me, want) {
  const h = qhead(me.heading, want), diff = hd(me.heading, h);
  return { h, diff, turn: Math.abs(diff) <= 24 ? 0 : diff > 0 ? 1 : -1, ready: Math.abs(diff) <= 64 };
}
let swT = 0, swAxis = 0, swInside = false;
function sweepBox(px, py, dx, dy, x0, y0, x1, y1) {
  let tx0, tx1, ty0, ty1;
  if (dx > 0) { tx0 = (x0 - px) / dx; tx1 = (x1 - px) / dx; }
  else if (dx < 0) { tx0 = (x1 - px) / dx; tx1 = (x0 - px) / dx; }
  else { if (px <= x0 || px >= x1) return false; tx0 = -Infinity; tx1 = Infinity; }
  if (dy > 0) { ty0 = (y0 - py) / dy; ty1 = (y1 - py) / dy; }
  else if (dy < 0) { ty0 = (y1 - py) / dy; ty1 = (y0 - py) / dy; }
  else { if (py <= y0 || py >= y1) return false; ty0 = -Infinity; ty1 = Infinity; }
  const te = tx0 > ty0 ? tx0 : ty0, tx = tx1 < ty1 ? tx1 : ty1;
  if (te >= tx || tx <= 0 || te > 1) return false;
  if (te < -1e-9) { swT = 0; swInside = true; swAxis = tx0 > ty0 ? 1 : 2; return true; }
  swT = te < 0 ? 0 : te; swInside = false;
  const df = tx0 - ty0;
  swAxis = df < 1e-12 && df > -1e-12 ? 3 : df > 0 ? 1 : 2;
  return true;
}
function sweepObb(px, py, dx, dy, cx, cy, ux, uy, hl, hw, r) {
  const rx = px - cx, ry = py - cy;
  const lx = rx * ux + ry * uy, ly = -rx * uy + ry * ux;
  const ldx = dx * ux + dy * uy, ldy = -dx * uy + dy * ux;
  return sweepBox(lx, ly, ldx, ldy, -hl - r, -hw - r, hl + r, hw + r) ? swT : -1;
}
function pointSegD2(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x0) * dx + (py - y0) * dy) / l2 : 0;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const x = x0 + dx * t - px, y = y0 + dy * t - py;
  return x * x + y * y;
}
function polyD2(px, py, pts) {
  let best = 1e18;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const v = pointSegD2(px, py, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]);
    if (v < best) best = v;
  }
  return best;
}
function blocked(mz, x0, y0, x1, y1, pad) {
  const dx = x1 - x0, dy = y1 - y0;
  for (const w of mz.walls) {
    if (sweepBox(x0, y0, dx, dy, w[0] - pad, w[1] - pad, w[2] + pad, w[3] + pad) && !swInside) return true;
  }
  return false;
}
function moveProj(mz, s, dist, segs) {
  let rem = dist;
  for (let z = 0; z < 12; z++) {
    const dx = COS[s.h] * rem, dy = SIN[s.h] * rem;
    const minx = (dx < 0 ? s.x + dx : s.x) - s.r, maxx = (dx < 0 ? s.x : s.x + dx) + s.r;
    const miny = (dy < 0 ? s.y + dy : s.y) - s.r, maxy = (dy < 0 ? s.y : s.y + dy) + s.r;
    let bt = 2, ba = 0;
    for (let k = 0; k < mz.walls.length; k++) {
      const w = mz.walls[k];
      if (maxx < w[0] || minx > w[2] || maxy < w[1] || miny > w[3]) continue;
      if (sweepBox(s.x, s.y, dx, dy, w[0] - s.r, w[1] - s.r, w[2] + s.r, w[3] + s.r)) {
        if (swInside) continue;
        if (swT < bt) { bt = swT; ba = swAxis; }
        else if (swT === bt && swAxis !== ba) ba = 3;
      }
    }
    if (bt > 1) {
      const nx = s.x + dx, ny = s.y + dy;
      if (segs) segs.push(s.x, s.y, nx, ny);
      s.x = nx; s.y = ny;
      return false;
    }
    const hx = s.x + dx * bt, hy = s.y + dy * bt;
    if (segs) segs.push(s.x, s.y, hx, hy);
    s.x = hx; s.y = hy;
    if (s.b === 0) { s.spent = true; return true; }
    if (s.b > 0) s.b--;
    s.wb++;
    if (ba === 1) { s.x -= dx > 0 ? 1e-7 : -1e-7; s.h = (HALF - s.h) & AM; }
    else if (ba === 2) { s.y -= dy > 0 ? 1e-7 : -1e-7; s.h = (-s.h) & AM; }
    else { s.x -= dx > 0 ? 1e-7 : -1e-7; s.y -= dy > 0 ? 1e-7 : -1e-7; s.h = (s.h + HALF) & AM; }
    rem *= 1 - bt;
    if (rem <= 1e-9) return false;
  }
  return false;
}
function tankHitSeg(x0, y0, x1, y1, t, time, r) {
  let px = t.x, py = t.y;
  if (t.laserCharge <= 0) { px += t.vx * time; py += t.vy * time; }
  return sweepObb(x0, y0, x1 - x0, y1 - y0, px, py, COS[t.heading], SIN[t.heading], 13, 10, r) >= 0;
}
function scanShot(view, speed, rad, bounces, maxT) {
  const me = view.me, mz = view.maze, segs = [];
  const foes = [];
  for (const t of view.tanks) if (t.alive && t.seat !== view.seat) foes.push(t);
  let best = null;
  for (let ai = 0; ai < 64; ai++) {
    const h = (me.heading + ai * 64) & AM;
    const diff = hd(me.heading, h);
    const steps = Math.abs(diff) / 64;
    const wait = Math.max(0, steps - 1);
    const s = { x: me.x, y: me.y, h, r: rad, b: bounces, wb: 0, spent: false };
    let hit = null, self = 0;
    for (let t = 0; t <= maxT && !s.spent && !hit; t++) {
      segs.length = 0;
      moveProj(mz, s, t === 0 ? 17 : speed, segs);
      for (let q = 0; q < segs.length; q += 4) {
        const tm = wait + (t === 0 ? 0 : t - 0.5);
        for (const e of foes) {
          if (tankHitSeg(segs[q], segs[q + 1], segs[q + 2], segs[q + 3], e, tm, rad + 0.8)) {
            hit = { target: e.seat, time: tm, wb: s.wb };
            break;
          }
        }
        if (hit) break;
        if (!self && tm > 5 && sweepObb(segs[q], segs[q + 1], segs[q + 2] - segs[q], segs[q + 3] - segs[q + 1], me.x, me.y, COS[me.heading], SIN[me.heading], 13, 10, rad + 0.8) >= 0) self = tm;
      }
    }
    if (hit) {
      let score = hit.time + hit.wb * 8 + wait * 1.5;
      if (self && self < hit.time + 12) score += 100;
      if (!best || score < best.score) best = { h, diff, wait, hit, self, score };
    }
  }
  return best;
}
function wallGap(mz, x, y, h, rad, dist) {
  const dx = COS[h] * dist, dy = SIN[h] * dist;
  let bt = 2;
  for (const w of mz.walls) {
    if (sweepBox(x, y, dx, dy, w[0] - rad, w[1] - rad, w[2] + rad, w[3] + rad) && !swInside && swT < bt) bt = swT;
  }
  return bt > 1 ? dist : bt * dist;
}
function nextCell(mz, cur, goal) {
  if (cur === goal) return cur;
  const c = cur % mz.cols, r = (cur / mz.cols) | 0;
  const dc = [1, 0, -1, 0], dr = [0, 1, 0, -1];
  let best = cur, bd = mz.distance(cur, goal);
  if (bd < 0) bd = 999;
  for (let d = 0; d < 4; d++) {
    if (!mz.open(c, r, d)) continue;
    const n = (r + dr[d]) * mz.cols + c + dc[d], nd = mz.distance(n, goal);
    if (nd >= 0 && nd < bd) { bd = nd; best = n; }
  }
  return best;
}
function nearestEnemy(view) {
  const cur = view.maze.cellAt(view.me.x, view.me.y);
  let out = null, bd = 999, be = 1e12;
  for (const t of view.tanks) {
    if (!t.alive || t.seat === view.seat) continue;
    const d = view.maze.distance(cur, view.maze.cellAt(t.x, t.y));
    const e = d2(view.me.x, view.me.y, t.x, t.y);
    if (d < bd || (d === bd && e < be)) { bd = d; be = e; out = t; }
  }
  return { enemy: out, cells: bd, euclid2: be };
}
function safeGoal(view) {
  const mz = view.maze, cur = mz.cellAt(view.me.x, view.me.y);
  let best = cur, bs = -1e9;
  for (let cell = 0; cell < mz.cols * mz.rows; cell++) {
    const c = cell % mz.cols, r = (cell / mz.cols) | 0;
    let minD = 99, deg = 0;
    for (const t of view.tanks) {
      if (!t.alive || t.seat === view.seat) continue;
      const ed = mz.distance(cell, mz.cellAt(t.x, t.y));
      if (ed >= 0 && ed < minD) minD = ed;
    }
    for (let d = 0; d < 4; d++) if (mz.open(c, r, d)) deg++;
    const travel = mz.distance(cur, cell);
    if (travel < 0) continue;
    const score = minD * 8 + deg * 1.4 - travel * 0.7;
    if (score > bs) { bs = score; best = cell; }
  }
  const p = mz.cellCenter(best);
  return { kind: 'safe', cell: best, x: p[0], y: p[1] };
}
function chooseGoal(view, ne) {
  const me = view.me, mz = view.maze, cur = mz.cellAt(me.x, me.y);
  const myKills = view.roundKills[view.seat] || 0;
  let otherKills = 0;
  for (const t of view.tanks) if (t.seat !== view.seat && (view.roundKills[t.seat] || 0) > otherKills) otherKills = view.roundKills[t.seat] || 0;
  const needKill = view.roundTick > 1450 && myKills <= otherKills;
  if (view.roundTick > 1250 && myKills > otherKills) return safeGoal(view);
  if (!me.weapon && !needKill && view.crates.length) {
    let bc = null, bs = -1e9;
    for (const c of view.crates) {
      const d = mz.distance(cur, c.cell);
      if (d < 0 || d > 6) continue;
      const val = c.weapon === 'missile' ? 9 : c.weapon === 'frag' ? 8 : c.weapon === 'laser' ? 7 : c.weapon === 'gatling' ? 6 : 4;
      let enemyNear = 0;
      for (const t of view.tanks) if (t.alive && t.seat !== view.seat) {
        const ed = mz.distance(mz.cellAt(t.x, t.y), c.cell);
        if (ed >= 0 && ed < d) enemyNear += 2;
      }
      const s = val - d * 1.25 - enemyNear;
      if (s > bs) { bs = s; bc = c; }
    }
    if (bc && bs > 0.5) return { kind: 'crate', cell: bc.cell, x: bc.x, y: bc.y, obj: bc };
  }
  if (ne.enemy) return { kind: 'enemy', cell: mz.cellAt(ne.enemy.x, ne.enemy.y), x: ne.enemy.x, y: ne.enemy.y, obj: ne.enemy };
  return null;
}
function navAction(view, goal) {
  const me = view.me, mz = view.maze;
  const cur = mz.cellAt(me.x, me.y);
  let tx = goal.x, ty = goal.y;
  if (goal.cell !== cur) {
    const n = nextCell(mz, cur, goal.cell);
    const p = mz.cellCenter(n);
    tx = p[0]; ty = p[1];
    if (n === cur && goal.kind === 'enemy') { tx = goal.x; ty = goal.y; }
  }
  const want = angTo(me.x, me.y, tx, ty);
  const diff = hd(me.heading, want);
  const turn = Math.abs(diff) <= 24 ? 0 : diff > 0 ? 1 : -1;
  let move = Math.abs(diff) < 420 ? 1 : 0;
  if (Math.abs(diff) > 1500) move = -1;
  if (goal.kind === 'enemy') {
    const ed = Math.sqrt(d2(me.x, me.y, goal.x, goal.y));
    if (ed < 68) move = -1;
    else if (ed < 95) move = 0;
  }
  return { move, turn, x: tx, y: ty, diff };
}
function updateStuck(view, act) {
  const me = view.me;
  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;
  if (moved < 0.18 && act.move !== 0) mem.stuck++; else mem.stuck = Math.max(0, mem.stuck - 1);
  if (mem.stuck > 18) { mem.unstick = 18; mem.stuck = 0; }
  if (mem.unstick > 0) {
    mem.unstick--;
    return { move: -1, turn: (mem.round + mem.seat) % 2 ? 1 : -1 };
  }
  return act;
}
let mtvX = 0, mtvY = 0;
function obbRect(cx, cy, ux, uy, hl, hw, x0, y0, x1, y1) {
  const ex = (x1 - x0) / 2, ey = (y1 - y0) / 2;
  const rx = (x0 + x1) / 2, ry = (y0 + y1) / 2;
  const ax = ux < 0 ? -ux : ux, ay = uy < 0 ? -uy : uy;
  const dx = cx - rx, dy = cy - ry;
  const px = hl * ax + hw * ay + ex - (dx < 0 ? -dx : dx);
  if (px <= 0) return false;
  const py = hl * ay + hw * ax + ey - (dy < 0 ? -dy : dy);
  if (py <= 0) return false;
  const du = dx * ux + dy * uy;
  const pu = hl + ex * ax + ey * ay - (du < 0 ? -du : du);
  if (pu <= 0) return false;
  const dv = -dx * uy + dy * ux;
  const pv = hw + ex * ay + ey * ax - (dv < 0 ? -dv : dv);
  if (pv <= 0) return false;
  let best = px, bx = dx < 0 ? -1 : 1, by = 0;
  if (py < best) { best = py; bx = 0; by = dy < 0 ? -1 : 1; }
  if (pu < best) { best = pu; const s = du < 0 ? -1 : 1; bx = s * ux; by = s * uy; }
  if (pv < best) { best = pv; const s = dv < 0 ? -1 : 1; bx = -s * uy; by = s * ux; }
  const push = best + 1e-6;
  mtvX = bx * push; mtvY = by * push;
  return true;
}
function resolvePose(mz, p) {
  const ux = COS[p.h], uy = SIN[p.h], reach = 23;
  for (let iter = 0; iter < 4; iter++) {
    let moved = false;
    for (const w of mz.walls) {
      if (p.x + reach < w[0] || p.x - reach > w[2] || p.y + reach < w[1] || p.y - reach > w[3]) continue;
      if (obbRect(p.x, p.y, ux, uy, 13, 10, w[0], w[1], w[2], w[3])) {
        p.x += mtvX; p.y += mtvY; moved = true;
      }
    }
    if (!moved) return;
  }
}
function stepPose(mz, p, mv, tn) {
  if (tn < 0) p.h = (p.h - 64) & AM;
  else if (tn > 0) p.h = (p.h + 64) & AM;
  resolvePose(mz, p);
  const sp = mv > 0 ? 2.7 : mv < 0 ? -2.2 : 0;
  if (sp) {
    const dx = COS[p.h] * sp * 0.5, dy = SIN[p.h] * sp * 0.5;
    for (let i = 0; i < 2; i++) { p.x += dx; p.y += dy; resolvePose(mz, p); }
  }
}
function steerM(view, mz, s, owner) {
  const mc = mz.cellAt(s.x, s.y);
  let target = -1, bd = 1e9, be = 1e18;
  for (const t of view.tanks) {
    if (!t.alive || t.seat === owner) continue;
    const tc = mz.cellAt(t.x, t.y), dd = mz.distance(mc, tc);
    if (dd < 0) continue;
    const ee = d2(s.x, s.y, t.x, t.y);
    if (dd < bd || (dd === bd && ee < be)) { bd = dd; be = ee; target = t.seat; }
  }
  if (target < 0) return;
  const tt = view.tanks[target], tc = mz.cellAt(tt.x, tt.y);
  let wx = tt.x, wy = tt.y;
  if (tc !== mc) {
    const c = mc % mz.cols, r = (mc / mz.cols) | 0;
    const dc = [1, 0, -1, 0], dr = [0, 1, 0, -1];
    let bn = -1, be2 = 1e18;
    const base = mz.distance(mc, tc);
    for (let d = 0; d < 4; d++) {
      if (!mz.open(c, r, d)) continue;
      const nb = (r + dr[d]) * mz.cols + c + dc[d];
      if (mz.distance(nb, tc) !== base - 1) continue;
      const cx = (c + dc[d] + 0.5) * mz.cell, cy = (r + dr[d] + 0.5) * mz.cell;
      const ee = d2(cx, cy, tt.x, tt.y);
      if (ee < be2) { be2 = ee; bn = nb; wx = cx; wy = cy; }
    }
  }
  const want = angTo(s.x, s.y, wx, wy), diff = hd(s.h, want);
  const tr = diff > 56 ? 56 : diff < -56 ? -56 : diff;
  s.h = (s.h + tr) & AM;
}
function makeThreats(view, H) {
  const mz = view.maze, out = [];
  for (const sh of view.shots) {
    const lim = Math.min(H, sh.ttl);
    if (lim <= 0) continue;
    const s = { x: sh.x, y: sh.y, h: sh.heading, r: sh.radius, b: sh.bouncesLeft, wb: 0, spent: false };
    const ticks = [], pos = [];
    for (let i = 0; i < lim; i++) {
      if (sh.kind === 'missile' && sh.age + i + 1 >= 12) steerM(view, mz, s, sh.owner);
      const segs = [];
      moveProj(mz, s, sh.speed, segs);
      ticks.push(segs); pos.push(s.x, s.y);
      if (s.spent) break;
    }
    out.push({ kind: sh.kind, owner: sh.owner, r: sh.radius, ticks, pos, ttl: sh.ttl, x: sh.x, y: sh.y, speed: sh.speed, safe: sh.ownerSafe });
  }
  return out;
}
function beamClose(view, x, y) {
  for (const b of view.chargeBeams) if (polyD2(x, y, b.points) < 32 * 32) return true;
  return false;
}
function needEvade(view, H) {
  const me = view.me;
  for (const s of view.shots) {
    const reach = s.speed * H + 36;
    if (d2(me.x, me.y, s.x, s.y) < reach * reach) return true;
  }
  if (beamClose(view, me.x, me.y)) return true;
  for (const m of view.mines) {
    if ((m.armed || m.armIn < H) && d2(me.x, me.y, m.x, m.y) < 85 * 85) return true;
  }
  return false;
}
function riskLevel(view) {
  const myKills = view.roundKills[view.seat] || 0;
  let otherKills = 0, myScore = view.scores[view.seat] || 0, bestScore = 0;
  for (const t of view.tanks) {
    if (t.seat === view.seat) continue;
    if ((view.roundKills[t.seat] || 0) > otherKills) otherKills = view.roundKills[t.seat] || 0;
    if ((view.scores[t.seat] || 0) > bestScore) bestScore = view.scores[t.seat] || 0;
  }
  let r = 1;
  if (view.roundTick > 1350 && myKills <= otherKills) r = 0.72;
  if (view.roundTick > 1850 && myKills <= otherKills) r = 0.5;
  if (myKills > otherKills) r = 1.22;
  if (myScore + 1 < bestScore) r *= 0.88;
  return r;
}
function chooseEvade(view, base, wp, risk, holdTurn) {
  const me = view.me, mz = view.maze, H = 32;
  const threats = makeThreats(view, H);
  let best = null;
  for (let mv = -1; mv <= 1; mv++) for (let tn = -1; tn <= 1; tn++) {
    const p = { x: me.x, y: me.y, h: me.heading };
    let cost = 0, fx = p.x, fy = p.y, fh = p.h;
    for (let t = 0; t < H; t++) {
      stepPose(mz, p, mv, tn);
      if (t === 0) { fx = p.x; fy = p.y; fh = p.h; }
      for (const th of threats) {
        if (th.owner === view.seat && th.safe && t < 3) continue;
        const segs = th.ticks[t];
        if (!segs) continue;
        for (let q = 0; q < segs.length; q += 4) {
          if (sweepObb(segs[q], segs[q + 1], segs[q + 2] - segs[q], segs[q + 3] - segs[q + 1], p.x, p.y, COS[p.h], SIN[p.h], 13, 10, th.r + 1.2) >= 0) {
            cost += (4300 / (t + 1.4) + (th.kind === 'missile' ? 700 : 0)) * risk;
          } else {
            const dd = pointSegD2(p.x, p.y, segs[q], segs[q + 1], segs[q + 2], segs[q + 3]);
            const rr = th.r + 22;
            if (t < 20 && dd < rr * rr) cost += (rr - Math.sqrt(dd)) * 1.25 * risk * risk / (t + 2);
          }
        }
        if (th.kind === 'frag' && th.ttl < H && t >= th.ttl && t < th.ttl + 18) {
          const pi = (th.pos.length - 2);
          if (pi >= 0 && d2(p.x, p.y, th.pos[pi], th.pos[pi + 1]) < 112 * 112) cost += 420 * risk / (t + 2);
        }
      }
      for (const m of view.mines) {
        if (m.armed || m.armIn <= t + 1) {
          const rr = m.radius + 15, dd = d2(p.x, p.y, m.x, m.y);
          if (dd < rr * rr) cost += 1000 * risk / (t + 1.5);
          else if (dd < (rr + 18) * (rr + 18)) cost += 70 * risk / (t + 2);
        }
      }
      for (const b of view.chargeBeams) {
        if (t + 1 >= b.fireIn) {
          const dd = polyD2(p.x, p.y, b.points), br = risk < 0.75 ? 0.75 : risk;
          if (dd < 17 * 17) cost += 5200 * br / (t + 1.3);
          else if (dd < 29 * 29) cost += 180 * br / (t + 2);
        }
      }
      for (const e of view.tanks) {
        if (!e.alive || e.seat === view.seat) continue;
        let ex = e.x, ey = e.y;
        if (e.laserCharge <= 0) { ex += e.vx * (t + 1); ey += e.vy * (t + 1); }
        if (d2(p.x, p.y, ex, ey) < 34 * 34) cost += 260 / (t + 1.5);
      }
    }
    if (wp) {
      const d0 = Math.hypot(me.x - wp.x, me.y - wp.y), d1 = Math.hypot(fx - wp.x, fy - wp.y);
      cost += (d1 - d0) * 7 + d1 * 0.03;
      cost += Math.abs(hd(fh, angTo(fx, fy, wp.x, wp.y))) * 0.015;
    }
    if (mv !== base.move) cost += 4;
    if (tn !== base.turn) cost += holdTurn ? 18 : 3;
    if (mv === 0) cost += 1.5;
    if (!best || cost < best.cost) best = { move: mv, turn: tn, cost };
  }
  return { move: best.move, turn: best.turn };
}
function missilePlan(view, enemy) {
  const me = view.me, mz = view.maze;
  const want = angTo(me.x, me.y, enemy.x, enemy.y);
  let best = null;
  for (let ai = 0; ai < 64; ai++) {
    const h = (me.heading + ai * 64) & AM;
    const gap = wallGap(mz, me.x, me.y, h, 4, 72);
    if (gap < 48) continue;
    const diff = hd(me.heading, h), steps = Math.abs(diff) / 64;
    const score = Math.abs(hd(h, want)) / 180 + steps * 2 - gap * 0.02;
    if (!best || score < best.score) best = { h, diff, score };
  }
  if (!best) return null;
  const a = aimAt(me, angTo(me.x, me.y, me.x + COS[best.h] * 50, me.y + SIN[best.h] * 50));
  a.h = best.h; a.diff = hd(me.heading, best.h); a.ready = Math.abs(a.diff) <= 64; a.turn = Math.abs(a.diff) <= 24 ? 0 : a.diff > 0 ? 1 : -1;
  return a;
}
function beamTrace(mz, x, y, h) {
  const s = { x, y, h, r: 1.5, b: 4, wb: 0, spent: false };
  const segs = [];
  moveProj(mz, s, 480, segs);
  return segs;
}
function laserSelfHit(me, h, segs) {
  let acc = 0;
  for (let q = 0; q < segs.length; q += 4) {
    let x0 = segs[q], y0 = segs[q + 1];
    const x1 = segs[q + 2], y1 = segs[q + 3];
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (len <= 0.01) continue;
    let used = len;
    if (acc < 21) {
      const skip = Math.min(len, 21 - acc);
      x0 += (x1 - x0) / len * skip;
      y0 += (y1 - y0) / len * skip;
      used -= skip;
    }
    acc += len;
    if (used > 0.1 && sweepObb(x0, y0, x1 - x0, y1 - y0, me.x, me.y, COS[h], SIN[h], 13, 10, 2.2) >= 0) return true;
  }
  return false;
}
function scanLaser(view) {
  const me = view.me, mz = view.maze;
  let best = null;
  for (let ai = 0; ai < 64; ai++) {
    const h = (me.heading + ai * 64) & AM;
    const diff = hd(me.heading, h), steps = Math.abs(diff) / 64, wait = Math.max(0, steps - 1);
    const segs = beamTrace(mz, me.x, me.y, h);
    if (laserSelfHit(me, h, segs)) continue;
    for (const e of view.tanks) {
      if (!e.alive || e.seat === view.seat) continue;
      let hit = false, bi = 99;
      for (let q = 0; q < segs.length; q += 4) {
        if (tankHitSeg(segs[q], segs[q + 1], segs[q + 2], segs[q + 3], e, wait + 18, 2.3)) { hit = true; bi = q / 4; break; }
      }
      if (!hit) continue;
      const ed = Math.sqrt(d2(me.x, me.y, e.x, e.y));
      const mobile = e.laserCharge <= 0 && Math.hypot(e.vx, e.vy) > 0.4;
      const score = ed * 0.22 + bi * 16 + wait * 5 + (mobile ? 32 : 0);
      if (!best || score < best.score) best = { h, diff, score };
    }
  }
  return best;
}
function selfRisk(view, h, speed, rad, bounces, maxT) {
  const me = view.me, mz = view.maze, segs = [];
  const s = { x: me.x, y: me.y, h, r: rad, b: bounces, wb: 0, spent: false };
  for (let t = 0; t <= maxT && !s.spent; t++) {
    segs.length = 0;
    moveProj(mz, s, t === 0 ? 17 : speed, segs);
    const tm = t === 0 ? 0 : t - 0.5;
    if (tm < 5) continue;
    for (let q = 0; q < segs.length; q += 4) {
      if (sweepObb(segs[q], segs[q + 1], segs[q + 2] - segs[q], segs[q + 3] - segs[q + 1], me.x, me.y, COS[me.heading], SIN[me.heading], 13, 10, rad + 1) >= 0) return tm;
    }
  }
  return 0;
}
function incomingMissile(view) {
  let out = null, bd = 1e18;
  for (const s of view.shots) {
    if (s.kind !== 'missile' || s.owner === view.seat) continue;
    const dd = d2(view.me.x, view.me.y, s.x, s.y);
    if (s.target === view.seat && dd < bd) { bd = dd; out = s; }
    else if (s.target < 0 && dd < 100 * 100 && dd < bd) { bd = dd; out = s; }
  }
  return out;
}
function interceptPlan(view) {
  const me = view.me;
  if (me.weapon !== null || me.bulletsOut >= 5) return null;
  const m = incomingMissile(view);
  if (!m) return null;
  const dd = Math.sqrt(d2(me.x, me.y, m.x, m.y));
  if (dd > 155) return null;
  let bp = null, bs = 1e9;
  for (let lead = 4; lead <= 36; lead += 2) {
    const px = m.x + m.vx * lead, py = m.y + m.vy * lead;
    if (blocked(view.maze, me.x, me.y, px, py, 4)) continue;
    const travel = Math.sqrt(d2(me.x, me.y, px, py)) / 4.6;
    const err = Math.abs(travel - lead), score = err + lead * 0.03;
    if (score < bs) { bs = score; bp = { x: px, y: py, err }; }
  }
  if (!bp || bp.err > 3.2) {
    if (dd > 95 || blocked(view.maze, me.x, me.y, m.x, m.y, 4)) return null;
    bp = { x: m.x, y: m.y, err: 0 };
  }
  return aimAt(me, angTo(me.x, me.y, bp.x, bp.y));
}
export function act(view, seat) {
  if (!mem) reset({ seat });
  if (mem.round !== view.round) {
    mem.round = view.round; mem.stuck = 0; mem.unstick = 0;
    mem.lastX = view.me.x; mem.lastY = view.me.y;
  }
  const me = view.me;
  if (!me.alive || view.phase === 'over') return { move: 0, turn: 0, fire: false };
  const ne = nearestEnemy(view);
  const goal = chooseGoal(view, ne);
  let nav = goal ? navAction(view, goal) : { move: 0, turn: 0, x: me.x, y: me.y };
  let fire = false, fireH = -1;
  if (me.cooldown <= 0 && !me.shellId && me.laserCharge <= 0 && ne.enemy) {
    if (!me.weapon) {
      const intercept = interceptPlan(view);
      if (intercept) {
        nav.turn = intercept.turn;
        if (intercept.ready) { fire = true; fireH = intercept.h; }
      } else if (me.bulletsOut < 5) {
        const scan = scanShot(view, 4.6, 3.2, 5, 44);
        if (scan && scan.hit.time < 50 && scan.score < 78) {
          const sr = selfRisk(view, scan.h, 4.6, 3.2, 5, 55);
          const diff = hd(me.heading, scan.h);
          nav.turn = Math.abs(diff) <= 24 ? 0 : diff > 0 ? 1 : -1;
          if ((!sr || sr + scan.wait > scan.hit.time + 14) && Math.abs(diff) <= 64) { fire = true; fireH = scan.h; }
        } else {
          const e = ne.enemy, dd = Math.sqrt(ne.euclid2);
          const lead = Math.min(28, dd / 4.6);
          const px = e.x + e.vx * lead, py = e.y + e.vy * lead;
          const aa = aimAt(me, angTo(me.x, me.y, px, py));
          if (dd < 145 && !blocked(view.maze, me.x, me.y, px, py, 3.2)) {
            nav.turn = aa.turn;
            if (aa.ready) { fire = true; fireH = aa.h; }
          }
        }
      }
    } else if (me.weapon === 'missile') {
      const mp = missilePlan(view, ne.enemy);
      if (mp) {
        nav.turn = mp.turn;
        if (mp.ready) { fire = true; fireH = mp.h; }
      }
    } else if (me.weapon === 'gatling') {
      const scan = scanShot(view, 5.8, 2, 2, 30);
      if (scan && scan.hit.time < 32 && scan.hit.wb === 0 && scan.score < 48) {
        const diff = hd(me.heading, scan.h);
        nav.turn = Math.abs(diff) <= 24 ? 0 : diff > 0 ? 1 : -1;
        if (Math.abs(diff) <= 64) { fire = true; fireH = scan.h; }
      } else {
        const e = ne.enemy, dd = Math.sqrt(ne.euclid2);
        const aa = aimAt(me, angTo(me.x, me.y, e.x, e.y));
        nav.turn = aa.turn;
        if (aa.ready && dd < 72 && !blocked(view.maze, me.x, me.y, e.x, e.y, 2)) { fire = true; fireH = aa.h; }
      }
    } else if (me.weapon === 'frag') {
      const e = ne.enemy;
      const aa = aimAt(me, angTo(me.x, me.y, e.x, e.y));
      nav.turn = aa.turn;
      if (aa.ready && ne.cells <= 3 && wallGap(view.maze, me.x, me.y, aa.h, 5, 38) > 22) { fire = true; fireH = aa.h; }
    } else if (me.weapon === 'mine') {
      fire = ne.cells <= 2 || ne.euclid2 < 130 * 130;
    } else if (me.weapon === 'laser') {
      const scan = scanLaser(view);
      if (scan && scan.score < 82) {
        const diff = hd(me.heading, scan.h);
        nav.turn = Math.abs(diff) <= 24 ? 0 : diff > 0 ? 1 : -1;
        if (Math.abs(diff) <= 64) { fire = true; fireH = scan.h; }
      }
    }
  }
  if (me.shellId) {
    const sh = view.shots.find(s => s.id === me.shellId);
    if (sh && sh.age >= 10) {
      let bd = 1e12;
      for (const t of view.tanks) if (t.alive && t.seat !== seat) bd = Math.min(bd, d2(sh.x, sh.y, t.x, t.y));
      const sd = d2(sh.x, sh.y, me.x, me.y);
      const cover = blocked(view.maze, sh.x, sh.y, me.x, me.y, 1.6);
      const cellGap = view.maze.distance(view.maze.cellAt(sh.x, sh.y), view.maze.cellAt(me.x, me.y));
      if ((bd < 66 * 66 && sd > 135 * 135) || (bd < 50 * 50 && sd > 112 * 112) || (bd < 58 * 58 && cover && cellGap >= 2 && sd > 95 * 95)) fire = true;
    }
  }
  let out = updateStuck(view, { move: nav.move, turn: nav.turn });
  if (needEvade(view, 32)) out = chooseEvade(view, out, nav, riskLevel(view), fire && fireH >= 0);
  if (fire && fireH >= 0) {
    const endH = (me.heading + (out.turn > 0 ? 64 : out.turn < 0 ? -64 : 0)) & AM;
    if (endH !== fireH) fire = false;
  }
  out.fire = fire;
  return out;
}
