// camper-bait — rookie tier: hugs its corner/dead-end and only fires when an enemy enters range.
// Purpose: tests whether contestants can flush out passive corner campers rather than stalling.
export const name = 'camper-bait';
const U = (Math.PI * 2) / 4096;
let mem = null;
export function reset(info) { mem = { seat: info.seat, home: -1 }; }
function hdiff(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function headingTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }

export function act(view, seat) {
  if (!mem) reset({ seat });
  const { me, maze, rules } = view;
  const cur = maze.cellAt(me.x, me.y);
  if (mem.home < 0 || view.roundTick <= 1) mem.home = cur;
  let foe = null, best = 1e9;
  for (const t of view.tanks) {
    if (!t.alive || t.seat === seat) continue;
    const d = maze.distance(cur, maze.cellAt(t.x, t.y));
    if (d < best) { best = d; foe = t; }
  }
  if (!foe) return { move: 0, turn: 0, fire: false };
  const diff = hdiff(me.heading, headingTo(me.x, me.y, foe.x, foe.y));
  const turn = Math.abs(diff) <= rules.tankTurn / 2 ? 0 : diff > 0 ? 1 : -1;
  const fire = best <= 2 && Math.abs(diff) < 110 && me.cooldown === 0 && (me.weapon !== null || me.bulletsOut < 2);
  return { move: 0, turn, fire };
}
