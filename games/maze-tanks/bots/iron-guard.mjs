// iron-guard — midline+ tier: low-self-kill safe firing, predictive bounce dodge, interior-cell positioning.
export const name = 'iron-guard';
const U = Math.PI * 2 / 4096;
const TR = 15;
const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
const ACTS = [[1,0],[1,-1],[1,1],[0,0],[0,-1],[0,1],[-1,0],[-1,-1],[-1,1]];
let mem = null;

export function reset(info) {
  mem = {seat: info.seat, round: 0, lastX: 0, lastY: 0, stuck: 0, unstick: 0, unTurn: 1, goal: -1};
}
function hd(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function headTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }
function dist2(ax, ay, bx, by) { const x = ax - bx, y = ay - by; return x * x + y * y; }
function blocked(ws, x, y, r) {
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    if (x > w[0] - r && x < w[2] + r && y > w[1] - r && y < w[3] + r) return true;
  }
  return false;
}

// Reflecting capsule raycast against axis-aligned wall rectangles.  The path is
// encoded as triples x,y,cumulative-distance so later queries stay cheap.
function castPath(ws, x, y, dx, dy, r, maxDist, maxBounces) {
  const p = [x, y, 0];
  let rem = maxDist, done = 0;
  for (let bounce = 0; bounce <= maxBounces && rem > 1e-7; bounce++) {
    const ex = dx * rem, ey = dy * rem;
    let best = 1, axis = 0;
    const minx = (ex < 0 ? x + ex : x) - r, maxx = (ex < 0 ? x : x + ex) + r;
    const miny = (ey < 0 ? y + ey : y) - r, maxy = (ey < 0 ? y : y + ey) + r;
    for (let k = 0; k < ws.length; k++) {
      const w = ws[k];
      if (w[2] < minx || w[0] > maxx || w[3] < miny || w[1] > maxy) continue;
      const x0 = w[0] - r, y0 = w[1] - r, x1 = w[2] + r, y1 = w[3] + r;
      let ax0, ax1, ay0, ay1;
      if (ex > 0) { ax0 = (x0 - x) / ex; ax1 = (x1 - x) / ex; }
      else if (ex < 0) { ax0 = (x1 - x) / ex; ax1 = (x0 - x) / ex; }
      else { if (x <= x0 || x >= x1) continue; ax0 = -Infinity; ax1 = Infinity; }
      if (ey > 0) { ay0 = (y0 - y) / ey; ay1 = (y1 - y) / ey; }
      else if (ey < 0) { ay0 = (y1 - y) / ey; ay1 = (y0 - y) / ey; }
      else { if (y <= y0 || y >= y1) continue; ay0 = -Infinity; ay1 = Infinity; }
      const tin = ax0 > ay0 ? ax0 : ay0, tout = ax1 < ay1 ? ax1 : ay1;
      if (tin >= tout || tout <= 0 || tin >= best || tin < -1e-9) continue;
      best = tin < 0 ? 0 : tin;
      axis = Math.abs(ax0 - ay0) < 1e-12 ? 3 : ax0 > ay0 ? 1 : 2;
    }
    x += ex * best; y += ey * best; done += rem * best;
    p.push(x, y, done);
    if (!axis) break;
    if (axis & 1) { x -= ex > 0 ? 1e-6 : -1e-6; dx = -dx; }
    if (axis & 2) { y -= ey > 0 ? 1e-6 : -1e-6; dy = -dy; }
    rem *= 1 - best;
  }
  return p;
}
function hitInfo(p, cx, cy, rad, after) {
  for (let i = 0; i + 3 < p.length; i += 3) {
    const ax = p[i], ay = p[i + 1], ad = p[i + 2];
    const bx = p[i + 3], by = p[i + 4], bd = p[i + 5];
    if (bd < after) continue;
    const sx = bx - ax, sy = by - ay, l2 = sx * sx + sy * sy;
    if (l2 < 1e-12) continue;
    let t = ((cx - ax) * sx + (cy - ay) * sy) / l2;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const qx = ax + sx * t - cx, qy = ay + sy * t - cy;
    if (qx * qx + qy * qy < rad * rad) {
      const d = ad + (bd - ad) * t;
      if (d >= after) return {d, seg: i / 3};
    }
  }
  return null;
}
function hitDist(p, cx, cy, rad, after) {
  const h = hitInfo(p, cx, cy, rad, after);
  return h ? h.d : -1;
}
function pointAt(p, d, out) {
  for (let i = 0; i + 3 < p.length; i += 3) {
    const ad = p[i + 2], bd = p[i + 5];
    if (d <= bd) {
      const t = bd > ad ? (d - ad) / (bd - ad) : 0;
      out[0] = p[i] + (p[i + 3] - p[i]) * t;
      out[1] = p[i + 1] + (p[i + 4] - p[i + 1]) * t;
      return true;
    }
  }
  return false;
}
function firstWallDist(p) { return p.length > 5 ? p[5] : 1e9; }

function weaponSpec(view) {
  const r = view.rules, w = view.me.weapon;
  if (w === 'laser') return {rad: r.laserRadius, range: r.laserLength, bounces: 12, speed: 1e9, spread: 0};
  if (w === 'gatling') return {rad: r.gatlingRadius, range: r.gatlingSpeed * 86, bounces: 2, speed: r.gatlingSpeed, spread: r.gatlingSpread};
  if (w === 'frag') return {rad: r.fragRadius, range: r.fragSpeed * 150, bounces: 4, speed: r.fragSpeed, spread: 0};
  return {rad: r.bulletRadius, range: r.bulletSpeed * 260, bounces: 6, speed: r.bulletSpeed, spread: 0};
}

// Roll forward each of the nine constant-control choices and score projectile
// and mine exposure.  Reflections of enemy fire are therefore handled before
// they become visible in a straight line.
function dangerTable(view, horizon) {
  const me = view.me, rs = view.rules, ws = view.maze.walls;
  const threats = [];
  for (let i = 0; i < view.shots.length; i++) {
    const s = view.shots[i];
    if (s.owner === me.seat && s.ownerSafe) continue;
    const dx = s.x - me.x, dy = s.y - me.y;
    const reach = s.speed * horizon + (s.kind === 'missile' ? 145 : 100);
    if (dx * dx + dy * dy > reach * reach) continue;
    const vl = Math.hypot(s.vx, s.vy) || 1;
    const bc = s.kind === 'bullet' ? 6 : s.kind === 'piece' ? 0 : 4;
    const path = castPath(ws, s.x, s.y, s.vx / vl, s.vy / vl, s.radius, s.speed * horizon, bc);
    const near = hitDist(path, me.x, me.y, s.kind === 'missile' ? 126 : 96, 0) >= 0;
    if (near) threats.push({s, path});
  }
  const out = new Array(ACTS.length).fill(0);
  if (!threats.length && !view.mines.length) return out;
  const q = [0, 0];
  for (let ai = 0; ai < ACTS.length; ai++) {
    const mv = ACTS[ai][0], tn = ACTS[ai][1];
    const sp = mv > 0 ? rs.tankSpeed : mv < 0 ? -rs.tankReverseSpeed : 0;
    let x = me.x, y = me.y, h = me.heading, score = 0;
    for (let k = 1; k <= horizon; k++) {
      h = (h + tn * rs.tankTurn) & 4095;
      if (sp) {
        const nx = x + Math.cos(h * U) * sp, ny = y + Math.sin(h * U) * sp;
        if (!blocked(ws, nx, ny, 12)) { x = nx; y = ny; }
      }
      for (let ti = 0; ti < threats.length; ti++) {
        const th = threats[ti];
        if (k > th.s.ttl) continue;
        if (!pointAt(th.path, th.s.speed * k, q)) continue;
        const dd = Math.sqrt(dist2(x, y, q[0], q[1]));
        const lethal = TR + th.s.radius + (th.s.kind === 'missile' ? 9 : 7);
        if (dd < lethal) score += (th.s.kind === 'piece' ? 650 : 1350) / k;
        else if (dd < lethal + 24) score += 70 / k;
      }
      for (let mi = 0; mi < view.mines.length; mi++) {
        const m = view.mines[mi];
        if (m.owner === me.seat && m.ownerSafe) continue;
        const dd = Math.sqrt(dist2(x, y, m.x, m.y));
        if (dd < m.radius + TR + 2) score += (m.armed ? 420 : 150) / k;
      }
    }
    out[ai] = score;
  }
  return out;
}

function nextCellStep(maze, cur, goal) {
  if (cur === goal) return cur;
  const c = cur % maze.cols, r = (cur / maze.cols) | 0;
  const d0 = maze.distance(cur, goal);
  let best = -1, bx = 0, by = 0, be = 1e18;
  const gc = maze.cellCenter(goal);
  for (let d = 0; d < 4; d++) {
    if (!maze.open(c, r, d)) continue;
    const nb = (r + DR[d]) * maze.cols + c + DC[d];
    if (maze.distance(nb, goal) !== d0 - 1) continue;
    const cc = maze.cellCenter(nb);
    const e = dist2(cc[0], cc[1], gc[0], gc[1]);
    if (e < be) { be = e; best = nb; bx = cc[0]; by = cc[1]; }
  }
  return best;
}

// Follow the cell-gradient, with a two-cell lookahead when the straight corridor
// is unobstructed.  This avoids the stop/turn/stop rhythm at every cell centre.
function waypoint(view, goal) {
  const maze = view.maze, me = view.me;
  const cur = maze.cellAt(me.x, me.y);
  if (cur === goal) return maze.cellCenter(goal);
  const n1 = nextCellStep(maze, cur, goal);
  if (n1 < 0) return maze.cellCenter(goal);
  let cell = n1;
  const n2 = nextCellStep(maze, n1, goal);
  if (n2 >= 0) {
    const a = maze.cellCenter(n1), b = maze.cellCenter(n2);
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const p = castPath(maze.walls, me.x, me.y, dx / len, dy / len, 9, Math.hypot(b[0] - me.x, b[1] - me.y), 0);
    if (p.length >= 6 && p[5] >= Math.hypot(b[0] - me.x, b[1] - me.y) - 3) cell = n2;
  }
  return maze.cellCenter(cell);
}

function steer(me, wx, wy, rs) {
  const want = headTo(me.x, me.y, wx, wy);
  const d = hd(me.heading, want);
  const wd = Math.hypot(wx - me.x, wy - me.y);
  const gate = wd > 92 ? 720 : wd > 45 ? 390 : 165;
  return {move: Math.abs(d) < gate ? 1 : 0, turn: Math.abs(d) <= rs.tankTurn * 0.45 ? 0 : d > 0 ? 1 : -1, diff: d, wd};
}

function shotScan(view, enemies) {
  const me = view.me, rs = view.rules;
  if (me.weapon === 'mine' || me.weapon === 'missile') return null;
  if (me.weapon === null && me.bulletsOut >= rs.maxBullets) return null;
  const spec = weaponSpec(view), ws = view.maze.walls;
  const step = rs.tankTurn;
  const span = step * (me.weapon === 'laser' ? 15 : 11);
  let best = null;
  for (let off = 0; off <= span; off += step) {
    for (let si = 0; si < (off ? 2 : 1); si++) {
      const sign = si === 0 ? 1 : -1;
      const h = (me.heading + sign * off) & 4095;
      const dx = Math.cos(h * U), dy = Math.sin(h * U);
      const mx = me.x + dx * rs.barrelLength, my = me.y + dy * rs.barrelLength;
      if (blocked(ws, mx, my, spec.rad)) continue;
      const path = castPath(ws, mx, my, dx, dy, spec.rad, spec.range, spec.bounces);
      let hit = null;
      for (let ei = 0; ei < enemies.length; ei++) {
        const e = enemies[ei];
        let radius = TR - 1 + spec.rad * 0.35 + (spec.spread ? 3 : 0);
        let first = hitInfo(path, e.x, e.y, radius, 0);
        if (!first) continue;
        let travel = spec.speed > 1e8 ? 0 : first.d / spec.speed;
        let lx = e.x + e.vx * travel, ly = e.y + e.vy * travel;
        let led = hitInfo(path, lx, ly, radius, 0);
        if (!led) continue;
        travel = spec.speed > 1e8 ? 0 : led.d / spec.speed;
        if (!hit || led.d < hit.d) hit = {d: led.d, seg: led.seg, e, travel};
      }
      if (!hit) continue;
      if (me.weapon === 'gatling' && (hit.seg > 1 || hit.d > 360)) continue;
      if (me.weapon === 'frag' && hit.seg > 2) continue;
      let selfD = hitDist(path, me.x, me.y, TR + 5, 31);
      const probes = [
        [me.x + me.dirX * rs.tankSpeed * 14, me.y + me.dirY * rs.tankSpeed * 14],
        [me.x + me.dirX * rs.tankSpeed * 30, me.y + me.dirY * rs.tankSpeed * 30],
        [me.x - me.dirY * 34, me.y + me.dirX * 34],
        [me.x + me.dirY * 34, me.y - me.dirX * 34]
      ];
      for (const pr of probes) {
        const sd = hitDist(path, pr[0], pr[1], TR + 4, 31);
        if (sd >= 0 && (selfD < 0 || sd < selfD)) selfD = sd;
      }
      if (selfD >= 0 && selfD < hit.d - 2) continue;
      if (selfD >= 0 && selfD < hit.d + 170 && hit.seg > 0) continue;
      const turnCost = off / step;
      const quality = 900 - turnCost * (me.weapon === 'laser' ? 28 : 76) - hit.travel * 5.2 - hit.seg * (me.weapon === 'laser' ? 20 : 92) - hit.d * 0.09;
      if (!best || quality > best.quality) best = {heading: h, off, quality, hitD: hit.d, seg: hit.seg};
    }
  }
  return best;
}

function directClear(view, e) {
  const me = view.me;
  const dx = e.x - me.x, dy = e.y - me.y;
  const l = Math.hypot(dx, dy) || 1;
  const p = castPath(view.maze.walls, me.x, me.y, dx / l, dy / l, view.rules.bulletRadius + 1, l, 0);
  return p.length >= 6 && p[5] >= l - 3;
}

function crateGoal(view, targetCell, targetD) {
  const me = view.me, maze = view.maze;
  if (me.weapon !== null || me.gatlingLeft) return -1;
  const cur = maze.cellAt(me.x, me.y);
  let bestCell = -1, bestScore = -1e9;
  const value = {laser: 9.5, missile: 7, gatling: 3.5, frag: 6, mine: 0.5};
  for (let i = 0; i < view.crates.length; i++) {
    const c = view.crates[i];
    const d = maze.distance(cur, c.cell);
    if (d < 0 || d > 5) continue;
    const onward = maze.distance(c.cell, targetCell);
    const score = (value[c.weapon] || 3) * 2 - d * 1.5 - Math.max(0, onward - targetD) * 1.4;
    if (score > bestScore) { bestScore = score; bestCell = c.cell; }
  }
  return bestScore > 0.5 ? bestCell : -1;
}

function chooseTarget(view, enemies) {
  const me = view.me, maze = view.maze, cur = maze.cellAt(me.x, me.y);
  let best = null, bs = -1e9;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i], ec = maze.cellAt(e.x, e.y);
    const d = maze.distance(cur, ec);
    const los = directClear(view, e) ? 1 : 0;
    const score = -d * 8 + los * 12 - (e.weapon === 'laser' ? 3 : 0) + (e.cooldown > 3 ? 2 : 0);
    if (score > bs) { bs = score; best = {e, d, cell: ec}; }
  }
  return best;
}


function edgeOf(maze, cell) {
  const c = cell % maze.cols, r = (cell / maze.cols) | 0;
  return Math.min(c, maze.cols - 1 - c, r, maze.rows - 1 - r);
}
function inwardGoal(maze, cur) {
  let best = cur, bs = 1e9;
  for (let i = 0; i < maze.cols * maze.rows; i++) {
    if (edgeOf(maze, i) < 1) continue;
    const c = i % maze.cols, r = (i / maze.cols) | 0;
    const openN = (maze.open(c, r, 0) ? 1 : 0) + (maze.open(c, r, 1) ? 1 : 0) + (maze.open(c, r, 2) ? 1 : 0) + (maze.open(c, r, 3) ? 1 : 0);
    if (openN < 2) continue;
    const d = maze.distance(cur, i);
    if (d < 0) continue;
    const score = d * 20 - openN - edgeOf(maze, i) * 2;
    if (score < bs) { bs = score; best = i; }
  }
  return best;
}

export function act(view, seat) {
  if (!mem) reset({seat});
  const me = view.me, rs = view.rules, maze = view.maze;
  if (view.round !== mem.round) { mem.round = view.round; mem.stuck = 0; mem.unstick = 0; mem.goal = -1; }
  const enemies = [];
  for (let i = 0; i < view.tanks.length; i++) if (view.tanks[i].alive && view.tanks[i].seat !== seat) enemies.push(view.tanks[i]);
  const danger = dangerTable(view, 28);
  const pick = (wantMove, wantTurn, fire) => {
    let wi = 3;
    for (let i = 0; i < ACTS.length; i++) if (ACTS[i][0] === wantMove && ACTS[i][1] === wantTurn) { wi = i; break; }
    let bi = wi, bv = danger[wi];
    for (let i = 0; i < ACTS.length; i++) {
      const pref = i === wi ? 0 : ACTS[i][0] === wantMove ? 5 : 12;
      const cur = danger[i] + pref;
      if (cur < bv) { bv = cur; bi = i; }
    }
    if (danger[wi] > 0 && bi !== wi) return {move: ACTS[bi][0], turn: ACTS[bi][1], fire: false};
    return {move: wantMove, turn: wantTurn, fire};
  };
  if (!me.alive || !enemies.length) return {move: 0, turn: 0, fire: false};

  if (mem.unstick > 0) {
    mem.unstick--;
    return pick(-1, mem.unTurn, false);
  }

  const sel = chooseTarget(view, enemies);
  const target = sel.e, targetD = sel.d, myCell = maze.cellAt(me.x, me.y);
  const reposition = view.roundTick < 145 && edgeOf(maze, myCell) === 0;

  if (me.shellId) {
    const sh = view.shots.find(s => s.id === me.shellId);
    let detonate = false;
    if (sh) {
      let nearest = 1e9;
      for (const e of enemies) {
        const dd = Math.sqrt(dist2(sh.x, sh.y, e.x, e.y));
        if (dd < nearest) nearest = dd;
      }
      const sd = Math.sqrt(dist2(sh.x, sh.y, me.x, me.y));
      detonate = nearest < (sh.ttl < 12 ? 76 : 60) && sd > 168;
      if (sh.ttl <= 2 && nearest < 95 && sd > 185) detonate = true;
    }
    return pick(-1, 0, detonate);
  }

  const canUseGun = me.weapon !== 'mine' && (me.weapon !== null || me.bulletsOut < rs.maxBullets);
  if (!reposition && canUseGun && me.cooldown <= 3) {
    const shot = shotScan(view, enemies);
    if (shot && shot.quality > 120) {
      const d = hd(me.heading, shot.heading);
      if (d === 0 && me.cooldown === 0) return pick(0, 0, true);
      return pick(0, d === 0 ? 0 : d > 0 ? 1 : -1, false);
    }
  }

  if (me.weapon === 'missile' && me.cooldown === 0 && targetD >= 2 && targetD <= 5) return pick(0, 0, true);
  const mineNow = me.weapon === 'mine' && me.cooldown === 0 && targetD <= 3;

  let goal = reposition ? inwardGoal(maze, myCell) : maze.cellAt(target.x, target.y);
  const cg = reposition ? -1 : crateGoal(view, goal, targetD);
  if (cg >= 0) goal = cg;
  else if (targetD <= 1) {
    const c = myCell % maze.cols, r = (myCell / maze.cols) | 0;
    for (let d = 0; d < 4; d++) {
      if (!maze.open(c, r, d)) continue;
      const nb = (r + DR[d]) * maze.cols + c + DC[d];
      if (maze.distance(nb, maze.cellAt(target.x, target.y)) > targetD) { goal = nb; break; }
    }
  }

  const wp = waypoint(view, goal);
  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;
  const st = steer(me, wp[0], wp[1], rs);
  if (st.move && moved < 0.28) {
    if (++mem.stuck > 17) {
      mem.stuck = 0; mem.unstick = 11 + Math.floor(Math.random() * 8);
      mem.unTurn = Math.random() < 0.5 ? -1 : 1;
    }
  } else mem.stuck = 0;

  let mv = st.move, tn = st.turn;
  if (view.roundTick > 1800 && targetD > 1 && Math.abs(st.diff) < 900) mv = 1;
  return pick(mv, tn, mineNow);
}
