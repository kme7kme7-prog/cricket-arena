'use strict';
// swe2-max — duel-supply 3.1.0 参赛 bot
// 记忆地图结构/敌军估计/对称性推断敌将候选 → 每回合按优先级决策：
// 守将急救 > 斩将 > 统一搜索（扩张/攻城/战斗/后勤/撤离）
const DR = [-1, 1, 0, 0], DC = [0, 0, -1, 1];
let M = null;
function reset() { M = null; }

function pairIdx(type, i, W, H) {
  const r = (i / W) | 0, c = i % W; let pr, pc;
  if (type === 0) { pr = H - 1 - r; pc = W - 1 - c; }
  else if (type === 1) { pr = r; pc = W - 1 - c; }
  else if (type === 2) { pr = H - 1 - r; pc = c; }
  else { pr = W - 1 - c; pc = H - 1 - r; }
  return pr * W + pc;
}

function bfsField(N, W, H, passable, sources, maxD, scr) {
  // scr 复用缓冲（dist/par/fd/q），避免每源每模式反复分配 → 减少 GC 压力
  const dist = scr.dist.fill(-1), par = scr.par, fd = scr.fd.fill(-1), q = scr.q;
  let qh = 0, qt = 0;
  for (const s of sources) if (s >= 0 && dist[s] < 0) { dist[s] = 0; par[s] = s; q[qt++] = s; }
  while (qh < qt) {
    const cur = q[qh++]; const d = dist[cur]; if (d >= maxD) continue;
    const r = (cur / W) | 0, c = cur % W;
    for (let k = 0; k < 4; k++) {
      const nr = r + DR[k], nc = c + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (dist[ni] >= 0 || !passable[ni]) continue;
      dist[ni] = d + 1; par[ni] = cur; q[qt++] = ni;
      fd[ni] = (par[cur] === cur) ? k : fd[cur]; // 首步方向 O(1) 继承
    }
  }
  return { dist, par, fd, visited: qt };
}

function firstStepDir(par, s, t, W) {
  if (t === s) return -1;
  let cur = t, guard = 0;
  while (par[cur] !== s) { cur = par[cur]; if (cur < 0 || cur === t || ++guard > 2000) return -1; }
  const sr = (s / W) | 0, sc = s % W, fr = (cur / W) | 0, fc = cur % W;
  for (let k = 0; k < 4; k++) if (fr - sr === DR[k] && fc - sc === DC[k]) return k;
  return -1;
}

function dirBetween(a, b, W) {
  const ar = (a / W) | 0, ac = a % W, br = (b / W) | 0, bc = b % W;
  for (let k = 0; k < 4; k++) if (br - ar === DR[k] && bc - ac === DC[k]) return k;
  return -1;
}

function initMem(v) {
  const H = v.armies.length, W = v.armies[0].length, N = H * W;
  return {
    H, W, N, me: v.player, turn: -1,
    cls: new Int8Array(N).fill(-1),      // -1 未见 0 空地 1 山地 2 城市
    lastE: new Int32Array(N), lastET: new Int32Array(N).fill(-1),
    lastC: new Int32Array(N),            // 城市上次见到守军
    myGen: -1, enemyGen: -1, hypos: null, enemySeen: false,
    lastSrc: -1, lastDst: -1,
  };
}

function fallback(v) {
  const H = v.armies.length, W = v.armies[0].length;
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    if (!v.owned_cells[r][c] || v.armies[r][c] <= 1) continue;
    for (let k = 0; k < 4; k++) {
      const nr = r + DR[k], nc = c + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      if (!v.mountains[nr][nc] && !v.structures_in_fog[nr][nc]) return [0, r, c, k, 0];
    }
  }
  return [1, 0, 0, 0, 0];
}

function act(v) {
  try { return decide(v); } catch (e) { return fallback(v); }
}

function decide(v) {
  const H = v.armies.length, W = v.armies[0].length, N = H * W;
  const me = v.player, turn = v.timestep;
  if (!M || M.H !== H || M.W !== W || M.me !== me || turn < M.turn) M = initMem(v);
  const m = M; m.turn = turn;
  // BFS 复用缓冲（eval 沙箱无 Date，无法按墙钟裁剪；降分配降 GC）
  if (!m.scr || m.scr.N !== N) m.scr = { N, pass: new Uint8Array(N), dist: new Int16Array(N), dist2: new Int16Array(N), par: new Int32Array(N), fd: new Int8Array(N), q: new Int32Array(N),
    own: new Uint8Array(N), army: new Int32Array(N), opp: new Uint8Array(N), vis: new Uint8Array(N),
    mount: new Uint8Array(N), castle: new Uint8Array(N), fog: new Uint8Array(N), fogSt: new Uint8Array(N),
    gen: new Uint8Array(N), neut: new Uint8Array(N), supp: new Uint8Array(N),
    estArr: new Float32Array(N), defArr: new Float32Array(N), garArr: new Float32Array(N),
    threat: new Int32Array(N), unseenCnt: new Int16Array(N), ts: new Float32Array(N), frontier: new Uint8Array(N) };
  const scr = m.scr;
  const endgame = turn >= 1200;

  // ---------- 展开视图 ----------
  const own = scr.own, army = scr.army, opp = scr.opp,
    vis = scr.vis, mount = scr.mount, castle = scr.castle,
    fog = scr.fog, fogSt = scr.fogSt, gen = scr.gen,
    neut = scr.neut, supp = scr.supp;
  const hasSupp = !!v.supplied_own_cells;
  for (let r = 0; r < H; r++) {
    const o = v.owned_cells[r], a = v.armies[r], p = v.opponent_cells[r], vs = v.visible_cells[r],
      mt = v.mountains[r], cs = v.castles[r], fg = v.fog_cells[r], fs = v.structures_in_fog[r],
      g = v.generals[r], nt = v.neutral_cells[r], sp = hasSupp ? v.supplied_own_cells[r] : null;
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      own[i] = o[c] ? 1 : 0; army[i] = a[c] | 0; opp[i] = p[c] ? 1 : 0;
      vis[i] = vs[c] ? 1 : 0; mount[i] = mt[c] ? 1 : 0; castle[i] = cs[c] ? 1 : 0;
      fog[i] = fg[c] ? 1 : 0; fogSt[i] = fs[c] ? 1 : 0; gen[i] = g[c] ? 1 : 0;
      neut[i] = nt[c] ? 1 : 0; supp[i] = sp ? (sp[c] ? 1 : 0) : 1;
    }
  }

  // ---------- 更新记忆 ----------
  if (m.myGen < 0) {
    for (let i = 0; i < N; i++) if (gen[i] && own[i]) { m.myGen = i; break; }
    m.hypos = [0, 1, 2, 3].map(t => ({ type: t, cell: pairIdx(t, m.myGen, W, H), alive: true }));
  }
  for (let i = 0; i < N; i++) {
    if (vis[i]) {
      m.cls[i] = mount[i] ? 1 : (castle[i] ? 2 : 0);
      if (opp[i]) { m.lastE[i] = army[i]; m.lastET[i] = turn; m.enemySeen = true; }
      if (castle[i]) m.lastC[i] = army[i];
      if (gen[i] && opp[i]) m.enemyGen = i;
    }
  }
  if (m.enemyGen >= 0 && own[m.enemyGen]) m.enemyGen = -1; // 已被我吃掉
  // 对称假设消去
  if (m.enemyGen < 0 && m.hypos) {
    const alive = m.hypos.filter(h => h.alive);
    if (alive.length > 1) {
      for (const h of alive) {
        if (vis[h.cell] && !(gen[h.cell] && opp[h.cell])) h.alive = false;
      }
      for (let i = 0; i < N; i++) {
        if (m.cls[i] < 0) continue;
        for (const h of alive) {
          if (!h.alive) continue;
          const p = pairIdx(h.type, i, W, H);
          if (p === i || m.cls[p] < 0) continue;
          if (m.cls[p] !== m.cls[i]) h.alive = false;
        }
      }
    }
  }
  const genCands = m.enemyGen >= 0 ? [m.enemyGen]
    : (m.hypos ? m.hypos.filter(h => h.alive).map(h => h.cell) : []);

  // ---------- 敌力估计 ----------
  const estE = i => {
    if (vis[i]) return army[i];
    if (m.lastET[i] >= 0) return m.lastE[i] + (turn - m.lastET[i]) * (m.cls[i] === 2 ? 0.45 : 0.02);
    return 0;
  };
  const garrisonEst = i => vis[i] ? army[i] : (m.lastC[i] > 0 ? m.lastC[i] : 34);
  // 非己格子的防御兵力（0=白送）——预计算成数组，避免热点循环重复函数调用
  const estArr = scr.estArr, defArr = scr.defArr, garArr = scr.garArr;
  estArr.fill(0); defArr.fill(0); garArr.fill(0);
  for (let i = 0; i < N; i++) {
    estArr[i] = opp[i] ? estE(i) : 0;
    garArr[i] = castle[i] ? garrisonEst(i) : 0;
    if (opp[i] && gen[i]) defArr[i] = estArr[i] + 2;
    else if (castle[i]) defArr[i] = Math.max(estArr[i], garArr[i]);
    else if (opp[i]) defArr[i] = estArr[i];
  }
  const defOf = i => defArr[i];

  // ---------- 威胁场（对己方格） ----------
  const threat = scr.threat; threat.fill(0);
  let genDanger = 0;         // 敌接近主将的加权打击力（兵力/距离）
  let genNearDist = 99;
  for (let i = 0; i < N; i++) {
    if (!opp[i]) continue;
    const r = (i / W) | 0, c = i % W, pw = Math.max(0, estE(i) - 1);
    for (let k = 0; k < 4; k++) {
      const nr = r + DR[k], nc = c + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (own[ni] && pw > threat[ni]) threat[ni] = pw;
    }
    if (m.myGen >= 0 && pw > 0) {
      const gd = Math.abs(r - ((m.myGen / W) | 0)) + Math.abs(c - m.myGen % W);
      if (gd < genNearDist) genNearDist = gd;
      const w = pw / Math.max(1, gd);
      if (w > genDanger) genDanger = w;
    }
  }
  const genArmy = m.myGen >= 0 ? army[m.myGen] : 1;
  const enemyNearGen = genDanger > Math.max(3, genArmy * 0.15);
  const genAdjThreat = genDanger > Math.max(12, genArmy * 1.1);

  const emit = (s, d, split) => {
    m.lastSrc = s; m.lastDst = s + DR[d] * W + DC[d];
    return [0, (s / W) | 0, s % W, d, split];
  };

  // ---------- 1) 守将急救 ----------
  if (m.myGen >= 0) {
    const g = m.myGen, G = army[g];
    let worst = -1, worstCell = -1;
    const adjOwn = [];
    const gr = (g / W) | 0, gc = g % W;
    for (let k = 0; k < 4; k++) {
      const nr = gr + DR[k], nc = gc + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (own[ni]) adjOwn.push(ni);
      else if (opp[ni] && estE(ni) - 1 > worst) { worst = estE(ni) - 1; worstCell = ni; }
    }
    if (worst >= G) {  // 敌一击可斩（P=eArmy-1 > G）
      let killer = -1;
      for (const n of adjOwn) if (army[n] - 1 > estE(worstCell)) { if (killer < 0 || army[n] > army[killer]) killer = n; }
      let rein = -1;
      for (const n of adjOwn) { if (army[n] - 1 <= 0) continue; if (rein < 0 || army[n] > army[rein]) rein = n; }
      const reinOK = rein >= 0 && G + army[rein] - 1 >= worst;
      if (killer >= 0 && (army[killer] - 1 > estE(worstCell) + 4 || !reinOK)) {
        const d = dirBetween(killer, worstCell, W); if (d >= 0) { if (globalThis.__dbg) globalThis.__dbgDump = { turn, branch: 'genDefense-kill' }; return emit(killer, d, 0); }
      }
      if (rein >= 0) { const d = dirBetween(rein, g, W); if (d >= 0) { if (globalThis.__dbg) globalThis.__dbgDump = { turn, branch: 'genDefense-rein' }; return emit(rein, d, 0); } }
      if (killer >= 0) { const d = dirBetween(killer, worstCell, W); if (d >= 0) { if (globalThis.__dbg) globalThis.__dbgDump = { turn, branch: 'genDefense-kill2' }; return emit(killer, d, 0); } }
    }
    // 主将反击：邻近敌堆已具威胁（≥0.7G）但主将能吃掉且无第二威胁 → 主动出击清理
    if (worst >= G * 0.7 && G - 1 > estE(worstCell)) {
      let second = 0;
      for (let k = 0; k < 4; k++) {
        const nr = gr + DR[k], nc = gc + DC[k];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const ni = nr * W + nc;
        if (ni !== worstCell && opp[ni]) second = Math.max(second, estE(ni) - 1);
      }
      if (second <= 3) { const d = dirBetween(g, worstCell, W); if (d >= 0) { if (globalThis.__dbg) globalThis.__dbgDump = { turn, branch: 'genAttack' }; return emit(g, d, 0); } }
    }
  }

  // ---------- 2) 斩将 ----------
  if (m.enemyGen >= 0) {
    const e = m.enemyGen, er = (e / W) | 0, ec = e % W;
    let reinf = 0;
    for (let k = 0; k < 4; k++) {
      const nr = er + DR[k], nc = ec + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (opp[ni]) reinf = Math.max(reinf, estE(ni) - 1);
    }
    for (let k = 0; k < 4; k++) {
      const nr = er + DR[k], nc = ec + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (own[ni] && army[ni] - 1 > army[e]) {
        if (army[ni] - 1 > army[e] + reinf || army[ni] - 1 > army[e] + 12) { if (globalThis.__dbg) globalThis.__dbgDump = { turn, branch: 'decap' }; return emit(ni, k ^ 1, 0); }
      }
    }
  }

  // ---------- 3) 统一目标搜索 ----------
  const unseenCnt = scr.unseenCnt; unseenCnt.fill(0);
  for (let i = 0; i < N; i++) {
    if (vis[i]) continue;
    const r = (i / W) | 0, c = i % W;
    for (let k = 0; k < 4; k++) {
      const nr = r + DR[k], nc = c + DC[k];
      if (nr >= 0 && nr < H && nc >= 0 && nc < W) unseenCnt[nr * W + nc]++;
    }
  }
  // 敌格/城之外的自由目标分
  const ts = scr.ts; ts.fill(0);
  const tsWhy = globalThis.__dbg ? new Uint8Array(N) : null;
  const setTs = (i, v, w) => { if (v > ts[i]) { ts[i] = v; if (tsWhy) tsWhy[i] = w; } };
  for (let i = 0; i < N; i++) {
    if (mount[i] || fogSt[i]) continue;
    if (opp[i] && gen[i]) { setTs(i, 1e6, 1); continue; }
    if (castle[i]) { setTs(i, (opp[i] ? 105 : (own[i] ? 0 : 68)) - garrisonEst(i) * 0.3, 2); continue; }
    if (opp[i]) { setTs(i, 6 + estE(i) * 0.7 + (endgame ? 8 : 0), 3); continue; }
    if (fog[i]) { setTs(i, 5.2 + 0.5 * Math.min(4, unseenCnt[i]), 4); continue; }
    if (neut[i]) { setTs(i, 4.4 + 0.4 * Math.min(4, unseenCnt[i]), 5); continue; }
  }
  // 己方伪目标
  for (let i = 0; i < N; i++) {
    if (!own[i]) continue;
    const r = (i / W) | 0, c = i % W;
    let stage = 0;
    for (let k = 0; k < 4; k++) {
      const nr = r + DR[k], nc = c + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (castle[ni] && !own[ni]) {
        const g = garrisonEst(ni);
        if (army[i] - 1 <= g) {
          // 集中兵峰：兵最多的围城格价值最高（而不是亏空最大）
          stage = Math.max(stage, 12 + 34 * Math.min(1, (army[i] - 1) / (g + 1)));
        }
      }
      if (opp[ni] && gen[ni]) stage = Math.max(stage, 16);
    }
    if (threat[i] > army[i] && (army[i] >= 6 || castle[i] || i === m.myGen)) {
      stage = Math.max(stage, 10 + Math.min(army[i], 50) * 0.4 + (castle[i] ? 16 : 0) + (i === m.myGen ? 20 : 0));
    }
    if (i === m.myGen) {
      // 软防：敌打击力超过主将存量时按比例吸引周边兵力回流
      const need = genDanger * 1.6 - army[i];
      let soft = 0;
      if (need > 0) soft = Math.min(130, 30 + need * 1.4);
      else if (enemyNearGen) soft = 30;
      else if (army[i] < 14) soft = 8;
      if (soft > stage) stage = soft;
    } else if (m.myGen >= 0 && own[i]) {
      // 近卫格：主将相邻己格保持一定兵力以便拦截来犯敌堆
      const d2g = Math.abs(r - ((m.myGen / W) | 0)) + Math.abs(c - m.myGen % W);
      if (d2g === 1 && army[i] < Math.max(8, genDanger * 1.6)) {
        stage = Math.max(stage, Math.min(60, 14 + genDanger * 1.4));
      }
    }
    if (stage > ts[i]) { ts[i] = stage; if (tsWhy && !tsWhy[i]) tsWhy[i] = 10; }
  }
  // 断粮口袋：把无供给邻格的兵拉回有供给格
  for (let i = 0; i < N; i++) {
    if (!own[i] || supp[i] || army[i] <= 1) continue;
    const r = (i / W) | 0, c = i % W;
    for (let k = 0; k < 4; k++) {
      const nr = r + DR[k], nc = c + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (own[ni] && supp[ni]) {
        const v2 = 6 + Math.min(30, army[i]) * 0.4;
        if (v2 > ts[ni]) { ts[ni] = v2; if (tsWhy) tsWhy[ni] = 11; }
      }
    }
  }

  // 前线标记：紧邻可进入非己格的己格 = 前线
  const frontier = scr.frontier; frontier.fill(0);
  for (let i = 0; i < N; i++) {
    if (!own[i]) continue;
    const r = (i / W) | 0, c = i % W;
    for (let k = 0; k < 4; k++) {
      const nr = r + DR[k], nc = c + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (!own[ni] && !mount[ni] && !fogSt[ni]) { frontier[i] = 1; break; }
    }
  }
  // 后方己格 → 最近前线的距离场（沿己域走）
  const ownPass = scr.pass;
  for (let i = 0; i < N; i++) ownPass[i] = own[i] ? 1 : 0;
  const frontSrc = [];
  for (let i = 0; i < N; i++) if (frontier[i]) frontSrc.push(i);
  const d2f = bfsField(N, W, H, ownPass, frontSrc, 60, { dist: scr.dist2, par: scr.par, fd: scr.fd, q: scr.q }).dist;

  // 源列表：兵>1 的己格，按兵力降序，限量
  const sources = [];
  for (let i = 0; i < N; i++) if (own[i] && army[i] > 1) sources.push(i);
  sources.sort((a, b) => army[b] - army[a]);
  if (sources.length > 200) sources.length = 200;

  let bestC = null, bestL = null;
  const __cands = [];
  const consider = (score, s, t, d, split, isCap) => {
    if (d < 0) return;
    // 反震荡：完全反转上一步的移动大幅降权
    if (m.lastSrc >= 0 && s === m.lastDst && s + DR[d] * W + DC[d] === m.lastSrc) score *= 0.25;
    if (globalThis.__dbg) __cands.push({score: +score.toFixed(2), s, t, d, split, cap: isCap, why: t >= 0 && tsWhy ? tsWhy[t] : -1});
    if (isCap ? (bestC === null || score > bestC.score) : (bestL === null || score > bestL.score)) {
      if (isCap) bestC = { score, s, t, d, split }; else bestL = { score, s, t, d, split };
    }
  };

  // 主将阈值：开局激进出击，见敌后保留守军；主将邻城且可企及时蓄力攻城
  let genThr = genAdjThreat ? 1e9 : (enemyNearGen ? 1e9 : (m.enemySeen ? 14 : (turn < 60 ? 5 : 9)));
  if (m.myGen >= 0) {
    const gr = (m.myGen / W) | 0, gc = m.myGen % W;
    for (let k = 0; k < 4; k++) {
      const nr = gr + DR[k], nc = gc + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (castle[ni] && !own[ni]) {
        const g = garrisonEst(ni);
        if (g <= Math.max(60, genArmy * 3)) genThr = Math.max(genThr, g + 2);
      }
    }
  }
  // 限算：每回合 BFS 访问总量上限（大图后期抗超时，优先大堆）
  let bfsBudget = N * 80;
  for (const s of sources) {
    const A = army[s];
    const isGen = s === m.myGen;
    if (isGen && A < genThr) continue;
    const ft = frontier[s];
    // 围城锁定：紧邻"即将能吃下"的城的非主将堆 → 不漫游去空地/迷雾，专注攻城
    // 仅当缺口不大时锁定，否则放它去扩张（避免永久冻结唯一机动兵力）
    let siegeLock = false;
    if (!isGen && ft) {
      const r = (s / W) | 0, c = s % W;
      for (let k = 0; k < 4; k++) {
        const nr = r + DR[k], nc = c + DC[k];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const ni = nr * W + nc;
        if (castle[ni] && !own[ni]) {
          const gap = garrisonEst(ni) - (A - 1);
          if (gap > 0 && gap <= 18) { siegeLock = true; break; }
        }
      }
    }
    // 出兵模式：主将总是半军出击（保一半守家）；
    // 非主将仅当有分叉潜力（≥2 个半军可吃的邻格）才追加半军模式，节省一半 BFS
    let forks = 0;
    if (!isGen && A >= 6 && ft) {
      const half = Math.floor(A / 2);
      const sr0 = (s / W) | 0, sc0 = s % W;
      for (let k = 0; k < 4; k++) {
        const nr = sr0 + DR[k], nc = sc0 + DC[k];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const ni = nr * W + nc;
        if (!own[ni] && !mount[ni] && !fogSt[ni] && half > defOf(ni)) forks++;
      }
    }
    // 模式数（不分配对象）：主将固定半兵分兵；非主将可分叉时才评半兵模式
    const nModes = isGen ? 1 : (forks >= 2 ? 2 : 1);
    for (let mi = 0; mi < nModes; mi++) {
      const S = isGen ? (A >> 1) : (mi === 0 ? A - 1 : (A >> 1));
      const modeSplit = (isGen || mi === 1) ? 1 : 0;
      if (S <= 0) continue;
      const pass = scr.pass;
      for (let i = 0; i < N; i++) {
        if (own[i]) { pass[i] = 1; continue; }
        if (mount[i] || fogSt[i]) { pass[i] = 0; continue; }
        pass[i] = S > defArr[i] ? 1 : 0;
      }
      const { dist, par, fd, visited } = bfsField(N, W, H, pass, [s], 42, scr);
      bfsBudget -= visited;
      let bestNonOwn = -1e9;
      for (let t = 0; t < N; t++) {
        if (dist[t] <= 0 || ts[t] <= 0 || own[t]) continue;
        const def = defArr[t];
        if (S <= def) continue;
        const R = S - def;
        let risk = 0;
        const tr = (t / W) | 0, tc = t % W;
        for (let k = 0; k < 4; k++) {
          const nr = tr + DR[k], nc = tc + DC[k];
          if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
          const ni = nr * W + nc;
          if (opp[ni]) risk = Math.max(risk, estArr[ni] - 1);
        }
        let gain = ts[t] / (dist[t] + 1);
        if (siegeLock && !opp[t] && !castle[t]) continue;
        if (risk > R) gain -= Math.min(40, risk - R) * 0.7;
        if (opp[t] && m.myGen >= 0) {
          // 猎杀靠近主将的敌格（阻止散兵汇合斩将）
          const d2g = Math.abs(((t / W) | 0) - ((m.myGen / W) | 0)) + Math.abs((t % W) - (m.myGen % W));
          if (d2g <= 6) gain += (7 - d2g) * 3;
        }
        if (genCands.length && m.enemyGen < 0 && !opp[t]) {
          for (const gc2 of genCands) {
            const d1 = Math.abs(((s / W) | 0) - ((gc2 / W) | 0)) + Math.abs((s % W) - (gc2 % W));
            const d2 = Math.abs(((t / W) | 0) - ((gc2 / W) | 0)) + Math.abs((t % W) - (gc2 % W));
            if (d2 < d1) { gain += 0.9; break; }
          }
        }
        const d = fd[t];
        if (d < 0) continue;
        if (gain > bestNonOwn) bestNonOwn = gain;
        consider(gain + (dist[t] === 1 ? 5 : 0) + (isGen ? 3 : 0), s, t, d, modeSplit, true);
      }
      // 大堆斩首：足够强的非主将堆直接向敌主将候选点穿插（BFS 可穿敌弱格）
      if (!isGen && S >= 20) {
        for (const gc2 of genCands) {
          const dd = dist[gc2];
          if (dd <= 0) continue;
          if (m.enemyGen >= 0 && S <= defOf(gc2) + 4) continue;
          const d = fd[gc2];
          if (d >= 0) consider(16 / (dd + 1), s, gc2, d, modeSplit, true);
        }
      }
      // 己方目标只在全军模式下评估一次（得分与出兵量无关，少跑一遍全图扫描）
      if (mi !== 0) continue;
      for (let t = 0; t < N; t++) {
        if (dist[t] <= 0 || ts[t] <= 0 || !own[t]) continue;
        let gain = ts[t] / (dist[t] + 1);
        if (ft && !(gain > 6 && gain > bestNonOwn)) continue;
        const d = fd[t];
        consider(gain, s, t, d, modeSplit, false);
      }
      if (bfsBudget <= 0) break;
    }
    if (bfsBudget <= 0) break;
    // 削城：两波分摊守军
    if (!isGen) {
      for (let k = 0; k < 4; k++) {
        const nr = ((s / W) | 0) + DR[k], nc = (s % W) + DC[k];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const ni = nr * W + nc;
        if (!castle[ni] || own[ni]) continue;
        const g = garrisonEst(ni), sent = A - 1;
        if (sent <= g && sent >= Math.max(10, g * 0.4)) {
          consider(18, s, ni, k, 0, true);
        }
      }
    }
    // 后方堆：默认向最近前线行军（含 d2f=1 喂入前线格）
    if (!ft && !siegeLock && d2f[s] >= 1) {
      const r = (s / W) | 0, c = s % W;
      let nd = d2f[s], nk = -1;
      for (let k = 0; k < 4; k++) {
        const nr = r + DR[k], nc = c + DC[k];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const ni = nr * W + nc;
        if (own[ni] && d2f[ni] >= 0 && d2f[ni] < nd) { nd = d2f[ni]; nk = k; }
      }
      if (nk >= 0) consider(3, s, -1, nk, 0, false);
    }
  }

  // 撤离：救不回的己格把兵撤到最安全邻格
  for (const s of sources) {
    if (threat[s] <= 0) continue;
    let rein = 0;
    const r = (s / W) | 0, c = s % W;
    for (let k = 0; k < 4; k++) {
      const nr = r + DR[k], nc = c + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (own[ni]) rein = Math.max(rein, army[ni] - 1);
    }
    if (army[s] - 1 + rein >= threat[s]) continue; // 救得回，走正常增援逻辑
    for (let k = 0; k < 4; k++) {
      const nr = r + DR[k], nc = c + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (!own[ni]) continue;
      consider((army[s] - 1) * 0.55 - threat[ni] * 0.5, s, ni, k, 0, false);
    }
  }
  // 无供给口袋撤兵
  for (const s of sources) {
    if (supp[s] || army[s] <= 2) continue;
    const r = (s / W) | 0, c = s % W;
    for (let k = 0; k < 4; k++) {
      const nr = r + DR[k], nc = c + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (own[ni] && supp[ni]) consider(5 + (army[s] - 1) * 0.5, s, ni, k, 0, false);
    }
  }

  // 双轨：占领（非己目标/削城/斩首） vs 后勤（增援/行军/撤离）
  // 有像样占领时优先占领，除非后勤价值显著更高（救大堆/围城关键一口）
  let pick = null, branch = 'none';
  if (bestC && (!bestL || bestL.score <= bestC.score + 8)) { pick = bestC; branch = 'cap'; }
  else if (bestL) { pick = bestL; branch = 'log'; }
  else { pick = bestC; branch = 'cap-only'; }

  if (globalThis.__dbg) {
    __cands.sort((a, b) => b.score - a.score);
    globalThis.__dbgDump = { turn, branch, genDanger, bestC, bestL, top: __cands.slice(0, 8),
      ts, threat, supp, frontier, army, genDanger2: genDanger };
  }
  if (pick && pick.score > 0.5) {
    // 分叉：紧邻占领且留守半军还能吃另一邻格 → 分兵开第二战线
    if (!pick.split && pick.s !== m.myGen && army[pick.s] >= 6) {
      const sr = (pick.s / W) | 0, sc = pick.s % W;
      const tr = sr + DR[pick.d], tc = sc + DC[pick.d];
      if (tr >= 0 && tr < H && tc >= 0 && tc < W) {
        const tIdx = tr * W + tc;
        const half = Math.floor(army[pick.s] / 2);
        if (!own[tIdx] && half > defOf(tIdx)) {
          for (let k = 0; k < 4; k++) {
            const nr = sr + DR[k], nc = sc + DC[k];
            if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
            const ni = nr * W + nc;
            if (ni !== tIdx && !own[ni] && !mount[ni] && !fogSt[ni] && Math.ceil(army[pick.s] / 2) > defOf(ni)) {
              pick.split = 1; break;
            }
          }
        }
      }
    }
    m.lastSrc = pick.s;
    m.lastDst = pick.s + DR[pick.d] * W + DC[pick.d];
    return [0, (pick.s / W) | 0, pick.s % W, pick.d, pick.split];
  }
  return [1, 0, 0, 0, 0];
}

module.exports = { act, reset };
