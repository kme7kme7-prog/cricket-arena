// 直接在 Match Worker 线程内同步执行六条赛道。
//
// 这里刻意不使用 vm.createContext，也不按席位再开 Worker：可信参赛代码在同一
// worker 内以 new Function 编译，按 sha256 缓存工厂；每局、每席调用工厂生成
// 全新闭包，避免模块级记忆串局。父级 fast-pool 用整条 worker 的硬看门狗兜底。
//
// 信任边界必须说清楚：这是 trusted-bot fast runner + timeout watchdog，不是抵御
// 恶意/不可信代码的安全沙箱。token 检查与参数遮蔽只是防误用和减少意外全局访问；
// 一旦允许公众上传任意代码，就必须换成真正的进程/容器/VM 隔离。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const {duelMapForSeed, generateFallbackGrid} = require('./duel-map-gen.cjs');
const {DeltaFrameEncoder} = require('./delta-frames.cjs');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINES = path.join(HERE, '..', 'engines');
const sha256 = (text) => crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');

const DUEL_DIR = path.join(ENGINES, 'duel');
const FFA_DIR = path.join(ENGINES, 'ffa');
const TANKS_DIR = path.join(ENGINES, 'tanks');
const MAZE_DIR = path.join(ENGINES, 'maze');

const TANK_MAX_STORED_FRAMES = 1200;
const MAX_FAULTS = 5;

// ---------------------------------------------------------------- bot compile

const ILLEGAL = ['require', 'process', 'globalThis', 'global', 'Buffer', 'module',
  'fetch', 'setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'console'];
const silentConsole = Object.freeze({log() {}, error() {}, warn() {}, info() {}, debug() {}, trace() {}});

const FACTORY_CACHE_LIMIT = 256;
const factoryCache = new Map(); // kind:sha256 -> compiled factory function，LRU，最多 256 份

function cachedFactory(key) {
  if (!factoryCache.has(key)) return null;
  const factory = factoryCache.get(key);
  factoryCache.delete(key);
  factoryCache.set(key, factory);
  return factory;
}

function rememberFactory(key, factory) {
  if (factoryCache.has(key)) factoryCache.delete(key);
  factoryCache.set(key, factory);
  while (factoryCache.size > FACTORY_CACHE_LIMIT) {
    const oldest = factoryCache.keys().next().value;
    factoryCache.delete(oldest);
  }
}

function checkedSource(source, kind) {
  if (!source || typeof source.code !== 'string' || !source.code.trim()) {
    throw new Error((source && (source.name || source.id) ? String(source.name || source.id) : kind) + ' 源码为空');
  }
  if (source.sha256 && /^[a-f0-9]{64}$/i.test(source.sha256)) {
    const actual = sha256(source.code);
    if (actual !== String(source.sha256).toLowerCase()) {
      throw new Error((source.name || source.id || kind) + ' 源码 sha256 不匹配');
    }
  }
  return source.sha256 && /^[a-f0-9]{64}$/i.test(source.sha256) ? String(source.sha256).toLowerCase() : sha256(source.code);
}

function compileCommonJsFactory(kind, code, tail) {
  const body = [
    '"use strict";',
    'var module = {exports: {}};',
    'var exports = module.exports;',
    code,
    '\n;' + tail,
  ].join('\n');
  try {
    return new Function(...ILLEGAL, body);
  } catch (error) {
    throw new Error(kind + '编译失败：' + String((error && error.message) || error));
  }
}

function commonJsTail(label) {
  return `return (() => {
    let api = null;
    if (module.exports && typeof module.exports.act === 'function') api = module.exports;
    else if (typeof module.exports === 'function') api = {act: module.exports, reset: undefined};
    else if (typeof act === 'function') api = {act, reset: typeof reset === 'function' ? reset : undefined};
    if (!api || typeof api.act !== 'function') throw new Error(${JSON.stringify(label)} + '必须导出 act(observation)');
    return {act: api.act, reset: typeof api.reset === 'function' ? api.reset : undefined, api};
  })();`;
}

function generalFactory(key, code) {
  const cacheKey = 'generals:' + key;
  const cached = cachedFactory(cacheKey);
  if (cached) return cached;
  const factory = compileCommonJsFactory('将军棋 bot ', code, commonJsTail('bot '));
  rememberFactory(cacheKey, factory);
  return factory;
}

function tankFactory(key, code) {
  const cacheKey = 'tank:' + key;
  const cached = cachedFactory(cacheKey);
  if (cached) return cached;
  const tail = `return {
    decide: typeof decide === 'function' ? decide
      : (module.exports && typeof module.exports.decide === 'function' ? module.exports.decide : null),
    reset: typeof reset === 'function' ? reset : null,
    api: module.exports
  };`;
  const factory = compileCommonJsFactory('坦克 bot ', code, tail);
  rememberFactory(cacheKey, factory);
  return factory;
}

function transformMazeModule(code) {
  if (!/\bexport\s+(?:async\s+)?(?:function|const|let|var|default|\{)/.test(code)) return code;
  if (/^\s*import\s/m.test(code)) {
    throw new Error('迷宫 bot 依赖外部 import，便携节点只执行自包含源码');
  }
  let out = code;
  out = out.replace(/^\s*export\s+async\s+function\s+/gm, 'async function ');
  out = out.replace(/^\s*export\s+function\s+/gm, 'function ');
  out = out.replace(/^\s*export\s+default\s+function\s+act\s*\(/gm, 'function act(');
  out = out.replace(/^\s*export\s+default\s+function\s*/gm, 'function act');
  out = out.replace(/^\s*export\s+(const|let|var)\s+/gm, '$1 ');
  out = out.replace(/^\s*export\s*\{[^}]*\}\s*;?\s*$/gm, '');
  return out;
}

function mazeFactory(key, code) {
  const cacheKey = 'maze:' + key;
  const cached = cachedFactory(cacheKey);
  if (cached) return cached;
  const transformed = transformMazeModule(code);
  const factory = compileCommonJsFactory('迷宫 bot ', transformed, commonJsTail('迷宫 bot '));
  rememberFactory(cacheKey, factory);
  return factory;
}

function invokeFactory(factory) {
  const args = ILLEGAL.map((name) => (name === 'console' ? silentConsole : undefined));
  return factory(...args);
}

function makeRunner(source, kind) {
  const label = source.name || source.id || kind;
  const runner = {label, source, faults: 0, lastError: null, api: null, compileError: null, fault: runnerFault};
  try {
    const key = checkedSource(source, kind);
    const factory = kind === 'tank' ? tankFactory(key, source.code) : kind === 'maze' ? mazeFactory(key, source.code) : generalFactory(key, source.code);
    const instance = invokeFactory(factory);
    if (kind === 'tank') {
      if (!instance || typeof instance.decide !== 'function') throw new Error('坦克 bot 必须声明 decide(state) 函数');
      runner.api = {act: instance.decide, reset: instance.reset};
    } else {
      runner.api = instance;
    }
    if (kind !== 'maze' && runner.api && typeof runner.api.reset === 'function') {
      try { runner.api.reset(); } catch (error) { runner.fault('reset() 失败：' + String((error && error.message) || error)); }
    }
  } catch (error) {
    runner.compileError = String((error && error.message) || error);
    runner.fault('加载失败：' + runner.compileError);
  }
  runner.ask = (view) => {
    if (!runner.api || typeof runner.api.act !== 'function') {
      return {ok: false, error: runner.compileError || 'bot 不可用'};
    }
    try {
      const raw = runner.api.act(view);
      if (raw && typeof raw.then === 'function') throw new Error('act 必须同步返回');
      return {ok: true, action: raw === undefined ? null : raw};
    } catch (error) {
      return {ok: false, error: String((error && error.message) || error)};
    }
  };
  return runner;
}

function runnerFault(message) {
  this.faults++;
  if (!this.lastError && message) this.lastError = String(message).slice(0, 240);
}

// ---------------------------------------------------------------- duel views/actions

const flat = (rows) => (Array.isArray(rows) && Array.isArray(rows[0]) ? rows.flat() : rows);

function toShow1View(observation, seat, maxTurns = 1800) {
  const h = observation.armies.length;
  const w = observation.armies[0].length;
  const flag = (rows) => (rows ? flat(rows).map((v) => (v ? 1 : 0)) : null);
  const owned = flat(observation.owned_cells);
  const opponent = flat(observation.opponent_cells);
  const fog = flag(observation.fog_cells);
  const visible = observation.visible_cells
    ? flag(observation.visible_cells)
    : (fog ? fog.map((f) => (f ? 0 : 1)) : new Array(h * w).fill(1));
  const view = {
    apiVersion: 'aob-generals-bot/1',
    rulesVersion: 'aob-generals-ffa-1.0.0',
    mode: 'ffa',
    players: 2,
    player: seat,
    maxTurns,
    rules: {generalTrade: false, fogRadius: 1, structureGrowthEvery: 2, landGrowthEvery: 50, diagonalMovement: false},
    h,
    w,
    turn: observation.timestep ?? 0,
    armies: flat(observation.armies),
    owned: flag(observation.owned_cells),
    opponent: flag(observation.opponent_cells),
    neutral: flag(observation.neutral_cells),
    fog,
    visible,
    mountains: flag(observation.mountains),
    castles: flag(observation.castles),
    generals: flag(observation.generals),
    structures_in_fog: flag(observation.structures_in_fog),
    owners: owned.map((v, i) => (v ? seat : opponent[i] ? 1 - seat : -1)),
    land: observation.owned_land_count ?? 0,
    army: observation.owned_army_count ?? 0,
    enemy_land: observation.opponent_land_count ?? 0,
    enemy_army: observation.opponent_army_count ?? 0,
    max: {h, w},
  };
  if (observation.supplied_own_cells) view.supplied = flag(observation.supplied_own_cells);
  return view;
}

function toNativeDuelView(observation, seat, maxTurns, rules) {
  // authoring-v3 参赛协议在冻结内核的二维观察之外还承诺 visible_cells、
  // owners、player/players/maxTurns。内核本身不输出这些字段（它只负责规则），
  // 所以执行适配层按同一语义补齐：隐藏格 owner=-3，山地=-2，中立=-1。
  if (observation.visible_cells && observation.owners && Number.isInteger(observation.player)) return observation;
  const h = observation.armies.length;
  const w = observation.armies[0].length;
  const visibleRows = new Array(h);
  const ownerRows = new Array(h);
  for (let r = 0; r < h; r++) {
    visibleRows[r] = new Array(w);
    ownerRows[r] = new Array(w);
    for (let c = 0; c < w; c++) {
      const visible = !(observation.fog_cells[r][c] || observation.structures_in_fog[r][c]);
      visibleRows[r][c] = visible;
      ownerRows[r][c] = !visible ? -3
        : observation.mountains[r][c] ? -2
          : observation.owned_cells[r][c] ? seat
            : observation.opponent_cells[r][c] ? 1 - seat
              : -1;
    }
  }
  return {
    ...observation,
    visible_cells: visibleRows,
    owners: ownerRows,
    player: seat,
    players: 2,
    maxTurns,
    rules_version: 'cricket-arena/duel-' + rules + '-2.0.1',
    rules: {generalTrade: false, fogRadius: 1, structureGrowthEvery: 2, landGrowthEvery: 50, diagonalMovement: false},
  };
}

const duelViewFor = (observation, seat, source, maxTurns, rules) =>
  source && source.api === 'show1' ? toShow1View(observation, seat, maxTurns) : toNativeDuelView(observation, seat, maxTurns, rules);

function toDuelCoreAction(action) {
  if (action === null || action === undefined) return {ok: true, action: null, waited: true};
  if (!Array.isArray(action)) return {ok: false, action: null};
  if (action.length === 5) {
    const [pass, row, col, dir, split] = action;
    if (![pass, row, col, dir, split].every(Number.isInteger)) return {ok: false, action: null};
    if (pass !== 0 && pass !== 1) return {ok: false, action: null};
    if (split !== 0 && split !== 1) return {ok: false, action: null};
    if (dir < 0 || dir > 3) return {ok: false, action: null};
    return {ok: true, action: [pass, row, col, dir, split], waited: pass === 1};
  }
  if (action.length === 4) {
    const [row, col, dir, split] = action;
    if (![row, col, dir].every(Number.isInteger)) return {ok: false, action: null};
    if (dir < 0 || dir > 3) return {ok: false, action: null};
    return {ok: true, action: [0, row, col, dir, split ? 1 : 0], waited: false};
  }
  return {ok: false, action: null};
}

const duelEngineCache = new Map();
function duelEngine(rules) {
  if (duelEngineCache.has(rules)) return duelEngineCache.get(rules);
  const mod = require(path.join(DUEL_DIR, rules === 'supply' ? 'supply.js' : 'standard.js'));
  duelEngineCache.set(rules, mod);
  return mod;
}

function duelMaps() {
  return require(path.join(DUEL_DIR, 'maps.json')).maps || [];
}

function fallbackGrid(size, seed) {
  return generateFallbackGrid(seed);
}

function duelMapFor(seed) {
  return duelMapForSeed(seed, duelMaps());
}

const DUEL_RULES_ID = {
  standard: 'cricket-arena/duel-standard-2.0.1',
  supply: 'cricket-arena/duel-supply-2.0.1',
};
const DUEL_LABEL = {standard: '双人原版', supply: '双人断粮'};

export function runDuelTask(task, hooks = {}) {
  const rules = task.mode === 'supply' || task.track === 'duel-supply' ? 'supply' : 'standard';
  const core = duelEngine(rules);
  const seats = Array.isArray(task.sources) ? task.sources : [];
  if (seats.length !== 2) throw new Error('双人局需要恰好两个选手源码包');

  const seed = Number.isInteger(task.seed) ? task.seed : 12010;
  const maxTurns = Number.isInteger(task.maxTurns) && task.maxTurns > 0 ? Math.min(task.maxTurns, 1800) : 1200;
  const state = core.createGame(duelMapFor(seed));
  const runners = seats.map((s) => makeRunner({...s, name: s.name || (task.seatNames || [])[seats.indexOf(s)] || s.id}, 'generals'));
  const stride = 1;
  let deltaEncoder = null;
  let lastRecordedTurn = -1;
  const recordFrame = (frame) => {
    if (!frame || frame.turn === lastRecordedTurn) return;
    if (typeof hooks.captureFrame === 'function') hooks.captureFrame(frame);
    if (!deltaEncoder) deltaEncoder = new DeltaFrameEncoder(frame);
    else deltaEncoder.push(frame);
    lastRecordedTurn = frame.turn;
  };
  const acted = [0, 0];
  const started = Date.now();
  let result = '';
  let turns = 0;

  for (;;) {
    recordFrame(core.frame(state));
    if (state.done || state.winner >= 0) {
      result = state.winner >= 0
        ? '第 ' + state.time + ' 回合，' + (state.winner === 0 ? '蓝方' : '红方') + '夺取对方主城'
        : '打满 ' + state.time + ' 回合，判平';
      break;
    }
    if (state.time >= maxTurns) {
      result = '打满 ' + maxTurns + ' 回合，判平';
      break;
    }

    const actions = [];
    for (let seat = 0; seat < 2; seat++) {
      const reply = state.eliminated[seat]
        ? {ok: true, action: null}
        : runners[seat].ask(duelViewFor(core.observe(state, seat), seat, seats[seat], maxTurns, rules));
      if (!reply.ok) {
        runners[seat].fault(reply.error);
        actions.push(null);
        continue;
      }
      const converted = toDuelCoreAction(reply.action);
      if (!converted.ok) {
        runners[seat].fault('非法动作：' + JSON.stringify(reply.action));
        actions.push(null);
        continue;
      }
      actions.push(converted.action);
    }
    for (let seat = 0; seat < 2; seat++) if (Array.isArray(actions[seat]) && actions[seat][0] === 0) acted[seat]++;
    core.step(state, actions);
    turns = state.time;
  }

  recordFrame(core.frame(state));
  const elapsedMs = Date.now() - started;
  if (!turns) turns = state.time;
  const replay = deltaEncoder.finish();

  return {
    width: state.W,
    height: state.H,
    rules: DUEL_RULES_ID[rules],
    title: DUEL_LABEL[rules] + ' · ' + seats.map((s) => s.name || s.id).join(' 对 ') + '（种子 ' + seed + '）',
    result,
    seed,
    turns,
    maxTurns,
    elapsedMs,
    msPerTurn: turns > 0 ? Math.round(elapsedMs / turns) : elapsedMs,
    sampled: false,
    stride,
    ...replay,
    rotation: Number.isInteger(task.rotation) ? task.rotation : 0,
    seats: seats.map((s, i) => ({
      name: s.name || s.id,
      seat: i,
      id: s.id,
      faults: runners[i].faults,
      acted: acted[i],
      lastError: runners[i].lastError,
    })),
    faults: runners.map((r) => r.faults),
    acted,
  };
}

// ---------------------------------------------------------------- ffa

let ffaEnginePromise = null;
function ffaEngine() {
  if (!ffaEnginePromise) {
    ffaEnginePromise = import(pathToFileURL(path.join(FFA_DIR, 'engine', 'core.js')).href).then((m) => m.default || globalThis.GPEngine);
  }
  return ffaEnginePromise;
}

let ffaMapSeedFn = null;
async function ffaFairSeed(seed, size) {
  if (!ffaMapSeedFn) {
    const mod = await import(pathToFileURL(path.join(FFA_DIR, 'shared.mjs')).href);
    ffaMapSeedFn = mod.mapSeed;
  }
  return ffaMapSeedFn(seed, size);
}

function toModernFfaView(view) {
  const {h, w} = view;
  const rows = (flatRows) => {
    const out = new Array(h);
    for (let r = 0; r < h; r++) out[r] = Array.from(flatRows.slice(r * w, (r + 1) * w));
    return out;
  };
  return {
    apiVersion: view.apiVersion,
    rulesVersion: view.rulesVersion,
    variantVersion: view.variantVersion,
    mode: 'ffa',
    players: view.players,
    player: view.player,
    h,
    w,
    turn: view.turn,
    timestep: view.turn,
    maxTurns: view.maxTurns,
    rules: view.rules,
    armies: rows(view.armies),
    owned_cells: rows(view.owned),
    opponent_cells: rows(view.opponent),
    neutral_cells: rows(view.neutral),
    mountains: rows(view.mountains),
    fog_cells: rows(view.fog),
    structures_in_fog: rows(view.structures_in_fog),
    castles: rows(view.castles),
    generals: rows(view.generals),
    visible_cells: rows(view.visible),
    owners: rows(view.owners),
    owned_land_count: view.land,
    owned_army_count: view.army,
    opponent_land_count: view.enemy_land,
    opponent_army_count: view.enemy_army,
    rules_version: view.variantVersion,
  };
}

const ffaViewFor = (view, source) => (source && source.api === 'show1' ? view : toModernFfaView(view));

function toFfaCoreAction(action) {
  if (action === null || action === undefined) return {ok: true, action: null, waited: true};
  if (!Array.isArray(action)) return {ok: false, action: null};
  if (action.length === 5) {
    const [pass, row, col, dir, split] = action;
    if (![pass, row, col, dir, split].every(Number.isInteger)) return {ok: false, action: null};
    if (pass !== 0) return {ok: true, action: null, waited: true};
    if (row < 0 || col < 0 || dir < 0 || dir > 3 || (split !== 0 && split !== 1)) return {ok: false, action: null};
    return {ok: true, action: [row, col, dir, split === 1], waited: false};
  }
  if (action.length === 4) {
    const [row, col, dir, split] = action;
    if (![row, col, dir].every(Number.isInteger)) return {ok: false, action: null};
    if (typeof split !== 'boolean') return {ok: false, action: null};
    if (row < 0 || col < 0 || dir < 0 || dir > 3) return {ok: false, action: null};
    return {ok: true, action: [row, col, dir, split], waited: false};
  }
  return {ok: false, action: null};
}

function buildFfaFrame(state, views) {
  const {H, W, owner, army, isGeneral, isCity} = state;
  const size = H * W;
  const cells = new Array(size);
  for (let i = 0; i < size; i++) {
    const o = owner[i];
    const terrain = o === -2 ? 'mountain' : isGeneral[i] ? 'general' : isCity[i] ? 'city' : 'plain';
    const visible = new Array(state.N);
    for (let p = 0; p < state.N; p++) visible[p] = Boolean(views[p] && views[p].visible && views[p].visible[i]);
    cells[i] = {terrain, owner: o < 0 ? -1 : o, army: terrain === 'mountain' ? 0 : army[i], supplied: true, visible};
  }
  return {turn: state.time, cells};
}

function ffaLandOf(state, seat) {
  let land = 0;
  let troops = 0;
  for (let i = 0; i < state.H * state.W; i++) {
    if (state.owner[i] === seat) {
      land++;
      troops += state.army[i];
    }
  }
  return {land, troops};
}

function rankFfaSeats(state, eliminatedAt) {
  const stats = [];
  for (let seat = 0; seat < state.N; seat++) {
    const {land, troops} = ffaLandOf(state, seat);
    stats.push({seat, eliminatedAt: eliminatedAt[seat], land, troops});
  }
  const ordered = [...stats].sort((a, b) => {
    if (a.eliminatedAt !== b.eliminatedAt) return a.eliminatedAt > b.eliminatedAt ? -1 : 1;
    if (a.land !== b.land) return b.land - a.land;
    if (a.troops !== b.troops) return b.troops - a.troops;
    return a.seat - b.seat;
  });
  const ranks = new Array(state.N);
  let last = 0;
  let lastKey = null;
  ordered.forEach((s, i) => {
    const key = [s.eliminatedAt, s.land, s.troops].join('|');
    ranks[i] = key === lastKey ? last : i + 1;
    last = ranks[i];
    lastKey = key;
  });
  return ordered.map((s, i) => ({...s, rank: ranks[i]}));
}

export async function runFfaTask(task, hooks = {}) {
  const seats = Array.isArray(task.sources) ? task.sources : [];
  if (seats.length !== 4) throw new Error('四人混战需要恰好四席');
  const seed = Number.isInteger(task.seed) ? task.seed : 11;
  const maxTurns = Number.isInteger(task.maxTurns) && task.maxTurns > 0 ? Math.min(task.maxTurns, 1800) : 600;
  const size = 18;

  const E = await ffaEngine();
  const terrainSeed = await ffaFairSeed(seed, size);
  const state = E.createGame({n: 4, size, seed: terrainSeed, maxTurns});
  const runners = seats.map((s) => makeRunner(s, 'generals'));
  const eliminatedAt = new Array(4).fill(Infinity);
  const stride = 1;
  let deltaEncoder = null;
  let lastRecordedTurn = -1;
  const recordFrame = (frame) => {
    if (!frame || frame.turn === lastRecordedTurn) return;
    if (typeof hooks.captureFrame === 'function') hooks.captureFrame(frame);
    if (!deltaEncoder) deltaEncoder = new DeltaFrameEncoder(frame);
    else deltaEncoder.push(frame);
    lastRecordedTurn = frame.turn;
  };
  const acted = new Array(4).fill(0);
  const started = Date.now();
  let result = '';
  let stopReason = '';
  let turns = 0;

  for (;;) {
    const views = [];
    for (let seat = 0; seat < 4; seat++) views.push(E.viewFor(state, seat));
    recordFrame(buildFfaFrame(state, views));

    if (state.done || state.winner >= 0) {
      stopReason = state.reason || 'done';
      result = state.winner >= 0
        ? '第 ' + state.time + ' 回合，' + (seats[state.winner].name || seats[state.winner].id) + ' 夺下最后一席'
        : '打满 ' + state.time + ' 回合，按领地与兵力排名';
      break;
    }

    const actions = [];
    for (let seat = 0; seat < 4; seat++) {
      const reply = state.eliminated[seat]
        ? {ok: true, action: null, waited: true}
        : runners[seat].ask(ffaViewFor(views[seat], seats[seat]));
      if (!reply.ok) {
        runners[seat].fault(reply.error);
        actions.push(null);
        continue;
      }
      const converted = toFfaCoreAction(reply.action);
      if (!converted.ok) {
        runners[seat].fault('非法动作：' + JSON.stringify(reply.action));
        actions.push(null);
        continue;
      }
      if (!converted.waited) {
        const bad = E.actionError(converted.action, state);
        if (bad) {
          runners[seat].fault(bad + '：' + JSON.stringify(reply.action));
          actions.push(null);
          continue;
        }
      }
      actions.push(converted.action);
      if (Array.isArray(converted.action)) acted[seat]++;
    }

    const before = [...state.eliminated];
    E.tick(state, actions);
    turns = state.time;
    for (let seat = 0; seat < 4; seat++) {
      if (!before[seat] && state.eliminated[seat] && eliminatedAt[seat] === Infinity) eliminatedAt[seat] = state.time;
    }
  }

  {
    const views = [];
    for (let seat = 0; seat < 4; seat++) views.push(E.viewFor(state, seat));
    recordFrame(buildFfaFrame(state, views));
  }

  const elapsedMs = Date.now() - started;
  if (!turns) turns = state.time;
  const replay = deltaEncoder.finish();
  const ranked = rankFfaSeats(state, eliminatedAt);
  const rankBySeat = new Array(4);
  for (const row of ranked) rankBySeat[row.seat] = row;

  return {
    width: state.W,
    height: state.H,
    rules: 'cricket-arena/ffa-standard-1.0.0',
    label: '四人混战',
    title: '四人混战 · ' + seats.map((s) => s.name || s.id).join(' / ') + '（种子 ' + seed + '）',
    result,
    stopReason,
    seed,
    terrainSeed,
    size,
    rotation: Number.isInteger(task.rotation) ? task.rotation : 0,
    maxTurns,
    turns,
    elapsedMs,
    msPerTurn: turns > 0 ? Math.round(elapsedMs / turns) : elapsedMs,
    sampled: false,
    stride,
    ...replay,
    seats: seats.map((seat, i) => ({
      name: seat.name || seat.id,
      seat: i,
      id: seat.id,
      rank: rankBySeat[i].rank,
      land: rankBySeat[i].land,
      troops: rankBySeat[i].troops,
      eliminatedAt: Number.isFinite(rankBySeat[i].eliminatedAt) ? rankBySeat[i].eliminatedAt : null,
      faults: runners[i].faults,
      acted: acted[i],
      lastError: runners[i].lastError,
    })),
    faults: runners.map((r) => r.faults),
    acted,
    winner: state.winner >= 0 ? seats[state.winner].name || seats[state.winner].id : null,
  };
}

// ---------------------------------------------------------------- tank brawl

let tankAdapter = null;
let tankEnginePromise = null;
function getTankAdapter() {
  if (!tankAdapter) tankAdapter = require(path.join(TANKS_DIR, 'adapter.cjs'));
  return tankAdapter;
}
function tankEngine() {
  if (!tankEnginePromise) tankEnginePromise = getTankAdapter().engine();
  return tankEnginePromise;
}

const TANK_SIDES = ['A', 'B', 'C', 'D'];

export async function runTankBrawlTask(task) {
  const seats = Array.isArray(task.sources) ? task.sources : [];
  if (seats.length !== 4) throw new Error('四人坦克需要恰好四席');
  const adapter = getTankAdapter();
  const E = await tankEngine();
  const seed = Number.isInteger(task.seed) ? task.seed : 2;
  const mapId = typeof task.mapId === 'string' && task.mapId ? task.mapId : 'crossroads';
  const maxTicks = Number.isInteger(task.maxTurns) && task.maxTurns > 0 ? task.maxTurns : 600;
  const rotation = Number.isInteger(task.rotation) ? task.rotation : 0;

  const knownMaps = (E.BRAWL_MAPS || []).map((m) => m.id);
  if (knownMaps.length && !knownMaps.includes(mapId)) throw new Error('未知四人地图：' + mapId);

  const state = E.createBrawl(mapId, seed >>> 0);
  const runners = seats.map((s) => makeRunner(s, 'tank'));
  const stride = Math.max(1, Math.ceil(maxTicks / TANK_MAX_STORED_FRAMES));
  const frames = [];
  let traces = [];
  let lastMap = '';
  const record = () => {
    const f = E.snapshotBrawl(state, [], stride === 1 ? traces : []);
    const key = f.map.map((row) => row.join('')).join('/');
    if (key === lastMap) delete f.map;
    else lastMap = key;
    frames.push(f);
  };
  const events = [];
  const eliminated = new Map();
  const started = performance.now();
  let result = '';
  let stopReason = '';
  let end = null;

  const disqualify = (side, why) => {
    const t = state.tanks[side];
    const score = state.scores[side];
    if (!t || score.status !== 'active') return;
    t.lives = 0;
    t.hp = 0;
    t.onField = 0;
    t.respawnTicks = 0;
    t.invincibleTicks = 0;
    score.status = why;
    state.bullets = state.bullets.filter((b) => b.owner !== side);
    eliminated.set(side, state.tick);
  };

  for (let i = 0; i < 4; i++) {
    if (!runners[i].compileError) continue;
    disqualify(TANK_SIDES[i], 'error');
    events.push({tick: 0, kind: 'error', side: TANK_SIDES[i], text: TANK_SIDES[i] + ' 加载失败：' + runners[i].compileError});
  }

  for (;;) {
    if (state.tick % stride === 0 || state.tick === 0) record();

    const views = TANK_SIDES.map((side) => (state.tanks[side].onField && state.scores[side].status === 'active'
      ? adapter.observationFrom(E, state, side)
      : null));
    const actions = {};
    for (let i = 0; i < 4; i++) {
      const side = TANK_SIDES[i];
      if (!views[i]) {
        actions[side] = {move: 'stay', fire: false};
        continue;
      }
      const reply = runners[i].ask(views[i]);
      if (!reply.ok) {
        runners[i].fault(reply.error);
        actions[side] = {move: 'stay', fire: false};
        if (runners[i].faults >= MAX_FAULTS) {
          disqualify(side, 'error');
          events.push({tick: state.tick, kind: 'error', side, text: side + ' 连续 ' + runners[i].faults + ' 次决策失败，判负'});
        }
        continue;
      }
      const converted = adapter.action(reply.action);
      if (!converted.ok) {
        runners[i].fault('非法动作：' + JSON.stringify(reply.action));
        if (runners[i].faults >= MAX_FAULTS) disqualify(side, 'error');
      }
      actions[side] = converted.action;
    }

    const stepped = E.stepBrawl(state, actions);
    traces = (stepped.frame && stepped.frame.traces) || [];
    for (const e of stepped.events) events.push(e);
    for (const e of stepped.events) {
      if (e.kind === 'eliminated' && e.side && !eliminated.has(e.side)) eliminated.set(e.side, state.tick);
    }
    if (stepped.end) {
      end = stepped.end;
      stopReason = stepped.end.reason || 'done';
      break;
    }
    state.tick++;
  }

  const lastTick = frames.length ? frames[frames.length - 1].tick : -1;
  if (state.tick !== lastTick) record();
  const elapsedMs = Math.round(performance.now() - started);
  const ranking = end && end.ranking ? end.ranking : E.rankBrawl(state).map((row) => ({...row}));
  const rankBySeat = new Map();
  for (const row of ranking) {
    const seat = TANK_SIDES.indexOf(row.id);
    if (seat >= 0) rankBySeat.set(seat, row);
  }
  const winners = ranking.filter((r) => r.rank === 1 && !['timeout', 'error'].includes(r.status));
  if (!result) {
    if (winners.length === 1) result = '第 ' + state.tick + ' 拍，' + seats[TANK_SIDES.indexOf(winners[0].id)].name + ' 胜出';
    else if (winners.length > 1) result = '第 ' + state.tick + ' 拍，' + winners.map((w) => seats[TANK_SIDES.indexOf(w.id)].name).join('、') + ' 并列';
    else result = '全部 bot 运行失败，无有效胜者';
  }

  return {
    width: 26,
    height: 26,
    rules: 'cricket-arena/tanks-brawl-2.6.0',
    label: '四人坦克',
    title: '四人坦克 · ' + seats.map((s) => s.name || s.id).join(' / ') + '（地图 ' + mapId + '，种子 ' + seed + '）',
    result,
    stopReason,
    seed,
    mapId,
    rotation,
    maxTicks,
    ticks: state.tick,
    elapsedMs,
    msPerTick: state.tick > 0 ? Math.round(elapsedMs / state.tick) : elapsedMs,
    sampled: stride > 1,
    stride,
    rated: task.rated !== false,
    seats: seats.map((seat, i) => {
      const row = rankBySeat.get(i) || {};
      return {
        name: seat.name || seat.id,
        seat: i,
        side: TANK_SIDES[i],
        id: seat.id || seat.name,
        rank: row.rank || i + 1,
        points: row.points || 0,
        kills: row.kills || 0,
        deaths: row.deaths || 0,
        lives: row.lives ?? 0,
        status: row.status || 'unknown',
        eliminatedAt: eliminated.has(TANK_SIDES[i]) ? eliminated.get(TANK_SIDES[i]) : null,
        faults: runners[i].faults,
        lastError: runners[i].lastError,
      };
    }),
    faults: runners.map((r) => r.faults),
    winner: winners.length === 1 ? seats[TANK_SIDES.indexOf(winners[0].id)].name : null,
    events: events.slice(0, 400),
    frames,
  };
}

// ---------------------------------------------------------------- maze

let mazeRunnerPromise = null;
function mazeRunner() {
  if (!mazeRunnerPromise) mazeRunnerPromise = import(pathToFileURL(path.join(MAZE_DIR, 'runner', 'runner.js')).href);
  return mazeRunnerPromise;
}

export async function runMazeTask(task) {
  const seats = Array.isArray(task.sources) ? task.sources : [];
  const mode = task.track === 'maze-ffa' || task.mode === 'ffa' ? 'ffa' : 'duel';
  const players = mode === 'ffa' ? 4 : 2;
  if (seats.length !== players) throw new Error((mode === 'ffa' ? '四人迷宫' : '双人迷宫') + '需要恰好 ' + players + ' 席');
  const rounds = Number.isInteger(task.rounds) && task.rounds > 0 ? task.rounds : 7;
  const seed = task.seed ?? 1;
  const {runMatch} = await mazeRunner();

  const bots = seats.map((source, i) => {
    const runner = makeRunner(source, 'maze');
    if (!runner.api || typeof runner.api.act !== 'function') throw new Error((source.name || source.id || 'seat ' + i) + '：' + (runner.compileError || '迷宫 bot 不可用'));
    return {name: source.name || source.id || 'bot-' + i, bot: {act: runner.api.act, reset: runner.api.reset}};
  });

  const started = performance.now();
  const {result, replay} = runMatch({
    config: {seed, players, rounds},
    bots,
    checkpointEvery: 500,
  });
  const elapsedMs = Math.round(performance.now() - started);
  return {
    result,
    replay,
    mode,
    seed,
    rounds,
    elapsedMs,
    seats: seats.map((source, i) => ({
      id: source.id || source.name || 'bot-' + i,
      bot: source.id || source.name || 'bot-' + i,
      name: source.name || source.id || 'bot-' + i,
      seat: i,
      sha256: source.sha256 || sha256(source.code),
      avgMs: result.botStats[i].avgMs,
      maxMs: result.botStats[i].maxMs,
      calls: result.botStats[i].calls,
      timeouts: result.botStats[i].timeouts,
      errors: result.botStats[i].errors,
      disabled: result.botStats[i].disabled,
    })),
  };
}

// ---------------------------------------------------------------- dispatch

export function normalizeTrack(task) {
  if (task && typeof task.track === 'string') {
    if (['duel-standard', 'duel-supply', 'ffa', 'tank-brawl', 'maze-duel', 'maze-ffa'].includes(task.track)) return task.track;
  }
  const game = task && task.game;
  const mode = task && task.mode;
  if (game === 'maze') return mode === 'ffa' ? 'maze-ffa' : 'maze-duel';
  if (game === 'tanks' || mode === 'brawl') return 'tank-brawl';
  if (mode === 'ffa') return 'ffa';
  if (mode === 'supply') return 'duel-supply';
  return 'duel-standard';
}

export async function runMatchTask(task) {
  const track = normalizeTrack(task);
  if (track === 'duel-standard' || track === 'duel-supply') return runDuelTask(task);
  if (track === 'ffa') return runFfaTask(task);
  if (track === 'tank-brawl') return runTankBrawlTask(task);
  if (track === 'maze-duel' || track === 'maze-ffa') return runMazeTask(task);
  throw new Error('未知赛道：' + track);
}

export function engineManifest() {
  const file = path.join(ENGINES, 'engines-manifest.json');
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
