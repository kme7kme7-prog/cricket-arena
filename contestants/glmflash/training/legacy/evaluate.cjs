'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const {createHash} = require('node:crypto');
const {sha256, withBot} = require('../match.js');
const {atomicJson} = require('../budget.js');
const old = require('./upstream/core.cjs');
const {listEntries, getEntry, createOpponent} = require('./index.cjs');
const {BotSlot, BotFault} = require('./slots.cjs');

const GAME_CAP = 24;
const TURN_CAP = 1000; // Keep full 26×26 frame logs within the viewer's 64 MiB limit.
const MATCH_MS = 45000;
const BUDGET_MS = 500;

function mapFor(size, seed) {
  if (!Number.isInteger(size) || size < 8 || size > 26 ||
      !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError('Expected size 8..26 and an unsigned 32-bit seed');
  }
  const publicMap = require('../maps.json').maps.find(map => map.seed === seed && map.grid.length === size);
  if (publicMap) return {grid: publicMap.grid, mapSource: 'cricket-arena/public-practice', terrainSeed: seed};
  const minimum = Math.max(4, Math.floor(size * 0.6));
  for (let attempt = 0; attempt < 16; attempt++) {
    const terrainSeed = (seed + Math.imul(attempt, 0x9e3779b9)) >>> 0;
    let state;
    try { state = old.createGame({n: 2, size, seed: terrainSeed}); }
    catch (error) {
      if (error.message !== '地图无法放置全部将军，请更换种子') throw error;
      continue;
    }
    const blue = state.owner.indexOf(0), red = state.owner.indexOf(1);
    const manhattan = Math.abs(Math.floor(blue / size) - Math.floor(red / size)) +
      Math.abs(blue % size - red % size);
    if (manhattan < minimum) continue;
    const walk = old._bfsDist(blue, red, i => state.owner[i] !== -2, size, size);
    if (!Number.isFinite(walk) || walk < minimum) continue;
    const grid = Array.from({length: size}, (_, row) => Array.from({length: size}, (_, col) => {
      const i = row * size + col;
      if (state.isGeneral[i]) return state.owner[i] + 1;
      if (state.isCity[i]) return state.army[i];
      return state.owner[i] === -2 ? -2 : 0;
    }));
    return {grid, mapSource: 'show1-v1.2/checked-spawns-v1', terrainSeed};
  }
  throw new Error('No valid ' + size + '×' + size + ' map after 16 attempts for seed ' + seed);
}

async function currentSlot(filename, seed, grid) {
  const slot = new BotSlot('current-worker.cjs', {filename, seed});
  try {
    await slot.request({type: 'init'}, 5000);
  } catch (error) {
    await slot.close();
    throw error;
  }
  return {
    async act(observation) {
      const {action} = await slot.request({type: 'act', observation}, BUDGET_MS);
      const [pass, r, c, d, split] = action;
      if (![0, 1].includes(pass) || ![0, 1].includes(split) || d < 0 || d > 3 ||
          r < 0 || r >= grid.length || c < 0 || c >= grid[0].length) {
        throw new BotFault('invalid_action', 'Action is outside the supported encoding or board');
      }
      return action;
    },
    close: () => slot.close(),
  };
}

async function playGame(config, filename, opponent, game, board) {
  const {seat, seed, size, maxTurns} = game;
  const {grid, mapSource, terrainSeed} = board;
  const {core, rules} = config;
  const state = core.createGame(grid);
  const frames = [core.frame(state)];
  const faults = [];
  const digest = createHash('sha256');
  const players = [];
  const start = performance.now();
  const id = opponent.id + '-g' + size + '-s' + seed + '-p' + seat;

  function failures(replies, phase) {
    for (let p = 0; p < replies.length; p++) {
      if (replies[p].status === 'rejected') {
        const error = replies[p].reason;
        faults.push({seat: p, phase, turn: state.turn, kind: error.kind || 'exception',
          message: String(error.message).slice(0, 240)});
      }
    }
  }
  const create = [null, null];
  create[seat] = () => currentSlot(filename, seed, grid);
  create[1 - seat] = () => createOpponent(opponent.id, {seed, seat: 1 - seat, maxTurns});
  try {
    const opened = await Promise.allSettled(create.map(make => make()));
    for (const reply of opened) players.push(reply.status === 'fulfilled' ? reply.value : null);
    failures(opened, 'reset');
    while (!faults.length && state.winner < 0 && state.turn < maxTurns) {
      if (performance.now() - start >= MATCH_MS) {
        faults.push({seat: null, phase: 'match', turn: state.turn, kind: 'timeout', message: 'Match exceeded 45 seconds'});
        break;
      }
      const views = players.map((_, p) => core.observe(state, p));
      const replies = await Promise.allSettled(players.map((player, p) => player.act(views[p])));
      failures(replies, 'act');
      if (faults.length) break;
      const actions = replies.map(reply => reply.value);
      digest.update(JSON.stringify(actions) + '\n');
      core.step(state, actions);
      frames.push(core.frame(state));
    }
  } finally {
    await Promise.all(players.map(player => player?.close()));
  }
  const own = core.observe(state, seat);
  const outcome = faults.length ? 'fault' : state.winner < 0 ? 'draw' : state.winner === seat ? 'win' : 'loss';
  const stats = {
    id, opponent: opponent.id, opponentSha256: opponent.sha256, size, seed, seat, mapSource,
    terrainSeed, mapSha256: sha256(JSON.stringify(grid)), turns: state.turn, maxTurns,
    winner: faults.length ? null : state.winner, outcome,
    reason: faults.length ? 'bot_fault' : outcome === 'draw' ? 'turn_limit' : 'general_capture',
    land: [own.owned_land_count, own.opponent_land_count],
    army: [own.owned_army_count, own.opponent_army_count],
    actionSha256: digest.digest('hex'), elapsedMs: Math.round(performance.now() - start), faults,
  };
  const match = seat === 0 ? '参赛程序 vs ' + opponent.name : opponent.name + ' vs 参赛程序';
  const result = faults.length ? '运行故障 · 见报告' : outcome === 'draw' ? '达到回合上限，平局' :
    (state.winner === 0 ? '蓝方' : '红方') + '攻占对方主城';
  const replay = {title: '公开陪练 · ' + match, rules, width: size, height: size, frames, result, training: stats};
  return {stats, replay};
}

function intList(raw, low, high) {
  const parts = raw.split(',');
  const result = parts.map(Number);
  if (parts.some((item, i) => !/^\d+$/.test(item) || result[i] < low || result[i] > high) ||
      new Set(result).size !== result.length) {
    throw new Error('Expected unique integers in ' + low + '..' + high + ': ' + raw);
  }
  return result;
}

function parseArgs(args) {
  const data = new Map();
  const allowed = ['group', 'opponents', 'seeds', 'sizes', 'slots', 'turns', 'out'];
  for (let i = 0; i < args.length; i++) {
    const name = args[i].startsWith('--') ? args[i].slice(2) : '';
    if (name === 'retry' && !data.has(name)) {
      data.set(name, true);
      continue;
    }
    if (!allowed.includes(name) || data.has(name) || !args[i + 1] || args[i + 1].startsWith('--')) {
      throw new Error('无效参数 ' + args[i] + '，详见 node train.js help');
    }
    data.set(name, args[++i]);
  }
  if (!data.has('out')) throw new Error('指定一个新的 --out 目录以保存报告和回放');
  const group = data.get('group');
  const choices = listEntries(group);
  const ids = data.get('opponents')?.split(',') ?? listEntries(group || 'easy').map(entry => entry.id);
  const opponents = ids.map(id => {
    const {bytes, code, ...entry} = getEntry(id);
    if (!choices.some(option => option.id === entry.id)) throw new Error('对手不属于所选分组：' + id);
    return entry;
  });
  if (new Set(opponents.map(entry => entry.id)).size !== opponents.length) throw new Error('重复对手');
  const sizes = intList(data.get('sizes') || '14', 8, 26);
  const seeds = intList(data.get('seeds') || '12010', 0, 0xffffffff);
  const slots = intList(data.get('slots') || '0,1', 0, 1);
  const turns = intList(data.get('turns') || '600', 1, TURN_CAP);
  if (turns.length !== 1 || opponents.length * sizes.length * seeds.length * slots.length > GAME_CAP) {
    throw new Error('每批最多 ' + GAME_CAP + ' 局，--turns 必须为单个整数');
  }
  opponents.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const list of [sizes, seeds, slots]) list.sort((a, b) => a - b);
  return {opponents, sizes, seeds, slots, maxTurns: turns[0], out: path.resolve(data.get('out')),
    retry: data.has('retry')};
}

async function evaluate(config, options, source, key, start) {
  const {out, opponents, sizes, seeds, slots, maxTurns} = options;
  const boards = sizes.flatMap(size => seeds.map(seed => ({size, seed, board: mapFor(size, seed)})));
  start();
  const report = {
    schema: 'cricket-arena/legacy-practice/1', rules: config.rules, sha256: sha256(source), batchKey: key,
    opponents, config: {sizes, seeds, slots, maxTurns, budgetMs: BUDGET_MS},
    games: [], counts: {win: 0, draw: 0, loss: 0, fault: 0},
  };
  await withBot(config, source, async runner => {
    const filename = path.join(path.dirname(runner), 'bot.js');
    for (const {size, seed, board} of boards) for (const opponent of opponents) for (const seat of slots) {
      const {stats, replay} = await playGame(config, filename, opponent, {size, seed, seat, maxTurns}, board);
      const replayFile = stats.id + '.json';
      fs.writeFileSync(path.join(out, replayFile), JSON.stringify(replay) + '\n', {flag: 'wx'});
      report.games.push({...stats, replay: replayFile});
      report.counts[stats.outcome]++;
      atomicJson(path.join(out, 'report.json'), report);
      console.log(stats.id + ' | ' + stats.outcome + ' | ' + stats.turns + ' 回合'
        + (stats.faults.length ? ' | ' + stats.faults.map(fault => fault.kind).join(',') : ''));
      if (stats.faults.length) return;
    }
  });
  return report;
}

module.exports = {evaluate, mapFor, parseArgs};
