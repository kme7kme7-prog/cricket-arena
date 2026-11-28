// swe2flash-dodge v8 — Maze Tanks 4P FFA
// v7 复盘：iteration 36局 74.1%（强敌回升 31.9 但入门掉到 90.3）——火力扩张
// 对强敌有效、对入门反而降（更激进=更多无谓暴露）。超时平局 ~1.8/局仍是失分源。
// v8：残局线 1500→1300 提前压上；无安全解时朝最近敌人大致方向 desperation 补枪
// （自爆在残局可接受，平局才是真正失分）。
export const name = 'swe2flash-dodge-v8';

const U = (Math.PI * 2) / 4096;
const HALF = 2048;
const TR = 15;
const MOVES = [[1, 0], [1, -1], [1, 1], [0, 0], [0, -1], [0, 1], [-1, 0], [-1, -1], [-1, 1]];
const WVAL = { laser: 5, missile: 4.6, frag: 4.2, gatling: 4.0, mine: 3 };
const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
const HZ = 34;

let mem = null;
export function reset(info) {
  mem = { seat: info.seat, lastX: 0, lastY: 0, stuck: 0, unstick: 0, unstickTurn: 1, round: -1 };
}

function hdiff(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function headingTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }

// 沿方向 (dx,dy) 从 (x,y) 发射半径 r 的射线，遇墙反弹，返回折线 [x,y,累计距离,...]
function castPath(walls, x, y, dx, dy, r, maxDist, maxBounces) {
  const pts = [x, y, 0];
  let rem = maxDist, cum = 0;
  for (let b = 0; b <= maxBounces && rem > 1e-6; b++) {
    const ex = dx * rem, ey = dy * rem;
    const bx0 = (ex < 0 ? x + ex : x) - r, bx1 = (ex < 0 ? x : x + ex) + r;
    const by0 = (ey < 0 ? y + ey : y) - r, by1 = (ey < 0 ? y : y + ey) + r;
    let best = 1, axis = 0;
    for (let k = 0; k < walls.length; k++) {
      const w = walls[k];
      if (w[2] < bx0 - r || w[0] > bx1 + r || w[3] < by0 - r || w[1] > by1 + r) continue;
      const x0 = w[0] - r, y0 = w[1] - r, x1 = w[2] + r, y1 = w[3] + r;
      let tx0, tx1, ty0, ty1;
      if (ex > 0) { tx0 = (x0 - x) / ex; tx1 = (x1 - x) / ex; } else if (ex < 0) { tx0 = (x1 - x) / ex; tx1 = (x0 - x) / ex; } else { if (x <= x0 || x >= x1) continue; tx0 = -Infinity; tx1 = Infinity; }
      if (ey > 0) { ty0 = (y0 - y) / ey; ty1 = (y1 - y) / ey; } else if (ey < 0) { ty0 = (y1 - y) / ey; ty1 = (y0 - y) / ey; } else { if (y <= y0 || y >= y1) continue; ty0 = -Infinity; ty1 = Infinity; }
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
  for (let i = 0; i + 3 < pts.length; i += 3) {
    const ax = pts[i], ay = pts[i + 1], ad = pts[i + 2];
    const bx = pts[i + 3], by = pts[i + 4], bd = pts[i + 5];
    if (bd < fromDist) continue;
    const sx = bx - ax, sy = by - ay, len2 = sx * sx + sy * sy;
    if (len2 < 1e-12) continue;
    let t = ((cx - ax) * sx + (cy - ay) * sy) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + sx * t - cx, py = ay + sy * t - cy;
    if (px * px + py * py < rad * rad) {
      const d = ad + (bd - ad) * t;
      if (d >= fromDist) return d;
    }
  }
  return -1;
}

// 路径上距离 d 处的点
function pathAt(pts, d, out) {
  for (let i = 0; i + 3 < pts.length; i += 3) {
    const ad = pts[i + 2], bd = pts[i + 5];
    if (d <= bd) {
      const t = bd > ad ? (d - ad) / (bd - ad) : 0;
      out[0] = pts[i] + (pts[i + 3] - pts[i]) * t; out[1] = pts[i + 1] + (pts[i + 4] - pts[i + 1]) * t;
      return true;
    }
  }
  return false;
}

function blocked(walls, x, y, r) {
  for (const w of walls) if (x > w[0] - r && x < w[2] + r && y > w[1] - r && y < w[3] + r) return true;
  return false;
}

// 单 tick 弹丸步进：沿 heading 走 dist，墙面按引擎规则反射 heading，返回 [x,y,h]
function march(walls, x, y, h, dist, r) {
  let dx = Math.cos(h * U), dy = Math.sin(h * U), rem = dist;
  for (let b = 0; b < 10 && rem > 1e-6; b++) {
    const ex = dx * rem, ey = dy * rem;
    const bx0 = (ex < 0 ? x + ex : x) - r, bx1 = (ex < 0 ? x : x + ex) + r;
    const by0 = (ey < 0 ? y + ey : y) - r, by1 = (ey < 0 ? y : y + ey) + r;
    let best = 1, axis = 0;
    for (let k = 0; k < walls.length; k++) {
      const w = walls[k];
      if (w[2] < bx0 - r || w[0] > bx1 + r || w[3] < by0 - r || w[1] > by1 + r) continue;
      const x0 = w[0] - r, y0 = w[1] - r, x1 = w[2] + r, y1 = w[3] + r;
      let tx0, tx1, ty0, ty1;
      if (ex > 0) { tx0 = (x0 - x) / ex; tx1 = (x1 - x) / ex; } else if (ex < 0) { tx0 = (x1 - x) / ex; tx1 = (x0 - x) / ex; } else { if (x <= x0 || x >= x1) continue; tx0 = -Infinity; tx1 = Infinity; }
      if (ey > 0) { ty0 = (y0 - y) / ey; ty1 = (y1 - y) / ey; } else if (ey < 0) { ty0 = (y1 - y) / ey; ty1 = (y0 - y) / ey; } else { if (y <= y0 || y >= y1) continue; ty0 = -Infinity; ty1 = Infinity; }
      const tin = tx0 > ty0 ? tx0 : ty0, tout = tx1 < ty1 ? tx1 : ty1;
      if (tin >= tout || tout <= 0 || tin < -1e-9 || tin >= best) continue;
      best = tin < 0 ? 0 : tin;
      axis = Math.abs(tx0 - ty0) < 1e-12 ? 3 : tx0 > ty0 ? 1 : 2;
    }
    x += ex * best; y += ey * best; rem *= 1 - best;
    if (!axis) break;
    if (axis & 1) x -= ex > 0 ? 1e-6 : -1e-6;
    if (axis & 2) y -= ey > 0 ? 1e-6 : -1e-6;
    if (axis === 1) h = (HALF - h) & 4095; else if (axis === 2) h = (-h) & 4095; else h = (h + HALF) & 4095;
    dx = Math.cos(h * U); dy = Math.sin(h * U);
  }
  return [x, y, h];
}

// 威胁弹丸未来 HZ tick 的位置表：{pos:[x0,y0,...], life, r}
// 导弹在 age>=25 后按 missileTurn=64 朝其目标（view 内冻结位置）转向
function threatPath(view, s, walls) {
  const me = view.me, H = HZ;
  const life = Math.min(H, s.ttl | 0);
  if (life <= 0) return null;
  const pos = new Array(2 * (H + 1));
  pos[0] = s.x; pos[1] = s.y;
  if (s.kind === 'missile') {
    let x = s.x, y = s.y, h = s.heading;
    let tx = 0, ty = 0, hasT = false;
    if (s.target >= 0 && s.target < view.tanks.length) {
      const t = view.tanks[s.target];
      if (t.alive) { tx = t.x; ty = t.y; hasT = true; }
    }
    for (let k = 1; k <= H; k++) {
      if (hasT && s.age + k >= 25) {
        const want = headingTo(x, y, tx, ty);
        const diff = hdiff(h, want);
        const turn = diff > 64 ? 64 : diff < -64 ? -64 : diff;
        h = (h + turn) & 4095;
      }
      const st = march(walls, x, y, h, s.speed, s.radius);
      x = st[0]; y = st[1]; h = st[2];
      pos[2 * k] = x; pos[2 * k + 1] = y;
    }
    return { pos, life, r: s.radius };
  }
  const bnc = s.bouncesLeft < 0 ? 40 : s.bouncesLeft;
  const pts = castPath(walls, s.x, s.y, Math.cos(s.heading * U), Math.sin(s.heading * U), s.radius, s.speed * H, bnc);
  const total = pts[pts.length - 1];
  const byPath = Math.floor(total / s.speed + 1e-6);
  const effLife = Math.min(life, byPath);
  const q = [0, 0];
  for (let k = 1; k <= H; k++) {
    if (k <= effLife && pathAt(pts, s.speed * k, q)) { pos[2 * k] = q[0]; pos[2 * k + 1] = q[1]; }
    else { pos[2 * k] = pos[2 * k - 2]; pos[2 * k + 1] = pos[2 * k - 1]; }
  }
  return { pos, life: effLife, r: s.radius };
}

// 9 种匀速候选动作在 HZ 内的危险度：sc 越小越安全（字典序：晚死 > 近失分）
function dangers(view) {
  const me = view.me, rules = view.rules, walls = view.maze.walls;
  const threats = [];
  for (const s of view.shots) {
    if (s.owner === me.seat && s.ownerSafe) continue;
    const ddx = s.x - me.x, ddy = s.y - me.y;
    const reach = s.speed * HZ + 100;
    if (ddx * ddx + ddy * ddy > reach * reach) continue;
    const tp = threatPath(view, s, walls);
    if (tp) threats.push(tp);
  }
  const mines = [];
  for (const m of view.mines) {
    if (m.owner === me.seat && m.ownerSafe) continue;
    if (!m.armed) continue;
    const dx = m.x - me.x, dy = m.y - me.y;
    if (dx * dx + dy * dy < 170 * 170) mines.push(m);
  }
  const sc = new Array(9).fill(0), died = new Array(9).fill(0);
  if (!threats.length && !mines.length) return { sc, died };
  for (let mi = 0; mi < 9; mi++) {
    const mv = MOVES[mi][0], tn = MOVES[mi][1];
    const sp = mv > 0 ? rules.tankSpeed : mv < 0 ? -rules.tankReverseSpeed : 0;
    let x = me.x, y = me.y, h = me.heading, near = 0, dead = 0;
    for (let k = 1; k <= HZ; k++) {
      h = (h + tn * rules.tankTurn) & 4095;
      if (sp) {
        const nx = x + Math.cos(h * U) * sp, ny = y + Math.sin(h * U) * sp;
        if (!blocked(walls, nx, ny, 15)) { x = nx; y = ny; }
      }
      let hit = false;
      for (const th of threats) {
        if (k > th.life) continue;
        const dx = x - th.pos[2 * k], dy = y - th.pos[2 * k + 1];
        const d2 = dx * dx + dy * dy, lim = TR + th.r + 4;
        if (d2 < lim * lim) { hit = true; break; }
        const l2 = lim + 15;
        if (d2 < l2 * l2) near += 36 / k;
      }
      if (!hit) for (const m of mines) {
        const dx = x - m.x, dy = y - m.y, rr = m.radius + TR + 4;
        const d2 = dx * dx + dy * dy;
        if (d2 < rr * rr) { hit = true; break; }
        if (d2 < (rr + 30) * (rr + 30)) near += 8 / k;
      }
      if (hit) { dead = k; break; }
    }
    died[mi] = dead;
    const dist = Math.hypot(x - me.x, y - me.y);
    sc[mi] = (dead > 0 ? -dead * 1e6 : -(HZ + 1) * 1e6) + near - dist * 0.8;
  }
  return { sc, died };
}

// BFS 下一步：返回通往 goal 的下一 cell 的中心坐标
function nextStep(maze, cur, goal) {
  if (cur === goal) return maze.cellCenter(goal);
  const c = cur % maze.cols, r = (cur / maze.cols) | 0;
  const d0 = maze.distance(cur, goal);
  for (let d = 0; d < 4; d++) {
    if (!maze.open(c, r, d)) continue;
    const nb = (r + DR[d]) * maze.cols + c + DC[d];
    if (maze.distance(nb, goal) === d0 - 1) return maze.cellCenter(nb);
  }
  return maze.cellCenter(goal);
}

function neighbors(maze, cell) {
  const c = cell % maze.cols, r = (cell / maze.cols) | 0, out = [];
  for (let d = 0; d < 4; d++) {
    if (!maze.open(c, r, d)) continue;
    out.push((r + DR[d]) * maze.cols + c + DC[d]);
  }
  return out;
}

// 搜索可达 heading（当前 heading ± k*tankTurn）上的安全命中解
function findShot(view, enemies, aggro) {
  const me = view.me, rules = view.rules, walls = view.maze.walls;
  const w = me.weapon;
  let radius = rules.bulletRadius, range = rules.bulletSpeed * 170, bounces = 6, speed = rules.bulletSpeed, hitR = TR;
  if (w === 'laser') { radius = rules.laserRadius; range = rules.laserLength; bounces = 14; speed = 1e9; hitR = TR - 2; }
  else if (w === 'gatling') { radius = rules.gatlingRadius; range = rules.gatlingSpeed * rules.gatlingLife; bounces = 20; speed = rules.gatlingSpeed; hitR = TR + 2; }
  else if (w === 'frag') { radius = rules.fragRadius; range = rules.fragSpeed * 170; bounces = 10; speed = rules.fragSpeed; }
  const stepH = rules.tankTurn;
  const span = stepH * (w === 'laser' ? 22 : 16);
  let best = null;
  for (let off = 0; off <= span; off += stepH) {
    for (const sgn of off === 0 ? [1] : [1, -1]) {
      const h = (me.heading + sgn * off) & 4095;
      const dx = Math.cos(h * U), dy = Math.sin(h * U);
      const mx = me.x + dx * rules.barrelLength, my = me.y + dy * rules.barrelLength;
      if (blocked(walls, mx, my, radius + 1)) continue;
      const pts = castPath(walls, mx, my, dx, dy, radius, range, bounces);
      let hitD = 1e18;
      for (const e of enemies) {
        let hd = pathHits(pts, e.x, e.y, hitR, 0);
        if (hd < 0) continue;
        if (speed < 1e8) {
          const tArr = Math.min(hd / speed, 48);
          const lx = e.x + e.vx * tArr, ly = e.y + e.vy * tArr;
          hd = pathHits(pts, lx, ly, hitR, 0);
          if (hd < 0) continue;
        }
        if (hd < hitD) hitD = hd;
      }
      if (hitD > 1e17) continue;
      // 自身安全：弹道不得在命中点前+余量内折返到我（当前位置与近前/后方点）
      const sd = pathHits(pts, me.x, me.y, TR + 5, 30);
      if (sd >= 0 && sd < hitD + (aggro ? 40 : 70)) continue;
      const ax = me.x + me.dirX * 24, ay = me.y + me.dirY * 24;
      const sd2 = pathHits(pts, ax, ay, TR + 3, 30);
      if (sd2 >= 0 && sd2 < hitD + (aggro ? 30 : 45)) continue;
      const bx = me.x - me.dirX * 20, by = me.y - me.dirY * 20;
      const sd3 = pathHits(pts, bx, by, TR + 3, 30);
      if (sd3 >= 0 && sd3 < hitD + (aggro ? 30 : 45)) continue;
      const score = off * 2.0 + hitD * 0.3;
      if (!best || score < best.score) best = { heading: h, score, off };
    }
    if (best && best.off <= stepH) break;
  }
  return best;
}

const IOF = (m, t) => MOVES.findIndex(v => v[0] === m && v[1] === t);

export function act(view, seat) {
  const me = view.me;
  if (!me || !me.alive) return 0;
  if (view.round !== mem.round) { mem.round = view.round; mem.stuck = 0; mem.unstick = 0; }
  const rules = view.rules, maze = view.maze;
  const enemies = [];
  for (const t of view.tanks) if (t.alive && t.seat !== seat) enemies.push(t);
  const myCell = maze.cellAt(me.x, me.y);
  const aggro = view.roundTick > 1300;

  let mv = 0, tn = 0, fire = false;

  // ---- frag 弹在飞：远离弹体，条件满足二次开火引爆（不再提前 return，仍走危险覆盖）----
  const shell = me.shellId ? view.shots.find(s => s.id === me.shellId) : null;
  if (shell) {
    for (const e of enemies) {
      const de = Math.hypot(shell.x - e.x, shell.y - e.y);
      const dm = Math.hypot(shell.x - me.x, shell.y - me.y);
      if (de < 62 && dm > 130) { fire = true; break; }
    }
    const dm = Math.hypot(shell.x - me.x, shell.y - me.y);
    if (!fire && shell.ttl < 45 && dm > 140) fire = true;
    const away = headingTo(shell.x, shell.y, me.x * 2 - shell.x, me.y * 2 - shell.y);
    const d = hdiff(me.heading, away);
    mv = 1; tn = Math.abs(d) <= rules.tankTurn / 2 ? 0 : (d > 0 ? 1 : -1);
  } else {
    // ---- 导航基座 ----
    let goal = -1;
    // 最近敌人（迷宫距离）
    let target = null, bestD = 1e9, targetCell = -1;
    for (const e of enemies) {
      const ec = maze.cellAt(e.x, e.y);
      const d = maze.distance(myCell, ec);
      if (d >= 0 && d < bestD) { bestD = d; target = e; targetCell = ec; }
    }
    if (me.weapon === null && view.crates.length && (!target || bestD >= 3)) {
      let bc = 1e9;
      for (const c of view.crates) {
        const d = maze.distance(myCell, c.cell);
        if (d < 0 || d > 6) continue;
        const cost = d * 2 - (WVAL[c.weapon] || 3);
        if (cost < bc) { bc = cost; goal = c.cell; }
      }
    }
    if (goal < 0 && target) {
      if (bestD > 2 || (aggro && bestD > 1)) goal = targetCell;
      else if (bestD <= 1) {
        let bs = -1e18;
        for (const nb of neighbors(maze, myCell)) {
          const d2 = maze.distance(nb, targetCell);
          if (d2 < 0) continue;
          const cc = maze.cellCenter(nb);
          const eu = Math.hypot(cc[0] - target.x, cc[1] - target.y);
          const sc = d2 * 100 + eu * 0.1 + neighbors(maze, nb).length * 8;
          if (sc > bs) { bs = sc; goal = nb; }
        }
        if (goal < 0) goal = myCell;
      } else {
        let bs = -1e18;
        for (const nb of neighbors(maze, myCell)) {
          const d2 = maze.distance(nb, targetCell);
          if (d2 < 0 || d2 < bestD - 1) continue;
          const cc = maze.cellCenter(nb);
          const eu = Math.hypot(cc[0] - target.x, cc[1] - target.y);
          const sc = d2 * 100 + eu * 0.1 + (d2 === bestD ? 40 : 0) + neighbors(maze, nb).length * 8;
          if (sc > bs) { bs = sc; goal = nb; }
        }
        if (goal < 0) goal = myCell;
      }
    }
    if (goal < 0 && !target) {
      let bc = 1e9, bg = -1;
      for (const c of view.crates) {
        const d = maze.distance(myCell, c.cell);
        if (d >= 0 && d < bc) { bc = d; bg = c.cell; }
      }
      goal = bg >= 0 ? bg : myCell;
    }
    const wp = goal >= 0 ? nextStep(maze, myCell, goal) : myCell;
    const wc = maze.cellCenter(wp);
    const dist = Math.hypot(wc[0] - me.x, wc[1] - me.y);
    if (dist >= 5) {
      const want = headingTo(me.x, me.y, wc[0], wc[1]);
      const d = hdiff(me.heading, want);
      tn = Math.abs(d) <= rules.tankTurn / 2 ? 0 : (d > 0 ? 1 : -1);
      const maxOff = dist > 90 ? 700 : dist > 45 ? 380 : 160;
      mv = Math.abs(d) < maxOff ? 1 : 0;
    }
    // 卡墙脱困
    const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
    mem.lastX = me.x; mem.lastY = me.y;
    if (mv > 0 && moved < 0.3) {
      if (++mem.stuck > 18) { mem.stuck = 0; mem.unstick = 10 + ((Math.random() * 8) | 0); mem.unstickTurn = Math.random() < 0.5 ? -1 : 1; }
    } else mem.stuck = 0;
    if (mem.unstick > 0) { mem.unstick--; mv = -1; tn = mem.unstickTurn; }

    // ---- frag 抛射覆盖（weapon==frag 且尚无 shellId）----
    if (me.weapon === 'frag' && me.cooldown === 0 && target) {
      const want = headingTo(me.x, me.y, target.x + target.vx * 22, target.y + target.vy * 22);
      const d = hdiff(me.heading, want);
      tn = Math.abs(d) <= rules.tankTurn / 2 ? 0 : (d > 0 ? 1 : -1);
      if (mv === 0 && Math.abs(d) < 500) mv = 1;
      fire = Math.abs(d) < 90 && me.cooldown === 0;
    }

    // ---- 瞄准解覆盖（bullet/laser/gatling 未连发）----
    const aimWeapon = me.weapon === null || me.weapon === 'laser' || (me.weapon === 'gatling' && !me.gatlingLeft);
    const ready = me.weapon === null ? me.bulletsOut < rules.maxBullets : true;
    let shot = null;
    if (aimWeapon && ready && me.cooldown <= 3 && enemies.length) {
      shot = findShot(view, enemies, aggro);
    }
    if (shot) {
      const d = hdiff(me.heading, shot.heading);
      tn = d === 0 ? 0 : (d > 0 ? 1 : -1);
      // 停车瞄准：位置冻结后提前量预测才准（对手同款纪律）
      mv = 0;
      fire = d === 0 && me.cooldown === 0;
    }

    // ---- 即时武器开火（不打断导航移动）----
    // 导弹自主制导：敌人非贴脸（>=2 格）即发射（对手同款条件）
    if (me.weapon === 'missile' && me.cooldown === 0 && target && bestD >= 2) fire = true;
    if (me.weapon === 'mine' && me.cooldown === 0 && target && bestD <= 3) fire = true;
    // 残局 desperation：无安全解也朝最近敌人大致方向补枪（超时平局是主要失分源）
    if (aggro && !shot && me.weapon === null && me.cooldown === 0 && me.bulletsOut < rules.maxBullets && target) {
      const want = headingTo(me.x, me.y, target.x + target.vx * 20, target.y + target.vy * 20);
      if (Math.abs(hdiff(me.heading, want)) < 260) fire = true;
    }
    // gatling 连发中：炮口跟住目标
    if (me.weapon === 'gatling' && me.gatlingLeft > 0 && target) {
      const want = headingTo(me.x, me.y, target.x, target.y);
      const d = hdiff(me.heading, want);
      tn = Math.abs(d) <= rules.tankTurn / 2 ? 0 : (d > 0 ? 1 : -1);
      if (mv === 0) mv = 1;
    }
  }

  // ---- 危险覆盖：字典序选最安全动作（能活最久）----
  const { sc: dz, died } = dangers(view);
  let idx = IOF(mv, tn);
  if (idx < 0) idx = 3;
  if (died[idx] > 0) {
    let bj = 0;
    for (let j = 1; j < 9; j++) if (dz[j] < dz[bj]) bj = j;
    idx = bj;
  }
  mv = MOVES[idx][0]; tn = MOVES[idx][1];
  if (died[idx] > 0) fire = false;
  else if (fire && me.cooldown !== 0) fire = false;

  let mask = 0;
  if (mv > 0) mask |= 1; else if (mv < 0) mask |= 2;
  if (tn < 0) mask |= 4; else if (tn > 0) mask |= 8;
  if (fire) mask |= 16;
  return mask;
}
