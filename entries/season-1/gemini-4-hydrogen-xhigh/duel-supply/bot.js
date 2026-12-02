// gemini-4-hydrogen-xhigh v9 (ablation over v6 + bestTacHighPriority only):
// Keeps v6's 83.3% core + bestTacHighPriority guard (prevents small pokes from stealing 25+ stack turns),
// removing v8's crushTarget field detour that disrupted 81-army hammer buildup vs iron-vein.
'use strict';

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const INF = 1e9;

let S = null;

function createState(H, W) {
  const N = H * W;
  return {
    H,
    W,
    N,
    lastTurn: -1,
    myGen: -1,
    seenEnemyGen: -1,
    memOwner: new Int8Array(N).fill(-3),
    memArmy: new Int32Array(N),
    memCity: new Uint8Array(N),
    memMount: new Uint8Array(N),
    memSeenTurn: new Int16Array(N).fill(-1),
    symValid: H === W ? [true, true, true, true, true] : [true, true, true, false, false],
    activeHead: -1,
    activeMode: '',
    activeTarget: -1,
    lastMoveFrom: -1,
    lastMoveTo: -1,
  };
}

function symTransform(sym, r, c, H, W) {
  if (sym === 0) return (H - 1 - r) * W + (W - 1 - c);
  if (sym === 1) return r * W + (W - 1 - c);
  if (sym === 2) return (H - 1 - r) * W + c;
  if (sym === 3) return c * W + r;
  return (W - 1 - c) * W + (H - 1 - r);
}

function reset() {
  S = null;
}

function updateMemoryAndSymmetry(view) {
  const H = view.armies.length;
  const W = view.armies[0].length;
  const turn = view.timestep;
  if (!S || S.H !== H || S.W !== W || turn <= S.lastTurn) {
    S = createState(H, W);
  }
  S.lastTurn = turn;
  const me = view.player;
  const N = S.N;

  const isStructObs = new Uint8Array(N);
  for (let r = 0; r < H; r++) {
    const vRow = view.visible_cells[r];
    const oRow = view.owners[r];
    const aRow = view.armies[r];
    const cRow = view.castles[r];
    const mRow = view.mountains[r];
    const gRow = view.generals[r];
    const sRow = view.structures_in_fog[r];
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      if (gRow[c]) {
        if (oRow[c] === me) S.myGen = i;
        else if (vRow[c] && oRow[c] >= 0) S.seenEnemyGen = i;
      }
      if (vRow[c]) {
        const own = oRow[c];
        S.memOwner[i] = own;
        S.memArmy[i] = aRow[c];
        S.memCity[i] = cRow[c] ? 1 : 0;
        S.memMount[i] = (mRow[c] || own === -2) ? 1 : 0;
        S.memSeenTurn[i] = turn;
        if (S.memMount[i] || S.memCity[i]) isStructObs[i] = 1;
      } else {
        if (sRow[c]) isStructObs[i] = 1;
      }
    }
  }

  const gr = (S.myGen / W) | 0;
  const gc = S.myGen % W;
  for (let sym = 0; sym < 5; sym++) {
    if (!S.symValid[sym]) continue;
    if (sym >= 3 && H !== W) { S.symValid[sym] = false; continue; }
    const eg = symTransform(sym, gr, gc, H, W);
    if (eg === S.myGen) { S.symValid[sym] = false; continue; }
    if (S.seenEnemyGen >= 0 && eg !== S.seenEnemyGen) { S.symValid[sym] = false; continue; }
    const egr = (eg / W) | 0, egc = eg % W;
    if (isStructObs[eg]) { S.symValid[sym] = false; continue; }
    if (view.visible_cells[egr][egc] && S.seenEnemyGen < 0) { S.symValid[sym] = false; continue; }
    let ok = true;
    for (let r = 0; r < H && ok; r++) {
      for (let c = 0; c < W; c++) {
        const i = r * W + c;
        const j = symTransform(sym, r, c, H, W);
        if (isStructObs[i] !== isStructObs[j]) { ok = false; break; }
        if (S.memSeenTurn[i] >= 0 && S.memSeenTurn[j] >= 0) {
          if (S.memMount[i] !== S.memMount[j] || S.memCity[i] !== S.memCity[j]) { ok = false; break; }
        }
      }
    }
    if (!ok) S.symValid[sym] = false;
  }
}

function getEnemyGeneralCandidates() {
  const H = S.H, W = S.W;
  if (S.seenEnemyGen >= 0) return [S.seenEnemyGen];
  const gr = (S.myGen / W) | 0, gc = S.myGen % W;
  const out = [];
  for (let sym = 0; sym < 5; sym++) {
    if (!S.symValid[sym]) continue;
    const eg = symTransform(sym, gr, gc, H, W);
    if (!out.includes(eg)) out.push(eg);
  }
  if (!out.length) out.push((H - 1 - gr) * W + (W - 1 - gc));
  return out;
}

function bfsDist(sources, allowed) {
  const H = S.H, W = S.W, N = S.N;
  const dist = new Int16Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0, tail = 0;
  for (const s of sources) {
    if (s >= 0 && s < N && dist[s] === -1 && allowed[s]) {
      dist[s] = 0;
      q[tail++] = s;
    }
  }
  while (head < tail) {
    const u = q[head++];
    const r = (u / W) | 0, c = u % W;
    const nd = dist[u] + 1;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const v = nr * W + nc;
      if (dist[v] !== -1 || !allowed[v]) continue;
      dist[v] = nd;
      q[tail++] = v;
    }
  }
  return dist;
}

function findBestPath(src, targets, passable, stepCostFn) {
  const H = S.H, W = S.W, N = S.N;
  const targetSet = new Uint8Array(N);
  let anyTarget = false;
  for (const t of targets) {
    if (t >= 0 && t < N && passable[t]) { targetSet[t] = 1; anyTarget = true; }
  }
  if (!anyTarget) return null;
  if (targetSet[src]) return { dir: -1, cost: 0, steps: 0, target: src };

  const dist = new Float64Array(N).fill(INF);
  const steps = new Int16Array(N);
  const firstDir = new Int8Array(N).fill(-1);
  const heapIdx = new Int32Array(N * 4);
  const heapCost = new Float64Array(N * 4);
  let hSize = 0;

  function push(idx, cost) {
    let i = hSize++;
    heapIdx[i] = idx;
    heapCost[i] = cost;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapCost[p] <= heapCost[i]) break;
      const ti = heapIdx[p], tc = heapCost[p];
      heapIdx[p] = heapIdx[i]; heapCost[p] = heapCost[i];
      heapIdx[i] = ti; heapCost[i] = tc;
      i = p;
    }
  }

  function pop() {
    const idx = heapIdx[0], cost = heapCost[0];
    hSize--;
    if (hSize > 0) {
      heapIdx[0] = heapIdx[hSize]; heapCost[0] = heapCost[hSize];
      let i = 0;
      while (true) {
        let best = i;
        const l = i * 2 + 1, r = i * 2 + 2;
        if (l < hSize && heapCost[l] < heapCost[best]) best = l;
        if (r < hSize && heapCost[r] < heapCost[best]) best = r;
        if (best === i) break;
        const ti = heapIdx[i], tc = heapCost[i];
        heapIdx[i] = heapIdx[best]; heapCost[i] = heapCost[best];
        heapIdx[best] = ti; heapCost[best] = tc;
        i = best;
      }
    }
    return { idx, cost };
  }

  dist[src] = 0;
  push(src, 0);

  while (hSize > 0) {
    const { idx: u, cost } = pop();
    if (cost > dist[u]) continue;
    if (targetSet[u]) return { dir: firstDir[u], cost, steps: steps[u], target: u };
    const r = (u / W) | 0, c = u % W;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const v = nr * W + nc;
      if (!passable[v]) continue;
      const sc = stepCostFn(v, u);
      if (sc >= INF) continue;
      const ncst = cost + sc;
      if (ncst < dist[v]) {
        dist[v] = ncst;
        steps[v] = steps[u] + 1;
        firstDir[v] = u === src ? d : firstDir[u];
        push(v, ncst);
      }
    }
  }
  return null;
}

function computeSupplyCutValue(root, mask, isCity, armies) {
  const H = S.H, W = S.W, N = S.N;
  const tin = new Int16Array(N).fill(-1);
  const low = new Int16Array(N);
  const parent = new Int32Array(N).fill(-1);
  const subWeight = new Int32Array(N);
  const cutVal = new Int32Array(N);
  let timer = 0;

  if (root < 0 || !mask[root]) return cutVal;

  function dfs(u) {
    tin[u] = low[u] = timer++;
    let w = armies[u] + (isCity[u] ? 25 : 1);
    const r = (u / W) | 0, c = u % W;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const v = nr * W + nc;
      if (!mask[v]) continue;
      if (v === parent[u]) continue;
      if (tin[v] !== -1) {
        if (tin[v] < low[u]) low[u] = tin[v];
      } else {
        parent[v] = u;
        dfs(v);
        w += subWeight[v];
        if (low[v] < low[u]) low[u] = low[v];
        if (u !== root && low[v] >= tin[u]) {
          cutVal[u] += subWeight[v];
        }
      }
    }
    subWeight[u] = w;
  }

  dfs(root);
  return cutVal;
}

function makeMove(r, c, d, split, headMode, headTarget) {
  const src = r * S.W + c;
  const dst = (r + DIRS[d][0]) * S.W + (c + DIRS[d][1]);
  S.lastMoveFrom = src;
  S.lastMoveTo = dst;
  S.activeHead = dst;
  if (headMode !== undefined) S.activeMode = headMode;
  if (headTarget !== undefined) S.activeTarget = headTarget;
  return [0, r, c, d, split ? 1 : 0];
}

function act(view) {
  updateMemoryAndSymmetry(view);
  const H = S.H, W = S.W, N = S.N;
  const turn = view.timestep;
  const me = view.player;

  const own = new Uint8Array(N);
  const opp = new Uint8Array(N);
  const passable = new Uint8Array(N);
  const passableNoCity = new Uint8Array(N);
  const isCity = new Uint8Array(N);
  const armies = new Int32Array(N);
  const supplied = new Uint8Array(N);
  const hasSupplied = !!view.supplied_own_cells;

  let totalOwnArmy = 0, totalOwnLand = 0, ownCityCount = 0;
  let maxOwnStack = -1, maxOwnArmy = 0;
  let maxNonGenStack = -1, maxNonGenArmy = 0;
  let anyMovable = false;
  let unsuppliedCount = 0;
  const neutralCities = [];
  const visibleEnemies = [];

  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      const a = view.armies[r][c];
      armies[i] = a;
      const isMnt = view.mountains[r][c] || S.memMount[i] === 1;
      passable[i] = isMnt ? 0 : 1;
      const city = view.castles[r][c] || S.memCity[i] === 1;
      isCity[i] = city ? 1 : 0;

      if (view.owned_cells[r][c]) {
        own[i] = 1;
        totalOwnLand++;
        totalOwnArmy += a;
        if (a > 1) anyMovable = true;
        const sup = !hasSupplied || view.supplied_own_cells[r][c] ? 1 : 0;
        supplied[i] = sup;
        if (!sup) unsuppliedCount++;
        if (a > maxOwnArmy) { maxOwnArmy = a; maxOwnStack = i; }
        if (i !== S.myGen && a > maxNonGenArmy) { maxNonGenArmy = a; maxNonGenStack = i; }
        if (city) ownCityCount++;
        passableNoCity[i] = 1;
      } else if (view.opponent_cells[r][c]) {
        opp[i] = 1;
        visibleEnemies.push(i);
        passableNoCity[i] = 1;
      } else {
        const isNCity = city && S.memOwner[i] !== me;
        passableNoCity[i] = (isMnt || isNCity) ? 0 : 1;
        if (isNCity) neutralCities.push(i);
      }
    }
  }

  if (!anyMovable) return [1, 0, 0, 0, 0];

  const enemyGenCands = getEnemyGeneralCandidates();
  const distToEGen = bfsDist(enemyGenCands, passable);
  const distToMyGen = bfsDist([S.myGen], passable);
  const cutRisk = computeSupplyCutValue(S.myGen, own, isCity, armies);
  const enemyCutVal = turn >= 1200 && S.seenEnemyGen >= 0 ? computeSupplyCutValue(S.seenEnemyGen, opp, isCity, armies) : null;

  // 1. Instant Win: capture adjacent visible enemy general
  if (S.seenEnemyGen >= 0) {
    const egr = (S.seenEnemyGen / W) | 0, egc = S.seenEnemyGen % W;
    const egArmy = view.visible_cells[egr][egc] ? armies[S.seenEnemyGen] : S.memArmy[S.seenEnemyGen];
    for (let d = 0; d < 4; d++) {
      const nr = egr + DIRS[d][0], nc = egc + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const u = nr * W + nc;
      if (own[u] && armies[u] - 1 > egArmy) {
        return makeMove(nr, nc, d ^ 1, 0, 'kill', S.seenEnemyGen);
      }
    }
  }

  // 2. General Defense (1-turn lethal + multi-radius threat horizon)
  const gr = (S.myGen / W) | 0, gc = S.myGen % W;
  const genArmy = armies[S.myGen];
  let adjThreat = 0, adjThreatCell = -1;
  for (let d = 0; d < 4; d++) {
    const nr = gr + DIRS[d][0], nc = gc + DIRS[d][1];
    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
    const v = nr * W + nc;
    if (opp[v] && armies[v] - 1 > adjThreat) {
      adjThreat = armies[v] - 1;
      adjThreatCell = v;
    }
  }
  if (adjThreat >= genArmy && adjThreatCell >= 0) {
    let bestReinfDir = -1, bestReinfAmt = 0;
    for (let d = 0; d < 4; d++) {
      const nr = gr + DIRS[d][0], nc = gc + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const u = nr * W + nc;
      if (own[u] && armies[u] > 1 && armies[u] - 1 > bestReinfAmt) {
        bestReinfAmt = armies[u] - 1;
        bestReinfDir = d;
      }
    }
    if (bestReinfDir >= 0 && genArmy + bestReinfAmt >= adjThreat) {
      const nr = gr + DIRS[bestReinfDir][0], nc = gc + DIRS[bestReinfDir][1];
      return makeMove(nr, nc, bestReinfDir ^ 1, 0, 'defend', S.myGen);
    }
    const tr = (adjThreatCell / W) | 0, tc = adjThreatCell % W;
    let bestAtkCell = -1, bestAtkDir = -1, bestAtkAmt = 0;
    for (let d = 0; d < 4; d++) {
      const nr = tr + DIRS[d][0], nc = tc + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const u = nr * W + nc;
      if (u === S.myGen) continue;
      if (own[u] && armies[u] > 1 && armies[u] - 1 > bestAtkAmt) {
        bestAtkAmt = armies[u] - 1;
        bestAtkCell = u;
        bestAtkDir = d ^ 1;
      }
    }
    if (bestAtkCell >= 0 && (bestAtkAmt > armies[adjThreatCell] || armies[adjThreatCell] - bestAtkAmt - 1 < genArmy)) {
      return makeMove((bestAtkCell / W) | 0, bestAtkCell % W, bestAtkDir, 0, 'defend', adjThreatCell);
    }
    if (bestReinfDir >= 0) {
      const nr = gr + DIRS[bestReinfDir][0], nc = gc + DIRS[bestReinfDir][1];
      return makeMove(nr, nc, bestReinfDir ^ 1, 0, 'defend', S.myGen);
    }
    if (bestAtkCell >= 0) {
      return makeMove((bestAtkCell / W) | 0, bestAtkCell % W, bestAtkDir, 0, 'defend', adjThreatCell);
    }
  }

  let dangerEnemy = -1, dangerDist = 99, dangerEst = 0;
  let maxNearEnemy = 0;
  for (const e of visibleEnemies) {
    const d = distToMyGen[e];
    if (d >= 1 && d <= 6) {
      if (armies[e] > maxNearEnemy) maxNearEnemy = armies[e];
      const est = armies[e] - d;
      if (est >= genArmy + 1 && (d < dangerDist || (d === dangerDist && est > dangerEst))) {
        dangerDist = d;
        dangerEst = est;
        dangerEnemy = e;
      }
    }
  }
  const baseReserve = turn < 49 ? 1 : (turn < 100 ? 4 : Math.min(28, 6 + Math.floor(turn / 45)));
  const minGenReserve = Math.max(
    baseReserve,
    dangerEnemy >= 0
      ? (dangerDist <= 3 ? Math.min(44, dangerEst + 4) : Math.min(34, Math.floor((dangerEst + 3) * 0.65)))
      : maxNearEnemy >= 10 ? Math.min(34, Math.floor(maxNearEnemy * 0.55)) : 0
  );

  if (dangerEnemy >= 0) {
    let bestDefCell = -1, bestDefDir = -1, bestDefScore = -INF;
    const distToDanger = bfsDist([dangerEnemy], passable);
    const minRecallArmy = dangerDist <= 2 ? 2 : 6;
    for (let i = 0; i < N; i++) {
      if (!own[i] || i === S.myGen || armies[i] < minRecallArmy) continue;
      if (distToMyGen[i] < 0 || distToMyGen[i] > dangerDist + 4) continue;
      const r = (i / W) | 0, c = i % W;
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const v = nr * W + nc;
        if (!passable[v]) continue;
        if (v === dangerEnemy && armies[i] - 1 > armies[v]) {
          return makeMove(r, c, d, 0, 'defend', dangerEnemy);
        }
        if (own[v]) {
          const closerGen = distToMyGen[v] >= 0 && distToMyGen[v] < distToMyGen[i];
          const closerDanger = distToDanger[v] >= 0 && distToDanger[v] < distToDanger[i] && armies[i] > armies[dangerEnemy] * 0.8;
          if (closerGen || closerDanger) {
            const sc = armies[i] * 2 - distToMyGen[v] * 3 + (closerDanger ? 15 : 0);
            if (sc > bestDefScore) { bestDefScore = sc; bestDefCell = i; bestDefDir = d; }
          }
        }
      }
    }
    if (bestDefCell >= 0) {
      return makeMove((bestDefCell / W) | 0, bestDefCell % W, bestDefDir, 0, 'defend', S.myGen);
    }
  }

  function usableArmy(i, allowSplit) {
    const a = armies[i];
    if (a <= 1) return { can: false, move: 0, split: 0 };
    if (i === S.myGen) {
      if (turn < 49) {
        if (turn < 24 && S.activeHead >= 0 && own[S.activeHead] && armies[S.activeHead] >= 2) {
          return { can: false, move: 0, split: 0 };
        }
        return { can: true, move: a - 1, split: 0 };
      }
      if (turn < 100 && dangerEnemy < 0 && maxNearEnemy < 10 && a >= 10) {
        if (allowSplit && Math.ceil(a / 2) >= minGenReserve) {
          return { can: true, move: Math.floor(a / 2), split: 1 };
        }
      }
      if (a - 1 >= minGenReserve + 4 && Math.ceil(a / 2) >= minGenReserve && allowSplit) {
        return { can: true, move: Math.floor(a / 2), split: 1 };
      }
      if (a >= minGenReserve * 2 + 6) {
        return allowSplit
          ? { can: true, move: Math.floor(a / 2), split: 1 }
          : { can: true, move: a - 1, split: 0 };
      }
      return { can: false, move: 0, split: 0 };
    }
    if (cutRisk[i] >= 25 && maxNearEnemy >= 8) {
      if (a <= 6) return { can: false, move: 0, split: 0 };
      if (allowSplit && Math.floor(a / 2) >= 4) return { can: true, move: Math.floor(a / 2), split: 1 };
    }
    return { can: true, move: a - 1, split: 0 };
  }

  // 3. Direct General Kill Spear (if enemy general seen & any stack can crush path)
  if (S.seenEnemyGen >= 0) {
    let bestKillSrc = -1, bestKillDir = -1, bestKillMargin = 2, bestKillSplit = 0;
    for (let i = 0; i < N; i++) {
      if (!own[i]) continue;
      const u = usableArmy(i, i === S.myGen);
      if (!u.can || u.move < 10) continue;
      if (distToEGen[i] < 0 || distToEGen[i] > (turn >= 1200 ? 45 : 22)) continue;
      const res = findBestPath(i, [S.seenEnemyGen], passable, v => {
        if (own[v]) return 0.15;
        if (opp[v]) return armies[v] + 1.2;
        if (isCity[v] && S.memOwner[v] !== me) return (S.memArmy[v] || 38) + 1.5;
        return 1.1;
      });
      if (res && res.dir >= 0) {
        const margin = u.move - res.cost;
        if (margin > bestKillMargin) {
          bestKillMargin = margin;
          bestKillSrc = i;
          bestKillDir = res.dir;
          bestKillSplit = u.split;
        }
      }
    }
    if (bestKillSrc >= 0) {
      return makeMove((bestKillSrc / W) | 0, bestKillSrc % W, bestKillDir, bestKillSplit, 'kill', S.seenEnemyGen);
    }
  }

  // 4. Opening Phase (turn < 49): Maximize supplied land before turn 50
  if (turn < 49) {
    const candidates = [];
    for (let i = 0; i < N; i++) {
      if (!own[i] || armies[i] <= 1) continue;
      const u = usableArmy(i, false);
      if (!u.can) continue;
      const r = (i / W) | 0, c = i % W;
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const v = nr * W + nc;
        if (!passableNoCity[v] || own[v]) continue;
        if (opp[v] && u.move <= armies[v]) continue;
        let openDeg = 0;
        for (let d2 = 0; d2 < 4; d2++) {
          const rr = nr + DIRS[d2][0], cc = nc + DIRS[d2][1];
          if (rr >= 0 && rr < H && cc >= 0 && cc < W && passableNoCity[rr * W + cc] && !own[rr * W + cc]) openDeg++;
        }
        let sc = 100 + u.move * 2 + openDeg * 12;
        if (i === S.activeHead) sc += 250;
        if (i === S.myGen) sc += (turn >= 25 ? 200 : -120);
        if (distToEGen[v] >= 0 && distToEGen[i] >= 0 && distToEGen[v] < distToEGen[i]) sc += 22;
        if (opp[v]) sc += 40 + armies[v] * 2;
        if (openDeg === 0) sc -= 60;
        candidates.push({ r, c, d, sc });
      }
    }
    if (candidates.length) {
      candidates.sort((a, b) => b.sc - a.sc);
      const best = candidates[0];
      return makeMove(best.r, best.c, best.d, 0, 'open', -1);
    }
  }

  // 5. Bridge cut supply pockets cleanly
  if (hasSupplied && unsuppliedCount >= 2) {
    let bestBridge = null, bestBridgeScore = -INF;
    for (let i = 0; i < N; i++) {
      if (!own[i] || armies[i] <= 1) continue;
      const u = usableArmy(i, i === S.myGen);
      if (!u.can) continue;
      const r = (i / W) | 0, c = i % W;
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const v = nr * W + nc;
        if (!passable[v] || own[v]) continue;
        if (opp[v] && u.move <= armies[v]) continue;
        if (isCity[v] && S.memOwner[v] !== me) continue;
        let touchesSup = false, touchesUnsup = false;
        for (let d2 = 0; d2 < 4; d2++) {
          const rr = nr + DIRS[d2][0], cc = nc + DIRS[d2][1];
          if (rr < 0 || rr >= H || cc < 0 || cc >= W) continue;
          const w = rr * W + cc;
          if (!own[w]) continue;
          if (supplied[w]) touchesSup = true;
          else touchesUnsup = true;
        }
        if (touchesSup && touchesUnsup) {
          const sc = 155 + unsuppliedCount * 10 + (opp[v] ? armies[v] * 2 : 0);
          if (sc > bestBridgeScore) { bestBridgeScore = sc; bestBridge = [r, c, d, u.split, v]; }
        }
      }
    }
    if (bestBridge) {
      return makeMove(bestBridge[0], bestBridge[1], bestBridge[2], bestBridge[3], 'reconn', bestBridge[4]);
    }
  }

  // 6. Immediate high-value tactical adjacent captures
  // Distinguish true priority tactics (cities, home defense, real stack kills >=10) from low-value tiny pokes
  let bestTacMove = null, bestTacScore = -INF, bestTacHighPriority = false;
  for (let i = 0; i < N; i++) {
    if (!own[i]) continue;
    const u = usableArmy(i, i === S.myGen);
    if (!u.can) continue;
    const r = (i / W) | 0, c = i % W;
    let adjStrongEnemy = 0, adjEnemyGen = false;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const w = nr * W + nc;
      if (opp[w]) {
        if (armies[w] > adjStrongEnemy) adjStrongEnemy = armies[w];
        if (w === S.seenEnemyGen) adjEnemyGen = true;
      }
    }
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const v = nr * W + nc;
      if (!passable[v] || own[v]) continue;
      if (opp[v]) {
        if (u.move <= armies[v]) continue;
        if (armies[i] >= 25 && !isCity[v] && armies[v] <= 4 && (adjEnemyGen || adjStrongEnemy >= armies[i] * 0.65)) {
          continue;
        }
        let adjOpp = 0;
        for (let d2 = 0; d2 < 4; d2++) {
          const er = nr + DIRS[d2][0], ec = nc + DIRS[d2][1];
          if (er >= 0 && er < H && ec >= 0 && ec < W && opp[er * W + ec]) adjOpp++;
        }
        const highPri = isCity[v] === 1 || (distToMyGen[v] >= 0 && distToMyGen[v] <= 4) || armies[v] >= 5 || u.move >= 10 || maxNonGenArmy < 25;
        let sc = 115 + armies[v] * 3 + (isCity[v] ? 450 : 0) + (adjOpp >= 2 ? 25 : 0);
        if (enemyCutVal && enemyCutVal[v] >= 12) sc += Math.min(250, enemyCutVal[v] * 2);
        if (distToMyGen[v] >= 0 && distToMyGen[v] <= 5) sc += (6 - distToMyGen[v]) * 35;
        if (i === S.activeHead) sc += 30;
        if (distToEGen[v] >= 0 && distToEGen[i] >= 0 && distToEGen[v] < distToEGen[i]) sc += 12;
        if (sc > bestTacScore) { bestTacScore = sc; bestTacMove = [r, c, d, u.split, v]; bestTacHighPriority = highPri; }
      } else if (isCity[v] && turn < 1080) {
        const ca = view.visible_cells[nr][nc] ? armies[v] : (S.memArmy[v] || 38);
        if (u.move <= ca + 2) continue;
        let adjE = 0;
        for (let d2 = 0; d2 < 4; d2++) {
          const er = nr + DIRS[d2][0], ec = nc + DIRS[d2][1];
          if (er >= 0 && er < H && ec >= 0 && ec < W && opp[er * W + ec]) {
            adjE = Math.max(adjE, armies[er * W + ec] - 1);
          }
        }
        if (u.move - ca <= adjE + 2) continue;
        const sc = 340 + (u.move - ca) - ca;
        if (sc > bestTacScore) { bestTacScore = sc; bestTacMove = [r, c, d, u.split, v]; bestTacHighPriority = true; }
      }
    }
  }
  if (bestTacMove && bestTacScore >= 120 && bestTacHighPriority) {
    return makeMove(bestTacMove[0], bestTacMove[1], bestTacMove[2], bestTacMove[3], 'tactic', bestTacMove[4]);
  }

  // 7. Golden Land Expansion Window
  const tickPhase = turn % 50;
  const nearLandTick = tickPhase >= 35;
  const targetEarlyLand = Math.round(N * 0.25);
  const needLandBoost = turn < 190 && (totalOwnLand < targetEarlyLand || (turn < 110 && totalOwnLand < Math.round(N * 0.22)));

  const expandableNeutral = [];
  let bestExpand = null, bestExpandScore = -INF;
  if (turn < 1200) {
    for (let i = 0; i < N; i++) {
      if (!own[i]) continue;
      const u = usableArmy(i, i === S.myGen);
      const r = (i / W) | 0, c = i % W;
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const v = nr * W + nc;
        if (!passableNoCity[v] || own[v] || opp[v]) continue;
        let openDeg = 0;
        let adjNeutralCity = 0;
        for (let d2 = 0; d2 < 4; d2++) {
          const rr = nr + DIRS[d2][0], cc = nc + DIRS[d2][1];
          if (rr < 0 || rr >= H || cc < 0 || cc >= W) continue;
          const w = rr * W + cc;
          if (passableNoCity[w] && !own[w]) openDeg++;
          if (isCity[w] && S.memOwner[w] !== me) adjNeutralCity = 1;
        }
        if (openDeg >= 2) expandableNeutral.push(v);
        if (!u.can) continue;
        if (u.move > 26 && i !== S.activeHead && !needLandBoost) continue;
        let sc = 90 + openDeg * 14 + (adjNeutralCity ? 18 : 0);
        if (i === S.activeHead && S.activeMode === 'expand') sc += 120;
        if (u.move <= 5) sc += 35;
        else if (u.move <= 18) sc += 20;
        if (distToEGen[v] >= 0 && distToEGen[i] >= 0 && distToEGen[v] < distToEGen[i]) sc += 24;
        if (openDeg === 0) sc -= 35;
        if (nearLandTick) sc += 30;
        if (sc > bestExpandScore) { bestExpandScore = sc; bestExpand = [r, c, d, u.split, v]; }
      }
    }
  }

  if (bestExpand && (
    needLandBoost ||
    (turn < 220 && nearLandTick) ||
    (S.activeMode === 'expand' && S.activeHead >= 0 && own[S.activeHead] && armies[S.activeHead] >= 2 && armies[S.activeHead] <= 20 && turn < 300)
  )) {
    return makeMove(bestExpand[0], bestExpand[1], bestExpand[2], bestExpand[3], 'expand', bestExpand[4]);
  }

  if (turn >= 55 && turn < 150 && totalOwnLand < Math.round(N * 0.22) && dangerEnemy < 0 && expandableNeutral.length) {
    const distToNeut = bfsDist(expandableNeutral, passableNoCity);
    let breakSrc = -1, breakDir = -1, breakScore = -INF;
    for (let i = 0; i < N; i++) {
      if (!own[i] || i === S.myGen) continue;
      if (armies[i] < 5 || armies[i] > 18) continue;
      if (distToNeut[i] !== 2) continue;
      const r = (i / W) | 0, c = i % W;
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const v = nr * W + nc;
        if (!own[v] || distToNeut[v] !== 1) continue;
        if (armies[i] > breakScore) { breakScore = armies[i]; breakSrc = i; breakDir = d; }
      }
    }
    if (breakSrc >= 0) {
      return makeMove((breakSrc / W) | 0, breakSrc % W, breakDir, 0, 'expand', -1);
    }
  }

  // 8. Strategic Macro Mode (Cities & Enemy Push & Snowball Gather & 1200+ Endgame):
  let targetGoal = -1;
  let goalKind = 'attack';
  let requiredArmy = 22;

  let bestCity = -1, bestCityScore = -INF, bestCityCost = 40;
  if (turn < 1080 && dangerEnemy < 0) {
    for (const cCell of neutralCities) {
      const cr = (cCell / W) | 0, cc = cCell % W;
      const ca = view.visible_cells[cr][cc] ? armies[cCell] : (S.memArmy[cCell] || 38);
      const payback = (1200 - turn) * 0.5 - ca;
      if (payback < 15) continue;
      const dGen = distToMyGen[cCell] >= 0 ? distToMyGen[cCell] : 99;
      const dEGen = distToEGen[cCell] >= 0 ? distToEGen[cCell] : 99;
      let nearbyEnemy = 0, adjEnemy = 0;
      for (const e of visibleEnemies) {
        const dr = Math.abs(((e / W) | 0) - cr) + Math.abs((e % W) - cc);
        if (dr <= 4) nearbyEnemy = Math.max(nearbyEnemy, armies[e]);
        if (dr === 1) adjEnemy = Math.max(adjEnemy, armies[e]);
      }
      if (adjEnemy >= 10 && maxNonGenArmy < ca + adjEnemy + 3) continue;
      if (nearbyEnemy >= 14 && maxNonGenArmy < ca + nearbyEnemy) continue;
      let sc = payback * 1.4 - ca * 2.2 - dGen * 4.5 + (dGen < dEGen ? 35 : -25) - nearbyEnemy * 1.5;
      let localArmy = 0;
      for (let i = 0; i < N; i++) {
        if (!own[i] || i === S.myGen) continue;
        const dr = Math.abs(((i / W) | 0) - cr) + Math.abs((i % W) - cc);
        if (dr <= 6 && armies[i] > 1) localArmy += armies[i] - 1;
      }
      sc += Math.min(localArmy, ca + 12) * 1.4;
      if (sc > bestCityScore) {
        bestCityScore = sc;
        bestCity = cCell;
        bestCityCost = ca;
      }
    }
  }

  const enemyTargets = [];
  if (S.seenEnemyGen >= 0) enemyTargets.push(S.seenEnemyGen);
  if (enemyCutVal) {
    let bestCut = -1, bestCutV = 18;
    for (const e of visibleEnemies) {
      if (enemyCutVal[e] > bestCutV) { bestCutV = enemyCutVal[e]; bestCut = e; }
    }
    if (bestCut >= 0) enemyTargets.push(bestCut);
  }
  for (const e of visibleEnemies) if (isCity[e]) enemyTargets.push(e);
  for (const eg of enemyGenCands) enemyTargets.push(eg);

  const cityReady = bestCity >= 0 && turn < 1080 && (
    maxNonGenArmy >= bestCityCost + 4 ||
    (turn >= 100 && totalOwnArmy >= bestCityCost * 2.2 && ownCityCount < 5) ||
    (turn >= 180 && totalOwnArmy >= bestCityCost * 1.75 && ownCityCount < 9)
  );

  if (turn < 1200 && cityReady && maxNonGenArmy < bestCityCost + 25) {
    targetGoal = bestCity;
    goalKind = 'city';
    requiredArmy = bestCityCost + 5;
  } else if (enemyTargets.length) {
    targetGoal = S.seenEnemyGen >= 0 ? S.seenEnemyGen : enemyTargets[0];
    goalKind = 'attack';
    requiredArmy = turn >= 1200 ? 15 : 22;
  }

  // 8a. March ready stack toward targetGoal
  if (targetGoal >= 0) {
    let marchSrc = -1;
    if (S.activeHead >= 0 && own[S.activeHead] && S.activeHead !== S.myGen && armies[S.activeHead] >= requiredArmy) {
      if (!(S.seenEnemyGen >= 0 && Math.abs(((S.activeHead / W) | 0) - ((S.seenEnemyGen / W) | 0)) +
            Math.abs((S.activeHead % W) - (S.seenEnemyGen % W)) === 1 &&
            armies[S.activeHead] - 1 <= armies[S.seenEnemyGen])) {
        marchSrc = S.activeHead;
      }
    }
    if (marchSrc < 0 && maxNonGenStack >= 0 && maxNonGenArmy >= requiredArmy) {
      marchSrc = maxNonGenStack;
    } else if (marchSrc < 0 && maxOwnStack >= 0) {
      const u = usableArmy(maxOwnStack, true);
      if (u.can && u.move >= requiredArmy) marchSrc = maxOwnStack;
    }
    if (marchSrc >= 0) {
      const u = usableArmy(marchSrc, marchSrc === S.myGen);
      const goals = goalKind === 'city' ? [targetGoal] : enemyTargets;
      const res = findBestPath(marchSrc, goals, passable, v => {
        if (own[v]) return 0.35;
        if (opp[v]) return armies[v] + 1.2;
        if (isCity[v] && S.memOwner[v] !== me) {
          if (goalKind === 'city' && v === targetGoal) return (S.memArmy[v] || 38) + 1.0;
          return 999;
        }
        return turn >= 1200 ? 1.8 : 1.0;
      });
      if (res && res.dir >= 0 && (goalKind !== 'city' || u.move > res.cost + 2)) {
        const okToAttack = !(res.target === S.seenEnemyGen && u.move <= res.cost + 1 && res.steps <= 3);
        if (okToAttack) {
          const r = (marchSrc / W) | 0, c = marchSrc % W;
          return makeMove(r, c, res.dir, u.split, 'march', res.target);
        }
      }
    }
  }

  if (bestExpand && turn < 350 && !nearLandTick && armies[(bestExpand[0] * W + bestExpand[1])] <= 6) {
    return makeMove(bestExpand[0], bestExpand[1], bestExpand[2], bestExpand[3], 'expand', bestExpand[4]);
  }

  // 8b. Snowball Gathering into Rally Hub
  let rallyHub = -1;
  if (targetGoal >= 0) {
    const distFromGoal = bfsDist([targetGoal], passable);
    let bestHubScore = -INF;
    for (let i = 0; i < N; i++) {
      if (!own[i]) continue;
      if (i === S.myGen && turn >= 50) continue;
      const d = distFromGoal[i];
      if (d < 0) continue;
      const sc = Math.min(armies[i], 35) * 0.25 - d * 2.0;
      if (sc > bestHubScore) {
        bestHubScore = sc;
        rallyHub = i;
      }
    }
  }
  if (rallyHub < 0) rallyHub = maxNonGenStack >= 0 ? maxNonGenStack : S.myGen;

  const distToHub = bfsDist([rallyHub], own);
  if (S.activeHead >= 0 && S.activeMode === 'gather' && own[S.activeHead] &&
      S.activeHead !== rallyHub && S.activeHead !== S.myGen &&
      armies[S.activeHead] >= 3 && distToHub[S.activeHead] > 0) {
    const r = (S.activeHead / W) | 0, c = S.activeHead % W;
    let bestNextDir = -1, bestNextVal = -INF;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const v = nr * W + nc;
      if (!own[v] || distToHub[v] < 0 || distToHub[v] >= distToHub[S.activeHead]) continue;
      const sc = armies[v] * 10 + (v === rallyHub ? 50 : 0);
      if (sc > bestNextVal) { bestNextVal = sc; bestNextDir = d; }
    }
    if (bestNextDir >= 0) {
      return makeMove(r, c, bestNextDir, 0, 'gather', rallyHub);
    }
  }

  let gatherSrc = -1, gatherDir = -1, gatherScore = -INF;
  const minArmyToGather = turn >= 1200 ? 2 : (turn < 200 ? 4 : 3);
  for (let i = 0; i < N; i++) {
    if (!own[i] || i === rallyHub) continue;
    const u = usableArmy(i, true);
    if (!u.can || armies[i] < minArmyToGather) continue;
    const dh = distToHub[i];
    if (dh <= 0) continue;
    const r = (i / W) | 0, c = i % W;
    let nextD = -1, nextArmy = -1;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const v = nr * W + nc;
      if (!own[v] || distToHub[v] < 0 || distToHub[v] >= dh) continue;
      if (armies[v] > nextArmy) { nextArmy = armies[v]; nextD = d; }
    }
    if (nextD < 0) continue;
    let sc = u.move * 3 + Math.min(dh, 10) * 2.0 + nextArmy * 1.5;
    if (i === S.myGen) sc -= 12;
    if (dh > 16) sc -= (dh - 16) * 2;
    if (turn >= 1340 && armies[i] >= 2 && armies[i] <= 40) sc += 15;
    if (sc > gatherScore) {
      gatherScore = sc;
      gatherSrc = i;
      gatherDir = nextD;
    }
  }
  if (gatherSrc >= 0) {
    const u = usableArmy(gatherSrc, true);
    return makeMove((gatherSrc / W) | 0, gatherSrc % W, gatherDir, u.split, 'gather', rallyHub);
  }

  if (bestTacMove) {
    return makeMove(bestTacMove[0], bestTacMove[1], bestTacMove[2], bestTacMove[3], 'tactic', bestTacMove[4]);
  }
  if (bestExpand && (turn < 1200 || turn >= 1770)) {
    return makeMove(bestExpand[0], bestExpand[1], bestExpand[2], bestExpand[3], 'expand', bestExpand[4]);
  }

  return [1, 0, 0, 0, 0];
}

module.exports = { act, reset };
