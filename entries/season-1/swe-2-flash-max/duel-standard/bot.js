'use strict';
// swe2-flash — duel-standard-3.1.0 heuristic bot (v2).
// Tactics: general-kill / general-defense / city-capture / favorable attack.
// Strategy: BFS distance fields (cities, enemy general, frontier) + army-flow
// scoring that prefers big stacks, consolidates mass onto good cells and
// expands land aggressively. General cell is kept as a producer/defender.
const DIRS = [[-1, 0, 0], [1, 0, 1], [0, -1, 2], [0, 1, 3]];
const FAR = 30000;

let mem = null;
function reset() { mem = null; }

function act(v) {
  const H = v.armies.length, W = v.armies[0].length, N = H * W;
  const t = v.timestep | 0;
  if (!mem || mem.N !== N) mem = {N, t: -1, cities: {}, eg: null};
  mem.t = t;

  const A = new Int32Array(N), own = new Uint8Array(N), opp = new Uint8Array(N),
    neu = new Uint8Array(N), mnt = new Uint8Array(N), fog = new Uint8Array(N),
    stf = new Uint8Array(N), cas = new Uint8Array(N), gen = new Uint8Array(N),
    vis = new Uint8Array(N);
  let gi = -1, ownCities = 0;
  for (let r = 0; r < H; r++) {
    const ar = v.armies[r], ow = v.owned_cells[r], op = v.opponent_cells[r],
      ne = v.neutral_cells[r], mt = v.mountains[r], fg = v.fog_cells[r],
      sf = v.structures_in_fog[r], ca = v.castles[r], ge = v.generals[r],
      vi = v.visible_cells[r];
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      A[i] = ar[c]; own[i] = ow[c] ? 1 : 0; opp[i] = op[c] ? 1 : 0;
      neu[i] = ne[c] ? 1 : 0; mnt[i] = mt[c] ? 1 : 0; fog[i] = fg[c] ? 1 : 0;
      stf[i] = sf[c] ? 1 : 0; cas[i] = ca[c] ? 1 : 0; gen[i] = ge[c] ? 1 : 0;
      vis[i] = vi[c] ? 1 : 0;
      if (gen[i] && own[i]) gi = i;
      if (own[i] && cas[i] && !gen[i]) ownCities++;
    }
  }

  for (let i = 0; i < N; i++) {
    if (neu[i] && cas[i]) mem.cities[i] = A[i];
    else if (vis[i] && mem.cities[i] !== undefined) delete mem.cities[i];
  }
  let egi = -1;
  for (let i = 0; i < N; i++) if (gen[i] && opp[i]) { egi = i; break; }
  if (egi >= 0) mem.eg = {i: egi, a: A[egi], t};

  const pass = i => !mnt[i] && !stf[i];
  const nb = (i, d) => {
    const r = (i / W) | 0, c = i % W, nr = r + DIRS[d][0], nc = c + DIRS[d][1];
    return (nr < 0 || nr >= H || nc < 0 || nc >= W) ? -1 : nr * W + nc;
  };

  function bfs(sources) {
    const dist = new Int32Array(N).fill(FAR);
    const q = new Int32Array(N); let qh = 0, qt = 0;
    for (const s of sources) if (s >= 0 && pass(s) && dist[s] !== 0) { dist[s] = 0; q[qt++] = s; }
    while (qh < qt) {
      const i = q[qh++], r = (i / W) | 0, c = i % W, nd = dist[i] + 1;
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (pass(j) && dist[j] > nd) { dist[j] = nd; q[qt++] = j; }
      }
    }
    return dist;
  }

  const citySrc = [];
  for (const k in mem.cities) { const i = +k; if (pass(i)) citySrc.push(i); }
  const dCity = citySrc.length ? bfs(citySrc) : null;

  let genTarget = -1;
  if (egi >= 0) genTarget = egi;
  else if (mem.eg && (t >= 1150 || t - mem.eg.t < 100)) genTarget = mem.eg.i;
  const dGen = (genTarget >= 0 && pass(genTarget)) ? bfs([genTarget]) : null;

  const front = [];
  for (let i = 0; i < N; i++) if (pass(i) && (neu[i] || fog[i])) front.push(i);
  const dFront = front.length ? bfs(front) : null;

  function prog(a, b) {
    let s = 0;
    if (dCity) { const x = dCity[a], y = dCity[b]; s += x >= FAR ? (y >= FAR ? 0 : 340) : (y >= FAR ? -340 : 95 * (x - y)); }
    if (dGen) { const x = dGen[a], y = dGen[b]; const w = t >= 1100 ? 95 : 34; s += x >= FAR ? (y >= FAR ? 0 : 520) : (y >= FAR ? -520 : w * (x - y)); }
    if (dFront) { const x = dFront[a], y = dFront[b]; s += x >= FAR ? (y >= FAR ? 0 : 130) : (y >= FAR ? -130 : 15 * (x - y)); }
    return s;
  }

  function adjEnemyArmy(i) {
    let m = 0;
    for (let d = 0; d < 4; d++) { const j = nb(i, d); if (j >= 0 && opp[j] && A[j] > m) m = A[j]; }
    return m;
  }
  function manh(a, b) { return Math.abs((a / W | 0) - (b / W | 0)) + Math.abs((a % W) - (b % W)); }

  // ---------- TACTICAL ----------
  let killMove = null;
  for (let s = 0; s < N; s++) {
    if (!own[s] || A[s] < 2) continue;
    for (let d = 0; d < 4; d++) {
      const j = nb(s, d);
      if (j < 0 || !opp[j] || !gen[j]) continue;
      if (A[s] - 1 > A[j] && (!killMove || A[s] > killMove.army)) killMove = {s, d, army: A[s]};
    }
  }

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

  // proactive bleed management near the general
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

  // ---------- strategic move scoring ----------
  let best = null, bestScore = -1e18;
  const genThreat = gi >= 0 ? adjEnemyArmy(gi) : 0;
  // is any enemy cell within manhattan 5 of our general? (safe-to-strip check)
  let enemyNearGen = false;
  if (gi >= 0) {
    const gr = (gi / W) | 0, gc = gi % W;
    for (let i = 0; i < N && !enemyNearGen; i++) {
      if (!opp[i]) continue;
      const r = (i / W) | 0, c = i % W;
      if (Math.abs(r - gr) + Math.abs(c - gc) <= 5) enemyNearGen = true;
    }
  }
  const cityBonus = i => cas[i] ? 30 : 0; // mass on a producer cell is safer
  const tmOf = (As, sp) => sp ? (As >> 1) : As - 1;
  // enemy anchor for directional expansion bias — grow the blob toward them
  const eAnchor = (egi >= 0 ? egi : (mem.eg ? mem.eg.i : -1));
  const eR = eAnchor >= 0 ? ((eAnchor / W) | 0) : -1;
  const eC = eAnchor >= 0 ? (eAnchor % W) : -1;
  const dirBias = (s, j) => {
    if (eR < 0) return 0;
    const sr = (s / W) | 0, sc = s % W, jr = (j / W) | 0, jc = j % W;
    return (Math.abs(sr - eR) + Math.abs(sc - eC)) - (Math.abs(jr - eR) + Math.abs(jc - eC));
  };
  // general keeps a garrison floor; may hunt cities / reposition, not plains late
  const GEN_KEEP = 14;
  const genOpen = gi >= 0 && (ownCities < 2 || t < 150);
  for (let s = 0; s < N; s++) {
    if (!own[s] || A[s] < 2) continue;
    const isGen = s === gi;
    const As = A[s];
    for (let d = 0; d < 4; d++) {
      const j = nb(s, d);
      if (j < 0 || mnt[j] || stf[j]) continue;
      let score = -1e17, split = 0;
      if (own[j]) {
        // reposition toward frontier/objective. Minimal consolidation —
        // merging is only a tiebreaker, expansion dominates.
        split = (isGen || cas[s]) ? 1 : 0;
        if (isGen && !genOpen && (As + 1 >> 1) < GEN_KEEP) continue; // garrison floor once we have economy
        score = prog(s, j) + cityBonus(j) + Math.min(A[j], 50) * 0.12;
        if (isGen) score -= 40;
        const ea = adjEnemyArmy(j);
        if (ea > tmOf(As, split) * 1.6 && ea > 8) score -= 45;
        if (gi >= 0 && manh(j, gi) <= 2) score += 22;
      } else if (neu[j]) {
        if (cas[j]) {
          const gar = A[j];
          if (isGen) {
            // general prefers half-power capture (keeps garrison); full strip if safe
            const keepOk = genOpen || (As + 1 >> 1) >= GEN_KEEP;
            if ((As >> 1) > gar && keepOk) { score = 6000 + ((As >> 1) - gar); split = 1; }
            else if (As - 1 > gar && !enemyNearGen) { score = 6000 + (As - 1 - gar); split = 0; }
            else continue;
          } else if (As - 1 > gar) {
            score = 6000 + (As - 1 - gar); split = cas[s] ? 1 : 0;
            if (split === 1 && (As >> 1) <= gar) split = 0;
          } else continue;
        } else {
          // expansion onto a neutral plain: must beat its garrison A[j].
          const prod = isGen || cas[s];
          if (prod) {
            if (isGen) {
              if (!genOpen) continue;            // general expands only while bootstrapping
              if (enemyNearGen) {
                // contested frontier: keep half as garrison
                const half = As >> 1;
                if (half <= A[j]) continue;
                split = 1;
                score = 520 + prog(s, j) - 30;
              } else {
                // safe frontier: commit the whole stack forward (big snake/blob push)
                if (As - 1 <= A[j]) continue;
                split = 0;
                score = 520 + prog(s, j) - 10 + As * 0.06;
              }
            } else {
              // city producer keeps half as garrison
              const half = As >> 1;
              if (half <= A[j]) continue;
              split = 1;
              score = 520 + prog(s, j) + cityBonus(j);
            }
          } else {
            if (As - 1 <= A[j]) continue;               // cannot take this cell
            split = 0;
            score = 520 + prog(s, j) + cityBonus(j) + As * 0.12;
          }
          score += dirBias(s, j) * 9;                    // grow toward the enemy
          const ea = adjEnemyArmy(j);
          if (ea > tmOf(As, split) * 1.6 && ea > 8) score -= 45;
        }
      } else if (opp[j]) {
        // attacks always split 0 (max power). General never attacks enemy cells.
        if (!isGen && As - 1 > A[j]) {
          if (gen[j]) score = 1e9;
          else score = 700 + Math.min(A[j], 60) + prog(s, j) * 0.3;
          split = 0;
        }
      } else continue;
      if (score > bestScore) { bestScore = score; best = {s, d, j, split}; }
    }
  }

  if (best && bestScore > -1e16) {
    const s = best.s;
    return [0, (s / W) | 0, s % W, best.d, best.split];
  }
  return [1, 0, 0, 0, 0];
}

module.exports = {act, reset};
