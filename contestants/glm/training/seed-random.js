'use strict';

// Load in the contestant's process before its module or reset runs.
// The map pair uses the same sequence even when seats are exchanged.
let state = Number(process.env.ARENA_PRACTICE_SEED) >>> 0;
Math.random = () => {
  state = (state + 0x6D2B79F5) >>> 0;
  let value = Math.imul(state ^ (state >>> 15), state | 1);
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
};
