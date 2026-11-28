import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {checkWorkspace,entryDir,readJson,hash,policy,roster,readCandidate,root,TIERS} from './lib/common.mjs';
import {batches} from './lib/store.mjs';
import {evaluateReadiness,scopeOf} from './lib/analysis.mjs';
import {freezeCurrent,frozenCandidate} from './lib/freeze.mjs';
import {ensureHoldout} from './lib/holdout.mjs';
import {verifyExport} from './lib/export-verify.mjs';
import {spawnSync} from 'node:child_process';
import {summarizeRows} from './lib/scores.mjs';
import {createZip} from './lib/zip.mjs';

const STAGES = ['practice', 'challenge', 'holdout'];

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
  if (!args.entry) throw new Error('需要 --entry <作品代号>');
  return args;
}

function readReplay(file) {
  const replay = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  const meta = replay.meta || {};
  const terminal = replay.frames?.length ? replay.frames.at(-1) : (replay.result || {finalHash: meta.finalHash || null, scores: meta.scores || null});
  return {format: replay.format || null, turns: meta.turns, winner: meta.winner, reason: meta.reason, ranks: meta.ranks,
    seats: (meta.entrants || []).map(e => e.id), terminal,
    frames: replay.frames || [], actions: replay.actions || null, moves: replay.moves};
}

function pickReplays(dir, candidate) {
  const chosen = [];
  const seen = new Set();
  for (const stage of STAGES) {
    for (const entry of batches(dir, stage).filter(r => r.candidate === candidate)) {
      for (const game of entry.report.games || []) {
        const seat = game.seats.indexOf('current');
        if (seat < 0) continue;
        const win = game.winner === seat;
        const kind = win ? 'win' : 'non-win';
        if (seen.has(kind)) continue;
        const info = (entry.report.replays || []).find(item => item.id === game.id);
        const file = info ? path.join(path.dirname(entry.file), ...info.file.split('/')) : null;
        if (!file || !fs.existsSync(file)) continue;
        seen.add(kind);
        chosen.push({kind, stage, batch: entry.batch, seed: entry.report.seed, size: entry.report.size, id: game.id, file, game});
      }
    }
  }
  return chosen;
}

const pct = value => value === null || value === undefined ? '-' : (value * 100).toFixed(1) + '%';
const boolText = value => value ? 'true' : 'false';

function evidenceText(readiness) {
  const ev = readiness.improvement;
  if (ev.state === 'improved') {
    return 'improved（最终候选相对首个实测版本超出噪声带 ' + (ev.gain * 100).toFixed(1) +
      ' 分，带宽 ' + (ev.band * 100).toFixed(1) + ' 分）';
  }
  if (ev.state === 'plateau') {
    return 'plateau（连续 ' + readiness.scan.streak + ' 个版本未能超出噪声带）';
  }
  return 'inconclusive（既没有超出噪声带的提升，也还没有形成 plateau 证据；这不阻止 ready）';
}

function hostChecklist(cfg = policy()) {
  return [
    '核对 export manifest / receipt 中的 ready、forced 和 missing；forced:true 只能按实验包复核，不能当作 ready 交付。',
    '看强敌档得分率、中位线得分率和总体得分率；评审只看最终 bot 的实际强度。',
    '看版本轨迹：是否至少有 5 个行为不同的认真版本，每版是否有足够实测，而不是改名或空格凑数。',
    '读 iteration-log.jsonl 与 strategy.md：每个重要版本是否记录 假设 → 改动 → 结果 → 下一个假设。',
    '核对最终候选完整 sweep、种子/尺寸/陪练/席位覆盖、技术故障与恢复记录。',
    '核对留出承诺：' + cfg.holdout.games + ' 局有效、无技术故障、候选 SHA 与包内 bot.js 一致。',
    '抽看 representative replays，确认 bot 的行为与 strategy.md 的解释一致。',
  ];
}

function archiveExisting(exportDir) {
  if (!fs.existsSync(exportDir)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let target = exportDir + '-previous-' + stamp;
  for (let n = 2; fs.existsSync(target); n++) target = exportDir + '-previous-' + stamp + '-' + n;
  fs.renameSync(exportDir, target);
  return target;
}

function zipTarget(out, entryName, sha) {
  const base = entryName + '-' + sha.slice(0, 12);
  let file = path.join(out, base + '.zip');
  for (let n = 2; fs.existsSync(file); n++) file = path.join(out, base + '-r' + n + '.zip');
  return file;
}

function ensureNarrativeFilesConsistent(dir, temp) {
  for (const name of ['strategy.md', 'iteration-log.jsonl']) {
    const current = path.join(dir, name);
    const packed = path.join(temp, name);
    if (!fs.existsSync(current) || !fs.existsSync(packed) || hash(fs.readFileSync(current)) !== hash(fs.readFileSync(packed))) {
      throw new Error(name + ' 在导出期间发生变化；已中止打包，请保持 entry 内文件不变后重试');
    }
  }
}

function writePackage({entryName, dir, sha, cfg, readiness, missing, forced, testing, frozen, beginCompression}) {
  const out = path.join(dir, 'submissions', sha);
  fs.mkdirSync(out, {recursive: true});
  const finalExport = path.join(out, 'export');
  const temp = path.join(out, '.export-new-' + process.pid + '-' + Date.now());
  fs.mkdirSync(temp);

  const iterationFile = path.join(dir, 'iteration-log.jsonl');
  const strategyFile = path.join(dir, 'strategy.md');
  if (!fs.existsSync(strategyFile)) throw new Error('缺少 strategy.md；export 不会替你编造策略说明');
  if (!fs.existsSync(iterationFile)) throw new Error('缺少 iteration-log.jsonl；export 不会替你编造迭代账本');

  fs.copyFileSync(frozen.source, path.join(temp, 'bot.js'));
  fs.copyFileSync(frozen.snapshot, path.join(temp, 'freeze-record.json'));
  fs.copyFileSync(strategyFile, path.join(temp, 'strategy.md'));
  fs.copyFileSync(iterationFile, path.join(temp, 'iteration-log.jsonl'));
  const feedbackMd = path.join(dir, 'feedback', 'latest.md');
  const feedbackJson = path.join(dir, 'feedback', 'latest.json');
  if (fs.existsSync(feedbackMd)) fs.copyFileSync(feedbackMd, path.join(temp, 'feedback-snapshot.md'));
  if (fs.existsSync(feedbackJson)) fs.copyFileSync(feedbackJson, path.join(temp, 'feedback-snapshot.json'));

  const all = batches(dir, 'challenge');
  const challengeReports = all.filter(r => r.candidate === sha);
  const challenge = challengeReports.flatMap(r => r.report.games || []);
  const seeds = new Set(challenge.map(g => g.requested_seed));
  const holdoutRows = batches(dir, 'holdout').filter(r => r.candidate === sha);
  const holdout = holdoutRows.flatMap(r => r.report.games || []);
  const holdoutFaults = holdoutRows.flatMap(r => r.report.faults || []);
  const holdoutCommitFile = path.join(dir, 'evaluations', 'holdout', sha, 'commit.json');
  let holdoutCommit = null;
  if (fs.existsSync(holdoutCommitFile)) {
    try { holdoutCommit = readJson(holdoutCommitFile); }
    catch (error) { holdoutCommit = {error: error.message}; }
  }

  // Competitiveness breakdown the host otherwise had to recompute by hand:
  // overall, per tier, per size, per seed, per opponent, and the holdout.
  const competitiveness = {
    challenge: summarizeRows(challengeReports),
    holdout: summarizeRows(holdoutRows),
    note: '得分率是作者本机公开练习的两两比较得分，主持端会独立重跑；holdout 用候选派生种子按 3 档 × 3 地图/组别 × 全席轮换，不能跨作品直接比较。',
  };

  const iteration = [];
  for (const line of fs.readFileSync(iterationFile, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { iteration.push(JSON.parse(line)); } catch { /* malformed lines are omitted from this summary only */ }
  }
  const distinctLogged = new Set(iteration.map(item => item.sha256).filter(Boolean));
  const summaryLines = [
    '# 迭代摘要', '',
    '- 选中源码 SHA-256: ' + sha,
    '- ready: ' + boolText(readiness.ready) + '，forced: ' + boolText(forced),
    '- 已记录候选 SHA: ' + distinctLogged.size + ' 个',
    '- 行为不同的实测版本: ' + readiness.iteration.measured + ' / ' + readiness.iteration.need +
      '（每版至少 ' + readiness.iteration.minGames + ' 局挑战）',
    '- 挑战有效局: ' + challenge.length + '，种子 ' + seeds.size + ' 个，席位 ' +
      JSON.stringify([...new Set(challenge.map(g => g.seats.indexOf('current')))].sort()) +
      '，地图 ' + JSON.stringify([...new Set(challenge.map(g => g.size))].sort()) +
      '，陪练 ' + (readiness.coverage.checks.find(c => c.key === 'opponents')?.have ?? 0) + ' 个',
    '- 留出有效局: ' + holdout.length + '，技术故障 ' + holdoutFaults.length,
    '- 统计确认基准（noise-confirmed benchmark）: ' + (readiness.scan.best?.sha256?.slice(0, 12) ?? '-') +
      ' 得分率 ' + pct(readiness.scan.best?.rate) + '（' + (readiness.scan.best?.comparisons ?? 0) + ' 次比较）',
    '- 最高实测名义分（nominal best）: ' + (readiness.scan.nominalBest?.sha256?.slice(0, 12) ?? '-') +
      ' 得分率 ' + pct(readiness.scan.nominalBest?.rate) + '（' + (readiness.scan.nominalBest?.comparisons ?? 0) + ' 次比较；未经噪声确认，不与上行混同）',
    '- 连续无实质提升: ' + readiness.scan.streak + ' / ' + readiness.plateauNeed + ' 次，噪声带 ' + readiness.scan.z + 'σ 二项区间',
    '- 改进证据: ' + evidenceText(readiness),
    '',
    '## 竞争力摘要（本机公开练习）', '',
    '- 挑战总体: ' + pct(competitiveness.challenge.rate) + '（' + competitiveness.challenge.games + ' 局）',
    '- 入门/进阶/中位线/强敌: ' + pct(competitiveness.challenge.byTier.rookie?.rate) + ' / ' +
      pct(competitiveness.challenge.byTier.novice?.rate) + ' / ' +
      pct(competitiveness.challenge.byTier.midline?.rate) + ' / ' + pct(competitiveness.challenge.byTier.strong?.rate),
    '- 按地图/组别: ' + Object.entries(competitiveness.challenge.bySize).sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, b]) => k + ' ' + pct(b.rate)).join(' / '),
    '- 留出总体: ' + pct(competitiveness.holdout.rate) + '（' + competitiveness.holdout.games + ' 局，95% 噪声带 ±' +
      (competitiveness.holdout.noise_band_95 === null || competitiveness.holdout.noise_band_95 === undefined ? '-' : (competitiveness.holdout.noise_band_95 * 100).toFixed(1)) + ' 分）',
    '- 留出分档（入门/进阶/中位线/强敌）: ' + pct(competitiveness.holdout.byTier?.rookie?.rate) + ' / ' +
      pct(competitiveness.holdout.byTier?.novice?.rate) + ' / ' +
      pct(competitiveness.holdout.byTier?.midline?.rate) + ' / ' + pct(competitiveness.holdout.byTier?.strong?.rate),
    '- 逐陪练: ' + Object.entries(competitiveness.challenge.byOpponent).sort((a, b) => a[0] < b[0] ? -1 : 1)
      .map(([id, b]) => id + ' ' + pct(b.rate)).join('，'),
    '',
    'ready 只表示本机证据链完整到足以交给主持端复核，不表示强度达标，也不要求证明提升或 plateau。forced:true 表示证据不完整但为主持复核实验而打包。',
    '',
  ];
  if (missing.length) {
    summaryLines.push('## 缺失证据', '');
    for (const item of missing) summaryLines.push('- [' + item.code + '] ' + item.message);
    summaryLines.push('');
  }
  summaryLines.push('## 迭代记录', '');
  for (const item of iteration) {
    if (!item.sha256) continue;
    summaryLines.push('- ' + item.sha256 + ' ' + (item.stage || item.event || 'record') +
      ' seed ' + (item.seed ?? '-') + ' valid ' + (item.valid ?? '-') + ' faults ' + (item.faults ?? '-'));
  }
  summaryLines.push('', '以上为本机公开练习与留出的自诊断。正式成绩由主持端按冻结配置独立重跑。', '');
  fs.writeFileSync(path.join(temp, 'iteration-summary.md'), summaryLines.join('\n'));

  const readinessDoc = {
    schema: 'cricket-arena/authoring-readiness/1',
    entry: entryName,
    source_sha256: sha,
    ready: readiness.ready,
    forced,
    generated_at: new Date().toISOString(),
    improvement: {
      state: readiness.improvement.state,
      gain: readiness.improvement.gain,
      noise_band: readiness.improvement.band,
      plateau_streak: readiness.scan.streak,
      plateau_guidance: readiness.scan.need,
      best: readiness.scan.best,
      nominal_best: readiness.scan.nominalBest,
    },
    iteration: readiness.iteration,
    version_trajectory: readiness.scan.iterations,
    measured_versions: readiness.distinct
      .filter(item => item.games >= readiness.iteration.minGames)
      .map(item => ({sha256: item.sha256, games: item.games, comparisons: item.comparisons,
        rate: item.rate, seeds: item.seeds, sizes: item.sizes, seats: item.seats,
        opponents: item.opponents, tiers: item.tiers, first_seen_ms: item.firstAt, scope: scopeOf(item)})),
    coverage: readiness.coverage.checks.map(({key, label, have, need}) => ({key, label, have, need})),
    competitiveness,
    holdout: readiness.holdout,
    missing,
    note: 'Readiness is evidence completeness for host review, not a claim about competitive strength.',
  };
  for (const key of ['competitive', 'rookieGap']) {
    if (competitiveness.challenge?.[key] !== undefined) readinessDoc[key] = competitiveness.challenge[key];
  }
  if (readiness.scan?.bestByScope !== undefined) readinessDoc.bestByScope = readiness.scan.bestByScope;
  const dominantScope = readiness.scan?.scope ?? readiness.scan?.dominant_scope;
  if (dominantScope !== undefined) readinessDoc.scope = dominantScope;
  fs.writeFileSync(path.join(temp, 'readiness.json'), JSON.stringify(readinessDoc, null, 2) + '\n');

  const reports = [];
  for (const stage of STAGES) {
    for (const r of batches(dir, stage).filter(x => x.candidate === sha)) {
      const target = path.join(temp, 'reports', stage, r.batch);
      fs.mkdirSync(target, {recursive: true});
      const file = path.join(target, 'report.json');
      fs.copyFileSync(r.file, file);
      reports.push({stage, batch: r.batch, seed: r.report.seed, size: r.report.size,
        plan_sha256: r.report.plan_sha256, report_sha256: hash(fs.readFileSync(file))});
    }
  }

  const replays = [];
  const replayDir = path.join(temp, 'replay');
  fs.mkdirSync(replayDir, {recursive: true});
  for (const item of pickReplays(dir, sha)) {
    const data = readReplay(item.file);
    const name = item.kind + '-' + item.stage + '-' + (item.batch || (item.seed + '-' + item.size)) + '-' + item.id + '.json';
    const payload = {schema: 'cricket-arena/authoring-replay/1', source_sha256: sha, kind: item.kind,
      stage: item.stage, seed: item.seed, size: item.size, id: item.id, turns: data.turns,
      winner: data.winner, reason: data.reason, ranks: data.ranks, seats: data.seats,
      terminal: data.terminal, frames: data.frames, ...(data.format ? {format: data.format} : {}),
      ...(data.actions ? {actions: data.actions} : {}), moves: data.moves};
    fs.writeFileSync(path.join(replayDir, name), JSON.stringify(payload));
    replays.push({kind: item.kind, stage: item.stage, seed: item.seed, size: item.size, id: item.id,
      file: 'replay/' + name, turns: data.turns, winner: data.winner,
      terminal_sha256: hash(JSON.stringify(data.terminal))});
  }
  fs.writeFileSync(path.join(replayDir, 'index.json'),
    JSON.stringify({schema: 'cricket-arena/authoring-replays/1', replays}, null, 2) + '\n');

  fs.writeFileSync(path.join(temp, 'HOST-REVIEW.md'), [
    '# 主持端复核清单', '',
    ...hostChecklist().map(line => '- ' + line), '',
    'forced:true 的包只按复核实验处理；ready:true 也只表示本机证据链完整，不表示强度名次。', '',
  ].join('\n'));

  fs.writeFileSync(path.join(temp, 'README-EXPORT.md'), [
    '# 导出包说明', '',
    '在任意有 Node.js 22+ 的目录解压后运行：`node verify-export.mjs`。', '',
    '- `ready:true`：本机证据链完整，值得主持端复核；它不是强度名次承诺。',
    '- `ready:false, forced:true`：证据不完整，只为主持端复核实验而打包，不能表述为已准备好交付。',
    '- `receipt.json` 与 `readiness.json` 给出覆盖、版本轨迹、故障、留出和改进/plateau 证据。',
    '- `freeze-record.json` 是最终字节的冻结记录，`HOST-REVIEW.md` 是主持端复核清单。',
    '- `reports/` 是本机公开练习报告，`replay/` 是代表回放；正式成绩由主持端独立重跑。',
    '',
  ].join('\n'));

  const snap = readJson(frozen.snapshot);
  const opponents = roster().opponents.map(({id, name, api, group, tier, sha256}) => ({id, name, api, group, tier, sha256}));
  const receipt = {
    schema: 'cricket-arena/authoring-submit/2',
    entry: entryName, source_sha256: sha,
    ready: readiness.ready,
    forced,
    missing,
    runtime: snap.runtime, policy_sha256: snap.policy_sha256,
    node: process.version, opponents,
    test_policy: testing,
    challenge: {games: challenge.length, seeds: [...seeds].sort(), sizes: [...new Set(challenge.map(g => g.size))].sort(),
      faults: readiness.chosen?.faults ?? 0},
    holdout: {games: holdout.length, faults: holdoutFaults.length},
    evidence: readinessDoc,
    reports,
    replays: replays.map(r => ({kind: r.kind, stage: r.stage, seed: r.seed, id: r.id, file: r.file,
      turns: r.turns, winner: r.winner})),
    holdout_commit: holdoutCommit,
    note: 'Local public evidence only. Readiness means the evidence is complete enough for host review, not that the bot is strong. The host reruns the bot independently under frozen settings.',
  };
  fs.writeFileSync(path.join(temp, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');

  fs.copyFileSync(path.join(root, 'tools/lib/export-verify.mjs'), path.join(temp, 'verify-export.mjs'));
  const files = [];
  const walk = folder => fs.readdirSync(folder, {withFileTypes: true}).flatMap(entry =>
    entry.isDirectory() ? walk(path.join(folder, entry.name)) : [path.join(folder, entry.name)]);
  for (const file of walk(temp).sort()) {
    const rel = path.relative(temp, file).split(path.sep).join('/');
    if (rel === 'manifest.json') continue;
    files.push({path: rel, sha256: hash(fs.readFileSync(file))});
  }
  fs.writeFileSync(path.join(temp, 'manifest.json'), JSON.stringify({
    schema: 'cricket-arena/authoring-export/2', entry: entryName, source_sha256: sha,
    ready: readiness.ready, forced, missing,
    runtime: snap.runtime, reports, replays, files,
    note: 'Portable: extract anywhere with Node 22+ and run node verify-export.mjs. forced:true means host-review experiment, not ready delivery.',
  }, null, 2) + '\n');

  // Verify before exposing it as export/. If verification fails, the partial
  // hidden directory is left in place for inspection rather than recursively
  // deleting evidence inside this repository. The narrative files were copied
  // after the feedback refresh; this final hash comparison catches edits made
  // while reports and replays were being assembled.
  ensureNarrativeFilesConsistent(dir, temp);
  const preVerification = verifyExport(temp);
  const archived = archiveExisting(finalExport);
  fs.renameSync(temp, finalExport);
  const verification = verifyExport(finalExport);

  beginCompression?.();
  const zip = zipTarget(out, entryName, sha);
  createZip(finalExport, zip);
  const zipSha = hash(fs.readFileSync(zip));

  // Multi-export semantics: submissions/latest.json is the single machine
  // readable answer to "which export is current". Older exports stay on disk
  // as history but are superseded, never co-final.
  const subsDir = path.join(dir, 'submissions');
  const latestFile = path.join(subsDir, 'latest.json');
  let previous = null;
  if (fs.existsSync(latestFile)) {
    try { previous = readJson(latestFile); } catch { previous = null; }
  }
  const tierBrief = summary => ({
    games: summary?.games ?? 0,
    rate: summary?.rate ?? null,
    by_tier: Object.fromEntries(TIERS.map(t => [t, {
      games: summary?.byTier?.[t]?.games ?? 0,
      rate: summary?.byTier?.[t]?.rate ?? null,
    }])),
  });
  const tmpLatest = latestFile + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmpLatest, JSON.stringify({
    schema: 'cricket-arena/authoring-latest/1',
    entry: entryName,
    source_sha256: sha,
    ready: readiness.ready,
    forced,
    exported_at: new Date().toISOString(),
    export_dir: path.relative(dir, finalExport).split(path.sep).join('/'),
    zip: path.relative(dir, zip).split(path.sep).join('/'),
    zip_sha256: zipSha,
    challenge_summary: tierBrief(competitiveness.challenge),
    holdout_summary: tierBrief(competitiveness.holdout),
    supersedes: previous && previous.source_sha256 !== sha ? previous.source_sha256 : null,
    note: '此文件指向当前有效导出；被 supersede 的旧导出只是历史记录，不应再作为交付候选。',
  }, null, 2) + '\n');
  fs.renameSync(tmpLatest, latestFile);

  return {out, exportDir: finalExport, archived, zip, zip_sha256: zipSha,
    verification, preVerification};
}

function printMissing(missing) {
  for (const item of missing) {
    console.log('  · ' + item.message);
    if (item.fix) console.log('    → ' + item.fix);
  }
}

function printChecklist() {
  console.log('== 主持端复核清单 ==');
  for (const line of hostChecklist()) console.log('- ' + line);
}

function createProgress() {
  let active = null;
  const finish = () => {
    if (!active) return;
    const elapsed = performance.now() - active.started;
    console.error('[' + active.index + '/6] ' + active.label + ' · 完成，用时 ' + elapsed.toFixed(0) + 'ms');
    active = null;
  };
  return {
    begin(index, label) {
      finish();
      active = {index, label, started: performance.now()};
      console.error('[' + index + '/6] ' + label + ' · 开始');
    },
    finish,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const progress = createProgress();
  progress.begin(1, '冻结与校验');
  console.error('[1/6] 提醒：导出期间请勿修改 entry 内文件；bot.js、strategy.md 与 iteration-log.jsonl 会在打包前做一致性核对。');
  checkWorkspace();
  const entryName = args.entry;
  const dir = entryDir(entryName);
  if (!fs.existsSync(dir)) throw new Error('作品目录不存在：entries/' + entryName);
  const current = readCandidate(entryName);
  const sha = args.candidate ?? current.sha256;
  if (typeof sha !== 'string' || !/^[a-f0-9]{64}$/.test(sha)) throw new Error('--candidate 必须是 64 位小写 SHA-256');

  let freezeInfo = null;
  let frozen = frozenCandidate(dir, sha);
  if (!frozen) {
    if (sha !== current.sha256) {
      throw new Error('指定候选没有有效冻结快照，且与当前 bot.js 不同；export 不会猜测旧源码。可先把该版本promote回 bot.js，或改用已冻结候选。');
    }
    freezeInfo = freezeCurrent(entryName);
    frozen = frozenCandidate(dir, sha);
  } else {
    freezeInfo = {candidate: sha, frozen: true, reused: true};
  }
  if (!frozen) throw new Error('冻结失败：' + sha);

  const cfg = policy();
  progress.begin(2, '预检挑战证据');

  // Cheap precheck before paying for the holdout: when the candidate is
  // obviously not final (challenge coverage or iteration depth incomplete),
  // running the holdout just measures bytes that will be replaced. --force
  // still gets the full treatment because host-review experiments want it.
  const pre = evaluateReadiness(dir, cfg, {candidate: sha, entryName});
  const nonHoldoutGaps = pre.missing.filter(item => !item.code.startsWith('holdout'));
  const skipHoldout = nonHoldoutGaps.length > 0 && !args.force;
  progress.begin(3, '执行/复用 ' + cfg.holdout.games + ' 局留出复核');

  let holdoutAction = null;
  if (skipHoldout) {
    holdoutAction = {candidate: sha, skipped: true, reused: false,
      note: '其它证据未齐，留出不跑：对还会更换的字节测量 ' + cfg.holdout.games + ' 局留出没有证明力。'};
  } else {
    try {
      holdoutAction = await ensureHoldout({entry: entryName, candidate: sha, requireCurrent: false});
    } catch (error) {
      holdoutAction = {candidate: sha, error: error.message, reused: false};
    }
  }

  const readiness = evaluateReadiness(dir, cfg, {candidate: sha, entryName});
  const missing = readiness.missing.map(item => ({...item}));
  if (holdoutAction.error) {
    const item = missing.find(row => row.code.startsWith('holdout'));
    if (item) item.message += ' 留出程序返回：' + holdoutAction.error;
    else missing.push({code: 'holdout-error', message: '留出程序未完成：' + holdoutAction.error,
      fix: '检查 evaluations/holdout 中的技术故障；修复后使用新源码导出'});
  }
  readiness.missing = missing;
  readiness.ready = missing.length === 0;

  const testing = STAGES.some(stage => batches(dir, stage).some(r => r.report.test_policy));
  if (testing) {
    const smoke = ['arena', 'verify', 'smoke', 'test', 'selftest'].some(word => entryName.includes(word));
    if (!smoke) throw new Error('检测到测试策略报告，不能作为正式交稿；请用默认门槛实测');
    console.error('注意：此导出使用测试门槛，仅用于验证流程，不进入正式成绩。');
  }

  // --force is an override for incomplete evidence, not a label the author can
  // attach to an otherwise ready package. When the evidence is already complete
  // the normal ready export is produced.
  const forced = !!args.force && !readiness.ready;
  const baseResult = {
    schema: 'cricket-arena/authoring-export-result/1',
    entry: entryName,
    candidate: sha,
    ready: readiness.ready,
    forced,
    freeze: freezeInfo,
    holdout: holdoutAction,
    improvement: readiness.improvement.state,
    missing,
  };

  if (!readiness.ready && !forced) {
    const result = {...baseResult, packaged: false, host_review_checklist: hostChecklist()};
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log('证据还不完整，未创建交付包。快速交出一个只是能跑的版本不是完成；下面这些证据是主持端信任结果所需的最低材料。');
      console.log('');
      console.log('缺失证据 ' + missing.length + ' 项：');
      printMissing(missing);
      console.log('');
      console.log('改进证据：' + evidenceText(readiness));
      console.log('先用 node tools/status.mjs --entry ' + entryName + ' 看完整竞争力与下一步；只有做主持复核实验时才加 --force。');
      console.log('');
      printChecklist();
    }
    progress.finish();
    process.exitCode = 1;
    return;
  }

  progress.begin(4, '刷新当前候选 feedback 快照');
  // Refresh the feedback snapshot before packing: v1 exports shipped with
  // feedback/latest frozen at whatever time the author last ran the tool by
  // hand, which contradicted the final measurement inside the package.
  let feedbackRefreshed = false;
  try {
    const rerun = spawnSync(process.execPath, [path.join(root, 'tools/feedback.mjs'), '--entry', entryName],
      {cwd: root, encoding: 'utf8', windowsHide: true});
    feedbackRefreshed = rerun.status === 0;
    if (!feedbackRefreshed) console.log('（反馈快照刷新失败，包内仍使用已有 feedback；不影响证据链。）');
  } catch { /* feedback is a courtesy snapshot, never a packaging blocker */ }

  progress.begin(5, '整理报告与代表回放');
  console.error('[5/6] 打包前重新读取并核对最新 strategy.md 与 iteration-log.jsonl。');
  const pkg = writePackage({entryName, dir, sha, cfg, readiness, missing, forced, testing, frozen,
    beginCompression: () => progress.begin(6, '压缩 submission.zip 与写 latest.json')});
  progress.finish();
  const result = {...baseResult, packaged: true,
    package: {exportDir: pkg.exportDir, zip: pkg.zip, zip_sha256: pkg.zip_sha256, archived_previous: pkg.archived},
    verification: pkg.verification,
    host_review_checklist: hostChecklist()};

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log('候选 ' + sha);
  console.log('冻结：' + (freezeInfo.reused ? '复用已有快照' : freezeInfo.created ? '新建快照' : '快照已存在'));
  if (holdoutAction.error) console.log('留出：未完成（' + holdoutAction.error + '）');
  else if (holdoutAction.skipped) console.log('留出：跳过（' + holdoutAction.note + '）');
  else console.log('留出：' + (holdoutAction.reused ? '复用有效承诺' : '新跑完成') + '，seed ' + holdoutAction.seed +
    '，有效局 ' + holdoutAction.games + '，故障 ' + (holdoutAction.faults ?? 0));
  console.log('交付准备：ready:' + boolText(readiness.ready) + ' forced:' + boolText(forced));
  console.log('改进证据：' + evidenceText(readiness));
  if (missing.length) {
    console.log('缺失证据仍包含 ' + missing.length + ' 项：');
    printMissing(missing);
  }
  if (!readiness.ready) {
    console.log('警告：ready:false forced:true。这个包只用于主持端复核实验，不能表述为已经完成或准备交付。');
  }
  console.log('导出目录：' + pkg.exportDir);
  if (pkg.archived) console.log('旧导出已保留到：' + pkg.archived);
  console.log('ZIP：' + pkg.zip);
  console.log('ZIP SHA-256：' + pkg.zip_sha256);
  console.log('校验：PASS export: source, reports, runtime, replays（' + pkg.verification.files + ' 个文件，' +
    pkg.verification.reports + ' 份报告，' + pkg.verification.replays + ' 份代表回放）');
  console.log('双校验命令：node tools/verify-export.mjs --entry ' + entryName);
  console.log('');
  printChecklist();
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
