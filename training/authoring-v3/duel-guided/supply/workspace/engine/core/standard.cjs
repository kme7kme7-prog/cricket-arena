'use strict';
const core = require('./internal.cjs');
const {makeGrid} = require('./mapgen.cjs');
const VERSION = 'cricket-arena/duel-standard-3.1.0';
function createGame({grid, seed = 1, size = 18, maxTurns = core.DEFAULT_MAX_TURNS} = {}) {
  return core.gameFromGrid(grid || makeGrid(seed, size), maxTurns);
}
function observe(state, seat) {
  const view = core.observe(state, seat);
  view.rules_version = VERSION;
  return view;
}
function step(state, actions) { return core.tick(state, actions); }
function suppliedCells(state) { return new Uint8Array(state.owner.length).fill(1); }
function frame(state) { return core.frame(state, suppliedCells(state)); }
module.exports = {...core, VERSION, createGame, observe, step, frame, suppliedCells};
