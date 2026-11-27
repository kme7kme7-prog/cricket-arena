// provenance: games/maze-tanks/bots/hunter.mjs
// hunter — the aggressive example bot.
// Style: rush. Chases the nearest enemy through the maze along the shortest
// path, turns its barrel at them as soon as there is a straight (or one-bounce)
// line, and fires a lot. Only dodges when a projectile is about to hit it.
// Picks up power-ups that lie on its way and fires them almost immediately.

export const name = 'hunter';

const U = (Math.PI * 2) / 4096;
let mem = null;

export function reset(info) {
  mem = { seat: info.seat, lastX: 0, lastY: 0, stuck: 0, unstick: 0, unstickTurn: 1 };
}

function castPath(walls, x, y, dx, dy, r, maxDist, maxBounces) {
  const pts = [x, y, 0];
  let rem = maxDist, cum = 0;
  for (let b = 0; b <= maxBounces && rem > 1e-6; b++) {
    const ex = dx * rem, ey = dy * rem;
    const bx0 = (ex < 0 ? x + ex : x) - r, bx1 = (ex < 0 ? x : x + ex) + r;
    const by0 = (ey < 0 ? y + ey : y) - r, by1 = (ey < 0 ? y : y + ey) + r;
    let best = 1, axis = 0;
    for (const w of walls) {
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
    if (px * px + py * py < rad * rad) { const d = ad + (bd - ad) * t; if (d >= fromDist) return d; }
  }
  return -1;
}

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

const MOVES = [];
for (const m of [1, 0, -1]) for (const t of [0, -1, 1]) MOVES.push([m, t]);
const STILL = MOVES.findIndex((m) => m[0] === 0 && m[1] === 0);

/** For each of the 9 constant moves: how badly do we get hit in the next `horizon` ticks? */
function dangers(view, horizon) {
  const { me, rules } = view;
  const walls = view.maze.walls;
  const threats = [];
  for (const s of view.shots) {
    if (s.owner === me.seat && s.ownerSafe) continue;
    if (Math.hypot(s.x - me.x, s.y - me.y) > s.speed * horizon + 60) continue;
    const len = Math.hypot(s.vx, s.vy) || 1;
    const pts = castPath(walls, s.x, s.y, s.vx / len, s.vy / len, s.radius, s.speed * horizon, 5);
    if (pathHits(pts, me.x, me.y, 60, 0) >= 0) threats.push({ pts, s });
  }
  const res = new Array(MOVES.length).fill(0);
  if (!threats.length) return res;
  const q = [0, 0];
  for (let mi = 0; mi < MOVES.length; mi++) {
    const sp = MOVES[mi][0] > 0 ? rules.tankSpeed : MOVES[mi][0] < 0 ? -rules.tankReverseSpeed : 0;
    let x = me.x, y = me.y, h = me.heading, score = 0;
    for (let k = 1; k <= horizon; k++) {
      h = (h + MOVES[mi][1] * rules.tankTurn) & 4095;
      if (sp) { const nx = x + Math.cos(h * U) * sp, ny = y + Math.sin(h * U) * sp; if (!blocked(walls, nx, ny, 11)) { x = nx; y = ny; } }
      for (const th of threats) {
        if (k > th.s.ttl || !pathAt(th.pts, th.s.speed * k, q)) continue;
        if (Math.hypot(x - q[0], y - q[1]) < 17 + th.s.radius) score += 1000 / k;
      }
    }
    res[mi] = score;
  }
  return res;
}

function hdiff(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function headingTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }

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

/** Does a bullet fired along heading h hit `t` before coming back to me? */
function shotHits(view, h, t, bounces) {
  const { me, rules } = view;
  const dx = Math.cos(h * U), dy = Math.sin(h * U);
  const r = me.weapon === 'laser' ? rules.laserRadius : rules.bulletRadius;
  const range = me.weapon === 'laser' ? rules.laserLength : rules.bulletSpeed * 140;
  const mx = me.x + dx * rules.barrelLength, my = me.y + dy * rules.barrelLength;
  const pts = castPath(view.maze.walls, mx, my, dx, dy, r, range, me.weapon === 'laser' ? 10 : bounces);
  const hd = pathHits(pts, t.x, t.y, 12, 0);
  if (hd < 0) return false;
  if (me.weapon === 'laser') return pathHits(pts, me.x, me.y, 16, 25) < 0;
  // short range and aimed at the centre: a sure hit, and the bullet stops in the target,
  // so what it would do after a miss does not matter (without this, two hunters face
  // each other point-blank forever, both afraid of the rebound)
  // only a direct shot (target reached before the first wall bounce) counts
  if (hd < 45 && hd <= pts[5] && pathHits(pts, t.x, t.y, 6, 0) >= 0) return true;
  // a miss keeps bouncing: refuse shots whose longer path comes back through where we are
  // (or 2 cells ahead of us, since this bot likes to charge) within ~3 seconds
  const longPts = castPath(view.maze.walls, mx, my, dx, dy, r, rules.bulletSpeed * 150, 8);
  const ahead = 2 * view.maze.cell;
  const sd = Math.min(...[pathHits(longPts, me.x, me.y, 22, 30), pathHits(longPts, me.x + me.dirX * ahead / 2, me.y + me.dirY * ahead / 2, 22, 30)].map((v) => (v < 0 ? 1e9 : v)));
  return sd > hd + 150;
}

export function act(view, seat) {
  if (!mem) reset({ seat });
  const me = view.me;
  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;
  const dz = dangers(view, 20);
  // stuck (pushing into a wall corner or another tank)? back out for a moment
  if (mem.unstick > 0) { mem.unstick--; return pickSafe({ move: -1, turn: mem.unstickTurn, fire: false }, dz); }
  const a = decide(view, seat, dz);
  if (a.move > 0 && moved < 0.3) {
    // randomised escape: Math.random is seeded per seat by the runner, so two copies of
    // this bot on a symmetric map stop mirroring each other (otherwise they deadlock forever)
    if (++mem.stuck > 15) { mem.stuck = 0; mem.unstick = 6 + Math.floor(Math.random() * 18); mem.unstickTurn = Math.random() < 0.5 ? 1 : -1; }
  } else mem.stuck = 0;
  return pickSafe(a, dz);
}

function pickSafe(a, dz) {
  // never walk into a projectile: if the chosen move is dangerous, take the safest one
  let idx = MOVES.findIndex((m) => m[0] === (a.move || 0) && m[1] === (a.turn || 0));
  let bi = idx;
  for (let i = 0; i < MOVES.length; i++) if (dz[i] < dz[bi]) bi = i;
  if (dz[bi] < dz[idx]) return { move: MOVES[bi][0], turn: MOVES[bi][1], fire: a.fire && dz[idx] === 0 };
  return a;
}

function decide(view, seat, dz) {
  const { me, rules, maze } = view;
  const myCell = maze.cellAt(me.x, me.y);
  let target = null, bestD = 1e9;
  for (const e of view.tanks) {
    if (!e.alive || e.seat === seat) continue;
    const d = maze.distance(myCell, maze.cellAt(e.x, e.y));
    if (d < bestD) { bestD = d; target = e; }
  }


  if (me.shellId) {
    const shell = view.shots.find((s) => s.id === me.shellId);
    const fire = !!(shell && target && Math.hypot(shell.x - target.x, shell.y - target.y) < 60 && Math.hypot(shell.x - me.x, shell.y - me.y) > 80);
    return { move: -1, turn: 0, fire };
  }

  if (!target) return { move: 0, turn: 0, fire: false };

  const ready = me.cooldown === 0 && (me.weapon !== null || me.bulletsOut < rules.maxBullets);
  // fire missiles right away, drop mines when the enemy is close
  if (me.weapon === 'missile' && ready) return { move: 0, turn: 0, fire: true };
  const mineNow = me.weapon === 'mine' && ready && bestD <= 2;

  // straight-line / one-bounce shot available at the current heading?
  if (ready && me.weapon !== 'mine' && shotHits(view, me.heading, target, 1)) return { move: 0, turn: 0, fire: true };

  // enemy visible in a straight line: turn towards it. "Visible" uses a ray as
  // fat as a bullet, otherwise we see past a wall corner a bullet cannot pass
  const hTo = headingTo(me.x, me.y, target.x, target.y);
  const direct = castPath(maze.walls, me.x, me.y, Math.cos(hTo * U), Math.sin(hTo * U), rules.bulletRadius + 1, Math.hypot(target.x - me.x, target.y - me.y), 0);
  const los = direct.length === 6 && direct[5] >= Math.hypot(target.x - me.x, target.y - me.y) - 1;
  if (los && bestD <= 4 && view.tick >= (mem.noLosUntil || 0)) {
    const d = hdiff(me.heading, hTo);
    // aimed straight at a visible enemy but the shot was refused (it would come
    // back at us): stop insisting on the straight line for a while and take the
    // maze path instead. Without this the bot flips between "aim" and "chase"
    // every few ticks and turns on the spot forever.
    if (Math.abs(d) <= rules.tankTurn / 2 && ready && me.weapon !== 'mine') mem.noLosUntil = view.tick + 40;
    else return { move: Math.abs(d) < 300 && bestD > 1 ? 1 : 0, turn: Math.abs(d) <= rules.tankTurn / 2 ? 0 : d > 0 ? 1 : -1, fire: mineNow };
  }

  // otherwise chase (via crates that are on the way)
  let goal = maze.cellAt(target.x, target.y);
  if (me.weapon === null) for (const c of view.crates) {
    const viaD = maze.distance(myCell, c.cell);
    if (viaD >= 0 && viaD + maze.distance(c.cell, goal) <= bestD + 1) { goal = c.cell; break; }
  }
  const [wx, wy] = nextWaypoint(maze, me, goal);
  const want = headingTo(me.x, me.y, wx, wy);
  const d = hdiff(me.heading, want);
  // turning radius ~34 units: near the waypoint, point straighter before driving
  const wd = Math.hypot(wx - me.x, wy - me.y);
  const maxOff = wd > 90 ? 700 : wd > 45 ? 380 : 160;
  return { move: Math.abs(d) < maxOff ? 1 : 0, turn: Math.abs(d) <= rules.tankTurn / 2 ? 0 : d > 0 ? 1 : -1, fire: mineNow };
}
