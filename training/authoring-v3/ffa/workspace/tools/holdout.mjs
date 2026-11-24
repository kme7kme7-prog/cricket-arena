import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {checkWorkspace,hash,writeJson,appendJsonl,policy,entryDir,readJson} from './lib/common.mjs';
import {parsePair,runStage} from './lib/batch.mjs';
import {candidates,batches} from './lib/store.mjs';

try {
  checkWorkspace();
  const args = parsePair(process.argv.slice(2));
  if (!args.candidate) throw new Error('需要 --candidate <完整源码 SHA>');
  const dir = entryDir(args.entry), file = path.join(dir, 'bot.js');
  const frozen = candidates(dir).find(r => r.sha256 === args.candidate);
  if (!frozen || !frozen.manifest) throw new Error('该候选没有冻结快照，请先运行 freeze');
  if (hash(fs.readFileSync(file)) !== args.candidate) throw new Error('当前 bot.js 已改变，留出只对已冻结原字节');
  const folder = path.join(dir, 'evaluations', 'holdout', args.candidate);
  const commit = path.join(folder, 'commit.json');
  const cfg = policy().holdout;
  const existing = batches(dir, 'holdout').filter(r => r.candidate === args.candidate);

  if (fs.existsSync(commit)) {
    const old = readJson(commit);
    if (old.source_sha256 !== args.candidate) throw new Error('留出承诺与候选不符');
    const games = existing.flatMap(r => r.report.games || []);
    if (games.length !== cfg.games) throw new Error('留出承诺存在但有效局 ' + games.length + '/' + cfg.games + '，请用同一冻结计划续跑');
    console.log(JSON.stringify({candidate: args.candidate, seed: old.seed, games: games.length, reused: true}));
    process.exit(0);
  }
  if (existing.length) throw new Error('已有未承诺的留出批次，请先检查 evaluations/holdout');

  fs.mkdirSync(folder, {recursive: true});
  const memory = path.join(dir, 'holdout-used.json');
  const used = fs.existsSync(memory) ? readJson(memory) : [];
  let seed = null;
  for (let i = 0; i <= cfg.poolEnd - cfg.poolStart; i++) {
    const candidate = cfg.poolStart + ((hash(args.candidate + ':' + i).slice(0, 8) >>> 0) % (cfg.poolEnd - cfg.poolStart + 1));
    if (!used.includes(candidate)) { seed = candidate; break; }
  }
  if (seed === null) throw new Error('公开留出池已用尽');

  const report = await runStage({entry: args.entry, stage: 'holdout', seed, size: 18, opponents: null, sourceSha: args.candidate});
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
    candidate: args.candidate,
    seed,
    source_sha256: args.candidate,
    plan_sha256: report.plan_sha256,
    runtime: report.runtime,
    report_sha256: hash(fs.readFileSync(reportFile)),
    games: report.games.length,
    faults: report.faults.length,
    recoveries: report.recoveries.length,
    at: new Date().toISOString(),
  });
  fs.writeFileSync(memory, JSON.stringify([...used, seed], null, 2));
  appendJsonl(path.join(dir, 'iteration-log.jsonl'), {stage: 'holdout', seed, sha256: args.candidate,
    plan_sha256: report.plan_sha256, valid: report.games.length, faults: report.faults.length, at: new Date().toISOString()});
  console.log(JSON.stringify({candidate: args.candidate, seed, games: report.games.length,
    faults: report.faults.length, recoveries: report.recoveries.length}));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
