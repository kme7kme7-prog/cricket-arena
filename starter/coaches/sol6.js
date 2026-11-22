'use strict';

const DR = [-1, 1, 0, 0];
const DC = [0, 0, -1, 1];
let rememberedGeneral = [];

function reset() {
  rememberedGeneral = [];
}

function act(o) {
  const army = o.armies, own = o.owned_cells;
  const h = army.length, w = army[0].length, n = h * w;
  const seen = o.fog_cells, mountain = o.mountains, hiddenStructure = o.structures_in_fog;
  const enemy = o.opponent_cells, neutral = o.neutral_cells;
  const castle = o.castles, general = o.generals;
  const supplied = o.supplied_own_cells;
  const free = new Uint8Array(n), ours = new Uint8Array(n), threat = new Float64Array(n);
  const potential = new Float64Array(n), base = new Float64Array(n);
  const neighbors = new Int32Array(n * 4).fill(-1);
  let ownGeneral = -1;

  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const i = r * w + c;
    ours[i] = own[r][c] ? 1 : 0;
    free[i] = mountain[r][c] || (seen[r][c] && hiddenStructure[r][c]) ? 0 : 1;
    if (r > 0) neighbors[4 * i] = i - w;
    if (r + 1 < h) neighbors[4 * i + 1] = i + w;
    if (c > 0) neighbors[4 * i + 2] = i - 1;
    if (c + 1 < w) neighbors[4 * i + 3] = i + 1;
    if (general[r][c]) {
      if (own[r][c]) ownGeneral = i;
      else if (enemy[r][c]) rememberedGeneral.push(i);
    }
  }

  rememberedGeneral = [...new Set(rememberedGeneral)].filter(i => {
    const r = Math.floor(i / w), c = i % w;
    return r < h && c < w && (seen[r][c] || (general[r][c] && enemy[r][c]));
  });

  for (let i = 0; i < n; i++) {
    if (!free[i] || ours[i]) continue;
    const r = Math.floor(i / w), c = i % w;
    const defenders = army[r][c];
    const known = !seen[r][c];
    if (enemy[r][c]) base[i] = general[r][c] ? 600 : castle[r][c] ? 135 : 42;
    else if (castle[r][c] && known) base[i] = 115;
    else if (neutral[r][c] && known) base[i] = 14;
    else if (seen[r][c]) base[i] = 10;
    else base[i] = 12;
    if (defenders > 0 && !general[r][c]) base[i] *= castle[r][c] ? 1 : 0.8;
    if (rememberedGeneral.includes(i)) base[i] = Math.max(base[i], 420);
    potential[i] = base[i];
  }

  // Max-value propagation gives every stack a route to a useful frontier.
  const queue = new Int32Array(n * 200);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) if (potential[i] > 0) queue[tail++] = i;
  while (head < tail) {
    const i = queue[head++], nextValue = potential[i] * 0.82;
    if (nextValue < 0.5) continue;
    for (let d = 0; d < 4; d++) {
      const j = neighbors[4 * i + d];
      if (j < 0 || !free[j] || nextValue <= potential[j] + 0.05) continue;
      potential[j] = nextValue;
      if (tail < queue.length) queue[tail++] = j;
    }
  }

  if (ownGeneral >= 0) {
    for (let i = 0; i < n; i++) {
      const r = Math.floor(i / w), c = i % w;
      if (!enemy[r][c] || army[r][c] <= 0) continue;
      const gr = Math.floor(ownGeneral / w), gc = ownGeneral % w;
      const dist = Math.abs(r - gr) + Math.abs(c - gc);
      if (dist <= 4) {
        threat[i] = 1;
        for (let d = 0; d < 4; d++) {
          const j = neighbors[4 * i + d];
          if (j >= 0 && ours[j]) threat[j] = Math.max(threat[j], 1);
        }
      }
    }
  }

  let best = [1, 0, 0, 0, 0], bestScore = -Infinity;
  for (let i = 0; i < n; i++) {
    if (!ours[i]) continue;
    const r = Math.floor(i / w), c = i % w, troops = army[r][c];
    if (troops <= 1) continue;
    const moving = troops - 1;
    let blockCity = false;
    for (let d = 0; d < 4; d++) {
      const j = neighbors[4 * i + d];
      if (j < 0) continue;
      const jr = Math.floor(j / w), jc = j % w;
      if (castle[jr][jc] && !ours[j] && moving <= army[jr][jc]) blockCity = true;
    }
    for (let d = 0; d < 4; d++) {
      const j = neighbors[4 * i + d];
      if (j < 0 || !free[j]) continue;
      const jr = Math.floor(j / w), jc = j % w, defender = army[jr][jc];
      let score;
      if (ours[j]) {
        const gain = potential[j] - potential[i];
        if (gain < 0.05) continue;
        score = 3.3 * gain + 0.5 * Math.min(moving, 100) + 0.05 * Math.min(defender, 100);
        if (threat[j]) score += 65;
        if (general[jr][jc] && own[jr][jc] && threat[j]) score += 70;
        if (troops <= 3 && defender <= 1) score -= 10;
        if (!supplied[r][c] && supplied[jr][jc]) score += 20;
      } else {
        if (moving <= defender) continue;
        score = 19 + base[j] + 0.27 * Math.min(moving, 100) + 0.3 * Math.min(defender, 80);
        if (enemy[jr][jc]) score += 20;
        if (threat[j]) score += 140;
        if (blockCity && !castle[jr][jc] && troops < 80) score -= 37;
        if (rememberedGeneral.includes(j)) score += 300;
        let reconnect = 0;
        for (let k = 0; k < 4; k++) {
          const adj = neighbors[4 * j + k];
          if (adj < 0 || !ours[adj]) continue;
          const ar = Math.floor(adj / w), ac = adj % w;
          if (supplied[r][c] && !supplied[ar][ac]) reconnect += castle[ar][ac] ? 35 : 12;
          if (!supplied[r][c] && supplied[ar][ac]) reconnect += castle[r][c] ? 35 : 20;
        }
        score += Math.min(reconnect, 120);
      }
      if (i === ownGeneral && threat[i]) score -= 120;
      score += ((i * 17 + j * 13) % 37) * 0.0001;
      if (score > bestScore) {
        bestScore = score;
        best = [0, r, c, d, 0];
      }
    }
  }
  return best;
}

module.exports = { reset, act };
