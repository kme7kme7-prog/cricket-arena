import fs from 'node:fs';
import path from 'node:path';
import {batches} from './store.mjs';
import {roster, TIERS} from './common.mjs';

// One place decides whether a submission is ready. tools/status.mjs prints these
// numbers for a human, tools/submit.mjs refuses on the same numbers, so the
// prompt, the progress report and the gate can never disagree.

// A score here is a win rate over pairwise comparisons: each comparison is a
// 0 / 0.5 / 1 outcome, so its uncertainty is binomial. Comparing two versions
// therefore uses the normal approximation of the difference of two proportions,
// not a fixed "2% counts as better" threshold that would call noise progress.
export function noiseBand(pA, nA, pB, nB, z = 1.96) {
  const a = Math.max(nA, 1), b = Math.max(nB, 1);
  return z * Math.sqrt((pA * (1 - pA)) / a + (pB * (1 - pB)) / b);
}

function firstSeen(dir) {
  const file = path.join(dir, 'iteration-log.jsonl');
  const out = new Map();
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let item = null;
    try { item = JSON.parse(line); } catch { continue; }
    if (!item || !item.sha256 || !item.at) continue;
    const at = Date.parse(item.at);
    if (!Number.isFinite(at)) continue;
    const before = out.get(item.sha256);
    if (before === undefined || at < before) out.set(item.sha256, at);
  }
  return out;
}

const conditionKey = (seed, size, rivals) => seed + '|' + size + '|' + [...rivals].sort().join(',');

// Per-source totals plus every game's action-stream digest, so "a new version"
// can be checked for actually deciding differently on the same board instead of
// only looking different on disk.
export function sourceLedger(dir, stage = 'challenge') {
  const times = firstSeen(dir);
  const tierOf = new Map(roster().opponents.map(item => [item.id, item.tier]));
  const table = new Map();
  const order = [];
  for (const row of batches(dir, stage)) {
    const report = row.report;
    const sha = report.source_sha256;
    if (!sha) continue;
    let item = table.get(sha);
    if (!item) {
      item = {sha256: sha, reports: 0, games: 0, faults: 0, points: 0, comparisons: 0,
        seeds: new Set(), sizes: new Set(), seats: new Set(), opponents: new Set(), tiers: new Set(),
        ends: new Map(), behavior: new Map()};
      table.set(sha, item);
      order.push(sha);
    }
    item.reports++;
    item.faults += (report.faults || []).length;
    for (const game of report.games || []) {
      const seat = (game.seats || []).indexOf('current');
      if (seat < 0) continue;
      item.games++;
      item.seeds.add(game.requested_seed);
      item.sizes.add(game.size);
      item.seats.add(seat);
      item.ends.set(game.reason, (item.ends.get(game.reason) || 0) + 1);
      const rivals = (game.seats || []).filter(id => id !== 'current');
      for (const id of rivals) {
        item.opponents.add(id);
        if (tierOf.has(id)) item.tiers.add(tierOf.get(id));
      }
      for (let i = 0; i < game.ranks.length; i++) {
        if (i === seat) continue;
        item.comparisons++;
        item.points += game.ranks[seat] < game.ranks[i] ? 1 : game.ranks[seat] === game.ranks[i] ? 0.5 : 0;
      }
      const key = conditionKey(game.requested_seed, game.size, rivals);
      const seats = item.behavior.get(key) || new Map();
      seats.set(seat, game.actions_sha256);
      item.behavior.set(key, seats);
    }
  }
  return order.map(sha => table.get(sha))
    .sort((a, b) => {
      const ta = times.get(a.sha256) ?? Infinity, tb = times.get(b.sha256) ?? Infinity;
      if (ta !== tb) return ta < tb ? -1 : 1;
      return order.indexOf(a.sha256) - order.indexOf(b.sha256);
    })
    .map(item => ({
      ...item,
      seeds: [...item.seeds].sort((a, b) => a - b),
      sizes: [...item.sizes].sort((a, b) => a - b),
      seats: [...item.seats].sort((a, b) => a - b),
      opponents: [...item.opponents].sort(),
      tiers: TIERS.filter(tier => item.tiers.has(tier)),
      rate: item.comparisons ? item.points / item.comparisons : null,
      firstAt: Number.isFinite(times.get(item.sha256)) ? times.get(item.sha256) : null,
    }));
}

// Two sources with byte-identical action streams on every shared board are the
// same strategy under two file hashes; they must not count twice.
function sameBehavior(a, b) {
  let shared = 0;
  for (const [key, seats] of a.behavior) {
    const other = b.behavior.get(key);
    if (!other) continue;
    shared++;
    for (const [seat, digest] of seats) {
      if (other.has(seat) && other.get(seat) !== digest) return false;
    }
  }
  return shared > 0;
}

export function behavioralSources(sources) {
  const groups = [];
  for (const source of sources) {
    const group = groups.find(members => members.some(member => sameBehavior(member, source)));
    if (group) group.push(source); else groups.push([source]);
  }
  return groups.map(members => members[0]);
}

// How many versions in a row failed to beat the best score so far by more than
// the binomial noise band. This is the "cannot improve further" meter.
export function plateauScan(sources, cfg) {
  const z = cfg.plateau?.confidence ?? 1.96;
  const need = cfg.plateau?.iterations ?? 9;
  const minGames = cfg.minIterationGames ?? 12;
  const measured = sources.filter(item => item.comparisons > 0 && item.games >= minGames);
  if (!measured.length) {
    return {streak: 0, need, z, measured: 0, minGames, best: null, iterations: [],
      note: '还没有达到 ' + minGames + ' 局挑战的版本。'};
  }
  let best = measured[0];
  let streak = 0;
  const iterations = [{sha256: best.sha256.slice(0, 12), rate: best.rate, comparisons: best.comparisons,
    games: best.games, verdict: 'initial', band: null}];
  for (let i = 1; i < measured.length; i++) {
    const item = measured[i];
    const band = noiseBand(best.rate, best.comparisons, item.rate, item.comparisons, z);
    if (item.rate - best.rate > band) {
      iterations.push({sha256: item.sha256.slice(0, 12), rate: item.rate, comparisons: item.comparisons,
        games: item.games, verdict: 'improved', band});
      best = item;
      streak = 0;
    } else {
      streak++;
      iterations.push({sha256: item.sha256.slice(0, 12), rate: item.rate, comparisons: item.comparisons,
        games: item.games, verdict: 'within-noise', band});
    }
  }
  return {streak, need, z, minGames, measured: measured.length,
    best: {sha256: best.sha256, rate: best.rate, comparisons: best.comparisons}, iterations};
}

// The ordered checklist an author is measured against, with the exact command
// that closes each gap. A refusal must never say only "not enough".
export function coverageCheck(chosen, cfg, entryName) {
  const rosterIds = roster().opponents.map(item => item.id);
  const tiers = TIERS.filter(tier => roster().opponents.some(item => item.tier === tier));
  const sizes = cfg.challenge.sizes ?? [14, 18, 22];
  const seats = cfg.challenge.requiredSeats ?? [0, 1, 2, 3];
  if (!chosen) {
    return {gaps: [{code: 'no-challenge', message: '所选候选还没有任何挑战报告。',
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep version'}], checks: []};
  }
  const checks = [
    {key: 'games', label: '有效挑战局', have: chosen.games, need: cfg.challenge.minValidGames,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep full'},
    {key: 'seeds', label: '不同种子', have: chosen.seeds.length, need: cfg.challenge.minSeeds,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep full'},
    {key: 'sizes', label: '地图尺寸', have: chosen.sizes.length, need: sizes.length,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep full'},
    {key: 'opponents', label: '陪练', have: chosen.opponents.length, need: rosterIds.length,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep version'},
    {key: 'tiers', label: '档位', have: chosen.tiers.length, need: tiers.length,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep version'},
    {key: 'seats', label: '席位', have: chosen.seats.length, need: seats.length,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep version'},
  ];
  const gaps = [];
  for (const check of checks) {
    if (check.have < check.need) {
      gaps.push({code: check.key,
        message: check.label + ' ' + check.have + '/' + check.need + '（还差 ' + (check.need - check.have) + '）',
        fix: check.fix});
    }
  }
  return {gaps, checks};
}

export function evaluateGate(dir, cfg, {candidate, claimExhausted = false, entryName = '<作品>'} = {}) {
  const sources = sourceLedger(dir);
  const distinct = behavioralSources(sources);
  const blockers = [];
  const chosen = candidate ? sources.find(item => item.sha256 === candidate) || null : null;

  if (!candidate) {
    blockers.push({code: 'candidate', message: '缺少 --candidate <最终候选源码 SHA>。',
      fix: 'node tools/freeze.mjs --entry ' + entryName + '，再把输出的 SHA 传进来。'});
  }
  const coverage = coverageCheck(candidate ? chosen : null, cfg, entryName);
  if (candidate) blockers.push(...coverage.gaps);

  // Proof of iteration: behaviourally distinct versions that were each really
  // measured. A version with three games has proven nothing.
  const minGames = cfg.minIterationGames ?? 12;
  const measured = distinct.filter(item => item.games >= minGames);
  const iterationNeed = cfg.challenge.minBehavioralSources;
  if (measured.length < iterationNeed) {
    blockers.push({code: 'iteration-depth',
      message: '行为不同的实测版本 ' + measured.length + '/' + iterationNeed +
        '（每版至少 ' + minGames + ' 局挑战；只改注释或空格使动作流相同，不算新版本）。',
      fix: '每改一版跑一次 node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep version'});
  }

  const scan = plateauScan(distinct, cfg);
  const z = cfg.plateau?.confidence ?? 1.96;
  const finalSource = candidate ? measured.find(item => item.sha256 === candidate) || null : null;
  const firstSource = measured[0] || null;
  let passedBy = null, gain = null;
  if (firstSource && finalSource) {
    gain = finalSource.rate - firstSource.rate;
    if (gain > noiseBand(firstSource.rate, firstSource.comparisons, finalSource.rate, finalSource.comparisons, z)) {
      passedBy = 'improved';
    }
  }
  // The exhausted exit is available only as an explicit claim. Leaving it
  // implicit would let a stuck author ship without ever saying so, and the
  // claim is the record that they stopped on purpose rather than by accident.
  const plateauEstablished = scan.streak >= scan.need && scan.measured >= scan.need + 1;
  if (!passedBy && plateauEstablished && claimExhausted) passedBy = 'exhausted';

  if (!passedBy && finalSource) {
    if (claimExhausted && !plateauEstablished) {
      blockers.push({code: 'plateau-not-established',
        message: '声称「已无法提升」，但连续无实质提升只有 ' + scan.streak + '/' + scan.need +
          ' 次。再试 ' + Math.max(0, scan.need - scan.streak) + ' 个行为不同的版本。',
        fix: '继续迭代；每版至少 ' + minGames + ' 局挑战，再读 node tools/status.mjs。'});
    } else if (plateauEstablished) {
      blockers.push({code: 'exhausted-not-claimed',
        message: '连续 ' + scan.streak + ' 个版本都没有实质提升，已经够到「无法提升」的条件，' +
          '但没有显式声明。这条路要求作者明确说「我停在这里，是因为不能再好了」。',
        fix: '确认这就是最终稿后：node tools/submit.mjs --entry ' + entryName +
          ' --candidate ' + candidate + ' --claim-exhausted'});
    } else {
      blockers.push({code: 'no-progress',
        message: '没有可证明的提升：最终候选与首个实测版本之差 ' +
          (gain === null ? '无法计算' : (gain * 100).toFixed(1) + ' 分') +
          ' 落在噪声带内，且连续无提升只有 ' + scan.streak + '/' + scan.need + ' 次。',
        fix: '继续迭代到有实质提升；或跑够 ' + scan.need + ' 次无提升后加 --claim-exhausted 交卷。'});
    }
  }

  if (candidate) {
    const commit = path.join(dir, 'evaluations', 'holdout', candidate, 'commit.json');
    if (!fs.existsSync(commit)) {
      blockers.push({code: 'holdout', message: '所选候选还没有留出。',
        fix: 'node tools/holdout.mjs --entry ' + entryName + ' --candidate ' + candidate});
    } else {
      const games = batches(dir, 'holdout').filter(row => row.candidate === candidate)
        .flatMap(row => row.report.games || []);
      if (games.length < cfg.holdout.games) {
        blockers.push({code: 'holdout-games', message: '留出有效局 ' + games.length + '/' + cfg.holdout.games + '。',
          fix: 'node tools/holdout.mjs --entry ' + entryName + ' --candidate ' + candidate});
      }
    }
  }

  return {ready: blockers.length === 0 && !!candidate, path: passedBy, passedBy, blockers, sources, distinct, scan, chosen,
    coverage, iteration: {measured: measured.length, need: iterationNeed, minGames},
    gain, plateauNeed: scan.need, plateauEstablished};
}
