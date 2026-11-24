import {checkWorkspace,policy,tierRoster,TIERS} from './lib/common.mjs';
import {parsePair,runStage} from './lib/batch.mjs';
import {sourceLedger,coverageCheck} from './lib/analysis.mjs';
import {entryDir,hash,readCandidate} from './lib/common.mjs';

// --sweep version : the fixed iteration boards (one seed, one size, three tiers).
//                   Cheap enough to run after every change, and always the same
//                   boards so two versions can be compared head to head.
// --sweep full    : every tier x every coverage seed x every map size.
function plan(args, cfg) {
  const tiers = tierRoster();
  if (args.tier) {
    const wanted = String(args.tier).split(',').map(s => s.trim()).filter(Boolean);
    for (const tier of wanted) if (!TIERS.includes(tier)) throw new Error('--tier 只能是 ' + TIERS.join(' / '));
    return wanted.map(tier => ({tier, seed: Number(args.seed ?? cfg.iteration.seed),
      size: Number(args.size ?? cfg.iteration.size), opponents: tiers.get(tier).map(o => o.id)}));
  }
  if (args.sweep === 'version') {
    const it = cfg.iteration;
    return TIERS.map(tier => ({tier, seed: it.seed, size: it.size, opponents: tiers.get(tier).map(o => o.id)}));
  }
  if (args.sweep === 'full') {
    const seeds = cfg.challenge.seeds?.list ?? [101, 202, 303];
    const sizes = cfg.challenge.sizes ?? [14, 18, 22];
    const out = [];
    for (const tier of TIERS) for (const seed of seeds) for (const size of sizes) {
      out.push({tier, seed, size, opponents: tiers.get(tier).map(o => o.id)});
    }
    return out;
  }
  if (args.sweep) throw new Error('--sweep 只能是 version 或 full');
  const opponents = args.opponents ? String(args.opponents).split(',').map(s => s.trim()).filter(Boolean) : null;
  if (opponents && opponents.length !== 3) throw new Error('--opponents 需要恰好三个公开陪练 ID');
  return [{tier: null, seed: Number(args.seed ?? 11), size: Number(args.size ?? 18), opponents}];
}

const pct = value => value === null || value === undefined ? '-' : (value * 100).toFixed(1) + '%';

async function main() {
  checkWorkspace();
  const args = parsePair(process.argv.slice(2));
  if (!['practice', 'challenge'].includes(args.stage)) throw new Error('--stage 只能是 practice 或 challenge');
  const mode = args.mode ? String(args.mode) : undefined;
  if (mode && !['rotate', 'all'].includes(mode)) throw new Error('--mode 只能是 rotate 或 all');
  const attempt = args.retry ? Number(args.retry) : 0;
  if (args.retry && (!Number.isInteger(attempt) || attempt < 1 || attempt > 99)) throw new Error('--retry 需要 1–99 的整数');
  const cfg = policy();
  const jobs = plan(args, cfg);
  if (args.stage === 'practice' && (args.sweep || args.tier)) throw new Error('practice 不接受 --sweep 或 --tier');

  let total = 0, faults = 0;
  for (const job of jobs) {
    const report = await runStage({entry: args.entry, stage: args.stage, seed: job.seed, size: job.size,
      opponents: job.opponents, attempt, mode});
    total += report.games.length;
    faults += report.faults.length;
    const label = (job.tier || 'batch').padEnd(8);
    console.log(label + ' seed ' + String(job.seed).padEnd(5) + ' size ' + String(job.size).padEnd(3) +
      ' valid ' + String(report.games.length).padStart(2) + ' faults ' + report.faults.length +
      ' 得分率 ' + pct(report.metrics.points / Math.max(1, report.metrics.comparisons)) +
      ' 独胜 ' + report.metrics.sole_wins + '/' + report.games.length);
  }

  const dir = entryDir(args.entry);
  const source = hash(readCandidate(args.entry).bytes);
  const rows = sourceLedger(dir).filter(row => row.sha256 === source);
  const me = rows[0];
  const coverage = coverageCheck(me, cfg);
  console.log('');
  console.log('本批有效局 ' + total + '，技术故障 ' + faults + '。当前稿累计挑战 ' + (me?.games ?? 0) + ' 局。');
  if (jobs.length > 1) {
    for (const check of coverage.checks) {
      console.log('  ' + (check.have >= check.need ? 'OK  ' : '缺  ') + check.label + ' ' + check.have + '/' + check.need);
    }
    if (coverage.gaps.length) {
      const next = args.sweep === 'full' ? 'versions' : 'full';
      console.log('还差 ' + coverage.gaps.length + ' 项；补齐最省事的是 node tools/evaluate.mjs --entry ' +
        args.entry + ' --stage challenge --sweep ' + next);
    }
  }
  if (faults) process.exitCode = 2;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
