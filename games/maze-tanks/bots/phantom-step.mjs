// phantom-step — strong tier: two-ply (9x9) action-search dodge, multi-bounce bank-shot lead, BFS kite.
export const name = 'phantom-step';
const U = (Math.PI * 2) / 4096;
const TR = 15;
const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
const MOVES = [[1,0],[1,-1],[1,1],[0,0],[0,-1],[0,1],[-1,0],[-1,-1],[-1,1]];
const STILL = 3;
const WVAL = { laser: 5, missile: 4, gatling: 3, frag: 2, mine: 1 };
const H1 = 13, H2 = 13, HH = H1 + H2;

let mem = null;
export function reset(info) {
  mem = { seat: info.seat, round: 0, lastX: 0, lastY: 0, stuck: 0, unstick: 0 };
}

function hdiff(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function hTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }

function cast(walls, x, y, dx, dy, r, maxD, maxB) {
  const pts = [x, y, 0];
  let rem = maxD, cum = 0;
  for (let b = 0; b <= maxB && rem > 1e-6; b++) {
    const ex = dx * rem, ey = dy * rem;
    const bx0 = (ex < 0 ? x + ex : x) - r, bx1 = (ex < 0 ? x : x + ex) + r;
    const by0 = (ey < 0 ? y + ey : y) - r, by1 = (ey < 0 ? y : y + ey) + r;
    let best = 2, axis = 0;
    for (let k = 0; k < walls.length; k++) {
      const w = walls[k];
      if (w[2] < bx0 || w[0] > bx1 || w[3] < by0 || w[1] > by1) continue;
      const x0 = w[0] - r, y0 = w[1] - r, x1 = w[2] + r, y1 = w[3] + r;
      let tx0, tx1, ty0, ty1;
      if (ex > 0) { tx0 = (x0 - x) / ex; tx1 = (x1 - x) / ex; }
      else if (ex < 0) { tx0 = (x1 - x) / ex; tx1 = (x0 - x) / ex; }
      else { if (x <= x0 || x >= x1) continue; tx0 = -Infinity; tx1 = Infinity; }
      if (ey > 0) { ty0 = (y0 - y) / ey; ty1 = (y1 - y) / ey; }
      else if (ey < 0) { ty0 = (y1 - y) / ey; ty1 = (y0 - y) / ey; }
      else { if (y <= y0 || y >= y1) continue; ty0 = -Infinity; ty1 = Infinity; }
      const tin = tx0 > ty0 ? tx0 : ty0, tout = tx1 < ty1 ? tx1 : ty1;
      if (tin >= tout || tout <= 0 || tin >= best || tin < -1e-9) continue;
      best = tin < 0 ? 0 : tin;
      axis = Math.abs(tx0 - ty0) < 1e-12 ? 3 : tx0 > ty0 ? 1 : 2;
    }
    if (best > 1) { x += ex; y += ey; cum += rem; pts.push(x, y, cum); break; }
    x += ex * best; y += ey * best; cum += rem * best;
    pts.push(x, y, cum);
    if (axis === 1) { x -= ex > 0 ? 1e-6 : -1e-6; dx = -dx; }
    else if (axis === 2) { y -= ey > 0 ? 1e-6 : -1e-6; dy = -dy; }
    else { x -= ex > 0 ? 1e-6 : -1e-6; y -= ey > 0 ? 1e-6 : -1e-6; dx = -dx; dy = -dy; }
    rem *= 1 - best;
  }
  return pts;
}

function hitAt(pts, cx, cy, rad, fromD) {
  const r2 = rad * rad;
  for (let i = 0; i + 5 < pts.length; i += 3) {
    const ax = pts[i], ay = pts[i + 1], ad = pts[i + 2];
    const bx = pts[i + 3], by = pts[i + 4], bd = pts[i + 5];
    if (bd <= fromD) continue;
    const sx = bx - ax, sy = by - ay, l2 = sx * sx + sy * sy;
    let t = l2 > 1e-12 ? ((cx - ax) * sx + (cy - ay) * sy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + sx * t - cx, py = ay + sy * t - cy;
    if (px * px + py * py < r2) {
      const d = ad + (bd - ad) * t;
      if (d >= fromD) return d;
    }
  }
  return -1;
}

function posAt(pts, d, out) {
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

function blocked(walls, x, y, r) {
  for (const w of walls)
    if (x > w[0] - r && x < w[2] + r && y > w[1] - r && y < w[3] + r) return true;
  return false;
}

function buildThreats(view, H) {
  const me = view.me, walls = view.maze.walls;
  const out = [];
  for (const s of view.shots) {
    if (s.owner === me.seat && s.ownerSafe) continue;
    const sp = s.speed || 4;
    const dd = Math.hypot(s.x - me.x, s.y - me.y);
    if (dd > sp * H + 150) continue;
    const L = Math.hypot(s.vx, s.vy) || 1;
    let nb = 8;
    if (s.kind === 'bullet' && s.bouncesLeft >= 0) nb = s.bouncesLeft;
    const ttlD = Math.min(s.ttl, H) * sp;
    const pts = cast(walls, s.x, s.y, s.vx / L, s.vy / L, s.radius, ttlD, nb);
    out.push({ s, pts, mis: s.kind === 'missile', frag: s.kind === 'frag', w: 1 });
  }
  for (const e of view.tanks) {
    if (!e.alive || e.seat === me.seat) continue;
    if (e.cooldown > 4 || e.gatlingLeft > 0 || e.shellId || e.weapon === 'mine') continue;
    const dd = Math.hypot(e.x - me.x, e.y - me.y);
    const spd = e.weapon === 'gatling' ? view.rules.gatlingSpeed : view.rules.bulletSpeed;
    if (dd > spd * H + 60) continue;
    const L = Math.hypot(e.dirX, e.dirY) || 1;
    const pts = cast(walls, e.x, e.y, e.dirX / L, e.dirY / L, view.rules.bulletRadius, spd * H, 4);
    if (hitAt(pts, me.x, me.y, TR + view.rules.bulletRadius + 6, 25) < 0) continue;
    out.push({ s: { speed: spd, ttl: H, radius: view.rules.bulletRadius }, pts, mis: false, frag: false, w: 0.45 });
  }
  return out;
}

function missileStep(maze, rules, o, tx, ty, walls) {
  const s = o.t.s;
  if (s.age + o.k >= rules.missileStraightTicks) {
    const mc = maze.cellAt(o.mx, o.my), tc = maze.cellAt(tx, ty);
    let wx = tx, wy = ty;
    if (mc !== tc && mc >= 0 && tc >= 0) {
      const d0 = maze.distance(mc, tc);
      if (d0 > 0) {
        const c = mc % maze.cols, r = (mc / maze.cols) | 0;
        let be = Infinity;
        for (let d = 0; d < 4; d++) {
          if (!maze.open(c, r, d)) continue;
          const nb = (r + DR[d]) * maze.cols + c + DC[d];
          if (maze.distance(nb, tc) !== d0 - 1) continue;
          const cx = (c + DC[d] + 0.5) * maze.cell, cy = (r + DR[d] + 0.5) * maze.cell;
          const e = (cx - tx) * (cx - tx) + (cy - ty) * (cy - ty);
          if (e < be) { be = e; wx = cx; wy = cy; }
        }
      }
    }
    const want = hTo(o.mx, o.my, wx, wy);
    const dd = hdiff(o.mh, want), mt = rules.missileTurn;
    o.mh = (o.mh + (dd > mt ? mt : dd < -mt ? -mt : dd)) & 4095;
  }
  const nx = o.mx + Math.cos(o.mh * U) * s.speed, ny = o.my + Math.sin(o.mh * U) * s.speed;
  if (!blocked(walls, nx, ny, s.radius)) { o.mx = nx; o.my = ny; }
  else {
    const sx = o.mx + Math.cos(o.mh * U) * s.speed;
    if (!blocked(walls, sx, o.my, s.radius)) o.mx = sx;
    else {
      const sy = o.my + Math.sin(o.mh * U) * s.speed;
      if (!blocked(walls, o.mx, sy, s.radius)) o.my = sy;
    }
  }
}

// 单步：推进一格候选状态并累积该拍危险
function tickDanger(view, th, msim, x, y, k, q) {
  let sc = 0;
  for (const o of msim) {
    if (k <= o.t.s.ttl) {
      const dx = x - o.mx, dy = y - o.my, d2 = dx * dx + dy * dy;
      const lim = TR + o.t.s.radius + 14;
      if (d2 < lim * lim) sc += 1800 / k;
      else if (d2 < (lim + 30) * (lim + 30)) sc += 70 / k;
    }
  }
  for (const t of th) {
    if (t.mis && (t.s.target === view.me.seat || t.s.target === -1 || t.s.target === undefined)) continue;
    if (k > t.s.ttl) continue;
    if (!posAt(t.pts, t.s.speed * k, q)) continue;
    const dx = x - q[0], dy = y - q[1], d2 = dx * dx + dy * dy;
    let lim = TR + t.s.radius + 5;
    if (t.frag) lim += 14;
    if (t.mis) lim += 10;
    if (d2 < lim * lim) sc += (t.w >= 1 ? 1600 : 700) / k;
    else if (d2 < (lim + 20) * (lim + 20)) sc += (t.w >= 1 ? 55 : 20) / k;
  }
  for (const m of view.mines) {
    if (m.owner === view.me.seat && m.ownerSafe) continue;
    if (!m.armed && m.armIn > k) continue;
    const dx = x - m.x, dy = y - m.y, rr = m.radius + TR + 5;
    if (dx * dx + dy * dy < rr * rr) sc += 500 / k;
  }
  return sc;
}

function stepPos(rules, walls, st, mv, tn) {
  st.h = (st.h + tn * rules.tankTurn) & 4095;
  const sp = mv > 0 ? rules.tankSpeed : mv < 0 ? -rules.tankReverseSpeed : 0;
  if (sp) {
    const nx = st.x + Math.cos(st.h * U) * sp, ny = st.y + Math.sin(st.h * U) * sp;
    if (!blocked(walls, nx, ny, 11)) { st.x = nx; st.y = ny; }
  }
}

// 两层搜索：第1层9动作固定H1拍 + 第2层再选9动作打满H2拍；返回每个首动作的避险分
function dangerScores(view, th, H) {
  const me = view.me, rules = view.rules, walls = view.maze.walls, maze = view.maze;
  const res = new Array(MOVES.length).fill(0);
  if (!th.length && !view.mines.length) return res;
  const q = [0, 0];
  const ms0 = [];
  for (const t of th) {
    if (!t.mis) continue;
    if (t.s.target !== me.seat && t.s.target !== -1 && t.s.target !== undefined) continue;
    const L = Math.hypot(t.s.vx, t.s.vy) || 1;
    ms0.push({ t, mx: t.s.x, my: t.s.y, mh: ((Math.round(Math.atan2(t.s.vy / L, t.s.vx / L) / U) % 4096) + 4096) & 4095 });
  }
  for (let i1 = 0; i1 < MOVES.length; i1++) {
    const st = { x: me.x, y: me.y, h: me.heading };
    const ms = ms0.map(o => ({ t: o.t, k: 0, mx: o.mx, my: o.my, mh: o.mh }));
    let sc = 0;
    const [mv1, tn1] = MOVES[i1];
    for (let k = 1; k <= H1; k++) {
      stepPos(rules, walls, st, mv1, tn1);
      for (const o of ms) { o.k = k; missileStep(maze, rules, o, st.x, st.y, walls); }
      sc += tickDanger(view, th, ms, st.x, st.y, k, q);
    }
    let best = Infinity;
    for (let i2 = 0; i2 < MOVES.length; i2++) {
      const st2 = { x: st.x, y: st.y, h: st.h };
      const ms2 = ms.map(o => ({ t: o.t, k: o.k, mx: o.mx, my: o.my, mh: o.mh }));
      let sc2 = sc;
      const [mv2, tn2] = MOVES[i2];
      for (let k = H1 + 1; k <= H1 + H2; k++) {
        stepPos(rules, walls, st2, mv2, tn2);
        for (const o of ms2) { o.k = k; missileStep(maze, rules, o, st2.x, st2.y, walls); }
        sc2 += tickDanger(view, th, ms2, st2.x, st2.y, k, q);
      }
      if (sc2 < best) best = sc2;
    }
    res[i1] = best;
  }
  return res;
}

function survivable(view, pts, speed, radius, T) {
  const me = view.me, rules = view.rules, walls = view.maze.walls;
  const q = [0, 0];
  const lim = TR + radius + 2;
  for (let mi = 0; mi < MOVES.length; mi++) {
    const mv = MOVES[mi][0], tn = MOVES[mi][1];
    const sp = mv > 0 ? rules.tankSpeed : mv < 0 ? -rules.tankReverseSpeed : 0;
    let x = me.x, y = me.y, h = me.heading, dead = false;
    for (let k = 1; k <= T && !dead; k++) {
      h = (h + tn * rules.tankTurn) & 4095;
      if (sp) {
        const nx = x + Math.cos(h * U) * sp, ny = y + Math.sin(h * U) * sp;
        if (!blocked(walls, nx, ny, 11)) { x = nx; y = ny; }
      }
      if (!posAt(pts, speed * k, q)) break;
      const dx = x - q[0], dy = y - q[1];
      if (dx * dx + dy * dy < lim * lim) dead = true;
    }
    if (!dead) return true;
  }
  return false;
}

function findShot(view, enemies) {
  const me = view.me, rules = view.rules, walls = view.maze.walls;
  const w = me.weapon;
  if (w === 'mine' || w === 'missile') return null;
  let radius = rules.bulletRadius, range = rules.bulletSpeed * 230, maxB = 6, speed = rules.bulletSpeed;
  if (w === 'laser') { radius = rules.laserRadius; range = rules.laserLength; maxB = 12; speed = 1e9; }
  else if (w === 'gatling') { radius = rules.gatlingRadius + 2; range = rules.gatlingSpeed * rules.gatlingLife; maxB = 6; speed = rules.gatlingSpeed; }
  else if (w === 'frag') { radius = rules.fragRadius; range = rules.fragSpeed * 150; maxB = 4; speed = rules.fragSpeed; }
  if (w === null && me.bulletsOut >= 4) range = speed * 80;
  const st = rules.tankTurn;
  let best = null;
  for (let off = -st * 13; off <= st * 13; off += st) {
    const h = (me.heading + off) & 4095;
    const dx = Math.cos(h * U), dy = Math.sin(h * U);
    const pts = cast(walls, me.x, me.y, dx, dy, radius, range, maxB);
    const selfD = hitAt(pts, me.x, me.y, TR + radius + 10, 34);
    for (const e of enemies) {
      const want = w === 'frag' ? 62 : TR - 1;
      let hd = hitAt(pts, e.x, e.y, want, 20);
      if (hd < 0) continue;
      if (w !== 'frag' && speed < 1e8) {
        const tA = hd / speed;
        const lx = e.x + e.vx * tA, ly = e.y + e.vy * tA;
        const hd2 = hitAt(pts, lx, ly, want, 20);
        if (hd2 < 0) continue;
        hd = hd2;
      }
      if (selfD >= 0 && selfD <= hd + 140) continue;
      const cost = Math.abs(off) + hd * (w === 'frag' ? 0.05 : 0.18);
      if (!best || cost < best.cost) best = { h, cost, pts, selfD, radius, speed };
    }
  }
  if (best && best.selfD >= 0 && speed < 1e8) {
    const tRet = Math.ceil(best.selfD / speed) + 8;
    if (!survivable(view, best.pts, speed, best.radius, Math.min(tRet, 60))) best = null;
  }
  if (best && w === 'gatling' && best.pts.length >= 6 && best.pts[5] < 55) best = null;
  return best;
}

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

function mineNear(view, x, y, r) {
  for (const m of view.mines) {
    if (m.owner === view.me.seat && m.ownerSafe) continue;
    const dx = x - m.x, dy = y - m.y, rr = r + m.radius;
    if (dx * dx + dy * dy < rr * rr) return true;
  }
  return false;
}

// 该位置在当前威胁下是否安全（按到达时刻校验）
function posSafeAt(view, th, x, y, tArr, q) {
  for (const t of th) {
    if (t.mis) continue;
    const tt = Math.ceil(tArr);
    if (tt > t.s.ttl) continue;
    if (!posAt(t.pts, t.s.speed * tt, q)) continue;
    const dx = x - q[0], dy = y - q[1];
    const lim = TR + t.s.radius + 8;
    if (dx * dx + dy * dy < lim * lim) return false;
  }
  return true;
}

function safest(dz) {
  let bi = 0;
  for (let i = 1; i < MOVES.length; i++) if (dz[i] < dz[bi]) bi = i;
  return bi;
}

export function act(view, seat) {
  if (!mem) reset({ seat });
  const me = view.me, rules = view.rules, maze = view.maze;
  if (!me.alive) return { move: 0, turn: 0, fire: false };
  if (view.round !== mem.round) { mem.round = view.round; mem.stuck = 0; mem.unstick = 0; }
  const walls = maze.walls;
  const myCell = maze.cellAt(me.x, me.y);
  const enemies = [];
  for (const t of view.tanks) if (t.alive && t.seat !== seat) enemies.push(t);

  const th = buildThreats(view, HH);
  const dz = dangerScores(view, th, HH);
  const q = [0, 0];

  let fire = false;
  if (me.shellId) {
    const sh = view.shots.find(s => s.id === me.shellId);
    if (sh && sh.age >= rules.fragArmTicks) {
      let near = false;
      for (const e of enemies) {
        const dx = sh.x - e.x, dy = sh.y - e.y;
        if (dx * dx + dy * dy < 78 * 78) { near = true; break; }
      }
      const dMe = Math.hypot(sh.x - me.x, sh.y - me.y);
      if (near && dMe > 120) fire = true;
      else if (sh.ttl < 30 && dMe > 160) fire = true;
      else if (sh.ttl < 8) fire = true;
    }
    if (dz[STILL] > 0) { const bi = safest(dz); return { move: MOVES[bi][0], turn: MOVES[bi][1], fire }; }
    return { move: -1, turn: 0, fire };
  }

  if (me.gatlingLeft > 0 && enemies.length) {
    let tgt = enemies[0], bd = 1e18;
    for (const e of enemies) { const dd = (e.x - me.x) ** 2 + (e.y - me.y) ** 2; if (dd < bd) { bd = dd; tgt = e; } }
    const d = hdiff(me.heading, hTo(me.x, me.y, tgt.x, tgt.y));
    let tn = Math.abs(d) <= rules.tankTurn / 2 ? 0 : d > 0 ? 1 : -1;
    let mv = Math.abs(d) < 300 ? -1 : 0; // 扫射时对正目标才后撤
    let idx = -1;
    for (let i = 0; i < MOVES.length; i++) if (MOVES[i][0] === mv && MOVES[i][1] === tn) idx = i;
    if (idx < 0 || dz[idx] > 0) idx = safest(dz);
    return { move: MOVES[idx][0], turn: MOVES[idx][1], fire: false };
  }

  let dropMine = false;
  if (me.weapon === 'mine' && me.cooldown === 0 && enemies.length) {
    for (const e of enemies) {
      const dd = Math.hypot(e.x - me.x, e.y - me.y);
      const md = maze.distance(myCell, maze.cellAt(e.x, e.y));
      if (dd < 130 || (md >= 0 && md <= 2)) { dropMine = true; break; }
    }
  }

  if (me.weapon === 'missile' && me.cooldown === 0 && enemies.length) {
    let tgt = enemies[0], bd = 1e18;
    for (const e of enemies) { const dd = (e.x - me.x) ** 2 + (e.y - me.y) ** 2; if (dd < bd) { bd = dd; tgt = e; } }
    const d = hdiff(me.heading, hTo(me.x, me.y, tgt.x, tgt.y));
    if (Math.abs(d) <= rules.tankTurn) return { move: 0, turn: d === 0 ? 0 : d > 0 ? 1 : -1, fire: true };
    return { move: 0, turn: d > 0 ? 1 : -1, fire: false };
  }

  const canShoot = me.weapon !== 'mine' && (me.weapon !== null || me.bulletsOut < rules.maxBullets);
  let shotH = -1;
  if (canShoot && enemies.length && me.cooldown <= 2) {
    const shot = findShot(view, enemies);
    if (shot) shotH = shot.h;
  }
  let goal = -1;
  {
    let bs = -1e9;
    const armed = me.weapon !== null;
    for (const cr of view.crates) {
      const cd = maze.distance(myCell, cr.cell);
      if (cd < 0) continue;
      const val = WVAL[cr.weapon] || 1;
      const s = val * 3 - cd * 2 - (armed ? 6 : 0);
      if (cd <= (val >= 4 ? 4 : 3) && s > bs) { bs = s; goal = cr.cell; }
    }
  }
  let tgt = null, td = 1e9;
  if (enemies.length) {
    for (const e of enemies) {
      const d = maze.distance(myCell, maze.cellAt(e.x, e.y));
      const de = Math.hypot(e.x - me.x, e.y - me.y);
      const key = d < 0 ? 1e9 : d * 60 + de * 0.05;
      if (key < td) { td = key; tgt = e; }
    }
  }
  // 导弹锁定转移：有导弹锁我时，逼近另一辆坦克让导弹改锁它
  let lockedOnMe = false;
  for (const s of view.shots) if (s.kind === 'missile' && s.target === seat) lockedOnMe = true;
  if (goal < 0 && tgt) {
    const tc = maze.cellAt(tgt.x, tgt.y);
    const md = maze.distance(myCell, tc);
    const aggr = enemies.length === 1 && view.roundTick > 1800;
    if ((lockedOnMe && enemies.length > 1) || md > (aggr ? 0 : 2) || md < 0) goal = tc;
    else {
      const c = myCell % maze.cols, r = (myCell / maze.cols) | 0;
      let bg = -1, bs = -1e9;
      for (let d = 0; d < 4; d++) {
        if (!maze.open(c, r, d)) continue;
        const nb = (r + DR[d]) * maze.cols + c + DC[d];
        const cc = maze.cellCenter(nb);
        if (mineNear(view, cc[0], cc[1], 30)) continue;
        const nd = maze.distance(nb, tc);
        let s = (nd >= 2 && nd <= 3 ? 10 : 0) + Math.random();
        const tArr = Math.hypot(cc[0] - me.x, cc[1] - me.y) / rules.tankSpeed;
        if (!posSafeAt(view, th, cc[0], cc[1], tArr, q)) s -= 25;
        if (s > bs) { bs = s; bg = nb; }
      }
      goal = bg >= 0 ? bg : myCell;
    }
  }

  if (mem.unstick > 0) {
    mem.unstick--;
    return { move: -1, turn: mem.unstick & 2 ? 1 : -1, fire: dropMine };
  }

  let mv = 0, tn = 0;
  if (goal >= 0) {
    const wpt = nextStep(maze, myCell, goal);
    if (!mineNear(view, wpt[0], wpt[1], 26)) {
      const want = hTo(me.x, me.y, wpt[0], wpt[1]);
      const diff = hdiff(me.heading, want);
      const wd = Math.hypot(wpt[0] - me.x, wpt[1] - me.y);
      tn = Math.abs(diff) <= rules.tankTurn / 2 ? 0 : diff > 0 ? 1 : -1;
      mv = Math.abs(diff) < (wd > 90 ? 660 : wd > 45 ? 360 : 170) ? 1 : 0;
    } else { tn = 1; mv = 1; }
  }

  if (shotH >= 0) {
    const d = hdiff(me.heading, shotH);
    if (Math.abs(d) <= rules.tankTurn && me.cooldown === 0) {
      const tn2 = d === 0 ? 0 : d > 0 ? 1 : -1;
      let i2 = -1;
      for (let i = 0; i < MOVES.length; i++) if (MOVES[i][0] === mv && MOVES[i][1] === tn2) i2 = i;
      if (i2 >= 0 && dz[i2] > 900 && d !== 0) {
        const bi = safest(dz);
        return { move: MOVES[bi][0], turn: MOVES[bi][1], fire: false };
      }
      return { move: mv, turn: tn2, fire: true };
    }
    tn = d === 0 ? 0 : d > 0 ? 1 : -1;
    if (Math.abs(d) > 250) mv = 0;
  }

  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;
  if (mv && moved < 0.3) { if (++mem.stuck > 16) { mem.stuck = 0; mem.unstick = 12; } }
  else mem.stuck = 0;

  let idx = -1;
  for (let i = 0; i < MOVES.length; i++) if (MOVES[i][0] === mv && MOVES[i][1] === tn) { idx = i; break; }
  if (idx < 0) idx = STILL;
  if (dz[idx] > 0) {
    const bi = safest(dz);
    if (dz[bi] < dz[idx]) idx = bi;
  }
  return { move: MOVES[idx][0], turn: MOVES[idx][1], fire: dropMine };
}
