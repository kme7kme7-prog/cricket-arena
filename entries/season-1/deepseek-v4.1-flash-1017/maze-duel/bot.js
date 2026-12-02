// deepseek-v4-1-flash-1017 — 4P maze tanks FFA (maze-tanks-1.3.0)
// v2: sustained gunnery (fire on every cooldown while aimed), predictive threat
// avoidance over a longer horizon, and strict self-ricochet checks.
export const name = 'deepseek-v4-1-flash-1017';

const ANG = 4096, HALF = 2048, TURN = 64;
const UNIT = (Math.PI * 2) / ANG;
const FWD = 2.7, REV = 2.2;
const HL = 13, HW = 10;
const BSPEED = 4.6, BR = 3.2;

const COS = new Float64Array(ANG), SIN = new Float64Array(ANG);
for (let i = 0; i < ANG; i++) { COS[i] = Math.cos(i * UNIT); SIN[i] = Math.sin(i * UNIT); }

const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
const SIM_N = 40;
const OX = new Float64Array(SIM_N), OY = new Float64Array(SIM_N);
const PRED_N = 96;
const PX = new Float64Array(PRED_N), PY = new Float64Array(PRED_N);
let HP = 0;
const TN_MAX = 900;
const TX = new Float64Array(TN_MAX), TY = new Float64Array(TN_MAX);
const TT = new Float64Array(TN_MAX), TR = new Float64Array(TN_MAX);
let TN = 0;

let HA = 0;

let M = null;
export const DBG = {tick: 0, dist: 0, visible: false, intentTurn: 0, intentMove: 0, bestTurn: 0, bestMove: 0, dmg: [0,0,0,0,0,0,0,0,0], threat: 0, bestDanger: 0, fire: false, nh: 0, aim: 0, aligned: 0, mode: '', selfRisk: 0, th: -1, tself: 0, thit_b: 0};

export function reset(info) {
  M = {
    seat: info.seat, maze: null, walls: [], cols: 0, rows: 0, near: [],
    stuck: 0, lastX: 0, lastY: 0, lastCell: -1,
    fleeCell: -1, fleeAt: -1, tick: 0
  };
}

function hdn(a, b) { return ((b - a + HALF) & 4095) - HALF; }
function hnorm(a) { return ((a % ANG) + ANG) % ANG; }
function headingTo(dx, dy) { return hnorm(Math.round(Math.atan2(dy, dx) / UNIT)); }

function boxTime(px, py, dx, dy, x0, y0, x1, y1) {
  let tx0, tx1;
  if (dx > 0) { tx0 = (x0 - px) / dx; tx1 = (x1 - px) / dx; }
  else if (dx < 0) { tx0 = (x1 - px) / dx; tx1 = (x0 - px) / dx; }
  else { if (px <= x0 || px >= x1) return -1; tx0 = -1e9; tx1 = 1e9; }
  let ty0, ty1;
  if (dy > 0) { ty0 = (y0 - py) / dy; ty1 = (y1 - py) / dy; }
  else if (dy < 0) { ty0 = (y1 - py) / dy; ty1 = (y0 - py) / dy; }
  else { if (py <= y0 || py >= y1) return -1; ty0 = -1e9; ty1 = 1e9; }
  const a = tx0 > ty0 ? tx0 : ty0, b = tx1 < ty1 ? tx1 : ty1;
  if (a >= b || b <= 0 || a > 1) return -1;
  if (a < 0) HA = tx0 > ty0 ? 1 : 2;
  else { const d = tx0 - ty0; HA = (d < 1e-12 && d > -1e-12) ? 3 : (d > 0 ? 1 : 2); }
  return a < 0 ? 0 : a;
}

function wallRay(walls, px, py, dx, dy, r) {
  let best = 2, axis = 0;
  const minx = (dx < 0 ? px + dx : px) - r, maxx = (dx < 0 ? px : px + dx) + r;
  const miny = (dy < 0 ? py + dy : py) - r, maxy = (dy < 0 ? py : py + dy) + r;
  for (let k = 0; k < walls.length; k++) {
    const w = walls[k];
    if (maxx < w[0] || minx > w[2] || maxy < w[1] || miny > w[3]) continue;
    const t = boxTime(px, py, dx, dy, w[0] - r, w[1] - r, w[2] + r, w[3] + r);
    if (t < 0) continue;
    if (t < best) { best = t; axis = HA; }
    else if (t === best && HA !== axis) axis = 3;
  }
  HA = axis;
  return best;
}

let SX = 0, SY = 0, SH = 0;
function stepShot(x, y, h, dist, r, walls) {
  let rem = dist, guard = 0;
  while (rem > 1e-9 && guard++ < 4) {
    const dx = COS[h] * rem, dy = SIN[h] * rem;
    const t = wallRay(walls, x, y, dx, dy, r);
    const axis = HA;
    if (t >= 2) { x += dx; y += dy; break; }
    x += dx * t; y += dy * t;
    if (t < 1e-9) break;
    if (axis === 1) { x -= dx > 0 ? 1e-7 : -1e-7; h = (HALF - h) & 4095; }
    else if (axis === 2) { y -= dy > 0 ? 1e-7 : -1e-7; h = (-h) & 4095; }
    else { x -= dx > 0 ? 1e-7 : -1e-7; y -= dy > 0 ? 1e-7 : -1e-7; h = (h + HALF) & 4095; }
    rem *= (1 - t);
  }
  SX = x; SY = y; SH = h;
}

function losClear(x0, y0, x1, y1, walls, r) {
  const dx = x1 - x0, dy = y1 - y0;
  const minx = (dx < 0 ? x1 : x0) - r, maxx = (dx < 0 ? x0 : x1) + r;
  const miny = (dy < 0 ? y1 : y0) - r, maxy = (dy < 0 ? y0 : y1) + r;
  for (let k = 0; k < walls.length; k++) {
    const w = walls[k];
    if (maxx < w[0] || minx > w[2] || maxy < w[1] || miny > w[3]) continue;
    if (boxTime(x0, y0, dx, dy, w[0] - r, w[1] - r, w[2] + r, w[3] + r) >= 0) return false;
  }
  return true;
}

function circleHitsRect(px, py, r, x0, y0, x1, y1) {
  const qx = px < x0 ? x0 : px > x1 ? x1 : px;
  const qy = py < y0 ? y0 : py > y1 ? y1 : py;
  const dx = px - qx, dy = py - qy;
  return dx * dx + dy * dy < r * r;
}

function blockedAt(walls, px, py, r) {
  for (let k = 0; k < walls.length; k++) {
    const w = walls[k];
    if (px + r < w[0] || px - r > w[2] || py + r < w[1] || py - r > w[3]) continue;
    if (circleHitsRect(px, py, r, w[0], w[1], w[2], w[3])) return true;
  }
  return false;
}

function sweepTank(px, py, dx, dy, r, t) {
  const c = COS[t.heading], s = SIN[t.heading];
  const rx = px - t.x, ry = py - t.y;
  const lx = rx * c + ry * s, ly = -rx * s + ry * c;
  const ldx = dx * c + dy * s, ldy = -dx * s + dy * c;
  return boxTime(lx, ly, ldx, ldy, -(HL + r), -(HW + r), HL + r, HW + r);
}

function simOwn(x, y, h, move, turn, walls) {
  const sp = move > 0 ? FWD : move < 0 ? -REV : 0;
  if (turn) h = (h + turn * TURN) & 4095;
  for (let t = 0; t < SIM_N; t++) {
    if (sp) {
      const nx = x + COS[h] * sp, ny = y + SIN[h] * sp;
      if (!blockedAt(walls, nx, ny, 11)) { x = nx; y = ny; }
    }
    OX[t] = x; OY[t] = y;
  }
}

function prepPred(x, y, h, move, turn, walls) {
  const sp = move > 0 ? FWD : move < 0 ? -REV : 0;
  if (turn) h = (h + turn * TURN) & 4095;
  for (let t = 0; t < PRED_N; t++) {
    if (sp) {
      const nx = x + COS[h] * sp, ny = y + SIN[h] * sp;
      if (!blockedAt(walls, nx, ny, 11)) { x = nx; y = ny; }
    }
    PX[t] = x; PY[t] = y;
  }
  HP = h;
}

function addT(x, y, t, r) {
  if (TN >= TN_MAX) return;
  TX[TN] = x; TY[TN] = y; TT[TN] = t; TR[TN] = r;
  TN++;
}

function buildThreats(view, me, seat, walls) {
  TN = 0;
  const shots = view.shots;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (s.ttl <= 1) continue;
    const dx = s.x - me.x, dy = s.y - me.y;
    const d2m = dx * dx + dy * dy;
    if (d2m > 300 * 300) continue;
    if (s.owner === seat) {
      if (s.ownerSafe) continue;
      if (d2m < 45 * 45 && s.vx * dx + s.vy * dy < 0) continue;
    }
    let x = s.x, y = s.y, h = s.heading;
    const n = s.ttl < SIM_N + 1 ? s.ttl : SIM_N + 1;
    for (let t = 1; t <= n; t++) {
      stepShot(x, y, h, s.speed, s.radius, walls);
      x = SX; y = SY; h = SH;
      addT(x, y, t, s.radius + 1);
    }
  }
  const cb = view.chargeBeams;
  for (let i = 0; i < cb.length; i++) {
    const b = cb[i];
    if (b.owner === seat || b.fireIn > SIM_N) continue;
    const pts = b.points, t = b.fireIn;
    for (let k = 0; k + 3 < pts.length; k += 2) {
      const x0 = pts[k], y0 = pts[k + 1], x1 = pts[k + 2], y1 = pts[k + 3];
      const len = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0));
      const n = Math.min(30, Math.ceil(len / 14));
      for (let j = 0; j <= n; j++) addT(x0 + (x1 - x0) * j / n, y0 + (y1 - y0) * j / n, t, 3);
    }
  }
  const mines = view.mines;
  for (let i = 0; i < mines.length; i++) {
    const m = mines[i];
    if (!m.armed && m.armIn > SIM_N) continue;
    addT(m.x, m.y, m.armed ? 0 : m.armIn, 13);
  }
  // proactive: enemies that can see us and are (nearly) aimed at us may fire next tick
  for (let i = 0; i < view.tanks.length; i++) {
    const tk = view.tanks[i];
    if (!tk.alive || tk.seat === seat || tk.weapon !== null || tk.cooldown > 4) continue;
    const dx = me.x - tk.x, dy = me.y - tk.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > 330) continue;
    const aimH = headingTo(dx, dy);
    if (Math.abs(hdn(tk.heading, aimH)) > 74) continue;
    if (!losClear(tk.x, tk.y, me.x, me.y, walls, 2)) continue;
    for (let dd = 30; dd < 340; dd += 24) {
      const t = dd / 4.6;
      if (t > SIM_N) break;
      addT(tk.x + COS[tk.heading] * dd, tk.y + SIN[tk.heading] * dd, t, 4);
    }
  }
}

function pickGoal(view, me, seat, myCell) {
  const maze = view.maze;
  const unarmed = me.weapon === null && me.gatlingLeft === 0 && me.shellId === 0;
  let foe = null, foeMd = 1e9, foeE = 1e9;
  for (let i = 0; i < view.tanks.length; i++) {
    const t = view.tanks[i];
    if (!t.alive || t.seat === seat) continue;
    const md = maze.distance(myCell, maze.cellAt(t.x, t.y));
    const ddx = t.x - me.x, ddy = t.y - me.y;
    const e = ddx * ddx + ddy * ddy;
    if (md < foeMd || (md === foeMd && e < foeE)) { foeMd = md; foeE = e; foe = t; }
  }
  let crateCell = -1, crateMd = 1e9;
  if (unarmed) {
    for (let i = 0; i < view.crates.length; i++) {
      const c = view.crates[i];
      if (c.weapon === 'mine' && me.weapon === 'mine') continue;
      if (c.weapon === 'frag') continue;
      const d = maze.distance(myCell, c.cell);
      if (d >= 0 && d < crateMd) { crateMd = d; crateCell = c.cell; }
    }
  }
  const rt = view.roundTick;
  let kills = view.roundKills[seat] || 0, maxOther = -1;
  for (let i = 0; i < view.tanks.length; i++) {
    if (i === seat) continue;
    const v = view.roundKills[i] || 0;
    if (v > maxOther) maxOther = v;
  }
  if (rt > 1950 && kills > maxOther && foe) {
    if (M.fleeCell < 0 || rt - M.fleeAt > 40) {
      let best = myCell, bestD = -1;
      const foeCell = maze.cellAt(foe.x, foe.y);
      const N = maze.cols * maze.rows;
      for (let i = 0; i < N; i++) {
        const d = maze.distance(i, foeCell);
        if (d > bestD) { bestD = d; best = i; }
      }
      M.fleeCell = best; M.fleeAt = rt;
    }
    return {mode: 'flee', goal: M.fleeCell, foe, foeDist: Math.sqrt(foeE), foeMd, crateCell, crateMd};
  }
  if (crateCell >= 0 && crateMd <= 7 && (foeMd > crateMd + 1 || crateMd <= 1)) {
    return {mode: 'crate', goal: crateCell, foe, foeDist: Math.sqrt(foeE), foeMd, crateCell, crateMd};
  }
  if (foe) {
    return {mode: 'hunt', goal: maze.cellAt(foe.x, foe.y), foe, foeDist: Math.sqrt(foeE), foeMd, crateCell, crateMd};
  }
  if (crateCell >= 0) return {mode: 'crate', goal: crateCell, foe: null, foeDist: 0, foeMd: 0, crateCell, crateMd};
  return {mode: 'idle', goal: myCell, foe: null, foeDist: 0, foeMd: 0, crateCell, crateMd};
}

function waypoint(maze, me, myCell, goal) {
  const cols = M.cols;
  const d0 = maze.distance(myCell, goal);
  if (d0 <= 0) return maze.cellCenter(myCell);
  const c = myCell % cols, r = (myCell / cols) | 0;
  let next = myCell, bestCost = 1e9;
  for (let k = 0; k < 4; k++) {
    if (!maze.open(c, r, k)) continue;
    const nb = (r + DR[k]) * cols + c + DC[k];
    if (maze.distance(nb, goal) !== d0 - 1) continue;
    const cc = maze.cellCenter(nb);
    const cost = Math.abs(hdn(me.heading, headingTo(cc[0] - me.x, cc[1] - me.y)));
    if (cost < bestCost) { bestCost = cost; next = nb; }
  }
  if (next === myCell) return maze.cellCenter(myCell);
  let wp = maze.cellCenter(next);
  const dx = wp[0] - me.x, dy = wp[1] - me.y;
  if (dx * dx + dy * dy < 900 && d0 > 1) {
    const d1 = maze.distance(next, goal);
    const c2 = next % cols, r2 = (next / cols) | 0;
    let bestCost2 = 1e9;
    for (let k = 0; k < 4; k++) {
      if (!maze.open(c2, r2, k)) continue;
      const nb = (r2 + DR[k]) * cols + c2 + DC[k];
      if (maze.distance(nb, goal) !== d1 - 1) continue;
      const cc = maze.cellCenter(nb);
      const cost = Math.abs(hdn(me.heading, headingTo(cc[0] - me.x, cc[1] - me.y)));
      if (cost < bestCost2) { bestCost2 = cost; wp = cc; }
    }
  }
  return wp;
}

function aimLead(me, foe, speed) {
  let px = foe.x, py = foe.y;
  let d = Math.sqrt((px - me.x) * (px - me.x) + (py - me.y) * (py - me.y));
  for (let i = 0; i < 3; i++) {
    const t = d / speed;
    px = foe.x + foe.vx * t;
    py = foe.y + foe.vy * t;
    d = Math.sqrt((px - me.x) * (px - me.x) + (py - me.y) * (py - me.y));
  }
  return headingTo(px - me.x, py - me.y);
}

function selfNear(bx, by, t) {
  if (t < 6) return false;
  const idx = t < PRED_N ? t : PRED_N - 1;
  let px = PX[idx], py = PY[idx];
  if (t >= PRED_N) {
    px += COS[HP] * FWD * (t - PRED_N + 1);
    py += SIN[HP] * FWD * (t - PRED_N + 1);
  }
  const ddx = bx - px, ddy = by - py;
  return ddx * ddx + ddy * ddy < 484;
}

function selfRisk(x, y, h, walls, ticks) {
  let cx = x, cy = y, ch = h, trav = 0, bounces = 5, away = 0;
  for (let t = 0; t < ticks; t++) {
    const dx = COS[ch] * BSPEED, dy = SIN[ch] * BSPEED;
    const wt = wallRay(walls, cx, cy, dx, dy, BR);
    const axis = HA;
    if (wt >= 2) { cx += dx; cy += dy; trav += BSPEED; }
    else {
      cx += dx * wt; cy += dy * wt; trav += BSPEED * wt;
      if (wt < 1e-9) return false;
      if (bounces <= 0) return false;
      bounces--;
      if (axis === 1) { cx -= dx > 0 ? 1e-7 : -1e-7; ch = (HALF - ch) & 4095; }
      else if (axis === 2) { cy -= dy > 0 ? 1e-7 : -1e-7; ch = (-ch) & 4095; }
      else { cx -= dx > 0 ? 1e-7 : -1e-7; cy -= dy > 0 ? 1e-7 : -1e-7; ch = (ch + HALF) & 4095; }
    }
    const ddx = x - cx, ddy = y - cy;
    const d2 = ddx * ddx + ddy * ddy;
    if (d2 > 1600) away = 1;
    if (away && d2 < 625) {
      if (COS[ch] * ddx + SIN[ch] * ddy > -0.5) return true;
    }
  }
  return false;
}

function laserRisk(x, y, h, walls) {
  let cx = x, cy = y, ch = h, rem = 480, trav = 0, bounces = 4, away = 0;
  for (let t = 0; t < 200 && rem > 1e-9; t++) {
    const dx = COS[ch] * rem, dy = SIN[ch] * rem;
    const wt = wallRay(walls, cx, cy, dx, dy, 1.5);
    const axis = HA;
    if (wt >= 2) { cx += dx; cy += dy; trav += rem; break; }
    trav += rem * wt;
    cx += dx * wt; cy += dy * wt;
    const ddx = x - cx, ddy = y - cy;
    const d2 = ddx * ddx + ddy * ddy;
    if (d2 > 1600) away = 1;
    if (away && d2 < 484 && COS[ch] * ddx + SIN[ch] * ddy > 0) return true;
    if (wt < 1e-9 || bounces <= 0) break;
    bounces--;
    if (axis === 1) { cx -= dx > 0 ? 1e-7 : -1e-7; ch = (HALF - ch) & 4095; }
    else if (axis === 2) { cy -= dy > 0 ? 1e-7 : -1e-7; ch = (-ch) & 4095; }
    else { cx -= dx > 0 ? 1e-7 : -1e-7; cy -= dy > 0 ? 1e-7 : -1e-7; ch = (ch + HALF) & 4095; }
    rem *= (1 - wt);
  }
  return false;
}

function pointHitsObb(px, py, r, tx, ty, th) {
  const c = COS[th], sn = SIN[th];
  const rx = px - tx, ry = py - ty;
  const lx = rx * c + ry * sn, ly = -rx * sn + ry * c;
  const qx = lx > HL ? lx - HL : lx < -HL ? lx + HL : 0;
  const qy = ly > HW ? ly - HW : ly < -HW ? ly + HW : 0;
  return qx * qx + qy * qy < r * r;
}

let BH = -1, BSELF = 0;
function traceBeam(x, y, h, seat, tanks, walls) {
  BH = -1; BSELF = 0;
  let rem = 480, bounces = 4, trav = 0;
  for (let it = 0; it < 12 && rem > 1e-9; it++) {
    const dx = COS[h] * rem, dy = SIN[h] * rem;
    let bestT = 2;
    for (let i = 0; i < tanks.length; i++) {
      const tk = tanks[i];
      if (!tk.alive) continue;
      const tt = sweepTank(x, y, dx, dy, 1.5, tk);
      if (tt >= 0 && tt < bestT) { bestT = tt; }
    }
    const wt = wallRay(walls, x, y, dx, dy, 1.5);
    const axis = HA;
    if (bestT <= 1 && (wt >= 2 || bestT <= wt)) {
      const ix = x + dx * bestT, iy = y + dy * bestT;
      if (bestT * rem + trav > 21) {
        for (let i = 0; i < tanks.length; i++) {
          const tk = tanks[i];
          if (!tk.alive) continue;
          if (pointHitsObb(ix, iy, 3.2, tk.x, tk.y, tk.heading)) {
            if (tk.seat === seat) { BSELF = 1; return; }
            BH = tk.seat; return;
          }
        }
        if (!BSELF) { for (let i = 0; i < tanks.length; i++) { const tk = tanks[i]; if (tk.alive && tk.seat === seat && pointHitsObb(ix, iy, 3.2, tk.x, tk.y, tk.heading)) { BSELF = 1; return; } } }
      }
    }
    if (wt >= 2) { trav += rem; break; }
    trav += rem * wt;
    if (wt < 1e-9 || bounces <= 0) break;
    bounces--;
    x += dx * wt; y += dy * wt;
    if (axis === 1) { x -= dx > 0 ? 1e-7 : -1e-7; h = (HALF - h) & 4095; }
    else if (axis === 2) { y -= dy > 0 ? 1e-7 : -1e-7; h = (-h) & 4095; }
    else { x -= dx > 0 ? 1e-7 : -1e-7; y -= dy > 0 ? 1e-7 : -1e-7; h = (h + HALF) & 4095; }
    rem *= (1 - wt);
  }
}

let TH = -1, TSELF = 0, THIT_T = 0, THIT_B = 0;
function traceBullet(x, y, h, seat, tanks, walls, maxTravel) {
  TH = -1; TSELF = 0; THIT_T = 0; THIT_B = 0;
  let trav = 0, bounces = 5;
  for (let t = 0; t < 240; t++) {
    const dx = COS[h] * BSPEED, dy = SIN[h] * BSPEED;
    const wt = wallRay(walls, x, y, dx, dy, BR);
    const axis = HA;
    if (wt >= 2) { x += dx; y += dy; trav += BSPEED; }
    else {
      x += dx * wt; y += dy * wt; trav += BSPEED * wt;
      if (wt < 1e-9 || bounces <= 0) return;
      bounces--;
      if (axis === 1) { x -= dx > 0 ? 1e-7 : -1e-7; h = (HALF - h) & 4095; }
      else if (axis === 2) { y -= dy > 0 ? 1e-7 : -1e-7; h = (-h) & 4095; }
      else { x -= dx > 0 ? 1e-7 : -1e-7; y -= dy > 0 ? 1e-7 : -1e-7; h = (h + HALF) & 4095; }
    }
    if (selfNear(x, y, t)) { TSELF = 1; return; }
    for (let i = 0; i < tanks.length; i++) {
      const tk = tanks[i];
      if (!tk.alive) continue;
      if (tk.seat === seat) {
        if (trav > 24 && pointHitsObb(x, y, BR + 1, tk.x, tk.y, tk.heading)) { TSELF = 1; return; }
      } else {
        const ex = tk.x + tk.vx * (t + 1), ey = tk.y + tk.vy * (t + 1);
        if (pointHitsObb(x, y, BR + 1.6, ex, ey, tk.heading) ||
            pointHitsObb(x, y, BR + 1.6, tk.x, tk.y, tk.heading)) { TH = tk.seat; THIT_T = t; THIT_B = 5 - bounces; return; }
      }
    }
    if (trav > maxTravel) return;
  }
}

function nearestEnemy(x, y, seat, tanks) {
  let best = 1e18;
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i];
    if (!t.alive || t.seat === seat) continue;
    const dx = t.x - x, dy = t.y - y;
    const d = dx * dx + dy * dy;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

export function act(view, seat) {
  if (!M || M.seat !== seat) reset({seat});
  const me = view.me;
  if (!me || !me.alive) return 0;
  if (view.phase !== 'play') return 0;
  const maze = view.maze;
  if (M.maze !== maze) {
    M.maze = maze; M.walls = maze.walls;
    M.cols = maze.cols; M.rows = maze.rows; M.near = [];
    M.fleeCell = -1; M.fleeAt = -1;
  }
  const walls = M.walls;

  const near = M.near;
  near.length = 0;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w[2] < me.x - 320 || w[0] > me.x + 320 || w[3] < me.y - 320 || w[1] > me.y + 320) continue;
    near.push(w);
  }

  const myCell = maze.cellAt(me.x, me.y);
  const goal = pickGoal(view, me, seat, myCell);
  const foe = goal.foe;

  const movedx = me.x - M.lastX, movedy = me.y - M.lastY;
  const moved = movedx * movedx + movedy * movedy;
  M.lastX = me.x; M.lastY = me.y;
  if (moved < 0.04) M.stuck++; else M.stuck = 0;
  if (myCell !== M.lastCell) { M.lastCell = myCell; M.stuck = 0; }

  let intentTurn = 0, intentMove = 0, aim = me.heading, visible = false, dist = 0;
  if (foe) {
    const fx = foe.x - me.x, fy = foe.y - me.y;
    dist = Math.sqrt(fx * fx + fy * fy);
    visible = losClear(me.x, me.y, foe.x, foe.y, walls, 2);
    aim = aimLead(me, foe, BSPEED);
    if (goal.mode !== 'flee' && visible && dist < 430) {
      const dh = hdn(me.heading, aim);
      intentTurn = Math.abs(dh) <= 30 ? 0 : (dh > 0 ? 1 : -1);
      intentMove = dist > 60 ? 1 : -1;
    } else {
      const wp = waypoint(maze, me, myCell, goal.goal);
      const dh = hdn(me.heading, headingTo(wp[0] - me.x, wp[1] - me.y));
      intentTurn = Math.abs(dh) <= 30 ? 0 : (dh > 0 ? 1 : -1);
      intentMove = Math.abs(dh) <= 150 ? 1 : 0;
    }
  } else if (goal.mode === 'crate' || goal.mode === 'idle') {
    const wp = waypoint(maze, me, myCell, goal.goal);
    const dh = hdn(me.heading, headingTo(wp[0] - me.x, wp[1] - me.y));
    intentTurn = Math.abs(dh) <= 30 ? 0 : (dh > 0 ? 1 : -1);
    intentMove = Math.abs(dh) <= 150 ? 1 : 0;
  }
  if (M.stuck > 16) {
    intentMove = M.stuck % 2 ? 0 : 1;
    intentTurn = M.stuck % 6 < 3 ? 1 : -1;
    if (M.stuck > 44) M.stuck = 0;
  }

  buildThreats(view, me, seat, near);
  const ACT_T = [0, -1, 1, 0, 0, -1, 1, -1, 1];
  const ACT_M = [0, 0, 0, 1, -1, 1, 1, -1, -1];
  let bestScore = 1e18, bestTurn = intentTurn, bestMove = intentMove, bestDanger = 0;
  for (let a = 0; a < 9; a++) {
    const turn = ACT_T[a], move = ACT_M[a];
    simOwn(me.x, me.y, me.heading, move, turn, near);
    let dmg = 0;
    for (let k = 0; k < TN; k++) {
      const t = TT[k] | 0;
      if (t > SIM_N) continue;
      const idx = t <= 0 ? 0 : t - 1;
      const px = OX[idx], py = OY[idx];
      const dx = px - TX[k], dy = py - TY[k];
      const d2 = dx * dx + dy * dy;
      const lim = 17 + TR[k];
      if (d2 >= lim * lim) continue;
      const d = Math.sqrt(d2);
      dmg += (lim - d + 1) * (1 + (SIM_N - t) * 0.18);
    }
    const cost = dmg * 9 + (turn === intentTurn ? 0 : 2) + (move === intentMove ? 0 : 3);
    DBG.dmg[a] = dmg;
    if (cost < bestScore) { bestScore = cost; bestTurn = turn; bestMove = move; bestDanger = dmg; }
  }
  const nh = (me.heading + bestTurn * TURN) & 4095;
  prepPred(me.x, me.y, me.heading, bestMove, bestTurn, near);

  let fire = false;
  if (me.cooldown === 0 && !me.laserCharge) {
    const weapon = me.weapon;
    if (weapon === null) {
      if (me.bulletsOut < 5 && foe) {
        const aligned = Math.abs(hdn(nh, aim));
        traceBullet(me.x, me.y, nh, seat, view.tanks, walls, 380);
        if (!TSELF && TH >= 0 && THIT_B === 0 && THIT_T * 4.6 < 360) fire = true;
        else if (!TSELF && visible && aligned <= 40 && dist <= 95) fire = true;
      }
    } else if (weapon === 'gatling') {
      if (foe && visible && dist < 330 && Math.abs(hdn(nh, aim)) <= 48) fire = true;
    } else if (weapon === 'laser') {
      if (foe && bestDanger < 2.5 && !laserRisk(me.x, me.y, nh, walls)) {
        if (Math.abs(hdn(nh, aim)) <= 20) fire = true;
        else {
          traceBeam(me.x, me.y, nh, seat, view.tanks, walls);
          if (BH >= 0 && !BSELF) fire = true;
        }
      }
    } else if (weapon === 'frag') {
      if (!me.shellId) {
        if (bestDanger < 3) fire = true;
      }
    } else if (weapon === 'missile') {
      if (foe && dist > 90 && Math.abs(hdn(nh, aim)) <= 60) fire = true;
    } else if (weapon === 'mine') {
      if (foe && goal.foeMd <= 2 && dist < 200) fire = true;
    }
  }

  DBG.tick = view.tick; DBG.dist = dist; DBG.visible = visible; DBG.intentTurn = intentTurn; DBG.intentMove = intentMove;
  DBG.bestTurn = bestTurn; DBG.bestMove = bestMove; DBG.threat = TN; DBG.bestDanger = bestDanger; DBG.fire = fire;
  DBG.nh = nh; DBG.aim = aim; DBG.aligned = foe ? Math.abs(hdn(nh, aim)) : 999; DBG.mode = goal.mode;
  DBG.th = TH; DBG.tself = TSELF; DBG.thit_b = THIT_B;
  let mask = 0;
  if (bestMove > 0) mask |= 1; else if (bestMove < 0) mask |= 2;
  if (bestTurn < 0) mask |= 4; else if (bestTurn > 0) mask |= 8;
  if (fire) mask |= 16;
  return mask;
}
