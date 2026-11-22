import fs from 'node:fs';
import path from 'node:path';
import {checkWorkspace,entryDir,policy} from './lib/common.mjs';
import {batches} from './lib/store.mjs';

// Read-only progress report. Missing thresholds are reported, never patched.
const args = process.argv.slice(2);
const entry = args.find(a => a.startsWith('--entry='))?.slice(8)
  ?? (args.includes('--entry') ? args[args.indexOf('--entry') + 1]
  : (args[0] && !args[0].startsWith('--') ? args[0] : null));
const parent = args.find(a => a.startsWith('--parent='))?.slice(9)
  ?? (args.includes('--parent') ? args[args.indexOf('--parent') + 1] : null);
if (!entry) {
  console.error('用法: node tools/status.mjs --entry <作品代号> [--parent <最终候选源码 SHA>]');
  process.exit(1);
}

function summarize(rows) {
  const table = new Map();
  for (const {report} of rows) {
    const sha = report.source_sha256;
    const item = table.get(sha) ?? {source_sha256: sha, reports: 0, games: 0, faults: 0, points: 0,
      comparisons: 0, seeds: new Set(), groups: new Set(), seats: new Set(), sizes: new Set()};
    item.reports++;
    item.games += report.games.length;
    item.faults += report.faults.length;
    for (const game of report.games) {
      const seat = game.seats.indexOf('current');
      if (seat < 0) continue;
      item.seeds.add(game.requested_seed);
      item.sizes.add(game.size);
      item.seats.add(seat);
      for (let i = 0; i < game.ranks.length; i++) {
        if (i === seat) continue;
        item.comparisons++;
        item.points += game.ranks[seat] < game.ranks[i] ? 1 : game.ranks[seat] === game.ranks[i] ? 0.5 : 0;
      }
      for (const id of game.seats) if (id !== 'current') item.groups.add(id);
    }
    table.set(sha, item);
  }
  return [...table.values()].map(item => ({
    source_sha256: item.source_sha256, reports: item.reports, games: item.games, faults: item.faults,
    points: item.points, comparisons: item.comparisons,
    seeds: [...item.seeds].sort(), sizes: [...item.sizes].sort(),
    groups: [...item.groups].sort(), seats: [...item.seats].sort(),
  }));
}

try {
  checkWorkspace();
  const cfg = policy().challenge, dir = entryDir(entry);
  const challenge = summarize(batches(dir, 'challenge'));
  const chosen = parent ? challenge.find(item => item.source_sha256 === parent) : null;
  const missing = [];
  if (challenge.length < cfg.minDistinctSources) missing.push('已挑战源码 ' + challenge.length + '/' + cfg.minDistinctSources);
  if (parent && !chosen) missing.push('找不到父版本挑战：' + parent);
  if (chosen) {
    if (chosen.games < cfg.minValidGames) missing.push('最终候选有效挑战局 ' + chosen.games + '/' + cfg.minValidGames);
    if (chosen.seeds.length < cfg.minSeeds) missing.push('最终候选种子 ' + chosen.seeds.length + '/' + cfg.minSeeds);
    if (chosen.groups.length < cfg.minOpponentGroups) missing.push('最终候选对手 ' + chosen.groups.length + '/' + cfg.minOpponentGroups);
    for (const seat of cfg.requiredSeats) if (!chosen.seats.includes(seat)) missing.push('最终候选缺席位 ' + seat);
  }
  const holdouts = batches(dir, 'holdout').filter(row => !parent || row.report.source_sha256 === parent)
    .map(row => ({seed: row.report.seed, games: row.report.games.length, faults: row.report.faults.length,
      mode: row.report.mode, plan_sha256: row.report.plan_sha256.slice(0, 12)}));
  const commit = parent ? path.join(dir, 'evaluations', 'holdout', parent, 'commit.json') : null;
  console.log(JSON.stringify({entry, selected: parent, challenge, holdouts,
    holdout_commit: commit ? fs.existsSync(commit) : null,
    ready: parent ? missing.length === 0 && holdouts.length > 0 : false,
    missing: parent ? missing : ['缺少 --parent <最终候选源码 SHA>']}, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
