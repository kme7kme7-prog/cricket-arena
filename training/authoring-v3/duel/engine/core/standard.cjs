'use strict';

const { gameFromGrid: createGame, observe, tick, frame: makeFrame } = require('./internal.cjs');

function step(state, actions) {
  tick(state, actions);
}

function frame(state) {
  return makeFrame(state);
}

module.exports = { createGame, observe, step, frame };
