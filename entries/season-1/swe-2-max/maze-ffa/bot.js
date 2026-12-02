// swe2-max v1 — 迷宫坦克 4P FFA
// 结构: 墙体空间索引 + 弹道反弹仿真(威胁预测+反弹瞄准) + 9 动作前瞻闪避 + 道具武器策略 + 残局超时杀
export const name = 'swe2-max';

const ANG = 4096, MASK = 4095, HALF = 2048, U = (Math.PI * 2) / ANG;
const COS = new Float64Array(ANG), SIN = new Float64Array(ANG);
for (let k = 0; k < ANG; k++) { COS[k] = Math.cos(k * U); SIN[k] = Math.sin(k * U); }
const HL = 13, HW = 10, TT = 64;
const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];

function hd(a, b) { return ((b - a + HALF) & MASK) - HALF; }
function hTo(dx, dy) { return ((Math.round(Math.atan2(dy, dx) / U) % ANG) + ANG) & MASK; }
function d2(ax, ay, bx, by) { const x = ax - bx, y = ay - by; return x * x + y * y; }

// ---------- 物理(与内核同式的几何原语) ----------
const _h = { t: 0, axis: 0, inside: false };
function sweepBox(px, py, dx, dy, x0, y0, x1, y1) {
  let tx0, tx1, ty0, ty1;
  if (dx > 0) { tx0 = (x0 - px) / dx; tx1 = (x1 - px) / dx; }
  else if (dx < 0) { tx0 = (x1 - px) / dx; tx1 = (x0 - px) / dx; }
  else { if (px <= x0 || px >= x1) return false; tx0 = -Infinity; tx1 = Infinity; }
  if (dy > 0) { ty0 = (y0 - py) / dy; ty1 = (y1 - py) / dy; }
  else if (dy < 0) { ty0 = (y1 - py) / dy; ty1 = (y0 - py) / dy; }
  else { if (py <= y0 || py >= y1) return false; ty0 = -Infinity; ty1 = Infinity; }
  const tEnter = tx0 > ty0 ? tx0 : ty0, tExit = tx1 < ty1 ? tx1 : ty1;
  if (tEnter >= tExit || tExit <= 0 || tEnter > 1) return false;
  if (tEnter < -1e-9) { _h.t = 0; _h.inside = true; _h.axis = tx0 > ty0 ? 1 : 2; return true; }
  _h.t = tEnter < 0 ? 0 : tEnter; _h.inside = false;
  const diff = tx0 - ty0;
  _h.axis = (diff < 1e-12 && diff > -1e-12) ? 3 : diff > 0 ? 1 : 2;
  return true;
}
function sweepObb(px, py, dx, dy, cx, cy, ux, uy, hl, hw, r) {
  const rx = px - cx, ry = py - cy;
  const lx = rx * ux + ry * uy, ly = -rx * uy + ry * ux;
  const ldx = dx * ux + dy * uy, ldy = -dx * uy + dy * ux;
  if (!sweepBox(lx, ly, ldx, ldy, -(hl + r), -(hw + r), hl + r, hw + r)) return -1;
  return _h.t;
}
function circleHitsObb(px, py, r, cx, cy, ux, uy, hl, hw) {
  const rx = px - cx, ry = py - cy;
  const lx = rx * ux + ry * uy, ly = -rx * uy + ry * ux;
  const qx = lx > hl ? lx - hl : lx < -hl ? lx + hl : 0;
  const qy = ly > hw ? ly - hw : ly < -hw ? ly + hw : 0;
  return qx * qx + qy * qy < r * r;
}
const _mtv = { x: 0, y: 0 };
function obbVsRect(cx, cy, ux, uy, hl, hw, x0, y0, x1, y1) {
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
  _mtv.x = bx * (best + 1e-6); _mtv.y = by * (best + 1e-6);
  return true;
}

// ---------- 迷宫空间索引 ----------
let M = null;
function mazeIndex(maze) {
  if (M && M.maze === maze) return M;
  const cols = maze.cols, rows = maze.rows, cell = maze.cell, N = cols * rows;
  const grid = new Array(N);
  for (let i = 0; i < N; i++) grid[i] = [];
  const walls = maze.walls;
  for (let wi = 0; wi < walls.length; wi++) {
    const w = walls[wi];
    const c0 = Math.max(0, Math.floor(w[0] / cell)), c1 = Math.min(cols - 1, Math.floor(w[2] / cell));
    const r0 = Math.max(0, Math.floor(w[1] / cell)), r1 = Math.min(rows - 1, Math.floor(w[3] / cell));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) grid[r * cols + c].push(wi);
  }
  M = { maze, cols, rows, cell, grid, walls, stamp: new Int32Array(walls.length), qid: 0, N };
  return M;
}
const _wlist = [];
function nearWalls(M, x0, y0, x1, y1) {
  _wlist.length = 0;
  M.qid++;
  const cell = M.cell;
  const c0 = Math.max(0, Math.floor(Math.min(x0, x1) / cell)), c1 = Math.min(M.cols - 1, Math.floor(Math.max(x0, x1) / cell));
  const r0 = Math.max(0, Math.floor(Math.min(y0, y1) / cell)), r1 = Math.min(M.rows - 1, Math.floor(Math.max(y0, y1) / cell));
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
    const g = M.grid[r * M.cols + c];
    for (let i = 0; i < g.length; i++) {
      const wi = g[i];
      if (M.stamp[wi] !== M.qid) { M.stamp[wi] = M.qid; _wlist.push(wi); }
    }
  }
  return _wlist;
}

// ---------- 弹道仿真 ----------
// 返回每 tick 的扫掠子段列表: [[x0,y0,x1,y1,...], ...]
function simShot(M, x, y, h, speed, r, bounces, maxTicks) {
  const ticks = [];
  const walls = M.walls;
  let px = x, py = y, ph = h, b = bounces;
  for (let t = 0; t < maxTicks; t++) {
    let rem = speed;
    const segs = [];
    let guard = 0;
    while (rem > 1e-9 && guard++ < 12) {
      const dx = COS[ph] * rem, dy = SIN[ph] * rem;
      const cands = nearWalls(M, Math.min(px, px + dx) - r - 1, Math.min(py, py + dy) - r - 1,
        Math.max(px, px + dx) + r + 1, Math.max(py, py + dy) + r + 1);
      let bestT = 2, bestAxis = 0;
      for (let i = 0; i < cands.length; i++) {
        const w = walls[cands[i]];
        if (sweepBox(px, py, dx, dy, w[0] - r, w[1] - r, w[2] + r, w[3] + r)) {
          if (_h.inside) continue;
          if (_h.t < bestT) { bestT = _h.t; bestAxis = _h.axis; }
          else if (_h.t === bestT && _h.axis !== bestAxis) bestAxis = 3;
        }
      }
      if (bestT > 1) { segs.push(px, py, px + dx, py + dy); px += dx; py += dy; break; }
      const hx = px + dx * bestT, hy = py + dy * bestT;
      segs.push(px, py, hx, hy); px = hx; py = hy;
      if (b === 0) { ticks.push(segs); return ticks; }
      if (b > 0) b--;
      if (bestAxis === 1) { px -= (dx > 0 ? 1e-7 : -1e-7); ph = (HALF - ph) & MASK; }
      else if (bestAxis === 2) { py -= (dy > 0 ? 1e-7 : -1e-7); ph = (-ph) & MASK; }
      else { px -= (dx > 0 ? 1e-7 : -1e-7); py -= (dy > 0 ? 1e-7 : -1e-7); ph = (ph + HALF) & MASK; }
      rem *= (1 - bestT);
    }
    ticks.push(segs);
  }
  return ticks;
}

// 导弹追踪仿真(BFS 寻路 + 限速转向 + 撞墙即毁)
function simMissile(view, M, s, H) {
  const ticks = [];
  const maze = M.maze;
  let px = s.x, py = s.y, ph = s.heading, age = s.age;
  for (let t = 0; t < H; t++) {
    age++;
    if (age >= 12) {
      const mc = maze.cellAt(px, py);
      let target = null, bd = 1e9, be = 1e9;
      for (const tk of view.tanks) {
        if (!tk.alive || tk.seat === s.owner) continue;
        const dd = maze.distance(mc, maze.cellAt(tk.x, tk.y));
        if (dd < 0) continue;
        const e = d2(px, py, tk.x, tk.y);
        if (dd < bd || (dd === bd && e < be)) { bd = dd; be = e; target = tk; }
      }
      if (target) {
        let wx = target.x, wy = target.y;
        const tc = maze.cellAt(target.x, target.y);
        if (tc !== mc) {
          const c = mc % maze.cols, r = (mc / maze.cols) | 0;
          let bne = Infinity;
          for (let d = 0; d < 4; d++) {
            if (!maze.open(c, r, d)) continue;
            const nb = (r + DR[d]) * maze.cols + c + DC[d];
            if (maze.distance(nb, tc) !== maze.distance(mc, tc) - 1) continue;
            const cx = (c + DC[d] + 0.5) * maze.cell, cy = (r + DR[d] + 0.5) * maze.cell;
            const e = d2(cx, cy, target.x, target.y);
            if (e < bne) { bne = e; wx = cx; wy = cy; }
          }
        }
        const want = hTo(wx - px, wy - py);
        const df = hd(ph, want);
        const tr = df > 56 ? 56 : df < -56 ? -56 : df;
        ph = (ph + tr) & MASK;
      }
    }
    // 单步推进, 撞墙即毁
    const speed = view.rules.missileSpeed;
    const dx = COS[ph] * speed, dy = SIN[ph] * speed;
    const cands = nearWalls(M, Math.min(px, px + dx) - 5, Math.min(py, py + dy) - 5,
      Math.max(px, px + dx) + 5, Math.max(py, py + dy) + 5);
    let bestT = 2;
    for (let i = 0; i < cands.length; i++) {
      const w = M.walls[cands[i]];
      if (sweepBox(px, py, dx, dy, w[0] - 4, w[1] - 4, w[2] + 4, w[3] + 4)) {
        if (_h.inside) continue;
        if (_h.t < bestT) bestT = _h.t;
      }
    }
    if (bestT > 1) { ticks.push([px, py, px + dx, py + dy]); px += dx; py += dy; }
    else { ticks.push([px, py, px + dx * bestT, py + dy * bestT]); break; }
  }
  return ticks;
}

// ---------- 我方车体推进仿真(用于闪避) ----------
function resolveTank(M, p) {
  const ux = COS[p.h], uy = SIN[p.h];
  for (let iter = 0; iter < 2; iter++) {
    let moved = false;
    const cands = nearWalls(M, p.x - 24, p.y - 24, p.x + 24, p.y + 24);
    for (let i = 0; i < cands.length; i++) {
      const w = M.walls[cands[i]];
      if (obbVsRect(p.x, p.y, ux, uy, HL, HW, w[0], w[1], w[2], w[3])) {
        p.x += _mtv.x; p.y += _mtv.y; moved = true;
      }
    }
    if (!moved) break;
  }
}
function simTank(M, x, y, h, move, turn, H) {
  const poses = [];
  const p = { x, y, h };
  for (let t = 0; t < H; t++) {
    p.h = (p.h + turn * TT) & MASK;
    resolveTank(M, p);
    if (move !== 0) {
      const sp = move > 0 ? 2.7 : -2.2;
      const dx = COS[p.h] * sp * 0.5, dy = SIN[p.h] * sp * 0.5;
      for (let s = 0; s < 2; s++) { p.x += dx; p.y += dy; resolveTank(M, p); }
    }
    poses.push(p.x, p.y, COS[p.h], SIN[p.h]);
  }
  return poses;
}

// ---------- 威胁构建 ----------
function buildThreats(view, M, seat) {
  const out = [];
  const R = view.rules;
  const me = view.me;
  for (const s of view.shots) {
    if (s.kind === 'missile') {
      out.push({ type: 'path', r: s.radius, ticks: simMissile(view, M, s, 30), start: 0 });
      continue;
    }
    const maxT = Math.min(s.ttl, 44);
    const sim = simShot(M, s.x, s.y, s.heading, s.speed, s.radius, s.bouncesLeft, maxT);
    if (!sim.length) continue;
    let start = 0;
    if (s.owner === seat && s.ownerSafe) {
      // 自弹解除保护的判定与内核一致: 离开 OBB+r+3.2 的外扩圈
      start = 999;
      for (let t = 0; t < sim.length; t++) {
        const segs = sim[t];
        if (!segs.length) continue;
        const ex = segs[segs.length - 2], ey = segs[segs.length - 1];
        if (!circleHitsObb(ex, ey, s.radius + 3.2, me.x, me.y, me.dirX, me.dirY, HL, HW)) { start = t; break; }
      }
    }
    out.push({ type: 'path', r: s.radius, ticks: sim, start });
  }
  // 预判敌方开火曾实测大幅掉分(把假想弹道当实弹躲避会自乱阵脚), 已撤除

  for (const m of view.mines) {
    const start = m.armIn > 0 ? m.armIn : 0;
    // 己雷: ownerSafe 离开后才可能伤己; 还贴着就当无害
    if (m.owner === seat && m.ownerSafe) {
      out.push({ type: 'mine', x: m.x, y: m.y, r: R.mineRadius, start: Math.max(start, 6), own: true });
    } else {
      out.push({ type: 'mine', x: m.x, y: m.y, r: R.mineRadius, start, own: false });
    }
  }
  for (const b of view.chargeBeams) {
    out.push({ type: 'beam', pts: b.points, at: b.fireIn - 1, r: R.laserRadius });
  }
  return out;
}

// ---------- 闪避: 9 动作前瞻 ----------
const MV = [1, 0, -1], TN = [-1, 0, 1];
function threatHitTick(th, poses, H) {
  if (th.type === 'mine') {
    let left = !th.own;
    for (let t = Math.max(0, th.start); t < H; t++) {
      const p = t * 4;
      if (th.own && !left && d2(poses[p], poses[p + 1], th.x, th.y) > 30 * 30) left = true;
      if (left && circleHitsObb(th.x, th.y, th.r, poses[p], poses[p + 1], poses[p + 2], poses[p + 3], HL, HW)) return t;
    }
    return -1;
  }
  if (th.type === 'beam') {
    const t = th.at;
    if (t < 0 || t >= H) return -1;
    const p = t * 4;
    for (let s = 0; s + 3 < th.pts.length; s += 2) {
      const tt = sweepObb(th.pts[s], th.pts[s + 1], th.pts[s + 2] - th.pts[s], th.pts[s + 3] - th.pts[s + 1],
        poses[p], poses[p + 1], poses[p + 2], poses[p + 3], HL, HW, th.r);
      if (tt >= 0) return t;
    }
    return -1;
  }
  const ticks = th.ticks;
  for (let t = Math.max(0, th.start); t < H && t < ticks.length; t++) {
    const segs = ticks[t];
    const p = t * 4;
    for (let s = 0; s + 3 < segs.length; s += 4) {
      const tt = sweepObb(segs[s], segs[s + 1], segs[s + 2] - segs[s], segs[s + 3] - segs[s + 1],
        poses[p], poses[p + 1], poses[p + 2], poses[p + 3], HL, HW, th.r);
      if (tt >= 0) return t;
    }
  }
  return -1;
}
function threatNear(th, poses, H) {
  // 近似最近距离(仅 path 类, 用于次级评分); 只看前 16 拍省算力
  if (th.type !== 'path') return 1e9;
  let best = 1e9;
  const lim = Math.min(H, th.ticks.length, 16);
  for (let t = 0; t < lim; t++) {
    const segs = th.ticks[t];
    const p = t * 4;
    for (let s = 0; s + 3 < segs.length; s += 4) {
      const d = segDist(segs[s], segs[s + 1], segs[s + 2], segs[s + 3], poses[p], poses[p + 1]) - th.r - 14;
      if (d < best) best = d;
    }
  }
  return best;
}
function segDist(x0, y0, x1, y1, px, py) {
  const dx = x1 - x0, dy = y1 - y0;
  const L2 = dx * dx + dy * dy;
  let t = L2 > 1e-9 ? ((px - x0) * dx + (py - y0) * dy) / L2 : 0;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const cx = x0 + dx * t - px, cy = y0 + dy * t - py;
  return Math.sqrt(cx * cx + cy * cy);
}
function pickDodge(view, M, threats, prefMove, prefTurn, wantAim) {
  const me = view.me;
  const H = 26;
  let bestScore = -1e18, bestA = null, prefScore = -1e18;
  for (let mi = 0; mi < 3; mi++) for (let ti = 0; ti < 3; ti++) {
    const mv = MV[mi], tn = TN[ti];
    const poses = simTank(M, me.x, me.y, me.heading, mv, tn, H);
    let first = 9999, near = 1e9;
    for (const th of threats) {
      const t = threatHitTick(th, poses, H);
      if (t >= 0 && t < first) first = t;
      if (t < 0) { const n = threatNear(th, poses, H); if (n < near) near = n; }
    }
    let score = first === 9999 ? 10000 : first * 100;
    if (near < 1e9) score += Math.min(near, 40) * 0.5;
    // 与偏好一致的动作加分; 有发射解时加成加大, 促其主动入位开火
    const bonus = wantAim ? 26 : 8;
    if (mv === prefMove && tn === prefTurn) { prefScore = score; score += bonus; }
    if (score > bestScore) { bestScore = score; bestA = { move: mv, turn: tn, first, s: score }; }
  }
  const bonus = wantAim ? 26 : 8;
  if (prefScore + bonus >= bestScore) return { move: prefMove, turn: prefTurn, first: -2 };
  return bestA;
}

// ---------- 瞄准: 反弹弹道扫描(近距精确 + 粗扫寻向) ----------
function scanAim(view, M, targets) {
  const me = view.me, R = view.rules;
  const Q = new Float64Array(64).fill(-1e9);
  if (!targets.length) { Q.fill(-2); return Q; }
  const evalK = (k) => {
    const hh = (me.heading + k * TT) & MASK;
    const sim = simShot(M, me.x, me.y, hh, R.bulletSpeed, R.bulletRadius, R.bulletBounces, 40);
    let eh = -1, es = -1, sh = -1;
    for (let t = 0; t < sim.length; t++) {
      const segs = sim[t];
      for (let s = 0; s + 3 < segs.length; s += 4) {
        const dx = segs[s + 2] - segs[s], dy = segs[s + 3] - segs[s + 1];
        for (const tg of targets) {
          const px = tg.x + tg.vx * Math.min(t, 20), py = tg.y + tg.vy * Math.min(t, 20);
          if (sweepObb(segs[s], segs[s + 1], dx, dy, px, py, tg.ux, tg.uy, tg.hl, tg.hw, R.bulletRadius) >= 0) {
            if (eh < 0) { eh = t; es = tg.seat; }
          }
        }
        if (eh < 0 && t >= 4) {
          if (sweepObb(segs[s], segs[s + 1], dx, dy, me.x, me.y, me.dirX, me.dirY, HL, HW, R.bulletRadius) >= 0) sh = t;
        }
      }
      if (eh >= 0 || sh >= 0) break;
    }
    if (eh >= 0) Q[k] = 260 - eh * 4 - Math.min(k, 64 - k) * 0.5;
    else if (sh >= 0 && sh < 40) Q[k] = -600;
    else Q[k] = -2 - Math.min(k, 64 - k) * 0.1;
  };
  // 本拍可发射的 3 个朝向 + 期望转身方向粗扫
  evalK(0); evalK(1); evalK(63);
  for (let k = 4; k < 64; k += 8) evalK(k);
  return Q;
}

// ---------- 主循环 ----------
let mem = null;
export function reset(info) {
  mem = { seat: info.seat, round: 0, lx: 0, ly: 0, still: 0, goal: null, goalTtl: 0, kite: -1, kiteTtl: 0 };
}
export function act(view, seat) {
  const me = view.me;
  if (!mem) reset({ seat });
  if (me.laserCharge > 0) return { move: 0, turn: 0, fire: false };
  const Mz = mazeIndex(view.maze);
  const R = view.rules;
  if (view.round !== mem.round) { mem.round = view.round; mem.goal = null; mem.still = 0; mem.kite = -1; }

  // 卡死检测
  const moved = Math.sqrt(d2(me.x, me.y, mem.lx, mem.ly));
  mem.lx = me.x; mem.ly = me.y;
  if (moved < 0.6) mem.still++; else mem.still = 0;

  // 敌人列表
  const foes = [];
  for (const t of view.tanks) {
    if (!t.alive || t.seat === seat) continue;
    foes.push({ seat: t.seat, x: t.x, y: t.y, vx: t.vx, vy: t.vy, ux: t.dirX, uy: t.dirY, hl: HL, hw: HW, rk: t.roundKills });
  }
  // 导弹也可作为射击目标(拦截)
  for (const s of view.shots) {
    if (s.kind === 'missile' && s.target === seat) {
      foes.push({ seat: -1, x: s.x, y: s.y, vx: s.vx, vy: s.vy, ux: COS[s.heading], uy: SIN[s.heading], hl: 5, hw: 5, rk: 0, isMissile: true });
    }
  }

  const threats = buildThreats(view, Mz, seat);

  // ---- 目标选择 ----
  const myCell = view.maze.cellAt(me.x, me.y);
  let goalX = null, goalY = null, hunt = null;
  const lateRound = view.roundTick > 1650;
  let kiteMode = false;
  if (lateRound && foes.length) {
    // 超时杀判定: 我的本回合击杀是否独占存活者第一
    const myk = view.roundKills ? view.roundKills[seat] : 0;
    let maxFoe = -1;
    for (const f of foes) if (f.rk > maxFoe) maxFoe = f.rk;
    kiteMode = myk > maxFoe;
  }
  // 道具箱
  let crateCell = -1, crateD = 1e9;
  if (!me.weapon && view.crates.length) {
    for (const c of view.crates) {
      const dd = view.maze.distance(myCell, c.cell);
      if (dd >= 0 && dd < crateD) { crateD = dd; crateCell = c; }
    }
  }
  if (crateCell && crateD <= 6) { goalX = crateCell.x; goalY = crateCell.y; }
  else if (kiteMode) {
    // 风筝: 找离所有敌最远的格子
    if (mem.kiteTtl <= 0 || mem.kite < 0) {
      let bc = myCell, bs = -1;
      for (let i = 0; i < Mz.N; i++) {
        const c = i % Mz.cols, r = (i / Mz.cols) | 0;
        let open = 0;
        for (let d = 0; d < 4; d++) if (view.maze.open(c, r, d)) open++;
        if (open < 2) continue;
        let mn = 1e9;
        for (const f of foes) {
          const fc = view.maze.cellAt(f.x, f.y);
          const dd = view.maze.distance(i, fc);
          if (dd >= 0 && dd < mn) mn = dd;
        }
        if (mn > bs) { bs = mn; bc = i; }
      }
      mem.kite = bc; mem.kiteTtl = 40;
    }
    mem.kiteTtl--;
    const [kx, ky] = view.maze.cellCenter(mem.kite);
    goalX = kx; goalY = ky;
  } else if (foes.length) {
    // 追最近的敌人(BFS)
    let bd = 1e9;
    for (const f of foes) {
      if (f.isMissile) continue;
      const fc = view.maze.cellAt(f.x, f.y);
      const dd = view.maze.distance(myCell, fc);
      if (dd >= 0 && dd < bd) { bd = dd; hunt = f; }
    }
    if (!hunt) hunt = foes[0];
    goalX = hunt.x; goalY = hunt.y;
  }
  if (mem.still > 14) {
    // 卡死: 随机挑一个开敞格
    mem.goalTtl--;
    if (mem.goalTtl <= 0 || mem.goal < 0) {
      mem.goal = Math.floor(Math.random() * Mz.N);
      mem.goalTtl = 40;
    }
    const [gx, gy] = view.maze.cellCenter(mem.goal);
    goalX = gx; goalY = gy;
    if (view.maze.distance(myCell, mem.goal) <= 1) { mem.goal = -1; mem.goalTtl = 0; }
  }

  // ---- 导航动作 ----
  let navMove = 0, navTurn = 0, navH = me.heading;
  if (goalX !== null) {
    const goalCell = view.maze.cellAt(goalX, goalY);
    let wx = goalX, wy = goalY;
    if (goalCell !== myCell) {
      // BFS 下降一格; 邻格中心附近有激活雷的候选优先级最低
      const c = myCell % Mz.cols, r = (myCell / Mz.cols) | 0;
      let bn = -1, bnSafe = -1;
      const bd0 = view.maze.distance(myCell, goalCell);
      for (let d = 0; d < 4; d++) {
        if (!view.maze.open(c, r, d)) continue;
        const nb = (r + DR[d]) * Mz.cols + c + DC[d];
        const dd = view.maze.distance(nb, goalCell);
        if (dd < 0 || dd >= bd0) continue;
        const [nx, ny] = view.maze.cellCenter(nb);
        let mined = false;
        for (const m of view.mines) {
          if (m.armIn > 40) continue;
          if (d2(nx, ny, m.x, m.y) < 42 * 42) { mined = true; break; }
        }
        if (bn < 0) bn = nb;
        if (!mined && bnSafe < 0) bnSafe = nb;
      }
      const pick = bnSafe >= 0 ? bnSafe : bn;
      if (pick >= 0) { const [nx, ny] = view.maze.cellCenter(pick); wx = nx; wy = ny; }
    }
    navH = hTo(wx - me.x, wy - me.y);
    const diff = hd(me.heading, navH);
    navTurn = diff > 40 ? 1 : diff < -40 ? -1 : 0;
    navMove = Math.abs(diff) < 700 ? 1 : (Math.abs(diff) > 1700 ? -1 : 0);
  } else {
    // 无目标: 缓慢巡位到开阔交叉点
    navMove = 1;
  }

  // ---- 瞄准扫描 ----
  const Q = scanAim(view, Mz, foes);
  let bestOff = 0, bestQ = -1e9;
  for (let k = 0; k < 64; k++) if (Q[k] > bestQ) { bestQ = Q[k]; bestOff = k; }
  // 转身方向: 朝最佳发射朝向
  let aimTurn = 0;
  if (bestQ > 40) {
    if (bestOff > 0 && bestOff <= 32) aimTurn = 1;
    else if (bestOff > 32) aimTurn = -1;
  }
  // 期望动作: 有发射解时保持/转向发射朝向(解即本向则不转); 否则跟导航
  const wantAim = bestQ > 40;
  let prefMove = navMove, prefTurn = wantAim ? aimTurn : navTurn;
  if (me.gatlingLeft > 0 && prefMove === 0) prefMove = 1;

  // ---- 闪避裁决 ----
  const dodge = pickDodge(view, Mz, threats, prefMove, prefTurn, wantAim);
  let mv = dodge.move, tn = dodge.turn;

  // ---- 开火 ----
  let fire = false;
  if (me.shellId) {
    const shell = view.shots.find(s => s.id === me.shellId);
    if (shell && shell.age >= R.fragArmTicks) {
      let near = false, far = true;
      for (const f of foes) if (d2(shell.x, shell.y, f.x, f.y) < 85 * 85) near = true;
      if (d2(shell.x, shell.y, me.x, me.y) < 95 * 95) far = false;
      if (near && far) fire = true;
      else if (shell.ttl < 20 && far) fire = true; // 到期前引爆防空转
    }
  } else if (me.cooldown === 0) {
    const w = me.weapon;
    const effOff = (tn + 64) & 63;
    if (w === null) {
      if (me.bulletsOut < R.maxBullets && Q[effOff] >= 105) fire = true;
    } else if (w === 'gatling') {
      if (foes.length) {
        let bd = 1e9, bf = null;
        for (const f of foes) { if (f.isMissile) continue; const dd = d2(me.x, me.y, f.x, f.y); if (dd < bd) { bd = dd; bf = f; } }
        if (bf && bd < 150 * 150) {
          const want = hTo(bf.x - me.x, bf.y - me.y);
          if (Math.abs(hd(me.heading, want)) < 300) fire = true;
        }
      }
    } else if (w === 'laser') {
      // 蓄力锁定 18 拍: 光束当前即命中敌人 + 折线离开发射者 21 单位后不再回身 + 近期无致命威胁
      const sim = simShot(Mz, me.x, me.y, me.heading, R.laserLength / 30, R.laserRadius, R.laserBounces, 30);
      let hitFoe = false, hitMe = false, travelled = 0;
      for (let t = 0; t < sim.length; t++) {
        const segs = sim[t];
        for (let s = 0; s + 3 < segs.length; s += 4) {
          const x0 = segs[s], y0 = segs[s + 1], x1 = segs[s + 2], y1 = segs[s + 3];
          const dx = x1 - x0, dy = y1 - y0, segLen = Math.sqrt(dx * dx + dy * dy);
          if (!hitFoe) {
            for (const f of foes) {
              if (!f.isMissile && sweepObb(x0, y0, dx, dy, f.x, f.y, f.ux, f.uy, HL, HW, 2) >= 0) { hitFoe = true; break; }
            }
          }
          // 前 21 单位免疫发射者; 之后折线回扫到自己即自伤
          if (travelled + segLen > 26) {
            if (sweepObb(x0, y0, dx, dy, me.x, me.y, me.dirX, me.dirY, HL, HW, 2) >= 0) hitMe = true;
          }
          travelled += segLen;
        }
      }
      const urgent = dodge.first >= 0 && dodge.first < 18;
      fire = hitFoe && !hitMe && !urgent;
    } else if (w === 'missile') {
      // 前方 ~50 无墙即可放(先直飞 12 拍后追踪)
      const dx = COS[me.heading] * 50, dy = SIN[me.heading] * 50;
      const cands = nearWalls(Mz, Math.min(me.x, me.x + dx) - 6, Math.min(me.y, me.y + dy) - 6,
        Math.max(me.x, me.x + dx) + 6, Math.max(me.y, me.y + dy) + 6);
      let blocked = false;
      for (const wi of cands) {
        const wl = Mz.walls[wi];
        if (sweepBox(me.x, me.y, dx, dy, wl[0] - 4, wl[1] - 4, wl[2] + 4, wl[3] + 4)) { blocked = true; break; }
      }
      fire = !blocked && foes.some(f => !f.isMissile);
    } else if (w === 'mine') {
      // 仅在被贴身追(BFS<=1)且正在移动时布雷, 两次布雷间隔 >140 拍
      let chased = false;
      for (const f of foes) {
        if (f.isMissile) continue;
        const dd = view.maze.distance(myCell, view.maze.cellAt(f.x, f.y));
        if (dd >= 0 && dd <= 1) chased = true;
      }
      if (chased && mv !== 0 && view.tick - (mem.lastMine || -999) > 140) {
        fire = true;
        mem.lastMine = view.tick;
      }
    }
  }

  return { move: mv, turn: tn, fire };
}
