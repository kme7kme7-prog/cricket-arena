'use strict';
// 四人将军棋机器人 · 最终稿
//
// 核心判断（来自 100+ 局官方回放与逐回合复盘）：
// 1. 名次分几乎全部由“活到最后”决定：存活局平均 2.9/3 分，被淘汰局约 1.0/3 分。
//    因此主城的兵是保险而不是可随便消耗的资源 —— 主城被夺会立刻丢掉一半兵力与全部领地。
// 2. 领地每 50 回合全线 +1，城市每 2 回合 +1；前期铺地是最划算的经济投资。
// 3. 一次移动只能从一个格子出兵，"倾巢(留1)" 与 "半军" 是仅有的两档，
//    所以铺地要么用 1 兵长蛇推进，要么让产兵格自己把兵送到前线。
//
// 因此策略是三段的：
//   A. 开局 ~100 回合：主城几乎不留兵，全力铺地（earlyPct 很小）。
//   B. 之后：主城按“总兵力比例 + 上限”蓄兵，形成难以斩首的堡垒（cap 300），
//      剩余兵力由领地收入自然产生，用来继续铺地、抢城、清边。
//   C. 任何时刻：能一击斩将就立刻斩（无视守军下限）；能一击夺城就夺。
//      够打的城池/敌将会让结构把兵推过去，够不到就继续蓄。
// 另外：结构蓄兵是按“总兵力比例”判定的，所以主城一旦持有该比例就会冻结不再出兵 ——
// 这是刻意的：它就是那座不能丢的堡垒。

// 参数表（经本地 108 局循环赛 + 官方 sweep 的 paired 对比确定；均已固化）
const CFG = {
  garrisonPct: 0.9,   // 主城保留我方总兵力的比例
  garrisonMin: 2,      // 主城最低保留
  garrisonCap: 300,    // 主城保留上限
  flow: 1,             // 主城兵经内部调动流向前线（1=是）
  flowMin: 3,          // 内部调动最低兵力
  strikeReq: 1.0,      // 出击所需兵力系数（相对 def+1+dist）
  gatherMin: 25,       // 汇聚（向目标靠拢）的最低叠兵
  gatherW: 0.15,       // 汇聚权重
  expandW: 1.0,        // 铺地权重
  expandBase: 0,       // 铺地基础加分
  attackW: 1.5,        // 进攻敌方格权重
  riskyW: 0.3,         // 敌兵贴脸的惩罚权重
  shareFrac: 0.24,     // 达到开放格比例后进入军事期
  generalSaveAt: 20,   // 主城蓄兵阈值（0=从不蓄兵）
  citySaveAt: 10,      // 城市蓄兵阈值（0=从不蓄兵）
  killOverride: 1,     // 立即斩将时无视守军下限
  lateRelease: 0,      // releaseTurn 之后对可见敌将出击时释放守军
  releaseTurn: 1100,
  hoardStart: 100,       // 从该回合起切换到蓄兵比例（0=一直蓄兵）
  earlyPct: 0.05,      // hoardStart 之前的保留比例
  borderDef: 0,        // 边境被压制时增援（1=开）
  genValue: 3500,      // 敌将作为目标的基础价值（略高于城：斩将=领地+半兵+除名）
  cityW: 1.0,          // 城目标价值系数
};

const DR = [-1, 1, 0, 0];
const DC = [0, 0, -1, 1];

let MEM = null;

function reset() { MEM = null; }

function act(view) {
  const AA = view.armies, OO = view.owners, VV = view.visible_cells;
  const MM = view.mountains, CC = view.castles, GG = view.generals;
  const h = AA.length, w = AA[0].length, N = h * w;
  const me = view.player | 0, t = view.timestep | 0;

  if (!MEM || MEM.h !== h || MEM.w !== w || t <= MEM.turn) {
    MEM = {h: h, w: w, terrain: new Int8Array(N), enemyGen: [-1, -1, -1, -1], turn: -1};
  }
  MEM.turn = t;
  const terr = MEM.terrain;

  const army = new Int32Array(N);
  const own = new Int8Array(N);
  const vis = new Uint8Array(N);
  const city = new Uint8Array(N);
  const isGen = new Uint8Array(N);
  const mine = [];
  let myGen = -1;

  for (let r = 0; r < h; r++) {
    const ar = AA[r], orow = OO[r], vrow = VV[r], mrow = MM[r], crow = CC[r], grow = GG[r];
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      const o = orow[c] | 0;
      const v = vrow[c] ? 1 : 0;
      army[i] = ar[c] | 0;
      own[i] = o;
      vis[i] = v;
      city[i] = crow[c] ? 1 : 0;
      isGen[i] = grow[c] ? 1 : 0;
      if (v) {
        if (mrow[c]) terr[i] = 2;
        else if (crow[c]) terr[i] = 3;
        else if (terr[i] !== 3) terr[i] = 1;
      }
      if (o === me) {
        mine.push(i);
        if (isGen[i]) myGen = i;
      } else if (v && isGen[i] && o >= 0) {
        MEM.enemyGen[o] = i;
      }
    }
  }
  for (let s = 0; s < 4; s++) {
    const g = MEM.enemyGen[s];
    if (g >= 0 && vis[g] && own[g] !== s && !isGen[g]) MEM.enemyGen[s] = -1;
  }
  if (!mine.length) return [1, 0, 0, 0, 0];

  const passable = new Uint8Array(N);
  for (let i = 0; i < N; i++) passable[i] = terr[i] === 2 ? 0 : 1;

  const bfs = starts => {
    const dist = new Int32Array(N).fill(-1);
    const q = [];
    for (let k = 0; k < starts.length; k++) {
      const s = starts[k];
      if (s < 0 || dist[s] >= 0 || !passable[s]) continue;
      dist[s] = 0;
      q.push(s);
    }
    let head = 0;
    while (head < q.length) {
      const cur = q[head++];
      const cr = (cur / w) | 0, cc = cur - cr * w;
      const nd = dist[cur] + 1;
      for (let d = 0; d < 4; d++) {
        const nr = cr + DR[d], nc = cc + DC[d];
        if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
        const ni = nr * w + nc;
        if (dist[ni] >= 0 || !passable[ni]) continue;
        dist[ni] = nd;
        q.push(ni);
      }
    }
    return dist;
  };

  const horizon = 1200 - t;
  const LAND = horizon > 0 ? horizon / 50 + 1 : 1.2;
  const CITYV = horizon > 0 ? horizon * 0.5 : 40;

  // 前线：我方边界旁的中立格
  const frontier = [];
  const frontierMask = new Uint8Array(N);
  for (let k = 0; k < mine.length; k++) {
    const i = mine[k];
    const r = (i / w) | 0, c = i - r * w;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
      const ni = nr * w + nc;
      if (terr[ni] === 2 || own[ni] !== -1 || frontierMask[ni]) continue;
      frontierMask[ni] = 1;
      frontier.push(ni);
    }
  }
  const dFront = frontier.length ? bfs(frontier) : null;

  // 军事目标
  const targets = [];
  for (let i = 0; i < N; i++) {
    if (terr[i] !== 3 || own[i] === me) continue;
    targets.push({i: i, d: bfs([i]), def: vis[i] ? army[i] : 51,
      value: ((vis[i] && own[i] >= 0) ? CITYV * 1.3 : CITYV) * CFG.cityW, gen: 0});
  }
  for (let s = 0; s < 4; s++) {
    if (s === me) continue;
    const g = MEM.enemyGen[s];
    if (g >= 0) targets.push({i: g, d: bfs([g]), def: vis[g] ? army[g] : 60, value: CFG.genValue, gen: 1});
  }

  // 主城威胁
  let genThreat = 0;
  if (myGen >= 0) {
    const dg = bfs([myGen]);
    for (let i = 0; i < N; i++) {
      if (!vis[i] || own[i] < 0 || own[i] === me) continue;
      if (army[i] <= 1) continue;
      const d = dg[i];
      if (d <= 0 || d > 14) continue;
      const arrival = army[i] - d;
      if (arrival > genThreat) genThreat = arrival;
    }
  }
  const genArmy = myGen >= 0 ? army[myGen] : 0;

  let myTotal = 0;
  for (let k = 0; k < mine.length; k++) myTotal += army[mine[k]];

  const isStruct = new Uint8Array(N);
  for (let k = 0; k < mine.length; k++) {
    const i = mine[k];
    if (isGen[i] || (city[i] && own[i] === me)) isStruct[i] = 1;
  }

  let openCells = 0;
  for (let i = 0; i < N; i++) if (terr[i] !== 2) openCells++;
  const military = mine.length >= openCells * CFG.shareFrac;
  const gpct = CFG.hoardStart > 0 && t < CFG.hoardStart ? CFG.earlyPct : CFG.garrisonPct;
  const garrison = Math.max(CFG.garrisonMin, Math.min(CFG.garrisonCap, Math.floor(myTotal * gpct)));

  let bestScore = -Infinity, bestMove = null;
  const consider = (s, d, score, split) => {
    if (score > bestScore) { bestScore = score; bestMove = [s, d, split]; }
  };

  const quality = nb => {
    const r = (nb / w) | 0, c = nb - r * w;
    let q = 1, risky = 0;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
      const ni = nr * w + nc;
      if (terr[ni] === 2 || own[ni] === me) continue;
      q += 0.4;
      if (vis[ni] && own[ni] >= 0 && own[ni] !== me && army[ni] > 3) risky += 1;
    }
    return q - CFG.riskyW * risky;
  };

  for (let mi = 0; mi < mine.length; mi++) {
    const s = mine[mi];
    const A = army[s];
    if (A <= 1) continue;
    const sr = (s / w) | 0, sc = s - sr * w;
    const struct = isStruct[s] === 1;
    const half = A >> 1;

    let mt = null;
    if (A >= 10 || military) {
      for (let q = 0; q < targets.length; q++) {
        const p = targets[q];
        const dist = p.d[s];
        if (dist < 0) continue;
        const sc2 = p.value / (dist + 2);
        if (!mt || sc2 > mt.sc) mt = {p: p, dist: dist, sc: sc2, need: Math.ceil((p.def + 1 + dist) * CFG.strikeReq)};
      }
    }

    // 是否蓄兵等待出击
    let strikeNow = false;
    if (mt && A >= mt.need) strikeNow = true;
    // 对可见敌将且兵力充足的出击：允许释放主城守军
    const lateKill = CFG.lateRelease && t >= CFG.releaseTurn && mt && mt.p.gen && vis[mt.p.i] && A >= mt.need + 6;

    // 主城/城市保留守军
    let keepMin = 1;
    if (s === myGen) {
      const base = Math.min(garrison, A);
      keepMin = genThreat > 0 ? Math.max(Math.min(genThreat + 1, A), Math.min(base, A)) : base;
    } else if (struct) {
      keepMin = Math.min(2, A);
    }


    for (let d = 0; d < 4; d++) {
      const nr = sr + DR[d], nc = sc + DC[d];
      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
      const nb = nr * w + nc;
      if (terr[nb] === 2) continue;
      const o = own[nb];
      const ta = army[nb];

      for (let split = 0; split < 2; split++) {
        const toMove = split ? half : A - 1;
        if (toMove <= 0) continue;
        const killNow = CFG.killOverride && isGen[nb] && toMove > ta;
        if (A - toMove < keepMin && !killNow && !lateKill) continue;
        let score = 0;
        let kind = 0; // 1=铺地 2=进攻 3=内部

        if (o === me) {
          if (mt && mt.p.d[nb] >= 0 && mt.p.d[nb] < mt.dist && A >= 10) {
            score = toMove >= mt.need ? 400 + mt.p.value * 0.5 : 4 + Math.min(A, 80) * CFG.gatherW;
            kind = 3;
          } else if (CFG.flow && dFront && dFront[nb] >= 0 && dFront[nb] < dFront[s] && A >= CFG.flowMin) {
            score = 2 + Math.min(A, 40) * 0.2;
            kind = 3;
          }
          if (nb === myGen && genThreat >= genArmy && toMove > 1) { score = 500 + genThreat * 3 + toMove; kind = 3; }
          if (CFG.borderDef && ta + toMove > 1) {
            let threat = 0;
            const br = (nb / w) | 0, bc = nb - br * w;
            for (let dd = 0; dd < 4; dd++) {
              const ar = br + DR[dd], ac = bc + DC[dd];
              if (ar < 0 || ar >= h || ac < 0 || ac >= w) continue;
              const ai = ar * w + ac;
              if (vis[ai] && own[ai] >= 0 && own[ai] !== me && army[ai] > threat) threat = army[ai];
            }
            if (threat > ta && ta + toMove > threat) score = Math.max(score, 12 + threat * 0.5);
          }
        } else if (o === -1) {
          if (toMove <= ta) continue;
          if (terr[nb] === 3) { score = 1200 + CITYV; kind = 2; }
          else { score = LAND * quality(nb) * CFG.expandW + CFG.expandBase; kind = 1; }
        } else if (o >= 0 && o !== me) {
          if (toMove <= ta) continue;
          if (isGen[nb]) { score = 2000000 + 40 * ta; kind = 2; }
          else {
            score = LAND * CFG.attackW + Math.min(ta, 30) * 0.5;
            if (ta <= 2) score += LAND * 0.3;
            kind = 2;
          }
        } else {
          continue;
        }

        if (mt && score < 100000) {
          const dHere = mt.p.d[s], dThere = mt.p.d[nb];
          if (dHere >= 0 && dThere >= 0 && dThere < dHere) {
            if (toMove >= mt.need) score = Math.max(score, mt.p.gen ? 900000 : 900 + mt.p.value * 0.6);
            else if (A >= CFG.gatherMin) score = Math.max(score, 6 + A * CFG.gatherW);
          }
        }
        // 蓄兵：主城/城市在够打之前不出兵（除非出击）
        if (!strikeNow && score < 200) {
          if (s === myGen && CFG.generalSaveAt > 0 && A >= CFG.generalSaveAt) continue;
          if (struct && s !== myGen && CFG.citySaveAt > 0 && A >= CFG.citySaveAt) continue;
        }

        if (score > 0) consider(s, d, score, split);
      }
    }
  }

  if (!bestMove) return [1, 0, 0, 0, 0];
  const [s, d] = bestMove;
  const sr = (s / w) | 0, sc = s - sr * w;
  return [0, sr, sc, d, bestMove[2]];
}

module.exports = {act: act, reset: reset};
