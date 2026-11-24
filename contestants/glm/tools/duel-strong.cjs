#!/usr/bin/env node
'use strict';

// ---------------------------------------------------------------------------
// 强敌档评测：对真实参赛稿打满一圈，看「真的强」还是只是「会走棋」。
//
// 为什么独立成脚本、不进 train.js 的固定六局：
//   training/ 下所有文件都参与 suite() 的 fingerprint。往任何一份上加
//   一行，历史练习记录就作废。固定六局是官方唯一可复现的口径，不能动。
//   （教训实录：把 coachStyles 塞进 opponents.js，指纹 940296ae 直接变
//   31322b71。已回滚，无记录丢失。）
//
// 口径与官方六局完全对齐：同冻结引擎、同 seed-random 注入、同
// MAX_TURNS=1800 / TURN_MS=2000 / MATCH_MS=60s、同「打满无 winner 按领地
// 分胜负」规则。所以这里的 7/24 可以和 6/6 直接放在一起看。
//
// 用法：
//   node tools/duel-strong.cjs                  # 4 教练 × 3 图 × 2 席位 = 24 局
//   node tools/duel-strong.cjs luna terra        # 只打指定教练
// ---------------------------------------------------------------------------

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
const {performance} = require('node:perf_hooks');

// 官方常量（training/match.js 第 11-13 行），刻意不引文件以免隐式依赖
const MAX_TURNS = 1800;
const TURN_MS = 2000;
const MATCH_MS = 60000;
const requestTimeout = '启动、重置或动作超过 2 秒未响应';
const matchTimeout = '超过单局 60 秒上限';

const ROOT = path.join(__dirname, '..');
const TRAINING = path.join(ROOT, 'training');
const COACH_DIR = path.join(ROOT, 'coaches');

const COACH_IDS = process.argv.length > 2
  ? process.argv.slice(2)
  : ['luna', 'sol', 'terra', 'sol6'];

// --- 教练加载（与 arena.cjs 同法：CommonJS 源码 + 静音 console）--------------
function loadCoach(id) {
  const file = path.join(COACH_DIR, `${id}.js`);
  if (!fs.existsSync(file)) return null;
  const module = {exports: {}};
  new Function('module', 'exports', 'require', 'console', fs.readFileSync(file, 'utf8'))(
    module, module.exports, require, {log() {}, error() {}, warn() {}}
  );
  return typeof module.exports.act === 'function' ? module.exports : null;
}

// --- 参赛 bot 子进程：协议与 training/match.js 的 BotProcess 一致 -------------
// runner.js 回的是不带前缀的裸 JSON 行（{ok:true} / {action:[...]} / {error:...}）。
class BotProcess {
  constructor(runner, seed) {
    this.started = performance.now();
    this.deadline = this.started + MATCH_MS;
    const env = {...process.env, ARENA_PRACTICE_SEED: String(seed)};
    delete env.NODE_OPTIONS;
    this.child = spawn(process.execPath,
      ['--require', path.join(TRAINING, 'seed-random.js'), runner],
      {cwd: path.dirname(runner), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
    this.buffer = '';
    this.stderr = '';
    this.pending = null;
    this.failure = null;
    this.stopping = false;
    this.child.stderr.setEncoding('utf8').on('data', t => { this.stderr = (this.stderr + t).slice(-2048); });
    this.child.stdout.setEncoding('utf8').on('data', t => this.receive(t));
    this.child.stdin.on('error', e => this.fail(e.message));
    this.child.on('error', e => this.fail(e.message));
    this.child.once('exit', (code, signal) => {
      if (!this.stopping) this.fail(`程序提前退出（${code ?? signal}）`);
    });
    this.watchdog = setTimeout(() => this.expire(matchTimeout),
      Math.max(0, Math.ceil(this.deadline - performance.now())));
    this.onExit = () => this.child.kill('SIGKILL');
    process.once('exit', this.onExit);
  }
  receive(text) {
    this.buffer += text;
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      if (!this.pending) continue;
      const {pending} = this;
      this.pending = null;
      try { pending.resolve(JSON.parse(line) ?? {}); }
      catch { pending.resolve({error: `无法解析回复：${line.slice(0, 120)}`}); }
    }
  }
  fail(message) {
    this.failure ||= new Error(this.stderr.trim() ? `${message}\n${this.stderr.trim()}` : message);
    const {pending} = this;
    this.pending = null;
    if (pending) pending.resolve({ok: false, error: this.failure.message});
  }
  expire(message) { this.fail(message); this.child.kill('SIGKILL'); }
  request(payload) {
    if (this.failure) return Promise.resolve({ok: false, error: this.failure.message});
    return new Promise(resolve => {
      this.pending = {resolve};
      this.child.stdin.write(JSON.stringify(payload) + '\n');
      setTimeout(() => {
        if (this.pending) this.expire(requestTimeout);
      }, TURN_MS);
    });
  }
  close(ok) {
    this.stopping = true;
    clearTimeout(this.watchdog);
    process.removeListener('exit', this.onExit);
    const finished = new Promise(resolve => this.child.once('close', () => resolve()));
    this.child.stdin.end();
    return finished.then(() => {
      if (ok && this.failure) throw this.failure;
      return !this.failure;
    });
  }
}

function validAction(action, observation) {
  if (!Array.isArray(action) || action.length !== 5 || !action.every(Number.isInteger)) return false;
  const [pass, r, c, dir, split] = action;
  return (pass === 0 || pass === 1) && (split === 0 || split === 1) &&
    dir >= 0 && dir <= 3 && r >= 0 && r < observation.armies.length &&
    c >= 0 && c < observation.armies[0].length;
}

// --- 主循环 -------------------------------------------------------------------
async function main() {
  const core = require(path.join(TRAINING, 'core', 'standard.js'));
  const maps = require(path.join(TRAINING, 'maps.json'));
  // 只读官方套题（指纹打印出来给人看，证明六局口径没被动过）
  const official = require(path.join(TRAINING, 'match.js')).suite(ROOT, 'standard');

  const styles = COACH_IDS.map(id => ({id, api: loadCoach(id)})).filter(s => s.api);
  if (!styles.length) { console.error('coaches/ 下没有可用的教练'); process.exit(2); }

  const botSource = fs.readFileSync(path.join(ROOT, 'bot.js'));
  const runner = official.runner; // 官方 runner.js 源码（cwd 相对 require 不受影响）
  const mapBySeed = new Map(maps.maps.map(m => [m.seed, m]));
  const rngFor = id => createHash('sha256')
    .update('cricket-arena/duel-rc1/public-practice-rng/1:coach-' + id)
    .digest().readUInt32LE(0);

  // 临时目录：runner + bot 一起进去（官方 withBot 的做法），用后即删
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cricket-strong-'));
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    // 逐文件删（不递归）：本目录只有 runner/bot/package 三个文件
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  };
  process.once('exit', cleanup);
  const runnerPath = path.join(dir, 'runner.js');
  fs.writeFileSync(runnerPath, runner);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}');
  fs.writeFileSync(path.join(dir, 'bot.js'), botSource);

  console.log('强敌档评测 · 对真实参赛稿');
  console.log(`  官方六局指纹 ${official.fingerprint.slice(0, 16)}（不受本脚本影响，直读 training/match.js 的 suite()）`);
  console.log(`  对手：${styles.map(s => s.id).join('、')}   地图：${maps.maps.map(m => m.seed).join('/')}   口径 1800 回合 / 60s`);
  console.log('');

  let wins = 0, total = 0;
  const byCoach = Object.create(null);

  for (const {id, api} of styles) {
    byCoach[id] = {w: 0, n: 0};
    for (const seed of maps.maps.map(m => m.seed)) {
      for (let seat = 0; seat < 2; seat++) {
        if (typeof api.reset === 'function') api.reset();
        const map = mapBySeed.get(seed);
        const state = core.createGame(map.grid);
        const bot = new BotProcess(runnerPath, rngFor(id));
        let faultNote = '';
        try {
          const resetOk = await bot.request({type: 'reset', seed, player: seat});
          if (resetOk.ok !== true) throw new Error(resetOk.error || 'reset 未确认');
          while (state.turn < MAX_TURNS && state.winner < 0) {
            const observation = core.observe(state, seat);
            const {action, error} = await bot.request({type: 'act', observation});
            if (error || !validAction(action, observation)) {
              faultNote = error || '动作编码或坐标非法';
              break;
            }
            const other = api.act(core.observe(state, 1 - seat));
            const actions = seat === 0 ? [action, other] : [other, action];
            core.step(state, actions);
          }
        } catch (error) {
          faultNote = error.message;
        } finally {
          await bot.close(false).catch(() => {});
        }
        const mine = core.observe(state, seat).owned_land_count;
        const theirs = core.observe(state, 1 - seat).owned_land_count;
        const decided = state.winner >= 0 || !faultNote;
        const won = state.winner >= 0 ? state.winner === seat : decided && mine > theirs;
        const draw = state.winner < 0 && decided && mine === theirs;
        const score = won ? 1 : draw ? 0.5 : 0;
        wins += score; total++;
        byCoach[id].w += score; byCoach[id].n++;
        const mark = won ? '胜' : draw ? '平' : '负';
        const end = state.winner >= 0
          ? (state.winner === seat ? `夺主城（${state.turn} 回合）` : `主城 ${state.turn} 回合被夺`)
          : `${state.turn} 回合打满`;
        console.log(`  ${id.padEnd(6)} 图${seed} ${seat === 0 ? '蓝' : '红'} ${mark}  ${String(mine).padStart(3)}:${String(theirs).padStart(3)}  ${end}${faultNote && !decided ? '  ✗ ' + faultNote : ''}`);
      }
    }
    console.log('');
  }

  console.log(`合计 ${wins}/${total}  （${(wins / total * 100).toFixed(0)}%）`);
  for (const [id, r] of Object.entries(byCoach)) {
    console.log(`  ${id.padEnd(6)} ${r.w}/${r.n}  （${(r.w / r.n * 100).toFixed(0)}%）`);
  }
  cleanup();
}

main().catch(error => { console.error(error.stack || error.message); process.exit(1); });
