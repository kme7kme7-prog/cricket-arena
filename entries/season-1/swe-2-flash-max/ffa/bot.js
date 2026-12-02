'use strict';
// swe2-flash — ffa-standard-2.0.0 heuristic bot (v1).
// FFA: 4 seats, fixed home-city generals, decapitation inheritance (capture a
// general cell -> half the victim's empire transfers). Core = duel-proven
// expansion/city/defense engine adapted to owners[] per-seat tracking +
// multi-target general hunting.
const DIRS = [[-1, 0, 0], [1, 0, 1], [0, -1, 2], [0, 1, 3]];
const FAR = 30000;

let mem = null;
function reset() { mem = null; }

function act(v) {
  const H = v.armies.length, W = v.armies[0].length, N = H * W;
  const t = v.timestep | 0;
  const me = v.player | 0;
  if (!mem || mem.N !== N) mem = {N, t: -1, cities: {}, eGen: {}};
  mem.t = t;

  const A = new Int32Array(N), own = new Uint8Array(N), opp = new Uint8Array(N),
    seat = new Int8Array(N).fill(-9), neu = new Uint8Array(N), mnt = new Uint8Array(N),
    fog = new Uint8Array(N), stf = new Uint8Array(N), cas = new Uint8Array(N),
    gen = new Uint8Array(N), vis = new Uint8Array(N);
  let gi = -1, ownCities = 0;
  for (let r = 0; r < H; r++) {
    const ar = v.armies[r], ow = v.owned_cells[r], op = v.opponent_cells[r],
      ne = v.neutral_cells[r], mt = v.mountains[r], fg = v.fog_cells[r],
      sf = v.structures_in_fog[r], ca = v.castles[r], ge = v.generals[r],
      vi = v.visible_cells[r], ow2 = v.owners[r];
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      A[i] = ar[c]; own[i] = ow[c] ? 1 : 0; opp[i] = op[c] ? 1 : 0;
      neu[i] = ne[c] ? 1 : 0; mnt[i] = mt[c] ? 1 : 0; fog[i] = fg[c] ? 1 : 0;
      stf[i] = sf[c] ? 1 : 0; cas[i] = ca[c] ? 1 : 0; gen[i] = ge[c] ? 1 : 0;
      vis[i] = vi[c] ? 1 : 0; seat[i] = ow2[c];
      if (gen[i] && own[i]) gi = i;
      if (own[i] && cas[i] && !gen[i]) ownCities++;
    }
  }

  // remember neutral city positions + garrison; track seen enemy home cities per seat
  for (let i = 0; i < N; i++) {
    if (neu[i] && cas[i]) mem.cities[i] = A[i];
    else if (vis[i] && mem.cities[i] !== undefined) delete mem.cities[i];
    if (gen[i] && opp[i] && seat[i] >= 0) mem.eGen[seat[i]] = {i, a: A[i], t};
  }

  const nb = (i, d) => {
    const r = (i / W) | 0, c = i % W, nr = r + DIRS[d][0], nc = c + DIRS[d][1];
    return (nr < 0 || nr >= H || nc < 0 || nc >= W) ? -1 : nr * W + nc;
  };

  // ---------- TACTICAL ----------
  // 1) instant decapitation: capture an enemy general cell this turn
  let killMove = null;
  for (let s = 0; s < N; s++) {
    if (!own[s] || A[s] < 2) continue;
    for (let d = 0; d < 4; d++) {
      const j = nb(s, d);
      if (j < 0 || !gen[j] || !opp[j]) continue;
      if (A[s] - 1 > A[j] && (!killMove || A[s] > killMove.army)) killMove = {s, d, army: A[s]};
    }
  }

  // 2) defend own home city: intercept adjacent enemy threat + reinforce
  let threatE = 0, threatCell = -1;
  if (gi >= 0) {
    for (let d = 0; d < 4; d++) {
      const j = nb(gi, d);
      if (j >= 0 && opp[j] && A[j] >= 2 && A[j] - 1 > threatE) { threatE = A[j] - 1; threatCell = j; }
    }
  }
  const lethal = gi >= 0 && threatE > A[gi];
  if (killMove && (!lethal || killMove.army > threatE + 2)) {
    return [0, (killMove.s / W) | 0, killMove.s % W, killMove.d, 0];
  }

  if (lethal && gi >= 0) {
    let intercept = null;
    if (threatCell >= 0) {
      for (let s = 0; s < N; s++) {
        if (!own[s] || A[s] < 2) continue;
        for (let d = 0; d < 4; d++) {
          if (nb(s, d) !== threatCell) continue;
          if (A[s] - 1 > A[threatCell] && (!intercept || A[s] > intercept.army))
            intercept = {s, d, army: A[s]};
        }
      }
    }
    let second = 0;
    for (let d = 0; d < 4; d++) {
      const j = nb(gi, d);
      if (j >= 0 && opp[j] && j !== threatCell && A[j] - 1 > second) second = A[j] - 1;
    }
    if (intercept && second <= A[gi]) {
      return [0, (intercept.s / W) | 0, intercept.s % W, intercept.d, 0];
    }
    let reinf = null, dirTo = -1;
    for (let d = 0; d < 4; d++) {
      const j = nb(gi, d);
      if (j >= 0 && own[j] && A[j] >= 2 && (!reinf || A[j] > reinf.army)) {
        reinf = {i: j, army: A[j]};
        for (let dd = 0; dd < 4; dd++) if (nb(j, dd) === gi) dirTo = dd;
      }
    }
    if (reinf && dirTo >= 0) return [0, (reinf.i / W) | 0, reinf.i % W, dirTo, 0];
    if (intercept) return [0, (intercept.s / W) | 0, intercept.s % W, intercept.d, 0];
  }

  // proactive bleed management near own general
  if (gi >= 0 && threatE > 0 && A[gi] - threatE < 14) {
    let intercept = null;
    for (let s = 0; s < N; s++) {
      if (!own[s] || A[s] < 2) continue;
      for (let d = 0; d < 4; d++) {
        const j = nb(s, d);
        if (j >= 0 && opp[j] && j === threatCell && A[s] - 1 > A[j] && (!intercept || A[s] > intercept.army))
          intercept = {s, d, army: A[s]};
      }
    }
    if (intercept) return [0, (intercept.s / W) | 0, intercept.s % W, intercept.d, 0];
    let reinf = null, dirTo = -1;
    for (let d = 0; d < 4; d++) {
      const j = nb(gi, d);
      if (j >= 0 && own[j] && A[j] >= 2 && (!reinf || A[j] > reinf.army)) {
        reinf = {i: j, army: A[j]};
        for (let dd = 0; dd < 4; dd++) if (nb(j, dd) === gi) dirTo = dd;
      }
    }
    if (reinf && dirTo >= 0) return [0, (reinf.i / W) | 0, reinf.i % W, dirTo, 0];
  }

  // ---------- strategic: value-density target pathfinding ----------
  // Each candidate stack BFS-paths toward the best reachable valuable cell
  // (value / distance). Fog cells are worth pushing into to reveal neutrals.
  // Producers (general + owned cities) keep half as garrison via split=1;
  // field stacks commit the full army (split=0) like the proven expanders.
  let enemyNearGen = false, enemyClose = false;
  if (gi >= 0) {
    const gr = (gi / W) | 0, gc = gi % W;
    for (let i = 0; i < N && !(enemyNearGen && enemyClose); i++) {
      if (!opp[i]) continue;
      const r = (i / W) | 0, c = i % W;
      const md = Math.abs(r - gr) + Math.abs(c - gc);
      if (md <= 5) enemyNearGen = true;
      if (md <= 3) enemyClose = true;
    }
  }
  const genOpen = gi >= 0 && (ownCities < 2 || t < 110);

  const passable = i => !mnt[i] && !stf[i];
  const val = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (!passable(i) || own[i]) { val[i] = -1; continue; }
    if (gen[i] && opp[i]) val[i] = 1000;
    else if (cas[i] && opp[i]) val[i] = 60;
    else if (cas[i]) val[i] = 42;
    else if (opp[i]) val[i] = 14;
    else if (neu[i]) val[i] = 10;
    else if (fog[i]) val[i] = 6;
    else val[i] = 2;
  }
  // last-seen enemy home cities stay high-value targets even when back in fog
  // (decapitation approach); skip cells we already hold or that are blocked.
  for (const s in mem.eGen) {
    const g = mem.eGen[s];
    if (g && passable(g.i) && !own[g.i]) val[g.i] = Math.max(val[g.i], 800);
  }

  function bfsFrom(src) {
    const dist = new Int16Array(N).fill(-1);
    const parent = new Int32Array(N).fill(-1);
    dist[src] = 0;
    const q = new Int32Array(N); let qh = 0, qt = 0; q[qt++] = src;
    while (qh < qt) {
      const i = q[qh++], r = (i / W) | 0, c = i % W, nd = dist[i] + 1;
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (dist[j] < 0 && passable(j)) { dist[j] = nd; parent[j] = i; q[qt++] = j; }
      }
    }
    return { dist, parent };
  }
  function firstStep(tg, src, parent) {
    let cur = tg;
    while (parent[cur] !== src) {
      if (parent[cur] < 0) return -1;
      cur = parent[cur];
    }
    const sr = (src / W) | 0, sc = src % W, tr = (cur / W) | 0, tc = cur % W;
    for (let d = 0; d < 4; d++) if (DIRS[d][0] === tr - sr && DIRS[d][1] === tc - sc) return d;
    return -1;
  }
  // required defender strength to capture target j (garrison); fog ~ plain
  function need(j) {
    if (fog[j] && !cas[j] && !opp[j]) return 0;
    return A[j];
  }

  const srcs = [];
  for (let i = 0; i < N; i++) if (own[i] && A[i] >= 3) srcs.push(i);
  srcs.sort((a, b) => A[b] - A[a]);
  const K = Math.min(srcs.length, 12);

  let best = null, bestBenefit = -1e18;
  for (let si = 0; si < K; si++) {
    const s = srcs[si], isGen = s === gi, isCity = cas[s] && !isGen;
    const As = A[s];
    if (isGen && enemyClose) continue;                  // enemy close: hold full garrison
    if (isGen && !(genOpen || As >= 44)) continue;   // hold general unless surplus
    if (isGen && As < 10) continue;                  // keep a real garrison early
    // choose split: producers keep half, field stacks commit fully.
    // The general NEVER split=0 — that would leave the home city at 1 army.
    let split = (isGen || isCity) ? 1 : 0;
    const tm = split ? (As >> 1) : As - 1;
    if (tm < 2) continue;
    const { dist, parent } = bfsFrom(s);
    let tgt = -1, tg = 0;
    for (let j = 0; j < N; j++) {
      const dv = dist[j];
      if (dv <= 0 || val[j] <= 0) continue;
      // must be able to capture it (garrison check); fog-plain needs tm>=1
      if (tm <= need(j) && !(fog[j] && !cas[j] && !opp[j] && tm >= 2)) continue;
      const g = val[j] / (dv + 1);
      if (g > tg) { tg = g; tgt = j; }
    }
    if (tgt < 0) continue;
    const d = firstStep(tgt, s, parent);
    if (d < 0) continue;
    let benefit = tg * 10 + tm * 0.05 - (isGen ? 3 : 0);
    // prefer moves that capture an adjacent cell immediately (dist==1, real target)
    if (dist[tgt] === 1 && !fog[tgt]) benefit += 2;
    if (benefit > bestBenefit) { bestBenefit = benefit; best = { s, d, split }; }
  }

  if (best) {
    const s = best.s;
    return [0, (s / W) | 0, s % W, best.d, best.split];
  }
  return [1, 0, 0, 0, 0];
}

module.exports = {act, reset};
