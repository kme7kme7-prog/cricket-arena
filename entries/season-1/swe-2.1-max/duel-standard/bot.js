'use strict';
// swe2-1-max duel bot: fog memory, branching expansion, logistics, city assaults,
// symmetry-aware enemy orientation, and emergency general defense.
// Modern protocol only: act(view) -> [pass,row,col,direction,split].

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
let memory = null;

function reset() { memory = null; }
function idOf(r, c, w) { return r * w + c; }
function rowOf(i, w) { return (i / w) | 0; }
function colOf(i, w) { return i % w; }
function inBounds(H, W, r, c) { return r >= 0 && r < H && c >= 0 && c < W; }
function pairFor(type, r, c, size) {
  if (type === 0) return [size - 1 - r, size - 1 - c];
  if (type === 1) return [r, size - 1 - c];
  if (type === 2) return [size - 1 - r, c];
  return [size - 1 - c, size - 1 - r];
}

function ensureMemory(view) {
  const H = view.armies.length, W = view.armies[0].length, n = H * W;
  if (!memory || memory.H !== H || memory.W !== W || memory.turn > view.timestep) {
    memory = {
      H, W, n, turn: -1,
      terrain: new Uint8Array(n),       // 0 unknown plain, 1 known plain, 2 mountain, 3 city, 4 unknown structure
      seen: new Uint8Array(n),
      lastOwner: new Int8Array(n).fill(-3),
      lastArmy: new Int32Array(n),
      symTypes: null,
      enemyGeneral: -1,
      enemyGeneralExact: false,
      ownGeneral: -1,
      enemyGuesses: [],
    };
  }
  return memory;
}

function updateMemory(view) {
  const mem = ensureMemory(view), H = mem.H, W = mem.W;
  mem.turn = view.timestep;
  const enemy = 1 - view.player;
  let ownGen = -1, enemyGen = -1;
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const i = idOf(r, c, W);
    const visible = !!view.visible_cells[r][c];
    const owner = view.owners[r][c];
    if (visible) {
      mem.seen[i] = 1;
      mem.lastOwner[i] = owner;
      mem.lastArmy[i] = view.armies[r][c];
      if (view.mountains[r][c] || owner === -2) mem.terrain[i] = 2;
      else if (view.castles[r][c]) mem.terrain[i] = 3;
      else mem.terrain[i] = 1;
    } else if (view.structures_in_fog[r][c] && mem.terrain[i] === 0) {
      mem.terrain[i] = 4;
    }
    if (view.generals[r][c] && view.owned_cells[r][c]) ownGen = i;
    if (view.generals[r][c] && owner === enemy) enemyGen = i;
  }
  if (ownGen >= 0) mem.ownGeneral = ownGen;
  if (enemyGen >= 0) {
    mem.enemyGeneral = enemyGen;
    mem.enemyGeneralExact = true;
  }

  // The complete binary structure/non-structure mask is public static information.
  // Use it only to select among the four documented fair involutions; never use seeds.
  if (!mem.symTypes && mem.ownGeneral >= 0 && H === W) {
    const size = H, mask = new Uint8Array(mem.n);
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      const i = idOf(r, c, W);
      mask[i] = (mem.terrain[i] === 2 || mem.terrain[i] === 3 || mem.terrain[i] === 4 || view.structures_in_fog[r][c]) ? 1 : 0;
    }
    const good = [];
    for (let type = 0; type < 4; type++) {
      let ok = true;
      for (let r = 0; r < H && ok; r++) for (let c = 0; c < W && ok; c++) {
        const [pr, pc] = pairFor(type, r, c, size);
        if (mask[idOf(r, c, W)] !== mask[idOf(pr, pc, W)]) ok = false;
      }
      if (ok) good.push(type);
    }
    mem.symTypes = good.length ? good : [0, 1, 2, 3];
    const guesses = [];
    const gr = rowOf(mem.ownGeneral, W), gc = colOf(mem.ownGeneral, W);
    for (const type of mem.symTypes) {
      const [r, c] = pairFor(type, gr, gc, size);
      const gi = idOf(r, c, W);
      if (!guesses.includes(gi)) guesses.push(gi);
    }
    mem.enemyGuesses = guesses;
  }
  return mem;
}

function distanceField(mem, targets, passable) {
  const n = mem.n, W = mem.W, H = mem.H;
  const dist = new Int16Array(n).fill(-1);
  const q = new Int32Array(n);
  let head = 0, tail = 0;
  for (const t of targets) {
    if (t >= 0 && t < n && passable[t] && dist[t] < 0) {
      dist[t] = 0; q[tail++] = t;
    }
  }
  while (head < tail) {
    const x = q[head++], r = rowOf(x, W), c = colOf(x, W);
    for (const [dr, dc] of DIRS) {
      const nr = r + dr, nc = c + dc;
      if (!inBounds(H, W, nr, nc)) continue;
      const ni = idOf(nr, nc, W);
      if (dist[ni] >= 0 || !passable[ni]) continue;
      dist[ni] = dist[x] + 1;
      q[tail++] = ni;
    }
  }
  return dist;
}

function manhattan(mem, a, b) {
  if (a < 0 || b < 0) return 999;
  return Math.abs(rowOf(a, mem.W) - rowOf(b, mem.W)) + Math.abs(colOf(a, mem.W) - colOf(b, mem.W));
}

function analyze(view) {
  const mem = updateMemory(view);
  const H = mem.H, W = mem.W, n = mem.n, me = view.player, enemy = 1 - me;
  const own = new Uint8Array(n), enemyNow = new Uint8Array(n), neutralNow = new Uint8Array(n);
  const visible = new Uint8Array(n), cityNow = new Uint8Array(n), passable = new Uint8Array(n);
  const army = new Int32Array(n), owner = new Int8Array(n).fill(-3);
  const ownCells = [], movable = [], enemyCells = [], neutralTargets = [], plainTargets = [], enemyTargets = [], unownedTargets = [], cityTargets = [];
  let ownArmy = 0, ownLand = 0, enemyVisibleArmy = 0, enemyVisibleLand = 0, ownCities = 0;

  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const i = idOf(r, c, W);
    army[i] = view.armies[r][c];
    owner[i] = view.owners[r][c];
    visible[i] = view.visible_cells[r][c] ? 1 : 0;
    own[i] = view.owned_cells[r][c] ? 1 : 0;
    enemyNow[i] = view.opponent_cells[r][c] ? 1 : 0;
    neutralNow[i] = view.neutral_cells[r][c] ? 1 : 0;
    cityNow[i] = view.castles[r][c] ? 1 : 0;
    const blocked = mem.terrain[i] === 2 || owner[i] === -2 || mem.terrain[i] === 4;
    passable[i] = blocked ? 0 : 1;
    if (own[i]) {
      ownCells.push(i); ownLand++; ownArmy += army[i];
      if (army[i] > 1) movable.push(i);
      if (mem.terrain[i] === 3 || cityNow[i] || i === mem.ownGeneral) ownCities++;
    } else if (enemyNow[i]) {
      enemyCells.push(i); enemyVisibleLand++; enemyVisibleArmy += army[i];
    }
  }

  // Routing targets: visible non-owned passable cells adjacent to our territory.
  for (const i of ownCells) {
    for (const j of neighborsOfRaw(H, W, i)) {
      if (own[j] || !passable[j] || mem.terrain[j] === 2) continue;
      if (neutralNow[j] || owner[j] === -1) {
        if (!neutralTargets.includes(j)) neutralTargets.push(j);
        if (!unownedTargets.includes(j)) unownedTargets.push(j);
        if (!cityNow[j] && mem.terrain[j] !== 3 && !plainTargets.includes(j)) plainTargets.push(j);
      } else if (enemyNow[j] || owner[j] === enemy) {
        if (!enemyTargets.includes(j)) enemyTargets.push(j);
        if (!unownedTargets.includes(j)) unownedTargets.push(j);
      }
    }
  }

  // Remembered neutral cities remain objectives until observed otherwise.
  for (let i = 0; i < n; i++) {
    if (mem.terrain[i] !== 3) continue;
    const currentOwner = visible[i] ? owner[i] : mem.lastOwner[i];
    if (currentOwner === -1 && !own[i]) {
      cityTargets.push(i);
      if (!neutralTargets.includes(i)) neutralTargets.push(i);
      if (!unownedTargets.includes(i)) unownedTargets.push(i);
    }
  }

  const distNeutral = distanceField(mem, neutralTargets, passable);
  const distPlain = distanceField(mem, plainTargets, passable);
  const distUnowned = distanceField(mem, unownedTargets, passable);
  const distCity = distanceField(mem, cityTargets, passable);
  const distThreat = distanceField(mem, enemyTargets, passable);
  let goalTargets = [];
  if (mem.enemyGeneralExact && mem.enemyGeneral >= 0) goalTargets = [mem.enemyGeneral];
  else if (mem.enemyGuesses && mem.enemyGuesses.length) goalTargets = mem.enemyGuesses;
  const distGoal = distanceField(mem, goalTargets, passable);

  let nearestEnemyToGeneral = 999, maxAdjacentThreat = 0;
  if (mem.ownGeneral >= 0) {
    for (const e of enemyCells) {
      const d = manhattan(mem, e, mem.ownGeneral);
      if (d < nearestEnemyToGeneral) nearestEnemyToGeneral = d;
    }
    for (const j of neighborsOfRaw(H, W, mem.ownGeneral)) {
      if (enemyNow[j]) maxAdjacentThreat = Math.max(maxAdjacentThreat, Math.max(0, army[j] - 1));
    }
  }

  return {
    view, mem, H, W, n, me, enemy, own, enemyNow, neutralNow, visible, cityNow,
    passable, army, owner, ownCells, movable, enemyCells, neutralTargets, plainTargets, unownedTargets,
    cityTargets, enemyTargets, distNeutral, distPlain, distUnowned, distCity, distThreat, distGoal,
    ownArmy, ownLand, enemyVisibleArmy, enemyVisibleLand, ownCities,
    nearestEnemyToGeneral, maxAdjacentThreat,
  };
}

function neighborsOfRaw(H, W, i) {
  const out = [], r = rowOf(i, W), c = colOf(i, W);
  for (const [dr, dc] of DIRS) {
    const nr = r + dr, nc = c + dc;
    if (inBounds(H, W, nr, nc)) out.push(idOf(nr, nc, W));
  }
  return out;
}
function neighborsOf(mem, i) { return neighborsOfRaw(mem.H, mem.W, i); }

function directionBetween(mem, a, b) {
  const ar = rowOf(a, mem.W), ac = colOf(a, mem.W);
  const br = rowOf(b, mem.W), bc = colOf(b, mem.W);
  for (let d = 0; d < 4; d++) if (ar + DIRS[d][0] === br && ac + DIRS[d][1] === bc) return d;
  return -1;
}
function actionFor(mem, src, dst, split) {
  const d = directionBetween(mem, src, dst);
  if (d < 0) return [1, 0, 0, 0, 0];
  return [0, rowOf(src, mem.W), colOf(src, mem.W), d, split ? 1 : 0];
}
function sentAmount(a, split) { return split ? Math.floor(a / 2) : a - 1; }
function leftAmount(a, split) { return a - sentAmount(a, split); }
function logArmy(x) { return Math.log2(Math.max(1, x) + 1); }

function generalReserve(ctx) {
  const t = ctx.view.timestep;
  let reserve = t < 100 ? 2 : t < 250 ? 12 : t < 500 ? 25 : 35;
  if (ctx.nearestEnemyToGeneral <= 4) reserve += 8;
  else if (ctx.nearestEnemyToGeneral <= 7) reserve += 4;
  if (t >= 1200) reserve += 15;
  return reserve;
}

function emergencyDefense(ctx) {
  const g = ctx.mem.ownGeneral;
  if (g < 0 || !ctx.own[g]) return null;
  const ga = ctx.army[g];
  const threats = [];
  for (const e of neighborsOf(ctx.mem, g)) {
    if (ctx.enemyNow[e]) threats.push(e);
  }
  if (!threats.length) return null;
  let maxAttack = 0, mainThreat = threats[0];
  for (const e of threats) {
    const atk = Math.max(0, ctx.army[e] - 1);
    if (atk > maxAttack) { maxAttack = atk; mainThreat = e; }
  }
  const urgent = maxAttack >= ga - 2;
  if (!urgent) return null;

  let bestReinforce = null, bestAdded = 0;
  for (const x of neighborsOf(ctx.mem, g)) {
    if (!ctx.own[x] || x === g || ctx.army[x] <= 1) continue;
    const add = ctx.army[x] - 1;
    if (add > bestAdded) { bestAdded = add; bestReinforce = x; }
  }
  if (bestReinforce !== null && ga + bestAdded >= maxAttack + 2) {
    return { action: actionFor(ctx.mem, bestReinforce, g, 0), score: 10000 + bestAdded };
  }

  // Ordinary attacks execute before direct general attacks.
  let bestAttack = null, bestScore = -Infinity;
  for (const e of threats) {
    const ea = ctx.army[e];
    for (const x of neighborsOf(ctx.mem, e)) {
      if (!ctx.own[x] || ctx.army[x] <= 1) continue;
      const send = ctx.army[x] - 1;
      if (send <= 0) continue;
      const captured = send > ea;
      const remainingAttack = captured ? 0 : Math.max(0, ea - send - 1);
      if (!captured && remainingAttack > ga) continue;
      let score = (captured ? 600 : 250) + send - (x === g ? 500 : 0) - remainingAttack * 4;
      if (e === mainThreat) score += 100;
      if (score > bestScore) { bestScore = score; bestAttack = [x, e]; }
    }
  }
  if (bestAttack) return { action: actionFor(ctx.mem, bestAttack[0], bestAttack[1], 0), score: 9500 + bestScore };
  if (bestReinforce !== null && maxAttack >= ga) {
    return { action: actionFor(ctx.mem, bestReinforce, g, 0), score: 9000 + bestAdded };
  }
  return null;
}

function proactiveDefense(ctx) {
  const g = ctx.mem.ownGeneral;
  if (g < 0 || !ctx.own[g] || ctx.nearestEnemyToGeneral > 2) return null;
  let incoming = 0;
  for (const e of ctx.enemyCells) {
    const d = manhattan(ctx.mem, e, g);
    if (d <= 2) incoming = Math.max(incoming, Math.max(0, ctx.army[e] - 1));
  }
  if (!incoming || ctx.army[g] >= incoming + 10) return null;
  let best = null, bestAdd = 0;
  for (const x of neighborsOf(ctx.mem, g)) {
    if (!ctx.own[x] || x === g || ctx.army[x] <= 1) continue;
    const add = ctx.army[x] - 1;
    if (add > bestAdd) { bestAdd = add; best = x; }
  }
  if (best !== null && bestAdd >= 2) return actionFor(ctx.mem, best, g, 0);
  return null;
}

function adjacentEnemyPressure(ctx, cell) {
  let maxEnemy = 0, totalEnemy = 0;
  for (const x of neighborsOf(ctx.mem, cell)) {
    if (!ctx.enemyNow[x]) continue;
    maxEnemy = Math.max(maxEnemy, ctx.army[x]);
    totalEnemy += Math.max(0, ctx.army[x] - 1);
  }
  return {maxEnemy, totalEnemy};
}

function expansionExits(ctx, cell) {
  // Easy expansion exits only: neutral plains. Cities are separate siege objectives,
  // not edge frontier that a 1–2 army patrol can consume.
  let count = 0;
  for (const x of neighborsOf(ctx.mem, cell)) {
    if (ctx.own[x] || !ctx.passable[x]) continue;
    if ((ctx.neutralNow[x] || ctx.owner[x] === -1) && !ctx.cityNow[x] && ctx.mem.terrain[x] !== 3) count++;
  }
  return count;
}

function revealCount(ctx, cell) {
  const r0 = rowOf(cell, ctx.W), c0 = colOf(cell, ctx.W);
  let count = 0;
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
    const r = r0 + dr, c = c0 + dc;
    if (!inBounds(ctx.H, ctx.W, r, c)) continue;
    const i = idOf(r, c, ctx.W);
    if (!ctx.visible[i] && ctx.mem.terrain[i] !== 2) count++;
  }
  return count;
}

function distDelta(field, a, b) {
  if (!field || field[a] < 0 || field[b] < 0) return 0;
  return field[a] - field[b];
}

function routineSplitFor(ctx, src, dst, kind) {
  const a = ctx.army[src];
  const exits = kind === 'expand' ? expansionExits(ctx, src) : 0;
  if (src === ctx.mem.ownGeneral) return 1;
  if (kind === 'expand') {
    if (a >= 6 && exits >= 2) return 1;
    if (a >= 14) return 1;
  }
  if (kind === 'transport' && (ctx.mem.terrain[src] === 3 || src === ctx.mem.ownGeneral) && a >= 10) return 1;
  return 0;
}

function routineAllowed(ctx, src, split) {
  if (src !== ctx.mem.ownGeneral) return true;
  return leftAmount(ctx.army[src], split) >= generalReserve(ctx);
}

function totalAdjacentPower(ctx, target, excludeGeneral) {
  let total = 0;
  for (const x of neighborsOf(ctx.mem, target)) {
    if (!ctx.own[x] || ctx.army[x] <= 1) continue;
    if (excludeGeneral && x === ctx.mem.ownGeneral) continue;
    total += ctx.army[x] - 1;
  }
  return total;
}

function siegePower(ctx, target) {
  // Potential force that can reach the siege in the next few turns. Ring 1 is
  // immediately usable; rings 2/3 are discounted because they still need transport.
  let total = 0;
  for (const x of ctx.movable) {
    const d = ctx.distCity[x];
    if (d < 1 || d > 3) continue;
    const power = ctx.army[x] - 1;
    if (power <= 0) continue;
    total += power * (d === 1 ? 1 : d === 2 ? 0.55 : 0.3);
  }
  return total;
}

function addCandidate(ctx, candidates, src, dst, kind) {
  const a = ctx.army[src];
  if (a <= 1 || !ctx.passable[dst]) return;
  const mem = ctx.mem;
  const t = ctx.view.timestep;
  const goalDelta = distDelta(ctx.distGoal, src, dst);
  const cityDelta = distDelta(ctx.distCity, src, dst);
  const threatDelta = distDelta(ctx.distThreat, src, dst);
  const enemyPressure = adjacentEnemyPressure(ctx, dst);
  let split = 0, score = -Infinity;

  if (kind === 'expand') {
    split = routineSplitFor(ctx, src, dst, kind);
    const sent = sentAmount(a, split);
    if (sent <= 0 || !routineAllowed(ctx, src, split)) return;
    const pot = expansionExits(ctx, dst);
    const reveal = revealCount(ctx, dst);
    const cityPull = cityDelta > 0 ? cityDelta * 11 : 0;
    const goalPull = goalDelta > 0 ? goalDelta * (t < 120 ? 5 : t < 500 ? 8 : 5) : 0;
    score = 76 + pot * 14 + reveal * 4 + cityPull + goalPull + Math.min(22, logArmy(sent) * 4);
    if (sent === 1) score -= 8;
    else if (sent >= 3) score += 7;
    if (enemyPressure.maxEnemy > 0) {
      if (sent <= enemyPressure.maxEnemy + 1) score -= 70 + (enemyPressure.maxEnemy - sent) * 4;
      else score += 12;
    }
    if (pot === 0 && reveal <= 1) score -= 22;
    if (ctx.enemyCells.length >= 4) score -= Math.min(24, ctx.enemyCells.length * 2);
    if (ctx.nearestEnemyToGeneral <= 7) score -= 18;
  } else if (kind === 'city') {
    const def = ctx.army[dst];
    const full = a - 1, half = Math.floor(a / 2);
    split = (half > def + 4) ? 1 : 0;
    const sent = sentAmount(a, split);
    if (sent <= 0) return;
    const wavePower = totalAdjacentPower(ctx, dst, true);
    const incomingPower = siegePower(ctx, dst);
    const canCapture = sent > def;
    const usefulWave = !canCapture && incomingPower > def + 2 && full >= Math.max(7, Math.floor(def * 0.24));
    if (!canCapture && !usefulWave) return;
    if (src === mem.ownGeneral && !canCapture && leftAmount(a, split) < generalReserve(ctx) + 8) return;
    if (src === mem.ownGeneral && canCapture && leftAmount(a, split) < generalReserve(ctx) && ctx.nearestEnemyToGeneral <= 5) return;
    score = canCapture
      ? 420 + Math.min(80, def) - Math.max(0, sent - def - 35) * 0.4
      : 245 + Math.min(50, full) + Math.max(0, incomingPower - def) * 1.5;
    if (t >= 1200) score -= 180;
  } else if (kind === 'enemy' || kind === 'general') {
    const def = ctx.army[dst];
    const half = Math.floor(a / 2), full = a - 1;
    split = (half > def + 5 && (src !== mem.ownGeneral || kind !== 'general')) ? 1 : 0;
    const sent = sentAmount(a, split);
    if (sent <= 0) return;
    const isGeneralTarget = kind === 'general';
    const isCityTarget = ctx.cityNow[dst] || mem.terrain[dst] === 3;
    const capture = sent > def;
    const wavePower = totalAdjacentPower(ctx, dst, false);
    if (isGeneralTarget) {
      const waveReady = wavePower > def * 1.25 + 4 && full >= 8;
      if (!capture && !waveReady) return;
      score = capture ? 1200 + sent : 760 + full + Math.max(0, wavePower - def);
    } else {
      if (!capture) return;
      const margin = sent - def;
      if (margin < 2 && enemyPressure.totalEnemy > sent) return;
      score = 185 + Math.min(45, def * 2) + (isCityTarget ? 95 : 0) + Math.max(0, goalDelta) * 10;
      score += Math.min(60, ctx.enemyCells.length * 3);
      if (ctx.nearestEnemyToGeneral <= 8) score += 30;
      if (ctx.ownArmy < ctx.enemyVisibleArmy * 0.75) score -= 35;
      if (t >= 1200) {
        const ahead = ctx.ownArmy > ctx.enemyVisibleArmy * 1.12;
        score += ahead ? -70 : 90;
      }
    }
    if (src === mem.ownGeneral && !isGeneralTarget && leftAmount(a, split) < generalReserve(ctx)) return;
  } else if (kind === 'transport') {
    split = routineSplitFor(ctx, src, dst, kind);
    const sent = sentAmount(a, split);
    if (sent <= 0 || !routineAllowed(ctx, src, split)) return;
    const ds = ctx.distPlain[src], dd = ctx.distPlain[dst];
    const srcExits = expansionExits(ctx, src), dstExits = expansionExits(ctx, dst);
    const improves = ds >= 0 && dd >= 0 && dd < ds;
    // A stack parked next to a hard city is not frontier logistics failure: it
    // should slide sideways toward plains instead of sitting immobile for 100 turns.
    const frontierRepair = dstExits > srcExits && dd >= 0 && dd <= 2;
    const siegeMerge = ctx.distCity[src] === 1 && ctx.distCity[dst] === 1 && ctx.army[dst] > ctx.army[src] + 2;
    const lateralGoal = ds >= 0 && dd === ds && (goalDelta > 0 || cityDelta > 0);
    // Once contact begins (or the opening economy is established), logistics must
    // be allowed to leave the neutral-expansion gradient and form an invasion/
    // interception corridor. Otherwise the bot wins land but never converts it.
    const contact = ctx.enemyCells.length > 0;
    const offenseAge = contact || t >= 160;
    const threatAdvance = threatDelta > 0;
    const goalAdvance = offenseAge && goalDelta > 0;
    // City logistics are a first-class axis: neutral-city defenders do not grow,
    // so every turn spent moving a real stack one step closer is concrete progress.
    // Restrict it to non-trivial forces lest 1–2 army patrols abandon expansion.
    const cityAdvance = cityDelta > 0 && sentAmount(a, split) >= 5;
    let base = 0;
    if (improves) base = 50;
    if (frontierRepair) base = Math.max(base, 46);
    if (siegeMerge) base = Math.max(base, 43);
    if (lateralGoal) base = Math.max(base, 34);
    if (goalAdvance) base = Math.max(base, t >= 220 ? 54 : 43);
    if (cityAdvance) base = Math.max(base, 58);
    if (threatAdvance) base = Math.max(base, ctx.nearestEnemyToGeneral <= 4 ? 122 : ctx.nearestEnemyToGeneral <= 6 ? 96 : 60);
    if (!base) return;
    // Operational moves with 1–2 soldiers usually just reshuffle the backfield.
    // Expansion logistics may use them, but city/attack/interception corridors need mass.
    if (!improves && !frontierRepair && !siegeMerge && sent < 3) return;
    score = base;
    score += Math.min(35, logArmy(sent) * 7);
    if (dd >= 0) score -= dd * 1.35;
    if (src === mem.ownGeneral || mem.terrain[src] === 3) score += 8;
    if (cityDelta > 0) score += (cityAdvance ? 15 : 10) * cityDelta;
    if (goalDelta > 0) score += (t > 100 || contact ? 9 : 3) * goalDelta;
    if (threatDelta > 0) score += (ctx.nearestEnemyToGeneral <= 6 ? 26 : 14) * threatDelta;
    if (dstExits > 0) score += 9 + dstExits * 4;
    if (ctx.army[dst] > 8) score += Math.min(8, ctx.army[dst] / 8);
    if (t >= 1300 && ctx.army[dst] >= ctx.army[src]) score += 18;
  }

  if (score > -Infinity) candidates.push({src, dst, split, score, kind});
}

function chooseMove(ctx) {
  const emergency = emergencyDefense(ctx);
  if (emergency) return emergency.action;
  const proactive = proactiveDefense(ctx);
  if (proactive) return proactive;

  const candidates = [];
  for (const src of ctx.movable) {
    if (!ctx.own[src]) continue;
    for (const dst of neighborsOf(ctx.mem, src)) {
      if (!ctx.passable[dst]) continue;
      if (ctx.own[dst]) {
        addCandidate(ctx, candidates, src, dst, 'transport');
      } else {
        const rr = rowOf(dst, ctx.W), cc = colOf(dst, ctx.W);
        const isGeneralTarget = ctx.view.generals[rr][cc] && ctx.enemyNow[dst];
        if (isGeneralTarget) addCandidate(ctx, candidates, src, dst, 'general');
        else if (ctx.enemyNow[dst] || ctx.owner[dst] === ctx.enemy) addCandidate(ctx, candidates, src, dst, 'enemy');
        else if (ctx.cityNow[dst] || ctx.mem.terrain[dst] === 3) addCandidate(ctx, candidates, src, dst, 'city');
        else if (ctx.neutralNow[dst] || ctx.owner[dst] === -1 || ctx.owner[dst] === -3) addCandidate(ctx, candidates, src, dst, 'expand');
      }
    }
  }
  if (!candidates.length) return [1, 0, 0, 0, 0];
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (best.score < 24) return [1, 0, 0, 0, 0];
  return actionFor(ctx.mem, best.src, best.dst, best.split);
}

function act(view) {
  try {
    const ctx = analyze(view);
    return chooseMove(ctx);
  } catch (error) {
    return [1, 0, 0, 0, 0];
  }
}

module.exports = {act, reset};
