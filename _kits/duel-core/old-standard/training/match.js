'use strict';

const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const {opponents, referenceAction} = require('./opponents.js');

const MAX_TURNS = 1;
const TURN_MS = 2000;
const MATCH_MS = 750;
const MAX_REPLY = 8192;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function suite(root, rules) {
  const coreFile = path.join('core', `${rules}.js`);
  const core = require(path.join(__dirname, coreFile));
  const maps = require('./maps.json');
  const runner = fs.readFileSync(path.join(root, 'runner.js'));
  const files = ['match.js', 'opponents.js', 'seed-random.js', 'maps.json', coreFile, 'core/internal.js'];
  const fingerprint = sha256(JSON.stringify([
    '2.0.0', rules, sha256(runner),
    ...files.map(file => [file.replaceAll('\\', '/'), sha256(fs.readFileSync(path.join(__dirname, file)))]),
  ]));
  const games = opponents.flatMap(opponent => [0, 1].map(seat => {
    const {seed} = opponent;
    const map = maps.maps.find(entry => entry.seed === seed);
    if (!map) throw new Error(`缺少公开地图 ${seed}`);
    return {id: `${opponent.id}-${seat === 0 ? 'blue' : 'red'}`, opponent, seat, seed, grid: map.grid};
  }));
  return {core, rules, fingerprint, runner, games, maxTurns: MAX_TURNS, matchMs: MATCH_MS, turnMs: TURN_MS};
}

class BotProcess {
  constructor(runner, seed) {
    const env = {...process.env, ARENA_PRACTICE_SEED: String(seed)};
    delete env.NODE_OPTIONS;
    this.child = spawn(process.execPath, ['--require', path.join(__dirname, 'seed-random.js'), runner], {
      cwd: path.dirname(runner), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.buffer = '';
    this.stderr = '';
    this.pending = null;
    this.failure = null;
    this.deadline = performance.now() + MATCH_MS;
    this.child.stderr.setEncoding('utf8').on('data', text => {
      this.stderr = (this.stderr + text).slice(-2048);
    });
    this.child.stdout.setEncoding('utf8').on('data', text => this.receive(text));
    this.child.stdin.on('error', error => this.fail(error.message));
    this.child.on('error', error => this.fail(error.message));
    this.closed = new Promise(resolve => {
      this.child.once('error', () => resolve({code: null}));
      this.child.once('exit', (code, signal) => {
        if (!this.stopping) this.fail(`程序提前退出（${code ?? signal}）`);
        resolve({code, signal});
      });
    });
    this.kill = () => this.child.kill('SIGKILL');
    process.once('exit', this.kill);
  }

  fail(message) {
    this.failure ||= new Error(this.stderr.trim() ? `${message}\n${this.stderr.trim()}` : message);
    if (this.pending) this.settle(this.failure);
  }

  settle(error, reply) {
    const {resolve, reject, timer} = this.pending;
    clearTimeout(timer);
    this.pending = null;
    if (error) reject(error);
    else resolve(reply);
  }

  receive(text) {
    if (this.failure) return;
    this.buffer += text;
    if (this.buffer.length > MAX_REPLY) return this.fail('stdout 响应过长；调试请写 stderr');
    if (!this.pending) return this.fail('stdout 收到未经请求的内容；调试请写 stderr');
    const newline = this.buffer.indexOf('\n');
    if (newline < 0) return;
    if (newline !== this.buffer.length - 1) return this.fail('一次请求只能返回一行 JSON');
    let reply;
    try { reply = JSON.parse(this.buffer); }
    catch { return this.fail('stdout 必须是单行 JSON；调试请写 stderr'); }
    this.buffer = '';
    if (!reply || typeof reply !== 'object') return this.fail('无效的 stdout 响应');
    if (reply.error) return this.fail(String(reply.error));
    this.settle(null, reply);
  }

  request(message) {
    if (this.failure) throw this.failure;
    const remaining = this.deadline - performance.now();
    if (remaining <= 0) throw new Error('超过单局 60 秒上限');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const reason = remaining < TURN_MS ? '超过单局 60 秒上限' : '启动、重置或动作超过 2 秒未响应';
        this.fail(reason);
        this.kill();
      }, Math.min(remaining, TURN_MS));
      this.pending = {resolve, reject, timer};
      this.child.stdin.write(JSON.stringify(message) + '\n');
    });
  }

  async close(success) {
    this.stopping = true;
    if (success) this.child.stdin.end();
    else this.kill();
    const force = setTimeout(this.kill, 300);
    try {
      const {code, signal} = await this.closed;
      if (success && this.failure) throw this.failure;
      if (success && code !== 0) throw new Error(`程序未正常退出（${code ?? signal}）`);
    } finally {
      clearTimeout(force);
      this.child.stdin.destroy();
      this.child.stdout.destroy();
      this.child.stderr.destroy();
      process.removeListener('exit', this.kill);
    }
  }
}

function validAction(action, observation) {
  if (!Array.isArray(action) || action.length !== 5 || !action.every(Number.isInteger)) return false;
  const [pass, r, c, dir, split] = action;
  return (pass === 0 || pass === 1) && (split === 0 || split === 1) &&
    dir >= 0 && dir <= 3 && r >= 0 && r < observation.armies.length &&
    c >= 0 && c < observation.armies[0].length;
}

async function play(config, runner, game, recordFrames) {
  const {core} = config;
  const {id, opponent, seat, seed, grid} = game;
  const state = core.createGame(grid);
  const frames = recordFrames ? [core.frame(state)] : null;
  const started = performance.now();
  const digest = createHash('sha256');
  // Public practice RNG is independent of map identity and remains paired
  // across the seat swap. Map seeds are never used to seed contestant RNG.
  const rngSeed = createHash('sha256')
    .update('cricket-arena/duel-rc1/public-practice-rng/1:' + opponent.id)
    .digest().readUInt32LE(0);
  const bot = new BotProcess(runner, rngSeed);
  let success = false;
  try {
    const reset = await bot.request({type: 'reset', seed, player: seat});
    if (reset.ok !== true) throw new Error('reset 未确认');
    while (state.turn < MAX_TURNS && state.winner < 0) {
      const observation = core.observe(state, seat);
      const {action} = await bot.request({type: 'act', observation});
      if (!validAction(action, observation)) throw new Error('动作编码或坐标非法');
      const other = referenceAction(opponent, core.observe(state, 1 - seat));
      const actions = seat === 0 ? [action, other] : [other, action];
      digest.update(JSON.stringify(actions) + '\n');
      core.step(state, actions);
      if (frames) frames.push(core.frame(state));
    }
    success = true;
  } catch (error) {
    throw new Error(`${id} · 地图 ${seed} · 回合 ${state.turn}：${error.message}`);
  } finally {
    await bot.close(success);
  }
  const player = core.observe(state, seat);
  const outcome = state.winner < 0 ? 'draw' : state.winner === seat ? 'win' : 'loss';
  const stats = {
    id, opponent: opponent.id, seed, seat, turns: state.turn, winner: state.winner, outcome,
    reason: outcome === 'draw' ? 'turn_limit' : 'general_capture',
    land: [player.owned_land_count, player.opponent_land_count],
    army: [player.owned_army_count, player.opponent_army_count],
    actionSha256: digest.digest('hex'),
    elapsedMs: Math.round(performance.now() - started),
  };
  if (!frames) return {stats};
  const result = outcome === 'draw' ? `达到 ${MAX_TURNS} 回合上限，平局` :
    `${state.winner ? '红方' : '蓝方'}攻占对方主城，${state.turn} 回合结束`;
  const title = seat === 0 ? `参赛程序 vs ${opponent.name}` : `${opponent.name} vs 参赛程序`;
  return {stats, replay: {
    title: `练习 · ${title}`, rules: config.rules, seed, width: grid[0].length, height: grid.length,
    frames, result, training: stats,
  }};
}

function withBot(config, source, execute) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cricket-training-'));
  const runner = path.join(dir, 'runner.js');
  const cleanup = () => fs.rmSync(dir, {recursive: true, force: true});
  process.once('exit', cleanup);
  return (async () => {
    try {
      fs.writeFileSync(runner, config.runner);
      fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}\n');
      fs.writeFileSync(path.join(dir, 'bot.js'), source);
      return await execute(runner);
    } finally {
      cleanup();
      process.removeListener('exit', cleanup);
    }
  })();
}

function publicStats({elapsedMs, ...stats}) { return stats; }

async function batch(config, source, onResult = () => {}) {
  return withBot(config, source, async runner => {
    const games = [];
    for (const game of config.games) {
      const {stats} = await play(config, runner, game, false);
      games.push(stats);
      onResult(stats);
    }
    return games;
  });
}

module.exports = {suite, sha256, withBot, play, batch, publicStats};
