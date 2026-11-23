'use strict';
// ============================================================
// 将军棋 AI v25
//
// 引擎机制（逐条核对 training/core/internal.js）：
//  1) 占领守恒：N 兵 → 1 留守 + (N-1) 前进。每占一格永久锁 1 兵，
//     所以把兵摊成 1 兵格子 = 把可动兵力锁死。要集中成「军团」。
//  2) 每回合只有 1 个动作；不推进 = 丢掉该回合产兵。
//  3) 主城/城市每 2 回合 +1；每 50 回合每格 +1（复利）。
//  4) 夺对方主城 = 胜；我方主城被夺 = 负。
//
// 反死锁设计（前几版连续栽在「两格互相推兵」）：
//  · 进攻/扩张永远优先；只有完全没有扩张机会时才考虑内部调动。
//  · 内部调动使用「全局曼哈顿距离场」growD（到最近未占可通行格），
//    它不依赖连通性裁剪，因此不会出现整片 INF 而失去方向。
//  · 调动必须严格降低 growD，天然无环。
//  · 最后一层兜底：朝敌方主城的曼哈顿距离严格递减，也无环。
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
    growD: new Int32Array(N), egenD: new Int32Array(N),
    myGen: -1, eGen: -1,
  };
  return M;
}

function act(o) {
  const A = o.armies;
  if (!A || !A.length || !A[0] || !A[0].length) return WAIT;
  const H = A.length, W = A[0].length, N = H * W;
  const S = ensure(H, W);
  const {own, en, army, city, gen, pass, openCnt, growD, egenD} = S;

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

  // ---------- 全局曼哈顿距离场（无连通性依赖 ⇒ 不会整片 INF） ----------
  // growD[i] = min over 未占且可通行 j of (|dr|+|dc|)
  // 用多源 BFS（4 邻、代价 1，等于曼哈顿，但会绕过山）
  {
    for (let i = 0; i < N; i++) growD[i] = INF;
    const q = new Int32Array(N + 2);
    let head = 0, tail = 0;
    for (let i = 0; i < N; i++) {
      if (!pass[i] || own[i]) continue;
      growD[i] = 0; q[tail++] = i;
    }
    while (head < tail) {
      const i = q[head++];
      const r = (i / W) | 0, c = i - r * W;
      const nd = growD[i] + 1;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (growD[j] !== INF || !pass[j]) continue;
        growD[j] = nd; q[tail++] = j;
      }
    }
  }
  // 敌方主城距离（同样用 BFS，若未知则全 INF）
  {
    for (let i = 0; i < N; i++) egenD[i] = INF;
    if (S.eGen >= 0) {
      const q = new Int32Array(N + 2);
      let head = 0, tail = 0;
      egenD[S.eGen] = 0; q[tail++] = S.eGen;
      while (head < tail) {
        const i = q[head++];
        const r = (i / W) | 0, c = i - r * W;
        const nd = egenD[i] + 1;
        for (let d = 0; d < 4; d++) {
          const nr = r + DR[d], nc = c + DC[d];
          if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
          const j = nr * W + nc;
          if (egenD[j] <= nd || !pass[j]) continue;
          egenD[j] = nd; q[tail++] = j;
        }
      }
    }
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

  // ---------- B) 扩张：只要有一格能占，就必须占 ----------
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

  // ---------- C) 无扩张机会：分两步，先「合兵」再「推进」 ----------
  // C1. 合兵：把兵并入邻格里兵力更大的己方堆，同时不远离边境。
  //     这是解决「小区域里两格互相推」的关键 —— 兵要汇成一团，
  //     而不是在等距格之间来回横跳。
  let mBest = null, mScore = -Infinity;
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i]) continue;
      const a = army[i];
      if (a < 2) continue;
      const isGen = i === myGen;
      const keep = isGen ? genKeep : 1;
      if (a - 1 < keep) continue;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j] || !own[j]) continue;
        // 只有当这一堆在自己位置「动不了任何东西」时才考虑并入邻堆：
        //   · 邻格是己方，且兵力 >= 本堆（并过去能凑成一团）
        //   · 邻格不更远离最近空地（growD 不变大）
        //   · 本堆原本无法吞掉任何非己方邻格（确实被困）
        // 否则保持原位蓄力，不要打乱正常扩张节奏。
        if (army[j] < a) continue;
        if (growD[j] > growD[i]) continue;
        let canEatHere = 0;
        for (let dd = 0; dd < 4; dd++) {
          const ar2 = r + DR[dd], ac2 = c + DC[dd];
          if (ar2 < 0 || ar2 >= H || ac2 < 0 || ac2 >= W) continue;
          const aj = ar2 * W + ac2;
          if (!pass[aj] || own[aj]) continue;
          if (a - 1 > army[aj]) { canEatHere = 1; break; }
        }
        if (canEatHere) continue;
        let sc = 800 + army[j] * 6 + a * 2;
        if (growD[j] < growD[i]) sc += 300;
        if (isGen) sc -= 300;
        if (sc > mScore) { mScore = sc; mBest = [0, r, c, d, 0]; }
      }
    }
  }
  if (mBest) return mBest;

  // C2. 推进：朝 growD 严格更小的方向，优先把最大堆推向边境。
  let bBest = null, bScore = -Infinity;
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i]) continue;
      const a = army[i];
      if (a < 2) continue;
      const isGen = i === myGen;
      const keep = isGen ? genKeep : 1;
      if (a - 1 < keep) continue;
      const di = growD[i];
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j] || !own[j]) continue;
        if (growD[j] >= di) continue;
        let sc = 500 + a * 3 + Math.min(army[j], 300) * 3;
        if (openCnt[j] > 0) sc += 600;
        if (isGen) sc -= 350;
        if (sc > bScore) { bScore = sc; bBest = [0, r, c, d, 0]; }
      }
    }
  }
  if (bBest) return bBest;

  // ---------- D) 朝敌方主城推进 ----------
  let eBest = null, eScore = -Infinity;
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!own[i] || army[i] < 2) continue;
      const isGen = i === myGen;
      const keep = isGen ? genKeep : 1;
      if (army[i] - 1 < keep) continue;
      const di = egenD[i];
      if (di === INF) continue;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (!pass[j] || !own[j]) continue;
        if (egenD[j] >= di) continue;
        const sc = 200 + army[i] * 3;
        if (sc > eScore) { eScore = sc; eBest = [0, r, c, d, 0]; }
      }
    }
  }
  return eBest || WAIT;
}

module.exports = {reset, act};


