'use strict';

// A deterministic frontier planner. Routes are recomputed from the current
// observation so this remains usable on maps of different sizes.
const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
let memory;

function reset() {
  memory = {h: 0, w: 0, generals: []};
}

function setup(o) {
  const h = o.armies.length, w = h && o.armies[0].length;
  if (!memory || memory.h !== h || memory.w !== w) memory = {h, w, generals: []};
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    if (o.generals[r][c] && o.opponent_cells[r][c]) {
      const k = r * w + c;
      if (!memory.generals.includes(k)) memory.generals.push(k);
    }
  }
}

function targetKind(o, r, c) {
  if (o.owned_cells[r][c] || o.mountains[r][c]) return null;
  if (o.generals[r][c] && o.opponent_cells[r][c]) return 'general';
  if (o.castles[r][c]) return o.opponent_cells[r][c] ? 'enemyCity' : 'city';
  if (o.opponent_cells[r][c]) return 'enemy';
  if (o.neutral_cells[r][c]) return 'neutral';
  if (o.structures_in_fog[r][c]) return 'hiddenStructure';
  if (o.fog_cells[r][c]) return 'fog';
  return null;
}

function scoreTarget(kind, o, r, c, dist, power, sourceGeneral, split) {
  const army = o.armies[r][c] || 0;
  if (kind === 'general' && power <= army) return -Infinity;
  if ((kind === 'enemy' || kind === 'enemyCity' || kind === 'city' || kind === 'neutral') && power <= army) return -Infinity;
  // A hidden structure may be a mountain. Probe it only with a stack large
  // enough to take any public-practice city; a failed probe is harmless.
  if (kind === 'hiddenStructure' && power < 55) return -Infinity;
  if (kind === 'fog' && power < 3) return -Infinity;

  let value = kind === 'general' ? 100000 :
    kind === 'enemyCity' ? 700 :
    kind === 'enemy' ? 360 :
    kind === 'city' ? 260 :
    kind === 'neutral' ? 105 :
    kind === 'hiddenStructure' ? 120 : 48;
  if (kind === 'enemy' || kind === 'enemyCity') value += Math.min(120, power - army) * 1.2;
  if (kind === 'general') value += Math.min(100, power - army) * 3;
  // Keep a general as a fortress unless the move is a decisive attack.
  if (sourceGeneral && !['general', 'enemyCity'].includes(kind)) value -= split ? 0 : 26;
  return value / (dist + 1) + Math.min(80, Math.max(0, power - army)) * 0.55;
}

function act(observation) {
  const o = observation;
  setup(o);
  const {h, w} = memory;
  if (!h || !w) return [1, 0, 0, 0, 0];
  let general = null;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    if (o.owned_cells[r][c] && o.generals[r][c]) general = [r, c];
  }
  const generalThreat = general && o.opponent_cells.some((row, r) => row.some((enemy, c) =>
    enemy && Math.abs(r - general[0]) + Math.abs(c - general[1]) <= 4 && o.armies[r][c] >= 2));
  let best = null, bestScore = -Infinity;
  for (let sr = 0; sr < h; sr++) for (let sc = 0; sc < w; sc++) {
    if (!o.owned_cells[sr][sc] || o.armies[sr][sc] <= 1) continue;
    const sourceArmy = o.armies[sr][sc];
    const sourceGeneral = !!o.generals[sr][sc];
    // Ordinary stacks march fully. General stacks also get a half-move option
    // so that a frontier push does not abandon the capital.
    const splits = sourceGeneral && sourceArmy >= 4 ? [1, 0] : [0];
    const seen = new Uint8Array(h * w);
    const queue = [[sr, sc, -1, 0]];
    seen[sr * w + sc] = 1;
    for (let qi = 0; qi < queue.length; qi++) {
      const [r, c, first, dist] = queue[qi];
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
        if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
        const ni = nr * w + nc;
        if (o.owned_cells[nr][nc]) {
          if (generalThreat && general && o.generals[nr][nc] && !(sr === general[0] && sc === general[1])) {
            const step = first < 0 ? d : first;
            const mergeScore = 1600 - (dist + 1) * 8 + Math.min(80, sourceArmy) * 0.2;
            if (mergeScore > bestScore) {
              bestScore = mergeScore;
              best = [0, sr, sc, step, 0];
            }
          }
          if (!seen[ni]) {
            seen[ni] = 1;
            queue.push([nr, nc, first < 0 ? d : first, dist + 1]);
          }
          continue;
        }
        let kind = targetKind(o, nr, nc);
        // A discovered enemy general stays on its original cell even after it
        // leaves the local sight radius.
        if (!kind && memory.generals.includes(ni)) kind = 'general';
        if (!kind) continue;
        if (sourceGeneral && sourceArmy >= 4 && generalThreat && !['general', 'enemy', 'enemyCity'].includes(kind)) continue;
        for (const split of splits) {
          const power = split ? Math.floor(sourceArmy / 2) : sourceArmy - 1;
          const score = scoreTarget(kind, o, nr, nc, dist + 1, power, sourceGeneral, split);
          const step = first < 0 ? d : first;
          if (score > bestScore) {
            if (sourceGeneral && !split && !['general', 'enemy', 'enemyCity'].includes(kind)) continue;
            bestScore = score;
            best = [0, sr, sc, step, split];
          }
        }
      }
    }
  }
  return best || [1, 0, 0, 0, 0];
}

module.exports = {reset, act};
