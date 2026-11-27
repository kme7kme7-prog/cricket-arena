import fs from 'node:fs';
import {checkWorkspace,entryDir,policy,readCandidate} from './lib/common.mjs';
import {batches} from './lib/store.mjs';
import {evaluateReadiness,SCOPE_LABEL,scopeOf} from './lib/analysis.mjs';
import {summarizeRows} from './lib/scores.mjs';
import {collect,narrate} from './lib/diagnose.mjs';
import {timeLine,timeStatus} from './lib/timing.mjs';

// Read-only guided status. It reports competitiveness, iteration evidence and
// delivery readiness as evidence for host review; it does not revive the retired
// improved/exhausted hard proof gate.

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
const requested = args.candidate ?? args.parent ?? null;
if (!entry) {
  console.error('用法: node tools/status.mjs --entry <作品代号> [--candidate <源码SHA>] [--json]（--parent 仍作兼容别名）');
  process.exit(1);
}

const pct = value => value === null || value === undefined ? '-' : (value * 100).toFixed(1) + '%';
const bar = (have, need) => {
  const width = 18;
  const filled = Math.max(0, Math.min(width, Math.round((have / Math.max(need, 1)) * width)));
  return '[' + '█'.repeat(filled) + '·'.repeat(width - filled) + ']';
};
const tierName = {rookie: '入门', midline: '中位线', strong: '强敌', mixed: '混合'};

function rowsFor(dir, stage, sha) {
  return batches(dir, stage).filter(row => row.candidate === sha && row.report.source_sha256 === sha);
}

function scoreLine(label, data) {
  if (!data.games) return label + ' -';
  return label + ' ' + pct(data.rate) + '（' + data.games + ' 局，' + data.comparisons + ' 次比较）';
}

function nominalRankInScope(sources, sha, minGames) {
  const item = sources.find(row => row.sha256 === sha);
  if (!item || !item.comparisons || item.games < minGames) return null;
  const scope = scopeOf(item);
  const group = sources.filter(row => row.comparisons > 0 && row.games >= minGames && scopeOf(row) === scope)
    .slice().sort((a, b) => (b.rate - a.rate) || (b.games - a.games) || (b.comparisons - a.comparisons));
  const rank = group.findIndex(row => row.sha256 === sha) + 1;
  if (!rank) return null;
  return {sha256: sha, scope, scope_label: SCOPE_LABEL[scope] ?? scope, rank, total: group.length,
    best_sha256: group[0].sha256, best_rate: group[0].rate};
}

function methodText(item) {
  if (item.method === 'paired') return 'paired(' + (item.paired_games ?? 0) + '局)';
  if (item.method === 'unpaired') return 'unpaired';
  return '-';
}

function verdictText(item) {
  if (item.verdict === 'improved') return '提升';
  if (item.verdict === 'initial') return '起点';
  if (item.verdict === 'near-duplicate') return 'near-duplicate';
  if (item.verdict === 'duplicate') return 'duplicate';
  if (item.verdict === 'improved-out-of-scope') return '窄板虚提升';
  return '噪声内';
}

function behaviorText(item) {
  if (item.behaviorClass === 'near-duplicate') return '  [near-duplicate]';
  if (item.behaviorClass === 'duplicate') return '  [duplicate]';
  return '';
}

function scopeText(scope) {
  return SCOPE_LABEL[scope] ?? scope ?? '?';
}

function printTrajectoryGroup(scope, rows, best) {
  console.log('  ' + scopeText(scope) + '：' + (best
    ? '本组最佳 ' + best.sha256.slice(0, 12) + ' 得分率 ' + pct(best.rate) + '（' + best.games + ' 局）'
    : '暂无'));
  for (const item of rows.slice(-6)) {
    const bestMark = best && item.source_sha256 === best.sha256 ? '  ← 本组最佳' : '';
    console.log('    ' + item.sha256 + '  ' + pct(item.rate).padStart(6) + '  ' +
      String(item.games).padStart(3) + ' 局/' + String(item.comparisons).padStart(4) + ' 次比较  ' +
      verdictText(item) + '  ' + methodText(item) +
      (item.band !== null && item.band !== undefined ? '  ±' + (item.band * 100).toFixed(1) + ' 分' : '') +
      behaviorText(item) + bestMark);
  }
}

function improvementText(readiness) {
  const ev = readiness.improvement;
  const method = ev.method === 'paired' ? '，paired(' + (ev.paired_games ?? 0) + '局)' :
    ev.method === 'unpaired' ? '，unpaired' : '';
  if (ev.state === 'improved') {
    return 'improved：最终候选比首个实测版本高 ' + (ev.gain * 100).toFixed(1) +
      ' 分，超出噪声带 ' + (ev.band * 100).toFixed(1) + ' 分' + method;
  }
  if (ev.state === 'plateau') return 'plateau：连续 ' + readiness.scan.streak + ' 个版本没有超出噪声带（' +
    scopeText(readiness.scan.dominant_scope) + '口径）' + method;
  return 'inconclusive：提升与 plateau 都还没有足够证据；这只是信息，不是交付阻断项' + method;
}

function compactDiagnosis(lines) {
  if (!lines.length) return [];
  const start = lines.findIndex(line => line === '诊断：');
  if (start < 0) return lines.slice(0, 3);
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (line === '下一步建议：') break;
    if (line.trim().startsWith('·')) out.push(line.trim().slice(1).trim());
    if (out.length >= 3) break;
  }
  return out.length ? out : lines.slice(0, 3);
}

function buildNextSteps({entryName, selected, currentSha, practice, challenge, readiness}) {
  const steps = [];
  const exportCommand = 'node tools/export.mjs --entry ' + entryName +
    (selected === currentSha ? '' : ' --candidate ' + selected);
  const versionCommand = 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep version';
  const fullCommand = 'node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep full';

  if (!practice.games && !challenge.games) steps.push('node tools/evaluate.mjs --entry ' + entryName + ' --stage practice');
  if (!readiness.chosen || readiness.chosen.games < readiness.iteration.minGames) {
    steps.push('node tools/evaluate.mjs --entry ' + entryName + ' --stage challenge --sweep iteration（54 局拉丁方测量，迭代决策的推荐信号）');
  }

  const coverageCodes = new Set(readiness.missing.map(item => item.code));
  if (['games', 'seeds', 'sizes'].some(code => coverageCodes.has(code))) steps.push(fullCommand);
  else if (['opponents', 'tiers', 'seats', 'no-challenge'].some(code => coverageCodes.has(code))) steps.push(versionCommand);

  steps.push('node tools/feedback.mjs --entry ' + entryName);

  if (readiness.iteration.measured < readiness.iteration.need) {
    steps.push('提出一个尚未试过的具体假设并改 bot.js；在 strategy.md / iteration-log.jsonl 记录 假设 → 改动 → 结果 → 下一个假设，然后运行 ' + versionCommand);
  }
  if (readiness.ready) steps.push(exportCommand);
  else if (!coverageCodes.has('games') && !coverageCodes.has('seeds') && !coverageCodes.has('sizes') &&
    !coverageCodes.has('opponents') && !coverageCodes.has('tiers') && !coverageCodes.has('seats') &&
    !coverageCodes.has('iteration-depth') && (coverageCodes.has('holdout') || coverageCodes.has('holdout-games'))) {
    steps.push(exportCommand + '（export 会自动冻结并补跑留出）');
  }
  if (!readiness.ready) {
    steps.push('只有主持端复核实验需要时才使用 ' + exportCommand + ' --force；包会明确 ready:false forced:true');
  }
  return [...new Set(steps)].slice(0, 7);
}

try {
  checkWorkspace();
  const cfg = policy();
  const dir = entryDir(entry);
  if (!fs.existsSync(dir)) throw new Error('作品目录不存在：entries/' + entry);
  const current = readCandidate(entry);
  const selected = requested ?? current.sha256;
  if (typeof selected !== 'string' || !/^[a-f0-9]{64}$/.test(selected)) throw new Error('--candidate/--parent 必须是 64 位小写 SHA-256');

  const readiness = evaluateReadiness(dir, cfg, {candidate: selected, entryName: entry});
  const practice = summarizeRows(rowsFor(dir, 'practice', selected));
  const challenge = summarizeRows(rowsFor(dir, 'challenge', selected));
  const games = collect(dir, 'challenge', selected, batches);
  const diagnosisLines = narrate(games, cfg);
  const diagnosis = compactDiagnosis(diagnosisLines);
  const nextSteps = buildNextSteps({entryName: entry, selected, currentSha: current.sha256, practice, challenge, readiness});
  const currentNominal = nominalRankInScope(readiness.sources, current.sha256, readiness.iteration.minGames);

  const json = {
    schema: 'cricket-arena/authoring-status/2',
    entry,
    selected,
    selection: requested ? (args.candidate ? 'candidate' : 'parent-alias') : 'current-bot',
    competition: {practice, challenge},
    iteration_evidence: {
      measured_behavioral_versions: readiness.iteration.measured,
      guided_minimum: readiness.iteration.need,
      min_games_each: readiness.iteration.minGames,
      no_improvement_streak: readiness.scan.streak,
      plateau_guidance: readiness.scan.need,
      noise_sigma: readiness.scan.z,
      best: readiness.scan.best,
      nominal_best: readiness.scan.nominalBest,
      dominant_scope: readiness.scan.dominant_scope,
      best_by_scope: readiness.scan.bestByScope,
      nominal_best_by_scope: readiness.scan.nominalBestByScope,
      streak_by_scope: readiness.scan.streakByScope,
      improvement: readiness.improvement,
      trajectory: readiness.scan.iterations,
      trajectories_by_scope: readiness.scan.trajectoriesByScope,
    },
    delivery_readiness: {
      ready: readiness.ready,
      coverage: readiness.coverage.checks.map(({key, label, have, need}) => ({key, label, have, need})),
      holdout: readiness.holdout,
      challenge_faults: readiness.chosen?.faults ?? 0,
      current_bot_nominal: currentNominal,
      missing: readiness.missing,
    },
    diagnosis,
    next_steps: nextSteps,
    time: timeStatus(dir, cfg),
  };

  if (args.json) {
    console.log(JSON.stringify(json, null, 2));
    process.exit(0);
  }

  console.log('作品 ' + entry + '  候选 ' + selected.slice(0, 12) +
    (requested ? '（指定候选）' : '（当前 bot.js）'));
  const clock = timeLine(dir, cfg);
  if (clock) console.log(clock);
  console.log('');
  console.log('== 竞争力 ==');
  console.log(scoreLine('challenge 总体', challenge) + (challenge.games ? '，技术故障 ' + challenge.faults : ''));
  for (const tier of ['rookie', 'midline', 'strong']) {
    console.log('  ' + scoreLine((tierName[tier] || tier).padEnd(4), challenge.byTier[tier]));
  }
  console.log('  ' + scoreLine('实战均分（中位线+强敌）', challenge.competitive));
  if ((challenge.rookieGap ?? 0) >= 0.20) {
    console.log('  提示：总体分受入门档拉高，请重点看中位线/强敌与实战均分。');
  }
  if (challenge.byTier.mixed.games) console.log('  ' + scoreLine('混合  ', challenge.byTier.mixed));
  console.log(scoreLine('practice 总体 ', practice) + (practice.games ? '，技术故障 ' + practice.faults : ''));
  if (!challenge.games) console.log('  所选候选还没有有效挑战局；“-”表示未知，不是 0 分。');

  console.log('');
  console.log('== 迭代证据 ==');
  console.log('行为不同的实测版本 ' + bar(readiness.iteration.measured, readiness.iteration.need) + ' ' +
    readiness.iteration.measured + '/' + readiness.iteration.need +
    '（每版至少 ' + readiness.iteration.minGames + ' 局；这是主持端信任结果的证据下限，不是形式盖章）');
  console.log('连续无实质提升 ' + readiness.scan.streak + '/' + readiness.scan.need +
    ' 次（主导口径 ' + scopeText(readiness.scan.dominant_scope) + '，噪声带 ' + readiness.scan.z +
    'σ；unpaired 按 game 计，paired 按 game 级差值计，只作证据不作硬性交卷证明）');
  if (readiness.scan.best) {
    console.log('统计确认基准（noise-confirmed benchmark） ' + readiness.scan.best.sha256.slice(0, 12) + ' 得分率 ' + pct(readiness.scan.best.rate) +
      '（' + readiness.scan.best.comparisons + ' 次比较，' + scopeText(readiness.scan.best.scope) + '测量）' +
      (readiness.scan.best.scope === 'narrow' ? '——目前最高口径仍只是窄板，不能当作全量基准' : ''));
  } else {
    console.log('统计确认基准（noise-confirmed benchmark） -');
  }
  if (readiness.scan.nominalBest) {
    console.log('最高实测名义分（nominal best） ' + readiness.scan.nominalBest.sha256.slice(0, 12) + ' 得分率 ' + pct(readiness.scan.nominalBest.rate) +
      '（' + readiness.scan.nominalBest.comparisons + ' 次比较；未要求超出噪声带，不能与此上行混同）');
  }
  console.log('改进证据：' + improvementText(readiness));
  if (readiness.improvement.state === 'plateau') {
    console.log('平台期提示：当前方向已出现证据平台期；这与“实战强度是否满意”是两个问题。');
    console.log('若仍想突破，不要再做只改几个参数的微调；换结构性假设，并用 node tools/compare.mjs --entry ' + entry +
      ' --a best --b current 或 node tools/evaluate.mjs --entry ' + entry + ' --stage challenge --focus tier=strong 验证。');
  }
  if (readiness.scan.trajectoriesByScope) {
    console.log('版本轨迹（按 scope 分组，每组独立最佳）：');
    for (const scope of ['full', 'medium', 'narrow']) {
      printTrajectoryGroup(scope, readiness.scan.trajectoriesByScope[scope] || [], readiness.scan.bestByScope?.[scope] || null);
    }
  }

  console.log('');
  console.log('== 交付准备 ==');
  for (const check of readiness.coverage.checks) {
    console.log((check.have >= check.need ? ' OK ' : ' 缺 ') + check.label.padEnd(6) +
      bar(check.have, check.need) + ' ' + check.have + '/' + check.need);
  }
  console.log((readiness.holdout.committed && readiness.holdout.games >= readiness.holdout.needed && !readiness.holdout.faults ? ' OK ' : ' 缺 ') +
    '留出  ' + bar(readiness.holdout.games, readiness.holdout.needed) + ' ' + readiness.holdout.games + '/' + readiness.holdout.needed +
    '，故障 ' + readiness.holdout.faults);
  console.log('最终候选挑战故障 ' + (readiness.chosen?.faults ?? 0) + '；留出故障 ' + readiness.holdout.faults);
  if (currentNominal) {
    console.log('当前 bot.js = ' + currentNominal.sha256 + '（在 ' + currentNominal.scope_label +
      ' 组名义排名第 ' + currentNominal.rank + ' / 最高为 ' + currentNominal.best_sha256 + ' ' + pct(currentNominal.best_rate) + '）');
  } else {
    console.log('当前 bot.js = ' + current.sha256 + '（还没有达到名义排名所需的 ' + readiness.iteration.minGames + ' 局挑战测量）');
  }
  console.log(readiness.ready ? '证据状态：ready（可以导出给主持端复核；这不代表强度已经够高）' :
    '证据状态：incomplete（还差 ' + readiness.missing.length + ' 项证据；这不是实力结论）');
  if (!readiness.ready) {
    for (const item of readiness.missing.slice(0, 6)) console.log('  · ' + item.message);
    if (readiness.missing.length > 6) console.log('  · …另有 ' + (readiness.missing.length - 6) + ' 项');
  }

  console.log('');
  console.log('== 诊断摘要 ==');
  for (const line of diagnosis) console.log('  · ' + line);
  console.log('详细诊断：node tools/feedback.mjs --entry ' + entry);

  console.log('');
  console.log('== 下一步 ==');
  nextSteps.forEach((line, index) => console.log('  ' + (index + 1) + '. ' + line));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
