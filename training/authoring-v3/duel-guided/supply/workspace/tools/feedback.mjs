import fs from 'node:fs';
import path from 'node:path';
import {checkWorkspace,entryDir,policy,hash} from './lib/common.mjs';
import {batches,candidates} from './lib/store.mjs';
import {collect, narrate, analyzeGames} from './lib/diagnose.mjs';
import {sourceLedger,plateauScan} from './lib/analysis.mjs';
import {timeLine} from './lib/timing.mjs';

// Author-facing Chinese summary. Pure aggregation of recorded games plus plain
// sentences about what actually went wrong. It runs no games, rewrites no
// report and assigns no formal score.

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

const args = parseArgs(process.argv.slice(2));
const entry = args.entry;
const parent = args.parent ?? null;
const source = args.source ?? null;
if (!entry) {
  console.error('用法: node tools/feedback.mjs --entry <作品> [--source <源码SHA前缀>] [--parent <源码SHA前缀>] [--json] [--write=false]');
  process.exit(1);
}

const pct = value => value === null || value === undefined ? '-' : (value * 100).toFixed(1) + '%';
const boolArg = value => value === true || ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
const jsonOutput = boolArg(args.json);
const writeOutput = args.write === undefined ? true : boolArg(args.write);

function aggregate(rows) {
  const out = {reports: rows.length, games: 0, faults: 0, points: 0, comparisons: 0, sole_wins: 0,
    ties_or_shared: 0, alive_at_cap: 0, sudden_death_games: 0, attrition_games: 0,
    turn_limit: 0, adjudicated_win: 0, adjudicated_loss: 0, true_tie: 0,
    by_group: {}, by_map: {}, by_seat: {}, by_source: {}, sizes: {}, ends: {}};
  for (const row of rows) {
    const report = row.report, sourceSha = report.source_sha256;
    const src = out.by_source[sourceSha] ??= {games: 0, faults: 0, points: 0, comparisons: 0, reports: 0};
    src.reports++; src.faults += report.faults.length;
    out.faults += report.faults.length;
    for (const game of report.games || []) {
      out.games++;
      src.games++;
      out.ends[game.reason] = (out.ends[game.reason] ?? 0) + 1;
      out.sizes[game.size] = (out.sizes[game.size] ?? 0) + 1;
      if ((game.turns ?? 0) >= 1200) out.sudden_death_games++;
      if ((game.turns ?? 0) >= 1400) out.attrition_games++;
      const seat = game.seats.indexOf('current');
      if (seat < 0) continue;
      if (game.reason === 'turn-limit') {
        out.turn_limit++;
        if (game.winner === seat) out.adjudicated_win++;
        else if (game.winner >= 0) out.adjudicated_loss++;
        else out.true_tie++;
      }
      let score = 0;
      for (let i = 0; i < game.ranks.length; i++) {
        if (i === seat) continue;
        out.comparisons++; src.comparisons++;
        const value = game.ranks[seat] < game.ranks[i] ? 1 : game.ranks[seat] === game.ranks[i] ? 0.5 : 0;
        score += value; out.points += value; src.points += value;
      }
      if (game.winner === seat) out.sole_wins++;
      if (new Set(game.ranks).size < game.ranks.length) out.ties_or_shared++;
      if (game.reason === 'turn-limit' && game.alive.includes(seat)) out.alive_at_cap++;
      const group = game.seats.filter(id => id !== 'current').sort().join('+');
      const map = String(game.requested_seed);
      const cmp = Math.max(1, game.ranks.length - 1);
      for (const [table, key] of [[out.by_group, group], [out.by_map, map], [out.by_seat, String(seat)]]) {
        table[key] ??= {games: 0, points: 0, comparisons: 0};
        table[key].games++; table[key].points += score; table[key].comparisons += cmp;
      }
    }
  }
  for (const table of [out.by_group, out.by_map, out.by_seat, out.by_source]) {
    for (const value of Object.values(table)) value.rate = value.comparisons ? value.points / value.comparisons : null;
  }
  return out;
}

function compare(dir, parentSha, currentSha) {
  const table = new Map();
  for (const row of batches(dir, 'challenge')) {
    const sha = row.report.source_sha256;
    if (sha !== parentSha && sha !== currentSha) continue;
    for (const game of row.report.games || []) {
      const seat = game.seats.indexOf('current');
      if (seat < 0) continue;
      const key = [game.requested_seed, game.size, game.seats.filter(id => id !== 'current').join(',')].join('|');
      const item = table.get(key) ?? {seed: game.requested_seed, size: game.size, parent: null, current: null};
      const side = sha === parentSha ? 'parent' : 'current';
      const points = game.ranks.reduce((sum, other, i) => i === seat ? sum : sum +
        (game.ranks[seat] < other ? 1 : game.ranks[seat] === other ? 0.5 : 0), 0);
      item[side] ??= {points: 0, wins: 0, games: 0};
      item[side].points += points;
      item[side].wins += game.winner === seat ? 1 : 0;
      item[side].games++;
      table.set(key, item);
    }
  }
  const pairs = [...table.values()].filter(item => item.parent && item.current);
  return {
    parent: parentSha,
    current: currentSha,
    shared_conditions: pairs.length,
    note: '只有两版都实际跑过的同种子、同尺寸、同对手排列才计入差值。',
    delta_points: pairs.reduce((n, item) => n + item.current.points - item.parent.points, 0),
    delta_wins: pairs.reduce((n, item) => n + item.current.wins - item.parent.wins, 0),
    worsened: pairs.filter(item => item.current.points < item.parent.points).length,
    improved: pairs.filter(item => item.current.points > item.parent.points).length,
  };
}

function knownShas(dir, currentSha) {
  const known = new Set([currentSha]);
  for (const frozen of candidates(dir)) known.add(frozen.sha256);
  for (const stage of ['practice', 'challenge', 'holdout']) {
    for (const row of batches(dir, stage)) {
      if (row.candidate) known.add(row.candidate);
      if (row.report?.source_sha256) known.add(row.report.source_sha256);
    }
  }
  return [...known].filter(Boolean);
}

function resolveSha(input, known, label) {
  if (typeof input !== 'string' || !/^[a-f0-9]{6,64}$/.test(input)) {
    throw new Error(label + ' 必须是 6–64 位小写 SHA-256 前缀');
  }
  if (input.length === 64) {
    if (!known.includes(input)) throw new Error(label + ' 不在已跑过或已冻结的候选中：' + input);
    return input;
  }
  const matches = known.filter(sha => sha.startsWith(input));
  if (!matches.length) throw new Error(label + ' 没有匹配候选：' + input);
  if (matches.length > 1) throw new Error(label + ' 前缀不唯一：' + input + ' 匹配 ' + matches.map(x => x.slice(0, 12)).join('、'));
  return matches[0];
}

function markdown(out) {
  const lines = ['# 反馈', ''];
  lines.push('- 诊断目标候选 SHA-256: ' + out.diagnosis.target);
  lines.push('- 诊断局数: ' + out.diagnosis.games + ' 局挑战；控制台输出与本文诊断的是同一个目标候选');
  lines.push('- 目标选择: ' + out.selection + (out.source_requested ? '（--source ' + out.source_requested + '）' : ''), '');

  lines.push('## 诊断', '');
  for (const line of out.diagnosis.lines) lines.push(line);
  lines.push('');

  for (const [stage, data] of Object.entries(out.stages)) {
    lines.push('## ' + stage, '');
    if (!data.reports) { lines.push('尚无记录。', ''); continue; }
    lines.push('- 批次 ' + data.reports + '，有效局 ' + data.games + '，技术故障 ' + data.faults,
      '- 两两比较得分 ' + data.points + ' / ' + data.comparisons + '（每局与对手比较一次：胜 1、平 0.5、负 0）',
      '- 独胜 ' + data.sole_wins + '，并列/共享 ' + data.ties_or_shared + '，到顶仍存活 ' + data.alive_at_cap,
      '- 3.1.0 决战期：进入 1200+ ' + data.sudden_death_games + ' 局，1400+ 疲劳 ' + data.attrition_games +
        ' 局；1800 裁决胜/负/真并列 ' + data.adjudicated_win + '/' + data.adjudicated_loss + '/' + data.true_tie,
      '- 地图尺寸 ' + JSON.stringify(data.sizes) + '，席位 ' + Object.keys(data.by_seat).join('、'), '');
    for (const [key, value] of Object.entries(data.by_source)) {
      lines.push('- 源码 ' + key + '：' + value.games + ' 局，得分率 ' + pct(value.rate) + '，故障 ' + value.faults);
    }
    lines.push('');
    for (const [seed, value] of Object.entries(data.by_map).sort((a, b) => Number(a[0]) - Number(b[0]))) {
      lines.push('- 种子 ' + seed + '：' + value.comparisons + ' 次比较，得分率 ' + pct(value.rate));
    }
    lines.push('');
  }
  if (out.comparison) {
    const c = out.comparison;
    lines.push('## 与父版本的同条件对比', '',
      '- 父版本 ' + c.parent.slice(0, 12) + '，当前 ' + c.current.slice(0, 12),
      '- 共同条件 ' + c.shared_conditions + ' 组，净分变化 ' + c.delta_points + '，胜局变化 ' + c.delta_wins,
      '- 变差 ' + c.worsened + ' 组，变好 ' + c.improved + ' 组。' + c.note, '');
  }
  const scan = out.scan;
  lines.push('## 能否继续提升', '',
    '- 连续无实质提升 ' + scan.streak + ' / ' + scan.need + ' 次（噪声带 ' + scan.z + 'σ 二项区间）',
    '- 统计确认基准（noise-confirmed benchmark） ' + (scan.best ? scan.best.sha256.slice(0, 12) + ' 得分率 ' + pct(scan.best.rate) +
      '（' + scan.best.comparisons + ' 次比较，' + ({full: '全量', medium: '分层', narrow: '窄板'}[scan.best.scope] ?? '?') +
      '测量' + (scan.best.scope === 'narrow' && scan.best.dominant_scope !== 'narrow' ? '；窄板极值不作基准' : '') + '）' : '尚无'),
    '- 最高实测名义分（nominal best） ' + (scan.nominalBest ? scan.nominalBest.sha256.slice(0, 12) + ' 得分率 ' + pct(scan.nominalBest.rate) +
      '（' + scan.nominalBest.comparisons + ' 次比较；未要求超出噪声带）' : '尚无'), '');
  lines.push('规则：162 局完整覆盖、5 个行为不同的实测版本和 ' + out.cfg.holdout.games + ' 局留出，是主持端信任结果所需的证据；' +
    '提升或 plateau 会以 improved / plateau / inconclusive 报告，不再是必须证明的交付条件。', '',
    '并列或共享第一一律不计为独胜。技术故障不进入名次。作者自诊断不等于正式成绩，主持端会独立重跑。', '');
  return lines.join('\n');
}

try {
  checkWorkspace();
  const dir = entryDir(entry), cfg = policy();
  const currentSha = hash(fs.readFileSync(path.join(dir, 'bot.js')));
  const known = knownShas(dir, currentSha);
  if (parent && source) throw new Error('--parent 用于两版同条件比较，--source 用于选择诊断目标；请不要同时使用');

  const stages = {practice: aggregate(batches(dir, 'practice')),
    challenge: aggregate(batches(dir, 'challenge')), holdout: aggregate(batches(dir, 'holdout'))};
  const target = source ? resolveSha(String(source), known, '--source') : currentSha;
  const out = {schema: 'cricket-arena/authoring-feedback/5', entry,
    selected: target,
    selection: source ? 'specified-source' : 'current-bot',
    source_requested: source ? String(source) : null,
    dir, cfg, stages};

  if (parent) {
    const parentSha = resolveSha(String(parent), known, '--parent');
    if (currentSha === parentSha) throw new Error('父版本与当前 bot.js 相同，无法比较；请指定更早的候选 SHA');
    out.comparison = compare(dir, parentSha, currentSha);
  }
  const sources = sourceLedger(dir);
  out.scan = plateauScan(sources, cfg);

  // One target is computed once and then reused for console, Markdown and JSON.
  // The v1 bug fell back to null here when --parent was absent, which made
  // collect() read every historical candidate into one misleading mixture.
  const games = collect(dir, 'challenge', target, batches);
  const analysis = analyzeGames(games, cfg);
  const diagnosisLines = narrate(games, cfg, analysis);
  out.diagnosis = {
    target,
    target_short: target.slice(0, 12),
    games: games.length,
    analysis,
    lines: diagnosisLines,
  };

  const missing = [];
  const targetSource = sources.find(row => row.sha256 === target);
  if (!targetSource) missing.push('诊断目标候选没有挑战报告');
  else if (targetSource.games < cfg.challenge.minValidGames) {
    missing.push('诊断目标候选有效挑战局 ' + targetSource.games + '/' + cfg.challenge.minValidGames);
  }
  out.missing = missing;

  const report = markdown(out);
  const portable = {...out, dir: undefined, cfg: undefined};
  if (writeOutput) {
    fs.mkdirSync(path.join(dir, 'feedback'), {recursive: true});
    fs.writeFileSync(path.join(dir, 'feedback/latest.json'), JSON.stringify(portable, null, 2) + '\n');
    fs.writeFileSync(path.join(dir, 'feedback/latest.md'), report);
    if (parent) fs.writeFileSync(path.join(dir, 'feedback/compare-' + out.comparison.parent.slice(0, 12) + '.md'), report);
  }

  if (jsonOutput) {
    console.log(JSON.stringify(portable, null, 2));
  } else {
    console.log('目标候选 ' + target + '（诊断 ' + games.length + ' 局挑战）');
    console.log(diagnosisLines.join('\n'));
    console.log('');
    console.log(writeOutput ? '完整汇总写入 feedback/latest.md；需要逐条数字时读那个文件。' : '未写入 feedback/latest.md（--write=false）。');
    console.log('竞争力、交付准备与下一步：node tools/status.mjs --entry ' + entry + '；导出：node tools/export.mjs --entry ' + entry);
    const clock = timeLine(dir, cfg);
    if (clock) console.log(clock);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
