'use strict';

const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const {opponents, referenceAction} = require('./opponents.js');

const MAX_TURNS = 1800;
const TURN_MS = 2000;
const MATCH_MS = 60000;
const MAX_REPLY = 8192;
const PROFILE = 'cricket-arena/duel-rc1';
const GENERATOR = 'cricket-arena/topology-rc1';
const matchTimeout = '超过单局 60 秒上限';
const requestTimeout = '启动、重置或动作超过 2 秒未响应';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function suite(root, rules) {
  const coreFile = path.join('core', `${rules}.js`);
  const core = require(path.join(__dirname, coreFile));
  const maps = require('./maps.json');
  if (maps.generator !== GENERATOR) throw new Error('固定套题地图生成器不符');
  const runner = fs.readFileSync(path.join(root, 'runner.js'));
  const files = ['match.js', 'opponents.js', 'seed-random.js', 'maps.json', coreFile, 'core/internal.js'];
  const fingerprint = sha256(JSON.stringify([
    '2.0.1', rules, sha256(runner),
    ...files.map(file => [file.replaceAll('\\', '/'), sha256(fs.readFileSync(path.join(__dirname, file)))]),
  ]));
  const games = opponents.flatMap(opponent => [0, 1].map(seat => {
    const {seed} = opponent;
    const map = maps.maps.find(entry => entry.seed === seed);
    if (!map) throw new Error(`缺少公开地图 ${seed}`);
    return {id: `${opponent.id}-${seat === 0 ? 'blue' : 'red'}`, opponent, seat, seed, grid: map.grid};
  }));
  return {core, rules, fingerprint, runner, games, profile: PROFILE, generator: maps.generator,
    maxTurns: MAX_TURNS, matchMs: MATCH_MS, turnMs: TURN_MS};
}

class BotProcess {
  constructor(runner, seed, deadline) {
    this.deadline = deadline;
    this.started = performance.now();
    const env = {...process.env, ARENA_PRACTICE_SEED: String(seed)};
    delete env.NODE_OPTIONS;
    this.child = spawn(process.execPath, ['--require', path.join(__dirname, 'seed-random.js'), runner], {
      cwd: path.dirname(runner), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.buffer = '';
    this.stderr = '';
    this.pending = null;
    this.failure = null;
    this.child.stderr.setEncoding('utf8').on('data', text => {
      this.stderr = (this.stderr + text).slice(-2048);
    });
    this.child.stdout.setEncoding('utf8').on('data', text => this.receive(text));
    this.child.stdin.on('error', error => this.fail(error.message));
    this.child.on('error', error => this.fail(error.message));
    this.child.once('exit', (code, signal) => {
      if (!this.stopping) this.fail(`程序提前退出（${code ?? signal}）`);
    });
    this.closed = new Promise(resolve => this.child.once('close', (code, signal) => resolve({code, signal})));
    this.kill = () => this.child.kill('SIGKILL');
    this.watchdog = setTimeout(() => this.expire(matchTimeout),
      Math.max(0, Math.ceil(deadline - performance.now())));
    process.once('exit', this.kill);
  }

  expire(message) {
    this.fail(message);
    this.kill();
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.child.stderr.destroy();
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
    if (performance.now() >= this.pending.deadline) return this.expire(this.pending.timeout);
    if (reply.error) return this.fail(String(reply.error));
    this.settle(null, reply);
  }

  request(message, started = performance.now()) {
    if (this.failure) throw this.failure;
    const deadline = Math.min(this.deadline, started + TURN_MS);
    const timeout = deadline === this.deadline ? matchTimeout : requestTimeout;
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      this.expire(timeout);
      throw this.failure;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.expire(timeout), Math.ceil(remaining));
      this.pending = {resolve, reject, timer, deadline, timeout};
      this.child.stdin.write(JSON.stringify(message) + '\n');
    });
  }

  async close(success) {
    this.stopping = true;
    if (success) this.child.stdin.end();
    else this.kill();
    try {
      const {code, signal} = await this.closed;
      if (success && this.failure) throw this.failure;
      if (success && code !== 0) throw new Error(`程序未正常退出（${code ?? signal}）`);
    } finally {
      clearTimeout(this.watchdog);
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
  const started = performance.now();
  const deadline = started + MATCH_MS;
  let state, bot;
  const checkDeadline = () => {
    if (performance.now() >= deadline) {
      throw new Error(`${id} · 地图 ${seed} · 回合 ${state?.turn ?? 0}：${matchTimeout}`);
    }
  };
  const digest = createHash('sha256');
  // Public practice RNG is independent of map identity and remains paired
  // across the seat swap. Map seeds are never used to seed contestant RNG.
  const rngSeed = createHash('sha256')
    .update('cricket-arena/duel-rc1/public-practice-rng/1:' + opponent.id)
    .digest().readUInt32LE(0);
  try {
    state = core.createGame(grid);
    const frames = recordFrames ? [core.frame(state)] : null;
    checkDeadline();
    bot = new BotProcess(runner, rngSeed, deadline);
    const reset = await bot.request({type: 'reset', seed, player: seat}, bot.started);
    if (reset.ok !== true) throw new Error('reset 未确认');
    while (state.turn < MAX_TURNS && state.winner < 0) {
      checkDeadline();
      const observation = core.observe(state, seat);
      const {action} = await bot.request({type: 'act', observation});
      if (!validAction(action, observation)) throw new Error('动作编码或坐标非法');
      const other = referenceAction(opponent, core.observe(state, 1 - seat));
      const actions = seat === 0 ? [action, other] : [other, action];
      digest.update(JSON.stringify(actions) + '\n');
      core.step(state, actions);
      if (frames) frames.push(core.frame(state));
      checkDeadline();
    }
    try {
      await bot.close(true);
    } finally {
      bot = null;
    }
    checkDeadline();
    const player = core.observe(state, seat);
    // 胜负判定。
    //
    // 冻结内核只在夺主城时设 winner，所以「打满回合」原本一律判平。
    // 实测发现这是个真漏洞：一个只返回等待的 bot 对官方教练能拿到 5 平 1 负，
    // 而认真下棋的起始包是 3 胜 3 负 —— 平局算半分的话，不动反而更划算。
    // 更极端的一例：Luna 把等待者打到 425:1 的领地比，仍然判平，
    // 因为那一格主城没打下来。占满全图赢不了棋，这不是势均力敌。
    //
    // 内核不能改（冻结 SHA），所以判定放在这一层：回合用完且无 winner 时，
    // 按领地数分高下，只有领地也相等才判平。实测对五组对局验证过，
    // 改判只影响「龟缩保平」那一组，真实的强弱关系完全不变。
    const decideOutcome = () => {
      if (state.winner >= 0) return state.winner === seat ? 'win' : 'loss';
      const mine = player.owned_land_count;
      const theirs = player.opponent_land_count;
      if (mine > theirs) return 'win';
      if (theirs > mine) return 'loss';
      return 'draw';
    };
    const outcome = decideOutcome();
    const captured = state.winner >= 0;
    const stats = {
      id, opponent: opponent.id, seed, seat, turns: state.turn, winner: state.winner, outcome,
      reason: captured ? 'general_capture' : outcome === 'draw' ? 'turn_limit' : 'land_lead',
      land: [player.owned_land_count, player.opponent_land_count],
      army: [player.owned_army_count, player.opponent_army_count],
      actionSha256: digest.digest('hex'),
      elapsedMs: Math.round(performance.now() - started),
    };
    const result = outcome === 'draw' ? `达到 ${MAX_TURNS} 回合上限，平局` :
      `${state.winner ? '红方' : '蓝方'}攻占对方主城，${state.turn} 回合结束`;
    const title = seat === 0 ? `参赛程序 vs ${opponent.name}` : `${opponent.name} vs 参赛程序`;
    const replay = frames && {title: `练习 · ${title}`, rules: config.rules, seed, width: grid[0].length,
      height: grid.length, frames, result, training: stats};
    checkDeadline();
    return {stats, replay, checkDeadline};
  } catch (error) {
    if (bot) await bot.close(false);
    checkDeadline();
    throw new Error(`${id} · 地图 ${seed} · 回合 ${state?.turn ?? 0}：${error.message}`);
  }
}

function withBot(config, source, execute) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cricket-training-'));
  const runner = path.join(dir, 'runner.js');
  const cleanup = () => fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 30});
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
      const {stats, checkDeadline} = await play(config, runner, game, false);
      games.push(stats);
      onResult(stats, checkDeadline);
    }
    return games;
  });
}

module.exports = {suite, sha256, withBot, play, batch, publicStats};
