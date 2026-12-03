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
//   结果只算一次        每个 taskId 落库后写进 results，同时写入 settled.json。
//                       迟到的重复结果返回 duplicate:true，不再记一遍；租约
//                       过期后才回来的结果只要这个 taskId 还没落库就照样收下
//                       —— 网络抖动不该让一局真实的比赛白跑。
//   欠场次优先          新人先定级；全员过线后优先头部、分差小且交手少的组合。
//   席位轮换            同一对选手交替先后手（双人局）、同一批四人按 24 种
//                       排列轮换（四人局），避免"永远坐同一个出生位"。
//   不伪造              结果带上 nodeId 和 taskId，能查出哪台机器算的；
//                       算失败的任务记为 failed 并写明原因，不补一条假对局。
//
// 状态落盘：artifacts/arena/nodes/state.json；结算去重表：
// artifacts/arena/nodes/settled.json。两者都写临时文件再 rename，掉电不会写出
// 半个 JSON。任务表有上限，超出后丢弃最老的已完成任务（只丢记录，不删文件）。

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {pathToFileURL} = require('node:url');
const seatProbe = require('./seat-probe.cjs');
const seasonRoster = require('./season-roster.cjs');
const {renameSyncRetry, writeFileAtomicSync} = require('./atomic-file.cjs');

const ROOT = path.join(__dirname, '..');
// 状态目录可以用 NODE_STATE_DIR 覆盖：自测时用独立目录，不去动生产那份。
// 默认落在 artifacts/arena/nodes 下 —— artifacts/arena/ 已经在 .gitignore 里，
// 运行产物本来就不进版本库。
const STATE_DIR = process.env.NODE_STATE_DIR
  ? path.resolve(process.env.NODE_STATE_DIR)
  : path.join(ROOT, 'artifacts', 'arena', 'nodes');
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const SETTLED_FILE = path.join(STATE_DIR, 'settled.json');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// 任务参数
const LEASE_MS = 180000; // 一个任务被领走后 3 分钟内必须回报，否则重新入队
// 续租天花板：节点可以心跳续租，但一个任务从第一次被领走到现在不能超过这个
// 总时长。否则一个死死不变的节点（或一个只是忘记回报的 bug）能把任务永久
// 占着，其他人永远领不到。双人局实测最长单局约 20 秒，四人局几秒，两小时
// 上限对真实对局完全够用，对卡死的任务是个确切边界。
const MAX_LEASE_TOTAL_MS = 2 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 3; // 同一任务最多被领走三次，之后判 failed
const DEFAULT_TARGET_QUEUE = Number(process.env.NODE_QUEUE_TARGET || 32); // 预排多少任务
const MAX_TASKS = 1200; // 内存里的任务上限
// state.json 只保留最近一段已结算任务用于总览/对账；完整对局事实在 matches.json
// 与 settled.json。480 条足以覆盖近期排单上下文，且能把 1,200 条满帽状态下的
// 磁盘任务表压到半 MB 以下。queued/leased 永不因为这条上限被丢掉。
const MAX_PERSISTED_TASKS = 480;
const MAX_RESULT_BYTES = 24 << 20;
const MAX_BATCH_BYTES = 32 << 20;
const MAX_SETTLED = 50000;
const MAX_REVOKED = 500;
const HUB_VERSION = 'cluster-hub/2.1.0';

// 双人引擎对不在 maps.json 里的整数种子会走确定性 mapgen fallback，
// 所以种子池不再局限于三张练习图；大池子避免确定性结果反复撞上 addMatch 去重。
const DUEL_SEEDS = Array.from({length: 1000}, (_, i) => 12000 + i);
// 回合上限取 1200 而不是竞技场自带的 600：节点是后台批量计算，多跑几百回合
// 的代价很低；600 上限会把真实存在胜负的对局裁成平局。
const DUEL_MAX_TURNS = 1200;
const FFA_MAX_TURNS = 600;
const TANK_MAX_TURNS = 600;
const MAZE_ROUNDS = 7;

// 可选：把网站放到公网时设一个注册口令，否则任何人都能注册节点吃你的 CPU。
const REGISTER_SECRET = process.env.CRICKET_NODE_SECRET || '';
const ADMIN_SECRET = process.env.CRICKET_ADMIN_SECRET || '';

// ---------------------------------------------------------------- tracks

const TRACK_DEFS = Object.freeze({
  'duel-standard': {game: 'generals', mode: 'standard', seats: 2, maxTurns: DUEL_MAX_TURNS, kind: 'duel', placement: 'duel', weight: 1},
  'duel-supply': {game: 'generals', mode: 'supply', seats: 2, maxTurns: DUEL_MAX_TURNS, kind: 'duel', placement: 'duel', weight: 1},
  ffa: {game: 'generals', mode: 'ffa', seats: 4, maxTurns: FFA_MAX_TURNS, kind: 'ffa', placement: 'ffa', weight: 1},
  'tank-brawl': {game: 'tanks', mode: 'brawl', seats: 4, maxTurns: TANK_MAX_TURNS, kind: 'tank', placement: 'ffa', weight: 2},
  'maze-duel': {game: 'maze', mode: 'duel', seats: 2, rounds: MAZE_ROUNDS, kind: 'maze', placement: 'duel', weight: 1},
  'maze-ffa': {game: 'maze', mode: 'ffa', seats: 4, rounds: MAZE_ROUNDS, kind: 'maze', placement: 'ffa', weight: 1},
});
const CANONICAL_TRACKS = Object.keys(TRACK_DEFS);
const TRACK_ALIASES = {standard: 'duel-standard', supply: 'duel-supply'};

function canonicalTrack(value) {
  const raw = String(value || '').trim();
  const key = TRACK_ALIASES[raw] || raw;
  return TRACK_DEFS[key] ? key : null;
}

function canonicalTrackList(value) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const item of value) {
    const track = canonicalTrack(item);
    if (track && !out.includes(track)) out.push(track);
  }
  return out;
}

// 初始排单赛道。NODE_TRACKS=standard,supply,ffa 会自动映射到新 canonical 名。
const TRACKS = String(process.env.NODE_TRACKS || CANONICAL_TRACKS.join(','))
  .split(',')
  .map((s) => canonicalTrack(s))
  .filter(Boolean)
  .filter((x, i, a) => a.indexOf(x) === i);

function defaultScheduler() {
  const tracks = {};
  for (const track of CANONICAL_TRACKS) {
    tracks[track] = {
      enabled: TRACKS.includes(track),
      weight: TRACK_DEFS[track].weight,
    };
  }
  return {
    enabled: true,
    targetQueue: Number.isFinite(DEFAULT_TARGET_QUEUE) && DEFAULT_TARGET_QUEUE > 0 ? Math.floor(DEFAULT_TARGET_QUEUE) : 32,
    placementGames: {duel: 12, ffa: 16},
    tracks,
  };
}

// ---------------------------------------------------------------- state

function emptyState() {
  return {
    version: 2,
    nodes: {},
    tasks: [],
    results: {},
    revoked: {},
    scheduler: defaultScheduler(),
    counter: {
      seq: 0,
      track: 0,
      duelSeed: 0,
      ffaSeed: 0,
      duelPair: {},
      ffaRotation: 0,
      seeds: {},
      rotations: {},
      pairFlip: {},
    },
  };
}

function ensureScheduler(state) {
  const base = defaultScheduler();
  const raw = state.scheduler && typeof state.scheduler === 'object' ? state.scheduler : {};
  const tracks = {};
  for (const track of CANONICAL_TRACKS) {
    const row = raw.tracks && raw.tracks[track] && typeof raw.tracks[track] === 'object' ? raw.tracks[track] : {};
    tracks[track] = {
      enabled: row.enabled !== undefined ? Boolean(row.enabled) : base.tracks[track].enabled,
      weight: Number.isFinite(Number(row.weight)) && Number(row.weight) > 0 ? Math.max(0.05, Math.min(20, Number(row.weight))) : base.tracks[track].weight,
    };
  }
  const placement = raw.placementGames && typeof raw.placementGames === 'object' ? raw.placementGames : {};
  state.scheduler = {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : base.enabled,
    targetQueue: Number.isInteger(raw.targetQueue) ? Math.max(0, Math.min(300, raw.targetQueue)) : base.targetQueue,
    placementGames: {
      duel: Number.isInteger(placement.duel) ? Math.max(1, Math.min(200, placement.duel)) : base.placementGames.duel,
      ffa: Number.isInteger(placement.ffa) ? Math.max(1, Math.min(300, placement.ffa)) : base.placementGames.ffa,
    },
    tracks,
  };
  return state.scheduler;
}

const TASK_PERSIST_FIELDS = [
  'id', 'track', 'game', 'mode', 'seed', 'maxTurns', 'rounds', 'seatIds', 'seatNames',
  'sourceHashes', 'anchorId', 'rotation', 'status', 'attempts', 'createdAt', 'leasedTo',
  'leaseUntil', 'leasedAt', 'finishedAt', 'nodeId', 'matchId', 'result', 'error',
];

// state.json 只保留派单/对账所需的轻量元数据。bot 源码只在派发瞬间从当前赛季
// 名单水合，绝不进持久化任务表；否则 1,200 个任务会把 state.json 放大到近百 MB。
function migrateTask(task) {
  if (!task || typeof task !== 'object') return task;
  const meta = task.taskMeta && typeof task.taskMeta === 'object' ? task.taskMeta : {};
  const sources = Array.isArray(task.sources) ? task.sources : [];
  const seatIds = Array.isArray(task.seatIds) && task.seatIds.length
    ? task.seatIds.map((x) => String(x))
    : Array.isArray(meta.seats) && meta.seats.length
      ? meta.seats.map((x) => String(x))
      : sources.map((s) => s && s.id).filter(Boolean).map((x) => String(x));
  const seatNames = Array.isArray(task.seatNames) && task.seatNames.length
    ? task.seatNames.map((x) => String(x))
    : Array.isArray(meta.seatNames) && meta.seatNames.length
      ? meta.seatNames.map((x) => String(x))
      : sources.map((s) => s && (s.name || s.id)).filter(Boolean).map((x) => String(x));
  const sourceHashes = Array.isArray(task.sourceHashes) && task.sourceHashes.length
    ? task.sourceHashes.map((x) => String(x))
    : Array.isArray(meta.sourceHashes) && meta.sourceHashes.length
      ? meta.sourceHashes.map((x) => String(x))
      : sources.map((s) => s && s.sha256).filter(Boolean).map((x) => String(x));

  const slim = {};
  for (const key of TASK_PERSIST_FIELDS) {
    if (task[key] !== undefined) slim[key] = task[key];
  }
  slim.track = canonicalTrack(task.track || task.mode) || task.track || task.mode;
  if (seatIds.length) slim.seatIds = seatIds;
  if (seatNames.length) slim.seatNames = seatNames;
  if (sourceHashes.length) slim.sourceHashes = sourceHashes;
  return slim;
}

function migrateLegacyResults(state) {
  const legacy = state.results && typeof state.results === 'object' && !Array.isArray(state.results)
    ? Object.entries(state.results)
    : [];
  state.results = {};
  if (!legacy.length) return false;
  const settled = loadSettled();
  for (const [taskId, row] of legacy) {
    if (typeof taskId === 'string' && taskId && row && typeof row === 'object' && !settled[taskId]) settled[taskId] = row;
  }
  saveSettled(settled);
  return true;
}

// 导出给测试与工具的是“立即从磁盘重读”的语义。服务请求路径不调用它，
// 而走下面的共享内存缓存；这样 NODE_STATE_DIR 隔离与外部测试手术都不受影响。
function loadState() {
  fs.mkdirSync(STATE_DIR, {recursive: true});
  if (!fs.existsSync(STATE_FILE)) return emptyState();
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    const base = emptyState();
    const state = {
      version: 2,
      nodes: raw.nodes && typeof raw.nodes === 'object' ? raw.nodes : base.nodes,
      tasks: Array.isArray(raw.tasks) ? raw.tasks.map(migrateTask) : [],
      results: raw.results && typeof raw.results === 'object' ? raw.results : {},
      revoked: raw.revoked && typeof raw.revoked === 'object' && !Array.isArray(raw.revoked) ? raw.revoked : {},
      scheduler: raw.scheduler,
      counter: {...base.counter, ...(raw.counter || {})},
    };
    state.counter.seeds = state.counter.seeds && typeof state.counter.seeds === 'object' ? state.counter.seeds : {};
    state.counter.rotations = state.counter.rotations && typeof state.counter.rotations === 'object' ? state.counter.rotations : {};
    state.counter.pairFlip = {...(state.counter.duelPair || {}), ...(state.counter.pairFlip || {})};
    ensureScheduler(state);
    if (migrateLegacyResults(state)) {
      try { saveState(state); } catch (error) {
        console.error('[nodes] legacy results 迁移后状态写盘失败：' + String((error && error.message) || error));
      }
    }
    return state;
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

function tasksForPersistence(state) {
  const tasks = Array.isArray(state.tasks) ? state.tasks : [];
  if (tasks.length <= MAX_PERSISTED_TASKS) return tasks;
  const active = tasks.filter((t) => t && (t.status === 'queued' || t.status === 'leased'));
  const finished = tasks.filter((t) => t && t.status !== 'queued' && t.status !== 'leased');
  const keepFinished = Math.max(0, MAX_PERSISTED_TASKS - active.length);
  const keep = new Set([...finished.slice(Math.max(0, finished.length - keepFinished)), ...active]);
  return tasks.filter((task) => keep.has(task));
}

function serializableState(state) {
  return {
    version: 2,
    nodes: state.nodes && typeof state.nodes === 'object' ? state.nodes : {},
    tasks: tasksForPersistence(state).map(migrateTask),
    results: {},
    revoked: state.revoked && typeof state.revoked === 'object' && !Array.isArray(state.revoked) ? state.revoked : {},
    scheduler: ensureScheduler(state),
    counter: state.counter || emptyState().counter,
  };
}

function saveState(state) {
  // 任务表封顶：先丢最老的已结算任务，未结算的一个都不丢。
  if (state.tasks.length > MAX_TASKS) {
    const pending = state.tasks.filter((t) => t.status === 'queued' || t.status === 'leased');
    const settled = state.tasks.filter((t) => t.status !== 'queued' && t.status !== 'leased');
    const keep = Math.max(0, MAX_TASKS - pending.length);
    state.tasks = [...settled.slice(Math.max(0, settled.length - keep)), ...pending];
  }
  const written = serializableState(state);
  const body = JSON.stringify(written) + '\n';
  fs.mkdirSync(STATE_DIR, {recursive: true});
  writeFileAtomicSync(STATE_FILE, body);
  return written;
}

function loadSettled() {
  fs.mkdirSync(STATE_DIR, {recursive: true});
  if (!fs.existsSync(SETTLED_FILE)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(SETTLED_FILE, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    const aside = SETTLED_FILE + '.broken-' + Date.now();
    try { renameSyncRetry(SETTLED_FILE, aside); } catch {}
    return {};
  }
}

function saveSettled(settled) {
  let entries = Object.entries(settled);
  if (entries.length > MAX_SETTLED) {
    entries = entries
      .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
      .slice(0, MAX_SETTLED);
  }
  const out = {};
  for (const [taskId, row] of entries) out[taskId] = row;
  fs.mkdirSync(STATE_DIR, {recursive: true});
  writeFileAtomicSync(SETTLED_FILE, JSON.stringify(out) + '\n');
  return out;
}

// ---------------------------------------------------------------- shared persistence

// 热点请求只改内存。落盘由 800ms 上限的合并定时器做：首轮变更在几毫秒后先落
// 一次（避免崩溃窗口），同一窗口内的后续变更合并到下一次写。写文件仍在定时器
// 里做原子 rename，HTTP 请求路径不再同步 parse/stringify 近百 MB JSON。
const STATE_SAVE_DEBOUNCE_MS = 800;
const STATE_SAVE_FIRST_DELAY_MS = 10;

function fileSignature(file) {
  try {
    const st = fs.statSync(file);
    return {mtimeMs: st.mtimeMs, size: st.size};
  } catch {
    return null;
  }
}

function sameFileSignature(a, b) {
  if (a === undefined || b === undefined) return false;
  if (a === null || b === null) return a === b;
  return a.mtimeMs === b.mtimeMs && a.size === b.size;
}

function clonePersistenceData(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function sameJson(a, b) {
  return stableJson(a) === stableJson(b);
}

function mergeConflictedTask(memoryTask, diskTask, baseTask) {
  const out = {};
  const keys = new Set([...Object.keys(memoryTask || {}), ...Object.keys(diskTask || {})]);
  for (const key of keys) {
    const mem = memoryTask ? memoryTask[key] : undefined;
    const disk = diskTask ? diskTask[key] : undefined;
    const base = baseTask ? baseTask[key] : undefined;
    if (sameJson(mem, disk)) {
      if (mem !== undefined) out[key] = mem;
    } else if (sameJson(mem, base)) {
      if (disk !== undefined) out[key] = disk;
    } else if (sameJson(disk, base)) {
      if (mem !== undefined) out[key] = mem;
    } else if (key === 'leaseUntil' && Number.isFinite(mem) && Number.isFinite(disk)) {
      // 测试会把 leaseUntil 手术到过去来强制 failover；心跳也可能同时续租。
      // 取较早时间是最保守合并：不会让真实过期租约被续租更新永久掩盖。
      out[key] = Math.min(mem, disk);
    } else {
      // 其它真正冲突时，内存里的实时执行事实（done/result/nodeId 等）优先。
      if (mem !== undefined) out[key] = mem;
    }
  }
  return out;
}

function mergeExternalTasks(memoryTasks, baseTasks, diskTasks) {
  const baseById = new Map((baseTasks || []).filter((t) => t && t.id).map((t) => [t.id, t]));
  const diskById = new Map((diskTasks || []).filter((t) => t && t.id).map((t) => [t.id, t]));
  const memoryById = new Map((memoryTasks || []).filter((t) => t && t.id).map((t) => [t.id, t]));
  const out = [];
  for (const mem of memoryTasks || []) {
    if (!mem || !mem.id) continue;
    const base = baseById.get(mem.id) || null;
    const disk = diskById.get(mem.id) || null;
    if (!disk) {
      // 外部删除只在内存还等于磁盘基线时生效；之后新租出/已结算/新生成的
      // 任务不能因为测试基于稍旧文件做过滤而被误删。
      if (base && sameJson(mem, base)) continue;
      out.push(mem);
      continue;
    }
    if (!base) {
      out.push(mem);
      continue;
    }
    const diskChanged = !sameJson(disk, base);
    const memChanged = !sameJson(mem, base);
    if (!diskChanged) out.push(mem);
    else if (!memChanged) out.push(disk);
    else out.push(mergeConflictedTask(mem, disk, base));
  }
  // 外部新增的条目接受；内存主动删除（base 有、memory 无）的条目不复活。
  for (const disk of diskTasks || []) {
    if (!disk || !disk.id || memoryById.has(disk.id) || baseById.has(disk.id)) continue;
    out.push(disk);
  }
  return out;
}

// state.json 的外部手术（回归测试直接改 leaseUntil / 删除 queued）不能覆盖
// 内存里尚未落盘的调度器、节点和执行事实。这里是按任务逐字段的三路合并。
function mergeExternalState(memory, base, disk) {
  const merged = {
    ...disk,
    nodes: memory.nodes && typeof memory.nodes === 'object' ? memory.nodes : disk.nodes,
    scheduler: memory.scheduler || disk.scheduler,
    counter: memory.counter || disk.counter,
    revoked: memory.revoked || disk.revoked,
    results: {},
  };
  merged.tasks = mergeExternalTasks(memory.tasks || [], base.tasks || [], disk.tasks || []);
  return merged;
}

function makePersistenceCache(file, load, save, label, mergeExternal = null) {
  return {file, load, save, label, mergeExternal, data: null, baseData: undefined, diskSig: undefined, dirty: false, timer: null, lastWriteAt: 0};
}

function schedulePersistenceSave(cache) {
  if (!cache.data || cache.timer) return;
  cache.dirty = true;
  const elapsed = Date.now() - (cache.lastWriteAt || 0);
  const delay = elapsed >= STATE_SAVE_DEBOUNCE_MS
    ? STATE_SAVE_FIRST_DELAY_MS
    : Math.max(STATE_SAVE_FIRST_DELAY_MS, STATE_SAVE_DEBOUNCE_MS - elapsed + 2);
  cache.timer = setTimeout(() => persistPersistenceCache(cache), delay);
  if (typeof cache.timer.unref === 'function') cache.timer.unref();
}

function refreshPersistenceCache(cache) {
  if (!cache.data) {
    cache.data = cache.load();
    cache.baseData = clonePersistenceData(cache.data);
    cache.diskSig = fileSignature(cache.file);
    // 首次加载统一重写成紧凑、无 sources 的新格式；生产那份 95MB state.json
    // 因此在下一次服务启动后几十毫秒内收缩，而不需要人工迁移。
    cache.dirty = true;
    schedulePersistenceSave(cache);
    return cache.data;
  }
  const sig = fileSignature(cache.file);
  if (!sameFileSignature(sig, cache.diskSig)) {
    // 测试会直接手术 state.json（T2/T8）。stat 的代价固定且极小，远比每次
    // JSON.parse 大状态便宜；检测到外部改写时采用磁盘版本并取消过期定时写。
    if (cache.timer) {
      clearTimeout(cache.timer);
      cache.timer = null;
    }
    const diskData = cache.load();
    cache.data = cache.dirty && cache.baseData && cache.mergeExternal
      ? cache.mergeExternal(cache.data, cache.baseData, diskData)
      : diskData;
    cache.baseData = clonePersistenceData(diskData);
    cache.diskSig = sig;
    cache.dirty = true;
    schedulePersistenceSave(cache);
  }
  return cache.data;
}

function persistPersistenceCache(cache) {
  if (cache.timer) {
    clearTimeout(cache.timer);
    cache.timer = null;
  }
  if (!cache.data || !cache.dirty) return;
  const sig = fileSignature(cache.file);
  if (!sameFileSignature(sig, cache.diskSig)) {
    // 外部写在定时器等待期间抢先进来：不让旧内存快照覆盖它。正常生产没有
    // 这条路径；它主要为分布式回归测试里的显式 state.json 手术兜底。
    try {
      const diskData = cache.load();
      cache.data = cache.dirty && cache.baseData && cache.mergeExternal
        ? cache.mergeExternal(cache.data, cache.baseData, diskData)
        : diskData;
      cache.baseData = clonePersistenceData(diskData);
      cache.diskSig = sig;
      cache.dirty = true;
    } catch (error) {
      console.error('[nodes] ' + cache.label + ' 外部版本读取失败：' + String((error && error.message) || error));
    }
    schedulePersistenceSave(cache);
    return;
  }
  try {
    const written = cache.save(cache.data);
    cache.baseData = clonePersistenceData(written || cache.data);
    cache.diskSig = fileSignature(cache.file);
    cache.dirty = false;
    cache.lastWriteAt = Date.now();
  } catch (error) {
    console.error('[nodes] ' + cache.label + ' 写盘失败：' + String((error && error.message) || error));
    cache.timer = setTimeout(() => persistPersistenceCache(cache), 1000);
    if (typeof cache.timer.unref === 'function') cache.timer.unref();
  }
}

function flushPersistenceCache(cache) {
  for (let pass = 0; pass < 2; pass++) {
    if (!cache.data || !cache.dirty) break;
    persistPersistenceCache(cache);
  }
}

const stateCache = makePersistenceCache(STATE_FILE, loadState, saveState, 'state.json', mergeExternalState);
const settledCache = makePersistenceCache(SETTLED_FILE, loadSettled, saveSettled, 'settled.json');

function sharedState() {
  return refreshPersistenceCache(stateCache);
}

function sharedSettled() {
  return refreshPersistenceCache(settledCache);
}

function scheduleSaveState() {
  schedulePersistenceSave(stateCache);
}

function scheduleSaveSettled() {
  schedulePersistenceSave(settledCache);
}

function flushAll() {
  flushPersistenceCache(stateCache);
  flushPersistenceCache(settledCache);
}

function resetPersistenceCaches() {
  for (const cache of [stateCache, settledCache]) {
    if (cache.timer) clearTimeout(cache.timer);
    cache.timer = null;
    cache.data = null;
    cache.baseData = undefined;
    cache.diskSig = undefined;
    cache.dirty = false;
    cache.lastWriteAt = 0;
  }
}

// nodes.cjs 与 arena.cjs 共用同一个全局 shutdown flush 注册表。收到信号时
// 先把所有注册过的内存状态原子写盘，再按常规码退出。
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

registerPersistenceFlusher('nodes', flushAll);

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
  const telemetry = node.telemetry && typeof node.telemetry === 'object' ? node.telemetry : {};
  return {
    id: node.id,
    name: node.name,
    concurrency: node.concurrency,
    status: nodeStatus(node),
    desiredState: node.desiredState || 'running',
    localState: telemetry.localState || node.localState || null,
    createdAt: node.createdAt,
    lastSeen: node.lastSeen || null,
    tasksDone: node.tasksDone || 0,
    tasksFailed: node.tasksFailed || 0,
    inflight: node.inflight || 0,
    activeTasks: node.activeTasks ?? node.inflight ?? 0,
    availableSlots: node.availableSlots ?? null,
    effectiveConcurrency: node.effectiveConcurrency ?? telemetry.effectiveConcurrency ?? node.concurrency,
    maxConcurrency: node.maxConcurrency ?? telemetry.maxConcurrency ?? node.concurrency,
    concurrencyOverride: node.concurrencyOverride ?? null,
    tracksOverride: node.tracksOverride || null,
    supportedTracks: node.supportedTracks || ['duel-standard', 'duel-supply', 'ffa'],
    enabledTracks: node.enabledTracks || node.supportedTracks || ['duel-standard', 'duel-supply', 'ffa'],
    lastResult: node.lastResult || null,
    lastError: node.lastError || null,
    version: node.version || null,
    nodeVersion: telemetry.nodeVersion || node.nodeVersion || null,
    platform: telemetry.platform || node.platform || null,
    preset: telemetry.preset || node.preset || null,
    remote: node.remote || null,
    radminIp: telemetry.radminIp || node.radminIp || null,
    cpuPct: telemetry.cpuPct ?? null,
    selfCpuPct: telemetry.selfCpuPct ?? null,
    foreignCpuPct: telemetry.foreignCpuPct ?? null,
    memUsedMb: telemetry.memUsedMb ?? null,
    memTotalMb: telemetry.memTotalMb ?? null,
    uptimeSec: telemetry.uptimeSec ?? null,
    matchesPerMin: telemetry.matchesPerMin ?? null,
    avgMatchMs: telemetry.avgMatchMs ?? null,
    governorState: telemetry.governorState || null,
    resourceMode: telemetry.resourceMode || null,
    priority: telemetry.priority || null,
    yieldReason: telemetry.yieldReason || null,
    outboxCount: telemetry.outboxCount ?? 0,
    telemetry,
  };
}

function taskSummary(task) {
  const names = Array.isArray(task.seatNames) && task.seatNames.length ? task.seatNames : (task.seatIds || []);
  return {
    // 老天梯前端读 item.id / item.label；节点协议读 taskId。两套字段都给出，
    // 这样 /api/rotation 升级后不需要碰 web/ 下的任何页面。
    id: task.id,
    label: task.track + ' · ' + names.join(' / ') + ' · seed ' + task.seed,
    taskId: task.id,
    track: task.track,
    game: task.game,
    mode: task.mode,
    seed: task.seed,
    rounds: task.rounds,
    seats: task.seatIds,
    seatNames: task.seatNames || null,
    maxTurns: task.maxTurns,
    rotation: task.rotation || 0,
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

function detectedUrls(req) {
  const port = req && req.socket && req.socket.localPort ? req.socket.localPort : (Number(process.env.PORT) || 8100);
  const ipv4 = [];
  for (const [name, rows] of Object.entries(os.networkInterfaces())) {
    for (const row of rows || []) {
      if (!row || row.internal || row.family !== 'IPv4') continue;
      ipv4.push({name, address: row.address});
    }
  }
  const radmin = ipv4.filter((x) => x.address.startsWith('26.'));
  const lan = ipv4.filter((x) => !x.address.startsWith('26.'));
  const url = (address) => 'http://' + address + ':' + port;
  return {
    port,
    local: 'http://127.0.0.1:' + port,
    radmin: radmin.map((x) => ({...x, url: url(x.address), cluster: url(x.address) + '/_cluster/'})),
    lan: lan.map((x) => ({...x, url: url(x.address), cluster: url(x.address) + '/_cluster/'})),
    all: ipv4.map((x) => ({...x, url: url(x.address), cluster: url(x.address) + '/_cluster/'})),
  };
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

function packSource(bot, api) {
  let code = bot.code;
  if (!code && bot.file && fs.existsSync(bot.file)) {
    try { code = fs.readFileSync(bot.file, 'utf8'); } catch { return null; }
  }
  if (typeof code !== 'string' || !code.length || code.length > seasonRoster.MAX_SOURCE_BYTES) return null;
  return {
    id: bot.id,
    name: bot.name || bot.id,
    api,
    sha256: bot.sha256 && bot.sha256.length === 64 ? bot.sha256 : sha256(Buffer.from(code, 'utf8')),
    bytes: Buffer.byteLength(code, 'utf8'),
    code,
  };
}

// 双人局的选手来源是 arena.cjs 的 loadRoster()：官方陪练 + 展示稿 + 参赛稿。
// 这里只把它们摊成"可下发的源码包"。源码带 sha256，节点执行前会再核一遍。
function probeAllowed(kind, bot) {
  const v = suit.get(kind + ':seat:' + bot.id);
  return !v || v.ok !== false;
}

function seasonSources(track, api) {
  return seasonRoster.sourcesForTrack(track)
    .filter((bot) => probeAllowed(api === 'modern' ? 'ffa' : api === 'native' ? 'duel' : track, bot))
    .map((bot) => packSource(bot, api))
    .filter(Boolean);
}

function duelSources(loadRoster, track = 'duel-standard') {
  const season = seasonSources(track, 'native');
  // v2.0 排位默认只使用 season-1 六位已完成选手。旧陪练与经典展示稿仍在
  // 磁盘和本地页面里，只有显式设 NODE_INCLUDE_LEGACY_ROSTER=1 才回到排单池。
  if (!seasonRoster.includeLegacyRoster()) return season;

  let roster = [];
  try { roster = loadRoster() || []; } catch { roster = []; }
  const legacy = [];
  for (const bot of roster) {
    // 探测已经明确判定不能打双人局的稿子，一律不下发。
    // 不滤掉它们就会得到"跑满 600 回合的假平局"，见 tools/seat-probe.cjs。
    if (!probeAllowed('duel', bot)) continue;
    const packed = packSource(bot, bot.kind === 'exhibition' ? 'show1' : 'native');
    if (packed) legacy.push(packed);
  }
  return seasonRoster.mergeUnique(season, legacy);
}

// 四人局只能派真正读四人观察的稿子，名单来自 ffa-arena 的 loadFfaRoster()。
function ffaSources() {
  const season = seasonSources('ffa', 'modern');
  if (!seasonRoster.includeLegacyRoster()) return season;

  let roster = [];
  try { roster = require('./ffa-arena.cjs').loadFfaRoster() || []; } catch { roster = []; }
  const legacy = roster
    .filter((b) => probeAllowed('ffa', b))
    .map((b) => packSource(b, b.api === 'show1' ? 'show1' : 'modern'))
    .filter(Boolean);
  return seasonRoster.mergeUnique(season, legacy);
}

function tankSources() {
  let roster = [];
  try { roster = require(path.join(ROOT, 'games', 'tanks', 'match.cjs')).loadTankRoster() || []; } catch { return []; }
  return roster.map((b) => packSource(b, 'tank')).filter(Boolean);
}

function mazeApi(deps) {
  try { return typeof deps.maze === 'function' ? deps.maze() : null; } catch { return null; }
}

function mazeSources(deps, track = 'maze-ffa') {
  const season = seasonSources(track, 'maze');
  if (!seasonRoster.includeLegacyRoster()) return season;

  const maze = mazeApi(deps);
  if (!maze || typeof maze.rosterSources !== 'function') return season;
  let legacy = [];
  try { legacy = maze.rosterSources() || []; } catch { legacy = []; }
  return seasonRoster.mergeUnique(season, legacy);
}

function sourcesForTrack(track, deps) {
  if (track === 'duel-standard' || track === 'duel-supply') return duelSources(deps.loadRoster, track);
  if (track === 'ffa') return ffaSources();
  if (track === 'tank-brawl') return tankSources();
  if (track === 'maze-duel' || track === 'maze-ffa') return mazeSources(deps, track);
  return [];
}

// 热点路径共享 8 秒名单缓存。每个 source 本身很小（几十 KB 上限），但每个
// 心跳都重新扫六条赛道、重读全部 bot 文件会把事件循环浪费在重复磁盘 IO 上。
const TRACK_ROSTER_CACHE_MS = 8000;
const trackRosterCache = new Map();

function sourcesForTrackCached(track, deps, {fresh = false} = {}) {
  const at = now();
  const hit = trackRosterCache.get(track);
  if (!fresh && hit && at - hit.at < TRACK_ROSTER_CACHE_MS) return hit.sources;
  const sources = sourcesForTrack(track, deps);
  trackRosterCache.set(track, {
    at,
    sources,
    byId: new Map(sources.map((source) => [source.id, source])),
  });
  return sources;
}

function rosterByIdForTrack(track, deps, opts) {
  sourcesForTrackCached(track, deps, opts);
  const hit = trackRosterCache.get(track);
  return hit ? hit.byId : new Map();
}

// 赛季名单更换后，旧名单留下的 queued 任务不能继续占队列。这里只清理尚未
// 租出的 queued 任务；已经 leased 的真实计算让它自然完成或过期，避免半途
// 抹掉节点正在跑的一局。
function pruneStaleQueuedTasks(state, deps) {
  const active = new Map();
  const idsFor = (track) => {
    if (!active.has(track)) active.set(track, new Set(sourcesForTrackCached(track, deps).map((s) => s.id)));
    return active.get(track);
  };
  const before = state.tasks.length;
  state.tasks = state.tasks.filter((task) => {
    if (!task || task.status !== 'queued') return true;
    const track = canonicalTrack(task.track || task.mode);
    if (!track) return true;
    const seats = Array.isArray(task.seatIds) && task.seatIds.length
      ? task.seatIds
      : (Array.isArray(task.sources) ? task.sources.map((s) => s && s.id).filter(Boolean) : []);
    if (!seats.length) return true;
    const ids = idsFor(track);
    return seats.every((id) => ids.has(id));
  });
  const pruned = before - state.tasks.length;
  if (pruned) console.log('[nodes] 赛季名单已切换，清理 ' + pruned + ' 个旧阵容排队任务');
  return pruned;
}

// 把探测跑起来。只用仓库自己已有的引擎跑短局，不落库、不计分。
// 失败不影响主流程：探测出问题时宁可不滤，也不要因为探测把整条队列停住。
function startProbes({loadRoster}) {
  if (process.env.NODE_SKIP_PROBES === '1') {
    probeState = 'done';
    return Promise.resolve();
  }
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

    // 四人：必须用 node-kit 的 playFfaTask，不能用 tools/ffa-arena.cjs 的 playFfa：
    // 后者不返回 acted 字段，探测会把"拿不到 acted"当成“一次都没落子”。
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

function stableTie(id) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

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

function pairKey(a, b) {
  return [a, b].sort().join('~');
}

function bump(map, key, by = 1) {
  map.set(key, (map.get(key) || 0) + by);
}

function matchTrackOf(match) {
  const rules = String(match && match.rules || '');
  if (/duel-standard-/.test(rules)) return 'duel-standard';
  if (/duel-supply-/.test(rules)) return 'duel-supply';
  if (/ffa-standard-|\bffa\b/.test(rules)) return 'ffa';
  if (/tanks-brawl|tank\/brawl/.test(rules)) return 'tank-brawl';
  return null;
}

function seatKey(seat, idByName) {
  if (!seat || typeof seat !== 'object') return null;
  if (typeof seat.id === 'string' && seat.id) return seat.id;
  if (typeof seat.bot === 'string' && seat.bot) return seat.bot;
  if (seat.name && idByName.has(seat.name)) return idByName.get(seat.name);
  return typeof seat.name === 'string' && seat.name ? seat.name : null;
}

function ratingKey(row, idByName) {
  if (!row || typeof row !== 'object') return null;
  if (row.id && idByName.has(row.name) && idByName.get(row.name) === row.id) return row.id;
  if (row.name && idByName.has(row.name)) return idByName.get(row.name);
  return row.id || row.name || null;
}

function ratingRowsForTrack(track, matches, deps) {
  const def = TRACK_DEFS[track];
  try {
    if (def.kind === 'duel' && typeof deps.computeElo === 'function') {
      return deps.computeElo(matches.filter((m) => m.rated !== false));
    }
    if (def.kind === 'ffa' && typeof deps.ffaStandings === 'function') {
      return deps.ffaStandings(matches.filter((m) => m.rated !== false));
    }
    if (def.kind === 'tank') {
      return require(path.join(ROOT, 'games', 'tanks', 'match.cjs')).tankStandings(matches);
    }
    if (def.kind === 'maze') {
      const maze = mazeApi(deps);
      return maze && typeof maze.standings === 'function' ? maze.standings(def.mode) : [];
    }
  } catch {}
  return [];
}

// 每条赛道独立统计：已结算场次 + 排队/在飞场次、评分、交手次数。排单时把
// queued/leased 也计入，否则同一次 pump 会反复挑同一对人。
function trackStats(track, state, deps) {
  const def = TRACK_DEFS[track];
  const sources = sourcesForTrackCached(track, deps);
  const idByName = new Map(sources.map((s) => [s.name, s.id]));
  let matches = [];
  if (def.game === 'maze') {
    const maze = mazeApi(deps);
    matches = maze && maze.store ? maze.store.of(def.mode) : [];
  } else {
    matches = (deps.store && Array.isArray(deps.store.matches) ? deps.store.matches : [])
      .filter((m) => matchTrackOf(m) === track);
  }

  const playedById = new Map();
  const queuedById = new Map();
  const pairCounts = new Map();
  const countLineup = (keys, map) => {
    for (const key of keys) if (key) bump(map, key);
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        if (!keys[i] || !keys[j] || keys[i] === keys[j]) continue;
        bump(pairCounts, pairKey(keys[i], keys[j]));
      }
    }
  };

  for (const match of matches) {
    if (match.rated === false) continue;
    countLineup((match.seats || []).map((s) => seatKey(s, idByName)).filter(Boolean), playedById);
  }
  let queued = 0;
  let leased = 0;
  for (const task of state.tasks) {
    if (task.track !== track || (task.status !== 'queued' && task.status !== 'leased')) continue;
    if (task.status === 'queued') queued++;
    else leased++;
    countLineup((task.seatIds || []).filter(Boolean), queuedById);
  }

  const ratingsRows = ratingRowsForTrack(track, matches, deps);
  const ratingsById = new Map();
  for (const row of ratingsRows) {
    const key = ratingKey(row, idByName);
    if (key) ratingsById.set(key, row);
  }

  const entrants = sources.map((source) => {
    const rating = ratingsById.get(source.id) || null;
    return {
      ...source,
      played: playedById.get(source.id) || 0,
      queued: queuedById.get(source.id) || 0,
      total: (playedById.get(source.id) || 0) + (queuedById.get(source.id) || 0),
      rating: rating ? (rating.elo ?? rating.rating ?? Math.round((rating.avgPoints || 0) * 400 + 1600)) : null,
      rank: rating ? rating.rank || null : null,
    };
  });

  return {
    track,
    def,
    sources,
    matches,
    entrants,
    played: matches.filter((m) => m.rated !== false).length,
    queued,
    leased,
    active: queued + leased,
    pairCounts,
    ratingsRows,
    ratingsById,
    idByName,
    placement: entrants.filter((e) => e.total < (def.placement === 'duel' ? ensureScheduler(state).placementGames.duel : ensureScheduler(state).placementGames.ffa)).length,
  };
}

function lastAnchors(state) {
  const out = new Map();
  for (const task of state.tasks) {
    if (!task.anchorId) continue;
    const at = task.createdAt || 0;
    if ((out.get(task.anchorId) || 0) < at) out.set(task.anchorId, at);
  }
  return out;
}

function alreadyPlanned(state, track, seatIds, seed) {
  const key = seatIds.join('|');
  return state.tasks.some((t) =>
    (t.status === 'queued' || t.status === 'leased') &&
    t.track === track &&
    String(t.seed) === String(seed) &&
    (t.seatIds || []).join('|') === key
  );
}

// 排位选人：先让没到定级线的选手补课；全员过线后，70% 走头部/分差小/交手少，
// 30% 走最少场次兜底，避免低分选手饿死。
function chooseLineup(track, stats, state, {lineupShift = 0} = {}) {
  const def = stats.def;
  lineupShift = Number.isInteger(lineupShift) ? Math.max(0, lineupShift) : 0;
  const need = def.seats;
  const entrants = stats.entrants.filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i);
  if (!entrants.length) return null;
  const allowRepeat = def.game === 'maze';
  if (!allowRepeat && entrants.length < need) return null;

  const scheduler = ensureScheduler(state);
  const placementTarget = def.placement === 'duel' ? scheduler.placementGames.duel : scheduler.placementGames.ffa;
  const anchors = lastAnchors(state);
  const h2h = (a, b) => stats.pairCounts.get(pairKey(a.id, b.id)) || 0;
  const total = (x) => x.total || 0;
  const rating = (x) => x.rating ?? 2000;
  const placement = entrants
    .filter((x) => total(x) < placementTarget)
    .sort((a, b) => total(a) - total(b) || (anchors.get(a.id) || 0) - (anchors.get(b.id) || 0) || stableTie(a.id) - stableTie(b.id));

  let seedLineup = null;
  let closeMode = false;
  if (placement.length) {
    seedLineup = [placement[lineupShift % placement.length]];
  } else {
    const lane = CANONICAL_TRACKS.indexOf(track) + state.counter.track + state.counter.seq;
    closeMode = lane % 10 < 7;
    if (closeMode && need === 2) {
      const top = [...entrants].sort((a, b) => rating(b) - rating(a) || total(a) - total(b)).slice(0, 6);
      const scoredPairs = [];
      for (let i = 0; i < top.length; i++) {
        for (let j = i + 1; j < top.length; j++) {
          const a = top[i];
          const b = top[j];
          const score = h2h(a, b) * 1000 + Math.abs(rating(a) - rating(b)) + (total(a) + total(b)) * 0.05;
          scoredPairs.push({pair: [a, b], score});
        }
      }
      scoredPairs.sort((a, b) => a.score - b.score);
      if (scoredPairs.length) seedLineup = scoredPairs[lineupShift % scoredPairs.length].pair;
    }
    if (!seedLineup) {
      let anchor;
      if (closeMode) {
        const top = [...entrants].sort((a, b) => rating(b) - rating(a) || total(a) - total(b)).slice(0, 6);
        anchor = [...top].sort((a, b) => {
          const score = (x) => top.filter((o) => o !== x).reduce((n, o) => n + h2h(x, o), 0) * 100 + total(x);
          return score(a) - score(b) || stableTie(a.id) - stableTie(b.id);
        })[lineupShift % top.length];
      } else {
        const ordered = [...entrants].sort((a, b) => total(a) - total(b) || (anchors.get(a.id) || 0) - (anchors.get(b.id) || 0) || stableTie(a.id) - stableTie(b.id));
        anchor = ordered[lineupShift % ordered.length];
      }
      seedLineup = anchor ? [anchor] : null;
    }
  }
  if (!seedLineup || !seedLineup.length) return null;

  const anchor = seedLineup[0];
  const picked = [...seedLineup];
  const candidates = entrants
    .filter((x) => !picked.some((p) => p.id === x.id))
    .sort((a, b) => {
      if (placement.length) {
        return (h2h(anchor, a) - h2h(anchor, b)) ||
          (total(a) - total(b)) ||
          (Math.abs(rating(anchor) - rating(a)) - Math.abs(rating(anchor) - rating(b))) ||
          stableTie(a.id) - stableTie(b.id);
      }
      if (closeMode) {
        const score = (x) => h2h(anchor, x) * 1000 + Math.abs(rating(anchor) - rating(x)) + total(x) * 2;
        return score(a) - score(b) || rating(b) - rating(a) || stableTie(a.id) - stableTie(b.id);
      }
      return (total(a) - total(b)) || (h2h(anchor, a) - h2h(anchor, b)) || stableTie(a.id) - stableTie(b.id);
    });
  for (const candidate of candidates) {
    if (picked.length >= need) break;
    picked.push(candidate);
  }
  if (allowRepeat) {
    let cursor = 0;
    while (picked.length < need && entrants.length) {
      picked.push(entrants[cursor++ % entrants.length]);
    }
  }
  if (picked.length !== need || (!allowRepeat && new Set(picked.map((x) => x.id)).size !== need)) return null;
  return picked;
}

function cleanSource(source) {
  return {
    id: source.id,
    name: source.name || source.id,
    api: source.api,
    sha256: source.sha256,
    bytes: source.bytes,
    code: source.code,
  };
}

function seedAt(track, n) {
  if (track === 'duel-standard' || track === 'duel-supply') return DUEL_SEEDS[n % DUEL_SEEDS.length];
  if (track === 'ffa') return 11 + (n % 500);
  if (track === 'tank-brawl') return 2 + (n % 10000);
  return TRACK_DEFS[track].mode + '-' + (n + 1).toString(36);
}

function seedAttemptBudget(track) {
  if (track === 'duel-standard' || track === 'duel-supply') return DUEL_SEEDS.length;
  if (track === 'ffa') return 500;
  if (track === 'tank-brawl') return 10000;
  return 10000;
}

function comboSeenInMatches(stats, seatIds, seed) {
  if (!stats || !Array.isArray(stats.matches)) return false;
  const wanted = seatIds.join('|');
  const names = stats.idByName || new Map();
  return stats.matches.some((match) => {
    if (String(match.seed) !== String(seed)) return false;
    const ids = (match.seats || []).map((seat) => seatKey(seat, names)).filter(Boolean);
    return ids.length === seatIds.length && ids.join('|') === wanted;
  });
}

// 同一 (track/mode, seatIds, seed) 的确定性对局会被 addMatch 去重。排单前先查
// 已落库对局与活跃队列，优先分配没见过的种子；穷尽时换 lineup，而不是无限补
// 同一个会被静默去重的组合。
function nextSeed(track, state, seatIds, stats) {
  const seeds = state.counter.seeds;
  const start = seeds[track] || 0;
  const budget = seedAttemptBudget(track);
  for (let step = 0; step < budget; step++) {
    const n = start + step;
    const seed = seedAt(track, n);
    if (alreadyPlanned(state, track, seatIds, seed)) continue;
    if (comboSeenInMatches(stats, seatIds, seed)) continue;
    seeds[track] = n + 1;
    return seed;
  }
  seeds[track] = start + budget;
  return null;
}

function makeTaskMeta(task) {
  const seats = Array.isArray(task.seatIds) ? task.seatIds : [];
  const sources = Array.isArray(task.sources) ? task.sources : [];
  const sourceHashes = Array.isArray(task.sourceHashes) && task.sourceHashes.length === seats.length
    ? task.sourceHashes
    : sources.map((s) => s.sha256);
  return {
    taskId: task.id,
    track: task.track,
    game: task.game,
    mode: task.mode,
    seed: task.seed,
    maxTurns: task.maxTurns,
    rounds: task.rounds,
    rotation: task.rotation || 0,
    seats,
    seatNames: Array.isArray(task.seatNames) && task.seatNames.length ? task.seatNames : sources.map((s) => s.name || s.id),
    sourceHashes,
  };
}

function makeTrackTask(track, state, deps) {
  const stats = trackStats(track, state, deps);
  const maxLineupAttempts = Math.max(1, Math.min(8, stats.entrants.length || 1));
  for (let lineupShift = 0; lineupShift < maxLineupAttempts; lineupShift++) {
    const lineup = chooseLineup(track, stats, state, {lineupShift});
    if (!lineup) return null;
    const def = stats.def;
    let order = lineup;
    let rotation = 0;
    const rotationHad = Object.hasOwn(state.counter.rotations, track);
    const rotationBefore = state.counter.rotations[track];
    let flipKey = null;
    let flipHad = false;
    let flipBefore = 0;

    if (def.seats === 4) {
      rotation = (state.counter.rotations[track] || 0) % 24;
      order = permutationFor(lineup, rotation);
      state.counter.rotations[track] = (rotation + 1) % 24;
    } else {
      flipKey = pairKey(lineup[0].id, lineup[1].id);
      flipHad = Object.hasOwn(state.counter.pairFlip, flipKey);
      flipBefore = state.counter.pairFlip[flipKey] || 0;
      rotation = flipBefore % 2;
      order = rotation ? [lineup[1], lineup[0]] : lineup;
      state.counter.pairFlip[flipKey] = flipBefore + 1;
    }

    const seatIds = order.map((x) => x.id);
    const seed = nextSeed(track, state, seatIds, stats);
    if (seed === null || alreadyPlanned(state, track, seatIds, seed)) {
      if (def.seats === 4) {
        if (rotationHad) state.counter.rotations[track] = rotationBefore;
        else delete state.counter.rotations[track];
      } else if (flipKey) {
        if (flipHad) state.counter.pairFlip[flipKey] = flipBefore;
        else delete state.counter.pairFlip[flipKey];
      }
      continue;
    }
    const seq = ++state.counter.seq;
    const task = {
      id: 't' + seq.toString(36) + '-' + track + '-' + String(seed).replace(/[^\w-]/g, ''),
      track,
      game: def.game,
      mode: def.mode,
      seed,
      maxTurns: def.maxTurns,
      rounds: def.rounds,
      rotation,
      seatIds,
      seatNames: order.map((x) => x.name || x.id),
      anchorId: lineup[0].id,
      sourceHashes: order.map((x) => x.sha256),
      status: 'queued',
      attempts: 0,
      createdAt: now(),
      leaseUntil: null,
      leasedTo: null,
    };
    return task;
  }
  return null;
}

function enabledSchedulerTracks(scheduler) {
  return CANONICAL_TRACKS.filter((track) => scheduler.tracks[track] && scheduler.tracks[track].enabled);
}

function queuedCount(state) {
  return state.tasks.filter((t) => t.status === 'queued').length;
}

function onlineEffectiveSlots(state) {
  let total = 0;
  for (const node of Object.values(state.nodes || {})) {
    if (nodeStatus(node) !== 'online') continue;
    if ((node.desiredState || 'running') !== 'running') continue;
    const localState = String((node.telemetry || {}).localState || node.localState || 'running');
    if (localState !== 'running') continue;
    const telemetry = node.telemetry || {};
    const effective = Number.isFinite(telemetry.effectiveConcurrency)
      ? telemetry.effectiveConcurrency
      : (Number.isFinite(node.effectiveConcurrency) ? node.effectiveConcurrency : 0);
    const base = Number.isFinite(node.concurrency) ? node.concurrency : 0;
    total += Math.max(0, Math.floor(effective || base));
  }
  return total;
}

// 按权重比例补队列：当前活跃数/权重最低的先补，长期看各赛道占比趋近 weight。
function pickWeightedTrack(state, scheduler, excluded) {
  const tracks = enabledSchedulerTracks(scheduler).filter((track) => !excluded.has(track));
  if (!tracks.length) return null;
  const counts = new Map(tracks.map((track) => [track, state.tasks.filter((t) => t.track === track && (t.status === 'queued' || t.status === 'leased')).length]));
  const start = state.counter.track % tracks.length;
  let best = null;
  let bestScore = Infinity;
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[(start + i) % tracks.length];
    const weight = scheduler.tracks[track].weight || 1;
    const score = ((counts.get(track) || 0) + 0.001) / weight;
    if (score < bestScore - 1e-9) {
      bestScore = score;
      best = track;
    }
  }
  state.counter.track++;
  return best;
}

// 补足预排队列。这是纯本地计算，不联网、不读文件以外的资源，所以可以放心
// 在每次心跳里调用。
function pump(state, deps = {}) {
  sweep(state);
  const scheduler = ensureScheduler(state);
  if (!scheduler.enabled || scheduler.targetQueue <= 0) return 0;
  // 先剔除旧阵容的 queued 任务，再按当前赛季名单补齐；中心重启时队列会
  // 立刻换成新六位选手，而不是把上一赛季的占位任务先发完。
  pruneStaleQueuedTasks(state, deps);
  // 探测还没出结果时先不排：这一小段等待换来的是"队列里没有注定跑成
  // 假平局的稿子"。首次启动才有这段。
  if (probeState === 'running' && now() - probeStartedAt < PROBE_GATE_MS) return 0;

  const effectiveTargetQueue = Math.min(128, Math.max(scheduler.targetQueue, onlineEffectiveSlots(state) * 2));
  let added = 0;
  const excluded = new Set();
  let guard = 0;
  while (queuedCount(state) < effectiveTargetQueue && guard++ < effectiveTargetQueue * CANONICAL_TRACKS.length + 24) {
    const track = pickWeightedTrack(state, scheduler, excluded);
    if (!track) break;
    const task = makeTrackTask(track, state, deps);
    if (!task) {
      excluded.add(track);
      continue;
    }
    state.tasks.push(task);
    added++;
  }
  return added;
}

// ---------------------------------------------------------------- results

// 节点回报的对局物件要和竞技场自己跑出来的形状一致，否则天梯与观赛页读不了。
// 这里只做结构校验，不重算任何分数：分数仍然由各赛道榜单函数从已记录对局算出来，
// 节点无法直接把某人顶到榜首。
function generalsReplayError(result) {
  if (Array.isArray(result.frames) && result.frames.length) {
    const cells = result.frames[0] && result.frames[0].cells;
    if (!Array.isArray(cells) || !cells.length) return '回放帧没有棋盘';
    const side = Math.round(Math.sqrt(cells.length));
    if (side * side !== cells.length) return '棋盘格数不是平方数';
    return null;
  }
  if (result.frameEncoding !== 'delta-v1') return '缺少逐帧回放';
  if (!result.frameBase || !Array.isArray(result.frameBase.cells) || !result.frameBase.cells.length) return 'delta-v1 缺少基准帧棋盘';
  if (!Array.isArray(result.frameDeltas)) return 'delta-v1 缺少增量帧列表';
  const cells = result.frameBase.cells;
  const side = Math.round(Math.sqrt(cells.length));
  if (side * side !== cells.length) return '棋盘格数不是平方数';
  for (const delta of result.frameDeltas) {
    if (!delta || !Number.isFinite(delta.turn) || !Array.isArray(delta.changes)) return 'delta-v1 增量帧格式不正确';
    for (const change of delta.changes) {
      if (!Array.isArray(change) || change.length !== 2 || !Number.isInteger(change[0]) || change[0] < 0 || change[0] >= cells.length) {
        return 'delta-v1 单元格增量格式不正确';
      }
    }
  }
  if (Number.isInteger(result.frameCount) && result.frameCount !== result.frameDeltas.length + 1) return 'delta-v1 frameCount 不一致';
  return null;
}

function validateDuelResult(result) {
  if (!result || typeof result !== 'object') return '结果不是对象';
  const replayError = generalsReplayError(result);
  if (replayError) return replayError;
  if (!Array.isArray(result.seats) || result.seats.length !== 2) return '双人局必须有 2 个席位';
  if (!result.seats.every((s) => s && typeof s.name === 'string' && s.name.trim())) return '席位名缺失';
  if (typeof result.rules !== 'string' || !result.rules) return '缺少规则标识';
  if (typeof result.result !== 'string' || !result.result) return '缺少比赛结论';
  if (!Number.isInteger(result.seed)) return '缺少种子';
  return null;
}

function validateFfaResult(result) {
  if (!result || typeof result !== 'object') return '结果不是对象';
  const replayError = generalsReplayError(result);
  if (replayError) return replayError;
  if (!Array.isArray(result.seats) || result.seats.length !== 4) return '四人局必须有 4 个席位';
  if (!result.seats.every((s) => s && typeof s.name === 'string' && Number.isInteger(s.rank))) {
    return '席位名或名次缺失';
  }
  if (typeof result.rules !== 'string' || !result.rules.includes('ffa')) return '规则标识不是四人局';
  if (typeof result.result !== 'string' || !result.result) return '缺少比赛结论';
  return null;
}

function validateTankBrawlResult(result) {
  if (!result || typeof result !== 'object') return '结果不是对象';
  if (!Array.isArray(result.frames) || !result.frames.length) return '缺少逐帧回放';
  if (!Array.isArray(result.seats) || result.seats.length !== 4) return '四人坦克必须有 4 个席位';
  if (!result.seats.every((s) => s && typeof s.name === 'string' && Number.isInteger(s.rank))) return '席位名或名次缺失';
  if (typeof result.rules !== 'string' || !result.rules.includes('tanks-brawl')) return '规则标识不是四人坦克';
  if (typeof result.result !== 'string' || !result.result) return '缺少比赛结论';
  if (!Number.isInteger(result.seed)) return '缺少种子';
  const first = result.frames[0];
  if (!first || !Array.isArray(first.map) || typeof first.tick !== 'number') return '坦克首帧缺少地图或拍号';
  return null;
}

function validateMazeResult(payload) {
  if (!payload || typeof payload !== 'object') return '结果不是对象';
  const result = payload.result;
  const replay = payload.replay;
  if (!result || typeof result !== 'object') return '迷宫结果缺少 result';
  if (!replay || typeof replay !== 'object') return '迷宫结果缺少 replay';
  if (typeof result.rulesVersion !== 'string' || !result.rulesVersion) return '迷宫缺少规则版本';
  if (!Number.isInteger(result.players) || ![2, 4].includes(result.players)) return '迷宫席位数不正确';
  if (!Number.isInteger(result.rounds) || result.rounds < 1) return '迷宫缺少回合数';
  if (!(Number.isInteger(result.seed) || typeof result.seed === 'string')) return '迷宫缺少种子';
  if (!Array.isArray(result.scores) || result.scores.length !== result.players) return '迷宫比分缺失';
  if (!Array.isArray(result.roundResults)) return '迷宫缺少回合结果';
  if (typeof result.finalHash !== 'string' || !result.finalHash) return '迷宫缺少终局哈希';
  if (!Array.isArray(result.botStats) || result.botStats.length !== result.players) return '迷宫缺少席位统计';
  if (replay.format !== 'maze-tanks-replay') return '迷宫回放格式不正确';
  if (replay.rulesVersion !== result.rulesVersion) return '迷宫回放与结果规则版本不一致';
  if (!replay.config || replay.config.players !== result.players) return '迷宫回放配置不一致';
  if (!Array.isArray(replay.actions) || replay.actions.length !== result.players) return '迷宫回放动作缺失';
  if (!Array.isArray(replay.events)) return '迷宫回放事件缺失';
  return null;
}

function validateTaskMeta(meta) {
  if (!meta || typeof meta !== 'object') return '缺少 taskMeta';
  if (typeof meta.taskId !== 'string' || !meta.taskId) return 'taskMeta 缺少 taskId';
  const track = canonicalTrack(meta.track);
  if (!track) return 'taskMeta 赛道未知';
  const def = TRACK_DEFS[track];
  if (meta.game !== def.game || meta.mode !== def.mode) return 'taskMeta 游戏或模式与赛道不符';
  if (!Array.isArray(meta.seats) || meta.seats.length !== def.seats || !meta.seats.every((x) => typeof x === 'string' && x)) return 'taskMeta 席位 id 缺失';
  if (!Array.isArray(meta.seatNames) || meta.seatNames.length !== def.seats || !meta.seatNames.every((x) => typeof x === 'string' && x)) return 'taskMeta 席位名缺失';
  if (!Array.isArray(meta.sourceHashes) || meta.sourceHashes.length !== def.seats || !meta.sourceHashes.every((x) => typeof x === 'string' && x.length >= 16)) return 'taskMeta 源码哈希缺失';
  if (def.game === 'maze') {
    if (!(Number.isInteger(meta.seed) || typeof meta.seed === 'string')) return 'taskMeta 缺少种子';
    if (!Number.isInteger(meta.rounds) || meta.rounds < 1) return 'taskMeta 缺少回合数';
  } else {
    if (!Number.isInteger(meta.seed)) return 'taskMeta 缺少种子';
    if (!Number.isInteger(meta.maxTurns) || meta.maxTurns < 1) return 'taskMeta 缺少回合上限';
  }
  return null;
}

function sameTaskMeta(a, b) {
  const fields = ['taskId', 'track', 'game', 'mode', 'rotation'];
  for (const f of fields) if (String(a[f]) !== String(b[f])) return false;
  if (String(a.seed) !== String(b.seed)) return false;
  return JSON.stringify(a.seats) === JSON.stringify(b.seats) && JSON.stringify(a.sourceHashes) === JSON.stringify(b.sourceHashes);
}

function validateAgainstMeta(track, payload, meta) {
  const def = TRACK_DEFS[track];
  if (def.game === 'maze') {
    const result = payload.result;
    const replay = payload.replay;
    if (String(result.seed) !== String(meta.seed)) return '结果种子与 taskMeta 不一致';
    if (result.players !== meta.seats.length) return '结果席位数与 taskMeta 不一致';
    if (result.rounds !== meta.rounds) return '结果回合数与 taskMeta 不一致';
    if (String(replay.config.seed) !== String(meta.seed)) return '回放种子与 taskMeta 不一致';
    if (replay.config.rounds !== meta.rounds) return '回放回合数与 taskMeta 不一致';
    if (Array.isArray(result.bots) && result.bots.length === meta.seatNames.length) {
      for (let i = 0; i < meta.seatNames.length; i++) {
        if (result.bots[i] !== meta.seatNames[i]) return '结果席位名与 taskMeta 不一致';
      }
    }
    return null;
  }

  const result = payload;
  if (result.seed !== meta.seed) return '结果种子与 taskMeta 不一致';
  if (def.kind === 'duel' && typeof result.rules === 'string' && !result.rules.includes('duel-' + meta.mode + '-')) return '结果规则与 taskMeta 模式不一致';
  if (!Array.isArray(result.seats) || result.seats.length !== meta.seats.length) return '结果席位数与 taskMeta 不一致';
  for (let i = 0; i < meta.seats.length; i++) {
    const seat = result.seats[i];
    if (seat.id && seat.id !== meta.seats[i]) return '结果席位 id 与 taskMeta 不一致';
    if (seat.name && meta.seatNames[i] && seat.name !== meta.seatNames[i]) return '结果席位名与 taskMeta 不一致';
  }
  if (Number.isInteger(result.rotation) && Number.isInteger(meta.rotation) && result.rotation !== meta.rotation) return '结果席位轮换与 taskMeta 不一致';
  return null;
}

function validateResultForTrack(track, payload, meta) {
  const def = TRACK_DEFS[track];
  const base = def.kind === 'duel'
    ? validateDuelResult(payload)
    : def.kind === 'ffa'
      ? validateFfaResult(payload)
      : def.kind === 'tank'
        ? validateTankBrawlResult(payload)
        : validateMazeResult(payload);
  if (base) return base;
  return validateAgainstMeta(track, payload, meta);
}

function recordMatch(store, task, result, nodeId) {
  const match = {...result};
  const provisionalId = typeof store.matchIdFor === 'function' ? store.matchIdFor(match) : null;
  const existing = provisionalId ? store.match(provisionalId) : null;
  // 重复 ID 是同一确定性对局的迟到/重复回报；原先哪台机器算出来的 provenance 不能被覆盖。
  const matchId = store.addMatch(match);
  const duplicate = Boolean(existing && existing.id === matchId);
  const stored = store.match(matchId);
  if (stored) {
    let touched = false;
    const fill = (key, value) => {
      if (stored[key] === undefined && value !== undefined) {
        stored[key] = value;
        touched = true;
      }
    };
    if (!duplicate) {
      stored.nodeId = nodeId;
      stored.taskId = task.id;
      stored.track = task.track;
      stored.mode = task.mode;
      if (Number.isInteger(result.turns)) stored.turns = result.turns;
      if (Number.isInteger(result.ticks)) stored.ticks = result.ticks;
      if (Number.isInteger(result.ticks)) stored.turns = result.ticks;
      if (result.mapId) stored.mapId = result.mapId;
      if (result.sampled !== undefined) stored.sampled = Boolean(result.sampled);
      if (result.stride !== undefined) stored.stride = result.stride;
      if (Number.isFinite(result.msPerTurn)) stored.msPerTurn = result.msPerTurn;
      if (Number.isFinite(result.msPerTick)) stored.msPerTick = result.msPerTick;
      if (Number.isFinite(result.elapsedMs)) stored.elapsedMs = result.elapsedMs;
      if (typeof result.stopReason === 'string') stored.stopReason = result.stopReason;
      if (result.winner) stored.winner = result.winner;
      if (Array.isArray(result.faults)) stored.faults = result.faults;
      if (result.title) stored.title = result.title;
      if (result.rotation !== undefined) stored.seatOrder = 'r' + result.rotation;
      touched = true;
    } else {
      fill('nodeId', nodeId);
      fill('taskId', task.id);
      fill('track', task.track);
      fill('mode', task.mode);
    }
    if (touched) try {
      if (typeof store.markMatchDirty === 'function') store.markMatchDirty(matchId);
      else if (typeof store.scheduleSave === 'function') store.scheduleSave('matches', 'matches.json');
      else store.save('matches', 'matches.json');
    } catch {}
  }
  return matchId;
}

function failTask(task, node, error) {
  if (!task) return;
  task.status = 'failed';
  task.finishedAt = now();
  task.error = String(error || '节点报告失败').slice(0, 500);
  task.attempts = Math.max(task.attempts || 0, MAX_ATTEMPTS);
  task.leaseUntil = null;
  if (node) {
    node.inflight = Math.max(0, (node.inflight || 0) - 1);
    node.tasksFailed = (node.tasksFailed || 0) + 1;
    node.lastError = task.error;
  }
}

// 单条结果的幂等管线。单个接口与批量接口都走这里，行为完全一致。
function processResultItem(state, settled, node, item, deps) {
  const taskId = typeof item.taskId === 'string' ? item.taskId : '';
  if (!taskId) return {ok: false, error: '缺少 taskId'};

  const prior = settled[taskId];
  if (prior) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (task && task.status !== 'done') {
      task.status = 'done';
      task.nodeId = prior.nodeId;
      task.matchId = prior.matchId;
    }
    return {ok: true, duplicate: true, taskId, matchId: prior.matchId || null};
  }

  const task = state.tasks.find((t) => t.id === taskId) || null;
  let meta = task && task.taskMeta ? task.taskMeta : null;
  if (item.taskMeta) {
    const metaProblem = validateTaskMeta(item.taskMeta);
    if (metaProblem) return {ok: false, taskId, error: 'taskMeta 校验失败：' + metaProblem};
    if (item.taskMeta.taskId !== taskId) return {ok: false, taskId, error: 'taskMeta.taskId 与回报 taskId 不一致'};
    if (meta && !sameTaskMeta(meta, item.taskMeta)) return {ok: false, taskId, error: 'taskMeta 与原任务不一致'};
    if (!meta) meta = item.taskMeta;
  }
  if (!meta && task) meta = makeTaskMeta(task);
  if (!meta) {
    return {ok: false, taskId, error: '中心没有该任务记录；离线补交必须随附完整 taskMeta'};
  }
  const metaProblem = validateTaskMeta(meta);
  if (metaProblem) return {ok: false, taskId, error: 'taskMeta 校验失败：' + metaProblem};
  const track = canonicalTrack(meta.track);
  const def = TRACK_DEFS[track];

  if (item.ok === false) {
    if (task) failTask(task, node, item.error || '节点报告失败');
    return {ok: true, recorded: task ? 'failed' : 'ignored', taskId};
  }
  if (item.ok !== true) return {ok: false, taskId, error: '结果缺少 ok:true'};

  const problem = validateResultForTrack(track, item.result, meta);
  if (problem) {
    if (task) failTask(task, node, '结果校验失败：' + problem);
    return {ok: false, recorded: task ? 'failed' : 'rejected', taskId, error: '结果校验失败：' + problem};
  }

  const lateAccepted = !task || task.status !== 'leased' || task.leasedTo !== node.id || (task.leaseUntil && task.leaseUntil < now());
  let matchId;
  try {
    if (def.game === 'maze') {
      const maze = mazeApi(deps);
      if (!maze || typeof maze.recordExternalMatch !== 'function') throw new Error('迷宫平台层不可用');
      matchId = maze.recordExternalMatch({
        mode: meta.mode,
        seed: meta.seed,
        rounds: meta.rounds,
        seats: meta.seats,
        seatNames: meta.seatNames,
        result: item.result.result,
        replay: item.result.replay,
        nodeId: node.id,
        taskId,
      });
    } else {
      matchId = recordMatch(deps.store, task || {id: taskId, track, game: def.game, mode: def.mode}, item.result, node.id);
    }
  } catch (error) {
    if (task) failTask(task, node, '写库失败：' + String((error && error.message) || error));
    return {ok: false, recorded: task ? 'failed' : 'rejected', taskId, error: '写库失败：' + String((error && error.message) || error)};
  }

  if (task) {
    task.status = 'done';
    task.finishedAt = now();
    task.nodeId = node.id;
    task.matchId = matchId;
    task.leaseUntil = null;
    const summary = def.game === 'maze' ? item.result.result : item.result;
    task.result = {
      result: typeof summary.result === 'string' ? summary.result.slice(0, 200) : (def.game === 'maze' ? '迷宫对局完成' : ''),
      turns: Number.isInteger(summary.turns) ? summary.turns : (Number.isInteger(summary.ticks) ? summary.ticks : null),
      elapsedMs: Number.isFinite(summary.elapsedMs) ? summary.elapsedMs : null,
    };
  }
  const row = {nodeId: node.id, matchId, track, at: now()};
  settled[taskId] = row;
  scheduleSaveSettled();
  node.inflight = Math.max(0, (node.inflight || 0) - 1);
  node.tasksDone = (node.tasksDone || 0) + 1;
  node.lastResult = {taskId, matchId, track, at: now(), mode: def.mode};
  return {ok: true, duplicate: false, lateAccepted: Boolean(lateAccepted), taskId, matchId};
}

// ---------------------------------------------------------------- telemetry/control

const TELEMETRY_KEYS = [
  'cpuPct', 'selfCpuPct', 'foreignCpuPct', 'memUsedMb', 'memTotalMb', 'uptimeSec',
  'matchesPerMin', 'avgMatchMs', 'governorState', 'resourceMode', 'priority',
  'effectiveConcurrency', 'maxConcurrency', 'yieldReason', 'localState', 'outboxCount',
  'activeTasks', 'radminIp', 'platform', 'nodeVersion', 'preset',
];

function applyTelemetry(node, body) {
  const telemetry = {...(node.telemetry || {})};
  for (const key of TELEMETRY_KEYS) {
    const value = body[key];
    if (typeof value === 'number' && Number.isFinite(value)) telemetry[key] = value;
    else if (typeof value === 'string') telemetry[key] = value.slice(0, 160);
    else if (typeof value === 'boolean') telemetry[key] = value;
    else if (key === 'activeTasks' && Array.isArray(value)) telemetry[key] = value.length;
  }
  telemetry.updatedAt = now();
  node.telemetry = telemetry;
  if (Array.isArray(body.supportedTracks)) {
    const list = canonicalTrackList(body.supportedTracks);
    if (list) node.supportedTracks = list;
  }
  if (Array.isArray(body.enabledTracks)) {
    const list = canonicalTrackList(body.enabledTracks);
    if (list) node.enabledTracks = list;
  }
  if (!node.supportedTracks) node.supportedTracks = ['duel-standard', 'duel-supply', 'ffa'];
  if (!node.enabledTracks) node.enabledTracks = [...node.supportedTracks];
  if (typeof body.platform === 'string') node.platform = body.platform.slice(0, 80);
  if (typeof body.preset === 'string') node.preset = body.preset.slice(0, 80);
  if (typeof body.radminIp === 'string') node.radminIp = body.radminIp.slice(0, 64);
  if (typeof body.nodeVersion === 'string') node.nodeVersion = body.nodeVersion.slice(0, 80);
  if (typeof body.localState === 'string') node.localState = body.localState.slice(0, 40);
  if (Number.isFinite(telemetry.activeTasks)) node.activeTasks = telemetry.activeTasks;
  if (Number.isFinite(telemetry.effectiveConcurrency)) node.effectiveConcurrency = telemetry.effectiveConcurrency;
  if (Number.isFinite(telemetry.maxConcurrency)) node.maxConcurrency = telemetry.maxConcurrency;
}

function effectiveConcurrency(node) {
  if (Number.isInteger(node.concurrencyOverride)) return Math.max(0, Math.min(16, node.concurrencyOverride));
  const telemetry = node.telemetry || {};
  const raw = Number.isFinite(telemetry.effectiveConcurrency)
    ? telemetry.effectiveConcurrency
    : (Number.isFinite(node.effectiveConcurrency) ? node.effectiveConcurrency : node.concurrency);
  return Math.max(0, Math.min(16, Number.isFinite(raw) ? Math.floor(raw) : 1));
}

function nodeAllowsTrack(node, track) {
  const supported = Array.isArray(node.supportedTracks) && node.supportedTracks.length ? node.supportedTracks : ['duel-standard', 'duel-supply', 'ffa'];
  const enabled = Array.isArray(node.enabledTracks) ? node.enabledTracks : supported;
  const override = Array.isArray(node.tracksOverride) ? node.tracksOverride : null;
  return supported.includes(track) && enabled.includes(track) && (!override || override.includes(track));
}

function hydrateTaskSources(task, deps) {
  const seatIds = Array.isArray(task.seatIds) ? task.seatIds : [];
  if (!seatIds.length) return null;
  let byId = rosterByIdForTrack(task.track, deps);
  if (seatIds.some((id) => !byId.has(id))) {
    // 名单文件可能刚刚更换而 8 秒缓存还没到期；缺失时立刻强制刷新一次，
    // 真缺失才按旧阵容任务清理。
    byId = rosterByIdForTrack(task.track, deps, {fresh: true});
  }
  const sources = [];
  for (const id of seatIds) {
    const source = byId.get(id);
    if (!source) return null;
    sources.push(cleanSource(source));
  }
  return sources;
}

// state 里只存 seatIds/sourceHashes；源码只在真正租出这一拍水合进响应体。
// 这样排队的 1,200 个任务不占 state.json，节点收到的执行载荷则保持不变。
function taskPayload(task, deps) {
  const sources = hydrateTaskSources(task, deps);
  if (!sources) return null;
  task.sourceHashes = sources.map((s) => s.sha256);
  return {
    taskId: task.id,
    track: task.track,
    game: task.game,
    mode: task.mode,
    seed: task.seed,
    maxTurns: task.maxTurns,
    rounds: task.rounds,
    rotation: task.rotation || 0,
    seats: task.seatIds,
    seatNames: task.seatNames,
    leaseMs: LEASE_MS,
    sources,
    taskMeta: makeTaskMeta(task),
  };
}

function controlOf(node, state) {
  return {
    desiredState: node.desiredState || 'running',
    concurrencyOverride: node.concurrencyOverride ?? null,
    tracksOverride: node.tracksOverride || null,
    schedulerEnabled: Boolean(ensureScheduler(state).enabled),
  };
}

function schedulerPublic(state) {
  const scheduler = ensureScheduler(state);
  return {
    enabled: scheduler.enabled,
    targetQueue: scheduler.targetQueue,
    placementGames: scheduler.placementGames,
    tracks: scheduler.tracks,
    leaseMs: LEASE_MS,
    maxAttempts: MAX_ATTEMPTS,
    registrationsLocked: Boolean(REGISTER_SECRET),
  };
}

function buildOverview(state, deps, req) {
  const settled = sharedSettled();
  const nodes = Object.values(state.nodes).map(publicNode).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const count = (status) => state.tasks.filter((t) => t.status === status).length;
  const tracks = {};
  for (const track of CANONICAL_TRACKS) {
    try {
      const stats = trackStats(track, state, deps);
      const top = stats.ratingsRows.slice(0, 5).map((r) => ({
        id: r.id,
        name: r.name,
        rank: r.rank,
        played: r.played,
        rating: r.elo ?? r.rating ?? r.avgPoints,
      }));
      tracks[track] = {
        game: TRACK_DEFS[track].game,
        mode: TRACK_DEFS[track].mode,
        seats: TRACK_DEFS[track].seats,
        enabled: ensureScheduler(state).tracks[track].enabled,
        weight: ensureScheduler(state).tracks[track].weight,
        entrants: stats.entrants.length,
        played: stats.played,
        queued: stats.queued,
        leased: stats.leased,
        placement: stats.placement,
        top,
      };
    } catch (error) {
      tracks[track] = {error: String((error && error.message) || error)};
    }
  }
  const online = nodes.filter((n) => n.status === 'online');
  const sum = (key) => online.reduce((n, x) => n + (Number.isFinite(x[key]) ? x[key] : 0), 0);
  const recent = Object.entries(settled)
    .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
    .slice(0, 30)
    .map(([taskId, row]) => {
      const task = state.tasks.find((t) => t.id === taskId);
      return {
        taskId,
        matchId: row.matchId,
        nodeId: row.nodeId,
        track: row.track || (task && task.track) || null,
        at: row.at,
        mode: task ? task.mode : null,
        seats: task ? task.seatIds : null,
        seatNames: task ? task.seatNames : null,
        result: task && task.result ? task.result.result : null,
        turns: task && task.result ? task.result.turns : null,
      };
    });

  return {
    ok: true,
    hubVersion: HUB_VERSION,
    serverTime: new Date().toISOString(),
    urls: detectedUrls(req),
    cluster: {
      nodes: nodes.length,
      online: online.length,
      running: online.filter((n) => (n.desiredState || 'running') === 'running' && (!n.localState || n.localState === 'running')).length,
      yielding: online.filter((n) => /yield/i.test(String(n.governorState || ''))).length,
      cpuPct: online.length ? sum('cpuPct') / online.length : 0,
      foreignCpuPct: online.length ? sum('foreignCpuPct') / online.length : 0,
      activeSlots: sum('activeTasks'),
      effectiveSlots: sum('effectiveConcurrency'),
      maxSlots: sum('maxConcurrency'),
      outboxCount: sum('outboxCount'),
      matchesPerMin: sum('matchesPerMin'),
    },
    nodes,
    scheduler: schedulerPublic(state),
    tracks,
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
      : '还没有节点注册。把便携节点包解压后启动，填中心地址即可接入。',
  };
}

// ---------------------------------------------------------------- admin/control safety

function isLoopbackRequest(req) {
  const ip = req && req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function secretEqual(given, expected) {
  const a = Buffer.from(String(given || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function controlError(message, status = 403, extra = null) {
  return Object.assign(new Error(message), {status, extra: extra || {}});
}

// 显式 CRICKET_ADMIN_SECRET 最优先；否则设置节点注册口令时，非回环管理调用必须带同一口令。
function requireAdmin(req, body) {
  const expected = ADMIN_SECRET || (!isLoopbackRequest(req) ? REGISTER_SECRET : '');
  if (!expected) return;
  const header = String(req.headers.authorization || '');
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  const given = bearer || String(req.headers['x-admin-secret'] || '') || String(body && body.secret || '');
  if (!secretEqual(given, expected)) throw controlError('管理口令不正确或缺失', 403);
}

function sendError(res, error, jsonFn) {
  const extra = error && error.extra && typeof error.extra === 'object' ? error.extra : {};
  jsonFn(res, error.status || 500, {...extra, error: String((error && error.message) || error)});
}

function authFailure(authed) {
  return Object.assign(new Error(authed.error), {status: authed.status, extra: authed.extra || {}});
}

function revokedEntry(state, nodeId) {
  return state.revoked && nodeId && state.revoked[nodeId] ? state.revoked[nodeId] : null;
}

function revokedError() {
  return controlError('节点已被中心移除，本地已停止自动重连', 403, {revoked: true});
}

function markRevoked(state, nodeId, reason) {
  if (!state.revoked || typeof state.revoked !== 'object' || Array.isArray(state.revoked)) state.revoked = {};
  state.revoked[nodeId] = {at: now(), reason: String(reason || 'removed_by_hub').slice(0, 160)};
  const entries = Object.entries(state.revoked).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, MAX_REVOKED);
  const out = {};
  for (const [id, row] of entries) out[id] = row;
  state.revoked = out;
}

// ---------------------------------------------------------------- api

function mountNodesApi(deps) {
  const {json, res, url, req, store, loadRoster} = deps;
  const p = url.pathname;
  if (!p.startsWith('/api/nodes')) return false;
  const method = (req && req.method) || 'GET';

  let state = sharedState();
  let dirty = sweep(state);
  // POST 处理器都要先 await 请求体。请求体读完后重新触碰共享缓存（只做
  // stat，不再 parse 大 JSON）；之后不再 await，因此每个写操作在 JS 事件
  // 循环里仍是一段完整临界区，不可能互相覆盖租约。
  const reloadState = () => {
    state = sharedState();
    dirty = sweep(state);
  };
  const persistState = () => {
    scheduleSaveState();
    dirty = false;
  };
  const flush = () => {
    if (dirty) persistState();
  };
  const pumpNow = () => {
    const added = pump(state, deps);
    if (added) dirty = true;
    return added;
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
      reloadState();

      if (REGISTER_SECRET) {
        const given = String(body.secret || req.headers['x-node-secret'] || '');
        if (given.length !== REGISTER_SECRET.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(REGISTER_SECRET))) {
          throw Object.assign(new Error('注册口令不正确'), {status: 403});
        }
      }

      const name = String(body.name || '').trim().slice(0, 80) || '未命名节点';
      const concurrency = Number.isInteger(body.concurrency) ? body.concurrency : 1;
      if (concurrency < 1 || concurrency > 16) throw Object.assign(new Error('并发数须为 1–16'), {status: 400});

      const existingId = typeof body.nodeId === 'string' ? body.nodeId : '';
      const existingToken = typeof body.token === 'string' ? body.token : '';
      if (existingId && revokedEntry(state, existingId)) throw revokedError();
      const known = existingId ? state.nodes[existingId] : null;
      if (known && existingToken && known.tokenHash === sha256(existingToken)) {
        known.name = name;
        known.concurrency = concurrency;
        known.lastSeen = now();
        known.version = String(body.version || '').slice(0, 32) || known.version || null;
        known.remote = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : known.remote || null;
        known.desiredState = known.desiredState || 'running';
        applyTelemetry(known, body);
        known.reconnects = (known.reconnects || 0) + 1;
        dirty = true;
        pumpNow();
        persistState();
        json(res, 200, {
          ok: true,
          nodeId: known.id,
          token: existingToken,
          reconnected: true,
          heartbeatMs: 3000,
          leaseMs: LEASE_MS,
          concurrency,
          queue: state.tasks.filter((t) => t.status === 'queued').length,
          control: controlOf(known, state),
          serverTime: new Date().toISOString(),
          hubVersion: HUB_VERSION,
        });
        return;
      }

      const nodeId = 'n-' + crypto.randomBytes(6).toString('hex');
      const token = crypto.randomBytes(32).toString('hex');
      state.nodes[nodeId] = {
        id: nodeId,
        name,
        concurrency,
        desiredState: 'running',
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
      applyTelemetry(state.nodes[nodeId], body);
      pumpNow();
      persistState();
      json(res, 200, {
        ok: true,
        nodeId,
        token,
        reconnected: false,
        heartbeatMs: 3000,
        leaseMs: LEASE_MS,
        concurrency,
        queue: state.tasks.filter((t) => t.status === 'queued').length,
        control: controlOf(state.nodes[nodeId], state),
        serverTime: new Date().toISOString(),
        hubVersion: HUB_VERSION,
      });
    })().catch((error) => {
      if (!res.headersSent) sendError(res, error, json);
    });
    return true;
  }

  // -- 调度器控制 ----------------------------------------------------------
  if (p === '/api/nodes/scheduler') {
    if (method !== 'POST') {
      json(res, 405, {error: '调度器控制需要 POST'});
      return true;
    }
    (async () => {
      const text = await readBody(req, 1 << 20);
      const body = parseJson(text) || {};
      requireAdmin(req, body);
      reloadState();
      const scheduler = ensureScheduler(state);
      if (typeof body.enabled === 'boolean') scheduler.enabled = body.enabled;
      if (Number.isInteger(body.targetQueue)) scheduler.targetQueue = Math.max(0, Math.min(300, body.targetQueue));
      if (body.placementGames && typeof body.placementGames === 'object') {
        if (Number.isInteger(body.placementGames.duel)) scheduler.placementGames.duel = Math.max(1, Math.min(200, body.placementGames.duel));
        if (Number.isInteger(body.placementGames.ffa)) scheduler.placementGames.ffa = Math.max(1, Math.min(300, body.placementGames.ffa));
      }
      if (body.tracks && typeof body.tracks === 'object') {
        for (const [rawTrack, row] of Object.entries(body.tracks)) {
          const track = canonicalTrack(rawTrack);
          if (!track || !row || typeof row !== 'object') continue;
          if (typeof row.enabled === 'boolean') scheduler.tracks[track].enabled = row.enabled;
          if (Number.isFinite(Number(row.weight))) scheduler.tracks[track].weight = Math.max(0.05, Math.min(20, Number(row.weight)));
        }
      }
      let clearedFailed = 0;
      if (body.clearFailed) {
        const before = state.tasks.length;
        state.tasks = state.tasks.filter((t) => t.status !== 'failed');
        clearedFailed = before - state.tasks.length;
      }
      dirty = true;
      const added = body.pumpNow ? pumpNow() : 0;
      persistState();
      // 调度器/清队列是低频管理操作；调用方（包括回归测试）会在响应后立刻
      // 读取或手术 state.json。这里同步补齐本次写，热点 heartbeat/result 仍然
      // 只走合并落盘，不在请求里 stringify。
      flushPersistenceCache(stateCache);
      json(res, 200, {
        ok: true,
        scheduler: schedulerPublic(state),
        pumpAdded: added,
        clearedFailed,
        tasks: {
          queued: state.tasks.filter((t) => t.status === 'queued').length,
          leased: state.tasks.filter((t) => t.status === 'leased').length,
          failed: state.tasks.filter((t) => t.status === 'failed').length,
        },
      });
    })().catch((error) => {
      if (!res.headersSent) sendError(res, error, json);
    });
    return true;
  }

  // -- 单节点控制 ----------------------------------------------------------
  if (p === '/api/nodes/control') {
    if (method !== 'POST') {
      json(res, 405, {error: '节点控制需要 POST'});
      return true;
    }
    (async () => {
      const text = await readBody(req, 1 << 20);
      const body = parseJson(text);
      if (!body) throw Object.assign(new Error('请求体必须是 JSON'), {status: 400});
      requireAdmin(req, body);
      reloadState();
      const nodeId = String(body.nodeId || '');
      const node = state.nodes[nodeId];
      if (!node) throw Object.assign(new Error('未知节点'), {status: 404});
      const action = String(body.action || body.command || '');
      let removed = false;
      if (action === 'pause') node.desiredState = 'paused';
      else if (action === 'resume') node.desiredState = 'running';
      else if (action === 'drain') node.desiredState = 'draining';
      else if (action === 'setConfig') {
        if (body.concurrencyOverride === null) node.concurrencyOverride = null;
        else if (Number.isInteger(body.concurrencyOverride)) node.concurrencyOverride = Math.max(0, Math.min(16, body.concurrencyOverride));
        if (body.tracksOverride === null) node.tracksOverride = null;
        else if (Array.isArray(body.tracksOverride)) node.tracksOverride = canonicalTrackList(body.tracksOverride) || [];
      } else if (action === 'remove') {
        for (const task of state.tasks) {
          if (task.status === 'leased' && task.leasedTo === nodeId) {
            task.status = 'queued';
            task.leasedTo = null;
            task.leaseUntil = null;
          }
        }
        markRevoked(state, nodeId, 'removed_by_hub');
        delete state.nodes[nodeId];
        removed = true;
      } else {
        throw Object.assign(new Error('未知控制动作：' + action), {status: 400});
      }
      dirty = true;
      persistState();
      json(res, 200, {ok: true, removed, node: removed ? null : publicNode(node), control: removed ? null : controlOf(node, state)});
    })().catch((error) => {
      if (!res.headersSent) sendError(res, error, json);
    });
    return true;
  }

  // 以下接口都要 token。token 只在注册时返回一次，之后只存哈希。
  const auth = (body) => {
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
    const bodyToken = body && typeof body.token === 'string' ? body.token : '';
    const token = bearer || bodyToken;
    const nodeId = (body && typeof body.nodeId === 'string' && body.nodeId) || '';
    if (!nodeId || !token) return {error: '缺少 nodeId 或 token', status: 401};
    if (revokedEntry(state, nodeId)) return {error: '节点已被中心移除，本地已停止自动重连', status: 403, extra: {revoked: true}};
    const node = state.nodes[nodeId];
    if (!node) return {error: '未知节点，请重新注册', status: 401};
    const digest = sha256(token);
    if (!node.tokenHash || node.tokenHash.length !== digest.length || !crypto.timingSafeEqual(Buffer.from(node.tokenHash), Buffer.from(digest))) {
      return {error: 'token 不正确', status: 401};
    }
    return {node};
  };

  // -- 心跳（遥测 + 续租 + 领任务 + 下发控制） -----------------------------
  if (p === '/api/nodes/heartbeat') {
    if (method !== 'POST') {
      json(res, 405, {error: '心跳需要 POST'});
      return true;
    }
    (async () => {
      const text = await readBody(req, 1 << 20);
      const body = parseJson(text);
      if (!body) throw Object.assign(new Error('请求体必须是 JSON'), {status: 400});
      reloadState();
      const authed = auth(body);
      if (authed.error) throw authFailure(authed);
      const node = authed.node;

      node.lastSeen = now();
      if (body.name) node.name = String(body.name).trim().slice(0, 80) || node.name;
      if (Number.isInteger(body.concurrency) && body.concurrency >= 1 && body.concurrency <= 16) node.concurrency = body.concurrency;
      if (body.version) node.version = String(body.version).slice(0, 32);
      applyTelemetry(node, body);
      dirty = true;

      // 节点在飞的任务：只保留还属于它的租约，别的（过期后被转给别处、
      // 或已经落库的）一律告诉它"别跑完了"。
      const inflight = Array.isArray(body.inflight) ? body.inflight.filter((x) => typeof x === 'string') : [];
      const cancel = [];
      for (const taskId of inflight) {
        const task = state.tasks.find((t) => t.id === taskId);
        if (!task || task.status === 'done') {
          cancel.push(taskId);
          continue;
        }
        if (task.status === 'leased' && task.leasedTo === node.id) {
          if (task.leasedAt && now() - task.leasedAt > MAX_LEASE_TOTAL_MS) {
            cancel.push(taskId);
            continue;
          }
          task.leaseUntil = now() + LEASE_MS;
          dirty = true;
        } else if (task.status === 'queued') {
          task.status = 'leased';
          task.leasedTo = node.id;
          task.attempts = (task.attempts || 0) + 1;
          task.leaseUntil = now() + LEASE_MS;
          if (!task.leasedAt) task.leasedAt = now();
          dirty = true;
        } else {
          cancel.push(taskId);
        }
      }
      node.inflight = inflight.filter((id) => !cancel.includes(id)).length;

      sweep(state);
      pumpNow();

      const telemetryActive = Number.isFinite((node.telemetry || {}).activeTasks)
        ? Math.max(0, Math.floor((node.telemetry || {}).activeTasks))
        : null;
      // activeTasks 是节点 Governor 看到的总占用（可能包含中心还不知道的本地
      // worker）；inflight 是中心确认仍归该节点的租约。可用槽位必须按两者中
      // 更保守的高值扣，否则旧节点漏报 activeTasks 时会被超额派单。
      const reportedActive = telemetryActive == null ? node.inflight : Math.max(telemetryActive, node.inflight);
      const eff = effectiveConcurrency(node);
      const availableSlots = Math.max(0, eff - reportedActive);
      node.effectiveConcurrency = eff;
      node.availableSlots = availableSlots;
      const localState = String((node.telemetry || {}).localState || node.localState || 'running');
      const desiredState = node.desiredState || 'running';
      const schedulerEnabled = Boolean(ensureScheduler(state).enabled);
      let blockReason = null;
      if (!schedulerEnabled) blockReason = 'scheduler-disabled';
      else if (desiredState !== 'running') blockReason = 'hub-' + desiredState;
      else if (localState !== 'running') blockReason = 'local-' + localState;
      else if (availableSlots <= 0) blockReason = 'slots-full';

      const tasks = [];
      if (!blockReason) {
        const queued = state.tasks.filter((t) => t.status === 'queued' && nodeAllowsTrack(node, t.track));
        for (const task of queued.slice(0, availableSlots)) {
          const payload = taskPayload(task, deps);
          if (!payload) {
            task.status = 'failed';
            task.finishedAt = now();
            task.error = '任务席位已不在当前赛季名单，未派发';
            task.leaseUntil = null;
            task.leasedTo = null;
            dirty = true;
            continue;
          }
          task.status = 'leased';
          task.leasedTo = node.id;
          task.attempts = (task.attempts || 0) + 1;
          task.leaseUntil = now() + LEASE_MS;
          if (!task.leasedAt) task.leasedAt = now();
          dirty = true;
          tasks.push(payload);
        }
        node.inflight += tasks.length;
        node.availableSlots = Math.max(0, availableSlots - tasks.length);
      }
      persistState();
      json(res, 200, {
        ok: true,
        tasks,
        cancel,
        heartbeatMs: 3000,
        queue: state.tasks.filter((t) => t.status === 'queued').length,
        inflight: node.inflight,
        slots: eff,
        availableSlots: node.availableSlots,
        effectiveConcurrency: eff,
        maxConcurrency: node.maxConcurrency ?? (node.telemetry || {}).maxConcurrency ?? node.concurrency,
        blockReason,
        control: controlOf(node, state),
        serverTime: new Date().toISOString(),
        hubVersion: HUB_VERSION,
      });
    })().catch((error) => {
      if (!res.headersSent) sendError(res, error, json);
    });
    return true;
  }

  // -- 批量幂等回报 ---------------------------------------------------------
  if (p === '/api/nodes/results/batch') {
    if (method !== 'POST') {
      json(res, 405, {error: '批量回报需要 POST'});
      return true;
    }
    (async () => {
      const text = await readBody(req, MAX_BATCH_BYTES);
      const body = parseJson(text);
      if (!body) throw Object.assign(new Error('请求体必须是 JSON'), {status: 400});
      reloadState();
      const authed = auth(body);
      if (authed.error) throw authFailure(authed);
      const node = authed.node;
      node.lastSeen = now();
      applyTelemetry(node, body);
      const items = Array.isArray(body.items) ? body.items.slice(0, 200) : null;
      if (!items) throw Object.assign(new Error('items 必须是数组'), {status: 400});
      const settled = sharedSettled();
      const results = [];
      for (const item of items) {
        results.push(processResultItem(state, settled, node, item && typeof item === 'object' ? item : {}, deps));
      }
      pumpNow();
      persistState();
      json(res, 200, {ok: true, results, serverTime: new Date().toISOString(), hubVersion: HUB_VERSION});
    })().catch((error) => {
      if (!res.headersSent) sendError(res, error, json);
    });
    return true;
  }

  // -- 单条幂等回报 ---------------------------------------------------------
  if (p === '/api/nodes/result') {
    if (method !== 'POST') {
      json(res, 405, {error: '回报需要 POST'});
      return true;
    }
    (async () => {
      const text = await readBody(req, MAX_RESULT_BYTES);
      const body = parseJson(text);
      if (!body) throw Object.assign(new Error('请求体必须是 JSON'), {status: 400});
      reloadState();
      const authed = auth(body);
      if (authed.error) throw authFailure(authed);
      const node = authed.node;
      node.lastSeen = now();
      dirty = true;
      const settled = sharedSettled();
      const outcome = processResultItem(state, settled, node, body, deps);
      pumpNow();
      persistState();
      json(res, 200, outcome);
    })().catch((error) => {
      if (!res.headersSent) sendError(res, error, json);
    });
    return true;
  }

  // -- 集群总览 -------------------------------------------------------------
  if (p === '/api/nodes/overview' || p === '/api/nodes') {
    if (method !== 'GET') {
      json(res, 405, {error: '节点列表只支持 GET'});
      return true;
    }
    pumpNow();
    flush();
    json(res, 200, buildOverview(state, deps, req));
    return true;
  }

  // /api/nodes 下其它路径交给 arena.cjs 的 404。
  return false;
}

// 挂载时启动一个低频定时器补队列：没有任何节点心跳时也要把任务排好，
// 这样打开 /api/nodes 就能看到队列在动。unref 保证它不会拖住进程退出。
function startTicker(deps) {
  const timer = setInterval(() => {
    try {
      const state = sharedState();
      const changed = sweep(state);
      const added = pump(state, deps);
      if (changed || added) scheduleSaveState();
    } catch (error) {
      console.error('[nodes] 排单失败：' + String((error && error.message) || error));
    }
  }, 10000);
  timer.unref();
  return timer;
}

function rotationSnapshot(deps) {
  const state = sharedState();
  const changed = sweep(state);
  const added = pump(state, deps);
  if (changed || added) scheduleSaveState();
  const counts = {
    queued: state.tasks.filter((t) => t.status === 'queued').length,
    leased: state.tasks.filter((t) => t.status === 'leased').length,
    done: state.tasks.filter((t) => t.status === 'done').length,
    failed: state.tasks.filter((t) => t.status === 'failed').length,
  };
  const scheduler = schedulerPublic(state);
  return {
    state: scheduler.enabled ? '自动排位运行中' : '自动排位已暂停',
    message: scheduler.enabled
      ? '6 赛道调度器运行中：排队 ' + counts.queued + '，在飞 ' + counts.leased + '，已完成 ' + counts.done + '。'
      : '自动排位已暂停。已完成 ' + counts.done + ' 场节点对局。',
    scheduler,
    counts,
    queue: state.tasks.filter((t) => t.status === 'queued').slice(0, 60).map(taskSummary),
    leased: state.tasks.filter((t) => t.status === 'leased').slice(0, 60).map(taskSummary),
  };
}

module.exports = {
  mountNodesApi,
  startTicker,
  startProbes,
  suit,
  loadState,
  loadSettled,
  flushAll,
  resetPersistenceCaches,
  sweep,
  pump,
  rotationSnapshot,
  canonicalTrack,
  canonicalTrackList,
  TRACK_DEFS,
  CANONICAL_TRACKS,
  HUB_VERSION,
  LEASE_MS,
};
