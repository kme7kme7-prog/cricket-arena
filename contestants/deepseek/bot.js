'use strict';
// ============================================================
// 将军棋 AI v24
//
// 引擎机制（逐条核对 training/core/internal.js）：
//  1) 占领守恒：N 兵 → 1 留守 + (N-1) 前进。每占一格永久锁 1 兵。
//  2) 每回合只有 1 个动作；等待 = 浪费该回合产兵。
//  3) 主城/城市每 2 回合 +1；每 50 回合每格 +1（复利）。
//  4) 夺对方主城 = 胜；我方主城被夺 = 负。
//
// 反环设计（前几版反复栽在这里）：
//  己方格之间的推进，一律只用「BFS 步数严格递减」的方向。
//  步数场由「本回合所有可占领源格」出发 BFS 得到（只走己方），
//  因此任何推进都必然让步数至少减 1，不可能 A→B→A。
//  若没有可占领源格（真的被围死），才退到「朝敌方主城」的同类场。
//
// 决策：
//  A. 能夺将 → 夺。
//  B. 有可占领动作 → 选价值最高（大团优先 / 城市优先 / 空间优先）。
//  C. 无占领 → 沿步数场递减推进最大堆。
//  D. 无 → 沿敌方主城步数场递减推进。
//  E. 无 → 等待。
// ============================================================
const DR = [-1, 1, 0, 0];
const DC = [0, 0, -1, 1];
const WAIT = [1, 0, 0, 0, 0];
const INF = 1 << 20;

let M = null;
function reset() { M = null; }

function ensure(H, W) {
  if (M && M.H === H && M.W === W) return M;
  const N = H * W;
  M = {
    H, W, N,
    own: new Uint8Array(N), en: new Uint8Array(N), army: new Int32Array(N),
    city: new Uint8Array(N), gen: new Uint8Array(N), pass: new Uint8Array(N),
    openCnt: new Int16Array(N),
    capStep: new Int32Array(N),      // 到「可占领源格」的步数（只走己方）
    egenStep: new Int32Array(N),
    q: new Int32Array(N + 2),
    myGen: -1, eGen: -1,
  };
  return M;
}

// 标准 BFS：源=0，只沿 pass 传播。dist 先全部置 INF，再写源。
function bfs(S, src, pass, dist) {
  const {N, W, H, q} = S;
  for (let i = 0; i < N; i++) dist[i] = INF;
  let head = 0, tail = 0;
  for (let k = 0; k < src.length; k++) {
    const s = src[k];
    if (s < 0 || s >= N || dist[s] === 0) continue;
    dist[s] = 0; q[tail++] = s;
  }
  while (head < tail) {
    const i = q[head++];
    const r = (i / W) | 0, c = i - r * W;
    const nd = dist[i] + 1;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const j = nr * W + nc;
      if (dist[j] !== INF || !pass[j]) continue;
      dist[j] = nd; q[tail++] = j;
    }
  }
}

function act(o) {
  const A = o.armies;
  if (!A || !A.length || !A[0] || !A[0].length) return WAIT;
  const H = A.length, W = A[0].length, N = H * W;
  const S = ensure(H, W);
  const {own, en, army, city, gen, pass, openCnt, capStep, egenStep} = S;

  S.myGen = -1; S.eGen = -1;
  for (let r = 0, i = 0; r < H; r++) {
    const oR = o.owned_cells[r], eR = o.opponent_cells[r], aR = A[r];
    const mR = o.mountains[r], cR = o.castles[r], gR = o.generals[r], sR = o.structures_in_fog[r];
    for (let c = 0; c < W; c++, i++) {
      const io = oR[c] ? 1 : 0;
      own[i] = io;
      en[i] = eR[c] ? 1 : 0;
      army[i] = aR[c] | 0;
      city[i] = (cR[c] || gR[c]) ? 1 : 0;
      gen[i] = gR[c] ? 1 : 0;
      pass[i] = (mR[c] || (!io && sR[c])) ? 0 : 1;
      if (gR[c]) { if (io) S.myGen = i; else S.eGen = i; }
    }
  }
  const myGen = S.myGen;
  const genArmy = myGen >= 0 ? army[myGen] : 0;

  // ---------- A) 立即夺将 ----------
  {
    let bk = null, bkg = -1;
    for (let i = 0; i < N; i++) {
      if (!own[i] || army[i] < 2) continue;
      const r = (i / W) | 0, c = i - r * W;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (gen[j] && en[j] && army[i] - 1 > army[j]) {
          const g = army[i] - army[j];
          if (g > bkg) { bkg = g; bk = [0, r, c, d, 0]; }
        }
      }
    }
    if (bk) return bk;
  }

  // ---------- 空旷度 ----------
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      let k = 0;
      if (r > 0) { const j = i - W; if (!own[j] && pass[j]) k++; }
      if (r + 1 < H) { const j = i + W; if (!own[j] && pass[j]) k++; }
      if (c > 0) { const j = i - 1; if (!own[j] && pass[j]) k++; }
      if (c + 1 < W) { const j = i + 1; if (!own[j] && pass[j]) k++; }
      openCnt[i] = k;
    }
  }

  // ---------- 步数场 ----------
  const capSrc = [], frontSrcAll = [];
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i]) continue;
      if (openCnt[i] > 0) frontSrcAll.push(i);
      const a = army[i];
      if (a < 2) continue;
      const full = a - 1, half = a >> 1;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j] || own[j]) continue;
        if (full > army[j] || (half > 0 && half > army[j])) { capSrc.push(i); break; }
      }
    }
  }
  // 步数场：源 = 所有前线己方格（自身就能吞邻格，代价 0）。
  // 用可占领源会更紧，但会让「打不下邻居」的格子失去方向而卡死，
  // 这里统一用前线格，配合下面的「原地 1 兵小堆优先合并」规则。
  bfs(S, frontSrcAll, own, capStep);
  bfs(S, (S.eGen >= 0 && !own[S.eGen]) ? [S.eGen] : [], pass, egenStep);

  // ---------- 主城守备 ----------
  let guardWant = 1;
  if (myGen >= 0) {
    const gr = (myGen / W) | 0, gc = myGen - gr * W;
    for (let i = 0; i < N; i++) {
      if (!en[i]) continue;
      const r = (i / W) | 0, c = i - r * W;
      const dd = Math.abs(r - gr) + Math.abs(c - gc);
      if (dd > 5) continue;
      const arrive = army[i] - dd;
      if (arrive >= genArmy) guardWant = Math.max(guardWant, arrive + 2);
    }
  }
  const genKeep = Math.max(1, Math.min(guardWant, Math.max(1, genArmy - 1)));

  // ---------- B) 可占领动作 ----------
  let capBest = null, capScore = -Infinity;
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i]) continue;
      const a = army[i];
      if (a < 2) continue;
      const isGen = i === myGen;
      const keep = isGen ? genKeep : 1;
      const full = a - 1;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j] || own[j]) continue;
        const tA = army[j];
        if (full <= tA) continue;
        if (a - full < keep) continue;
        let v = 120;
        if (gen[j] && en[j]) v = 1e9;
        else if (city[j]) v = en[j] ? 2300 : 3400;
        else if (en[j]) v = 900 + 4 * tA;
        v += openCnt[j] * 170;
        v += Math.min(a, 220) * 3.0;
        if (full - tA <= 1) v -= 200;
        if (isGen) v -= 70;
        if (v > capScore) { capScore = v; capBest = [0, r, c, d, 0]; }
      }
    }
  }
  if (capBest) return capBest;

  // ---------- C) 沿 capStep 递减推进（严格，无环） ----------
  let bBest = null, bScore = -Infinity;
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i]) continue;
      const a = army[i];
      if (a < 2) continue;
      const isGen = i === myGen;
      const keep = isGen ? genKeep : 1;
      if (a - 1 < keep) continue;
      const di = capStep[i];
      if (di === INF) continue;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j] || !own[j]) continue;
        const dj = capStep[j];
        if (dj >= di) continue;                 // 必须严格减少
        let sc = 500 + (di - dj) * 200 + a * 3 + Math.min(army[j], 300) * 3;
        if (dj === 0) sc += 900;
        if (openCnt[j] > 0) sc += 600;
        if (isGen) sc -= 350;
        if (sc > bScore) { bScore = sc; bBest = [0, r, c, d, 0]; }
      }
    }
  }
  if (bBest) return bBest;

  // ---------- D) 朝敌方主城推进（严格） ----------
  let eBest = null, eScore = -Infinity;
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i] || army[i] < 2) continue;
      const isGen = i === myGen;
      const keep = isGen ? genKeep : 1;
      if (army[i] - 1 < keep) continue;
      const di = egenStep[i];
      if (di === INF) continue;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j] || !own[j]) continue;
        if (egenStep[j] >= di) continue;
        const sc = 200 + army[i] * 3;
        if (sc > eScore) { eScore = sc; eBest = [0, r, c, d, 0]; }
      }
    }
  }
  return eBest || WAIT;
}

module.exports = {reset, act};

