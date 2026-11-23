'use strict';

// Independently implemented reference styles inspired by Show1's
// Locust, Blitz and Fortress. See SOURCES.md for attribution.
const moves = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const wait = [1, 0, 0, 0, 0];
const distance = (a, b) => Math.abs(a.r - b.r) + Math.abs(a.c - b.c);

const opponents = [
  {id: 'expansion', name: '扩张', seed: 12010, reserve: 3, score(cell) {
    if (cell.general) return 700;
    if (cell.city) return 32;
    return cell.enemy ? 18 : cell.fog ? 17 : 29;
  }},
  {id: 'attack', name: '进攻', seed: 12011, reserve: 10, score(cell) {
    if (cell.general) return 1800;
    if (cell.enemy) return 100;
    return cell.city ? 24 : cell.fog ? 28 : 15;
  }},
  {id: 'defense', name: '守城', seed: 12012, reserve: 32, score(cell, home) {
    if (cell.general) return 600;
    if (cell.city) return 130;
    if (cell.enemy) return distance(cell, home) <= 4 ? 150 : 12;
    return cell.fog ? 6 : 20;
  }},
];

function referenceAction(style, o) {
  const height = o.armies.length, width = o.armies[0].length;
  const board = o.armies.flatMap((row, r) => row.map((army, c) => ({
    r, c, army,
    own: o.owned_cells[r][c], enemy: o.opponent_cells[r][c],
    fog: o.fog_cells[r][c], city: o.castles[r][c], general: o.generals[r][c],
    blocked: o.mountains[r][c] || o.structures_in_fog[r][c],
  })));
  const home = board.find(cell => cell.own && cell.general);
  if (!home) return wait;
  const stocks = board.filter(cell => cell.own && cell.army > 1 &&
    (cell !== home || cell.army > (style.id === 'defense' && o.timestep < 50 ? 3 : style.reserve)));
  stocks.sort((a, b) => b.army - a.army);
  const guard = style.id === 'defense' && board.some(cell => cell.enemy &&
    distance(home, cell) <= 3 && cell.army >= home.army / 2);
  if (guard) {
    // Keep the main stack home and move nearby reinforcements toward it.
    for (const cell of stocks) {
      if (cell === home || distance(cell, home) > 4) continue;
      const dir = moves.findIndex(([dr, dc]) => {
        const r = cell.r + dr, c = cell.c + dc;
        return r >= 0 && c >= 0 && r < height && c < width && o.owned_cells[r][c] &&
          distance({r, c}, home) < distance(cell, home);
      });
      if (dir >= 0) return [0, cell.r, cell.c, dir, 0];
    }
    return wait;
  }

  let best = wait, bestScore = 0;
  for (const source of stocks.slice(0, style.id === 'expansion' ? 8 : 4)) {
    const split = source === home && style.id === 'defense' && source.army >= style.reserve * 2 ? 1 : 0;
    if (source === home && style.id === 'defense' && o.timestep >= 50 && !split) continue;
    const power = split ? Math.floor(source.army / 2) : source.army - 1;
    const start = source.r * width + source.c;
    const seen = new Uint8Array(board.length);
    seen[start] = 1;
    const queue = [[start, 0, -1]];
    for (let i = 0; i < queue.length; i++) {
      const [index, steps, first] = queue[i];
      const cell = board[index];
      if (steps && !cell.own) {
        const score = style.score(cell, home) / (steps + 1) + Math.min(power - cell.army, 80) * 0.06;
        if (score > bestScore) {
          bestScore = score;
          best = [0, source.r, source.c, first, split];
        }
      }
      // Plan routes through friendly cells. Replan after each capture.
      if (!cell.own) continue;
      for (const [dir, [dr, dc]] of moves.entries()) {
        const r = cell.r + dr, c = cell.c + dc;
        if (r < 0 || c < 0 || r >= height || c >= width) continue;
        const next = r * width + c, target = board[next];
        if (seen[next] || target.blocked || (!target.own && target.army >= power)) continue;
        seen[next] = 1;
        queue.push([next, steps + 1, first < 0 ? dir : first]);
      }
    }
  }
  return best;
}

module.exports = {opponents, referenceAction};
