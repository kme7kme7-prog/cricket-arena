import fs from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {inspect as inspectValue} from 'node:util';
import {Worker} from 'node:worker_threads';
import {entryDir, readCandidate, hash} from './lib/common.mjs';
import {mapSeed, VARIANT} from '../engine/shared.mjs';
import {BUDGET} from '../engine/budget.mjs';
import coreRuntime from '../engine/engine/core-runtime.js';

const E = coreRuntime || globalThis.GPEngine;
if (!E) throw new Error('冻结核心 core-runtime.js 没有暴露 GPEngine');

const WORKER_SOURCE = `
const {parentPort, workerData} = require('node:worker_threads');
const vm = require('node:vm');
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function errorPayload(error) {
  return {message: String(error && error.message ? error.message : error),
    stack: error && error.stack ? String(error.stack) : null};
}
let context = null, input = null, loadView = null, callAct = null;
try {
  context = vm.createContext(Object.create(null), {codeGeneration: {strings: false, wasm: false}});
  input = new vm.Script("(() => { const cell = {__proto__: null, text: ''}; const parse = JSON.parse; Object.defineProperty(globalThis, '__ffaReadView', {value: () => { globalThis.__view = parse(cell.text); }}); return cell; })()").runInContext(context);
  loadView = new vm.Script('__ffaReadView()');
  callAct = new vm.Script('__rawAct(__view)');
  vm.runInContext('Math.random=(' + rng.toString() + ')(' + (workerData.seed >>> 0) + '); Date=undefined; console=undefined;', context);
  const wrapped = 'const module = {exports:{}}, exports = module.exports;\\n' +
    workerData.code +
    '\\nif (typeof module.exports.act !== "function") throw Error("bot.js 必须导出 act");' +
    '\\nmodule.exports.reset?.();' +
    '\\nglobalThis.__rawAct = view => module.exports.act(view);\\n';
  vm.runInContext(wrapped, context, {timeout: workerData.sourceMs});
  parentPort.postMessage({type: 'ready'});
} catch (error) {
  parentPort.postMessage({type: 'init-error', error: errorPayload(error)});
}
parentPort.on('message', msg => {
  if (!msg || msg.type !== 'act') return;
  try {
    input.text = JSON.stringify(msg.view);
    try { loadView.runInContext(context, {timeout: workerData.viewMs}); }
    finally { input.text = ''; }
    const started = performance.now();
    const action = callAct.runInContext(context, {timeout: msg.budget});
    const ms = performance.now() - started;
    if (action && typeof action.then === 'function') throw new Error('act 必须同步返回');
    parentPort.postMessage({id: msg.id, type: 'action', action, ms});
  } catch (error) {
    parentPort.postMessage({id: msg.id, type: 'error', error: errorPayload(error)});
  }
});
`;

function parseArgs(argv) {
  const args = {turns: 250, seed: 101, size: 14, games: 2, json: false};
  const explicit = {seed: false, size: false, games: false};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const raw = argv[i].slice(2);
    const key = raw.includes('=') ? raw.slice(0, raw.indexOf('=')) : raw;
    if (key in explicit) explicit[key] = true;
    if (raw.includes('=')) {
      const at = raw.indexOf('=');
      args[raw.slice(0, at)] = raw.slice(at + 1);
      continue;
    }
    if (argv[i + 1] && !argv[i + 1].startsWith('--')) args[raw] = argv[++i];
    else args[raw] = true;
  }
  args.explicit = explicit;
  const hasEntry = typeof args.entry === 'string' && args.entry.length > 0;
  const hasBot = typeof args.bot === 'string' && args.bot.length > 0;
  if (!hasEntry && !hasBot) throw new Error('需要 --entry <name> 或 --bot <path> 之一');
  if (hasEntry) entryDir(args.entry);
  for (const key of ['turns', 'seed', 'size', 'games']) args[key] = Number(args[key]);
  if (!Number.isInteger(args.turns) || args.turns < 1 || args.turns > 5000) throw new Error('--turns 必须为 1..5000 的整数');
  if (!Number.isInteger(args.seed) || args.seed < 0 || args.seed > 0xffffffff) throw new Error('--seed 必须为无符号 32 位整数');
  if (!Number.isInteger(args.size) || args.size < 8 || args.size > 26) throw new Error('--size 必须为 8..26 的整数');
  if (!Number.isInteger(args.games) || args.games < 1 || args.games > 32) throw new Error('--games 必须为 1..32 的整数');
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
  const candidate = readCandidate(args.entry);
  const text = new TextDecoder('utf-8', {fatal: true}).decode(candidate.bytes).replace(/^\uFEFF/, '');
  return {file: candidate.file, bytes: candidate.bytes, text, sha256: candidate.sha256};
}

class BotProbe {
  constructor(code, seed) {
    this.seq = 0;
    this.pending = new Map();
    this.worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {code, seed, sourceMs: BUDGET.sourceMs, viewMs: BUDGET.viewMs},
    });
    this.readyPromise = new Promise(resolve => { this.resolveReady = resolve; });
    this.worker.on('message', data => {
      if (data?.type === 'ready') {
        this.resolveReady({ok: true});
        return;
      }
      if (data?.type === 'init-error') {
        this.resolveReady({ok: false, error: data.error});
        return;
      }
      const job = this.pending.get(data?.id);
      if (!job) return;
      clearTimeout(job.timer);
      this.pending.delete(data.id);
      if (data.type === 'action') job.resolve({action: data.action, ms: data.ms});
      else job.resolve({error: data.error || {message: 'bot worker 返回未知消息', stack: null}});
    });
    this.worker.on('error', error => {
      const payload = {message: String(error.message || error), stack: error.stack ? String(error.stack) : null};
      this.resolveReady({ok: false, error: payload});
      for (const job of this.pending.values()) {
        clearTimeout(job.timer);
        job.resolve({error: payload});
      }
      this.pending.clear();
    });
    this.worker.on('exit', code => {
      if (!code) return;
      const payload = {message: 'bot worker exited with code ' + code, stack: null};
      this.resolveReady({ok: false, error: payload});
      for (const job of this.pending.values()) {
        clearTimeout(job.timer);
        job.resolve({error: payload});
      }
      this.pending.clear();
    });
  }
  init() { return this.readyPromise; }
  ask(view) {
    return new Promise(resolve => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.worker.terminate();
        resolve({error: {message: '决策超时（宿主 ' + BUDGET.turnMs + 'ms 截止）', stack: null}, timeout: true});
      }, BUDGET.turnMs);
      timer.unref?.();
      this.pending.set(id, {resolve, timer});
      try { this.worker.postMessage({type: 'act', id, view, budget: BUDGET.actMs}); }
      catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({error: {message: String(error.message || error), stack: error.stack ? String(error.stack) : null}});
      }
    });
  }
  async dispose() {
    for (const job of this.pending.values()) clearTimeout(job.timer);
    this.pending.clear();
    await this.worker.terminate();
  }
}

const rows = (flat, h, w) => Array.from({length: h}, (_, i) => flat.slice(i * w, (i + 1) * w));
function modernView(v) {
  return {
    armies: rows(v.armies, v.h, v.w), owned_cells: rows(v.owned, v.h, v.w),
    opponent_cells: rows(v.opponent, v.h, v.w), neutral_cells: rows(v.neutral, v.h, v.w),
    mountains: rows(v.mountains, v.h, v.w), fog_cells: rows(v.fog, v.h, v.w),
    structures_in_fog: rows(v.structures_in_fog, v.h, v.w), castles: rows(v.castles, v.h, v.w),
    generals: rows(v.generals, v.h, v.w), visible_cells: rows(v.visible, v.h, v.w),
    owners: rows(v.owners, v.h, v.w), player: v.player, players: v.players,
    owned_land_count: v.land, owned_army_count: v.army,
    opponent_land_count: v.enemy_land, opponent_army_count: v.enemy_army,
    timestep: v.turn, maxTurns: v.maxTurns, rules_version: v.variantVersion,
    supplied_own_cells: v.supplied ? rows(v.supplied, v.h, v.w) : undefined,
  };
}

function fmt(value) {
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  return inspectValue(value, {depth: 2, breakLength: 100});
}

function integerRangeProblem(action, index, name, min, max) {
  const value = action[index];
  if (!Number.isInteger(value)) {
    return 'action[' + index + '] (' + name + ') = ' + fmt(value) + ', expected finite integer in ' + min + '..' + max;
  }
  if (value < min || value > max) {
    return 'action[' + index + '] (' + name + ') = ' + fmt(value) + ', expected integer in ' + min + '..' + max;
  }
  return null;
}

// This intentionally mirrors the modernSource adapter in the frozen runtime.
// The adapter validates all five integer fields even for pass actions, so a
// non-canonical wait such as [1,999,0,0,0] is a protocol fault in a real match.
function protocolProblem(action, h, w) {
  if (!Array.isArray(action)) return 'raw action is ' + fmt(action) + ', expected array of length 5';
  if (action.length !== 5) return 'action length = ' + action.length + ', expected array of length 5';
  if (!Number.isInteger(action[0]) || ![0, 1].includes(action[0])) {
    return 'action[0] (pass) = ' + fmt(action[0]) + ', expected integer 0 or 1';
  }
  return integerRangeProblem(action, 1, 'row', 0, h - 1) ||
    integerRangeProblem(action, 2, 'col', 0, w - 1) ||
    integerRangeProblem(action, 3, 'direction', 0, 3) ||
    (!Number.isInteger(action[4]) || ![0, 1].includes(action[4])
      ? 'action[4] (split) = ' + fmt(action[4]) + ', expected integer 0 or 1'
      : null);
}

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
function noopProblem(state, seat, action) {
  const [, r, c, d] = action;
  const src = r * state.W + c;
  if (state.owner[src] !== seat) {
    return {category: 'not-owned-source',
      message: 'source (' + r + ',' + c + ') is not owned by seat ' + seat + '; engine ignores this move'};
  }
  if (state.army[src] <= 1) {
    return {category: 'source-army-too-small',
      message: 'source (' + r + ',' + c + ') army = ' + state.army[src] + ', expected > 1; engine ignores this move'};
  }
  const tr = r + DIRS[d][0], tc = c + DIRS[d][1];
  if (tr < 0 || tr >= state.H || tc < 0 || tc >= state.W) {
    return {category: 'target-out-of-board',
      message: 'target (' + tr + ',' + tc + ') is outside the board; engine treats this move as a no-op'};
  }
  if (state.owner[tr * state.W + tc] === -2) {
    return {category: 'target-mountain',
      message: 'target (' + tr + ',' + tc + ') is a mountain; engine ignores this move'};
  }
  return null;
}

function generalPositions(state) {
  const positions = [];
  for (let seat = 0; seat < state.N; seat++) {
    const index = Array.prototype.findIndex.call(state.owner, owner => owner === seat);
    positions.push(index >= 0 ? {row: Math.floor(index / state.W), col: index % state.W} : null);
  }
  return positions;
}

function visibleSummary(view) {
  const counts = {'-3': 0, '-2': 0, '-1': 0, '0': 0, '1': 0, '2': 0, '3': 0};
  let visible = 0;
  for (let r = 0; r < view.owners.length; r++) {
    for (let c = 0; c < view.owners[r].length; c++) {
      if (!view.visible_cells[r][c]) continue;
      visible++;
      counts[String(view.owners[r][c])] = (counts[String(view.owners[r][c])] || 0) + 1;
    }
  }
  return {visible_cells: visible, owner_counts: counts,
    owned_land_count: view.owned_land_count, owned_army_count: view.owned_army_count,
    opponent_land_count: view.opponent_land_count, opponent_army_count: view.opponent_army_count};
}

function probeFailure(info) {
  const error = new Error(info.message);
  error.probe = info;
  return error;
}

function addWarning(stats, warning) {
  stats.noopMoves++;
  const key = warning.category;
  stats.warningCounts[key] = (stats.warningCounts[key] || 0) + 1;
  if (stats.warningExamples.length < 8) stats.warningExamples.push(warning);
}

function makeStats() {
  return {calls: 0, passes: 0, executableMoves: 0, noopMoves: 0, splitMoves: 0,
    turnsRun: 0, timings: [], warningCounts: {}, warningExamples: []};
}

function gamePlans(args) {
  const customized = args.explicit.seed || args.explicit.size || args.explicit.games;
  if (!customized) return [{seed: 101, size: 14}, {seed: 202, size: 18}];
  return Array.from({length: args.games}, (_, index) => ({seed: (args.seed + index) >>> 0, size: args.size}));
}

async function runGame(code, args, gameIndex, stats, plan) {
  const requestedSeed = plan.seed >>> 0;
  const size = plan.size;
  const terrainSeed = mapSeed(requestedSeed, size);
  const state = E.createGame({n: 2, size, seed: terrainSeed, maxTurns: args.turns});
  const generals = generalPositions(state);
  const probes = [];
  for (let seat = 0; seat < 2; seat++) {
    probes.push(new BotProbe(code, (terrainSeed ^ Math.imul(seat + 1, 0x9e3779b9)) >>> 0));
  }
  try {
    const ready = await Promise.all(probes.map(probe => probe.init()));
    const bad = ready.findIndex(item => !item.ok);
    if (bad >= 0) {
      const view = modernView(E.viewFor(state, bad));
      throw probeFailure({phase: 'init', game: gameIndex + 1, seed: requestedSeed, size,
        turn: 1, seat: bad, rawAction: null, message: 'bot initialization failed: ' + ready[bad].error.message,
        stack: ready[bad].error.stack, state, view, generals});
    }

    while (!state.done) {
      const views = [0, 1].map(seat => modernView(E.viewFor(state, seat)));
      const responses = await Promise.all([0, 1].map(seat =>
        state.eliminated[seat] ? null : probes[seat].ask(views[seat])));
      const actions = [null, null];
      for (let seat = 0; seat < 2; seat++) {
        if (state.eliminated[seat]) continue;
        const response = responses[seat];
        const base = {phase: 'act', game: gameIndex + 1, seed: requestedSeed, size,
          turn: state.time + 1, seat, state, view: views[seat], generals};
        if (response.error) {
          throw probeFailure({...base, rawAction: null, message: 'bot act() threw or timed out: ' + response.error.message,
            stack: response.error.stack});
        }
        const action = response.action;
        stats.calls++;
        if (Number.isFinite(response.ms)) stats.timings.push(response.ms);
        const invalid = protocolProblem(action, state.H, state.W);
        if (invalid) throw probeFailure({...base, rawAction: action, message: invalid, stack: null});
        if (action[0] === 1) {
          stats.passes++;
          continue;
        }
        actions[seat] = [action[1], action[2], action[3], Boolean(action[4])];
        const noop = noopProblem(state, seat, action);
        if (noop) {
          addWarning(stats, {...noop, game: gameIndex + 1, turn: state.time + 1, seat, action: [...action]});
        } else {
          stats.executableMoves++;
          if (action[4] === 1) stats.splitMoves++;
        }
      }
      E.tick(state, actions);
      stats.turnsRun++;
    }
    return {game: gameIndex + 1, seed: requestedSeed, size, terrainSeed, turns: state.time,
      winner: state.winner, reason: state.reason};
  } finally {
    await Promise.all(probes.map(probe => probe.dispose()));
  }
}

function jsonSafe(value, depth = 0) {
  if (value === null || typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
  if (value === undefined) return {type: 'undefined'};
  if (typeof value === 'bigint') return {type: 'bigint', text: String(value)};
  if (typeof value === 'function') return {type: 'function', text: String(value).slice(0, 160)};
  if (depth > 5) return {type: 'truncated'};
  if (Array.isArray(value)) return value.map(item => jsonSafe(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = jsonSafe(item, depth + 1);
    return out;
  }
  return String(value);
}

function percentile95(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)];
}

function summarize(stats, games) {
  const totalMs = stats.timings.reduce((a, b) => a + b, 0);
  return {
    games: games.length,
    turns_run: stats.turnsRun,
    calls: stats.calls,
    valid_action_rate: stats.calls ? 1 : null,
    pass_rate: stats.calls ? stats.passes / stats.calls : null,
    effective_move_rate: stats.calls ? stats.executableMoves / stats.calls : null,
    noop_move_rate: stats.calls ? stats.noopMoves / stats.calls : null,
    split_rate: stats.executableMoves ? stats.splitMoves / stats.executableMoves : null,
    timing_ms: {
      avg: stats.timings.length ? totalMs / stats.timings.length : null,
      p95: percentile95(stats.timings),
      max: stats.timings.length ? Math.max(...stats.timings) : null,
    },
    warning_counts: stats.warningCounts,
    warning_examples: stats.warningExamples,
    metric_notes: {
      effective_move_rate: '实际改变棋盘的有效走步占比；被引擎忽略的空走不计入分子',
      noop_move_rate: '协议合法但被引擎忽略的走步占比（非己方源头、兵力不足、出界或撞山）',
      split_rate: '有效走步中 split=1（派出一半）的占比',
    },
    game_results: games,
  };
}

function legacyViewWarning(code) {
  if (/\b(?:v|view|obs|observation)\.(?:w|h)\b/.test(code) || /\.armies\s*\[\s*[a-zA-Z_$]\w*\s*\*\s*[a-zA-Z_$]\w*\s*\+/.test(code)) {
    return '检测到源码访问了类似旧协议一维视图的写法（如 v.w/v.h 或 armies[r*w+c]）；现代参赛视图全部是二维数组（H=armies.length, W=armies[0].length, armies[r][c]），请核对 engine/API.md。';
  }
  return null;
}

function assessmentWarnings(summary, code = '') {
  const warnings = [];
  const legacyWarn = legacyViewWarning(code);
  if (legacyWarn) warnings.push(legacyWarn);
  const rate = summary.effective_move_rate;
  if (rate !== null && rate > 0 && rate < 0.30) {
    warnings.push('有效走步率仅 ' + pct(rate) + '，低于 30%；请检查是否大量空走、撞山、出兵不足或误读观察视图。');
  }
  const max = summary.timing_ms.max, p95 = summary.timing_ms.p95;
  if ((max !== null && max > 100) || (p95 !== null && p95 > 50)) {
    warnings.push('act 单线程耗时偏高（p95 ' + ms(p95) + '，max ' + ms(max) + '）。evaluate --jobs 并行时 500ms 仍是 wall-time，CPU 竞争会放大尾延迟；本检查建议 max < 100ms，理想 < 50ms。');
  }
  return warnings;
}

const ZERO_MOVE_PROBLEM = '有效走步率为 0%：bot 有 act 调用但没有一步实际改变棋盘。常见原因是误按内置旧陪练的一维平铺视图读取 v.w/v.h，而现代参赛视图是二维数组 armies[r][c]；也可能是全程空过、来源非己、兵力不足、出界或撞山。';

const pct = value => value === null || value === undefined ? '-' : (value * 100).toFixed(1) + '%';
const ms = value => value === null || value === undefined ? '-' : value.toFixed(2) + 'ms';

function printResult(summary, result, problem = null) {
  console.log(result + ' check-bot');
  if (problem) console.log('*** FAIL 原因：' + problem);
  console.log('games: ' + summary.games + '，turns run: ' + summary.turns_run + '，act calls: ' + summary.calls);
  console.log('valid action rate: ' + pct(summary.valid_action_rate) +
    '，effective move rate（实际改变棋盘的有效走步占比）: ' + pct(summary.effective_move_rate) +
    '，noop move rate（协议合法但被引擎忽略）: ' + pct(summary.noop_move_rate) +
    '，split rate（有效走步中 split=1 占比）: ' + pct(summary.split_rate));
  console.log('game results: ' + summary.game_results.map(game =>
    '#' + game.game + ' seed ' + game.seed + ' size ' + game.size + ' turns ' + game.turns).join('；'));
  console.log('act timing avg/p95/max: ' + ms(summary.timing_ms.avg) + ' / ' +
    ms(summary.timing_ms.p95) + ' / ' + ms(summary.timing_ms.max));
  for (const warning of summary.warnings || []) console.log('*** 警告：' + warning);
  const warnings = Object.entries(summary.warning_counts);
  if (warnings.length) {
    console.log('noop warnings: ' + warnings.map(([key, count]) => key + '=' + count).join(', '));
  }
}

function generalLine(probe) {
  const general = probe.generals?.[probe.seat];
  if (!general) return 'general: unknown';
  const index = general.row * probe.state.W + general.col;
  return 'general: initial=(' + general.row + ',' + general.col + '), owner=' + probe.state.owner[index] +
    ', army=' + probe.state.army[index] + ', eliminated=' + !!probe.state.eliminated[probe.seat];
}

function printFailure(probe) {
  console.log('FAIL check-bot');
  console.log('game: ' + probe.game + ' seed ' + probe.seed + ' size ' + probe.size);
  console.log('turn: ' + probe.turn);
  console.log('seat: ' + probe.seat);
  console.log('raw_action: ' + inspectValue(probe.rawAction, {depth: 5, breakLength: 160}));
  console.log('problem: ' + probe.message);
  if (probe.stack) console.log('exception_stack:\n' + probe.stack);
  console.log(generalLine(probe));
  console.log('visible summary: ' + JSON.stringify(visibleSummary(probe.view)));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const bot = loadBot(args);
  const stats = makeStats();
  const games = [];
  const started = performance.now();
  const plans = gamePlans(args);
  try {
    for (let game = 0; game < plans.length; game++) {
      games.push(await runGame(bot.text, args, game, stats, plans[game]));
    }
  } catch (error) {
    if (!error.probe) throw error;
    const probe = error.probe;
    if (args.json) {
      console.log(JSON.stringify({result: 'FAIL', check: 'check-bot', entry: args.entry, bot: bot.file,
        bot_sha256: bot.sha256, variant: VARIANT, game: probe.game, seed: probe.seed, size: probe.size,
        turn: probe.turn, seat: probe.seat, raw_action: jsonSafe(probe.rawAction),
        raw_action_text: inspectValue(probe.rawAction, {depth: 5, breakLength: 160}),
        problem: probe.message, exception_stack: probe.stack,
        general: probe.generals?.[probe.seat] || null, visible: visibleSummary(probe.view)}, null, 2));
    } else {
      printFailure(probe);
    }
    process.exitCode = 1;
    return;
  }
  const summary = summarize(stats, games);
  summary.elapsed_ms = performance.now() - started;
  summary.warnings = assessmentWarnings(summary, bot.text);
  const zeroEffectiveMoves = stats.calls > 0 && summary.effective_move_rate === 0;
  const result = zeroEffectiveMoves ? 'FAIL' : 'PASS';
  const problem = zeroEffectiveMoves ? ZERO_MOVE_PROBLEM : null;
  if (args.json) {
    console.log(JSON.stringify({result, check: 'check-bot', entry: args.entry, bot: bot.file,
      bot_sha256: bot.sha256, variant: VARIANT, problem, ...summary}, null, 2));
  } else {
    printResult(summary, result, problem);
  }
  if (zeroEffectiveMoves) process.exitCode = 1;
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
