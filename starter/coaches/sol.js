'use strict';

// A deterministic, observation-only strategy. It expands with mobile columns,
// feeds rear production toward useful fronts, and gives visible enemies priority.
let memory = null;
const DR = [-1, 1, 0, 0];
const DC = [0, 0, -1, 1];

function reset() {
  memory = null;
}

function initialise(observation) {
  const h = observation.armies.length;
  const w = observation.armies[0].length;
  memory = {
    h,
    w,
    turn: -1,
    home: -1,
    enemyGeneral: -1,
    knownMountain: new Uint8Array(h * w),
    knownCity: new Uint8Array(h * w),
    enemySeen: new Int32Array(h * w),
  };
  memory.enemySeen.fill(-1000000);
}

function act(observation) {
  const armies2 = observation.armies;
  const h = armies2.length;
  const w = armies2[0].length;
  const n = h * w;
  const turn = observation.timestep | 0;
  if (!memory || memory.h !== h || memory.w !== w || turn <= memory.turn) initialise(observation);
  memory.turn = turn;

  const owned2 = observation.owned_cells;
  const enemy2 = observation.opponent_cells;
  const neutral2 = observation.neutral_cells;
  const mountains2 = observation.mountains;
  const structures2 = observation.structures_in_fog;
  const castles2 = observation.castles;
  const generals2 = observation.generals;
  const fog2 = observation.fog_cells;
  const supplied2 = observation.supplied_own_cells;

  const armies = new Int32Array(n);
  const owned = new Uint8Array(n);
  const enemy = new Uint8Array(n);
  const mountain = new Uint8Array(n);
  const structureFog = new Uint8Array(n);
  const castle = new Uint8Array(n);
  const general = new Uint8Array(n);
  const fog = new Uint8Array(n);
  const supplied = new Uint8Array(n);
  const movable = [];
  let visibleEnemyGeneral = -1;

  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      armies[i] = armies2[r][c] | 0;
      if (owned2[r][c]) {
        owned[i] = 1;
        if (supplied2 && supplied2[r][c]) supplied[i] = 1;
        if (armies[i] > 1) movable.push(i);
      }
      if (enemy2[r][c]) {
        enemy[i] = 1;
        memory.enemySeen[i] = turn;
      }
      if (mountains2[r][c]) {
        mountain[i] = 1;
        memory.knownMountain[i] = 1;
      }
      if (structures2[r][c]) structureFog[i] = 1;
      if (castles2[r][c]) {
        castle[i] = 1;
        memory.knownCity[i] = 1;
      }
      if (generals2[r][c]) {
        general[i] = 1;
        if (owned[i]) memory.home = i;
        else if (enemy[i]) visibleEnemyGeneral = i;
      }
      if (fog2[r][c]) fog[i] = 1;
    }
  }
  if (visibleEnemyGeneral >= 0) memory.enemyGeneral = visibleEnemyGeneral;

  const inside = (r, c) => r >= 0 && r < h && c >= 0 && c < w;
  const neighbour = (i, d) => {
    const r = (i / w) | 0;
    const c = i - r * w;
    const nr = r + DR[d];
    const nc = c + DC[d];
    return inside(nr, nc) ? nr * w + nc : -1;
  };
  const passable = i => i >= 0 && !mountain[i] && !memory.knownMountain[i];
  const action = (i, d, split) => [0, (i / w) | 0, i % w, d, split | 0];

  // Capture a revealed general immediately. Visibility can reveal it diagonally,
  // so the ordinary objective field below handles the non-adjacent case.
  if (visibleEnemyGeneral >= 0) {
    for (const i of movable) {
      for (let d = 0; d < 4; d++) {
        if (neighbour(i, d) === visibleEnemyGeneral && armies[i] - 1 > armies[visibleEnemyGeneral]) {
          return action(i, d, 0);
        }
      }
    }
  }

  // Estimate danger to the home square from currently visible enemy columns.
  let homeDanger = 0;
  let nearestHomeEnemy = 1000000;
  if (memory.home >= 0 && owned[memory.home]) {
    const hr = (memory.home / w) | 0;
    const hc = memory.home % w;
    for (let i = 0; i < n; i++) {
      if (!enemy[i]) continue;
      const r = (i / w) | 0;
      const dist = Math.abs(r - hr) + Math.abs(i % w - hc);
      if (dist < nearestHomeEnemy) nearestHomeEnemy = dist;
      if (dist <= 5) homeDanger = Math.max(homeDanger, armies[i] + (5 - dist) * 2);
    }
  }

  // If the general is under immediate pressure, first remove the attacker when
  // possible; otherwise merge the largest adjacent reserve into the general.
  if (memory.home >= 0 && owned[memory.home]) {
    let adjacentThreat = -1;
    let threatArmy = -1;
    for (let d = 0; d < 4; d++) {
      const j = neighbour(memory.home, d);
      if (j >= 0 && enemy[j] && armies[j] > threatArmy) {
        adjacentThreat = j;
        threatArmy = armies[j];
      }
    }
    if (adjacentThreat >= 0) {
      for (let d = 0; d < 4; d++) {
        if (neighbour(memory.home, d) === adjacentThreat && armies[memory.home] - 1 > armies[adjacentThreat]) {
          const canHalf = n >= 400 && Math.floor(armies[memory.home] / 2) > armies[adjacentThreat];
          return action(memory.home, d, canHalf ? 1 : 0);
        }
      }
      let reinforce = null;
      let reinforceArmy = 1;
      for (let d = 0; d < 4; d++) {
        const i = neighbour(memory.home, d);
        if (i >= 0 && owned[i] && armies[i] > reinforceArmy) {
          reinforce = [i, d ^ 1];
          reinforceArmy = armies[i];
        }
      }
      if (reinforce) return action(reinforce[0], reinforce[1], 0);
    }
  }

  // Distance to a remembered/revealed enemy general. Unknown cells are assumed
  // traversable, while confirmed mountains are never crossed.
  let objectiveDistance = null;
  if (memory.enemyGeneral >= 0) {
    objectiveDistance = new Int16Array(n);
    objectiveDistance.fill(32767);
    const queue = new Int32Array(n);
    let qh = 0, qt = 0;
    objectiveDistance[memory.enemyGeneral] = 0;
    queue[qt++] = memory.enemyGeneral;
    while (qh < qt) {
      const i = queue[qh++];
      const nextDistance = objectiveDistance[i] + 1;
      for (let d = 0; d < 4; d++) {
        const j = neighbour(i, d);
        if (!passable(j) || objectiveDistance[j] <= nextDistance) continue;
        objectiveDistance[j] = nextDistance;
        queue[qt++] = j;
      }
    }
  }

  // Productive generals otherwise tend to accumulate a huge idle reserve while
  // a distant spearhead keeps finding one more expansion each turn. Periodically
  // send half of a safe reserve through friendly territory toward the best known
  // front. Tactical captures still take precedence.
  if (memory.home >= 0 && owned[memory.home] && armies[memory.home] >= 35 && turn % 7 === 0 &&
      nearestHomeEnemy > 3) {
    let tacticalCapture = false;
    for (const i of movable) {
      for (let d = 0; d < 4; d++) {
        const j = neighbour(i, d);
        if (j >= 0 && enemy[j] && armies[i] - 1 > armies[j]) tacticalCapture = true;
      }
    }
    if (!tacticalCapture) {
      const route = new Int32Array(n);
      route.fill(-1000000000);
      const open = [];
      for (let i = 0; i < n; i++) {
        if (!owned[i]) continue;
        let value = -1000000000;
        for (let d = 0; d < 4; d++) {
          const j = neighbour(i, d);
          if (j < 0 || owned[j] || mountain[j] || structureFog[j] || memory.knownMountain[j]) continue;
          if (enemy[j]) value = Math.max(value, general[j] ? 900000 : 120000 + armies[j] * 100);
          else if (!castle[j] || armies[i] - 1 > armies[j]) value = Math.max(value, castle[j] ? 45000 : 18000);
        }
        if (value > -1000000000) {
          route[i] = value;
          open.push(i);
        }
      }
      const used = new Uint8Array(n);
      for (;;) {
        let i = -1, value = -1000000000;
        for (let k = 0; k < open.length; k++) {
          const candidate = open[k];
          if (!used[candidate] && route[candidate] > value) {
            i = candidate;
            value = route[candidate];
          }
        }
        if (i < 0) break;
        used[i] = 1;
        for (let d = 0; d < 4; d++) {
          const j = neighbour(i, d);
          const nextValue = value - 300;
          if (j < 0 || !owned[j] || nextValue <= route[j]) continue;
          route[j] = nextValue;
          open.push(j);
        }
      }
      let bestDirection = -1;
      let bestValue = route[memory.home];
      for (let d = 0; d < 4; d++) {
        const j = neighbour(memory.home, d);
        if (j >= 0 && owned[j] && route[j] > bestValue) {
          bestValue = route[j];
          bestDirection = d;
        }
      }
      if (bestDirection >= 0) return action(memory.home, bestDirection, 1);
    }
  }

  const adjacentFogCount = i => {
    let count = 0;
    for (let d = 0; d < 4; d++) {
      const j = neighbour(i, d);
      if (j >= 0 && (fog[j] || structureFog[j])) count++;
    }
    return count;
  };
  const enemyAround = i => {
    let largest = 0;
    for (let d = 0; d < 4; d++) {
      const j = neighbour(i, d);
      if (j >= 0 && enemy[j]) largest = Math.max(largest, armies[j]);
    }
    return largest;
  };
  const reconnectsSupply = i => {
    let hasSupplied = false;
    let hasCutOff = false;
    for (let d = 0; d < 4; d++) {
      const j = neighbour(i, d);
      if (j < 0 || !owned[j]) continue;
      if (supplied[j]) hasSupplied = true;
      else hasCutOff = true;
    }
    return hasSupplied && hasCutOff;
  };
  const lateHunt = n >= 400 && turn >= 900 &&
    observation.owned_army_count > observation.opponent_army_count;
  const distanceFromHome = i => {
    if (memory.home < 0) return 0;
    const r = (i / w) | 0, c = i % w;
    const hr = (memory.home / w) | 0, hc = memory.home % w;
    return Math.abs(r - hr) + Math.abs(c - hc);
  };

  // Score every immediately executable capture/expansion. Enemy contact is more
  // valuable than empty land; neutral cities are taken as soon as possible.
  let best = null;
  let bestScore = -Infinity;
  for (const i of movable) {
    let siegeNeed = 0;
    for (let d = 0; d < 4; d++) {
      const j = neighbour(i, d);
      if (j >= 0 && !owned[j] && castle[j] && armies[i] - 1 <= armies[j]) {
        siegeNeed = Math.max(siegeNeed, armies[j] + 2);
      }
      if (j >= 0 && enemy[j] && armies[i] - 1 <= armies[j]) {
        siegeNeed = Math.max(siegeNeed, armies[j] + 2);
      }
    }

    for (let d = 0; d < 4; d++) {
      const j = neighbour(i, d);
      if (!passable(j) || owned[j]) continue;
      const moving = armies[i] - 1;
      if (moving <= armies[j]) continue;

      let score;
      if (enemy[j]) {
        score = 50000 + armies[j] * 90;
        if (lateHunt) score += distanceFromHome(j) * 5000;
        if (castle[j]) score += 12000;
        if (general[j]) score += 100000000;
      } else {
        score = castle[j] ? 18000 : 7000;
        score -= armies[j] * (castle[j] ? 35 : 8);
        score += adjacentFogCount(j) * 260;
        if (siegeNeed && !castle[j] && armies[i] >= 6 && armies[i] < siegeNeed) score -= 15000;
      }

      const remaining = moving - armies[j];
      score += Math.min(armies[i], 60) * 12 + Math.min(remaining, 40) * 8;
      if (reconnectsSupply(j)) score += 80000;
      else score += supplied[i] ? 2500 : -4000;
      const nearbyEnemy = enemyAround(j);
      if (nearbyEnemy >= remaining) score -= (nearbyEnemy - remaining + 1) * 140;
      if (objectiveDistance) score += 300000 - objectiveDistance[j] * 12000;

      if (i === memory.home && nearestHomeEnemy <= 5 && armies[i] <= homeDanger + 3) score -= 1000000;
      if (score > bestScore) {
        bestScore = score;
        const canHalf = n >= 400 && i === memory.home && !general[j] && armies[i] >= 4 &&
          Math.floor(armies[i] / 2) > armies[j];
        best = action(i, d, canHalf ? 1 : 0);
      }
    }
  }
  if (best) return best;

  // Build a utility field on our connected territory. Frontier cells seed the
  // field; propagation makes rear cities and the general feed the best front.
  const pull = new Int32Array(n);
  pull.fill(-1000000000);
  const open = [];
  for (let i = 0; i < n; i++) {
    if (!owned[i]) continue;
    let value = -1000000000;
    for (let d = 0; d < 4; d++) {
      const j = neighbour(i, d);
      if (!passable(j) || owned[j]) continue;
      let edgeValue = 0;
      if (enemy[j]) edgeValue = general[j] ? 900000 : 80000 + armies[j] * 120 +
        (lateHunt ? distanceFromHome(j) * 5000 : 0);
      else if (castle[j]) edgeValue = 28000 - armies[j] * 35;
      else edgeValue = 11000 + adjacentFogCount(j) * 250;
      if (reconnectsSupply(j)) edgeValue += 100000;
      else if (supplied[i]) edgeValue += 2500;
      else edgeValue -= 4000;
      if (objectiveDistance) edgeValue += 300000 - objectiveDistance[j] * 12000;
      value = Math.max(value, edgeValue);
    }
    if (i === memory.home && homeDanger > 0) value = Math.max(value, 160000 + homeDanger * 200);
    if (value > -1000000000) {
      pull[i] = value;
      open.push(i);
    }
  }

  const used = new Uint8Array(n);
  for (;;) {
    let i = -1;
    let value = -1000000000;
    for (let k = 0; k < open.length; k++) {
      const candidate = open[k];
      if (!used[candidate] && pull[candidate] > value) {
        i = candidate;
        value = pull[candidate];
      }
    }
    if (i < 0) break;
    used[i] = 1;
    const nextValue = value - 260;
    for (let d = 0; d < 4; d++) {
      const j = neighbour(i, d);
      if (j < 0 || !owned[j] || nextValue <= pull[j]) continue;
      pull[j] = nextValue;
      open.push(j);
    }
  }

  best = null;
  bestScore = -Infinity;
  for (const i of movable) {
    for (let d = 0; d < 4; d++) {
      const j = neighbour(i, d);
      if (j < 0 || !owned[j] || pull[j] <= pull[i]) continue;
      let score = pull[j] - pull[i] + Math.min(armies[i], 100) * 30;
      if ((i === memory.home || castle[i]) && armies[i] < 4) score -= 10000;
      if (i === memory.home && nearestHomeEnemy <= 5 && armies[i] <= homeDanger + 3) score -= 1000000;
      score -= Math.min(armies[j], 50) * 2;
      if (score > bestScore) {
        bestScore = score;
        best = action(i, d, n >= 400 && i === memory.home && armies[i] >= 4 ? 1 : 0);
      }
    }
  }
  if (best && bestScore > -5000) return best;

  // Last resort: merge any stranded mobile stack toward a larger friendly cell.
  for (const i of movable) {
    let chosen = -1;
    let chosenArmy = -1;
    for (let d = 0; d < 4; d++) {
      const j = neighbour(i, d);
      if (j >= 0 && owned[j] && armies[j] > chosenArmy) {
        chosen = d;
        chosenArmy = armies[j];
      }
    }
    if (chosen >= 0 && i !== memory.home) return action(i, chosen, 0);
  }
  return [1, 0, 0, 0, 0];
}

module.exports = {reset, act};
