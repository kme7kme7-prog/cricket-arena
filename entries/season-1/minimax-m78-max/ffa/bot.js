'use strict';
/**
 * minimax-m78-max — 四人将军棋 FFA bot（cricket-arena/ffa-standard-2.0.0）
 *
 * 结构要点：
 *  1) 静态地图推断。地图是严格 90° 旋转对称，四座主城恰好是同一条 4 元旋转轨道，
 *     所以从己方主城坐标就能推出全部三座敌方主城。山/中立城同样按 4 元轨道整体生成，
 *     看到轨道任一成员即可判定整条轨道是山还是城，迷雾里的 structures_in_fog 因此可解。
 *  2) 信念地图。记录每格最后已知的归属/兵力/回合，并记录进攻失败得到的防御下界。
 *  3) 目标系统。中立城与敌方主城是"目标"，每个目标有一张与源格无关的距离场，
 *     兵力不足时沿同一张场向集结格靠拢——同一张场保证单调推进，不会来回抖动。
 *  4) 统一评分 score = value / (armyCost + turnCost * turns)，每回合只挑最优的一步。
 *  5) 防守。主城留守按"可见威胁能带到主城的最大兵力"动态抬升，必要时并入附近兵力。
 *  6) 终局。1200 停产、1400 起衰减，按衰减模型精确计算合并收益，把小兵团并入大兵团。
 */

const DR = [-1, 1, 0, 0];
const DC = [0, 0, -1, 1];
const WAIT = [1, 0, 0, 0, 0];
const T_REVEAL = 1100;
const T_NOCOME = 1200;
const ATTR_STEPS = 41; // 1400,1410,...,1800
const MAXOBJ = 32;

const CFG = {
  gMax: 60,
  openT: 150, openKeep: 1, openSplit0: true,
  shareA: 0.15, shareB: 0.36, shareC: 0.5,
  cityBias: 2.2, contestDur: 0.45, scoutBonus: 2.0, adjKill: 8,
  cityPull: 0.8, cityPullRange: 10, reclaim: 0.8,
  scoutPull: 0.5, scoutRange: 6,
  concGen: 1.5, concOther: 0.7,
  turnCost: 0.3,
  elim: 1400,
  defVal: 40,
  topUp: 6,
  cityDefVal: 8,
  threatKill: 3,
  fogBelief: 0.95,
  fogUnseen: 0.85,
  fogRisky: 0.55,
  margin: 2,
  commit: 1.25,
  reverse: 0.15,
  workLimit: 2600000,
};

let H = 0, W = 0, N = 0, SZ = 0, turn = 0, mySeat = 0, myGen = -1, inited = false;
let army = new Int32Array(0), ow = new Int8Array(0);
let own = new Uint8Array(0), vis = new Uint8Array(0), mnt = new Uint8Array(0);
let fogc = new Uint8Array(0), sif = new Uint8Array(0), cas = new Uint8Array(0);
let gen = new Uint8Array(0), opp = new Uint8Array(0), neu = new Uint8Array(0);
let orbitRep = new Int32Array(0), orbitKind = new Uint8Array(0), orbitGar = new Int32Array(0);
let blocked = new Uint8Array(0), cityKnown = new Uint8Array(0);
let genCell = new Int32Array(4), genCellAlive = new Uint8Array(4), genSeat = new Int8Array(4);
let genIdxOfCell = new Int8Array(0);
let belOwner = new Int8Array(0), belArmy = new Int32Array(0), belSeen = new Int32Array(0);
let failDef = new Int32Array(0), failTurn = new Int32Array(0);
let bonus = new Float64Array(0), risky = new Uint8Array(0), contest = new Uint8Array(0), scout = new Uint8Array(0), cityDef = new Float64Array(0), landDur = new Float64Array(0), pull = new Float64Array(0), cityDist = new Int16Array(0), genDist = new Int16Array(0), surround = new Uint8Array(0);
let q = new Int32Array(0), dist = new Int16Array(0), fdir = new Int8Array(0);
let gDist = new Int16Array(0), gFdir = new Int8Array(0);
let scratchF = new Int8Array(0);
let srcList = new Int32Array(0);
let objCell = new Int32Array(MAXOBJ), objDef = new Int32Array(MAXOBJ);
let objAtk = new Int32Array(MAXOBJ), objNeed = new Int32Array(MAXOBJ);
let objValue = new Float64Array(32), objStage = new Int32Array(MAXOBJ);
let objDistStore = new Int16Array(0);
let objOfCell = new Int32Array(0), stageOf = new Int32Array(0);
let nObj = 0;
const eVisArmy = new Float64Array(4), eVisLand = new Float64Array(4);
const eBelLand = new Float64Array(4), eEstArmy = new Float64Array(4);
const eMaxStack = new Float64Array(4), eMaxStackT = new Int32Array(4);
const eStruct = new Float64Array(4), eVisStruct = new Float64Array(4);
let myArmy = 0, myLand = 0, myStruct = 0;
let commitSrc = -1, commitGoal = -1, commitObj = -1;
let prevSrc = -1, prevDst = -1;
let lastAtkCell = -1, lastAtkSent = 0;
let reqSmooth = 0;
let work = 0;

function alloc() {
  army = new Int32Array(N); ow = new Int8Array(N);
  own = new Uint8Array(N); vis = new Uint8Array(N); mnt = new Uint8Array(N);
  fogc = new Uint8Array(N); sif = new Uint8Array(N); cas = new Uint8Array(N);
  gen = new Uint8Array(N); opp = new Uint8Array(N); neu = new Uint8Array(N);
  orbitRep = new Int32Array(N); orbitKind = new Uint8Array(N); orbitGar = new Int32Array(N);
  blocked = new Uint8Array(N); cityKnown = new Uint8Array(N);
  genIdxOfCell = new Int8Array(N).fill(-1);
  belOwner = new Int8Array(N).fill(-9); belArmy = new Int32Array(N); belSeen = new Int32Array(N).fill(-1);
  failDef = new Int32Array(N); failTurn = new Int32Array(N).fill(-9999);
  bonus = new Float64Array(N); risky = new Uint8Array(N); contest = new Uint8Array(N); scout = new Uint8Array(N); cityDef = new Float64Array(N); landDur = new Float64Array(N); pull = new Float64Array(N); cityDist = new Int16Array(N); genDist = new Int16Array(N); surround = new Uint8Array(N);
  q = new Int32Array(N); dist = new Int16Array(N); fdir = new Int8Array(N);
  gDist = new Int16Array(N); gFdir = new Int8Array(N); scratchF = new Int8Array(N);
  srcList = new Int32Array(N);
  objDistStore = new Int16Array(MAXOBJ * N);
  objOfCell = new Int32Array(N).fill(-1); stageOf = new Int32Array(N).fill(-1);
}

function parseView(view) {
  const a = view.armies;
  H = a.length; W = a[0].length; N = H * W; SZ = H;
  if (army.length !== N) alloc();
  const owv = view.owners, owc = view.owned_cells, vv = view.visible_cells, mv = view.mountains;
  const fv = view.fog_cells, sv = view.structures_in_fog, cv = view.castles, gv = view.generals;
  const pv = view.opponent_cells, nv = view.neutral_cells;
  let i = 0;
  for (let r = 0; r < H; r++) {
    const ra = a[r], ro = owv[r], rw = owc[r], rv = vv[r], rm = mv[r], rf = fv[r];
    const rs = sv[r], rc = cv[r], rg = gv[r], rp = pv[r], rn = nv[r];
    for (let c = 0; c < W; c++, i++) {
      army[i] = ra[c]; ow[i] = ro[c];
      own[i] = rw[c] ? 1 : 0; vis[i] = rv[c] ? 1 : 0; mnt[i] = rm[c] ? 1 : 0;
      fogc[i] = rf[c] ? 1 : 0; sif[i] = rs[c] ? 1 : 0; cas[i] = rc[c] ? 1 : 0;
      gen[i] = rg[c] ? 1 : 0; opp[i] = rp[c] ? 1 : 0; neu[i] = rn[c] ? 1 : 0;
    }
  }
  mySeat = view.player;
  turn = view.timestep;
}

function initGame() {
  myGen = -1;
  for (let i = 0; i < N; i++) if (gen[i] && own[i]) { myGen = i; break; }
  for (let i = 0; i < N; i++) {
    let r = (i / W) | 0, c = i % W, best = i;
    for (let k = 0; k < 4; k++) {
      const idx = r * W + c;
      if (idx < best) best = idx;
      const nr = c, nc = SZ - 1 - r;
      r = nr; c = nc;
    }
    orbitRep[i] = best;
  }
  if (myGen >= 0) {
    let r = (myGen / W) | 0, c = myGen % W;
    for (let k = 0; k < 4; k++) {
      genCell[k] = r * W + c;
      genIdxOfCell[r * W + c] = k;
      const nr = c, nc = SZ - 1 - r;
      r = nr; c = nc;
    }
  } else {
    for (let k = 0; k < 4; k++) genCell[k] = -1;
  }
  for (let k = 0; k < 4; k++) { genSeat[k] = -1; genCellAlive[k] = 0; }
  orbitKind.fill(0); orbitGar.fill(0);
  belOwner.fill(-9); belArmy.fill(0); belSeen.fill(-1);
  failDef.fill(0); failTurn.fill(-9999);
  commitSrc = -1; commitGoal = -1; commitObj = -1;
  prevSrc = -1; prevDst = -1;
  lastAtkCell = -1; lastAtkSent = 0; reqSmooth = 0;
  inited = true;
}

function resolveLastAttack() {
  if (lastAtkCell < 0) return;
  if (!own[lastAtkCell]) {
    const need = lastAtkSent + 1;
    if (need > failDef[lastAtkCell]) failDef[lastAtkCell] = need;
    failTurn[lastAtkCell] = turn;
  }
  lastAtkCell = -1; reqSmooth = 0;
}

function updateKnowledge() {
  for (let i = 0; i < N; i++) {
    if (!vis[i]) continue;
    if (mnt[i]) orbitKind[orbitRep[i]] = 1;
    else if (cas[i]) { orbitKind[orbitRep[i]] = 2; if (ow[i] === -1) orbitGar[orbitRep[i]] = army[i]; }
  }
  for (let i = 0; i < N; i++) {
    const k = orbitKind[orbitRep[i]];
    if (k === 1) { blocked[i] = 1; cityKnown[i] = 0; }
    else if (k === 2) { blocked[i] = 0; cityKnown[i] = 1; }
    else if (sif[i]) { blocked[i] = 1; cityKnown[i] = 0; }
    else { blocked[i] = 0; cityKnown[i] = 0; }
  }
  for (let k = 0; k < 4; k++) {
    const c = genCell[k];
    if (c < 0) { genCellAlive[k] = 0; continue; }
    blocked[c] = 0;
    if (c === myGen) { genCellAlive[k] = own[c] && gen[c] ? 1 : 0; continue; }
    if (vis[c]) {
      genCellAlive[k] = gen[c] ? 1 : 0;
      if (gen[c] && ow[c] >= 0) genSeat[k] = ow[c];
    } else if (belSeen[c] < 0) genCellAlive[k] = 1;
  }
  for (let i = 0; i < N; i++) {
    if (vis[i]) { belOwner[i] = ow[i]; belArmy[i] = army[i]; belSeen[i] = turn; }
  }
}

function computeStats() {
  myArmy = 0; myLand = 0; myStruct = 0;
  for (let p = 0; p < 4; p++) {
    eVisArmy[p] = 0; eVisLand[p] = 0; eBelLand[p] = 0; eMaxStack[p] = 0;
    eStruct[p] = 0; eVisStruct[p] = 0;
  }
  for (let i = 0; i < N; i++) {
    if (own[i]) {
      myArmy += army[i]; myLand++;
      if (cas[i] || i === myGen) myStruct++;
      continue;
    }
    if (vis[i] && ow[i] >= 0) {
      const p = ow[i];
      eVisArmy[p] += army[i]; eVisLand[p]++;
      if (army[i] > eMaxStack[p]) { eMaxStack[p] = army[i]; eMaxStackT[p] = turn; }
      if (cas[i]) eVisStruct[p]++;
    }
    const bo = belOwner[i];
    if (bo >= 0) {
      eBelLand[bo]++;
      if (cityKnown[i]) eStruct[bo]++;
    }
  }
  for (let k = 0; k < 4; k++) {
    if (!genCellAlive[k]) continue;
    const s = genSeat[k];
    if (s >= 0 && s !== mySeat) { eStruct[s]++; if (vis[genCell[k]]) eVisStruct[s]++; }
  }
  for (let p = 0; p < 4; p++) {
    if (p === mySeat) { eEstArmy[p] = myArmy; continue; }
    let est = eVisArmy[p];
    if (eVisLand[p] > 0) est = eVisArmy[p] * (eBelLand[p] / eVisLand[p]);
    est += (eStruct[p] - eVisStruct[p]) * 0.5 * turn;
    if (est < eVisArmy[p]) est = eVisArmy[p];
    eEstArmy[p] = est;
  }
}

function bfs(src, srcArmy, dArr, fArr) {
  dArr.fill(-1);
  let head = 0, tail = 0;
  q[tail++] = src; dArr[src] = 0; fArr[src] = -1;
  while (head < tail) {
    const cur = q[head++];
    const cr = (cur / W) | 0, cc = cur % W;
    const nd = dArr[cur] + 1;
    for (let k = 0; k < 4; k++) {
      const nr = cr + DR[k], nc = cc + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (dArr[ni] >= 0 || blocked[ni]) continue;
      if (opp[ni] && army[ni] >= srcArmy) continue;
      dArr[ni] = nd;
      fArr[ni] = cur === src ? k : fArr[cur];
      q[tail++] = ni;
    }
    work += 4;
  }
}

function stepByField(field, s) {
  const r = (s / W) | 0, c = s % W;
  let best = -1, bv = field[s];
  if (bv < 0) return -1;
  for (let k = 0; k < 4; k++) {
    const nr = r + DR[k], nc = c + DC[k];
    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
    const v = field[nr * W + nc];
    if (v >= 0 && v < bv) { bv = v; best = k; }
  }
  return best;
}

// 第一跳是否真的打得下来：进攻失败会全损派出兵力，所以每个候选都要过这一关。
function firstStepOk(s, dir, av) {
  const tg = s + DR[dir] * W + DC[dir];
  if (own[tg]) return true;
  if (vis[tg]) return av > army[tg];
  const bo = belOwner[tg];
  if (bo >= 0 && bo !== mySeat) return av > belArmy[tg] + 2;
  return true;
}

// 沿目标距离场实际走一遍，扣除沿途非己方格的守军，得到真正到达目标的兵力。
function pathArrive(field, s, av) {
  let cur = s, a = av, steps = 0, guard = 0;
  while (guard++ < 400) {
    const dir = stepByField(field, cur);
    if (dir < 0) return 0;
    const nx = cur + DR[dir] * W + DC[dir];
    if (steps > 0) a -= 1;
    if (a <= 0) return 0;
    if (!own[nx] && field[nx] > 0) {
      const d = vis[nx] ? army[nx] : (belOwner[nx] >= 0 && belOwner[nx] !== mySeat ? belArmy[nx] : 0);
      a -= d;
      if (a <= 0) return 0;
    }
    cur = nx; steps++;
    if (field[cur] <= 0) break;
  }
  return a;
}

function retain(a) {
  if (a <= 1) return a;
  let x = a;
  for (let k = 0; k < ATTR_STEPS; k++) {
    if (x <= 1) break;
    x -= Math.max(1, Math.floor(x * 0.02));
    if (x < 1) x = 1;
  }
  return x;
}

function computeBonus() {
  for (let i = 0; i < N; i++) {
    let b = 1, rk = 0, ct = 0;
    const r = (i / W) | 0, c = i % W;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
      if (!dr && !dc) continue;
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      const near = dr === 0 || dc === 0;
      if (near && Math.abs(dr) + Math.abs(dc) === 1) {
        if (sif[ni] && orbitKind[orbitRep[ni]] === 0) { if (b < 1.25) b = 1.25; }
        else if (cityKnown[ni] && !own[ni]) { if (b < 1.15) b = 1.15; }
      }
      const bo = belOwner[ni];
      if (bo >= 0 && bo !== mySeat && turn - belSeen[ni] <= 30) {
        if (Math.abs(dr) <= 1 && Math.abs(dc) <= 1) rk = 1;
        ct = 1;
      }
    }
    bonus[i] = b; risky[i] = rk; contest[i] = ct;
  }
  // 贴到敌方主城旁边可以白拿守军情报，为斩将决策提供真实依据
  for (let k = 0; k < 4; k++) {
    if (!genCellAlive[k]) continue;
    const g = genCell[k];
    if (g < 0 || own[g]) continue;
    const r = (g / W) | 0, c = g % W;
    for (let k2 = 0; k2 < 4; k2++) {
      const nr = r + DR[k2], nc = c + DC[k2];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (!own[ni]) { scout[ni] = 1; if (bonus[ni] < CFG.scoutBonus) bonus[ni] = CFG.scoutBonus; }
    }
  }
}

function buildObjectives(t, tRemain) {
  nObj = 0;
  objOfCell.fill(-1);
  stageOf.fill(-1);
  for (let i = 0; i < N; i++) {
    if (!cityKnown[i] || own[i]) continue;
    const gk = genIdxOfCell[i];
    if (gk >= 0 && genCellAlive[gk]) continue;
    let def;
    if (vis[i]) def = army[i];
    else if (belSeen[i] >= 0 && belOwner[i] >= 0) def = belArmy[i] + 0.5 * (t - belSeen[i]);
    else { const g = orbitGar[orbitRep[i]]; def = g > 0 ? g : 45; }
    if (failDef[i] > 0) {
      const f = failDef[i] + Math.floor(0.5 * Math.max(0, t - failTurn[i]));
      if (f > def) def = f;
    }
    const val = (tRemain / 2 + 1 - def) * CFG.cityBias;
    if (val <= 0 || nObj >= MAXOBJ - 4) continue;
    objCell[nObj] = i; objDef[nObj] = def;
    objAtk[nObj] = def + CFG.margin + 1;
    objValue[nObj] = val;
    objOfCell[i] = nObj; nObj++;
  }
  let maxEst = 0, maxLand = 0;
  for (let p = 0; p < 4; p++) if (p !== mySeat) {
    if (eEstArmy[p] > maxEst) maxEst = eEstArmy[p];
    if (eBelLand[p] > maxLand) maxLand = eBelLand[p];
  }
  for (let k = 0; k < 4; k++) {
    if (!genCellAlive[k] || nObj >= MAXOBJ) continue;
    const c = genCell[k];
    if (c < 0 || own[c]) continue;
    // 只有掌握到主城守军情报时才把斩将当作目标，避免在迷雾里为幻想目标集结。
    const seen = vis[c] || (belSeen[c] >= 0 && t - belSeen[c] <= 25);
    if (!seen) continue;
    const s = genSeat[k];
    let def;
    if (vis[c]) def = army[c];
    else def = belArmy[c] + 0.5 * (t - belSeen[c]);
    if (failDef[c] > 0) { const f = failDef[c] + Math.floor(0.5 * Math.max(0, t - failTurn[c])); if (f > def) def = f; }
    const Ae = s >= 0 ? eEstArmy[s] : maxEst;
    const Le = s >= 0 ? eBelLand[s] : maxLand;
    const Ce = s >= 0 ? eStruct[s] : 1;
    const val = Ae * 0.5 - 1.5 * def + Le * (1 + tRemain / 50) + Ce * (tRemain / 2) + CFG.elim;
    if (val <= 0) continue;
    objCell[nObj] = c; objDef[nObj] = def;
    objAtk[nObj] = Math.ceil(def * 1.25) + CFG.margin;
    objValue[nObj] = val;
    objOfCell[c] = nObj; nObj++;
  }
  for (let o = 0; o < nObj; o++) {
    const field = objDistStore.subarray(o * N, (o + 1) * N);
    bfs(objCell[o], objAtk[o] + 1, field, scratchF);
    let best = -1, bd = 1e9;
    for (let i = 0; i < N; i++) {
      if (!own[i]) continue;
      const d = field[i];
      if (d >= 1 && d < bd) { bd = d; best = i; }
    }
    objStage[o] = best;
    objNeed[o] = objAtk[o] + (best >= 0 ? bd : 0);
    if (best >= 0) {
      const cur = stageOf[best];
      if (cur < 0 || objValue[o] > objValue[cur]) stageOf[best] = o;
    }
  }
}

// 到最近未占城市的距离场：扩张向城市靠拢。城市每 2 回合 +1，是整局最值钱的资产，
// 而城市是从贴着空地的山里雕出来的、散落在全图，纯"就近占地"会离它越来越远。
function computeCityPull() {
  pull.fill(1);
  cityDist.fill(-1);
  let head = 0, tail = 0;
  for (let i = 0; i < N; i++) {
    if (!cityKnown[i] || own[i]) continue;
    const gk = genIdxOfCell[i];
    if (gk >= 0 && genCellAlive[gk]) continue;
    cityDist[i] = 0; q[tail++] = i;
  }
  if (!tail) return;
  while (head < tail) {
    const cur = q[head++];
    const cr = (cur / W) | 0, cc = cur % W;
    const nd = cityDist[cur] + 1;
    for (let k = 0; k < 4; k++) {
      const nr = cr + DR[k], nc = cc + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (cityDist[ni] >= 0 || blocked[ni]) continue;
      cityDist[ni] = nd; q[tail++] = ni;
    }
  }
  for (let i = 0; i < N; i++) {
    const d = cityDist[i];
    if (d < 0 || d > CFG.cityPullRange) continue;
    pull[i] = 1 + CFG.cityPull * (1 - d / CFG.cityPullRange);
  }
}

// 侦察牵引：向敌方主城方向扩张。贴到主城旁边就能看到守军，斩将目标才允许成立；
// 否则我们整局都拿不到任何一次斩将，只能被动挨打。
function computeScoutPull() {
  genDist.fill(-1);
  let head = 0, tail = 0;
  for (let k = 0; k < 4; k++) {
    if (!genCellAlive[k]) continue;
    const g = genCell[k];
    if (g < 0 || own[g]) continue;
    genDist[g] = 0; q[tail++] = g;
  }
  if (!tail) return;
  while (head < tail) {
    const cur = q[head++];
    const cr = (cur / W) | 0, cc = cur % W;
    const nd = genDist[cur] + 1;
    for (let k = 0; k < 4; k++) {
      const nr = cr + DR[k], nc = cc + DC[k];
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      if (genDist[ni] >= 0 || blocked[ni]) continue;
      genDist[ni] = nd; q[tail++] = ni;
    }
  }
  for (let i = 0; i < N; i++) {
    const d = genDist[i];
    if (d < 0 || d > CFG.scoutRange) continue;
    const p = 1 + CFG.scoutPull * (1 - d / CFG.scoutRange);
    if (p > pull[i]) pull[i] = p;
  }
}

function decide(view) {
  parseView(view);
  if (!inited || turn === 0) initGame();
  if (myGen < 0) return WAIT;
  resolveLastAttack();
  updateKnowledge();
  computeStats();
  work = 0;

  const t = turn;
  const tRemain = Math.max(0, T_NOCOME - t);
  const vLand = 1 + tRemain / 50;
  const endgame = t >= T_NOCOME;

  bfs(myGen, 1e9, gDist, gFdir);

  // 主城防御需求：可见/近期已知敌方兵团能带到主城的最大兵力
  // 半径取 13：敌方常在视野外集结后一波推进，只看 9 格会来不及反应。
  let req = 0, sumNear = 0;
  for (let i = 0; i < N; i++) {
    let a = -1;
    if (vis[i]) { if (ow[i] >= 0 && ow[i] !== mySeat) a = army[i]; }
    else {
      const bo = belOwner[i];
      if (bo >= 0 && bo !== mySeat && t - belSeen[i] <= 40) a = belArmy[i];
    }
    if (a < 0) continue;
    const d = gDist[i];
    if (d < 0 || d > 13) continue;
    const v = a - d;
    if (v > req) req = v;
    if (d <= 6) sumNear += a;
  }
  req = req > 0 ? req * 1.2 + 3 : 0;
  const multi = 0.35 * sumNear;
  if (multi > req) req = multi;
  if (t >= T_REVEAL) {
    let mx = 0, sum = 0;
    for (let i = 0; i < N; i++) {
      if (ow[i] < 0 || ow[i] === mySeat) continue;
      const d = gDist[i];
      if (d < 0) continue;
      const v = army[i] - d;
      if (v > mx) mx = v;
      if (d <= 6) sum += army[i];
    }
    if (mx * 1.15 + 4 > req) req = mx * 1.15 + 4;
    if (0.35 * sum > req) req = 0.35 * sum;
  }

  // 主城到最近未占格的距离：决定脉冲规模
  let dFront = 30;
  for (let i = 0; i < N; i++) {
    if (own[i] || blocked[i] || cityKnown[i]) continue;
    const d = gDist[i];
    if (d >= 0 && d < dFront) dFront = d;
  }

  // 期望驻军：平滑后的可见威胁 > 自身兵力占比 > 随时间增长的底线
  if (req > reqSmooth) reqSmooth = req; else reqSmooth = reqSmooth * 0.95;
  const gFloor = t < CFG.openT ? CFG.openKeep : 6 + 0.05 * t;
  const share = t < CFG.openT ? 0 : (t < 300 ? CFG.shareA : (t < T_REVEAL ? CFG.shareB : CFG.shareC));
  let defWant = gFloor;
  if (share * myArmy > defWant) defWant = share * myArmy;
  if (reqSmooth > defWant) defWant = reqSmooth;
  if (defWant > 0.85 * myArmy) defWant = 0.85 * myArmy;
  if (defWant < 1) defWant = 1;
  // 脉冲规模：主城到最近未占格越远，一次派出的兵团要越大才能摊薄路途损耗
  let wantPulse = dFront + 8;
  if (wantPulse < 8) wantPulse = 8;
  if (wantPulse > 40) wantPulse = 40;
  // 贴到主城旁边的敌方兵团：绝不能让主城空着。开局用全出换速度时主城会只剩 1 兵，
  // 被贴脸就等于直接淘汰（实测最早第 51 回合）。
  let adjThreat = 0;
  for (let i = 0; i < N; i++) {
    let a = -1;
    if (vis[i]) { if (ow[i] >= 0 && ow[i] !== mySeat) a = army[i]; }
    else { const bo = belOwner[i]; if (bo >= 0 && bo !== mySeat && t - belSeen[i] <= 25) a = belArmy[i]; }
    if (a < 0) continue;
    const d = gDist[i];
    if (d >= 0 && d <= 3) { const v = a - d; if (v > adjThreat) adjThreat = v; }
  }
  if (adjThreat > 0) { const need = adjThreat + 4; if (need > defWant) defWant = need; }
  const genArmy = army[myGen];
  const defNeed = req - genArmy;

  // 己方城市驻军：城市每 2 回合 +1，是最值钱的结构，不能被顺手抽空
  for (let i = 0; i < N; i++) cityDef[i] = 0;
  for (let i = 0; i < N; i++) {
    if (!own[i] || !cas[i] || i === myGen) continue;
    const r = (i / W) | 0, c = i % W;
    let th = 0;
    for (let dr = -4; dr <= 4; dr++) for (let dc = -4; dc <= 4; dc++) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
      const ni = nr * W + nc;
      let a = -1;
      if (vis[ni]) { if (ow[ni] >= 0 && ow[ni] !== mySeat) a = army[ni]; }
      else { const bo = belOwner[ni]; if (bo >= 0 && bo !== mySeat && t - belSeen[ni] <= 40) a = belArmy[ni]; }
      if (a < 0) continue;
      const v = a - (Math.abs(dr) + Math.abs(dc));
      if (v > th) th = v;
    }
    cityDef[i] = th * 1.3 + 8;
  }

  buildObjectives(t, tRemain);
  computeBonus();
  computeCityPull();
  computeScoutPull();
  for (let i = 0; i < N; i++) {
    let c = 0;
    if (opp[i]) {
      const r = (i / W) | 0, cc = i % W;
      for (let k = 0; k < 4; k++) {
        const nr = r + DR[k], nc = cc + DC[k];
        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
        if (own[nr * W + nc]) c++;
      }
    }
    surround[i] = c;
  }
  // 侦察格不吃争夺折扣：贴到敌方主城旁边换来的守军情报比那一格土地本身值钱
  for (let i = 0; i < N; i++) landDur[i] = (contest[i] && !scout[i]) ? CFG.contestDur : 1;

  let nSrc = 0;
  for (let i = 0; i < N; i++) if (own[i] && army[i] > 1) srcList[nSrc++] = i;

  let bestScore = 0, bestSrc = -1, bestDir = -1, bestSplit = 0, bestGoal = -1, bestObj = -1, bestAv = 0;
  const genRet = endgame ? retain(genArmy) : 0;

  for (let si = 0; si < nSrc; si++) {
    if (work > CFG.workLimit && bestSrc >= 0) break;
    const s = srcList[si];
    const A = army[s];
    const isGen = s === myGen;
    let av, split;
    if (isGen) {
      if (endgame) continue;
      // 开局威胁极低时用全出（留 1）换最大扩张速度；一旦期望驻军抬升就改回半军。
      if (CFG.openSplit0 && A - 1 >= wantPulse && defWant <= 1 && adjThreat === 0) { av = A - 1; split = 0; }
      else {
        av = A >> 1;
        if (av < 1 || A - av < defWant) continue;
        split = 1;
      }
    } else {
      av = A - 1;
      if (av < 1) continue;
      if (cityDef[s] > 0 && A - av < cityDef[s]) continue;
      split = 0;
    }
    const srcRet = endgame ? retain(av) : 0;

    // (a) 目标：直接进攻 / 向集结格靠拢 —— 走目标自己的距离场
    for (let o = 0; o < nObj; o++) {
      const field = objDistStore.subarray(o * N, (o + 1) * N);
      const dObj = field[s];
      if (dObj < 1) continue;
      let val = 0, cost = 0, d = 0, kind = '';
      if (av - dObj + 1 >= objAtk[o]) {
        // 便宜估计通过后，实际沿路径走一遍，扣掉沿途守军，避免必败的进攻
        const real = pathArrive(field, s, av);
        if (real < objAtk[o]) continue;
        if (t - failTurn[objCell[o]] < 12 && real < objAtk[o] * 1.3) continue;
        val = objValue[o]; cost = objDef[o] + dObj; d = dObj; kind = 'obj';
      } else {
        const st = objStage[o];
        if (st < 0 || st === s) continue;
        const dSt = field[st];
        if (dSt < 0 || dSt >= dObj) continue;
        const d2 = dObj - dSt;
        const arr2 = av - d2 + 1;
        if (arr2 < 1) continue;
        const lack = objNeed[o] - army[st];
        if (lack <= 0) continue;
        val = arr2 * objValue[o] / objNeed[o]; cost = av; d = d2; kind = 'gather';
      }
      if (val <= 0) continue;
      const dir = stepByField(field, s);
      if (dir < 0 || !firstStepOk(s, dir, av)) continue;
      let sc = val / (cost + CFG.turnCost * (d + 1));
      if (s === commitSrc && o === commitObj) sc *= CFG.commit;
      const tg = s + DR[dir] * W + DC[dir];
      if (s === prevDst && tg === prevSrc) sc *= CFG.reverse;
      if (sc > bestScore) {
        bestScore = sc; bestSrc = s; bestDir = dir; bestSplit = split; bestAv = av;
        bestGoal = objCell[o]; bestObj = o;
      }
    }

    // (b) 防守：并入主城。价值按"缺口占需求的比例"缩放——2 兵的缺口不值得花掉一整回合。
    if (s !== myGen) {
      const dg = gDist[s];
      if (dg >= 1) {
        const arr = av - dg + 1;
        let val = 0, cost = 1;
        if (defNeed > 0) {
          let urg = defNeed / (0.4 * req);
          if (urg > 1) urg = 1;
          val = CFG.defVal * arr * urg;
        } else if (genArmy < defWant) val = CFG.topUp * arr;
        else if (endgame) {
          const ben = retain(genArmy + arr) + 1 - genRet - srcRet;
          val = ben;
        }
        if (val > 0) {
          const dir = stepByField(gDist, s);
          if (dir >= 0 && firstStepOk(s, dir, av)) {
            let sc = val / (cost + CFG.turnCost * (dg + 1));
            const tg = s + DR[dir] * W + DC[dir];
            if (s === prevDst && tg === prevSrc) sc *= CFG.reverse;
            if (sc > bestScore) {
              bestScore = sc; bestSrc = s; bestDir = dir; bestSplit = split; bestAv = av;
              bestGoal = myGen; bestObj = -1;
            }
          }
        }
      }
    }

    // (c) 扩张、城市增援与终局合并：源格自己的 BFS
    bfs(s, A, dist, fdir);
    for (let i = 0; i < N; i++) {
      const d = dist[i];
      if (d < 1) continue;
      const arr = av - d + 1;
      if (arr < 1) continue;
      let val = 0, cost = 0, kind = '';
      if (own[i]) {
        if (cityDef[i] > army[i] && !endgame) {
          val = CFG.cityDefVal * arr; cost = 1; kind = 'cdef';
        } else if (!endgame) {
          // 集结：把零散小兵团并入主城或更大的兵团。扩张没得选时才轮到它，
          // 但它同时抬高主城防御和斩将可用兵力。
          if (army[i] < arr * 2 || arr > 14) continue;
          if (i !== myGen && contest[s]) continue;
          val = (i === myGen ? CFG.concGen : CFG.concOther) * arr; cost = 1; kind = 'conc';
        } else {
          if (i === myGen) continue;
          if (army[i] <= arr) continue;
          const ben = retain(army[i] + arr) + 1 - retain(army[i]) - srcRet;
          if (ben <= 0) continue;
          val = ben; cost = 1; kind = 'con';
        }
      } else if (objOfCell[i] >= 0 || cityKnown[i]) {
        continue;
      } else if (vis[i]) {
        if (ow[i] === -1) { val = vLand * bonus[i] * landDur[i] * pull[i]; cost = 1; kind = 'nland'; }
        else {
          const e = army[i];
          if (arr <= e) continue;
          val = vLand * 1.5 * bonus[i] * landDur[i] * pull[i] - e; cost = e + 1; kind = 'eland';
          const gd = gDist[i];
          if (gd >= 0 && gd <= 3) val += CFG.threatKill * e;
          // 已经贴到主城旁边的敌方兵团：能吃掉就优先吃掉，直接解除威胁
          if (gd === 1 && arr > e * 1.2 + 1) val += CFG.adjKill * e;
          if (surround[i] >= 3) val += CFG.reclaim * vLand;
        }
      } else {
        const bo = belOwner[i];
        if (bo === -1) { val = vLand * CFG.fogBelief * bonus[i] * landDur[i] * pull[i]; cost = 1; kind = 'fland'; }
        else if (bo >= 0 && bo !== mySeat) {
          const e = belArmy[i];
          if (arr <= e + CFG.margin) continue;
          val = vLand * 1.5 * bonus[i] * landDur[i] * pull[i] - e; cost = e + 1; kind = 'feland';
        } else {
          if (risky[i]) { if (arr < 6) continue; val = vLand * CFG.fogRisky * bonus[i] * landDur[i] * pull[i]; }
          else { if (arr < 2) continue; val = vLand * CFG.fogUnseen * bonus[i] * landDur[i] * pull[i]; }
          cost = 1; kind = 'fuland';
        }
      }
      if (val <= 0) continue;
      const dir = fdir[i];
      if (dir < 0 || !firstStepOk(s, dir, av)) continue;
      let sc = val / (cost + CFG.turnCost * (d + 1));
      if (s === commitSrc && i === commitGoal && bestObj < 0) sc *= CFG.commit;
      const tg = s + DR[dir] * W + DC[dir];
      if (s === prevDst && tg === prevSrc) sc *= CFG.reverse;
      if (sc > bestScore) {
        bestScore = sc; bestSrc = s; bestDir = dir; bestSplit = split; bestAv = av;
        bestGoal = i; bestObj = -1;
      }
    }
    work += N;
  }

  if (bestSrc < 0 || bestDir < 0) {
    commitSrc = -1; commitGoal = -1; commitObj = -1;
    prevSrc = -1; prevDst = -1;
    return WAIT;
  }
  const tgt = bestSrc + DR[bestDir] * W + DC[bestDir];
  prevSrc = bestSrc; prevDst = tgt;
  commitSrc = bestSrc; commitGoal = bestGoal; commitObj = bestObj;
  if (!own[tgt]) { lastAtkCell = tgt; lastAtkSent = bestAv; } else { lastAtkCell = -1; }
  return [0, (bestSrc / W) | 0, bestSrc % W, bestDir, bestSplit];
}

function act(view) {
  try {
    const m = decide(view);
    if (Array.isArray(m) && m.length === 5) return m;
    return WAIT;
  } catch (e) {
    return WAIT;
  }
}

function reset() {
  inited = false;
  commitSrc = -1; commitGoal = -1; commitObj = -1;
  prevSrc = -1; prevDst = -1;
  lastAtkCell = -1; reqSmooth = 0;
}

module.exports = { act, reset };
