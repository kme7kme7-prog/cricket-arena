// crawler — rookie tier: slow corridor roamer that only shoots at very close enemies.
export const name = 'crawler';
const U = (Math.PI * 2) / 4096;
let mem = null;
export function reset(info) { mem = { seat: info.seat, goal: -1, stuck: 0, lastX: 0, lastY: 0 }; }
function hdiff(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function headingTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }

export function act(view, seat) {
  if (!mem) reset({ seat });
  const { me, maze, rules } = view;
  const cur = maze.cellAt(me.x, me.y);
  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;
  if (moved < 0.25) mem.stuck++; else mem.stuck = 0;

  if (mem.goal < 0 || mem.goal === cur || mem.stuck > 25) {
    const c = cur % maze.cols, r = (cur / maze.cols) | 0;
    const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
    const nbs = [];
    for (let d = 0; d < 4; d++) if (maze.open(c, r, d)) nbs.push((r + DR[d]) * maze.cols + c + DC[d]);
    mem.goal = nbs.length ? nbs[Math.floor(Math.random() * nbs.length)] : cur;
    mem.stuck = 0;
  }

  let closeFoe = null, best = 1e9;
  for (const t of view.tanks) {
    if (!t.alive || t.seat === seat) continue;
    const d = Math.hypot(t.x - me.x, t.y - me.y);
    if (d < best) { best = d; closeFoe = t; }
  }
  if (closeFoe && best < 105) {
    const diff = hdiff(me.heading, headingTo(me.x, me.y, closeFoe.x, closeFoe.y));
    const turn = Math.abs(diff) <= rules.tankTurn / 2 ? 0 : diff > 0 ? 1 : -1;
    return { move: 0, turn, fire: Math.abs(diff) < 120 && me.cooldown === 0 };
  }
  const [wx, wy] = maze.cellCenter(mem.goal);
  const diff = hdiff(me.heading, headingTo(me.x, me.y, wx, wy));
  return {
    move: Math.abs(diff) < 260 ? 1 : 0,
    turn: Math.abs(diff) <= rules.tankTurn / 2 ? 0 : diff > 0 ? 1 : -1,
    fire: false,
  };
}
