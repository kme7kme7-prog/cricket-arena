// grok-4-7-xhigh rev3 — elbow cover, enemy gunlines, earlier kill pressure.
export const name = 'grok-4-7-xhigh';

const ANG = 4096;
const MASK = 4095;
const HALF = 2048;
const TURN = 64;
const HL = 13;
const HW = 10;
const FWD = 2.7;
const BACK = 2.2;
const MAX_H = 20;
const MAX_D = 14;
const COS = new Float64Array(ANG);
const SIN = new Float64Array(ANG);
const QUARTER = 1024;
const PI = 3.141592653589793;
const UNIT = (2 * PI) / ANG;
function taylorSin(x) {
  const x2 = x * x;
  let term = x, sum = x;
  for (let n = 1; n <= 14; n++) {
    term = -term * x2 / ((2 * n) * (2 * n + 1));
    sum += term;
  }
  return sum;
}
for (let k = 0; k <= QUARTER; k++) SIN[k] = taylorSin(k * UNIT);
SIN[QUARTER] = 1;
for (let k = QUARTER + 1; k < HALF; k++) SIN[k] = SIN[HALF - k];
for (let k = HALF; k < ANG; k++) SIN[k] = -SIN[k - HALF];
SIN[0] = 0;
SIN[HALF] = 0;
for (let k = 0; k < ANG; k++) COS[k] = SIN[(k + QUARTER) & MASK];

const DX4 = [1, 0, -1, 0];
const DY4 = [0, 1, 0, -1];
const AIMV = new Float64Array(64);
const Dx = new Float64Array(MAX_D * MAX_H);
const Dy = new Float64Array(MAX_D * MAX_H);
const Dalive = new Uint8Array(MAX_D * MAX_H);
const Drad = new Float64Array(MAX_D);
const Bx = new Float64Array(8);
const By = new Float64Array(8);
const Bh = new Int16Array(8);
const Bvx = new Float64Array(8);
const Bvy = new Float64Array(8);
const Bseat = new Int16Array(8);
const Bchg = new Int16Array(8);
const Bk = new Int16Array(8);
const Bcell = new Int16Array(8);
const LX = new Float64Array(8);
const LY = new Float64Array(8);
const Mx = new Float64Array(6);
const My = new Float64Array(6);
const Mvx = new Float64Array(6);
const Mvy = new Float64Array(6);
const Mr = new Float64Array(6);
const Minb = new Uint8Array(6);
const Fx = new Float64Array(4);
const Fy = new Float64Array(4);
const Fttl = new Int16Array(4);
const BX = { t: 0, axis: 0, inside: false };
const WQ = { t: 2, axis: 0 };
const SOL = {
  enemy: 1e9, self: 1e9, missile: 1e9, seat: -1, ix: 1, iy: 0, ex: 0, ey: 0,
  charge: 0, near: 1e9, nearAlong: 1e9, bAt: 0,
};
const ST = { x: 0, y: 0, h: 0, b: 0, dead: false };
const SCR = { x: 0, y: 0, bad: 0 };
const SIM = { x: 0, y: 0, h: 0, dead: -1, pressure: 0, bad: 0 };
const IDLE = { move: 0, turn: 0, fire: false };

let DN = 0;
let EN = 0;
let MN = 0;
let FN = 0;
let S = null;

function angDiff(a, b) {
  return ((b - a + HALF) & MASK) - HALF;
}

function headingTo(dx, dy) {
  if (dx === 0 && dy === 0) return 0;
  let h = Math.round(Math.atan2(dy, dx) * (ANG / (Math.PI * 2)));
  h %= ANG;
  if (h < 0) h += ANG;
  return h;
}

function boxSweep(px, py, dx, dy, x0, y0, x1, y1) {
  let tx0, tx1, ty0, ty1;
  if (dx > 0) { tx0 = (x0 - px) / dx; tx1 = (x1 - px) / dx; }
  else if (dx < 0) { tx0 = (x1 - px) / dx; tx1 = (x0 - px) / dx; }
  else {
    if (px <= x0 || px >= x1) return false;
    tx0 = -Infinity;
    tx1 = Infinity;
  }
  if (dy > 0) { ty0 = (y0 - py) / dy; ty1 = (y1 - py) / dy; }
  else if (dy < 0) { ty0 = (y1 - py) / dy; ty1 = (y0 - py) / dy; }
  else {
    if (py <= y0 || py >= y1) return false;
    ty0 = -Infinity;
    ty1 = Infinity;
  }
  const enter = tx0 > ty0 ? tx0 : ty0;
  const exit = tx1 < ty1 ? tx1 : ty1;
  if (enter >= exit || exit <= 0 || enter > 1) return false;
  if (enter < -1e-9) {
    BX.t = 0;
    BX.inside = true;
    BX.axis = tx0 > ty0 ? 1 : 2;
    return true;
  }
  BX.t = enter < 0 ? 0 : enter;
  BX.inside = false;
  const diff = tx0 - ty0;
  BX.axis = diff < 1e-12 && diff > -1e-12 ? 3 : diff > 0 ? 1 : 2;
  return true;
}

function wallQuery(px, py, dx, dy, rad) {
  let bestT = 2;
  let axis = 0;
  const minx = (dx < 0 ? px + dx : px) - rad;
  const maxx = (dx < 0 ? px : px + dx) + rad;
  const miny = (dy < 0 ? py + dy : py) - rad;
  const maxy = (dy < 0 ? py : py + dy) + rad;
  const n = S.wn;
  const x0s = S.wx0, y0s = S.wy0, x1s = S.wx1, y1s = S.wy1;
  for (let i = 0; i < n; i++) {
    if (maxx < x0s[i] || minx > x1s[i] || maxy < y0s[i] || miny > y1s[i]) continue;
    if (!boxSweep(px, py, dx, dy, x0s[i] - rad, y0s[i] - rad, x1s[i] + rad, y1s[i] + rad)) continue;
    if (BX.inside) continue;
    if (BX.t < bestT) { bestT = BX.t; axis = BX.axis; }
    else if (BX.t === bestT && BX.axis !== axis) axis = 3;
  }
  WQ.t = bestT;
  WQ.axis = axis;
}

function obbSweep(px, py, dx, dy, cx, cy, th, rad) {
  const ux = COS[th], uy = SIN[th];
  const rx = px - cx, ry = py - cy;
  const lx = rx * ux + ry * uy;
  const ly = -rx * uy + ry * ux;
  const ldx = dx * ux + dy * uy;
  const ldy = -dx * uy + dy * ux;
  if (!boxSweep(lx, ly, ldx, ldy, -(HL + rad), -(HW + rad), HL + rad, HW + rad)) return -1;
  if (BX.inside) return 0;
  return BX.t;
}

function obbPoint(px, py, rad, cx, cy, th) {
  const ux = COS[th], uy = SIN[th];
  const dx = px - cx, dy = py - cy;
  const lx = dx * ux + dy * uy;
  const ly = -dx * uy + dy * ux;
  return Math.abs(lx) <= HL + rad && Math.abs(ly) <= HW + rad;
}

function sweepCircle(px, py, dx, dy, cx, cy, rad) {
  const fx = px - cx, fy = py - cy;
  const a = dx * dx + dy * dy;
  if (a < 1e-12) return fx * fx + fy * fy <= rad * rad ? 0 : -1;
  const b = fx * dx + fy * dy;
  const c = fx * fx + fy * fy - rad * rad;
  const disc = b * b - a * c;
  if (disc < 0) return -1;
  const s = Math.sqrt(disc);
  let t = (-b - s) / a;
  if (t < 0 || t > 1) t = (-b + s) / a;
  if (t < 0 || t > 1) return -1;
  return t;
}

function pushCircle(x, y, rad) {
  const x0s = S.wx0, y0s = S.wy0, x1s = S.wx1, y1s = S.wy1;
  const n = S.wn;
  let bad = 0;
  for (let iter = 0; iter < 4; iter++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      let cx = x, cy = y;
      if (cx < x0s[i]) cx = x0s[i];
      else if (cx > x1s[i]) cx = x1s[i];
      if (cy < y0s[i]) cy = y0s[i];
      else if (cy > y1s[i]) cy = y1s[i];
      let dx = x - cx, dy = y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= rad * rad) continue;
      if (d2 < 1e-8) {
        const dl = x - x0s[i], dr = x1s[i] - x, dt = y - y0s[i], db = y1s[i] - y;
        let m = dl, ax = -1, ay = 0;
        if (dr < m) { m = dr; ax = 1; ay = 0; }
        if (dt < m) { m = dt; ax = 0; ay = -1; }
        if (db < m) { m = db; ax = 0; ay = 1; }
        x += ax * (m + rad);
        y += ay * (m + rad);
        bad = 1;
      } else {
        const d = Math.sqrt(d2);
        const push = rad - d + 0.08;
        x += (dx / d) * push;
        y += (dy / d) * push;
      }
      moved = true;
    }
    if (!moved) break;
  }
  SCR.x = x;
  SCR.y = y;
  SCR.bad = bad;
}

function cellIndex(x, y) {
  const cell = S.cell;
  let c = Math.floor(x / cell), r = Math.floor(y / cell);
  if (c < 0) c = 0;
  else if (c >= S.cols) c = S.cols - 1;
  if (r < 0) r = 0;
  else if (r >= S.rows) r = S.rows - 1;
  return r * S.cols + c;
}

function exitsAt(i) {
  const maze = S.maze;
  const cols = S.cols;
  const c = i % cols;
  const r = (i / cols) | 0;
  let n = 0;
  for (let d = 0; d < 4; d++) if (maze.open(c, r, d)) n++;
  return n;
}

function freedomCell(ex, ey, ix, iy) {
  const maze = S.maze;
  const i = cellIndex(ex, ey);
  const cols = S.cols;
  const c = i % cols;
  const r = (i / cols) | 0;
  const horiz = Math.abs(ix) >= Math.abs(iy);
  let open = 0;
  if (horiz) {
    if (maze.open(c, r, 1)) open++;
    if (maze.open(c, r, 3)) open++;
  } else {
    if (maze.open(c, r, 0)) open++;
    if (maze.open(c, r, 2)) open++;
  }
  if (open <= 0) return 8;
  if (open === 1) return 24;
  return 42;
}

function bindMaze(maze) {
  if (S.maze === maze) return;
  S.maze = maze;
  S.cell = maze.cell;
  S.cols = maze.cols;
  S.rows = maze.rows;
  S.N = maze.cols * maze.rows;
  const w = maze.walls;
  const n = w.length;
  S.wn = n;
  S.wx0 = new Float64Array(n);
  S.wy0 = new Float64Array(n);
  S.wx1 = new Float64Array(n);
  S.wy1 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    S.wx0[i] = w[i][0];
    S.wy0[i] = w[i][1];
    S.wx1[i] = w[i][2];
    S.wy1[i] = w[i][3];
  }
  S.dist = new Int16Array(S.N);
  S.parent = new Int16Array(S.N);
  S.threat = new Int16Array(S.N);
  S.goal = -1;
  S.scanTick = -100;
}

function onRound(me, view) {
  S.round = view.round;
  S.px = me.x;
  S.py = me.y;
  S.stuck = 0;
  S.revHold = 0;
  S.goal = -1;
  S.scanTick = -100;
  S.myMineCell = -1;
  S.myMineTick = -10000;
  S.cmdMove = 0;
  S.sideHold = 0;
  S.escN = 0;
}

function fillEnemies(view, me) {
  EN = 0;
  let nearD = 1e9;
  const tanks = view.tanks;
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i];
    if (!t.alive || t.seat === me.seat) continue;
    const k = EN;
    if (k >= 8) break;
    Bx[k] = t.x;
    By[k] = t.y;
    Bh[k] = t.heading | 0;
    Bvx[k] = t.vx || 0;
    Bvy[k] = t.vy || 0;
    Bseat[k] = t.seat;
    Bchg[k] = t.laserCharge | 0;
    Bk[k] = t.roundKills | 0;
    Bcell[k] = cellIndex(t.x, t.y);
    const d = Math.hypot(t.x - me.x, t.y - me.y);
    if (d < nearD) nearD = d;
    EN++;
  }
  S.nearD = nearD;
}

function decideMode(view, me) {
  let maxOther = -1;
  for (let i = 0; i < EN; i++) if (Bk[i] > maxOther) maxOther = Bk[i];
  const behind = me.roundKills <= maxOther;
  const late = view.roundTick > 1500;
  if (EN <= 1) S.mode = 1;
  else if (late && me.roundKills > maxOther) S.mode = 2;
  else if (view.roundTick > 700 && behind) S.mode = 1;
  else S.mode = 0;
  S.fireCut = S.mode === 2 ? 210 : EN <= 1 ? 96 : behind && view.roundTick > 500 ? 108 : 132;
  S.roundTick = view.roundTick;
  S.myK = me.roundKills | 0;
}

function markGunlines(me) {
  S.gunT = 99;
  S.gunH = 0;
  for (let i = 0; i < EN; i++) {
    const dist = rayToBody(Bx[i], By[i], Bh[i], 320, 3, 3.2, me.x, me.y, me.heading | 0);
    const eta = dist / 4.6;
    if (eta < S.gunT) { S.gunT = eta; S.gunH = Bh[i]; }
  }
}

function rayToBody(x, y, h, maxDist, bounces, rad, tx, ty, th) {
  let heading = h & MASK;
  let remaining = maxDist;
  let traveled = 0;
  let left = bounces;
  for (let iter = 0; iter < bounces + 2 && remaining > 0.4; iter++) {
    const dx = COS[heading] * remaining;
    const dy = SIN[heading] * remaining;
    wallQuery(x, y, dx, dy, rad);
    const wallT = WQ.t;
    const axis = WQ.axis;
    const seg = wallT > 1 ? 1 : wallT;
    const hit = obbSweep(x, y, dx * seg, dy * seg, tx, ty, th, rad + 2);
    if (hit >= 0) return traveled + hit * remaining * seg;
    if (wallT > 1) return 1e9;
    const adv = wallT * remaining;
    x += COS[heading] * adv;
    y += SIN[heading] * adv;
    traveled += adv;
    if (left <= 0) return 1e9;
    left--;
    if (axis === 1) { x -= Math.sign(dx) * 1e-4; heading = (HALF - heading) & MASK; }
    else if (axis === 2) { y -= Math.sign(dy) * 1e-4; heading = (-heading) & MASK; }
    else {
      x -= Math.sign(dx) * 1e-4;
      y -= Math.sign(dy) * 1e-4;
      heading = (heading + HALF) & MASK;
    }
    remaining *= (1 - wallT);
    if (wallT < 1e-7) return 1e9;
  }
  return 1e9;
}

function profileOf(me) {
  const w = me.weapon;
  if (w === 'gatling') return { speed: 5.8, r: 2, bounces: 2, maxDist: 400, grace: 22, kind: 1, maxTime: 62 };
  if (w === 'frag') return { speed: 4, r: 5, bounces: 3, maxDist: 360, grace: 26, kind: 2, maxTime: 80 };
  if (w === 'missile') return { speed: 3.4, r: 4, bounces: 0, maxDist: 120, grace: 22, kind: 3, maxTime: 28 };
  if (w === 'laser') return { speed: 480, r: 1.5, bounces: 4, maxDist: 480, grace: 21, kind: 4, maxTime: 1 };
  return { speed: 4.6, r: 3.2, bounces: 4, maxDist: 420, grace: 22, kind: 0, maxTime: 78 };
}

function advanceShot(x, y, h, dist, bounces, rad) {
  let remaining = dist;
  let guard = 0;
  while (remaining > 1e-4 && guard++ < 5) {
    const dx = COS[h] * remaining;
    const dy = SIN[h] * remaining;
    wallQuery(x, y, dx, dy, rad);
    const wallT = WQ.t;
    const axis = WQ.axis;
    if (wallT > 1) {
      ST.x = x + dx;
      ST.y = y + dy;
      ST.h = h;
      ST.b = bounces;
      ST.dead = false;
      return;
    }
    const adv = wallT * remaining;
    x += COS[h] * adv;
    y += SIN[h] * adv;
    if (bounces <= 0) {
      ST.x = x; ST.y = y; ST.h = h; ST.b = 0; ST.dead = true;
      return;
    }
    bounces--;
    if (axis === 1) { x -= Math.sign(dx) * 1e-4; h = (HALF - h) & MASK; }
    else if (axis === 2) { y -= Math.sign(dy) * 1e-4; h = (-h) & MASK; }
    else {
      x -= Math.sign(dx) * 1e-4;
      y -= Math.sign(dy) * 1e-4;
      h = (h + HALF) & MASK;
    }
    remaining *= (1 - wallT);
    if (wallT < 1e-7) {
      ST.x = x; ST.y = y; ST.h = h; ST.b = bounces; ST.dead = true;
      return;
    }
  }
  ST.x = x; ST.y = y; ST.h = h; ST.b = bounces; ST.dead = false;
}

function steerH(x, y, h) {
  let best = 1e18, tx = x, ty = y, found = false;
  for (let i = 0; i < EN; i++) {
    const dx = Bx[i] - x, dy = By[i] - y;
    const d = dx * dx + dy * dy;
    if (d < best) { best = d; tx = Bx[i]; ty = By[i]; found = true; }
  }
  if (!found) return h;
  const want = headingTo(tx - x, ty - y);
  let dlt = angDiff(h, want);
  if (dlt > 56) dlt = 56;
  else if (dlt < -56) dlt = -56;
  return (h + dlt) & MASK;
}

function buildDanger(view, me) {
  const shotH = 18;
  let horizon = 12;
  const beams = view.chargeBeams || [];
  for (let i = 0; i < beams.length; i++) {
    const f = beams[i].fireIn | 0;
    if (f > horizon && f <= MAX_H) horizon = f;
  }
  if (me.weapon === 'laser' && horizon < 18) horizon = 18;
  S.horizon = horizon;
  S.shotH = shotH;
  S.beams = beams;
  S.mines = view.mines || [];
  const threat = S.threat;
  for (let i = 0; i < S.N; i++) threat[i] = 0;

  const shots = view.shots || [];
  const pick = S.pick;
  const pd = S.pd;
  let cnt = 0;
  FN = 0;
  MN = 0;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if ((s.ttl | 0) <= 1) continue;
    const mine = s.owner === me.seat;
    if (mine && s.ownerSafe) continue;
    const dx = s.x - me.x, dy = s.y - me.y;
    const d2 = dx * dx + dy * dy;
    if (s.kind === 'frag' && FN < 4) {
      Fx[FN] = s.x; Fy[FN] = s.y; Fttl[FN] = s.ttl | 0; FN++;
    }
    if (s.kind === 'missile' && !mine && MN < 6 && (s.target === me.seat || d2 < 260 * 260)) {
      Mx[MN] = s.x; My[MN] = s.y; Mvx[MN] = s.vx || 0; Mvy[MN] = s.vy || 0;
      Mr[MN] = (s.radius || 4) + 3.2;
      const closing = dx * (s.vx || 0) + dy * (s.vy || 0);
      Minb[MN] = s.target === me.seat || closing > 0 ? 1 : 0;
      MN++;
    }
    let limit = 360 * 360;
    if (s.kind === 'piece') limit = 150 * 150;
    else if (s.kind === 'gatling') limit = 300 * 300;
    if (d2 > limit) continue;
    if (cnt < MAX_D) { pick[cnt] = i; pd[cnt] = d2; cnt++; }
    else {
      let worst = 0;
      for (let k = 1; k < MAX_D; k++) if (pd[k] > pd[worst]) worst = k;
      if (d2 < pd[worst]) { pick[worst] = i; pd[worst] = d2; }
    }
  }
  DN = cnt;
  for (let k = 0; k < cnt; k++) {
    const s = shots[pick[k]];
    let x = s.x, y = s.y, h = s.heading | 0, b = s.bouncesLeft | 0;
    if (b < 0) b = 4;
    const sp = s.speed || 0;
    const rad = s.radius || 3;
    let ttl = s.ttl | 0;
    let age = s.age | 0;
    const missile = s.kind === 'missile';
    Drad[k] = rad;
    const base = k * MAX_H;
    for (let t = 0; t < shotH; t++) {
      if (ttl <= 0) { Dalive[base + t] = 0; continue; }
      age++;
      if (missile && age >= 12) h = steerH(x, y, h);
      advanceShot(x, y, h, sp, b, rad);
      x = ST.x; y = ST.y; h = ST.h; b = ST.b;
      if (ST.dead) { Dalive[base + t] = 0; ttl = 0; continue; }
      Dx[base + t] = x;
      Dy[base + t] = y;
      Dalive[base + t] = 1;
      ttl--;
      if (t < shotH) {
        const ci = cellIndex(x, y);
        threat[ci] += shotH - t;
      }
    }
  }
  S.threatT = 99;
  S.threatH = 0;
  const mx = me.x, my = me.y, mh = me.heading | 0;
  for (let i = 0; i < DN; i++) {
    const base = i * MAX_H;
    for (let t = 0; t < shotH; t++) {
      if (!Dalive[base + t]) continue;
      if (!obbPoint(Dx[base + t], Dy[base + t], Drad[i] + 4, mx, my, mh)) continue;
      if (t < S.threatT) {
        S.threatT = t;
        if (t > 0 && Dalive[base + t - 1]) S.threatH = headingTo(Dx[base + t] - Dx[base + t - 1], Dy[base + t] - Dy[base + t - 1]);
        else S.threatH = headingTo(Dx[base + t] - mx, Dy[base + t] - my);
      }
    }
  }
}

function threatened(t, x, y, h) {
  let pressure = 0;
  for (let i = 0; i < DN; i++) {
    const base = i * MAX_H;
    if (!Dalive[base + t]) continue;
    const sx = Dx[base + t], sy = Dy[base + t], sr = Drad[i];
    const pad = sr + 4.2;
    if (obbPoint(sx, sy, pad, x, y, h)) return { hit: 1, pressure: 0 };
    if (t > 0 && Dalive[base + t - 1]) {
      const mx = (sx + Dx[base + t - 1]) * 0.5;
      const my = (sy + Dy[base + t - 1]) * 0.5;
      if (obbPoint(mx, my, pad, x, y, h)) return { hit: 1, pressure: 0 };
    }
    const dx = sx - x, dy = sy - y;
    const lim = 26 + sr;
    const d2 = dx * dx + dy * dy;
    if (d2 < lim * lim) pressure += lim - Math.sqrt(d2);
  }
  return { hit: 0, pressure };
}

function beamHit(t, x, y) {
  const beams = S.beams;
  if (!beams || !beams.length) return false;
  for (let i = 0; i < beams.length; i++) {
    const b = beams[i];
    if ((b.owner | 0) === S.seat) continue;
    const fireAt = (b.fireIn | 0) - 1;
    if (t !== fireAt) continue;
    const pts = b.points;
    if (!pts || pts.length < 4) continue;
    for (let k = 0; k + 3 < pts.length; k += 2) {
      if (distToSeg(x, y, pts[k], pts[k + 1], pts[k + 2], pts[k + 3]) < 17) return true;
    }
  }
  return false;
}

function distToSeg(px, py, x0, y0, x1, y1) {
  const vx = x1 - x0, vy = y1 - y0;
  const l2 = vx * vx + vy * vy;
  let t = 0;
  if (l2 > 1e-8) {
    t = ((px - x0) * vx + (py - y0) * vy) / l2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const dx = px - (x0 + vx * t), dy = py - (y0 + vy * t);
  return Math.sqrt(dx * dx + dy * dy);
}

function mineHit(t, x, y, h) {
  const mines = S.mines;
  for (let i = 0; i < mines.length; i++) {
    const m = mines[i];
    if ((m.owner | 0) === S.seat && m.ownerSafe) continue;
    if (!m.armed && (m.armIn | 0) > t + 1) continue;
    if (obbPoint(m.x, m.y, m.radius || 12, x, y, h)) return true;
  }
  return false;
}

function simulate(me, move, turn, horizon) {
  let x = me.x, y = me.y, h = me.heading | 0;
  let dead = -1;
  let pressure = 0;
  let bad = 0;
  for (let t = 0; t < horizon; t++) {
    if (turn > 0) h = (h + TURN) & MASK;
    else if (turn < 0) h = (h - TURN) & MASK;
    if (move !== 0) {
      const sp = move > 0 ? FWD : -BACK;
      x += COS[h] * sp;
      y += SIN[h] * sp;
      pushCircle(x, y, 12);
      x = SCR.x;
      y = SCR.y;
      if (SCR.bad) bad++;
    }
    if (dead < 0) {
      const th = threatened(t, x, y, h);
      if (th.hit || beamHit(t, x, y) || mineHit(t, x, y, h)) dead = t;
      else pressure += th.pressure;
    }
    for (let f = 0; f < FN; f++) {
      const left = Fttl[f] - t;
      if (left > 28) continue;
      const dx = x - Fx[f], dy = y - Fy[f];
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < 42 && dead < 0) dead = t;
      else if (d < 110) pressure += (110 - d) * 0.12;
    }
  }
  SIM.x = x; SIM.y = y; SIM.h = h; SIM.dead = dead; SIM.pressure = pressure; SIM.bad = bad;
}

function solveHeading(h, prof) {
  let x = S.mx, y = S.my;
  let heading = h;
  let remaining = prof.maxDist;
  let bounces = prof.bounces;
  let traveled = 0;
  SOL.enemy = 1e9;
  SOL.self = 1e9;
  SOL.missile = 1e9;
  SOL.near = 1e9;
  SOL.nearAlong = 1e9;
  SOL.seat = -1;
  SOL.charge = 0;
  SOL.bAt = 0;
  SOL.hh = h;
  SOL.escM = 0;
  SOL.ix = COS[h];
  SOL.iy = SIN[h];
  const kind = prof.kind;
  for (let iter = 0; iter < bounces + 2 && remaining > 0.4; iter++) {
    const dx = COS[heading] * remaining;
    const dy = SIN[heading] * remaining;
    wallQuery(x, y, dx, dy, prof.r);
    const wallT = WQ.t;
    const axis = WQ.axis;
    const seg = wallT > 1 ? 1 : wallT;
    const sdx = dx * seg, sdy = dy * seg;
    for (let i = 0; i < EN; i++) {
      const t1 = obbSweep(x, y, sdx, sdy, Bx[i], By[i], Bh[i], prof.r);
      const bestT = t1;
      if (bestT >= 0) {
        const dist = traveled + bestT * remaining * seg;
        if (dist < SOL.enemy) {
          SOL.enemy = dist;
          SOL.seat = i;
          SOL.ix = COS[heading];
          SOL.iy = SIN[heading];
          SOL.ex = Bx[i];
          SOL.ey = By[i];
          SOL.charge = Bchg[i];
          SOL.bAt = prof.bounces - bounces;
        }
      }
      if (kind === 2) {
        const cd = distToSeg(Bx[i], By[i], x, y, x + sdx, y + sdy);
        if (cd < SOL.near) {
          SOL.near = cd;
          SOL.nearAlong = traveled + seg * remaining * 0.5;
          SOL.ex = Bx[i];
          SOL.ey = By[i];
          SOL.ix = COS[heading];
          SOL.iy = SIN[heading];
        }
      }
    }
    const st = obbSweep(x, y, sdx, sdy, S.mx, S.my, S.mh, prof.r);
    if (st >= 0) {
      const dist = traveled + st * remaining * seg;
      if (dist > prof.grace && dist < SOL.self) SOL.self = dist;
    }
    if (kind !== 4) {
      for (let m = 0; m < MN; m++) {
        if (!Minb[m]) continue;
        const mt = sweepCircle(x, y, sdx, sdy, Mx[m], My[m], Mr[m]);
        if (mt < 0) continue;
        const dist = traveled + mt * remaining * seg;
        if (dist < SOL.missile) SOL.missile = dist;
      }
    }
    if (wallT > 1) break;
    const adv = wallT * remaining;
    x += COS[heading] * adv;
    y += SIN[heading] * adv;
    traveled += adv;
    if (bounces <= 0) break;
    bounces--;
    if (axis === 1) { x -= Math.sign(dx) * 1e-4; heading = (HALF - heading) & MASK; }
    else if (axis === 2) { y -= Math.sign(dy) * 1e-4; heading = (-heading) & MASK; }
    else {
      x -= Math.sign(dx) * 1e-4;
      y -= Math.sign(dy) * 1e-4;
      heading = (heading + HALF) & MASK;
    }
    remaining *= (1 - wallT);
    if (wallT < 1e-7) break;
  }
}

function escapeWorks(h, prof) {
  const moves = [-1, 1];
  for (let p = 0; p < 2; p++) {
    const move = moves[p];
    let x = S.mx, y = S.my, th = h;
    const sp0 = move > 0 ? FWD : -BACK;
    x += COS[th] * sp0;
    y += SIN[th] * sp0;
    pushCircle(x, y, 12);
    x = SCR.x;
    y = SCR.y;
    let sx = x, sy = y, sh = h, sb = prof.bounces, traveled = 0, alive = true;
    let safe = true;
    for (let t = 0; t < 22 && alive; t++) {
      advanceShot(sx, sy, sh, prof.speed, sb, prof.r);
      if (ST.dead) break;
      traveled += prof.speed;
      sx = ST.x; sy = ST.y; sh = ST.h; sb = ST.b;
      if (traveled > 26 && obbPoint(sx, sy, prof.r + 1.5, x, y, th)) { safe = false; break; }
      x += COS[th] * sp0;
      y += SIN[th] * sp0;
      pushCircle(x, y, 12);
      x = SCR.x;
      y = SCR.y;
    }
    if (safe) { SOL.escM = move; return true; }
  }
  return false;
}

function scoreSol(prof, me, relax) {
  const self = SOL.self;
  const enemy = SOL.enemy;
  const missile = SOL.missile;
  let best = 0;
  if (enemy < 1e8 && !(self < enemy)) {
    if (prof.kind === 4) {
      const fr = freedomCell(SOL.ex, SOL.ey, SOL.ix, SOL.iy);
      const trapped = fr <= 16 || SOL.charge > 0;
      if (self < 1e8 && !trapped) {
        // beam continues into us if they step off
      } else if (trapped || enemy < 70 || fr <= 26) {
        let v = 420 - fr * 3;
        if (SOL.charge > 0) v += 160;
        if (self < 1e8 && fr > 18 && SOL.charge <= 0) v = 0;
        if (v > best) best = v;
      }
    } else {
      const time = enemy / prof.speed;
      const bAt = SOL.bAt | 0;
      if (time <= prof.maxTime) {
        let v = 250 - time * 1.35;
        const fr = freedomCell(SOL.ex, SOL.ey, SOL.ix, SOL.iy);
        const charging = SOL.charge > 0 && time + 1 < SOL.charge;
        let blocked = false;
        if (self < 1e8) {
          const st = self / prof.speed;
          if (charging && st > time + 8) blocked = false;
        else if (relax && time < 42 && prof.kind === 0 && bAt <= 1 && escapeWorks(SOL.hh, prof)) blocked = false;
          else blocked = true;
        }
        if (!blocked) {
          if (charging) v += 240;
          else if (time < 13) v += 90;
          else if (bAt === 0 && time < 30) v += 60;
          else if (fr <= 14) v += 145;
          else if (fr <= 26 && bAt > 0) v += 35;
          else if (bAt > 0) v -= 55;
          if (prof.kind === 1) {
            if (!(bAt === 0 && time < 24)) v = 0;
            else v += 40;
          }
          if (prof.kind === 2 && S.nearD > 70) v += 45;
          if (prof.kind === 2 && S.nearD <= 70) v = 0;
          if ((me.bulletsOut | 0) >= 3 && prof.kind === 0 && v < 320) v *= 0.7;
          if (S.mode === 1 && time < 55) v += 28;
          if (v > best) best = v;
        }
      }
    }
  } else if (prof.kind === 2 && SOL.near < 58 && SOL.nearAlong > 36 && SOL.nearAlong < 300) {
    if (!(self < SOL.nearAlong)) {
      const time = SOL.nearAlong / prof.speed;
      let v = 210 - time;
      if (self < 1e8 && self / prof.speed < 70) v = 0;
      if (v > best) best = v;
    }
  }
  if (missile < 1e8 && !(self < missile) && prof.kind !== 4 && prof.kind !== 3 && prof.kind !== 2) {
    const time = missile / prof.speed;
    if (time < 48) {
      let v = 340 - time * 2;
      if (self < 1e8 && self / prof.speed < time + 8) v -= 200;
      if (v > best) best = v;
    }
  }
  return best > 0 ? best : 0;
}

function scanSlice(me, n0, n1) {
  const prof = S.prof;
  if (!prof || prof.kind === 5 || me.weapon === 'mine') {
    for (let n = 0; n < 64; n++) AIMV[n] = 0;
    S.bestH = me.heading | 0;
    S.bestV = 0;
    return;
  }
  if (S.wep !== me.weapon) {
    S.wep = me.weapon;
    for (let n = 0; n < 64; n++) AIMV[n] = 0;
  }
  if (prof.kind !== 4) {
    for (let i = 0; i < EN; i++) {
      let eta = Math.hypot(Bx[i] - S.mx, By[i] - S.my) / prof.speed;
      if (eta > 34) eta = 34;
      LX[i] = Bx[i] + Bvx[i] * eta * 0.45;
      LY[i] = By[i] + Bvy[i] * eta * 0.45;
    }
  }
  const res = S.res;
  const face = nOf(me.heading | 0);
  for (let n = n0; n < n1; n++) solveOne(me, prof, res, n);
  for (let d = -1; d <= 1; d++) solveOne(me, prof, res, (face + d + 64) & 63);
  let bestV = -1;
  let bestH = me.heading | 0;
  for (let n = 0; n < 64; n++) {
    const turns = n <= 32 ? n : 64 - n;
    const adj = AIMV[n] - turns * 5.5;
    if (adj > bestV) { bestV = adj; bestH = (res + n * TURN) & MASK; }
  }
  if (me.weapon === 'missile') {
    const bonusH = missileHeading(me);
    if (bonusH >= 0) {
      const n = ((bonusH - res) & MASK) >> 6;
      if (AIMV[n] < 200) AIMV[n] = 200;
      const turns = n <= 32 ? n : 64 - n;
      const adj = AIMV[n] - turns * 5.5;
      if (adj > bestV) { bestV = adj; bestH = bonusH; }
    }
  }
  S.bestH = bestH;
  S.bestV = bestV;
}

function solveOne(me, prof, res, n) {
  const h = (res + n * TURN) & MASK;
  solveHeading(h, prof);
  AIMV[n] = scoreSol(prof, me);
}

function missileHeading(me) {
  const maze = S.maze;
  let best = 1e9, cell = -1;
  const cur = S.cur;
  for (let i = 0; i < EN; i++) {
    const d = maze.distance(cur, Bcell[i]);
    if (d >= 1 && d < best && d <= 8) { best = d; cell = Bcell[i]; }
  }
  if (cell < 0) return -1;
  let step = cell;
  const parent = S.parentM;
  if (!parent) return -1;
  // parentM is filled by a dedicated bfs during updateGoal into S.parent
  let guard = 0;
  let walk = cell;
  while (S.parent[walk] !== cur && S.parent[walk] !== -1 && guard++ < 30) walk = S.parent[walk];
  if (S.parent[walk] !== cur && walk !== cur) return -1;
  const center = maze.cellCenter(walk === cur ? cell : walk);
  const want = headingTo(center[0] - me.x, center[1] - me.y);
  const snapped = (S.res + ((((want - S.res) & MASK) + 32) >> 6) * TURN) & MASK;
  wallQuery(me.x, me.y, COS[snapped] * 34, SIN[snapped] * 34, 4);
  if (WQ.t <= 0.55) return -1;
  return snapped;
}

function updateGoal(view, me) {
  const maze = S.maze;
  const cur = cellIndex(me.x, me.y);
  S.cur = cur;
  const N = S.N;
  const cols = S.cols;
  const dist = S.dist;
  const parent = S.parent;
  for (let i = 0; i < N; i++) { dist[i] = -1; parent[i] = -1; }
  const q = S.queue;
  let qh = 0, qt = 0;
  dist[cur] = 0;
  q[qt++] = cur;
  while (qh < qt) {
    const i = q[qh++];
    const c = i % cols;
    const r = (i / cols) | 0;
    const base = dist[i];
    for (let d = 0; d < 4; d++) {
      if (!maze.open(c, r, d)) continue;
      const j = (r + DY4[d]) * cols + (c + DX4[d]);
      if (dist[j] >= 0) continue;
      dist[j] = base + 1;
      parent[j] = i;
      q[qt++] = j;
    }
  }
  const huntCell = huntTargetCell();
  let bestI = cur, bestS = -1e9;
  for (let i = 0; i < N; i++) {
    if (dist[i] < 0 || dist[i] > 9) continue;
    const s = cellScore(i, dist[i], huntCell, view, me);
    if (s > bestS) { bestS = s; bestI = i; }
  }
  let chosen = bestI;
  if (S.stuck < 8 && S.threat[cur] < 24 && S.goal >= 0 && dist[S.goal] >= 0 && dist[S.goal] <= 9) {
    const old = cellScore(S.goal, dist[S.goal], huntCell, view, me);
    if (old >= bestS - 12) chosen = S.goal;
  }
  S.goal = chosen;
  let next = chosen;
  if (chosen !== cur) {
    let guard = 0;
    while (parent[next] !== cur && parent[next] !== -1 && guard++ < 30) next = parent[next];
  }
  S.next = next;
  const ctr = maze.cellCenter(next);
  S.wx = ctr[0];
  S.wy = ctr[1];
}

function huntTargetCell() {
  if (EN <= 0) return S.cur;
  if (S.mode === 1) {
    let bestK = -1, cell = Bcell[0], tie = false;
    if (S.roundTick > 1550) {
      for (let i = 0; i < EN; i++) {
        if (Bk[i] > bestK) { bestK = Bk[i]; cell = Bcell[i]; tie = false; }
        else if (Bk[i] === bestK) tie = true;
      }
      if (!tie) return cell;
    }
  }
  let best = 1e9, cell = Bcell[0];
  for (let i = 0; i < EN; i++) {
    const d = S.maze.distance(S.cur, Bcell[i]);
    const dd = d < 0 ? 99 : d;
    if (dd < best) { best = dd; cell = Bcell[i]; }
  }
  return cell;
}

function cellScore(i, distMe, huntCell, view, me) {
  const cols = S.cols;
  const c = i % cols;
  const r = (i / cols) | 0;
  const exits = exitsAt(i);
  let sc = 0;
  if (EN >= 2 && S.mode !== 1) {
    if (exits <= 1) sc -= 54;
    else if (exits === 2) sc += 30;
    else sc -= 8;
  } else if (exits <= 1) sc -= 46;
  else if (exits === 2) sc += 10;
  else sc += 24;
  if (c === 0 || r === 0 || c === cols - 1 || r === S.rows - 1) sc -= 7;
  sc -= distMe * 0.65;
  sc -= S.threat[i] * 0.55;
  let nearest = 99;
  for (let k = 0; k < EN; k++) {
    const d = S.maze.distance(i, Bcell[k]);
    if (d >= 0 && d < nearest) nearest = d;
  }
  if (S.mode === 1) {
    const d = S.maze.distance(i, huntCell);
    if (d >= 0) sc -= d * 7;
  } else if (S.mode === 2) {
    sc += nearest * 7;
    sc += exits * 3;
  } else {
    if (nearest <= 1) sc -= 34;
    else if (nearest === 2) sc += 6;
    else if (nearest === 3 || nearest === 4) sc += 20;
    else sc -= (nearest - 4) * 3.2;
    const cc = (S.cols - 1) * 0.5, rr = (S.rows - 1) * 0.5;
    sc -= (Math.abs(c - cc) + Math.abs(r - rr)) * (S.roundTick < 50 ? 2.4 : 1.1);
  }
  if (i === S.myMineCell && view.tick - S.myMineTick < 240) sc -= 70;
  const mines = S.mines;
  for (let m = 0; m < mines.length; m++) {
    const md = Math.hypot(mines[m].x - ((c + 0.5) * S.cell), mines[m].y - ((r + 0.5) * S.cell));
    if ((mines[m].armed || mines[m].armIn < 40) && md < 42 && !(mines[m].owner === S.seat && mines[m].ownerSafe)) sc -= 28;
  }
  if (!me.weapon && !me.shellId && !me.gatlingLeft && S.mode !== 2) {
    const crates = view.crates || [];
    for (let k = 0; k < crates.length; k++) {
      if ((crates[k].cell | 0) !== i) continue;
      const w = crates[k].weapon;
      let bonus = 8;
      if (w === 'gatling') bonus = 26;
      else if (w === 'laser') bonus = 22;
      else if (w === 'missile') bonus = 20;
      else if (w === 'frag') bonus = 14;
      else if (w === 'mine') bonus = 9;
      if (S.nearD < 70) bonus *= 0.45;
      sc += bonus;
    }
  }
  return sc;
}

function nOf(h) {
  return ((h - S.res) & MASK) >> 6;
}

function choose(me) {
  const horizon = S.horizon;
  const wx = S.wx, wy = S.wy;
  const d0 = Math.hypot(me.x - wx, me.y - wy);
  const face0 = headingTo(wx - me.x, wy - me.y);
  const atPost = d0 < 12;
  let best = -1e18, bMove = 1, bTurn = 0, bFire = false, bEsc = 0;
  const can = me.cooldown === 0 && !me.laserCharge && !me.gatlingLeft && !me.shellId
    && !(me.weapon == null && (me.bulletsOut | 0) >= 5) && me.weapon !== 'mine';
  const laser = me.weapon === 'laser';
  let laserSafe = false;
  if (laser && can) {
    simulate(me, 0, 0, Math.max(horizon, 18));
    laserSafe = SIM.dead < 0;
  }
  const dodgeH = S.threatT < S.gunT ? S.threatH : S.gunH;
  const dodgeSoon = Math.min(S.threatT, S.gunT);
  const perp = dodgeSoon < 22 ? (dodgeH + QUARTER) & MASK : -1;
  for (let ti = 0; ti < 3; ti++) {
    const turn = ti - 1;
    const hAfter = (me.heading + turn * TURN) & MASK;
    let aimLive = AIMV[nOf(hAfter)];
    let escMove = 0;
    if (can && !laser && S.prof && S.prof.kind !== 4) {
      solveHeading(hAfter, S.prof);
      const relaxed = scoreSol(S.prof, me, true);
      if (relaxed > aimLive) aimLive = relaxed;
      escMove = SOL.escM | 0;
    }
    for (let mi = 0; mi < 3; mi++) {
      const move = mi - 1;
      simulate(me, move, turn, horizon);
      let score;
      if (SIM.dead >= 0) score = -3800 + SIM.dead * 90 - SIM.pressure * 0.15;
      else score = 900 - SIM.pressure * 0.35 + (d0 - Math.hypot(SIM.x - wx, SIM.y - wy)) * 3.2;
      score -= SIM.bad * 18;
      if (SIM.dead < 0) {
        const face = Math.abs(angDiff(hAfter, face0));
        score -= face * 0.012;
        if (face < 280 && move > 0) score += 7;
        if (face > 1100 && move > 0) score -= 6;
        if (atPost && move === 0 && S.mode !== 1 && !(me.bulletsOut | 0) && !S.sideHold && !S.escN && !me.gatlingLeft && S.threatT > 12) score += 8;
        if (S.mode === 1 && move > 0 && face < 500) score += 6;
        if ((me.bulletsOut | 0) > 0 && move !== 0) score += 5;
        if (perp >= 0) {
          const off = Math.min(Math.abs(angDiff(hAfter, perp)), Math.abs(angDiff(hAfter, (perp + HALF) & MASK)));
          if (move !== 0 && off < 220) score += 36;
          if (move === 0) score -= 16;
        }
      }
      const align = Math.abs(angDiff(hAfter, S.bestH));
      if (me.gatlingLeft > 0) {
        score -= align * 0.08;
        if (turn !== 0 && SIM.dead < 0) score -= 70;
        else if (turn !== 0 && SIM.dead > 6) score -= 40;
        if (move < 0 && SIM.dead < 0) score += 16;
        if (move > 0 && turn === 0) score -= 8;
      } else if (SIM.dead < 0) score -= align * 0.02;
      if (S.escN > 0 && SIM.dead < 0) {
        if (move === S.escM && turn === 0) score += 70;
        else score -= 8;
      } else if (S.sideHold > 0 && SIM.dead < 0) {
        if (move > 0 && turn === 0) score -= 14;
        if (move < 0) score += 9;
        if (turn !== 0 && move !== 0) score += 12;
      }
      if (S.revHold > 0 && S.escN <= 0) {
        if (move < 0) score += 22;
        if (turn !== 0) score += 6;
      }
      let fire = false;
      if (can && SIM.dead < 0) {
        if (laser) {
          if (laserSafe && move === 0 && aimLive >= 200) { score += aimLive * 0.5; fire = true; }
        } else if (aimLive >= S.fireCut && (!escMove || move === escMove)) {
          score += aimLive * 0.42;
          fire = true;
        }
      } else if (can && SIM.dead >= 8 && !escMove) {
        if (!laser && aimLive >= S.fireCut + 40) { score += 20; fire = true; }
      }
      if (score > best) { best = score; bMove = move; bTurn = turn; bFire = fire; bEsc = fire ? escMove : 0; }
    }
  }
  S.pendingEsc = bFire ? bEsc : 0;
  return { move: bMove, turn: bTurn, fire: bFire };
}

function shouldDetonate(view, me) {
  let shell = null;
  const shots = view.shots || [];
  for (let i = 0; i < shots.length; i++) if (shots[i].id === me.shellId) shell = shots[i];
  if (!shell || (shell.age | 0) < 9) return false;
  const meD = Math.hypot(shell.x - me.x, shell.y - me.y);
  let bestE = 1e9;
  for (let i = 0; i < EN; i++) {
    const d = Math.hypot(shell.x - Bx[i], shell.y - By[i]);
    if (d < bestE) bestE = d;
  }
  if (bestE < 52 && meD > 78) return true;
  if (bestE < 36 && meD > 64) return true;
  if ((shell.ttl | 0) < 18 && bestE + 20 < meD && meD > 70) return true;
  return false;
}

function shouldMine(view, me, cmd) {
  if (me.cooldown > 0 || (me.charges | 0) <= 0) return false;
  if (S.mode === 2) return false;
  if (cmd.move === 0) return false;
  if (S.nearD > 100) return false;
  const exits = exitsAt(S.cur);
  if (exits >= 3 && S.nearD > 62) return false;
  S.myMineCell = S.cur;
  S.myMineTick = view.tick;
  return true;
}

export function reset(info) {
  S = {
    seat: info && info.seat ? info.seat : 0,
    round: -1,
    maze: null,
    cell: 60,
    cols: 0,
    rows: 0,
    N: 0,
    wn: 0,
    wx0: null,
    wy0: null,
    wx1: null,
    wy1: null,
    dist: null,
    parent: null,
    threat: null,
    queue: new Int16Array(128),
    pick: new Int16Array(MAX_D),
    pd: new Float64Array(MAX_D),
    goal: -1,
    next: -1,
    wx: 0,
    wy: 0,
    stuck: 0,
    px: 0,
    py: 0,
    revHold: 0,
    scanTick: -100,
    bestH: 0,
    bestV: 0,
    res: 0,
    mode: 0,
    fireCut: 150,
    horizon: 12,
    nearD: 1e9,
    cur: 0,
    mx: 0,
    my: 0,
    mh: 0,
    prof: null,
    beams: null,
    mines: null,
    roundTick: 0,
    myK: 0,
    myMineCell: -1,
    myMineTick: -10000,
    cmdMove: 0,
    sideHold: 0,
    escN: 0,
    escM: -1,
    pendingEsc: 0,
    threatT: 99,
    threatH: 0,
    parentM: 1,
  };
}

export function act(view, seat) {
  if (!S) reset({ seat });
  const me = view.me;
  if (!me || !me.alive || view.phase === 'over') return IDLE;
  if ((me.laserCharge | 0) > 0) return IDLE;
  S.seat = seat;
  bindMaze(view.maze);
  if (S.round !== view.round) onRound(me, view);
  S.mx = me.x;
  S.my = me.y;
  S.mh = me.heading | 0;
  S.res = S.mh & 63;
  const moved = Math.hypot(me.x - S.px, me.y - S.py);
  if (S.cmdMove !== 0 && moved < 0.35) S.stuck++;
  else S.stuck = 0;
  S.px = me.x;
  S.py = me.y;
  if (S.stuck > 12) {
    S.revHold = 8;
    S.goal = -1;
    S.stuck = 0;
  }
  fillEnemies(view, me);
  decideMode(view, me);
  markGunlines(me);
  buildDanger(view, me);
  updateGoal(view, me);
  S.prof = profileOf(me);
  const slice = (view.tick & 3) * 16;
  scanSlice(me, slice, slice + 16);
  const cmd = choose(me);
  if (me.shellId) cmd.fire = shouldDetonate(view, me);
  else if (me.weapon === 'mine') cmd.fire = shouldMine(view, me, cmd);
  if (cmd.fire && !me.shellId && me.weapon !== 'mine') {
    if (S.pendingEsc) { S.escM = S.pendingEsc; S.escN = me.weapon === 'gatling' ? 28 : 14; S.sideHold = 0; }
    else S.sideHold = me.weapon === 'gatling' ? 36 : 16;
  }
  if (S.sideHold > 0) S.sideHold--;
  if (S.escN > 0) S.escN--;
  if (S.revHold > 0) S.revHold--;
  S.cmdMove = cmd.move;
  return cmd;
}
