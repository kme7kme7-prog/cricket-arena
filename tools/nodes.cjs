'use strict';
// 计算节点协调器 —— /api/nodes/* 由这里提供。
//
// 为什么单独一个文件：tools/arena.cjs 只负责本机约战。远程节点要的是另一套
// 东西：注册、心跳、任务租约、结果去重。把它放在这个文件里，双人局、四人局、
// 天梯、投稿那一整套一行都不用碰；调用方只需要在 handleApi 里挂一句。
//
// 设计要点（照 _old-show1/tools/tank-ladder 的调度器思路，但不照搬它的
// SQLite + QuickJS 实现）：
//
//   租约而不是队列锁    任务领走时写 leaseUntil。节点掉线，租约自然过期，
//                       任务回到 queued，可以被别的节点重新领走 —— 不需要
//                       任何"检测掉线"的定时器去猜。
//   结果只算一次        每个 taskId 落库后写进 results。迟到的重复结果返回
//                       duplicate:true，不再记一遍；租约过期后才回来的结果
//                       只要这个 taskId 还没落库就照样收下 —— 网络抖动不该
//                       让一局真实的比赛白跑。
//   欠场次优先          和参考实现一致：场次最少的当锚点，其余按场次排。
//   席位轮换            同一对选手交替先后手（双人局）、同一批四人按 24 种
//                       排列轮换（四人局），避免"永远坐同一个出生位"。
//   不伪造              结果带上 nodeId 和 taskId，能查出哪台机器算的；
//                       算失败的任务记为 failed 并写明原因，不补一条假对局。
//
// 状态落盘：artifacts/nodes/state.json，写临时文件再 rename，掉电不会写出
// 半个 JSON。任务表有上限，超出后丢弃最老的已完成任务（只丢记录，不删文件）。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {pathToFileURL} = require('node:url');
const seatProbe = require('./seat-probe.cjs');

const ROOT = path.join(__dirname, '..');
// 状态目录可以用 NODE_STATE_DIR 覆盖：自测时用独立目录，不去动生产那份。
// 默认落在 artifacts/arena/nodes 下 —— artifacts/arena/ 已经在 .gitignore 里，
// 运行产物本来就不进版本库。
const STATE_DIR = process.env.NODE_STATE_DIR
  ? path.resolve(process.env.NODE_STATE_DIR)
  : path.join(ROOT, 'artifacts', 'arena', 'nodes');
const STATE_FILE = path.join(STATE_DIR, 'state.json');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// 任务参数
const LEASE_MS = 180000; // 一个任务被领走后 3 分钟内必须回报，否则重新入队
// 续租天花板：节点可以心跳续租，但一个任务从第一次被领走到现在不能超过这个
// 总时长。否则一个死死不变的节点（或一个只是忘记回报的 bug）能把任务永久
// 占着，其他人永远领不到。双人局实测最长单局约 20 秒，四人局几秒，两小时
// 上限对真实对局完全够用，对卡死的任务是个确切边界。
const MAX_LEASE_TOTAL_MS = 2 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 3; // 同一任务最多被领走三次，之后判 failed
const TARGET_QUEUE = Number(process.env.NODE_QUEUE_TARGET || 8); // 预排多少任务
const MAX_TASKS = 600; // 状态文件里的任务上限
const MAX_RESULT_BYTES = 24 << 20;
const MAX_REGISTRATIONS_PER_MINUTE = 30;

// 排单用的赛道顺序。想只跑双人局就设 NODE_TRACKS=standard,supply。
const TRACKS = String(process.env.NODE_TRACKS || 'standard,supply,ffa')
  .split(',')
  .map((s) => s.trim())
  .filter((s) => ['standard', 'supply', 'ffa'].includes(s));

// 双人局用起始包里已经发布的三张练习图（14/18/22），轮流使用。
const DUEL_SEEDS = [12010, 12011, 12012];
// 回合上限取 1200 而不是竞技场自带的 600：
//
// 节点是一次批量的后台计算，不是等用户点击的页面，多跑几百回合的代价几乎
// 看不见。而 600 回合确实会把真实存在胜负的对局裁成平局 —— 实测 sol vs terra
// （断粮）到第 627 回合才分胜负，600 上限会把它报成平局。
//
// 实测（同一批两人档，8 对，各打两张图）：600 上限 8 局里 2 局判平，
// 1200 上限只剩 1 局，单局平均耗时 183 → 189 ms，基本没有代价。
const DUEL_MAX_TURNS = 1200;
const FFA_MAX_TURNS = 600;

// 可选：把网站放到公网时设一个注册口令，否则任何人都能注册节点吃你的 CPU。
const REGISTER_SECRET = process.env.CRICKET_NODE_SECRET || '';

// ---------------------------------------------------------------- state

function emptyState() {
  return {
    version: 1,
    nodes: {},
    tasks: [],
    results: {},
    counter: {seq: 0, track: 0, duelSeed: 0, ffaSeed: 0, duelPair: {}, ffaRotation: 0},
  };
}

function loadState() {
  fs.mkdirSync(STATE_DIR, {recursive: true});
  if (!fs.existsSync(STATE_FILE)) return emptyState();
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    const base = emptyState();
    return {
      version: 1,
      nodes: raw.nodes && typeof raw.nodes === 'object' ? raw.nodes : base.nodes,
      tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
      results: raw.results && typeof raw.results === 'object' ? raw.results : {},
      counter: {...base.counter, ...(raw.counter || {})},
    };
  } catch {
    // 状态文件坏了不能静默重置：把坏文件改名留证据，再起一份新的。
    const aside = STATE_FILE + '.broken-' + Date.now();
    try {
      fs.renameSync(STATE_FILE, aside);
      console.error('[nodes] 状态文件无法解析，已改名为 ' + path.basename(aside) + '，从空状态开始');
    } catch {}
    return emptyState();
  }
}

function saveState(state) {
  // 任务表封顶：先丢最老的已结算任务，未结算的一个都不丢。
  if (state.tasks.length > MAX_TASKS) {
    const pending = state.tasks.filter((t) => t.status === 'queued' || t.status === 'leased');
    const settled = state.tasks.filter((t) => t.status !== 'queued' && t.status !== 'leased');
    const keep = Math.max(0, MAX_TASKS - pending.length);
    state.tasks = [...settled.slice(Math.max(0, settled.length - keep)), ...pending];
  }
  const clean = (nodes) => {
    const out = {};
    for (const [id, n] of Object.entries(nodes)) {
      const {tokenHash, ...rest} = n;
      out[id] = {...rest, tokenHash};
    }
    return out;
  };
  const body = JSON.stringify({...state, nodes: clean(state.nodes)}, null, 2) + '\n';
  fs.mkdirSync(STATE_DIR, {recursive: true});
  const tmp = STATE_FILE + '.next';
  fs.writeFileSync(tmp, body, 'utf8');
  fs.renameSync(tmp, STATE_FILE);
}

// ---------------------------------------------------------------- helpers

const now = () => Date.now();

// 租约过期的任务回到队列。所有入口都先扫一遍：不需要额外的定时器，也不依赖
// 某个节点"报告自己掉线"。
function sweep(state) {
  let changed = false;
  const t = now();
  for (const task of state.tasks) {
    if (task.status !== 'leased') continue;
    const expired = !task.leaseUntil || task.leaseUntil <= t;
    // 续租也有天花板：见 MAX_LEASE_TOTAL_MS。
    const tooLong = task.leasedAt && t - task.leasedAt > MAX_LEASE_TOTAL_MS;
    if (!expired && !tooLong) continue;
    if (task.attempts >= MAX_ATTEMPTS || tooLong) {
      task.status = 'failed';
      task.finishedAt = t;
      task.error = tooLong
        ? '被占用超过 ' + Math.round(MAX_LEASE_TOTAL_MS / 3600000) + ' 小时仍未回报，判定失败'
        : '被领走 ' + task.attempts + ' 次都没有回报（节点掉线或超时），判定失败';
      changed = true;
      continue;
    }
    task.status = 'queued';
    task.leaseUntil = null;
    task.leasedTo = null;
    changed = true;
  }
  return changed;
}

function nodeStatus(node) {
  if (!node) return 'unknown';
  if (!node.lastSeen) return 'never';
  const age = now() - node.lastSeen;
  if (age < 15000) return 'online';
  if (age < 120000) return 'idle';
  return 'offline';
}

function publicNode(node) {
  return {
    id: node.id,
    name: node.name,
    concurrency: node.concurrency,
    status: nodeStatus(node),
    createdAt: node.createdAt,
    lastSeen: node.lastSeen || null,
    tasksDone: node.tasksDone || 0,
    tasksFailed: node.tasksFailed || 0,
    inflight: node.inflight || 0,
    lastResult: node.lastResult || null,
    lastError: node.lastError || null,
    version: node.version || null,
  };
}

function taskSummary(task) {
  return {
    taskId: task.id,
    game: task.game,
    mode: task.mode,
    seed: task.seed,
    seats: task.seatIds,
    maxTurns: task.maxTurns,
    status: task.status,
    attempts: task.attempts || 0,
    leasedTo: task.leasedTo || null,
    leaseUntil: task.leaseUntil || null,
    createdAt: task.createdAt,
    finishedAt: task.finishedAt || null,
    nodeId: task.nodeId || null,
    matchId: task.matchId || null,
    error: task.error || null,
  };
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), {status: 413}));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- roster

// 探测结论的进程内缓存。键是 mode + ':seat:' + id，值是 {ok, reason}。
// 探测是异步跑的（要真跑短局）：
//   running  排单先等一等，不要把已知不能打的稿子排进队列；
//   done     按结论过滤；
//   failed   探测本身没跑起来，按"不滤"处理（宁可多试一场，也不停死队列）。
const suit = new Map();
let probing = null;
let probeState = 'idle';
let probeStartedAt = 0;
// 探测最多挡住排单这么久。超时就先排单：探测自己出问题不该停掉整个队列。
const PROBE_GATE_MS = 60000;

// 双人陪练池：起始包里已经发布的四位官方陪练，它们的双人接口是钉死的要件，
// 拿它们当探测局的"已知可打"对手。
const DUEL_ANCHOR_IDS = ['coach:luna', 'coach:terra', 'coach:sol', 'coach:sol6'];

// 双人局的选手来源是 arena.cjs 的 loadRoster()：官方陪练 + 展示稿 + 参赛稿。
// 这里只把它们摊成"可下发的源码包"。源码带 sha256，节点执行前会再核一遍。
function duelSources(loadRoster) {
  let roster = [];
  try {
    roster = loadRoster() || [];
  } catch {
    return [];
  }
  const out = [];
  for (const bot of roster) {
    let code = bot.code;
    if (!code && bot.file && fs.existsSync(bot.file)) {
      try {
        code = fs.readFileSync(bot.file, 'utf8');
      } catch {
        continue;
      }
    }
    if (typeof code !== 'string' || !code.length) continue;
    if (code.length > 65536) continue; // 与竞技场同样的投稿体积上限
    // 探测已经明确判定不能打双人局的稿子，一律不下发。
    // 不滤掉它们就会得到"跑满 600 回合的假平局"，见 tools/seat-probe.cjs。
    const v = suit.get('duel:seat:' + bot.id);
    if (v && v.ok === false) continue;
    out.push({
      id: bot.id,
      name: bot.name,
      api: bot.kind === 'exhibition' ? 'show1' : 'native',
      sha256: sha256(Buffer.from(code, 'utf8')),
      bytes: Buffer.byteLength(code, 'utf8'),
      code,
    });
  }
  return out;
}

// 四人局只能派真正读四人观察的稿子，名单来自 ffa-arena 的 loadFfaRoster()。
function ffaSources() {
  let roster = [];
  try {
    roster = require('./ffa-arena.cjs').loadFfaRoster() || [];
  } catch {
    return [];
  }
  return roster
    .filter((b) => typeof b.code === 'string' && b.code.length && b.code.length <= 65536)
    .filter((b) => {
      const v = suit.get('ffa:seat:' + b.id);
      return !v || v.ok !== false;
    })
    .map((b) => ({
      id: b.id,
      name: b.name,
      api: b.api === 'show1' ? 'show1' : 'modern',
      sha256: sha256(Buffer.from(b.code, 'utf8')),
      bytes: Buffer.byteLength(b.code, 'utf8'),
      code: b.code,
    }));
}

// 把探测跑起来。只用仓库自己已有的引擎跑短局（tools/ffa-arena.cjs 的 playFfa
// 与 node-kit/lib/duel.mjs 的 playDuelTask），不落库、不计分。
//
// 失败不影响主流程：探测出问题时宁可不滤，也不要因为探测把整条队列停住。
function startProbes({loadRoster}) {
  if (probing) return probing;
  probeState = 'running';
  probeStartedAt = now();
  probing = (async () => {
    const srcOf = (s) => ({id: s.id, name: s.name, api: s.api, code: s.code});

    // 双人：候选 = 全部双人稿；陪练 = 四位已知可打的官方陪练。
    const duelAll = duelSources(loadRoster);
    const duelAnchors = duelAll.filter((s) => DUEL_ANCHOR_IDS.includes(s.id));
    if (duelAnchors.length && duelAll.length > duelAnchors.length) {
      const {playDuelTask} = await import(pathToFileURL(path.join(ROOT, 'node-kit', 'lib', 'duel.mjs')).href);
      const verdicts = await seatProbe.probeSources({
        mode: 'duel',
        candidates: duelAll,
        anchors: duelAnchors,
        srcOf,
        run: ({mode, seed, maxTurns, seats}) =>
          playDuelTask({taskId: 'seat-check', mode: mode === 'supply' ? 'supply' : 'standard', seed, maxTurns, rotation: 0, sources: seats}),
        log: (m) => console.log('[probe] ' + m),
      });
      for (const [id, v] of verdicts) suit.set('duel:seat:' + id, v);
    }

    // 四人：候选 = 全部四人稿；陪练 = 四位官方四人陪练。
    //
    // 必须用 node-kit 的 playFfaTask，不能用 tools/ffa-arena.cjs 的 playFfa：
    // 后者不返回 acted 字段，探测会把"拿不到 acted"当成“一次都没落子”，
    // 结果把四个正常陪练全部误剔。两者跑的都是同一份冻结内核，结果一致。
    const ffaAll = ffaSources();
    const ffaAnchors = ffaAll.filter((s) => /^ffa-coach:/.test(s.id));
    if (ffaAnchors.length >= 4 && ffaAll.length > 0) {
      const {playFfaTask} = await import(pathToFileURL(path.join(ROOT, 'node-kit', 'lib', 'ffa.mjs')).href);
      const verdicts = await seatProbe.probeSources({
        mode: 'ffa',
        candidates: ffaAll,
        anchors: ffaAnchors,
        srcOf,
        run: ({seed, maxTurns, seats}) =>
          playFfaTask({taskId: 'seat-check', mode: 'ffa', seed, maxTurns, rotation: 0, sources: seats}),
        log: (m) => console.log('[probe] ' + m),
      });
      for (const [id, v] of verdicts) suit.set('ffa:seat:' + id, v);
    }
    probeState = 'done';
    const rejected = [...suit.entries()].filter(([, v]) => v.ok === false);
    if (rejected.length) {
      console.log('[probe] 共剔除 ' + rejected.length + ' 个不适配稿件：' +
        rejected.map(([k, v]) => k.replace(/^(duel|ffa):seat:/, '') + '（' + v.reason + '）').join('；'));
    }
  })().catch((error) => {
    console.error('[probe] 稿件探测失败（不影响派单）：' + String((error && error.message) || error));
    probeState = 'failed';
  });
  return probing;
}

// ---------------------------------------------------------------- scheduler

// 每位选手已经打过多少场。名次/席位都无关，只数次数 —— 这就是"欠场次优先"。
function gamesBySeat(store) {
  const counts = new Map();
  for (const m of store.matches || []) {
    for (const seat of m.seats || []) {
      const key = seat.id || seat.name;
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return counts;
}

// 上一次被选为锚点的时刻，用来在同样"欠场次"的几个人之间轮换。
function lastAnchors(state) {
  const out = new Map();
  for (const task of state.tasks) {
    if (!task.anchorId) continue;
    const at = task.createdAt || 0;
    if ((out.get(task.anchorId) || 0) < at) out.set(task.anchorId, at);
  }
  return out;
}

function rankEntrants(sources, games, anchors) {
  const tie = (id) => {
    // 稳定的伪随机：同一个 id 每次得到同一个数，重启后排序不变。
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  };
  return sources
    .map((s) => ({
      ...s,
      games: games.get(s.id) || 0,
      lastAnchor: anchors.get(s.id) || 0,
      tie: tie(s.id),
    }))
    .sort((a, b) => a.games - b.games || a.lastAnchor - b.lastAnchor || a.tie - b.tie);
}

function alreadyPlanned(state, mode, seatIds, seed) {
  const key = seatIds.join('|');
  return state.tasks.some(
    (t) =>
      (t.status === 'queued' || t.status === 'leased') &&
      t.mode === mode &&
      t.seed === seed &&
      t.seatIds.join('|') === key
  );
}

function makeDuelTask(state, sources, games, anchors, mode) {
  if (!sources.length) return null;
  const ranked = rankEntrants(sources, games, anchors);
  const anchor = ranked[0];
  const others = ranked.slice(1);
  if (!others.length) return null;
  // 对手取次欠场次的那位；同一对选手连续碰面时，「欠场次优先」自然会把
  // 别人的场次追上来，不会卡在两个人身上。
  const opponent = others[0];
  // 先后手交替：同一对选手的第二场换边，否则永远同一方执蓝。
  const pairKey = [anchor.id, opponent.id].sort().join('~');
  const flip = (state.counter.duelPair[pairKey] || 0) % 2;
  state.counter.duelPair[pairKey] = (state.counter.duelPair[pairKey] || 0) + 1;
  const pair = flip ? [opponent, anchor] : [anchor, opponent];
  const seatIds = pair.map((s) => s.id);
  const seed = DUEL_SEEDS[state.counter.duelSeed++ % DUEL_SEEDS.length];
  if (alreadyPlanned(state, mode, seatIds, seed)) return null;
  return {
    id: 't' + (++state.counter.seq).toString(36) + '-' + mode + seed,
    game: 'generals',
    mode,
    seed,
    maxTurns: DUEL_MAX_TURNS,
    seatIds,
    anchorId: anchor.id,
    rotation: flip ? 1 : 0,
    sources: pair.map(({games: _g, lastAnchor: _l, tie: _t, ...s}) => s),
  };
}

function makeFfaTask(state, sources, games, anchors) {
  // 四人局的全周池：modern 和 show1 两种接口都能跑（读它们的稿子已经过
  // 探测确认，不适配的不在这里）。早期这里只取 modern，结果三个 show1 旧稿
  // 永远排不上一场 —— 它们能打，却被静默排除。
  const pool = sources;
  if (pool.length < 4) return null;
  const ranked = rankEntrants(pool, games, anchors);
  const anchor = ranked[0];
  const picked = [anchor];
  for (const cand of ranked.slice(1)) {
    if (picked.length === 4) break;
    if (picked.some((p) => p.id === cand.id)) continue;
    picked.push(cand);
  }
  if (picked.length !== 4) return null;
  let order = picked;
  try {
    order = require('./ffa-arena.cjs').permutationFor(picked, state.counter.ffaRotation % 24);
  } catch {}
  const rotation = state.counter.ffaRotation % 24;
  const seed = 11 + (state.counter.ffaSeed++ % 500);
  if (alreadyPlanned(state, 'ffa', order.map((s) => s.id), seed)) return null;
  return {
    id: 't' + (++state.counter.seq).toString(36) + '-ffa' + seed,
    game: 'generals',
    mode: 'ffa',
    seed,
    maxTurns: FFA_MAX_TURNS,
    seatIds: order.map((s) => s.id),
    anchorId: anchor.id,
    rotation,
    sources: order.map(({games: _g, lastAnchor: _l, tie: _t, ...s}) => s),
  };
}

// 补足预排队列。这是纯本地计算，不联网、不读文件以外的资源，所以可以放心
// 在每次心跳里调用。
function pump(state, store, loadRoster) {
  sweep(state);
  // 探测还没出结果时先不排：这一小段等待换来的是"队列里没有注定跑成
  // 假平局的稿子"。首次启动才有这段（结论会缓存到 probes.json）。
  if (probeState === 'running' && now() - probeStartedAt < PROBE_GATE_MS) return 0;
  const queued = state.tasks.filter((t) => t.status === 'queued').length;
  if (queued >= TARGET_QUEUE) return 0;
  const games = gamesBySeat(store);
  const anchors = lastAnchors(state);
  const duelCache = {sources: null};
  const ffaCache = {sources: null};
  let added = 0;
  let guard = 0;
  while (
    state.tasks.filter((t) => t.status === 'queued').length < TARGET_QUEUE &&
    guard++ < TARGET_QUEUE * 4
  ) {
    const track = TRACKS[state.counter.track % TRACKS.length];
    state.counter.track++;
    let task = null;
    if (track === 'ffa') {
      if (!ffaCache.sources) ffaCache.sources = ffaSources();
      task = makeFfaTask(state, ffaCache.sources, games, anchors);
      if (task) state.counter.ffaRotation = (state.counter.ffaRotation + 1) % 24;
    } else {
      if (!duelCache.sources) duelCache.sources = duelSources(loadRoster);
      task = makeDuelTask(state, duelCache.sources, games, anchors, track);
    }
    if (!task) break;
    task.status = 'queued';
    task.attempts = 0;
    task.createdAt = now();
    task.leaseUntil = null;
    task.leasedTo = null;
    // 排单时就把选手的场次记进本地计数，否则同一批排单会一直挑同一对人。
    for (const id of task.seatIds) games.set(id, (games.get(id) || 0) + 1);
    if (task.anchorId) anchors.set(task.anchorId, task.createdAt);
    state.tasks.push(task);
    added++;
  }
  return added;
}

// ---------------------------------------------------------------- results

// 节点回报的对局物件要和竞技场自己跑出来的形状一致，否则天梯与观赛页读不了。
// 这里只做结构校验，不重算任何分数：分数仍然由 computeElo / ffaStandings
// 从已记录的对局算出来，节点无法直接把某人顶到榜首。
function validateDuelResult(result) {
  if (!result || typeof result !== 'object') return '结果不是对象';
  if (!Array.isArray(result.frames) || !result.frames.length) return '缺少逐帧回放';
  if (!Array.isArray(result.seats) || result.seats.length !== 2) return '双人局必须有 2 个席位';
  if (!result.seats.every((s) => s && typeof s.name === 'string' && s.name.trim())) return '席位名缺失';
  if (typeof result.rules !== 'string' || !result.rules) return '缺少规则标识';
  if (typeof result.result !== 'string' || !result.result) return '缺少比赛结论';
  if (!Number.isInteger(result.seed)) return '缺少种子';
  const cells = result.frames[0] && result.frames[0].cells;
  if (!Array.isArray(cells) || !cells.length) return '回放帧没有棋盘';
  const side = Math.round(Math.sqrt(cells.length));
  if (side * side !== cells.length) return '棋盘格数不是平方数';
  return null;
}

function validateFfaResult(result) {
  if (!result || typeof result !== 'object') return '结果不是对象';
  if (!Array.isArray(result.frames) || !result.frames.length) return '缺少逐帧回放';
  if (!Array.isArray(result.seats) || result.seats.length !== 4) return '四人局必须有 4 个席位';
  if (!result.seats.every((s) => s && typeof s.name === 'string' && Number.isInteger(s.rank))) {
    return '席位名或名次缺失';
  }
  if (typeof result.rules !== 'string' || !result.rules.includes('ffa')) return '规则标识不是四人局';
  if (typeof result.result !== 'string' || !result.result) return '缺少比赛结论';
  const cells = result.frames[0] && result.frames[0].cells;
  if (!Array.isArray(cells) || !cells.length) return '回放帧没有棋盘';
  const side = Math.round(Math.sqrt(cells.length));
  if (side * side !== cells.length) return '棋盘格数不是平方数';
  return null;
}

function recordMatch(store, task, result, nodeId) {
  const match = {...result};
  // addMatch 自己负责去重和"只保留最近 40 局完整帧"的回收。
  const matchId = store.addMatch(match);
  const stored = store.match(matchId);
  if (stored) {
    stored.nodeId = nodeId; // 能查到是哪台机器算的
    stored.taskId = task.id;
    stored.mode = task.mode;
    if (Number.isInteger(result.turns)) stored.turns = result.turns;
    if (result.sampled !== undefined) stored.sampled = Boolean(result.sampled);
    if (result.stride !== undefined) stored.stride = result.stride;
    if (Number.isFinite(result.msPerTurn)) stored.msPerTurn = result.msPerTurn;
    if (Number.isFinite(result.elapsedMs)) stored.elapsedMs = result.elapsedMs;
    if (typeof result.stopReason === 'string') stored.stopReason = result.stopReason;
    if (result.winner) stored.winner = result.winner;
    if (result.rotation !== undefined) stored.seatOrder = 'r' + result.rotation;
    try {
      store.save('matches', 'matches.json');
    } catch {}
  }
  return matchId;
}

// ---------------------------------------------------------------- api

function mountNodesApi({json, res, url, req, store, loadRoster}) {
  const p = url.pathname;
  if (!p.startsWith('/api/nodes')) return false;
  const method = (req && req.method) || 'GET';

  const state = loadState();
  let dirty = sweep(state);
  const flush = () => {
    if (dirty) {
      saveState(state);
      dirty = false;
    }
  };

  // -- 注册 ---------------------------------------------------------------
  if (p === '/api/nodes/register') {
    if (method !== 'POST') {
      json(res, 405, {error: '注册需要 POST'});
      return true;
    }
    (async () => {
      const text = await readBody(req, 1 << 20);
      const body = parseJson(text);
      if (!body) throw Object.assign(new Error('请求体必须是 JSON'), {status: 400});

      if (REGISTER_SECRET) {
        const given = String(body.secret || req.headers['x-node-secret'] || '');
        if (given.length !== REGISTER_SECRET.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(REGISTER_SECRET))) {
          throw Object.assign(new Error('注册口令不正确'), {status: 403});
        }
      }

      const name = String(body.name || '').trim().slice(0, 80) || '未命名节点';
      const concurrency = Number.isInteger(body.concurrency) ? body.concurrency : 1;
      if (concurrency < 1 || concurrency > 16) {
        throw Object.assign(new Error('并发数须为 1–16'), {status: 400});
      }

      // 带着上次的 nodeId + token 回来的，就是同一台机器重连：沿用记录，
      // 它在飞的任务还在租约里，不需要重新排队。
      const existingId = typeof body.nodeId === 'string' ? body.nodeId : '';
      const existingToken = typeof body.token === 'string' ? body.token : '';
      const known = existingId ? state.nodes[existingId] : null;
      if (known && existingToken && known.tokenHash === sha256(existingToken)) {
        known.name = name;
        known.concurrency = concurrency;
        known.lastSeen = now();
        known.version = String(body.version || '').slice(0, 32) || known.version || null;
        known.reconnects = (known.reconnects || 0) + 1;
        dirty = true;
        pump(state, store, loadRoster);
        saveState(state);
        json(res, 200, {
          nodeId: known.id,
          token: existingToken,
          reconnected: true,
          heartbeatMs: 3000,
          leaseMs: LEASE_MS,
          concurrency,
          queue: state.tasks.filter((t) => t.status === 'queued').length,
        });
        return;
      }

      const nodeId = 'n-' + crypto.randomBytes(6).toString('hex');
      const token = crypto.randomBytes(32).toString('hex');
      state.nodes[nodeId] = {
        id: nodeId,
        name,
        concurrency,
        createdAt: now(),
        lastSeen: now(),
        tasksDone: 0,
        tasksFailed: 0,
        inflight: 0,
        tokenHash: sha256(token),
        reconnects: 0,
        version: String(body.version || '').slice(0, 32) || null,
        remote: req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : null,
      };
      pump(state, store, loadRoster);
      saveState(state);
      json(res, 200, {
        nodeId,
        token,
        reconnected: false,
        heartbeatMs: 3000,
        leaseMs: LEASE_MS,
        concurrency,
        queue: state.tasks.filter((t) => t.status === 'queued').length,
      });
    })().catch((error) => {
      if (!res.headersSent) json(res, error.status || 500, {error: String(error.message || error)});
    });
    return true;
  }

  // 以下三个接口都要 token。token 只在注册时返回一次，之后只存哈希。
  const auth = (body) => {
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
    const bodyToken = body && typeof body.token === 'string' ? body.token : '';
    const token = bearer || bodyToken;
    const nodeId = (body && typeof body.nodeId === 'string' && body.nodeId) || '';
    if (!nodeId || !token) return {error: '缺少 nodeId 或 token', status: 401};
    const node = state.nodes[nodeId];
    if (!node) return {error: '未知节点，请重新注册', status: 401};
    const digest = sha256(token);
    if (node.tokenHash.length !== digest.length || !crypto.timingSafeEqual(Buffer.from(node.tokenHash), Buffer.from(digest))) {
      return {error: 'token 不正确', status: 401};
    }
    return {node};
  };

  // -- 心跳（同时领任务） -------------------------------------------------
  if (p === '/api/nodes/heartbeat') {
    if (method !== 'POST') {
      json(res, 405, {error: '心跳需要 POST'});
      return true;
    }
    (async () => {
      const text = await readBody(req, 1 << 20);
      const body = parseJson(text);
      if (!body) throw Object.assign(new Error('请求体必须是 JSON'), {status: 400});
      const authed = auth(body);
      if (authed.error) throw Object.assign(new Error(authed.error), {status: authed.status});
      const node = authed.node;

      node.lastSeen = now();
      if (body.name) node.name = String(body.name).trim().slice(0, 80) || node.name;
      if (Number.isInteger(body.concurrency) && body.concurrency >= 1 && body.concurrency <= 16) {
        node.concurrency = body.concurrency;
      }
      if (body.version) node.version = String(body.version).slice(0, 32);
      dirty = true;

      // 节点在飞的任务：只保留还属于它的租约，别的（过期后被转给别处、
      // 或已经落库的）一律告诉它"别跑完了"。
      const inflight = Array.isArray(body.inflight) ? body.inflight.filter((x) => typeof x === 'string') : [];
      const cancel = [];
      for (const taskId of inflight) {
        const task = state.tasks.find((t) => t.id === taskId);
        if (!task) {
          cancel.push(taskId);
          continue;
        }
        if (task.status === 'done') {
          cancel.push(taskId);
          continue;
        }
        if (task.status === 'leased' && task.leasedTo === node.id) {
          // 续租：节点还活着，任务还在跑。但续租不能越过总时长天花板，
          // 否则一个卡死但一直在心跳的节点能把任务永久占住。
          if (task.leasedAt && now() - task.leasedAt > MAX_LEASE_TOTAL_MS) {
            cancel.push(taskId);
            continue;
          }
          task.leaseUntil = now() + LEASE_MS;
          dirty = true;
        } else if (task.status === 'queued') {
          // 租约刚刚过期，任务回到队列；这台节点还在跑，就再给它。
          task.status = 'leased';
          task.leasedTo = node.id;
          task.attempts++;
          task.leaseUntil = now() + LEASE_MS;
          if (!task.leasedAt) task.leasedAt = now();
          dirty = true;
        } else {
          cancel.push(taskId);
        }
      }
      node.inflight = inflight.filter((id) => !cancel.includes(id)).length;

      sweep(state);
      pump(state, store, loadRoster);

      // 派任务：空位 = 并发数 - 在飞数。
      const free = Math.max(0, node.concurrency - node.inflight);
      const tasks = [];
      if (free > 0) {
        const queued = state.tasks.filter((t) => t.status === 'queued');
        for (const task of queued.slice(0, free)) {
          task.status = 'leased';
          task.leasedTo = node.id;
          task.attempts = (task.attempts || 0) + 1;
          task.leaseUntil = now() + LEASE_MS;
          task.leasedAt = now();
          dirty = true;
          tasks.push({
            taskId: task.id,
            game: task.game,
            mode: task.mode,
            seed: task.seed,
            seats: task.seatIds,
            maxTurns: task.maxTurns,
            rotation: task.rotation || 0,
            leaseMs: LEASE_MS,
            sources: task.sources,
          });
        }
        node.inflight += tasks.length;
      }
      saveState(state);
      json(res, 200, {
        ok: true,
        tasks,
        cancel,
        heartbeatMs: 3000,
        queue: state.tasks.filter((t) => t.status === 'queued').length,
        inflight: node.inflight,
        slots: node.concurrency,
      });
    })().catch((error) => {
      if (!res.headersSent) json(res, error.status || 500, {error: String(error.message || error)});
    });
    return true;
  }

  // -- 回报结果 -----------------------------------------------------------
  if (p === '/api/nodes/result') {
    if (method !== 'POST') {
      json(res, 405, {error: '回报需要 POST'});
      return true;
    }
    (async () => {
      const text = await readBody(req, MAX_RESULT_BYTES);
      const body = parseJson(text);
      if (!body) throw Object.assign(new Error('请求体必须是 JSON'), {status: 400});
      const authed = auth(body);
      if (authed.error) throw Object.assign(new Error(authed.error), {status: authed.status});
      const node = authed.node;
      node.lastSeen = now();
      dirty = true;

      const taskId = typeof body.taskId === 'string' ? body.taskId : '';
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task) throw Object.assign(new Error('未知任务：' + taskId), {status: 404});

      // 幂等：同一个 taskId 只落库一次。重复回报直接告诉节点"已经算过了"，
      // 这样它可以从本地队列里删掉，不必再重试。
      if (state.results[taskId]) {
        task.status = 'done';
        task.nodeId = state.results[taskId].nodeId;
        task.matchId = state.results[taskId].matchId;
        saveState(state);
        json(res, 200, {ok: true, duplicate: true, matchId: state.results[taskId].matchId});
        return;
      }

      // 节点明确报告失败：任务记 failed 并写明原因，不补一条假对局。
      if (body.ok === false) {
        task.status = 'failed';
        task.finishedAt = now();
        task.error = String(body.error || '节点报告失败').slice(0, 500);
        task.attempts = Math.max(task.attempts || 0, MAX_ATTEMPTS);
        node.inflight = Math.max(0, (node.inflight || 0) - 1);
        node.tasksFailed = (node.tasksFailed || 0) + 1;
        node.lastError = task.error;
        saveState(state);
        json(res, 200, {ok: true, recorded: 'failed', taskId});
        return;
      }

      const result = body.result;
      const problem = task.mode === 'ffa' ? validateFfaResult(result) : validateDuelResult(result);
      if (problem) {
        // 结果形状不对不是"比赛输了"，是节点坏了：记 failed，保留原因。
        task.status = 'failed';
        task.finishedAt = now();
        task.error = '结果校验失败：' + problem;
        task.attempts = Math.max(task.attempts || 0, MAX_ATTEMPTS);
        node.inflight = Math.max(0, (node.inflight || 0) - 1);
        node.tasksFailed = (node.tasksFailed || 0) + 1;
        node.lastError = task.error;
        saveState(state);
        json(res, 200, {ok: false, recorded: 'failed', error: task.error});
        return;
      }

      let matchId;
      try {
        matchId = recordMatch(store, task, result, node.id);
      } catch (error) {
        task.status = 'failed';
        task.finishedAt = now();
        task.error = '写库失败：' + String((error && error.message) || error);
        node.inflight = Math.max(0, (node.inflight || 0) - 1);
        node.tasksFailed = (node.tasksFailed || 0) + 1;
        node.lastError = task.error;
        saveState(state);
        json(res, 200, {ok: false, recorded: 'failed', error: task.error});
        return;
      }

      task.status = 'done';
      task.finishedAt = now();
      task.nodeId = node.id;
      task.matchId = matchId;
      task.leaseUntil = null;
      task.result = {
        result: String(result.result).slice(0, 200),
        turns: Number.isInteger(result.turns) ? result.turns : null,
        elapsedMs: Number.isFinite(result.elapsedMs) ? result.elapsedMs : null,
      };
      state.results[taskId] = {nodeId: node.id, matchId, at: now()};
      node.inflight = Math.max(0, (node.inflight || 0) - 1);
      node.tasksDone = (node.tasksDone || 0) + 1;
      node.lastResult = {taskId, matchId, at: now(), mode: task.mode};
      pump(state, store, loadRoster);
      saveState(state);
      json(res, 200, {ok: true, duplicate: false, taskId, matchId});
    })().catch((error) => {
      if (!res.headersSent) json(res, error.status || 500, {error: String(error.message || error)});
    });
    return true;
  }

  // -- 节点列表 -----------------------------------------------------------
  if (p === '/api/nodes') {
    if (method !== 'GET') {
      json(res, 405, {error: '节点列表只支持 GET'});
      return true;
    }
    pump(state, store, loadRoster);
    flush();
    const nodes = Object.values(state.nodes).map(publicNode);
    const count = (status) => state.tasks.filter((t) => t.status === status).length;
    const recent = state.tasks
      .filter((t) => t.status === 'done' || t.status === 'failed')
      .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))
      .slice(0, 12)
      .map((t) => ({
        ...taskSummary(t),
        result: t.result ? t.result.result : null,
        turns: t.result ? t.result.turns : null,
      }));
    json(res, 200, {
      ok: true,
      nodes,
      scheduler: {
        enabled: true,
        tracks: TRACKS,
        target: TARGET_QUEUE,
        leaseMs: LEASE_MS,
        maxAttempts: MAX_ATTEMPTS,
        registrationsLocked: Boolean(REGISTER_SECRET),
      },
      tasks: {
        queued: count('queued'),
        leased: count('leased'),
        done: count('done'),
        failed: count('failed'),
        total: state.tasks.length,
      },
      recent,
      note: nodes.length
        ? '共 ' + nodes.length + ' 个节点，' + count('queued') + ' 个任务排队，' + count('done') + ' 个已算完'
        : '还没有节点注册。到 node-kit/ 里跑 start.cmd（或 start.sh）即可接入。',
    });
    return true;
  }

  // /api/nodes 下其它路径交给 arena.cjs 的 404。
  return false;
}

// 挂载时启动一个低频定时器补队列：没有任何节点心跳时也要把任务排好，
// 这样打开 /api/nodes 就能看到队列在动。unref 保证它不会拖住进程退出。
function startTicker({store, loadRoster}) {
  const timer = setInterval(() => {
    try {
      const state = loadState();
      const changed = sweep(state);
      const added = pump(state, store, loadRoster);
      if (changed || added) saveState(state);
    } catch (error) {
      console.error('[nodes] 排单失败：' + String((error && error.message) || error));
    }
  }, 10000);
  timer.unref();
  return timer;
}

module.exports = {mountNodesApi, startTicker, startProbes, suit, loadState, sweep, pump, LEASE_MS};
