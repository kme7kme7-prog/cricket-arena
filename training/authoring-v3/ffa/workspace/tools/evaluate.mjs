import os from 'node:os';
import {checkWorkspace,policy,tierRoster,TIERS} from './lib/common.mjs';
import {parsePair,runStage,faultSummary} from './lib/batch.mjs';
import {sourceLedger,coverageCheck} from './lib/analysis.mjs';
import {entryDir,hash,readCandidate} from './lib/common.mjs';
import {timeLine} from './lib/timing.mjs';
import {summarizeRows} from './lib/scores.mjs';

const EVALUATE_FLAGS = new Set(['entry', 'stage', 'sweep', 'focus', 'tier', 'seed', 'size',
  'opponents', 'retry', 'mode', 'jobs']);

function usage() {
  return '用法: node tools/evaluate.mjs --entry <作品> --stage <practice|challenge> ' +
    '[--sweep version|iteration|full] [--focus key=value,...] [--tier rookie|midline|strong] ' +
    '[--seed N] [--size 14|18|22] [--opponents a,b,c] [--retry 1-99] [--mode rotate|all] [--jobs 1-16]';
}

function validateCli(argv) {
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) throw new Error('多余的位置参数 ' + token + '\n' + usage());
    const key = token.slice(2);
    if (!EVALUATE_FLAGS.has(key)) throw new Error('未知参数 ' + token + '\n' + usage());
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(token + ' 后面需要值\n' + usage());
    i++;
  }
  return argv;
}

// --sweep version : the fixed iteration boards (one seed, one size, three tiers).
//                   Cheap enough to run after every change, and always the same
//                   boards so two versions can be compared head to head.
// --sweep full    : every tier x every coverage seed x every map size.
function iterationSweepPlan(cfg, tiers) {
  const latin = cfg.iterationSweep?.latinSquare;
  const out = [];
  if (latin) {
    for (const tier of TIERS) {
      const pairs = latin[tier];
      if (!Array.isArray(pairs) || pairs.length !== 3) throw new Error('iterationSweep.latinSquare.' + tier + ' 需要 3 个 [seed,size] 组合');
      for (const [seed, size] of pairs) out.push({tier, seed: Number(seed), size: Number(size), opponents: tiers.get(tier).map(o => o.id)});
    }
    return out;
  }
  const pairs = cfg.iterationSweep?.pairs ?? [[101, 14], [202, 18], [303, 22]];
  for (const [seed, size] of pairs) {
    for (const tier of TIERS) out.push({tier, seed, size, opponents: tiers.get(tier).map(o => o.id)});
  }
  return out;
}

function parseFocus(raw) {
  const focus = {};
  for (const part of String(raw).split(',').map(s => s.trim()).filter(Boolean)) {
    const at = part.indexOf('=');
    if (at <= 0) throw new Error('--focus 需要逗号分隔的 key=value，例如 size=14,tier=strong');
    const key = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (!['seed', 'size', 'tier', 'opponent'].includes(key)) throw new Error('--focus 只支持 seed/size/tier/opponent，收到 ' + key);
    if (!value) throw new Error('--focus ' + key + ' 缺少值');
    if (focus[key] !== undefined) throw new Error('--focus ' + key + ' 重复');
    focus[key] = value;
  }
  if (!Object.keys(focus).length) throw new Error('--focus 不能为空');
  return focus;
}

function opponentTier(tiers, id) {
  for (const tier of TIERS) {
    if ((tiers.get(tier) || []).some(o => o.id === id)) return tier;
  }
  return null;
}

function focusPlan(raw, cfg, tiers) {
  const focus = parseFocus(raw);
  const allSeeds = cfg.challenge.seeds?.list ?? [101, 202, 303];
  const allSizes = cfg.challenge.sizes ?? [14, 18, 22];
  let seedFilter = null, sizeFilter = null;
  if (focus.seed !== undefined) {
    seedFilter = Number(focus.seed);
    if (!Number.isInteger(seedFilter) || !allSeeds.includes(seedFilter)) throw new Error('--focus seed 必须是标准种子之一：' + allSeeds.join('/'));
  }
  if (focus.size !== undefined) {
    sizeFilter = Number(focus.size);
    if (!allSizes.includes(sizeFilter)) throw new Error('--focus size 必须是标准尺寸之一：' + allSizes.join('/'));
  }
  if (focus.tier !== undefined && !TIERS.includes(focus.tier)) throw new Error('--focus tier 只能是 ' + TIERS.join(' / '));

  let tierNames = focus.tier ? [focus.tier] : TIERS.slice();
  if (focus.opponent !== undefined) {
    const home = opponentTier(tiers, focus.opponent);
    if (!home) throw new Error('--focus opponent 不在固定陪练名单：' + focus.opponent + '；自定义三人组请用 --opponents');
    if (focus.tier && focus.tier !== home) throw new Error('--focus opponent=' + focus.opponent + ' 属于 ' + home + '，不能同时指定 tier=' + focus.tier);
    tierNames = [home];
  }

  const seeds = seedFilter === null ? allSeeds : [seedFilter];
  const sizes = sizeFilter === null ? allSizes : [sizeFilter];
  const out = [];
  for (const tier of tierNames) for (const seed of seeds) for (const size of sizes) {
    out.push({tier, seed, size, opponents: tiers.get(tier).map(o => o.id)});
  }
  return out;
}

function plan(args, cfg) {
  const tiers = tierRoster();
  if (args.focus) {
    if (args.sweep || args.tier || args.opponents) throw new Error('--focus 不能同时与 --sweep/--tier/--opponents 使用；过滤条件请写进 --focus');
    if (args.seed !== undefined || args.size !== undefined) throw new Error('--focus 内请使用 seed=.../size=...，不要再单独传 --seed/--size');
    return focusPlan(args.focus, cfg, tiers);
  }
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
  if (args.sweep === 'iteration') return iterationSweepPlan(cfg, tiers);
  if (args.sweep === 'full') {
    const seeds = cfg.challenge.seeds?.list ?? [101, 202, 303];
    const sizes = cfg.challenge.sizes ?? [14, 18, 22];
    const out = [];
    for (const tier of TIERS) for (const seed of seeds) for (const size of sizes) {
      out.push({tier, seed, size, opponents: tiers.get(tier).map(o => o.id)});
    }
    return out;
  }
  if (args.sweep) throw new Error('--sweep 只能是 version、iteration 或 full');
  const opponents = args.opponents ? String(args.opponents).split(',').map(s => s.trim()).filter(Boolean) : null;
  if (opponents && opponents.length !== 3) throw new Error('--opponents 需要恰好三个公开陪练 ID');
  return [{tier: null, seed: Number(args.seed ?? 11), size: Number(args.size ?? 18), opponents}];
}

const pct = value => value === null || value === undefined ? '-' : (value * 100).toFixed(1) + '%';

const compactTierName = {rookie: '入门', midline: '中位线', strong: '强敌', mixed: '混合'};

function compactBucketLine(label, bucket) {
  return '  ' + label.padEnd(14) + ' ' + pct(bucket?.rate).padStart(6) +
    '  ' + String(bucket?.games ?? 0).padStart(3) + ' 局 / ' +
    String(bucket?.comparisons ?? 0).padStart(4) + ' 次比较';
}

function printCompactSummary(completed, sweep) {
  const rows = completed.map(item => ({report: item.report}));
  const score = summarizeRows(rows);
  const games = completed.flatMap(item => item.report.games || []);
  const turnLimit = games.filter(game => game.reason === 'turn-limit').length;
  const faults = completed.reduce((sum, item) => sum + (item.report.faults || []).length, 0);
  const warning = sweep === 'version'
    ? '（12 局固定板仅作崩溃/灾难冒烟，切勿按此数字排序版本）'
    : '';
  console.log('');
  console.log('== 本次紧凑汇总' + warning + ' ==');
  console.log('  口径              得分率      样本');
  console.log(compactBucketLine('总体', score));
  for (const tier of ['rookie', 'midline', 'strong']) {
    console.log(compactBucketLine(compactTierName[tier], score.byTier[tier]));
  }
  console.log(compactBucketLine('实战均分（中强）', score.competitive));
  for (const size of ['14', '18', '22']) {
    if (score.bySize[size]?.games) console.log(compactBucketLine('size ' + size, score.bySize[size]));
  }
  console.log('  技术故障 ' + faults + '；1800 到顶 ' + turnLimit + ' 局');
}

async function main() {
  const args = parsePair(validateCli(process.argv.slice(2)));
  checkWorkspace();
  if (!['practice', 'challenge'].includes(args.stage)) throw new Error('--stage 只能是 practice 或 challenge');
  const mode = args.mode ? String(args.mode) : undefined;
  if (mode && !['rotate', 'all'].includes(mode)) throw new Error('--mode 只能是 rotate 或 all');
  const attempt = args.retry ? Number(args.retry) : 0;
  if (args.retry && (!Number.isInteger(attempt) || attempt < 1 || attempt > 99)) throw new Error('--retry 需要 1–99 的整数');
  const cfg = policy();
  const batchesPlan = plan(args, cfg);
  if (args.stage === 'practice' && (args.sweep || args.tier || args.focus)) throw new Error('practice 不接受 --sweep、--tier 或 --focus');

  // Parallel across batches. Everything important still happens in this one
  // process: reports are written per batch directory, and iteration-log lines
  // are appended by this event loop only, so concurrent batches can never
  // interleave a log line the way hand-rolled multi-process parallelism did.
  // Inside a batch the four seat rotations still run in order; use --jobs to
  // control how many batches run at once.
  const autoJobs = Math.max(2, Math.min(6, Math.floor((os.cpus().length || 4) / 2)));
  const concurrency = args.jobs !== undefined ? Number(args.jobs) : autoJobs;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('--jobs 需要 1–16 的整数（默认按 CPU 自动选择 ' + autoJobs + '）');
  if (concurrency > 1 && batchesPlan.length > 1) {
    console.log('并行评测：' + concurrency + ' 路并发 × ' + batchesPlan.length + ' 批（日志由单进程写入，不会串行损坏）。');
  }
  const initialSource = readCandidate(args.entry).sha256;

  let total = 0, faults = 0, done = 0;
  const completed = [];
  const started = Date.now();
  async function one(job) {
    const report = await runStage({entry: args.entry, stage: args.stage, seed: job.seed, size: job.size,
      opponents: job.opponents, attempt, mode});
    total += report.games.length;
    faults += report.faults.length;
    done++;
    completed.push({job, report});
    const label = (job.tier || 'batch').padEnd(8);
    const faultDetails = report.fault_details?.length ? report.fault_details : report.faults;
    const faultNote = report.faults.length
      ? '  首个故障 ' + faultSummary(faultDetails[0] || report.faults[0]) +
        (report.faults.length > 1 ? '（共 ' + report.faults.length + ' 次）' : '')
      : '';
    console.log(label + ' seed ' + String(job.seed).padEnd(5) + ' size ' + String(job.size).padEnd(3) +
      ' valid ' + String(report.games.length).padStart(2) + ' faults ' + report.faults.length +
      ' 得分率 ' + pct(report.metrics.points / Math.max(1, report.metrics.comparisons)) +
      ' 独胜 ' + report.metrics.sole_wins + '/' + report.games.length +
      (batchesPlan.length > 1 ? '  [' + done + '/' + batchesPlan.length + ' 批]' : '') + faultNote);
  }
  let cursor = 0;
  async function worker() {
    while (cursor < batchesPlan.length) {
      const job = batchesPlan[cursor++];
      await one(job);
    }
  }
  await Promise.all(Array.from({length: Math.min(concurrency, batchesPlan.length)}, worker));
  if (batchesPlan.length > 1) {
    console.log('（ sweep 用时 ' + ((Date.now() - started) / 1000).toFixed(0) + ' 秒）');
    printCompactSummary(completed, args.sweep);
  }

  const dir = entryDir(args.entry);
  const source = hash(readCandidate(args.entry).bytes);
  if (source !== initialSource) {
    console.log('');
    console.log('*** 注意：运行期间 bot.js 源文件已发生变化（运行前 ' + initialSource.slice(0, 12) +
      ' -> 当前 ' + source.slice(0, 12) + '），本次结果对应的是启动时快照 ***');
  }
  const rows = sourceLedger(dir).filter(row => row.sha256 === source);
  const me = rows[0];
  const coverage = coverageCheck(me, cfg);
  console.log('');
  console.log('本批有效局 ' + total + '，技术故障 ' + faults + '。当前稿累计挑战 ' + (me?.games ?? 0) + ' 局。');
  if (batchesPlan.length > 1) {
    for (const check of coverage.checks) {
      console.log('  ' + (check.have >= check.need ? 'OK  ' : '缺  ') + check.label + ' ' + check.have + '/' + check.need);
    }
    if (coverage.gaps.length) {
      console.log('还差 ' + coverage.gaps.length + ' 项；补齐最省事的是 node tools/evaluate.mjs --entry ' +
        args.entry + ' --stage challenge --sweep full（已完成的批次会命中缓存，只补缺口）');
    }
  }
  const clock = timeLine(dir, cfg);
  if (clock) console.log(clock);
  if (faults) process.exitCode = 2;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
