// swe2-flash — 迷宫坦克动荡（maze-tanks-1.3.0/ffa）参赛 bot
// V2.1 假设：修复原地打转（steer 恒位移）+ 破片弹道安全引爆（fragSafe 16 向弹片路径模拟）
// + 加特林连发期保持机动 + 收紧弹距防饱和自杀 + 闪避迟滞防抖。
// 只用 view 公开字段；Math.random 已由引擎按席位确定性播种。
export const name = 'swe2-flash';

const U = (Math.PI * 2) / 4096;
const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
const BV = 4.6;          // 普通弹速 u/tick
const ENGAGE = 480;      // 进入交战距离（像素）
const HITR = 19;         // 射线命中半径
const RC = { t: 0, ax: 0 };
const DANGER_LEAD = 42;  // 威胁提前量（tick）

let mem = null;

export function reset(info) {
  mem = {
    seat: info.seat | 0, round: -1, sub: -1, stuck: 0,
    lx: 0, ly: 0, wt: 0, wg: -1, wc: 0,
    paths: {}, dodgeOn: 0, fs: null, holdT: 0,
  };
}

function hd(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function hTo(x, y, tx, ty) {
  return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095;
}
// 最近可达朝向：heading 每 tick 只能 ±64，且 mod 64 守恒
function snapAim(h, w) {
  const d = ((w - h) % 64 + 64) % 64;
  const x = d <= 32 ? w - d : w - d + 64;
  return ((x % 4096) + 4096) & 4095;
}
function rayHit(me, h, px, py) {
  const a = h * U, dx = Math.cos(a), dy = Math.sin(a);
  const wx = px - me.x, wy = py - me.y;
  const al = wx * dx + wy * dy;
  if (al < 6 || al > 1000) return false;
  return Math.abs(wx * dy - wy * dx) < HITR;
}
function predict(t, mx, my) {
  const vx = t.vx || 0, vy = t.vy || 0;
  let tof = Math.hypot(t.x - mx, t.y - my) / BV;
  if (tof > 90) tof = 90;
  let px = t.x, py = t.y;
  for (let i = 0; i < 4; i++) {
    px = t.x + vx * tof; py = t.y + vy * tof;
    tof = Math.hypot(px - mx, py - my) / BV;
    if (tof > 100) tof = 100;
  }
  return [px, py];
}
function nextCell(mz, from, to) {
  let best = from, bd = mz.distance(from, to);
  const c = from % mz.cols, r = (from / mz.cols) | 0;
  for (let d = 0; d < 4; d++) {
    if (!mz.open(c, r, d)) continue;
    const n = (r + DR[d]) * mz.cols + c + DC[d];
    const dd = mz.distance(n, to);
    if (dd >= 0 && dd < bd) { bd = dd; best = n; }
  }
  return best;
}
// 线段 vs 轴对齐墙矩形（已外扩 pad）；返回进入参数 t∈[0,1] 与面轴(引擎约定:1=x面,2=y面,3=角)，或 false
function rayRect(px, py, dx, dy, x0, y0, x1, y1) {
  let tmin = 0, tmax = 1, ax = 0, ax2 = 0;
  if (dx === 0) { if (px < x0 || px > x1) return false; }
  else {
    let ta = (x0 - px) / dx, tb = (x1 - px) / dx;
    if (ta > tb) { const q = ta; ta = tb; tb = q; }
    if (ta > tmin) { tmin = ta; ax = 1; ax2 = 0; }
    if (tb < tmax) tmax = tb;
    if (tmin > tmax) return false;
  }
  if (dy === 0) { if (py < y0 || py > y1) return false; }
  else {
    let ta = (y0 - py) / dy, tb = (y1 - py) / dy;
    if (ta > tb) { const q = ta; ta = tb; tb = q; }
    if (ta > tmin + 1e-9) { tmin = ta; ax = 2; ax2 = 0; }
    else if (Math.abs(ta - tmin) <= 1e-9 && ax !== 0) ax2 = 1; // 两轴同时进入 → 角
    if (tb < tmax) tmax = tb;
    if (tmin > tmax) return false;
  }
  if (tmin < 1e-9 || tmin > 1) return false;
  RC.t = tmin; RC.ax = ax2 ? 3 : ax;
  return true;
}
function segBlocked(walls, x0, y0, x1, y1, pad) {
  const dx = x1 - x0, dy = y1 - y0;
  const ex = Math.min(x0, x1) - pad, fx = Math.max(x0, x1) + pad;
  const ey = Math.min(y0, y1) - pad, fy = Math.max(y0, y1) + pad;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (fx < w[0] || ex > w[2] || fy < w[1] || ey > w[3]) continue;
    if (rayRect(x0, y0, dx, dy, w[0] - pad, w[1] - pad, w[2] + pad, w[3] + pad)) return true;
  }
  return false;
}
// 炮口净空：出膛 17 单位内有墙会哑火
function muzzleClear(mz, me, h) {
  const a = h * U;
  return !segBlocked(mz.walls, me.x, me.y, me.x + Math.cos(a) * 18, me.y + Math.sin(a) * 18, 3.4);
}
// 自弹折返自检：沿墙反弹模拟子弹轨迹（计入反弹上限吸收），
// 若出膛安全距离后折返贴近我方当前位置则判不安全
function shotSafe(mz, me, h, speed, radius, ttl, bounceCap) {
  const walls = mz.walls;
  let x = me.x, y = me.y, hh = h, gone = 0, bnc = 0;
  for (let tick = 0; tick < ttl; tick++) {
    let rem = speed;
    for (let b = 0; b < 8 && rem > 1e-6; b++) {
      const a = hh * U, dx = Math.cos(a) * rem, dy = Math.sin(a) * rem;
      let bt = 2, bax = 0;
      const ex = Math.min(x, x + dx) - radius, fx = Math.max(x, x + dx) + radius;
      const ey = Math.min(y, y + dy) - radius, fy = Math.max(y, y + dy) + radius;
      for (let i = 0; i < walls.length; i++) {
        const w = walls[i];
        if (fx < w[0] || ex > w[2] || fy < w[1] || ey > w[3]) continue;
        if (rayRect(x, y, dx, dy, w[0] - radius, w[1] - radius, w[2] + radius, w[3] + radius) && RC.t < bt) { bt = RC.t; bax = RC.ax; }
      }
      if (bt > 1) { x += dx; y += dy; break; }
      x += dx * bt; y += dy * bt;
      bnc++;
      if (bounceCap >= 0 && bnc > bounceCap) return true;
      if (bax === 1) { x -= dx > 0 ? 1e-7 : -1e-7; hh = (2048 - hh) & 4095; }
      else if (bax === 2) { y -= dy > 0 ? 1e-7 : -1e-7; hh = (4096 - hh) & 4095; }
      else { x -= dx > 0 ? 1e-7 : -1e-7; y -= dy > 0 ? 1e-7 : -1e-7; hh = (hh + 2048) & 4095; }
      rem *= 1 - bt;
    }
    gone += speed;
    const ddx = x - me.x, ddy = y - me.y, d2 = ddx * ddx + ddy * ddy;
    if (gone > 26 && d2 < 700) return false; // ~26²：略宽于击杀半径，容忍我方闪避机动
    if (d2 > 562500) return true;
  }
  return true;
}
// 激光光路检查：沿墙最多反弹 4 次的瞬发折线（引擎 chargeBeams 同源几何）。
// 返回 {safe, hit}：safe=豁免后折线不会先于敌人击中我；hit=会击中某敌方坦克。
function beamCheck(mz, me, h, tanks, seat, chargeTicks) {
  const walls = mz.walls;
  const exs = [], eys = [];
  for (const t of tanks) {
    if (!t.alive || t.seat === seat) continue;
    exs.push(t.x + (t.vx || 0) * chargeTicks);
    eys.push(t.y + (t.vy || 0) * chargeTicks);
  }
  let x = me.x, y = me.y, hh = h, left = 480, bnc = 0, travelled = 0;
  const GRACE = 21;
  let meAt = -1, hitAt = -1;
  for (let it = 0; it < 8 && left > 1e-6; it++) {
    const a = hh * U, ux = Math.cos(a), uy = Math.sin(a);
    const dx = ux * left, dy = uy * left;
    let bt = 2, bax = 0;
    const bx0 = Math.min(x, x + dx) - 1.5, bx1 = Math.max(x, x + dx) + 1.5;
    const by0 = Math.min(y, y + dy) - 1.5, by1 = Math.max(y, y + dy) + 1.5;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (bx1 < w[0] || bx0 > w[2] || by1 < w[1] || by0 > w[3]) continue;
      if (rayRect(x, y, dx, dy, w[0] - 1.5, w[1] - 1.5, w[2] + 1.5, w[3] + 1.5) && RC.t < bt) { bt = RC.t; bax = RC.ax; }
    }
    const hitT = bt <= 1 ? bt : 1;
    const ex = x + dx * hitT, ey = y + dy * hitT;
    const segLen = left * hitT;
    const skip = Math.max(0, GRACE - travelled);
    if (segLen > skip) {
      const sx = x + ux * skip, sy = y + uy * skip;
      const ddx = ex - sx, ddy = ey - sy;
      const L2 = ddx * ddx + ddy * ddy;
      if (L2 > 1e-12) {
        let tt = -((me.x - sx) * ddx + (me.y - sy) * ddy) / L2;
        if (tt < 0) tt = 0; else if (tt > 1) tt = 1;
        const cx = sx + ddx * tt - me.x, cy = sy + ddy * tt - me.y;
        if (cx * cx + cy * cy < 430 && meAt < 0) meAt = travelled + skip + tt * (segLen - skip);
        for (let k = 0; k < exs.length; k++) {
          if (hitAt >= 0) break;
          let te = -((exs[k] - sx) * ddx + (eys[k] - sy) * ddy) / L2;
          if (te < 0) te = 0; else if (te > 1) te = 1;
          const hx = sx + ddx * te - exs[k], hy = sy + ddy * te - eys[k];
          if (hx * hx + hy * hy < 240) hitAt = travelled + skip + te * (segLen - skip);
        }
      }
    }
    travelled += segLen;
    if (bt > 1) break;
    x = ex; y = ey;
    bnc++;
    if (bnc > 4) break;
    if (bax === 1) hh = (2048 - hh) & 4095;
    else if (bax === 2) hh = (4096 - hh) & 4095;
    else hh = (hh + 2048) & 4095;
    left *= 1 - bt;
  }
  const safe = meAt < 0 || (hitAt >= 0 && hitAt < meAt);
  return { safe, hit: hitAt >= 0 };
}
// 转向 wantH 并始终位移（目标在正后方才倒车）；返回 5-bit 掩码
function steer(me, wantH) {
  const aim = snapAim(me.heading, wantH);
  const diff = hd(me.heading, aim);
  const ad = diff < 0 ? -diff : diff;
  let m = 0;
  if (diff > 8) m |= 8; else if (diff < -8) m |= 4;
  if (ad > 1450) m |= 2;        // 目标几乎正后方：倒车接近
  else m |= 1;                  // 其余一律前进（边转边走，不原地打转）
  return m;
}
// 导航路点：沿 BFS 最短路走到目标格
function navPoint(view, tgtCell, tx, ty) {
  const mz = view.maze, me = view.me;
  const myCell = mz.cellAt(me.x, me.y);
  if (myCell === tgtCell) return [tx, ty];
  const dMy = mz.distance(myCell, tgtCell);
  if (mem.sub >= 0 && mem.sub !== myCell) {
    const dSub = mz.distance(mem.sub, tgtCell);
    if (dSub >= 0 && dSub < dMy) {
      const cc = mz.cellCenter(mem.sub);
      if (Math.hypot(me.x - cc[0], me.y - cc[1]) > 24) return cc;
    }
  }
  const nxt = nextCell(mz, myCell, tgtCell);
  mem.sub = nxt;
  return mz.cellCenter(nxt);
}

// ---------- 弹道路径缓存（仅墙反弹，忽略坦克命中；导弹不入缓存） ----------
function shotPath(mz, s) {
  const walls = mz.walls, pts = [];
  let x = s.x, y = s.y, h = s.heading;
  let bLeft = s.bouncesLeft < 0 ? 9 : s.bouncesLeft | 0;
  const maxT = Math.min(s.ttl | 0, 170);
  pts.push(x, y);
  const r = s.radius;
  for (let t = 0; t < maxT; t++) {
    let rem = s.speed, dead = false;
    for (let b = 0; b < 8 && rem > 1e-6; b++) {
      const a = h * U, dx = Math.cos(a) * rem, dy = Math.sin(a) * rem;
      let bt = 2, bax = 0;
      const ex = Math.min(x, x + dx) - r, fx = Math.max(x, x + dx) + r;
      const ey = Math.min(y, y + dy) - r, fy = Math.max(y, y + dy) + r;
      for (let i = 0; i < walls.length; i++) {
        const w = walls[i];
        if (fx < w[0] || ex > w[2] || fy < w[1] || ey > w[3]) continue;
        if (rayRect(x, y, dx, dy, w[0] - r, w[1] - r, w[2] + r, w[3] + r) && RC.t < bt) { bt = RC.t; bax = RC.ax; }
      }
      if (bt > 1) { x += dx; y += dy; break; }
      x += dx * bt; y += dy * bt;
      if (bLeft <= 0) { dead = true; break; }
      bLeft--;
      if (bax === 1) { x -= dx > 0 ? 1e-7 : -1e-7; h = (2048 - h) & 4095; }
      else if (bax === 2) { y -= dy > 0 ? 1e-7 : -1e-7; h = (4096 - h) & 4095; }
      else { x -= dx > 0 ? 1e-7 : -1e-7; y -= dy > 0 ? 1e-7 : -1e-7; h = (h + 2048) & 4095; }
      rem *= 1 - bt;
    }
    pts.push(x, y);
    if (dead) break;
  }
  return pts;
}
function pathGet(mz, s, rt) {
  const c = mem.paths[s.id];
  if (c) {
    const i = (rt - c.rt0) * 2;
    if (i >= 0 && i + 1 < c.pts.length) {
      const dx = c.pts[i] - s.x, dy = c.pts[i + 1] - s.y;
      if (dx * dx + dy * dy < 25) return c.pts;
    }
  }
  const pts = shotPath(mz, s);
  mem.paths[s.id] = { rt0: rt, pts };
  return pts;
}
// 个人威胁扫描：弹道 pts 上是否存在"正接近我且距离<34"的点；返回 {ft,k} 或 null
function personalThreat(pts, me, now) {
  const n = pts.length >> 1, lim = Math.min(n, 72);
  let bestFt = 32000, bestK = -1;
  for (let k = 0; k < lim; k++) {
    const px = pts[2 * k], py = pts[2 * k + 1];
    const rx = me.x - px, ry = me.y - py;
    const d2 = rx * rx + ry * ry;
    if (d2 > 1156) continue;
    const k2 = k + 1 < n ? k + 1 : k;
    const vx = pts[2 * k2] - px, vy = pts[2 * k2 + 1] - py;
    if (rx * vx + ry * vy < -8) continue; // 明确远离
    const ft = now + k + 1;
    if (ft < bestFt) { bestFt = ft; bestK = k; }
  }
  return bestK < 0 ? null : { ft: bestFt, k: bestK };
}
// 收集威胁列表（按 ft 升序，最多 6 个）：{ft,kind,x,y,vx,vy}，位置/速度均为当前 tick 值
function collectThreats(view, seat, me, now) {
  const mz = view.maze;
  const list = [];
  for (let i = 0; i < view.shots.length; i++) {
    const s = view.shots[i];
    // 自家弹也纳入威胁：ownerSafe 仅覆盖出膛 ~20 单位（弹必远离），折返段同样致命
    if (s.kind === 'missile') {
      const n = Math.min(s.ttl | 0, 30);
      for (let k = 1; k <= n; k++) {
        const px = s.x + s.vx * k, py = s.y + s.vy * k;
        const rx = me.x - px, ry = me.y - py;
        if (rx * rx + ry * ry < 1156 && rx * s.vx + ry * s.vy > -8) {
          list.push({ ft: now + k, kind: 'missile', x: s.x, y: s.y, vx: s.vx, vy: s.vy });
          break;
        }
      }
      continue;
    }
    const pts = pathGet(mz, s, now);
    const th = personalThreat(pts, me, now);
    if (th) {
      const c = mem.paths[s.id];
      list.push({ ft: th.ft, kind: s.kind, x: s.x, y: s.y, vx: s.vx, vy: s.vy, pts, ok: now - (c ? c.rt0 : now) });
    }
  }
  for (const m of view.mines) {
    const d2 = (m.x - me.x) * (m.x - me.x) + (m.y - me.y) * (m.y - me.y);
    if (d2 < 2400) list.push({ ft: now + (m.armed ? 0 : m.armIn) + 2, kind: 'mine', x: m.x, y: m.y, vx: 0, vy: 0 });
  }
  for (const cb of view.chargeBeams) {
    if (cb.owner === seat) continue;
    const p = cb.points, ft = now + cb.fireIn + 1;
    let bx = 0, by = 0, found = false;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const dx = p[i + 2] - p[i], dy = p[i + 3] - p[i + 1];
      const L2 = dx * dx + dy * dy;
      let t = L2 > 1e-12 ? ((me.x - p[i]) * dx + (me.y - p[i + 1]) * dy) / L2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const cx = p[i] + dx * t - me.x, cy = p[i + 1] + dy * t - me.y;
      if (cx * cx + cy * cy < 784) { bx = p[i] + dx * t; by = p[i + 1] + dy * t; found = true; break; }
    }
    if (found) list.push({ ft, kind: 'beam', x: bx, y: by, vx: 0, vy: 0 });
  }
  list.sort((a, b) => a.ft - b.ft);
  return list.length > 6 ? list.slice(0, 6) : list;
}
// 破片引爆安全：16 向弹片（速 4–7、命 40、1 次反弹）若任一路径 38 内经过我则不安全
function fragSafe(mz, me, sh) {
  const walls = mz.walls;
  for (let k = 0; k < 16; k++) {
    let x = sh.x, y = sh.y, hh = (k * 256) & 4095, bLeft = 1;
    for (let t = 0; t < 40 && bLeft > 0; t++) {
      let rem = 7; // 取最大速度覆盖射程；同向慢弹路径是快弹路径子集
      for (let seg = 0; seg < 2 && rem > 1e-6; seg++) {
        const a = hh * U, dx = Math.cos(a) * rem, dy = Math.sin(a) * rem;
        let bt = 2, bax = 0;
        const ex = Math.min(x, x + dx) - 1.6, fx = Math.max(x, x + dx) + 1.6;
        const ey = Math.min(y, y + dy) - 1.6, fy = Math.max(y, y + dy) + 1.6;
        for (let i = 0; i < walls.length; i++) {
          const w = walls[i];
          if (fx < w[0] || ex > w[2] || fy < w[1] || ey > w[3]) continue;
          if (rayRect(x, y, dx, dy, w[0] - 1.6, w[1] - 1.6, w[2] + 1.6, w[3] + 1.6) && RC.t < bt) { bt = RC.t; bax = RC.ax; }
        }
        if (bt > 1) { x += dx; y += dy; rem = 0; }
        else {
          x += dx * bt; y += dy * bt; rem *= 1 - bt;
          if (bLeft <= 0) { rem = 0; break; }
          bLeft--;
          if (bax === 1) hh = (2048 - hh) & 4095;
          else if (bax === 2) hh = (4096 - hh) & 4095;
          else hh = (hh + 2048) & 4095;
        }
        const ddx = x - me.x, ddy = y - me.y;
        if (ddx * ddx + ddy * ddy < 1444) return false; // 38²，覆盖 ±40 抖动
      }
    }
  }
  return true;
}
// 破片安全缓存：母弹移动 <14 或每 5 tick 重算一次（摊薄 ~100k rayRect 开销）
function fragSafeCached(mz, me, sh, now) {
  const c = mem.fs;
  if (c && c.id === sh.id && now < c.until &&
      (sh.x - c.x) * (sh.x - c.x) + (sh.y - c.y) * (sh.y - c.y) < 196) return c.ok;
  const ok = fragSafe(mz, me, sh);
  mem.fs = { id: sh.id, until: now + 5, ok, x: sh.x, y: sh.y };
  return ok;
}
// 多威胁闪避选向：对最危险威胁构造候选（垂直两侧/远离/保持现向），
// 前向模拟 16 tick 与 top3 威胁轨迹的最小间距平方，取最大（轻惩转向角）
function dodgeWant(me, list) {
  const w = list[0];
  const sp = Math.hypot(w.vx, w.vy);
  const cands = [me.heading];
  if (sp < 0.5) {
    const dx = me.x - w.x, dy = me.y - w.y, L = Math.hypot(dx, dy) || 1;
    cands.push(
      hTo(me.x, me.y, me.x + (dx / L) * 50, me.y + (dy / L) * 50),
      hTo(me.x, me.y, me.x - (dy / L) * 50, me.y + (dx / L) * 50),
      hTo(me.x, me.y, me.x + (dy / L) * 50, me.y - (dx / L) * 50));
  } else {
    const ux = w.vx / sp, uy = w.vy / sp, px = -uy, py = ux;
    cands.push(
      hTo(me.x, me.y, me.x + px * 50, me.y + py * 50),
      hTo(me.x, me.y, me.x - px * 50, me.y - py * 50),
      hTo(me.x, me.y, me.x - ux * 50, me.y - uy * 50));
  }
  const top = list.length > 3 ? list.slice(0, 3) : list;
  let bestH = cands[0], bestScore = -1e18;
  for (let ci = 0; ci < cands.length; ci++) {
    const hc = cands[ci], a = hc * U;
    const mx = Math.cos(a) * 2.7, my = Math.sin(a) * 2.7;
    let minD2 = 1e18;
    for (let t = 1; t <= 16 && minD2 > 500; t++) {
      const qx = me.x + mx * t, qy = me.y + my * t;
      for (let i = 0; i < top.length; i++) {
        const w2 = top[i];
        let tx, ty;
        if (w2.pts) { // 弹道威胁用真实折返路径（含反弹），而非线性外推
          const idx = Math.min(Math.max(w2.ok + t, 0), (w2.pts.length >> 1) - 1);
          tx = w2.pts[2 * idx]; ty = w2.pts[2 * idx + 1];
        } else {
          tx = w2.x + w2.vx * t; ty = w2.y + w2.vy * t;
        }
        const dx = qx - tx, dy = qy - ty;
        const d2 = dx * dx + dy * dy;
        if (d2 < minD2) minD2 = d2;
      }
    }
    const score = minD2 - Math.abs(hd(me.heading, hc)) * 0.4;
    if (score > bestScore) { bestScore = score; bestH = hc; }
  }
  return bestH;
}

export function act(view, seat) {
  const me = view.me, mz = view.maze;
  if (!mem || view.round !== mem.round) {
    mem.round = view.round; mem.sub = -1; mem.stuck = 0;
    mem.lx = me.x; mem.ly = me.y; mem.wt = 0; mem.wg = -1; mem.wc = 0;
    mem.paths = {}; mem.dodgeOn = 0; mem.fs = null; mem.holdT = 0;
  }
  const moved = Math.hypot(me.x - mem.lx, me.y - mem.ly);
  mem.lx = me.x; mem.ly = me.y;
  if (moved < 0.35) mem.stuck++; else mem.stuck = 0;
  if (mem.holdT > 0) mem.holdT--;
  if (me.laserCharge > 0) return 0;

  const now0 = view.roundTick;
  // 卡死脱困：倒车摆动一段时间；但 imminent 威胁优先闪避
  if (mem.wt > 0) {
    mem.wt--;
    const ws = collectThreats(view, seat, me, now0);
    const wt2 = ws.length ? ws[0] : null;
    if (wt2 && wt2.ft <= now0 + DANGER_LEAD) return steer(me, dodgeWant(me, ws));
    return 2 | ((mem.wt & 1) ? 4 : 8);
  }
  if (mem.stuck > 22) { mem.stuck = 0; mem.wt = 20; mem.sub = -1; return 10; }

  const myCell = mz.cellAt(me.x, me.y);
  let tgt = null, bd = 1e9, be = 1e18;
  for (const t of view.tanks) {
    if (!t.alive || t.seat === seat) continue;
    const tc = mz.cellAt(t.x, t.y);
    const d = mz.distance(myCell, tc);
    if (d < 0) continue;
    const e = (t.x - me.x) * (t.x - me.x) + (t.y - me.y) * (t.y - me.y);
    if (d < bd || (d === bd && e < be)) { bd = d; be = e; tgt = t; }
  }
  const ed = tgt ? Math.sqrt(be) : 1e9;
  const now = view.roundTick;

  // ---- 威胁评估 ----
  const threats = collectThreats(view, seat, me, now);
  const threat = threats.length ? threats[0] : null;
  if (threat && threat.ft <= now + DANGER_LEAD) mem.dodgeOn = 14;
  else if (mem.dodgeOn > 0) mem.dodgeOn--;
  const dodging = !!(threat && mem.dodgeOn > 0);

  // 破片母弹在飞：择机引爆
  if (me.shellId) {
    let sh = null;
    for (const s of view.shots) if (s.id === me.shellId) { sh = s; break; }
    if (sh && sh.age >= 10) {
      const ds = Math.hypot(sh.x - me.x, sh.y - me.y);
      const de = tgt ? Math.hypot(tgt.x - sh.x, tgt.y - sh.y) : 1e9;
      if ((ds > 150 || de < 180) && fragSafeCached(mz, me, sh, now)) return 16;
      return steer(me, hTo(sh.x, sh.y, me.x, me.y));
    }
    if (tgt && ed < ENGAGE) {
      const p = predict(tgt, me.x, me.y);
      return steer(me, hTo(me.x, me.y, p[0], p[1]));
    }
    if (tgt) {
      const tc = mz.cellAt(tgt.x, tgt.y);
      const wp = navPoint(view, tc, tgt.x, tgt.y);
      return steer(me, hTo(me.x, me.y, wp[0], wp[1]));
    }
  }

  // 加特林连发中：自动逐发压制，期间保持机动（闪避优先，否则跟目标走位）
  if (me.gatlingLeft > 0) {
    if (dodging) return steer(me, dodgeWant(me, threats));
    if (tgt && ed < ENGAGE) {
      const gp = predict(tgt, me.x, me.y);
      return steer(me, hTo(me.x, me.y, gp[0], gp[1]));
    }
    return 1;
  }

  // ---- 交战几何 ----
  let p = null, wantH = 0, haveWant = false;
  if (tgt && ed < 580) {
    p = predict(tgt, me.x, me.y);
    wantH = hTo(me.x, me.y, p[0], p[1]);
    haveWant = true;
  }

  // ---- 开火决策 ----
  let fire = 0, bulletShot = false, bulletTurn = 0;
  if (me.cooldown === 0 && tgt) {
    const w = me.weapon;
    if (w === 'missile') {
      if (ed > 60) fire = 16;
    } else if (w === 'mine') {
      if (ed < 230) fire = 16;
    } else if (w === 'gatling' && p) {
      const df = hd(me.heading, snapAim(me.heading, wantH));
      if (ed < 200 && Math.abs(df) < 140 && shotSafe(mz, me, me.heading, 5.8, 2, 90, 2)) fire = 16;
    } else if (w === 'laser' && p) {
      const aim = snapAim(me.heading, wantH);
      const df = hd(me.heading, aim);
      if (ed > 50 && ed < 340 && Math.abs(df) <= 96) {
        const chk = beamCheck(mz, me, aim, view.tanks, seat, 18);
        if (chk.safe && chk.hit) fire = 16 | (df > 0 ? 8 : df < 0 ? 4 : 0);
      }
    } else if (w === 'frag' && p) {
      if (ed > 160 && ed < 560) {
        const df = hd(me.heading, snapAim(me.heading, wantH));
        if (Math.abs(df) <= 240) fire = 16 | (df > 0 ? 8 : df < 0 ? 4 : 0);
      }
    } else if (!w && p && me.bulletsOut < 5 && ed < 500 && !dodging && now > 50) {
      // 本 tick 转向后可用朝向 h/h±64，取首个能命中预测点的（优先朝 wantH 一侧）
      const df = hd(me.heading, snapAim(me.heading, wantH));
      const hP = (me.heading + 64) & 4095, hM = (me.heading + 4032) & 4095;
      const first = df >= 0 ? hP : hM, second = df >= 0 ? hM : hP;
      const fT = df >= 0 ? [0, 8, 4] : [0, 4, 8];
      const cands = [me.heading, first, second];
      let fh = -1, fturn = 0;
      for (let ci = 0; ci < 3 && fh < 0; ci++) {
        const nh = cands[ci];
        if (!rayHit(me, nh, p[0], p[1])) continue;
        if (!muzzleClear(mz, me, nh) || !shotSafe(mz, me, nh, BV, 3.2, 240, 5)) continue;
        fh = nh; fturn = fT[ci];
      }
      if (fh >= 0) { fire = 16; bulletShot = true; bulletTurn = fturn; }
    }
  }

  // ---- 移动 ----
  if (!dodging && !haveWant) {
    // 捡箱优先级：无武器时若箱子够近且敌人不贴脸则去拿
    let navCell = -1, navX = 0, navY = 0;
    if (me.weapon === null && view.crates.length && (!tgt || bd > 5)) {
      let cb = -1, cbd = 1e9;
      for (const c of view.crates) {
        const d = mz.distance(myCell, c.cell);
        if (d >= 0 && d < cbd) { cbd = d; cb = c.cell; }
      }
      if (cb >= 0 && cbd <= 9) { navCell = cb; const cc2 = mz.cellCenter(cb); navX = cc2[0]; navY = cc2[1]; }
    }
    if (navCell < 0 && tgt) {
      const tc = mz.cellAt(tgt.x, tgt.y);
      const wp = navPoint(view, tc, tgt.x, tgt.y);
      wantH = hTo(me.x, me.y, wp[0], wp[1]);
    } else if (navCell >= 0) {
      const wp = navPoint(view, navCell, navX, navY);
      wantH = hTo(me.x, me.y, wp[0], wp[1]);
    } else {
      // 无目标：向地图中心游走并周期换目标
      if (mem.wg < 0 || mem.wc <= 0) {
        mem.wc = 50 + ((Math.random() * 60) | 0);
        const cc = ((mz.rows / 2) | 0) * mz.cols + ((mz.cols / 2) | 0);
        mem.wg = (cc + (((Math.random() * 9) | 0) - 4) + mz.cols * mz.rows) % (mz.cols * mz.rows);
      }
      mem.wc--;
      const wc2 = mz.cellCenter(mem.wg);
      const wp = navPoint(view, mem.wg, wc2[0], wc2[1]);
      wantH = hTo(me.x, me.y, wp[0], wp[1]);
    }
  }
  let mv;
  if (bulletShot) {
    mv = bulletTurn | 16;           // 开火当拍只转向到位 + 开火，不位移
    mem.holdT = 12;                 // 普通弹发射后原地压 12 tick：弹道折返走廊未过不前进
  } else {
    mv = dodging ? steer(me, dodgeWant(me, threats)) : steer(me, wantH);
    if (fire) {
      mv |= fire;
      if (fire & 12) mv = (mv & ~12) | (fire & 12); // 武器自带转向位优先（激光/破片精确朝向）
    } else if (mem.holdT > 0 && !dodging) {
      mv &= 28;                     // 压制期只转向不位移（保留转向以便继续瞄准）
    }
  }
  return mv;
}
