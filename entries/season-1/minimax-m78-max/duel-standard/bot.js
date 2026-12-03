// minimax-m78-max · v3 「土地优先 + 主城卫戍」
// v2 实测 77.8%，4 局全败在主城被斩。回放证据：
//  (a) 我在 t≈125 后停止扩张去合流抢城（5 城 / 70 地），对手纯铺地（0 城 / 148 地），
//      结果总收入反超；每步价值比较必须把「合流要花多少步」算进去。
//  (b) 主城长期只有 1 兵，大股在 2 步外，敌方 22 兵贴脸时来不及回防。
// v3 假设：土地的单兵/单步回报都高于城（1 兵 1 步换 0.02/回合，城要 ~40 兵 + 十几步），
// 所以默认铺地，只有「直接能斩」或「合流步数很少」才去抢城；同时在主城周围
// 维持一支与敌方总兵力挂钩的卫戍部队，主城只有在卫戍足够时才出兵。
const DR = [-1, 1, 0, 0];
const DC = [0, 0, -1, 1];
const MAX_SRC = 60;
const DEF_FSTR = 42;
const BOOT_LAND = 45;
const HORIZON_CAP = 450;    // 多数对局在 400–700 回合结束，别按 1800 估值
const INCOME_LAND = 0.03;   // 每格普通地：自身 0.02 + 抢走对手 0.01
const INCOME_CITY = 0.5;
const P_STRUCT_CITY = 0.5;  // 迷雾结构里是城的先验。实测扫描：0.25→75.9%，0.35→77.8%，
                            // 0.5→83.3%（中位 94.4），0.7→77.8%（强敌掉到 50）。取 0.5。
const STICKY = 1.25;        // 上一回合的目标给一点惯性，避免来回抖动
const STRUCT_REACH = 99;    // v7a 试过只打 4 步内的迷雾结构：实测 50.0%，强敌档 11.1%。
                            // 结构探索其实是找城的主要手段，砍掉等于自断经济，所以放开。
const ENEMY_LAND_MULT = 1.1; // 敌方地格相对普通地的价值倍数。v8 试过 1.8：实测 75.9%，
                             // 比 1.1 的 83.3% 差（中位线 94.4→72.2），所以保持 1.1。
const GUARD_FRAC = 0.09;    // 卫戍需求 = 敌方可见总兵力的这个比例
const GUARD_PEAK = 1.4;     // 或敌方展示过的最大斩将威胁 × 这个系数，取大者
const GUARD_MAX = 110;
const CITY_GUARD_FRAC = 0.06; // 城市守备同样挂钩敌方总兵力：v5 回放里两座城
const CITY_GUARD_MAX = 60;    // 斩城时只留 1 兵，随后被对手白拿
const CITY_NEAR = 8;

let ST = null;

function mkState(H, W) {
  const N = H * W;
  return {
    H: H, W: W, N: N, turn: -1, maxTurns: 1800, enemyArmy: 0,
    kind: new Int8Array(N), army: new Int32Array(N), city: new Uint8Array(N), gen: new Uint8Array(N),
    def: new Int32Array(N), val: new Float64Array(N), avail: new Int32Array(N),
    dist: new Int32Array(N), par: new Int32Array(N), edist: new Int32Array(N),
    // 两层：0 = 还没并入沿途驻军，1 = 已并入一格。出发格在传播中被屏蔽，
    // 否则路径回到出发格会把自己的兵力重复计入（那正是早期版本无限来回的原因）。
    force: new Int32Array(N * 2), fpar: new Int32Array(N * 2), fsteps: new Int32Array(N * 2),
    fresh: new Int32Array(N * 2), cost: new Int32Array(N * 2),
    inq: new Uint8Array(N * 2), q: [],
    myGen: -1, enemyGen: -1, src: [], blockCell: -1, land: 0, landVal: 0, lastT: -1, peakTh: 0
  };
}

function parse(view, st) {
  const H = st.H, W = st.W;
  const A = view.armies, OW = view.owned_cells, OP = view.opponent_cells, NE = view.neutral_cells;
  const MO = view.mountains, FO = view.fog_cells, SF = view.structures_in_fog, CA = view.castles, GE = view.generals;
  st.myGen = -1; st.enemyGen = -1;
  st.maxTurns = view.maxTurns || 1800;
  st.enemyArmy = view.opponent_army_count || 0;
  let land = 0;
  for (let r = 0; r < H; r++) {
    const a = A[r], ow = OW[r], op = OP[r], ne = NE[r], mo = MO[r], fo = FO[r], sf = SF[r], ca = CA[r], ge = GE[r];
    const base = r * W;
    for (let c = 0; c < W; c++) {
      const i = base + c;
      let k;
      if (ow[c]) k = 0;
      else if (op[c]) k = 1;
      else if (ne[c]) k = 2;
      else if (mo[c]) k = 5;
      else if (sf[c]) k = 7;
      else if (fo[c]) k = 6;
      else k = 5;
      st.kind[i] = k;
      st.army[i] = a[c];
      st.city[i] = ca[c] ? 1 : 0;
      st.gen[i] = ge[c] ? 1 : 0;
      if (k === 0) { land++; if (ge[c]) st.myGen = i; }
      else if (k === 1 && ge[c]) st.enemyGen = i;
    }
  }
  st.land = land;
}

// 从 s 出发的最短路（只绕开已知山地），结果写入 st.dist / st.par。
function bfsFrom(st, s) {
  const H = st.H, W = st.W, kind = st.kind, dist = st.dist, par = st.par;
  dist.fill(-1); par.fill(-1);
  const q = st.q; q.length = 0;
  dist[s] = 0; q.push(s);
  let head = 0;
  while (head < q.length) {
    const u = q[head++];
    const ur = (u / W) | 0, uc = u % W;
    const nd = dist[u] + 1;
    for (let d = 0; d < 4; d++) {
      const vr = ur + DR[d], vc = uc + DC[d];
      if (vr < 0 || vr >= H || vc < 0 || vc >= W) continue;
      const v = vr * W + vc;
      if (dist[v] >= 0 || kind[v] === 5) continue;
      dist[v] = nd; par[v] = u; q.push(v);
    }
  }
}

function build(st) {
  const H = st.H, W = st.W, N = st.N, kind = st.kind, army = st.army;
  const def = st.def, val = st.val, avail = st.avail;
  const remain = st.maxTurns - st.turn;
  const horizon = st.turn < 1200 ? Math.max(100, Math.min(HORIZON_CAP, remain)) : 60;
  const landVal = INCOME_LAND * horizon;
  const cityVal = INCOME_CITY * horizon;
  st.landVal = landVal;
  for (let i = 0; i < N; i++) {
    const k = kind[i];
    if (k === 0) { def[i] = 0; val[i] = 0; avail[i] = army[i]; }
    else if (k === 1) { def[i] = army[i]; avail[i] = 0; val[i] = st.gen[i] ? 1e6 : (st.city[i] ? cityVal * 2 : landVal * ENEMY_LAND_MULT); }
    else if (k === 2) { def[i] = army[i]; avail[i] = 0; val[i] = st.city[i] ? cityVal : landVal; }
    else if (k === 5) { def[i] = 1 << 28; avail[i] = 0; val[i] = 0; }
    else if (k === 6) { def[i] = 0; avail[i] = 0; val[i] = landVal * 0.85; }
    else { def[i] = DEF_FSTR; avail[i] = 0; val[i] = cityVal * P_STRUCT_CITY; }
  }
  // 斩将必须算上敌方的先行增援：防守移动先于斩将结算。
  if (st.enemyGen >= 0) {
    const eg = st.enemyGen, W2 = st.W, H2 = st.H;
    const er = (eg / W2) | 0, ec = eg % W2;
    let adj = 0;
    for (let d = 0; d < 4; d++) {
      const vr = er + DR[d], vc = ec + DC[d];
      if (vr < 0 || vr >= H2 || vc < 0 || vc >= W2) continue;
      const v = vr * W2 + vc;
      if (kind[v] === 1 && army[v] - 1 > adj) adj = army[v] - 1;
    }
    st.def[eg] = army[eg] + adj;
  }
  // 紧贴可见敌军的迷雾平地不盲撞：多半是敌方格子而非空地。
  for (let i = 0; i < N; i++) {
    if (kind[i] !== 6) continue;
    const r = (i / W) | 0, c = i % W;
    let risky = false;
    for (let dr = -2; dr <= 2 && !risky; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const nr = r + dr, nc = c + dc;
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        const j = nr * W + nc;
        if (kind[j] === 1 && army[j] >= 4) { risky = true; break; }
      }
    }
    if (risky) val[i] = 0;
  }
}

// 最大可达兵力松弛：每走一步留 1 兵守格，进攻再扣守军；layer 1 表示已并入一格驻军。
function propagate(st, s) {
  const H = st.H, W = st.W, N = st.N, kind = st.kind, def = st.def, avail = st.avail;
  const force = st.force, fpar = st.fpar, fsteps = st.fsteps, fresh = st.fresh, cost = st.cost, inq = st.inq;
  force.fill(-1); fpar.fill(-1); fsteps.fill(0); fresh.fill(0); cost.fill(0); inq.fill(0);
  const q = st.q; q.length = 0;
  force[s] = avail[s]; fpar[s] = -1;
  q.push(s); inq[s] = 1;
  let head = 0;
  while (head < q.length) {
    const u = q[head++];
    inq[u] = 0;
    const fu = force[u];
    if (fu <= 1) continue;
    const layer = u >= N ? 1 : 0;
    const cell = layer ? u - N : u;
    const ur = (cell / W) | 0, uc = cell % W;
    const nsteps = fsteps[u] + 1;
    for (let d = 0; d < 4; d++) {
      const vr = ur + DR[d], vc = uc + DC[d];
      if (vr < 0 || vr >= H || vc < 0 || vc >= W) continue;
      const v = vr * W + vc;
      const kv = kind[v];
      if (kv === 5 || v === s || v === st.blockCell) continue;
      if (kv === 0) {
        const nf = fu - 1;
        const w0 = v + layer * N;
        if (nf > force[w0]) {
          force[w0] = nf; fpar[w0] = u; fsteps[w0] = nsteps; fresh[w0] = fresh[u]; cost[w0] = cost[u] + 1;
          if (!inq[w0]) { inq[w0] = 1; q.push(w0); }
        }
        if (layer === 0) {
          const w1 = v + N;
          const mf = nf + avail[v];
          if (mf > force[w1]) {
            force[w1] = mf; fpar[w1] = u; fsteps[w1] = nsteps; fresh[w1] = fresh[u]; cost[w1] = cost[u] + 1;
            if (!inq[w1]) { inq[w1] = 1; q.push(w1); }
          }
        }
      } else {
        const dd = def[v];
        if (fu - 1 <= dd) continue;
        const nf = fu - 1 - dd;
        if (nf < 1) continue;
        const w = v + layer * N;
        if (nf > force[w]) {
          force[w] = nf; fpar[w] = u; fsteps[w] = nsteps; fresh[w] = fresh[u] + 1; cost[w] = cost[u] + 1 + dd;
          if (kv !== 7 && !inq[w]) { inq[w] = 1; q.push(w); }
        }
      }
    }
  }
}

// 多源最短路：从所有可见敌格出发，得到每格到最近敌格的距离。
function enemyDistance(st) {
  const H = st.H, W = st.W, N = st.N, kind = st.kind, edist = st.edist;
  edist.fill(-1);
  const q = st.q; q.length = 0;
  for (let i = 0; i < N; i++) {
    if (kind[i] === 1) { edist[i] = 0; q.push(i); }
  }
  let head = 0;
  while (head < q.length) {
    const u = q[head++];
    const ur = (u / W) | 0, uc = u % W;
    const nd = edist[u] + 1;
    for (let d = 0; d < 4; d++) {
      const vr = ur + DR[d], vc = uc + DC[d];
      if (vr < 0 || vr >= H || vc < 0 || vc >= W) continue;
      const v = vr * W + vc;
      if (edist[v] >= 0 || kind[v] === 5) continue;
      edist[v] = nd; q.push(v);
    }
  }
}

function dirBetween(st, a, b) {  const W = st.W;
  const ar = (a / W) | 0, ac = a % W, br = (b / W) | 0, bc = b % W;
  if (br === ar - 1 && bc === ac) return 0;
  if (br === ar + 1 && bc === ac) return 1;
  if (br === ar && bc === ac - 1) return 2;
  if (br === ar && bc === ac + 1) return 3;
  return -1;
}

function firstStepTo(st, s, t) {
  const N = st.N, fpar = st.fpar;
  let cur = t, guard = 0;
  while (fpar[cur] !== s) {
    cur = fpar[cur];
    if (cur < 0 || ++guard > N * 2) return -1;
  }
  if (cur >= N) cur -= N;
  return dirBetween(st, s, cur);
}

function isStrike(st, t) {
  return st.kind[t] !== 0 && (st.city[t] === 1 || st.gen[t] === 1 || st.kind[t] === 7);
}

function decide(st) {
  const H = st.H, W = st.W, N = st.N, kind = st.kind, army = st.army, avail = st.avail;
  build(st);
  const g = st.myGen;

  // 威胁与敌情：按真实最短路算敌方堆到主城的剩余兵力，以及每格到最近敌格的距离。
  let th = 0, nearD = 99;
  enemyDistance(st);
  if (g >= 0) {
    const e = st.edist[g];
    if (e >= 0) nearD = e;
    bfsFrom(st, g);
    for (let i = 0; i < N; i++) {
      if (kind[i] !== 1 || army[i] < 2) continue;
      const d = st.dist[i];
      if (d < 0) continue;
      const f = army[i] - d;
      if (f > th) th = f;
    }
  }
  const genFree = th <= 1;
  st.blockCell = genFree ? -1 : g;
  if (g >= 0 && !genFree) avail[g] = 0;

  // 记住敌方展示过的最大威胁：一次被挡下的斩将之后，敌方会用更大的堆再来，
  // 只按当前视野估计会反复被同一个套路打穿。
  st.peakTh = Math.max(th, st.peakTh * 0.985);

  // 卫戍需求：只有真的看得见敌情时才需要留守。主城出兵只有两种口径：
  // split=0（留 1 兵）或 split=1（留一半）。既然主城产量固定 0.5/回合，
  // 用 split=1 且攒到 2×卫戍再出兵，产出速率不变却能一直留够守军。
  let guardNeed = 0;
  if (nearD <= 12 && st.enemyArmy >= 20) {
    const raw = Math.max(GUARD_FRAC * st.enemyArmy, GUARD_PEAK * st.peakTh);
    guardNeed = Math.max(4, Math.min(GUARD_MAX, Math.round(raw)));
  }
  let guardCell = -1, bestAdj = 0;
  if (g >= 0) {
    const gr = (g / W) | 0, gc = g % W;
    for (let d = 0; d < 4; d++) {
      const vr = gr + DR[d], vc = gc + DC[d];
      if (vr < 0 || vr >= H || vc < 0 || vc >= W) continue;
      const v = vr * W + vc;
      if (kind[v] !== 0 || army[v] <= 1) continue;
      if (army[v] - 1 > bestAdj) { bestAdj = army[v] - 1; guardCell = v; }
    }
  }
  const defense = (g >= 0 ? army[g] : 0) + bestAdj;

  // 立刻有威胁：先把邻格最大的一股调进主城（防守移动先于斩将结算）。
  if (g >= 0 && th > 0 && army[g] < th + 3 && guardCell >= 0) {
    return [0, (guardCell / W) | 0, guardCell % W, dirBetween(st, guardCell, g), 0];
  }
  // 卫戍不足（主城 + 一回合内可调入的邻格）：把最远的大股往主城拉，直到贴住。
  if (g >= 0 && guardNeed > 0 && defense < guardNeed) {
    bfsFrom(st, g);
    let bc = -1, bg = 0;
    for (let i = 0; i < N; i++) {
      if (kind[i] !== 0 || avail[i] < 2) continue;
      const d = st.dist[i];
      if (d < 2) continue;
      const gain = avail[i] - d;
      if (gain > bg) { bg = gain; bc = i; }
    }
    if (bc >= 0) {
      const nx = st.par[bc];
      if (nx >= 0) {
        const d = dirBetween(st, bc, nx);
        if (d >= 0) return [0, (bc / W) | 0, bc % W, d, 0];
      }
    }
  }

  // 主城蓄水池需要多少兵才能斩掉最近的城/结构。
  let genNeed = 60;
  if (g >= 0) {
    bfsFrom(st, g);
    let best = 1e9;
    for (let i = 0; i < N; i++) {
      if (!isStrike(st, i)) continue;
      const d = st.dist[i];
      if (d < 0 || d > 14) continue;
      const need = st.def[i] + d + 2;
      if (need < best) best = need;
    }
    if (best < 1e9) genNeed = best;
  }
  const genBoot = g >= 0 && st.land < BOOT_LAND;
  const genSplit = guardNeed > 0 ? 1 : 0;
  if (g >= 0) {
    if (guardNeed > 0) avail[g] = army[g] >= 2 * guardNeed ? (army[g] >> 1) : 0;
  }
  const genMayMove = genFree || genBoot || (g >= 0 && avail[g] > 0);

  const src = st.src; src.length = 0;
  for (let i = 0; i < N; i++) {
    if (kind[i] !== 0 || avail[i] < 2) continue;
    src.push(i);
  }
  src.sort(function (a, b) { return avail[b] - avail[a] || a - b; });
  if (src.length > MAX_SRC) src.length = MAX_SRC;

  // 城市守备：v6 两版（攒够守备才动 / 靠近敌情就留半军）实测都明显变差，
  // 说明城市全出斩城是当前胜率的主要来源，这里保留常量但不启用。
  const cityReserve = 0;

  let bestScore = 0, bestS = -1, bestD = -1, bestSplit = 0, bestT = -1;
  for (let si = 0; si < src.length; si++) {
    const s = src[si];
    const isCity = st.city[s] === 1 && s !== g;
    if (isCity) {
      // v6 试过「靠近敌情时城市改用 split=1 留一半」：实测 59.3%，比 v5 的 75.9% 差很多
      // —— 斩城兵力被砍半，胜率直接掉。所以城市仍然全出，只靠主城卫戍保护主城。
      void 0;
    }
    propagate(st, s);
    const sizePenalty = 1 / (1 + avail[s] / 40);
    let sc0 = 0, t0 = -1;
    for (let t = 0; t < N; t++) {
      const v = st.val[t];
      if (v <= 0) continue;
      for (let L = 0; L < 2; L++) {
        const w = t + L * N;
        if (st.force[w] < 1) continue;
        const net = v + st.landVal * (st.fresh[w] - 1) - st.cost[w];
        if (net <= 0) continue;
        let sc = net / Math.max(1, st.fsteps[w]);
        if (!isStrike(st, t)) sc *= sizePenalty;
        if (t === st.lastT) sc *= STICKY;
        if (sc > sc0) { sc0 = sc; t0 = w; }
      }
    }
    if (t0 < 0) continue;
    const tCell = t0 >= N ? t0 - N : t0;
    const strike = isStrike(st, tCell);
    let split = 0;
    if (s === g) {
      // 主城：无威胁时可以自由出兵；有卫戍需求时只能 split=1 且必须攒够 2×卫戍。
      if (!genMayMove) continue;
      if (!genBoot && army[g] < genNeed && guardNeed === 0) continue;
      split = genSplit;
    } else if (st.city[s] === 1 && !strike) {
      // 己方城市：0.5/回合的蓄水池，不拿去换普通地；只有明显过量才分一半出去。
      if (army[s] < 90) continue;
      split = 1;
    }
    if (s !== g && st.city[s] === 1 && cityReserve > 0) {
      const e = st.edist[s];
      if (e >= 0 && e <= CITY_NEAR) split = 1;
    }
    void 0;
    const d = firstStepTo(st, s, t0);    if (d < 0) continue;
    if (sc0 > bestScore) { bestScore = sc0; bestS = s; bestD = d; bestSplit = split; bestT = tCell; }
  }

  // 合流斩城：只有当「净收益 / 需要的步数」超过铺地时才值得把队伍聚起来。
  let gScore = 0, gCell = -1, gDir = -1, gT = -1;
  for (let t = 0; t < N; t++) {
    if (!isStrike(st, t) || st.val[t] <= 0) continue;
    bfsFrom(st, t);
    let launch = -1, ld = 1e9;
    for (let i = 0; i < N; i++) {
      if (kind[i] !== 0) continue;
      const d = st.dist[i];
      if (d >= 0 && d < ld) { ld = d; launch = i; }
    }
    if (launch < 0 || ld > 8) continue;
    let pool = 0, contributors = 0, bc = -1, bg = 0;
    for (let i = 0; i < N; i++) {
      if (kind[i] !== 0) continue;
      const d = st.dist[i];
      if (d < 0 || d > 6) continue;
      const a = avail[i];
      if (a < 2) continue;
      const gain = a - d;
      if (gain <= 0) continue;
      pool += gain;
      if (i === g && !genMayMove) continue;
      contributors++;
      if (gain > bg) { bg = gain; bc = i; }
    }
    const need = st.def[t] + 2 + (ld > 1 ? ld - 1 : 0);
    if (pool < need || bc < 0) continue;
    let sc = (st.val[t] - st.def[t]) / (1 + contributors + ld);
    if (t === st.lastT) sc *= STICKY;
    if (sc > gScore) {
      const nx = st.par[bc];
      if (nx < 0) continue;
      const d = dirBetween(st, bc, nx);
      if (d < 0) continue;
      gScore = sc; gCell = bc; gDir = d; gT = t;
    }
  }

  st.lastT = -1;
  if (gCell >= 0 && gScore >= bestScore) { st.lastT = gT; return [0, (gCell / W) | 0, gCell % W, gDir, 0]; }
  if (bestS >= 0) { st.lastT = bestT; return [0, (bestS / W) | 0, bestS % W, bestD, bestSplit]; }
  return null;
}

function act(view) {
  const H = view.armies.length;
  const W = view.armies[0].length;
  if (!ST || ST.H !== H || ST.W !== W || view.timestep <= ST.turn) ST = mkState(H, W);
  ST.turn = view.timestep;
  parse(view, ST);
  const mv = decide(ST);
  if (!mv) return [1, 0, 0, 0, 0];
  return mv;
}

module.exports = {act: act, reset: function () { ST = null; }};
