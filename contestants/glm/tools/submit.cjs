'use strict';
// 交卷门槛：不允许「随便打打就交」。
//
// 为什么需要这个东西
// ------------------
// 旧工作区的提示词只是「建议至少覆盖 6 个种子」。没有任何硬检查，
// 所以 AI 写一版、跑两三次、看着差不多就交卷了。这不是态度问题，
// 是**目标函数里没有「努力」这一项**。
//
// 但要小心另一个极端：硬卡时间会让慢模型吃亏（有些模型输出本身就慢），
// 硬卡轮数会让 AI 在噪声里空转。所以这里卡两件事：
//
//   1. 打够了没有    —— 场次、种子、对手档位的下限
//   2. 尽力了没有    —— 评分是否已经进入噪声带、连续多次无实质提升
//
// 达标才允许交卷。第二条也让「真的没招了」成为一个可以被接受的终点，
// 而不是逼着 AI 无限内耗。
//
// 用法
// ----
//   node tools/submit.mjs              检查并交卷
//   node tools/submit.cjs --check      只检查，不写文件
//   node tools/submit.mjs --explain    逐条说明还差什么

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const POLICY_FILE = path.join(ROOT, 'bot-authoring', 'authoring-policy.json');

// 默认政策。工作区里如果有 authoring-policy.json 就用它覆盖。
const DEFAULT_POLICY = {
  // 挑战批的最低场次。9 个陪练 x 3 个种子 x 换边 2 = 54。
  minChallengeGames: 54,
  // 至少要换过几个不同的陪练。只打一个对手不算练过。
  minOpponents: 6,
  // 至少用过几个不同种子。防止背一张地图。
  minSeeds: 3,
  // 连续多少次迭代仍停留在噪声带内，才允许声称「无法提升」。
  plateauRounds: 8,
  // 置信水平。胜率是二项分布，54 局的标准误差约 ±7%。
  confidence: 0.95,
};

function loadPolicy() {
  if (!fs.existsSync(POLICY_FILE)) return {...DEFAULT_POLICY};
  try {
    const raw = JSON.parse(fs.readFileSync(POLICY_FILE, 'utf8'));
    return {...DEFAULT_POLICY, ...raw};
  } catch {
    return {...DEFAULT_POLICY};
  }
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ---- 读练习记录 ----------------------------------------------------------

// 练习记录在 .practice/<套题指纹>/<稿件哈希>.json。
// 只看当前 bot.js 的哈希——旧版本的记录不能拿来充数。
function loadRuns(botSha) {
  const base = path.join(ROOT, '.practice');
  if (!fs.existsSync(base)) return [];
  const runs = [];
  for (const suite of fs.readdirSync(base)) {
    const dir = path.join(base, suite);
    if (!fs.statSync(dir).isDirectory()) continue;
    const file = path.join(dir, botSha + '.json');
    if (!fs.existsSync(file)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      runs.push({suite, ...data});
    } catch {
      /* 坏记录跳过，不假装它不存在也不假装它有效 */
    }
  }
  return runs;
}

// ---- 统计 ----------------------------------------------------------------

function summarise(runs) {
  // 同一局可能出现在多份记录里（同套题重跑），按 seed+opponent+seat 去重。
  const seen = new Map();
  for (const run of runs) {
    for (const game of run.games || []) {
      const key = [game.seed, game.opponent, game.seat].join('|');
      if (!seen.has(key)) seen.set(key, {...game, stage: run.stage || 'practice'});
    }
  }
  const games = [...seen.values()];

  const opponents = new Set();
  const seeds = new Set();
  let wins = 0;
  let draws = 0;
  let losses = 0;
  let faults = 0;

  for (const game of games) {
    if (game.opponent) opponents.add(game.opponent);
    if (game.seed !== undefined) seeds.add(String(game.seed));
    if (game.outcome === 'win') wins++;
    else if (game.outcome === 'draw') draws++;
    else if (game.outcome === 'loss') losses++;
    if (game.fault) faults++;
  }

  return {games, total: games.length, wins, draws, losses, faults,
    opponents: opponents.size, seeds: seeds.size,
    winRate: games.length ? wins / games.length : 0};
}

// 二项分布的正态近似置信区间。样本太小时返回很宽的区间，这是诚实的：
// 18 局的胜率本来就没什么说服力。
function wilsonInterval(wins, total, z = 1.96) {
  if (!total) return [0, 1];
  const p = wins / total;
  const denom = 1 + (z * z) / total;
  const centre = p + (z * z) / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total));
  return [
    Math.max(0, (centre - spread) / denom),
    Math.min(1, (centre + spread) / denom),
  ];
}

// 判断最近几批之间是否还有「实质提升」。
// 实质 = 胜率区间和之前不重叠，或者提升幅度超过噪声宽度。
function detectPlateau(runs, policy) {
  if (runs.length < 2) {
    return {plateau: false, rounds: 0, needed: policy.plateauRounds, note: '只有一份记录'};
  }

  // 按完成时间排序，每份记录算一个「迭代」。
  const ordered = [...runs].sort((a, b) =>
    String(a.completedAt || '').localeCompare(String(b.completedAt || '')));

  const points = ordered.map((run) => {
    const summary = summarise([run]);
    return summary;
  }).filter((s) => s.total > 0);

  if (points.length < 2) {
    return {plateau: false, rounds: 0, needed: policy.plateauRounds, note: '有效记录不足'};
  }

  // 从后往前找：最近这批相对「历史最好」有没有提升。
  let bestSoFar = 0;
  let plateauRounds = 0;
  const series = [];
  for (let i = 0; i < points.length; i++) {
    const s = points[i];
    const [lo] = wilsonInterval(s.wins, s.total);
    series.push({i, winRate: Number(s.winRate.toFixed(3)), lo: Number(lo.toFixed(3))});
    if (s.winRate > bestSoFar + 0.02) {
      bestSoFar = s.winRate;
      plateauRounds = 0;
    } else {
      plateauRounds++;
    }
  }

  return {
    plateau: plateauRounds >= policy.plateauRounds,
    rounds: plateauRounds,
    needed: policy.plateauRounds,
    series,
  };
}

// ---- 判定 ----------------------------------------------------------------

function evaluate({botSha, policy}) {
  const runs = loadRuns(botSha);
  const summary = summarise(runs);
  const plateau = detectPlateau(runs, policy);
  const [lo, hi] = wilsonInterval(summary.wins, summary.total);

  const checks = [];
  const add = (name, pass, detail) => checks.push({name, pass, detail});

  add('场次',
    summary.total >= policy.minChallengeGames,
    `已打 ${summary.total} 局，要求 ${policy.minChallengeGames} 局`);

  add('对手',
    summary.opponents >= policy.minOpponents,
    `已对 ${summary.opponents} 位陪练，要求 ${policy.minOpponents} 位`);

  add('种子',
    summary.seeds >= policy.minSeeds,
    `已用 ${summary.seeds} 个种子，要求 ${policy.minSeeds} 个`);

  // 两条路径至少通一条：要么场次够，要么已经进入平台期。
  const volumeOk = checks.every((c) => c.pass);
  const effortOk = plateau.plateau;
  add('尽力',
    volumeOk || effortOk,
    plateau.plateau
      ? `连续 ${plateau.rounds} 次迭代没有实质提升（阈值 ${plateau.needed}），视为已尽力`
      : volumeOk
        ? '场次已达标'
        : `还差 ${Math.max(0, plateau.needed - plateau.rounds)} 次无提升迭代才能声称走到尽头`);

  const passed = volumeOk || effortOk;

  return {
    botSha,
    passed,
    runs: runs.length,
    summary: {
      total: summary.total,
      wins: summary.wins,
      draws: summary.draws,
      losses: summary.losses,
      faults: summary.faults,
      winRate: Number(summary.winRate.toFixed(4)),
      interval: [Number(lo.toFixed(3)), Number(hi.toFixed(3))],
      opponents: summary.opponents,
      seeds: summary.seeds,
    },
    plateau: {reached: plateau.plateau, rounds: plateau.rounds, needed: plateau.needed},
    checks,
    policy,
  };
}

// ---- CLI ----------------------------------------------------------------

function print(result) {
  const s = result.summary;
  console.log('');
  console.log(`  稿件 ${result.botSha.slice(0, 16)}…`);
  console.log(`  记录 ${result.runs} 份`);
  console.log('');
  console.log(`  已打 ${s.total} 局：${s.wins} 胜 ${s.draws} 平 ${s.losses} 负`
    + (s.faults ? `，${s.faults} 局故障` : '，无故障'));
  console.log(`  胜率 ${(s.winRate * 100).toFixed(1)}%`
    + `（95% 区间 ${(s.interval[0] * 100).toFixed(1)}% – ${(s.interval[1] * 100).toFixed(1)}%）`);
  console.log('');
  for (const check of result.checks) {
    console.log(`  ${check.pass ? '✓' : '✗'} ${check.name.padEnd(4)} ${check.detail}`);
  }
  console.log('');
  if (result.passed) {
    console.log('  可以交卷。');
  } else {
    const missing = result.checks.filter((c) => !c.pass);
    console.log('  还不能交卷：');
    for (const check of missing) {
      console.log(`    · ${check.name}：${check.detail}`);
    }
    console.log('');
    console.log('  继续练。打满场次，或者真的把所有思路试完之后再交。');
    console.log('  想确认还差多少：node tools/submit.cjs --check');
  }
  console.log('');
}

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');

  const botFile = path.join(ROOT, 'bot.js');
  if (!fs.existsSync(botFile)) {
    console.error('  找不到 bot.js');
    process.exitCode = 1;
    return;
  }
  const botSha = sha256(fs.readFileSync(botFile));
  const policy = loadPolicy();
  const result = evaluate({botSha, policy});

  print(result);

  if (!result.passed) {
    process.exitCode = 1;
    return;
  }
  if (checkOnly) return;

  // 写交卷记录。只是记录，不上传——这个项目没有上传端点。
  const outDir = path.join(ROOT, 'submissions');
  fs.mkdirSync(outDir, {recursive: true});
  const outFile = path.join(outDir, botSha.slice(0, 16) + '.json');
  fs.writeFileSync(outFile, JSON.stringify({...result, submittedAt: new Date().toISOString()}, null, 2) + '\n');
  console.log(`  已记录交卷：${path.relative(ROOT, outFile)}`);
  console.log('  把这份记录连同 bot.js 一起交给主持人。');
  console.log('');
}

if (require.main === module) main();

module.exports = {evaluate, loadPolicy, loadRuns, summarise, wilsonInterval, detectPlateau};
