// 迷宫坦克（1.2.0）公开陪练 · 进阶 · 走廊守卫（占领路口 + 直线卡口射击 + 简单避弹）
export const name = 'corridor-guard';

const FULL = 4096, HALF = 2048;
const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
function wrap(a) { return ((a % FULL) + FULL) & 4095; }
function hdiff(a, b) { return ((b - a + HALF) & 4095) - HALF; }
function angTo(dx, dy) { return wrap(Math.round(Math.atan2(dy, dx) * FULL / (Math.PI * 2))); }

function segClear(maze, x0, y0, x1, y1) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(2, Math.ceil(dist / 12));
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

let post = -1;
export function reset() { post = -1; }

export function act(view) {
  const me = view.me;
  if (!me || !me.alive) return { move: 0, turn: 0, fire: false };
  const maze = view.maze;
  const foes = view.tanks.filter(t => t.alive && t.seat !== me.seat);
  if (!foes.length) return { move: 0, turn: 0, fire: false };

  const cur = maze.cellAt(me.x, me.y);
  const total = maze.cols * maze.rows;

  // 每回合选一个内环多出口路口作为驻守点
  if (view.roundTick <= 2 || post < 0 || post >= total) {
    const cx = (maze.cols - 1) / 2, cy = (maze.rows - 1) / 2;
    let best = cur, bestScore = -1e9;
    for (let r = 0; r < maze.rows; r++) {
      for (let c = 0; c < maze.cols; c++) {
        let deg = 0;
        for (let d = 0; d < 4; d++) if (maze.open(c, r, d)) deg++;
        const cid = r * maze.cols + c;
        const dd = maze.distance(cur, cid);
        const sc = deg * 3 - Math.hypot(c - cx, r - cy) * 1.4 - dd * 0.35;
        if (sc > bestScore) { bestScore = sc; best = cid; }
      }
    }
    post = best;
  }

  // 1. 迎面近弹简单侧避
  for (const s of view.shots) {
    if (s.owner === me.seat && s.ownerSafe) continue;
    const rx = me.x - s.x, ry = me.y - s.y;
    if (rx * rx + ry * ry < 105 * 105 && rx * s.vx + ry * s.vy > 0) {
      const perp = wrap(angTo(s.vx, s.vy) + (rx * s.vy - ry * s.vx >= 0 ? -1024 : 1024));
      const dAng = hdiff(me.heading, perp);
      return { move: Math.abs(dAng) > 1024 ? -1 : 1, turn: dAng > 36 ? 1 : dAng < -36 ? -1 : 0, fire: false };
    }
  }

  // 2. 看见直线敌人就架枪开火
  let vis = null, visD = 1e9;
  for (const f of foes) {
    const d = Math.hypot(f.x - me.x, f.y - me.y);
    if (d < 300 && d < visD && segClear(maze, me.x, me.y, f.x, f.y)) { vis = f; visD = d; }
  }
  if (vis) {
    const dAng = hdiff(me.heading, angTo(vis.x - me.x, vis.y - me.y));
    const canFire = me.cooldown === 0 && !me.shellId && Math.abs(dAng) <= 100 && visD > 42 && me.bulletsOut < 2;
    return { move: visD < 78 ? -1 : 0, turn: dAng > 32 ? 1 : dAng < -32 ? -1 : 0, fire: canFire };
  }

  // 3. 移动到路口驻守，超时半程后转为追踪最近敌人
  let nf = foes[0], nd = 1e9;
  for (const f of foes) { const d = Math.hypot(f.x - me.x, f.y - me.y); if (d < nd) { nd = d; nf = f; } }
  const goal = (cur === post && view.roundTick > 500) ? maze.cellAt(nf.x, nf.y) : post;
  if (cur === goal) {
    const dAng = hdiff(me.heading, angTo(nf.x - me.x, nf.y - me.y));
    return { move: 0, turn: dAng > 40 ? 1 : dAng < -40 ? -1 : 0, fire: false };
  }
  const nxt = nextStepCell(maze, cur, goal);
  const [wx, wy] = maze.cellCenter(nxt);
  const dAng = hdiff(me.heading, angTo(wx - me.x, wy - me.y));
  return { move: Math.abs(dAng) < 520 ? 1 : 0, turn: dAng > 36 ? 1 : dAng < -36 ? -1 : 0, fire: false };
}
