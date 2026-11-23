'use strict';
// Prove the supply rule is active by isolating it from gameplay.
//
// A random or greedy game almost never disconnects its own territory, so
// waiting for a cut to appear proves nothing. This test builds a corridor on
// the board directly, then opens a one-tile hole in the middle of it:
//
//   before  row 0 cols 0..6 all blue, general at (0,0)  -> all supplied
//   after   (0,3) becomes neutral                       -> east side cut off
//
// `standard` has no notion of supply, so it keeps reporting the east side as
// connected. `supply` must report exactly the three tiles east of the hole as
// unsupplied. That difference is the rule.
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const cores = {
  standard: require(path.join(ROOT, 'starter-standard', 'training', 'core', 'standard.js')),
  supply: require(path.join(ROOT, 'starter', 'training', 'core', 'supply.js')),
};

const N = 10;
const HOME = 0; // row 0
const HOLE = 3; // the tile we take away
const EAST = 6; // last blue tile in the corridor

function makeGrid() {
  const grid = Array.from({length: N}, () => new Array(N).fill(0));
  grid[0][0] = 1;
  grid[N - 1][N - 1] = 2;
  return grid;
}

function suppliedAlong(state, core) {
  const frame = core.frame(state);
  return frame.cells.slice(HOME * N, HOME * N + EAST + 1).map((c) => (c.owner >= 0 ? c.supplied : null));
}

function run(core) {
  const st = core.createGame(makeGrid());

  // Lay the corridor by hand so the test does not depend on any bot's play.
  for (let c = 0; c <= EAST; c++) {
    st.owner[c] = 0;
    st.army[c] = 5;
  }
  st.owner[0] = 0;
  st.isGeneral[0] = 1;

  const connected = suppliedAlong(st, core);

  // Open the hole. Everything east of it is now reachable only through neutral
  // ground, which is what "断粮" means.
  st.owner[HOLE] = -1;
  st.army[HOLE] = 0;

  const cut = suppliedAlong(st, core);
  const cutCount = core.frame(st).cells.filter((c) => c.owner >= 0 && !c.supplied).length;
  return {connected, cut, cutCount, expectedCut: EAST - HOLE};
}

const standard = run(cores.standard);
const supply = run(cores.supply);

const fmt = (a) => a.map((v) => (v === null ? '·' : v ? 'Y' : 'n')).join(' ');

console.log('# Supply rule verification\n');
console.log('Corridor: row 0, columns 0..' + EAST + ', blue, general at (0,0).');
console.log('Then (0,' + HOLE + ') is taken away, so columns ' + (HOLE + 1) + '..' + EAST + ' lose the land route home.\n');
console.log('| rule | connected | after the hole | cut tiles |');
console.log('|---|---|---|---:|');
console.log('| standard | `' + fmt(standard.connected) + '` | `' + fmt(standard.cut) + '` | ' + standard.cutCount + ' |');
console.log('| supply   | `' + fmt(supply.connected) + '` | `' + fmt(supply.cut) + '` | ' + supply.cutCount + ' |');
console.log('\n`Y` supplied · `n` cut · `·` not ours\n');

const ok =
  standard.cutCount === 0 &&
  supply.cutCount === supply.expectedCut &&
  supply.connected.every((v) => v === null || v === true);

if (ok) {
  console.log(
    'RESULT: PASS — with the hole open, standard still reports all ' +
      (EAST + 1) +
      ' tiles as supplied while supply cuts exactly ' +
      supply.expectedCut +
      '.'
  );
} else {
  console.log('RESULT: FAIL — supply count ' + supply.cutCount + ', expected ' + supply.expectedCut + '; standard count ' + standard.cutCount + ', expected 0.');
  process.exitCode = 1;
}
