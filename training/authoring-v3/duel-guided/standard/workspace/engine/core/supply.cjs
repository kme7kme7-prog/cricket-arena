'use strict';
const core = require('./internal.cjs');
const {makeGrid} = require('./mapgen.cjs');
const VERSION = 'cricket-arena/duel-supply-3.1.0';
function createGame({grid, seed = 1, size = 18, maxTurns = core.DEFAULT_MAX_TURNS} = {}) {
  return core.gameFromGrid(grid || makeGrid(seed, size), maxTurns);
}
function suppliedCells(state, seat) {
  const marked = new Uint8Array(state.owner.length), queue = new Int32Array(state.owner.length);
  let end = 0;
  for (let i = 0; i < state.owner.length; i++) {
    if (state.isGeneral[i] && state.owner[i] >= 0 && (seat === undefined || state.owner[i] === seat)) {
      marked[i] = 1; queue[end++] = i;
    }
  }
  for (let start = 0; start < end; start++) {
    const index = queue[start], row = Math.floor(index / state.W), col = index % state.W;
    for (const [dr,dc] of core.DIRS) {
      const r = row + dr, c = col + dc;
      if (r < 0 || r >= state.H || c < 0 || c >= state.W) continue;
      const next = r * state.W + c;
      if (marked[next] || state.owner[next] !== state.owner[index]) continue;
      marked[next] = 1; queue[end++] = next;
    }
  }
  return marked;
}
function rows2(mask, H, W) {
  return Array.from({length: H}, (_, r) => Array.from({length: W}, (_, c) => mask[r * W + c] === 1));
}
function observe(state, seat) {
  const view = core.observe(state, seat);
  view.supplied_own_cells = rows2(suppliedCells(state, seat), state.H, state.W);
  view.rules_version = VERSION;
  return view;
}
function step(state, actions) { return core.tick(state, actions, suppliedCells, true); }
function frame(state) { return core.frame(state, suppliedCells(state)); }
module.exports = {...core, VERSION, createGame, observe, step, frame, suppliedCells};
