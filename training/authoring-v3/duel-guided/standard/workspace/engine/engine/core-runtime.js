'use strict';
// FFA-compatible two-seat runtime facade over the duel 3.1.0 core. The public
// bot protocol remains modern five-integer at the workspace boundary; inside
// the frozen-runtime adapter actions use the legacy four-field form.
const CORE = require('../core/standard.cjs');
const {makeGrid, mapSeed} = require('../core/mapgen.cjs');

const VERSION = 'aob-generals-ffa-1.0.0';
const VARIANT = 'cricket-arena/duel-standard-3.1.0';
const DIRS = CORE.DIRS;
const SUDDEN_DEATH_TURN = CORE.SUDDEN_DEATH_TURN;
const ATTRITION_START_TURN = CORE.ATTRITION_START_TURN;
const ATTRITION_INTERVAL = CORE.ATTRITION_INTERVAL;
const ATTRITION_PCT = CORE.ATTRITION_PCT;
const DEFAULT_MAX_TURNS = CORE.DEFAULT_MAX_TURNS;

function terrainMeta(state) {
  const rows = mask => {
    const out = [];
    for (let r = 0; r < state.H; r++) out.push(Array.from(mask.slice(r * state.W, (r + 1) * state.W), Boolean));
    return out;
  };
  const mountains = new Uint8Array(state.H * state.W);
  for (let i = 0; i < mountains.length; i++) mountains[i] = state.owner[i] === -2 ? 1 : 0;
  return {mountains: rows(mountains), castles: rows(state.isCity), generals: rows(state.isGeneral)};
}

function createGame({n = 2, size = 18, seed = 1, maxTurns = DEFAULT_MAX_TURNS, grid} = {}) {
  if (n !== 2) throw new Error('duel runtime requires exactly two seats');
  const state = CORE.createGame({grid: grid || makeGrid(seed, size), seed, size, maxTurns});
  state.seed = seed;
  state.initialTerrain = terrainMeta(state);
  return state;
}

function actionError(a, s) {
  if (a === null || a === undefined) return null;
  if (!Array.isArray(a) || a.length !== 4) return 'return value must be null or [row,col,direction,split]';
  if (!a.slice(0, 3).every(Number.isInteger)) return 'row, col and direction must be integers';
  if (a[0] < 0 || a[0] >= s.H || a[1] < 0 || a[1] >= s.W || a[2] < 0 || a[2] > 3) return 'action coordinate or direction out of bounds';
  if (typeof a[3] !== 'boolean') return 'split must be boolean';
  return null;
}
function toModern5(a) {
  if (a === null || a === undefined) return null;
  return [0, a[0], a[1], a[2], a[3] ? 1 : 0];
}
function tick(state, actions) {
  return CORE.step(state, actions.map(toModern5));
}
function executableActions(state, actions) {
  return actions.map(action => actionError(action, state) ? null : action);
}
function moveOrder(state, actions) {
  return CORE.DIRS && actions ? [0,1] : [0,1];
}

function flatRows(rows) { return rows.flat(); }
function viewFor(state, p) {
  const ob = CORE.observe(state, p);
  const view = {
    apiVersion: 'aob-generals-bot/1', rulesVersion: VERSION, mode: 'ffa', variantVersion: VARIANT,
    players: 2, maxTurns: state.maxTurns,
    rules: {generalTrade: false, fogRadius: 1, structureGrowthEvery: 2, landGrowthEvery: 50,
      diagonalMovement: false, suddenDeathTurn: SUDDEN_DEATH_TURN, attritionStartTurn: ATTRITION_START_TURN,
      attritionInterval: ATTRITION_INTERVAL, attritionPct: ATTRITION_PCT},
    h: state.H, w: state.W, turn: state.time, player: p,
    armies: flatRows(ob.armies), owned: flatRows(ob.owned_cells), opponent: flatRows(ob.opponent_cells),
    neutral: flatRows(ob.neutral_cells), fog: flatRows(ob.fog_cells), mountains: flatRows(ob.mountains),
    structures_in_fog: flatRows(ob.structures_in_fog), castles: flatRows(ob.castles), generals: flatRows(ob.generals),
    visible: flatRows(ob.visible_cells), owners: flatRows(ob.owners),
    land: ob.owned_land_count, army: ob.owned_army_count,
    enemy_land: ob.opponent_land_count, enemy_army: ob.opponent_army_count,
  };
  if (ob.supplied_own_cells) view.supplied = flatRows(ob.supplied_own_cells);
  return view;
}

function snapshot(state) { return CORE.snapshot(state); }
function surrender(state, p) {
  if (state.done || !Number.isInteger(p) || p < 0 || p >= state.N) return;
  state.eliminated[p] = true;
}
function _bfsDist(a, b, pass, h, w) {
  const q = [a], dist = new Map([[a, 0]]);
  for (let head = 0; head < q.length; head++) {
    const x = q[head], r = Math.floor(x / w), c = x % w;
    if (x === b) return dist.get(x);
    for (const [dr,dc] of DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
      const y = nr * w + nc;
      if (!dist.has(y) && pass(y)) { dist.set(y, dist.get(x) + 1); q.push(y); }
    }
  }
  return Infinity;
}

module.exports = {
  VERSION, VARIANT_VERSION: VARIANT, createGame, tick, viewFor, snapshot, terrainMeta,
  actionError, executableActions, surrender, moveOrder, terminalTotals: CORE.terminalTotals,
  compareTerminalTotals: CORE.compareTerminalTotals, terminalWinner: CORE.terminalWinner,
  SUDDEN_DEATH_TURN, ATTRITION_START_TURN, ATTRITION_INTERVAL, ATTRITION_PCT, DEFAULT_MAX_TURNS,
  DIRS, _bfsDist, mapSeed,
};
