// Fast, engine-free checks of the measurement maths. It lives outside the
// shipped workspace with the acceptance harness: it verifies the noise band,
// plateau evidence and readiness classification without playing 300 games.
//
//   node training/authoring-v3/ffa/dev/unit.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const WS = fileURLToPath(new URL('../workspace/', import.meta.url));
const {noiseBand, plateauScan, improvementEvidence} = await import(
  pathToFileURL(path.join(WS, 'tools/lib/analysis.mjs')).href);
const {summarizeRows} = await import(
  pathToFileURL(path.join(WS, 'tools/lib/scores.mjs')).href);
const {hash, TIERS, tierRoster} = await import(
  pathToFileURL(path.join(WS, 'tools/lib/common.mjs')).href);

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

// v1.3: exercise the real planning functions embedded in evaluate.mjs without
// running games. The extraction is deliberate: if the shipped implementation
// changes shape, this regression fails instead of testing a stale copy.
function evaluateInternals() {
  const source = fs.readFileSync(path.join(WS, 'tools/evaluate.mjs'), 'utf8');
  const start = source.indexOf('function iterationSweepPlan');
  const end = source.indexOf('const pct =');
  if (start < 0 || end < 0 || end <= start) throw new Error('cannot locate evaluate planning block');
  return new Function('TIERS', 'tierRoster',
    source.slice(start, end) + '\nreturn {iterationSweepPlan, focusPlan, plan, parseFocus};')(TIERS, tierRoster);
}

function batchInternals() {
  const source = fs.readFileSync(path.join(WS, 'tools/lib/batch.mjs'), 'utf8');
  const start = source.indexOf('function tierOf');
  const end = source.indexOf('function faultExtra');
  if (start < 0 || end < 0 || end <= start) throw new Error('cannot locate batch cache-tag block');
  return new Function('tierRoster', 'hash',
    source.slice(start, end) + '\nreturn {tierOf, customTierTag};')(tierRoster, hash);
}

const policy = JSON.parse(fs.readFileSync(path.join(WS, 'bot-authoring/authoring-policy.json'), 'utf8'));
const tiers = tierRoster();
const evalPlan = evaluateInternals();
const iterationPlan = evalPlan.iterationSweepPlan(policy, tiers);
const cells = new Set(iterationPlan.map(job => job.seed + '|' + job.size));
const count = key => iterationPlan.reduce((table, job) => {
  const value = job[key];
  table.set(value, (table.get(value) || 0) + 1);
  return table;
}, new Map());
const tierCounts = count('tier'), seedCounts = count('seed'), sizeCounts = count('size');
const everyThree = table => [...table.values()].length === 3 && [...table.values()].every(n => n === 3);
const eachTierCovers = TIERS.every(tier => {
  const rows = iterationPlan.filter(job => job.tier === tier);
  return new Set(rows.map(job => job.seed)).size === 3 && new Set(rows.map(job => job.size)).size === 3;
});
check('iteration sweep is a 36-game Latin square over all nine seed-size cells',
  iterationPlan.length === 9 && iterationPlan.length * 4 === 36 && cells.size === 9 && eachTierCovers,
  iterationPlan.length + ' batches, ' + cells.size + ' cells');
check('iteration sweep gives every tier seed and size three batches',
  everyThree(tierCounts) && everyThree(seedCounts) && everyThree(sizeCounts),
  'tier ' + [...tierCounts.values()].join('/') + ' seed ' + [...seedCounts.values()].join('/') + ' size ' + [...sizeCounts.values()].join('/'));

const focusStrong14 = evalPlan.focusPlan('size=14,tier=strong', policy, tiers);
check('--focus size=14,tier=strong narrows to three strong batches',
  focusStrong14.length === 3 && focusStrong14.every(job => job.tier === 'strong' && job.size === 14) &&
  new Set(focusStrong14.map(job => job.seed)).size === 3,
  focusStrong14.length + ' batches / ' + focusStrong14.length * 4 + ' games');
const focusSol61 = evalPlan.focusPlan('opponent=sol61', policy, tiers);
check('--focus opponent=sol61 selects its home tier across seeds and sizes',
  focusSol61.length === 9 && focusSol61.every(job => job.tier === 'strong' && job.opponents.includes('sol61')) &&
  new Set(focusSol61.map(job => job.seed)).size === 3 && new Set(focusSol61.map(job => job.size)).size === 3,
  focusSol61.length + ' batches / ' + focusSol61.length * 4 + ' games');

const batchTags = batchInternals();
const trioA = ['sol61', 'luna6', 'astra'];
const trioB = ['sol61', 'luna6', 'sol56'];
const tagA = batchTags.customTierTag(trioA.slice().reverse());
const tagB = batchTags.customTierTag(trioB);
check('custom opponent cache tags contain sorted opponent ids and do not collide',
  tagA.includes(trioA.slice().sort().join('_')) && tagB.includes(trioB.slice().sort().join('_')) && tagA !== tagB,
  tagA + ' vs ' + tagB);

// v1.3 scope isolation: once a full candidate exists, older narrow/medium
// extremes remain in their own groups instead of owning the dominant benchmark.
const narrowSha = '1'.repeat(64), mediumSha = '2'.repeat(64), fullSha = '3'.repeat(64);
const scoped = [
  {sha256: narrowSha, games: 12, comparisons: 36, rate: 0.95, seeds: [101], sizes: [18], tiers: ['rookie'], behavior: new Map(), outcomes: new Map()},
  {sha256: mediumSha, games: 36, comparisons: 108, rate: 0.90, seeds: [101, 202, 303], sizes: [14, 18, 22], tiers: TIERS.slice(), behavior: new Map(), outcomes: new Map()},
  {sha256: fullSha, games: 108, comparisons: 324, rate: 0.55, seeds: [101, 202, 303], sizes: [14, 18, 22], tiers: TIERS.slice(), behavior: new Map(), outcomes: new Map()},
];
const scopedScan = plateauScan(scoped, cfg);
check('scope isolation keeps narrow and medium highs out of the dominant full best',
  scopedScan.dominant_scope === 'full' && scopedScan.best?.sha256 === fullSha &&
  scopedScan.bestByScope?.narrow?.sha256 === narrowSha && scopedScan.bestByScope?.medium?.sha256 === mediumSha &&
  scopedScan.bestByScope?.full?.sha256 === fullSha,
  'dominant ' + scopedScan.dominant_scope + ', best ' + (scopedScan.best?.sha256 || '').slice(0, 4));

// Near-duplicates are reported, but they must not advance the plateau streak.
function behaviorWithOneDivergence(diverged) {
  const out = new Map();
  for (let condition = 0; condition < 3; condition++) {
    const seats = new Map();
    for (let seat = 0; seat < 4; seat++) {
      seats.set(seat, diverged && condition === 0 && seat === 0 ? 'different-actions' : 'same-actions');
    }
    out.set('condition-' + condition, seats);
  }
  return out;
}
const ndCfg = {plateau: {iterations: 5, confidence: 1.96, minDivergenceRate: 0.15, minDivergedGames: 3}, minIterationGames: 12};
const ndA = {sha256: '4'.repeat(64), games: 12, comparisons: 36, rate: 0.50, seeds: [101], sizes: [18], tiers: TIERS.slice(), behavior: behaviorWithOneDivergence(false), outcomes: new Map()};
const ndB = {sha256: '5'.repeat(64), games: 12, comparisons: 36, rate: 0.50, seeds: [101], sizes: [18], tiers: TIERS.slice(), behavior: behaviorWithOneDivergence(true), outcomes: new Map()};
const ndScan = plateauScan([ndA, ndB], ndCfg);
const ndRow = ndScan.iterations.at(-1) || {};
check('near-duplicate behavior does not advance plateau streak',
  ndRow.verdict === 'near-duplicate' && ndScan.streak === 0 && ndScan.streakByScope.narrow === 0,
  'verdict ' + ndRow.verdict + ', streak ' + ndScan.streak);

// Shared score aggregation: competitive is the pooled midline+strong mean and
// rookieGap is rookie minus that competitive mean.
function syntheticRow(opponents, ranks) {
  return {report: {faults: [], games: [{seats: ['current', ...opponents], ranks, requested_seed: 101, size: 18}]}};
}
const rookieIds = tiers.get('rookie').map(item => item.id);
const midlineIds = tiers.get('midline').map(item => item.id);
const strongIds = tiers.get('strong').map(item => item.id);
const scoreRows = [
  syntheticRow(rookieIds, [1, 2, 2, 2]),
  syntheticRow(midlineIds, [2, 1, 3, 4]),
  syntheticRow(strongIds, [3, 1, 2, 4]),
];
const summary = summarizeRows(scoreRows);
const close = (a, b) => Math.abs(a - b) < 1e-9;
check('scores compute competitive mean and rookie gap',
  summary.competitive.games === 2 && summary.competitive.comparisons === 6 &&
  close(summary.competitive.rate, 0.5) && close(summary.rookieGap, 0.5),
  'competitive ' + summary.competitive.rate + ', rookieGap ' + summary.rookieGap);

// Protocol checker regression: a legal synchronous bot passes; direction -1 is
// a non-zero structured failure that names action[3], direction and -1.
// Replay verifier regression: a minimal schema-valid replay verifies cleanly.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ffa-unit-'));
const tempFiles = [];
try {
  const legalBot = path.join(tmp, 'legal-bot.js');
  const badBot = path.join(tmp, 'bad-bot.js');
  const replayFile = path.join(tmp, 'legal-replay.json');
  tempFiles.push(legalBot, badBot, replayFile);
  fs.writeFileSync(legalBot, 'module.exports.act = () => [1,0,0,0,0];\n', 'utf8');
  fs.writeFileSync(badBot, 'module.exports.act = () => [0,0,0,-1,0];\n', 'utf8');

  const checkBot = path.join(WS, 'tools/check-bot.mjs');
  const runBot = file => spawnSync(process.execPath,
    [checkBot, '--bot', file, '--turns', '5', '--games', '1', '--size', '14'],
    {cwd: WS, encoding: 'utf8', windowsHide: true, timeout: 20000});
  const good = runBot(legalBot);
  const goodText = (good.stdout || '') + (good.stderr || '');
  check('check-bot accepts a legal synchronous bot',
    good.status === 0 && goodText.includes('PASS check-bot'),
    'exit ' + good.status);
  const bad = runBot(badBot);
  const badText = (bad.stdout || '') + (bad.stderr || '');
  check('check-bot rejects direction -1 with structured action detail',
    bad.status !== 0 && badText.includes('action[3]') && badText.includes('direction') && badText.includes('-1'),
    'exit ' + bad.status);

  const cells = 8 * 8;
  const owners = Buffer.alloc(cells, 0xff).toString('base64');
  const armies = Buffer.alloc(cells * 4).toString('base64');
  const mask = Buffer.alloc(cells).toString('base64');
  const replay = {
    meta: {schema: 'aob-generals-replay/2', n: 4, h: 8, w: 8, turns: 0, winner: -1,
      reason: 'turn-limit', bots: ['a', 'b', 'c', 'd'], faults: [0, 0, 0, 0]},
    frames: [{t: 0, o: owners, a: armies, g: mask, c: mask,
      eliminated: [false, false, false, false], events: []}],
  };
  fs.writeFileSync(replayFile, JSON.stringify(replay), 'utf8');
  const verified = spawnSync(process.execPath, [path.join(WS, 'verify.mjs'), '--replay', replayFile],
    {cwd: WS, encoding: 'utf8', windowsHide: true, timeout: 10000});
  const verifyText = (verified.stdout || '') + (verified.stderr || '');
  check('verify accepts a schema-valid replay',
    verified.status === 0 && verifyText.includes('"frames":1'),
    'exit ' + verified.status);
} finally {
  for (const file of tempFiles) {
    try { fs.unlinkSync(file); } catch {}
  }
  try { fs.rmdirSync(tmp); } catch {}
}

process.exitCode = fails ? 1 : 0;
