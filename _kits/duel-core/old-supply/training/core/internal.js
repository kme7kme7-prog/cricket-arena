'use strict';
/**
 * 将军棋离线练习核心。
 *
 * 规则裁决参照项目固定的 strakam/generals-bots 2.6.0（JAX，general_trade=false），
 * 并复用 Show1/public/generals/engine/core-runtime.js（aob-generals-ffa-1.0.0，
 * MIT，Copyright (c) 2024 Matej Straka — 见 LICENSE-JAX.txt）的已核对规则实现：
 * 移动排序、追逐链、战斗、夺将转移、涨兵节奏。
 *
 * 与 Show1 的差异（本包为 2 人标准局）：
 *   - 席位固定 2；无队友逻辑；
 *   - 观察为 starter 的二维（逐行数组）字段约定；
 *   - 动作为 5 元组 [pass,row,col,direction,split]；pass=1 表示放弃；
 *   - 支持显式 grid 初始化（正式引擎数字网格编码），便于同图差分校验。
 *
 * state 只持有当前局面，回放帧按需生成。
 */

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]]; // 0上 1下 2左 3右

// ---------------------------------------------------------------------------
// 网格：正式引擎数字编码 -> 内部状态
//   -2 山 | 0 空地(中立) | 1..N 玩家主城 | >N 中立城(值为守军)
// ---------------------------------------------------------------------------
function gameFromGrid(grid) {
  if (!Array.isArray(grid) || grid.length === 0 || !Array.isArray(grid[0])) {
    throw new Error('grid 必须是二维数字数组');
  }
  const H = grid.length, W = grid[0].length;
  if (W === 0) throw new Error('grid 列数必须大于 0');
  for (const row of grid) {
    if (!Array.isArray(row) || row.length !== W) throw new Error('grid 每行长度必须一致');
  }
  const size = H * W;
  const owner = new Int8Array(size).fill(-1);
  const army = new Int32Array(size);
  const isCity = new Uint8Array(size);
  const isGeneral = new Uint8Array(size);
  const eliminated = [true, true];

  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const v = grid[r][c];
      if (!Number.isInteger(v) || v > 0x7fffffff) throw new Error('grid 单元超出有效整数范围');
      const i = r * W + c;
      if (v === -2) { owner[i] = -2; continue; }        // 山
      if (v <= 0) {                                     // 空地 / 显式 0 兵
        if (v < 0) throw new Error('grid 单元只允许 -2（山）或 >=0 的数值');
        continue;
      }
      if (v <= 2) {                                     // 玩家主城（1 蓝 / 2 红）
        const p = v - 1;
        owner[i] = p; isGeneral[i] = 1; army[i] = 1;
        eliminated[p] = false;
        continue;
      }
      owner[i] = -1; isCity[i] = 1; army[i] = v;        // 中立城，兵力=编码值
    }
  }
  return {
    H, W, N: 2,
    owner, army, isCity, isGeneral,
    eliminated,
    time: 0,
    get turn() { return this.time; },
    winner: -1,
    done: false,
  };
}

// ---------------------------------------------------------------------------
// 动作合法性与移动排序（逐条对齐 Show1 core-runtime / JAX 规则）
// ---------------------------------------------------------------------------
function actionInvalid(a, s) {
  if (a === null || a === undefined) return null;
  if (!Array.isArray(a) || a.length !== 5) return 'action must be 5 integers [pass,row,col,direction,split]';
  const [pass, r, c, d, split] = a;
  if (![pass, r, c, d, split].every(Number.isInteger)) return 'action components must be integers';
  if (pass !== 0 && pass !== 1) return 'pass must be 0 or 1';
  if (split !== 0 && split !== 1) return 'split must be 0 or 1';
  if (d < 0 || d > 3) return 'direction out of range';
  if (r < 0 || r >= s.H || c < 0 || c >= s.W) return 'source out of bounds';
  return null;
}

// 防守调兵优先 → 非攻将优先 → 大兵优先 → 席位序（奇数回合反转）→ 追逐链依赖
function moveOrder(state, actions) {
  const N = state.N, W = state.W, H = state.H;
  const idx = Array.from({ length: N }, (_, i) => i);
  const isPass = i => !actions[i] || actions[i][0] === 1;
  const key = i => {
    const a = actions[i];
    if (isPass(i)) return [1, 0, 0, 0, state.time % 2 ? -i : i];
    const [, r, c, d] = a;
    const dr = r + DIRS[d][0], dc = c + DIRS[d][1];
    const dest = Math.max(0, Math.min(H - 1, dr)) * W + Math.max(0, Math.min(W - 1, dc));
    const defensive = state.owner[dest] === i;
    const generalAttack = state.isGeneral[dest] === 1;
    const armyAt = state.army[r * W + c];
    return [0, defensive ? 0 : 1, generalAttack ? 1 : 0, -armyAt, state.time % 2 ? -i : i];
  };
  idx.sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let k = 0; k < 5; k++) if (ka[k] !== kb[k]) return ka[k] - kb[k];
    return 0;
  });
  const enters = (j, i) => {
    const b = actions[i], a = actions[j];
    if (!a || !b || isPass(j) || isPass(i)) return false;
    return a[1] + DIRS[a[3]][0] === b[1] && a[2] + DIRS[a[3]][1] === b[2];
  };
  const result = [];
  while (result.length < N) {
    const pending = idx.filter(i => !result.includes(i));
    const next = pending.find(i => !pending.some(j => j !== i && enters(j, i) && !enters(i, j)));
    result.push(next === undefined ? pending[0] : next);
  }
  return result;
}

function applyMove(state, p, mv) {
  const { H, W, owner, army, isGeneral, isCity } = state;
  if (!mv || mv[0] === 1) return;                       // pass
  if (state.eliminated[p] || state.winner >= 0) return;
  const [, r, c, d, split] = mv;
  if (r < 0 || r >= H || c < 0 || c >= W) return;
  const src = r * W + c;
  if (owner[src] !== p) return;                          // 只能从自己的领地出击
  const dr = r + DIRS[d][0], dc = c + DIRS[d][1];
  if (dr < 0 || dr >= H || dc < 0 || dc >= W) return;    // 越界
  const dst = dr * W + dc;
  if (owner[dst] === -2) return;                         // 撞山

  let toMove = split ? Math.floor(army[src] / 2) : army[src] - 1;
  toMove = Math.max(0, Math.min(toMove, army[src] - 1));
  if (!(toMove > 0 || army[src] === 1)) return;          // 兵不足
  if (toMove === 0) return;                              // 2 人局无队友，1 兵移动无效果

  const destOwner = owner[dst];
  if (destOwner === p) {                                 // 己方：叠加
    army[dst] += toMove; army[src] -= toMove;
    return;
  }
  army[src] -= toMove;                                   // 进攻
  const win = toMove > army[dst];
  army[dst] = Math.abs(army[dst] - toMove);              // 相等则双方抵消为 0
  if (!win) return;                                      // 未严格大于，所有权不变

  if (isGeneral[dst]) {                                  // 夺将：变城 + 领土转移(减半向上取整)
    const q = destOwner;
    isGeneral[dst] = 0; isCity[dst] = 1; owner[dst] = p;
    for (let i = 0; i < H * W; i++) {
      if (owner[i] !== q) continue;
      owner[i] = p;
      army[i] = Math.ceil(army[i] / 2);
      if (isGeneral[i]) { isGeneral[i] = 0; isCity[i] = 1; }
    }
    state.eliminated[q] = true;
  } else {
    owner[dst] = p;
  }
}

function income(state, eligibleCells) {
  const { H, W, owner, army, isGeneral, isCity } = state;
  const landIncome = state.time % 50 === 0 ? 1 : 0;
  const eligible = eligibleCells?.(state);
  for (let i = 0; i < H * W; i++) {
    if (owner[i] < 0 || (eligible && !eligible[i])) continue;
    army[i] += landIncome + (isGeneral[i] || isCity[i]);
  }
}

/** 结算一回合：两人均基于同一回合观察决策后调用；原地推进。 */
function tick(state, actions, eligibleCells) {
  if (state.done) return;
  if (!Array.isArray(actions) || actions.length !== state.N) {
    throw new Error('step 需要 [蓝动作, 红动作] 两个动作（null 表示放弃）');
  }
  const safe = actions.map(a => (actionInvalid(a, state) ? null : a));
  for (const p of moveOrder(state, safe)) applyMove(state, p, safe[p]);
  state.time++;
  const [blueEliminated, redEliminated] = state.eliminated;
  if (blueEliminated !== redEliminated) {
    state.winner = blueEliminated ? 1 : 0;
    state.done = true;
  } else if (state.time % 2 === 0) {
    income(state, eligibleCells);
  }
}

// ---------------------------------------------------------------------------
// 观察：逐字段对齐 starter 二维观察约定（practice_match.own_observation）
// ---------------------------------------------------------------------------
function visMask(state, p) {
  const { H, W, owner } = state;
  const vis = new Uint8Array(H * W);
  for (let i = 0; i < H * W; i++) {
    if (owner[i] !== p) continue;
    const r = (i / W) | 0, c = i % W;
    for (let dr = -1; dr <= 1; dr++)
      for (let dc = -1; dc <= 1; dc++) {
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < H && nc >= 0 && nc < W) vis[nr * W + nc] = 1;
      }
  }
  return vis;
}

function observe(state, p) {
  const { H, W, owner, army, isGeneral, isCity } = state;
  if (!Number.isInteger(p) || p < 0 || p >= state.N) throw new Error('seat 必须是 0 或 1');
  const vis = visMask(state, p);
  const armies = new Array(H), owned = new Array(H), opponent = new Array(H);
  const neutral = new Array(H), fog = new Array(H), mountains = new Array(H);
  const castles = new Array(H), generals = new Array(H), structuresInFog = new Array(H);
  let land = 0, ownArmy = 0, enemyLand = 0, enemyArmy = 0;

  for (let r = 0; r < H; r++) {
    const armyRow = armies[r] = new Array(W);
    const ownedRow = owned[r] = new Array(W);
    const opponentRow = opponent[r] = new Array(W);
    const neutralRow = neutral[r] = new Array(W);
    const fogRow = fog[r] = new Array(W);
    const mountainRow = mountains[r] = new Array(W);
    const castleRow = castles[r] = new Array(W);
    const generalRow = generals[r] = new Array(W);
    const structuresRow = structuresInFog[r] = new Array(W);
    const start = r * W;
    for (let c = 0; c < W; c++) {
      const i = start + c, ownerAt = owner[i], armyAt = army[i];
      const seen = vis[i] === 1, own = ownerAt === p;
      const isMount = ownerAt === -2, isCityCell = isCity[i] === 1;
      const isStructure = isMount || isCityCell;
      armyRow[c] = seen ? armyAt : 0;
      ownedRow[c] = own;
      opponentRow[c] = seen && ownerAt >= 0 && !own;
      neutralRow[c] = seen && ownerAt === -1;
      fogRow[c] = !seen && !isStructure;
      mountainRow[c] = isMount && seen;
      structuresRow[c] = !seen && isStructure;
      castleRow[c] = isCityCell && seen;
      generalRow[c] = isGeneral[i] === 1 && seen;
      if (own) { land++; ownArmy += armyAt; }
      else if (ownerAt >= 0) { enemyLand++; enemyArmy += armyAt; }
    }
  }

  return {
    armies,
    generals, castles, mountains, neutral_cells: neutral,
    owned_cells: owned, opponent_cells: opponent, fog_cells: fog,
    structures_in_fog: structuresInFog,
    owned_land_count: land, owned_army_count: ownArmy,
    opponent_land_count: enemyLand, opponent_army_count: enemyArmy,
    timestep: state.time,
  };
}

// ---------------------------------------------------------------------------
// 观赛页帧：{title,width,height,frames:[{turn,cells:[{terrain,owner,army,supplied,visible}]}]}
// 默认训练不调用；仅按需在需要观看时生成单帧。
// ---------------------------------------------------------------------------
function frame(state, cellFlags) {
  const { H, W, owner, army, isGeneral, isCity } = state;
  const vis0 = visMask(state, 0), vis1 = visMask(state, 1);
  const cells = [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const i = r * W + c, o = owner[i];
      const terrain = o === -2 ? 'mountain' : isGeneral[i] ? 'general'
        : isCity[i] ? 'city' : 'plain';
      const ownerId = o < 0 ? -1 : o;
      cells.push({
        terrain, owner: ownerId, army: army[i],
        supplied: ownerId >= 0 && (!cellFlags || cellFlags[i] === 1),
        visible: [vis0[i] === 1, vis1[i] === 1],
      });
    }
  }
  return { turn: state.time, cells };
}

module.exports = {
  DIRS, gameFromGrid, tick, observe, frame,
};
