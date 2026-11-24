'use strict';
// Starting point that already plays properly:
//   1) every border cell that can win a fight attacks the best neighbour;
//   2) if nothing is capturable right now, the biggest stack flows through
//      your own land toward the nearest frontier instead of sitting on the general.
// act(observation) -> [pass, row, col, direction, split]
const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const GARRISON = 6;

function flat(field) {
  return Array.isArray(field[0]) ? [].concat(...field) : field;
}

function act(observation) {
  const h = observation.armies.length;
  const w = observation.armies[0].length;
  const n = h * w;
  const armies = flat(observation.armies);
  const owned = flat(observation.owned_cells);
  const opp = flat(observation.opponent_cells);
  const fog = flat(observation.fog_cells);
  const mountains = flat(observation.mountains);
  const structures = flat(observation.structures_in_fog);
  const castles = flat(observation.castles);
  const generals = flat(observation.generals);

  // A cell can be entered unless it is a mountain or an unknown structure.
  const passable = (i) => !mountains[i] && !(structures[i] && !castles[i]);
  const need = (i) => (generals[i] ? GARRISON : 1);

  // --- 1) attack: any of my cells that can take a neighbour right now -------
  let best = null;
  for (let i = 0; i < n; i++) {
    if (!owned[i] || armies[i] <= need(i)) continue;
    const r = (i / w) | 0, c = i % w;
    const power = armies[i] - 1;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
      const t = nr * w + nc;
      if (!passable(t) || owned[t]) continue;
      if (opp[t] && power <= armies[t]) continue;            // must be strictly stronger
      if (fog[t] && structures[t] && power <= GARRISON) continue;
      let value = fog[t] ? 8 : 10;
      if (opp[t]) value = 14;
      if (castles[t]) value = 34;
      if (opp[t] && generals[t]) value = 1000;
      if (!best || value > best.value || (value === best.value && armies[i] > armies[best.i])) {
        best = { value, i, r, c, d };
      }
    }
  }
  if (best) return [0, best.r, best.c, best.d, 0];

  // --- 2) no capture available: push the biggest stack toward a frontier ----
  // Frontier = one of my cells that touches a passable cell I do not own.
  const frontier = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!owned[i]) continue;
    const r = (i / w) | 0, c = i % w;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
      const t = nr * w + nc;
      if (!owned[t] && passable(t)) { frontier[i] = 1; break; }
    }
  }

  let src = -1;
  for (let i = 0; i < n; i++) {
    if (!owned[i] || armies[i] <= need(i)) continue;
    if (frontier[i] && armies[i] > 1) continue;              // a frontier cell should attack, not shuffle
    if (src < 0 || armies[i] > armies[src]) src = i;
  }
  if (src < 0) return [1, 0, 0, 0, 0];

  // BFS through my own land to the closest frontier cell.
  const prev = new Int32Array(n).fill(-1);
  const seen = new Uint8Array(n);
  const queue = [src];
  seen[src] = 1;
  let goal = -1;
  for (let head = 0; head < queue.length && goal < 0; head++) {
    const cur = queue[head];
    if (frontier[cur] && cur !== src) { goal = cur; break; }
    const r = (cur / w) | 0, c = cur % w;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
      const t = nr * w + nc;
      if (seen[t] || !owned[t]) continue;
      seen[t] = 1;
      prev[t] = cur;
      queue.push(t);
    }
  }
  if (goal < 0) return [1, 0, 0, 0, 0];

  let step = goal;
  while (prev[step] !== src && prev[step] >= 0) step = prev[step];
  if (prev[step] !== src) return [1, 0, 0, 0, 0];
  const sr = (src / w) | 0, sc = src % w;
  const tr = (step / w) | 0, tc = step % w;
  for (let d = 0; d < 4; d++) {
    if (sr + DIRS[d][0] === tr && sc + DIRS[d][1] === tc) {
      // Never empty the general below the garrison.
      if (generals[src] && armies[src] - 1 < GARRISON) return [1, 0, 0, 0, 0];
      return [0, sr, sc, d, 0];
    }
  }
  return [1, 0, 0, 0, 0];
}

module.exports = { act };
