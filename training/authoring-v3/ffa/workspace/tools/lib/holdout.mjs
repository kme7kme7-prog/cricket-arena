import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {hash,writeJson,appendJsonl,policy,entryDir,readJson} from './common.mjs';
import {runStage} from './batch.mjs';
import {candidates,batches} from './store.mjs';
import {withInvokeProgress} from './host.mjs';
import {summarizeRows} from './scores.mjs';

function scoreLine(rows) {
  const score = summarizeRows(rows);
  return score.points + '/' + score.comparisons + '（得分率 ' +
    (score.rate === null ? '-' : (score.rate * 100).toFixed(1) + '%') + '）';
}

function durationLine(ms) {
  const seconds = ms / 1000;
  if (seconds < 60) return seconds.toFixed(1) + 's';
  return Math.floor(seconds / 60) + 'm' + Math.round(seconds % 60) + 's';
}

// Shared holdout implementation. The interactive tools/holdout.mjs remains
// available as an advanced command, while export uses the same code path
// automatically. Nothing here picks a seed by result or rewrites a bad run.
export function holdoutState(dir, cfg, candidate) {
  const folder = path.join(dir, 'evaluations', 'holdout', candidate);
  const commitFile = path.join(folder, 'commit.json');
  let commitment = null;
  if (fs.existsSync(commitFile)) {
    try { commitment = readJson(commitFile); }
    catch (error) { commitment = {error: error.message}; }
  }
  const rows = batches(dir, 'holdout').filter(row => row.candidate === candidate);
  const games = rows.flatMap(row => row.report.games || []);
  const faults = rows.flatMap(row => row.report.faults || []);
  const recoveries = rows.flatMap(row => row.report.recoveries || []);
  const valid = !!commitment && !commitment.error && commitment.source_sha256 === candidate &&
    games.length === cfg.holdout.games && faults.length === 0;
  return {folder, commitFile, commitment, rows, games, faults, recoveries, valid};
}

export async function ensureHoldout({entry, candidate, requireCurrent = true}) {
  const dir = entryDir(entry), file = path.join(dir, 'bot.js');
  const frozen = candidates(dir).find(r => r.sha256 === candidate);
  if (!frozen || !frozen.manifest) throw new Error('该候选没有冻结快照；export 会先冻结当前 bot.js，或请先运行 freeze');
  if (hash(fs.readFileSync(frozen.file)) !== candidate) throw new Error('冻结源码已改变');
  if (requireCurrent && fs.existsSync(file) && hash(fs.readFileSync(file)) !== candidate) {
    throw new Error('当前 bot.js 已改变，留出只对已冻结原字节');
  }
  const folder = path.join(dir, 'evaluations', 'holdout', candidate);
  const commit = path.join(folder, 'commit.json');
  const cfg = policy().holdout;
  const existing = batches(dir, 'holdout').filter(r => r.candidate === candidate);

  if (fs.existsSync(commit)) {
    const old = readJson(commit);
    if (old.source_sha256 !== candidate) throw new Error('留出承诺与候选不符');
    const games = existing.flatMap(r => r.report.games || []);
    if (games.length !== cfg.games) throw new Error('留出承诺存在但有效局 ' + games.length + '/' + cfg.games + '，请用同一冻结计划续跑');
    console.error('[holdout] 复用有效承诺：seed ' + old.seed + '，' + games.length + ' 局，得分 ' + scoreLine(existing));
    return {candidate, seed: old.seed, games: games.length, faults: old.faults ?? null,
      recoveries: old.recoveries ?? null, reused: true};
  }
  if (existing.length) throw new Error('已有未承诺的留出批次，请先检查 evaluations/holdout');

  fs.mkdirSync(folder, {recursive: true});
  const memory = path.join(dir, 'holdout-used.json');
  const used = fs.existsSync(memory) ? readJson(memory) : [];
  let seed = null;
  const width = cfg.poolEnd - cfg.poolStart + 1;
  for (let i = 0; i < width; i++) {
    // The hex fragment is a number in base 16. Parsing it explicitly keeps the
    // deterministic per-candidate spread across the public diagnostic pool.
    const offset = (parseInt(hash(candidate + ':' + i).slice(0, 8), 16) >>> 0) % width;
    const chosen = cfg.poolStart + offset;
    if (!used.includes(chosen)) { seed = chosen; break; }
  }
  if (seed === null) throw new Error('公开留出池已用尽');

  console.error('[holdout] seed ' + seed + '：开始 ' + cfg.games + ' 局留出复核（size 18，cap ' + cfg.cap +
    '）；通常需要数分钟到十几分钟，取决于 bot 单步耗时。每 15 秒输出心跳。');
  const holdoutStarted = performance.now();
  const report = await withInvokeProgress({label: 'holdout', heartbeatMs: 15000}, () =>
    runStage({entry, stage: 'holdout', seed, size: 18, opponents: null, sourceSha: candidate}));
  console.error('[holdout] 完成：耗时 ' + durationLine(performance.now() - holdoutStarted) +
    '，得分 ' + scoreLine([{report}]));
  if (report.mode !== cfg.mode || report.cap !== cfg.cap) throw new Error('留出计划与 policy 不符');
  if (report.games.length !== cfg.games) throw new Error('留出有效局 ' + report.games.length + '/' + cfg.games + '；故障单独记录，未删除');
  // Take the directory the run actually used instead of rebuilding its name:
  // the name includes the opponent trio, so rebuilding it silently pointed at a
  // folder that did not exist.
  const replayRoot = report.batchDir;
  if (!replayRoot || !fs.existsSync(replayRoot)) throw new Error('留出批次目录缺失：' + replayRoot);
  for (const item of report.replays) {
    const raw = zlib.gunzipSync(fs.readFileSync(path.join(replayRoot, ...item.file.split('/'))));
    if (hash(raw) !== item.sha256) throw new Error('回放摘要不符：' + item.file);
  }
  const reportFile = path.join(replayRoot, 'report.json');
  writeJson(commit, {
    schema: 'cricket-arena/authoring-holdout/2',
    candidate,
    seed,
    source_sha256: candidate,
    plan_sha256: report.plan_sha256,
    runtime: report.runtime,
    report_sha256: hash(fs.readFileSync(reportFile)),
    games: report.games.length,
    faults: report.faults.length,
    recoveries: report.recoveries.length,
    at: new Date().toISOString(),
  });
  fs.writeFileSync(memory, JSON.stringify([...used, seed], null, 2));
  appendJsonl(path.join(dir, 'iteration-log.jsonl'), {stage: 'holdout', seed, sha256: candidate,
    plan_sha256: report.plan_sha256, valid: report.games.length, faults: report.faults.length, at: new Date().toISOString()});
  return {candidate, seed, games: report.games.length,
    faults: report.faults.length, recoveries: report.recoveries.length, reused: false};
}
