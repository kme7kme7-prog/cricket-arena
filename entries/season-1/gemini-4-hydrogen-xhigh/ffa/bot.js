'use strict';

// FFA Generals.io Bot (cricket-arena/ffa-standard-2.0.0)
// v1: Multi-seat FFA architecture adapted from proven duel v9 engine:
//     - Tracks 4 seats (enemyGens[0..3], seatEliminated[0..3], per-seat estOwner/estArmy)
//     - Multi-general lethal kill search (captures yield full land + ceil(army/2) snowball)
//     - Same-seat cluster threat evaluation & general defense
//     - Interior/unexplored frontier guidance replacing 2-player symmetry
//     - Per-seat endgame standings & high-efficiency harvest (1200+/1400+)

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const PASS = [1, 0, 0, 0, 0];

let mem = null;

function reset() {
  mem = null;
}

function initMemory(H, W, view) {
  const N = H * W;
  const mySeat = view.player;
  const players = view.players || 4;
  let myGen = -1;
  const isStructure = new Uint8Array(N);
  const isMountain = new Uint8Array(N);
  const isCity = new Uint8Array(N);

  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      if (view.owned_cells[r][c] && view.generals[r][c]) myGen = i;
      if (view.mountains[r][c]) isMountain[i] = 1;
      if (view.castles[r][c]) isCity[i] = 1;
      if (view.mountains[r][c] || view.castles[r][c] || view.structures_in_fog[r][c]) {
        isStructure[i] = 1;
      }
    }
  }

  // Pick a walkable interior anchor near board center for early expansion orientation.
  const cr = (H - 1) * 0.5, cc = (W - 1) * 0.5;
  let centerAnchor = Math.floor(H / 2) * W + Math.floor(W / 2);
  let bestCDist = 1e9;
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      if (isStructure[i]) continue;
      const d = Math.abs(r - cr) + Math.abs(c - cc);
      if (d < bestCDist) {
        bestCDist = d;
        centerAnchor = i;
      }
    }
  }

  return {
    H,
    W,
    N,
    mySeat,
    players,
    lastTurn: -1,
    myGen,
    enemyGens: new Array(players).fill(-1),
    seatEliminated: new Array(players).fill(false),
    centerAnchor,
    isMountain,
    isCity,
    isStructure,
    lastSeen: new Int16Array(N).fill(-1),
    lastOwner: new Int8Array(N).fill(-3),
    estOwner: new Int8Array(N).fill(-3),
    estArmy: new Int32Array(N),
    lastMovedTo: -1,
    lastMovedFrom: -1,
    revStreak: 0,
    lastWasGather: false,
    cityTarget: -1,
    cityCommitTurn: -1,
    cityBlockUntil: new Int16Array(N),
    cityMoveHist: [],
    cityStreak: 0,
  };
}

function markSeatEliminated(deadSeat, capturerSeat) {
  const { N, estOwner, estArmy, enemyGens, seatEliminated } = mem;
  if (deadSeat < 0 || deadSeat >= seatEliminated.length || seatEliminated[deadSeat]) return;
  seatEliminated[deadSeat] = true;
  enemyGens[deadSeat] = -1;
  for (let i = 0; i < N; i++) {
    if (estOwner[i] === deadSeat) {
      estOwner[i] = capturerSeat >= 0 ? capturerSeat : -4;
      estArmy[i] = Math.max(1, Math.ceil(estArmy[i] / 2));
    }
  }
}

function updateMemory(view) {
  const H = view.armies.length;
  const W = view.armies[0].length;
  const t = view.timestep;

  if (!mem || mem.lastTurn >= t || mem.H !== H || mem.W !== W) {
    mem = initMemory(H, W, view);
  }
  mem.lastTurn = t;

  const { mySeat, players, isMountain, isCity, isStructure, lastSeen, lastOwner, estOwner, estArmy, enemyGens, seatEliminated } = mem;
  const seenSeatTiles = new Uint8Array(players);

  for (let r = 0; r < H; r++) {
    const armRow = view.armies[r];
    const ownRow = view.owned_cells[r];
    const mntRow = view.mountains[r];
    const casRow = view.castles[r];
    const genRow = view.generals[r];
    const visRow = view.visible_cells[r];
    const ownerRow = view.owners[r];
    const sfogRow = view.structures_in_fog[r];

    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      if (ownRow[c] && genRow[c]) mem.myGen = i;

      if (visRow[c]) {
        if (mntRow[c]) {
          isMountain[i] = 1;
          isStructure[i] = 1;
        }
        if (casRow[c]) {
          isCity[i] = 1;
          isStructure[i] = 1;
        }
        const o = ownerRow[c];
        if (o >= 0 && o < players) seenSeatTiles[o] = 1;

        for (let s = 0; s < players; s++) {
          if (s !== mySeat && enemyGens[s] === i && (!genRow[c] || o !== s)) {
            markSeatEliminated(s, o);
          }
        }
        if (o >= 0 && o !== mySeat && genRow[c] && !seatEliminated[o]) {
          enemyGens[o] = i;
        }

        lastSeen[i] = t;
        lastOwner[i] = o;
        estOwner[i] = o;
        estArmy[i] = armRow[c];
      } else {
        if (sfogRow[c]) isStructure[i] = 1;
        if (estOwner[i] === mySeat) {
          estOwner[i] = -4;
          estArmy[i] = Math.max(1, estArmy[i]);
        } else if (estOwner[i] >= 0 && estOwner[i] !== mySeat && t < 1200) {
          const s = estOwner[i];
          if (t > 0 && t % 2 === 0 && (isCity[i] || i === enemyGens[s])) {
            estArmy[i] = Math.min(999, estArmy[i] + 1);
          }
          if (t > 0 && t % 50 === 0) {
            estArmy[i] = Math.min(999, estArmy[i] + 1);
          }
        }
      }
    }
  }

  if (t >= 1200) {
    for (let s = 0; s < players; s++) {
      if (s !== mySeat && !seenSeatTiles[s] && !seatEliminated[s]) {
        markSeatEliminated(s, -1);
      }
    }
  }
}

function bfsDist(sources, blocked) {
  const { H, W, N } = mem;
  const dist = new Int16Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0, tail = 0;
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    if (s >= 0 && dist[s] === -1) {
      dist[s] = 0;
      q[tail++] = s;
    }
  }
  while (head < tail) {
    const u = q[head++];
    const d = dist[u] + 1;
    const r = (u / W) | 0, c = u % W;
    for (let k = 0; k < 4; k++) {
      const nr = r + DIRS[k][0], nc = c + DIRS[k][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const v = nr * W + nc;
      if (dist[v] !== -1 || blocked[v]) continue;
      dist[v] = d;
      q[tail++] = v;
    }
  }
  return dist;
}

function makeMove(src, dst, split, isGather = false) {
  const W = mem.W;
  const r = (src / W) | 0, c = src % W;
  const nr = (dst / W) | 0, nc = dst % W;
  let dir = 0;
  if (nr === r - 1) dir = 0;
  else if (nr === r + 1) dir = 1;
  else if (nc === c - 1) dir = 2;
  else if (nc === c + 1) dir = 3;
  else return PASS;
  mem.revStreak = (src === mem.lastMovedTo && dst === mem.lastMovedFrom) ? mem.revStreak + 1 : 0;
  mem.lastMovedFrom = src;
  mem.lastMovedTo = dst;
  mem.lastWasGather = !!isGather;
  return [0, r, c, dir, split ? 1 : 0];
}

function findPathNext(src, target, view, options = {}) {
  if (src === target) return null;
  const { H, W, N, mySeat, isMountain, isStructure, estOwner, estArmy } = mem;
  const avoidNeutralCities = options.avoidNeutralCities !== false;
  const avoidStructuresInFog = options.avoidStructuresInFog !== false;
  const preferOwned = options.preferOwned !== false;
  const ownedOnly = options.ownedOnly === true;

  const cost = new Float64Array(N).fill(1e15);
  const steps = new Int16Array(N).fill(0);
  const parent = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);

  const heapIdx = new Int32Array(N * 2);
  const heapVal = new Float64Array(N * 2);
  let hSize = 0;

  function push(node, val) {
    let i = hSize++;
    heapIdx[i] = node;
    heapVal[i] = val;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapVal[p] <= heapVal[i]) break;
      const ti = heapIdx[p], tv = heapVal[p];
      heapIdx[p] = heapIdx[i]; heapVal[p] = heapVal[i];
      heapIdx[i] = ti; heapVal[i] = tv;
      i = p;
    }
  }
  function pop() {
    const top = heapIdx[0];
    hSize--;
    if (hSize > 0) {
      heapIdx[0] = heapIdx[hSize];
      heapVal[0] = heapVal[hSize];
      let i = 0;
      while (true) {
        let best = i, l = i * 2 + 1, r = l + 1;
        if (l < hSize && heapVal[l] < heapVal[best]) best = l;
        if (r < hSize && heapVal[r] < heapVal[best]) best = r;
        if (best === i) break;
        const ti = heapIdx[i], tv = heapVal[i];
        heapIdx[i] = heapIdx[best]; heapVal[i] = heapVal[best];
        heapIdx[best] = ti; heapVal[best] = tv;
        i = best;
      }
    }
    return top;
  }

  cost[src] = 0;
  push(src, 0);

  while (hSize > 0) {
    const u = pop();
    if (closed[u]) continue;
    closed[u] = 1;
    if (u === target) break;
    const ur = (u / W) | 0, uc = u % W;

    for (let k = 0; k < 4; k++) {
      const nr = ur + DIRS[k][0], nc = uc + DIRS[k][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const v = nr * W + nc;
      if (closed[v] || isMountain[v]) continue;

      const vis = view.visible_cells[nr][nc];
      if (!vis && isStructure[v] && v !== target && avoidStructuresInFog) continue;

      const owned = view.owned_cells[nr][nc];
      if (ownedOnly && !owned && v !== target) continue;

      const o = vis ? view.owners[nr][nc] : estOwner[v];
      const a = vis ? view.armies[nr][nc] : estArmy[v];

      let stepCost = 1.0;
      if (v !== target) {
        if (owned) {
          stepCost = preferOwned ? Math.max(0.45, 0.94 - Math.min(0.45, a * 0.015)) : 0.98;
        } else if (vis && view.castles[nr][nc] && o === -1) {
          if (avoidNeutralCities) continue;
          stepCost = 20 + a;
        } else if ((o >= 0 && o !== mySeat) || o === -4 || (vis && view.opponent_cells[nr][nc])) {
          stepCost = 1.2 + Math.max(0, a) * 0.35;
        } else if (vis && view.neutral_cells[nr][nc]) {
          stepCost = 1.15;
        } else {
          stepCost = 1.25;
        }
      } else {
        stepCost = owned ? 0.5 : 1.0;
      }

      const ncst = cost[u] + stepCost;
      if (ncst < cost[v]) {
        cost[v] = ncst;
        steps[v] = steps[u] + 1;
        parent[v] = u;
        push(v, ncst);
      }
    }
  }

  if (parent[target] === -1) return null;
  let cur = target;
  while (parent[cur] !== -1 && parent[cur] !== src) {
    cur = parent[cur];
  }
  if (parent[cur] !== src) return null;
  return { next: cur, steps: steps[target], cost: cost[target] };
}

function findLethalKillMove(view, genReserve, nearestEnemyToGen) {
  const { H, W, N, mySeat, enemyGens, seatEliminated, isMountain, isStructure, myGen } = mem;
  const targets = [];
  for (let s = 0; s < enemyGens.length; s++) {
    if (s === mySeat || seatEliminated[s]) continue;
    const eg = enemyGens[s];
    if (eg < 0) continue;
    const er = (eg / W) | 0, ec = eg % W;
    if (!view.visible_cells[er][ec] && view.timestep < 1200) continue;
    if (view.owners[er][ec] !== s || !view.generals[er][ec]) continue;
    targets.push({ seat: s, idx: eg, r: er, c: ec, army: view.armies[er][ec] });
  }
  if (!targets.length) return null;

  let minTargetArmy = 1e9;
  for (const tg of targets) if (tg.army < minTargetArmy) minTargetArmy = tg.army;
  const minStack = minTargetArmy <= 15 ? 4 : Math.max(8, Math.floor(minTargetArmy * 0.45));

  const stacks = [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (view.owned_cells[r][c] && view.armies[r][c] >= minStack) {
        stacks.push({ i: r * W + c, army: view.armies[r][c] });
      }
    }
  }
  stacks.sort((a, b) => b.army - a.army);
  const topStacks = stacks.slice(0, 8);

  let bestKill = null;

  for (const tg of targets) {
    const targetGen = tg.idx;
    const eGenArmy = tg.army;
    const sd = view.timestep >= 1200;

    for (const st of topStacks) {
      if (st.army < (eGenArmy <= 15 ? 4 : Math.max(8, Math.floor(eGenArmy * 0.45)))) continue;
      const isGen = st.i === myGen;
      const mustSplitGen = isGen && genReserve > 1 && nearestEnemyToGen <= 9;

      for (let mode = 0; mode < 2; mode++) {
        const stepPenalty = mode === 0 ? 1000 : 20;
        const maxDepth = mode === 0 ? (sd ? 28 : 22) : (sd ? 16 : 12);
        const bestScore = new Float64Array(N).fill(-1e15);
        const bestRem = new Int32Array(N).fill(-1e9);
        const steps = new Int16Array(N).fill(0);
        const parent = new Int32Array(N).fill(-1);
        const done = new Uint8Array(N);

        const simStart = (isGen && mustSplitGen) ? Math.floor(st.army / 2) + 1 : st.army;
        if (simStart <= 1) continue;
        bestRem[st.i] = simStart;
        bestScore[st.i] = simStart;
        const queue = [st.i];

        while (queue.length > 0) {
          let bi = 0;
          for (let q = 1; q < queue.length; q++) {
            if (bestScore[queue[q]] > bestScore[queue[bi]]) bi = q;
          }
          const u = queue[bi];
          queue[bi] = queue[queue.length - 1];
          queue.pop();
          if (done[u]) continue;
          done[u] = 1;
          if (u === targetGen) break;
          if (steps[u] >= maxDepth) continue;

          const ur = (u / W) | 0, uc = u % W;
          const rem = bestRem[u];
          if (rem <= 1) continue;
          const moveAmt = rem - 1;

          for (let k = 0; k < 4; k++) {
            const nr = ur + DIRS[k][0], nc = uc + DIRS[k][1];
            if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
            const v = nr * W + nc;
            if (done[v] || isMountain[v]) continue;
            const vis = view.visible_cells[nr][nc];
            if (!vis && isStructure[v] && v !== targetGen) continue;

            let nextRem;
            if (view.owned_cells[nr][nc]) {
              nextRem = moveAmt + view.armies[nr][nc];
            } else if (vis) {
              if (view.castles[nr][nc] && view.owners[nr][nc] === -1 && v !== targetGen && moveAmt <= view.armies[nr][nc] + 5) continue;
              nextRem = moveAmt - view.armies[nr][nc];
            } else {
              nextRem = moveAmt - Math.max(1, mem.estArmy[v]);
            }

            if (nextRem <= 0) continue;
            const nextSteps = steps[u] + 1;
            const sc = nextRem - nextSteps * stepPenalty;
            if (sc > bestScore[v]) {
              bestScore[v] = sc;
              bestRem[v] = nextRem;
              steps[v] = nextSteps;
              parent[v] = u;
              queue.push(v);
            }
          }
        }

        if (parent[targetGen] !== -1) {
          const kLen = steps[targetGen];
          if (isGen && kLen > 2 && !mustSplitGen && st.army - Math.floor(st.army / 2) < genReserve) continue;
          const growthBuffer = !sd ? Math.floor((kLen + 1) / 2) + 1 : 0;
          const margin = bestRem[targetGen] - growthBuffer;
          if (margin > (mode === 1 ? 2 : 0)) {
            let cur = targetGen;
            while (parent[cur] !== -1 && parent[cur] !== st.i) cur = parent[cur];
            if (parent[cur] === st.i) {
              const split = (isGen && kLen > 1 && (mustSplitGen || kLen > 2)) ? 1 : 0;
              const sentAmt = split ? Math.floor(st.army / 2) : st.army - 1;
              const rankScore = -kLen * 100 + margin;
              if (!bestKill || rankScore > bestKill.rankScore) {
                bestKill = { src: st.i, dst: cur, split, steps: kLen, margin, srcArmy: sentAmt + 1, rankScore };
              }
              if (mode === 0) break;
            }
          }
        }
      }
    }
  }
  return bestKill;
}

function defendGeneralMove(view, distFromGen) {
  const { H, W, myGen } = mem;
  if (myGen < 0) return null;
  const gr = (myGen / W) | 0, gc = myGen % W;
  const myGenArmy = view.armies[gr][gc];

  const horizon = view.timestep >= 1200 ? 14 : 9;
  const threats = [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (!view.opponent_cells[r][c]) continue;
      if (view.generals[r][c]) continue;
      const a = view.armies[r][c];
      if (a <= 1) continue;
      const ownerSeat = view.owners[r][c];
      const idx = r * W + c;
      const d = distFromGen[idx];
      if (d > 0 && d <= horizon) {
        let clusterBonus = 0;
        for (let r2 = Math.max(0, r - 2); r2 <= Math.min(H - 1, r + 2); r2++) {
          for (let c2 = Math.max(0, c - 2); c2 <= Math.min(W - 1, c + 2); c2++) {
            const d2 = Math.abs(r2 - r) + Math.abs(c2 - c);
            if (d2 > 0 && d2 <= 2 && view.owners[r2][c2] === ownerSeat && view.armies[r2][c2] >= 4) {
              clusterBonus += view.armies[r2][c2] - 1;
            }
          }
        }
        const effectiveThreat = a + Math.floor(clusterBonus * 0.55);
        const arrival = effectiveThreat - d;
        const genGrowth = view.timestep < 1200 ? Math.floor(d / 2) : 0;
        const danger = arrival - (myGenArmy + genGrowth);
        if (danger >= -4 || (d <= 3 && a >= myGenArmy - 2) || (d <= 6 && a >= Math.max(18, Math.floor(myGenArmy * 0.72)))) {
          threats.push({ idx, r, c, a, d, danger, effectiveThreat });
        }
      }
    }
  }
  if (!threats.length) return null;
  threats.sort((a, b) => {
    const aImm = (a.d === 1 && a.a - 1 >= myGenArmy) ? 1 : 0;
    const bImm = (b.d === 1 && b.a - 1 >= myGenArmy) ? 1 : 0;
    if (aImm !== bImm) return bImm - aImm;
    return b.danger - a.danger || a.d - b.d;
  });
  const top = threats[0];

  if (top.d === 1 && top.a - 1 >= myGenArmy) {
    let bestReinf = null;
    for (let k = 0; k < 4; k++) {
      const nr = gr + DIRS[k][0], nc = gc + DIRS[k][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      if (!view.owned_cells[nr][nc]) continue;
      const na = view.armies[nr][nc];
      if (na <= 1) continue;
      if (!bestReinf || na > bestReinf.army) {
        bestReinf = { src: nr * W + nc, dst: myGen, army: na };
      }
    }
    if (bestReinf && myGenArmy + (bestReinf.army - 1) > top.a - 1) {
      return { move: makeMove(bestReinf.src, bestReinf.dst, 0), urgent: true, top };
    }
    let bestCounter = null;
    for (let k = 0; k < 4; k++) {
      const nr = top.r + DIRS[k][0], nc = top.c + DIRS[k][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const nidx = nr * W + nc;
      if (nidx === myGen || !view.owned_cells[nr][nc]) continue;
      const na = view.armies[nr][nc];
      if (na <= 1) continue;
      const remainingEnemy = Math.max(0, top.a - (na - 1));
      if (na - 1 > top.a || remainingEnemy - 1 < myGenArmy) {
        if (!bestCounter || na > bestCounter.army) {
          bestCounter = { src: nidx, dst: top.idx, army: na };
        }
      }
    }
    if (bestCounter) return { move: makeMove(bestCounter.src, bestCounter.dst, 0), urgent: true, top };
    if (bestReinf) return { move: makeMove(bestReinf.src, bestReinf.dst, 0), urgent: true, top };
    if (myGenArmy - 1 > top.a) return { move: makeMove(myGen, top.idx, 0), urgent: true, top };
  }

  let bestIntercept = null;
  let bestPull = null;
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (!view.owned_cells[r][c]) continue;
      const s = r * W + c;
      if (s === myGen) continue;
      const a = view.armies[r][c];
      if (a < 2) continue;
      const dg = distFromGen[s];
      if (dg <= 0 || dg > horizon + 4) continue;

      const manh = Math.abs(r - top.r) + Math.abs(c - top.c);
      if (a > top.a + 2 && manh <= top.d + 2) {
        const path = findPathNext(s, top.idx, view);
        if (path && path.steps <= top.d + 2) {
          const score = a - path.steps * 2.5;
          if (!bestIntercept || score > bestIntercept.score) {
            bestIntercept = { src: s, dst: path.next, score };
          }
        }
      }
      if ((top.danger >= -3 || top.d <= 3) && dg <= top.d + 2) {
        const path = findPathNext(s, myGen, view);
        if (path && path.steps <= top.d + 1 && (a >= 3 || (a === 2 && top.danger >= -2 && path.steps <= top.d && dg <= 2))) {
          if (path.steps > 1 && s === mem.lastMovedTo && path.next === mem.lastMovedFrom) continue;
          const score = (a - 1) - path.steps * 1.5;
          if (!bestPull || score > bestPull.score) {
            bestPull = { src: s, dst: path.next, score };
          }
        }
      }
    }
  }
  if (bestIntercept) return { move: makeMove(bestIntercept.src, bestIntercept.dst, 0), urgent: top.d <= 3, top };
  if (bestPull && (top.danger >= -2 || top.d <= 3)) {
    return { move: makeMove(bestPull.src, bestPull.dst, 0), urgent: top.d <= 3, top };
  }

  return null;
}

function openingMove(view, distToTarget) {
  const { H, W, myGen, isMountain, isStructure } = mem;
  const t = view.timestep;
  if (myGen < 0) return PASS;
  const gr = (myGen / W) | 0, gc = myGen % W;
  const genArmy = view.armies[gr][gc];

  if (t < 24) return PASS;

  function scoreNeutral(idx) {
    const r = (idx / W) | 0, c = idx % W;
    let freeDeg = 0;
    let adjStruct = 0;
    let adjOwned = 0;
    for (let k = 0; k < 4; k++) {
      const nr = r + DIRS[k][0], nc = c + DIRS[k][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (isMountain[ni] || (!view.visible_cells[nr][nc] && isStructure[ni])) continue;
      if (view.owned_cells[nr][nc]) adjOwned++;
      else freeDeg++;
    }
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const nr = r + dr, nc = c + dc;
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        if (!view.visible_cells[nr][nc] && isStructure[nr * W + nc]) adjStruct++;
      }
    }
    const targetDist = distToTarget[idx] >= 0 ? distToTarget[idx] : 99;
    let sc = freeDeg * 4 - adjOwned * 3 - targetDist * 0.55 + adjStruct * 0.8;
    if (freeDeg === 0) sc -= 25;
    return sc;
  }

  if (mem.lastMovedTo >= 0) {
    const lr = (mem.lastMovedTo / W) | 0, lc = mem.lastMovedTo % W;
    if (view.owned_cells[lr][lc] && view.armies[lr][lc] >= 2 && mem.lastMovedTo !== myGen) {
      let bestDst = -1, bestScore = -1e9;
      for (let k = 0; k < 4; k++) {
        const nr = lr + DIRS[k][0], nc = lc + DIRS[k][1];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const ni = nr * W + nc;
        if (isMountain[ni] || view.owned_cells[nr][nc]) continue;
        if (view.castles[nr][nc] && view.owners[nr][nc] === -1) continue;
        if (!view.visible_cells[nr][nc] && isStructure[ni]) continue;
        const sc = scoreNeutral(ni) + (view.opponent_cells[nr][nc] && view.armies[lr][lc] - 1 > view.armies[nr][nc] ? 25 : 0);
        if (sc > bestScore) {
          bestScore = sc;
          bestDst = ni;
        }
      }
      if (bestDst >= 0) return makeMove(mem.lastMovedTo, bestDst, 0);
    }
  }

  if (genArmy >= 2 && (t <= 35 ? genArmy >= 12 : (t >= 44 || genArmy >= 6))) {
    let bestDst = -1, bestScore = -1e9;
    for (let k = 0; k < 4; k++) {
      const nr = gr + DIRS[k][0], nc = gc + DIRS[k][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (isMountain[ni] || view.owned_cells[nr][nc]) continue;
      if (view.castles[nr][nc] && view.owners[nr][nc] === -1) continue;
      if (!view.visible_cells[nr][nc] && isStructure[ni]) continue;
      const sc = scoreNeutral(ni);
      if (sc > bestScore) {
        bestScore = sc;
        bestDst = ni;
      }
    }
    if (bestDst >= 0) return makeMove(myGen, bestDst, 0);
  }

  if (t >= 37) {
    let bestSrc = -1, bestDst = -1, bestScore = -1e9;
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        if (!view.owned_cells[r][c] || view.armies[r][c] < 2) continue;
        const s = r * W + c;
        if (s === myGen && t < 44 && view.armies[r][c] < 6) continue;
        for (let k = 0; k < 4; k++) {
          const nr = r + DIRS[k][0], nc = c + DIRS[k][1];
          if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
          const ni = nr * W + nc;
          if (isMountain[ni] || view.owned_cells[nr][nc]) continue;
          if (view.castles[nr][nc] && view.owners[nr][nc] === -1) continue;
          if (!view.visible_cells[nr][nc] && isStructure[ni]) continue;
          const sc = scoreNeutral(ni) + view.armies[r][c] * 2;
          if (sc > bestScore) {
            bestScore = sc;
            bestSrc = s;
            bestDst = ni;
          }
        }
      }
    }
    if (bestSrc >= 0) return makeMove(bestSrc, bestDst, 0);
  }

  return PASS;
}

function safeMoveWithReserve(src, dst, view, genReserve, allowSplit = true, isGather = false) {
  const W = mem.W;
  const r = (src / W) | 0, c = src % W;
  const army = view.armies[r][c];
  if (army <= 1) return null;
  if (src !== mem.myGen || genReserve <= 1) {
    return makeMove(src, dst, 0, isGather);
  }
  const half = Math.floor(army / 2);
  const keepHalf = army - half;
  if (allowSplit && keepHalf >= genReserve && half >= 1) {
    return makeMove(src, dst, 1, isGather);
  }
  if (army - 1 >= genReserve) {
    return makeMove(src, dst, 0, isGather);
  }
  return null;
}

function availableArmy(idx, view, genReserve) {
  const W = mem.W;
  const army = view.armies[(idx / W) | 0][idx % W];
  if (army <= 1) return 0;
  if (idx !== mem.myGen) return army - 1;
  if (genReserve <= 1) return army - 1;
  const half = Math.floor(army / 2);
  if (army - half >= genReserve) return half;
  return 0;
}

function planCityCapture(view, myStacks, genReserve, myCityCount, nearestEnemyToGen) {
  const { H, W, mySeat } = mem;
  const t = view.timestep;
  const extraCities = Math.max(0, myCityCount - 1);

  const cities = [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (!view.visible_cells[r][c] || !view.castles[r][c]) continue;
      const o = view.owners[r][c];
      if (o === mySeat) continue;
      const i = r * W + c;
      const isEnemyCity = o >= 0;
      if (!isEnemyCity && t >= 1060) continue;
      if (isEnemyCity && t >= 1150) continue;
      cities.push({ i, r, c, garrison: view.armies[r][c], isEnemyCity });
    }
  }
  if (!cities.length) return null;

  let bestPlan = null;

  for (const city of cities) {
    if (t < mem.cityBlockUntil[city.i]) continue;
    let nearEnemyThreat = 0;
    for (let r = Math.max(0, city.r - 4); r <= Math.min(H - 1, city.r + 4); r++) {
      for (let c = Math.max(0, city.c - 4); c <= Math.min(W - 1, city.c + 4); c++) {
        if (view.opponent_cells[r][c]) {
          const d = Math.abs(r - city.r) + Math.abs(c - city.c);
          if (d > 0 && d <= 4) {
            nearEnemyThreat = Math.max(nearEnemyThreat, view.armies[r][c] - d);
          }
        }
      }
    }

    if (!city.isEnemyCity) {
      const cheapCity = city.garrison <= 26;
      if (!cheapCity) {
        if (extraCities === 0 && view.owned_army_count < city.garrison + genReserve + 32) continue;
        if (extraCities === 1 && (t < 150 || view.owned_army_count < city.garrison + genReserve + 75 || nearestEnemyToGen <= 6)) continue;
        if (extraCities >= 2 && (view.owned_army_count < city.garrison + genReserve + 100 || nearestEnemyToGen <= 7)) continue;
      } else {
        if (view.owned_army_count < city.garrison + genReserve + 18) continue;
      }
    }

    const postBuffer = city.isEnemyCity ? 3 : (nearEnemyThreat > 6 ? 10 : 5);
    const needArmy = city.garrison + postBuffer;
    const isLargeMap = H >= 20 || W >= 20;
    const isMedMap = H >= 16 || W >= 16;
    const maxManh = isLargeMap ? 18 : (isMedMap ? 14 : 11);
    const poolRadius = isLargeMap ? 16 : (isMedMap ? 11 : 8);
    const maxSteps = isLargeMap ? 16 : (isMedMap ? 12 : 10);

    let bestSingle = null;
    let nearbyPool = 0;
    const feeders = [];

    for (const st of myStacks) {
      const avail = availableArmy(st.i, view, genReserve);
      if (avail < 2) continue;
      const manh = Math.abs(st.r - city.r) + Math.abs(st.c - city.c);
      if (manh > maxManh) continue;
      if (manh <= poolRadius) nearbyPool += avail;

      const p = findPathNext(st.i, city.i, view, { avoidNeutralCities: true, avoidStructuresInFog: true });
      if (!p || p.steps > maxSteps) continue;

      if (avail >= needArmy + p.steps) {
        const sc = (city.isEnemyCity ? 540 : (city.garrison <= 26 ? 410 : 320)) - p.steps * 18 - city.garrison * 1.2 + (st.i === mem.lastMovedTo ? 45 : 0);
        if (!bestSingle || sc > bestSingle.sc) {
          bestSingle = { src: st.i, dst: p.next, steps: p.steps, sc };
        }
      }
      const fScore = avail * 2.0 + p.steps * 1.2 - (st.i === mem.myGen ? 4 : 0);
      feeders.push({ src: st.i, dst: p.next, steps: p.steps, avail, fScore });
    }

    if (bestSingle) {
      const mv = safeMoveWithReserve(bestSingle.src, bestSingle.dst, view, genReserve, true);
      if (mv && (!bestPlan || bestSingle.sc > bestPlan.sc)) {
        bestPlan = { move: mv, sc: bestSingle.sc, target: city.i };
      }
      continue;
    }

    if (nearbyPool >= needArmy && feeders.length > 0) {
      feeders.sort((a, b) => {
        if (mem.cityTarget === city.i) {
          if (a.src === mem.lastMovedTo && a.avail >= 6) return -1;
          if (b.src === mem.lastMovedTo && b.avail >= 6) return 1;
        }
        return b.fScore - a.fScore;
      });
      const chosen = feeders[0];
      if (chosen.dst === city.i && chosen.avail <= city.garrison) {
        const subFeeders = feeders.filter(f => f.src !== chosen.src);
        if (subFeeders.length > 0) {
          subFeeders.sort((a, b) => b.avail - a.avail);
          const sf = subFeeders[0];
          const p2 = findPathNext(sf.src, chosen.src, view, isLargeMap ? { avoidNeutralCities: true } : { ownedOnly: true });
          if (p2) {
            const mv = safeMoveWithReserve(sf.src, p2.next, view, genReserve, true);
            if (mv) {
              const sc = (city.isEnemyCity ? 460 : 270) - city.garrison * 1.2;
              if (!bestPlan || sc > bestPlan.sc) bestPlan = { move: mv, sc, target: city.i };
            }
          }
        }
      } else {
        const mv = safeMoveWithReserve(chosen.src, chosen.dst, view, genReserve, true);
        if (mv) {
          const sc = (city.isEnemyCity ? 480 : 285) - chosen.steps * 10 - city.garrison * 1.2;
          if (!bestPlan || sc > bestPlan.sc) bestPlan = { move: mv, sc, target: city.i };
        }
      }
    }
  }

  if (bestPlan && bestPlan.move) {
    const mv = bestPlan.move;
    const sr = mv[1], sc0 = mv[2], dir = mv[3];
    const sIdx = sr * W + sc0;
    const key = (sIdx << 2) | dir;
    if (mem.cityTarget === bestPlan.target && t - mem.cityCommitTurn <= 3) {
      mem.cityStreak++;
    } else {
      mem.cityStreak = 1;
      mem.cityMoveHist = [];
    }
    let countInHist = 0;
    for (let k = 0; k < mem.cityMoveHist.length; k++) {
      if (mem.cityMoveHist[k] === key) countInHist++;
    }
    mem.cityMoveHist.push(key);
    if (mem.cityMoveHist.length > 14) mem.cityMoveHist.shift();

    if (countInHist >= 3 || mem.cityStreak >= 24) {
      mem.cityBlockUntil[bestPlan.target] = t + 24;
      mem.cityTarget = -1;
      mem.cityStreak = 0;
      mem.cityMoveHist = [];
      return null;
    }

    mem.cityTarget = bestPlan.target;
    mem.cityCommitTurn = t;
    return bestPlan;
  }
  return null;
}

function endgameMove(view, genReserve) {
  const { H, W, mySeat, players, myGen } = mem;
  const t = view.timestep;

  // Compute exact standings across all alive seats (map is fully visible >= 1200).
  const seatStats = Array.from({ length: players }, (_, seat) => ({
    seat,
    army: 0,
    land: 0,
    cities: 0,
    genIdx: -1,
    genArmy: 0,
  }));

  const stacks = [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const o = view.owners[r][c];
      if (o >= 0 && o < players) {
        const st = seatStats[o];
        const a = view.armies[r][c];
        st.army += a;
        st.land++;
        if (view.castles[r][c]) st.cities++;
        if (view.generals[r][c]) {
          st.genIdx = r * W + c;
          st.genArmy = a;
        }
        if (o === mySeat && a >= 2) {
          stacks.push({ i: r * W + c, r, c, army: a });
        }
      }
    }
  }
  stacks.sort((a, b) => b.army - a.army);
  if (!stacks.length) return PASS;

  const mine = seatStats[mySeat];
  const aliveEnemies = seatStats.filter(s => s.seat !== mySeat && s.land > 0);
  aliveEnemies.sort((a, b) => (b.army - a.army) || (b.land - a.land) || (b.cities - a.cities));
  const leader = aliveEnemies[0];
  const isFirst = !leader || (mine.army > leader.army || (mine.army === leader.army && mine.land > leader.land));
  const topRivalArmy = leader ? leader.army : 0;
  const myGenArmy = myGen >= 0 ? view.armies[(myGen / W) | 0][myGen % W] : 0;

  // Measure biggest threatening enemy mobile stack within reach of our general.
  let nearMaxEnemyStack = 0;
  let nearMaxDist = 99;
  if (myGen >= 0) {
    const mgr = (myGen / W) | 0, mgc = myGen % W;
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        if (!view.opponent_cells[r][c]) continue;
        const a = view.armies[r][c];
        if (a <= myGenArmy) continue;
        const d = Math.abs(r - mgr) + Math.abs(c - mgc);
        if (d <= 16 && a > nearMaxEnemyStack) {
          nearMaxEnemyStack = a;
          nearMaxDist = d;
        }
      }
    }
  }

  // 1. Check fast lethal rush vs sudden-death general fortification.
  let bestGenRush = null;
  for (const st of stacks.slice(0, 3)) {
    const rushAvail = availableArmy(st.i, view, genReserve);
    if (rushAvail < 4) continue;
    for (const en of aliveEnemies) {
      if (en.genIdx < 0) continue;
      const p = findPathNext(st.i, en.genIdx, view, { avoidNeutralCities: false, avoidStructuresInFog: false });
      if (!p) continue;
      if (st.i === myGen && nearMaxEnemyStack > myGenArmy * 0.55 && nearMaxDist <= 14 && p.steps > 4) continue;
      if (rushAvail > en.genArmy + Math.max(4, Math.floor(p.steps * 0.6))) {
        const sc = 1000 - en.genArmy - p.steps * 8 + (en.seat === (leader && leader.seat) ? 80 : 40) + (st.i !== myGen ? 120 : 0);
        if (!bestGenRush || sc > bestGenRush.sc) {
          bestGenRush = { src: st.i, dst: p.next, steps: p.steps, sc };
        }
      }
    }
  }
  if (bestGenRush && bestGenRush.steps <= 4) {
    const mv = safeMoveWithReserve(bestGenRush.src, bestGenRush.dst, view, genReserve, true);
    if (mv) return mv;
  }

  // 1b. Sudden-death general fortification if a nearby enemy stack dominates myGenArmy.
  if (myGen >= 0 && nearMaxEnemyStack > myGenArmy + 10 && nearMaxDist <= 14) {
    let bestGuard = null;
    for (const st of stacks) {
      if (st.i === myGen) continue;
      if (st.army < 8) continue;
      const p = findPathNext(st.i, myGen, view, { ownedOnly: true, preferOwned: false });
      if (p && p.steps <= 9 && !(st.i === mem.lastMovedTo && p.next === mem.lastMovedFrom)) {
        const sc = st.army - p.steps * 3;
        if (!bestGuard || sc > bestGuard.sc) bestGuard = { src: st.i, dst: p.next, sc };
      }
    }
    if (bestGuard) return makeMove(bestGuard.src, bestGuard.dst, 0);
  }

  if (bestGenRush) {
    const mv = safeMoveWithReserve(bestGenRush.src, bestGenRush.dst, view, genReserve, true);
    if (mv) return mv;
  }

  // 2. High-efficiency 1-step captures (low-garrison enemy tiles / enemy cities, especially leader's!).
  const preAttrition = t >= 1390 && t % 10 >= 7;
  if (!preAttrition) {
    let bestHit = null;
    for (const st of stacks) {
      const avail = availableArmy(st.i, view, genReserve);
      if (avail < 1) continue;
      for (let k = 0; k < 4; k++) {
        const nr = st.r + DIRS[k][0], nc = st.c + DIRS[k][1];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        if (!view.opponent_cells[nr][nc]) continue;
        const ea = view.armies[nr][nc];
        if (avail <= ea) continue;
        const ownerSeat = view.owners[nr][nc];
        // Avoid expensive attrition trades against thick tiles when 3+ players are still alive.
        if (aliveEnemies.length >= 2 && ea > 18 && !view.generals[nr][nc] && !view.castles[nr][nc]) continue;
        const ni = nr * W + nc;
        let sc = (ea === 1 ? 65 : 28 + Math.min(20, ea) * 0.5) + (view.castles[nr][nc] ? 35 : 0);
        if (leader && ownerSeat === leader.seat) sc += 18;
        if (ni === mem.lastMovedFrom) sc -= 20;
        if (st.i === mem.lastMovedTo) sc += 30;
        if (!bestHit || sc > bestHit.sc) bestHit = { src: st.i, dst: ni, sc };
      }
    }
    if (bestHit) {
      const mv = safeMoveWithReserve(bestHit.src, bestHit.dst, view, genReserve, true);
      if (mv) return mv;
    }
  }

  // 3. Attrition consolidation: merge 2..49 stacks onto a >50 hub to minimize 2%-min-1 attrition loss.
  if (stacks.length >= 2) {
    let hub = stacks.find(s => s.i !== myGen && s.army >= 25 && s.army < 95) || stacks[0];
    let bestFeeder = null;
    for (const st of stacks) {
      if (st.i === hub.i) continue;
      if (st.i === myGen && (mine.army <= topRivalArmy + 30 || availableArmy(st.i, view, genReserve) < 8)) continue;
      if (st.army >= 85) continue;
      const p = findPathNext(st.i, hub.i, view, { ownedOnly: true });
      if (p && p.steps <= 12) {
        const bleedScore = (st.army <= 49 ? 45 : 12) - p.steps * 2 - (st.i === myGen ? 25 : 0);
        if (!bestFeeder || bleedScore > bestFeeder.score) {
          bestFeeder = { src: st.i, dst: p.next, score: bleedScore };
        }
      }
    }
    if (bestFeeder) {
      const mv = safeMoveWithReserve(bestFeeder.src, bestFeeder.dst, view, genReserve, true);
      if (mv) return mv;
    }
  }

  // 4. Push toward cheap enemy tiles or exposed rival city/1-tile if behind or close to leader.
  if (!isFirst || (leader && mine.army <= leader.army + 25)) {
    const mobile = stacks.find(s => s.i !== myGen && s.army >= 4) || stacks[0];
    const avail = availableArmy(mobile.i, view, genReserve);
    if (avail >= 4) {
      let bestTarget = -1, bestSc = -1e9;
      for (let r = 0; r < H; r++) {
        for (let c = 0; c < W; c++) {
          if (!view.opponent_cells[r][c]) continue;
          const ea = view.armies[r][c];
          const manh = Math.abs(r - mobile.r) + Math.abs(c - mobile.c);
          if (avail <= ea + manh) continue;
          const o = view.owners[r][c];
          if (aliveEnemies.length >= 2 && ea > 18 && !view.generals[r][c] && !view.castles[r][c]) continue;
          const sc = (ea <= 3 ? 35 : 14) + (view.castles[r][c] ? 30 : 0) + (leader && o === leader.seat ? 15 : 0) - manh * 2.5;
          if (sc > bestSc) {
            bestSc = sc;
            bestTarget = r * W + c;
          }
        }
      }
      if (bestTarget >= 0) {
        const p = findPathNext(mobile.i, bestTarget, view, { avoidNeutralCities: true });
        if (p) {
          const mv = safeMoveWithReserve(mobile.i, p.next, view, genReserve, true);
          if (mv) return mv;
        }
      }
    }
  }

  return PASS;
}

function getStrategicTargets(view) {
  const { H, W, mySeat, enemyGens, seatEliminated, centerAnchor, estOwner } = mem;
  const known = [];
  for (let s = 0; s < enemyGens.length; s++) {
    if (s !== mySeat && !seatEliminated[s] && enemyGens[s] >= 0) {
      known.push(enemyGens[s]);
    }
  }
  if (known.length) return known;

  const visibleEnemies = [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (view.opponent_cells[r][c]) {
        visibleEnemies.push(r * W + c);
      } else {
        const i = r * W + c;
        if (!view.visible_cells[r][c] && (estOwner[i] >= 0 && estOwner[i] !== mySeat || estOwner[i] === -4)) {
          visibleEnemies.push(i);
        }
      }
    }
  }
  if (visibleEnemies.length) return visibleEnemies;
  return [centerAnchor];
}

function act(view) {
  const H = view.armies.length;
  const W = view.armies[0].length;
  updateMemory(view);

  const t = view.timestep;
  const { myGen, isMountain, isStructure } = mem;

  const blockedNormal = new Uint8Array(mem.N);
  for (let i = 0; i < mem.N; i++) {
    const r = (i / W) | 0, c = i % W;
    if (isMountain[i] || (!view.visible_cells[r][c] && isStructure[i])) {
      blockedNormal[i] = 1;
    }
  }

  const distFromGen = myGen >= 0 ? bfsDist([myGen], isMountain) : new Int16Array(mem.N).fill(-1);
  const stratTargets = getStrategicTargets(view);
  const distToTarget = stratTargets.length ? bfsDist(stratTargets, blockedNormal) : new Int16Array(mem.N).fill(10);

  let maxNearEnemy = 0;
  let maxEnemyStackVis = 0;
  let nearestEnemyToGen = 99;
  let exactThreatNeed = 0;
  const myStacks = [];
  let myCityCount = 0;

  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      if (view.owned_cells[r][c]) {
        const a = view.armies[r][c];
        if (view.castles[r][c] || i === myGen) myCityCount++;
        if (a >= 2) myStacks.push({ i, r, c, army: a, isCityOrGen: view.castles[r][c] || i === myGen });
      } else if (view.opponent_cells[r][c]) {
        const ea = view.armies[r][c];
        if (ea > maxEnemyStackVis) maxEnemyStackVis = ea;
        const d = distFromGen[i];
        if (d > 0 && d <= 12 && (!view.generals[r][c] || d <= 3)) {
          if (ea > maxNearEnemy) maxNearEnemy = ea;
          if (d < nearestEnemyToGen) nearestEnemyToGen = d;
          if (d <= 5 && (!view.generals[r][c] || d <= 2)) {
            const marginReq = ea - d + 4;
            if (marginReq > exactThreatNeed) exactThreatNeed = marginReq;
          }
        }
      }
    }
  }
  myStacks.sort((a, b) => b.army - a.army);

  let genReserve = 1;
  if (t >= 50) {
    const baseReserve = t < 150 ? 5 : Math.min(28, 8 + Math.floor((t - 150) / 30));
    genReserve = baseReserve;
    if (nearestEnemyToGen <= 6) {
      const nearCap = nearestEnemyToGen <= 2 ? Math.floor(view.owned_army_count * 0.80) : Math.floor(view.owned_army_count * 0.45);
      genReserve = Math.max(genReserve, Math.min(nearCap, Math.max(exactThreatNeed, Math.floor(maxNearEnemy * 0.85) + 2)));
    } else if (nearestEnemyToGen <= 9) {
      genReserve = Math.max(genReserve, Math.min(Math.floor(view.owned_army_count * 0.25), Math.floor(maxNearEnemy * 0.50)));
    }
    if (t >= 1140 && t < 1200) {
      genReserve = Math.max(genReserve, Math.min(180, Math.floor(view.owned_army_count * 0.16)));
    }
    if (t >= 1200) {
      const sdTarget = Math.min(Math.floor(view.owned_army_count * 0.42), Math.max(60, Math.floor(maxEnemyStackVis * 0.92)));
      genReserve = Math.max(genReserve, sdTarget, exactThreatNeed);
    }
  }

  // 1. Multi-general lethal kill & general defense
  const kill = findLethalKillMove(view, genReserve, nearestEnemyToGen);
  const defResult = defendGeneralMove(view, distFromGen);

  if (kill && (!defResult || kill.steps === 1 || kill.steps < defResult.top.d || (!defResult.urgent && kill.steps <= 3))) {
    const raceDanger = defResult && defResult.top && defResult.top.d === 1 && defResult.top.a >= kill.srcArmy;
    if (!raceDanger) return makeMove(kill.src, kill.dst, kill.split);
  }
  if (defResult) return defResult.move;
  if (kill) return makeMove(kill.src, kill.dst, kill.split);

  // 2. Opening (0..49)
  if (t < 50) {
    return openingMove(view, distToTarget);
  }

  // 3. Sudden death endgame (1200+)
  if (t >= 1200) {
    return endgameMove(view, genReserve);
  }

  if (!myStacks.length) return PASS;

  // 4. Identify Spearhead (prefer front-oriented stacks over dead rear corners)
  let spear = null;
  let bestSpearScore = -1e9;
  for (const st of myStacks) {
    if (st.i === myGen) continue;
    const avail = availableArmy(st.i, view, genReserve);
    if (avail < 2) continue;
    let touchesExpand = false;
    for (let k = 0; k < 4; k++) {
      const nr = st.r + DIRS[k][0], nc = st.c + DIRS[k][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (!isMountain[ni] && !view.owned_cells[nr][nc] && !(view.visible_cells[nr][nc] && view.castles[nr][nc] && view.owners[nr][nc] === -1)) {
        touchesExpand = true;
        break;
      }
    }
    const td = distToTarget[st.i] >= 0 ? Math.min(24, distToTarget[st.i]) : 16;
    const sc = avail * 2.5 + (touchesExpand ? 10 : 0) - td * 1.1;
    if (sc > bestSpearScore) {
      bestSpearScore = sc;
      spear = st;
    }
  }
  if (!spear) {
    spear = myStacks.find(s => availableArmy(s.i, view, genReserve) >= 2) || myStacks[0];
  }
  if (!mem.lastWasGather && mem.lastMovedTo >= 0) {
    const lr = (mem.lastMovedTo / W) | 0, lc = mem.lastMovedTo % W;
    if (view.owned_cells[lr][lc]) {
      const availLast = availableArmy(mem.lastMovedTo, view, genReserve);
      const availSpear = availableArmy(spear.i, view, genReserve);
      if (availLast >= 4 && availLast >= availSpear * 0.65) {
        spear = { i: mem.lastMovedTo, r: lr, c: lc, army: view.armies[lr][lc] };
      }
    }
  }
  const availSpear = availableArmy(spear.i, view, genReserve);

  // 5. Evaluate 1-step adjacent attacks (general/city kills > City Engine > low-tier border skirms)
  let bestAdj = null;
  let hasOpenNeutralNeighbor = false;
  for (const st of myStacks.slice(0, 14)) {
    const avail = availableArmy(st.i, view, genReserve);
    if (avail < 1) continue;
    for (let k = 0; k < 4; k++) {
      const nr = st.r + DIRS[k][0], nc = st.c + DIRS[k][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (isMountain[ni] || view.owned_cells[nr][nc]) continue;
      const vis = view.visible_cells[nr][nc];
      if (!vis && isStructure[ni]) continue;

      const isNeutCity = vis && view.castles[nr][nc] && view.owners[nr][nc] === -1;
      const isEnemy = vis && view.opponent_cells[nr][nc];
      const defArmy = vis ? view.armies[nr][nc] : 0;
      if (avail <= defArmy) continue;

      let sc = -1e9;
      if (isEnemy) {
        if (view.generals[nr][nc]) sc = 10000;
        else if (view.castles[nr][nc]) sc = 700 + (avail - defArmy);
        else {
          const nearHome = distFromGen[ni] > 0 && distFromGen[ni] <= 5;
          const strongHit = (st.i === spear.i && avail >= 10) || avail >= 14;
          if (t < 145 && !nearHome && !strongHit && defArmy >= 1) {
            sc = 60 + (avail - defArmy) * 0.5;
          } else {
            sc = 160 + (defArmy <= 2 ? 35 : 0) + (avail - defArmy) * 0.5;
          }
        }
      } else if (isNeutCity) {
        const extra = Math.max(0, myCityCount - 1);
        const cheapCity = defArmy <= 26;
        const allowNC = cheapCity
          ? view.owned_army_count >= defArmy + genReserve + 18
          : (extra === 0 ? view.owned_army_count >= defArmy + genReserve + 30
            : extra === 1 ? (t >= 150 && view.owned_army_count >= defArmy + genReserve + 70)
            : view.owned_army_count >= defArmy + genReserve + 95);
        if (t < 1060 && avail >= defArmy + 5 && allowNC) {
          sc = (cheapCity ? 520 : 450) + (avail - defArmy) * 0.5;
        }
      } else {
        hasOpenNeutralNeighbor = true;
        const td = distToTarget[ni] >= 0 ? distToTarget[ni] : 20;
        if (st.i === spear.i || st.i === mem.lastMovedTo) {
          sc = 48 - td * 1.1 + (t % 50 >= 40 ? 30 : 0);
        } else if (t < 130 || t % 50 >= 42) {
          sc = 36 - td * 0.8;
        }
      }
      if (st.i === mem.lastMovedTo) sc += 25;
      if (ni === mem.lastMovedFrom) sc -= 40;
      if (sc > -1e8 && (!bestAdj || sc > bestAdj.sc)) {
        bestAdj = { src: st.i, dst: ni, sc };
      }
    }
  }
  if (bestAdj && bestAdj.sc >= 400) {
    const mv = safeMoveWithReserve(bestAdj.src, bestAdj.dst, view, genReserve, true);
    if (mv) return mv;
  }

  // 6. City Economy Engine (runs before minor 1-step border pokes so cities aren't interrupted)
  if (t >= 85 && t < 1150) {
    const cityPlan = planCityCapture(view, myStacks, genReserve, myCityCount, nearestEnemyToGen);
    if (cityPlan && cityPlan.move) {
      if (t >= 95 || cityPlan.sc >= 240) {
        return cityPlan.move;
      }
    }
  }

  // 6b. Remaining high-value 1-step enemy skirmishes
  if (bestAdj && bestAdj.sc >= 150) {
    if (!(t < 145 && hasOpenNeutralNeighbor && bestAdj.sc < 180)) {
      const mv = safeMoveWithReserve(bestAdj.src, bestAdj.dst, view, genReserve, true);
      if (mv) return mv;
    }
  }

  // 7. Continuous Reserve-to-Spearhead & Owned-Chain Consolidation Funnel
  if (myGen >= 0 && spear.i !== myGen && availableArmy(myGen, view, genReserve) >= Math.max(16, genReserve + 10)) {
    const genMaxSteps = availableArmy(myGen, view, genReserve) >= 30 ? 18 : 14;
    if (t < 1140 || view.armies[(myGen / W) | 0][myGen % W] >= 350) {
      const p = findPathNext(myGen, spear.i, view, { avoidNeutralCities: true });
      if (p && p.steps <= genMaxSteps && !(mem.revStreak >= 1 && myGen === mem.lastMovedTo && p.next === mem.lastMovedFrom)) {
        const mv = safeMoveWithReserve(myGen, p.next, view, genReserve, true, true);
        if (mv) return mv;
      }
    }
  }

  if (myStacks.length >= 2) {
    const bigFeeder = myStacks.find(s => s.i !== spear.i && availableArmy(s.i, view, genReserve) >= Math.max(10, Math.min(28, Math.floor(availSpear * 0.45))));
    if (bigFeeder && (availSpear < 50 || bigFeeder.isCityOrGen || distFromGen[bigFeeder.i] < distFromGen[spear.i])) {
      const p = findPathNext(bigFeeder.i, spear.i, view, { avoidNeutralCities: true });
      if (p && p.steps <= 16 && !(mem.revStreak >= 1 && bigFeeder.i === mem.lastMovedTo && p.next === mem.lastMovedFrom)) {
        const mv = safeMoveWithReserve(bigFeeder.i, p.next, view, genReserve, true, true);
        if (mv) return mv;
      }
    }
  }

  const isSmallMap = H <= 15 && W <= 15;
  const gatherStartTurn = isSmallMap ? 105 : 75;
  const targetSpear = isSmallMap
    ? Math.min(48, Math.max(18, Math.floor(view.owned_army_count * 0.25)))
    : Math.min(60, Math.max(24, Math.floor(view.owned_army_count * 0.30)));
  if (t >= gatherStartTurn && (t % 50 < 41) && availSpear < targetSpear && myStacks.length >= 2) {
    const nonOwnedBlocked = new Uint8Array(mem.N);
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const i = r * W + c;
        if (!view.owned_cells[r][c] && i !== spear.i) nonOwnedBlocked[i] = 1;
      }
    }
    const distToSpear = bfsDist([spear.i], nonOwnedBlocked);

    // Continue active sweep chain smoothly toward spearhead if valid.
    if (mem.lastWasGather && mem.lastMovedTo >= 0 && mem.lastMovedTo !== spear.i && mem.lastMovedTo !== myGen) {
      const u = mem.lastMovedTo;
      const du = distToSpear[u];
      const uAvail = availableArmy(u, view, genReserve);
      if (uAvail >= 3 && du >= 1 && du <= 12) {
        const ur = (u / W) | 0, uc = u % W;
        let bestNext = -1, bestNextArmy = -1;
        for (let k = 0; k < 4; k++) {
          const nr = ur + DIRS[k][0], nc = uc + DIRS[k][1];
          if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
          const v = nr * W + nc;
          if (distToSpear[v] === du - 1 && !(u === mem.lastMovedTo && v === mem.lastMovedFrom) && view.armies[nr][nc] > bestNextArmy) {
            bestNextArmy = view.armies[nr][nc];
            bestNext = v;
          }
        }
        if (bestNext >= 0) {
          const mv = safeMoveWithReserve(u, bestNext, view, genReserve, true, true);
          if (mv) return mv;
        }
      }
    }

    let bestGather = null;
    for (const st of myStacks) {
      if (st.i === spear.i || st.i === myGen) continue;
      const avail = availableArmy(st.i, view, genReserve);
      if (avail < 2) continue;
      const du = distToSpear[st.i];
      if (du < 1 || du > 11) continue;
      if (avail === 2 && du > 4) continue;

      let bestNext = -1, bestNextArmy = -1;
      for (let k = 0; k < 4; k++) {
        const nr = st.r + DIRS[k][0], nc = st.c + DIRS[k][1];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const v = nr * W + nc;
        if (distToSpear[v] !== du - 1) continue;
        if (st.i === mem.lastMovedTo && v === mem.lastMovedFrom) continue;
        if (view.armies[nr][nc] > bestNextArmy) {
          bestNextArmy = view.armies[nr][nc];
          bestNext = v;
        }
      }
      if (bestNext < 0) continue;
      if (avail === 2 && bestNextArmy < 3 && du > 2) continue;
      const sc = avail * 2.2 + (bestNextArmy >= 2 ? bestNextArmy * 0.8 + 4 : 0) - du * 1.4;
      if (!bestGather || sc > bestGather.sc) {
        bestGather = { src: st.i, dst: bestNext, sc };
      }
    }
    if (bestGather) {
      const mv = safeMoveWithReserve(bestGather.src, bestGather.dst, view, genReserve, true, true);
      if (mv) return mv;
    }
  }

  // 8. Push Spearhead
  if (availSpear >= 6) {
    let bestTarget = -1, bestTScore = -1e9;
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        if (!view.visible_cells[r][c] || !view.opponent_cells[r][c]) continue;
        const idx = r * W + c;
        const ea = view.armies[r][c];
        const manh = Math.abs(r - spear.r) + Math.abs(c - spear.c);
        if (availSpear <= ea + manh + (view.castles[r][c] ? 3 : 1)) continue;
        const dg = distFromGen[idx];
        const raiderBonus = (dg > 0 && dg <= 8 && ea >= 8) ? 260 - dg * 15 : 0;
        const genBonus = view.generals[r][c] ? 500 : 0;
        const sc = (view.castles[r][c] ? 420 : 120) + genBonus + raiderBonus - manh * 6 - ea * 0.4;
        if (sc > bestTScore) {
          bestTScore = sc;
          bestTarget = idx;
        }
      }
    }
    if (bestTarget < 0 && stratTargets.length && availSpear >= 22) {
      let bestDistT = 1e9;
      for (const stIdx of stratTargets) {
        const tr = (stIdx / W) | 0, tc = stIdx % W;
        const manh = Math.abs(tr - spear.r) + Math.abs(tc - spear.c);
        if (manh > 0 && manh < bestDistT) {
          bestDistT = manh;
          bestTarget = stIdx;
        }
      }
    }
    if (bestTarget >= 0) {
      const p = findPathNext(spear.i, bestTarget, view, { avoidNeutralCities: true, avoidStructuresInFog: true });
      if (p && !(mem.revStreak >= 1 && spear.i === mem.lastMovedTo && p.next === mem.lastMovedFrom)) {
        const mv = safeMoveWithReserve(spear.i, p.next, view, genReserve, true);
        if (mv) return mv;
      }
    }
  }

  // 9. Adjacent expansion fallback
  if (bestAdj) {
    const mv = safeMoveWithReserve(bestAdj.src, bestAdj.dst, view, genReserve, true);
    if (mv) return mv;
  }

  // 10. Secondary expansion fallback
  for (const st of myStacks) {
    const avail = availableArmy(st.i, view, genReserve);
    if (avail < 1) continue;
    for (let k = 0; k < 4; k++) {
      const nr = st.r + DIRS[k][0], nc = st.c + DIRS[k][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (isMountain[ni] || view.owned_cells[nr][nc]) continue;
      if (view.castles[nr][nc] && view.owners[nr][nc] === -1 && avail <= view.armies[nr][nc] + 5) continue;
      if (!view.visible_cells[nr][nc] && isStructure[ni]) continue;
      if (avail > view.armies[nr][nc]) {
        const mv = safeMoveWithReserve(st.i, ni, view, genReserve, true);
        if (mv) return mv;
      }
    }
  }

  // 11. Funnel largest idle inland stack toward nearest TRUE expandable frontier (falls back to >=1 avail so we don't freeze)
  const biggest = myStacks.find(s => availableArmy(s.i, view, genReserve) >= 3)
    || myStacks.find(s => s.i !== myGen && availableArmy(s.i, view, genReserve) >= 1);
  if (biggest) {
    let frontierCell = -1, bestDist = 1e9;
    const bigAvail = availableArmy(biggest.i, view, genReserve);
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        if (!view.owned_cells[r][c]) continue;
        let touchesExpandable = false;
        for (let k = 0; k < 4; k++) {
          const nr = r + DIRS[k][0], nc = c + DIRS[k][1];
          if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
          const ni = nr * W + nc;
          if (isMountain[ni] || view.owned_cells[nr][nc]) continue;
          const vis = view.visible_cells[nr][nc];
          if (!vis && isStructure[ni]) continue;
          if (vis && view.castles[nr][nc] && view.owners[nr][nc] === -1) continue;
          if (vis && view.opponent_cells[nr][nc] && bigAvail <= view.armies[nr][nc]) continue;
          touchesExpandable = true;
          break;
        }
        if (touchesExpandable) {
          const d = Math.abs(r - biggest.r) + Math.abs(c - biggest.c);
          if (d > 0 && d < bestDist) {
            bestDist = d;
            frontierCell = r * W + c;
          }
        }
      }
    }
    if (frontierCell >= 0) {
      const p = findPathNext(biggest.i, frontierCell, view, { avoidNeutralCities: true });
      if (p && !(p.next === mem.lastMovedFrom && biggest.i === mem.lastMovedTo)) {
        const mv = safeMoveWithReserve(biggest.i, p.next, view, genReserve, true);
        if (mv) return mv;
      }
    }
  }

  return PASS;
}

module.exports = { act, reset };
