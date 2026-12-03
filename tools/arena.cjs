'use strict';
// cricket-arena local arena.
//
// Pure Node, zero dependencies. Replaces the lost tools/arena_local.py, which
// needed JAX, numpy and a third_party/generals-bots checkout that no longer
// exist on this machine. The rules are NOT re-implemented here: every match is
// played by the pinned engines that already ship with the starter kits.
//
//   duel   starter-standard/training/core/internal.js   (2.0.1, standard)
//   duel   starter/training/core/internal.js            (2.0.1, supply)
//   ffa    starter-ffa/engine/core.js                   (1.0.0, core-runtime.js)
//
// The output of each match is the viewer frame format the frontend consumes:
//   { width, height, rules, title, result, seats:[{name}], frames:[{turn,cells}] }
//
// Endpoints
//   GET  /api/bots                       available scripts
//   GET  /api/demo                       a scripted exhibition match
//   POST /api/match  {blue,red,seed}     play one duel now
//   GET  /api/gallery[?rules=]           recorded matches, grouped
//   GET  /api/gallery/replay?id=         one recorded match
//   GET  /api/trial?rules=               small league standings
//   GET  /api/trial/replay?id=
//   GET  /api/league                     season standings (submissions)
//   GET  /api/league/replay?file=
//   POST /api/invite                     accept a bot.js submission
//   GET  /api/elo?rules=                 ladder standings
//   GET  /api/elo/replay?id=
//   GET  /api/ffa                        four-seat standings
//   POST /api/ffa/run                     schedule one four-seat match
//   GET  /api/ffa/replay?latest=1|id=
//   GET  /api/rotation                   scheduler state
//
// Safety: everyone's bot runs in a worker thread with a hard per-action
// deadline, and the arena never executes a script that fails the SHA check
// recorded in web/classic/roster.json.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const {Worker} = require('node:worker_threads');
const {spawn} = require('node:child_process');
const {performance} = require('node:perf_hooks');
const mountStateApi = require('./state-api.cjs');
const ffaArena = require('./ffa-arena.cjs');
const nodesApi = require('./nodes.cjs');
const gamesApi = require('./games-api.cjs');
const {writeFileAtomicSync, renameSyncRetry} = require('./atomic-file.cjs');
const {encodeDeltaFrames, expandDeltaFrames, hasDeltaFrames} = require(path.join(__dirname, '..', 'node-kit', 'lib', 'delta-frames.cjs'));
const {duelMapForSeed, generateFallbackGrid} = require(path.join(__dirname, '..', 'node-kit', 'lib', 'duel-map-gen.cjs'));

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const STORE = process.env.ARENA_STORE
  ? path.resolve(process.env.ARENA_STORE)
  : path.join(ROOT, 'artifacts', 'arena');
const PORT = Number(process.env.PORT || 8100);
const HOST = process.env.HOST || '0.0.0.0';

// Maze Tanks（第三个游戏）。平台层在 games/maze-tanks/platform/，懒创建：
// 只有真正起服务时才建（会在空库时排一批种子对局），被 require 时不动。
const MAZE_ROOT = path.join(ROOT, 'games', 'maze-tanks');
let mazeArena = null;
function maze() {
  if (!mazeArena) {
    const {createMazeArena} = require(path.join(MAZE_ROOT, 'platform', 'arena.cjs'));
    mazeArena = createMazeArena({storeDir: STORE, autoSeed: process.env.MAZE_AUTOSEED !== '0'});
  }
  return mazeArena;
}

function ipv4Addresses() {
  const out = [];
  for (const [name, rows] of Object.entries(os.networkInterfaces())) {
    for (const row of rows || []) {
      if (!row || row.internal || row.family !== 'IPv4') continue;
      out.push({name, address: row.address, radmin: row.address.startsWith('26.')});
    }
  }
  return out.sort((a, b) => Number(b.radmin) - Number(a.radmin) || a.address.localeCompare(b.address));
}

const ACTION_TIMEOUT_MS = 2000;
const MATCH_TIMEOUT_MS = 60000;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// nodes.cjs 也用这个全局注册表。统一在 SIGINT/SIGTERM/beforeExit/exit 时冲刷
// 合并写盘队列，避免正常关停丢掉最后一秒多的已结算对局。
function registerPersistenceFlusher(label, fn) {
  const KEY = '__cricketArenaPersistenceFlushers';
  let registry = globalThis[KEY];
  if (!registry) {
    registry = {fns: new Set(), installed: false};
    globalThis[KEY] = registry;
  }
  registry.fns.add({label, fn});
  if (!registry.installed) {
    registry.installed = true;
    const flush = () => {
      for (const row of registry.fns) {
        try { row.fn(); } catch (error) {
          console.error('[persistence] ' + row.label + ' flush failed: ' + String((error && error.message) || error));
        }
      }
    };
    process.once('SIGINT', () => { flush(); process.exit(130); });
    process.once('SIGTERM', () => { flush(); process.exit(143); });
    process.on('beforeExit', flush);
    process.on('exit', flush);
  }
}

// ---------------------------------------------------------------- engines

const ENGINE = {
  standard: {
    label: '双人原版',
    rules: 'cricket-arena/duel-standard-2.0.1',
    dir: path.join(ROOT, 'starter-standard'),
    factory: () => require(path.join(ROOT, 'starter-standard', 'training', 'core', 'standard.js')),
    internal: () => require(path.join(ROOT, 'starter-standard', 'training', 'core', 'internal.js')),
    maps: path.join(ROOT, 'starter-standard', 'training', 'maps.json'),
  },
  supply: {
    label: '双人断粮',
    rules: 'cricket-arena/duel-supply-2.0.1',
    dir: path.join(ROOT, 'starter'),
    factory: () => require(path.join(ROOT, 'starter', 'training', 'core', 'supply.js')),
    internal: () => require(path.join(ROOT, 'starter', 'training', 'core', 'internal.js')),
    maps: path.join(ROOT, 'starter', 'training', 'maps.json'),
  },
};

function duelMaps(kind) {
  const file = ENGINE[kind].maps;
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, 'utf8')).maps || [];
}

// ---------------------------------------------------------------- bots

const ROSTER_FILE = path.join(WEB, 'classic', 'roster.json');
const BOT_DIR = path.join(WEB, 'classic', 'bots');

function loadRoster() {
  const out = [];

  // The published coaches are the real practice opponents: the same four the
  // starter kit's own train.js pits a candidate against, with the hashes its
  // roster.json pins. They speak the native 2-D interface, which is what the
  // starter bot and every submitted bot use. These are the bots that actually
  // produce decisive games (170-804 turns), unlike the Show1-era exhibition
  // bots in web/classic/bots which are a different, weaker lineage.
  for (const kit of ['starter-standard', 'starter', 'starter-ffa']) {
    const rosterFile = path.join(ROOT, kit, 'coaches', 'roster.json');
    if (!fs.existsSync(rosterFile)) continue;
    let roster;
    try {
      roster = JSON.parse(fs.readFileSync(rosterFile, 'utf8'));
    } catch {
      continue;
    }
    for (const entry of roster.entries || []) {
      for (const dir of [path.join(ROOT, kit, 'coaches'), path.join(ROOT, kit, 'coaches', 'duel')]) {
        const file = path.join(dir, entry.id + '.js');
        if (!fs.existsSync(file)) continue;
        const bytes = fs.readFileSync(file);
        if (entry.sha256 && sha256(bytes) !== entry.sha256) continue;
        // Same id in several kits would duplicate an entrant; the content is
        // identical, so first one wins.
        if (out.some((b) => b.id === 'coach:' + entry.id)) break;
        out.push({
          id: 'coach:' + entry.id,
          name: entry.name || entry.id,
          file,
          code: bytes.toString('utf8'),
          kind: 'coach',
          tier: entry.label || '',
        });
        break;
      }
    }
  }

  // Exhibition bots from web/classic/bots, hash-checked against roster.json.
  // These are Show1's lineage: a flatter, weaker set kept for the classic
  // sub-site. They are listed so the old pages keep working, not because they
  // are good practice partners.
  if (fs.existsSync(ROSTER_FILE)) {
    const roster = JSON.parse(fs.readFileSync(ROSTER_FILE, 'utf8'));
    for (const entry of roster) {
      const file = path.join(BOT_DIR, entry.id + '.js');
      if (!fs.existsSync(file)) continue;
      const bytes = fs.readFileSync(file);
      // The frontend refuses a bot whose digest differs; do the same here.
      if (sha256(bytes) !== entry.sha256) continue;
      out.push({id: entry.id, name: entry.name, file, code: bytes.toString('utf8'), kind: 'exhibition'});
    }
  }

  // 正式参赛稿。
  //
  // 两个来源：
  //   contestants/<id>/bot.js                     发给外部 AI 写的工作区
  //   training/authoring-v3/<game>/workspace/entries/<id>/bot.js   旧的工作区布局
  //
  // 两边都用原生二维接口，不用转换就能跑。contestants 优先，因为那是现在
  // 实际在用的一批。
  const contestantsDir = path.join(ROOT, 'contestants');
  if (fs.existsSync(contestantsDir)) {
    const LABEL = {deepseek: 'DeepSeek', glm: 'GLM 5.3', glmflash: 'GLM 5.3 Flash'};
    for (const name of fs.readdirSync(contestantsDir)) {
      const file = path.join(contestantsDir, name, 'bot.js');
      if (!fs.existsSync(file)) continue;
      const bytes = fs.readFileSync(file);
      if (bytes.length === 0 || bytes.length > 65536) continue;
      out.push({
        id: 'contestant-' + name,
        name: LABEL[name] || name,
        file,
        code: bytes.toString('utf8'),
        kind: 'entry',
      });
    }
  }

  for (const area of ['ffa', 'duel']) {
    const dir = path.join(ROOT, 'training', 'authoring-v3', area, 'workspace', 'entries');
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(name)) continue;
      const file = path.join(dir, name, 'bot.js');
      if (!fs.existsSync(file)) continue;
      const bytes = fs.readFileSync(file);
      if (bytes.length === 0 || bytes.length > 65536) continue;
      out.push({
        id: name,
        name: name + '（' + area + ' 参赛稿）',
        file,
        code: bytes.toString('utf8'),
        kind: 'entry',
      });
    }
  }

  return out;
}

// ---------------------------------------------------------------- sandbox
//
// Bot code is untrusted: no filesystem, no network, no timers it controls.
//
// One worker is created per bot and kept alive for the whole match. The first
// version created a fresh worker per action, which cost about 20 ms of thread
// startup each time; at 600 turns x 2 seats that dominated a 28-second match
// while the engine itself needed under a second. A persistent worker compiles
// the bot once and only pays for a message round trip per action.
//
// The deadline is still real: on timeout the worker is terminated outright and
// a fresh one is created for the next action, so a bot that hangs once cannot
// wedge the match or keep running.

const WORKER_SOURCE = `
const {parentPort, workerData} = require('node:worker_threads');
const vm = require('node:vm');
const module = {exports: {}};
const noop = () => {};
const sandbox = {
  module,
  exports: module.exports,
  console: {log: noop, error: noop, warn: noop, info: noop, debug: noop},
  Math, JSON, Date, Array, Object, String, Number, Boolean, Map, Set,
  Uint8Array, Int32Array, Float64Array, Uint32Array,
};
try {
  vm.createContext(sandbox);
  vm.runInContext(workerData.code, sandbox, {timeout: workerData.compileMs, filename: 'bot.js'});
  const api = module.exports && (module.exports.act ? module.exports : sandbox.module.exports);
  if (!api || typeof api.act !== 'function') throw new Error('bot 必须导出 act(observation)');
  const act = api.act;
  // Coaches keep memory between turns (phase, known generals, planned
  // targets), so they expose reset() and the runner calls it once per game.
  // Doing it at load time means the first game is not polluted by whatever a
  // previous game left behind.
  if (typeof api.reset === 'function') {
    try { api.reset(); } catch (error) { /* a broken reset must not block play */ }
  }
  parentPort.on('message', (observation) => {
    try {
      const action = act(observation);
      // Report the value as-is. Turning a non-array into null here would make
      // garbage indistinguishable from a deliberate wait, so the caller could
      // not tell a broken bot from a passive one.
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

class BotRunner {
  constructor(label, code) {
    this.label = label;
    this.code = code;
    this.worker = null;
    this.ready = false;
    this.faults = 0;
  }

  spawn() {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {code: this.code, compileMs: ACTION_TIMEOUT_MS},
      resourceLimits: {maxOldGenerationSizeMb: 128},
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
        // Only clear the slot if it still points at THIS worker; a newer one
        // may already have replaced it.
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
      this.faults++;
      return {ok: false, error: '加载失败：' + started.error};
    }
    const worker = this.worker;
    if (!worker) {
      this.faults++;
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
        // A hung action must not keep running: drop the worker entirely. The
        // next ask() sees this.worker === null and spawns a fresh one.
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
}

// ---------------------------------------------------------------- adapters
//
// Two bot interfaces exist in this project and both must keep working:
//
//   native  what the cores observe() return: 2-D rows (armies[row][col]),
//           owned_cells / opponent_cells / mountains / structures_in_fog /
//           castles / generals as 2-D boolean rows, plus the land/army counts.
//           This is the interface the authored starter bot is written against.
//   show1   what the classic exhibition bots expect: the same information
//           flattened to 1-D with h/w, plus the names Show1's viewer used
//           (armies, owned, opponent, neutral, fog, mountains, castles,
//           generals, structures_in_fog, player, turn).
//
// Both shapes are derivable from the one observation the core produces, so the
// arena sends a single object that carries BOTH: the native 2-D fields keep
// their names from the core, and the flat aliases are added alongside. A bot
// written against either interface finds what it reads; nothing is inferred
// and no field is overwritten.
const flat = (rows) => (Array.isArray(rows) && Array.isArray(rows[0]) ? rows.flat() : rows);

// The two bot interfaces
// ----------------------
//
// This project has two bot contracts and they collide on the SAME NAME:
//
//   native   what the cores observe() return, and what the starter kits and
//            every submitted bot are written against:
//              armies[row][col]        owned_cells[row][col]
//              mountains[row][col]     generals[row][col]
//   show1    what the classic exhibition bots in web/classic/bots read:
//              armies[i]               owned[i]           generals[i]
//              with h/w and flat planes
//
// `armies`, `mountains` and `generals` mean the same thing in both but must be
// shaped differently, and no single object can be both. An attempt to carry
// both shapes at once silently broke the classic bots: they indexed a 2-D array
// with a flat number, got `undefined`, and never moved a single tile. Because a
// bot that always waits raises no error, the arena reported a clean match with
// zero faults and a 100% draw rate instead of surfacing the problem.
//
// So the shape is chosen per bot from where it came from, once, before the game
// starts. `kind === 'exhibition'` means the file came from web/classic/bots and
// speaks show1; everything else speaks native, which is the documented contract
// in the starter kits and the one submissions are written against.
const isShow1Bot = (bot) => bot && bot.kind === 'exhibition';

function toNativeView(observation) {
  // The core's observation already IS the documented native interface.
  return observation;
}

function toShow1View(observation, seat, maxTurns = 1800) {
  const h = observation.armies.length;
  const w = observation.armies[0].length;
  const counts = (n) => (n > 0 ? 1 : 0);
  const flatBool = (rows) => (rows ? flat(rows).map(counts) : null);
  const fog = flatBool(observation.fog_cells);
  const visible = observation.visible_cells
    ? flatBool(observation.visible_cells)
    : (fog ? fog.map((f) => (f ? 0 : 1)) : new Array(h * w).fill(1));

  const view = {
    apiVersion: 'aob-generals-bot/1',
    rulesVersion: 'aob-generals-ffa-1.0.0',
    mode: 'ffa',
    players: 2,
    player: seat,
    maxTurns,
    rules: {
      generalTrade: false,
      fogRadius: 1,
      structureGrowthEvery: 2,
      landGrowthEvery: 50,
      diagonalMovement: false,
    },
    h,
    w,
    turn: observation.timestep ?? 0,
    armies: flat(observation.armies),
    owned: flatBool(observation.owned_cells),
    opponent: flatBool(observation.opponent_cells),
    neutral: flatBool(observation.neutral_cells),
    fog,
    visible,
    mountains: flatBool(observation.mountains),
    castles: flatBool(observation.castles),
    generals: flatBool(observation.generals),
    structures_in_fog: flatBool(observation.structures_in_fog),
    owners: (() => {
      const own = flat(observation.owned_cells);
      const opp = flat(observation.opponent_cells);
      const mnt = flat(observation.mountains);
      return own.map((v, i) => (mnt[i] ? -2 : v ? seat : opp[i] ? 1 - seat : -1));
    })(),
    land: observation.owned_land_count ?? 0,
    army: observation.owned_army_count ?? 0,
    enemy_land: observation.opponent_land_count ?? 0,
    enemy_army: observation.opponent_army_count ?? 0,
    max: {h, w},
  };
  if (observation.supplied_own_cells) view.supplied = flatBool(observation.supplied_own_cells);
  return view;
}

function toBotView(observation, seat, bot, maxTurns) {
  return isShow1Bot(bot) ? toShow1View(observation, seat, maxTurns) : toNativeView(observation);
}

// The classic roster answers in Show1's shape: [row, col, dir, splitBoolean]
// or null to wait. The duel core wants [pass, row, col, dir, split] with integer
// flags. Convert, and treat anything unrecognisable as a wait so a malformed
// bot cannot void the match.
function toDuelAction(action) {
  if (action === null || action === undefined) return null;
  if (!Array.isArray(action)) return null;
  if (action.length === 5) return action.every(Number.isInteger) ? action : null;
  if (action.length === 4) {
    const [r, c, d, split] = action;
    if (![r, c, d].every(Number.isInteger)) return null;
    return [0, r, c, d, split ? 1 : 0];
  }
  return null;
}

// A bot may answer with a well-formed array that is still not a legal move
// (five integers that name a tile off the board, an unknown direction, a
// negative split). The core silently treats those as a wait, so the match
// stays playable, but the arena must still record that the bot produced
// garbage rather than hiding it. `null` means "deliberately waited".
function isLegalDuelAction(action, state) {
  if (action === null) return true;
  if (!Array.isArray(action) || action.length !== 5) return false;
  const [pass, row, col, dir, split] = action;
  if (pass !== 0) return true; // an explicit pass is legal
  if (!Number.isInteger(row) || !Number.isInteger(col)) return false;
  if (row < 0 || col < 0 || row >= state.H || col >= state.W) return false;
  if (!Number.isInteger(dir) || dir < 0 || dir > 3) return false;
  if (split !== 0 && split !== 1) return false;
  return true;
}

// 打满回合时按领地分高下。
//
// 返回的字符串要能被前端的 /胜|负|平|夺/ 识别，也要能被 computeElo 的
// /蓝方/ /红方/ 抓到，否则这场对局不会进榜。
function decideByLand(core, state) {
  let blue = 0;
  let red = 0;
  try {
    const frame = core.frame(state);
    for (const cell of frame.cells) {
      if (cell.owner === 0) blue++;
      else if (cell.owner === 1) red++;
    }
  } catch {
    return '判平';
  }
  if (blue === red) return '判平（领地 ' + blue + ':' + red + '）';
  const winner = blue > red ? '蓝方' : '红方';
  return winner + '领地领先而胜（' + blue + ':' + red + '）';
}

async function playDuel({rules = 'standard', blue, red, seed, maxTurns = 1800}) {
  const engine = ENGINE[rules];
  if (!engine) throw new Error('未知对局规则：' + rules);
  const core = engine.factory();

  const maps = duelMaps(rules);
  let map = maps.find((m) => m.seed === seed);
  if (!map) {
    // Deterministic fallback: derive a symmetric map from the seed so a fresh
    // seed still produces a legal, balanced board.
    map = {seed, grid: duelMapForSeed(seed, maps)};
  }

  const state = core.createGame(map.grid);
  const seats = [blue, red];
  const faults = [0, 0];
  const frames = [];
  // One persistent worker per seat: the bot is compiled once instead of on
  // every action. Terminated in the finally block so a thrown error cannot
  // leave an orphan thread holding memory.
  const runners = [
    new BotRunner(seats[0].name, seats[0].code),
    new BotRunner(seats[1].name, seats[1].code),
  ];

  const started = performance.now();
  let result = '';

  try {
    for (;;) {
      // supply's own frame() seeds the connectivity mask for both seats, so the
      // 'supplied' flag is correct without the caller passing anything.
      frames.push(core.frame(state));

      if (state.done || state.winner >= 0) {
        result = state.winner >= 0
          ? '第 ' + state.time + ' 回合，' + (state.winner === 0 ? '蓝方' : '红方') + '夺取对方主城'
          : '打满 ' + state.time + ' 回合，' + decideByLand(core, state);
        break;
      }
      if (state.time >= maxTurns) {
        // 回合用完时按领地判高下，不只认夺主城。
        //
        // 冻结内核只在夺主城时设 winner，所以原来打满一律判平。这会让「不动」
        // 变成安全策略：一个只返回等待的 bot 能拿到 5 平 1 负，而认真下棋的
        // 起始包是 3 胜 3 负。实测还见过占 425:1 领地仍然判平的对局。
        // 判定放在这一层，不动内核。
        result = '打满 ' + maxTurns + ' 回合，' + decideByLand(core, state);
        break;
      }
      if (performance.now() - started > MATCH_TIMEOUT_MS) {
        result = '超过单局时长上限，判平';
        break;
      }

      const actions = [];
      for (let seat = 0; seat < 2; seat++) {
        const obs = toBotView(core.observe(state, seat), seat, seats[seat], maxTurns);
        const reply = await runners[seat].ask(obs);
        if (!reply.ok) {
          faults[seat]++;
          if (faults[seat] === 1) seats[seat].lastError = reply.error;
          actions.push(null);
        } else {
          const converted = toDuelAction(reply.action);
          // A reply that was not a deliberate wait but did not survive the
          // conversion is a fault, not a normal turn.
          if (reply.action != null && converted === null) {
            faults[seat]++;
            if (faults[seat] === 1) seats[seat].lastError = '非法动作：' + JSON.stringify(reply.action);
          } else if (!isLegalDuelAction(converted, state)) {
            faults[seat]++;
            if (faults[seat] === 1) seats[seat].lastError = '非法动作：' + JSON.stringify(reply.action);
          }
          actions.push(converted);
        }
      }
      core.step(state, actions);
    }
  } finally {
    for (const runner of runners) runner.kill();
  }

  return {
    width: state.W,
    height: state.H,
    rules: engine.rules,
    title: engine.label + ' · ' + seats[0].name + ' 对 ' + seats[1].name + '（种子 ' + (seed ?? map.seed) + '）',
    result,
    seats: [{name: seats[0].name}, {name: seats[1].name}],
    faults,
    seed: seed ?? map.seed,
    frames,
  };
}

// A symmetric fallback board: two generals on opposite corners, a ring of
// neutral cities, and mirrored mountains. Deterministic from the seed.
function fallbackGrid(size, seed) {
  return generateFallbackGrid(seed);
}

module.exports = {playDuel, loadRoster, fallbackGrid, computeElo, BotRunner, ENGINE, sha256};

// ---------------------------------------------------------------- server


// ---------------------------------------------------------------- cluster distribution

const CLUSTER_ZIPS = Object.freeze({
  'CricketNode_Portable.zip': [
    path.join(ROOT, 'artifacts', 'CricketNode_Portable.zip'),
    path.join(ROOT, 'artifacts', 'fleet', 'CricketNode_Portable.zip'),
  ],
  'CricketNode_i7-12700h.zip': [
    path.join(ROOT, 'artifacts', 'fleet', 'CricketNode_i7-12700h.zip'),
    path.join(ROOT, 'artifacts', 'CricketNode_i7-12700h.zip'),
  ],
  'CricketNode_i7-12500h.zip': [
    path.join(ROOT, 'artifacts', 'fleet', 'CricketNode_i7-12500h.zip'),
    path.join(ROOT, 'artifacts', 'CricketNode_i7-12500h.zip'),
  ],
  'CricketNode_i5-9400.zip': [
    path.join(ROOT, 'artifacts', 'fleet', 'CricketNode_i5-9400.zip'),
    path.join(ROOT, 'artifacts', 'CricketNode_i5-9400.zip'),
  ],
  'CricketNode_i3-9100t.zip': [
    path.join(ROOT, 'artifacts', 'fleet', 'CricketNode_i3-9100t.zip'),
    path.join(ROOT, 'artifacts', 'CricketNode_i3-9100t.zip'),
  ],
});

const CLUSTER_UPDATE_PRESETS = Object.freeze({
  'i7-12700h': 'CricketNode_i7-12700h.zip',
  'i7-12500h': 'CricketNode_i7-12500h.zip',
  'i5-9400': 'CricketNode_i5-9400.zip',
  'i3-9100t': 'CricketNode_i3-9100t.zip',
  portable: 'CricketNode_Portable.zip',
});

function psSingleQuote(value) {
  return String(value).replace(/'/g, "''");
}

function safeClusterHost(req) {
  const host = String(req.headers.host || '').trim();
  if (/^(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9._-]+)(?::\d{1,5})?$/.test(host)) return host;
  return '127.0.0.1:' + PORT;
}

function clusterUpdateScript(host, preset, targetDir) {
  const zipName = CLUSTER_UPDATE_PRESETS[preset];
  const cleanDir = String(targetDir || '').replace(/[\r\n\0]/g, '').slice(0, 240);
  const template = String.raw`# Cricket Node one-shot updater
# Generated by the hub; safe to run through: irm <url> | iex
param([switch]$KeepConfig)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Preset = '__PRESET__'
$ZipName = '__ZIP_NAME__'
$HubOrigin = '__HUB_ORIGIN__'
$TargetDirOverride = '__TARGET_DIR__'

function Write-Step {
  param([string]$Message)
  Write-Host "[cricket-update] $Message"
}

function Test-CricketLocalNode {
  try {
    $request = [System.Net.HttpWebRequest]::Create('http://127.0.0.1:18810/api/state')
    $request.Method = 'GET'
    $request.Timeout = 900
    $request.ReadWriteTimeout = 900
    $request.Proxy = $null
    $response = $request.GetResponse()
    try { return ([int]$response.StatusCode -eq 200) } finally { $response.Close() }
  } catch {
    return $false
  }
}

function Send-CricketShutdown {
  try {
    $request = [System.Net.HttpWebRequest]::Create('http://127.0.0.1:18810/api/shutdown')
    $request.Method = 'POST'
    $request.ContentType = 'application/json; charset=utf-8'
    $request.Timeout = 1800
    $request.ReadWriteTimeout = 1800
    $request.Proxy = $null
    $bytes = [System.Text.Encoding]::UTF8.GetBytes('{}')
    $request.ContentLength = $bytes.Length
    $stream = $request.GetRequestStream()
    try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Close() }
    $response = $request.GetResponse()
    try { return ([int]$response.StatusCode -eq 200) } finally { $response.Close() }
  } catch {
    return $false
  }
}

function Save-CricketFile {
  param([string]$Uri, [string]$OutFile)
  $request = [System.Net.HttpWebRequest]::Create($Uri)
  $request.Method = 'GET'
  $request.Timeout = 120000
  $request.ReadWriteTimeout = 120000
  $request.Proxy = $null
  $request.UserAgent = 'CricketNodeUpdater/1.0'
  $response = $request.GetResponse()
  try {
    $inputStream = $response.GetResponseStream()
    try {
      $outputStream = [System.IO.File]::Create($OutFile)
      try { $inputStream.CopyTo($outputStream) } finally { $outputStream.Close() }
    } finally {
      if ($null -ne $inputStream) { $inputStream.Close() }
    }
  } finally {
    $response.Close()
  }
}

function Get-CricketJsonProperty {
  param([object]$Object, [string]$Name)
  if ($null -eq $Object) { return $null }
  $prop = $Object.PSObject.Properties[$Name]
  if ($null -eq $prop) { return $null }
  return $prop.Value
}

function Set-CricketJsonProperty {
  param([object]$Object, [string]$Name, [object]$Value)
  $prop = $Object.PSObject.Properties[$Name]
  if ($null -eq $prop) {
    $Object | Add-Member -MemberType NoteProperty -Name $Name -Value $Value
  } else {
    $prop.Value = $Value
  }
}

if ([string]::IsNullOrWhiteSpace($TargetDirOverride)) {
  if (Test-Path -LiteralPath (Join-Path (Get-Location).Path 'agent.mjs')) {
    $TargetDir = (Get-Location).Path
  } else {
    $TargetDir = Join-Path $env:USERPROFILE 'Desktop\CricketNode'
  }
} else {
  $TargetDir = $TargetDirOverride
}
$TargetDir = [System.IO.Path]::GetFullPath($TargetDir)
Write-Step "target: $TargetDir"

if (Test-CricketLocalNode) {
  Write-Step 'local node HUD detected; requesting clean shutdown'
  [void](Send-CricketShutdown)
  for ($i = 0; $i -lt 25; $i++) {
    if (-not (Test-CricketLocalNode)) { break }
    Start-Sleep -Milliseconds 200
  }
}

$processes = @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'pwsh.exe'" -ErrorAction SilentlyContinue)
foreach ($proc in $processes) {
  $cmd = [string]$proc.CommandLine
  if ($proc.ProcessId -ne $PID -and $cmd -and $cmd -imatch '-File\s+.*tray_launcher\.ps1') {
    Write-Step "stopping lingering tray launcher pid=$($proc.ProcessId)"
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

$nodeProcesses = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue)
foreach ($proc in $nodeProcesses) {
  $cmd = [string]$proc.CommandLine
  if ($cmd -and
      $cmd.IndexOf('agent.mjs', [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -and
      $cmd.IndexOf($TargetDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
    Write-Step "stopping old node process pid=$($proc.ProcessId)"
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

$workDir = Join-Path $env:TEMP ('CricketNodeUpdate-' + [guid]::NewGuid().ToString('N'))
$stageDir = Join-Path $workDir 'zip'
$zipFile = Join-Path $workDir $ZipName
try {
  New-Item -ItemType Directory -Force -Path $workDir, $stageDir, $TargetDir | Out-Null

  $configPath = Join-Path $TargetDir 'config.json'
  $oldConfigBackup = $null
  $oldSecret = $null
  if (Test-Path -LiteralPath $configPath) {
    $oldConfigBackup = Join-Path $workDir 'old-config.json'
    Copy-Item -LiteralPath $configPath -Destination $oldConfigBackup -Force
    try {
      $oldConfig = Get-Content -LiteralPath $oldConfigBackup -Raw -Encoding UTF8 | ConvertFrom-Json
      $oldSecret = Get-CricketJsonProperty $oldConfig 'secret'
    } catch {
      $oldSecret = $null
    }
  }

  $downloadUrl = $HubOrigin.TrimEnd('/') + '/_cluster/download/' + $ZipName
  Write-Step "downloading $downloadUrl"
  Save-CricketFile -Uri $downloadUrl -OutFile $zipFile
  if ((Get-Item -LiteralPath $zipFile).Length -lt 10000) { throw 'downloaded ZIP is unexpectedly small' }

  Write-Step 'extracting update'
  Expand-Archive -LiteralPath $zipFile -DestinationPath $stageDir -Force
  if (-not (Test-Path -LiteralPath (Join-Path $stageDir 'agent.mjs'))) { throw 'ZIP did not contain agent.mjs at its root' }

  Copy-Item -Path (Join-Path $stageDir '*') -Destination $TargetDir -Recurse -Force
  Write-Step 'program files updated; outbox/, .node-state.json and .node-queue.json were left in place'

  if ($KeepConfig -and $oldConfigBackup) {
    Copy-Item -LiteralPath $oldConfigBackup -Destination $configPath -Force
    Write-Step 'existing config.json restored'
  } else {
    $cfg = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $presetValue = $Preset
    if ($Preset -eq 'portable') { $presetValue = 'auto' }
    Set-CricketJsonProperty $cfg 'coordinator' $HubOrigin
    Set-CricketJsonProperty $cfg 'preset' $presetValue
    if ($null -ne $oldSecret) { Set-CricketJsonProperty $cfg 'secret' $oldSecret }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($configPath, ($cfg | ConvertTo-Json -Depth 20), $utf8NoBom)
    Write-Step "config.json updated for preset $presetValue"
  }

  $launcher = Join-Path $TargetDir 'start_node_ui.bat'
  if (-not (Test-Path -LiteralPath $launcher)) { throw 'start_node_ui.bat is missing after extraction' }
  Start-Process -FilePath $launcher -WorkingDirectory $TargetDir -WindowStyle Minimized
  Write-Step 'node restarted through start_node_ui.bat'
  Write-Host '[cricket-update] OK'
} catch {
  Write-Host '[cricket-update] FAILED: ' + $_.Exception.Message
  throw
} finally {
  Remove-Item -LiteralPath $workDir -Recurse -Force -ErrorAction SilentlyContinue
}
`;
  const values = {
    __PRESET__: psSingleQuote(preset),
    __ZIP_NAME__: psSingleQuote(zipName),
    __HUB_ORIGIN__: psSingleQuote('http://' + host),
    __TARGET_DIR__: psSingleQuote(cleanDir),
  };
  return template.replace(/__PRESET__|__ZIP_NAME__|__HUB_ORIGIN__|__TARGET_DIR__/g, (key) => values[key]);
}

function handleClusterDistribution(req, res, url) {
  const p = url.pathname;
  const isClusterFile = p.startsWith('/_cluster/download/') || p === '/_cluster/update.ps1';
  if (!isClusterFile) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, {'Content-Type': 'text/plain; charset=utf-8', 'Allow': 'GET, HEAD'});
    res.end('GET only');
    return true;
  }

  const downloadMatch = /^\/_cluster\/download\/([A-Za-z0-9_.-]+)$/.exec(p);
  if (downloadMatch) {
    const name = downloadMatch[1];
    const candidates = CLUSTER_ZIPS[name];
    if (!candidates) {
      res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'});
      res.end('unknown node package');
      return true;
    }
    const file = candidates.find((candidate) => fs.existsSync(candidate));
    if (!file) {
      res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'});
      res.end('node package not built: ' + name);
      return true;
    }
    const stat = fs.statSync(file);
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': stat.size,
      'Content-Disposition': 'attachment; filename="' + name + '"',
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    return true;
  }

  if (p === '/_cluster/update.ps1') {
    const preset = String(url.searchParams.get('preset') || 'portable').toLowerCase();
    if (!CLUSTER_UPDATE_PRESETS[preset]) {
      res.writeHead(400, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'});
      res.end('unknown preset: ' + preset);
      return true;
    }
    const body = clusterUpdateScript(safeClusterHost(req), preset, url.searchParams.get('dir') || '');
    res.writeHead(200, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(body);
    return true;
  }

  return false;
}




function route(req, res, store) {
  const url = new URL(req.url, 'http://' + HOST + ':' + PORT);
  const p = url.pathname;
  if (handleClusterDistribution(req, res, url)) return;
  if (p.startsWith('/api/')) {
    handleApi(req, res, url, store).catch((error) => {
      json(res, 500, {error: String(error && error.message || error)});
    });
    return;
  }
  serveStatic(res, p);
}

function serveStatic(res, p) {
  // 集群总控是独立单文件，故意不放进 web/，避免与前端页面开发互相干扰。
  if (p === '/_cluster' || p === '/_cluster/') {
    const file = path.join(ROOT, 'tools', 'cluster-console.html');
    if (fs.existsSync(file)) {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache'});
      res.end(fs.readFileSync(file));
      return;
    }
  }
  let rel = decodeURIComponent(p);
  if (rel.endsWith('/')) rel += 'index.html';

  // 两级导航的路径别名。老路径一个都没改，只是把新路径指到同一份文件上：
  //
  //   /                 → web/index.html          平台入口（选游戏）
  //   /tanks/           → web/tanks/index.html    坦克：榜单 + 看对局
  //   /generals/        → web/generals/index.html 将军棋：选三个变体
  //   /generals/standard/ → web/watch/index.html    1v1 原版（按 mode 过滤）
  //   /generals/supply/   → web/watch/index.html    断粮（同一页，按 mode 过滤）
  //   /generals/ffa/      → web/ffa/index.html      四人混战
  //
  // 老端点 /classic/ /ladder/ /ffa/ /watch/ 仍然照旧能用，一个都没删。
  // Maze Tanks 的浏览器端直接用游戏目录里的同一份引擎重算回放（逐字节确定，
  // 和服务器算出的哈希一致）。只开放 engine/、runner/runner.js 和 bots/。
  const mazeEngine = /^\/maze-engine\/((?:engine\/[\w-]+\.js)|(?:runner\/runner\.js)|(?:bots\/[\w-]+\.mjs))$/.exec(rel);
  if (mazeEngine) {
    const file = path.join(MAZE_ROOT, mazeEngine[1]);
    if (fs.existsSync(file)) {
      res.writeHead(200, {'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache'});
      res.end(fs.readFileSync(file));
      return;
    }
  }

  const PAGE_ALIAS = {
    '/maze/': '/maze/index.html',
    '/tanks/': '/tanks/index.html',
    '/generals/': '/generals/index.html',
    '/generals/standard/': '/watch/index.html',
    '/generals/supply/': '/watch/index.html',
    '/generals/ffa/': '/ffa/index.html',
  };
  if (PAGE_ALIAS[decodeURIComponent(p)]) rel = PAGE_ALIAS[decodeURIComponent(p)];

  const runtime = rel.startsWith('/generals/') ? rel.slice('/generals'.length) : rel;
  const candidates = [
    path.join(WEB, rel),
    path.join(WEB, 'classic', runtime),
    path.join(WEB, 'classic', 'web', runtime),
    path.join(WEB, 'classic', rel),
  ];
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
    '.md':'text/plain; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
  };
  for (const c of candidates) {
    let st;
    try {
      st = fs.statSync(c);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    res.writeHead(200, {'Content-Type': types[path.extname(c)] || 'application/octet-stream'});
    res.end(fs.readFileSync(c));
    return;
  }
  res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8'});
  res.end('404 ' + p);
}

// 大响应按浏览器的 Accept-Encoding 压一下：一场将军棋回放是逐回合的整盘快照，
// 原样 15MB 上下，gzip 后两三百 KB。小响应不压，省得白耗 CPU。
const JSON_RESPONSE_CACHE = new WeakMap();

function json(res, code, body) {
  const head = {'Content-Type': 'application/json; charset=utf-8'};
  const accept = String(res.req?.headers?.['accept-encoding'] || '');
  const cacheable = body && typeof body === 'object';
  let cached = cacheable ? JSON_RESPONSE_CACHE.get(body) : null;
  if (!cached && cacheable) {
    cached = {};
    JSON_RESPONSE_CACHE.set(body, cached);
  }
  if (!cached || !cached.raw) {
    cached = cached || {};
    cached.raw = Buffer.from(JSON.stringify(body), 'utf8');
  }
  if (cached.raw.length < 32768 || !accept.includes('gzip')) {
    res.writeHead(code, head);
    res.end(cached.raw);
    return;
  }
  if (cached.gzip) {
    res.writeHead(code, {...head, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding'});
    res.end(cached.gzip);
    return;
  }
  const waiters = cached.gzipWaiters || [];
  waiters.push([res, code]);
  cached.gzipWaiters = waiters;
  if (waiters.length > 1) return;
  zlib.gzip(cached.raw, (error, buf) => {
    if (!error) cached.gzip = buf;
    const pending = cached.gzipWaiters || [];
    delete cached.gzipWaiters;
    for (const [out, outCode] of pending) {
      if (out.headersSent || out.writableEnded) continue;
      if (error) {
        out.writeHead(outCode, head);
        out.end(cached.raw);
        continue;
      }
      out.writeHead(outCode, {...head, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding'});
      out.end(buf);
    }
  });
}

const REPLAY_API_CACHE = new Map();
function cachedGeneralsReplayResponse(id, build) {
  const key = 'generals:' + String(id || '');
  if (REPLAY_API_CACHE.has(key)) return REPLAY_API_CACHE.get(key);
  const value = build();
  REPLAY_API_CACHE.set(key, value);
  while (REPLAY_API_CACHE.size > 2) {
    const oldest = REPLAY_API_CACHE.keys().next().value;
    REPLAY_API_CACHE.delete(oldest);
  }
  return value;
}

async function readBody(req, limit = 1 << 20) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------- store

// ---------------------------------------------------------------- ratings
//
// A real Elo, not a win-minus-loss counter.
//
// The first version of this ladder scored `2000 + 32 * (wins - losses)`, which
// ignores who you beat: beating the strongest bot and beating the weakest moved
// a rating by the same amount, so the number could not rank anyone. It is now
// the standard Elo update:
//
//   expected = 1 / (1 + 10^((opponent - you) / 400))
//   next     = you + K * (actual - expected)
//
// with K = 64 during the placement phase (first PLACEMENT_GAMES rated games)
// and K = 16 afterwards, so a new entrant can move quickly and an established
// one is stable. A draw scores 0.5 for both sides.
const ELO_START = 2000;
const ELO_K_PLACEMENT = 64;
const ELO_K_ESTABLISHED = 16;
const PLACEMENT_GAMES = 12;

function computeElo(matches) {
  const rows = new Map();
  const row = (name) => {
    if (!rows.has(name)) {
      rows.set(name, {
        id: name,
        name,
        model: '',
        played: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        elo: ELO_START,
        peak: ELO_START,
        history: [],
      });
    }
    return rows.get(name);
  };

  // Replay in chronological order so a rating is the result of the games up to
  // that point, and so the same match list always yields the same table.
  const ordered = [...matches].sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));

  for (const m of ordered) {
    if (!Array.isArray(m.seats) || m.seats.length !== 2) continue;
    const names = m.seats.map((s) => s.name);
    const blueWon = /蓝方/.test(m.result);
    const redWon = /红方/.test(m.result);
    if (!blueWon && !redWon && !/平/.test(m.result)) continue; // inconclusive, not rated
    const scoreFor = (seat) => (blueWon ? (seat === 0 ? 1 : 0) : redWon ? (seat === 1 ? 1 : 0) : 0.5);

    const a = row(names[0]);
    const b = row(names[1]);
    const scoreA = scoreFor(0);
    const scoreB = scoreFor(1);
    const expA = 1 / (1 + 10 ** ((b.elo - a.elo) / 400));
    const expB = 1 - expA;
    const kA = a.played < PLACEMENT_GAMES ? ELO_K_PLACEMENT : ELO_K_ESTABLISHED;
    const kB = b.played < PLACEMENT_GAMES ? ELO_K_PLACEMENT : ELO_K_ESTABLISHED;

    a.elo += kA * (scoreA - expA);
    b.elo += kB * (scoreB - expB);

    for (const [r, score] of [[a, scoreA], [b, scoreB]]) {
      r.played++;
      if (score === 1) r.wins++;
      else if (score === 0.5) r.draws++;
      else r.losses++;
      r.peak = Math.max(r.peak, r.elo);
      r.history.push({at: m.at || null, elo: Math.round(r.elo)});
      if (r.history.length > 50) r.history.shift();
    }
  }

  const isProbeName = (name) => /^(?:acc-|probe(?:（|$)|tmpv(?:（|$)|lazy(?:（|$))/i.test(String(name || '').trim());
  return [...rows.values()]
    .filter((r) => !isProbeName(r.name))
    .map((r) => ({
      ...r,
      elo: Math.round(r.elo),
      peak: Math.round(r.peak),
      provisional: r.played < PLACEMENT_GAMES,
      // Placement progress is shown in the UI so a 186-game rating is never
      // presented as if it were as settled as a 3,000-game one.
      placementGames: PLACEMENT_GAMES,
    }))
    .sort((x, y) => y.elo - x.elo || y.wins - x.wins || x.name.localeCompare(y.name))
    .map((r, i) => ({...r, rank: i + 1}));
}

const MAX_REPLAY_FILES = Number(process.env.ARENA_MAX_REPLAYS || 2000);
const REPLAY_PRUNE_INTERVAL = 50;
const MATCH_REPLAY_HEAVY_KEYS = new Set(['frames', 'frameBase', 'frameDeltas', 'events']);
const SUMMARY_SEAT_KEYS = ['name', 'id', 'bot', 'seat', 'side', 'rank', 'points', 'kills', 'deaths', 'lives', 'status', 'faults'];

function replayFrameCount(match) {
  if (!match || typeof match !== 'object') return 0;
  if (Array.isArray(match.frames) && match.frames.length) return match.frames.length;
  if (Number.isInteger(match.frameCount) && match.frameCount > 0) return match.frameCount;
  if (Array.isArray(match.frameDeltas)) return match.frameDeltas.length + (match.frameBase ? 1 : 0);
  return 0;
}

function hasReplayFrames(match) {
  return Boolean(match && ((Array.isArray(match.frames) && match.frames.length) || hasDeltaFrames(match)));
}

class ArenaStore {
  constructor(dir) {
    this.dir = dir;
    this.matches = [];
    this.submissions = [];
    this.saveTimers = new Map();
    this.version = 0;
    this.responseCache = new Map();
    this.pendingMatchIds = new Set();
    this.persistedMatchLines = new Map();
    this.matchById = new Map();
    this.replayWrites = 0;
    this.replayCache = new Map();
    this.maxReplayFiles = Math.max(1, MAX_REPLAY_FILES);
    this.replaysDir = path.join(dir, 'replays');
    fs.mkdirSync(this.replaysDir, {recursive: true});
    fs.mkdirSync(dir, {recursive: true});
    this.load();
    registerPersistenceFlusher('arena-store:' + dir, () => this.flush());
  }

  file(name) {
    return path.join(this.dir, name);
  }

  load() {
    const sf = this.file('submissions.json');
    if (fs.existsSync(sf)) {
      try {
        this.submissions = JSON.parse(fs.readFileSync(sf, 'utf8'));
      } catch {}
    }

    const ndjson = this.file('matches.ndjson');
    const legacy = this.file('matches.json');
    if (fs.existsSync(ndjson)) {
      this.matches = this.readMatchesNdjson(ndjson);
    } else if (fs.existsSync(legacy)) {
      this.matches = this.migrateLegacyMatches(legacy, ndjson);
    }
    this.reindexMatches();
  }

  reindexMatches() {
    this.matchById = new Map();
    for (const match of this.matches) {
      if (match && match.id && !this.matchById.has(match.id)) this.matchById.set(match.id, match);
    }
  }

  readMatchesNdjson(file) {
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const entries = [];
    let corrupt = 0;
    for (const line of lines) {
      if (!line) continue;
      try {
        const row = JSON.parse(line);
        if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id) throw new Error('missing id');
        for (const key of MATCH_REPLAY_HEAVY_KEYS) delete row[key];
        entries.push(row);
      } catch {
        corrupt++;
      }
    }
    const out = [];
    const seen = new Set();
    for (let i = entries.length - 1; i >= 0; i--) {
      const row = entries[i];
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
    out.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    for (const row of out) this.persistedMatchLines.set(row.id, sha256(JSON.stringify(row)));
    if (corrupt) console.error('[arena] matches.ndjson skipped ' + corrupt + ' corrupt line(s)');
    return out;
  }

  migrateLegacyMatches(legacyFile, ndjsonFile) {
    const started = Date.now();
    const legacy = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
    if (!Array.isArray(legacy)) throw new Error('legacy matches.json is not an array');
    const summaries = [];
    let replayFiles = 0;
    let replayRawBytes = 0;
    let replayGzipBytes = 0;

    for (const row of legacy) {
      if (!row || typeof row !== 'object') continue;
      const source = {...row};
      const id = typeof source.id === 'string' && source.id ? source.id : this.matchIdFor(source);
      source.id = id;
      const frames = hasReplayFrames(source);
      let archived = false;
      if (frames) {
        const written = this.writeReplayFile(id, source, {prune: false});
        replayFiles++;
        replayRawBytes += written.rawBytes;
        replayGzipBytes += written.gzipBytes;
        archived = true;
      }
      const summary = this.summaryForMatch(source, id, source.rated !== false);
      if (archived) summary.hasReplay = true;
      summaries.push(summary);
    }

    const lines = summaries.slice().reverse().map((row) => JSON.stringify(row)).join('\n') + (summaries.length ? '\n' : '');
    writeFileAtomicSync(ndjsonFile, lines);
    for (const row of summaries) this.persistedMatchLines.set(row.id, sha256(JSON.stringify(row)));

    let backup = legacyFile + '.migrated-bak';
    if (fs.existsSync(backup)) backup = legacyFile + '.migrated-bak-' + Date.now().toString(36);
    try {
      renameSyncRetry(legacyFile, backup);
    } catch (error) {
      console.error('[arena] legacy matches.json rename failed: ' + String((error && error.message) || error));
    }
    console.error('[arena] migrated ' + summaries.length + ' matches to matches.ndjson and ' + replayFiles + ' replay files in ' + (Date.now() - started) + ' ms'
      + ' (replay raw ' + replayRawBytes + ' B, gzip ' + replayGzipBytes + ' B)');
    return summaries;
  }

  summaryForMatch(match, id, rated) {
    const summary = {};
    for (const [key, value] of Object.entries(match || {})) {
      if (!MATCH_REPLAY_HEAVY_KEYS.has(key)) summary[key] = value;
    }
    summary.id = id;
    if (!summary.at) summary.at = new Date().toISOString();
    if (summary.rated === undefined) summary.rated = rated;
    if (!Number.isInteger(summary.turns)) {
      const count = replayFrameCount(match);
      summary.turns = Number.isInteger(match.turns) ? match.turns : Math.max(0, count - 1);
    }
    const count = replayFrameCount(match);
    if (count && !Number.isInteger(summary.frameCount)) summary.frameCount = count;
    if (Array.isArray(match.seats)) {
      summary.seats = match.seats.map((seat) => {
        if (!seat || typeof seat !== 'object') return seat;
        const slim = {};
        for (const key of SUMMARY_SEAT_KEYS) if (seat[key] !== undefined) slim[key] = seat[key];
        return slim;
      });
    }
    if (Array.isArray(match.events)) summary.eventCount = match.events.length;
    delete summary.hasReplay;
    delete summary.hasEventArchive;
    return summary;
  }

  replayFileFor(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null;
    return path.join(this.replaysDir, id + '.json.gz');
  }

  writeReplayFile(id, match, {prune = true} = {}) {
    const file = this.replayFileFor(id);
    if (!file) throw new Error('unsafe replay id');
    const payload = {...match, id};
    if (Array.isArray(payload.frames) && payload.frames.length && Array.isArray(payload.frames[0].cells)) {
      const encoded = encodeDeltaFrames(payload.frames);
      delete payload.frames;
      Object.assign(payload, encoded);
    }
    const raw = Buffer.from(JSON.stringify(payload), 'utf8');
    const gzip = zlib.gzipSync(raw);
    writeFileAtomicSync(file, gzip);
    this.replayWrites++;
    if (prune && this.replayWrites % REPLAY_PRUNE_INTERVAL === 0) this.pruneReplayFiles();
    return {file, rawBytes: raw.length, gzipBytes: gzip.length};
  }

  pruneReplayFiles() {
    let rows = [];
    try {
      rows = fs.readdirSync(this.replaysDir, {withFileTypes: true})
        .filter((ent) => ent.isFile() && ent.name.endsWith('.json.gz'))
        .map((ent) => {
          const file = path.join(this.replaysDir, ent.name);
          const stat = fs.statSync(file);
          return {file, id: ent.name.slice(0, -'.json.gz'.length), mtimeMs: stat.mtimeMs};
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs || a.id.localeCompare(b.id));
    } catch {
      return;
    }
    for (const row of rows.slice(this.maxReplayFiles)) {
      try {
        fs.rmSync(row.file, {force: true});
      } catch {}
      this.replayCache.delete(row.id);
      REPLAY_API_CACHE.delete('generals:' + String(row.id));
      const summary = this.match(row.id);
      if (summary) {
        let changed = false;
        if (summary.hasReplay) {
          summary.hasReplay = false;
          changed = true;
        }
        if (summary.hasEventArchive) {
          summary.hasEventArchive = false;
          changed = true;
        }
        if (changed) {
          this.pendingMatchIds.add(row.id);
          this.scheduleSave('matches', 'matches.json');
        }
      }
    }
  }

  appendMatchSummary(summary) {
    const text = JSON.stringify(summary);
    fs.appendFileSync(this.file('matches.ndjson'), text + '\n', 'utf8');
    this.persistedMatchLines.set(summary.id, sha256(text));
  }

  flushMatchSummaryUpdates() {
    if (!this.pendingMatchIds.size) return;
    const ids = [...this.pendingMatchIds];
    this.pendingMatchIds.clear();
    for (const id of ids) {
      this.replayCache.delete(id);
      const summary = this.match(id);
      if (!summary) continue;
      const text = JSON.stringify(summary);
      if (this.persistedMatchLines.get(id) === sha256(text)) continue;
      this.appendMatchSummary(summary);
    }
  }

  save(key, name) {
    if (key === 'matches' && (name === 'matches.json' || name === 'matches.ndjson')) {
      this.flushMatchSummaryUpdates();
      return;
    }
    writeFileAtomicSync(this.file(name), JSON.stringify(this[key], null, 2) + '\n');
  }

  // matches.json 可能几十 MB。每一场结算都同步 stringify+rename 会把 hub 事件
  // 循环整段冻结；这里按 key/file 合并 1.5s 内的写入，退出前 flush() 兜底。
  scheduleSave(key, name, delayMs = 1500) {
    const id = key + '\0' + name;
    if (this.saveTimers.has(id)) return;
    const timer = setTimeout(() => {
      this.saveTimers.delete(id);
      try {
        this.save(key, name);
      } catch (error) {
        console.error('[arena] ' + name + ' 写盘失败：' + String((error && error.message) || error));
        this.scheduleSave(key, name, 1000);
      }
    }, Math.max(0, delayMs));
    if (typeof timer.unref === 'function') timer.unref();
    this.saveTimers.set(id, timer);
  }

  flush() {
    for (const [id, timer] of [...this.saveTimers.entries()]) {
      clearTimeout(timer);
      this.saveTimers.delete(id);
      const sep = id.indexOf('\0');
      const key = id.slice(0, sep);
      const name = id.slice(sep + 1);
      try { this.save(key, name); } catch (error) {
        console.error('[arena] ' + name + ' 关停写盘失败：' + String((error && error.message) || error));
      }
    }
  }

  cachedResponse(key, compute, {ttlMs = 1000, version = null} = {}) {
    const effectiveVersion = version === null ? String(this.version) : String(version);
    const now = Date.now();
    const hit = this.responseCache.get(key);
    if (hit && hit.version === effectiveVersion) return hit.value;
    if (hit && now - hit.computedAt < ttlMs) return hit.value;
    const value = compute();
    this.responseCache.set(key, {version: effectiveVersion, computedAt: now, value});
    if (this.responseCache.size > 128) {
      const oldest = this.responseCache.keys().next().value;
      this.responseCache.delete(oldest);
    }
    return value;
  }

  matchIdFor(match) {
    return sha256(JSON.stringify([match.rules, match.seed, match.seats, replayFrameCount(match)])).slice(0, 16);
  }

  addMatch(match, {rated = true} = {}) {
    const id = this.matchIdFor(match);
    const existing = this.match(id);
    if (existing) {
      this.pendingMatchIds.add(id);
      this.scheduleSave('matches', 'matches.json');
      return id;
    }

    const source = {...match, id};
    const frames = hasReplayFrames(source);
    let archived = false;
    if (frames) {
      try {
        this.writeReplayFile(id, source);
        archived = true;
      } catch (error) {
        console.error('[arena] replay ' + id + ' 写盘失败：' + String((error && error.message) || error));
      }
    }

    const summary = this.summaryForMatch(source, id, rated);
    if (archived) summary.hasReplay = true;
    this.matches.unshift(summary);
    this.matchById.set(id, summary);
    this.version++;
    this.pendingMatchIds.add(id);
    try {
      this.appendMatchSummary(summary);
    } catch (error) {
      console.error('[arena] matches.ndjson 追加失败：' + String((error && error.message) || error));
    }
    this.scheduleSave('matches', 'matches.json');
    return id;
  }

  match(id) {
    return this.matchById.get(id) || null;
  }

  markMatchDirty(id) {
    if (!this.match(id)) return;
    this.pendingMatchIds.add(id);
    this.replayCache.delete(id);
    REPLAY_API_CACHE.delete('generals:' + String(id));
    this.scheduleSave('matches', 'matches.json');
  }

  loadReplay(id) {
    const summary = this.match(id);
    if (this.replayCache.has(id)) return this.replayCache.get(id);
    let payload = null;
    const file = this.replayFileFor(id);
    if (file && fs.existsSync(file)) {
      try {
        payload = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
      } catch (error) {
        console.error('[arena] replay ' + id + ' 读取失败：' + String((error && error.message) || error));
      }
    }
    if (payload && hasDeltaFrames(payload)) {
      payload.frames = expandDeltaFrames(payload.frameBase, payload.frameDeltas);
      delete payload.frameBase;
      delete payload.frameDeltas;
    }
    if (!payload && !summary) return null;
    const merged = {...(summary || {}), ...(payload || {}), id};
    if (!payload && summary && Array.isArray(summary.frames)) merged.frames = summary.frames;
    if (Array.isArray(merged.frames) && merged.frames.length) {
      this.replayCache.set(id, merged);
      while (this.replayCache.size > 4) {
        const oldest = this.replayCache.keys().next().value;
        this.replayCache.delete(oldest);
      }
    }
    return merged;
  }
}

// ---------------------------------------------------------------- api

async function handleApi(req, res, url, store) {
  const p = url.pathname;

  // 老天梯页需要的 /api/state 等适配端点，实现都在 tools/state-api.cjs 里。
  if (mountStateApi({json, res, url, store, computeElo, loadRoster})) return;

  // 四人混战全部实现都在 tools/ffa-arena.cjs：调度、榜单、回放、席位轮换。
  if (ffaArena.mountFfaApi({json, res, url, store, req})) return;

  // 计算节点全部实现都在 tools/nodes.cjs：注册、心跳派单、结果去重。
  if (nodesApi.mountNodesApi({
    json, res, url, req, store, loadRoster,
    maze,
    computeElo,
    ffaStandings: ffaArena.ffaStandings,
  })) return;

  // 多游戏平台的两级路由：/api/games、/api/tanks/brawl/*、/api/generals/:mode/*。
  // 坦克的调度与榜单在 games/tanks/ 下，将军棋的别名直接复用上面两个实现，
  // 不在这里重新计分。
  // Maze Tanks：/api/maze/*（榜单、对局、回放），实现在 games/maze-tanks/platform/。
  if (p.startsWith('/api/maze/') && await maze().mount({json, res, url, req, readBody})) return;

  if (await gamesApi.mountGamesApi({
    json, res, url, store, req,
    computeElo,
    ffaStandings: ffaArena.ffaStandings,
    loadRoster,
    readBody,
    mazeStats: () => maze().stats(),
  })) return;

  if (p === '/api/bots') {
    const bots = loadRoster().map((b) => ({id: b.id, name: b.name, kind: b.kind}));
    // Accepted submissions are playable too: they are the whole point of the
    // arena, so they join the same list rather than living in a separate one.
    for (const s of store.submissions) {
      if (!s.stored) continue;
      const file = path.join(STORE, s.stored);
      if (!fs.existsSync(file)) continue;
      bots.push({id: 'submission:' + s.sha256.slice(0, 12), name: s.name + '（投稿）', kind: 'submission', file});
    }
    return json(res, 200, {bots});
  }

  if (p === '/api/demo') {
    const bots = loadRoster();
    if (bots.length < 2) return json(res, 503, {error: '选手库为空，无法演示'});
    // The demo's job is to show what this platform looks like at its best, so
    // it uses the published coaches, not the weaker Show1-era exhibition bots.
    // Those coaches are also the only ones that produce decisive, watchable
    // games on a fixed seed.
    const pickCoach = (id, fallbackIndex) =>
      bots.find((b) => b.id === 'coach:' + id) || bots[fallbackIndex];
    const blue = pickCoach('luna', 0);
    const red = pickCoach('terra', 1);
    // The front-end labels this tab 断粮战例, so the demo runs supply, which is
    // the rule that tab is about. `?rules=standard` still serves the other one.
    //
    // This particular pairing is chosen because it is the one that makes the
    // supply rule visible: on seed 12010 luna vs terra reaches 56 cut tiles at
    // its peak and still ends in a decisive capture at turn 375. The more even
    // luna vs sol is a better match but runs to the 1,800-turn cap in a draw,
    // which teaches nothing and ships a 28 MB response.
    const rules = url.searchParams.get('rules') === 'standard' ? 'standard' : 'supply';
    const match = await playDuel({rules, blue, red, seed: 12010, maxTurns: 1800});
    // The demo runs the same fixed game every time; counting it would inflate
    // whichever two bots it happens to use.
    store.addMatch(match, {rated: false});
    return json(res, 200, match);
  }

  if (p === '/api/match') {
    if (req.method !== 'POST') return json(res, 405, {error: '需要 POST'});
    let body;
    try {
      body = JSON.parse((await readBody(req)).toString('utf8'));
    } catch {
      return json(res, 400, {error: '请求体必须是 JSON'});
    }
    const bots = loadRoster();
    // Resolve an id from either the exhibition roster or an accepted
    // submission, so a submitted script can be played immediately.
    const pick = (id) => {
      const found = bots.find((b) => b.id === id);
      if (found) return found;
      if (typeof id === 'string' && id.startsWith('submission:')) {
        const prefix = id.slice('submission:'.length);
        const s = store.submissions.find((x) => x.sha256.startsWith(prefix));
        if (s && s.stored) {
          const file = path.join(STORE, s.stored);
          if (fs.existsSync(file)) {
            return {id, name: s.name, file, code: fs.readFileSync(file, 'utf8'), kind: 'submission'};
          }
        }
      }
      return null;
    };
    const blue = pick(body.blue);
    const red = pick(body.red);
    if (!blue || !red) return json(res, 400, {error: '未知选手'});
    const seed = Number.isInteger(body.seed) ? body.seed : 12010;
    const rules = ['standard', 'supply'].includes(body.rules) ? body.rules : 'standard';
    const match = await playDuel({rules, blue, red, seed, maxTurns: 1800});
    store.addMatch(match);
    return json(res, 200, match);
  }

  if (p === '/api/gallery') {
    const rules = url.searchParams.get('rules') || 'standard';
    const list = store.matches.filter((m) => m.rules.includes(rules));
    const scenes = list.slice(0, 12).map((m) => ({
      id: m.id,
      label: m.seats.map((s) => s.name).join(' 对 ') + ' · 种子 ' + m.seed,
      note: m.result,
      games: [{id: m.id, label: '第 ' + (m.turns + 1) + ' 帧'}],
    }));
    return json(res, 200, {scenes});
  }

  if (p === '/api/gallery/replay' || p === '/api/trial/replay' || p === '/api/elo/replay' || p === '/api/league/replay') {
    const id = url.searchParams.get('id') || url.searchParams.get('file');
    const m = store.loadReplay(id);
    if (!m) return json(res, 404, {error: '找不到这份回放'});
    if (!Array.isArray(m.frames) || !m.frames.length) return json(res, 410, {error: '这份回放的帧已被回收，请重新对局'});
    return json(res, 200, cachedGeneralsReplayResponse(id, () => ({
      width: m.frames[0].cells.length === 0 ? 0 : Math.round(Math.sqrt(m.frames[0].cells.length)),
      height: Math.round(Math.sqrt(m.frames[0].cells.length)),
      rules: m.rules,
      title: m.seats.map((s) => s.name).join(' 对 '),
      result: m.result,
      seats: m.seats,
      seed: m.seed,
      turns: m.turns,
      sampled: Boolean(m.sampled),
      stride: m.stride || 1,
      frameEncoding: m.frameEncoding,
      frameCount: m.frameCount,
      events: m.events || [],
      frames: m.frames,
    })));
  }

  if (p === '/api/trial' || p === '/api/elo') {
    const rules = url.searchParams.get('rules') || 'standard';
    const body = store.cachedResponse('elo-standings:' + rules, () => {
      // Only rated 2P duel games of the requested variant count (do not match ffa-standard).
      const ruleRe = rules ? new RegExp('duel-' + rules.replace(/[^a-z0-9_-]/gi, '') + '-') : null;
      const list = store.matches.filter((m) => m.rated !== false && Array.isArray(m.seats) && m.seats.length === 2 &&
        (!ruleRe || ruleRe.test(String(m.rules || ''))));
      const standings = computeElo(list);
      return {standings, note: '共 ' + standings.length + ' 位选手 · ' + list.length + ' 场已记录'};
    });
    return json(res, 200, body);
  }

  if (p === '/api/league') {
    return json(res, 200, {entries: store.submissions.map((s) => ({
      name: s.name,
      wins: 0,
      draws: 0,
      losses: 0,
      played: 0,
      total: 0,
      matches: [],
    }))});
  }

  if (p === '/api/rotation') {
    return json(res, 200, nodesApi.rotationSnapshot({
      store,
      loadRoster,
      maze,
      computeElo,
      ffaStandings: ffaArena.ffaStandings,
    }));
  }

  if (p === '/api/invite') {
    if (req.method !== 'POST') return json(res, 405, {error: '需要 POST'});
    const raw = await readBody(req, 4 << 20);
    const type = req.headers['content-type'] || '';
    if (!type.includes('multipart/form-data')) return json(res, 415, {error: '需要 multipart/form-data'});

    // The form is UTF-8 but the byte payload of a .js file must stay byte-exact,
    // so parse on a latin1 view for structure and decode only the text fields.
    const text = raw.toString('latin1');

    // Decode a text field tolerantly. Some shells (notably Git Bash + curl on a
    // GBK console) send form fields in the console codepage rather than UTF-8,
    // so a strict decode would replace every character with U+FFFD. Try UTF-8
    // first, then GB18030, and keep whichever round-trips without replacement
    // characters.
    const decodeField = (latin1) => {
      const bytes = Buffer.from(latin1, 'latin1');
      const attempt = (encoding) => {
        try {
          const s = new TextDecoder(encoding, {fatal: true}).decode(bytes);
          return s.includes('\uFFFD') ? null : s;
        } catch {
          return null;
        }
      };
      return attempt('utf-8') ?? attempt('gb18030') ?? bytes.toString('utf8');
    };

    const nameMatch = /name="name"\r?\n\r?\n([\s\S]*?)\r?\n--/.exec(text);
    const scriptMatch = /name="script"; filename="([^"]*)"\r?\nContent-Type:[^\r\n]*\r?\n\r?\n([\s\S]*?)\r?\n--/.exec(text);
    if (!scriptMatch) return json(res, 400, {error: '没有收到 bot.js'});
    const name = (nameMatch && decodeField(nameMatch[1]).trim()) || decodeField(scriptMatch[1]) || 'submission';
    const codeBytes = Buffer.from(scriptMatch[2], 'latin1');
    if (codeBytes.length === 0 || codeBytes.length > 65536) {
      return json(res, 400, {error: 'bot.js 须为 1–65536 字节'});
    }
    // Refuse anything that is not valid UTF-8 JavaScript we can load.
    let code;
    try {
      code = new TextDecoder('utf-8', {fatal: true}).decode(codeBytes);
    } catch {
      return json(res, 400, {error: 'bot.js 须为 UTF-8'});
    }
    const entry = {
      name,
      file: decodeField(scriptMatch[1]),
      sha256: sha256(codeBytes),
      bytes: codeBytes.length,
      at: new Date().toISOString(),
    };
    // Store the script so the arena can actually schedule it.
    const safe = entry.sha256.slice(0, 16);
    fs.mkdirSync(path.join(STORE, 'submissions'), {recursive: true});
    fs.writeFileSync(path.join(STORE, 'submissions', safe + '.js'), codeBytes);
    entry.stored = path.join('submissions', safe + '.js');
    store.submissions.push(entry);
    store.save('submissions', 'submissions.json');
    return json(res, 200, {ok: true, name, sha256: entry.sha256, bytes: entry.bytes});
  }

  return json(res, 404, {error: '未知接口：' + p});
}

// ---------------------------------------------------------------- bootstrap
if (require.main === module) {
  const store = new ArenaStore(STORE);
  const server = http.createServer((req, res) => route(req, res, store));
  server.listen(PORT, HOST, () => {
    console.log('cricket-arena arena on http://' + HOST + ':' + PORT + '/');
    console.log('  static root : ' + WEB);
    console.log('  store       : ' + STORE);
    console.log('  集群总控    : http://127.0.0.1:' + PORT + '/_cluster/');
    const addrs = ipv4Addresses();
    if (addrs.length) {
      console.log('  节点接入地址:');
      for (const row of addrs) {
        const url = 'http://' + row.address + ':' + PORT;
        console.log('    ' + (row.radmin ? '[Radmin VPN] ' : '[LAN]        ') + url + '  ·  总控 ' + url + '/_cluster/');
      }
    } else {
      console.log('  节点接入地址: 未检测到非回环 IPv4 网卡');
    }
    // Maze Tanks 平台层：空库时会在后台排一批种子对局（真实计算）。
    try { maze(); } catch (error) { console.error('maze-tanks 平台层加载失败：', error.message); }
    // 没有任何节点心跳时也要把任务队列排好，打开 /api/nodes 就能看到队列在动。
    nodesApi.startTicker({store, loadRoster, maze, computeElo, ffaStandings: ffaArena.ffaStandings});
    // 先探一遍选手库：把「不是这种对局的稿件」挑出来，不要排进队列。
    // 探测失败不影响服务，只是退化成不过滤。
    try {
      nodesApi.startProbes({loadRoster});
    } catch (error) {
      console.error('[probe] 启动探测失败：' + String((error && error.message) || error));
    }

    // 自连：本机既是协调器又是计算节点。
    //
    // 默认关闭：自动节点会持续把 coach 对 coach 的对局写进 store，
    // 曾把真实数据污染成大量自对局。单机确实需要本机同时计算时，
    // 显式设 CRICKET_AUTONODE=1 再启动。
    if (process.env.CRICKET_AUTONODE === '1') {
      const kit = path.join(ROOT, 'node-kit', 'agent.mjs');
      const cfg = path.join(ROOT, 'node-kit', 'config.json');
      if (fs.existsSync(kit) && fs.existsSync(cfg)) {
        try {
          const child = spawn(process.execPath, [kit, '--config', cfg], {
            cwd: path.join(ROOT, 'node-kit'),
            stdio: 'inherit',
            env: {...process.env, CRICKET_NODE_BASE: 'http://127.0.0.1:' + PORT},
          });
          child.on('exit', (code) => {
            if (code) console.error('[node] 本机节点退出，码 ' + code + '（服务继续运行，只是不自动算了）');
          });
          console.log('  本机节点    : 已拉起（CRICKET_AUTONODE=1）');
        } catch (error) {
          console.error('[node] 拉起本机节点失败：' + String((error && error.message) || error));
        }
      }
    } else {
      console.log('  本机节点    : 未启用（CRICKET_AUTONODE=1 可开）');
    }
  });
}

module.exports = {ArenaStore, computeElo, replayFrameCount, playDuel, loadRoster, fallbackGrid, BotRunner, ENGINE, sha256};
