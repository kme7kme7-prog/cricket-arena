'use strict';

// 补给线双人将军棋 v7
// 最大的兵堆每回合朝最近的城或已见过的敌将走一步，不在两格之间来回。
// 主城只在还很瘦、兵堆跑远时才召回。

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const INF = 1000000000;
const PASS = [1, 0, 0, 0, 0];

let memory = null;

function reset() {
  memory = null;
}

function act(view) {
  return decide(view);
}

function decide(view) {
  const S = build(view);
  if (!S || S.gen < 0) return PASS;

  const killed = killEnemyGeneral(S);
  if (killed) return killed;

  const defense = defendGeneral(S);
  if (defense) return defense;

  const cityDefense = defendOwnCities(S);
  if (cityDefense) return cityDefense;

  const anchored = anchorStack(S);
  if (anchored) return anchored;

  const cityGrab = captureAdjacentCity(S);
  if (cityGrab) return cityGrab;

  const reconnect = reconnectSupply(S);
  if (reconnect) return reconnect;

  const recall = recallForThreat(S);
  if (recall) return recall;

  if (stillOpening(S)) return explore(S, true);

  const pushed = pushStack(S);
  if (pushed) return pushed;

  const target = chooseTarget(S);
  if (!target || target.type === 'explore') return explore(S, true);

  const route = routeCost(S, target.idx);
  const strike = findStrike(S, route, target);
  if (strike) return strike;

  const fed = feedStack(S, route);
  if (fed) return fed;

  const expanded = explore(S, false);
  if (expanded && expanded[0] === 0) return expanded;
  const pulled = gatherToward(S, S.gen);
  if (pulled) return pulled;
  return PASS;
}

function anchorStack(S) {
  let big = -1;
  for (let i = 0; i < S.N; i++) {
    if (i === S.gen || !S.own[i] || S.army[i] < 12) continue;
    if (big < 0 || S.army[i] > S.army[big]) big = i;
  }
  if (big < 0) return null;
  const g = S.army[S.gen];
  const a = S.army[big];
  const d0 = S.distGen[big];
  const pressure = incomingPressure(S);
  const weak = g < 28 && a >= g * 2 && d0 >= 3;
  const threatened = pressure > g + 4 && a > g && d0 >= 1;
  if (!weak && !threatened) return null;
  if (d0 === 1) return action(S, big, S.gen, 0);
  if (d0 <= 0) return null;
  let dest = -1;
  let destD = d0;
  let destOwn = 0;
  neighbors(S, big, n => {
    const d = S.distGen[n];
    if (d < 0 || d >= d0 || impassable(S, n)) return;
    if (!S.own[n] && (S.army[big] - 1) <= defOf(S, n)) return;
    const ownBit = S.own[n] ? 1 : 0;
    if (dest < 0 || d < destD || (d === destD && ownBit > destOwn)) {
      dest = n;
      destD = d;
      destOwn = ownBit;
    }
  });
  if (dest < 0) return null;
  return action(S, big, dest, 0);
}

function stillOpening(S) {
  if (S.land >= 58) return false;
  if (S.citiesOwned > 0) return false;
  return S.turn < 105;
}

function garrisonOf(S) {
  if (stillOpening(S)) return 1;
  let guard = S.citiesOwned > 0 || S.turn >= 110 ? 12 : 6;
  if (S.gen >= 0) {
    neighbors(S, S.gen, n => {
      if (S.opp[n] && S.army[n] > guard) guard = S.army[n];
    });
  }
  return guard > 28 ? 28 : guard;
}

function build(view) {
  const armies = view.armies;
  if (!armies || !armies.length || !armies[0]) return null;
  const H = armies.length;
  const W = armies[0].length;
  const N = H * W;
  const turn = view.timestep | 0;
  if (!memory || memory.H !== H || memory.W !== W || memory.turn > turn) {
    memory = {
      H: H,
      W: W,
      turn: -1,
      kind: new Uint8Array(N),
      seenArmy: new Int32Array(N),
      seenTurn: new Int16Array(N),
      seenOwner: new Int8Array(N),
      enemyGen: -1,
    };
    memory.seenTurn.fill(-1);
    memory.seenOwner.fill(-3);
  }
  memory.turn = turn;

  const army = new Int32Array(N);
  const own = new Uint8Array(N);
  const opp = new Uint8Array(N);
  const city = new Uint8Array(N);
  const mountain = new Uint8Array(N);
  const visible = new Uint8Array(N);
  const supplied = new Uint8Array(N);
  const fogStruct = view.structures_in_fog;
  const sup = view.supplied_own_cells;
  const player = view.player | 0;
  let gen = -1;
  let bestArmy = 0;
  let citiesOwned = 0;
  let land = 0;
  let enemyContact = 0;

  for (let r = 0; r < H; r++) {
    const ar = armies[r];
    const ow = view.owned_cells[r];
    const op = view.opponent_cells[r];
    const ca = view.castles[r];
    const mo = view.mountains[r];
    const ge = view.generals[r];
    const vi = view.visible_cells[r];
    const su = sup ? sup[r] : null;
    const fs = fogStruct ? fogStruct[r] : null;
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      const a = ar[c] | 0;
      army[i] = a;
      const isOwn = ow[c] ? 1 : 0;
      const isOpp = op[c] ? 1 : 0;
      own[i] = isOwn;
      opp[i] = isOpp;
      city[i] = ca[c] ? 1 : 0;
      mountain[i] = mo[c] ? 1 : 0;
      visible[i] = vi[c] ? 1 : 0;
      if (isOwn) {
        land++;
        if (a > bestArmy) bestArmy = a;
        if (ca[c]) citiesOwned++;
        supplied[i] = !su || su[c] ? 1 : 0;
        if (ge[c]) gen = i;
      }
      if (isOpp) enemyContact = 1;
      const kind = memory.kind;
      if (vi[c]) {
        if (mo[c]) kind[i] = 1;
        else if (ge[c] && isOpp) {
          kind[i] = 4;
          memory.enemyGen = i;
        } else if (ca[c]) kind[i] = 2;
        else kind[i] = 3;
        memory.seenArmy[i] = a;
        memory.seenTurn[i] = turn;
        memory.seenOwner[i] = isOwn ? player : isOpp ? (1 - player) : -1;
      } else if (fs && fs[c] && (kind[i] === 0 || kind[i] === 3)) {
        kind[i] = 5;
      }
    }
  }

  const S = {
    H: H, W: W, N: N, turn: turn, player: player, gen: gen,
    army: army, own: own, opp: opp, city: city, mountain: mountain,
    visible: visible, supplied: supplied, bestArmy: bestArmy,
    citiesOwned: citiesOwned, land: land, enemyContact: enemyContact,
    enemyGen: memory.enemyGen, myArmy: view.owned_army_count | 0,
  };
  S.distGen = bfsDist(S, gen, false);
  return S;
}

function idx(S, r, c) {
  return r * S.W + c;
}

function rc(S, i) {
  const r = (i / S.W) | 0;
  return [r, i - r * S.W];
}

function inb(S, r, c) {
  return r >= 0 && c >= 0 && r < S.H && c < S.W;
}

function impassable(S, i) {
  return S.mountain[i] === 1 || memory.kind[i] === 1 || memory.kind[i] === 5;
}

function defOf(S, i) {
  if (S.own[i]) return 0;
  if (S.visible[i]) return S.army[i];
  const kind = memory.kind[i];
  if (kind === 1 || kind === 5) return 9999;
  let base = kind === 2 ? (memory.seenArmy[i] || 36) : (memory.seenArmy[i] || 0);
  const seen = memory.seenTurn[i];
  if (seen >= 0 && memory.seenOwner[i] === (1 - S.player)) {
    const age = S.turn - seen;
    if (age > 0) base += age >> 1;
  }
  if (i === S.enemyGen && !S.visible[i] && seen >= 0) base += (S.turn - seen);
  if (base > 100000) base = 100000;
  return base;
}

function action(S, src, dst, split) {
  const W = S.W;
  const sr = (src / W) | 0;
  const sc = src - sr * W;
  const dr = (dst / W) | 0;
  const dc = dst - dr * W;
  const rd = dr - sr;
  const cd = dc - sc;
  let d = -1;
  if (rd === -1 && cd === 0) d = 0;
  else if (rd === 1 && cd === 0) d = 1;
  else if (rd === 0 && cd === -1) d = 2;
  else if (rd === 0 && cd === 1) d = 3;
  else return null;
  if (S.army[src] < 2 || !S.own[src]) return null;
  if (impassable(S, dst)) return null;
  return [0, sr, sc, d, split ? 1 : 0];
}

function neighbors(S, i, fn) {
  const W = S.W;
  const r = (i / W) | 0;
  const c = i - r * W;
  for (let d = 0; d < 4; d++) {
    const nr = r + DIRS[d][0];
    const nc = c + DIRS[d][1];
    if (!inb(S, nr, nc)) continue;
    fn(nr * W + nc, d);
  }
}

function bfsDist(S, origin, blockStrong) {
  const dist = new Int16Array(S.N);
  dist.fill(-1);
  if (origin < 0) return dist;
  const q = new Int32Array(S.N);
  let h = 0;
  let t = 0;
  dist[origin] = 0;
  q[t++] = origin;
  const cap = blockStrong ? S.bestArmy : INF;
  while (h < t) {
    const u = q[h++];
    const base = dist[u];
    neighbors(S, u, v => {
      if (dist[v] >= 0 || impassable(S, v)) return;
      if (blockStrong && !S.own[v] && S.visible[v] && S.army[v] >= cap && S.army[v] > 0) return;
      dist[v] = base + 1;
      q[t++] = v;
    });
  }
  return dist;
}

function weFirst(S) {
  return ((S.turn & 1) === 0) === (S.player === 0);
}

function exposes(S, src, leave) {
  if (src !== S.gen) return false;
  let danger = false;
  neighbors(S, S.gen, n => {
    if (S.opp[n] && (S.army[n] - 1) >= leave) danger = true;
  });
  return danger;
}

function threatSources(S, leave, ignore) {
  let best = 0;
  neighbors(S, S.gen, n => {
    if (n === ignore || !S.opp[n]) return;
    if ((S.army[n] - 1) > leave && S.army[n] > best) best = S.army[n];
  });
  return best;
}

function survives(S, leave, ignore) {
  return threatSources(S, leave, ignore) === 0;
}

function defendGeneral(S) {
  const threats = [];
  neighbors(S, S.gen, n => {
    if (S.opp[n] && S.army[n] > 1 && (S.army[n] - 1) >= S.army[S.gen]) threats.push(n);
  });
  if (!threats.length) return null;
  threats.sort((a, b) => S.army[b] - S.army[a]);

  for (let ti = 0; ti < threats.length; ti++) {
    const t = threats[ti];
    if (t === S.enemyGen) continue;
    let killer = -1;
    neighbors(S, t, src => {
      if (killer >= 0 || !S.own[src] || (S.army[src] - 1) <= S.army[t]) return;
      const leave = src === S.gen ? 1 : S.army[S.gen];
      if (!survives(S, leave, t)) return;
      killer = src;
    });
    if (killer >= 0) {
      const move = action(S, killer, t, 0);
      if (move) return move;
    }
  }

  let bestSrc = -1;
  neighbors(S, S.gen, src => {
    if (src === S.gen || !S.own[src] || S.army[src] < 2) return;
    const neu = S.army[S.gen] + S.army[src] - 1;
    if (!survives(S, neu, -1)) return;
    if (bestSrc < 0 || S.army[src] < S.army[bestSrc]) bestSrc = src;
  });
  if (bestSrc >= 0) {
    const move = action(S, bestSrc, S.gen, 0);
    if (move) return move;
  }

  const eg = S.enemyGen;
  if (eg >= 0 && S.visible[eg]) {
    const raced = killFrom(S, eg, true);
    if (raced) return raced;
  }

  bestSrc = -1;
  let bestNeu = -1;
  neighbors(S, S.gen, src => {
    if (src === S.gen || !S.own[src] || S.army[src] < 2) return;
    const neu = S.army[S.gen] + S.army[src] - 1;
    if (neu > bestNeu) {
      bestNeu = neu;
      bestSrc = src;
    }
  });
  if (bestSrc >= 0 && survives(S, bestNeu, -1)) return action(S, bestSrc, S.gen, 0);
  return null;
}

function killEnemyGeneral(S) {
  const eg = S.enemyGen;
  if (eg < 0 || !S.visible[eg]) return null;
  let adjacent = false;
  neighbors(S, eg, n => {
    if (S.own[n]) adjacent = true;
  });
  if (!adjacent) return null;
  return killFrom(S, eg, true);
}

function killFrom(S, target, race) {
  let best = null;
  neighbors(S, target, src => {
    if (!S.own[src] || (S.army[src] - 1) <= defOf(S, target)) return;
    if (race) {
      const their = threatSources(S, src === S.gen ? 1 : S.army[S.gen], -1);
      if (their) {
        const our = S.army[src];
        if (our < their) return;
        if (our === their && !weFirst(S)) return;
      }
      if (exposes(S, src, 1) && their) return;
    } else if (exposes(S, src, 1)) return;
    if (!best || S.army[src] < best.army) best = {src: src, army: S.army[src]};
  });
  if (!best) return null;
  return action(S, best.src, target, 0);
}

function defendOwnCities(S) {
  let best = null;
  for (let i = 0; i < S.N; i++) {
    if (!S.own[i] || !S.city[i]) continue;
    let threat = -1;
    let threatArmy = 0;
    neighbors(S, i, n => {
      if (S.opp[n] && (S.army[n] - 1) > S.army[i] && S.army[n] > threatArmy) {
        threat = n;
        threatArmy = S.army[n];
      }
    });
    if (threat < 0) continue;
    neighbors(S, i, src => {
      if (src === i || !S.own[src] || S.army[src] < 2) return;
      if (src === S.gen && exposes(S, src, 1)) return;
      const neu = S.army[i] + S.army[src] - 1;
      if ((threatArmy - 1) > neu) return;
      const waste = S.army[src];
      if (!best || waste < best.waste) best = {src: src, dst: i, waste: waste};
    });
    if (best) continue;
    neighbors(S, threat, src => {
      if (!S.own[src] || (S.army[src] - 1) <= S.army[threat]) return;
      if (src === S.gen && exposes(S, src, 1)) return;
      const our = S.army[src];
      const their = S.army[threat];
      if (our < their) return;
      if (our === their && !weFirst(S)) return;
      if (!best || our < best.waste) best = {src: src, dst: threat, waste: our};
    });
  }
  if (!best) return null;
  return action(S, best.src, best.dst, 0);
}

function captureAdjacentCity(S) {
  let best = null;
  const guard = garrisonOf(S);
  for (let i = 0; i < S.N; i++) {
    if (S.own[i] || !S.city[i] || !S.visible[i]) continue;
    const def = S.army[i];
    if (S.turn >= 1200 && !S.opp[i] && def > 4) continue;
    neighbors(S, i, src => {
      if (!S.own[src]) return;
      let split = 0;
      let send = S.army[src] - 1;
      let leave = 1;
      if (src === S.gen && guard > 1) {
        const half = S.army[src] >> 1;
        const leaveHalf = S.army[src] - half;
        if (half > def && leaveHalf >= guard) {
          split = 1;
          send = half;
          leave = leaveHalf;
        } else return;
      }
      if (send <= def) return;
      if (exposes(S, src, leave)) return;
      const remainder = send - def;
      if (S.turn >= 1200 && S.opp[i] && remainder < 20) return;
      let score = (S.opp[i] ? 1000 : 600) + remainder - def;
      if (src === S.gen) score -= 30;
      if (!best || score > best.score) best = {src: src, dst: i, split: split, score: score};
    });
  }
  if (!best) return null;
  return action(S, best.src, best.dst, best.split);
}

function reconnectSupply(S) {
  let unsup = 0;
  let unsupCity = 0;
  for (let i = 0; i < S.N; i++) {
    if (!S.own[i] || S.supplied[i]) continue;
    unsup++;
    if (S.city[i]) unsupCity++;
  }
  if (unsup < 4 && !unsupCity) return null;
  let best = null;
  for (let v = 0; v < S.N; v++) {
    if (S.own[v] || impassable(S, v)) continue;
    let touchS = 0;
    let touchU = 0;
    let score = 0;
    neighbors(S, v, n => {
      if (!S.own[n]) return;
      if (S.supplied[n]) touchS = 1;
      else {
        touchU = 1;
        score += S.city[n] ? 25 : 1;
      }
    });
    if (!touchS || !touchU) continue;
    const def = defOf(S, v);
    neighbors(S, v, src => {
      if (!S.own[src] || (S.army[src] - 1) <= def) return;
      if (S.army[src] >= 16 && S.army[src] >= S.bestArmy) return;
      if (exposes(S, src, 1)) return;
      const s = score * 50 - S.army[src];
      if (!best || s > best.s) best = {src: src, dst: v, s: s};
    });
  }
  if (!best) return null;
  return action(S, best.src, best.dst, 0);
}

function incomingPressure(S) {
  const dist = S.distGen;
  let worst = 0;
  for (let i = 0; i < S.N; i++) {
    if (!S.opp[i] || dist[i] < 0 || dist[i] > 6) continue;
    const power = S.army[i] - Math.max(0, dist[i] - 1);
    if (power > worst) worst = power;
  }
  return worst;
}

function recallForThreat(S) {
  const dist = S.distGen;
  const pressure = incomingPressure(S);
  if (pressure < 15 || pressure <= S.army[S.gen] + 4) return null;
  let threat = -1;
  neighbors(S, S.gen, n => {
    if (!S.opp[n]) return;
    if (threat < 0 || S.army[n] > S.army[threat]) threat = n;
  });
  if (threat >= 0) {
    let killer = -1;
    neighbors(S, threat, src => {
      if (!S.own[src] || (S.army[src] - 1) <= S.army[threat]) return;
      if (src === S.gen) return;
      if (killer < 0 || S.army[src] > S.army[killer]) killer = src;
    });
    if (killer >= 0) {
      const move = action(S, killer, threat, 0);
      if (move) return move;
    }
  }
  let pull = -1;
  for (let i = 0; i < S.N; i++) {
    if (i === S.gen || !S.own[i] || S.army[i] < 2 || dist[i] <= 0) continue;
    if (pull < 0 || S.army[i] > S.army[pull]) pull = i;
  }
  if (pull < 0) return null;
  let dest = -1;
  let destD = dist[pull];
  neighbors(S, pull, n => {
    if (dist[n] < 0 || dist[n] >= destD || impassable(S, n)) return;
    if (!S.own[n] && (S.army[pull] - 1) <= S.army[n]) return;
    if (dest < 0 || S.own[n] || dist[n] < destD) {
      dest = n;
      destD = dist[n];
    }
  });
  if (dest < 0) return null;
  return action(S, pull, dest, 0);
}

function chooseTarget(S) {
  let unsupCity = -1;
  let unsupDist = INF;
  for (let i = 0; i < S.N; i++) {
    if (!S.own[i] || S.supplied[i] || !S.city[i]) continue;
    const cut = cutTileNear(S, i);
    if (cut >= 0 && S.distGen[cut] >= 0 && S.distGen[cut] < unsupDist) {
      unsupDist = S.distGen[cut];
      unsupCity = cut;
    }
  }
  if (unsupCity >= 0) return {idx: unsupCity, type: 'city', enemy: true};

  if (S.turn >= 1100 && S.enemyGen >= 0) return {idx: S.enemyGen, type: 'general', enemy: true};

  let cityIdx = -1;
  let cityScore = -INF;
  for (let i = 0; i < S.N; i++) {
    if (memory.kind[i] !== 2 || S.own[i]) continue;
    const hops = S.distGen[i];
    if (hops < 0) continue;
    const enemyHeld = S.visible[i] ? S.opp[i] === 1 : memory.seenOwner[i] === (1 - S.player);
    const score = (enemyHeld ? 240 : 150) - hops * 6 - (defOf(S, i) >> 3);
    if (score > cityScore) {
      cityScore = score;
      cityIdx = i;
    }
  }

  if (S.enemyGen >= 0) {
    const hops = S.distGen[S.enemyGen];
    const readyish = S.bestArmy >= defOf(S, S.enemyGen) + (hops > 0 ? hops : 4) + 2;
    if (readyish && (hops >= 0 && hops <= 12 || S.turn >= 900 || cityIdx < 0)) {
      return {idx: S.enemyGen, type: 'general', enemy: true};
    }
  }

  if (cityIdx >= 0 && S.turn < 1200) {
    const enemyHeld = S.visible[cityIdx] ? S.opp[cityIdx] === 1 : memory.seenOwner[iOwner(cityIdx)] === (1 - S.player);
    return {idx: cityIdx, type: 'city', enemy: enemyHeld};
  }
  if (S.enemyGen >= 0) return {idx: S.enemyGen, type: 'general', enemy: true};
  return {idx: nearestFog(S), type: 'explore', enemy: false};
}

function iOwner(i) {
  return i;
}

function cutTileNear(S, cityIdx) {
  let best = -1;
  let bestScore = -1;
  for (let v = 0; v < S.N; v++) {
    if (S.own[v] || impassable(S, v)) continue;
    let touchS = false;
    let touchU = false;
    neighbors(S, v, n => {
      if (!S.own[n]) return;
      if (S.supplied[n]) touchS = true;
      else if (n === cityIdx || !S.supplied[n]) touchU = true;
    });
    if (!touchS || !touchU) continue;
    const near = Math.abs(((v / S.W) | 0) - ((cityIdx / S.W) | 0)) + Math.abs((v % S.W) - (cityIdx % S.W));
    const score = 100 - near;
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best >= 0 ? best : cityIdx;
}

function nearestKnownCity(S) {
  let best = -1;
  let bestD = INF;
  for (let i = 0; i < S.N; i++) {
    if (memory.kind[i] !== 2 || S.own[i]) continue;
    const d = S.distGen[i];
    if (d < 0) continue;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function nearestFog(S) {
  let best = -1;
  let bestD = INF;
  for (let i = 0; i < S.N; i++) {
    if (S.visible[i] || impassable(S, i)) continue;
    const d = S.distGen[i];
    if (d < 0) continue;
    if (d < bestD || (d === bestD && (best < 0 || i < best))) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function explore(S, allowGeneral) {
  const fogDist = fogDistance(S);
  const aim = nearestKnownCity(S);
  const aimDist = aim >= 0 ? bfsDist(S, aim, false) : null;
  let best = null;
  for (let src = 0; src < S.N; src++) {
    if (!S.own[src] || S.army[src] < 2) continue;
    if (!allowGeneral && src === S.gen) continue;
    if (!allowGeneral && S.army[src] > 6) continue;
    if (allowGeneral && src === S.gen && S.citiesOwned > 0 && S.army[src] > 8 && S.enemyContact) continue;
    const maxDef = allowGeneral ? 1 : 1;
    neighbors(S, src, dst => {
      if (S.own[dst] || impassable(S, dst) || S.city[dst] || (S.opp[dst] && memory.kind[dst] === 4)) return;
      const def = S.visible[dst] ? S.army[dst] : 0;
      if (def > maxDef) return;
      const send = S.army[src] - 1;
      if (send <= def) return;
      if (src === S.gen && garrisonOf(S) > 1) return;
      if (exposes(S, src, 1)) return;
      let heat = 0;
      neighbors(S, dst, n => {
        if (S.opp[n] && S.army[n] > heat) heat = S.army[n];
      });
      if (heat >= S.army[src] && heat > def + 2) return;
      let info = 0;
      const W = S.W;
      const r = (dst / W) | 0;
      const c = dst - r * W;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const nr = r + dr;
          const nc = c + dc;
          if (!inb(S, nr, nc)) continue;
          const j = nr * W + nc;
          if (!S.visible[j] && memory.kind[j] !== 1) info++;
        }
      }
      let score = info * 40 + 20 - S.army[src] * 3 - def * 10;
      if (fogDist[dst] >= 0 && fogDist[src] >= 0 && fogDist[dst] < fogDist[src]) score += 35;
      if (aimDist && aimDist[dst] >= 0 && aimDist[src] >= 0 && aimDist[dst] < aimDist[src]) score += 28;
      if (S.supplied[src]) score += 4;
      if (!best || score > best.score || (score === best.score && (dst < best.dst || (dst === best.dst && src < best.src)))) {
        best = {src: src, dst: dst, score: score};
      }
    });
  }
  if (best) return action(S, best.src, best.dst, 0);

  if (!allowGeneral) return null;
  let walker = -1;
  for (let i = 0; i < S.N; i++) {
    if (!S.own[i] || S.army[i] < 2) continue;
    if (fogDist[i] < 0) continue;
    if (i === S.gen && garrisonOf(S) > 1) continue;
    if (exposes(S, i, 1)) continue;
    if (walker < 0 || S.army[i] > S.army[walker]) walker = i;
  }
  if (walker < 0) return PASS;
  let dest = -1;
  let destD = fogDist[walker];
  neighbors(S, walker, n => {
    if (impassable(S, n) || fogDist[n] < 0 || fogDist[n] >= destD) return;
    if (!S.own[n] && (S.city[n] || S.army[n] >= S.army[walker] - 1)) return;
    destD = fogDist[n];
    dest = n;
  });
  if (dest < 0) return PASS;
  if (!S.own[dest] && (S.army[walker] - 1) <= (S.visible[dest] ? S.army[dest] : 0)) return PASS;
  return action(S, walker, dest, 0) || PASS;
}

function fogDistance(S) {
  const dist = new Int16Array(S.N);
  dist.fill(-1);
  const q = new Int32Array(S.N);
  let h = 0;
  let t = 0;
  for (let i = 0; i < S.N; i++) {
    if (S.visible[i] || impassable(S, i)) continue;
    dist[i] = 0;
    q[t++] = i;
  }
  while (h < t) {
    const u = q[h++];
    const base = dist[u];
    neighbors(S, u, v => {
      if (dist[v] >= 0 || impassable(S, v)) return;
      dist[v] = base + 1;
      q[t++] = v;
    });
  }
  return dist;
}

function routeCost(S, target) {
  const need = new Int32Array(S.N);
  const next = new Int32Array(S.N);
  need.fill(INF);
  next.fill(-1);
  if (target < 0 || impassable(S, target) && memory.kind[target] !== 2 && target !== S.enemyGen) {
    return {need: need, next: next};
  }
  const heap = [];
  const tdef = defOf(S, target);
  neighbors(S, target, u => {
    if (impassable(S, u)) return;
    need[u] = tdef + 2;
    next[u] = target;
    heapPush(heap, need[u], u);
  });
  const done = new Uint8Array(S.N);
  while (heap.length) {
    const item = heapPop(heap);
    const u = item.idx;
    if (item.cost !== need[u] || done[u]) continue;
    done[u] = 1;
    neighbors(S, u, v => {
      if (v === target || impassable(S, v)) return;
      const req = S.own[u] ? need[u] : need[u] + defOf(S, u) + 1;
      if (req < need[v]) {
        need[v] = req;
        next[v] = u;
        heapPush(heap, req, v);
      }
    });
  }
  return {need: need, next: next};
}

function slackFor(S, target) {
  if (target.type === 'general') return 3;
  if (target.enemy) return 1;
  return 0;
}

function planSend(S, src, dst, need) {
  const full = S.army[src];
  const fullSend = full - 1;
  const guard = src === S.gen ? garrisonOf(S) : 1;
  if (src === S.gen && incomingPressure(S) > S.army[S.gen]) return null;
  if (guard > 1) {
    const half = full >> 1;
    const leave = full - half;
    if (half > 0 && (half + 1) >= need && leave >= guard && !exposes(S, src, leave) && (S.own[dst] || half > defOf(S, dst))) {
      return {split: 1, send: half};
    }
    if (S.own[dst] && half >= 8 && leave >= guard && full >= 24 && !exposes(S, src, leave)) {
      return {split: 1, send: half};
    }
    return null;
  }
  if (full >= need && !exposes(S, src, 1) && (S.own[dst] || fullSend > defOf(S, dst))) {
    return {split: 0, send: fullSend};
  }
  return null;
}

function gatherToward(S, goal) {
  if (goal < 0) return null;
  const dist = goal === S.gen ? S.distGen : bfsDist(S, goal, false);
  let best = -1;
  let bestD = INF;
  let bestA = -1;
  for (let i = 0; i < S.N; i++) {
    if (i === goal || !S.own[i] || S.army[i] < 2 || S.army[i] >= 8) continue;
    if (i === S.gen && garrisonOf(S) > 1) continue;
    const d = dist[i];
    if (d <= 0) continue;
    if (d < bestD || (d === bestD && S.army[i] > bestA)) {
      best = i;
      bestD = d;
      bestA = S.army[i];
    }
  }
  if (best < 0) return null;
  let dest = -1;
  let destOwn = -1;
  let destD = bestD;
  neighbors(S, best, n => {
    if (dist[n] < 0 || dist[n] >= destD || impassable(S, n)) return;
    if (!S.own[n] && (S.city[n] || (S.army[best] - 1) <= defOf(S, n))) return;
    const ownBit = S.own[n] ? 1 : 0;
    if (dest < 0 || ownBit > destOwn || (ownBit === destOwn && dist[n] < destD)) {
      dest = n;
      destOwn = ownBit;
      destD = dist[n];
    }
  });
  if (dest < 0) return null;
  return action(S, best, dest, 0);
}

function peelGeneral(S, route) {
  const guard = garrisonOf(S);
  if (guard <= 1 || S.gen < 0) return null;
  const full = S.army[S.gen];
  const half = full >> 1;
  const leave = full - half;
  if (half < 4 || leave < guard) return null;
  let dest = -1;
  let bestKey = INF + 1;
  neighbors(S, S.gen, n => {
    if (impassable(S, n)) return;
    if (!S.own[n] && (S.city[n] || half <= defOf(S, n))) return;
    const need = route.need[n];
    const key = (need >= INF ? INF : need) + (S.own[n] ? 0 : 5000);
    if (key < bestKey) {
      bestKey = key;
      dest = n;
    }
  });
  if (dest < 0) return null;
  if (exposes(S, S.gen, leave)) return null;
  return action(S, S.gen, dest, 1);
}

function huntGoal(S) {
  if (S.enemyGen >= 0 && S.bestArmy >= 36) return S.enemyGen;
  let city = -1;
  let cityD = INF;
  for (let i = 0; i < S.N; i++) {
    if (S.own[i] || memory.kind[i] !== 2) continue;
    const d = S.distGen[i];
    if (d < 0 || d >= cityD) continue;
    cityD = d;
    city = i;
  }
  if (city >= 0) return city;
  let foe = -1;
  let foeD = INF;
  for (let i = 0; i < S.N; i++) {
    if (!S.opp[i] || !S.visible[i] || S.army[i] < 8) continue;
    const d = S.distGen[i];
    if (d < 0 || d >= foeD) continue;
    foeD = d;
    foe = i;
  }
  return foe;
}

function stepToward(S, src, dist) {
  if (!dist || dist[src] <= 0) return -1;
  const d0 = dist[src];
  const send = S.army[src] - 1;
  let dest = -1;
  let destD = d0;
  let destOwn = -1;
  neighbors(S, src, n => {
    const d = dist[n];
    if (d < 0 || d >= d0 || impassable(S, n)) return;
    if (!S.own[n] && send <= defOf(S, n)) return;
    if (!S.own[n] && !S.visible[n]) {
      let heat = 0;
      neighbors(S, n, k => {
        if (S.opp[k] && S.visible[k] && S.army[k] > heat) heat = S.army[k];
      });
      if (heat >= send) return;
    }
    const ownBit = S.own[n] ? 1 : 0;
    if (dest < 0 || d < destD || (d === destD && ownBit > destOwn)) {
      dest = n;
      destD = d;
      destOwn = ownBit;
    }
  });
  return dest;
}

function pushStack(S) {
  let big = -1;
  for (let i = 0; i < S.N; i++) {
    if (!S.own[i] || S.army[i] < 16) continue;
    if (big < 0 || S.army[i] > S.army[big]) big = i;
  }
  if (big < 0) return null;
  const goal = huntGoal(S);
  let dist = goal >= 0 ? bfsDist(S, goal, false) : null;
  if (!dist || dist[big] < 0) dist = fogDistance(S);
  if (!dist || dist[big] <= 0) return null;
  const dest = stepToward(S, big, dist);
  if (dest < 0) return null;
  if (big === S.gen) {
    const guard = garrisonOf(S);
    const half = S.army[big] >> 1;
    const leave = S.army[big] - half;
    if (guard > 1 && (half < 8 || leave < guard)) return null;
    if (exposes(S, big, guard > 1 ? leave : 1)) return null;
    return action(S, big, dest, guard > 1 ? 1 : 0);
  }
  return action(S, big, dest, 0);
}

function findStrike(S, route, target) {
  const slack = slackFor(S, target);
  let best = null;
  for (let i = 0; i < S.N; i++) {
    if (!S.own[i] || S.army[i] < 2) continue;
    const need = route.need[i];
    if (need >= INF) continue;
    const nxt = route.next[i];
    if (nxt < 0 || impassable(S, nxt) || route.next[nxt] === i) continue;
    const plan = planSend(S, i, nxt, need + slack);
    if (!plan) continue;
    if (!best || need < best.need || (need === best.need && S.army[i] > best.army)) {
      best = {src: i, dst: nxt, need: need, army: S.army[i], split: plan.split};
    }
  }
  if (!best) return null;
  return action(S, best.src, best.dst, best.split);
}

function feedStack(S, route) {
  let best = null;
  for (let i = 0; i < S.N; i++) {
    if (!S.own[i] || S.army[i] < 2 || i === S.gen) continue;
    if (exposes(S, i, 1)) continue;
    const nxt = route.next[i];
    let dest = -1;
    if (nxt >= 0 && S.own[nxt] && route.need[nxt] < route.need[i]) dest = nxt;
    else {
      let bestNeed = route.need[i];
      neighbors(S, i, v => {
        if (!S.own[v] || route.need[v] >= bestNeed) return;
        bestNeed = route.need[v];
        dest = v;
      });
    }
    if (dest < 0) continue;
    const need = route.need[i] >= INF ? 999999 : route.need[i];
    if (!best || S.army[i] > best.army || (S.army[i] === best.army && need < best.need)) {
      best = {src: i, dest: dest, need: need, army: S.army[i]};
    }
  }
  if (!best) return null;
  return action(S, best.src, best.dest, 0);
}

function heapPush(heap, cost, idx) {
  heap.push({cost: cost, idx: idx});
  let p = heap.length - 1;
  while (p > 0) {
    const parent = (p - 1) >> 1;
    if (heap[parent].cost <= heap[p].cost) break;
    const tmp = heap[parent];
    heap[parent] = heap[p];
    heap[p] = tmp;
    p = parent;
  }
}

function heapPop(heap) {
  const top = heap[0];
  const last = heap.pop();
  if (heap.length) {
    heap[0] = last;
    let p = 0;
    for (;;) {
      const l = p * 2 + 1;
      const r = l + 1;
      let s = p;
      if (l < heap.length && heap[l].cost < heap[s].cost) s = l;
      if (r < heap.length && heap[r].cost < heap[s].cost) s = r;
      if (s === p) break;
      const tmp = heap[p];
      heap[p] = heap[s];
      heap[s] = tmp;
      p = s;
    }
  }
  return top;
}

module.exports = {act: act, reset: reset};
