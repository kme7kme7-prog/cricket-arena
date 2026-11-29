import fs from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import * as D from '../engine/driver.mjs';
import {BUDGET} from '../engine/budget.mjs';
import {entryDir, readCandidate, hash, tierRoster, opponentBytes} from './lib/common.mjs';

function parseArgs(argv) {
  const args = {seed: 101, map: D.MAPS[0], cap: D.VARIANT.includes('maze') ? 4 : 180, json: false};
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
  if (args.size && !args.map) args.map = args.size;
  if (!args.entry && !args.bot) throw new Error('用法: node tools/check-bot.mjs --entry <作品> [--map ' + D.MAPS.join('|') + '] [--seed 101] [--cap N] [--json]');
  if (args.entry) entryDir(args.entry);
  args.seed = Number(args.seed);
  args.cap = Number(args.cap);
  args.map = String(args.map);
  if (!D.MAPS.includes(args.map)) throw new Error('--map 必须是 ' + D.MAPS.join('/'));
  if (!Number.isInteger(args.seed) || args.seed < 0) throw new Error('--seed 须为非负整数');
  if (!Number.isInteger(args.cap) || args.cap < 1 || args.cap > BUDGET.maxTurns) throw new Error('--cap 越界');
  args.json = !!args.json;
  return args;
}

function loadBot(args) {
  if (args.bot) {
    const file = path.resolve(args.bot);
    const bytes = fs.readFileSync(file);
    if (!bytes.length || bytes.length > 65536) throw new Error('bot.js 须为 1–65536 UTF-8 字节');
    const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes).replace(/^\uFEFF/, '');
    return {file, bytes, text, sha256: hash(bytes)};
  }
  const c = readCandidate(args.entry);
  const text = new TextDecoder('utf-8', {fatal: true}).decode(c.bytes).replace(/^\uFEFF/, '');
  return {file: c.file, bytes: c.bytes, text, sha256: c.sha256};
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const bot = loadBot(args);
  const checked = D.checkSource(bot.text);
  if (!checked.ok) {
    const payload = {result: 'FAIL', check: 'check-bot', variant: D.VARIANT, phase: 'static', problem: checked.error};
    if (args.json) console.log(JSON.stringify(payload, null, 2));
    else console.log('FAIL check-bot\n*** 静态检查未通过：' + checked.error);
    process.exitCode = 1;
    return;
  }

  const rookie = tierRoster().get('rookie');
  const oppCount = D.SEATS - 1;
  const oppEntries = rookie.slice(0, oppCount).map(op => ({
    id: op.id, name: op.name, sha256: op.sha256,
    code: new TextDecoder('utf-8', {fatal: true}).decode(opponentBytes(op)),
  }));
  const seats = [{id: 'current', name: args.entry || 'probe', sha256: bot.sha256, code: bot.text}, ...oppEntries];
  const terrain = D.mapSeed(args.seed, args.map);
  const job = {id: 'probe', map: {requested: args.seed, terrain, size: args.map}, seats: seats.map(s => s.id)};
  const seeds = seats.map((_, i) => (terrain ^ Math.imul(i + 1, 0x9e3779b9)) >>> 0);

  const started = performance.now();
  let replay;
  try {
    replay = await D.playJob({job, seats, seeds, cap: args.cap, budget: BUDGET});
    D.verifyReplay(replay);
  } catch (error) {
    const payload = {result: 'FAIL', check: 'check-bot', variant: D.VARIANT, phase: 'runtime', problem: error.message};
    if (args.json) console.log(JSON.stringify(payload, null, 2));
    else console.log('FAIL check-bot\n*** 运行检查未通过：' + error.message);
    process.exitCode = 1;
    return;
  }
  const elapsed = performance.now() - started;
  const fp = D.fingerprint(replay, 0);
  const warnings = [];
  const staticInactive = (fp.moveRate === 0 && fp.fireRate === 0) || (fp.calls !== undefined && fp.calls === 0);
  const maxMs = replay.meta?.botStats?.[0]?.maxMs ?? null;
  const avgMs = replay.meta?.botStats?.[0]?.avgMs ?? null;
  if (maxMs !== null && maxMs > 25) {
    warnings.push('单步 maxMs=' + maxMs + 'ms 偏高（单步预算 50ms，并行评测下建议控制在 20ms 内）。');
  }
  if (fp.selfDeaths > 0) warnings.push('试跑中出现自爆 ' + fp.selfDeaths + ' 次，建议检查炮口反弹安全距离。');
  if (fp.moveRate !== undefined && fp.moveRate < 0.15 && !staticInactive) warnings.push('移动率偏低（' + (fp.moveRate * 100).toFixed(1) + '%），请确认没有卡墙或读错字段。');

  const result = staticInactive ? 'FAIL' : 'PASS';
  const problem = staticInactive ? 'bot 在试跑中既没有有效移动也没有有效开火（全程静默），请检查接口/字段名是否与 engine/API.md 一致。' : null;
  const summary = {
    result, check: 'check-bot', variant: D.VARIANT, entry: args.entry || null, bot_sha256: bot.sha256,
    map: args.map, seed: args.seed, cap: args.cap, turns: replay.meta.turns,
    winner: replay.meta.winner, ranks: replay.meta.ranks, elapsed_ms: +elapsed.toFixed(1),
    avg_ms: avgMs, max_ms: maxMs, fingerprint: fp, warnings, problem,
  };
  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(result + ' check-bot (' + D.VARIANT + ')');
    if (D.VARIANT.includes('maze') && args.cap < 7) console.log('提示：可用 --cap 7 检查完整 7 回合道具与长局耗时。');
    if (problem) console.log('*** FAIL 原因：' + problem);
    console.log('map ' + args.map + ' seed ' + args.seed + ' turns ' + replay.meta.turns + ' ranks ' + JSON.stringify(replay.meta.ranks) + ' (' + elapsed.toFixed(0) + 'ms)');
    if (avgMs !== null || maxMs !== null) {
      console.log('timing: avg ' + avgMs + 'ms · max ' + maxMs + 'ms (budget ' + BUDGET.actMs + 'ms)');
    }
    console.log('fingerprint: ' + JSON.stringify(fp));
    for (const w of warnings) console.log('*** 警告：' + w);
  }
  if (staticInactive) process.exitCode = 1;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
