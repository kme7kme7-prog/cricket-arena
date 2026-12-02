'use strict';
// duel-supply-3.1.0 heuristic bot — entry deepseek-v4-1-flash-1017
//
// Model of the game used here:
//  * army is produced on every supplied owned cell (0.5/turn on general/city,
//    0.02/turn on plain), so territory is the main long-run economy;
//  * one action per turn, moving a stack keeps exactly 1 behind and costs 1 per
//    newly claimed cell, while moving through owned ground is lossless;
//  * therefore the bot acts as a flow network: production is forwarded to the
//    frontier, small stacks claim land, fat stacks march to a real objective;
//  * the general is both income engine and lose condition, so it keeps a
//    garrison that scales with time and with the biggest enemy stack seen.

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

const CFG = {
  land: 32,          // claim one plain
  flow: 13,          // own-ground step towards the frontier
  toward: 9,         // per step closer to the objective (claims)
  towardBig: 0.16,   // extra per army in the moving stack
  city: 150,         // capture a neutral city
  cityDeny: 70,      // extra when the city is the enemy's
  killBase: 55,
  kill: 4,           // per enemy army destroyed
  genKill: 2e6,
  feed: 45,          // reinforce a stack parked next to the objective
  hold: 26,
  reverse: 40,
  chip: 22,          // whittle a city the next wave can finish
  chipMax: 8,
  reserveTime: 0.015,
  reserveLate: 0.2,
  reserveBase: 4,
  reserveMax: 90,
  reservePenalty: 7,
};

let mem = null;
function reset() { mem = null; }

function bfs(sources, pass, N, H, W) {
  const d = new Int16Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0, tail = 0;
  for (let k = 0; k < sources.length; k++) {
    const s = sources[k];
    if (d[s] < 0) { d[s] = 0; q[tail++] = s; }
  }
  while (head < tail) {
    const i = q[head++];
    const r = (i / W) | 0, c = i - r * W, nd = d[i] + 1;
    let j;
    if (r > 0) { j = i - W; if (pass[j] && d[j] < 0) { d[j] = nd; q[tail++] = j; } }
    if (r + 1 < H) { j = i + W; if (pass[j] && d[j] < 0) { d[j] = nd; q[tail++] = j; } }
    if (c > 0) { j = i - 1; if (pass[j] && d[j] < 0) { d[j] = nd; q[tail++] = j; } }
    if (c + 1 < W) { j = i + 1; if (pass[j] && d[j] < 0) { d[j] = nd; q[tail++] = j; } }
  }
  return d;
}

function act(v) {
  const H = v.armies.length, W = v.armies[0].length, N = H * W, T = v.timestep, P = v.player;
  const prevSrc = mem && mem.H === H && mem.W === W ? mem.prevSrc : -1;
  const prevDst = mem && mem.H === H && mem.W === W ? mem.prevDst : -1;
  if (!mem || mem.H !== H || mem.W !== W || T === 0) {
    mem = {H, W, mount: new Uint8Array(N), city: new Uint8Array(N), enemyGen: -1, maxEnemy: 0};
  }
  mem.prevSrc = -1; mem.prevDst = -1;

  const own = new Uint8Array(N), ene = new Uint8Array(N);
  const arm = new Int32Array(N), struct = new Uint8Array(N);
  const ownList = [];
  let gen = -1;
  for (let r = 0; r < H; r++) {
    const owR = v.owners[r], aR = v.armies[r], visR = v.visible_cells[r];
    const mR = v.mountains[r], cR = v.castles[r], gR = v.generals[r], sR = v.structures_in_fog[r];
    for (let c = 0; c < W; c++) {
      const i = r * W + c, o = owR[c];
      if (visR[c]) {
        if (mR[c]) mem.mount[i] = 1;
        if (cR[c]) mem.city[i] = 1;
        arm[i] = aR[c];
      }
      if (o === P) {
        own[i] = 1; ownList.push(i);
        if (gR[c]) gen = i;
      } else if (o === 1 - P) {
        ene[i] = 1;
        if (arm[i] > mem.maxEnemy) mem.maxEnemy = arm[i];
        if (gR[c]) mem.enemyGen = i;
      }
      if (!visR[c] && sR[c] && !mem.mount[i] && !mem.city[i]) struct[i] = 1; // mountain-or-city
    }
  }
  if (gen < 0 || !ownList.length) return [1, 0, 0, 0, 0];

  // passable for planning: mountains and still-unknown structures (mountain or city)
  const passOk = new Uint8Array(N);
  for (let i = 0; i < N; i++) passOk[i] = (mem.mount[i] || struct[i]) ? 0 : 1;

  const dGen = bfs([gen], passOk, N, H, W);

  // ---- objective -------------------------------------------------------
  let obj = -1, objKind = 0; // 2 enemy general, 0 explore
  if (mem.enemyGen >= 0 && !own[mem.enemyGen]) { obj = mem.enemyGen; objKind = 2; }
  if (obj < 0) {
    const gr = (gen / W) | 0, gc = gen % W;
    let tr = Math.round((H - 1) / 2), tc = Math.round((W - 1) / 2);
    if (own[tr * W + tc]) { tr = (H - 1) - gr; tc = (W - 1) - gc; }
    let oi = tr * W + tc;
    if (mem.mount[oi]) oi = gen;
    obj = oi; objKind = 0;
  }
  const objDist = bfs([obj], passOk, N, H, W);

  // ---- frontier & flow field ------------------------------------------
  const frontier = [];
  for (let oi = 0; oi < ownList.length; oi++) {
    const i = ownList[oi], r = (i / W) | 0, c = i % W;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const j = nr * W + nc;
      if (own[j] || mem.mount[j] || mem.city[j]) continue;
      if (!v.visible_cells[nr][nc]) continue;
      frontier.push(i); break;
    }
  }
  const dFront = frontier.length ? bfs(frontier, passOk, N, H, W) : null;

  // cities are the only post-expansion economy: pull frontier claims towards them
  const cityNear = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (!mem.city[i] || own[i]) continue;
    const r0 = (i / W) | 0, c0 = i % W;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
      const r = r0 + dr, c = c0 + dc;
      if (r < 0 || r >= H || c < 0 || c >= W) continue;
      const d = Math.abs(dr) + Math.abs(dc);
      if (d > 3) continue;
      const k = r * W + c;
      const v = d === 1 ? 3 : d === 2 ? 2 : 1;
      if (cityNear[k] < v) cityNear[k] = v;
    }
  }

  // ---- threats ---------------------------------------------------------
  const genArmy = arm[gen];
  const gr = (gen / W) | 0, gc = gen % W;
  let adjMax = 0, threat = 0;
  for (let i = 0; i < N; i++) {
    if (!ene[i]) continue;
    const d = dGen[i];
    if (d >= 0 && d <= 6) {
      const p = arm[i] - d;
      if (p > threat) threat = p;
    }
    const r = (i / W) | 0, c = i % W;
    if (Math.abs(r - gr) + Math.abs(c - gc) === 1 && arm[i] > adjMax) adjMax = arm[i];
  }
  const critical = adjMax >= genArmy + 2;

  let keepGen = Math.max(CFG.reserveBase, CFG.reserveTime * T + 3);
  if (mem.maxEnemy > 0) keepGen = Math.max(keepGen, mem.maxEnemy * 0.5 + 3);
  if (threat > 0) keepGen = Math.max(keepGen, threat + 3);
  if (adjMax > 0) keepGen = Math.max(keepGen, adjMax + 1);
  if (CFG.reserveLate > 0 && T > 400) keepGen = Math.max(keepGen, CFG.reserveLate * (T - 400));
  keepGen = Math.min(CFG.reserveMax * 2, keepGen);

  // ---- candidate selection --------------------------------------------
  let bestScore = -1e9, bestI = -1, bestJ = -1, bestD = 0, bestSplit = 0;
  for (let oi = 0; oi < ownList.length; oi++) {
    const i = ownList[oi], A = arm[i];
    if (A < 2) continue;
    const r = (i / W) | 0, c = i % W;
    const di = objDist[i], dFi = dFront ? dFront[i] : 0;
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const j = nr * W + nc;
      if (mem.mount[j]) continue;
      const dj = objDist[j];
      const toward = (di >= 0 && dj >= 0) ? di - dj : 0;
      for (let split = 0; split < 2; split++) {
        const toMove = split ? (A >> 1) : A - 1;
        if (toMove < 1) continue;
        let s;
        const tw = CFG.toward + CFG.towardBig * A;
        if (own[j]) {
          const dFj = dFront ? dFront[j] : 0;
          s = CFG.flow * (dFi - dFj) + tw * toward * 0.5 - 2;
          if (j === gen) {
            s = -40;
            if (critical) s += 9000;
            else if (threat > 0 || adjMax > 0) s += 400 + 40 * Math.max(0, keepGen - arm[gen]);
          } else if (objKind === 2 && dj === 1 && arm[j] >= 2) {
            s += CFG.feed;
          }
        } else if (mem.city[j]) {
          if (toMove > arm[j]) {
            s = CFG.city + (ene[j] ? CFG.cityDeny : 0) + tw * toward * 0.4;
          } else {
            const left = arm[j] - toMove;
            s = (left > 0 && left <= CFG.chipMax) ? CFG.chip : -1e5;
          }
        } else if (ene[j]) {
          if (toMove > arm[j]) {
            if (j === mem.enemyGen) s = CFG.genKill;
            else {
              s = CFG.killBase + CFG.kill * arm[j] + tw * toward * 0.3;
              if (critical) s += 9000;
              if (j === prevSrc) s += 30;
            }
          } else s = -1e5;
        } else {
          // claimable neutral plain
          let open = 0, mine = 0;
          const jr = (j / W) | 0, jc = j % W;
          for (let e = 0; e < 4; e++) {
            const ar = jr + DIRS[e][0], ac = jc + DIRS[e][1];
            if (ar < 0 || ar >= H || ac < 0 || ac >= W) continue;
            const q = ar * W + ac;
            if (own[q]) mine++;
            else if (!mem.mount[q]) open++;
          }
          s = CFG.land + tw * toward + 2 * mine + 1.5 * open + 4 * cityNear[j];
          if (critical) s -= 20000;
        }
        if (objKind === 2 && di === 1 && j !== obj && !own[j]) s -= CFG.hold;
        if (i === gen) {
          const after = A - toMove;
          if (after < keepGen) s -= critical ? 0 : CFG.reservePenalty * (keepGen - after);
        }
        if (j === prevSrc && i === prevDst) s -= CFG.reverse;
        if (s > bestScore) { bestScore = s; bestI = i; bestJ = j; bestD = d; bestSplit = split; }
      }
    }
  }
  if (bestI < 0 || bestScore <= -1e4) return [1, 0, 0, 0, 0];
  mem.prevSrc = bestI; mem.prevDst = bestJ;
  return [0, (bestI / W) | 0, bestI % W, bestD, bestSplit];
}

module.exports = {act, reset};
