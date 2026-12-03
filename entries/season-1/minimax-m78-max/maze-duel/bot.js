// minimax-m78-max — v2
// v1 → v2 改动：
//   A) 自弹安全改为"把自弹作为真实危险源再跑一遍全部计划"（修掉 v1 的自爆漏洞）。
//   B) 导弹：按引擎 BFS 转向复刻导弹轨迹，既进危险集（闪避），也用于发射决策。
//   C) 道具箱争夺 + 5 种武器（加特林 / 激光 / 破片 / 导弹 / 地雷）各自的使用与安全判定。
//   D) 破片母弹到期自爆作为危险源（半径 45 的静态爆心）。
//   E) 瞄准扫描参数化（半径 / 速度 / 反弹 / 提前量），一套代码服务 4 种弹道。

export const name = 'minimax-m78-max';

const ANG = 4096, MASK = 4095, HALF = 2048;
// ---- 开关（全部为实测后固定下来的取值；见 strategy.md 的迭代记录）----
let OPT_SELF = 1;    // 开火时把自弹当真实危险源重跑计划选择（含长视野）
let OPT_CRATE = 0;   // 抢道具箱（实测为净负，默认关闭）
let OPT_WEAPON = 1;  // 使用 5 种武器（仅在捡到时生效）
let OPT_MISS = 1;    // 导弹进危险集
let OPT_TGT = 1;     // 威胁加权的目标选择
let OPT_COVER = 1;   // 掩体感知导航
let OPT_KITE = 150;  // 瞄准时与最近敌人保持的距离
let OPT_HOLD = 0;    // 1 = 在 [KITE, KITE+90] 区间原地不动
let OPT_EXPO = 25;   // 计划末位姿暴露度惩罚权重
let OPT_LATE = 1;    // 超时/击杀数意识
let OPT_BURST = 0;   // 预测敌人加特林后续连发
let OPT_INTER = 0;   // 用子弹拦截追我的导弹
const COS = new Float64Array(ANG);
const SIN = new Float64Array(ANG);
for (let k = 0; k < ANG; k++) {
  const a = (k * 2 * Math.PI) / ANG;
  COS[k] = Math.cos(a);
  SIN[k] = Math.sin(a);
}
const RAD2U = ANG / (2 * Math.PI);

// ---------------------------------------------------------------- rules ---
let rulesSet = false;
let TURN = 64, HL = 13, HW = 10, BARREL = 17, CELL = 60;
let SP_F = 2.7, SP_B = 2.2;
let B_SPEED = 4.6, B_RAD = 3.2, B_TTL = 240, B_BOUNCE = 5, MAXBUL = 5;
let MINE_RAD = 12, MINE_ARM = 75;
let LASER_RAD = 1.5, L_LEN = 480, L_BOUNCE = 4, L_CHARGE = 18;
let G_SPEED = 5.8, G_RAD = 2, G_TTL = 90, G_BOUNCE = 2, G_SPREAD = 12, G_SHOTS = 20;
let F_SPEED = 4, F_RAD = 5, F_TTL = 200, F_BOUNCE = 3, F_ARM = 10;
let MS_SPEED = 3.4, MS_RAD = 4, MS_TURN = 56, MS_STRAIGHT = 12, MS_TTL = 200;
const GATLING_FAN = [0, 0.5, -0.5, 1, -1, 0.3, -0.3, 0.8, -0.8, 0.2];

function setRules(r) {
  rulesSet = true;
  TURN = r.tankTurn; HL = r.tankLength / 2; HW = r.tankWidth / 2; BARREL = r.barrelLength; CELL = r.cell;
  SP_F = r.tankSpeed; SP_B = r.tankReverseSpeed;
  B_SPEED = r.bulletSpeed; B_RAD = r.bulletRadius; B_TTL = r.bulletLife; B_BOUNCE = r.bulletBounces;
  MAXBUL = r.maxBullets; MINE_RAD = r.mineRadius; MINE_ARM = r.mineArmTicks;
  LASER_RAD = r.laserRadius; L_LEN = r.laserLength; L_BOUNCE = r.laserBounces; L_CHARGE = r.laserChargeTicks;
  G_SPEED = r.gatlingSpeed; G_RAD = r.gatlingRadius; G_TTL = r.gatlingLife; G_BOUNCE = r.gatlingBounces; G_SPREAD = r.gatlingSpread;
  G_SHOTS = r.gatlingShots;
  F_SPEED = r.fragSpeed; F_RAD = r.fragRadius; F_TTL = r.fragLife; F_BOUNCE = r.fragBounces; F_ARM = r.fragArmTicks;
  MS_SPEED = r.missileSpeed; MS_RAD = r.missileRadius; MS_TURN = r.missileTurn; MS_STRAIGHT = r.missileStraightTicks;
  MS_TTL = r.missileLife;
}

// ----------------------------------------------------------------- maze ---
let mzRef = null, cols = 0, rows = 0, ncell = 0, wn = 0;
let WX0 = new Float64Array(128), WY0 = new Float64Array(128), WX1 = new Float64Array(128), WY1 = new Float64Array(128);
let openMask = null, deg = null, CX = null, CY = null;
let CW_OFF = null, CWL = null;
const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];

function loadMaze(m) {
  mzRef = m; cols = m.cols; rows = m.rows; ncell = cols * rows;
  const walls = m.walls;
  if (walls.length > WX0.length) {
    const cap = walls.length + 32;
    WX0 = new Float64Array(cap); WY0 = new Float64Array(cap); WX1 = new Float64Array(cap); WY1 = new Float64Array(cap);
  }
  wn = walls.length;
  for (let i = 0; i < wn; i++) { WX0[i] = walls[i][0]; WY0[i] = walls[i][1]; WX1[i] = walls[i][2]; WY1[i] = walls[i][3]; }
  openMask = new Uint8Array(ncell * 4);
  deg = new Uint8Array(ncell);
  CX = new Float64Array(ncell); CY = new Float64Array(ncell);
  const M = 30;
  const lists = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    let d = 0;
    for (let dir = 0; dir < 4; dir++) if (m.open(c, r, dir)) { openMask[i * 4 + dir] = 1; d++; }
    deg[i] = d;
    CX[i] = (c + 0.5) * CELL; CY[i] = (r + 0.5) * CELL;
    const bx0 = c * CELL - M, by0 = r * CELL - M, bx1 = (c + 1) * CELL + M, by1 = (r + 1) * CELL + M;
    const list = [];
    for (let k = 0; k < wn; k++) {
      if (WX1[k] < bx0 || WX0[k] > bx1 || WY1[k] < by0 || WY0[k] > by1) continue;
      list.push(k);
    }
    lists.push(list);
  }
  CW_OFF = new Int32Array(ncell + 1);
  let total = 0;
  for (let i = 0; i < ncell; i++) { CW_OFF[i] = total; total += lists[i].length; }
  CW_OFF[ncell] = total;
  CWL = new Int32Array(total);
  for (let i = 0; i < ncell; i++) { const l = lists[i]; const o = CW_OFF[i]; for (let k = 0; k < l.length; k++) CWL[o + k] = l[k]; }
}

// ------------------------------------------------------------- geometry ---
let HIT_T = 0, HIT_AXIS = 0, HIT_INSIDE = false;
function sweepBox(px, py, dx, dy, x0, y0, x1, y1) {
  let tx0, tx1, ty0, ty1;
  if (dx > 0) { tx0 = (x0 - px) / dx; tx1 = (x1 - px) / dx; }
  else if (dx < 0) { tx0 = (x1 - px) / dx; tx1 = (x0 - px) / dx; }
  else { if (px <= x0 || px >= x1) return false; tx0 = -Infinity; tx1 = Infinity; }
  if (dy > 0) { ty0 = (y0 - py) / dy; ty1 = (y1 - py) / dy; }
  else if (dy < 0) { ty0 = (y1 - py) / dy; ty1 = (y0 - py) / dy; }
  else { if (py <= y0 || py >= y1) return false; ty0 = -Infinity; ty1 = Infinity; }
  const tEnter = tx0 > ty0 ? tx0 : ty0;
  const tExit = tx1 < ty1 ? tx1 : ty1;
  if (tEnter >= tExit || tExit <= 0 || tEnter > 1) return false;
  if (tEnter < -1e-9) { HIT_T = 0; HIT_INSIDE = true; HIT_AXIS = tx0 > ty0 ? 1 : 2; return true; }
  HIT_T = tEnter < 0 ? 0 : tEnter;
  HIT_INSIDE = false;
  const diff = tx0 - ty0;
  HIT_AXIS = (diff < 1e-12 && diff > -1e-12) ? 3 : diff > 0 ? 1 : 2;
  return true;
}

function sweepObb(px, py, dx, dy, cx, cy, ux, uy, hl, hw, r) {
  const rx = px - cx, ry = py - cy;
  const lx = rx * ux + ry * uy, ly = -rx * uy + ry * ux;
  const ldx = dx * ux + dy * uy, ldy = -dx * uy + dy * ux;
  const ex = hl + r, ey = hw + r;
  if (!sweepBox(lx, ly, ldx, ldy, -ex, -ey, ex, ey)) return -1;
  return HIT_T;
}

function circleHitsObb(px, py, r, cx, cy, ux, uy, hl, hw) {
  const rx = px - cx, ry = py - cy;
  const lx = rx * ux + ry * uy, ly = -rx * uy + ry * ux;
  const qx = lx > hl ? lx - hl : lx < -hl ? lx + hl : 0;
  const qy = ly > hw ? ly - hw : ly < -hw ? ly + hw : 0;
  return qx * qx + qy * qy < r * r;
}

let MVX = 0, MVY = 0;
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
  const push = best + 1e-6;
  MVX = bx * push; MVY = by * push;
  return true;
}

// ------------------------------------------------- tank pose simulation ---
let tx = 0, ty = 0, th = 0;
function resolveTankWalls() {
  const ux = COS[th], uy = SIN[th];
  let c = (tx / CELL) | 0, r = (ty / CELL) | 0;
  if (c < 0) c = 0; else if (c >= cols) c = cols - 1;
  if (r < 0) r = 0; else if (r >= rows) r = rows - 1;
  const ci = r * cols + c;
  const o = CW_OFF[ci], e = CW_OFF[ci + 1];
  const reach = HL + HW;
  for (let iter = 0; iter < 4; iter++) {
    let moved = false;
    for (let k = o; k < e; k++) {
      const w = CWL[k];
      const x0 = WX0[w], y0 = WY0[w], x1 = WX1[w], y1 = WY1[w];
      if (tx + reach < x0 || tx - reach > x1 || ty + reach < y0 || ty - reach > y1) continue;
      if (obbVsRect(tx, ty, ux, uy, HL, HW, x0, y0, x1, y1)) { tx += MVX; ty += MVY; moved = true; }
    }
    if (!moved) return;
  }
}
function simTank(turnDir, moveDir) {
  if (turnDir < 0) th = (th - TURN) & MASK; else if (turnDir > 0) th = (th + TURN) & MASK;
  resolveTankWalls();
  const sp = moveDir > 0 ? SP_F : moveDir < 0 ? -SP_B : 0;
  if (sp !== 0) {
    const dx = COS[th] * sp * 0.5, dy = SIN[th] * sp * 0.5;
    tx += dx; ty += dy; resolveTankWalls();
    tx += dx; ty += dy; resolveTankWalls();
  }
}

// ------------------------------------------------- projectile simulation ---
let sx = 0, sy = 0, sh = 0, sb = 0, sr = 0;
function simShotStep(dist) {
  let remaining = dist;
  for (let bounce = 0; bounce <= 8; bounce++) {
    const dx = COS[sh] * remaining, dy = SIN[sh] * remaining;
    const minx = (dx < 0 ? sx + dx : sx) - sr, maxx = (dx < 0 ? sx : sx + dx) + sr;
    const miny = (dy < 0 ? sy + dy : sy) - sr, maxy = (dy < 0 ? sy : sy + dy) + sr;
    let bestT = 2, bestAxis = 0;
    for (let k = 0; k < wn; k++) {
      if (maxx < WX0[k] || minx > WX1[k] || maxy < WY0[k] || miny > WY1[k]) continue;
      if (sweepBox(sx, sy, dx, dy, WX0[k] - sr, WY0[k] - sr, WX1[k] + sr, WY1[k] + sr)) {
        if (HIT_INSIDE) continue;
        if (HIT_T < bestT) { bestT = HIT_T; bestAxis = HIT_AXIS; }
        else if (HIT_T === bestT && HIT_AXIS !== bestAxis) bestAxis = 3;
      }
    }
    if (bestT > 1) { sx += dx; sy += dy; return 0; }
    sx += dx * bestT; sy += dy * bestT;
    if (sb === 0) return 1;
    if (sb > 0) sb--;
    if (bestAxis === 1) { sx -= (dx > 0 ? 1e-7 : -1e-7); sh = (HALF - sh) & MASK; }
    else if (bestAxis === 2) { sy -= (dy > 0 ? 1e-7 : -1e-7); sh = (-sh) & MASK; }
    else { sx -= (dx > 0 ? 1e-7 : -1e-7); sy -= (dy > 0 ? 1e-7 : -1e-7); sh = (sh + HALF) & MASK; }
    remaining *= (1 - bestT);
    if (remaining <= 1e-9) return 0;
  }
  return 0;
}

const PB = new Float64Array(64);
let pbn = 0, pbTotal = 0;
function tracePath(x, y, h, r, bounces, maxLen) {
  let px = x, py = y, ph = h, rem = maxLen, bl = bounces, total = 0;
  PB[0] = px; PB[1] = py; pbn = 1;
  for (let iter = 0; iter < 14 && rem > 1e-9; iter++) {
    const dx = COS[ph] * rem, dy = SIN[ph] * rem;
    const minx = (dx < 0 ? px + dx : px) - r, maxx = (dx < 0 ? px : px + dx) + r;
    const miny = (dy < 0 ? py + dy : py) - r, maxy = (dy < 0 ? py : py + dy) + r;
    let bestT = 2, bestAxis = 0;
    for (let k = 0; k < wn; k++) {
      if (maxx < WX0[k] || minx > WX1[k] || maxy < WY0[k] || miny > WY1[k]) continue;
      if (sweepBox(px, py, dx, dy, WX0[k] - r, WY0[k] - r, WX1[k] + r, WY1[k] + r)) {
        if (HIT_INSIDE) continue;
        if (HIT_T < bestT) { bestT = HIT_T; bestAxis = HIT_AXIS; }
        else if (HIT_T === bestT && HIT_AXIS !== bestAxis) bestAxis = 3;
      }
    }
    if (bestT > 1) { px += dx; py += dy; PB[pbn * 2] = px; PB[pbn * 2 + 1] = py; pbn++; total += rem; break; }
    px += dx * bestT; py += dy * bestT;
    PB[pbn * 2] = px; PB[pbn * 2 + 1] = py; pbn++;
    total += rem * bestT;
    if (bl === 0) break;
    if (bl > 0) bl--;
    if (bestAxis === 1) { px -= (dx > 0 ? 1e-7 : -1e-7); ph = (HALF - ph) & MASK; }
    else if (bestAxis === 2) { py -= (dy > 0 ? 1e-7 : -1e-7); ph = (-ph) & MASK; }
    else { px -= (dx > 0 ? 1e-7 : -1e-7); py -= (dy > 0 ? 1e-7 : -1e-7); ph = (ph + HALF) & MASK; }
    rem *= (1 - bestT);
  }
  pbTotal = total;
  return pbn - 1;
}

function pathHit(cx, cy, ux, uy, hl, hw, r) {
  let acc = 0;
  for (let s = 0; s < pbn - 1; s++) {
    const x0 = PB[s * 2], y0 = PB[s * 2 + 1];
    const dx = PB[s * 2 + 2] - x0, dy = PB[s * 2 + 3] - y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len > 1e-9) {
      const t = sweepObb(x0, y0, dx, dy, cx, cy, ux, uy, hl, hw, r);
      if (t >= 0) return acc + t * len;
    }
    acc += len;
  }
  return -1;
}

// 只考虑弧长 >= minArc 的命中（激光自伤判定用）
function pathHitMin(cx, cy, ux, uy, hl, hw, r, minArc) {
  let acc = 0;
  for (let s = 0; s < pbn - 1; s++) {
    const x0 = PB[s * 2], y0 = PB[s * 2 + 1];
    const dx = PB[s * 2 + 2] - x0, dy = PB[s * 2 + 3] - y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len > 1e-9 && acc + len > minArc) {
      const lo = acc > minArc ? 0 : (minArc - acc) / len;
      const t = sweepObb(x0 + dx * lo, y0 + dy * lo, dx * (1 - lo), dy * (1 - lo), cx, cy, ux, uy, hl, hw, r);
      if (t >= 0) return acc + lo * len + t * len * (1 - lo);
    }
    acc += len;
  }
  return -1;
}

function pathMinDist(px, py, minArc) {
  let acc = 0, best = 1e9;
  for (let s = 0; s < pbn - 1; s++) {
    const x0 = PB[s * 2], y0 = PB[s * 2 + 1];
    const dx = PB[s * 2 + 2] - x0, dy = PB[s * 2 + 3] - y0;
    const len2 = dx * dx + dy * dy;
    const len = Math.sqrt(len2);
    if (len > 1e-9 && acc + len > minArc) {
      let t = ((px - x0) * dx + (py - y0) * dy) / len2;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const qx = x0 + dx * t - px, qy = y0 + dy * t - py;
      const d = Math.sqrt(qx * qx + qy * qy);
      if (d < best) best = d;
    }
    acc += len;
  }
  return best;
}

// ---------------------------------------------------------------- hazards ---
const HZ = 56;
const HZL = 130;      // 我方弹药长视野（自弹折返）
const HMAX = 200;
const HS = 44;
const HPX = new Float64Array(HS * (HMAX + 1));
const HPY = new Float64Array(HS * (HMAX + 1));
const HRAD = new Float64Array(HS);
const HOWN = new Int32Array(HS);
const HIMM = new Int32Array(HS);
const HMIN = new Int32Array(HS);
const HLIFE = new Int32Array(HS);
const HX0 = new Float64Array(HS), HY0 = new Float64Array(HS), HX1 = new Float64Array(HS), HY1 = new Float64Array(HS);
const IMM = new Int32Array(HS);
let hn = 0;

const BN = 4;
const BPTS = new Float64Array(BN * 24);
const BPN = new Int32Array(BN);
const BIN = new Int32Array(BN);
const BBLOCK = new Float64Array(BN);
let bn = 0;

function beamArc(b, cx, cy, ux, uy) {
  const base = b * 24;
  let acc = 0;
  for (let s = 0; s < BPN[b] - 1; s++) {
    const x0 = BPTS[base + s * 2], y0 = BPTS[base + s * 2 + 1];
    const dx = BPTS[base + s * 2 + 2] - x0, dy = BPTS[base + s * 2 + 3] - y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len > 1e-9) {
      const t = sweepObb(x0, y0, dx, dy, cx, cy, ux, uy, HL, HW, LASER_RAD);
      if (t >= 0) return acc + t * len;
    }
    acc += len;
  }
  return -1;
}

function fillHazard(idx, x, y, h, r, bounces, speed, arc1, lifeTicks, hz, st) {
  const base = idx * (HMAX + 1);
  const maxArc = arc1 + (hz - st) * speed;
  tracePath(x, y, h, r, bounces, maxArc);
  let minX = x, minY = y, maxX = x, maxY = y;
  HPX[base] = x; HPY[base] = y;
  let seg = 0, segAcc = 0;
  let segLen = pbn > 1 ? Math.sqrt((PB[2] - PB[0]) * (PB[2] - PB[0]) + (PB[3] - PB[1]) * (PB[3] - PB[1])) : 0;
  let life = 0;
  for (let t = 1; t <= hz; t++) {
    if (t < st) { HPX[base + t] = x; HPY[base + t] = y; continue; }
    const arc = arc1 + (t - st) * speed;
    if (t > lifeTicks || arc > pbTotal + 1e-9) {
      HPX[base + t] = HPX[base + t - 1]; HPY[base + t] = HPY[base + t - 1];
      continue;
    }
    while (seg < pbn - 2 && segAcc + segLen < arc) {
      segAcc += segLen; seg++;
      const ax = PB[seg * 2 + 2] - PB[seg * 2], ay = PB[seg * 2 + 3] - PB[seg * 2 + 1];
      segLen = Math.sqrt(ax * ax + ay * ay);
    }
    let f = segLen > 1e-9 ? (arc - segAcc) / segLen : 0;
    if (f < 0) f = 0; else if (f > 1) f = 1;
    const qx = PB[seg * 2] + (PB[seg * 2 + 2] - PB[seg * 2]) * f;
    const qy = PB[seg * 2 + 1] + (PB[seg * 2 + 3] - PB[seg * 2 + 1]) * f;
    HPX[base + t] = qx; HPY[base + t] = qy;
    if (qx < minX) minX = qx; if (qx > maxX) maxX = qx;
    if (qy < minY) minY = qy; if (qy > maxY) maxY = qy;
    life = t;
  }
  const pad = r + 24;
  HX0[idx] = minX - pad; HY0[idx] = minY - pad; HX1[idx] = maxX + pad; HY1[idx] = maxY + pad;
  return life;
}

// 导弹模拟（复刻 steerMissile + 零反弹）；record 时写入 HPX/HPY
let msLife = 0, msSelf = -1;
function simMissile(x, y, h, age, ttl, targets, nT, selfX, selfY, selfH, record, base) {
  let px = x, py = y, ph = h;
  msLife = 0; msSelf = -1;
  if (record) { HPX[base] = px; HPY[base] = py; }
  for (let t = 1; t <= MS_TTL; t++) {
    age++;
    if (age >= MS_STRAIGHT) {
      const mc = mzRef.cellAt(px, py);
      let ti = -1, bestD = 1e9, bestE = 1e9;
      for (let e = 0; e < nT; e++) {
        const en = targets[e];
        const d = mzRef.distance(mc, mzRef.cellAt(en.x, en.y));
        if (d < 0) continue;
        const ee = (en.x - px) * (en.x - px) + (en.y - py) * (en.y - py);
        if (d < bestD || (d === bestD && ee < bestE)) { bestD = d; bestE = ee; ti = e; }
      }
      if (ti >= 0) {
        const tt = targets[ti];
        const tc = mzRef.cellAt(tt.x, tt.y);
        let wx = tt.x, wy = tt.y;
        if (tc !== mc) {
          const c = mc % cols, r = (mc / cols) | 0;
          let bestNE = 1e9;
          for (let d = 0; d < 4; d++) {
            if (!openMask[mc * 4 + d]) continue;
            const nb = (r + DR[d]) * cols + c + DC[d];
            if (mzRef.distance(nb, tc) !== mzRef.distance(mc, tc) - 1) continue;
            const ccx = (c + DC[d] + 0.5) * CELL, ccy = (r + DR[d] + 0.5) * CELL;
            const ee = (ccx - tt.x) * (ccx - tt.x) + (ccy - tt.y) * (ccy - tt.y);
            if (ee < bestNE) { bestNE = ee; wx = ccx; wy = ccy; }
          }
        }
        const want = headingTo(wx - px, wy - py);
        const diff = ((want - ph + HALF) & MASK) - HALF;
        const turn = diff > MS_TURN ? MS_TURN : diff < -MS_TURN ? -MS_TURN : diff;
        ph = (ph + turn) & MASK;
      }
    }
    const x0 = px, y0 = py;
    sx = px; sy = py; sh = ph; sb = 0; sr = MS_RAD;
    const spent = simShotStep(MS_SPEED);
    px = sx; py = sy; ph = sh;
    if (record && t <= HZ) { HPX[base + t] = px; HPY[base + t] = py; }
    msLife = t;
    let hit = -1;
    for (let e = 0; e < nT; e++) {
      const en = targets[e];
      if (sweepObb(x0, y0, px - x0, py - y0, en.x, en.y, COS[en.heading], SIN[en.heading], HL, HW, MS_RAD) >= 0) { hit = e; break; }
    }
    if (hit >= 0) {
      if (record) for (let u = t + 1; u <= HZ; u++) { HPX[base + u] = px; HPY[base + u] = py; }
      return t;
    }
    if (selfH >= 0 && t >= 4) {
      if (sweepObb(x0, y0, px - x0, py - y0, selfX, selfY, COS[selfH], SIN[selfH], HL, HW, MS_RAD) >= 0) msSelf = t;
    }
    if (spent || age >= ttl) {
      if (record) for (let u = t + 1; u <= HZ; u++) { HPX[base + u] = px; HPY[base + u] = py; }
      return -1;
    }
  }
  if (record) for (let u = msLife + 1; u <= HZ; u++) { HPX[base + u] = px; HPY[base + u] = py; }
  return -1;
}

// ----------------------------------------------------------------- plans ---
const NPL = 16;
const pTurn = new Int32Array(NPL), pMove = new Int32Array(NPL), pHold = new Int32Array(NPL), pAfter = new Int32Array(NPL);
pTurn[1] = -1; pHold[1] = 6; pAfter[1] = 1;
pTurn[2] = 1; pHold[2] = 6; pAfter[2] = 1;
pTurn[3] = -1; pHold[3] = 12; pAfter[3] = 1;
pTurn[4] = 1; pHold[4] = 12; pAfter[4] = 1;
pTurn[5] = -1; pMove[5] = 1; pHold[5] = 8; pAfter[5] = 1;
pTurn[6] = 1; pMove[6] = 1; pHold[6] = 8; pAfter[6] = 1;
pTurn[7] = -1; pMove[7] = 1; pHold[7] = 16; pAfter[7] = 1;
pTurn[8] = 1; pMove[8] = 1; pHold[8] = 16; pAfter[8] = 1;
pMove[9] = -1; pHold[9] = HZ; pAfter[9] = -1;
pMove[10] = 1; pHold[10] = HZ; pAfter[10] = 1;
pHold[11] = HZ; pAfter[11] = 0;
pTurn[12] = -1; pHold[12] = 4; pAfter[12] = -1;
pTurn[13] = 1; pHold[13] = 4; pAfter[13] = -1;
// 原地转 90° 再走：走廊里最干净的横向脱离
pTurn[14] = -1; pHold[14] = 16; pAfter[14] = 1;
pTurn[15] = 1; pHold[15] = 16; pAfter[15] = 1;

const RPX = new Float64Array(HMAX + 1);
const RPY = new Float64Array(HMAX + 1);
const RH = new Int32Array(HMAX + 1);
const FPX = new Float64Array(NPL), FPY = new Float64Array(NPL);
const pDeath = new Int32Array(NPL);
let wantH = 0, wantMove = 1, intentTurn = 0, intentMove = 0;
let curSeat = 0;
let longThreats = 0;

function policyStep() {
  const diff = ((wantH - th + HALF) & MASK) - HALF;
  const turn = diff > 32 ? 1 : diff < -32 ? -1 : 0;
  let move = 0;
  if (wantMove > 0) { if (diff > -400 && diff < 400) move = 1; }
  else if (wantMove < 0) move = -1;
  simTank(turn, move);
}

// only >= 0 时只检测该危险源（自弹长视野检查用）
function rolloutDeath(hz, only) {
  for (let s = 0; s < hn; s++) IMM[s] = HIMM[s];
  for (let t = 1; t <= hz; t++) {
    const px = RPX[t], py = RPY[t], ph = RH[t];
    const ux = COS[ph], uy = SIN[ph];
    const ppx = RPX[t - 1], ppy = RPY[t - 1], pph = RH[t - 1];
    const pux = COS[pph], puy = SIN[pph];
    for (let s = 0; s < hn; s++) {
      if (only >= 0 && s !== only) continue;
      if (px < HX0[s] || px > HX1[s] || py < HY0[s] || py > HY1[s]) continue;
      const base = s * (HMAX + 1);
      const x0 = HPX[base + t - 1], y0 = HPY[base + t - 1];
      const x1 = HPX[base + t], y1 = HPY[base + t];
      if (HOWN[s] === curSeat && IMM[s]) {
        if (circleHitsObb(x0, y0, HRAD[s] + SP_F + 0.5, ppx, ppy, pux, puy, HL, HW)) continue;
        IMM[s] = 0;
      }
      if (t < HMIN[s] || t > HLIFE[s]) continue;
      const dx = x1 - x0, dy = y1 - y0;
      if (dx === 0 && dy === 0) {
        if (circleHitsObb(x1, y1, HRAD[s], px, py, ux, uy, HL, HW)) return t;
      } else if (sweepObb(x0, y0, dx, dy, px, py, ux, uy, HL, HW, HRAD[s]) >= 0) return t;
    }
    if (only >= 0) continue;
    for (let b = 0; b < bn; b++) {
      if (BIN[b] !== t) continue;
      const a = beamArc(b, px, py, ux, uy);
      if (a >= 0 && a < BBLOCK[b]) return t;
    }
  }
  return hz + 1;
}

function rolloutPlan(p, mx, my, mh, hz) {
  tx = mx; ty = my; th = mh;
  RPX[0] = mx; RPY[0] = my; RH[0] = mh;
  if (p === 0) {
    simTank(intentTurn, intentMove);
    RPX[1] = tx; RPY[1] = ty; RH[1] = th;
    for (let t = 2; t <= hz; t++) {
      const ax = tx, ay = ty, ah = th;
      policyStep();
      RPX[t] = tx; RPY[t] = ty; RH[t] = th;
      if (tx === ax && ty === ay && th === ah) {
        for (let u = t + 1; u <= hz; u++) { RPX[u] = tx; RPY[u] = ty; RH[u] = th; }
        break;
      }
    }
  } else {
    const hold = pHold[p], pt = pTurn[p], pm = pMove[p], pa = pAfter[p];
    for (let t = 1; t <= hz; t++) {
      const ax = tx, ay = ty, ah = th;
      if (t <= hold) simTank(pt, pm); else simTank(0, pa);
      RPX[t] = tx; RPY[t] = ty; RH[t] = th;
      if (t > hold && tx === ax && ty === ay && th === ah) {
        for (let u = t + 1; u <= hz; u++) { RPX[u] = tx; RPY[u] = ty; RH[u] = th; }
        break;
      }
    }
  }
  FPX[p] = tx; FPY[p] = ty;
  return rolloutDeath(hz, -1);
}

// 计划选择：返回最佳计划编号（pDeath/FPX/FPY 已填充）
// longThreats > 0 时把我方弹药的折返也纳入（视野 HZL），否则只看 HZ
function selectPlan(mx, my, mh, nPlans, unstuck, expoW, enemies, nEnemy) {
  const hz = longThreats > 0 ? HZL : HZ;
  let bestP = 0, bestS = -1e9;
  for (let p = 0; p < nPlans; p++) {
    const death = rolloutPlan(p, mx, my, mh, hz);
    pDeath[p] = death;
    // 存活压倒一切：任何存活计划都必须高于任何会死的计划（否则"晚点死"会赢过"活下来"）
    let s = death > hz ? 100000 : death * 20;
    if (p === 0) s += 40;
    else {
      const ft = pTurn[p], fm = pMove[p];
      s -= Math.abs(ft - intentTurn) * 6 + Math.abs(fm - intentMove) * 6;
      if (unstuck) { if (ft === mem.unstuckTurn) s += 25; if (fm === -1) s += 15; }
    }
    if (expoW > 0) {
      let ex = 0;
      for (let e = 0; e < nEnemy; e++) if (clearLine(enemies[e].x, enemies[e].y, FPX[p], FPY[p])) ex++;
      s -= ex * expoW;
    }
    if (s > bestS) { bestS = s; bestP = p; }
  }
  return bestP;
}

// 原地不动（激光蓄力期间）的存活拍数
function staticDeath(px, py, ph) {
  for (let t = 0; t <= HZ; t++) { RPX[t] = px; RPY[t] = py; RH[t] = ph; }
  return rolloutDeath(HZ, -1);
}

// --------------------------------------------------------------- aiming ---
let evArc = -1, evTick = 0, evQ = 0, evSeat = -1;
function evalPathVsEnemies(enemies, nEnemy, tgtSeat, r, speed, leadFixed, arcW) {
  evArc = -1; evQ = 0; evSeat = -1; evTick = 0;
  let best = -1e9;
  for (let e = 0; e < nEnemy; e++) {
    const en = enemies[e];
    const ux = COS[en.heading], uy = SIN[en.heading];
    const hl = en.mr ? en.mr : HL, hw = en.mr ? en.mr : HW;
    const a0 = pathHit(en.x, en.y, ux, uy, hl, hw, r + 9);
    if (a0 < 0) continue;
    let arc = a0, q = 0.45, ok = true;
    for (let it = 0; it < 2; it++) {
      const t = leadFixed >= 0 ? leadFixed : (arc <= BARREL ? 0 : (arc - BARREL) / speed);
      const a1 = pathHit(en.x + en.vx * t, en.y + en.vy * t, ux, uy, hl, hw, r + 1.5);
      if (a1 < 0) { ok = false; break; }
      arc = a1; q = 1;
    }
    if (!ok) { arc = a0; q = 0.45; }
    const tick = leadFixed >= 0 ? leadFixed : (arc <= BARREL ? 0 : (arc - BARREL) / speed);
    let score = q * 100 - tick * 1.6 - arc * arcW;
    if (en.seat === tgtSeat) score += 6;
    if (en.mr) score += 30;   // 拦截导弹优先级最高
    if (score > best) { best = score; evArc = arc; evTick = tick; evQ = q; evSeat = en.seat; }
  }
  return best;
}

let aimH = 0, aimScore = -1e9;
function aimScan(me, enemies, nEnemy, tgtSeat, r, speed, bounces, maxLen, leadFixed, arcW) {
  aimScore = -1e9;
  const off = me.heading % TURN;
  for (let k = 0; k < 64; k++) {
    const h = (off + k * TURN) & MASK;
    tracePath(me.x, me.y, h, r, bounces, maxLen);
    const sc = evalPathVsEnemies(enemies, nEnemy, tgtSeat, r, speed, leadFixed, arcW);
    if (sc <= -1e8) continue;
    const dh = ((h - me.heading + HALF) & MASK) - HALF;
    const total = sc - (Math.abs(dh) / TURN) * 1.5;
    if (total > aimScore) { aimScore = total; aimH = h; }
  }
}

// --------------------------------------------------------------- memory ---
let mem = null;
function initMem(seat) {
  mem = { seat, round: -1, stuck: 0, unstuck: 0, unstuckTurn: 1, lastX: 0, lastY: 0, lastRT: -1,
    weapon: null, weaponTick: 0 };
}
export function reset(info) {
  if (info && info.rules) setRules(info.rules);
  initMem(info ? info.seat : 0);
}

function headingTo(dx, dy) {
  const h = Math.round(Math.atan2(dy, dx) * RAD2U);
  return ((h % ANG) + ANG) & MASK;
}

// 从 (fx,fy) 到 (tx,ty) 是否有 0 反弹的直射视线（会覆盖 PB/pbn）
function clearLine(fx, fy, tx, ty) {
  const dx = tx - fx, dy = ty - fy;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist < 2) return true;
  tracePath(fx, fy, headingTo(dx, dy), B_RAD, 0, dist);
  return pbTotal >= dist - 2;
}

const FIRE_TH = 25;
const mTargets = [];

// ------------------------------------------------------------------ act ---
export function act(view, seat) {
  const me = view.me;
  if (!me || !me.alive) return 0;
  if (!rulesSet) setRules(view.rules);
  if (!mem) initMem(seat);
  if (view.maze !== mzRef) loadMaze(view.maze);
  if (view.round !== mem.round || view.roundTick < mem.lastRT) {
    mem.round = view.round; mem.stuck = 0; mem.unstuck = 0; mem.lastX = me.x; mem.lastY = me.y;
  }
  mem.lastRT = view.roundTick;
  if (me.laserCharge > 0) return 0;
  curSeat = seat;

  const enemies = [];
  for (let i = 0; i < view.tanks.length; i++) {
    const t = view.tanks[i];
    if (t.alive && t.seat !== seat) enemies.push(t);
  }
  const nEnemy = enemies.length;
  const myCell = mzRef.cellAt(me.x, me.y);

  // 瞄准目标 = 敌人 + 正在追我的导弹（用子弹打爆）
  const aimTargets = enemies.slice();
  if (OPT_INTER) {
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i];
      if (s.kind !== 'missile' || s.owner === seat) continue;
      if (s.target !== seat) continue;
      const ddx = s.x - me.x, ddy = s.y - me.y;
      if (ddx * ddx + ddy * ddy > 200 * 200) continue;
      aimTargets.push({x: s.x, y: s.y, vx: s.vx, vy: s.vy, heading: s.heading, seat: -1, mr: MS_RAD});
    }
  }
  const nAim = aimTargets.length;

  let tgt = null, tgtD = 1e9;
  if (OPT_TGT) {
    let best = -1e9;
    for (let e = 0; e < nEnemy; e++) {
      const en = enemies[e];
      const d = mzRef.distance(myCell, mzRef.cellAt(en.x, en.y));
      const dd = d < 0 ? 99 : d;
      let s = -dd * 10;
      if (clearLine(en.x, en.y, me.x, me.y)) s -= 8;
      if (view.roundKills[en.seat] > view.roundKills[seat]) s += 5;
      s -= (Math.abs(en.x - me.x) + Math.abs(en.y - me.y)) * 0.01;
      if (s > best) { best = s; tgt = en; tgtD = dd; }
    }
  } else {
    for (let e = 0; e < nEnemy; e++) {
      const d = mzRef.distance(myCell, mzRef.cellAt(enemies[e].x, enemies[e].y));
      const dd = d < 0 ? 99 : d;
      if (dd < tgtD) { tgtD = dd; tgt = enemies[e]; }
    }
  }
  const tgtSeat = tgt ? tgt.seat : -1;
  const w = me.weapon;
  const useW = OPT_WEAPON ? w : null;
  if (w !== mem.weapon) { mem.weapon = w; mem.weaponTick = view.tick; }
  const patience = view.tick - mem.weaponTick;
  const relaxed = patience > 90;

  // ---- 超时 / 击杀数意识 ----
  let mode = 0;
  if (OPT_LATE) {
    let alive = 0, lead = true;
    const myK = view.roundKills[seat];
    for (let i = 0; i < view.tanks.length; i++) {
      const t = view.tanks[i];
      if (!t.alive) continue;
      alive++;
      if (t.seat !== seat && view.roundKills[t.seat] >= myK) lead = false;
    }
    if (view.roundTick > 1800 && alive > 1) mode = lead ? 1 : 2;
  }
  const fireTh = FIRE_TH + (mode === 1 ? 25 : mode === 2 ? -12 : 0);
  const expoW = OPT_EXPO * (mode === 1 ? 2 : mode === 2 ? 0.5 : 1);

  // ---- 危险集 ----
  hn = 0; bn = 0;
  let threats = 0;
  longThreats = 0;
  const shots = view.shots;
  let fragShell = null;
  // 先放我方弹药（自弹折返是最容易自爆的来源，必须优先入集）
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < shots.length && hn < HS; i++) {
      const s = shots[i];
      if (s.kind === 'missile') continue;
      if ((s.owner === seat) !== (pass === 0)) continue;
      if (s.kind === 'frag' && s.owner === seat && s.id === me.shellId) fragShell = s;
      const mine = s.owner === seat;
      // 我方弹药按长视野填充（自弹可能 100+ 拍后才折返）
      const life = fillHazard(hn, s.x, s.y, s.heading, s.radius, s.bouncesLeft < 0 ? 99 : s.bouncesLeft,
        s.speed, s.speed, s.ttl < HMAX ? s.ttl : HMAX, mine ? HMAX : HZ, 1);
      HRAD[hn] = s.radius; HOWN[hn] = s.owner; HIMM[hn] = (mine && s.ownerSafe) ? 1 : 0;
      HMIN[hn] = 1; HLIFE[hn] = life;
      if (!mine || !s.ownerSafe) threats++;
      if (mine) {
        // 只有当弹道可能回到我方附近时才值得开长视野
        tracePath(s.x, s.y, s.heading, s.radius, s.bouncesLeft < 0 ? 99 : s.bouncesLeft, HMAX * s.speed);
        if (pathMinDist(me.x, me.y, 30) < 60) longThreats++;
      }
      hn++;
      // 母弹：既可能到期自爆，也可能被主人随时引爆 → 全程按"半径 70 的移动爆心"处理
      if (s.kind === 'frag' && hn < HS) {
        const life2 = fillHazard(hn, s.x, s.y, s.heading, s.radius, s.bouncesLeft < 0 ? 99 : s.bouncesLeft,
          s.speed, s.speed, s.ttl < HZ ? s.ttl : HZ, HZ, 1);
        HRAD[hn] = 70; HOWN[hn] = -1; HIMM[hn] = 0;
        HMIN[hn] = 1; HLIFE[hn] = life2;
        threats++;
        hn++;
      }
    }
  }
  for (let i = 0; i < shots.length && hn < HS; i++) {
    const s = shots[i];
    if (s.kind !== 'missile') continue;
    if (!OPT_MISS) continue;
    mTargets.length = 0;
    for (let k = 0; k < view.tanks.length; k++) {
      const t = view.tanks[k];
      if (t.alive && t.seat !== s.owner) mTargets.push(t);
    }
    const base = hn * (HMAX + 1);
    simMissile(s.x, s.y, s.heading, s.age, s.ttl, mTargets, mTargets.length, 0, 0, -1, true, base);
    HRAD[hn] = MS_RAD; HOWN[hn] = s.owner; HIMM[hn] = (s.owner === seat && s.ownerSafe) ? 1 : 0;
    HMIN[hn] = 1; HLIFE[hn] = msLife > HZ ? HZ : msLife;
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    for (let t = 0; t <= HLIFE[hn]; t++) {
      const qx = HPX[base + t], qy = HPY[base + t];
      if (qx < minX) minX = qx; if (qx > maxX) maxX = qx;
      if (qy < minY) minY = qy; if (qy > maxY) maxY = qy;
    }
    HX0[hn] = minX - 30; HY0[hn] = minY - 30; HX1[hn] = maxX + 30; HY1[hn] = maxY + 30;
    threats++;
    hn++;
  }
  for (let e = 0; e < nEnemy && hn < HS; e++) {
    const en = enemies[e];
    const ddx = en.x - me.x, ddy = en.y - me.y;
    if (ddx * ddx + ddy * ddy > 110 * 110) continue;
    const ux = COS[en.heading], uy = SIN[en.heading];
    if (ddx * ux + ddy * uy < 0) continue;
    const life = fillHazard(hn, en.x, en.y, en.heading, B_RAD, B_BOUNCE, B_SPEED, BARREL, HZ, HZ, 1);
    HRAD[hn] = B_RAD; HOWN[hn] = -1; HIMM[hn] = 0; HMIN[hn] = 1; HLIFE[hn] = life;
    threats++;
    hn++;
  }
  // 敌人正在连射加特林：预测后续 4 发（每 3 拍一发，扇形偏移可精确复现）
  if (OPT_BURST) {
    for (let e = 0; e < nEnemy && hn < HS - 4; e++) {
      const en = enemies[e];
      if (!(en.gatlingLeft > 0)) continue;
      const ddx = en.x - me.x, ddy = en.y - me.y;
      if (ddx * ddx + ddy * ddy > 260 * 260) continue;
      for (let k = 0; k < 4; k++) {
        const st = 1 + 3 * k;
        const idx = G_SHOTS - en.gatlingLeft + k;
        const hh = (en.heading + Math.round(GATLING_FAN[idx % 10] * G_SPREAD)) & MASK;
        const life = fillHazard(hn, en.x, en.y, hh, G_RAD, G_BOUNCE, G_SPEED, BARREL, G_TTL, HZ, st);
        HRAD[hn] = G_RAD; HOWN[hn] = -1; HIMM[hn] = 0; HMIN[hn] = st; HLIFE[hn] = life;
        threats++;
        hn++;
      }
    }
  }
  const mines = view.mines;
  for (let i = 0; i < mines.length && hn < HS; i++) {
    const m = mines[i];
    if (m.armIn > HZ) continue;
    const ddx = m.x - me.x, ddy = m.y - me.y;
    if (ddx * ddx + ddy * ddy > 160 * 160) continue;
    const base = hn * (HMAX + 1);
    for (let t = 0; t <= HZ; t++) { HPX[base + t] = m.x; HPY[base + t] = m.y; }
    HRAD[hn] = m.radius; HOWN[hn] = m.owner; HIMM[hn] = (m.owner === seat && m.ownerSafe) ? 1 : 0;
    HMIN[hn] = m.armIn < 1 ? 1 : m.armIn; HLIFE[hn] = HZ;
    HX0[hn] = m.x - m.radius - 24; HY0[hn] = m.y - m.radius - 24;
    HX1[hn] = m.x + m.radius + 24; HY1[hn] = m.y + m.radius + 24;
    threats++;
    hn++;
  }
  const beams = view.chargeBeams;
  for (let i = 0; i < beams.length && bn < BN; i++) {
    const b = beams[i];
    if (b.fireIn < 1 || b.fireIn > HZ) continue;
    const pts = b.points;
    const n = pts.length >> 1;
    if (n < 2 || n > 12) continue;
    const base = bn * 24;
    for (let k = 0; k < pts.length; k++) BPTS[base + k] = pts[k];
    BPN[bn] = n; BIN[bn] = b.fireIn;
    let block = 1e9;
    for (let k = 0; k < view.tanks.length; k++) {
      const t = view.tanks[k];
      if (!t.alive || t.seat === b.owner) continue;
      const a = beamArc(bn, t.x, t.y, COS[t.heading], SIN[t.heading]);
      if (a >= 0 && a < block) block = a;
    }
    BBLOCK[bn] = block;
    bn++;
    threats++;
  }

  // ---- 道具箱 ----
  let crateCell = -1, crateD = 1e9;
  if ((w === null || w === 'mine') && me.gatlingLeft === 0 && !me.shellId && OPT_CRATE) {
    for (let i = 0; i < view.crates.length; i++) {
      const c = view.crates[i];
      if (c.weapon === 'mine') continue;   // 地雷会长时间占用武器槽，不主动去拿
      const d = mzRef.distance(myCell, c.cell);
      if (d >= 0 && d < crateD) { crateD = d; crateCell = c.cell; }
    }
  }
  const wantCrate = crateCell >= 0 && crateD <= 6 && (crateD <= tgtD + 3 || crateD <= 3);

  // ---- 导航 ----
  let navH = me.heading;
  const navCell = wantCrate ? crateCell : (tgt ? mzRef.cellAt(tgt.x, tgt.y) : -1);
  if (navCell >= 0) {
    if (navCell === myCell) {
      if (wantCrate) navH = headingTo(CX[navCell] - me.x, CY[navCell] - me.y);
      else navH = headingTo(tgt.x - me.x, tgt.y - me.y);
    } else {
      let best = -1, bd = 1e9;
      const c = myCell % cols, r = (myCell / cols) | 0;
      if (OPT_COVER) {
        let bestSc = -1e9;
        for (let d = 0; d < 4; d++) {
          if (!openMask[myCell * 4 + d]) continue;
          const nb = (r + DR[d]) * cols + c + DC[d];
          const dd = mzRef.distance(nb, navCell);
          if (dd < 0) continue;
          let sc = -dd * 10;
          if (deg[nb] === 1) sc -= 14; else if (deg[nb] >= 3) sc += 3;
          let ex = 0;
          for (let e = 0; e < nEnemy; e++) if (clearLine(enemies[e].x, enemies[e].y, CX[nb], CY[nb])) ex++;
          sc -= ex * 6;
          if (sc > bestSc) { bestSc = sc; best = nb; }
        }
      } else {
        for (let d = 0; d < 4; d++) {
          if (!openMask[myCell * 4 + d]) continue;
          const nb = (r + DR[d]) * cols + c + DC[d];
          let dd = mzRef.distance(nb, navCell);
          if (dd < 0) continue;
          if (deg[nb] === 1) dd += 0.5;
          if (dd < bd) { bd = dd; best = nb; }
        }
      }
      if (best >= 0) navH = headingTo(CX[best] - me.x, CY[best] - me.y);
      else if (tgt) navH = headingTo(tgt.x - me.x, tgt.y - me.y);
    }
  }
  let near = 1e9;
  for (let e = 0; e < nEnemy; e++) {
    const d = Math.abs(enemies[e].x - me.x) + Math.abs(enemies[e].y - me.y);
    if (d < near) near = d;
  }

  // ---- 瞄准参数（按当前武器）----
  let aR = B_RAD, aSpeed = B_SPEED, aBounce = B_BOUNCE, aLen = 360, aLead = -1, aArcW = 0;
  if (useW === 'gatling') { aR = G_RAD; aSpeed = G_SPEED; aBounce = G_BOUNCE; aLen = 320; }
  else if (useW === 'frag') { aR = F_RAD; aSpeed = F_SPEED; aBounce = F_BOUNCE; aLen = 300; }
  else if (useW === 'laser') { aR = LASER_RAD; aSpeed = 0; aBounce = L_BOUNCE; aLen = L_LEN; aLead = L_CHARGE; aArcW = 0.08; }
  else if (useW === 'missile' || useW === 'mine') { aLen = 0; }

  aimScore = -1e9; aimH = me.heading;
  if (aLen > 0) aimScan(me, aimTargets, nAim, tgtSeat, aR, aSpeed, aBounce, aLen, aLead, aArcW);

  // ---- 三个可达朝向的射击质量 ----
  let bestShotTurn = 0, bestShotQ = -1e9;
  const gunReady = me.cooldown === 0 && me.gatlingLeft === 0 && !me.shellId;
  if (gunReady && aLen > 0) {
    for (let turn = -1; turn <= 1; turn++) {
      tx = me.x; ty = me.y; th = me.heading;
      simTank(turn, 0);
      tracePath(tx, ty, th, aR, aBounce, aLen);
      const q = evalPathVsEnemies(aimTargets, nAim, tgtSeat, aR, aSpeed, aLead, aArcW);
      if (q > bestShotQ) { bestShotQ = q; bestShotTurn = turn; }
    }
  }
  if (gunReady && bestShotQ > fireTh) {
    intentTurn = bestShotTurn;
    wantH = (me.heading + bestShotTurn * TURN) & MASK;
    if (mode === 1) wantMove = -1;
    else if (mode === 2) wantMove = 1;
    else if (near < OPT_KITE) wantMove = -1;
    else if (OPT_HOLD && near <= OPT_KITE + 90) wantMove = 0;
    else wantMove = 1;
    intentMove = wantMove;
  } else if (aimScore > 20) {
    wantH = aimH;
    wantMove = near < OPT_KITE ? -1 : 1;
    const idiff = ((wantH - me.heading + HALF) & MASK) - HALF;
    intentTurn = idiff > 32 ? 1 : idiff < -32 ? -1 : 0;
    intentMove = wantMove > 0 ? ((idiff > -400 && idiff < 400) ? 1 : 0) : -1;
  } else {
    wantH = navH;
    wantMove = 1;
    const idiff = ((wantH - me.heading + HALF) & MASK) - HALF;
    intentTurn = idiff > 32 ? 1 : idiff < -32 ? -1 : 0;
    intentMove = (idiff > -400 && idiff < 400) ? 1 : 0;
  }

  // ---- 卡死处理 ----
  const moved = Math.abs(me.x - mem.lastX) + Math.abs(me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;
  if (moved < 0.2) mem.stuck++; else if (mem.stuck > 0) mem.stuck--;
  if (mem.unstuck > 0) mem.unstuck--;
  if (mem.stuck > 14) { mem.stuck = 0; mem.unstuck = 12; mem.unstuckTurn = -mem.unstuckTurn; }
  const unstuck = mem.unstuck > 0;

  // ---- 计划评估 ----
  // 危险源很多时只评估最关键的计划，控制单步耗时
  const nPlans = threats > 0 ? (hn > 22 ? 8 : NPL) : 1;
  let bestP = selectPlan(me.x, me.y, me.heading, nPlans, unstuck, expoW, enemies, nEnemy);
  let chTurn = bestP === 0 ? intentTurn : pTurn[bestP];
  let chMove = bestP === 0 ? intentMove : pMove[bestP];
  let chDeath = pDeath[bestP];

  // ---- 开火 / 用武器 ----
  let fire = false;
  if (chDeath > 5) {
    rolloutPlan(bestP, me.x, me.y, me.heading, HZ);
    const fx = RPX[1], fy = RPY[1], fh = RH[1];
    if (useW === null && gunReady && me.bulletsOut < MAXBUL) {
      tracePath(fx, fy, fh, B_RAD, B_BOUNCE, 360);
      const sc = evalPathVsEnemies(aimTargets, nAim, tgtSeat, B_RAD, B_SPEED, -1, 0);
      if (sc > fireTh && evQ > 0.4 && OPT_SELF) {
        // 把自弹当真实危险源（长视野），并把意图改成该朝向，重跑计划选择：
        // 只有"带着这发子弹也能活下来"的那个计划才允许开火。
        const oTurn = intentTurn, oMove = intentMove, oWantH = wantH, oWantMove = wantMove;
        const oLong = longThreats;
        intentTurn = chTurn;
        wantH = fh;
        const idx = hn;
        const life = fillHazard(idx, fx, fy, fh, B_RAD, B_BOUNCE, B_SPEED, BARREL, B_TTL, HMAX, 1);
        HRAD[idx] = B_RAD; HOWN[idx] = seat; HIMM[idx] = 1; HMIN[idx] = 1; HLIFE[idx] = life;
        hn++;
        longThreats++;
        const p2 = selectPlan(me.x, me.y, me.heading, hn > 22 ? 8 : NPL, unstuck, expoW, enemies, nEnemy);
        hn--;
        longThreats = oLong;
        intentTurn = oTurn; intentMove = oMove; wantH = oWantH; wantMove = oWantMove;
        const hz2 = HZL;
        if (pDeath[p2] > hz2 && (p2 === 0 ? intentTurn : pTurn[p2]) === chTurn) {
          bestP = p2;
          chTurn = p2 === 0 ? intentTurn : pTurn[p2];
          chMove = p2 === 0 ? intentMove : pMove[p2];
          chDeath = pDeath[p2];
          fire = true;
        }
      } else if (sc > fireTh && evQ > 0.4) {
        tracePath(fx, fy, fh, B_RAD, B_BOUNCE, B_TTL * B_SPEED);
        if (pathMinDist(fx, fy, 40) >= 20 || deg[myCell] >= 2) fire = true;
      }
    } else if (useW === 'gatling' && gunReady) {
      tracePath(fx, fy, fh, G_RAD, G_BOUNCE, 320);
      const sc = evalPathVsEnemies(aimTargets, nAim, tgtSeat, G_RAD, G_SPEED, -1, 0);
      if (sc > fireTh && evQ > 0.4 && near >= 45 && deg[myCell] >= 2) {
        let ok = true;
        for (let k = 0; k < 10 && ok; k++) {
          const hh = (fh + Math.round(GATLING_FAN[k] * G_SPREAD)) & MASK;
          tracePath(fx, fy, hh, G_RAD, G_BOUNCE, G_TTL * G_SPEED);
          if (pathHitMin(fx, fy, COS[fh], SIN[fh], HL, HW, G_RAD + 12, 21) >= 0) ok = false;
        }
        if (ok) fire = true;
      }
    } else if (useW === 'laser' && gunReady) {
      tracePath(fx, fy, fh, LASER_RAD, L_BOUNCE, L_LEN);
      const sc = evalPathVsEnemies(aimTargets, nAim, tgtSeat, LASER_RAD, 0, L_CHARGE, 0.08);
      if (sc > -1e8 && (evQ > 0.4 || relaxed)) {
        const am = pathHitMin(fx, fy, COS[fh], SIN[fh], HL, HW, LASER_RAD, 21);
        if (!(am >= 0 && am < evArc)) {
          if (staticDeath(fx, fy, fh) > L_CHARGE) fire = true;
        }
      }
    } else if (useW === 'frag' && gunReady) {
      tracePath(fx, fy, fh, F_RAD, F_BOUNCE, 300);
      const sc = evalPathVsEnemies(aimTargets, nAim, tgtSeat, F_RAD, F_SPEED, -1, 0);
      if (sc > fireTh && evQ > 0.4 && near >= 60) {
        const back = pathMinDist(fx, fy, 40);
        if (back >= 60) fire = true;
      }
    } else if (useW === 'missile' && gunReady) {
      const hitT = simMissile(fx, fy, fh, 0, MS_TTL, enemies, nEnemy, fx, fy, fh, false, 0);
      if (hitT > 0 && msSelf < 0 && near >= 40) fire = true;
    } else if (useW === 'mine' && gunReady && me.charges > 0) {
      let mineNear = false;
      for (let i = 0; i < mines.length; i++) {
        const ddx = mines[i].x - me.x, ddy = mines[i].y - me.y;
        if (ddx * ddx + ddy * ddy < 30 * 30) { mineNear = true; break; }
      }
      if (!mineNear && near > 90 && (deg[myCell] <= 2 || relaxed)) fire = true;
    }
  }
  // 破片母弹引爆
  if (OPT_WEAPON && me.shellId && fragShell && fragShell.age >= F_ARM) {
    const ddx = fragShell.x - me.x, ddy = fragShell.y - me.y;
    const dMe2 = ddx * ddx + ddy * ddy;
    let dEn2 = 1e9;
    for (let e = 0; e < nEnemy; e++) {
      const qx = enemies[e].x - fragShell.x, qy = enemies[e].y - fragShell.y;
      const d2 = qx * qx + qy * qy;
      if (d2 < dEn2) dEn2 = d2;
    }
    if (dMe2 >= 90 * 90 && (dEn2 <= 60 * 60 || fragShell.ttl <= 3)) fire = true;
  }

  let mask = 0;
  if (chMove > 0) mask |= 1; else if (chMove < 0) mask |= 2;
  if (chTurn < 0) mask |= 4; else if (chTurn > 0) mask |= 8;
  if (fire) mask |= 16;
  return mask;
}
