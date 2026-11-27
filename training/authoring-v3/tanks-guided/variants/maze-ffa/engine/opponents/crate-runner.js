// crate-runner — midline tier: hunts powerup crates aggressively, uses special weapons, chases with direct LOS.
export const name = 'crate-runner';
const U = (Math.PI * 2) / 4096;
let mem = null;
export function reset(info) { mem = { seat: info.seat, lastX: 0, lastY: 0, stuck: 0, unstick: 0, unstickTurn: 1 }; }
function hdiff(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function headingTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }
function castRay(walls, x, y, dx, dy, r, maxDist) {
  let rem = maxDist;
  const ex = dx * rem, ey = dy * rem;
  let best = 1;
  for (const w of walls) {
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
  }
  return best * rem;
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
  const cur = maze.cellAt(me.x, me.y);
  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;
  if (mem.unstick > 0) { mem.unstick--; return { move: -1, turn: mem.unstickTurn, fire: false }; }

  let foe = null, bestD = 1e9;
  for (const t of view.tanks) {
    if (!t.alive || t.seat === seat) continue;
    const d = maze.distance(cur, maze.cellAt(t.x, t.y));
    if (d < bestD) { bestD = d; foe = t; }
  }
  if (!foe) return { move: 0, turn: 0, fire: false };

  if (me.shellId) {
    const sh = view.shots.find(s => s.id === me.shellId);
    const det = !!(sh && Math.hypot(sh.x - foe.x, sh.y - foe.y) < 62 && Math.hypot(sh.x - me.x, sh.y - me.y) > 78);
    return { move: -1, turn: 0, fire: det };
  }
  const ready = me.cooldown === 0 && (me.weapon !== null || me.bulletsOut < rules.maxBullets);
  if (me.weapon === 'missile' && ready) return { move: 0, turn: 0, fire: true };
  const dropMine = me.weapon === 'mine' && ready && bestD <= 2;

  const distFoe = Math.hypot(foe.x - me.x, foe.y - me.y);
  const hTo = headingTo(me.x, me.y, foe.x, foe.y);
  const clear = castRay(maze.walls, me.x, me.y, Math.cos(hTo * U), Math.sin(hTo * U), rules.bulletRadius + 1, distFoe);
  if (clear >= distFoe - 14 && distFoe < 340) {
    const diff = hdiff(me.heading, hTo);
    const turn = Math.abs(diff) <= rules.tankTurn / 2 ? 0 : diff > 0 ? 1 : -1;
    if (Math.abs(diff) < 75 && ready && me.weapon !== 'mine') return { move: 0, turn: 0, fire: true };
    return { move: distFoe > 110 && Math.abs(diff) < 280 ? 1 : 0, turn, fire: dropMine };
  }

  let goal = maze.cellAt(foe.x, foe.y);
  if (me.weapon === null && view.crates.length) {
    let bestC = 1e9;
    for (const cr of view.crates) {
      const cd = maze.distance(cur, cr.cell);
      if (cd >= 0 && cd < bestC && cd <= 5) { bestC = cd; goal = cr.cell; }
    }
  }
  const [wx, wy] = nextStep(maze, cur, goal);
  const diff = hdiff(me.heading, headingTo(me.x, me.y, wx, wy));
  const wd = Math.hypot(wx - me.x, wy - me.y);
  const move = Math.abs(diff) < (wd > 75 ? 600 : 280) ? 1 : 0;
  const turn = Math.abs(diff) <= rules.tankTurn / 2 ? 0 : diff > 0 ? 1 : -1;
  if (move > 0 && moved < 0.3) {
    if (++mem.stuck > 16) { mem.stuck = 0; mem.unstick = 10; mem.unstickTurn = Math.random() < 0.5 ? 1 : -1; }
  } else mem.stuck = 0;
  return { move, turn, fire: dropMine };
}
