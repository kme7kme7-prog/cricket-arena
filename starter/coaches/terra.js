'use strict';

// Fog-safe, map-size-independent two-player bot. It remembers only terrain and
// enemy structures that have appeared in its own observations.
let memory = null;

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const WAIT = [1, 0, 0, 0, 0];

function reset() {
  memory = null;
}

function makeMemory(h, w) {
  return {
    h,
    w,
    lastTurn: -1,
    // 0 unknown, 1 open, 2 mountain, 3 known city/general, 4 unclassified
    // fog structure. Type 4 is never entered blindly.
    terrain: new Int8Array(h * w),
    ownGeneral: -1,
    enemyGenerals: new Set(),
    enemyCells: new Set(),
    knownCities: new Set(),
  };
}

function cell(r, c, w) {
  return r * w + c;
}

function rc(i, w) {
  return [Math.floor(i / w), i % w];
}

function inBounds(r, c, h, w) {
  return r >= 0 && c >= 0 && r < h && c < w;
}

function boolAt(grid, r, c) {
  return !!(grid && grid[r] && grid[r][c]);
}

function suppliedAt(o, r, c) {
  // The smoke fixture intentionally omits the supply field; treat it as the
  // ordinary ruleset there, while real supply observations always provide it.
  return !o.supplied_own_cells || boolAt(o.supplied_own_cells, r, c);
}

function numAt(grid, r, c) {
  const value = grid && grid[r] && grid[r][c];
  return Number.isFinite(value) ? value : 0;
}

function updateMemory(o, h, w) {
  if (!memory || memory.h !== h || memory.w !== w || o.timestep <= memory.lastTurn) {
    memory = makeMemory(h, w);
  }
  memory.lastTurn = o.timestep;

  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const i = cell(r, c, w);
      const seen = !boolAt(o.fog_cells, r, c) || boolAt(o.owned_cells, r, c) ||
        boolAt(o.opponent_cells, r, c) || boolAt(o.neutral_cells, r, c);
      if (boolAt(o.mountains, r, c)) {
        memory.terrain[i] = 2;
      } else if (boolAt(o.castles, r, c) || boolAt(o.generals, r, c)) {
        memory.terrain[i] = 3;
        memory.knownCities.add(i);
      } else if (seen && memory.terrain[i] !== 3) {
        memory.terrain[i] = 1;
      } else if (boolAt(o.structures_in_fog, r, c) && memory.terrain[i] === 0) {
        memory.terrain[i] = 4;
      }

      if (boolAt(o.generals, r, c)) {
        if (boolAt(o.owned_cells, r, c)) memory.ownGeneral = i;
        else if (boolAt(o.opponent_cells, r, c)) memory.enemyGenerals.add(i);
      }
      if (boolAt(o.opponent_cells, r, c)) memory.enemyCells.add(i);
      else if (seen) memory.enemyCells.delete(i);
    }
  }
}

function mayTraverse(i) {
  return memory.terrain[i] !== 2 && memory.terrain[i] !== 4;
}

// Reverse breadth-first distance. Unknown ordinary squares are allowed for
// planning, but every actual step is still checked against the current view.
function distancesFrom(targets, h, w) {
  const n = h * w;
  const dist = new Int32Array(n);
  dist.fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  for (const t of targets) {
    if (t >= 0 && t < n && mayTraverse(t) && dist[t] < 0) {
      dist[t] = 0;
      queue[tail++] = t;
    }
  }
  while (head < tail) {
    const here = queue[head++];
    const r = Math.floor(here / w);
    const c = here % w;
    const nextDistance = dist[here] + 1;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0];
      const nc = c + DIRS[d][1];
      if (!inBounds(nr, nc, h, w)) continue;
      const ni = cell(nr, nc, w);
      if (dist[ni] < 0 && mayTraverse(ni)) {
        dist[ni] = nextDistance;
        queue[tail++] = ni;
      }
    }
  }
  return dist;
}

function adjacentEnemyArmy(o, r, c, h, w) {
  let threat = 0;
  for (let d = 0; d < 4; d++) {
    const nr = r + DIRS[d][0];
    const nc = c + DIRS[d][1];
    if (inBounds(nr, nc, h, w) && boolAt(o.opponent_cells, nr, nc)) {
      threat = Math.max(threat, numAt(o.armies, nr, nc));
    }
  }
  return threat;
}

function isKnownCity(o, r, c, i) {
  return boolAt(o.castles, r, c) || boolAt(o.generals, r, c) || memory.terrain[i] === 3;
}

function openFogAround(o, r, c, h, w) {
  let score = 0;
  for (let d = 0; d < 4; d++) {
    const nr = r + DIRS[d][0];
    const nc = c + DIRS[d][1];
    if (inBounds(nr, nc, h, w) && boolAt(o.fog_cells, nr, nc) &&
        !boolAt(o.structures_in_fog, nr, nc)) score++;
  }
  return score;
}

function frontierCells(o, h, w) {
  const out = [];
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      if (!boolAt(o.owned_cells, r, c)) continue;
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][0];
        const nc = c + DIRS[d][1];
        if (!inBounds(nr, nc, h, w)) continue;
        const ni = cell(nr, nc, w);
        if (boolAt(o.owned_cells, nr, nc) || !mayTraverse(ni)) continue;
        if (!boolAt(o.fog_cells, nr, nc)) {
          out.push(cell(r, c, w));
          break;
        }
      }
    }
  }
  return out;
}

function unsuppliedCells(o, h, w) {
  const out = [];
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      if (boolAt(o.owned_cells, r, c) && !suppliedAt(o, r, c)) out.push(cell(r, c, w));
    }
  }
  return out;
}

function supplyBridge(o, r, c, h, w) {
  let touchesSupplied = false;
  let touchesUnsupplied = false;
  for (let d = 0; d < 4; d++) {
    const nr = r + DIRS[d][0];
    const nc = c + DIRS[d][1];
    if (!inBounds(nr, nc, h, w) || !boolAt(o.owned_cells, nr, nc)) continue;
    if (suppliedAt(o, nr, nc)) touchesSupplied = true;
    else touchesUnsupplied = true;
  }
  return [touchesSupplied, touchesUnsupplied];
}

function act(o) {
  try {
    const armies = o && o.armies;
    if (!Array.isArray(armies) || armies.length === 0 || !Array.isArray(armies[0]) || armies[0].length === 0) {
      return WAIT;
    }
    const h = armies.length;
    const w = armies[0].length;
    updateMemory(o, h, w);

    const cutOff = unsuppliedCells(o, h, w);
    const resupplyDist = cutOff.length ? distancesFrom(cutOff, h, w) : null;

    let defenseDist = null;
    let defendGeneral = false;
    if (memory.ownGeneral >= 0) {
      defenseDist = distancesFrom([memory.ownGeneral], h, w);
      const [gr, gc] = rc(memory.ownGeneral, w);
      const generalArmy = numAt(armies, gr, gc);
      let nearbyEnemy = 0;
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          const i = cell(r, c, w);
          if (boolAt(o.opponent_cells, r, c) && defenseDist[i] >= 0 && defenseDist[i] <= 5) {
            nearbyEnemy = Math.max(nearbyEnemy, numAt(armies, r, c));
          }
        }
      }
      // A large visible stack within five legal steps is enough warning to
      // bring a reserve home before it reaches a thinly defended general.
      defendGeneral = nearbyEnemy > generalArmy + 3;
    }

    const targetGenerals = [];
    for (const i of memory.enemyGenerals) {
      const [r, c] = rc(i, w);
      // A square visibly reclaimed from an opponent is no longer a useful old target.
      if (!boolAt(o.owned_cells, r, c)) targetGenerals.push(i);
    }
    const generalDist = targetGenerals.length ? distancesFrom(targetGenerals, h, w) : null;
    const seenEnemyTargets = [];
    if (!targetGenerals.length) {
      for (const i of memory.enemyCells) {
        const [r, c] = rc(i, w);
        if (!boolAt(o.owned_cells, r, c)) seenEnemyTargets.push(i);
      }
    }
    const pursuitDist = generalDist || (seenEnemyTargets.length ? distancesFrom(seenEnemyTargets, h, w) : null);
    const fronts = frontierCells(o, h, w);
    const frontierDist = fronts.length ? distancesFrom(fronts, h, w) : null;

    let best = null;
    let bestScore = -Infinity;
    const offer = (score, r, c, d, split) => {
      if (Number.isFinite(score) && score > bestScore) {
        bestScore = score;
        best = [0, r, c, d, split];
      }
    };

    // If a visible enemy can take our general next move, reinforce it before
    // pursuing expansion. A direct winning capture remains even higher.
    if (memory.ownGeneral >= 0) {
      const [gr, gc] = rc(memory.ownGeneral, w);
      const generalArmy = numAt(armies, gr, gc);
      const threat = adjacentEnemyArmy(o, gr, gc, h, w);
      if (threat > generalArmy) {
        for (let d = 0; d < 4; d++) {
          const sr = gr + DIRS[d][0];
          const sc = gc + DIRS[d][1];
          if (!inBounds(sr, sc, h, w) || !boolAt(o.owned_cells, sr, sc)) continue;
          const sourceArmy = numAt(armies, sr, sc);
          if (sourceArmy > 1) offer(900000000 + sourceArmy, sr, sc, d ^ 1, 0);
        }
      }
    }

    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        if (!boolAt(o.owned_cells, r, c)) continue;
        const sourceArmy = numAt(armies, r, c);
        if (sourceArmy <= 1) continue;
        const si = cell(r, c, w);
        const sourceCity = isKnownCity(o, r, c, si);
        const sourceSupplied = suppliedAt(o, r, c);
        const localThreat = adjacentEnemyArmy(o, r, c, h, w);

        for (let d = 0; d < 4; d++) {
          const nr = r + DIRS[d][0];
          const nc = c + DIRS[d][1];
          if (!inBounds(nr, nc, h, w)) continue;
          const ni = cell(nr, nc, w);
          // An unseen structure could be a mountain. Known cities are passable.
          if (!mayTraverse(ni)) continue;
          const ownTarget = boolAt(o.owned_cells, nr, nc);
          const targetFog = boolAt(o.fog_cells, nr, nc);
          if (!ownTarget && targetFog) continue;

          const targetArmy = numAt(armies, nr, nc);
          const full = sourceArmy - 1;
          const half = Math.floor(sourceArmy / 2);
          const destinationCity = isKnownCity(o, nr, nc, ni);
          const destinationEnemy = boolAt(o.opponent_cells, nr, nc);
          const destinationGeneral = destinationEnemy && boolAt(o.generals, nr, nc);
          const [touchesSupplied, touchesUnsupplied] = supplyBridge(o, nr, nc, h, w);

          if (!ownTarget) {
            // A move only captures when the travelling force is strictly larger.
            for (const split of [0, 1]) {
              const moving = split ? half : full;
              if (moving <= targetArmy) continue;
              const surplus = moving - targetArmy;
              let score = surplus * 12;
              if (destinationEnemy) score += 9000 + targetArmy * 4;
              // Early land is the source of both scouting and the fifty-turn
              // income pulse. Prefer a real, safe frontier capture over merely
              // passing a one-army stack back and forth behind that frontier.
              else score += 2200 + openFogAround(o, nr, nc, h, w) * 175;
              if (destinationCity) score += destinationEnemy ? 18000 : 11000;
              if (destinationGeneral) score += 1000000000;
              if (pursuitDist && pursuitDist[ni] >= 0) score += Math.max(0, 1400 - pursuitDist[ni] * 35);
              // When the visible score says we are already far behind, preserve
              // the mobile stack for contact with the opponent rather than
              // trading it for a late neutral-city capture.
              if (destinationCity && !destinationEnemy &&
                  o.opponent_land_count > o.owned_land_count * 1.4 &&
                  o.opponent_army_count > o.owned_army_count * 1.25) score -= 10500;
              // Capturing the one missing square restores income immediately
              // after resolution, so make it decisively more valuable than a
              // disconnected expansion. Existing disconnected troops may also
              // push toward a supplied neighbour to reconnect themselves.
              if (touchesSupplied && touchesUnsupplied) score += 50000000;
              else if (!sourceSupplied && touchesSupplied) score += 18000000;
              else if (!sourceSupplied) score -= 850;
              else score += 120;
              if (resupplyDist && resupplyDist[ni] >= 0) {
                score += Math.max(0, 900 - resupplyDist[ni] * 45);
              }
              if (defendGeneral && destinationEnemy && defenseDist && defenseDist[ni] >= 0 && defenseDist[ni] <= 3) {
                score += 750000000;
              }
              // Do not casually empty a threatened production structure for a
              // small expansion; a half move can still be the tactical answer.
              if (!split && sourceCity && localThreat >= 2 && !destinationGeneral) score -= 7000;
              if (split && sourceCity && localThreat >= 2) score += 350;
              offer(score, r, c, d, split);
            }
            continue;
          }

          // Shift stacks through friendly territory. This supplies frontier
          // attacks and, after seeing an enemy general, forms a direct pursuit.
          let toward = 0;
          if (defendGeneral && defenseDist && defenseDist[si] >= 0 && defenseDist[ni] >= 0) {
            toward = defenseDist[si] - defenseDist[ni];
          } else if (resupplyDist && resupplyDist[si] >= 0 && resupplyDist[ni] >= 0) {
            toward = resupplyDist[si] - resupplyDist[ni];
          } else if (pursuitDist && pursuitDist[si] >= 0 && pursuitDist[ni] >= 0) {
            toward = pursuitDist[si] - pursuitDist[ni];
          } else if (frontierDist && frontierDist[si] >= 0 && frontierDist[ni] >= 0) {
            toward = frontierDist[si] - frontierDist[ni];
          }
          if (toward > 0) {
            let score = 450 + Math.min(sourceArmy, 80) * 13 + toward * 900;
            if (defendGeneral && defenseDist && defenseDist[ni] >= 0) score += 700000000;
            else if (resupplyDist && resupplyDist[ni] >= 0) score += 4200;
            else if (pursuitDist && pursuitDist[ni] >= 0) score += generalDist ? 4500 : 2600;
            if (sourceCity && localThreat >= 2) score -= 5000;
            offer(score, r, c, d, 0);
            if (sourceCity && localThreat >= 2 && half > 0) offer(score + 600, r, c, d, 1);
          }
        }
      }
    }

    return best || WAIT;
  } catch (_) {
    // A deterministic legal fallback is safer than a protocol fault.
    return WAIT;
  }
}

module.exports = {reset, act};
