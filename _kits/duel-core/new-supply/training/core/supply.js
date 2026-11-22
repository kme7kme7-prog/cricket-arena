'use strict';

const core = require('./internal.js');

// Traverse same-owner orthogonal neighbours from each live general. Player
// observations seed only that seat; income and spectator frames seed both.
function suppliedCells(state, seat) {
  const { H, W, owner, isGeneral } = state;
  const marked = new Uint8Array(owner.length);
  const queue = new Int32Array(owner.length);
  let end = 0;
  for (let i = 0; i < owner.length; i++) {
    if (isGeneral[i] && owner[i] >= 0 && (seat === undefined || owner[i] === seat)) {
      marked[i] = 1;
      queue[end++] = i;
    }
  }
  for (let start = 0; start < end; start++) {
    const index = queue[start];
    const row = Math.floor(index / W), col = index % W;
    for (const [dr, dc] of core.DIRS) {
      const r = row + dr, c = col + dc;
      if (r < 0 || r >= H || c < 0 || c >= W) continue;
      const next = r * W + c;
      if (marked[next] || owner[next] !== owner[index]) continue;
      marked[next] = 1;
      queue[end++] = next;
    }
  }
  return marked;
}

function observe(state, seat) {
  const observation = core.observe(state, seat);
  const supplied = suppliedCells(state, seat);
  const { H, W } = state;
  const rows = new Array(H);
  for (let r = 0; r < H; r++) {
    const row = rows[r] = new Array(W);
    const start = r * W;
    for (let c = 0; c < W; c++) row[c] = supplied[start + c] === 1;
  }
  observation.supplied_own_cells = rows;
  return observation;
}

function step(state, actions) {
  core.tick(state, actions, suppliedCells);
}

function frame(state) {
  return core.frame(state, suppliedCells(state));
}

module.exports = { createGame: core.gameFromGrid, observe, step, frame };
