// minimax-m78-max v8 —— 严格主城防御容量 + 远距离敌堆预警 + 拦截计分 + 主动猎将
// 现代二维协议：act(view) 同步返回 [pass,row,col,direction,split]
const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
let mem = null;
function reset() { mem = null; }
function act(view) { try { return decide(view); } catch (e) { return [1, 0, 0, 0, 0]; } }

function decide(view) {
  const H = view.armies.length, W = view.armies[0].length, N = H * W;
  const army = new Int32Array(N), own = new Uint8Array(N), opp = new Uint8Array(N),
    neu = new Uint8Array(N), mtn = new Uint8Array(N), city = new Uint8Array(N),
    gen = new Uint8Array(N), vis = new Uint8Array(N), sup = new Uint8Array(N),
    sif = new Uint8Array(N);
  let myGen = -1, eGen = -1, myArmy = 0, myLand = 0, enemyVisArmy = 0;
  for (let r = 0; r < H; r++) {
    const ra = view.armies[r], ro = view.owned_cells[r], rp = view.opponent_cells[r], rn = view.neutral_cells[r],
      rm = view.mountains[r], rc = view.castles[r], rg = view.generals[r], rv = view.visible_cells[r],
      rs = view.supplied_own_cells ? view.supplied_own_cells[r] : null, rf = view.structures_in_fog[r];
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      army[i] = ra[c]; own[i] = ro[c] ? 1 : 0; opp[i] = rp[c] ? 1 : 0; neu[i] = rn[c] ? 1 : 0;
      mtn[i] = rm[c] ? 1 : 0; city[i] = rc[c] ? 1 : 0; gen[i] = rg[c] ? 1 : 0;
      vis[i] = rv[c] ? 1 : 0; sup[i] = rs ? (rs[c] ? 1 : 0) : 1; sif[i] = rf[c] ? 1 : 0;
      if (own[i]) { myArmy += army[i]; myLand++; if (gen[i]) myGen = i; }
      else if (opp[i]) { enemyVisArmy += army[i]; if (gen[i]) eGen = i; }
    }
  }
  if (myGen < 0) return [1, 0, 0, 0, 0];
  const turn = view.timestep;
  const step = (i, d) => {
    const r = ((i / W) | 0) + DIRS[d][0], c = (i % W) + DIRS[d][1];
    return (r < 0 || r >= H || c < 0 || c >= W) ? -1 : r * W + c;
  };
  const mv = (s, d, split) => [0, (s / W) | 0, s % W, d, split ? 1 : 0];

  // ---------- 记忆：敌方主城对称候选 ----------
  if (!mem || mem.H !== H || mem.W !== W || mem.turn > turn) {
    const gr = (myGen / W) | 0, gc = myGen % W;
    const raw = [[H - 1 - gr, W - 1 - gc], [gr, W - 1 - gc], [H - 1 - gr, gc], [W - 1 - gc, H - 1 - gr]];
    const cand = [];
    for (const [r, c] of raw) {
      if (r < 0 || r >= H || c < 0 || c >= W) continue;
      const i = r * W + c;
      if (i !== myGen && cand.indexOf(i) < 0) cand.push(i);
    }
    mem = {H, W, turn, cand, alive: new Uint8Array(N), eGenPos: -1, eGenArmy: 0};
    for (const i of cand) mem.alive[i] = 1;
  }
  mem.turn = turn;
  for (const i of mem.cand) {
    if (!mem.alive[i]) continue;
    if (own[i] || mtn[i] || sif[i] || city[i]) mem.alive[i] = 0;
    else if (vis[i] && !(gen[i] && opp[i])) mem.alive[i] = 0;
  }
  // 一旦看见敌方主城就永久记住位置，并按 0.5/回合推算其兵力
  if (eGen >= 0) { mem.eGenPos = eGen; mem.eGenArmy = army[eGen]; }
  else if (mem.eGenPos >= 0) { if (own[mem.eGenPos] || mtn[mem.eGenPos]) mem.eGenPos = -1; else mem.eGenArmy += 0.5; }

  const bfs = (sources) => {
    const dist = new Int16Array(N).fill(-1);
    const q = [];
    for (let k = 0; k < sources.length; k++) {
      const s = sources[k];
      if (s >= 0 && dist[s] < 0) { dist[s] = 0; q.push(s); }
    }
    for (let h = 0; h < q.length; h++) {
      const cur = q[h], d = dist[cur] + 1, r = (cur / W) | 0, c = cur % W;
      if (r > 0) { const n = cur - W; if (dist[n] < 0 && !mtn[n]) { dist[n] = d; q.push(n); } }
      if (r < H - 1) { const n = cur + W; if (dist[n] < 0 && !mtn[n]) { dist[n] = d; q.push(n); } }
      if (c > 0) { const n = cur - 1; if (dist[n] < 0 && !mtn[n]) { dist[n] = d; q.push(n); } }
      if (c < W - 1) { const n = cur + 1; if (dist[n] < 0 && !mtn[n]) { dist[n] = d; q.push(n); } }
    }
    return dist;
  };
  const dGen = bfs([myGen]);

  // ---------- 主城防线：严格 1 步增援容量 D = 主城 + 最强邻格 ----------
  const nbIdx = [-1, -1, -1, -1], nbArmy = [0, 0, 0, 0];
  let threat = 0;
  const killers = [];
  let killerArmy = 0;
  for (let d = 0; d < 4; d++) {
    const n = step(myGen, d);
    if (n < 0) continue;
    if (opp[n]) {
      threat = Math.max(threat, army[n] - 1);
      if (army[n] - 1 > army[myGen]) { killers.push(n); killerArmy = Math.max(killerArmy, army[n]); }
    } else if (own[n]) { nbIdx[d] = n; nbArmy[d] = army[n]; }
  }
  const defCapOf = (genA, nbA) => {
    let mx = 0;
    for (let d = 0; d < 4; d++) { if (nbIdx[d] < 0) continue; const v = nbA[d] - 1; if (v > mx) mx = v; }
    return genA + mx;
  };
  const defCap = defCapOf(army[myGen], nbArmy);
  let threatFar = 0;
  for (let i = 0; i < N; i++) {
    if (!opp[i]) continue;
    const dd = dGen[i];
    if (dd < 2 || dd > 10) continue;
    const deliver = army[i] - dd;
    if (deliver > threatFar) threatFar = deliver;
  }
  const baseGuard = Math.min(Math.max(1 + ((turn / 25) | 0), Math.ceil(enemyVisArmy * 0.5)), Math.max(1, Math.ceil(myArmy * 0.45)));
  const guard = Math.max(baseGuard, threat + 4, threatFar + 2);
  const homeShort = defCap < guard;
  const isHome = (s) => s === myGen || nbIdx.indexOf(s) >= 0;
  const guardOk = (s, sent, t) => {
    if (!isHome(s)) return true;
    if (own[t] && isHome(t)) return true;
    let genA = army[myGen];
    const nbA = [nbArmy[0], nbArmy[1], nbArmy[2], nbArmy[3]];
    if (s === myGen) genA -= sent;
    else { const k = nbIdx.indexOf(s); if (k >= 0) nbA[k] -= sent; }
    return defCapOf(genA, nbA) >= guard;
  };

  // ---------- 1. 斩将 ----------
  let kill = null, killArmy = 0, genNeed = 40;
  if (eGen >= 0) {
    let reinforce = 0, unknown = 0;
    for (let d = 0; d < 4; d++) {
      const n = step(eGen, d);
      if (n < 0 || mtn[n]) continue;
      if (opp[n]) reinforce = Math.max(reinforce, army[n] - 1);
      else if (!vis[n]) unknown++;
    }
    genNeed = army[eGen] + reinforce + (unknown ? Math.max(6, Math.ceil(army[eGen] * 0.15)) : 0);
    let bs = -1, bd = -1, ba = 0;
    for (let d = 0; d < 4; d++) {
      const n = step(eGen, d);
      if (n >= 0 && own[n] && army[n] - 1 > genNeed && army[n] > ba) { ba = army[n]; bs = n; bd = d ^ 1; }
    }
    if (bs >= 0) { kill = mv(bs, bd, 0); killArmy = ba; }
  } else if (mem.eGenPos >= 0) {
    genNeed = Math.ceil(mem.eGenArmy + 15);
  }

  // ---------- 2. 主城应急 ----------
  if (killers.length) {
    if (kill && killArmy > killerArmy) return kill;
    if (killers.length === 1) {
      const k = killers[0];
      let bs = -1, bd = -1, ba = 0;
      for (let d = 0; d < 4; d++) {
        const n = step(k, d);
        if (n >= 0 && own[n] && n !== myGen && army[n] - 1 > army[k] && army[n] > ba) { ba = army[n]; bs = n; bd = d ^ 1; }
      }
      if (bs >= 0) return mv(bs, bd, 0);
    }
    let bs = -1, bd = -1, ba = 0;
    for (let d = 0; d < 4; d++) {
      const n = step(myGen, d);
      if (n >= 0 && own[n] && army[n] > 1 && army[n] - 1 > ba) { ba = army[n] - 1; bs = n; bd = d ^ 1; }
    }
    if (bs >= 0) return mv(bs, bd, 0);
    if (kill) return kill;
  }
  if (kill) return kill;

  // ---------- 3. 城市被威胁时增援 ----------
  if (turn < 1200) {
    let bs = -1, bd = -1, bscore = 0;
    for (let c = 0; c < N; c++) {
      if (!own[c] || !city[c]) continue;
      let danger = 0;
      for (let d = 0; d < 4; d++) {
        const n = step(c, d);
        if (n >= 0 && opp[n]) danger = Math.max(danger, army[n] - 1);
      }
      if (danger <= army[c]) continue;
      for (let d = 0; d < 4; d++) {
        const n = step(c, d);
        if (n < 0 || !own[n] || army[n] < 2) continue;
        const sent = army[n] - 1;
        if (army[c] + sent > danger && sent > bscore) { bscore = sent; bs = n; bd = d ^ 1; }
      }
    }
    if (bs >= 0) return mv(bs, bd, 0);
  }

  // ---------- 4. 距离场 ----------
  const sGen = [], sECity = [], sNCity = [], sCand = [], sECell = [], sNCell = [], sFog = [], sSup = [];
  let needECity = 0, needNCity = 0;
  for (let i = 0; i < N; i++) {
    if (mtn[i]) continue;
    if (own[i]) { if (sup[i]) sSup.push(i); continue; }
    if (gen[i] && opp[i]) { sGen.push(i); continue; }
    if (city[i]) {
      if (opp[i]) { sECity.push(i); needECity = Math.max(needECity, army[i] + 2); }
      else { sNCity.push(i); needNCity = Math.max(needNCity, army[i] + 2); }
      continue;
    }
    if (opp[i]) sECell.push(i);
    else if (neu[i]) sNCell.push(i);
    else if (!vis[i]) sFog.push(i);
  }
  for (const i of mem.cand) if (mem.alive[i] && !mtn[i]) sCand.push(i);
  // 已知敌主城位置（即使当前不在视野内）也作为最高价值目标
  if (eGen < 0 && mem.eGenPos >= 0 && !mtn[mem.eGenPos] && !own[mem.eGenPos]) sGen.push(mem.eGenPos);
  // 拦截类：敌方大堆（>=25）——只有能吃下它的我方兵力才会被吸引过去
  const sBigE = [];
  let bigNeed = 0;
  for (let i = 0; i < N; i++) if (opp[i] && army[i] >= 25) { sBigE.push(i); if (army[i] + 2 > bigNeed) bigNeed = army[i] + 2; }
  const dCityAll = bfs(sNCity.concat(sECity));
  const cityNeedMax = Math.max(needNCity, needECity);
  // 离主城最近的那座城（按最近距离取最小守军），主城打城阈值用它而不是全局最大值
  let nearCityNeed = cityNeedMax;
  if (dCityAll[myGen] >= 0) {
    let best = 1e9;
    for (const i of sNCity) if (dCityAll[i] === dCityAll[myGen] && army[i] + 2 < best) best = army[i] + 2;
    for (const i of sECity) if (dCityAll[i] === dCityAll[myGen] && army[i] + 2 < best) best = army[i] + 2;
    if (best < 1e9) nearCityNeed = best;
  }
  // 主城攒兵：前期靠主城扩张；60 回合后主城自己持有预备队，只在「够打城」或「攒够 2*bankMin」时出兵
  let bankMin = 0;
  if (turn >= 60 && dCityAll[myGen] >= 0) bankMin = Math.min(40, ((turn - 60) / 10) | 0);
  const dFrontN = bfs(sNCell.concat(sFog));
  const dFrontE = bfs(sECell);
  const cls = [
    {v: 22, d: dFrontN, need: 0, lo: 1},
    {v: 45, d: dFrontE, need: 0, lo: 1},
  ];
  if (sGen.length) cls.push({v: 3000, d: bfs(sGen), need: genNeed, lo: 0.05});
  if (sECity.length) cls.push({v: 900, d: bfs(sECity), need: needECity, lo: 0.02});
  if (sNCity.length) cls.push({v: 500, d: bfs(sNCity), need: needNCity, lo: 0.02});
  if (sCand.length) {
    // 候选权重：周围可见敌格越多，越可能是真主城（只用直接观察到的敌格，不推断地形）
    const dCandAll = bfs(sCand);
    for (const i of sCand) {
      let near = 0;
      const r = (i / W) | 0, c = i % W;
      for (let rr = r - 2; rr <= r + 2; rr++) for (let cc = c - 2; cc <= c + 2; cc++) {
        if (rr < 0 || rr >= H || cc < 0 || cc >= W) continue;
        if (opp[rr * W + cc]) near++;
      }
      cls.push({v: 1200 + 200 * near, d: dCandAll, need: 30, lo: 0.03});
    }
  }
  if (sBigE.length) cls.push({v: 1200, d: bfs(sBigE), need: bigNeed, lo: 0.02});
  if (homeShort) cls.push({v: 3000, d: dGen, need: 0, lo: 1, floorDist: true});
  const dSup = bfs(sSup);
  const supCls = [{v: 400, d: dSup, need: 0, lo: 1}];

  // ---------- 断粮进攻：估算吃掉某个相邻敌格后，敌方有多少可见格会与敌主城失联 ----------
  const cutBonus = new Int32Array(N);
  {
    const roots = [];
    if (eGen >= 0) roots.push(eGen);
    else for (const i of mem.cand) if (mem.alive[i] && !mtn[i] && !own[i]) roots.push(i);
    const targets = [];
    for (let i = 0; i < N; i++) {
      if (!opp[i]) continue;
      for (let d = 0; d < 4; d++) { const n = step(i, d); if (n >= 0 && own[n]) { targets.push(i); break; } }
    }
    if (roots.length && targets.length) {
      const isE = new Uint8Array(N);
      for (let i = 0; i < N; i++) if (!mtn[i] && !own[i] && (opp[i] || !vis[i])) isE[i] = 1;
      const reach = (root, excl) => {
        const seen = new Uint8Array(N);
        const q = [root];
        seen[root] = 1;
        let cnt = 0;
        for (let h = 0; h < q.length; h++) {
          const cur = q[h];
          if (opp[cur]) cnt++;
          for (let d = 0; d < 4; d++) {
            const n = step(cur, d);
            if (n < 0 || seen[n] || !isE[n] || n === excl) continue;
            seen[n] = 1; q.push(n);
          }
        }
        return cnt;
      };
      for (const G of roots) {
        if (!isE[G]) continue;
        const base = reach(G, -1);
        for (const X of targets) {
          const lost = base - reach(G, X);
          if (lost > cutBonus[X]) cutBonus[X] = lost;
        }
      }
    }
  }

  const pipe = (x, a, list) => {
    let bestV = 0;
    for (let k = 0; k < list.length; k++) {
      const cl = list[k];
      let dd = cl.d[x];
      if (dd < 0) continue;
      if (dd === 0) { if (!cl.floorDist) continue; dd = 1; }
      const f = a >= cl.need + dd ? 1 : cl.lo;
      const val = cl.v / dd * f;
      if (val > bestV) bestV = val;
    }
    return bestV;
  };
  const gainOf = (t, ta) => {
    if (city[t]) return opp[t] ? 900 : 500;
    if (opp[t]) return 60 + Math.min(200, ta) + Math.min(400, cutBonus[t] * 25);
    return 22;
  };
  const scout = (t) => {
    let k = 0;
    for (let d = 0; d < 4; d++) {
      const n = step(t, d);
      if (n < 0) continue;
      if (mem.alive[n]) k += 15;
      else if (city[n] && !own[n]) k += 6;
    }
    return k;
  };
  const compact = (t) => {
    let k = 0;
    for (let d = 0; d < 4; d++) { const n = step(t, d); if (n >= 0 && own[n]) k++; }
    return k;
  };

  // ---------- 5. 逐格候选动作评分 ----------
  let best = null, bestScore = 0;
  for (let s = 0; s < N; s++) {
    if (!own[s] || army[s] < 2) continue;
    const a = army[s];
    const sendAll = a - 1, sendHalf = a >> 1;
    const list = sup[s] ? cls : supCls;
    const pipeS = pipe(s, a, list);
    for (let d = 0; d < 4; d++) {
      const t = step(s, d);
      if (t < 0 || mtn[t]) continue;
      let score = 0, split = 0, sent = 0;
      // 主城攒兵约束：打城方向必须一次够打；其余动作必须攒够 2*bankMin 且只出半军
      let genCity = false, genBank = false;
      if (s === myGen) {
        const dNow = dCityAll[myGen], dNext = dCityAll[t];
        const toward = dNext >= 0 && dNow >= 0 && dNext < dNow;
        if ((!own[t] && city[t]) || toward) {
          const need = nearCityNeed + (own[t] ? dNow : 1);
          if (a < need) continue;
          genCity = true;
        } else if (bankMin > 0) {
          if (a < 2 * bankMin) continue;
          genBank = true;
        }
      }
      if (own[t]) {
        if (a < 3) continue;
        if (genBank) { sent = sendHalf; split = 1; }
        else { sent = sendAll; split = 0; }
        if (!guardOk(s, sent, t)) { sent = sendHalf; split = 1; if (!guardOk(s, sent, t)) continue; }
        const pt = pipe(t, army[t] + sent, list);
        if (pt <= pipeS * 1.02) continue;
        score = pt;
      } else {
        if (!sup[s]) continue;
        const ta = army[t];
        if (sendAll <= ta) continue;
        if (genBank) { sent = sendHalf; split = 1; if (sent <= ta) continue; }
        else { sent = sendAll; split = 0; }
        if (!guardOk(s, sent, t)) { sent = sendHalf; split = 1; if (sent <= ta) continue; if (!guardOk(s, sent, t)) continue; }
        score = gainOf(t, ta) + scout(t) + compact(t) * 2 + pipe(t, sent, list) * 0.5;
      }
      if (score > bestScore) { bestScore = score; best = mv(s, d, split); }
    }
  }
  return best || [1, 0, 0, 0, 0];
}

module.exports = {act, reset};
