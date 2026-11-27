import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {hash,writeJson,appendJsonl,policy,entryDir,readJson,tierRoster,TIERS} from './common.mjs';
import {runStage} from './batch.mjs';
import {candidates,batches} from './store.mjs';
import {summarizeRows,rateNoiseBand} from './scores.mjs';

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

function gamesPerBatch(mode) {
  if (mode === 'rotate') return 2;
  if (mode === 'all') return 24;
  throw new Error('holdout.mode 只能是 rotate 或 all');
}

// v1.0 uses an explicit size x tier matrix. Legacy test policies that do not
// carry the matrix still mean the old single midline batch shape; the expected
// game count is always derived from the policy instead of being hard-coded.
function holdoutPlan(cfg) {
  const tierPools = tierRoster();
  const matrixed = Array.isArray(cfg.sizes) && Array.isArray(cfg.tiers);
  const sizes = matrixed ? cfg.sizes.map(Number) : [18];
  const tierNames = matrixed ? cfg.tiers.slice() : ['midline'];
  for (const size of sizes) {
    if (![14, 18, 22].includes(size)) throw new Error('holdout.sizes 只能包含 14/18/22');
  }
  for (const tier of tierNames) {
    if (!TIERS.includes(tier)) throw new Error('holdout.tiers 只能是 ' + TIERS.join(' / '));
    if ((tierPools.get(tier) || []).length !== 3) throw new Error('留出档位 ' + tier + ' 缺少三名陪练');
  }
  const jobs = [];
  for (const size of sizes) {
    for (const tier of tierNames) {
      for (const opponent of tierPools.get(tier)) jobs.push({size, tier, opponents: [opponent.id]});
    }
  }
  const expected = jobs.length * gamesPerBatch(cfg.mode);
  if (cfg.games !== expected) {
    throw new Error('holdout.games=' + cfg.games + ' 与矩阵 ' + sizes.length + ' 尺寸 × ' +
      tierNames.length + ' 档 × ' + gamesPerBatch(cfg.mode) + ' 局/批 = ' + expected + ' 不一致；请只改 policy，不让工具猜');
  }
  return {jobs, sizes, tierNames, expected, matrixed};
}

function deriveSeed(candidate, cfg, used, trainingSeeds) {
  const width = cfg.poolEnd - cfg.poolStart + 1;
  if (!Number.isInteger(width) || width < 1) throw new Error('holdout 留出种子池配置无效');
  for (let i = 0; i < width; i++) {
    // The hex fragment is a number in base 16. Parsing it explicitly keeps the
    // deterministic per-candidate spread across the public diagnostic pool.
    // v1.0 salts the derivation separately so the new full-matrix holdout does
    // not collide with v1.3's single-board holdout seed choice.
    const offset = (parseInt(hash(candidate + ':duel-guided-1.0-holdout:' + i).slice(0, 8), 16) >>> 0) % width;
    const chosen = cfg.poolStart + offset;
    if (trainingSeeds.includes(chosen) || used.includes(chosen)) continue;
    return chosen;
  }
  throw new Error('公开留出池已用尽');
}

function validateReplays(reports) {
  for (const report of reports) {
    const replayRoot = report.batchDir;
    if (!replayRoot || !fs.existsSync(replayRoot)) throw new Error('留出批次目录缺失：' + replayRoot);
    for (const item of report.replays || []) {
      const raw = zlib.gunzipSync(fs.readFileSync(path.join(replayRoot, ...item.file.split('/'))));
      if (hash(raw) !== item.sha256) throw new Error('回放摘要不符：' + item.file);
    }
  }
}

function summarizeHoldout(reports, expected, faults) {
  const rows = reports.map(report => ({report}));
  const summary = summarizeRows(rows);
  return {
    ...summary,
    expected_games: expected,
    zero_faults: faults.length === 0,
    noise_band_95: summary.noise_band_95 ?? rateNoiseBand(summary.rate, summary.games),
    band_note: '95% 噪声带按 game 为独立单位作正态近似；一局内一次两两比较作为一个 game 样本。',
  };
}

function batchEvidence(reports) {
  return reports.map(report => {
    const reportFile = path.join(report.batchDir, 'report.json');
    return {
      batch: path.basename(report.batchDir),
      seed: report.seed,
      size: report.size,
      mode: report.mode,
      opponents: (report.opponents || []).map(item => item.id),
      games: (report.games || []).length,
      faults: (report.faults || []).length,
      plan_sha256: report.plan_sha256,
      report_sha256: hash(fs.readFileSync(reportFile)),
    };
  }).sort((a, b) => a.batch < b.batch ? -1 : a.batch > b.batch ? 1 : 0);
}

function storedReports(rows) {
  return rows.map(row => ({...row.report, batchDir: path.dirname(row.file)}));
}

function matrixJobKey(size, opponents) {
  return size + '|' + opponents.slice().sort().join(',');
}

function validateCommittedEvidence({old, existing, cfg, plan}) {
  if (old.matrix?.games !== cfg.games || old.matrix?.batches !== plan.jobs.length ||
      old.matrix?.mode !== cfg.mode) {
    throw new Error('留出承诺矩阵与当前 policy 不符，不能复用');
  }
  const wanted = new Set(plan.jobs.map(job => matrixJobKey(job.size, job.opponents)));
  const compatible = storedReports(existing).filter(report =>
    report.seed === old.seed && report.mode === cfg.mode && report.cap === cfg.cap &&
    wanted.has(matrixJobKey(report.size, (report.opponents || []).map(item => item.id))));
  const unique = new Set(compatible.map(report => path.basename(report.batchDir)));
  if (compatible.length !== plan.jobs.length || unique.size !== plan.jobs.length) {
    throw new Error('留出承诺存在但矩阵批次 ' + unique.size + '/' + plan.jobs.length +
      '，不能把它当作完整 ' + cfg.games + ' 局留出复用');
  }
  const games = compatible.flatMap(report => report.games || []);
  const faults = compatible.flatMap(report => report.faults || []);
  if (games.length !== cfg.games) throw new Error('留出承诺存在但有效局 ' + games.length + '/' + cfg.games + '，不能复用');
  if (faults.length || old.zero_faults !== true) throw new Error('留出承诺不是 0 故障证据，不能复用');
  const evidence = batchEvidence(compatible);
  if (old.plan_set_sha256 && old.plan_set_sha256 !== hash(evidence.map(item => item.plan_sha256).join('\n'))) {
    throw new Error('留出批次计划哈希与承诺不符');
  }
  if (old.report_set_sha256 && old.report_set_sha256 !== hash(evidence.map(item => item.report_sha256).join('\n'))) {
    throw new Error('留出批次报告哈希与承诺不符');
  }
  validateReplays(compatible);
  return {compatible, evidence, games, faults};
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
  const valid = !!commitment && !commitment.error &&
    commitment.schema === 'cricket-arena/authoring-holdout/3' &&
    commitment.source_sha256 === candidate && commitment.matrix?.games === cfg.holdout.games &&
    commitment.games === cfg.holdout.games && commitment.zero_faults === true &&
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
  const fullCfg = policy();
  const cfg = fullCfg.holdout;
  const plan = holdoutPlan(cfg);
  const existing = batches(dir, 'holdout').filter(r => r.candidate === candidate);

  const memory = path.join(dir, 'holdout-used.json');
  const used = fs.existsSync(memory) ? readJson(memory) : [];
  const trainingSeeds = fullCfg.challenge?.seeds?.list ?? [101, 202, 303];
  const seed = deriveSeed(candidate, cfg, Array.isArray(used) ? used : [], trainingSeeds);

  if (fs.existsSync(commit)) {
    const old = readJson(commit);
    if (old.source_sha256 !== candidate) throw new Error('留出承诺与候选不符');
    if (old.schema !== 'cricket-arena/authoring-holdout/3') {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      let archive = commit + '.legacy-' + stamp;
      for (let n = 2; fs.existsSync(archive); n++) archive = commit + '.legacy-' + stamp + '-' + n;
      fs.renameSync(commit, archive);
      console.error('[holdout] 检测到旧版留出承诺，已原样保留为 ' + path.basename(archive) +
        '；旧 24 局批次不混入 v1.0，下面重新跑 54 局矩阵。');
    } else {
      const checked = validateCommittedEvidence({old, existing, cfg, plan});
      console.error('[holdout] 复用有效承诺：seed ' + old.seed + '，' + checked.games.length + ' 局，得分 ' + scoreLine(checked.compatible.map(report => ({report}))));
      return {candidate, seed: old.seed, games: checked.games.length, faults: old.faults ?? 0,
        recoveries: old.recoveries ?? null, batches: checked.evidence, summary: old.summary ?? null, reused: true};
    }
  }

  const plannedKeys = new Set(plan.jobs.map(job => matrixJobKey(job.size, job.opponents)));
  const keyOfReport = report => matrixJobKey(report.size, (report.opponents || []).map(item => item.id));
  const collisions = existing.filter(row => row.report.seed === seed && plannedKeys.has(keyOfReport(row.report)) &&
    (row.report.mode !== cfg.mode || row.report.cap !== cfg.cap));
  if (collisions.length) {
    throw new Error('已有同种子同矩阵位置但排列/回合不同的未承诺留出批次（' + collisions.map(row => row.batch).join('、') +
      '）；缓存路径会冲突，请人工检查这些证据，工具不会覆盖');
  }
  const foreign = existing.filter(row => row.report.seed !== seed || row.report.mode !== cfg.mode ||
    row.report.cap !== cfg.cap || !plannedKeys.has(keyOfReport(row.report)));
  if (foreign.length) {
    console.error('[holdout] 忽略 ' + foreign.length + ' 个不属于当前 v1.0 矩阵的历史/未承诺批次（不混入本次 54 局）：' +
      foreign.map(row => row.batch).join('、'));
  }

  fs.mkdirSync(folder, {recursive: true});
  const concurrency = cfg.jobs === undefined || cfg.jobs === 'auto'
    ? Math.max(2, Math.min(6, Math.floor((os.cpus().length || 4) / 2)))
    : Number(cfg.jobs);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
    throw new Error('holdout.jobs 需要 1–16 的整数或 auto');
  }
  const workersWanted = Math.min(concurrency, plan.jobs.length);

  console.error('[holdout] seed ' + seed + '：开始 ' + cfg.games + ' 局留出复核（' +
    plan.sizes.join('/') + ' 尺寸 × ' + plan.tierNames.join('/') + ' 档 × 双席 rotate，共 ' + plan.jobs.length +
    ' 批，' + workersWanted + ' 路并行，cap ' + cfg.cap + '）；通常比串行留出更快。每 15 秒输出心跳。');
  const holdoutStarted = performance.now();
  const reports = Array(plan.jobs.length).fill(null);
  const failures = [];
  let cursor = 0, done = 0;
  const heartbeat = setInterval(() => {
    console.error('[holdout] running... ' + done + '/' + plan.jobs.length + ' 批完成，' +
      Math.floor((performance.now() - holdoutStarted) / 1000) + 's elapsed');
  }, 15000);
  heartbeat.unref?.();

  async function one(index, job) {
    const label = job.tier + '/size' + job.size;
    const report = await runStage({entry, stage: 'holdout', seed, size: job.size,
      opponents: job.opponents, sourceSha: candidate});
    reports[index] = report;
    done++;
    console.error('[holdout] ' + label + ' 完成：valid ' + report.games.length + '，faults ' + report.faults.length +
      '（' + done + '/' + plan.jobs.length + ' 批）');
  }

  async function worker() {
    while (cursor < plan.jobs.length) {
      const index = cursor++;
      try {
        await one(index, plan.jobs[index]);
      } catch (error) {
        failures.push({job: plan.jobs[index], error});
      }
    }
  }

  try {
    await Promise.all(Array.from({length: workersWanted}, worker));
  } finally {
    clearInterval(heartbeat);
  }
  if (failures.length) {
    const first = failures[0];
    throw new Error('留出批次失败：' + first.job.tier + '/size' + first.job.size + '：' + first.error.message +
      (failures.length > 1 ? '（另有 ' + (failures.length - 1) + ' 批失败）' : ''));
  }
  if (reports.some(report => !report)) throw new Error('留出并发池异常结束：存在未完成的批次');

  for (const report of reports) {
    if (report.mode !== cfg.mode || report.cap !== cfg.cap) throw new Error('留出计划与 policy 不符');
  }
  const games = reports.flatMap(report => report.games || []);
  const faults = reports.flatMap(report => report.faults || []);
  const recoveries = reports.flatMap(report => report.recoveries || []);
  console.error('[holdout] ' + plan.jobs.length + ' 批执行结束：耗时 ' + durationLine(performance.now() - holdoutStarted) +
    '，得分 ' + scoreLine(reports.map(report => ({report}))));
  if (games.length !== cfg.games) throw new Error('留出有效局 ' + games.length + '/' + cfg.games + '；故障单独记录，未删除');
  if (faults.length) throw new Error('留出含 ' + faults.length + ' 次技术故障；0 故障检查未通过，未写入承诺');
  validateReplays(reports);

  const evidence = batchEvidence(reports);
  const summary = summarizeHoldout(reports, cfg.games, faults);
  writeJson(commit, {
    schema: 'cricket-arena/authoring-holdout/3',
    candidate,
    seed,
    holdout_seed: seed,
    source_sha256: candidate,
    policy_version: fullCfg.version,
    matrix: {sizes: plan.sizes, tiers: plan.tierNames, mode: cfg.mode, batches: plan.jobs.length,
      games_per_batch: gamesPerBatch(cfg.mode), games: cfg.games},
    plan_sha256: evidence[0]?.plan_sha256 ?? null,
    plan_set_sha256: hash(evidence.map(item => item.plan_sha256).join('\n')),
    runtime: reports[0].runtime,
    report_sha256: evidence[0]?.report_sha256 ?? null,
    report_set_sha256: hash(evidence.map(item => item.report_sha256).join('\n')),
    batches: evidence,
    summary,
    games: games.length,
    faults: faults.length,
    zero_faults: faults.length === 0,
    recoveries: recoveries.length,
    at: new Date().toISOString(),
  });
  fs.writeFileSync(memory, JSON.stringify([...new Set([...(Array.isArray(used) ? used : []), seed])], null, 2));
  appendJsonl(path.join(dir, 'iteration-log.jsonl'), {stage: 'holdout', seed, sha256: candidate,
    sizes: plan.sizes, tiers: plan.tierNames, batches: plan.jobs.length,
    plan_set_sha256: hash(evidence.map(item => item.plan_sha256).join('\n')),
    valid: games.length, faults: faults.length, at: new Date().toISOString()});
  return {candidate, seed, games: games.length, batches: evidence, summary,
    faults: faults.length, recoveries: recoveries.length, reused: false};
}
