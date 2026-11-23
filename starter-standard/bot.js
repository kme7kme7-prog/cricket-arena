'use strict';
// ============================================================
// 将军棋 AI v16
//
// 核心模型（已用引擎核对）：
//   * 占领守恒：N 兵 = 1 留守 + (N-1) 前进 ⇒ 领地规模 ≈ 可动兵力总量
//   * 每回合只能发 1 个动作 ⇒ 每回合不占领就是浪费
//   * 产兵：主城/城市每 2 回合 +1；每 50 回合「每格」+1（复利）
//   * 夺对方主城 = 胜；主城被夺 = 负
//
// 汇流规则（前几版栽在"来回推兵"上）：
//   * 己方格之间的转移必须让 score 严格下降才允许，score =
//     (dGrow, -armyOfNeighbor) 其中 dGrow 是到「最近的可占领格」
//     的距离；对不可达格用 dFront（到己方边境的距离）兜底。
//   * 这样方向场是 DAG，不会出现 A→B→A。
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
    dGrow: new Int32Array(N), dFront: new Int32Array(N),
    dCity: new Int32Array(N), dEgen: new Int32Array(N),
    q: new Int32Array(N + 2),
    myGen: -1, eGen: -1,
  };
  return M;
}

function bfs(S, sources, pass, dist) {
  const {N, W, H, q} = S;
  dist.fill(INF);
  let head = 0, tail = 0;
  for (let k = 0; k < sources.length; k++) {
    const s = sources[k];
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
  const {own, en, army, city, gen, pass, openCnt, dGrow, dFront, dCity, dEgen} = S;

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

  // ---------- 0) 立即夺将 ----------
  for (let i = 0; i < N; i++) {
    if (!own[i] || army[i] < 2) continue;
    const r = (i / W) | 0, c = i - r * W;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const j = nr * W + nc;
      if (gen[j] && en[j] && army[i] - 1 > army[j]) return [0, r, c, d, 0];
    }
  }

  // ---------- 1) 空旷度 ----------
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

  // ---------- 2) 距离场 ----------
  const growSrc = [], frontSrc = [], citySrc = [], egenSrc = [];
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i]) continue;
      if (openCnt[i] > 0) frontSrc.push(i);
      const a = army[i];
      if (a < 2) continue;
      const full = a - 1, half = a >> 1;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j] || own[j]) continue;
        if (full > army[j] || (half > 0 && half > army[j])) { growSrc.push(i); break; }
      }
    }
  }
  for (let i = 0; i < N; i++) {
    if (!pass[i] || own[i]) continue;
    if (city[i]) citySrc.push(i);
  }
  if (S.eGen >= 0 && !own[S.eGen]) egenSrc.push(S.eGen);

  bfs(S, growSrc, own, dGrow);
  bfs(S, frontSrc, own, dFront);
  bfs(S, citySrc, pass, dCity);
  bfs(S, egenSrc, pass, dEgen);

  // ---------- 3) 主城守备 ----------
  let guard = 1;
  if (myGen >= 0) {
    const gr = (myGen / W) | 0, gc = myGen - gr * W;
    let need = 1;
    for (let i = 0; i < N; i++) {
      if (!en[i]) continue;
      const r = (i / W) | 0, c = i - r * W;
      const dd = Math.abs(r - gr) + Math.abs(c - gc);
      if (dd > 7) continue;
      const arrive = army[i] - dd;
      if (arrive >= 0 && arrive + 2 > need) need = arrive + 2;
    }
    guard = Math.min(need, 200);
  }

  // ---------- 4) 打分 ----------
  // 排序键：先 dGrow（不可达则用 dFront+大偏移），再要求严格下降
  const keyOf = (idx) => dGrow[idx] < INF ? dGrow[idx] : (1e6 + dFront[idx]);

  let best = null, bestScore = -Infinity;
  let bestXfer = null, bestXferScore = -Infinity;

  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i]) continue;
      const a = army[i];
      if (a < 2) continue;
      const isGen = i === myGen;
      const full = a - 1, half = a >> 1;
      const keepGen = isGen ? guard : 1;
      const ki = keyOf(i);

      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j]) continue;

        if (own[j]) {
          const kj = keyOf(j);
          if (kj >= ki) continue;
          if (a - full < keepGen) continue;
          let bonus = 0;
          if (dCity[j] < dCity[i]) bonus += Math.min(400, (dCity[i] - dCity[j]) * 90);
          if (dEgen[j] < dEgen[i]) bonus += Math.min(700, (dEgen[i] - dEgen[j]) * 140);
          let sc = 300 + bonus + Math.min(a, 200) * 1.2;
          if (isGen) sc -= 350;
          if (sc > bestXferScore) { bestXferScore = sc; bestXfer = [0, r, c, d, 0]; }
        } else {
          const tA = army[j];
          if (!(full > tA || (half > 0 && half > tA))) continue;

          let base = 1000 + openCnt[j] * 100;
          if (city[j]) base += 3200;
          if (en[j]) base += 900;
          if (en[j] && gen[j]) base += 1e9;
          if (dCity[j] < INF) base += Math.max(0, 50 - dCity[j]) * 8;
          if (dEgen[j] < INF) base += Math.max(0, 50 - dEgen[j]) * 12;

          if (full > tA && a - full >= keepGen) {
            const sc = base + Math.min(full - tA, 90) * 9;
            if (sc > bestScore) { bestScore = sc; best = [0, r, c, d, 0]; }
          }
          if (half > 0 && half > tA && a - half >= keepGen) {
            const sc = base - 300 + Math.min(half - tA, 90) * 7;
            if (sc > bestScore) { bestScore = sc; best = [0, r, c, d, 1]; }
          }
        }
      }
    }
  }
  if (best) return best;
  if (bestXfer) return bestXfer;

  // ---------- 5) 兜底 ----------
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i] || army[i] < 2) continue;
      const a = army[i], isGen = i === myGen;
      if (isGen && a - 1 < guard) continue;
      const ki = keyOf(i);
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j]) continue;
        if (own[j] && keyOf(j) >= ki) continue;
        return [0, r, c, d, 0];
      }
    }
  }
  return WAIT;
}

module.exports = {reset, act};
