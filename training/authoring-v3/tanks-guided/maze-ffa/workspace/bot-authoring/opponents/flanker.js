// flanker — midline tier: dodges incoming shots, takes flank corridors at medium distance, uses 1-bounce shots.
export const name = 'flanker';
const U = (Math.PI * 2) / 4096;
let mem = null;
export function reset(info) { mem = { seat: info.seat, lastX: 0, lastY: 0, stuck: 0, unstick: 0, unstickTurn: 1 }; }
function hdiff(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function headingTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }
function castPath(walls, x, y, dx, dy, r, maxDist, maxBounces) {
  const pts = [x, y, 0];
  let rem = maxDist, cum = 0;
  for (let b = 0; b <= maxBounces && rem > 1e-6; b++) {
    const ex = dx * rem, ey = dy * rem;
    let best = 1, axis = 0;
    for (const w of walls) {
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
function blocked(walls, x, y, r) {
  for (const w of walls) if (x > w[0] - r && x < w[2] + r && y > w[1] - r && y < w[3] + r) return true;
  return false;
}
function nextStep(maze, cur, goal) {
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
export function act(view, seat) {
  if (!mem) reset({ seat });
  const { me, maze, rules } = view;
  const walls = maze.walls;
  const cur = maze.cellAt(me.x, me.y);
  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;

  // Quick projectile dodge
  let threat = null, td = 1e9;
  for (const s of view.shots) {
    if (s.owner === seat && s.ownerSafe) continue;
    const d = Math.hypot(s.x - me.x, s.y - me.y);
    if (d < 130 && d < td) {
      const dot = (me.x - s.x) * s.vx + (me.y - s.y) * s.vy;
      if (dot > 0) { td = d; threat = s; }
    }
  }
  if (threat) {
    const cross = (me.x - threat.x) * threat.vy - (me.y - threat.y) * threat.vx;
    const dodgeAngle = Math.atan2(threat.vy, threat.vx) + (cross >= 0 ? Math.PI / 2 : -Math.PI / 2);
    const want = ((Math.round(dodgeAngle / U) % 4096) + 4096) & 4095;
    const diff = hdiff(me.heading, want);
    const nx = me.x + Math.cos(me.heading * U) * rules.tankSpeed;
    const ny = me.y + Math.sin(me.heading * U) * rules.tankSpeed;
    return {
      move: !blocked(walls, nx, ny, 12) && Math.abs(diff) < 800 ? 1 : -1,
      turn: Math.abs(diff) <= rules.tankTurn / 2 ? 0 : diff > 0 ? 1 : -1,
      fire: false,
    };
  }
  if (mem.unstick > 0) { mem.unstick--; return { move: -1, turn: mem.unstickTurn, fire: false }; }

  let foe = null, bestD = 1e9;
  for (const t of view.tanks) {
    if (!t.alive || t.seat === seat) continue;
    const d = maze.distance(cur, maze.cellAt(t.x, t.y));
    if (d < bestD) { bestD = d; foe = t; }
  }
  if (!foe) return { move: 0, turn: 0, fire: false };

  const ready = me.cooldown === 0 && (me.weapon !== null || me.bulletsOut < rules.maxBullets);
  if (me.weapon === 'missile' && ready) return { move: 0, turn: 0, fire: true };
  if (me.shellId) {
    const sh = view.shots.find(s => s.id === me.shellId);
    const det = !!(sh && Math.hypot(sh.x - foe.x, sh.y - foe.y) < 60 && Math.hypot(sh.x - me.x, sh.y - me.y) > 80);
    return { move: -1, turn: 0, fire: det };
  }

  // Try direct or 1-bounce shot at current heading or small turn
  if (ready && me.weapon !== 'mine') {
    for (const off of [0, rules.tankTurn, -rules.tankTurn, rules.tankTurn * 2, -rules.tankTurn * 2]) {
      const h = (me.heading + off) & 4095;
      const dx = Math.cos(h * U), dy = Math.sin(h * U);
      const pts = castPath(walls, me.x + dx * rules.barrelLength, me.y + dy * rules.barrelLength, dx, dy, rules.bulletRadius, rules.bulletSpeed * 110, 1);
      const hd = pathHits(pts, foe.x, foe.y, 13, 0);
      if (hd >= 0) {
        const sd = pathHits(pts, me.x, me.y, 20, 35);
        if (sd < 0 || sd > hd + 90) {
          if (off === 0) return { move: 0, turn: 0, fire: true };
          return { move: 0, turn: off > 0 ? 1 : -1, fire: false };
        }
      }
    }
  }

  let goal = maze.cellAt(foe.x, foe.y);
  if (bestD <= 1) {
    const c = cur % maze.cols, r = (cur / maze.cols) | 0;
    const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
    for (let d = 0; d < 4; d++) {
      if (!maze.open(c, r, d)) continue;
      const nb = (r + DR[d]) * maze.cols + c + DC[d];
      if (maze.distance(nb, goal) > bestD) { goal = nb; break; }
    }
  }
  const [wx, wy] = nextStep(maze, cur, goal);
  const diff = hdiff(me.heading, headingTo(me.x, me.y, wx, wy));
  const move = Math.abs(diff) < 380 ? 1 : 0;
  const turn = Math.abs(diff) <= rules.tankTurn / 2 ? 0 : diff > 0 ? 1 : -1;
  if (move > 0 && moved < 0.3) {
    if (++mem.stuck > 15) { mem.stuck = 0; mem.unstick = 10; mem.unstickTurn = Math.random() < 0.5 ? 1 : -1; }
  } else mem.stuck = 0;
  return { move, turn, fire: me.weapon === 'mine' && ready && bestD <= 2 };
}
