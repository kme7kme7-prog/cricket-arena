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
//   GET  /api/ffa/replay?latest=1
//   GET  /api/rotation                   scheduler state
//
// Safety: everyone's bot runs in a worker thread with a hard per-action
// deadline, and the arena never executes a script that fails the SHA check
// recorded in web/classic/roster.json.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {Worker} = require('node:worker_threads');
const {performance} = require('node:perf_hooks');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const STORE = path.join(ROOT, 'artifacts', 'arena');
const PORT = Number(process.env.PORT || 8100);
const HOST = process.env.HOST || '127.0.0.1';

const ACTION_TIMEOUT_MS = 2000;
const MATCH_TIMEOUT_MS = 60000;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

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
  if (!fs.existsSync(ROSTER_FILE)) return [];
  const roster = JSON.parse(fs.readFileSync(ROSTER_FILE, 'utf8'));
  const out = [];
  for (const entry of roster) {
    const file = path.join(BOT_DIR, entry.id + '.js');
    if (!fs.existsSync(file)) continue;
    const bytes = fs.readFileSync(file);
    // The frontend refuses a bot whose digest differs; do the same here.
    if (sha256(bytes) !== entry.sha256) continue;
    out.push({id: entry.id, name: entry.name, file, code: bytes.toString('utf8')});
  }
  return out;
}

// ---------------------------------------------------------------- sandbox
//
// Each action runs in a fresh worker with a deadline. Bot code is treated as
// untrusted: no filesystem, no network, no timers beyond the deadline.
// The worker is terminated on timeout, which is what makes the deadline real.

function askBot(code, observation) {
  return new Promise((resolve) => {
    let settled = false;
    const worker = new Worker(
      `
      const {parentPort, workerData} = require('node:worker_threads');
      const vm = require('node:vm');
      const module = {exports: {}};
      const sandbox = {module, exports: module.exports, console: {log() {}, error() {}, warn() {}}};
      try {
        vm.createContext(sandbox);
        vm.runInContext(workerData.code, sandbox, {timeout: workerData.compileMs, filename: 'bot.js'});
        const api = module.exports && (module.exports.act ? module.exports : sandbox.module.exports);
        if (!api || typeof api.act !== 'function') throw new Error('bot 必须导出 act(observation)');
        const action = api.act(workerData.observation);
        parentPort.postMessage({ok: true, action: Array.isArray(action) ? action : null});
      } catch (error) {
        parentPort.postMessage({ok: false, error: String(error && error.message || error)});
      }
      `,
      {
        eval: true,
        workerData: {code, observation, compileMs: ACTION_TIMEOUT_MS},
        resourceLimits: {maxOldGenerationSizeMb: 128},
      }
    );

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate().catch(() => {});
      resolve({ok: false, error: '动作超时'});
    }, ACTION_TIMEOUT_MS);

    worker.once('message', (msg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().catch(() => {});
      resolve(msg);
    });
    worker.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ok: false, error: String(err && err.message || err)});
    });
    worker.once('exit', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ok: false, error: 'worker 提前退出'});
    });
  });
}

// ---------------------------------------------------------------- adapters
//
// Two bot interfaces exist in this project and both must keep working:
//
//   modern  what the duel and ffa cores observe(): 2-D boolean/int rows,
//           named *_cells and counts, plus rule metadata.
//   show1   what the classic exhibition bots expect: flat 1-D arrays with
//           h/w and the names used by Show1's own viewer (armies, owned,
//           opponent, neutral, fog, mountains, castles, generals,
//           structures_in_fog, player, turn).
//
// The classic roster in web/classic/bots is entirely show1, so the arena
// converts the modern observation into the flat shape before handing it over.
// No rule changes: this is a pure projection of what the seat is allowed to
// see.
const flat = (rows) => (Array.isArray(rows) && Array.isArray(rows[0]) ? rows.flat() : rows);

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

function toShow1(observation, seat) {
  if (observation && typeof observation.h === 'number' && Array.isArray(observation.armies) && !Array.isArray(observation.armies[0])) {
    // already flat: leave it alone
    return observation;
  }
  const armies2d = observation.armies;
  const h = armies2d.length;
  const w = armies2d[0].length;
  const counts = (n) => (n > 0 ? 1 : 0);
  return {
    apiVersion: 'aob-generals-bot/1',
    mode: 'duel',
    players: 2,
    player: seat,
    h,
    w,
    turn: observation.timestep ?? 0,
    armies: flat(observation.armies),
    owned: flat(observation.owned_cells).map(counts),
    opponent: flat(observation.opponent_cells).map(counts),
    neutral: flat(observation.neutral_cells).map(counts),
    fog: flat(observation.fog_cells).map(counts),
    mountains: flat(observation.mountains).map(counts),
    castles: flat(observation.castles).map(counts),
    generals: flat(observation.generals).map(counts),
    structures_in_fog: flat(observation.structures_in_fog).map(counts),
    land: observation.owned_land_count ?? 0,
    army: observation.owned_army_count ?? 0,
    enemy_land: observation.opponent_land_count ?? 0,
    enemy_army: observation.opponent_army_count ?? 0,
  };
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
    map = {seed, grid: fallbackGrid(null, seed)};
  }

  const state = core.createGame(map.grid);
  const seats = [blue, red];
  const faults = [0, 0];
  const frames = [];

  const started = performance.now();
  let result = '';

  for (let turn = 0; ; turn++) {
    // supply's own frame() seeds the connectivity mask for both seats, so the
    // 'supplied' flag is correct without the caller passing anything.
    frames.push(core.frame(state));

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
    if (performance.now() - started > MATCH_TIMEOUT_MS) {
      result = '超过单局时长上限，判平';
      break;
    }

    const actions = [];
    for (let seat = 0; seat < 2; seat++) {
      const obs = toShow1(core.observe(state, seat), seat);
      const reply = await askBot(seats[seat].code, obs);
      if (!reply.ok) {
        faults[seat]++;
        if (faults[seat] === 1) seats[seat].lastError = reply.error;
        actions.push(null);
      } else {
        actions.push(toDuelAction(reply.action));
      }
    }
    core.step(state, actions);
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
  const n = Number.isInteger(size) && size >= 8 && size <= 26 ? size : 15;
  const rnd = mulberry32((Number(seed) || 1) >>> 0);
  const grid = Array.from({length: n}, () => new Array(n).fill(0));
  grid[1][1] = 1;
  grid[n - 2][n - 2] = 2;
  const mid = Math.floor(n / 2);
  for (const [r, c] of [[mid, 2], [2, mid], [n - 3, mid], [mid, n - 3]]) grid[r][c] = 40 + Math.floor(rnd() * 20);
  for (let i = 0; i < Math.floor(n * n * 0.18); i++) {
    const r = Math.floor(rnd() * n);
    const c = Math.floor(rnd() * n);
    if (r <= 1 && c <= 1) continue;
    if (r >= n - 2 && c >= n - 2) continue;
    if (grid[r][c] !== 0) continue;
    grid[r][c] = -2;
    grid[n - 1 - r][n - 1 - c] = -2;
  }
  return grid;
}

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

module.exports = {playDuel, loadRoster, fallbackGrid};

// ---------------------------------------------------------------- server



function route(req, res, store) {
  const url = new URL(req.url, 'http://' + HOST + ':' + PORT);
  const p = url.pathname;
  if (p.startsWith('/api/')) {
    handleApi(req, res, url, store).catch((error) => {
      json(res, 500, {error: String(error && error.message || error)});
    });
    return;
  }
  serveStatic(res, p);
}

function serveStatic(res, p) {
  let rel = decodeURIComponent(p);
  if (rel.endsWith('/')) rel += 'index.html';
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
    '.md': 'text/plain; charset=utf-8',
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

function json(res, code, body) {
  res.writeHead(code, {'Content-Type': 'application/json; charset=utf-8'});
  res.end(JSON.stringify(body));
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

class ArenaStore {
  constructor(dir) {
    this.dir = dir;
    this.matches = [];
    this.submissions = [];
    fs.mkdirSync(dir, {recursive: true});
    this.load();
  }

  file(name) {
    return path.join(this.dir, name);
  }

  load() {
    for (const [name, key] of [['matches.json', 'matches'], ['submissions.json', 'submissions']]) {
      const f = this.file(name);
      if (!fs.existsSync(f)) continue;
      try {
        this[key] = JSON.parse(fs.readFileSync(f, 'utf8'));
      } catch {}
    }
  }

  save(key, name) {
    fs.writeFileSync(this.file(name), JSON.stringify(this[key], null, 2) + '\n', 'utf8');
  }

  addMatch(match) {
    const id = sha256(JSON.stringify([match.rules, match.seed, match.seats, match.frames.length])).slice(0, 16);
    if (this.matches.some((m) => m.id === id)) return id;
    // Keep the last 40 matches in full; older ones keep only the summary.
    this.matches.unshift({
      id,
      rules: match.rules,
      seed: match.seed,
      seats: match.seats,
      result: match.result,
      turns: match.frames.length - 1,
      at: new Date().toISOString(),
      frames: match.frames,
    });
    for (const m of this.matches.slice(40)) delete m.frames;
    this.save('matches', 'matches.json');
    return id;
  }

  match(id) {
    return this.matches.find((m) => m.id === id) || null;
  }
}

// ---------------------------------------------------------------- api

async function handleApi(req, res, url, store) {
  const p = url.pathname;

  if (p === '/api/bots') {
    const bots = loadRoster().map((b) => ({id: b.id, name: b.name}));
    return json(res, 200, {bots});
  }

  if (p === '/api/demo') {
    const bots = loadRoster();
    if (bots.length < 2) return json(res, 503, {error: '选手库为空，无法演示'});
    const blue = bots.find((b) => b.id === 'locust') || bots[0];
    const red = bots.find((b) => b.id === 'blitz') || bots[1];
    const match = await playDuel({rules: 'standard', blue, red, seed: 12010, maxTurns: 400});
    store.addMatch(match);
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
    const pick = (id) => bots.find((b) => b.id === id);
    const blue = pick(body.blue);
    const red = pick(body.red);
    if (!blue || !red) return json(res, 400, {error: '未知选手'});
    const seed = Number.isInteger(body.seed) ? body.seed : 12010;
    const rules = ['standard', 'supply'].includes(body.rules) ? body.rules : 'standard';
    const match = await playDuel({rules, blue, red, seed, maxTurns: 600});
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
    const m = store.match(id);
    if (!m) return json(res, 404, {error: '找不到这份回放'});
    if (!m.frames) return json(res, 410, {error: '这份回放的帧已被回收，请重新对局'});
    return json(res, 200, {
      width: m.frames[0].cells.length === 0 ? 0 : Math.round(Math.sqrt(m.frames[0].cells.length)),
      height: Math.round(Math.sqrt(m.frames[0].cells.length)),
      rules: m.rules,
      title: m.seats.map((s) => s.name).join(' 对 '),
      result: m.result,
      seats: m.seats,
      frames: m.frames,
    });
  }

  if (p === '/api/trial' || p === '/api/elo' || p === '/api/ffa') {
    const rules = url.searchParams.get('rules') || 'standard';
    const list = store.matches.filter((m) => !rules || m.rules.includes(rules));
    const tally = new Map();
    for (const m of list) {
      const names = m.seats.map((s) => s.name);
      const won = /蓝方/.test(m.result) ? 0 : /红方/.test(m.result) ? 1 : -1;
      names.forEach((name, seat) => {
        const row = tally.get(name) || {id: name, name, model: '', played: 0, wins: 0, draws: 0, losses: 0, elo: 2000};
        row.played++;
        if (won === -1) row.draws++;
        else if (won === seat) row.wins++;
        else row.losses++;
        tally.set(name, row);
      });
    }
    const standings = [...tally.values()]
      .map((r) => ({...r, elo: Math.round(2000 + 32 * (r.wins - r.losses)), provisional: r.played < 12}))
      .sort((a, b) => b.elo - a.elo)
      .map((r, i) => ({...r, rank: i + 1}));
    if (p === '/api/ffa') return json(res, 200, {standings: []});
    return json(res, 200, {standings, note: '共 ' + standings.length + ' 位选手 · ' + list.length + ' 场已记录'});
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
    return json(res, 200, {
      state: '自动排位未启用',
      message: '当前没有正在运行的赛季。记录 ' + store.matches.length + ' 场对局。',
      queue: [],
    });
  }

  if (p === '/api/ffa/replay') {
    // Four-seat playback is not wired to a scheduler yet; report clearly.
    return json(res, 404, {error: '四人混战还没有记录的对局'});
  }

  if (p === '/api/invite') {
    if (req.method !== 'POST') return json(res, 405, {error: '需要 POST'});
    const raw = await readBody(req, 4 << 20);
    const type = req.headers['content-type'] || '';
    if (!type.includes('multipart/form-data')) return json(res, 415, {error: '需要 multipart/form-data'});
    const text = raw.toString('latin1');
    const nameMatch = /name="name"\r?\n\r?\n([\s\S]*?)\r?\n--/.exec(text);
    const scriptMatch = /name="script"; filename="([^"]*)"\r?\nContent-Type:[^\r\n]*\r?\n\r?\n([\s\S]*?)\r?\n--/.exec(text);
    if (!scriptMatch) return json(res, 400, {error: '没有收到 bot.js'});
    const name = (nameMatch && nameMatch[1].trim()) || scriptMatch[1] || 'submission';
    const code = scriptMatch[2];
    if (code.length === 0 || code.length > 65536) return json(res, 400, {error: 'bot.js 须为 1–65536 字节'});
    const entry = {
      name,
      file: scriptMatch[1],
      sha256: sha256(Buffer.from(code, 'latin1')),
      bytes: code.length,
      at: new Date().toISOString(),
    };
    store.submissions.push(entry);
    store.save('submissions', 'submissions.json');
    return json(res, 200, {ok: true, name, sha256: entry.sha256});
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
  });
}
