'use strict';
// 四人坦克（brawl）的一局调度。
//
// 结构照 tools/ffa-arena.cjs 的 playFfa：四席各一个常驻 worker，每 tick
// 四席都决策，finally 里全部 kill。差别只在引擎和接口：
//
//   将军棋   回合制，动作 [row,col,dir,split]，内核 tick(state, actions)
//   坦克     600 tick，动作 {move,fire}，内核 stepBrawl(state, {A,B,C,D})
//
// 为什么四席各一个常驻 worker 而不是每个动作新建：新建一个 worker 要
// 20–40 ms 的线程启动，一局 600 tick × 4 席 = 2400 次决策，光启动就是
// 一分钟以上。常驻 worker 只编译一次 bot，之后每拍只付一次消息往返。
//
// 为什么不用 QuickJS：实测同一份 bot，QuickJS 解释执行 4.26 ms/决策，
// V8 编译后 0.09 ms/决策，差 49 倍。一场 600 tick 的四人局从 12,000 ms
// 降到 500 ms 量级，引擎本身只占 2 ms。用户明确要求可信 bot 走快路径、
// 不分级，所以这里没有回退到隔离沙箱的路径。
//
// 护栏一条都没少：
//   · 单次决策 2 秒硬截止，超时直接 terminate 整个线程
//   · 每个 worker 200 MB 上限
//   · finally 里把四个线程全部 kill，异常、超时、正常结束都走同一条路
//   · 单局 60 秒上限，防止某个 bot 每次都踩 2 秒截止把一局拖成 80 分钟

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {Worker} = require('node:worker_threads');
const {performance} = require('node:perf_hooks');

const ROOT = path.join(__dirname, '..', '..');
const TANKS_DIR = path.join(__dirname);
const BOTS_DIR = path.join(TANKS_DIR, 'bots');
const ADAPTER_PATH = path.join(TANKS_DIR, 'adapter.cjs');

const adapter = require('./adapter.cjs');
const seasonRoster = require('../../tools/season-roster.cjs');

const SEATS = 4;
const SIDES = ['A', 'B', 'C', 'D'];
const RULES = 'cricket-arena/tanks-brawl-2.6.0';

// 与四人将军棋同一套数值：2 秒/动作、60 秒/局。内存 200 MB（用户指定）。
// 将军棋那边是 128 MB，坦克 bot 的 BFS 表更吃内存，按新的上限给。
const ACTION_TIMEOUT_MS = 2000;
const MATCH_TIMEOUT_MS = 60000;
const OLD_GEN_MB = 200;

// 一帧 = 26×26 地图 + 四辆车 + 子弹，原始体积约 3 KB。打满 600 tick
// 就是 1.8 MB，store 保留最近 40 局完整帧，原样存会把 artifacts 撑到
// 70 MB 以上。早先按 5 拍抽样存，回放里坦克一次跳好几格，看着像瞬移。
// 现在每一拍都存（坦克一拍最多走一格，子弹带上这一拍的弹道 traces），
// 但 26×26 地图只在砖被打掉、地图真的变了的那一拍才存，其余帧不带 map，
// 由 expandFrames() 在发给页面前补回去。这样一局 600 拍约 0.6 MB。
// MAX_STORED_FRAMES 只是兜底：拍数超过它才退回抽样。
const MAX_STORED_FRAMES = 1200;

// 一次决策连续失败多少次就判负。单次超时已经 kill 了线程，下一拍会
// 重新拉起；但如果 bot 是稳定崩的，一局会反复付 2 秒成本。5 次足够
// 区分「偶发」和「坏掉的 bot」。
const MAX_FAULTS = 5;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ---------------------------------------------------------------- worker

// worker 只做三件事：编译 bot、收视野、回动作。它自己不做任何判定，
// 也不碰引擎——引擎在服务器进程里跑，只有视野和动作过边界。
//
// 外面包一层 IIFE：eval 的 worker 源码里顶层的 return 是非法语句，
// 而编译失败时我们确实想「就此结束，别再挂监听」。
const WORKER_SOURCE = `
(() => {
const {parentPort, workerData} = require('node:worker_threads');
let api;
try {
  const adapter = require(workerData.adapterPath);
  api = adapter.load(workerData.code, {compileMs: workerData.compileMs});
} catch (error) {
  parentPort.postMessage({ok: false, error: String((error && error.message) || error), ready: true});
  return;
}
parentPort.on('message', (view) => {
  try {
    const raw = api.decide(view);
    parentPort.postMessage({ok: true, action: raw === undefined ? null : raw});
  } catch (error) {
    parentPort.postMessage({ok: false, error: String((error && error.message) || error)});
  }
});
parentPort.postMessage({ok: true, ready: true});
})();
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
      workerData: {code: this.code, adapterPath: ADAPTER_PATH, compileMs: ACTION_TIMEOUT_MS},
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

  async ask(view) {
    const started = await this.ensure();
    if (!started.ok) {
      this.fault(started.error);
      return {ok: false, error: '加载失败：' + started.error};
    }
    const worker = this.worker;
    if (!worker) {
      this.fault('worker 不可用');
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
        // 卡住的动作不能继续跑：整条线程丢掉，下一拍 ensure() 会重建。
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
      worker.postMessage(view);
    });
  }

  fault(message) {
    this.faults++;
    if (!this.lastError && message) this.lastError = message;
  }
}

// ---------------------------------------------------------------- roster

function loadTankRoster() {
  const out = [];
  let roster = null;
  try {
    roster = JSON.parse(fs.readFileSync(path.join(TANKS_DIR, 'roster.json'), 'utf8'));
  } catch {
    roster = null;
  }
  const entries = roster && Array.isArray(roster.entries) ? roster.entries : [];

  for (const e of entries) {
    const file = path.join(BOTS_DIR, e.id + '.js');
    if (!fs.existsSync(file)) continue;
    const bytes = fs.readFileSync(file);
    // 摘要不符就不执行：和将军棋那套同一条规矩。
    if (e.sha256 && sha256(bytes) !== e.sha256) continue;
    out.push({
      id: e.id,
      name: e.name || e.id,
      model: e.model || '',
      effort: e.reasoningEffort || '',
      file,
      code: bytes.toString('utf8'),
      kind: 'tank',
      sha256: e.sha256 || sha256(bytes),
    });
  }

  // 四人坦克是用户指定保留旧阵容的赛道：22 份 legacy bot 全部保留，再追加
  // season-1 的 v2.0 参赛稿。season-roster 已经重新核过 sha256。
  const season = seasonRoster.sourcesForTrack('tank-brawl').map((bot) => ({
    ...bot,
    model: bot.model || bot.name || bot.id,
    effort: '',
    kind: 'tank',
  }));
  return seasonRoster.mergeUnique(out, season);
}

// ---------------------------------------------------------------- play

// 一局四人坦克。
//
// seats: [{name, code}] 恰好四份；name 用来记分和显示。
// 返回的形状向四人将军棋看齐（seats[].rank / faults / elapsedMs），
// 前端和 store 不用为坦克另开一套。
async function playBrawl({
  seats,
  seed = 2,
  mapId = 'crossroads',
  maxTicks = 600,
  rotation = 0,
  rated = true,
} = {}) {
  if (!Array.isArray(seats) || seats.length !== SEATS) throw new Error('四人坦克需要恰好四席');
  if (new Set(seats.map((s) => s.id || s.name)).size !== SEATS) throw new Error('同一个选手不能重复入场');

  const E = await adapter.engine();
  const knownMaps = (E.BRAWL_MAPS || []).map((m) => m.id);
  if (knownMaps.length && !knownMaps.includes(mapId)) {
    throw new Error('未知四人地图：' + mapId + '（可用：' + knownMaps.join(' / ') + '）');
  }

  const state = E.createBrawl(mapId, seed >>> 0);
  const runners = seats.map((s) => new SeatRunner(s.name, s.code));
  const stride = Math.max(1, Math.ceil(maxTicks / MAX_STORED_FRAMES));
  const frames = [];
  // 上一拍的弹道：这一帧的 traces 说的是「从上一帧走到这一帧，每颗子弹经过了哪些格」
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
  const eliminated = new Map(); // side -> tick
  const started = performance.now();

  let result = '';
  let stopReason = '';
  let end = null;
  let ticks = 0;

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

  try {
    // 先四线程同时就位。一个 bot 编不过，它这一局直接判负，但其余三辆
    // 必须照常打——上一代项目也是这么处理的。
    const loaded = await Promise.all(runners.map((r) => r.ensure()));
    for (let i = 0; i < SEATS; i++) {
      if (loaded[i].ok) continue;
      runners[i].fault(loaded[i].error);
      disqualify(SIDES[i], 'error');
      events.push({tick: 0, kind: 'error', side: SIDES[i], text: SIDES[i] + ' 加载失败：' + loaded[i].error});
    }

    for (;;) {
      if (state.tick % stride === 0 || state.tick === 0) record();

      if (performance.now() - started > MATCH_TIMEOUT_MS) {
        stopReason = 'arena-timeout';
        result = '超过单局 ' + Math.round(MATCH_TIMEOUT_MS / 1000) + ' 秒上限，按当前局面排名';
        break;
      }

      // 四席并行决策，每席都有自己独立的 2 秒硬截止。
      const views = SIDES.map((side) => (state.tanks[side].onField && state.scores[side].status === 'active'
        ? adapter.observationFrom(E, state, side)
        : null));
      const replies = await Promise.all(SIDES.map((side, i) => {
        if (!views[i]) return Promise.resolve({ok: true, action: null, waited: true});
        return runners[i].ask(views[i]);
      }));

      const actions = {};
      for (let i = 0; i < SEATS; i++) {
        const side = SIDES[i];
        const reply = replies[i];
        if (!views[i]) {
          actions[side] = {move: 'stay', fire: false};
          continue;
        }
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
      ticks = state.tick;
    }
  } finally {
    // 正常结束、抛错、超时都走这里：四个线程必须收掉。
    for (const runner of runners) runner.kill();
  }

  // 收尾帧：抽样步长不一定落在最后一拍，最后局面必须留下来。
  const lastTick = frames.length ? frames[frames.length - 1].tick : -1;
  if (state.tick !== lastTick) record();

  const elapsedMs = Math.round(performance.now() - started);
  const ranking = end && end.ranking
    ? end.ranking
    : E.rankBrawl(state).map((row) => ({...row}));

  const rankBySeat = new Map();
  for (const row of ranking) {
    const seat = SIDES.indexOf(row.id);
    if (seat >= 0) rankBySeat.set(seat, row);
  }

  const winners = ranking.filter((r) => r.rank === 1 && !['timeout', 'error'].includes(r.status));
  if (!result) {
    if (winners.length === 1) {
      result = '第 ' + state.tick + ' 拍，' + seats[SIDES.indexOf(winners[0].id)].name + ' 胜出';
    } else if (winners.length > 1) {
      result = '第 ' + state.tick + ' 拍，' + winners.map((w) => seats[SIDES.indexOf(w.id)].name).join('、') + ' 并列';
    } else {
      result = '全部 bot 运行失败，无有效胜者';
    }
  }

  return {
    width: 26,
    height: 26,
    rules: RULES,
    label: '四人坦克',
    title: '四人坦克 · ' + seats.map((s) => s.name).join(' / ') + '（地图 ' + mapId + '，种子 ' + seed + '）',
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
    rated,
    // 四席的最终战绩。rank 来自内核的 rankBrawl，规则是「先看出局状态，
    // 再看在不在场，再看分数、击杀、命、血」，与观赛页显示一致。
    seats: seats.map((seat, i) => {
      const row = rankBySeat.get(i) || {};
      return {
        name: seat.name,
        seat: i,
        side: SIDES[i],
        id: seat.id || seat.name,
        rank: row.rank || i + 1,
        points: row.points || 0,
        kills: row.kills || 0,
        deaths: row.deaths || 0,
        lives: row.lives ?? 0,
        status: row.status || 'unknown',
        eliminatedAt: eliminated.has(SIDES[i]) ? eliminated.get(SIDES[i]) : null,
        faults: runners[i].faults,
        lastError: runners[i].lastError,
      };
    }),
    faults: runners.map((r) => r.faults),
    winner: winners.length === 1 ? seats[SIDES.indexOf(winners[0].id)].name : null,
    events: events.slice(0, 400),
    frames,
  };
}

// ---------------------------------------------------------------- rating
//
// 与四人将军棋同一套 Elo：一局展开成 6 组两两对局，名次靠前的胜、同名次
// 算平。常数一致（起始 2000，定位期前 12 局 K=64，之后 K=16），这样两个
// 游戏的分数刻度可比，但榜单互不影响（rules 前缀不同）。
const ELO_START = 2000;
const ELO_K_PLACEMENT = 64;
const ELO_K_ESTABLISHED = 16;
const PLACEMENT_GAMES = 12;

const isTankMatch = (m) => typeof m.rules === 'string' && m.rules.includes('tanks-brawl');

function tankStandings(matches) {
  const list = (matches || [])
    .filter((m) => isTankMatch(m) && m.rated !== false)
    .filter((m) => Array.isArray(m.seats) && m.seats.length === SEATS
      && m.seats.every((s) => Number.isInteger(s.rank)))
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));

  const rows = new Map();
  const row = (name) => {
    if (!rows.has(name)) {
      rows.set(name, {
        id: name, name,
        played: 0, wins: 0, draws: 0, losses: 0,
        elo: ELO_START, peak: ELO_START,
        faults: 0, kills: 0, deaths: 0,
        history: [],
      });
    }
    return rows.get(name);
  };

  for (const m of list) {
    // Keep a reference to the shared row and hang the seat result beside it.
    //
    // The first version spread the row (`{...row(...), seat}`), which copies it:
    // every Elo update below landed on a throwaway object and the board came back
    // with everyone at 2000 and 0 games played even with matches stored.
    const seatRows = m.seats.map((s) => ({row: row(s.name), seat: s}));
    // 6 组两两对局
    for (let i = 0; i < SEATS; i++) {
      for (let j = i + 1; j < SEATS; j++) {
        const a = seatRows[i];
        const b = seatRows[j];
        const scoreA = a.seat.rank < b.seat.rank ? 1 : a.seat.rank > b.seat.rank ? 0 : 0.5;
        const scoreB = 1 - scoreA;
        const expA = 1 / (1 + 10 ** ((b.row.elo - a.row.elo) / 400));
        const expB = 1 - expA;
        const kA = a.row.played < PLACEMENT_GAMES ? ELO_K_PLACEMENT : ELO_K_ESTABLISHED;
        const kB = b.row.played < PLACEMENT_GAMES ? ELO_K_PLACEMENT : ELO_K_ESTABLISHED;
        a.row.elo += kA * (scoreA - expA);
        b.row.elo += kB * (scoreB - expB);
      }
    }
    for (const entry of seatRows) {
      const r = entry.row;
      const s = entry.seat;
      r.played++;
      if (s.rank === 1) r.wins++;
      else if (seatRows.some((o) => o !== entry && o.seat.rank === s.rank)) r.draws++;
      else r.losses++;
      // 故障数和击杀数只有坦克局有，直接累加，让榜单能显示「这辆车的
      // 分数是靠什么来的」。
      r.faults += s.faults || 0;
      r.kills += s.kills || 0;
      r.deaths += s.deaths || 0;
      r.peak = Math.max(r.peak, r.elo);
      r.history.push({at: m.at || null, elo: Math.round(r.elo)});
      if (r.history.length > 50) r.history.shift();
    }
  }

  return [...rows.values()]
    .map((r) => ({
      ...r,
      elo: Math.round(r.elo),
      peak: Math.round(r.peak),
      provisional: r.played < PLACEMENT_GAMES,
      placementGames: PLACEMENT_GAMES,
      winRate: r.played ? r.wins / r.played : 0,
    }))
    .sort((x, y) => y.elo - x.elo || y.wins - x.wins || x.name.localeCompare(y.name))
    .map((r, i) => ({...r, rank: i + 1}));
}

// ---------------------------------------------------------------- seats
//
// 席位公平：A/B/C/D 四个出生位不对称（A 在左上、D 在右下），所以按第 k 个
// 排列摆席位，k 由「已有多少局坦克局」决定，连续 24 局刚好把 4 席的全部
// 24 种排列跑一遍。
function permutationFor(seats, index) {
  const perm = [];
  const pool = [...seats];
  let n = index % 24;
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

// 存盘的帧只有地图变了的那一拍带 map（见 MAX_STORED_FRAMES 上面的说明）。
// 发给页面前把每一帧的 map 补齐，页面拿到的永远是完整快照。老的抽样回放每帧都带 map，原样返回。
function expandFrames(frames) {
  if (!Array.isArray(frames)) return frames;
  let map = null;
  return frames.map((f) => {
    if (f.map) { map = f.map; return f; }
    return {...f, map};
  });
}

function seatsInOrder(bots, rotation) {
  return bots.length === SEATS ? permutationFor(bots, rotation) : bots.slice(0, SEATS);
}

module.exports = {
  playBrawl,
  expandFrames,
  tankStandings,
  loadTankRoster,
  seatsInOrder,
  permutationFor,
  isTankMatch,
  SeatRunner,
  SIDES,
  SEATS,
  RULES,
  MAX_STORED_FRAMES,
  ACTION_TIMEOUT_MS,
  MATCH_TIMEOUT_MS,
  OLD_GEN_MB,
  TANKS_DIR,
  BOTS_DIR,
};
