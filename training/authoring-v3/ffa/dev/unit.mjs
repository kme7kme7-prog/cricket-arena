// Fast, engine-free checks of the measurement maths. It lives outside the
// shipped workspace with the acceptance harness: it verifies the noise band,
// plateau evidence and readiness classification without playing 300 games.
//
//   node training/authoring-v3/ffa/dev/unit.mjs
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const WS = fileURLToPath(new URL('../workspace/', import.meta.url));
const {noiseBand, plateauScan, improvementEvidence} = await import(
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

// A sequence that never improves: versions all around 36-48% on 36
// comparisons. Every step is within noise, so the streak reaches the guided
// plateau-evidence length of 5 (and continues beyond it in this fixture).
const flat = Array.from({length: 10}, (_, i) => ({
  sha256: String(i).repeat(64).slice(0, 64), games: 12, comparisons: 36,
  rate: [36.6, 34.7, 47.2, 34.7, 30.6, 34.7, 47.2, 34.7, 30.6, 34.7][i] / 100,
  behavior: new Map(),
}));
const cfg = {plateau: {iterations: 5, confidence: 1.96}, minIterationGames: 12};
const flatScan = plateauScan(flat, cfg);
check('flat sequence reaches the 5-version plateau evidence mark', flatScan.streak >= 5, 'streak ' + flatScan.streak);
check('plateau evidence uses policy length 5', flatScan.need === 5, 'need ' + flatScan.need);

// One big real jump resets the streak.
const jump = [...flat.slice(0, 5), {...flat[5], rate: 0.75, sha256: 'f'.repeat(64)}, ...flat.slice(6)];
const jumpScan = plateauScan(jump, cfg);
check('a real improvement resets the streak', jumpScan.streak < 5, 'streak ' + jumpScan.streak);

// A version with 3 games must not count as an iteration at all.
const thin = [{sha256: 'a'.repeat(64), games: 3, comparisons: 9, rate: 1, behavior: new Map()}];
const thinScan = plateauScan(thin, cfg);
check('a 3-game version does not count as measured', thinScan.measured === 0, 'measured ' + thinScan.measured);

// Improvement/plateau are labels reported to the host, not hard proof gates.
const first = {sha256: 'a'.repeat(64), games: 108, comparisons: 324, rate: 0.30, behavior: new Map()};
const final = {sha256: 'b'.repeat(64), games: 108, comparisons: 324, rate: 0.70, behavior: new Map()};
check('large final gain is labelled improved',
  improvementEvidence([first, final], cfg, final.sha256).state === 'improved');
check('long flat sequence is labelled plateau',
  improvementEvidence(flat, cfg, flat.at(-1).sha256).state === 'plateau');
check('short ambiguous sequence is inconclusive',
  improvementEvidence([first], cfg, first.sha256).state === 'inconclusive');

process.exitCode = fails ? 1 : 0;
