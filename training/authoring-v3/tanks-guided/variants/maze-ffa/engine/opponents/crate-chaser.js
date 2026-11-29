// 迷宫坦克（1.3.0）公开陪练 · 进阶 · 道具拾荒者（优先抢箱 + 零反弹直瞄 + 简单避雷）
export const name = 'crate-chaser';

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

export function reset() {}

export function act(view) {
  const me = view.me;
  if (!me || !me.alive) return { move: 0, turn: 0, fire: false };
  const maze = view.maze;
  const foes = view.tanks.filter(t => t.alive && t.seat !== me.seat);
  if (!foes.length) return { move: 0, turn: 0, fire: false };

  // 1. 破片母弹飞近敌方且远离自己时引爆
  if (me.shellId) {
    const sh = view.shots.find(s => s.id === me.shellId);
    if (sh && sh.age >= 12) {
      const dSelf = Math.hypot(sh.x - me.x, sh.y - me.y);
      const nearFoe = foes.some(f => Math.hypot(sh.x - f.x, sh.y - f.y) < 90);
      if (dSelf > 80 && nearFoe) return { move: 0, turn: 0, fire: true };
    }
  }

  // 2. 简单避雷与避近弹
  for (const m of view.mines) {
    if (m.owner === me.seat && m.ownerSafe) continue;
    if (Math.hypot(me.x - m.x, me.y - m.y) < 46) {
      const dAng = hdiff(me.heading, angTo(me.x - m.x, me.y - m.y));
      return { move: Math.abs(dAng) > 1024 ? -1 : 1, turn: dAng > 36 ? 1 : dAng < -36 ? -1 : 0, fire: false };
    }
  }
  for (const s of view.shots) {
    if (s.owner === me.seat && s.ownerSafe) continue;
    const rx = me.x - s.x, ry = me.y - s.y;
    if (rx * rx + ry * ry < 95 * 95 && rx * s.vx + ry * s.vy > 0) {
      const perp = wrap(angTo(s.vx, s.vy) + (rx * s.vy - ry * s.vx >= 0 ? -1024 : 1024));
      const dAng = hdiff(me.heading, perp);
      return { move: Math.abs(dAng) > 1024 ? -1 : 1, turn: dAng > 36 ? 1 : dAng < -36 ? -1 : 0, fire: false };
    }
  }

  // 3. 直线碰见敌人直接瞄准开火
  let nearFoe = foes[0], foeD = 1e9;
  for (const f of foes) {
    const d = Math.hypot(f.x - me.x, f.y - me.y);
    if (d < foeD) { foeD = d; nearFoe = f; }
  }
  if (foeD < 260 && segClear(maze, me.x, me.y, nearFoe.x, nearFoe.y)) {
    const dAng = hdiff(me.heading, angTo(nearFoe.x - me.x, nearFoe.y - me.y));
    const canFire = me.cooldown === 0 && !me.shellId && Math.abs(dAng) <= 115 && foeD > 45;
    if (canFire || Math.abs(dAng) < 380) {
      return { move: foeD < 70 ? -1 : 0, turn: dAng > 32 ? 1 : dAng < -32 ? -1 : 0, fire: canFire };
    }
  }

  // 4. 空手优先奔向最近道具箱，否则追最近敌人
  const cur = maze.cellAt(me.x, me.y);
  let goal = maze.cellAt(nearFoe.x, nearFoe.y);
  if (!me.weapon && view.crates.length) {
    let bestC = -1, bestCD = 1e9;
    for (const c of view.crates) {
      const cid = typeof c.cell === 'number' ? c.cell : maze.cellAt(c.x, c.y);
      const dd = maze.distance(cur, cid);
      if (dd < bestCD) { bestCD = dd; bestC = cid; }
    }
    if (bestC >= 0) goal = bestC;
  }
  const nxt = nextStepCell(maze, cur, goal);
  const [wx, wy] = maze.cellCenter(nxt);
  const dAng = hdiff(me.heading, angTo(wx - me.x, wy - me.y));
  return { move: Math.abs(dAng) < 560 ? 1 : 0, turn: dAng > 36 ? 1 : dAng < -36 ? -1 : 0, fire: false };
}
