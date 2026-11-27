// vortex-sniper — strong tier: wide-angle bank-shot hunter with lead prediction, strict self-safety, spacing kite.
export const name = 'vortex-sniper';
const U = (Math.PI * 2) / 4096;
const TANK_R = 15;
let mem = null;
export function reset(info) { mem = { seat: info.seat, lastX: 0, lastY: 0, stuck: 0, unstick: 0, round: 0 }; }
function hdiff(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function headingTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }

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
const MOVES = [[1,0],[1,-1],[1,1],[0,0],[0,-1],[0,1],[-1,0],[-1,-1],[-1,1]];
function dangers(view, horizon) {
  const { me, rules } = view;
  const walls = view.maze.walls;
  const threats = [];
  for (const s of view.shots) {
    if (s.owner === me.seat && s.ownerSafe) continue;
    if (Math.hypot(s.x - me.x, s.y - me.y) > s.speed * horizon + 90) continue;
    const len = Math.hypot(s.vx, s.vy) || 1;
    const pts = castPath(walls, s.x, s.y, s.vx / len, s.vy / len, s.radius, s.speed * horizon, 6);
    if (pathHits(pts, me.x, me.y, 78, 0) >= 0) threats.push({ pts, s });
  }
  const res = new Array(MOVES.length).fill(0);
  if (!threats.length && !view.mines.length) return res;
  const q = [0, 0];
  for (let mi = 0; mi < MOVES.length; mi++) {
    const [mv, tn] = MOVES[mi];
    const sp = mv > 0 ? rules.tankSpeed : mv < 0 ? -rules.tankReverseSpeed : 0;
    let x = me.x, y = me.y, h = me.heading, sc = 0;
    for (let k = 1; k <= horizon; k++) {
      h = (h + tn * rules.tankTurn) & 4095;
      if (sp) { const nx = x + Math.cos(h * U) * sp, ny = y + Math.sin(h * U) * sp; if (!blocked(walls, nx, ny, 11)) { x = nx; y = ny; } }
      for (const th of threats) {
        if (k > th.s.ttl || !pathAt(th.pts, th.s.speed * k, q)) continue;
        const d = Math.hypot(x - q[0], y - q[1]);
        const lim = TANK_R + th.s.radius + 4;
        if (d < lim) sc += 1400 / k;
        else if (d < lim + 16) sc += 40 / k;
      }
      for (const m of view.mines) {
        if (m.owner === me.seat && m.ownerSafe) continue;
        if (Math.hypot(x - m.x, y - m.y) < m.radius + TANK_R + 3) sc += 300 / k;
      }
    }
    res[mi] = sc;
  }
  return res;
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
function findSniperShot(view, enemies) {
  const { me, rules } = view;
  const walls = view.maze.walls;
  const w = me.weapon;
  if (w === 'mine' || w === 'missile') return null;
  let radius = rules.bulletRadius, range = rules.bulletSpeed * 200, bounces = 5, speed = rules.bulletSpeed;
  if (w === 'laser') { radius = rules.laserRadius; range = rules.laserLength; bounces = 12; speed = 1e9; }
  if (w === 'gatling') { radius = rules.gatlingRadius; range = rules.gatlingSpeed * rules.gatlingLife; bounces = 3; speed = rules.gatlingSpeed; }
  if (w === 'frag') { radius = rules.fragRadius; range = rules.fragSpeed * 140; bounces = 3; speed = rules.fragSpeed; }
  const stepH = rules.tankTurn, span = stepH * 14;
  let best = null;
  for (let off = 0; off <= span; off += stepH) {
    for (const sgn of off === 0 ? [1] : [1, -1]) {
      const h = (me.heading + sgn * off) & 4095;
      const dx = Math.cos(h * U), dy = Math.sin(h * U);
      const mx = me.x + dx * rules.barrelLength, my = me.y + dy * rules.barrelLength;
      if (blocked(walls, mx, my, radius)) continue;
      const pts = castPath(walls, mx, my, dx, dy, radius, range, bounces);
      for (const foe of enemies) {
        let hd = pathHits(pts, foe.x, foe.y, TANK_R - 2, 0);
        if (hd < 0) continue;
        const tArr = speed > 1e8 ? 0 : hd / speed;
        const lx = foe.x + foe.vx * tArr, ly = foe.y + foe.vy * tArr;
        hd = pathHits(pts, lx, ly, TANK_R - 2, 0);
        if (hd < 0) continue;
        const selfD = pathHits(pts, me.x, me.y, TANK_R + 6, 35);
        if (selfD >= 0 && selfD < hd + 90) continue;
        const score = off + hd * 0.25;
        if (!best || score < best.score) best = { heading: h, off, score };
      }
    }
    if (best && best.off <= stepH) break;
  }
  return best;
}
export function act(view, seat) {
  if (!mem) reset({ seat });
  const { me, rules, maze } = view;
  if (view.round !== mem.round) { mem.round = view.round; mem.stuck = 0; mem.unstick = 0; }
  const enemies = view.tanks.filter(t => t.alive && t.seat !== seat);
  const myCell = maze.cellAt(me.x, me.y);

  const dz = dangers(view, 24);
  const stillIdx = 3;
  if (dz[stillIdx] > 0) {
    let bi = 0;
    for (let i = 1; i < MOVES.length; i++) if (dz[i] < dz[bi]) bi = i;
    if (dz[bi] < dz[stillIdx]) return { move: MOVES[bi][0], turn: MOVES[bi][1], fire: false };
  }
  if (!enemies.length) return { move: 0, turn: 0, fire: false };

  let target = enemies[0], bestD = 1e9;
  for (const e of enemies) {
    const d = maze.distance(myCell, maze.cellAt(e.x, e.y));
    if (d < bestD) { bestD = d; target = e; }
  }
  if (me.shellId) {
    const sh = view.shots.find(s => s.id === me.shellId);
    const det = !!(sh && enemies.some(e => Math.hypot(sh.x - e.x, sh.y - e.y) < 58) && Math.hypot(sh.x - me.x, sh.y - me.y) > 90);
    return { move: -1, turn: 0, fire: det };
  }
  const canFire = me.weapon !== 'mine' && (me.weapon !== null || me.bulletsOut < rules.maxBullets);
  if (canFire && me.cooldown <= 5) {
    const shot = findSniperShot(view, enemies);
    if (shot) {
      const d = hdiff(me.heading, shot.heading);
      if (d === 0 && me.cooldown === 0) return { move: 0, turn: 0, fire: true };
      return { move: 0, turn: d === 0 ? 0 : d > 0 ? 1 : -1, fire: false };
    }
  }
  if (me.weapon === 'missile' && me.cooldown === 0 && bestD >= 2) return { move: 0, turn: 0, fire: true };
  const dropMine = me.weapon === 'mine' && me.cooldown === 0 && bestD <= 3;

  // Prefer crates or optimal 3-cell kiting ring
  let goal = -1;
  if (me.weapon === null) {
    let bc = 1e9;
    for (const cr of view.crates) {
      const cd = maze.distance(myCell, cr.cell);
      if (cd >= 0 && cd <= 3 && cd < bc) { bc = cd; goal = cr.cell; }
    }
  }
  if (goal < 0) {
    const tc = maze.cellAt(target.x, target.y);
    if (bestD > 3) goal = tc;
    else if (bestD < 2) {
      const c = myCell % maze.cols, r = (myCell / maze.cols) | 0;
      const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
      for (let d = 0; d < 4; d++) {
        if (!maze.open(c, r, d)) continue;
        const nb = (r + DR[d]) * maze.cols + c + DC[d];
        if (maze.distance(nb, tc) > bestD) { goal = nb; break; }
      }
      if (goal < 0) goal = tc;
    } else goal = tc;
  }
  const [wx, wy] = nextStep(maze, myCell, goal);
  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;
  if (mem.unstick > 0) { mem.unstick--; return { move: -1, turn: -1, fire: dropMine }; }
  const diff = hdiff(me.heading, headingTo(me.x, me.y, wx, wy));
  const wd = Math.hypot(wx - me.x, wy - me.y);
  const mv = Math.abs(diff) < (wd > 90 ? 680 : wd > 45 ? 360 : 160) ? 1 : 0;
  const tn = Math.abs(diff) <= rules.tankTurn / 2 ? 0 : diff > 0 ? 1 : -1;
  if (mv && moved < 0.3) { if (++mem.stuck > 18) { mem.stuck = 0; mem.unstick = 10; } } else mem.stuck = 0;
  let idx = MOVES.findIndex(m => m[0] === mv && m[1] === tn);
  if (dz[idx] > 0) {
    let bi = idx;
    for (let i = 0; i < MOVES.length; i++) if (dz[i] < dz[bi]) bi = i;
    idx = bi;
  }
  return { move: MOVES[idx][0], turn: MOVES[idx][1], fire: dropMine };
}
