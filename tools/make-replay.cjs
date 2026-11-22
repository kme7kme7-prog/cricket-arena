'use strict';
// Produce a viewer-format replay from the REAL pinned FFA core.
//
// Core data shapes, read from core-runtime.js:
//   createGame({ n, size, seed, maxTurns, grid })
//   viewFor(state, player)   -> { h, w, owners, armies, owned, visible, ... }
//   tick(state, actions)     -> mutates and returns state
//   snapshot(state)          -> { t, o, a, g, c } with base64 planes
//
// Action shape (actionError in the core is explicit about it):
//   null, or [row, col, direction, split]  -- split MUST be a boolean.
//   direction: 0 up, 1 down, 2 left, 3 right.
//
// The viewer wants per-cell objects, so snapshot planes are decoded the same
// way the engine's own engine/replay.js does it. Every frame therefore comes
// out of the pinned core (sha256 1b5d7deb…).
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
const kit = path.join(root, 'starter-ffa');
const url = (p) => pathToFileURL(p).href;

const SIZE = Number(process.argv[2] || 15);
const TURNS = Number(process.argv[3] || 400);
const SEED = Number(process.argv[4] || 12345);

const DIRS = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

function planes(snap) {
  const bytes = (s) => Uint8Array.from(Buffer.from(s, 'base64'));
  return {
    owners: new Int8Array(bytes(snap.o).buffer),
    armies: new Uint32Array(bytes(snap.a).buffer),
    generals: bytes(snap.g),
    cities: bytes(snap.c),
  };
}

function kindOf(owner, general, city) {
  if (owner === -2) return 'mountain';
  if (general) return 'general';
  if (city) return 'city';
  return 'plain';
}

function toCells(snap, size) {
  const { owners, armies, generals, cities } = planes(snap);
  const cells = new Array(size);
  for (let i = 0; i < size; i++) {
    cells[i] = {
      terrain: kindOf(owners[i], generals[i], cities[i]),
      owner: owners[i] === -2 || owners[i] === -3 ? -1 : owners[i],
      army: armies[i],
      supplied: true,
      visible: [true, true],
    };
  }
  return cells;
}

// Pick the strongest owned tile and push into a neighbouring passable,
// non-owned tile. Falls back to null (wait) when nothing is available.
function pickMove(view, minArmy) {
  const { h, w, owners, armies, player } = view;
  let best = -1;
  let bestA = 0;
  for (let i = 0; i < h * w; i++) {
    if (owners[i] !== player) continue;
    if (armies[i] <= bestA) continue;
    bestA = armies[i];
    best = i;
  }
  if (best < 0 || bestA < minArmy) return null;
  const r = Math.floor(best / w);
  const c = best % w;
  for (let d = 0; d < 4; d++) {
    const tr = r + DIRS[d][0];
    const tc = c + DIRS[d][1];
    if (tr < 0 || tc < 0 || tr >= h || tc >= w) continue;
    const t = tr * w + tc;
    if (owners[t] === -2) continue; // mountain
    if (owners[t] === player) continue; // already mine
    return [r, c, d, bestA > 8];
  }
  return null;
}

const expander = (C, view) => pickMove(view, 1);
const holder = (C, view) => pickMove(view, 4);

async function main() {
  const C = (await import(url(path.join(kit, 'engine', 'core.js')))).default;

  const state = C.createGame({ n: 2, size: SIZE, seed: SEED });
  const size = state.H * state.W;

  const frames = [];
  const agents = [expander, holder];
  let result = '';

  for (let t = 0; ; t++) {
    frames.push({ turn: t, cells: toCells(C.snapshot(state), size) });

    if (state.done || state.winner >= 0) {
      result =
        state.winner >= 0
          ? '第 ' + t + ' 回合，' + (state.winner === 0 ? '蓝方' : '红方') + '夺取对方主城'
          : '打满 ' + t + ' 回合，判平';
      break;
    }
    if (t >= TURNS) {
      result = '打满 ' + TURNS + ' 回合，判平';
      break;
    }

    const actions = [];
    for (let seat = 0; seat < 2; seat++) actions.push(agents[seat](C, C.viewFor(state, seat)));
    C.tick(state, actions);
  }

  const replay = {
    width: state.W,
    height: state.H,
    rules: 'ffa-standard-1.0.0',
    title: '正式对局 · 示例（' + state.W + '×' + state.H + '，种子 ' + SEED + '）',
    result,
    seats: [{ name: '蓝方 · 扩张型' }, { name: '红方 · 守成型' }],
    frames,
  };

  const out = path.join(root, '_verify', 'replay-sample.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(replay), 'utf8');

  const cnt = (f, o) => f.cells.filter((c) => c.owner === o).length;
  const arm = (f, o) => f.cells.filter((c) => c.owner === o).reduce((a, c) => a + c.army, 0);
  const last = frames.at(-1);
  console.log('board      : ' + state.W + 'x' + state.H);
  console.log('frames     : ' + frames.length);
  console.log('result     : ' + result);
  console.log('turn 0     : blue=' + cnt(frames[0], 0) + ' red=' + cnt(frames[0], 1));
  console.log('final      : blue=' + cnt(last, 0) + ' red=' + cnt(last, 1) + '  army blue=' + arm(last, 0) + ' red=' + arm(last, 1));
  console.log('written    : ' + out + '  ' + fs.statSync(out).size + ' bytes');
}

main().catch((e) => {
  console.error('ERROR: ' + e.message);
  if (process.env.DEBUG) console.error(e.stack);
  process.exitCode = 1;
});
