import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {randomBytes} from 'node:crypto';
import {hash,policy,roster,tierRoster,readJson,appendJsonl,readCandidate,opponentBytes,entryDir,root} from './common.mjs';
import {invoke,invokeAsync,inspect,inspectAsync,runtime} from './host.mjs';

// Only delivery failures that carry no judgement about the entrant are retried.
// A decision timeout, OOM or initialization fault is a real technical fault.
const RECOVERABLE = new Set(['unconfirmed-child-exit', 'child-failure', 'match-deadline']);

export function parsePair(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i++].slice(2);
    args[key] = argv[i] && !argv[i].startsWith('--') ? argv[i] : true;
  }
  if (!args.entry) throw new Error('需要 --entry <作品代号>');
  return args;
}

function markdown(report) {
  const lines = [
    '# 挑战报告', '',
    '- 阶段: ' + report.stage,
    '- 源码 SHA-256: ' + report.source_sha256,
    '- 规则: ' + report.runtime.rules,
    '- 核心 SHA-256: ' + report.runtime.core_sha256,
    '- 回合上限: ' + report.cap + '，排列: ' + report.mode,
    '- 地图: ' + report.size + '×' + report.size + '，种子 ' + report.seed,
    '- 陪练: ' + report.opponents.map(o => o.name + '(' + o.id + ')').join('、'),
    '- 有效局: ' + report.games.length + '，技术故障: ' + report.faults.length,
    '',
  ];
  if (report.metrics) {
    lines.push('## 本批统计', '',
      '- 两两比较得分: ' + report.metrics.points + ' / ' + report.metrics.comparisons,
      '- 独胜: ' + report.metrics.sole_wins + '，并列/共享名次: ' + report.metrics.ties_or_shared + '，到顶仍存活: ' + report.metrics.alive_at_cap,
      '- 席位: ' + JSON.stringify(report.metrics.seats),
      '- 对手组: ' + JSON.stringify(report.metrics.groups), '');
  }
  if (report.recoveries.length) {
    lines.push('## 恢复的投递失败', '', '以下失败没有产生任何动作或名次，使用同一冻结计划和同一 RNG 重跑：', '');
    for (const item of report.recoveries) lines.push('- ' + item.id + '：' + item.fault + '（第 ' + item.round + ' 次恢复）');
    lines.push('');
  }
  if (report.faults.length) {
    lines.push('## 技术故障', '', '故障局不计胜负，也不会被静默重跑。确认是环境问题后可用 --retry 生成恢复记录。', '');
    const details = report.fault_details?.length ? report.fault_details : report.faults;
    for (const fault of details) lines.push('- ' + faultSummary(fault));
    lines.push('');
  }
  if (report.replays?.length) {
    lines.push('## 代表回放', '');
    for (const item of report.replays.slice(0, 4)) {
      lines.push('- ' + item.id + ' — 回合 ' + item.turns + '，' + (item.reason || 'done') + '，' + item.file);
    }
    lines.push('', '回放为 gzip 压缩的完整逐帧动作记录，可用 node engine/duel.mjs verify-replay 校验。', '');
  }
  lines.push('本报告是作者本机公开练习的自诊断，正式成绩由主持端独立重跑。', '');
  return lines.join('\n');
}

async function runPlan(runDir, digest, recoveries) {
  for (let round = 0; round <= 2; round++) {
    try { await invokeAsync(['host-run', '--run=' + runDir, '--plan-sha256=' + digest]); } catch (error) { /* host-run exits 2 after classified game faults; inspect below is authoritative */ }
    const data = await inspectAsync(runDir, digest);
    const broken = data.rows.filter(row => !row.result && RECOVERABLE.has(row.fault));
    if (!broken.length || round === 2) return data;
    for (const row of broken) {
      const attempt = path.join(runDir, row.job.id);
      const receipt = path.join(attempt, 'exit.json');
      const archived = path.join(runDir, 'recoveries', row.job.id + '-round' + (round + 1));
      fs.mkdirSync(path.dirname(archived), {recursive: true});
      if (fs.existsSync(attempt)) fs.cpSync(attempt, archived, {recursive: true});
      fs.rmSync(receipt, {force: true});
      fs.rmSync(path.join(attempt, 'replay.json'), {force: true});
      fs.rmSync(path.join(attempt, 'verified.json'), {force: true});
      recoveries.push({id: row.job.id, fault: row.fault, round: round + 1});
    }
  }
  throw new Error('恢复流程异常结束');
}

// Which tier a three-opponent pool belongs to, or null when the caller mixed
// tiers on purpose (the generic --opponents form).
function tierOf(pool) {
  const byTier = tierRoster();
  for (const [tier, list] of byTier) {
    const ids = list.map(o => o.id).sort().join(',');
    if (ids === pool.slice().sort().join(',')) return tier;
  }
  return null;
}

function customTierTag(pool) {
  const tag = pool.slice().sort().join('_');
  return /^[A-Za-z0-9._-]+$/.test(tag) && tag.length <= 80 ? 'custom-' + tag : 'custom-' + hash(tag).slice(0, 16);
}

function faultExtra(row) {
  const out = {};
  if (row.detail !== undefined) out.detail = row.detail;
  if (row.faultDetails !== undefined) out.faultDetails = row.faultDetails;
  if (row.fault_details !== undefined) out.fault_details = row.fault_details;
  return out;
}

function detailText(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.message;
  if (typeof value === 'object') {
    if (typeof value.message === 'string') return value.message;
    if (typeof value.error === 'string') return value.error;
    if (typeof value.reason === 'string') return value.reason;
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}

export function faultSummary(row, limit = 120) {
  const detail = detailText(row?.detail) || detailText(row?.faultDetails) || detailText(row?.fault_details);
  const base = (row?.id ? row.id + ' ' : '') + (row?.fault || 'missing');
  const text = (base + (detail ? ': ' + detail.replace(/\s+/g, ' ') : '')).trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

export async function runStage({entry, stage, seed, size, opponents, sourceSha, attempt = 0, mode}) {
  const cfg = policy();
  let candidate, bytes;
  if (stage === 'holdout') {
    if (!sourceSha) throw new Error('留出需要冻结源码 SHA');
    const dir = entryDir(entry);
    const frozen = path.join(dir, 'candidates', sourceSha, 'bot.js');
    if (!fs.existsSync(frozen)) throw new Error('冻结源码不存在');
    bytes = fs.readFileSync(frozen);
    if (hash(bytes) !== sourceSha) throw new Error('冻结源码已改变');
    candidate = {dir, sha256: sourceSha};
  } else {
    candidate = readCandidate(entry);
    bytes = candidate.bytes;
  }
  const cap = stage === 'practice' ? cfg.practice.cap : stage === 'holdout' ? cfg.holdout.cap : cfg.challenge.cap;
  const arrangement = mode || (stage === 'holdout' ? cfg.holdout.mode : 'rotate');
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('种子必须为无符号整数');
  if (![14, 18, 22].includes(size)) throw new Error('地图尺寸为 14、18 或 22');
  const pool = opponents && opponents.length ? opponents
    : stage === 'practice' ? [tierRoster().get('rookie')[0].id]
    : [tierRoster().get('midline')[0].id];
  if (pool.length !== 1 || new Set(pool).size !== 1) throw new Error('双人批需要恰好一名公开陪练');

  const base = path.join(candidate.dir, 'evaluations', stage, candidate.sha256);
  const suffix = (attempt > 0 ? '-retry' + attempt : '') + (arrangement === 'all' && stage !== 'holdout' ? '-all24' : '');
  // The batch folder must stay a plain identifier: export-verify only accepts
  // [A-Za-z0-9._-] in a batch id. Standard tiers keep their short tier tag;
  // custom trios include the sorted opponent ids so two different --opponents
  // measurements at the same seed/size can never reuse each other's cache.
  const tierTag = pool[0];
  const batch = path.join(base, 'seed-' + seed + '-size-' + size + '-opponent-' + tierTag + suffix);
  const reportFile = path.join(batch, 'report.json');
  if (fs.existsSync(reportFile)) return {...readJson(reportFile), batchDir: batch, cached: true};

  fs.mkdirSync(base, {recursive: true});
  const work = fs.mkdtempSync(path.join(candidate.dir, 'evaluations', '.run-'));
  try {
    const bot = path.join(work, 'bot.js');
    fs.writeFileSync(bot, bytes, {flag: 'wx'});
    const rows = pool.map((id, index) => {
      const op = roster().opponents.find(o => o.id === id);
      if (!op) throw new Error('陪练不在固定名单：' + id);
      const file = path.join(work, 'opponent-' + index + '.js');
      fs.writeFileSync(file, opponentBytes(op), {flag: 'wx'});
      return {id, name: op.name, api: op.api, source: file, sha256: op.sha256};
    });
    const rosterFile = path.join(work, 'roster.json');
    const list = [{id: 'current', name: entry, api: 'modern', source: bot, sha256: candidate.sha256}, ...rows];
    fs.writeFileSync(rosterFile, JSON.stringify(list.map(row => ({...row, source: path.relative(work, row.source)})), null, 2) + '\n');
    const key = path.join(work, 'seed.key');
    fs.writeFileSync(key, randomBytes(32), {flag: 'wx'});
    const runDir = path.join(work, 'run');
    invoke(['host-prepare', '--roster=' + rosterFile, '--roster-sha256=' + hash(fs.readFileSync(rosterFile)),
      '--rng-key=' + key, '--seeds=' + seed, '--size=' + size, '--turns=' + cap,
      '--permutations=' + arrangement, '--out=' + runDir]);
    const digest = hash(fs.readFileSync(path.join(runDir, 'plan.json')));
    const plan = readJson(path.join(runDir, 'plan.json'));
    if (plan.cap !== cap || plan.mode !== arrangement) throw new Error('冻结计划不符合阶段预算 cap=' + plan.cap + ' mode=' + plan.mode);
    const recoveries = [];
    const data = await runPlan(runDir, digest, recoveries);

    fs.mkdirSync(batch, {recursive: true});
    const runCopy = path.join(batch, 'run');
    fs.mkdirSync(runCopy, {recursive: true});
    fs.copyFileSync(path.join(runDir, 'plan.json'), path.join(runCopy, 'plan.json'));
    fs.copyFileSync(path.join(runDir, 'rng.key'), path.join(runCopy, 'rng.key'));
    fs.cpSync(path.join(runDir, 'sources'), path.join(runCopy, 'sources'), {recursive: true});
    if (recoveries.length) fs.cpSync(path.join(runDir, 'recoveries'), path.join(runCopy, 'recoveries'), {recursive: true});

    const replays = [], verifiedDir = path.join(batch, 'verified');
    fs.mkdirSync(path.join(batch, 'replays'), {recursive: true});
    fs.mkdirSync(verifiedDir, {recursive: true});
    for (const row of data.rows) {
      if (!row.result) continue;
      const raw = fs.readFileSync(path.join(runDir, row.job.id, 'replay.json'));
      const target = 'replays/' + row.job.id + '.json.gz';
      fs.writeFileSync(path.join(batch, target), zlib.gzipSync(raw, {level: 9}), {flag: 'wx'});
      fs.copyFileSync(path.join(runDir, row.job.id, 'verified.json'), path.join(verifiedDir, row.job.id + '.json'));
      replays.push({id: row.job.id, file: target, encoding: 'gzip', size: raw.length,
        sha256: hash(raw), turns: row.result.turns, winner: row.result.winner,
        reason: row.result.reason, actions_sha256: row.result.actions_sha256,
        terminal_sha256: row.result.terminal_sha256});
    }

    const games = data.rows.filter(r => r.result).map(r => ({...r.result, requested_seed: seed, size, cap}));
    const faultRows = data.rows.filter(r => !r.result);
    const faults = faultRows.map(r => ({id: r.job.id, fault: r.fault || 'missing'}));
    const fault_details = faultRows.map(r => ({id: r.job.id, fault: r.fault || 'missing', ...faultExtra(r)}));
    const report = {
      schema: 'cricket-arena/authoring-report/3',
      stage, entry, seed, size, cap, mode: arrangement,
      plan_sha256: digest,
      plan_file: 'run/plan.json',
      runtime: runtime(),
      source_sha256: candidate.sha256,
      policy_version: cfg.version,
      test_policy: cfg.__file !== path.join(root, 'bot-authoring/authoring-policy.json'),
      opponents: rows.map(({id, name, api, sha256}) => ({id, name, api, sha256})),
      games, faults, fault_details, replays, recoveries,
    };
    report.metrics = batchMetrics(games);
    const feedback = {schema: 'cricket-arena/authoring-feedback/3', stage, seed, size,
      source_sha256: candidate.sha256, ...report.metrics,
      faults: faults.length, note: '并列不计为独胜；故障不进入名次。作者自诊断不等于正式成绩。'};
    report.batchDir = batch;
    report.cached = false;
    const {batchDir, cached, ...persisted} = report;
    fs.writeFileSync(reportFile, JSON.stringify(persisted, null, 2) + '\n', {flag: 'wx'});
    fs.writeFileSync(path.join(batch, 'REPORT.md'), markdown(report) + '\n', {flag: 'wx'});
    fs.writeFileSync(path.join(batch, 'feedback.json'), JSON.stringify(feedback, null, 2) + '\n', {flag: 'wx'});
    // Holdout is logged once by ensureHoldout with the commit semantics;
    // appending here as well produced the duplicate holdout lines seen in v1.
    if (stage !== 'holdout') {
      appendJsonl(path.join(candidate.dir, 'iteration-log.jsonl'), {stage, seed, size, sha256: candidate.sha256,
        plan_sha256: digest, valid: games.length, faults: faults.length, at: new Date().toISOString()});
    }
    return report;
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

export function batchMetrics(games) {
  let points = 0, comparisons = 0, sole = 0, alive = 0, ties = 0, wins = 0, draws = 0, losses = 0;
  const seats = new Set(), seeds = new Set(), groups = new Set(), maps = new Map();
  const rosterGroup = new Map(roster().opponents.map(item => [item.id, item.group]));
  for (const game of games) {
    const seat = game.seats.indexOf('current');
    if (seat < 0) continue;
    const rank = game.ranks[seat];
    const values = game.ranks.map((other, i) => i === seat ? null : rank < other ? 1 : rank === other ? 0.5 : 0).filter(v => v !== null);
    for (const value of values) {
      points += value; comparisons++;
      if (value === 1) wins++; else if (value === 0.5) draws++; else losses++;
    }
    if (game.winner === seat) sole++;
    if (game.reason === 'turn-limit' && game.alive?.includes(seat)) alive++;
    if (new Set(game.ranks).size < game.ranks.length) ties++;
    seats.add(seat);
    const seed = game.requested_seed ?? 0;
    seeds.add(seed);
    const item = maps.get(seed) || {seed, points: 0, comparisons: 0};
    item.points += values.reduce((a, b) => a + b, 0);
    item.comparisons += values.length;
    maps.set(seed, item);
    for (const id of game.seats) if (id !== 'current') groups.add(rosterGroup.get(id) ?? id);
  }
  return {games: games.length, wins, draws, losses, points, comparisons,
    sole_wins: sole, ties_or_shared: ties, alive_at_cap: alive,
    seats: [...seats].sort(), seeds: [...seeds].sort(), groups: [...groups].sort(),
    map_rate: [...maps.values()].map(item => ({...item, rate: item.points / item.comparisons}))};
}
