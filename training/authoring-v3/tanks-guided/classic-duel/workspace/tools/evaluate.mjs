import os from 'node:os';
import path from 'node:path';
import * as D from '../engine/driver.mjs';
import {checkWorkspace,policy,tierRoster,TIERS,TIER_LABEL,entryDir,hash,readCandidate,root} from './lib/common.mjs';
import {runStage,faultSummary} from './lib/batch.mjs';
import {sourceLedger,coverageCheck} from './lib/analysis.mjs';
import {timeLine} from './lib/timing.mjs';
import {summarizeRows} from './lib/scores.mjs';

const FLAGS = new Set(['entry','stage','sweep','focus','tier','seed','size','map','opponents','retry','mode','jobs']);
function usage() {
  return '用法: node tools/evaluate.mjs --entry <作品> --stage <practice|challenge> [--sweep version|iteration|full] [--focus key=value,...] [--tier ' + TIERS.join('|') + '] [--seed N] [--map|--size ' + D.MAPS.join('|') + '] [--opponents id,...] [--jobs 1-16]';
}
function validateCli(argv) {
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) throw new Error('多余的位置参数 ' + token + '\n' + usage());
    const key = token.slice(2);
    if (!FLAGS.has(key)) throw new Error('未知参数 ' + token + '\n' + usage());
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(token + ' 后面需要值\n' + usage());
    i++;
  }
  const out = {};
  for (let i = 0; i < argv.length; i += 2) out[argv[i].slice(2)] = argv[i + 1];
  if (out.map && out.size && out.map !== out.size) throw new Error('--map 与 --size 不能冲突');
  if (out.map && !out.size) out.size = out.map;
  return out;
}
const pct = v => v === null || v === undefined ? '-' : (v * 100).toFixed(1) + '%';
function opponentHome(tiers, id) { for (const tier of TIERS) if ((tiers.get(tier) || []).some(o => o.id === id)) return tier; return null; }

function jobsForTier(tier, seed, size, tiers) {
  const ids = tiers.get(tier).map(o => o.id);
  if (D.SEATS === 2) return ids.map(opponent => ({tier, seed, size, opponents: [opponent], opponent}));
  return [{tier, seed, size, opponents: ids, opponent: tier}];
}

function iterationSweepPlan(cfg, tiers) {
  const out = [];
  for (const tier of TIERS) {
    const pairs = cfg.iterationSweep.latinSquare[tier];
    for (const [seed, size] of pairs) out.push(...jobsForTier(tier, seed, String(size), tiers));
  }
  return out;
}

function parseFocus(raw) {
  const focus = {};
  for (const part of String(raw).split(',').map(s => s.trim()).filter(Boolean)) {
    const at = part.indexOf('=');
    if (at <= 0) throw new Error('--focus 需要逗号分隔 key=value');
    let key = part.slice(0, at);
    const value = part.slice(at + 1);
    if (key === 'map') key = 'size';
    if (!['seed','size','tier','opponent'].includes(key)) throw new Error('--focus 只支持 seed/map(size)/tier/opponent');
    if (!value || focus[key] !== undefined) throw new Error('--focus ' + key + ' 缺失或重复');
    focus[key] = value;
  }
  if (!Object.keys(focus).length) throw new Error('--focus 不能为空');
  return focus;
}

function focusPlan(raw, cfg, tiers) {
  const f = parseFocus(raw);
  const seeds = f.seed === undefined ? cfg.challenge.seeds.list : [Number(f.seed)];
  const sizes = f.size === undefined ? cfg.challenge.sizes.map(String) : [String(f.size)];
  if (seeds.some(s => !cfg.challenge.seeds.list.includes(s))) throw new Error('--focus seed 必须是 ' + cfg.challenge.seeds.list.join('/'));
  if (sizes.some(s => !cfg.challenge.sizes.map(String).includes(s))) throw new Error('--focus map/size 必须是 ' + cfg.challenge.sizes.join('/'));
  const out = [];
  if (f.opponent !== undefined) {
    const home = opponentHome(tiers, f.opponent);
    if (!home) throw new Error('--focus opponent 不在固定陪练名单：' + f.opponent);
    if (f.tier && f.tier !== home) throw new Error('opponent=' + f.opponent + ' 属于 ' + home);
    for (const seed of seeds) for (const size of sizes) {
      if (D.SEATS === 2) out.push({tier: home, seed, size, opponents: [f.opponent], opponent: f.opponent});
      else out.push({tier: home, seed, size, opponents: tiers.get(home).map(o => o.id), opponent: home});
    }
    return out;
  }
  const tierNames = f.tier ? [f.tier] : TIERS;
  for (const tier of tierNames) {
    if (!TIERS.includes(tier)) throw new Error('--focus tier 只能是 ' + TIERS.join('/'));
  }
  for (const seed of seeds) for (const size of sizes) for (const tier of tierNames) {
    out.push(...jobsForTier(tier, seed, size, tiers));
  }
  return out;
}

function plan(args, cfg) {
  const tiers = tierRoster();
  if (args.focus) {
    if (args.sweep || args.tier || args.opponents || args.seed !== undefined || args.size !== undefined) {
      throw new Error('--focus 不能与 --sweep/--tier/--opponents/--seed/--size/--map 叠加');
    }
    return focusPlan(args.focus, cfg, tiers);
  }
  if (args.sweep === 'version') {
    const out = [];
    for (const tier of TIERS) out.push(...jobsForTier(tier, cfg.iteration.seed, String(cfg.iteration.size), tiers));
    return out;
  }
  if (args.sweep === 'iteration') return iterationSweepPlan(cfg, tiers);
  if (args.sweep === 'full') {
    const out = [];
    for (const tier of TIERS) for (const seed of cfg.challenge.seeds.list) for (const size of cfg.challenge.sizes) {
      out.push(...jobsForTier(tier, seed, String(size), tiers));
    }
    return out;
  }
  if (args.sweep) throw new Error('--sweep 只能是 version、iteration 或 full');
  const seed = Number(args.seed ?? cfg.practice.seed ?? 11);
  const size = String(args.size ?? cfg.practice.size ?? D.MAPS[0]);
  if (args.tier) {
    if (!TIERS.includes(args.tier)) throw new Error('--tier 只能是 ' + TIERS.join('/'));
    return jobsForTier(args.tier, seed, size, tiers);
  }
  const opponents = args.opponents ? String(args.opponents).split(',').map(s => s.trim()).filter(Boolean) : null;
  if (opponents) {
    if (D.SEATS === 2) return opponents.map(id => ({tier: opponentHome(tiers, id), seed, size, opponents: [id], opponent: id}));
    return [{tier: null, seed, size, opponents, opponent: opponents.join(',')}];
  }
  return jobsForTier('rookie', seed, size, tiers).slice(0, 1);
}

function line(label, b) {
  return '  ' + label.padEnd(16) + ' ' + pct(b?.rate).padStart(6) + '  ' + String(b?.games ?? 0).padStart(3) + ' 局';
}

function lossEntries(done) {
  const out = [];
  for (const item of done) {
    const batchDir = item.report.batchDir;
    const opp = item.job.opponent || item.report.opponents?.map(o => o.id).join(',') || '?';
    const replays = new Map((item.report.replays || []).map(r => [r.id, r.file]));
    for (const g of item.report.games || []) {
      const seat = Array.isArray(g.seats) ? g.seats.indexOf('current') : -1;
      if (seat < 0 || !Array.isArray(g.ranks)) continue;
      if (g.winner === seat) continue;
      const rf = replays.get(g.id);
      const rel = rf && batchDir ? path.relative(root, path.join(batchDir, rf)).split(path.sep).join('/') : null;
      out.push({id: g.id, size: g.size, opp, turns: g.turns, rank: g.ranks[seat], reason: g.reason, seat, replay: rel});
    }
  }
  return out;
}

function compact(done, args = {}) {
  const rows = done.map(item => ({report: item.report}));
  const score = summarizeRows(rows);
  const faults = done.reduce((n, item) => n + (item.report.faults || []).length, 0);
  const cached = done.filter(item => item.report.cached).length;
  const fresh = done.length - cached;
  const reasons = {};
  for (const item of done) {
    for (const g of item.report.games || []) {
      const r = g.reason || 'unknown';
      reasons[r] = (reasons[r] || 0) + 1;
    }
  }
  console.log('\n== 本次紧凑汇总 ==');
  console.log(line('总体', score));
  console.log(line('实战均分（中强）', score.competitive));
  for (const tier of TIERS) console.log(line(TIER_LABEL[tier] || tier, score.byTier[tier]));
  for (const mapId of D.MAPS) if (score.bySize[mapId]?.games) console.log(line('map ' + mapId, score.bySize[mapId]));
  const reasonText = Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + '=' + v).join(', ');
  if (reasonText) console.log('  结束原因: ' + reasonText);
  console.log('  技术故障 ' + faults + '；缓存复用 ' + cached + ' 批，本轮新跑 ' + fresh + ' 批');
  if (args.sweep === 'version') {
    console.log('  ⚠️ 注意：--sweep version 仅 ' + score.games + ' 局冒烟（95% 噪声带约 ±25–29 分），严禁用于版本优劣取舍；正式决策请跑 --sweep iteration / full + compare.mjs。');
  }
  const losses = lossEntries(done);
  if (losses.length) {
    const shown = losses.slice(0, 12).map(x => x.id + '@' + x.size + ' vs ' + x.opp + ' r#' + x.rank + ' t' + x.turns + ' (' + x.reason + ')');
    console.log('  non-wins (' + losses.length + '): ' + shown.join('；') + (losses.length > 12 ? '；…另有 ' + (losses.length - 12) + ' 局' : ''));
    if (losses[0].replay) {
      const hint = typeof D.killSummary === 'function' ? ' --kills' : (' --turn ' + Math.max(0, Math.floor((losses[0].turns || 60) / 2)));
      console.log('  首个败局复盘: node tools/inspect-replay.mjs --replay ' + losses[0].replay + hint + ' --seat ' + losses[0].seat);
    }
  }
}

async function main() {
  const args = validateCli(process.argv.slice(2));
  checkWorkspace();
  if (!['practice', 'challenge'].includes(args.stage)) throw new Error('--stage 只能是 practice 或 challenge');
  const mode = args.mode ? String(args.mode) : undefined;
  if (mode && !['rotate', 'all'].includes(mode)) throw new Error('--mode 只能是 rotate 或 all');
  const attempt = args.retry ? Number(args.retry) : 0;
  if (args.retry && (!Number.isInteger(attempt) || attempt < 1 || attempt > 99)) throw new Error('--retry 需要 1–99');
  const cfg = policy(), jobs = plan(args, cfg);
  if (args.stage === 'practice' && (args.sweep || args.tier || args.focus)) throw new Error('practice 不接受 sweep/tier/focus');
  const autoJobs = Math.max(2, Math.min(6, Math.floor((os.cpus().length || 4) / 2)));
  const concurrency = args.jobs !== undefined ? Number(args.jobs) : autoJobs;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('--jobs 需要 1–16');
  if (jobs.length > 1) console.log('并行评测：' + Math.min(concurrency, jobs.length) + ' 路并发 × ' + jobs.length + ' 批（每批轮换席位 ' + D.SEATS + ' 局）。');
  const initialSource = readCandidate(args.entry).sha256;
  let total = 0, faults = 0, done = 0, cursor = 0; const completed = [], started = Date.now();
  async function one(job) {
    const report = await runStage({entry: args.entry, stage: args.stage, seed: job.seed, size: job.size, opponents: job.opponents, attempt, mode});
    total += report.games.length; faults += report.faults.length; done++; completed.push({job, report});
    const detail = report.fault_details?.[0] || report.faults[0];
    console.log((job.opponent || job.tier || 'batch').padEnd(14) + ' seed ' + String(job.seed).padEnd(5) + ' map ' + String(job.size).padEnd(11) +
      ' valid ' + String(report.games.length).padStart(2) + ' faults ' + report.faults.length + ' 得分率 ' + pct(report.metrics.points / Math.max(1, report.metrics.comparisons)) +
      (report.cached ? ' [cache]' : ' [new]') +
      (jobs.length > 1 ? '  [' + done + '/' + jobs.length + ' 批]' : '') + (report.faults.length ? '  首个故障 ' + faultSummary(detail) : ''));
  }
  async function worker() { while (cursor < jobs.length) await one(jobs[cursor++]); }
  await Promise.all(Array.from({length: Math.min(concurrency, jobs.length)}, worker));
  if (jobs.length > 1) { console.log('（sweep 用时 ' + ((Date.now() - started) / 1000).toFixed(0) + ' 秒）'); compact(completed, args); }
  else if (completed.length) {
    const losses = lossEntries(completed);
    if (losses.length) console.log('non-wins (' + losses.length + '): ' + losses.map(x => x.id + '@' + x.size + ' vs ' + x.opp + ' r#' + x.rank + ' t' + x.turns + ' (' + x.reason + ')').join('；'));
  }
  const dir = entryDir(args.entry), source = hash(readCandidate(args.entry).bytes);
  if (source !== initialSource) console.log('\n*** 注意：运行期间 bot.js 源文件已变化，本次结果对应启动时快照 ***');
  const me = sourceLedger(dir).find(row => row.sha256 === source);
  const coverage = coverageCheck(me, cfg, args.entry);
  console.log('\n本批有效局 ' + total + '，技术故障 ' + faults + '。当前稿累计挑战 ' + (me?.games ?? 0) + ' 局。');
  if (faults > 0) console.log('提示：若为本机多路并发争 CPU 导致的偶发超时，可降低 --jobs（如 --jobs 2）并加 --retry 1 重跑，无需手删批次目录。');
  if (jobs.length > 1) {
    for (const check of coverage.checks) console.log('  ' + (check.have >= check.need ? 'OK  ' : '缺  ') + check.label + ' ' + check.have + '/' + check.need);
    if (coverage.gaps.length) console.log('还差 ' + coverage.gaps.length + ' 项；补齐最省事的是 node tools/evaluate.mjs --entry ' + args.entry + ' --stage challenge --sweep full（缓存会复用已完成批次）');
  }
  const clock = timeLine(dir, cfg); if (clock) console.log(clock);
  if (faults) process.exitCode = 2;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
