'use strict';
// 四人混战调度器 —— 本地竞技场的 /api/ffa 与 /api/ffa/replay 由这里提供。
//
// 为什么单独一个文件：tools/arena.cjs 只处理双人局，四人局需要自己的
// 席位轮换、四人榜单和四人回放。把它放在这个文件里，双人那套（沙箱、
// 天梯、投稿）一行都不用碰。
//
// 对局本身不是在这里重写的：每一局都由已冻结的四人内核
// starter-ffa/engine/core.js 执行（rules cricket-arena/ffa-standard-1.0.0，
// core-runtime.js SHA 1b5d7deb…）。这里只负责「谁来安排对局」：
// 给四席各自的视野、收集动作、按 2 秒硬截止推进 tick、记录帧。
//
// 两种 bot 接口（这个项目的历史包袱，必须区分）：
//   现代  starter-ffa/coaches/*.js、starter-ffa/bot.js 读二维
//         armies[row][col]
//   旧版  starter-ffa/opponents/*.js 读一维 armies[i] + h/w
// 内核 viewFor() 给的是**一维**数组，所以现代接口由 toModernView() 折成
// 二维，旧版接口直接拿原样。动作反过来：现代返回 [pass,row,col,dir,split]
// 五整数，旧版返回 [row,col,dir,splitBool]，两者都归一成内核要的
// [row,col,direction,splitBoolean]（4 元素，split 必须是 boolean）。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {Worker} = require('node:worker_threads');
const {performance} = require('node:perf_hooks');
const {pathToFileURL} = require('node:url');

const ROOT = path.join(__dirname, '..');
const FFA_DIR = path.join(ROOT, 'starter-ffa');
const ENGINE_FILE = path.join(FFA_DIR, 'engine', 'core.js');

const RULES = 'cricket-arena/ffa-standard-1.0.0';
const SEATS = 4;
const DEFAULT_TURNS = 600;

// 与双人局同一套护栏：单个动作 2 秒硬截止，单局 60 秒上限，128 MB。
const ACTION_TIMEOUT_MS = 2000;
const MATCH_TIMEOUT_MS = 60000;
const OLD_GEN_MB = 128;

// 一帧 18×18 = 324 格 × N 席视野，原始体积约 30 KB。打满 600 回合就有
// 四人局逐回合记录 stride=1 的完整帧；落盘时由 ArenaStore 转成 delta-v1
//  gzip 回放，观赛页的回合号取自 frames[i].turn，仍然是真实回合号。
// 一轮 24 个席位排列共用的地图种子起点。地图只在跑完一整轮后换一次。
const BASE_SEED = 11;

// 一局 600 回合的四人局要一到两秒，而抢同一个 store 的两次点击不能拿到
// 同一个席位排列，所以对局在服务器内串行排队。
let ffaQueue = Promise.resolve();
// 排队中但还没落库的对局数。不比这个数，两次连点会拿到同一个排列。
let ffaPending = 0;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ---------------------------------------------------------------- engine
//
// starter-ffa 是 "type": "module"，core.js 只有 ESM 的 export default，
// 所以从 CJS 里只加载一次、缓存起来。
let enginePromise = null;
function engine() {
  if (!enginePromise) enginePromise = import(pathToFileURL(ENGINE_FILE).href).then((m) => m.default || globalThis.GPEngine);
  return enginePromise;
}

// mapSeed 是起始包里已有的「四席出生距离公平」采样器（shared.mjs）。
// 复用它而不是再写一遍：出生位太近的对局没有意义。
let mapSeedFn = null;
async function fairSeed(seed, size) {
  if (!mapSeedFn) {
    const mod = await import(pathToFileURL(path.join(FFA_DIR, 'shared.mjs')).href);
    mapSeedFn = mod.mapSeed;
  }
  return mapSeedFn(seed, size);
}

// ---------------------------------------------------------------- roster
//
// 四人局只能用真正读四人观察的稿子。双人陪练（starter/starter-standard
// 的 coaches）和经典展示稿（web/classic/bots）都不在这个名单里：它们的
// 观察形状与四人规则不符，混进来只会得到一局全员等待的假对局。
function loadFfaRoster() {
  const out = [];

  const push = (entry) => {
    const bytes = fs.readFileSync(entry.file);
    if (entry.sha256 && sha256(bytes) !== entry.sha256) return; // 摘要不符：拒绝执行
    out.push({
      id: entry.id,
      name: entry.name,
      file: entry.file,
      code: bytes.toString('utf8'),
      api: entry.api,
      kind: entry.kind,
      tier: entry.tier || '',
    });
  };

  // 官方四人陪练：读现代二维接口，真会进攻。
  const coaches = path.join(FFA_DIR, 'coaches');
  try {
    const roster = JSON.parse(fs.readFileSync(path.join(coaches, 'roster.json'), 'utf8'));
    for (const e of roster.entries || []) {
      const file = path.join(coaches, e.id + '.js');
      if (!fs.existsSync(file)) continue;
      push({id: 'ffa-coach:' + e.id, name: e.name || e.id, file, api: 'modern', kind: 'coach', tier: e.label, sha256: e.sha256});
    }
  } catch {}

  // 起始包自带的三个旧血统陪练：读一维接口。留在这里是为了让四人场
  // 也有「好打」的对手，但它们是更弱的一套。
  const opponents = path.join(FFA_DIR, 'opponents');
  try {
    const roster = JSON.parse(fs.readFileSync(path.join(opponents, 'roster.json'), 'utf8'));
    for (const e of roster) {
      const file = path.join(opponents, e.id + '.js');
      if (!fs.existsSync(file)) continue;
      push({id: e.id, name: e.originalName || e.name || e.id, file, api: 'show1', kind: 'opponent', tier: e.group, sha256: e.sha256});
    }
  } catch {}

  // 四人赛道的参赛稿。
  const entries = path.join(ROOT, 'training', 'authoring-v3', 'ffa', 'workspace', 'entries');
  if (fs.existsSync(entries)) {
    for (const name of fs.readdirSync(entries)) {
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(name)) continue;
      const file = path.join(entries, name, 'bot.js');
      if (!fs.existsSync(file)) continue;
      const size = fs.statSync(file).size;
      if (size === 0 || size > 65536) continue;
      push({id: name, name: name + '（四人参赛稿）', file, api: 'modern', kind: 'entry'});
    }
  }

  return out;
}

// ---------------------------------------------------------------- sandbox
//
// 比双人局那份多给几个定型数组：四人陪练用 Int16Array / Float32Array /
// Int8Array 做 BFS 和势场，双人沙箱的白名单里没有它们，稿子会在第一次
// 决策时抛错，然后整局变成「全员等待」。
//
// 一个 bot 一个常驻 worker：编译一次，之后每步只是一次消息往返。
// 每次动作新建线程会让 600 回合的对局慢二三十倍，这一点在双人局里已经
// 量过，不要在四人局重犯。超时就 terminate 掉，下一次 ask 重新拉起，
// 挂死的稿子既不能拖住比赛也不能继续跑。
const WORKER_SOURCE = `
const {parentPort, workerData} = require('node:worker_threads');
const vm = require('node:vm');
const noop = () => {};
const module = {exports: {}};
const sandbox = {
  module,
  exports: module.exports,
  console: {log: noop, error: noop, warn: noop, info: noop, debug: noop},
  Math, JSON, Date, Array, Object, String, Number, Boolean, Map, Set, RegExp,
  Error, TypeError, RangeError, isNaN, isFinite, parseInt, parseFloat,
  ArrayBuffer, DataView, Uint8Array, Uint8ClampedArray,
  Int8Array, Uint16Array, Int16Array, Int32Array, Uint32Array,
  Float32Array, Float64Array,
};
try {
  vm.createContext(sandbox);
  vm.runInContext(workerData.code, sandbox, {timeout: workerData.compileMs, filename: 'bot.js'});
  let api = null;
  if (module.exports && typeof module.exports.act === 'function') api = module.exports;
  else if (typeof sandbox.act === 'function') api = {act: sandbox.act, reset: sandbox.reset};
  if (!api) throw new Error('bot 必须导出 act(observation)');
  if (typeof api.reset === 'function') {
    try { api.reset(); } catch (error) { /* reset 坏了不该阻塞对局 */ }
  }
  parentPort.on('message', (observation) => {
    try {
      const action = api.act(observation);
      if (action && typeof action.then === 'function') throw new Error('act 必须同步返回');
      parentPort.postMessage({ok: true, action: action === undefined ? null : action});
    } catch (error) {
      parentPort.postMessage({ok: false, error: String((error && error.message) || error)});
    }
  });
  parentPort.postMessage({ok: true, ready: true});
} catch (error) {
  parentPort.postMessage({ok: false, error: String((error && error.message) || error), ready: true});
}
`;

class SeatRunner {
  constructor(label, code) {
    this.label = label;
    this.code = code;
    this.worker = null;
    this.ready = false;
    this.faults = 0;
    this.lastError = null;
  }

  spawn() {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {code: this.code, compileMs: ACTION_TIMEOUT_MS},
      resourceLimits: {maxOldGenerationSizeMb: OLD_GEN_MB},
    });
    this.worker = worker;
    this.ready = false;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        this.kill();
        finish({ok: false, error: '加载超时'});
      }, ACTION_TIMEOUT_MS);
      const onMessage = (msg) => {
        if (msg && msg.ready) {
          this.ready = Boolean(msg.ok);
          worker.off('message', onMessage);
          finish(msg.ok ? {ok: true} : {ok: false, error: msg.error});
        }
      };
      worker.on('message', onMessage);
      worker.once('error', (err) => {
        this.kill();
        finish({ok: false, error: String((err && err.message) || err)});
      });
      worker.once('exit', () => {
        if (this.worker === worker) {
          this.worker = null;
          this.ready = false;
        }
        finish({ok: false, error: 'worker 提前退出'});
      });
    });
  }

  kill() {
    const w = this.worker;
    this.worker = null;
    this.ready = false;
    if (w) {
      w.removeAllListeners('message');
      w.removeAllListeners('error');
      w.removeAllListeners('exit');
      w.terminate().catch(() => {});
    }
  }

  async ensure() {
    if (this.worker && this.ready) return {ok: true};
    this.kill();
    return this.spawn();
  }

  async ask(observation) {
    const started = await this.ensure();
    if (!started.ok) {
      this.fault();
      return {ok: false, error: '加载失败：' + started.error};
    }
    const worker = this.worker;
    if (!worker) {
      this.fault();
      return {ok: false, error: 'worker 不可用'};
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        resolve(result);
      };
      const timer = setTimeout(() => {
        this.kill();
        finish({ok: false, error: '动作超时'});
      }, ACTION_TIMEOUT_MS);
      const onMessage = (msg) => {
        if (msg && msg.ready) return;
        finish(msg);
      };
      const onError = (err) => {
        this.kill();
        finish({ok: false, error: String((err && err.message) || err)});
      };
      worker.on('message', onMessage);
      worker.once('error', onError);
      worker.postMessage(observation);
    });
  }

  fault(message) {
    this.faults++;
    if (!this.lastError && message) this.lastError = message;
  }
}

// ---------------------------------------------------------------- views

// 现代二维接口：内核给一维，陪练要 armies[row][col]。
function toModernView(view) {
  const {h, w} = view;
  const rows = (flat) => {
    const out = new Array(h);
    for (let r = 0; r < h; r++) out[r] = Array.from(flat.slice(r * w, (r + 1) * w));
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

const viewFor = (view, bot) => (bot.api === 'show1' ? view : toModernView(view));

// ---------------------------------------------------------------- actions
//
// 归一成内核要的 [row, col, direction, splitBoolean]。认不出来的返回
// null（= 等待），同时由调用方记一次故障 —— 把垃圾和故意等待分开。
function toCoreAction(action) {
  if (action === null || action === undefined) return {ok: true, action: null, waited: true};
  if (!Array.isArray(action)) return {ok: false, action: null};
  if (action.length === 5) {
    // 现代接口：[pass, row, col, dir, splitInt]
    const [pass, row, col, dir, split] = action;
    if (![pass, row, col, dir, split].every(Number.isInteger)) return {ok: false, action: null};
    if (pass !== 0) return {ok: true, action: null, waited: true};
    if (row < 0 || col < 0 || dir < 0 || dir > 3 || (split !== 0 && split !== 1)) return {ok: false, action: null};
    return {ok: true, action: [row, col, dir, split === 1], waited: false};
  }
  if (action.length === 4) {
    // 旧版接口：[row, col, dir, splitBool]
    const [row, col, dir, split] = action;
    if (![row, col, dir].every(Number.isInteger)) return {ok: false, action: null};
    if (typeof split !== 'boolean') return {ok: false, action: null};
    if (row < 0 || col < 0 || dir < 0 || dir > 3) return {ok: false, action: null};
    return {ok: true, action: [row, col, dir, split], waited: false};
  }
  return {ok: false, action: null};
}

// ---------------------------------------------------------------- frames
//
// 四人内核没有 frame()（双人内核有）。观赛页要的是
//   {turn, cells:[{terrain, owner, army, supplied, visible[4]}]}
// 所以这里从内核状态和四席视野直接拼一帧。
//
// supplied 恒为 true：四人 1.0.0 没有断粮规则（rules.supply 不存在），
// 画成断供阴影会凭空造出一条不存在的规则。
function buildFrame(state, views) {
  const {H, W, owner, army, isGeneral, isCity} = state;
  const size = H * W;
  const cells = new Array(size);
  for (let i = 0; i < size; i++) {
    const o = owner[i];
    const terrain = o === -2 ? 'mountain' : isGeneral[i] ? 'general' : isCity[i] ? 'city' : 'plain';
    const visible = new Array(state.N);
    for (let p = 0; p < state.N; p++) visible[p] = Boolean(views[p] && views[p].visible && views[p].visible[i]);
    cells[i] = {
      terrain,
      owner: o < 0 ? -1 : o,
      army: terrain === 'mountain' ? 0 : army[i],
      supplied: true,
      visible,
    };
  }
  return {turn: state.time, cells};
}

function landOf(state, seat) {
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

// 名次：先被淘汰的靠后，活到最后的靠前；同时存活则比领地，再比兵力，
// 最后落回席位号，保证排序是确定的。
function rankSeats(state, eliminatedAt) {
  const stats = [];
  for (let seat = 0; seat < state.N; seat++) {
    const {land, troops} = landOf(state, seat);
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
    // 完全并列（回合打满且领地兵力都一样）就同名次，算平局。
    ranks[i] = key === lastKey ? last : i + 1;
    last = ranks[i];
    lastKey = key;
  });
  return ordered.map((s, i) => ({...s, rank: ranks[i]}));
}

// ---------------------------------------------------------------- schedule
//
// 席位公平：四个出生位不可能对称，所以每局按第 k 个排列摆席位，
// k 由「已有多少局四人局」决定，连续 24 局刚好把 4 席的全部 24 种排列
// 跑一遍。match.seats 记下谁坐第几席，榜单按名次统计而不是按席位。
function permutationFor(seats, index) {
  const perm = [];
  const pool = [...seats];
  let n = index % 24;
  // 阶乘进制展开：把 0..23 映射成 4 个元素的排列。
  const factorial = [6, 2, 1, 1];
  for (let i = 0; i < 4 && pool.length; i++) {
    const step = factorial[i] || 1;
    const pick = Math.floor(n / step) % pool.length;
    n -= pick * step;
    perm.push(pool.splice(pick, 1)[0]);
  }
  while (pool.length) perm.push(pool.shift());
  return perm;
}

function seatsInOrder(bots, rotation) {
  return bots.length === SEATS ? permutationFor(bots, rotation) : bots.slice(0, SEATS);
}

async function playFfa({seats, seed = 11, maxTurns = DEFAULT_TURNS, size = 18, rotation = 0, label = ''} = {}) {
  if (!Array.isArray(seats) || seats.length !== SEATS) throw new Error('四人混战需要恰好四席');
  if (![14, 18, 22].includes(size)) throw new Error('四人地图边长须为 14、18 或 22');
  if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 1800) throw new Error('回合上限须为 1–1800');
  if (new Set(seats.map((s) => s.id || s.name)).size !== SEATS) throw new Error('同一作品不能重复入场');

  const E = await engine();
  const terrainSeed = await fairSeed(seed, size);
  const state = E.createGame({n: SEATS, size, seed: terrainSeed, maxTurns});

  const runners = seats.map((s) => new SeatRunner(s.name, s.code));
  const eliminatedAt = new Array(SEATS).fill(Infinity);
  const stride = 1;
  const frames = [];
  const started = performance.now();
  let result = '';
  let stopReason = '';
  let turns = 0;

  try {
    for (;;) {
      // 每回合先让四席都拿到自己的视野，再一起结算。
      const views = [];
      for (let seat = 0; seat < SEATS; seat++) views.push(E.viewFor(state, seat));

      if (state.time % stride === 0 || state.time === 0) frames.push(buildFrame(state, views));

      if (state.done || state.winner >= 0) {
        stopReason = state.reason || 'done';
        result = state.winner >= 0
          ? '第 ' + state.time + ' 回合，' + seats[state.winner].name + ' 夺下最后一席'
          : '打满 ' + state.time + ' 回合，按领地与兵力排名';
        break;
      }
      if (performance.now() - started > MATCH_TIMEOUT_MS) {
        stopReason = 'arena-timeout';
        result = '超过单局 ' + Math.round(MATCH_TIMEOUT_MS / 1000) + ' 秒上限，按当前局面排名';
        break;
      }

      // 一回合的四个动作并行等，但每个都有自己的 2 秒硬截止。
      const replies = await Promise.all(seats.map((bot, seat) => {
        if (state.eliminated[seat]) return Promise.resolve({ok: true, action: null, waited: true});
        return runners[seat].ask(viewFor(views[seat], bot));
      }));

      const actions = [];
      for (let seat = 0; seat < SEATS; seat++) {
        const reply = replies[seat];
        if (!reply.ok) {
          runners[seat].fault(reply.error);
          actions.push(null);
          continue;
        }
        const converted = toCoreAction(reply.action);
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
      }

      const before = [...state.eliminated];
      E.tick(state, actions);
      turns = state.time;
      for (let seat = 0; seat < SEATS; seat++) {
        if (!before[seat] && state.eliminated[seat] && eliminatedAt[seat] === Infinity) eliminatedAt[seat] = state.time;
      }
    }
  } finally {
    // 无论正常结束、抛错还是超时，四把线程都要收掉。
    for (const runner of runners) runner.kill();
  }

  // 收尾帧：抽样步长不一定落在最后一回合，最后局面必须留下来。
  const lastTurn = frames.length ? frames[frames.length - 1].turn : -1;
  if (state.time !== lastTurn) {
    const views = [];
    for (let seat = 0; seat < SEATS; seat++) views.push(E.viewFor(state, seat));
    frames.push(buildFrame(state, views));
  }

  const elapsedMs = Math.round(performance.now() - started);
  const ranked = rankSeats(state, eliminatedAt);
  const rankBySeat = new Array(SEATS);
  for (const row of ranked) rankBySeat[row.seat] = row;

  return {
    width: state.W,
    height: state.H,
    rules: RULES,
    label: '四人混战',
    title: '四人混战 · ' + seats.map((s) => s.name).join(' / ') +
      '（种子 ' + seed + (label ? '，' + label : '') + '）',
    result,
    stopReason,
    seed,
    terrainSeed,
    size,
    rotation,
    maxTurns,
    turns,
    elapsedMs,
    msPerTurn: turns > 0 ? Math.round(elapsedMs / turns) : elapsedMs,
    sampled: false,
    stride,
    seats: seats.map((seat, i) => ({
      name: seat.name,
      seat: i,
      id: seat.id || seat.name,
      rank: rankBySeat[i].rank,
      land: rankBySeat[i].land,
      troops: rankBySeat[i].troops,
      eliminatedAt: Number.isFinite(rankBySeat[i].eliminatedAt) ? rankBySeat[i].eliminatedAt : null,
      faults: runners[i].faults,
      lastError: runners[i].lastError,
    })),
    faults: runners.map((r) => r.faults),
    winner: state.winner >= 0 ? seats[state.winner].name : null,
    frames,
  };
}

// ---------------------------------------------------------------- ratings
//
// 四人局的 Elo。没有直接复用 tools/arena.cjs 的 computeElo：那个函数是
// 为双人局写的 —— 它要求 seats 恰好两个，还从 result 文本里正则抓「蓝方/
// 红方」。四人局一局有四个名次，硬塞进两人公式会读错。
//
// 做法是把一局四人局展开成 6 组两两对局：名次靠前的胜、名次相同算平。
// 这是四人 Elo 的常规展开，好处是「谁赢的多」仍然成立（赢一局等于对三个
// 人各胜一局），而且不需要为名次发明新的权重。常数与双人天梯保持一致：
// 起始 2000，定位期（前 12 局）K=64，之后 K=16。
const ELO_START = 2000;
const ELO_K_PLACEMENT = 64;
const ELO_K_ESTABLISHED = 16;
const PLACEMENT_GAMES = 12;

const isFfaMatch = (m) => typeof m.rules === 'string' && m.rules.includes('ffa');

function ffaStandings(matches) {
  const list = (matches || [])
    .filter((m) => isFfaMatch(m) && m.rated !== false)
    .filter((m) => Array.isArray(m.seats) && m.seats.length === SEATS && m.seats.every((s) => Number.isInteger(s.rank)))
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));

  const rows = new Map();
  const row = (seat) => {
    const name = seat.name;
    if (!rows.has(name)) {
      rows.set(name, {
        id: seat.id || name,
        name,
        model: '',
        played: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        rankSum: 0,
        elo: ELO_START,
        peak: ELO_START,
        msPerTurnSum: 0,
        msPerTurnWeight: 0,
        history: [],
      });
    }
    return rows.get(name);
  };

  for (const m of list) {
    const seats = m.seats.map((s) => ({...s, row: row(s)}));
    // 6 组两两对抗
    for (let i = 0; i < seats.length; i++) {
      for (let j = i + 1; j < seats.length; j++) {
        const a = seats[i];
        const b = seats[j];
        const scoreA = a.rank < b.rank ? 1 : a.rank > b.rank ? 0 : 0.5;
        const scoreB = 1 - scoreA;
        const expA = 1 / (1 + 10 ** ((b.row.elo - a.row.elo) / 400));
        const kA = a.row.played < PLACEMENT_GAMES ? ELO_K_PLACEMENT : ELO_K_ESTABLISHED;
        const kB = b.row.played < PLACEMENT_GAMES ? ELO_K_PLACEMENT : ELO_K_ESTABLISHED;
        a.row.elo += kA * (scoreA - expA);
        b.row.elo += kB * (scoreB - (1 - expA));
      }
    }

    const msPerTurn = Number.isFinite(m.msPerTurn) ? m.msPerTurn : null;
    for (const s of seats) {
      const r = s.row;
      r.played++;
      if (s.rank === 1) r.wins++;
      else if (seats.some((o) => o !== s && o.rank === s.rank)) r.draws++;
      else r.losses++;
      r.rankSum += s.rank;
      r.peak = Math.max(r.peak, r.elo);
      r.history.push({at: m.at || null, elo: Math.round(r.elo), rank: s.rank});
      if (r.history.length > 50) r.history.shift();
      if (msPerTurn != null) {
        r.msPerTurnSum += msPerTurn * Math.max(1, m.turns || 1);
        r.msPerTurnWeight += Math.max(1, m.turns || 1);
      }
    }
  }

  const isProbeName = (name) => /^(?:acc-|probe(?:（|$)|tmpv(?:（|$)|lazy(?:（|$))/i.test(String(name || '').trim());
  return [...rows.values()]
    .filter((r) => !isProbeName(r.name))
    .map((r) => ({
      id: r.id,
      name: r.name,
      model: r.model,
      played: r.played,
      wins: r.wins,
      draws: r.draws,
      losses: r.losses,
      elo: Math.round(r.elo),
      peak: Math.round(r.peak),
      provisional: r.played < PLACEMENT_GAMES,
      placementGames: PLACEMENT_GAMES,
      avg_rank: r.played ? r.rankSum / r.played : null,
      ms_per_turn: r.msPerTurnWeight ? Math.round(r.msPerTurnSum / r.msPerTurnWeight) : null,
      history: r.history,
    }))
    .sort((x, y) => y.elo - x.elo || y.wins - x.wins || x.name.localeCompare(y.name))
    .map((r, i) => ({...r, rank: i + 1}));
}

// ---------------------------------------------------------------- api

function pickSeats(store) {
  const bots = loadFfaRoster();
  if (bots.length < SEATS) return {bots, error: '四人选手库不足四位（现有 ' + bots.length + ' 位）'};
  const coaches = bots.filter((b) => b.kind === 'coach');
  const pool = coaches.length >= SEATS ? coaches : bots;
  return {bots, pool, error: null};
}

function recordMatch(store, match) {
  // 复用 store.addMatch 的去重与轮转回收，但把抽样信息与真实回合数补上：
  // addMatch 用 frames.length-1 当回合数，抽样后这个数会偏小。
  const id = store.addMatch(match);
  const stored = store.match(id);
  if (stored) {
    stored.turns = match.turns;
    stored.sampled = match.sampled;
    stored.stride = match.stride;
    stored.msPerTurn = match.msPerTurn;
    stored.elapsedMs = match.elapsedMs;
    stored.winner = match.winner;
    stored.stopReason = match.stopReason;
    stored.seatOrder = `r${match.rotation}`;
    try {
      if (typeof store.markMatchDirty === 'function') store.markMatchDirty(id);
      else store.save('matches', 'matches.json');
    } catch {}
  }
  return id;
}

function ffaMatches(store) {
  return (store.matches || []).filter(isFfaMatch);
}

// 主入口。返回 true 表示这条路由归四人混战处理，false 表示不是。
// arena.cjs 只在 handleApi 里调用一次，其余逻辑都留在这个文件。
// req 是可选的：arena.cjs 传进来只为了看 method，不传也能工作。
function mountFfaApi({json, res, url, store, req}) {
  const p = url.pathname;
  if (!p.startsWith('/api/ffa')) return false;
  const method = req && req.method ? req.method : 'GET';

  if (p === '/api/ffa') {
    const body = typeof store.cachedResponse === 'function'
      ? store.cachedResponse('ffa-standings', () => {
        const list = ffaMatches(store);
        const standings = ffaStandings(list);
        const played = list.filter((m) => m.rated !== false).length;
        return {
          standings,
          note: '共 ' + standings.length + ' 位选手 · ' + played + ' 场已记录的四人局',
          rules: RULES,
          seats: SEATS,
          rotation: played % 24,
          recorded: list.length,
        };
      })
      : (() => {
        const list = ffaMatches(store);
        const standings = ffaStandings(list);
        const played = list.filter((m) => m.rated !== false).length;
        return {standings, note: '共 ' + standings.length + ' 位选手 · ' + played + ' 场已记录的四人局', rules: RULES, seats: SEATS, rotation: played % 24, recorded: list.length};
      })();
    return json(res, 200, body), true;
  }

  if (p === '/api/ffa/manifest') {
    let manifest = null;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(FFA_DIR, 'manifest.json'), 'utf8'));
    } catch {}
    const roster = loadFfaRoster().map((b) => ({id: b.id, name: b.name, api: b.api, kind: b.kind}));
    return json(res, 200, {
      rules: RULES,
      version: manifest ? manifest.version : null,
      core_sha256: manifest ? manifest.core_sha256 : null,
      runtime_sha256: manifest ? manifest.runtime_sha256 : null,
      seats: SEATS,
      bots: roster,
    }), true;
  }

  if (p === '/api/ffa/replay') {
    const id = url.searchParams.get('id');
    const list = ffaMatches(store);
    const withFrames = list.filter((m) => m.hasReplay || (Array.isArray(m.frames) && m.frames.length));
    let m = null;
    if (id) m = list.find((x) => x.id === id) ? store.loadReplay(id) : null;
    else m = withFrames[0] ? store.loadReplay(withFrames[0].id) : null;

    if (!m) {
      // 没有对局不是错误：观赛页要能看到「为什么还是空的」。
      const bots = loadFfaRoster();
      return json(res, 200, {
        width: 0,
        height: 0,
        rules: RULES,
        title: '四人混战',
        result: '',
        seats: [],
        frames: [],
        sample: false,
        message: list.length
          ? '已记录的四人局回放文件已被回收，只剩摘要。'
          : '四人混战还没有记录的对局。选手库里有 ' + bots.length + ' 位四人稿（' +
            bots.map((b) => b.name).join('、') + '），用 POST /api/ffa/run 安排一局。',
      }), true;
    }
    if (!Array.isArray(m.frames) || !m.frames.length) {
      return json(res, 200, {
        width: 0,
        height: 0,
        rules: m.rules,
        title: m.seats.map((s) => s.name).join(' / '),
        result: m.result,
        seats: m.seats,
        frames: [],
        message: '这份回放文件已被回收，只剩摘要：' + m.result,
      }), true;
    }
    const width = Math.round(Math.sqrt(m.frames[0].cells.length));
    return json(res, 200, {
      width,
      height: width,
      rules: m.rules,
      title: m.seats.map((s) => s.name).join(' / ') + ' · 种子 ' + m.seed,
      result: m.result,
      seats: m.seats,
      seed: m.seed,
      turns: m.turns,
      sampled: Boolean(m.sampled),
      stride: m.stride || 1,
      frameEncoding: m.frameEncoding,
      frameCount: m.frameCount,
      events: m.events || [],
      at: m.at,
      frames: m.frames,
    }), true;
  }

  if (p === '/api/ffa/run') {
    if (method !== 'POST') return json(res, 405, {error: '需要 POST'}), true;
    const {pool, error} = pickSeats(store);
    if (error) return json(res, 503, {error}), true;
    const played = ffaMatches(store).length + ffaPending;
    const rotation = played % 24;
    const round = Math.floor(played / 24);
    const ordered = seatsInOrder(pool, rotation);
    const rawSeed = url.searchParams.get('seed');
    const seedParam = rawSeed === null || rawSeed === '' ? null : Number(rawSeed);
    const seed = Number.isInteger(seedParam) && seedParam >= 0 ? seedParam : BASE_SEED + round;
    const rawTurns = url.searchParams.get('turns');
    const turnsParam = rawTurns === null || rawTurns === '' ? null : Number(rawTurns);
    const maxTurns = [600, 1200, 1800].includes(turnsParam) ? turnsParam : DEFAULT_TURNS;
    // 一局 600 回合的四人局需要几秒，超出了页面点击能等的范围，所以这里
    // 把结果挂在 store 上异步跑完；调用方立刻拿到「已安排」。
    res.writeHead(202, {'Content-Type': 'application/json; charset=utf-8'});
    res.end(JSON.stringify({
      accepted: true,
      seed,
      maxTurns,
      rotation,
      seats: ordered.map((b) => b.name),
      message: '已安排一局四人混战（第 ' + rotation + ' 号席位排列，地图 ' + round + '），完成后会出现在榜单与回放里。',
    }));
    // 同一张地图的 24 个排列必须依次跑完，否则两次点击会拿到同一个
    // 排列、并在 store 里去重成同一局。串行排队，失败也要把队放开。
    ffaPending++;
    ffaQueue = ffaQueue
      .then(() => playFfa({seats: ordered, seed, maxTurns, rotation}))
      .then((match) => recordMatch(store, match))
      .catch((err) => {
        try {
          console.error('[ffa] 对局失败：' + String((err && err.message) || err));
        } catch {}
      })
      .then(() => {
        ffaPending--;
      });
    return true;
  }

  // /api/ffa 下的其它路径不归这里管，交给 arena.cjs 的 404。
  return false;
}

module.exports = {playFfa, ffaStandings, mountFfaApi, loadFfaRoster, buildFrame, toCoreAction, permutationFor};
