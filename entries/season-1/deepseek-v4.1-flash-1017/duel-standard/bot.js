'use strict';
// deepseek-v4-1-flash-1017 :: duel-standard 3.1.0
//
// v7 strategy ("economy first, then convert"):
//   1. keep the home general alive with a reserve sized by the biggest enemy
//      stack actually observed (the enemy needs exactly one cell to decapitate);
//   2. spread cheap 1-army claims over open ground, because every plain cell is
//      a permanent +0.02 army/turn and the action budget, not the army budget,
//      limits the number of claims per turn;
//   3. from turn 140 concentrate force on the nearest known neutral city - a
//      city is worth 25 plain cells per turn and its garrison is a one-off cost;
//   4. take every free city capture and every enemy cell that is strictly
//      cheaper to break than the ground it opens;
//   5. once the enemy general has been seen and our mobile stack can out-march
//      its estimated garrison, switch the whole flow onto its head.

const D = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const NEG = -1e9;

const CFG = {
  floorBase: 2,
  floorPerTurn: 1 / 60,
  floorMax: 60,
  guardGap: 12,
  guardMult: 1.5,
  guardCap: 140,
  enemyMemory: 70,
  defMargin: 3,
  defRatio: 0.12,
  wEmpty: 24,
  wOwn: 2,
  wProgress: 14,
  wFrontier: 2.0,
  wCity: 130,
  wEnemyCity: 210,
  wEnemy: 45,
  emitBonus: 60,
  forceScale: 1.1,
  forceFree: 4,
  huntMargin: 10,
  cityPhaseTurn: 140,
};

let M = null;

function reset() { M = null; }

function newMem(H, W) {
  const N = H * W;
  return {
    H, W, turn: -1,
    terrain: new Int8Array(N),          // 0 unknown, 1 plain, 2 mountain, 3 city
    owner: new Int8Array(N).fill(-9),
    army: new Int32Array(N),
    seen: new Int16Array(N).fill(-999),
    enemyGen: -1,
    enemyGenArmy: 0,
    enemyGenSeen: -1,
    maxEnemyArmy: 0,
    maxEnemyTurn: -999,
    sc1: {dist: new Int32Array(N), q: new Int32Array(N)},
    sc2: {dist: new Int32Array(N), q: new Int32Array(N)},
    blocked: new Uint8Array(N),
  };
}

function bfs(sources, H, W, blocked, sc) {
  const N = H * W;
  const dist = sc.dist;
  const q = sc.q;
  dist.fill(-1);
  let head = 0, tail = 0;
  for (let k = 0; k < sources.length; k++) {
    const s = sources[k];
    if (dist[s] >= 0) continue;
    dist[s] = 0;
    q[tail++] = s;
  }
  while (head < tail) {
    const i = q[head++];
    const r = (i / W) | 0, c = i % W;
    for (let k = 0; k < 4; k++) {
      const nr = r + D[k][0], nc = c + D[k][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const j = nr * W + nc;
      if (dist[j] >= 0 || blocked[j]) continue;
      dist[j] = dist[i] + 1;
      q[tail++] = j;
    }
  }
  return dist;
}

function act(v) {
  const H = v.armies.length, W = v.armies[0].length, t = v.timestep;
  if (!M || M.H !== H || M.W !== W || t <= M.turn) M = newMem(H, W);
  M.turn = t;
  const N = H * W;

  // ---------------- memory ----------------
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (!v.visible_cells[r][c]) continue;
      const i = r * W + c;
      M.terrain[i] = v.mountains[r][c] ? 2 : v.castles[r][c] ? 3 : 1;
      M.owner[i] = v.owners[r][c];
      M.army[i] = v.armies[r][c];
      M.seen[i] = t;
      if (v.generals[r][c] && !v.owned_cells[r][c]) {
        M.enemyGen = i;
        M.enemyGenArmy = v.armies[r][c];
        M.enemyGenSeen = t;
      }
      if (v.opponent_cells[r][c]) {
        const ea = v.armies[r][c];
        if (ea > M.maxEnemyArmy) { M.maxEnemyArmy = ea; M.maxEnemyTurn = t; }
      }
    }
  }

  // ---------------- basic facts ----------------
  let gen = -1;
  for (let r = 0; r < H && gen < 0; r++) {
    for (let c = 0; c < W; c++) {
      if (v.owned_cells[r][c] && v.generals[r][c]) { gen = r * W + c; break; }
    }
  }
  if (gen < 0) return [1, 0, 0, 0, 0];
  const gr = (gen / W) | 0, gc = gen % W;
  const G = v.armies[gr][gc];
  const nextIncome = ((t + 1) % 2 === 0 && t + 1 < 1200) ? 1 : 0;

  // ---------------- general threat ----------------
  const threats = [];
  let threat = 0;
  for (let k = 0; k < 4; k++) {
    const nr = gr + D[k][0], nc = gc + D[k][1];
    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
    if (!v.opponent_cells[nr][nc]) continue;
    const a = v.armies[nr][nc];
    threats.push({r: nr, c: nc, i: nr * W + nc, a});
    if (a - 1 > threat) threat = a - 1;
  }

  const enemyGenKill = findGeneralKill(v, H, W, gen);
  const lethal = threat > 0 && G + nextIncome < threat + Math.max(CFG.defMargin, Math.round(threat * CFG.defRatio));

  if (lethal) {
    const def = defenseAction(v, H, W, gen, G, nextIncome, threats);
    if (def) {
      if (def.safe) return def.action;
      if (enemyGenKill) return enemyGenKill;
      return def.action;
    }
    if (enemyGenKill) return enemyGenKill;
  }
  if (enemyGenKill) return enemyGenKill;

  // ---------------- city capture ----------------
  const cityMove = bestCityCapture(v, H, W, gen);
  if (cityMove) return cityMove;

  // ---------------- development ----------------
  return development(v, H, W, t, gen, G);
}

// ---------------------------------------------------------------------------
function worstThreat(threats, overrideIdx, overrideArmy) {
  let worst = 0;
  for (let k = 0; k < threats.length; k++) {
    const th = threats[k];
    const a = th.i === overrideIdx ? overrideArmy : th.a;
    if (a - 1 > worst) worst = a - 1;
  }
  return worst;
}

function defenseAction(v, H, W, gen, G, nextIncome, threats) {
  const gr = (gen / W) | 0, gc = gen % W;
  let best = null, bestKey = NEG;

  const consider = (action, post, spent) => {
    const key = post * 1000 - spent * 0.4;
    if (key > bestKey) { bestKey = key; best = action; }
  };

  for (let k = 0; k < 4; k++) {
    const nr = gr + D[k][0], nc = gc + D[k][1];
    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
    if (!v.owned_cells[nr][nc]) continue;
    const a = v.armies[nr][nc];
    if (a < 2) continue;
    const give = a - 1;
    const post = (G + nextIncome + give) - worstThreat(threats, -1, 0);
    consider([0, nr, nc, (k === 0 ? 1 : k === 1 ? 0 : k === 2 ? 3 : 2), 0], post, give);
  }

  for (let q = 0; q < threats.length; q++) {
    const th = threats[q];
    for (let k = 0; k < 4; k++) {
      const yr = th.r + D[k][0], yc = th.c + D[k][1];
      if (yr < 0 || yr >= H || yc < 0 || yc >= W) continue;
      if (!v.owned_cells[yr][yc]) continue;
      if (yr * W + yc === gen) continue;
      const a = v.armies[yr][yc];
      if (a < 2) continue;
      const toMove = a - 1;
      const dir = (k === 0 ? 1 : k === 1 ? 0 : k === 2 ? 3 : 2);
      const post = toMove > th.a
        ? (G + nextIncome) - worstThreat(threats, th.i, 0)
        : (G + nextIncome) - worstThreat(threats, th.i, th.a - toMove);
      consider([0, yr, yc, dir, 0], post, toMove);
    }
  }

  if (!best) return null;
  return {action: best, safe: bestKey >= 0};
}

function findGeneralKill(v, H, W, gen) {
  if (M.enemyGen < 0) return null;
  const e = M.enemyGen;
  const er = (e / W) | 0, ec = e % W;
  if (!v.visible_cells[er][ec] || !v.opponent_cells[er][ec] || !v.generals[er][ec]) return null;
  const defArmy = v.armies[er][ec];
  let maxReinf = 0;
  for (let k = 0; k < 4; k++) {
    const nr = er + D[k][0], nc = ec + D[k][1];
    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
    if (!v.opponent_cells[nr][nc]) continue;
    const a = v.armies[nr][nc];
    if (a - 1 > maxReinf) maxReinf = a - 1;
  }
  let best = null, bestForce = -1;
  for (let k = 0; k < 4; k++) {
    const yr = er + D[k][0], yc = ec + D[k][1];
    if (yr < 0 || yr >= H || yc < 0 || yc >= W) continue;
    if (!v.owned_cells[yr][yc]) continue;
    if (yr * W + yc === gen) continue;
    const a = v.armies[yr][yc];
    if (a < 2) continue;
    const toMove = a - 1;
    if (toMove > defArmy + maxReinf && toMove > bestForce) {
      bestForce = toMove;
      best = [0, yr, yc, (k === 0 ? 1 : k === 1 ? 0 : k === 2 ? 3 : 2), 0];
    }
  }
  return best;
}

function bestCityCapture(v, H, W, gen) {
  let best = null, bestVal = NEG;
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (!v.castles[r][c] || v.owned_cells[r][c] || !v.visible_cells[r][c]) continue;
      const def = v.armies[r][c];
      for (let k = 0; k < 4; k++) {
        const sr = r + D[k][0], sc = c + D[k][1];
        if (sr < 0 || sr >= H || sc < 0 || sc >= W) continue;
        if (!v.owned_cells[sr][sc]) continue;
        if (sr * W + sc === gen) continue;
        const a = v.armies[sr][sc];
        if (a < 2) continue;
        const toMove = a - 1;
        if (toMove <= def) continue;
        const dir = (k === 0 ? 1 : k === 1 ? 0 : k === 2 ? 3 : 2);
        const base = v.opponent_cells[r][c] ? CFG.wEnemyCity : CFG.wCity;
        const val = base - def * 0.5 - (a - def) * 0.05;
        if (val > bestVal) { bestVal = val; best = [0, sr, sc, dir, 0]; }
      }
    }
  }
  return best;
}

function development(v, H, W, t, gen, G) {
  const N = H * W;
  const player = v.player;
  const blocked = M.blocked;
  for (let i = 0; i < N; i++) blocked[i] = M.terrain[i] === 2 ? 1 : 0;

  // ---- goal distance field ----
  const citySources = [];
  for (let i = 0; i < N; i++) {
    if (M.terrain[i] === 3 && M.owner[i] !== player && M.seen[i] >= 0) citySources.push(i);
  }
  const fogSources = [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (v.fog_cells[r][c] || v.structures_in_fog[r][c]) fogSources.push(r * W + c);
    }
  }

  let bestStack = 0;
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (!v.owned_cells[r][c]) continue;
      const i = r * W + c;
      if (i === gen) continue;
      if (v.armies[r][c] > bestStack) bestStack = v.armies[r][c];
    }
  }

  const cityD = citySources.length ? 1 : null;
  let genGoalD = null;
  let hunt = false;
  if (M.enemyGen >= 0) {
    genGoalD = bfs([M.enemyGen], H, W, blocked, M.sc2);
    const est = M.enemyGenArmy + Math.max(0, (t - M.enemyGenSeen) * 0.5);
    const dist = genGoalD[gen];
    if (dist >= 0 && bestStack - dist > est + CFG.huntMargin) hunt = true;
  }

  let goalD;
  const cityMode = cityD !== null && t >= CFG.cityPhaseTurn;
  if (hunt) {
    goalD = genGoalD;
  } else if (cityMode) {
    goalD = bfs(citySources, H, W, blocked, M.sc1);
  } else {
    goalD = bfs(fogSources, H, W, blocked, M.sc1);
  }
  if (!goalD) goalD = bfs(fogSources, H, W, blocked, M.sc1);

  const floor0 = Math.min(CFG.floorMax, CFG.floorBase + t * CFG.floorPerTurn);
  // Adaptive reserve: hold enough at home to survive the biggest enemy stack
  // recently observed (the enemy only needs one cell to reach the general).
  const enemyFresh = t - M.maxEnemyTurn <= CFG.enemyMemory ? M.maxEnemyArmy : Math.floor(M.maxEnemyArmy * 0.4);
  const guard = M.maxEnemyArmy > 0 ? enemyFresh + CFG.guardGap : 0;
  const floor = Math.min(CFG.guardCap, Math.max(floor0, guard));
  const genReady = G >= 2 * floor;

  let best = null, bestSc = NEG;
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (!v.owned_cells[r][c]) continue;
      const s = r * W + c;
      const a = v.armies[r][c];
      if (a < 2) continue;
      const isGen = s === gen;
      if (isGen && !genReady) continue;
      const split = isGen ? 1 : 0;
      const toMove = split ? Math.floor(a / 2) : a - 1;
      if (toMove <= 0) continue;
      for (let d = 0; d < 4; d++) {
        const nr = r + D[d][0], nc = c + D[d][1];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        if (v.mountains[nr][nc]) continue;
        const ti = nr * W + nc;
        let kind, def = 0;
        if (v.owned_cells[nr][nc]) kind = 'own';
        else if (v.castles[nr][nc]) { kind = 'city'; def = v.armies[nr][nc]; }
        else if (v.opponent_cells[nr][nc]) { kind = 'enemy'; def = v.armies[nr][nc]; }
        else { kind = 'empty'; def = 0; }
        if ((kind === 'city' || kind === 'enemy') && toMove <= def) continue;

        let sc;
        if (kind === 'empty') {
          sc = CFG.wEmpty;
        } else if (kind === 'own') {
          sc = CFG.wOwn;
        } else if (kind === 'city') {
          sc = (v.opponent_cells[nr][nc] ? CFG.wEnemyCity : CFG.wCity) - def * 0.4;
        } else {
          sc = CFG.wEnemy + (v.castles[nr][nc] ? 40 : 0);
        }

        const ds = goalD[s], dt = goalD[ti];
        let prog = 0;
        if (ds >= 0 && dt >= 0) {
          prog = ds - dt;
          if (prog > 0) {
            sc += CFG.wProgress * prog;
            sc += Math.max(0, a - CFG.forceFree) * CFG.forceScale * prog;
          } else if (prog < 0) {
            sc -= CFG.wProgress * 0.7;
          }
        }
        if (kind === 'empty') {
          let fn = 0;
          for (let q = 0; q < 4; q++) {
            const ar = nr + D[q][0], ac = nc + D[q][1];
            if (ar < 0 || ar >= H || ac < 0 || ac >= W) continue;
            if (v.fog_cells[ar][ac] || v.structures_in_fog[ar][ac]) fn++;
          }
          sc += fn * CFG.wFrontier;
        }
        if (kind === 'own' && prog <= 0) continue;
        if (isGen) sc += CFG.emitBonus;
        if (sc > bestSc) { bestSc = sc; best = [0, r, c, d, split]; }
      }
    }
  }
  return best && bestSc > 0 ? best : [1, 0, 0, 0, 0];
}

module.exports = {act, reset};
