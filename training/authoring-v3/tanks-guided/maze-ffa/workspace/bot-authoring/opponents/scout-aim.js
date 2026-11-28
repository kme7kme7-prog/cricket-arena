// 迷宫坦克（1.2.0）公开陪练 · 进阶 · 直线斥候（BFS 寻路 + 零反弹直瞄 + 近弹简单规避）
export const name = 'scout-aim';

const FULL = 4096, HALF = 2048;
const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
function wrap(a) { return ((a % FULL) + FULL) & 4095; }
function hdiff(a, b) { return ((b - a + HALF) & 4095) - HALF; }
function angTo(dx, dy) { return wrap(Math.round(Math.atan2(dy, dx) * FULL / (Math.PI * 2))); }

function segClear(maze, x0, y0, x1, y1) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(2, Math.ceil(dist / 10));
  let prev = maze.cellAt(x0, y0);
  const cols = maze.cols;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const cur = maze.cellAt(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
    if (cur !== prev) {
      const pc = prev % cols, pr = (prev / cols) | 0;
      const cc = cur % cols, cr = (cur / cols) | 0;
      const dc = cc - pc, dr = cr - pr;
      if (Math.abs(dc) + Math.abs(dr) !== 1) return false;
      const dir = dc === 1 ? 0 : dr === 1 ? 1 : dc === -1 ? 2 : 3;
      if (!maze.open(pc, pr, dir)) return false;
      prev = cur;
    }
  }
  return true;
}

function nextStepCell(maze, cur, goal) {
  if (cur === goal) return cur;
  const cols = maze.cols, c = cur % cols, r = (cur / cols) | 0;
  let best = cur, bestD = maze.distance(cur, goal);
  for (let d = 0; d < 4; d++) {
    if (!maze.open(c, r, d)) continue;
    const nb = (r + DR[d]) * cols + (c + DC[d]);
    const dd = maze.distance(nb, goal);
    if (dd < bestD) { bestD = dd; best = nb; }
  }
  return best;
}

export function reset() {}

export function act(view) {
  const me = view.me;
  if (!me || !me.alive) return { move: 0, turn: 0, fire: false };
  const maze = view.maze;
  const foes = view.tanks.filter(t => t.alive && t.seat !== me.seat);
  if (!foes.length) return { move: 0, turn: 0, fire: false };

  // 1. 简单近弹预警：躲避迎面飞来的近距子弹
  let urgent = null, urgentD = 115;
  for (const s of view.shots) {
    if (s.owner === me.seat && s.ownerSafe) continue;
    const rx = me.x - s.x, ry = me.y - s.y;
    const d = Math.hypot(rx, ry);
    if (d > urgentD) continue;
    if (rx * s.vx + ry * s.vy > 0) { urgent = s; urgentD = d; }
  }
  if (urgent) {
    const perp = wrap(angTo(urgent.vx, urgent.vy) + ((me.x - urgent.x) * urgent.vy - (me.y - urgent.y) * urgent.vx >= 0 ? -1024 : 1024));
    const d = hdiff(me.heading, perp);
    return { move: Math.abs(d) > 1024 ? -1 : 1, turn: d > 36 ? 1 : d < -36 ? -1 : 0, fire: false };
  }

  // 2. 寻找最近敌人
  let target = foes[0], bestDist = 1e9;
  for (const f of foes) {
    const d = Math.hypot(f.x - me.x, f.y - me.y);
    if (d < bestDist) { bestDist = d; target = f; }
  }

  // 3. 直线可见时原地瞄准开火（零反弹）
  if (bestDist < 300 && segClear(maze, me.x, me.y, target.x, target.y)) {
    const d = hdiff(me.heading, angTo(target.x - me.x, target.y - me.y));
    const turn = d > 32 ? 1 : d < -32 ? -1 : 0;
    const canFire = me.cooldown === 0 && !me.shellId && Math.abs(d) <= 95 && bestDist > 42 && me.bulletsOut < 3;
    const move = bestDist > 140 && Math.abs(d) < 420 ? 1 : (bestDist < 72 ? -1 : 0);
    return { move, turn, fire: canFire };
  }

  // 4. 迷宫 BFS 追踪最近敌人
  const cur = maze.cellAt(me.x, me.y);
  const goal = maze.cellAt(target.x, target.y);
  const nxt = nextStepCell(maze, cur, goal);
  const [wx, wy] = maze.cellCenter(nxt);
  const d = hdiff(me.heading, angTo(wx - me.x, wy - me.y));
  return { move: Math.abs(d) < 520 ? 1 : 0, turn: d > 36 ? 1 : d < -36 ? -1 : 0, fire: false };
}
