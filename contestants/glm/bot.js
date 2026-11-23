'use strict';

let M = null;

function reset() { M = null; }

function initMem(o) {
  const H = o.armies.length, W = o.armies[0].length, N = H * W;
  M = { H, W, N, turn: -1, gen: -1, enemyGen: -1,
    terrain: new Int8Array(N), owner: new Int8Array(N).fill(-1), arm: new Int32Array(N),
    lastOwn: new Int32Array(N).fill(-1), lastEnemy: new Int32Array(N).fill(-1),
    hist: [], peace: true, threat: 0, visitCount: new Float32Array(N) };
}

function nb2(i, out) {
  out.length = 0;
  const r = (i / M.W) | 0, c = i % M.W;
  if (r > 0) out.push([i - M.W, 0]);
  if (r + 1 < M.H) out.push([i + M.W, 1]);
  if (c > 0) out.push([i - 1, 2]);
  if (c + 1 < M.W) out.push([i + 1, 3]);
  return out;
}

function update(o) {
  if (M.visitCount && M.turn % 20 === 0) { for (let k = 0; k < M.visitCount.length; k++) M.visitCount[k] *= 0.5; }
  const H = M.H, W = M.W;
  M.turn = o.timestep;
  M.myCells = []; M.big = []; M.visibleEnemy = [];
  const seenOwn = M.seenOwn || (M.seenOwn = new Uint8Array(M.N));
  seenOwn.fill(0);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const i = r * W + c;
    if (o.fog_cells[r][c] || o.structures_in_fog[r][c]) continue;
    if (o.mountains[r][c]) { M.terrain[i] = 3; continue; }
    const own = o.owned_cells[r][c];
    if (own) {
      if (o.generals[r][c]) M.gen = i;
      M.terrain[i] = o.castles[r][c] ? 2 : 1;
      M.owner[i] = 0; M.arm[i] = o.armies[r][c]; M.lastOwn[i] = M.turn;
      seenOwn[i] = 1;
      M.myCells.push(i);
      if (o.armies[r][c] > 1) M.big.push(i);
    } else if (o.opponent_cells[r][c]) {
      M.terrain[i] = o.castles[r][c] ? 2 : 1;
      M.owner[i] = 1; M.arm[i] = o.armies[r][c]; M.lastEnemy[i] = M.turn;
      M.peace = false;
      M.visibleEnemy.push(i);
      if (o.generals[r][c]) M.enemyGen = i;
    } else {
      M.terrain[i] = o.castles[r][c] ? 2 : 1;
      M.arm[i] = o.armies[r][c];
      if (M.owner[i] !== 0) M.owner[i] = -1;
    }
  }
}

function act(o) {
  try {
    if (!M || M.H !== o.armies.length || M.W !== o.armies[0].length || o.timestep <= M.turn) initMem(o);
    update(o);
    return decide(o);
  } catch (e) { return [1, 0, 0, 0, 0]; }
}

function mv(f, d, split) { return [0, (f / M.W) | 0, f % M.W, d, split ? 1 : 0]; }
function tgt(f, d) {
  const r = (f / M.W) | 0, c = f % M.W;
  return (r + [-1, 1, 0, 0][d]) * M.W + (c + [0, 0, -1, 1][d]);
}
function dirOf(a, b) {
  if (b === a - M.W) return 0;
  if (b === a + M.W) return 1;
  if (b === a - 1) return 2;
  if (b === a + 1) return 3;
  return -1;
}
function dist(a, b) { return Math.abs(((a / M.W) | 0) - ((b / M.W) | 0)) + Math.abs(a % M.W - b % M.W); }

function pushHist(f, t) {
  M.hist.push({ f, t, turn: M.turn });
  M.visitCount[t] = (M.visitCount[t] || 0) + 1;
  if (M.hist.length > 26) M.hist.shift();
}
function oscPenalty(s, t) {
  let p = 0;
  const vc = M.visitCount[t] || 0;
  p -= Math.min(50, vc * 6);
  const back = t * 10000 + s;
  const seen = new Set();
  for (const h of M.hist) {
    if (M.turn - h.t > 12) continue;
    const key = h.f * 10000 + h.t;
    if (seen.has(key)) continue;
    seen.add(key);
    if (key === back) p -= 60;
  }
  return p;
}

function wave(seeds, maxD) {
  const N = M.N;
  const d = new Int16Array(N).fill(-1);
  const first = new Int32Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0, tail = 0;
  for (const s of seeds) { if (d[s] >= 0) continue; d[s] = 0; first[s] = -2; q[tail++] = s; }
  const ns = [];
  while (head < tail) {
    const x = q[head++];
    if (maxD && d[x] >= maxD) continue;
    nb2(x, ns);
    for (const [y] of ns) {
      if (d[y] >= 0 || M.terrain[y] === 3) continue;
      d[y] = d[x] + 1;
      first[y] = first[x] === -2 ? y : first[x];
      q[tail++] = y;
    }
  }
  return { dist: d, first };
}

function decide(o) {
  const turn = M.turn;
  const my = M.myCells, big = M.big;
  if (my.length === 0) return [1, 0, 0, 0, 0];
  const gen = M.gen;

  // 斩首
  if (M.enemyGen >= 0 && M.seenOwn[M.enemyGen] !== 1) {
    let best = null, bestMargin = 0;
    const egn = []; nb2(M.enemyGen, egn);
    for (const [s, d] of egn) {
      if (M.seenOwn[s] === 1 && M.arm[s] - 1 > M.arm[M.enemyGen]) {
        const margin = M.arm[s] - 1 - M.arm[M.enemyGen];
        if (margin > bestMargin) { bestMargin = margin; best = [s, d]; }
      }
    }
    if (best) { pushHist(best[0], tgt(best[0], best[1])); return mv(best[0], best[1], 0); }
  }

  // 主城接敌反击
  if (gen >= 0 && M.seenOwn[gen] === 1) {
    let attacker = -1, threat = 0;
    const gn = []; nb2(gen, gn);
    for (const [x] of gn) {
      if (M.owner[x] === 1 && M.lastEnemy[x] === turn && M.arm[x] > threat) { threat = M.arm[x]; attacker = x; }
    }
    if (attacker >= 0) {
      let bestS = -1, bestArmy = 0, bestD = -1;
      const an = []; nb2(attacker, an);
      if (M.arm[gen] - 1 > threat && M.arm[gen] >= bestArmy) { bestS = gen; bestArmy = M.arm[gen]; bestD = dirOf(gen, attacker); }
      for (const [s, d] of an) {
        if (M.seenOwn[s] === 1 && s !== gen && M.arm[s] - 1 > threat && M.arm[s] > bestArmy) { bestArmy = M.arm[s]; bestS = s; bestD = d; }
      }
      if (bestS >= 0 && bestD >= 0) { pushHist(bestS, tgt(bestS, bestD)); return mv(bestS, bestD, 0); }
    }
  }

  M.threat = 0;
  if (gen >= 0) {
    for (const e of M.visibleEnemy) {
      const dd = dist(gen, e);
      if (dd <= 6) M.threat = Math.max(M.threat, M.arm[e] + (7 - dd) * 2);
    }
  }

  const ga = gen >= 0 ? M.arm[gen] : 0;
  const peace = M.peace;
  let reserve;
  if (peace) {
    reserve = turn < 60 ? Math.min(4, ga - 1) : Math.min(20, Math.floor(ga * 0.35));
  } else {
    reserve = Math.max(12, M.threat + 8, Math.floor(ga * 0.55));
  }

  let bestScore = -1e30, bestMove = null, bestSrc = -1;
  const consider = (s, d, split, score) => {
    if (d < 0 || d > 3) return;
    const t = tgt(s, d);
    score += oscPenalty(s, t);
    if (s === M.lastSrc && M.turn - (M.lastSrcTurn || 0) <= 3) score -= 14;
    if (score > bestScore) {
      bestScore = score;
      bestMove = { s, d, split };
      bestSrc = s;
    }
  };

  const cityBudget = turn < 200 ? 30 : turn < 500 ? 44 : 58;

  // === 每个源做近距 wave（半径 = min(24, ...)）===
  const top = big.slice().sort((x, y) => M.arm[y] - M.arm[x]).slice(0, 12);
  const RAD = 24;
  for (const s of top) {
    const a = M.arm[s];
    const force0 = a - 1;
    const w = wave([s], RAD);
    // 目标选择：最近优先
    let bestT = -1, bestSc = -1e30;
    for (let i = 0; i < M.N; i++) {
      const dd = w.dist[i];
      if (dd <= 0 || dd > RAD) continue;
      if (M.seenOwn[i] === 1) continue;
      if (M.terrain[i] === 3) continue;
      let ts;
      if (M.owner[i] === 1 && M.lastEnemy[i] === turn) {
        if (i === M.enemyGen) ts = 25000;
        else { ts = 150 + Math.min(200, M.arm[i] * 1.6); if (M.terrain[i] === 2) ts += 180; }
      } else if (M.terrain[i] === 2) {
        if (M.arm[i] > cityBudget) continue;
        ts = 420;
      } else {
        ts = (M.terrain[i] === 1 ? 68 : 52) + (M.owner[i] === -1 ? 0 : 0);
      }
      // 到达兵力
      const arrive = Math.max(1, force0 - Math.floor(dd / 6));
      const def = M.terrain[i] === 0 ? (force0 >= 60 ? 0 : 45) : M.arm[i];
      if (arrive <= def) continue;
      // 分数：目标价值 / 距离 —— 近优先
      let sc = ts / (1 + dd * 0.35) + Math.min(20, arrive * 0.1);
      if (s === gen && !peace) sc -= 30;
      if (sc > bestSc) { bestSc = sc; bestT = i; }
    }
    if (bestT >= 0) {
      const step = w.first[bestT];
      const d = dirOf(s, step);
      if (d >= 0 && d <= 3) {
        const stepIsOwn = M.seenOwn[step] === 1;
        const stepDef = M.terrain[step] === 0 ? (force0 >= 60 ? 0 : 45) : M.arm[step];
        let force = force0, split = 0;
        if (s === gen) {
          if (peace) {
            if (a >= 12 && Math.floor(a / 2) >= 1 && a - Math.floor(a / 2) >= Math.max(reserve, 3)) { split = 1; force = Math.floor(a / 2); }
          } else {
            if (a - 1 < reserve) continue;
          }
        }
        if (!stepIsOwn && force <= stepDef) continue;
        const sc2 = bestSc - (M.seenOwn[step] === 1 ? 3 : 0);
        consider(s, d, split, sc2 + 30);
      }
    }
  }

// === 邻步快速扩张 ===
  for (const s of big) {
    const a = M.arm[s], isGen = s === gen;
    if (isGen && a <= reserve) continue;
    const sn = []; nb2(s, sn);
    for (const [t, d] of sn) {
      if (M.terrain[t] === 3) continue;
      if (M.seenOwn[t] === 1) continue;
      const def = M.terrain[t] === 0 ? ((a - 1) >= 60 ? 0 : 45) : M.arm[t];
      let force = a - 1, split = 0;
      if (isGen && peace && a >= 12 && Math.floor(a / 2) >= 1 && a - Math.floor(a / 2) >= Math.max(reserve, 3)) { split = 1; force = Math.floor(a / 2); }
      if (force <= def) continue;
      let sc;
      if (M.enemyGen === t) sc = 26000;
      else if (M.owner[t] === 1 && M.lastEnemy[t] === turn) {
        sc = 320 + Math.min(200, def * 1.6);
        if (M.terrain[t] === 2) sc += 180;
      } else if (M.terrain[t] === 2) {
        sc = M.arm[t] <= cityBudget ? 400 + Math.min(60, (force - def) * 0.25) : -1;
      } else {
        sc = 66 + Math.min(40, a * 0.05);
      }
      if (sc > 0) consider(s, d, split, sc);
    }
  }

  if (bestMove) {
    const m = mv(bestMove.s, bestMove.d, bestMove.split);
    pushHist(bestMove.s, tgt(bestMove.s, bestMove.d));
    M.lastSrc = bestSrc; M.lastSrcTurn = M.turn;
    return m;
  }

  if (gen >= 0 && M.seenOwn[gen] === 1 && M.arm[gen] > 1) {
    const gn = []; nb2(gen, gn);
    for (const [t, d] of gn) {
      if (M.terrain[t] === 3) continue;
      if (M.seenOwn[t] === 1) continue;
      if (M.arm[gen] - 1 <= M.arm[t]) continue;
      const m = mv(gen, d, 0);
      pushHist(gen, t);
      return m;
    }
  }
  return [1, 0, 0, 0, 0];
}

module.exports = { reset, act };
