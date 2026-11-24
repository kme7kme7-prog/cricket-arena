import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {checkWorkspace,entryDir,readJson,hash,policy,roster} from './lib/common.mjs';
import {batches} from './lib/store.mjs';
import {parsePair} from './lib/batch.mjs';
import {evaluateGate} from './lib/analysis.mjs';

const STAGES = ['practice', 'challenge', 'holdout'];

function readReplay(file) {
  const replay = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  const meta = replay.meta || {};
  return {turns: meta.turns, winner: meta.winner, reason: meta.reason, ranks: meta.ranks,
    seats: (meta.entrants || []).map(e => e.id), terminal: replay.frames?.at(-1) || null,
    frames: replay.frames, moves: replay.moves};
}

// Pick replay evidence from real games only: one decisive win and one turn-limit
// board when the author has them. Nothing is selected by model name or score.
function pickReplays(dir, candidate) {
  const chosen = [];
  const seen = new Set();
  for (const stage of STAGES) {
    for (const entry of batches(dir, stage).filter(r => r.candidate === candidate)) {
      for (const game of entry.report.games || []) {
        const seat = game.seats.indexOf('current');
        if (seat < 0) continue;
        const win = game.winner === seat;
        const capped = game.reason === 'turn-limit';
        if (!win && !capped) continue;
        const kind = win ? 'win' : 'turn-limit';
        if (seen.has(kind)) continue;
        const info = (entry.report.replays || []).find(item => item.id === game.id);
        const file = info ? path.join(path.dirname(entry.file), ...info.file.split('/')) : null;
        if (!file || !fs.existsSync(file)) continue;
        seen.add(kind);
        chosen.push({kind, stage, seed: entry.report.seed, size: entry.report.size, id: game.id, file, game});
      }
    }
  }
  return chosen;
}

const pct = value => value === null || value === undefined ? '-' : (value * 100).toFixed(1) + '%';

try {
  checkWorkspace();
  const args = parsePair(process.argv.slice(2));
  const claimExhausted = !!args['claim-exhausted'];
  if (!args.candidate) throw new Error('需要 --candidate <完整源码 SHA>');
  const dir = entryDir(args.entry), sha = args.candidate;
  const frozen = path.join(dir, 'candidates', sha, 'bot.js');
  if (!fs.existsSync(frozen)) throw new Error('请先 freeze 该候选');
  if (hash(fs.readFileSync(frozen)) !== sha) throw new Error('冻结源码已改变');
  if (hash(fs.readFileSync(path.join(dir, 'bot.js'))) !== sha) throw new Error('bot.js 与所选候选不同');

  const cfg = policy();

  // ---- the gate -------------------------------------------------------
  // Every number below comes from bot-authoring/authoring-policy.json and is
  // reported by tools/status.mjs too. Failing means refusing to package.
  const gate = evaluateGate(dir, cfg, {candidate: sha, claimExhausted, entryName: args.entry});
  if (!gate.ready) {
    const lines = ['不满足交卷门槛，拒绝打包。共 ' + gate.blockers.length + ' 项未达成：', ''];
    for (const block of gate.blockers) {
      lines.push('  · ' + block.message);
      if (block.fix) lines.push('    → ' + block.fix);
    }
    lines.push('', '先用 node tools/status.mjs --entry ' + args.entry + ' --parent ' + sha + ' 查看完整进度。');
    throw new Error(lines.join('\n'));
  }

  const all = batches(dir, 'challenge');
  const challengeReports = all.filter(r => r.candidate === sha);
  const challenge = challengeReports.flatMap(r => r.report.games || []);
  const seeds = new Set(challenge.map(g => g.requested_seed));
  const holdout = batches(dir, 'holdout').filter(r => r.candidate === sha).flatMap(r => r.report.games || []);
  const holdoutCommit = path.join(dir, 'evaluations', 'holdout', sha, 'commit.json');

  const testing = all.some(r => r.report.test_policy) || batches(dir, 'holdout').some(r => r.report.test_policy);
  if (testing) {
    const smoke = ['arena', 'verify', 'smoke', 'test', 'selftest'].some(word => args.entry.includes(word));
    if (!smoke) throw new Error('检测到测试策略报告，不能作为正式交稿；请用默认门槛实测');
    console.error('注意：此提交使用测试门槛，仅用于验证流程，不进入正式成绩。');
  }

  const out = path.join(dir, 'submissions', sha);
  if (fs.existsSync(out)) {
    const previous = fs.readdirSync(out).find(name => name.endsWith('.zip') && name.startsWith(args.entry + '-'));
    const existing = previous ? path.join(out, previous) : null;
    if (existing && fs.existsSync(path.join(out, 'export/manifest.json'))) {
      console.log(JSON.stringify({sha, reused: true, zip: existing, note: '该候选已有提交包，未覆盖'}));
      process.exit(0);
    }
    throw new Error('该候选存在不完整的提交目录，请检查后处理');
  }
  const exportDir = path.join(out, 'export');
  fs.mkdirSync(exportDir, {recursive: true});
  fs.copyFileSync(frozen, path.join(exportDir, 'bot.js'));
  fs.copyFileSync(path.join(dir, 'strategy.md'), path.join(exportDir, 'strategy.md'));
  fs.copyFileSync(path.join(dir, 'iteration-log.jsonl'), path.join(exportDir, 'iteration-log.jsonl'));

  const iteration = [];
  for (const line of fs.readFileSync(path.join(dir, 'iteration-log.jsonl'), 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { iteration.push(JSON.parse(line)); } catch { /* legacy malformed line stays out of the summary */ }
  }
  const distinct = new Set(iteration.map(item => item.sha256).filter(Boolean));
  const summaryLines = [
    '# 迭代摘要', '',
    '- 选中源码 SHA-256: ' + sha,
    '- 已记录候选 SHA: ' + distinct.size + ' 个',
    '- 行为不同的实测版本: ' + gate.iteration.measured + ' / ' + gate.iteration.need +
      '（每版至少 ' + gate.iteration.minGames + ' 局挑战）',
    '- 挑战有效局: ' + challenge.length + '，种子 ' + seeds.size + ' 个，席位 ' +
      JSON.stringify([...new Set(challenge.map(g => g.seats.indexOf('current')))].sort()) +
      '，地图 ' + JSON.stringify([...new Set(challenge.map(g => g.size))].sort()) +
      '，陪练 ' + gate.coverage.checks.find(c => c.key === 'opponents')?.have + ' 个',
    '- 留出有效局: ' + holdout.length,
    '- 历史最好得分率: ' + pct(gate.scan.best?.rate) + '（' + (gate.scan.best?.comparisons ?? 0) + ' 次比较）',
    '- 连续无实质提升: ' + gate.scan.streak + ' / ' + gate.plateauNeed + ' 次，噪声带 ' + gate.scan.z + 'σ 二项区间',
    '- 放行依据: ' + (gate.path === 'improved' ? '相对首个实测版本有超出噪声带的提升' :
      '连续 ' + gate.scan.streak + ' 个版本无法超出噪声带，作者声明已无法提升'),
    '', '## 迭代记录', '',
  ];
  for (const item of iteration) {
    if (!item.sha256) continue;
    summaryLines.push('- ' + item.sha256 + ' ' + (item.stage || item.event || 'record') +
      ' seed ' + (item.seed ?? '-') + ' valid ' + (item.valid ?? '-') + ' faults ' + (item.faults ?? '-'));
  }
  summaryLines.push('', '以上为本机公开练习与留出的自诊断。正式成绩由主持端按冻结配置独立重跑。', '');
  fs.writeFileSync(path.join(exportDir, 'iteration-summary.md'), summaryLines.join('\n'));

  const reports = [];
  for (const stage of STAGES) {
    for (const r of batches(dir, stage).filter(x => x.candidate === sha)) {
      const target = path.join(exportDir, 'reports', stage, r.batch);
      fs.mkdirSync(target, {recursive: true});
      const file = path.join(target, 'report.json');
      fs.copyFileSync(r.file, file);
      reports.push({stage, batch: r.batch, seed: r.report.seed, size: r.report.size,
        plan_sha256: r.report.plan_sha256, report_sha256: hash(fs.readFileSync(file))});
    }
  }

  const replays = [];
  const replayDir = path.join(exportDir, 'replay');
  fs.mkdirSync(replayDir, {recursive: true});
  for (const item of pickReplays(dir, sha)) {
    const data = readReplay(item.file);
    const name = item.stage + '-' + item.seed + '-' + item.size + '-' + item.id + '.json';
    const payload = {schema: 'cricket-arena/authoring-replay/1', source_sha256: sha, kind: item.kind,
      stage: item.stage, seed: item.seed, size: item.size, id: item.id, turns: data.turns,
      winner: data.winner, reason: data.reason, ranks: data.ranks, seats: data.seats,
      terminal: data.terminal, frames: data.frames, moves: data.moves};
    fs.writeFileSync(path.join(replayDir, name), JSON.stringify(payload));
    replays.push({kind: item.kind, stage: item.stage, seed: item.seed, size: item.size, id: item.id,
      file: 'replay/' + name, turns: data.turns, winner: data.winner,
      terminal_sha256: hash(JSON.stringify(data.terminal))});
  }
  fs.writeFileSync(path.join(replayDir, 'index.json'),
    JSON.stringify({schema: 'cricket-arena/authoring-replays/1', replays}, null, 2) + '\n');

  const snap = readJson(path.join(dir, 'candidates', sha, 'snapshot.json'));
  const opponents = roster().opponents.map(({id, name, api, group, tier, sha256}) => ({id, name, api, group, tier, sha256}));
  const receipt = {
    schema: 'cricket-arena/authoring-submit/2',
    entry: args.entry, source_sha256: sha,
    runtime: snap.runtime, policy_sha256: snap.policy_sha256,
    node: process.version, opponents,
    test_policy: testing,
    challenge: {games: challenge.length, seeds: [...seeds].sort(), sizes: [...new Set(challenge.map(g => g.size))].sort()},
    holdout: {games: holdout.length},
    gate: {
      min_valid_games: cfg.challenge.minValidGames,
      min_behavioral_sources: cfg.challenge.minBehavioralSources,
      min_iteration_games: cfg.iteration?.minGames ?? cfg.minIterationGames,
      plateau_iterations: cfg.plateau.iterations,
      plateau_confidence: cfg.plateau.confidence,
      measured_versions: gate.iteration.measured,
      plateau_streak: gate.scan.streak,
      best_rate: gate.scan.best?.rate ?? null,
      final_rate: gate.chosen?.rate ?? null,
      passed_by: gate.path,
      claimed_exhausted: claimExhausted,
    },
    reports,
    replays: replays.map(r => ({kind: r.kind, stage: r.stage, seed: r.seed, id: r.id, file: r.file,
      turns: r.turns, winner: r.winner})),
    holdout_commit: readJson(holdoutCommit),
    note: 'Local public evidence only. The host reruns the bot independently under frozen settings.',
  };
  fs.writeFileSync(path.join(exportDir, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');

  fs.copyFileSync(path.join(process.cwd(), 'tools/lib/export-verify.mjs'), path.join(exportDir, 'verify-export.mjs'));
  const files = [];
  const walk = folder => fs.readdirSync(folder, {withFileTypes: true}).flatMap(entry =>
    entry.isDirectory() ? walk(path.join(folder, entry.name)) : [path.join(folder, entry.name)]);
  for (const file of walk(exportDir).sort()) {
    const rel = path.relative(exportDir, file).split(path.sep).join('/');
    if (rel === 'manifest.json') continue;
    files.push({path: rel, sha256: hash(fs.readFileSync(file))});
  }
  fs.writeFileSync(path.join(exportDir, 'manifest.json'), JSON.stringify({
    schema: 'cricket-arena/authoring-export/2', entry: args.entry, source_sha256: sha,
    runtime: snap.runtime, reports, replays, files,
    note: 'Portable: extract anywhere with Node 22+ and run node verify-export.mjs.',
  }, null, 2) + '\n');

  const zip = path.join(out, args.entry + '-' + sha.slice(0, 12) + '.zip');
  execFileSync(process.execPath, [path.join(process.cwd(), 'tools/lib/zip.mjs'), exportDir, zip], {stdio: 'inherit'});
  console.log(JSON.stringify({sha, challenge: challenge.length, holdout: holdout.length, replays: replays.length,
    passed_by: gate.path, versions: gate.iteration.measured, plateau_streak: gate.scan.streak,
    zip, zip_sha256: hash(fs.readFileSync(zip))}));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
