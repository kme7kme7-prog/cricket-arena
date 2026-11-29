'use strict';
/**
 * Duel Guided core 3.1.0 ("sudden death").
 * Rules logic descends from the frozen duel internal core, with the FFA 2.0.0
 * three-phase endgame transplanted exactly: reveal/no-income at 1200,
 * attrition at 1400, lexicographic adjudication at 1800.
 */

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const SUDDEN_DEATH_TURN = 1200;
const ATTRITION_START_TURN = 1400;
const ATTRITION_INTERVAL = 10;
const ATTRITION_PCT = 2;
const DEFAULT_MAX_TURNS = 1800;

function assertGrid(grid) {
  if (!Array.isArray(grid) || grid.length === 0 || !Array.isArray(grid[0])) throw new Error('grid must be a rectangular numeric array');
  const H = grid.length, W = grid[0].length;
  if (!W) throw new Error('grid must have columns');
  for (const row of grid) if (!Array.isArray(row) || row.length !== W) throw new Error('grid rows must have equal length');
  return {H, W};
}

function gameFromGrid(grid, maxTurns = DEFAULT_MAX_TURNS) {
  const {H, W} = assertGrid(grid);
  if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 5000) throw new Error('maxTurns must be 1..5000');
  const size = H * W;
  const owner = new Int8Array(size).fill(-1);
  const army = new Int32Array(size);
  const isCity = new Uint8Array(size);
  const isGeneral = new Uint8Array(size);
  const starts = [0, 0];
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const v = grid[r][c], i = r * W + c;
    if (!Number.isInteger(v) || v > 0x7fffffff || (v < 0 && v !== -2)) throw new Error('invalid grid cell');
    if (v === -2) owner[i] = -2;
    else if (v === 1 || v === 2) {
      const p = v - 1;
      owner[i] = p; isGeneral[i] = 1; army[i] = 1; starts[p]++;
    } else if (v > 2) {
      owner[i] = -1; isCity[i] = 1; army[i] = v;
    }
  }
  if (starts[0] !== 1 || starts[1] !== 1) throw new Error('grid must contain exactly one general for each seat');
  return {
    H, W, N: 2, owner, army, isCity, isGeneral,
    eliminated: [false, false], time: 0, winner: -1, done: false, reason: null,
    events: [], maxTurns,
    get turn() { return this.time; },
  };
}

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

function moveOrder(state, actions) {
  const N = state.N, W = state.W, H = state.H;
  const idx = [0, 1];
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
  const {H, W, owner, army, isGeneral} = state;
  if (!mv || mv[0] === 1 || state.eliminated[p] || state.done) return;
  const [, r, c, d, split] = mv;
  if (r < 0 || r >= H || c < 0 || c >= W) return;
  const src = r * W + c;
  if (owner[src] !== p) return;
  const dr = r + DIRS[d][0], dc = c + DIRS[d][1];
  if (dr < 0 || dr >= H || dc < 0 || dc >= W) return;
  const dst = dr * W + dc;
  if (owner[dst] === -2) return;
  let toMove = split ? Math.floor(army[src] / 2) : army[src] - 1;
  toMove = Math.max(0, Math.min(toMove, army[src] - 1));
  if (!(toMove > 0 || army[src] === 1) || toMove === 0) return;
  const destOwner = owner[dst];
  if (destOwner === p) {
    army[dst] += toMove; army[src] -= toMove;
    return;
  }
  army[src] -= toMove;
  const win = toMove > army[dst];
  army[dst] = Math.abs(army[dst] - toMove);
  if (!win) return;
  if (isGeneral[dst]) {
    const q = destOwner;
    isGeneral[dst] = 0; state.isCity[dst] = 1; owner[dst] = p;
    for (let i = 0; i < H * W; i++) {
      if (owner[i] !== q) continue;
      owner[i] = p;
      army[i] = Math.ceil(army[i] / 2);
      if (isGeneral[i]) { isGeneral[i] = 0; state.isCity[i] = 1; }
    }
    state.eliminated[q] = true;
    state.events.push({type: 'capture', by: p, target: q, cell: dst, t: state.time + 1});
  } else owner[dst] = p;
}

function income(state, eligibleCells) {
  if (state.time >= SUDDEN_DEATH_TURN) return;
  if (state.time % 2 !== 0) return;
  const {H, W, owner, army, isGeneral, isCity} = state;
  const eligible = eligibleCells?.(state);
  const landIncome = state.time % 50 === 0 ? 1 : 0;
  for (let i = 0; i < H * W; i++) {
    if (owner[i] < 0 || state.eliminated[owner[i]] || (eligible && !eligible[i])) continue;
    army[i] += landIncome + (isGeneral[i] || isCity[i] ? 1 : 0);
  }
}

function supplyStarvation(state, eligibleCells) {
  if (!eligibleCells || state.time % 5 !== 0) return;
  const eligible = eligibleCells(state);
  if (!eligible) return;
  const {H, W, owner, army, eliminated} = state;
  for (let i = 0; i < H * W; i++) {
    if (owner[i] < 0 || eliminated[owner[i]] || eligible[i] || army[i] <= 1) continue;
    army[i] -= 1;
  }
}

function attrition(state) {
  if (state.time < ATTRITION_START_TURN || state.time % ATTRITION_INTERVAL !== 0) return;
  const {H, W, owner, army, eliminated} = state;
  for (let i = 0; i < H * W; i++) {
    const seat = owner[i];
    if (seat < 0 || eliminated[seat] || army[i] <= 1) continue;
    const loss = Math.max(1, Math.floor(army[i] * ATTRITION_PCT / 100));
    army[i] = Math.max(1, army[i] - loss);
  }
}

function terminalTotals(owner, army, cities, seat) {
  let totalArmy = 0, totalLand = 0, totalCities = 0;
  for (let i = 0; i < owner.length; i++) {
    if (owner[i] !== seat) continue;
    totalArmy += army[i]; totalLand++;
    if (cities[i]) totalCities++;
  }
  return {totalArmy, totalLand, totalCities};
}
function compareTerminalTotals(a, b) {
  return b.totalArmy - a.totalArmy || b.totalLand - a.totalLand || b.totalCities - a.totalCities;
}
function terminalWinner(state) {
  const rows = state.eliminated.flatMap((out, seat) => out ? [] : [{seat, ...terminalTotals(state.owner, state.army, state.isCity, seat)}]);
  rows.sort((a, b) => compareTerminalTotals(a, b) || a.seat - b.seat);
  if (rows.length < 2 || compareTerminalTotals(rows[0], rows[1]) === 0) return -1;
  return rows[0].seat;
}

function tick(state, actions, eligibleCells, supplyStarve = false) {
  if (state.done) return state;
  if (!Array.isArray(actions) || actions.length !== state.N) throw new Error('tick requires two actions');
  state.events = [];
  const safe = actions.map(a => actionInvalid(a, state) ? null : a);
  for (const p of moveOrder(state, safe)) applyMove(state, p, safe[p]);
  state.time++;
  if (state.time === SUDDEN_DEATH_TURN) state.events.push({type: 'sudden-death', phase: 'reveal-no-income', turn: SUDDEN_DEATH_TURN});
  if (state.winner < 0) income(state, eligibleCells);
  if (supplyStarve) supplyStarvation(state, eligibleCells);
  if (state.time === ATTRITION_START_TURN) state.events.push({type: 'sudden-death', phase: 'attrition', turn: ATTRITION_START_TURN});
  attrition(state);
  const alive = state.eliminated.flatMap((out, i) => out ? [] : [i]);
  if (alive.length === 1) state.winner = alive[0];
  state.done = state.winner >= 0 || alive.length === 0 || state.time >= state.maxTurns;
  if (state.done) {
    if (state.winner >= 0) state.reason = 'last-standing';
    else if (!alive.length) state.reason = 'all-eliminated';
    else {
      state.reason = 'turn-limit';
      state.winner = terminalWinner(state);
    }
  }
  return state;
}

function visMask(state, p) {
  const {H, W, owner} = state;
  const vis = new Uint8Array(H * W);
  for (let i = 0; i < H * W; i++) {
    if (owner[i] !== p) continue;
    const r = (i / W) | 0, c = i % W;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < H && nc >= 0 && nc < W) vis[nr * W + nc] = 1;
    }
  }
  if (state.time >= SUDDEN_DEATH_TURN && !state.eliminated[p]) vis.fill(1);
  return vis;
}

function observe(state, p) {
  const {H, W, owner, army, isGeneral, isCity} = state;
  if (!Number.isInteger(p) || p < 0 || p >= state.N) throw new Error('seat must be 0 or 1');
  const vis = visMask(state, p);
  const armies = new Array(H), owned = new Array(H), opponent = new Array(H);
  const neutral = new Array(H), fog = new Array(H), mountains = new Array(H);
  const castles = new Array(H), generals = new Array(H), structuresInFog = new Array(H);
  const visibleRows = new Array(H), ownerRows = new Array(H);
  let land = 0, ownArmy = 0, enemyLand = 0, enemyArmy = 0;
  for (let r = 0; r < H; r++) {
    const rows = {};
    for (const name of ['armies','owned','opponent','neutral','fog','mountains','castles','generals','structures','visible','owners']) rows[name] = new Array(W);
    armies[r] = rows.armies; owned[r] = rows.owned; opponent[r] = rows.opponent; neutral[r] = rows.neutral;
    fog[r] = rows.fog; mountains[r] = rows.mountains; castles[r] = rows.castles; generals[r] = rows.generals;
    structuresInFog[r] = rows.structures; visibleRows[r] = rows.visible; ownerRows[r] = rows.owners;
    for (let c = 0; c < W; c++) {
      const i = r * W + c, o = owner[i], a = army[i], seen = vis[i] === 1, own = o === p;
      const mount = o === -2, city = isCity[i] === 1, structure = mount || city;
      rows.armies[c] = seen ? a : 0;
      rows.owned[c] = own;
      rows.opponent[c] = seen && o >= 0 && !own;
      rows.neutral[c] = seen && o === -1;
      rows.fog[c] = !seen && !structure;
      rows.mountains[c] = mount && seen;
      rows.structures[c] = !seen && structure;
      rows.castles[c] = city && seen;
      rows.generals[c] = isGeneral[i] === 1 && (seen || own);
      rows.visible[c] = seen;
      rows.owners[c] = seen ? o : -3;
      if (own) { land++; ownArmy += a; }
      else if (o >= 0 && seen) { enemyLand++; enemyArmy += a; }
    }
  }
  return {
    armies, generals, castles, mountains, neutral_cells: neutral,
    owned_cells: owned, opponent_cells: opponent, fog_cells: fog,
    structures_in_fog: structuresInFog, visible_cells: visibleRows, owners: ownerRows,
    player: p, players: 2,
    owned_land_count: land, owned_army_count: ownArmy,
    opponent_land_count: enemyLand, opponent_army_count: enemyArmy,
    timestep: state.time, maxTurns: state.maxTurns,
    rules: {generalTrade: false, fogRadius: 1, structureGrowthEvery: 2, landGrowthEvery: 50,
      diagonalMovement: false, suddenDeathTurn: SUDDEN_DEATH_TURN, attritionStartTurn: ATTRITION_START_TURN,
      attritionInterval: ATTRITION_INTERVAL, attritionPct: ATTRITION_PCT},
  };
}

function b64(bytes) { return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'); }
function snapshot(state) {
  return {
    t: state.time,
    o: b64(new Uint8Array(state.owner.buffer, state.owner.byteOffset, state.owner.byteLength)),
    a: b64(new Uint8Array(state.army.buffer, state.army.byteOffset, state.army.byteLength)),
    g: b64(state.isGeneral),
    c: b64(state.isCity),
    eliminated: [...state.eliminated],
    events: state.events.map(event => ({...event})),
  };
}

function frame(state, supplied) {
  const {H, W, owner, army, isGeneral, isCity} = state;
  const cells = [];
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const i = r * W + c, o = owner[i];
    cells.push({
      terrain: o === -2 ? 'mountain' : isGeneral[i] ? 'general' : isCity[i] ? 'city' : 'plain',
      owner: o < 0 ? -1 : o,
      army: army[i],
      supplied: o >= 0 && (!supplied || supplied[i] === 1),
      visible: [visMask(state, 0)[i] === 1, visMask(state, 1)[i] === 1],
    });
  }
  return {turn: state.time, cells};
}

module.exports = {
  DIRS, SUDDEN_DEATH_TURN, ATTRITION_START_TURN, ATTRITION_INTERVAL, ATTRITION_PCT, DEFAULT_MAX_TURNS,
  gameFromGrid, createGame: gameFromGrid, actionInvalid, tick, observe, frame, snapshot,
  visMask, terminalTotals, compareTerminalTotals, terminalWinner,
};
