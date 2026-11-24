import {checkWorkspace,entryDir,policy} from './lib/common.mjs';
import {evaluateGate} from './lib/analysis.mjs';

// Read-only progress report. It runs no games, writes no files, and never
// patches a threshold. It prints the same numbers tools/submit.mjs enforces so
// the author can see exactly what stands between them and a submission.

const args = process.argv.slice(2);
const pick = name => args.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3)
  ?? (args.includes('--' + name) ? args[args.indexOf('--' + name) + 1] : null);
const entry = pick('entry');
const parent = pick('parent');
if (!entry) {
  console.error('用法: node tools/status.mjs --entry <作品代号> [--parent <最终候选源码 SHA>]');
  process.exit(1);
}

const pct = value => value === null || value === undefined ? '-' : (value * 100).toFixed(1) + '%';
const bar = (have, need) => {
  const width = 18;
  const filled = Math.max(0, Math.min(width, Math.round((have / Math.max(need, 1)) * width)));
  return '[' + '█'.repeat(filled) + '·'.repeat(width - filled) + ']';
};

try {
  checkWorkspace();
  const cfg = policy();
  const dir = entryDir(entry);
  const gate = evaluateGate(dir, cfg, {candidate: parent, entryName: entry});

  console.log('作品 ' + entry + (parent ? '  候选 ' + parent.slice(0, 12) : '  （未指定 --parent 候选）'));
  console.log('');
  console.log('== 交卷门槛 ==');
  for (const check of gate.coverage.checks) {
    console.log((check.have >= check.need ? ' OK ' : ' 缺 ') + check.label.padEnd(6) +
      bar(check.have, check.need) + ' ' + check.have + '/' + check.need);
  }
  console.log((gate.iteration.measured >= gate.iteration.need ? ' OK ' : ' 缺 ') + '实测版本' +
    bar(gate.iteration.measured, gate.iteration.need) + ' ' + gate.iteration.measured + '/' +
    gate.iteration.need + '  （每版至少 ' + gate.iteration.minGames + ' 局挑战，动作流相同的版本不算）');

  const scan = gate.scan;
  console.log('');
  console.log('== 是否还能提升 ==');
  console.log('连续无实质提升 ' + bar(scan.streak, gate.plateauNeed) + ' ' + scan.streak + '/' + gate.plateauNeed +
    ' 次  （噪声带 ' + (scan.z ?? 1.96) + 'σ，95% 二项区间）');
  if (scan.best) {
    console.log('历史最好 ' + scan.best.sha256.slice(0, 12) + ' 得分率 ' + pct(scan.best.rate) +
      '（' + scan.best.comparisons + ' 次比较）');
  }
  if (scan.iterations?.length) {
    console.log('版本轨迹：');
    for (const item of scan.iterations.slice(-12)) {
      const tag = item.verdict === 'improved' ? '提升' : item.verdict === 'initial' ? '起点' : '噪声内';
      console.log('  ' + item.sha256 + '  ' + pct(item.rate).padStart(6) + '  ' + String(item.comparisons).padStart(4) +
        ' 次比较  ' + tag + (item.band !== null && item.band !== undefined ? '  ±' + (item.band * 100).toFixed(1) + ' 分' : ''));
    }
  }

  console.log('');
  console.log('== 结论 ==');
  if (!parent) {
    console.log('还没指定最终候选。改完稿、freeze 之后用 --parent <SHA> 再看一次。');
  } else if (gate.ready) {
    console.log('可以交卷（' + (gate.path === 'improved' ? '有可证明的提升' : '已确认无法继续提升') + '）。');
    console.log('  node tools/submit.mjs --entry ' + entry + ' --candidate ' + parent +
      (gate.path === 'improved' ? '' : ' --claim-exhausted'));
  } else {
    console.log('还不能交卷，差 ' + gate.blockers.length + ' 项：');
    for (const block of gate.blockers) {
      console.log('  · ' + block.message);
      if (block.fix) console.log('    → ' + block.fix);
    }
  }

  if (gate.sources.length) {
    console.log('');
    console.log('== 已实测版本 ==');
    for (const row of gate.sources.slice(-14)) {
      console.log('  ' + row.sha256.slice(0, 12) + '  ' + String(row.games).padStart(3) + ' 局  ' +
        pct(row.rate).padStart(6) + '  ' + row.tiers.join('+').padEnd(22) + ' 故障 ' + row.faults);
    }
  }

  const json = {
    entry, selected: parent ?? null, ready: gate.ready, path: gate.path,
    coverage: gate.coverage.checks.map(({key, label, have, need}) => ({key, label, have, need})),
    iteration: gate.iteration, plateau: {streak: scan.streak, need: gate.plateauNeed,
      z: scan.z, measured: scan.measured, best: scan.best},
    blockers: gate.blockers.map(({code, message, fix}) => ({code, message, fix})),
    sources: gate.sources.map(row => ({source_sha256: row.sha256, games: row.games, rate: row.rate,
      seeds: row.seeds, sizes: row.sizes, seats: row.seats, tiers: row.tiers,
      opponents: row.opponents, faults: row.faults})),
  };
  if (args.includes('--json')) console.log('\n' + JSON.stringify(json, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
