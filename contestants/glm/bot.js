'use strict';

let M = null;

function reset() { M = null; }

function initMem(o) {
  const H = o.armies.length, W = o.armies[0].length, N = H * W;
  M = { H, W, N, turn: -1, gen: -1, enemyGen: -1, terrain: new Int8Array(N),
    owner: new Int8Array(N).fill(-1), arm: new Int32Array(N),
    lastOwn: new Int32Array(N).fill(-1), lastEnemy: new Int32Array(N).fill(-1),
    hist: [], peace: true, threat: 0, dGen: null, lastActF: -1, lastActT: -1 };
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
  const N = M.N, H = M.H, W = M.W;
  M.turn = o.timestep;
  M.myCells = []; M.myBig = []; M.visibleEnemy = [];
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const i = r * W + c;
    if (o.fog_cells[r][c] || o.structures_in_fog[r][c]) continue;
    if (o.mountains[r][c]) { M.terrain[i] = 3; continue; }
    const own = o.owned_cells[r][c];
    if (own) {
      if (o.generals[r][c]) M.gen = i;
      M.terrain[i] = o.castles[r][c] ? 2 : 1;
      M.owner[i] = 0; M.arm[i] = o.armies[r][c]; M.lastOwn[i] = M.turn;
      M.myCells.push(i);
      if (o.armies[r][c] > 1) M.myBig.push(i);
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
  if (M.gen >= 0) M.dGen = ownField(M.gen);
}

function act(o) {
  try {
    if (!M || M.H !== o.armies.length || M.W !== o.armies[0].length || o.timestep <= M.turn) initMem(o);
    update(o);
    return decide(o);
  } catch (e) { return [1, 0, 0, 0, 0]; }
}

function mv(f, d, split) { return [0, (f / M.W) | 0, f % M.W, d, split ? 1 : 0]; }
function toIdx(r, c) { return r * M.W + c; }
function targetOf(f, d) {
  const r = (f / M.W) | 0, c = f % M.W;
  const nr = r + [-1, 1, 0, 0][d], nc = c + [0, 0, -1, 1][d];
  return nr * M.W + nc;
}
function dirOf(a, b) {
  if (b === a - M.W) return 0;
  if (b === a + M.W) return 1;
  if (b === a - 1) return 2;
  if (b === a + 1) return 3;
  return -1;
}
function dist(a, b) { return Math.abs(((a / M.W) | 0) - ((b / M.W) | 0)) + Math.abs(a % M.W - b % M.W); }

function ownField(seed) {
  const N = M.N, d = new Int16Array(N).fill(-1), q = new Int32Array(N);
  let head = 0, tail = 0; d[seed] = 0; q[tail++] = seed; const ns = [];
  while (head < tail) {
    const x = q[head++];
    nb2(x, ns);
    for (const [y] of ns) {
      if (d[y] >= 0 || M.owner[y] !== 0 || M.lastOwn[y] !== M.turn) continue;
      d[y] = d[x] + 1; q[tail++] = y;
    }
  }
  return d;
}

function routeToWave(s, value, force) {
  const N = M.N;
  const d = new Int16Array(N).fill(-1);
  const first = new Int32Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0, tail = 0; d[s] = 0; q[tail++] = s;
  const ns = [];
  let bestT = -1, bestScore = -1e30;
  const depthCap = Math.min(110, M.H + M.W + 16);
  while (head < tail) {
    const x = q[head++];
    const dx = d[x];
    if (x !== s && value[x] > -1e20) {
      const sc = value[x] - dx * 3.9;
      if (sc > bestScore) { bestScore = sc; bestT = x; }
    }
    if (dx >= depthCap) continue;
    nb2(x, ns);
    for (const [y] of ns) {
      if (d[y] >= 0 || M.terrain[y] === 3) continue;
      const own = M.owner[y] === 0 && M.lastOwn[y] === M.turn;
      if (!own && (M.arm[y] + 1) >= force) continue;
      d[y] = dx + 1; first[y] = x === s ? y : first[x]; q[tail++] = y;
    }
  }
  if (bestT < 0 || first[bestT] < 0) return null;
  return { dir: dirOf(s, first[bestT]), score: bestScore, t: bestT, dist: d[bestT] };
}

function genReserve() {
  const turn = M.turn, ga = M.gen >= 0 ? M.arm[M.gen] : 0;
  if (M.peace) {
    if (turn < 30) return 1;
    if (turn < 80) return Math.max(3, Math.min(20, Math.floor(ga / 6)));
    return Math.max(6, Math.min(30, Math.floor(ga * 0.55)));
  }
  return Math.max(14, M.threat + 10, Math.floor(ga * 0.6));
}

function pushHist(f, t) {
  M.hist.push({ f, t, turn: M.turn });
  if (M.hist.length > 26) M.hist.shift();
}

function oscPenalty(s, t) {
  let p = 0;
  for (const h of M.hist) {
    if (M.turn - h.t > 10) continue;
    if (h.f === t && h.t === s) p -= 150;
    else if (h.f === s && h.t === t && M.turn - h.t <= 4) p -= 6;
  }
  return p;
}

function decide(o) {
  const turn = M.turn, ns = [];
  const my = M.myCells, big = M.myBig;
  if (my.length === 0) return [1, 0, 0, 0, 0];
  const gen = M.gen;
  const dg = M.dGen;

  if (M.enemyGen >= 0 && M.owner[M.enemyGen] !== 0) {
    const eg = M.enemyGen;
    const egn = []; nb2(eg, egn);
    let best = null, bestMargin = 0;
    for (const [s, d] of egn) {
      if (M.owner[s] === 0 && M.lastOwn[s] === turn && M.arm[s] - 1 > M.arm[eg]) {
        const margin = M.arm[s] - 1 - M.arm[eg];
        if (margin > bestMargin) { bestMargin = margin; best = mv(s, d, 0); }
      }
    }
    if (best) { pushHist(toIdx(best[1], best[2]), targetOf(toIdx(best[1], best[2]), best[3])); return best; }
  }

  if (gen >= 0 && M.owner[gen] === 0) {
    let attacker = -1, threat = 0;
    const gn = []; nb2(gen, gn);
    for (const [x] of gn) {
      if (M.owner[x] === 1 && M.lastEnemy[x] === turn && M.arm[x] > threat) { threat = M.arm[x]; attacker = x; }
    }
    if (attacker >= 0) {
      let dm = null;
      if (M.arm[gen] - 1 > threat) dm = mv(gen, dirOf(gen, attacker), 0);
      else {
        const an = []; nb2(attacker, an);
        let found = null, foundArmy = 0;
        for (const [s, d] of an) {
          if (M.owner[s] === 0 && s !== gen && M.arm[s] - 1 > threat && M.arm[s] > foundArmy) { foundArmy = M.arm[s]; found = mv(s, d, 0); }
        }
        if (found) dm = found;
      }
      if (dm) { pushHist(toIdx(dm[1], dm[2]), targetOf(toIdx(dm[1], dm[2]), dm[3])); return dm; }
    }
  }

  M.threat = 0;
  if (gen >= 0 && M.owner[gen] === 0) {
    for (const e of M.visibleEnemy) {
      const dd = dist(gen, e);
      if (dd <= 6) M.threat = Math.max(M.threat, M.arm[e] + (7 - dd) * 2);
    }
  }

  let bestScore = -1e30, bestMove = null;
  const consider = (s, d, split, score) => {
    const t = targetOf(s, d);
    score += oscPenalty(s, t);
    if (score > bestScore) { bestScore = score; bestMove = { s, d, split }; }
  };

  const reserve = genReserve();

  // G: 守将
  if (gen >= 0 && M.owner[gen] === 0 && M.arm[gen] > reserve) {
    const a = M.arm[gen];
    const gn = []; nb2(gen, gn);
    for (const [t, d] of gn) {
      if (M.terrain[t] === 3) continue;
      const own = M.owner[t] === 0 && M.lastOwn[t] === turn;
      if (own) continue;
      const def = M.arm[t];
      let force = a - 1, split = 0;
      if (a >= 16) { split = 1; force = Math.floor(a / 2); }
      if (force <= def) continue;
      if (split && a - force < reserve) { split = 0; force = a - 1; if (force <= def) continue; }
      let score;
      if (M.enemyGen === t) score = 26000;
      else if (M.owner[t] === 1 && M.lastEnemy[t] === turn) {
        score = 300 + Math.min(200, def * 1.6);
        if (M.terrain[t] === 2) score += 180;
      } else if (M.terrain[t] === 2) score = 260;
      else score = 66;
      if (M.peace) score += turn < 100 ? 24 : -30;
      else score -= 150;
      consider(gen, d, split, score);
    }
  }

  // 价值场
  const castleBudget = turn < 200 ? 30 : turn < 500 ? 45 : 60;
  const V = new Float64Array(M.N).fill(-1e30);
  for (let i = 0; i < M.N; i++) {
    const t = M.terrain[i];
    if (t === 3) continue;
    const own = M.owner[i] === 0 && M.lastOwn[i] === M.turn;
    if (own) continue;
    if (M.owner[i] === 1) {
      if (i === M.enemyGen) V[i] = 26000;
      else V[i] = 380 + Math.min(200, M.arm[i] * 1.5) + (t === 2 ? 150 : 0);
    } else if (t === 2) {
      V[i] = M.arm[i] <= castleBudget ? 380 : 250;
    } else {
      V[i] = 62;
    }
  }
  if (M.enemyGen >= 0 && V[M.enemyGen] < 26000) V[M.enemyGen] = 26000;

  // 非将：邻步占领
  for (const s of big) {
    const a = M.arm[s];
    const sn = []; nb2(s, sn);
    for (const [t, d] of sn) {
      if (M.terrain[t] === 3) continue;
      const own = M.owner[t] === 0 && M.lastOwn[t] === turn;
      if (own) continue;
      const def = M.arm[t];
      const full = a - 1;
      if (full <= def) continue;
      let score;
      if (M.enemyGen === t) score = 26000;
      else if (M.owner[t] === 1 && M.lastEnemy[t] === turn) {
        score = 300 + Math.min(200, def * 1.6);
        if (M.terrain[t] === 2) score += 180;
      } else if (M.terrain[t] === 2) {
        score = 330 + Math.min(60, (full - def) * 0.25);
      } else {
        score = 64;
      }
      // 离家深度控制：和平期不许跑太远
      if (M.peace && dg) {
        const dt = dg[t] >= 0 ? dg[t] : 999;
        if (dt > 5) score -= (dt - 5) * 45;
      }
      consider(s, d, 0, score);
    }
    // 行军（双向授权）
    if (a >= 9) {
      const r = routeToWave(s, V, a - 1);
      if (r && r.score > 30) {
        const stepIdx = targetOf(s, r.dir);
        const ownStep = M.owner[stepIdx] === 0 && M.lastOwn[stepIdx] === turn;
        let allowed = true;
        if (!ownStep && M.arm[stepIdx] >= a) allowed = false;
        if (allowed) {
          let score = r.score - 4 + Math.min(20, a * 0.06);
          if (M.peace && dg) {
            const dt = dg[stepIdx] >= 0 ? dg[stepIdx] : 999;
            if (dt > 6) score -= (dt - 6) * 40;
          }
          consider(s, r.dir, 0, score);
        }
      }
    } else {
      for (const [t, d] of sn) {
        if (M.terrain[t] === 3) continue;
        if (M.owner[t] === 0 && M.lastOwn[t] === turn) continue;
        if (a - 1 <= M.arm[t]) continue;
        let score = 58;
        if (M.peace && dg) {
          const dt = dg[t] >= 0 ? dg[t] : 999;
          if (dt > 5) score -= (dt - 5) * 45;
        }
        consider(s, d, 0, score);
      }
    }
  }

  if (bestMove) {
    const m = mv(bestMove.s, bestMove.d, bestMove.split);
    pushHist(bestMove.s, targetOf(bestMove.s, bestMove.d));
    return m;
  }

  // 兜底：向主城汇
  if (gen >= 0 && dg) {
    let donor = -1, merit = -1e30;
    for (const s of big) {
      if (s === gen || dg[s] <= 0) continue;
      const m = M.arm[s] * 8 - dg[s] * 5;
      if (m > merit) { merit = m; donor = s; }
    }
    if (donor >= 0) {
      let step = -1, bd = dg[donor];
      const dn = []; nb2(donor, dn);
      for (const [y] of dn) {
        if (M.owner[y] === 0 && dg[y] >= 0 && dg[y] < bd) { bd = dg[y]; step = y; }
      }
      if (step >= 0) { const m2 = mv(donor, dirOf(donor, step), 0); pushHist(donor, step); return m2; }
    }
  }
  return [1, 0, 0, 0, 0];
}

module.exports = { reset, act };
