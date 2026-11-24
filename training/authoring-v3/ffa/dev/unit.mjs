// Fast, engine-free checks of the gate maths. It lives outside the shipped
// workspace with the acceptance harness: it verifies the noise band and plateau
// rules without playing 300 games.
//
//   node training/authoring-v3/ffa/dev/unit.mjs
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const WS = fileURLToPath(new URL('../workspace/', import.meta.url));
const {noiseBand, plateauScan} = await import(
  pathToFileURL(path.join(WS, 'tools/lib/analysis.mjs')).href);

let fails = 0;
const check = (name, ok, detail = '') => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' | ' + detail : ''));
  if (!ok) fails++;
};

// Pins the band at the values the docs quote, so changing the formula cannot
// silently widen what counts as progress. 108 games is the coverage floor.
const z = 1.96;
const band108 = noiseBand(0.5, 324, 0.5, 324, z);
check('108-game noise band is ±8 points', band108 > 0.07 && band108 < 0.09, (band108 * 100).toFixed(1) + ' 分');
check('181-game band is tighter than 108-game band',
  noiseBand(0.5, 543, 0.5, 543, z) < band108,
  (noiseBand(0.5, 543, 0.5, 543, z) * 100).toFixed(1) + ' 分');

// A sequence that never improves: 10 versions all around 36-48% on 36
// comparisons. Every step is within noise, so the streak must reach 9.
const flat = Array.from({length: 10}, (_, i) => ({
  sha256: String(i).repeat(64).slice(0, 64), games: 12, comparisons: 36,
  rate: [36.6, 34.7, 47.2, 34.7, 30.6, 34.7, 47.2, 34.7, 30.6, 34.7][i] / 100,
  behavior: new Map(),
}));
const cfg = {plateau: {iterations: 9, confidence: 1.96}, minIterationGames: 12};
const flatScan = plateauScan(flat, cfg);
check('flat sequence reaches the 9-version exit', flatScan.streak >= 9, 'streak ' + flatScan.streak);

// One big real jump resets the streak.
const jump = [...flat.slice(0, 5), {...flat[5], rate: 0.75, sha256: 'f'.repeat(64)}, ...flat.slice(6)];
const jumpScan = plateauScan(jump, {plateau: {iterations: 9, confidence: 1.96}, minIterationGames: 12});
check('a real improvement resets the streak', jumpScan.streak < 9, 'streak ' + jumpScan.streak);

// A version with 3 games must not count as an iteration at all.
const thin = [{sha256: 'a'.repeat(64), games: 3, comparisons: 9, rate: 1, behavior: new Map()}];
const thinScan = plateauScan(thin, cfg);
check('a 3-game version does not count as measured', thinScan.measured === 0, 'measured ' + thinScan.measured);

process.exitCode = fails ? 1 : 0;
