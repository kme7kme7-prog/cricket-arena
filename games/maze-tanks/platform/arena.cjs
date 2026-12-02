'use strict';
// Maze Tanks 接入蛐蛐场的平台层：选手库、对局调度、存储、榜单、HTTP 接口。
//
// 和另外两个游戏的区别：
//   - 回放不存帧，只存种子 + 每拍动作（一场 7 回合约 8 KB）。浏览器用同一份
//     引擎（/maze-engine/）逐拍重算，途中核对检查点哈希，所以回放既小又可验证。
//   - 对局在 worker 线程里跑，竞技场的 HTTP 主线程永远不被 bot 卡住。
//   - 存储单独一个文件（artifacts/arena/maze-matches.json），不进主干的
//     matches 列表：主干那边超过 40 局会回收帧，而这里的回放本来就很小。
//
// 这里不改引擎的任何规则；引擎、runner、bot 都在上一级目录，是 maze-tanks
// 项目原样搬进来的。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {Worker} = require('node:worker_threads');
const seasonRoster = require('../../../tools/season-roster.cjs');

const GAME = path.join(__dirname, '..');
const ROSTER_FILE = path.join(__dirname, 'roster.json');
const WORKER = path.join(__dirname, 'worker.mjs');

const RULES_VERSION = 'maze-tanks-1.3.0';
const MODES = {
  duel: {id: 'duel', name: '1v1 对决', players: 2, rounds: 7, rules: 'cricket-arena/maze-tanks-1.3.0/duel'},
  ffa: {id: 'ffa', name: '四人乱斗', players: 4, rounds: 7, rules: 'cricket-arena/maze-tanks-1.3.0/ffa'},
};
const KEEP_REPLAYS = 600;   // 最近这么多局保留回放（每局约 8 KB）
const KEEP_MATCHES = 5000;  // 摘要上限
const MAX_BATCH = 24;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------- roster

let rosterCache = null;
function loadRoster() {
  if (rosterCache) return rosterCache;
  const meta = JSON.parse(fs.readFileSync(ROSTER_FILE, 'utf8'));
  const practice = meta.bots.map((b) => {
    const file = path.join(GAME, b.file);
    const src = fs.readFileSync(file, 'utf8');
    return {...b, abs: file, sha256: sha256(src), bytes: Buffer.byteLength(src), kind: 'practice'};
  });
  // season-1 的迷宫稿采用同一份 ESM act(view, seat) 接口，可同时在
  // maze-duel 与 maze-ffa 使用。这里把它合进平台选手库，演示/手动接口仍
  // 能看见 9 个练习 bot；分布式排单是否包含它们由 rosterSources() 决定。
  const season = seasonRoster.sourcesForTrack('maze-ffa').map((b) => ({
    id: b.id,
    file: path.relative(GAME, b.file).replace(/\\/g, '/'),
    name: b.name,
    title: 'v2.0 参赛选手',
    style: 'season-1 verified export',
    tier: '赛季 1',
    kind: 'season-1',
    abs: b.file,
    sha256: b.sha256,
    bytes: b.bytes,
  }));
  rosterCache = seasonRoster.mergeUnique(season, practice);
  return rosterCache;
}

// ---------------------------------------------------------------- store

class MazeStore {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'maze-matches.json');
    this.matches = [];
    // 旧规则版本的对局原样留在文件里（不删历史），但不进榜单、不进列表：
    // 回放在新引擎下无法重算，混进 Elo 也不公平。
    this.legacy = [];
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(data.matches)) {
        for (const m of data.matches) (m.rulesVersion === RULES_VERSION ? this.matches : this.legacy).push(m);
      }
    } catch { /* 第一次启动：没有文件 */ }
    // 早于「打法指纹」的对局：有回放就当场补算（只数事件，结果确定）
    for (const m of this.matches) {
      if (!m.replay || m.seats.every((s) => s.fight)) continue;
      const f = fightStats(m.replay, m.seats.length);
      m.seats.forEach((s, i) => { s.fight = f[i]; });
    }
    this.saveTimer = null;
  }

  add(entry) {
    this.matches.unshift(entry);
    if (this.matches.length > KEEP_MATCHES) this.matches.length = KEEP_MATCHES;
    for (let i = KEEP_REPLAYS; i < this.matches.length; i++) delete this.matches[i].replay;
    this.scheduleSave();
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      fs.mkdirSync(this.dir, {recursive: true});
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({format: 'maze-arena-store', version: 1, matches: this.matches.concat(this.legacy)}));
      fs.renameSync(tmp, this.file);
    }, 300);
  }

  of(mode) { return this.matches.filter((m) => m.mode === mode); }
  get(id) { return this.matches.find((m) => m.id === id); }
}

// ---------------------------------------------------------------- standings

// 1v1：按时间顺序跑一遍 Elo（K=24，起始 1500）。同时给出胜平负与回合胜率，
// Elo 适合排序，回合胜率更直观。
function duelStandings(list) {
  const table = new Map();
  const row = (id, name) => {
    if (!table.has(id)) table.set(id, {id, name, rating: 1500, played: 0, wins: 0, draws: 0, losses: 0, roundsWon: 0, roundsPlayed: 0, ms: 0, calls: 0, history: [], kills: 0, bounceKills: 0, selfKills: 0, deaths: 0});
    return table.get(id);
  };
  for (const m of [...list].reverse()) { // store 是新的在前
    if (m.seats.length !== 2) continue;
    const [a, b] = m.seats.map((s) => row(s.bot, s.name));
    if (a === b) continue;
    const sa = m.winner === 0 ? 1 : m.winner === 1 ? 0 : 0.5;
    const ea = 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
    const d = 24 * (sa - ea);
    a.rating += d; b.rating -= d;
    for (const [r, seat] of [[a, 0], [b, 1]]) {
      r.played++;
      if (m.winner === null) r.draws++; else if (m.winner === seat) r.wins++; else r.losses++;
      r.roundsWon += m.scores[seat];
      r.roundsPlayed += m.roundResults.length;
      r.ms += m.seats[seat].avgMs * m.seats[seat].calls; r.calls += m.seats[seat].calls;
      addFight(r, m.seats[seat].fight);
      r.history.push(Math.round(r.rating));
      if (r.history.length > 40) r.history.shift();
    }
  }
  return [...table.values()].map((r) => ({
    id: r.id, name: r.name, rating: Math.round(r.rating), played: r.played,
    wins: r.wins, draws: r.draws, losses: r.losses,
    winRate: r.played ? r.wins / r.played : 0,
    roundRate: r.roundsPlayed ? r.roundsWon / r.roundsPlayed : 0,
    avgMs: r.calls ? r.ms / r.calls : 0,
    history: r.history,
    ...fightView(r),
  })).sort((x, y) => y.rating - x.rating);
}

// 四人：每局按比分排名次（同分并列），名次换积分 3/2/1/0，取平均。
// 同一份 bot 可以同时坐两个席位（选手库只有 3 份），每个席位各算一次。
function ffaStandings(list) {
  const table = new Map();
  for (const m of list) {
    if (m.seats.length < 3) continue;
    const order = m.scores.map((s, i) => ({s, i})).sort((x, y) => y.s - x.s);
    m.seats.forEach((seat, i) => {
      const better = m.scores.filter((s) => s > m.scores[i]).length;
      const pts = Math.max(0, 3 - better);
      if (!table.has(seat.bot)) table.set(seat.bot, {id: seat.bot, name: seat.name, seats: 0, points: 0, firsts: 0, roundsWon: 0, roundsPlayed: 0, ms: 0, calls: 0, kills: 0, bounceKills: 0, selfKills: 0, deaths: 0});
      const r = table.get(seat.bot);
      r.seats++; r.points += pts;
      if (better === 0 && m.winner === i) r.firsts++;
      r.roundsWon += m.scores[i]; r.roundsPlayed += m.roundResults.length;
      r.ms += seat.avgMs * seat.calls; r.calls += seat.calls;
      addFight(r, seat.fight);
    });
    void order;
  }
  return [...table.values()].map((r) => ({
    id: r.id, name: r.name, played: r.seats,
    avgPoints: r.seats ? r.points / r.seats : 0,
    firsts: r.firsts,
    roundRate: r.roundsPlayed ? r.roundsWon / r.roundsPlayed : 0,
    avgMs: r.calls ? r.ms / r.calls : 0,
    ...fightView({...r, played: r.seats}),
  })).sort((x, y) => y.avgPoints - x.avgPoints);
}

// ---------------------------------------------------------------- scheduler

class Scheduler {
  constructor(store) {
    this.store = store;
    this.queue = [];
    this.running = false;
    this.done = 0;
    this.failed = 0;
    this.lastError = null;
  }

  get pending() { return this.queue.length + (this.running ? 1 : 0); }

  /** jobs: [{mode, bots:[id...], seed, rounds}] → Promise<entries[]> */
  enqueue(jobs) {
    return new Promise((resolve) => {
      this.queue.push({jobs, resolve});
      this.pump();
    });
  }

  pump() {
    if (this.running || !this.queue.length) return;
    this.running = true;
    const {jobs, resolve} = this.queue.shift();
    const roster = loadRoster();
    const prepared = jobs.map((j) => {
      const mode = MODES[j.mode];
      const seats = j.bots.map((id) => roster.find((b) => b.id === id));
      return {
        mode: mode.id, players: mode.players, rounds: j.rounds || mode.rounds, seed: j.seed,
        bots: j.bots, files: seats.map((b) => b.abs),
        names: seats.map((b, i) => (j.bots.indexOf(b.id) !== i ? `${b.name}·${i + 1}` : b.name)),
        auto: Boolean(j.auto),
      };
    });
    const out = [];
    const worker = new Worker(WORKER, {workerData: {jobs: prepared}, resourceLimits: {maxOldGenerationSizeMb: 512}});
    let finished = 0;
    const finish = () => {
      this.running = false;
      resolve(out);
      this.pump();
    };
    worker.on('message', (msg) => {
      finished++;
      if (!msg.ok) {
        this.failed++;
        this.lastError = msg.error;
        console.error('[maze] match failed:', msg.error.split('\n')[0]);
        return;
      }
      if (msg.result.rulesVersion !== RULES_VERSION) {
        // engine/rules.js 改了版本号但这里没跟上：拒收，免得新旧规则混进同一张榜
        this.failed++;
        this.lastError = `engine rules ${msg.result.rulesVersion} != platform ${RULES_VERSION}`;
        console.error('[maze]', this.lastError);
        return;
      }
      const entry = toEntry(msg.job, msg.result, msg.replay);
      this.store.add(entry);
      this.done++;
      out.push(entry);
    });
    worker.on('error', (e) => {
      this.failed += prepared.length - finished;
      this.lastError = String(e && e.message || e);
      console.error('[maze] worker error:', this.lastError);
    });
    worker.on('exit', finish);
  }
}

/**
 * 每个席位的「打法指纹」：击杀、其中靠反弹打中的、自爆、阵亡。
 * 只从回放事件里数，不额外跑模拟。榜单拿它说明「怎么赢的」，不只是「赢了多少」。
 */
function fightStats(replay, n) {
  const out = Array.from({length: n}, () => ({kills: 0, bounceKills: 0, selfKills: 0, deaths: 0}));
  if (!replay) return out;
  for (const e of replay.events) {
    if (e.type !== 'kill') continue;
    out[e.victim].deaths++;
    if (e.killer === e.victim) out[e.victim].selfKills++;
    else {
      out[e.killer].kills++;
      if (e.weapon === 'bullet' && e.bounces > 0) out[e.killer].bounceKills++;
    }
  }
  return out;
}

function addFight(r, f) {
  if (!f) return;
  r.kills += f.kills; r.bounceKills += f.bounceKills; r.selfKills += f.selfKills; r.deaths += f.deaths;
}

function fightView(r) {
  return {
    killsPerMatch: r.played ? r.kills / r.played : 0,
    bounceShare: r.kills ? r.bounceKills / r.kills : 0,
    selfShare: r.deaths ? r.selfKills / r.deaths : 0,
  };
}

function toEntry(job, result, replay) {
  const roster = loadRoster();
  const fight = fightStats(replay, job.bots.length);
  return {
    id: sha256(JSON.stringify([job.mode, job.seed, job.bots, result.finalHash])).slice(0, 14),
    mode: job.mode,
    rules: MODES[job.mode].rules,
    rulesVersion: result.rulesVersion,
    at: new Date().toISOString(),
    seed: result.seed,
    auto: job.auto,
    seats: job.bots.map((id, i) => {
      const st = result.botStats[i];
      const b = roster.find((x) => x.id === id);
      return {bot: id, name: job.names[i], sha256: b ? b.sha256.slice(0, 16) : '', avgMs: st.avgMs, maxMs: st.maxMs, calls: st.calls, timeouts: st.timeouts, errors: st.errors, disabled: st.disabled, fight: fight[i]};
    }),
    scores: result.scores,
    winner: result.winner,
    ticks: result.ticks,
    roundResults: result.roundResults,
    finalHash: result.finalHash,
    kills: replay ? replay.events.filter((e) => e.type === 'kill').length : 0,
    replay,
  };
}

function summary(m) {
  const {replay, ...rest} = m;
  return {...rest, playable: Boolean(replay)};
}

// ---------------------------------------------------------------- seeds

let seedCounter = Date.now() % 1e6;
const freshSeed = (mode) => `${mode}-${(seedCounter++).toString(36)}`;

function pairings(mode, count, pick) {
  const roster = loadRoster().map((b) => b.id);
  const jobs = [];
  const base = seedCounter; // 固定起点：循环里 freshSeed 还会自增 seedCounter
  for (let k = 0; k < count; k++) {
    let bots;
    if (pick && pick.length === MODES[mode].players) bots = pick.slice();
    else if (mode === 'duel') {
      // 轮转所有有序对，覆盖每个对手和两个席位
      const pairs = [];
      for (const a of roster) for (const b of roster) if (a !== b) pairs.push([a, b]);
      bots = pairs[(base + k) % pairs.length];
    } else {
      // 四人：从选手库按步进轮换挑 4 名不同选手（不足 4 名时循环补齐）并旋转席位
      bots = [];
      for (let s = 0; s < 4; s++) bots.push(roster[(base + k * 3 + s) % roster.length]);
      const r = (base + k) % 4;
      bots = bots.slice(r).concat(bots.slice(0, r));
    }
    jobs.push({mode, bots, seed: freshSeed(mode)});
  }
  return jobs;
}

// ---------------------------------------------------------------- mount

function createMazeArena({storeDir, autoSeed = true} = {}) {
  const store = new MazeStore(storeDir);
  const scheduler = new Scheduler(store);

  // 第一次启动时榜单是空的：现场跑一批真对局，让页面有东西可看。
  // 这是真实计算出来的对局（标记 auto），不是预置数据。
  if (autoSeed && store.matches.length === 0) {
    scheduler.enqueue([...pairings('duel', 12), ...pairings('ffa', 6)].map((j) => ({...j, auto: true})));
  }

  function stats() {
    const duel = store.of('duel'), ffa = store.of('ffa');
    const names = new Set();
    for (const m of store.matches) for (const s of m.seats) names.add(s.bot);
    return {
      matches: store.matches.length, entrants: names.size,
      modes: {duel: {played: duel.length, entrants: new Set(duel.flatMap((m) => m.seats.map((s) => s.bot))).size},
        ffa: {played: ffa.length, entrants: new Set(ffa.flatMap((m) => m.seats.map((s) => s.bot))).size}},
    };
  }

  function rosterView() {
    return loadRoster().map((b) => ({id: b.id, name: b.name, title: b.title, style: b.style, tier: b.tier, sha256: b.sha256.slice(0, 16), bytes: b.bytes}));
  }

  // 分布式计算节点需要的源码包：不把本地绝对路径发给节点，只发 id、摘要与源码。
  // 默认严格按用户赛季政策只发 season-1 六位新选手；NODE_INCLUDE_LEGACY_ROSTER=1
  // 时才把 9 个内置练习 bot 一并放回自动排位池。文件本身始终保留，手动约战不受影响。
  function rosterSources() {
    const activeOnly = !seasonRoster.includeLegacyRoster();
    return loadRoster()
      .filter((b) => !activeOnly || b.kind === 'season-1')
      .map((b) => ({
        id: b.id,
        name: b.name,
        api: 'maze',
        sha256: b.sha256,
        bytes: b.bytes,
        code: fs.readFileSync(b.abs, 'utf8'),
      }));
  }

  function standings(mode) {
    const list = store.of(mode === 'ffa' ? 'ffa' : 'duel');
    return mode === 'ffa' ? ffaStandings(list) : duelStandings(list);
  }

  // 中心调度器收到的迷宫结果已经在节点端真实跑完；这里复用 toEntry，保证写出的
  // 条目与本机 worker 落库的 MazeStore 格式逐字段一致（包括 fightStats 指纹）。
  function recordExternalMatch({mode, seed, rounds, seats, seatNames, result, replay, nodeId, taskId}) {
    const spec = MODES[mode];
    if (!spec) throw new Error('未知迷宫模式：' + mode);
    if (!Array.isArray(seats) || seats.length !== spec.players) throw new Error('迷宫 ' + mode + ' 需要 ' + spec.players + ' 个席位');
    if (!result || typeof result !== 'object') throw new Error('缺少迷宫结果');
    if (!replay || typeof replay !== 'object') throw new Error('缺少迷宫回放');
    const job = {
      mode: spec.id,
      players: spec.players,
      rounds: rounds || result.rounds || spec.rounds,
      seed: seed ?? result.seed,
      bots: seats,
      names: Array.isArray(seatNames) && seatNames.length === seats.length ? seatNames : seats,
      auto: false,
    };
    const entry = toEntry(job, result, replay);
    const existing = store.get(entry.id);
    if (existing) return existing.id;
    entry.nodeId = nodeId || null;
    entry.taskId = taskId || null;
    entry.external = true;
    store.add(entry);
    return entry.id;
  }

  async function mount({json, res, url, req, readBody}) {
    const p = url.pathname;
    if (!p.startsWith('/api/maze/')) return false;
    const method = (req && req.method) || 'GET';

    if (p === '/api/maze/roster') {
      json(res, 200, {rulesVersion: RULES_VERSION, bots: rosterView()});
      return true;
    }

    if (p === '/api/maze/bot-source') {
      const b = loadRoster().find((x) => x.id === url.searchParams.get('id'));
      if (!b) { json(res, 404, {ok: false, error: '没有这个选手'}); return true; }
      json(res, 200, {ok: true, id: b.id, name: b.name, sha256: b.sha256, source: fs.readFileSync(b.abs, 'utf8')});
      return true;
    }

    if (p === '/api/maze/replay') {
      const m = store.get(url.searchParams.get('id') || '') || store.matches.find((x) => x.replay && (!url.searchParams.get('mode') || x.mode === url.searchParams.get('mode')));
      if (!m) { json(res, 404, {ok: false, error: '找不到这一局'}); return true; }
      if (!m.replay) { json(res, 410, {ok: false, error: '这一局的回放已回收，只剩摘要', match: summary(m)}); return true; }
      json(res, 200, {ok: true, match: summary(m), replay: m.replay});
      return true;
    }

    const mm = /^\/api\/maze\/(duel|ffa)\/(state|matches|match)$/.exec(p);
    if (!mm) { json(res, 404, {ok: false, error: '没有这个接口'}); return true; }
    const mode = MODES[mm[1]];

    if (mm[2] === 'state') {
      const list = store.of(mode.id);
      const standings = mode.id === 'duel' ? duelStandings(list) : ffaStandings(list);
      const kills = list.reduce((n, m) => n + (m.kills || 0), 0);
      const rounds = list.reduce((n, m) => n + m.roundResults.length, 0);
      const timeouts = list.reduce((n, m) => n + m.roundResults.filter((r) => r.reason === 'timeout').length, 0);
      json(res, 200, {
        game: 'maze', mode: mode.id, modeName: mode.name, rules: mode.rules, rulesVersion: RULES_VERSION,
        players: mode.players, rounds: mode.rounds,
        standings, roster: rosterView(),
        totals: {matches: list.length, rounds, kills, timeoutRounds: timeouts},
        queue: {pending: scheduler.pending, done: scheduler.done, failed: scheduler.failed},
      });
      return true;
    }

    if (mm[2] === 'matches') {
      const limit = Math.min(200, Number(url.searchParams.get('limit')) || 40);
      json(res, 200, {ok: true, matches: store.of(mode.id).slice(0, limit).map(summary)});
      return true;
    }

    // POST /api/maze/:mode/match  {bots?: [id...], seed?, count?}
    if (method !== 'POST') { json(res, 405, {ok: false, error: '需要 POST'}); return true; }
    let body = {};
    try { body = JSON.parse(String(await readBody(req, 1 << 16)) || '{}'); } catch {
      json(res, 400, {ok: false, error: '请求体不是合法 JSON'}); return true;
    }
    const roster = loadRoster();
    const pick = Array.isArray(body.bots) ? body.bots : null;
    if (pick && (pick.length !== mode.players || pick.some((id) => !roster.find((b) => b.id === id)))) {
      json(res, 400, {ok: false, error: `需要 ${mode.players} 个有效的选手 id`}); return true;
    }
    const count = Math.max(1, Math.min(MAX_BATCH, Number(body.count) || 1));
    const jobs = pairings(mode.id, count, pick);
    if (count === 1 && (typeof body.seed === 'string' || Number.isInteger(body.seed))) jobs[0].seed = body.seed;
    const entries = await scheduler.enqueue(jobs);
    if (!entries.length) { json(res, 500, {ok: false, error: scheduler.lastError || '对局失败'}); return true; }
    json(res, 200, {ok: true, matches: entries.map(summary)});
    return true;
  }

  return {mount, stats, store, scheduler, roster: rosterView, rosterSources, standings, recordExternalMatch, MODES, RULES_VERSION};
}

module.exports = {createMazeArena, duelStandings, ffaStandings, MODES, RULES_VERSION};
