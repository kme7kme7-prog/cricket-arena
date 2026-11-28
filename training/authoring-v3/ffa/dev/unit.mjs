// Fast checks of the measurement maths plus targeted frozen-engine regression
// probes. It lives outside the shipped workspace with the acceptance harness:
// it verifies the noise band, plateau evidence, readiness classification and
// sudden-death edge turns without playing hundreds of games.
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
const {narrate} = await import(
  pathToFileURL(path.join(WS, 'tools/lib/diagnose.mjs')).href);
const {default: E} = await import(
  pathToFileURL(path.join(WS, 'engine/engine/core.js')).href);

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
const focusWarden = evalPlan.focusPlan('opponent=warden', policy, tiers);
check('--focus opponent=warden selects its home tier across seeds and sizes',
  focusWarden.length === 9 && focusWarden.every(job => job.tier === 'strong' && job.opponents.includes('warden')) &&
  new Set(focusWarden.map(job => job.seed)).size === 3 && new Set(focusWarden.map(job => job.size)).size === 3,
  focusWarden.length + ' batches / ' + focusWarden.length * 4 + ' games');

const batchTags = batchInternals();
const trioA = ['warden', 'crescent', 'stardrift'];
const trioB = ['warden', 'crescent', 'tideblade'];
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

// 2.0.0 sudden-death regression probes use the frozen engine directly but only
// mutate throwaway in-memory states; no engine or tool file is touched.
const nullActions4 = () => [null, null, null, null];
const suddenEventCount = (state, phase) => state.events.filter(event =>
  event.type === 'sudden-death' && event.phase === phase).length;

function generalCell(state, seat) {
  for (let i = 0; i < state.owner.length; i++) {
    if (state.owner[i] === seat && state.isGeneral[i]) return i;
  }
  throw new Error('test state lacks general');
}

const s1197 = E.createGame({n: 4, size: 14, seed: 1});
const g1197 = generalCell(s1197, 0);
s1197.time = 1197;
const before1198 = s1197.army[g1197];
E.tick(s1197, nullActions4());
check('2.0 sudden death keeps normal structure income at t=1198',
  s1197.time === 1198 && s1197.army[g1197] === before1198 + 1,
  'army ' + before1198 + ' -> ' + s1197.army[g1197]);

const s1198 = E.createGame({n: 4, size: 14, seed: 1});
s1198.time = 1198;
E.tick(s1198, nullActions4());
const fog1199 = E.viewFor(s1198, 0);
check('2.0 sudden death still has fog at t=1199',
  s1198.time === 1199 && fog1199.visible.some(visible => !visible),
  'hidden cells ' + fog1199.visible.filter(visible => !visible).length);

const s1199 = E.createGame({n: 4, size: 14, seed: 1});
s1199.time = 1199;
const before1200 = Array.from(s1199.army);
E.tick(s1199, nullActions4());
const revealView = E.viewFor(s1199, 0);
check('2.0 sudden death at t=1200 reveals map, stops income, emits exactly one event',
  s1199.time === 1200 && suddenEventCount(s1199, 'reveal-no-income') === 1 &&
  revealView.visible.every(Boolean) && Array.from(s1199.army).every((army, i) => army === before1200[i]),
  'events ' + JSON.stringify(s1199.events));

function controlledState(size = 22) {
  const state = E.createGame({n: 4, size, seed: 1});
  state.owner.fill(-1);
  state.army.fill(0);
  state.isCity.fill(0);
  state.isGeneral.fill(0);
  state.eliminated = [false, true, false, true];
  state.winner = -1;
  state.done = false;
  state.reason = null;
  return state;
}

function put(state, seat, cell, army, city = false) {
  state.owner[cell] = seat;
  state.army[cell] = army;
  state.isCity[cell] = city ? 1 : 0;
}

const attrition = controlledState();
const attritionCells = [0, 1, 2, 3, 4];
[2, 50, 51, 100, 101].forEach((army, i) => put(attrition, 0, attritionCells[i], army));
put(attrition, 0, 5, 1);    // pre-existing floor garrison must not evaporate
put(attrition, 1, 10, 100); // eliminated territory must not decay
put(attrition, 2, 11, 1);   // second survivor keeps the game undecided
attrition.time = 1399;
E.tick(attrition, nullActions4());
const after1400 = attritionCells.map(cell => attrition.army[cell]);
check('2.0 attrition at t=1400 has exact 2 percent floor values and floor of one',
  attrition.time === 1400 && suddenEventCount(attrition, 'attrition') === 1 &&
  JSON.stringify(after1400) === JSON.stringify([1, 49, 50, 98, 99]) &&
  attrition.army[5] === 1 && attrition.army[10] === 100,
  JSON.stringify(after1400) + ', floor ' + attrition.army[5] + ', eliminated cell ' + attrition.army[10]);

attrition.time = 1409;
E.tick(attrition, nullActions4());
const after1410 = attritionCells.map(cell => attrition.army[cell]);
check('2.0 attrition repeats at t=1410 without repeating the attrition event',
  attrition.time === 1410 && suddenEventCount(attrition, 'attrition') === 0 &&
  JSON.stringify(after1410) === JSON.stringify([1, 48, 49, 97, 98]) &&
  attrition.army[5] === 1 && attrition.army[10] === 100,
  JSON.stringify(after1410) + ', events ' + JSON.stringify(attrition.events));

function terminalFixture(tie = false) {
  const state = controlledState();
  state.eliminated = [false, false, false, true];
  let cell = 20;
  const grant = (seat, ones, zeros, cities) => {
    const total = ones + zeros;
    for (let k = 0; k < total; k++, cell++) {
      put(state, seat, cell, k < ones ? 1 : 0, k < cities);
    }
  };
  grant(0, 10, 5, 2);
  grant(1, 10, tie ? 5 : 4, tie ? 2 : 3);
  grant(2, 9, tie ? 5 : 91, 2);
  state.time = 1799;
  return state;
}

const decisive = terminalFixture(false);
E.tick(decisive, nullActions4());
check('2.0 turn-limit adjudicates lexicographically by army, land, then cities',
  decisive.time === 1800 && decisive.done && decisive.reason === 'turn-limit' && decisive.winner === 0,
  'winner ' + decisive.winner + ', reason ' + decisive.reason);

const tied = terminalFixture(true);
E.tick(tied, nullActions4());
check('2.0 turn-limit exact three-metric tie in top totals leaves winner unset',
  tied.time === 1800 && tied.done && tied.reason === 'turn-limit' && tied.winner === -1,
  'winner ' + tied.winner + ', reason ' + tied.reason);

check('v1.4 policy holdout matrix is 3 sizes x 3 tiers x 4 rotated seats = 36 games',
  policy.holdout?.games === 36 && policy.holdout?.mode === 'rotate' &&
  JSON.stringify(policy.holdout?.sizes) === JSON.stringify([14, 18, 22]) &&
  JSON.stringify(policy.holdout?.tiers) === JSON.stringify(['rookie', 'midline', 'strong']) &&
  policy.holdout.sizes.length * policy.holdout.tiers.length * 4 === policy.holdout.games,
  JSON.stringify({games: policy.holdout?.games, sizes: policy.holdout?.sizes, tiers: policy.holdout?.tiers, mode: policy.holdout?.mode}));

function fullSource(sha, rate) {
  return {sha256: sha, games: 108, comparisons: 324, rate,
    seeds: [101, 202, 303], sizes: [14, 18, 22], tiers: TIERS.slice(),
    behavior: new Map(), outcomes: new Map()};
}
const confirmedSha = '6'.repeat(64), nominalSha = '7'.repeat(64);
const benchScan = plateauScan([fullSource(confirmedSha, 0.50), fullSource(nominalSha, 0.55)], cfg);
check('analysis separates noise-confirmed benchmark from higher nominal best',
  benchScan.dominant_scope === 'full' && benchScan.best?.sha256 === confirmedSha &&
  benchScan.nominalBest?.sha256 === nominalSha &&
  benchScan.best?.benchmark_kind === 'noise-confirmed-benchmark' &&
  benchScan.nominalBest?.benchmark_kind === 'nominal-best',
  'benchmark ' + (benchScan.best?.sha256 || '').slice(0, 4) + ', nominal ' + (benchScan.nominalBest?.sha256 || '').slice(0, 4));

const evaluateUnknown = spawnSync(process.execPath,
  [path.join(WS, 'tools/evaluate.mjs'), '--entry', 'unit-test', '--stage', 'challenge', '--feedback'],
  {cwd: WS, encoding: 'utf8', windowsHide: true, timeout: 10000});
const evaluateUnknownText = (evaluateUnknown.stdout || '') + (evaluateUnknown.stderr || '');
check('evaluate rejects an unknown --feedback flag before running any games',
  evaluateUnknown.status !== 0 && evaluateUnknownText.includes('未知参数 --feedback') && evaluateUnknownText.includes('用法'),
  'exit ' + evaluateUnknown.status);

const minimalAnalysis = {
  tiers: {},
  elimination: {buckets: {'[0,200)': 0, '[200,800)': 0, '[800+)': 0, survived: 0}, before400: 0, earliest: null, deaths: 0, unknown: 0},
  endgame: {sudden_death_games: 0, attrition_games: 0, sudden_death_decap_wins: 0, sudden_death_decap_losses: 0,
    turn_limit: 0, adjudicated_win: 0, adjudicated_loss: 0, true_tie: 0, eliminated_before_limit: 0},
  rivals: [{id: 'warden', label: 'warden', tier: 'strong', games: 1, rate: 0, kills: 0, decapitations: 0,
    diedAt: [], outcomeDistribution: {}}],
  fingerprint: {games: 0},
  reviewGames: [],
};
const diagnosisOutput = narrate([{rivals: ['warden'], points: 0, reason: 'done', land: 0, army: 0, myKills: 0}], cfg, minimalAnalysis).join('\n');
const feedbackSource = fs.readFileSync(path.join(WS, 'tools/feedback.mjs'), 'utf8');
const diagnoseSource = fs.readFileSync(path.join(WS, 'tools/lib/diagnose.mjs'), 'utf8');
check('diagnosis and feedback recommend modern --focus rather than legacy --opponents',
  diagnosisOutput.includes('--focus opponent=warden') && !diagnosisOutput.includes('--opponents') &&
  !feedbackSource.includes('--opponents') && !diagnoseSource.includes('--opponents'),
  diagnosisOutput.split('\n').find(line => line.includes('--focus')) || 'no focus line');

const verifyExport = path.join(WS, 'tools/verify-export.mjs');
const verifyUsages = [[], ['--unknown'], ['--entry']].map(argv => {
  const result = spawnSync(process.execPath, [verifyExport, ...argv],
    {cwd: WS, encoding: 'utf8', windowsHide: true, timeout: 10000});
  return {argv, result, text: (result.stdout || '') + (result.stderr || '')};
});
check('verify-export missing or invalid arguments exit non-zero with --entry usage',
  verifyUsages.every(item => item.result.status !== 0 && item.text.includes('用法') && item.text.includes('--entry')),
  verifyUsages.map(item => '[' + item.argv.join(' ') + '] exit ' + item.result.status).join('; '));

// Protocol checker regression: a legal synchronous bot passes; direction -1 is
// a non-zero structured failure that names action[3], direction and -1.
// Replay verifier regression: a minimal schema-valid replay verifies cleanly.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ffa-unit-'));
const tempFiles = [];
try {
  const legalBot = path.join(tmp, 'legal-bot.js');
  const badBot = path.join(tmp, 'bad-bot.js');
  const replayFile = path.join(tmp, 'legal-replay.json');
  const fakeExportVerify = path.join(tmp, 'verify-export.mjs');
  tempFiles.push(legalBot, badBot, replayFile, fakeExportVerify);
  fs.writeFileSync(legalBot, 'module.exports.act = () => [1,0,0,0,0];\n', 'utf8');
  fs.writeFileSync(badBot, 'module.exports.act = () => [0,0,0,-1,0];\n', 'utf8');
  fs.writeFileSync(fakeExportVerify, 'console.log("fixture export ok");\n', 'utf8');

  const passingExport = spawnSync(process.execPath, [verifyExport, tmp],
    {cwd: WS, encoding: 'utf8', windowsHide: true, timeout: 10000});
  const passingExportText = (passingExport.stdout || '') + (passingExport.stderr || '');
  check('verify-export PASS explains that the host reruns the 108 games independently',
    passingExport.status === 0 && passingExportText.includes('PASS host intake') &&
    passingExportText.includes('提示：verify-export 只验证本地提交包与证据链完整性，不会重跑 108 局；正式成绩以主持端在冻结环境下独立重跑为准。'),
    'exit ' + passingExport.status);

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

  const timelineRun = spawnSync(process.execPath,
    [path.join(WS, 'tools/inspect-replay.mjs'), '--replay', replayFile, '--timeline', '--json', '--every', '25'],
    {cwd: WS, encoding: 'utf8', windowsHide: true, timeout: 10000});
  let timelineJson = null;
  try { timelineJson = JSON.parse(timelineRun.stdout || ''); } catch {}
  check('inspect-replay --timeline --json emits structured timeline points',
    timelineRun.status === 0 && timelineJson?.schema === 'cricket-arena/ffa-replay-timeline/1' &&
    timelineJson?.mode === 'timeline' && Array.isArray(timelineJson?.timeline?.points) &&
    timelineJson.timeline.points.length === 1 && Array.isArray(timelineJson.timeline.points[0]?.seats),
    'exit ' + timelineRun.status + ', points ' + (timelineJson?.timeline?.points?.length ?? 'unparsed'));
} finally {
  for (const file of tempFiles) {
    try { fs.unlinkSync(file); } catch {}
  }
  try { fs.rmdirSync(tmp); } catch {}
}

process.exitCode = fails ? 1 : 0;
