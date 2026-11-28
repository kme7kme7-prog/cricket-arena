// slab-wraith — strong tier: exact OBB slab hit tests, two-ply 9x9 threat search, charge-beam dodge, endgame presser.
export const name = 'slab-wraith';
const U = Math.PI * 2 / 4096;
const TR = 15;
const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
const MOVES = [[1,0],[1,-1],[1,1],[0,0],[0,-1],[0,1],[-1,0],[-1,-1],[-1,1]];
const STILL = 3, HZ = 28, H1 = 14, H2 = 14;
const WVAL = { laser: 6, missile: 5, frag: 4, gatling: 3, mine: 1 };
let mem = null;

export function reset(info) {
  mem = { seat: info.seat, round: -1, lastX: 0, lastY: 0, stuck: 0, unstick: 0, unstickTurn: 1 };
}

// ---------------------------------------------------------------- 几何工具 --
function hdiff(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function headingTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }
function snapH(me, want) { return (me.heading + Math.round(hdiff(me.heading, want) / 64) * 64) & 4095; }
function turnToward(d) { return Math.abs(d) <= 32 ? 0 : d > 0 ? 1 : -1; }
function blocked(walls, x, y, r) {
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (x > w[0] - r && x < w[2] + r && y > w[1] - r && y < w[3] + r) return true;
  }
  return false;
}
function openCount(maze, cell) {
  const c = cell % maze.cols, r = (cell / maze.cols) | 0;
  let n = 0;
  for (let d = 0; d < 4; d++) if (maze.open(c, r, d)) n++;
  return n;
}

// 沿 (dx,dy) 从 (x,y) 发半径 r 的射线，遇墙反弹，返回折线 [x,y,累计距离,...]
function castPath(walls, x, y, dx, dy, r, maxDist, maxB) {
  const pts = [x, y, 0];
  let rem = maxDist, cum = 0;
  for (let b = 0; b <= maxB && rem > 1e-6; b++) {
    const ex = dx * rem, ey = dy * rem;
    const bx0 = (ex < 0 ? x + ex : x) - r, bx1 = (ex < 0 ? x : x + ex) + r;
    const by0 = (ey < 0 ? y + ey : y) - r, by1 = (ey < 0 ? y : y + ey) + r;
    let best = 1, axis = 0;
    for (let k = 0; k < walls.length; k++) {
      const w = walls[k];
      if (w[2] < bx0 - r || w[0] > bx1 + r || w[3] < by0 - r || w[1] > by1 + r) continue;
      const x0 = w[0] - r, y0 = w[1] - r, x1 = w[2] + r, y1 = w[3] + r;
      let tx0, tx1, ty0, ty1;
      if (ex > 0) { tx0 = (x0 - x) / ex; tx1 = (x1 - x) / ex; }
      else if (ex < 0) { tx0 = (x1 - x) / ex; tx1 = (x0 - x) / ex; }
      else { if (x <= x0 || x >= x1) continue; tx0 = -Infinity; tx1 = Infinity; }
      if (ey > 0) { ty0 = (y0 - y) / ey; ty1 = (y1 - y) / ey; }
      else if (ey < 0) { ty0 = (y1 - y) / ey; ty1 = (y0 - y) / ey; }
      else { if (y <= y0 || y >= y1) continue; ty0 = -Infinity; ty1 = Infinity; }
      const tin = tx0 > ty0 ? tx0 : ty0, tout = tx1 < ty1 ? tx1 : ty1;
      if (tin >= tout || tout <= 0 || tin < -1e-9 || tin >= best) continue;
      best = tin < 0 ? 0 : tin;
      axis = Math.abs(tx0 - ty0) < 1e-12 ? 3 : tx0 > ty0 ? 1 : 2;
    }
    x += ex * best; y += ey * best; cum += rem * best;
    pts.push(x, y, cum);
    if (!axis) break;
    if (axis & 1) { x -= ex > 0 ? 1e-6 : -1e-6; dx = -dx; }
    if (axis & 2) { y -= ey > 0 ? 1e-6 : -1e-6; dy = -dy; }
    rem *= 1 - best;
  }
  return pts;
}

// 折线上距 (cx,cy) 最近点距离 < rad 的首次路径距离（>=fromDist），无则 -1
function pathHits(pts, cx, cy, rad, fromDist) {
  const r2 = rad * rad;
  for (let i = 0; i + 5 < pts.length; i += 3) {
    const ax = pts[i], ay = pts[i + 1], ad = pts[i + 2];
    const bx = pts[i + 3], by = pts[i + 4], bd = pts[i + 5];
    if (bd < fromDist) continue;
    const sx = bx - ax, sy = by - ay, l2 = sx * sx + sy * sy;
    if (l2 < 1e-12) continue;
    let t = ((cx - ax) * sx + (cy - ay) * sy) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + sx * t - cx, py = ay + sy * t - cy;
    if (px * px + py * py < r2) {
      const d = ad + (bd - ad) * t;
      if (d >= fromDist) return d;
    }
  }
  return -1;
}

// 弹道折线是否命中坦克 OBB（局部坐标 slab 判定，OBB 各向按 r 膨胀），返回首次命中路径距离
function obbPathHit(pts, ex, ey, th, hl, hw, r, fromDist) {
  const ux = Math.cos(th * U), uy = Math.sin(th * U);
  const hx = hl + r, hy = hw + r;
  for (let i = 0; i + 5 < pts.length; i += 3) {
    const ad = pts[i + 2], bd = pts[i + 5];
    if (bd < fromDist) continue;
    const rx1 = pts[i] - ex, ry1 = pts[i + 1] - ey;
    const rx2 = pts[i + 3] - ex, ry2 = pts[i + 4] - ey;
    const lax = rx1 * ux + ry1 * uy, lay = -rx1 * uy + ry1 * ux;
    const lbx = rx2 * ux + ry2 * uy, lby = -rx2 * uy + ry2 * ux;
    const sx = lbx - lax, sy = lby - lay;
    let t0 = 0, t1 = 1, ok = true;
    if (Math.abs(sx) < 1e-12) { if (lax < -hx || lax > hx) ok = false; }
    else {
      let ta = (-hx - lax) / sx, tb = (hx - lax) / sx;
      if (ta > tb) { const tt = ta; ta = tb; tb = tt; }
      if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
      if (t0 > t1) ok = false;
    }
    if (ok) {
      if (Math.abs(sy) < 1e-12) { if (lay < -hy || lay > hy) ok = false; }
      else {
        let ta = (-hy - lay) / sy, tb = (hy - lay) / sy;
        if (ta > tb) { const tt = ta; ta = tb; tb = tt; }
        if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
        if (t0 > t1) ok = false;
      }
    }
    if (!ok) continue;
    const tt = t0 < 0 ? 0 : t0;
    const d = ad + (bd - ad) * (tt > 1 ? 1 : tt);
    if (d >= fromDist) return d;
  }
  return -1;
}

// 路径上距离 d 处的点（写入 out=[x,y]）
function pathAt(pts, d, out) {
  for (let i = 0; i + 3 < pts.length; i += 3) {
    const ad = pts[i + 2], bd = pts[i + 5];
    if (d <= bd) {
      const t = bd > ad ? (d - ad) / (bd - ad) : 0;
      out[0] = pts[i] + (pts[i + 3] - pts[i]) * t;
      out[1] = pts[i + 1] + (pts[i + 4] - pts[i + 1]) * t;
      return true;
    }
  }
  return false;
}

// 点到折线（成对坐标）最小距离
function segDist(x, y, pts) {
  let best = 1e18;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i], ay = pts[i + 1], bx = pts[i + 2], by = pts[i + 3];
    const sx = bx - ax, sy = by - ay, l2 = sx * sx + sy * sy;
    let t = l2 > 1e-12 ? ((x - ax) * sx + (y - ay) * sy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + sx * t - x, py = ay + sy * t - y, d = px * px + py * py;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

// ------------------------------------------------------------- 威胁建模 --
// 导弹逐 tick 推演：直飞 12 拍后按迷宫 BFS 锁最近敌方（与引擎同规则），零反弹撞墙即毁。
function missilePath(view, s, H) {
  const maze = view.maze, rules = view.rules, walls = maze.walls;
  const pos = new Array(2 * (H + 1));
  pos[0] = s.x; pos[1] = s.y;
  let x = s.x, y = s.y, h = s.heading, life = H;
  const owner = s.owner;
  for (let k = 1; k <= H; k++) {
    if (s.age + k >= rules.missileStraightTicks) {
      const mc = maze.cellAt(x, y);
      let tgt = -1, bd = 1e18, be = 1e18;
      for (const t of view.tanks) {
        if (!t.alive || t.seat === owner) continue;
        const d = maze.distance(mc, maze.cellAt(t.x, t.y));
        if (d < 0) continue;
        const e = (t.x - x) * (t.x - x) + (t.y - y) * (t.y - y);
        if (d < bd || (d === bd && e < be)) { bd = d; be = e; tgt = t.seat; }
      }
      if (tgt >= 0) {
        const tt = view.tanks[tgt];
        let wx = tt.x, wy = tt.y;
        const tc = maze.cellAt(tt.x, tt.y);
        if (mc !== tc) {
          const c = mc % maze.cols, r = (mc / maze.cols) | 0;
          let bx = wx, by = wy, bE = 1e18;
          for (let d = 0; d < 4; d++) {
            if (!maze.open(c, r, d)) continue;
            const nb = (r + DR[d]) * maze.cols + c + DC[d];
            if (maze.distance(nb, tc) !== bd - 1) continue;
            const cc = maze.cellCenter(nb);
            const e = (cc[0] - tt.x) * (cc[0] - tt.x) + (cc[1] - tt.y) * (cc[1] - tt.y);
            if (e < bE) { bE = e; bx = cc[0]; by = cc[1]; }
          }
          wx = bx; wy = by;
        }
        const want = headingTo(x, y, wx, wy);
        const df = hdiff(h, want), mt = rules.missileTurn;
        h = (h + (df > mt ? mt : df < -mt ? -mt : df)) & 4095;
      }
    }
    const c = Math.cos(h * U), sn = Math.sin(h * U);
    const pts = castPath(walls, x, y, c, sn, s.radius, s.speed, 0);
    const n = pts.length;
    x = pts[n - 3]; y = pts[n - 2];
    pos[2 * k] = x; pos[2 * k + 1] = y;
    if (pts[n - 1] < s.speed - 1e-6) { // 本 tick 内撞墙销毁
      life = k;
      for (let j = k + 1; j <= H; j++) { pos[2 * j] = x; pos[2 * j + 1] = y; }
      return { pos, life };
    }
  }
  return { pos, life };
}

// 汇总当前对我有威胁的弹药 / 导弹 / 敌方预瞄虚影
function buildThreats(view, H) {
  const me = view.me, walls = view.maze.walls, rules = view.rules;
  const out = [];
  for (const s of view.shots) {
    if (s.owner === me.seat && s.ownerSafe) continue;
    const sp = s.speed || 4;
    const ddx = s.x - me.x, ddy = s.y - me.y;
    if (ddx * ddx + ddy * ddy > (sp * H + 190) * (sp * H + 190)) continue;
    if (s.kind === 'missile') {
      const mp = missilePath(view, s, H);
      let near = false;
      for (let k = 3; k <= mp.life; k += 2) {
        const dx = me.x - mp.pos[2 * k], dy = me.y - mp.pos[2 * k + 1];
        if (dx * dx + dy * dy < 170 * 170) { near = true; break; }
      }
      if (!near) continue;
      out.push({ mis: true, pos: mp.pos, speed: sp, r: s.radius, life: mp.life, w: 1.2 });
      continue;
    }
    const L = Math.hypot(s.vx, s.vy) || 1;
    const bnc = s.bouncesLeft < 0 ? 8 : s.bouncesLeft;
    const pts = castPath(walls, s.x, s.y, s.vx / L, s.vy / L, s.radius, Math.min(sp * H, sp * (s.ttl | 0)), bnc);
    if (pathHits(pts, me.x, me.y, 135, 0) < 0) continue;
    const w = s.kind === 'piece' ? 0.9 : s.kind === 'frag' ? 1.1 : 1;
    out.push({ pts, speed: sp, r: s.radius, life: Math.min(s.ttl | 0, H), w });
  }
  // 敌方即将开火的虚影威胁（冷却将尽且炮口大致指向我）
  for (const e of view.tanks) {
    if (!e.alive || e.seat === me.seat) continue;
    if (e.cooldown > 5 || e.laserCharge > 0 || e.gatlingLeft > 0 || e.shellId) continue;
    let gun = false, spd = rules.bulletSpeed;
    if (e.weapon === null) { gun = e.bulletsOut < rules.maxBullets; }
    else if (e.weapon === 'gatling') { gun = true; spd = rules.gatlingSpeed; }
    else if (e.weapon === 'frag') { gun = true; spd = rules.fragSpeed; }
    if (!gun) continue;
    const ddx = e.x - me.x, ddy = e.y - me.y;
    if (ddx * ddx + ddy * ddy > (spd * 14 + 110) * (spd * 14 + 110)) continue;
    const L = Math.hypot(e.dirX, e.dirY) || 1;
    const pts = castPath(walls, e.x, e.y, e.dirX / L, e.dirY / L, rules.bulletRadius + 1, spd * 14, 3);
    if (pathHits(pts, me.x, me.y, 50, 20) < 0) continue;
    out.push({ pts, speed: spd, r: rules.bulletRadius, life: 14, w: 0.5, ghost: true });
  }
  return out;
}

// 单拍危险贡献：位置 (x,y) 在第 k 拍受到的威胁分
function tickDanger(view, th, beams, x, y, k, q) {
  let sc = 0;
  for (let ti = 0; ti < th.length; ti++) {
    const t = th[ti];
    if (k > t.life) continue;
    let px, py;
    if (t.mis) {
      if (2 * k + 1 >= t.pos.length) continue;
      px = t.pos[2 * k]; py = t.pos[2 * k + 1];
    } else {
      if (!pathAt(t.pts, t.speed * k, q)) continue;
      px = q[0]; py = q[1];
    }
    const dx = x - px, dy = y - py, d2 = dx * dx + dy * dy;
    const lim = TR + t.r + (t.mis ? 10 : 5);
    if (d2 < lim * lim) { sc += t.ghost ? 900 / k : 1700 / k; }
    else {
      const l2 = lim + 18;
      if (d2 < l2 * l2) sc += (t.w || 1) * 55 / k;
    }
  }
  for (let mii = 0; mii < view.mines.length; mii++) {
    const m = view.mines[mii];
    if (m.owner === view.me.seat && m.ownerSafe) continue;
    if (!m.armed && m.armIn > k) continue;
    const dx = x - m.x, dy = y - m.y, rr = m.radius + TR + 5;
    if (dx * dx + dy * dy < rr * rr) sc += 700 / k;
  }
  for (let bi = 0; bi < beams.length; bi++) {
    const b = beams[bi], f = b.fireIn | 0;
    if (k < f) {
      if (k >= f - 8) {
        const dd = segDist(x, y, b.points);
        if (dd < 36) sc += 42 / (f - k + 1);
      }
      continue;
    }
    if (k > f + 1) continue;
    if (segDist(x, y, b.points) < 26) sc += 4600;
  }
  return sc;
}

// 9×9 两层动作搜索：res[i] = 首动作 i 之后能达到的最低累计危险分（越小越安全）
function dangerScores(view, th, beams) {
  const me = view.me, rules = view.rules, walls = view.maze.walls;
  const res = new Array(9).fill(0);
  const any = th.length > 0 || view.mines.length > 0 || beams.length > 0;
  if (!any) return res;
  const q = [0, 0];
  for (let i1 = 0; i1 < 9; i1++) {
    const mv1 = MOVES[i1][0], tn1 = MOVES[i1][1];
    const sp1 = mv1 > 0 ? rules.tankSpeed : mv1 < 0 ? -rules.tankReverseSpeed : 0;
    let x = me.x, y = me.y, h = me.heading, sc = 0;
    for (let k = 1; k <= H1; k++) {
      h = (h + tn1 * rules.tankTurn) & 4095;
      if (sp1) {
        const nx = x + Math.cos(h * U) * sp1, ny = y + Math.sin(h * U) * sp1;
        if (!blocked(walls, nx, ny, 11)) { x = nx; y = ny; }
      }
      sc += tickDanger(view, th, beams, x, y, k, q);
    }
    let best = Infinity;
    for (let i2 = 0; i2 < 9; i2++) {
      const mv2 = MOVES[i2][0], tn2 = MOVES[i2][1];
      const sp2 = mv2 > 0 ? rules.tankSpeed : mv2 < 0 ? -rules.tankReverseSpeed : 0;
      let x2 = x, y2 = y, h2 = h, sc2 = sc;
      for (let k = H1 + 1; k <= H1 + H2; k++) {
        h2 = (h2 + tn2 * rules.tankTurn) & 4095;
        if (sp2) {
          const nx = x2 + Math.cos(h2 * U) * sp2, ny = y2 + Math.sin(h2 * U) * sp2;
          if (!blocked(walls, nx, ny, 11)) { x2 = nx; y2 = ny; }
        }
        sc2 += tickDanger(view, th, beams, x2, y2, k, q);
      }
      if (sc2 < best) best = sc2;
    }
    res[i1] = best;
  }
  return res;
}

// ------------------------------------------------------------- 瞄准解搜索 --
// 在可达朝向（当前 heading ± k*64）上找一条能先命中敌人的弹道；
// 自弹折返先粗筛（margin），再对候选解做 survivable 逐动作验证。
function survivable(view, pts, speed, radius, T) {
  const me = view.me, rules = view.rules, walls = view.maze.walls;
  const q = [0, 0];
  const lim = TR + radius + 2;
  for (let mi = 0; mi < 9; mi++) {
    const mv = MOVES[mi][0], tn = MOVES[mi][1];
    const sp = mv > 0 ? rules.tankSpeed : mv < 0 ? -rules.tankReverseSpeed : 0;
    let x = me.x, y = me.y, h = me.heading, dead = false;
    for (let k = 1; k <= T && !dead; k++) {
      h = (h + tn * rules.tankTurn) & 4095;
      if (sp) {
        const nx = x + Math.cos(h * U) * sp, ny = y + Math.sin(h * U) * sp;
        if (!blocked(walls, nx, ny, 11)) { x = nx; y = ny; }
      }
      if (!pathAt(pts, speed * k, q)) break;
      const dx = x - q[0], dy = y - q[1];
      if (dx * dx + dy * dy < lim * lim) dead = true;
    }
    if (!dead) return true;
  }
  return false;
}

function findShot(view, enemies, aggr) {
  const me = view.me, rules = view.rules, walls = view.maze.walls;
  const w = me.weapon;
  if (w === 'mine' || w === 'missile' || me.shellId) return null;
  if (w === null && me.bulletsOut >= rules.maxBullets) return null;
  let rad, rng, bnc, spd;
  if (w === 'laser') { rad = rules.laserRadius; rng = rules.laserLength; bnc = rules.laserBounces; spd = 1e9; }
  else if (w === 'gatling') { rad = rules.gatlingRadius; rng = rules.gatlingSpeed * rules.gatlingLife; bnc = rules.gatlingBounces; spd = rules.gatlingSpeed; }
  else if (w === 'frag') { rad = rules.fragRadius; rng = rules.fragSpeed * rules.fragLife; bnc = rules.fragBounces; spd = rules.fragSpeed; }
  else { rad = rules.bulletRadius; rng = rules.bulletSpeed * 175; bnc = rules.bulletBounces; spd = rules.bulletSpeed; }
  if (rng > 900) rng = 900;
  if (w === null && me.bulletsOut >= 4) rng = Math.min(rng, spd * 95);
  const K = w === 'laser' ? 15 : w === 'gatling' ? 8 : w === 'frag' ? 10 : 12;
  // 自弹折返粗筛：命中点后弹道须再走 margin 才折返到我附近；精判交给 survivable。
  let margin = w === 'laser' ? 500 : w === 'frag' ? spd * 18 : spd * 16;
  if (aggr) margin *= 0.6;
  const probes = [[24, 0], [-20, 0], [0, 30], [0, -30]];
  const cands = [];
  for (let k = 0; k <= K; k++) {
    for (let si = 0; si < (k === 0 ? 1 : 2); si++) {
      const h = (me.heading + (si === 0 ? 1 : -1) * k * rules.tankTurn) & 4095;
      const dx = Math.cos(h * U), dy = Math.sin(h * U);
      const mx = me.x + dx * rules.barrelLength, my = me.y + dy * rules.barrelLength;
      if (blocked(walls, mx, my, rad + 1)) continue;
      const pts = castPath(walls, mx, my, dx, dy, rad, rng, bnc);
      let hitD = 1e18;
      for (const e of enemies) {
        // 圆近似先估命中距离 → 按飞行时间预测敌位 → OBB 精确复核
        let hd0 = pathHits(pts, e.x, e.y, 16, 0);
        if (hd0 < 0) continue;
        let ex = e.x, ey = e.y;
        if (spd < 1e8) {
          const tA = Math.min(hd0 / spd, 55);
          ex = e.x + e.vx * tA; ey = e.y + e.vy * tA;
        } else {
          ex = e.x + e.vx * 12; ey = e.y + e.vy * 12; // 激光蓄力期间敌会位移
        }
        const hd = obbPathHit(pts, ex, ey, e.heading, 13, 10, rad, 0);
        if (hd < 0) continue;
        if (hd < hitD) hitD = hd;
      }
      if (hitD > 1e17) continue;
      let sd = pathHits(pts, me.x, me.y, TR + 5, 30);
      for (let pi = 0; pi < probes.length; pi++) {
        const px = me.x + me.dirX * probes[pi][0] - me.dirY * probes[pi][1];
        const py = me.y + me.dirY * probes[pi][0] + me.dirX * probes[pi][1];
        const d2 = pathHits(pts, px, py, TR + 4, 30);
        if (d2 >= 0 && (sd < 0 || d2 < sd)) sd = d2;
      }
      if (sd >= 0 && sd < hitD + margin) continue;
      const cost = k * 30 + hitD * 0.3;
      cands.push({ h, cost, pts, sd });
    }
    if (cands.length && cands[cands.length - 1].cost < 90) break;
  }
  if (!cands.length) return null;
  cands.sort((a, b) => a.cost - b.cost);
  // 逐候选做 survivable 验证：存在任一 9 动作序列可在折返前脱离即视为安全
  const lim = Math.min(cands.length, 6);
  for (let i = 0; i < lim; i++) {
    const c = cands[i];
    if (spd >= 1e8) return c; // 激光瞬发，粗筛已足够严格
    const T = c.sd >= 0 ? Math.min(Math.ceil(c.sd / spd) + 10, 60) : 24;
    if (survivable(view, c.pts, spd, rad, T)) return c;
  }
  return null;
}

// 激光蓄力 18 拍锁身：确认蓄力期间我不会死、也不会被敌方预警线扫到。
function laserSafe(view, res) {
  const me = view.me;
  if (res[STILL] > 850) return false;
  for (const b of view.chargeBeams || []) {
    if (b.owner === me.seat) continue;
    const f = b.fireIn | 0;
    if (f <= 22 && segDist(me.x, me.y, b.points) < 40) return false;
  }
  return true;
}

// ------------------------------------------------------------- 导航与目标 --
function nextStep(maze, cur, goal) {
  if (cur === goal) return goal;
  const c = cur % maze.cols, r = (cur / maze.cols) | 0;
  const d0 = maze.distance(cur, goal);
  if (d0 <= 0) return goal;
  let bg = -1, bE = 1e18;
  const gc = maze.cellCenter(goal);
  for (let d = 0; d < 4; d++) {
    if (!maze.open(c, r, d)) continue;
    const nb = (r + DR[d]) * maze.cols + c + DC[d];
    if (maze.distance(nb, goal) !== d0 - 1) continue;
    const cc = maze.cellCenter(nb);
    const e = (cc[0] - gc[0]) * (cc[0] - gc[0]) + (cc[1] - gc[1]) * (cc[1] - gc[1]);
    if (e < bE) { bE = e; bg = nb; }
  }
  return bg >= 0 ? bg : goal;
}

function mineNear(view, x, y, r) {
  for (const m of view.mines) {
    if (m.owner === view.me.seat && m.ownerSafe) continue;
    const dx = x - m.x, dy = y - m.y, rr = r + m.radius;
    if (dx * dx + dy * dy < rr * rr) return true;
  }
  return false;
}

// 目标点在到达时刻是否落在来袭弹道上
function posSafeAt(view, th, x, y, tArr, q) {
  const tt = Math.ceil(tArr);
  for (const t of th) {
    if (t.mis || tt > t.life) continue;
    if (!pathAt(t.pts, t.speed * tt, q)) continue;
    const dx = x - q[0], dy = y - q[1], lim = TR + t.r + 8;
    if (dx * dx + dy * dy < lim * lim) return false;
  }
  return true;
}

function chooseGoal(view, enemies, myCell, aggro, th) {
  const me = view.me, maze = view.maze;
  const q = [0, 0];
  const armed = me.weapon !== null || me.gatlingLeft > 0 || me.shellId;
  if (!armed && view.crates.length) {
    let nearE = 1e18;
    for (const e of enemies) nearE = Math.min(nearE, Math.hypot(e.x - me.x, e.y - me.y));
    let bg = -1, bs = -1e9;
    for (const c of view.crates) {
      const cd = maze.distance(myCell, c.cell);
      if (cd < 0 || cd > 6) continue;
      if (nearE < 170 && cd > 1) continue;
      const s = (WVAL[c.weapon] || 2) * 12 - cd * 4;
      if (s > bs) { bs = s; bg = c.cell; }
    }
    if (bg >= 0) return bg;
  }
  if (enemies.length) {
    let tgt = null, bd = 1e18;
    for (const e of enemies) {
      const d = maze.distance(myCell, maze.cellAt(e.x, e.y));
      const dd = (d < 0 ? 999 : d) * 1000 + Math.hypot(e.x - me.x, e.y - me.y);
      if (dd < bd) { bd = dd; tgt = e; }
    }
    const tc = maze.cellAt(tgt.x, tgt.y);
    const md = maze.distance(myCell, tc);
    if (md < 0) return myCell;
    if (aggro) return tc;
    if (md > 3) return tc;
    let bg = -1, bsc = -1e9;
    const c = myCell % maze.cols, r = (myCell / maze.cols) | 0;
    for (let d = 0; d < 4; d++) {
      if (!maze.open(c, r, d)) continue;
      const nb = (r + DR[d]) * maze.cols + c + DC[d];
      const cc = maze.cellCenter(nb);
      if (mineNear(view, cc[0], cc[1], 30)) continue;
      const nd = maze.distance(nb, tc);
      if (nd < 0) continue;
      const eu = Math.hypot(cc[0] - tgt.x, cc[1] - tgt.y);
      const tArr = Math.hypot(cc[0] - me.x, cc[1] - me.y) / view.rules.tankSpeed;
      let s = (nd >= 2 && nd <= 3 ? 14 : 0) - eu * 0.08 + openCount(maze, nb) * 2 + Math.random() * 3;
      if (!posSafeAt(view, th, cc[0], cc[1], tArr, q)) s -= 30;
      if (s > bsc) { bsc = s; bg = nb; }
    }
    return bg >= 0 ? bg : myCell;
  }
  if (view.crates.length) {
    let bc = 1e9, bg = -1;
    for (const c of view.crates) {
      const d = maze.distance(myCell, c.cell);
      if (d >= 0 && d < bc) { bc = d; bg = c.cell; }
    }
    if (bg >= 0) return bg;
  }
  const c = myCell % maze.cols, r = (myCell / maze.cols) | 0;
  const nbs = [];
  for (let d = 0; d < 4; d++) if (maze.open(c, r, d)) nbs.push((r + DR[d]) * maze.cols + c + DC[d]);
  return nbs.length ? nbs[Math.floor(Math.random() * nbs.length)] : myCell;
}

function steer(view, goalCell) {
  const me = view.me, maze = view.maze;
  const cur = maze.cellAt(me.x, me.y);
  if (goalCell < 0 || goalCell === cur) return { mv: 0, tn: 0 };
  const wpt = nextStep(maze, cur, goalCell);
  const wc = maze.cellCenter(wpt);
  const want = headingTo(me.x, me.y, wc[0], wc[1]);
  const diff = hdiff(me.heading, want);
  const wd = Math.hypot(wc[0] - me.x, wc[1] - me.y);
  const tn = turnToward(diff);
  const gate = wd > 95 ? 720 : wd > 45 ? 390 : 170;
  const mv = Math.abs(diff) < gate ? 1 : 0;
  return { mv, tn };
}

function idxOf(mv, tn) {
  for (let i = 0; i < 9; i++) if (MOVES[i][0] === mv && MOVES[i][1] === tn) return i;
  return STILL;
}
function argmin(a) {
  let bi = 0;
  for (let i = 1; i < a.length; i++) if (a[i] < a[bi]) bi = i;
  return bi;
}

// ------------------------------------------------------------------- 主循环 --
export function act(view, seat) {
  if (!mem) reset({ seat });
  const me = view.me;
  if (!me || !me.alive) return 0;
  if (view.round !== mem.round) {
    mem.round = view.round; mem.stuck = 0; mem.unstick = 0; mem.unstickTurn = 1;
  }
  const rules = view.rules, maze = view.maze;
  const enemies = [];
  for (const t of view.tanks) if (t.alive && t.seat !== seat) enemies.push(t);
  const myCell = maze.cellAt(me.x, me.y);
  const rt = view.roundTick;
  let maxRK = 0;
  for (const k of view.roundKills || []) if (k > maxRK) maxRK = k;
  const aggro = enemies.length <= 1 || rt > 1960 || (rt > 1750 && (view.roundKills[seat] | 0) < maxRK);

  const beams = view.chargeBeams || [];

  // ---------- 破片母弹在飞：远离弹体，条件满足二次开火引爆 ----------
  if (me.shellId) {
    const th = buildThreats(view, HZ);
    const res = dangerScores(view, th, beams);
    const sh = view.shots.find(s => s.id === me.shellId);
    let det = false;
    if (sh) {
      let nearE = false;
      for (const e of enemies) if (Math.hypot(sh.x - e.x, sh.y - e.y) < 80) { nearE = true; break; }
      const dm = Math.hypot(sh.x - me.x, sh.y - me.y);
      if (nearE && dm > 120) det = true;
      else if (sh.ttl < 36 && dm > 150) det = true;
      else if (sh.ttl < 8) det = true;
    }
    let mv = 1, tn = 0;
    if (sh) {
      const away = headingTo(sh.x, sh.y, me.x * 2 - sh.x, me.y * 2 - sh.y);
      const d = hdiff(me.heading, away);
      tn = turnToward(d);
    }
    let idx = idxOf(mv, tn);
    const bi = argmin(res);
    if (res[idx] > res[bi] + 100) { idx = bi; mv = MOVES[idx][0]; tn = MOVES[idx][1]; }
    return { move: mv, turn: tn, fire: det && me.cooldown === 0 && res[idx] < 900 };
  }

  // ---------- 激光蓄力中：锁定，只能等 ----------
  if (me.laserCharge > 0) return { move: 0, turn: 0, fire: false };

  // ---------- 加特林连发：炮口跟住最近敌 ----------
  if (me.gatlingLeft > 0 && enemies.length) {
    const th = buildThreats(view, HZ);
    const res = dangerScores(view, th, beams);
    let tgt = enemies[0], bd = 1e18;
    for (const e of enemies) { const d = (e.x - me.x) ** 2 + (e.y - me.y) ** 2; if (d < bd) { bd = d; tgt = e; } }
    const want = headingTo(me.x, me.y, tgt.x, tgt.y);
    const d = hdiff(me.heading, want);
    let tn = turnToward(d);
    let mv = bd < 125 * 125 ? -1 : 0;
    let idx = idxOf(mv, tn);
    const bi = argmin(res);
    if (res[idx] > res[bi] + 30 || res[idx] > 700) { idx = bi; mv = MOVES[idx][0]; tn = MOVES[idx][1]; }
    return { move: mv, turn: tn, fire: false };
  }

  // ---------- 威胁与两层危险搜索 ----------
  const th = buildThreats(view, HZ);
  const res = dangerScores(view, th, beams);

  // ---------- 武器开火决策 ----------
  let planH = -1;
  let planLoose = false;
  let instantFire = false;
  const w = me.weapon;

  if (w === 'missile' && me.cooldown === 0 && enemies.length) {
    let tgt = enemies[0], bd = 1e18;
    for (const e of enemies) { const d = (e.x - me.x) ** 2 + (e.y - me.y) ** 2; if (d < bd) { bd = d; tgt = e; } }
    const want = snapH(me, headingTo(me.x, me.y, tgt.x, tgt.y));
    const d = hdiff(me.heading, want);
    const md = maze.distance(myCell, maze.cellAt(tgt.x, tgt.y));
    planH = want;
    instantFire = Math.abs(d) <= 300 || md >= 4 || md < 0;
  } else if (w === 'mine') {
    for (const e of enemies) {
      const d = Math.hypot(e.x - me.x, e.y - me.y);
      const md = maze.distance(myCell, maze.cellAt(e.x, e.y));
      if (d < 145 || (md >= 0 && md <= 2)) { instantFire = me.cooldown === 0; break; }
    }
  } else {
    if (me.cooldown <= 4 && enemies.length) {
      const shot = findShot(view, enemies, aggro);
      if (shot) {
        if (w === 'laser') {
          if (laserSafe(view, res)) planH = shot.h;
        } else planH = shot.h;
      }
    }
    if (w === 'frag' && planH < 0 && me.cooldown === 0 && enemies.length) {
      let tgt = enemies[0], bd = 1e18;
      for (const e of enemies) { const d = (e.x - me.x) ** 2 + (e.y - me.y) ** 2; if (d < bd) { bd = d; tgt = e; } }
      const want = headingTo(me.x, me.y, tgt.x + tgt.vx * 14, tgt.y + tgt.vy * 14);
      planH = want; planLoose = true;
    }
    if (w === null && planH < 0 && aggro && me.cooldown === 0 && me.bulletsOut < rules.maxBullets && enemies.length) {
      let tgt = enemies[0], bd = 1e18;
      for (const e of enemies) { const d = (e.x - me.x) ** 2 + (e.y - me.y) ** 2; if (d < bd) { bd = d; tgt = e; } }
      const d = Math.abs(hdiff(me.heading, headingTo(me.x, me.y, tgt.x + tgt.vx * 20, tgt.y + tgt.vy * 20)));
      if (d < 300) { planH = snapH(me, headingTo(me.x, me.y, tgt.x, tgt.y)); planLoose = true; }
    }
  }

  // ---------- 导航（含导弹锁定诱饵） ----------
  let goal = -1;
  let bait = false;
  if (enemies.length > 1) {
    for (const s of view.shots) {
      if (s.kind !== 'missile' || s.target !== seat) continue;
      let bt = null, bd = 1e18;
      for (const e of enemies) {
        const d = (e.x - s.x) * (e.x - s.x) + (e.y - s.y) * (e.y - s.y);
        if (d < bd) { bd = d; bt = e; }
      }
      if (bt) { goal = maze.cellAt(bt.x, bt.y); bait = true; }
      break;
    }
  }
  if (goal < 0) goal = chooseGoal(view, enemies, myCell, aggro, th);
  const st = steer(view, goal);
  let mv = st.mv, tn = st.tn;

  // ---------- 瞄准/开火覆盖转向 ----------
  let fire = false;
  if (planH >= 0) {
    const d = hdiff(me.heading, planH);
    tn = turnToward(d);
    if (planLoose) {
      if (Math.abs(d) <= 200 && me.cooldown === 0) fire = true;
    } else {
      if (Math.abs(d) <= 64 && me.cooldown === 0) fire = true;
    }
  }
  if (instantFire && me.cooldown === 0) fire = true;

  // ---------- 两层危险覆盖 ----------
  let idx = idxOf(mv, tn);
  const bi = argmin(res);
  if (res[idx] > res[bi] + 100 || res[idx] > 800) {
    idx = bi; mv = MOVES[idx][0]; tn = MOVES[idx][1]; fire = false;
  } else if (fire && res[idx] > 950) {
    fire = false; // 补枪位置太热，先保命
  }

  // ---------- 卡墙脱困 ----------
  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;
  if (mem.unstick > 0) { mem.unstick--; return { move: -1, turn: mem.unstickTurn, fire: false }; }
  if (mv > 0 && moved < 0.3) {
    if (++mem.stuck > 16) { mem.stuck = 0; mem.unstick = 10 + ((Math.random() * 8) | 0); mem.unstickTurn = Math.random() < 0.5 ? -1 : 1; }
  } else mem.stuck = 0;

  return { move: mv, turn: tn, fire };
}
