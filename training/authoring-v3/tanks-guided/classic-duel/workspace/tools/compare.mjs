import fs from 'node:fs';
import path from 'node:path';
import {checkWorkspace,entryDir,policy,readCandidate,root,tierRoster,TIERS} from './lib/common.mjs';
import {batches} from './lib/store.mjs';
import {sourceLedger,plateauScan,scopeOf,pairedStats,behaviorDivergence,SCOPE_LABEL} from './lib/analysis.mjs';

const Z = 1.96;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const raw = argv[i].slice(2);
    if (raw.includes('=')) {
      const at = raw.indexOf('=');
      args[raw.slice(0, at)] = raw.slice(at + 1);
      continue;
    }
    if (argv[i + 1] && !argv[i + 1].startsWith('--')) args[raw] = argv[++i];
    else args[raw] = true;
  }
  return args;
}

const pct = value => value === null || value === undefined ? '-' : (value * 100).toFixed(1) + '%';
const signedPoints = value => value === null || value === undefined ? '-' :
  (value >= 0 ? '+' : '') + (value * 100).toFixed(1) + ' 分';
const scopeText = scope => SCOPE_LABEL[scope] ?? scope ?? '?';

function relPath(file) {
  if (!file) return null;
  const rel = path.relative(root, file);
  const out = rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel) ? rel : file;
  return out.split(path.sep).join('/');
}

function exactBehavior(a, b) {
  const divergence = behaviorDivergence(a, b);
  return divergence.sharedGames > 0 && divergence.divergedGames === 0;
}

function nominalBest(sources, scope = null) {
  const eligible = sources.filter(item => item.comparisons > 0 && (!scope || scopeOf(item) === scope));
  if (!eligible.length) return null;
  return eligible.slice().sort((a, b) =>
    (b.rate - a.rate) || (b.games - a.games) || (sources.indexOf(b) - sources.indexOf(a)))[0];
}

function previousDifferent(sources, targetSha, preferredScope = null) {
  const index = sources.findIndex(item => item.sha256 === targetSha);
  if (index <= 0) return null;
  const target = sources[index];
  const find = sameScope => {
    for (let i = index - 1; i >= 0; i--) {
      const item = sources[i];
      if (sameScope && scopeOf(item) !== preferredScope) continue;
      if (!exactBehavior(item, target)) return item.sha256;
    }
    return null;
  };
  return (preferredScope ? find(true) : null) ?? find(false);
}

function makeResolver(sources, scan, currentSha) {
  const bySha = new Map(sources.map(item => [item.sha256, item]));
  const bestOverall = () => scan.best?.sha256 ?? nominalBest(sources)?.sha256 ?? null;
  return function resolve(token, role, otherSha = null) {
    if (!token || token === true) throw new Error('--' + role + ' 需要 sha/prefix/best/prev/current');
    const text = String(token).toLowerCase();
    if (text === 'current') {
      if (!bySha.has(currentSha)) throw new Error('当前 bot.js 还没有 challenge 测量，不能解析 --' + role + ' current');
      return currentSha;
    }
    if (text === 'best') {
      const sha = bestOverall();
      if (!sha) throw new Error('还没有可解析为 best 的实测候选');
      return sha;
    }
    if (text === 'prev') {
      if (!otherSha) throw new Error('prev 需要另一侧候选先确定；请显式给出另一侧 SHA');
      const other = bySha.get(otherSha);
      const sha = previousDifferent(sources, otherSha, other ? scopeOf(other) : null);
      if (!sha) throw new Error('找不到 ' + otherSha.slice(0, 12) + ' 之前行为不同的实测候选');
      return sha;
    }
    if (!/^[a-f0-9]{4,64}$/.test(text)) throw new Error('--' + role + ' 必须是 sha 前缀、best、prev 或 current');
    const matches = sources.filter(item => item.sha256.startsWith(text));
    if (!matches.length) throw new Error('没有实测候选匹配 ' + token);
    if (matches.length > 1) throw new Error('候选前缀 ' + token + ' 不唯一（匹配 ' + matches.length + ' 个）');
    return matches[0].sha256;
  };
}

function tierKeyOf(opponentIds, tierPools) {
  if (!opponentIds.length) return 'mixed';
  const found = new Set();
  for (const id of opponentIds) {
    let matched = null;
    for (const tier of TIERS) {
      if ((tierPools.get(tier) || []).some(o => o.id === id)) { matched = tier; break; }
    }
    if (!matched) return 'mixed';
    found.add(matched);
  }
  return found.size === 1 ? [...found][0] : 'mixed';
}

function gamePoints(game, seat) {
  let points = 0;
  for (let i = 0; i < game.ranks.length; i++) {
    if (i === seat) continue;
    points += game.ranks[seat] < game.ranks[i] ? 1 : game.ranks[seat] === game.ranks[i] ? 0.5 : 0;
  }
  return points;
}

function extractGames(dir, sha) {
  const tierPools = tierRoster();
  const out = new Map();
  let total = 0, duplicates = 0, reports = 0;
  for (const row of batches(dir, 'challenge').filter(item => item.report.source_sha256 === sha)) {
    reports++;
    const batchDir = path.dirname(row.file);
    for (const game of row.report.games || []) {
      if (!Array.isArray(game.seats) || !Array.isArray(game.ranks)) continue;
      const seat = game.seats.indexOf('current');
      if (seat < 0) continue;
      const opponents = game.seats.filter(id => id !== 'current').slice().sort();
      const key = [game.requested_seed, game.size, opponents.join(','), seat].join('|');
      const points = gamePoints(game, seat);
      const replayInfo = (row.report.replays || []).find(item => item.id === game.id) || null;
      const replay = replayInfo ? path.join(batchDir, ...String(replayInfo.file).split('/')) : null;
      const record = {key, seed: game.requested_seed, size: game.size, seat, opponents,
        tier: tierKeyOf(opponents, tierPools), rate: points / Math.max(1, game.ranks.length - 1), points,
        gameId: game.id, batch: row.batch, batchDir, replay, reportFile: row.file};
      total++;
      if (out.has(key)) duplicates++;
      else out.set(key, record);
    }
  }
  return {sha256: sha, games: total, uniqueGames: out.size, duplicates, reports, byKey: out};
}

function groupDiffs(rows, dimension) {
  const groups = new Map();
  const add = (key, diff) => {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(diff);
  };
  for (const row of rows) {
    if (dimension === 'opponent') for (const id of row.opponents) add(id, row.diff);
    else add(String(row[dimension]), row.diff);
  }
  return [...groups.entries()].map(([key, diffs]) => ({key, ...pairedStats(diffs, Z)}));
}

function sortGroups(dimension, groups) {
  const tierOrder = new Map([...TIERS, 'mixed'].map((tier, index) => [tier, index]));
  const copy = groups.slice();
  if (dimension === 'tier') return copy.sort((a, b) => (tierOrder.get(a.key) ?? 99) - (tierOrder.get(b.key) ?? 99));
  if (dimension === 'opponent' || dimension === 'size') return copy.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  return copy.sort((a, b) => Number(a.key) - Number(b.key));
}

function breakdown(rows) {
  const out = {};
  for (const dimension of ['tier', 'size', 'seed', 'opponent', 'seat']) {
    out[dimension] = sortGroups(dimension, groupDiffs(rows, dimension));
  }
  return out;
}

function printBreakdown(title, groups) {
  console.log('按 ' + title + '：');
  if (!groups.length) {
    console.log('  -');
    return;
  }
  for (const group of groups) {
    const band = group.games >= 2 ? ' ± ' + (group.band * 100).toFixed(1) + ' 分' : '';
    console.log('  ' + group.key + '：' + group.games + ' 局，mean diff ' + signedPoints(group.mean) + band +
      '，B好/平/差 ' + group.better + '/' + group.tied + '/' + group.worse);
  }
}

function overview(item) {
  return {sha256: item.sha256, scope: scopeOf(item), scope_label: scopeText(scopeOf(item)),
    games: item.games, comparisons: item.comparisons, rate: item.rate, faults: item.faults,
    seeds: item.seeds, sizes: item.sizes, tiers: item.tiers};
}

function sameNumbers(a, b) {
  const left = [...(a || [])].sort((x, y) => x - y).join(',');
  const right = [...(b || [])].sort((x, y) => x - y).join(',');
  return left === right;
}

function sameStrings(a, b) {
  const left = [...(a || [])].sort().join(',');
  const right = [...(b || [])].sort().join(',');
  return left === right;
}

function differentMeasurementScope(a, b) {
  return a.games !== b.games || scopeOf(a) !== scopeOf(b) ||
    !sameNumbers(a.seeds, b.seeds) || !sameStrings(a.sizes, b.sizes) || !sameStrings(a.tiers, b.tiers);
}

function significanceOf(st) {
  if (!st || st.games < 8 || st.mean === null || st.mean === undefined || st.band === null || st.band === undefined) return null;
  return Math.abs(st.mean) > st.band;
}
function significanceText(st) {
  const sig = significanceOf(st);
  if (sig === null) return '（样本不足 n<8，无法判定显著性）';
  return sig ? ' — 超出 95% 噪声带（统计显著）' : ' — 处于 95% 噪声带内（低于噪声，不应视为实质提升）';
}

function emptyPaired() {
  return {games: 0, mean: null, se: null, band: null, method: 'paired', better: 0, tied: 0, worse: 0};
}

function usage() {
  console.error('用法: node tools/compare.mjs --entry <name> [--a <sha|prefix|best|prev>] [--b <sha|prefix|current>] [--json]');
}

try {
  const args = parseArgs(process.argv.slice(2));
  if (!args.entry) {
    usage();
    process.exit(1);
  }
  checkWorkspace();
  const cfg = policy();
  const dir = entryDir(args.entry);
  if (!fs.existsSync(dir)) throw new Error('作品目录不存在：entries/' + args.entry);
  if (!args.json) void 0;
  const current = readCandidate(args.entry).sha256;
  const sources = sourceLedger(dir);
  if (!sources.length) throw new Error('该作品还没有 challenge 测量；请先运行 evaluate');
  const scan = plateauScan(sources, cfg);
  const bySha = new Map(sources.map(item => [item.sha256, item]));
  const resolve = makeResolver(sources, scan, current);

  const aIsPrev = String(args.a ?? '').toLowerCase() === 'prev';
  const bIsPrev = String(args.b ?? '').toLowerCase() === 'prev';
  if (aIsPrev && bIsPrev) throw new Error('--a 与 --b 不能同时为 prev');

  let aSha = null, bSha = null;
  if (bIsPrev && args.a) {
    aSha = resolve(args.a, 'a', null);
    bSha = resolve(args.b, 'b', aSha);
  } else {
    bSha = args.b ? resolve(args.b, 'b', null) : (bySha.has(current) ? current : sources.at(-1).sha256);
    if (args.a) aSha = resolve(args.a, 'a', bSha);
  }

  if (!aSha) {
    const bItem = bySha.get(bSha);
    const bScope = bItem ? scopeOf(bItem) : null;
    const scopedBest = (bScope && scan.bestByScope?.[bScope]?.sha256) || nominalBest(sources, bScope)?.sha256 || null;
    aSha = scopedBest && scopedBest !== bSha ? scopedBest : previousDifferent(sources, bSha, bScope);
    if (!aSha) throw new Error('无法自动选择 --a：同 scope 最佳就是 --b，且之前没有行为不同的实测候选；请显式传 --a');
  }
  if (!bSha) throw new Error('无法解析 --b');
  if (aSha === bSha) throw new Error('--a 与 --b 是同一候选；请选择两个不同版本');

  const aItem = bySha.get(aSha), bItem = bySha.get(bSha);
  const aData = extractGames(dir, aSha), bData = extractGames(dir, bSha);
  const keys = [...bData.byKey.keys()].filter(key => aData.byKey.has(key));
  const rows = keys.map(key => {
    const a = aData.byKey.get(key), b = bData.byKey.get(key);
    return {key, diff: b.rate - a.rate, seed: a.seed, size: a.size, seat: a.seat,
      opponents: a.opponents, tier: a.tier, a, b};
  });
  const stats = pairedStats(rows.map(row => row.diff), Z) || emptyPaired();
  const competitiveRows = rows.filter(row => row.tier === 'midline' || row.tier === 'strong');
  const competitiveStats = pairedStats(competitiveRows.map(row => row.diff), Z) || emptyPaired();
  const scopeMismatch = differentMeasurementScope(aItem, bItem);
  const union = new Set([...aData.byKey.keys(), ...bData.byKey.keys()]);
  const denominator = Math.max(1, Math.min(aData.uniqueGames, bData.uniqueGames));
  const overlapRate = rows.length / denominator;
  const unionOverlapRate = union.size ? rows.length / union.size : null;
  const reliable = rows.length >= 8;
  const warning = reliable ? null : '重叠局数不足，无法做可靠 paired 对比，建议对两版本运行同一 sweep/focus';
  const groups = breakdown(rows);

  const top = rows.slice().sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff)).slice(0, 8).map((row, index) => ({
    rank: index + 1,
    diff: row.diff,
    key: row.key,
    seed: row.seed,
    size: row.size,
    seat: row.seat,
    tier: row.tier,
    opponents: row.opponents,
    gameId: row.b.gameId,
    a: {rate: row.a.rate, batchDir: relPath(row.a.batchDir), batch: row.a.batch,
      gameId: row.a.gameId, replay: relPath(row.a.replay)},
    b: {rate: row.b.rate, batchDir: relPath(row.b.batchDir), batch: row.b.batch,
      gameId: row.b.gameId, replay: relPath(row.b.replay)},
  }));

  const result = {
    schema: 'cricket-arena/authoring-compare/1',
    entry: args.entry,
    a: {...overview(aItem), unique_measured_games: aData.uniqueGames, duplicate_games: aData.duplicates, reports: aData.reports},
    b: {...overview(bItem), unique_measured_games: bData.uniqueGames, duplicate_games: bData.duplicates, reports: bData.reports},
    pairing: {
      key: 'seed|size|sorted_opponents|seat',
      games: rows.length,
      overlap_rate: overlapRate,
      overlap_denominator: denominator,
      union_games: union.size,
      union_overlap_rate: unionOverlapRate,
      reliable,
      warning,
      mixed_scope_warning: scopeMismatch,
    },
    paired: {
      orientation: 'B-A',
      unit: 'game-score-rate',
      z: Z,
      games: stats.games,
      mean: stats.mean,
      se: stats.se,
      band: stats.band,
      significant: significanceOf(stats),
      better: stats.better,
      tied: stats.tied,
      worse: stats.worse,
    },
    paired_competitive: {
      label: '实战均分（中位线+强敌）',
      orientation: 'B-A',
      unit: 'game-score-rate',
      z: Z,
      games: competitiveStats.games,
      mean: competitiveStats.mean,
      se: competitiveStats.se,
      band: competitiveStats.band,
      significant: significanceOf(competitiveStats),
      better: competitiveStats.better,
      tied: competitiveStats.tied,
      worse: competitiveStats.worse,
    },
    breakdown: groups,
    top_diffs: top,
  };

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  }

  console.log('A ' + aSha + '  ' + pct(aItem.rate) + '（' + aItem.games + ' 局，' + scopeText(scopeOf(aItem)) + '）');
  console.log('B ' + bSha + '  ' + pct(bItem.rate) + '（' + bItem.games + ' 局，' + scopeText(scopeOf(bItem)) + '）');
  if (scopeMismatch) {
    console.log('注意：以下 paired diff 仅基于 n=' + rows.length + ' 局精确重叠；上方双方总分口径不同，不可直接相减');
  }
  console.log('配对键 seed|size|sorted_opponents|seat；配对 ' + rows.length + ' 局，重叠率 ' + pct(overlapRate) +
    '（按较少一方 ' + denominator + ' 局；占并集 ' + pct(unionOverlapRate) + '）');
  console.log('paired mean diff (B-A) ' + signedPoints(stats.mean) +
    (stats.band !== null && stats.band !== undefined ? ' ± ' + (stats.band * 100).toFixed(1) + ' 分' : '') +
    '（95% band，game 级差值，n=' + rows.length + '）' + significanceText(stats));
  console.log('实战均分（中位线+强敌） paired mean diff (B-A) ' + signedPoints(competitiveStats.mean) +
    (competitiveStats.band !== null && competitiveStats.band !== undefined ? ' ± ' + (competitiveStats.band * 100).toFixed(1) + ' 分' : '') +
    '（95% band，game 级差值，n=' + competitiveStats.games + '）' + significanceText(competitiveStats));
  console.log('B 更好/持平/更差：' + stats.better + '/' + stats.tied + '/' + stats.worse + ' 局');
  if (warning) console.log('警告：' + warning);
  console.log('');
  printBreakdown('tier', groups.tier);
  printBreakdown('size', groups.size);
  printBreakdown('seed', groups.seed);
  printBreakdown('opponent', groups.opponent);
  printBreakdown('seat', groups.seat);
  console.log('');
  console.log('分差最大的前 ' + top.length + ' 局（按 |B-A| 排序）：');
  for (const row of top) {
    console.log('  ' + row.rank + '. ' + signedPoints(row.diff) + '  game ' + row.gameId +
      '  seed ' + row.seed + ' size ' + row.size + ' seat ' + row.seat +
      '  opponents ' + row.opponents.join(','));
    console.log('     A batchDir ' + row.a.batchDir + '  rate ' + pct(row.a.rate));
    console.log('     B batchDir ' + row.b.batchDir + '  rate ' + pct(row.b.rate));
    for (const side of ['a', 'b']) {
      const replay = row[side].replay;
      if (replay && fs.existsSync(path.resolve(root, replay))) {
        console.log('     ' + side.toUpperCase() + ' inspect: node tools/inspect-replay.mjs --replay ' + replay);
      }
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
