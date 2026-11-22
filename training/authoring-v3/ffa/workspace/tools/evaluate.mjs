import {checkWorkspace} from './lib/common.mjs';
import {parsePair,runStage} from './lib/batch.mjs';

async function main() {
  checkWorkspace();
  const args = parsePair(process.argv.slice(2));
  if (!['practice', 'challenge'].includes(args.stage)) throw new Error('--stage 只能是 practice 或 challenge');
  const mode = args.mode ? String(args.mode) : undefined;
  if (mode && !['rotate', 'all'].includes(mode)) throw new Error('--mode 只能是 rotate 或 all');
  const seed = Number(args.seed ?? 11);
  const size = Number(args.size ?? 18);
  const opponents = args.opponents ? String(args.opponents).split(',').map(s => s.trim()).filter(Boolean) : null;
  if (opponents && opponents.length !== 3) throw new Error('--opponents 需要恰好三个公开陪练 ID');
  const attempt = args.retry ? Number(args.retry) : 0;
  if (args.retry && (!Number.isInteger(attempt) || attempt < 1 || attempt > 99)) throw new Error('--retry 需要 1–99 的整数');
  const report = await runStage({entry: args.entry, stage: args.stage, seed, size, opponents, attempt, mode});
  console.log(JSON.stringify({stage: report.stage, cap: report.cap, mode: report.mode, valid: report.games.length,
    faults: report.faults.length, recovered: report.recoveries.length,
    points: report.metrics.points, comparisons: report.metrics.comparisons,
    sole_wins: report.metrics.sole_wins, ties: report.metrics.ties_or_shared,
    source: report.source_sha256}));
  if (report.faults.length) process.exitCode = 2;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
