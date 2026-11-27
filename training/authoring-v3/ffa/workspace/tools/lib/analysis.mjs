import fs from 'node:fs';
import path from 'node:path';
import {batches} from './store.mjs';
import {roster, TIERS} from './common.mjs';

// One place evaluates readiness evidence. tools/status.mjs prints these numbers
// for a human and tools/export.mjs uses the same result, so the prompt, the
// progress report and the exporter can never disagree. Improvement/plateau is
// statistical evidence here, not a hard proof-of-work gate.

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
        ends: new Map(), behavior: new Map(), outcomes: new Map()};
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
      let gamePoints = 0;
      for (let i = 0; i < game.ranks.length; i++) {
        if (i === seat) continue;
        item.comparisons++;
        const value = game.ranks[seat] < game.ranks[i] ? 1 : game.ranks[seat] === game.ranks[i] ? 0.5 : 0;
        item.points += value;
        gamePoints += value;
      }
      const key = conditionKey(game.requested_seed, game.size, rivals);
      const seats = item.behavior.get(key) || new Map();
      seats.set(seat, game.actions_sha256);
      item.behavior.set(key, seats);
      // Per-game outcomes keyed by exact condition+seat make paired version
      // comparison possible: two versions measured on the same board can be
      // compared game by game instead of subtracting two noisy totals that may
      // not even cover the same measurement scope.
      const outKey = key + '|' + seat;
      if (!item.outcomes.has(outKey)) {
        item.outcomes.set(outKey, {rate: gamePoints / Math.max(1, game.ranks.length - 1), points: gamePoints});
      }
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

// Measurement scope classes. A 12-game single-board score and a 108-game full
// sweep are different measurements; displaying the smaller one's extreme value
// as "best ever" winner-curses every later version. Classification is by
// coverage breadth, not raw game count, because rookie-only partial runs can
// inflate both.
export function scopeOf(item) {
  const seeds = item.seeds?.length ?? 0, sizes = item.sizes?.length ?? 0, tiers = item.tiers?.length ?? 0;
  if (seeds >= 3 && sizes >= 3 && tiers >= 3 && item.games >= 100) return 'full';
  if ((seeds >= 2 || sizes >= 2) && tiers >= 2 && item.games >= 24) return 'medium';
  return 'narrow';
}

export const SCOPE_LABEL = {full: '全量', medium: '分层', narrow: '窄板'};

// Paired comparison over exactly shared measurement conditions. Two versions
// often cover different scopes (12 fixed iteration boards vs the full 108-game
// sweep); subtracting their totals compares different boards and calls noise
// progress. Here every difference is computed game by game on boards both
// versions actually played, and the band comes from the spread of those
// per-game differences. Returns null when overlap is too thin to say anything.
export function pairedGain(older, newer, z = 1.96) {
  if (!older?.outcomes || !newer?.outcomes) return null;
  const diffs = [];
  for (const [key, mine] of newer.outcomes) {
    const other = older.outcomes.get(key);
    if (other) diffs.push(mine.rate - other.rate);
  }
  if (diffs.length < 8) return null;
  const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const variance = diffs.length > 1
    ? diffs.reduce((sum, d) => sum + (d - mean) * (d - mean), 0) / (diffs.length - 1)
    : 0;
  const band = z * Math.sqrt(variance / diffs.length);
  return {games: diffs.length, mean, band, method: 'paired'};
}

// How many versions in a row failed to beat the best score so far by more than
// the binomial noise band. In guided v1 this is trajectory evidence, not a
// ceremonial proof obligation.
export function plateauScan(sources, cfg) {
  const z = cfg.plateau?.confidence ?? 1.96;
  const need = cfg.plateau?.iterations ?? 5;
  const minGames = cfg.minIterationGames ?? 12;
  const measured = sources.filter(item => item.comparisons > 0 && item.games >= minGames);
  if (!measured.length) {
    return {streak: 0, need, z, measured: 0, minGames, best: null, iterations: [],
      note: '还没有达到 ' + minGames + ' 局挑战的版本。'};
  }
  const classes = measured.map(item => scopeOf(item));
  const dominant = classes.includes('full') ? 'full' : classes.includes('medium') ? 'medium' : 'narrow';
  let best = measured[0];
  let streak = 0;
  const iterations = [{sha256: best.sha256.slice(0, 12), rate: best.rate, comparisons: best.comparisons,
    games: best.games, verdict: 'initial', band: null, scope: scopeOf(best)}];
  for (let i = 1; i < measured.length; i++) {
    const item = measured[i];
    // Paired on shared boards when possible; the unpaired band is only a
    // fallback for thin overlap and is labeled so reviewers do not read it as
    // a like-for-like measurement.
    const paired = pairedGain(best, item, z);
    let gain, band, method, overlap = null;
    if (paired) {
      gain = paired.mean; band = paired.band; method = 'paired'; overlap = paired.games;
    } else {
      gain = item.rate - best.rate;
      band = noiseBand(best.rate, best.comparisons, item.rate, item.comparisons, z);
      method = 'unpaired-fallback';
    }
    const row = {sha256: item.sha256.slice(0, 12), rate: item.rate, comparisons: item.comparisons,
      games: item.games, band, method, paired_games: overlap, scope: scopeOf(item)};
    const contestable = scopeOf(item) === dominant || scopeOf(best) !== dominant;
    if (gain > band && contestable) {
      iterations.push({...row, verdict: 'improved'});
      best = item;
      streak = 0;
    } else {
      streak++;
      iterations.push({...row, verdict: gain > band ? 'improved-out-of-scope' : 'within-noise'});
    }
  }
  return {streak, need, z, minGames, measured: measured.length,
    best: {sha256: best.sha256, rate: best.rate, comparisons: best.comparisons,
      scope: scopeOf(best), dominant_scope: dominant}, iterations};
}

// The ordered checklist an author is measured against, with the exact command
// that closes each gap. A refusal must never say only "not enough".
export function coverageCheck(chosen, cfg, entryName) {
  const rosterIds = roster().opponents.map(item => item.id);
  const tiers = TIERS.filter(tier => roster().opponents.some(item => item.tier === tier));
  const sizes = cfg.challenge.sizes ?? [14, 18, 22];
  const seats = cfg.challenge.requiredSeats ?? [0, 1, 2, 3];
  const view = chosen || {games: 0, seeds: [], sizes: [], opponents: [], tiers: [], seats: []};
  const checks = [
    {key: 'games', label: '有效挑战局', have: view.games, need: cfg.challenge.minValidGames,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep full'},
    {key: 'seeds', label: '不同种子', have: view.seeds.length, need: cfg.challenge.minSeeds,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep full'},
    {key: 'sizes', label: '地图尺寸', have: view.sizes.length, need: sizes.length,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep full'},
    {key: 'opponents', label: '陪练', have: view.opponents.length, need: rosterIds.length,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep version'},
    {key: 'tiers', label: '档位', have: view.tiers.length, need: tiers.length,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep version'},
    {key: 'seats', label: '席位', have: view.seats.length, need: seats.length,
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep version'},
  ];
  const gaps = [];
  if (!chosen) {
    gaps.push({code: 'no-challenge', message: '所选候选还没有任何挑战报告。',
      fix: 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep version'});
  }
  for (const check of checks) {
    if (check.have < check.need) {
      gaps.push({code: check.key,
        message: check.label + ' ' + check.have + '/' + check.need + '（还差 ' + (check.need - check.have) + '）',
        fix: check.fix});
    }
  }
  return {gaps, checks};
}

// Improvement/plateau is evidence about what happened, not a ceremonial proof
// the author must supply before anyone is allowed to look at the bot. The same
// noise-band maths is kept; only its meaning in the workflow changed.
export function improvementEvidence(distinct, cfg, candidate) {
  const scan = plateauScan(distinct, cfg);
  const z = cfg.plateau?.confidence ?? 1.96;
  const minGames = cfg.minIterationGames ?? 12;
  const measured = distinct.filter(item => item.comparisons > 0 && item.games >= minGames);
  const firstSource = measured[0] || null;
  const finalSource = candidate ? measured.find(item => item.sha256 === candidate) || null : null;
  let gain = null, band = null, state = 'inconclusive', method = null, pairedGames = null;
  if (firstSource && finalSource) {
    const paired = pairedGain(firstSource, finalSource, z);
    if (paired) {
      gain = paired.mean; band = paired.band; method = 'paired'; pairedGames = paired.games;
    } else {
      gain = finalSource.rate - firstSource.rate;
      band = noiseBand(firstSource.rate, firstSource.comparisons, finalSource.rate, finalSource.comparisons, z);
      method = 'unpaired-fallback';
    }
    if (gain > band) state = 'improved';
  }
  const plateauEstablished = scan.streak >= scan.need && scan.measured >= scan.need + 1;
  if (state !== 'improved' && plateauEstablished) state = 'plateau';
  return {state, gain, band, method, paired_games: pairedGames,
    first: firstSource ? {sha256: firstSource.sha256, rate: firstSource.rate,
    comparisons: firstSource.comparisons, games: firstSource.games} : null,
    final: finalSource ? {sha256: finalSource.sha256, rate: finalSource.rate,
      comparisons: finalSource.comparisons, games: finalSource.games} : null,
    plateauEstablished, scan};
}

// Readiness is the light evidence floor the host needs in order to trust the
// measurement: complete coverage of the final bytes, enough behaviourally
// distinct measured attempts to show the author iterated, a clean holdout, and
// no technical faults in the final evidence. It deliberately does not require
// proving improvement or exhaustion.
export function evaluateReadiness(dir, cfg, {candidate, entryName = '<作品>'} = {}) {
  const sources = sourceLedger(dir);
  const distinct = behavioralSources(sources);
  const chosen = candidate ? sources.find(item => item.sha256 === candidate) || null : null;
  const missing = [];
  const exportFix = 'node tools/export.mjs --entry ' + entryName + (candidate ? ' --candidate ' + candidate : '');

  const coverage = coverageCheck(chosen, cfg, entryName);
  const coverageGaps = chosen ? coverage.gaps : coverage.gaps.filter(gap => gap.code === 'no-challenge');
  for (const gap of coverageGaps) {
    missing.push({...gap, message: '最终候选完整测量不足：' + gap.message});
  }

  const minGames = cfg.minIterationGames ?? 12;
  const measured = distinct.filter(item => item.games >= minGames);
  const iterationNeed = cfg.challenge.minBehavioralSources;
  if (measured.length < iterationNeed) {
    missing.push({code: 'iteration-depth',
      message: '行为不同的实测版本 ' + measured.length + '/' + iterationNeed +
        '（每版至少 ' + minGames + ' 局挑战；动作流相同的版本不算）。',
      fix: '写一个带明确假设的下一版 bot.js，然后运行 node tools/evaluate.mjs --entry ' + entryName +
        ' --stage challenge --sweep version'});
  }

  if (chosen?.faults) {
    missing.push({code: 'challenge-faults',
      message: '最终候选的挑战测量含 ' + chosen.faults + ' 次技术故障；ready 要求最终测量没有技术故障。',
      fix: '运行 node tools/feedback.mjs --entry ' + entryName + ' 读故障与诊断；若是 bot 缺陷，修复后形成新源码并重新测量'});
  }

  const holdoutRows = candidate ? batches(dir, 'holdout').filter(row => row.candidate === candidate) : [];
  const holdoutGames = holdoutRows.flatMap(row => row.report.games || []);
  const holdoutFaults = holdoutRows.flatMap(row => row.report.faults || []);
  const commitFile = candidate ? path.join(dir, 'evaluations', 'holdout', candidate, 'commit.json') : null;
  const committed = !!(commitFile && fs.existsSync(commitFile));
  if (!committed) {
    missing.push({code: 'holdout', message: '最终候选还没有有效的 24 局留出承诺。',
      fix: exportFix + '（export 会自动冻结并补跑留出）'});
  } else if (holdoutGames.length < cfg.holdout.games) {
    missing.push({code: 'holdout-games', message: '留出有效局 ' + holdoutGames.length + '/' + cfg.holdout.games + '。',
      fix: exportFix + '（export 会复用有效承诺；无效留出需要人工检查）'});
  }
  if (holdoutFaults.length) {
    missing.push({code: 'holdout-faults',
      message: '留出含 ' + holdoutFaults.length + ' 次技术故障；ready 要求留出没有技术故障。',
      fix: '阅读 evaluations/holdout 与 feedback，修复后使用新源码重新测量并导出'});
  }

  const improvement = improvementEvidence(distinct, cfg, candidate);
  return {ready: missing.length === 0 && !!candidate, missing, sources, distinct, chosen,
    coverage, iteration: {measured: measured.length, need: iterationNeed, minGames},
    scan: improvement.scan, improvement, plateauNeed: improvement.scan.need,
    holdout: {committed, games: holdoutGames.length, needed: cfg.holdout.games,
      faults: holdoutFaults.length}};
}
