'use strict';
// duel-supply-3.1.0 · swe2-flash
// final: supply-aware expansion + city/general priority + pull-proportional
// repositioning + leftover-aware split + endgame decapitation hunt.
// Modern 2D protocol: act(obs) -> [pass,row,col,direction,split].

const DR = [-1, 1, 0, 0];
const DC = [0, 0, -1, 1];

let mem = null;
function reset() { mem = null; }

function act(obs) {
  const H = obs.armies.length, W = obs.armies[0].length, N = H * W;
  const me = obs.player, foe = 1 - me, t = obs.timestep | 0;

  const army = new Int32Array(N);
  const own = new Uint8Array(N), isFoe = new Uint8Array(N), isNeut = new Uint8Array(N);
  const isMt = new Uint8Array(N), isFog = new Uint8Array(N), isCastle = new Uint8Array(N);
  const isGen = new Uint8Array(N), isSup = new Uint8Array(N), isSFog = new Uint8Array(N);
  for (let r = 0; r < H; r++) {
    const ar = obs.armies[r], oc = obs.owned_cells[r], op = obs.opponent_cells[r],
      nu = obs.neutral_cells[r], mo = obs.mountains[r], fo = obs.fog_cells[r],
      ca = obs.castles[r], ge = obs.generals[r], sf = obs.structures_in_fog[r],
      sp = obs.supplied_own_cells ? obs.supplied_own_cells[r] : null;
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      army[i] = ar[c];
      own[i] = oc[c] ? 1 : 0; isFoe[i] = op[c] ? 1 : 0; isNeut[i] = nu[c] ? 1 : 0;
      isMt[i] = mo[c] ? 1 : 0; isFog[i] = fo[c] ? 1 : 0; isCastle[i] = ca[c] ? 1 : 0;
      isGen[i] = ge[c] ? 1 : 0; isSFog[i] = sf[c] ? 1 : 0;
      isSup[i] = (sp && sp[c]) ? 1 : 0;
    }
  }

  if (!mem || mem.N !== N || t === 0) mem = { N, km: new Uint8Array(N), epos: -1 };
  for (let i = 0; i < N; i++) if (isMt[i]) mem.km[i] = 1;

  let myGen = -1, foeGen = -1;
  for (let i = 0; i < N; i++) {
    if (own[i] && isGen[i]) myGen = i;
    if (isFoe[i] && isGen[i]) foeGen = i;
  }
  if (myGen < 0) return [1, 0, 0, 0, 0];
  if (foeGen >= 0) mem.epos = foeGen;
  const huntT = mem.epos >= 0;

  const passable = i => !isMt[i] && !isSFog[i] && !mem.km[i];
  const inb = (r, c) => r >= 0 && r < H && c >= 0 && c < W;
  const rc = i => [(i / W) | 0, i % W];
  function* neigh(i) {
    const r = (i / W) | 0, c = i % W;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (inb(nr, nc)) yield [nr * W + nc, d];
    }
  }

  const dist = new Int16Array(N), par = new Int32Array(N), qq = new Int32Array(N);
  function bfs(src) {
    dist.fill(-1); par.fill(-1);
    let qh = 0, qt = 0;
    dist[src] = 0; qq[qt++] = src;
    while (qh < qt) {
      const u = qq[qh++];
      const r = (u / W) | 0, c = u % W;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (!inb(nr, nc)) continue;
        const v = nr * W + nc;
        if (dist[v] >= 0 || !passable(v)) continue;
        dist[v] = dist[u] + 1; par[v] = u; qq[qt++] = v;
      }
    }
  }
  function firstDir(src, target) {
    let cur = target;
    while (par[cur] !== src) {
      if (par[cur] < 0) return -1;
      cur = par[cur];
    }
    const sr = (src / W) | 0, sc = src % W;
    const cr = (cur / W) | 0, cc = cur % W;
    for (let d = 0; d < 4; d++) if (DR[d] === cr - sr && DC[d] === cc - sc) return d;
    return -1;
  }
  const blocked = j => isMt[j] || isSFog[j] || mem.km[j];
  function toMoveOf(A, split) { return split ? ((A / 2) | 0) : A - 1; }

  // ---------- DEFENSE ----------
  {
    const gr = (myGen / W) | 0, gc = myGen % W;
    let adjThreat = 0, adjCell = -1;
    const myAdj = [];
    for (let i = 0; i < N; i++) {
      if (!isFoe[i] || !army[i]) continue;
      const r = (i / W) | 0, c = i % W;
      const cheb = Math.max(Math.abs(r - gr), Math.abs(c - gc));
      if (cheb <= 1 && army[i] > adjThreat) { adjThreat = army[i]; adjCell = i; }
    }
    for (const [j] of neigh(myGen)) if (own[j] && army[j] > 1) myAdj.push(j);

    const g = army[myGen];
    let bestS = -1, bestSA = 0;
    for (const s of myAdj) if (army[s] > bestSA) { bestSA = army[s]; bestS = s; }
    const add = bestS >= 0 ? bestSA - 1 : 0;

    if (adjCell >= 0) {
      const enemyToMove = adjThreat - 1;
      if (enemyToMove > g || enemyToMove > g + add) {
        let counter = -1, counterA = 0;
        for (const s of myAdj) {
          if (s === myGen) continue;
          for (const [j2] of neigh(s)) {
            if (j2 === adjCell && army[s] - 1 > army[adjCell] && army[s] > counterA) {
              counter = s; counterA = army[s];
            }
          }
        }
        if (counter >= 0) {
          const [cr, cc] = rc(counter);
          for (const [j2, d2] of neigh(counter)) if (j2 === adjCell) return [0, cr, cc, d2, 0];
        }
        if (bestS >= 0 && bestS !== myGen) {
          const [br, bc] = rc(bestS);
          for (const [j2, d2] of neigh(bestS)) if (j2 === myGen) return [0, br, bc, d2, 0];
        }
      }
    }
  }

  // ---------- WIN CHECK ----------
  if (foeGen >= 0) {
    for (let s = 0; s < N; s++) {
      if (!own[s] || army[s] <= 1) continue;
      for (const [j, d] of neigh(s)) {
        if (j === foeGen && toMoveOf(army[s], 0) > army[j]) {
          const [r, c] = rc(s);
          return [0, r, c, d, 0];
        }
      }
    }
  }

  // ---------- MAIN ----------
  const endgame = t >= 850;
  const huntMode = endgame && huntT;
  const score = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if ((isGen[i] && isFoe[i]) || (i === mem.epos && i !== foeGen))
      score[i] = huntMode ? 2e6 : (huntT ? 60000 : 5000);
    else if (i === myGen) score[i] = t < 1000 ? 480 : 0; // mild feed pull on the general
    else if (isCastle[i] && isNeut[i]) score[i] = endgame ? 1600 : 1100;
    else if (isCastle[i] && isFoe[i]) score[i] = endgame ? 1300 : 950;
    else if (isFoe[i]) score[i] = endgame ? 900 : 340;
    else if (isNeut[i] && !isCastle[i]) score[i] = endgame ? 320 : 90;
    else if (isFog[i]) score[i] = 30;
    else if (isSFog[i]) score[i] = 140;
    else score[i] = 0;
  }

  // general is a gated accumulator during growth: once it holds a real
  // garrison it stops being a routine move source and grows via income +
  // being a merge target, so it survives to a decisive army count.
  const genHold = army[myGen] >= 30;
  const srcs = [];
  for (let i = 0; i < N; i++) {
    if (!own[i] || army[i] <= 1) continue;
    if (i === myGen && genHold) continue;
    srcs.push(i);
  }
  srcs.sort((a, b) => army[b] - army[a]);
  const K = Math.min(srcs.length, 26);

  function evalMove(s, j, split, pullVal) {
    const A = army[s];
    const T = toMoveOf(A, split);
    const left = A - T;
    const prodSrc = (s === myGen) || (isCastle[s] && own[s]);
    let lv = left * (prodSrc ? 1.0 : 0.4);
    if (own[j]) {
      let v = 40 + (pullVal || 0) * 0.7 + lv;
      if (isSup[j]) v += 25; else v -= 70;
      if (s === myGen) v -= (split ? 30 : 150);
      if (isCastle[j] || isGen[j]) v += 15;
      if (army[j] > 1) v += Math.min(50, army[j] * 0.6);
      if (j === myGen) v += 110; // feed the general accumulator
      return v;
    }
    const D = army[j];
    if (T > D) {
      let v;
      if (isGen[j] && isFoe[j]) v = 1e7;
      else if (isCastle[j] && isNeut[j]) v = 95000 - D * 80;
      else if (isCastle[j] && isFoe[j]) v = 65000 - D * 60;
      else if (isFoe[j]) v = 22000 - D * 25;
      else v = 7000 - D * 5;
      return v + lv;
    }
    return -60000 - T * 40 + lv;
  }

  let best = null;
  function consider(s, j, d, split, pullVal) {
    const v = evalMove(s, j, split, pullVal);
    if (!best || v > best.v) best = { v, s, j, d, split };
  }

  // (a) adjacent concrete moves
  for (let si = 0; si < K; si++) {
    const s = srcs[si];
    const [sr, sc] = rc(s);
    for (let d = 0; d < 4; d++) {
      const nr = sr + DR[d], nc = sc + DC[d];
      if (!inb(nr, nc)) continue;
      const j = nr * W + nc;
      if (blocked(j)) continue;
      consider(s, j, d, 0, 0);
      if (army[s] >= 8) consider(s, j, d, 1, 0);
    }
  }

  // (b) strategic pull
  for (let si = 0; si < K; si++) {
    const s = srcs[si];
    bfs(s);
    let tgt = -1, tg = 0;
    for (let i = 0; i < N; i++) {
      if (dist[i] <= 0 || score[i] <= 0) continue;
      const g = score[i] / (dist[i] + 1);
      if (g > tg) { tg = g; tgt = i; }
    }
    if (tgt < 0) continue;
    const d = firstDir(s, tgt);
    if (d < 0) continue;
    const [sr, sc] = rc(s);
    const j = (sr + DR[d]) * W + (sc + DC[d]);
    if (j < 0 || j >= N || blocked(j)) continue;
    const pullVal = score[tgt] / (dist[tgt] + 1);
    consider(s, j, d, 0, pullVal);
    if (army[s] >= 8) consider(s, j, d, 1, pullVal);
  }

  if (best && best.v > 0) {
    const [r, c] = rc(best.s);
    return [0, r, c, best.d, best.split];
  }
  return [1, 0, 0, 0, 0];
}

module.exports = { act, reset };
