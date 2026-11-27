// provenance: games/maze-tanks/bots/ricochet.mjs
// ricochet — the "thinking" example bot.
// Style: calculated. Simulates bullet paths with wall bounces and only fires
// when a (possibly multi-bounce) shot is predicted to hit an enemy without
// coming back at itself first. Dodges incoming projectiles by simulating its
// own candidate moves a few ticks ahead. Grabs nearby power-ups and keeps a
// medium distance instead of rushing in.
//
// Single file, no imports: everything it needs comes from `view`.

export const name = 'ricochet';

const U = (Math.PI * 2) / 4096;          // radians per heading unit
const TANK_R = 15;                       // rough tank radius for predictions
let mem = null;

export function reset(info) {
  mem = { seat: info.seat, lastX: 0, lastY: 0, stuck: 0, unstick: 0, round: 0 };
}

// ---------------------------------------------------------------- toolkit --

/** Cast a ray with radius r, bouncing off walls. Returns flat [x, y, cumDist, ...]. */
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

/** First path distance (>= fromDist) at which the path comes within rad of (cx, cy); -1 if never. */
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

/** Point at distance d along the path. */
function pathAt(pts, d, out) {
  for (let i = 0; i + 3 < pts.length; i += 3) {
    const ad = pts[i + 2], bd = pts[i + 5];
    if (d <= bd) {
      const t = bd > ad ? (d - ad) / (bd - ad) : 0;
      out[0] = pts[i] + (pts[i + 3] - pts[i]) * t; out[1] = pts[i + 1] + (pts[i + 4] - pts[i + 1]) * t;
      return true;
    }
  }
  return false; // path ended (bullet would have expired)
}

function blocked(walls, x, y, r) {
  for (const w of walls) if (x > w[0] - r && x < w[2] + r && y > w[1] - r && y < w[3] + r) return true;
  return false;
}

function hdiff(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function headingTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }

/** Next waypoint (cell centre) towards cell `goal`. */
function nextWaypoint(maze, me, goal) {
  const cur = maze.cellAt(me.x, me.y);
  if (cur === goal) return maze.cellCenter(goal);
  const c = cur % maze.cols, r = (cur / maze.cols) | 0;
  const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
  const d0 = maze.distance(cur, goal);
  for (let d = 0; d < 4; d++) {
    if (!maze.open(c, r, d)) continue;
    const nb = (r + DR[d]) * maze.cols + c + DC[d];
    if (maze.distance(nb, goal) === d0 - 1) return maze.cellCenter(nb);
  }
  return maze.cellCenter(goal);
}

/** Steering towards a point: returns {move, turn}. */
function steer(me, tx, ty, rules) {
  const dist = Math.hypot(tx - me.x, ty - me.y);
  if (dist < 6) return { move: 0, turn: 0 }; // arrived
  const want = headingTo(me.x, me.y, tx, ty);
  const d = hdiff(me.heading, want);
  const turn = Math.abs(d) <= rules.tankTurn / 2 ? 0 : d > 0 ? 1 : -1;
  // the tank turns on a ~34-unit radius while driving: close to the target point,
  // driving and turning at once only orbits it. The closer it is, the straighter
  // we must point before moving (otherwise: turn in place first).
  const maxOff = dist > 90 ? 700 : dist > 45 ? 380 : 160;
  const move = Math.abs(d) < maxOff ? 1 : 0;
  return { move, turn };
}

const MOVES = [];
for (const m of [1, 0, -1]) for (const t of [0, -1, 1]) MOVES.push([m, t]);

/** Danger score for each candidate move (lower is better). */
function dangers(view, horizon) {
  const { me, rules } = view;
  const walls = view.maze.walls;
  const threats = [];
  for (const s of view.shots) {
    if (s.owner === me.seat && s.ownerSafe) continue;
    const dist0 = Math.hypot(s.x - me.x, s.y - me.y);
    if (dist0 > s.speed * horizon + 80) continue;
    const len = Math.hypot(s.vx, s.vy) || 1;
    const pts = castPath(walls, s.x, s.y, s.vx / len, s.vy / len, s.radius, s.speed * horizon, 6);
    if (pathHits(pts, me.x, me.y, 70, 0) < 0) continue;
    threats.push({ pts, s });
  }
  const res = new Array(MOVES.length).fill(0);
  if (!threats.length && !view.mines.length) return res;
  const p = [0, 0], q = [0, 0];
  for (let mi = 0; mi < MOVES.length; mi++) {
    let score = 0;
    const move = MOVES[mi][0], turn = MOVES[mi][1];
    const sp = move > 0 ? rules.tankSpeed : move < 0 ? -rules.tankReverseSpeed : 0;
    let x = me.x, y = me.y, h = me.heading;
    for (let k = 1; k <= horizon; k++) {
      // advance the prediction by one tick (tank model: turn, then move unless a wall blocks)
      h = (h + turn * rules.tankTurn) & 4095;
      if (sp !== 0) {
        const nx = x + Math.cos(h * U) * sp, ny = y + Math.sin(h * U) * sp;
        if (!blocked(walls, nx, ny, 11)) { x = nx; y = ny; }
      }
      p[0] = x; p[1] = y;
      for (const th of threats) {
        if (k > th.s.ttl) continue;
        if (!pathAt(th.pts, th.s.speed * k, q)) continue;
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        const lim = TANK_R + th.s.radius + 3;
        if (d < lim) score += 1000 / k;
        else if (d < lim + 12) score += 30 / k;
      }
      for (const m of view.mines) {
        if (m.owner === me.seat && m.ownerSafe) continue;
        if (Math.hypot(p[0] - m.x, p[1] - m.y) < m.radius + TANK_R) score += 200 / k;
      }
    }
    res[mi] = score;
  }
  return res;
}

// ------------------------------------------------------------------- bot --

export function act(view, seat) {
  if (!mem) reset({ seat });
  const { me, rules, maze } = view;
  const walls = maze.walls;
  if (view.round !== mem.round) { mem.round = view.round; mem.stuck = 0; }

  const enemies = view.tanks.filter((t) => t.alive && t.seat !== seat);
  const myCell = maze.cellAt(me.x, me.y);
  let target = null, bestD = 1e9;
  for (const e of enemies) {
    const d = maze.distance(myCell, maze.cellAt(e.x, e.y));
    if (d < bestD) { bestD = d; target = e; }
  }

  // 1) safety first
  const dz = dangers(view, 18);
  const stillIdx = MOVES.findIndex((m) => m[0] === 0 && m[1] === 0);
  if (dz[stillIdx] > 0) {
    let bi = 0;
    for (let i = 1; i < MOVES.length; i++) if (dz[i] < dz[bi]) bi = i;
    if (dz[bi] < dz[stillIdx]) return { move: MOVES[bi][0], turn: MOVES[bi][1], fire: false };
  }

  // 2) frag shell in flight: detonate near an enemy
  if (me.shellId) {
    const shell = view.shots.find((s) => s.id === me.shellId);
    let fire = false;
    if (shell && target) {
      const d = Math.hypot(shell.x - target.x, shell.y - target.y);
      if (d < 55 && Math.hypot(shell.x - me.x, shell.y - me.y) > 90) fire = true;
    }
    return { move: -1, turn: 0, fire };
  }

  // 3) look for a shot — only when the gun can fire soon. With all bullets out
  // (they live 10 s) aiming is pointless: keep moving and dodging instead.
  if (target && canFire(view) && me.cooldown <= 4) {
    const shot = findShot(view, target);
    if (shot) {
      const d = hdiff(me.heading, shot.heading);
      const aligned = d === 0;
      if (aligned && me.cooldown === 0) return { move: 0, turn: 0, fire: true };
      // aligned but still cooling down: hold the aim (turning would overshoot and jitter)
      return { move: 0, turn: aligned ? 0 : d > 0 ? 1 : -1, fire: false };
    }
  }

  // 4) power-up nearby?
  let goalCell = -1;
  if (me.weapon === null && !me.gatlingLeft) {
    let bc = 1e9;
    for (const c of view.crates) {
      const d = maze.distance(myCell, c.cell);
      if (d >= 0 && d <= 3 && d < bc) { bc = d; goalCell = c.cell; }
    }
  }
  // 5) otherwise approach to ~2 cells of the target, or wander
  if (goalCell < 0 && target) {
    if (bestD > 2) goalCell = maze.cellAt(target.x, target.y);
    else {
      // too close: back off to a neighbouring cell farther from the target
      const tc = maze.cellAt(target.x, target.y);
      const c = myCell % maze.cols, r = (myCell / maze.cols) | 0;
      const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
      for (let d = 0; d < 4; d++) {
        if (!maze.open(c, r, d)) continue;
        const nb = (r + DR[d]) * maze.cols + c + DC[d];
        if (maze.distance(nb, tc) > bestD) { goalCell = nb; break; }
      }
      if (goalCell < 0) goalCell = myCell;
    }
  }
  if (goalCell < 0) goalCell = myCell;

  // missile: just launch it, it homes by itself
  const fireMissile = me.weapon === 'missile' && bestD >= 2 && me.cooldown === 0;
  const dropMine = me.weapon === 'mine' && target && bestD <= 3 && me.cooldown === 0;

  let [wx, wy] = nextWaypoint(maze, me, goalCell);
  // stuck handling
  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;
  if (mem.unstick > 0) { mem.unstick--; return { move: -1, turn: 1, fire: fireMissile || dropMine }; }
  const s = steer(me, wx, wy, rules);
  if (s.move && moved < 0.3) { if (++mem.stuck > 20) { mem.stuck = 0; mem.unstick = 12; } } else mem.stuck = 0;
  // pick a safe move close to the desired one
  let idx = MOVES.findIndex((m) => m[0] === s.move && m[1] === s.turn);
  if (dz[idx] > 0) {
    let bi = idx;
    for (let i = 0; i < MOVES.length; i++) if (dz[i] < dz[bi]) bi = i;
    idx = bi;
  }
  return { move: MOVES[idx][0], turn: MOVES[idx][1], fire: fireMissile || dropMine };
}

function canFire(view) {
  const me = view.me;
  if (me.weapon === 'mine') return false;
  if (me.weapon === null) return me.bulletsOut < view.rules.maxBullets;
  return true;
}

/** Search headings near the current one for a shot that hits `target` first. */
function findShot(view, target) {
  const { me, rules } = view;
  const walls = view.maze.walls;
  const w = me.weapon;
  if (w === 'mine' || w === 'missile') return null;
  let radius = rules.bulletRadius, range = rules.bulletSpeed * 160, bounces = 4, speed = rules.bulletSpeed;
  if (w === 'laser') { radius = rules.laserRadius; range = rules.laserLength; bounces = 12; speed = 1e9; }
  if (w === 'gatling') { radius = rules.gatlingRadius; range = rules.gatlingSpeed * rules.gatlingLife; bounces = 3; speed = rules.gatlingSpeed; }
  if (w === 'frag') { radius = rules.fragRadius; range = rules.fragSpeed * 120; bounces = 3; speed = rules.fragSpeed; }
  // Only test headings we can actually reach by turning in place: current heading
  // ± k * tankTurn. Sampling a finer grid relative to the current heading aliases:
  // after each turn the grid shifts, the best sample jumps to the other side and
  // the tank shakes left/right forever.
  const span = rules.tankTurn * 8, stepH = rules.tankTurn;
  let best = null;
  for (let off = 0; off <= span; off += stepH) {
    for (const sgn of off === 0 ? [1] : [1, -1]) {
      const h = (me.heading + sgn * off) & 4095;
      const dx = Math.cos(h * U), dy = Math.sin(h * U);
      const mx = me.x + dx * rules.barrelLength, my = me.y + dy * rules.barrelLength;
      if (blocked(walls, mx, my, radius)) continue;
      const pts = castPath(walls, mx, my, dx, dy, radius, range, bounces);
      // where will the target be when the bullet arrives? simple linear lead
      let hitD = pathHits(pts, target.x, target.y, TANK_R - 2, 0);
      if (hitD < 0) continue;
      const tArr = speed > 1e8 ? 0 : hitD / speed;
      const lx = target.x + target.vx * tArr, ly = target.y + target.vy * tArr;
      hitD = pathHits(pts, lx, ly, TANK_R - 2, 0);
      if (hitD < 0) continue;
      const selfD = pathHits(pts, me.x, me.y, TANK_R + 4, 40);
      if (selfD >= 0 && selfD < hitD + 60) continue;
      // friendly fire to other enemies is fine; prefer short paths when turn cost equal
      if (!best || off < best.off) best = { heading: h, off, dist: hitD };
    }
    if (best) break;
  }
  return best;
}
