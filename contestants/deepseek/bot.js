'use strict';
// ============================================================
// 将军棋 AI v22
//
// 引擎机制（逐条核对 training/core/internal.js）：
//
// 1) 占领守恒
//      N 兵 → 1 留原地 + (N-1) 前进。总量不变。
//    ⇒ 每占一格就永久锁 1 兵当门闩。把兵摊成一片 1 兵格子 =
//      把可动兵力全部锁死。这是本游戏最重要的经济事实。
//
// 2) 一个堆每回合只能往一个方向出击一次，最多吃掉 4 个邻居中的 1 个。
//    所以「大堆」的价值 = 它能一次吞下高价值目标（城市），而不是
//    只能一格一格地啃平原。
//
// 3) 产兵：主城/城市每 2 回合 +1；每 50 回合每格 +1（复利）。
//    复利只对已有的格子生效 ⇒ 早期占的格子会越滚越值钱。
//
// 4) 夺对方主城 = 胜；我方主城被夺 = 负。
//
// 结论 —— 正确打法：
//   · 保留 1~2 个「主军团」，不断吸收后方产兵（合并，不摊开）；
//   · 主军团去打城市 / 敌方格 / 关键走廊，一次一个高价值目标；
//   · 只在前线空间足够时用主军团顺路吞平原，别为了占而占；
//   · 后方零散小堆一律往主军团方向合并（不是原地摊开）。
// ============================================================
const DR = [-1, 1, 0, 0];
const DC = [0, 0, -1, 1];
const WAIT = [1, 0, 0, 0, 0];
const INF = 1 << 20;

// 价值权重
const V_PLAIN = 40;
const V_CITY = 2600;
const V_ECITY = 1500;
const V_ENEMY = 700;
const V_GEN = 1e9;
const LOCK_COST = 55;        // 占一格（留 1 兵当门闩）的机会成本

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
    val: new Float64Array(N),
    distVal: new Float64Array(N),    // 到高价值目标的加权距离（Dijkstra）
    frontDist: new Int32Array(N),
    q: new Int32Array(N + 2),
    heapI: new Int32Array(N * 8 + 16), heapV: new Float64Array(N * 8 + 16), heapN: 0,
    myGen: -1, eGen: -1,
  };
  return M;
}

function hPush(S, i, v) {
  let n = S.heapN++;
  S.heapI[n] = i; S.heapV[n] = v;
  while (n > 0) {
    const up = (n - 1) >> 1;
    if (S.heapV[up] <= S.heapV[n]) break;
    const ti = S.heapI[up], tv = S.heapV[up];
    S.heapI[up] = S.heapI[n]; S.heapV[up] = S.heapV[n];
    S.heapI[n] = ti; S.heapV[n] = tv;
    n = up;
  }
}
function hPop(S) {
  const topI = S.heapI[0], topV = S.heapV[0];
  let n = --S.heapN;
  S.heapI[0] = S.heapI[n]; S.heapV[0] = S.heapV[n];
  let i = 0;
  for (;;) {
    const l = 2 * i + 1, r = l + 1;
    let m = i;
    if (l < n && S.heapV[l] < S.heapV[m]) m = l;
    if (r < n && S.heapV[r] < S.heapV[m]) m = r;
    if (m === i) break;
    const ti = S.heapI[m], tv = S.heapV[m];
    S.heapI[m] = S.heapI[i]; S.heapV[m] = S.heapV[i];
    S.heapI[i] = ti; S.heapV[i] = tv;
    i = m;
  }
  return [topI, topV];
}

function bfs(S, src, pass, dist) {
  const {N, W, H, q} = S;
  dist.fill(INF);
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
      if (dist[j] <= nd || !pass[j]) continue;
      dist[j] = nd; q[tail++] = j;
    }
  }
}

function act(o) {
  const A = o.armies;
  if (!A || !A.length || !A[0] || !A[0].length) return WAIT;
  const H = A.length, W = A[0].length, N = H * W;
  const S = ensure(H, W);
  const {own, en, army, city, gen, pass, openCnt, val, distVal, frontDist} = S;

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

  // ---------- 空旷度 + 目标价值 ----------
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      let k = 0;
      if (r > 0) { const j = i - W; if (!own[j] && pass[j]) k++; }
      if (r + 1 < H) { const j = i + W; if (!own[j] && pass[j]) k++; }
      if (c > 0) { const j = i - 1; if (!own[j] && pass[j]) k++; }
      if (c + 1 < W) { const j = i + 1; if (!own[j] && pass[j]) k++; }
      openCnt[i] = k;

      if (own[i] || !pass[i]) { val[i] = 0; continue; }
      let v = V_PLAIN;
      if (gen[i] && en[i]) v = V_GEN;
      else if (city[i]) v = en[i] ? V_ECITY : V_CITY;
      else if (en[i]) v = V_ENEMY + 3 * army[i];
      // 空旷度加成：通向大空间的格子（走廊）更值钱
      v += k * 12;
      val[i] = v;
    }
  }

  // ---------- 加权距离场（到高价值目标） ----------
  // distVal[x] = 从 x 出发沿最短路走到某个目标时的 "价值/距离" 折算值
  // 简化：多源 Dijkstra，源=目标，边权 1，初始 score = -val
  distVal.fill(Infinity);
  S.heapN = 0;
  for (let i = 0; i < N; i++) {
    if (own[i] || !pass[i] || val[i] <= 0) continue;
    const sc = -val[i];
    distVal[i] = sc;
    hPush(S, i, sc);
  }
  if (S.eGen >= 0 && pass[S.eGen] && !own[S.eGen] && distVal[S.eGen] > -V_GEN) {
    distVal[S.eGen] = -V_GEN; hPush(S, S.eGen, -V_GEN);
  }
  while (S.heapN > 0) {
    const [i, v] = hPop(S);
    if (v > distVal[i] + 1e-9) continue;
    const r = (i / W) | 0, c = i - r * W;
    const nv = v + 100;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const j = nr * W + nc;
      if (!pass[j] || nv >= distVal[j]) continue;
      distVal[j] = nv; hPush(S, j, nv);
    }
  }

  // ---------- 到未占格的距离（兜底场） ----------
  {
    const src = [];
    for (let i = 0; i < N; i++) if (own[i] && openCnt[i] > 0) src.push(i);
    bfs(S, src, own, frontDist);
  }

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

  // ---------- B) 出击：城市/敌方格优先，且必须由「够大」的堆执行 ----------
  let capBest = null, capScore = -Infinity;
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i]) continue;
      const a = army[i];
      if (a < 2) continue;
      const isGen = i === myGen;
      const keep = isGen ? genKeep : 1;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j] || own[j]) continue;
        const tA = army[j];
        const full = a - 1;
        if (full <= tA) continue;
        if (a - full < keep) continue;

        // 这一格的净收益：目标价值 − 锁一兵的成本
        const net = val[j] - LOCK_COST;
        // 用大堆打才划算：剩余可动兵力越多越好
        const remaining = full - tA;
        let sc = net + Math.min(remaining, 150) * 1.6;
        if (remaining < 2) sc -= 60;               // 打完就只剩 1 兵，等于锁死
        if (isGen) sc -= 40;
        if (sc > capScore) { capScore = sc; capBest = [0, r, c, d, 0]; }
      }
    }
  }

  // 只有在「净收益为正」时才主动出击，否则优先合并攒军团
  if (capBest && capScore > 0) return capBest;

  // ---------- C) 合并 / 推进 ----------
  let mBest = null, mScore = -Infinity;
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i]) continue;
      const a = army[i];
      if (a < 2) continue;
      const isGen = i === myGen;
      const keep = isGen ? genKeep : 1;
      if (a - 1 < keep) continue;
      const vi = distVal[i];
      if (!isFinite(vi)) continue;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j] || !own[j]) continue;
        if (!(distVal[j] < vi - 1e-6)) continue;
        // 合并：把兵送进更大的堆，或送向更靠近目标的前线
        let sc = 300 + (vi - distVal[j]) * 1.2 + a * 2.5 + Math.min(army[j], 300) * 2.5;
        if (openCnt[j] > 0) sc += 500;
        if (isGen) sc -= 400;
        if (sc > mScore) { mScore = sc; mBest = [0, r, c, d, 0]; }
      }
    }
  }
  if (mBest) return mBest;

  // ---------- D) 兜底：朝任意可扩张方向 ----------
  let fBest = null, fScore = -Infinity;
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i] || army[i] < 2) continue;
      const isGen = i === myGen;
      const keep = isGen ? genKeep : 1;
      if (army[i] - 1 < keep) continue;
      const di = frontDist[i];
      if (di === INF) continue;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j]) continue;
        if (own[j] && frontDist[j] >= di) continue;
        const sc = 200 + army[i] * 2;
        if (sc > fScore) { fScore = sc; fBest = [0, r, c, d, 0]; }
      }
    }
  }
  return fBest || WAIT;
}

module.exports = {reset, act};
