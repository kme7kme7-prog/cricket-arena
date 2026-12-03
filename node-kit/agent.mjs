// Cricket Arena 分布式计算节点 v2.1。
//
// 主线程只做注册/心跳/派单/补交/本地 HUD；所有对局都在 fast-pool 的常驻
// worker 里同步执行。心跳计时器与对局执行完全解耦，主服掉线时在飞对局继续，
// 完成后原子写入 outbox/，中心恢复后批量补交。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {EventEmitter} from 'node:events';
import {fileURLToPath} from 'node:url';
import {postJson, joinUrl, HttpError} from './lib/http.mjs';
import {ResourceGovernor, hardwarePresets, PRESET_OWNED_KEYS} from './lib/governor.mjs';
import {FastMatchPool} from './lib/fast-pool.mjs';
import {Outbox} from './lib/outbox.mjs';
import {Telemetry, doctorReport, radminAddresses, engineManifestStatus} from './lib/telemetry.mjs';
import {LocalUiServer} from './lib/local-ui.mjs';
import {normalizeTrack} from './lib/direct-match.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENT_VERSION = 'node-kit/2.1.0';
const ALL_TRACKS = ['duel-standard', 'duel-supply', 'ffa', 'tank-brawl', 'maze-duel', 'maze-ffa'];
const TRACK_ALIASES = {standard: 'duel-standard', supply: 'duel-supply', ffa: 'ffa'};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- config

function parseArgs(argv) {
  const out = {config: null, once: false, dryRun: false, verbose: false, ui: false, headless: false, help: false};
  let i = 0;
  const take = (name) => {
    out[name] = argv[++i] ?? '';
  };
  for (i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--once') out.once = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--verbose' || arg === '-v') out.verbose = true;
    else if (arg === '--ui') out.ui = true;
    else if (arg === '--headless') out.headless = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--config' || arg === '-c') take('config');
    else if (arg === '--ui-port') take('uiPort');
    else if (arg === '--coordinator') take('coordinator');
    else if (arg === '--secret') take('secret');
    else if (arg === '--name') take('name');
    else if (arg === '--preset') take('preset');
    else if (arg === '--mode') take('mode');
    else if (arg === '--priority') take('priority');
    else if (arg === '--concurrency') take('concurrency');
    else if (arg === '--tracks') take('tracks');
    else if (arg.startsWith('--config=')) out.config = arg.slice('--config='.length);
    else if (arg.startsWith('--ui-port=')) out.uiPort = arg.slice('--ui-port='.length);
    else if (arg.startsWith('--coordinator=')) out.coordinator = arg.slice('--coordinator='.length);
    else if (arg.startsWith('--secret=')) out.secret = arg.slice('--secret='.length);
    else if (arg.startsWith('--name=')) out.name = arg.slice('--name='.length);
    else if (arg.startsWith('--preset=')) out.preset = arg.slice('--preset='.length);
    else if (arg.startsWith('--mode=')) out.mode = arg.slice('--mode='.length);
    else if (arg.startsWith('--priority=')) out.priority = arg.slice('--priority='.length);
    else if (arg.startsWith('--concurrency=')) out.concurrency = arg.slice('--concurrency='.length);
    else if (arg.startsWith('--tracks=')) out.tracks = arg.slice('--tracks='.length);
    else throw new Error('未知参数：' + arg);
  }
  return out;
}

function normalizeTracks(value, {emptyMeansAll = true} = {}) {
  if (value === undefined || value === null) return [...ALL_TRACKS];
  const explicitEmptyArray = Array.isArray(value) && value.length === 0;
  const raw = Array.isArray(value) ? value : String(value || '').split(',');
  const out = [];
  for (const item of raw) {
    const key = String(item || '').trim();
    if (!key) continue;
    const track = TRACK_ALIASES[key] || key;
    if (ALL_TRACKS.includes(track) && !out.includes(track)) out.push(track);
  }
  if (out.length) return out;
  if (explicitEmptyArray && !emptyMeansAll) return [];
  return emptyMeansAll ? [...ALL_TRACKS] : [];
}

function normalizeDesiredState(value) {
  const key = String(value || 'running').trim().toLowerCase();
  if (key === 'drain') return 'draining';
  return ['running', 'paused', 'stopped', 'draining'].includes(key) ? key : 'running';
}

function readJsonSafe(file, fallback = null) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return fallback;
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function readConfig(explicit) {
  const candidates = explicit
    ? [path.resolve(explicit)]
    : [path.join(HERE, 'config.json'), path.join(HERE, 'config.example.json')];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error('配置文件不是合法 JSON：' + file + '\n' + String(error.message || error));
    }
    return {file, raw, config: normalizeConfig(raw, file)};
  }
  throw new Error('找不到配置：' + candidates.join(' 或 '));
}

function env(name) {
  return process.env[name] === undefined ? undefined : process.env[name];
}

function normalizeConfig(raw, file) {
  // 优先级：命令行（稍后覆盖） > 环境变量 > config.json > preset 默认。
  const coordinator = String(env('CRICKET_NODE_COORDINATOR') || raw.coordinator || '').trim();
  if (!coordinator) throw new Error('配置缺 coordinator：' + file);
  if (!/^https?:\/\//i.test(coordinator)) throw new Error('coordinator 必须是 http(s):// 地址：' + coordinator);
  const preset = env('CRICKET_NODE_PRESET') || raw.preset || 'auto';
  const presets = hardwarePresets(os.cpus().length || 1);
  const p = presets[preset] || presets.auto;
  const envConcurrency = Number.parseInt(env('CRICKET_NODE_CONCURRENCY') || '', 10);
  const maxConcurrency = Number.isInteger(envConcurrency)
    ? envConcurrency
    : Number.isInteger(raw.maxConcurrency)
      ? raw.maxConcurrency
      : Number.isInteger(raw.concurrency)
        ? raw.concurrency
        : p.maxConcurrency;
  const envMode = env('CRICKET_NODE_MODE');
  const envPriority = env('CRICKET_NODE_PRIORITY');
  return {
    coordinator,
    name: String(env('CRICKET_NODE_NAME') || raw.name || os.hostname() || 'cricket-node').trim().slice(0, 80),
    secret: env('CRICKET_NODE_SECRET') !== undefined ? String(env('CRICKET_NODE_SECRET')) : (typeof raw.secret === 'string' ? raw.secret : ''),
    preset,
    resourceMode: envMode || raw.resourceMode || raw.mode || p.resourceMode || 'auto',
    priority: envPriority || raw.priority || p.priority || 'below_normal',
    maxConcurrency,
    minConcurrency: Number.isInteger(raw.minConcurrency) ? raw.minConcurrency : p.minConcurrency,
    yieldConcurrency: Number.isInteger(raw.yieldConcurrency) ? raw.yieldConcurrency : p.yieldConcurrency,
    foreignHighPct: Number.isFinite(raw.foreignHighPct) ? raw.foreignHighPct : p.foreignHighPct,
    foreignSeverePct: Number.isFinite(raw.foreignSeverePct) ? raw.foreignSeverePct : p.foreignSeverePct,
    foreignResumePct: Number.isFinite(raw.foreignResumePct) ? raw.foreignResumePct : p.foreignResumePct,
    targetCpuHigh: Number.isFinite(raw.targetCpuHigh) ? raw.targetCpuHigh : undefined,
    targetCpuLow: Number.isFinite(raw.targetCpuLow) ? raw.targetCpuLow : undefined,
    yieldProcesses: Array.isArray(raw.yieldProcesses) ? raw.yieldProcesses : [],
    quietHours: Array.isArray(raw.quietHours) ? raw.quietHours : [],
    tracks: normalizeTracks(raw.tracks || env('CRICKET_NODE_TRACKS') || ALL_TRACKS, {emptyMeansAll: false}),
    uiPort: Number.isInteger(raw.uiPort) ? raw.uiPort : 18810,
    stateFile: raw.stateFile ? path.resolve(HERE, raw.stateFile) : path.join(HERE, '.node-state.json'),
    queueFile: raw.queueFile ? path.resolve(HERE, raw.queueFile) : path.join(HERE, '.node-queue.json'),
    logFile: raw.logFile ? path.resolve(HERE, raw.logFile) : (process.env.CRICKET_NODE_LOG ? path.resolve(process.env.CRICKET_NODE_LOG) : path.join(HERE, 'node.log')),
    outboxDir: raw.outboxDir ? path.resolve(HERE, raw.outboxDir) : path.join(HERE, 'outbox'),
    memoryMb: Number.isInteger(raw.memoryMb) ? Math.max(128, Math.min(2048, raw.memoryMb)) : 512,
  };
}

function applyCliOverrides(config, raw, opts) {
  const merged = {...config};
  const cliRaw = {...raw};
  const pairs = [
    ['coordinator', env('CRICKET_COORDINATOR') ?? opts.coordinator],
    ['secret', env('CRICKET_NODE_SECRET') ?? opts.secret],
    ['name', env('CRICKET_NODE_NAME') ?? opts.name],
    ['preset', env('CRICKET_NODE_PRESET') ?? opts.preset],
    ['resourceMode', env('CRICKET_NODE_MODE') ?? opts.mode],
    ['priority', env('CRICKET_NODE_PRIORITY') ?? opts.priority],
  ];
  for (const [key, value] of pairs) {
    if (value !== undefined && value !== '') {
      merged[key] = String(value);
      cliRaw[key] = String(value);
    }
  }
  const conc = env('CRICKET_NODE_CONCURRENCY') ?? opts.concurrency;
  if (conc !== undefined && conc !== '') {
    merged.maxConcurrency = Math.max(1, Math.min(32, Math.round(Number(conc) || 1)));
    cliRaw.maxConcurrency = merged.maxConcurrency;
  }
  const tracks = env('CRICKET_NODE_TRACKS') ?? opts.tracks;
  if (tracks) {
    merged.tracks = normalizeTracks(tracks);
    cliRaw.tracks = merged.tracks;
  }
  const uiPort = env('CRICKET_NODE_UI_PORT') ?? opts.uiPort;
  if (uiPort !== undefined && uiPort !== '') {
    merged.uiPort = Math.max(0, Math.min(65535, Math.round(Number(uiPort) || 0)));
    cliRaw.uiPort = merged.uiPort;
  }
  if (opts.preset || env('CRICKET_NODE_PRESET')) {
    const presets = hardwarePresets(os.cpus().length || 1);
    const p = presets[merged.preset];
    if (p) {
      for (const key of ['priority', 'resourceMode', 'maxConcurrency', 'minConcurrency', 'yieldConcurrency', 'foreignHighPct', 'foreignSeverePct', 'foreignResumePct']) {
        if (opts.priority && key === 'priority') continue;
        if ((opts.concurrency || env('CRICKET_NODE_CONCURRENCY')) && key === 'maxConcurrency') continue;
        merged[key] = p[key];
      }
    }
  }
  return {config: merged, raw: cliRaw};
}

// ---------------------------------------------------------------- log

class Log {
  constructor(file, verbose) {
    this.file = file;
    this.verbose = verbose;
    try { fs.mkdirSync(path.dirname(file), {recursive: true}); } catch {}
  }

  rotateIfNeeded() {
    try {
      const st = fs.statSync(this.file);
      if (st.size > 5 * 1024 * 1024) fs.renameSync(this.file, this.file + '.1');
    } catch {}
  }

  write(level, message) {
    const line = '[' + new Date().toISOString() + '] ' + level + ' ' + message;
    if (level !== 'DEBUG' || this.verbose) (level === 'ERROR' ? process.stderr : process.stdout).write(line + '\n');
    try {
      this.rotateIfNeeded();
      fs.appendFileSync(this.file, line + '\n', 'utf8');
    } catch {}
  }

  info(msg) { this.write('INFO ', msg); }
  warn(msg) { this.write('WARN ', msg); }
  error(msg) { this.write('ERROR', msg); }
  debug(msg) { this.write('DEBUG', msg); }
}

// ---------------------------------------------------------------- agent

function taskMetaFor(task) {
  if (task.taskMeta && typeof task.taskMeta === 'object') return {...task.taskMeta, taskId: task.taskId};
  const sources = Array.isArray(task.sources) ? task.sources : [];
  return {
    taskId: task.taskId,
    track: normalizeTrack(task),
    game: task.game || (normalizeTrack(task).startsWith('maze') ? 'maze' : normalizeTrack(task) === 'tank-brawl' ? 'tanks' : 'generals'),
    mode: task.mode || normalizeTrack(task),
    seed: task.seed,
    maxTurns: task.maxTurns,
    rounds: task.rounds,
    rotation: task.rotation || 0,
    seats: Array.isArray(task.seats) ? task.seats : sources.map((s) => s.id || s.name),
    seatNames: Array.isArray(task.seatNames) ? task.seatNames : sources.map((s) => s.name || s.id),
    sourceHashes: sources.map((s) => s.sha256 || null),
  };
}

function summarizeTask(task) {
  return {
    taskId: task.taskId,
    track: normalizeTrack(task),
    game: task.game,
    mode: task.mode,
    seed: task.seed,
    seats: task.seats || (Array.isArray(task.sources) ? task.sources.map((s) => s.id || s.name) : []),
  };
}

export class CricketNodeAgent extends EventEmitter {
  constructor({config, rawConfig, configFile, opts, log}) {
    super();
    this.config = config;
    this.rawConfig = rawConfig || {...config};
    this.configFile = configFile;
    this.opts = opts;
    this.log = log;
    this.nodeId = null;
    this.token = null;
    this.heartbeatMs = 3000;
    this.backoffMs = 2000;
    this.hubOnline = false;
    this.everConnected = false;
    this.localState = 'running'; // running / paused / stopped
    this.draining = false;
    this.remoteControl = {desiredState: 'running', concurrencyOverride: null, tracksOverride: null};
    this.revoked = false;
    this.revokedReason = null;
    this.enabledTracks = [...config.tracks];
    this.stopping = false;
    this.shutdownRequested = false;
    this._stopPromise = null;
    this.heartbeatTimer = null;
    this.heartbeatTimerDueAt = 0;
    this.heartbeatTimerKind = null;
    this.sampleTimer = null;
    this.heartbeatInFlight = false;
    this.lastHeartbeatAt = 0;
    this.refillPending = false;
    this.firstHeartbeatDone = false;
    this.pendingTasks = [];
    this.runningTasks = new Map();
    this.flushing = false;
    this.uiServer = null;

    this.telemetry = new Telemetry();
    this.outbox = new Outbox(config.outboxDir);
    this.governor = new ResourceGovernor({
      preset: config.preset,
      resourceMode: config.resourceMode,
      priority: config.priority,
      maxConcurrency: config.maxConcurrency,
      minConcurrency: config.minConcurrency,
      yieldConcurrency: config.yieldConcurrency,
      foreignHighPct: config.foreignHighPct,
      foreignSeverePct: config.foreignSeverePct,
      foreignResumePct: config.foreignResumePct,
      targetCpuHigh: config.targetCpuHigh,
      targetCpuLow: config.targetCpuLow,
      yieldProcesses: config.yieldProcesses,
      quietHours: config.quietHours,
    });
    this.baseMaxConcurrency = this.governor.config.maxConcurrency;
    this.pool = new FastMatchPool({priority: config.priority, concurrency: this.governor.effectiveConcurrency, memoryMb: config.memoryMb});

    this.governor.on('concurrency', () => this.syncPoolConcurrency());
    this.pool.on('worker-spawn', (x) => this.emitUi('slots', {type: 'worker-spawn', ...x}));
    this.pool.on('worker-ready', (x) => this.emitUi('slots', {type: 'worker-ready', ...x}));
    this.pool.on('task-start', ({task, workerId, startedAt}) => {
      this.telemetry.note('MATCH', `开始 ${task.taskId} · ${normalizeTrack(task)} · slot ${workerId}`, {kind: 'MATCH'});
      this.emitUi('task-start', {task: summarizeTask(task), workerId, startedAt});
    });
    this.telemetry.on('feed', (ev) => this.emitUi('feed', ev));
  }

  get base() {
    return this.config.coordinator;
  }

  emitUi(type, data) {
    this.emit('ui-event', {type, data, at: new Date().toISOString()});
  }

  loadIdentity() {
    const saved = readJsonSafe(this.config.stateFile, null);
    if (saved && typeof saved.nodeId === 'string' && typeof saved.token === 'string') {
      this.nodeId = saved.nodeId;
      this.token = saved.token;
      this.log.info('沿用上次的节点身份 ' + this.nodeId);
    }
  }

  saveIdentity() {
    try {
      writeJsonAtomic(this.config.stateFile, {
        nodeId: this.nodeId,
        token: this.token,
        coordinator: this.config.coordinator,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      this.log.warn('身份无法写入：' + String((error && error.message) || error));
    }
  }

  resetIdentity() {
    this.nodeId = null;
    this.token = null;
    try { fs.rmSync(this.config.stateFile, {force: true}); } catch {}
  }

  radminIp() {
    const hit = radminAddresses().find((x) => x.radmin);
    return hit ? hit.address : null;
  }

  telemetrySnapshot() {
    return this.telemetry.snapshot({
      governor: this.governor.state(),
      pool: this.pool.stats(),
      outboxCount: this.outbox.count(),
      agentState: {
        localState: this.localState,
        hubState: this.hubOnline ? 'online' : 'offline',
        nodeState: this.nodeState(),
      },
    });
  }

  nodeState() {
    if (this.revoked || this.stopping || this.localState === 'stopped') return 'STOPPED';
    const desired = normalizeDesiredState(this.remoteControl.desiredState);
    if (this.draining || desired === 'draining') return 'DRAINING';
    if (this.localState === 'paused' || desired === 'paused' || desired === 'stopped') return 'PAUSED';
    if (this.flushing) return 'FLUSHING';
    if (!this.hubOnline) return this.everConnected ? 'STANDBY' : 'CONNECTING';
    return 'ONLINE';
  }

  acceptingWork() {
    if (this.revoked || this.stopping || this.opts.dryRun) return false;
    if (this.localState !== 'running' || this.draining) return false;
    if (['paused', 'stopped', 'draining'].includes(normalizeDesiredState(this.remoteControl.desiredState))) return false;
    if (!this.hubOnline) return false;
    return this.governor.effectiveConcurrency > 0;
  }

  freeSlots() {
    return Math.max(0, this.pool.desiredConcurrency - this.pool.activeCount - this.pool.queuedCount - this.pendingTasks.length);
  }

  canRequestRefill() {
    return !this.stopping && !this.revoked && this.acceptingWork() && this.hubOnline && this.freeSlots() > 0;
  }

  requestRefill() {
    if (!this.canRequestRefill()) return false;
    if (this.heartbeatInFlight) {
      this.refillPending = true;
      return true;
    }
    const sinceHeartbeat = this.lastHeartbeatAt ? Date.now() - this.lastHeartbeatAt : 250;
    this.scheduleHeartbeat(Math.max(80, 250 - sinceHeartbeat), 'refill');
    return true;
  }

  syncPoolConcurrency() {
    const remoteCap = Number.isInteger(this.remoteControl.concurrencyOverride)
      ? Math.max(0, Math.min(32, this.remoteControl.concurrencyOverride))
      : null;
    const governorCap = this.governor.effectiveConcurrency;
    const cap = remoteCap === null ? governorCap : Math.min(governorCap, remoteCap);
    const before = this.pool.desiredConcurrency;
    this.pool.setConcurrency(this.acceptingWork() ? cap : 0);
    this.pumpPendingTasks();
    if (this.pool.desiredConcurrency > before) this.requestRefill();
    this.emitUi('control', this.controlState());
  }

  controlState() {
    return {
      nodeState: this.nodeState(),
      localState: this.localState,
      draining: this.draining,
      remote: {...this.remoteControl},
      revoked: this.revoked,
      revokedReason: this.revokedReason,
      acceptingWork: this.acceptingWork(),
    };
  }

  heartbeatPayload() {
    const t = this.telemetrySnapshot();
    const pool = this.pool.stats();
    const gov = this.governor.state();
    return {
      nodeId: this.nodeId,
      token: this.token,
      name: this.config.name,
      concurrency: Math.max(0, Math.min(32, t.effectiveConcurrency)),
      version: AGENT_VERSION,
      platform: process.platform + '/' + process.arch,
      node: process.version,
      inflight: [...this.runningTasks.keys()],
      activeTasks: pool.activeTasks,
      activeTaskCount: pool.active,
      supportedTracks: [...ALL_TRACKS],
      enabledTracks: [...this.enabledTracks],
      effectiveConcurrency: t.effectiveConcurrency,
      maxConcurrency: gov.maxConcurrency,
      governorState: gov.governorState,
      resourceMode: gov.resourceMode,
      priority: gov.priority,
      yieldReason: gov.yieldReason,
      cpuPct: t.cpuPct,
      selfCpuPct: t.selfCpuPct,
      foreignCpuPct: t.foreignCpuPct,
      memUsedMb: t.memUsedMb,
      memTotalMb: t.memTotalMb,
      outboxCount: this.outbox.count(),
      localState: this.localState,
      nodeState: this.nodeState(),
      radminIp: this.radminIp(),
      matchesPerMin: t.matchesPerMin,
      avgMatchMs: t.avgMatchMs,
      preset: gov.preset,
      uptimeSec: t.uptimeSec,
    };
  }

  async register() {
    const payload = {
      name: this.config.name,
      concurrency: Math.max(1, Math.min(16, this.governor.config.maxConcurrency)),
      version: AGENT_VERSION,
      platform: process.platform + '/' + process.arch,
      node: process.version,
      supportedTracks: [...ALL_TRACKS],
      enabledTracks: [...this.enabledTracks],
      preset: this.governor.config.preset,
      priority: this.governor.config.priority,
      resourceMode: this.governor.mode,
      radminIp: this.radminIp(),
    };
    if (this.config.secret) payload.secret = this.config.secret;
    if (this.nodeId && this.token) {
      payload.nodeId = this.nodeId;
      payload.token = this.token;
    }
    const body = await postJson(joinUrl(this.base, '/api/nodes/register'), payload, {timeoutMs: 15000});
    if (!body || typeof body.nodeId !== 'string' || typeof body.token !== 'string') {
      throw new Error('注册响应缺少 nodeId/token');
    }
    this.nodeId = body.nodeId;
    this.token = body.token;
    this.heartbeatMs = Number.isInteger(body.heartbeatMs) ? Math.max(1000, body.heartbeatMs) : 3000;
    this.saveIdentity();
    this.log.info(`注册成功 · ${this.nodeId} · ${this.config.name} · ${body.reconnected ? '重连' : '新注册'}`);
    this.telemetry.note('HUB', `注册成功 ${this.nodeId}`, {kind: 'HUB'});
    return body;
  }

  scheduleHeartbeat(delayMs, kind = 'normal') {
    if (this.stopping) return;
    const delay = Math.max(0, Number.isFinite(delayMs) ? delayMs : this.heartbeatMs);
    const dueAt = Date.now() + delay;
    if (this.heartbeatTimer) {
      if (this.heartbeatTimerDueAt && dueAt >= this.heartbeatTimerDueAt) return;
      clearTimeout(this.heartbeatTimer);
    }
    this.heartbeatTimerDueAt = dueAt;
    this.heartbeatTimerKind = kind;
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      this.heartbeatTimerDueAt = 0;
      this.heartbeatTimerKind = null;
      this.heartbeatCycle().catch((error) => {
        this.log.error('心跳循环异常：' + String((error && error.stack) || error));
        this.scheduleHeartbeat(this.backoffMs);
      });
    }, delay);
  }

  async heartbeatCycle() {
    if (this.revoked || this.stopping || this.heartbeatInFlight) return;
    this.heartbeatInFlight = true;
    let nextDelay = this.heartbeatMs;
    let tasksReceived = 0;
    const started = Date.now();
    try {
      if (!this.nodeId || !this.token) await this.register();
      const payload = this.heartbeatPayload();
      const body = await postJson(joinUrl(this.base, '/api/nodes/heartbeat'), payload, {timeoutMs: 15000});
      const rtt = Date.now() - started;
      const wasOffline = !this.hubOnline;
      this.hubOnline = true;
      this.everConnected = true;
      this.backoffMs = 2000;
      this.telemetry.lastHubRttMs = rtt;
      this.telemetry.lastHubError = null;
      if (Number.isInteger(body.heartbeatMs)) this.heartbeatMs = Math.max(1000, body.heartbeatMs);
      nextDelay = this.heartbeatMs;

      this.handleHubControl(body.control || {});
      for (const taskId of Array.isArray(body.cancel) ? body.cancel : []) this.abortTask(taskId, '协调器收回');

      // 中心刚恢复时先补交 outbox，再领新工作；补交通常很快，而匹配在 worker 里并行跑。
      if ((wasOffline || this.outbox.count()) && this.nodeState() !== 'STOPPED') await this.flushOutbox({manual: false});

      const tasks = Array.isArray(body.tasks) ? body.tasks : [];
      tasksReceived = tasks.length;
      if (tasks.length) {
        this.log.info('中心下发 ' + tasks.length + ' 个任务');
        for (const task of tasks) this.enqueueTask(task);
      }
      this.syncPoolConcurrency();
      this.emitUi('hub', {online: true, rttMs: rtt, queue: body.queue ?? null});
      this.firstHeartbeatDone = true;
    } catch (error) {
      const detail = error instanceof HttpError ? error.message : String((error && error.message) || error);
      if (error instanceof HttpError && error.status === 403 && error.body && error.body.revoked === true) {
        this.revoked = true;
        this.revokedReason = detail;
        this.hubOnline = false;
        if (this.localState === 'running') this.localState = 'paused';
        this.telemetry.note('CONTROL', '节点已被中心移除，自动重连已停止；本地点击“重新连接”会以新身份加入', {status: 'error', kind: 'CONTROL'});
        this.log.error('节点已被中心移除，停止自动重连：' + detail);
      } else if (error instanceof HttpError && error.status === 401) {
        this.log.warn('节点身份失效，重新注册：' + detail);
        this.resetIdentity();
        nextDelay = 1000;
      } else if (error instanceof HttpError && error.status === 403) {
        this.log.error('注册被拒绝：' + detail);
        this.hubOnline = false;
        nextDelay = 15000;
      } else {
        this.hubOnline = false;
        this.telemetry.lastHubError = detail;
        this.telemetry.note('HUB', '中心离线/不可达，进入 STANDBY：' + detail, {status: 'error', kind: 'HUB'});
        this.log.warn('与协调器通信失败：' + detail + ' · ' + Math.round(this.backoffMs / 1000) + ' 秒后重试');
        nextDelay = this.backoffMs;
        this.backoffMs = Math.min(this.backoffMs * 2, 15000);
      }
      this.emitUi('hub', {online: false, error: detail});
    } finally {
      this.heartbeatInFlight = false;
      this.lastHeartbeatAt = Date.now();
      let delay = nextDelay;
      let kind = 'normal';
      if (this.refillPending) {
        this.refillPending = false;
        if (tasksReceived > 0 && this.canRequestRefill()) {
          delay = Math.max(80, 250 - (Date.now() - this.lastHeartbeatAt));
          kind = 'refill';
        }
      }
      if (!this.stopping && !this.revoked) this.scheduleHeartbeat(delay, kind);
      this.emitUi('state', this.publicState());
      this.maybeFinishOnce();
    }
  }

  handleHubControl(control) {
    if (!control || typeof control !== 'object') return;
    if (typeof control.desiredState === 'string') this.remoteControl.desiredState = normalizeDesiredState(control.desiredState);
    if (Number.isInteger(control.concurrencyOverride)) {
      this.remoteControl.concurrencyOverride = control.concurrencyOverride;
      this.governor.update({maxConcurrency: control.concurrencyOverride});
    } else if (control.concurrencyOverride === null && this.remoteControl.concurrencyOverride !== null) {
      this.remoteControl.concurrencyOverride = null;
      this.governor.update({maxConcurrency: this.baseMaxConcurrency});
    }
    if (Array.isArray(control.tracksOverride)) {
      this.remoteControl.tracksOverride = control.tracksOverride;
      this.enabledTracks = normalizeTracks(control.tracksOverride, {emptyMeansAll: false});
    } else if (control.tracksOverride === null && this.remoteControl.tracksOverride !== null) {
      this.remoteControl.tracksOverride = null;
      this.enabledTracks = [...this.config.tracks];
    }
  }

  enqueueTask(task) {
    if (!task || typeof task.taskId !== 'string') return;
    const track = normalizeTrack(task);
    if (!this.enabledTracks.includes(track)) {
      this.log.warn('赛道 ' + track + ' 未启用，任务 ' + task.taskId + ' 留在中心租约内等待回收');
      return;
    }
    if (this.runningTasks.has(task.taskId) || this.pendingTasks.some((x) => x.taskId === task.taskId)) return;
    this.pendingTasks.push(task);
    this.pumpPendingTasks();
  }

  pumpPendingTasks() {
    if (!this.acceptingWork()) return;
    while (this.pendingTasks.length && this.pool.activeCount + this.pool.queuedCount < this.pool.desiredConcurrency) {
      const task = this.pendingTasks.shift();
      this.executeTask(task);
    }
  }

  executeTask(task) {
    if (this.runningTasks.has(task.taskId)) return;
    const entry = {task, startedAt: Date.now()};
    this.runningTasks.set(task.taskId, entry);
    entry.promise = this.pool.submit(task)
      .then((outcome) => {
        this.requestRefill();
        return this.finishTask(task, outcome);
      })
      .catch((error) => {
        this.requestRefill();
        const outcome = error && error.outcome
          ? error.outcome
          : {taskId: task.taskId, ok: false, error: String((error && error.message) || error), elapsedMs: 0};
        return this.finishTask(task, outcome);
      })
      .finally(() => {
        this.runningTasks.delete(task.taskId);
        this.pumpPendingTasks();
        this.requestRefill();
        this.maybeFinishOnce();
      });
    entry.promise.catch(() => {});
  }

  async finishTask(task, outcome) {
    const meta = taskMetaFor(task);
    this.telemetry.recordOutcome(outcome, {...task, track: normalizeTrack(task)});
    if (outcome.ok) {
      this.log.info(`完成 ${task.taskId} · ${normalizeTrack(task)} · ${outcome.elapsedMs}ms`);
    } else {
      this.log.warn(`失败 ${task.taskId} · ${String(outcome.error || '').slice(0, 120)}`);
    }

    const inner = {
      taskId: task.taskId,
      ok: Boolean(outcome.ok),
      result: outcome.ok ? outcome.result : null,
      error: outcome.ok ? null : String(outcome.error || '任务执行失败').slice(0, 1200),
      taskMeta: meta,
    };
    const reported = await this.tryReport(inner);
    if (!reported) {
      const file = this.outbox.save({
        taskId: task.taskId,
        ok: inner.ok,
        result: inner.result,
        error: inner.error,
        taskMeta: meta,
        summary: {...summarizeTask(task), elapsedMs: outcome.elapsedMs},
      });
      this.log.warn('结果已写入离线补交队列：' + path.basename(file));
      this.telemetry.note('OUTBOX', `已暂存 ${task.taskId}，等待中心恢复后补交`, {status: 'warn', kind: 'OUTBOX'});
    }
    this.emitUi('outbox', {count: this.outbox.count()});
  }

  async tryReport(inner) {
    if (!this.nodeId || !this.token || !this.hubOnline) return false;
    try {
      const body = await this.sendSinglePayload(inner, {timeoutMs: this.stopping ? 800 : 120000});
      return Boolean(body && (body.ok === true || body.duplicate === true || body.ignored === true));
    } catch (error) {
      this.telemetry.lastHubError = String((error && error.message) || error);
      return false;
    }
  }

  sendSinglePayload(inner, {timeoutMs = 120000} = {}) {
    return postJson(joinUrl(this.base, '/api/nodes/result'), {
      nodeId: this.nodeId,
      token: this.token,
      ...inner,
    }, {timeoutMs});
  }

  async sendBatchEntries(entries) {
    return postJson(joinUrl(this.base, '/api/nodes/results/batch'), {
      nodeId: this.nodeId,
      token: this.token,
      items: entries.map((entry) => entry.payload),
    }, {timeoutMs: 120000});
  }

  async sendSingleEntry(entry) {
    return this.sendSinglePayload(entry.payload);
  }

  async flushOutbox({manual = false} = {}) {
    if (this.flushing) return {ok: true, alreadyRunning: true, remaining: this.outbox.count()};
    if (!this.nodeId || !this.token) return {ok: false, error: '尚未注册', remaining: this.outbox.count()};
    const count = this.outbox.count();
    if (!count) return {ok: true, uploaded: 0, remaining: 0};
    this.flushing = true;
    this.emitUi('state', this.publicState());
    if (manual) this.telemetry.note('OUTBOX', `手动补交 ${count} 条结果`, {kind: 'OUTBOX'});
    try {
      const stats = await this.outbox.flush(
        (entries) => this.sendBatchEntries(entries),
        (entry) => this.sendSingleEntry(entry)
      );
      this.telemetry.lastFlush = {...stats, at: new Date().toISOString()};
      if (stats.uploaded) {
        this.log.info(`离线补交完成：上传/确认 ${stats.uploaded} 条，剩余 ${stats.remaining}`);
        this.telemetry.note('OUTBOX', `补交 ${stats.uploaded} 条，剩余 ${stats.remaining}`, {kind: 'OUTBOX'});
      }
      return {ok: stats.remaining === 0, ...stats};
    } catch (error) {
      return {ok: false, error: String((error && error.message) || error), remaining: this.outbox.count()};
    } finally {
      this.flushing = false;
      this.emitUi('outbox', {count: this.outbox.count()});
      this.emitUi('state', this.publicState());
    }
  }

  setPaused(paused) {
    if (this.localState === 'stopped') {
      this.syncPoolConcurrency();
      this.emitUi('state', this.publicState());
      return {ok: true, preservedStopped: true, ...this.controlState()};
    }
    this.localState = paused ? 'paused' : 'running';
    this.telemetry.note('CONTROL', paused ? '本地暂停接单' : '本地恢复接单', {kind: 'CONTROL'});
    this.syncPoolConcurrency();
    this.emitUi('state', this.publicState());
    return {ok: true, ...this.controlState()};
  }

  setDraining(active) {
    this.draining = Boolean(active);
    this.telemetry.note('CONTROL', this.draining ? '进入 DRAINING：不再领新单，在飞自然完成' : '退出 DRAINING', {kind: 'CONTROL'});
    this.syncPoolConcurrency();
    this.emitUi('state', this.publicState());
    return {ok: true, ...this.controlState()};
  }

  emergencyStop(active = true) {
    if (active) {
      this.localState = 'stopped';
      const killed = this.pool.killAllInflight('本地急停');
      this.pendingTasks = [];
      this.telemetry.note('CONTROL', `本地急停，终止 ${killed} 个在飞槽位`, {status: 'error', kind: 'CONTROL'});
    } else {
      this.localState = 'running';
      this.telemetry.note('CONTROL', '解除本地急停', {kind: 'CONTROL'});
    }
    this.syncPoolConcurrency();
    this.emitUi('state', this.publicState());
    return {ok: true, killed: active ? this.pool.cancelled : 0, ...this.controlState()};
  }

  setStopped(active = true) {
    return this.emergencyStop(active);
  }

  abortTask(taskId, reason = '手动取消') {
    if (!taskId) return false;
    const pendingIndex = this.pendingTasks.findIndex((x) => x.taskId === taskId);
    if (pendingIndex >= 0) {
      this.pendingTasks.splice(pendingIndex, 1);
      this.telemetry.note('CONTROL', `${reason}：${taskId}（尚未开跑）`, {status: 'warn', kind: 'CONTROL'});
      return true;
    }
    const ok = this.pool.abortTask(taskId);
    if (ok) this.telemetry.note('CONTROL', `${reason}：${taskId}`, {status: 'warn', kind: 'CONTROL'});
    return ok;
  }

  updateGovernor(body = {}) {
    const patch = {};
    for (const key of ['preset', 'priority', 'maxConcurrency', 'minConcurrency', 'yieldConcurrency', 'foreignHighPct', 'foreignSeverePct', 'foreignResumePct', 'targetCpuHigh', 'targetCpuLow', 'yieldProcesses', 'quietHours']) {
      if (body[key] !== undefined) patch[key] = body[key];
    }
    if (body.resourceMode !== undefined || body.mode !== undefined) patch.resourceMode = body.resourceMode || body.mode;
    if (body.applyPresetOnly !== undefined) patch.applyPresetOnly = Boolean(body.applyPresetOnly);
    const overrideKeys = Object.keys(patch).filter((key) => key !== 'preset' && key !== 'applyPresetOnly' && patch[key] !== undefined);
    const applyPresetOnly = patch.applyPresetOnly === true || (patch.preset !== undefined && overrideKeys.length === 0);
    if (applyPresetOnly) patch.applyPresetOnly = true;

    const oldPriority = this.governor.config.priority;
    const oldPreset = this.governor.config.preset;
    const validPreset = patch.preset !== undefined && Boolean(hardwarePresets(os.cpus().length || 1)[patch.preset]);
    this.governor.update(patch);
    if (this.governor.config.priority !== oldPriority) this.pool.setPriority(this.governor.config.priority);
    const presetApplied = validPreset && (applyPresetOnly || patch.preset !== oldPreset);

    const persisted = {};
    if (presetApplied) {
      persisted.preset = this.governor.config.preset;
      for (const key of PRESET_OWNED_KEYS) persisted[key] = this.governor.config[key];
    } else {
      for (const [key, value] of Object.entries(patch)) {
        if (key !== 'applyPresetOnly') persisted[key] = value;
      }
    }
    Object.assign(this.rawConfig, persisted);
    if (persisted.resourceMode) this.rawConfig.mode = persisted.resourceMode;
    this.persistConfig();
    this.syncPoolConcurrency();
    this.telemetry.note('CONTROL', `资源策略更新：${this.governor.mode}/${this.governor.config.priority} · max ${this.governor.config.maxConcurrency}`, {kind: 'CONTROL'});
    this.emitUi('state', this.publicState());
    return {ok: true, governor: this.governor.state(), applyPresetOnly};
  }

  async updateConfig(body = {}, {persist = true, reconnect = false} = {}) {
    const beforeCoordinator = this.config.coordinator;
    for (const key of ['coordinator', 'name', 'preset']) {
      if (body[key] !== undefined && body[key] !== '') {
        this.config[key] = String(body[key]).trim();
        this.rawConfig[key] = this.config[key];
      }
    }
    if (body.secret !== undefined && body.secret !== '') {
      this.config.secret = String(body.secret);
      this.rawConfig.secret = this.config.secret;
    }
    if (body.tracks !== undefined) {
      this.enabledTracks = normalizeTracks(body.tracks, {emptyMeansAll: false});
      this.config.tracks = [...this.enabledTracks];
      this.rawConfig.tracks = [...this.enabledTracks];
    }
    if (body.uiPort !== undefined) {
      this.config.uiPort = Math.max(0, Math.min(65535, Number(body.uiPort) || 0));
      this.rawConfig.uiPort = this.config.uiPort;
    }
    if (persist) this.persistConfig();
    if (reconnect && beforeCoordinator !== this.config.coordinator) this.resetIdentity();
    if (reconnect) await this.reconnectNow();
    this.emitUi('state', this.publicState());
    return {ok: true, reconnect: Boolean(reconnect), coordinator: this.config.coordinator};
  }

  persistConfig() {
    const target = path.basename(this.configFile) === 'config.example.json'
      ? path.join(HERE, 'config.json')
      : this.configFile;
    const clean = {...this.rawConfig};
    delete clean.stateFile;
    delete clean.queueFile;
    delete clean.outboxDir;
    writeJsonAtomic(target, clean);
    this.configFile = target;
    return target;
  }

  async reconnectNow() {
    if (this.revoked) {
      // 被中心 remove 后，唯一重新加入的方式是操作者明确点击重连；这时丢弃旧身份，
      // 用新 nodeId 注册。普通网络波动不会触发这条路径。
      this.revoked = false;
      this.revokedReason = null;
      if (this.localState === 'paused') this.localState = 'running';
      this.resetIdentity();
    }
    this.backoffMs = 1000;
    if (!this.heartbeatInFlight) this.scheduleHeartbeat(0);
    this.emitUi('state', this.publicState());
    return {ok: true};
  }

  async testHub() {
    const started = Date.now();
    try {
      if (!this.nodeId || !this.token) await this.register();
      else await postJson(joinUrl(this.base, '/api/nodes/heartbeat'), this.heartbeatPayload(), {timeoutMs: 10000});
      const rttMs = Date.now() - started;
      this.hubOnline = true;
      this.everConnected = true;
      this.telemetry.lastHubRttMs = rttMs;
      this.telemetry.lastHubError = null;
      return {ok: true, rttMs};
    } catch (error) {
      this.hubOnline = false;
      this.telemetry.lastHubError = String((error && error.message) || error);
      return {ok: false, rttMs: Date.now() - started, error: this.telemetry.lastHubError};
    }
  }

  publicState() {
    const telemetry = this.telemetrySnapshot();
    const pool = this.pool.stats();
    const governor = this.governor.state();
    const outboxEntries = this.outbox.list().map((x) => ({
      taskId: x.taskId,
      savedAt: x.savedAt,
      bytes: x.bytes,
      summary: x.summary,
      ok: x.payload && x.payload.ok,
    }));
    return {
      version: AGENT_VERSION,
      node_name: this.config.name,
      nodeId: this.nodeId,
      preset: governor.preset,
      presets: hardwarePresets(os.cpus().length || 1),
      coordinator: this.config.coordinator,
      state: this.nodeState(),
      localState: this.localState,
      acceptingWork: this.acceptingWork(),
      hub: {
        online: this.hubOnline,
        rttMs: this.telemetry.lastHubRttMs,
        error: this.telemetry.lastHubError,
        heartbeatMs: this.heartbeatMs,
        backoffMs: this.backoffMs,
      },
      radminIp: this.radminIp(),
      telemetry,
      governor,
      pool,
      activeTasks: pool.activeTasks,
      pendingTasks: this.pendingTasks.map(summarizeTask),
      outboxCount: outboxEntries.length,
      outbox: outboxEntries,
      events: this.telemetry.events.slice(-120),
      supportedTracks: [...ALL_TRACKS],
      enabledTracks: [...this.enabledTracks],
      tracks: [...this.enabledTracks],
      config: {
        coordinator: this.config.coordinator,
        name: this.config.name,
        secretSet: Boolean(this.config.secret),
        preset: governor.preset,
        uiPort: this.config.uiPort,
      },
      ui: {port: this.config.uiPort, bind: '127.0.0.1'},
      engines: engineManifestStatus(HERE),
      machine: {
        hostname: os.hostname(),
        platform: process.platform + '/' + process.arch,
        node: process.version,
        cores: os.cpus().length,
      },
      control: this.controlState(),
      dryRun: Boolean(this.opts.dryRun),
    };
  }

  async doctor() {
    return doctorReport({
      nodeKitDir: HERE,
      configFile: this.configFile,
      config: this.config,
      governorState: this.governor.state(),
      outboxEntries: this.outbox.list(),
      hub: {rttMs: this.telemetry.lastHubRttMs, error: this.telemetry.lastHubError},
    });
  }

  async start() {
    this.loadIdentity();
    this.governor.start();
    this.syncPoolConcurrency();
    this.log.info('节点启动 · ' + AGENT_VERSION + ' · ' + this.config.name + ' · ' + this.config.coordinator);
    this.log.info(`资源策略 ${this.governor.mode}/${this.governor.config.priority} · 并发 ${this.governor.effectiveConcurrency}/${this.governor.config.maxConcurrency} · 赛道 ${this.enabledTracks.join(',')}`);
    this.telemetry.note('SYS', '节点启动 · ' + AGENT_VERSION, {kind: 'SYS'});

    const wantUi = this.opts.ui || (!this.opts.headless && this.config.uiPort > 0 && process.platform === 'win32');
    if (wantUi && this.config.uiPort > 0) {
      this.uiServer = new LocalUiServer({agent: this, port: this.config.uiPort});
      try {
        await this.uiServer.start();
        this.log.info(`本地 HUD 已监听 http://127.0.0.1:${this.config.uiPort}/ui`);
      } catch (error) {
        this.log.warn('本地 HUD 监听失败：' + String((error && error.message) || error));
      }
    }

    this.sampleTimer = setInterval(() => {
      const snap = this.telemetrySnapshot();
      this.emitUi('telemetry', snap);
    }, 1000);
    this.scheduleHeartbeat(0);
  }

  maybeFinishOnce() {
    if (!this.opts.once || !this.firstHeartbeatDone || this.stopping) return;
    if (!this.runningTasks.size && !this.pendingTasks.length && !this.pool.queuedCount) {
      this.stop().catch(() => {});
    }
  }

  requestShutdown({timeoutMs = 3600, exitProcess = true} = {}) {
    const alreadyShuttingDown = this.shutdownRequested;
    if (!this.shutdownRequested) {
      this.shutdownRequested = true;
      this.telemetry.note('CONTROL', '本地 HUD 请求干净关机：停止领新单，短时间等待在飞收尾', {kind: 'CONTROL'});
      this.emitUi('state', this.publicState());
      this.stop({timeoutMs, drain: true}).then(() => {
        if (exitProcess) process.exit(0);
      }).catch((error) => {
        this.log.error('干净关机失败：' + String((error && error.message) || error));
        if (exitProcess) process.exit(0);
      });
    }
    return {ok: true, shuttingDown: true, alreadyShuttingDown};
  }

  async stop({timeoutMs = 10000, drain = null, reportWaitMs = 1100} = {}) {
    if (this._stopPromise) return this._stopPromise;
    this.stopping = true;
    this._stopPromise = (async () => {
      this.log.info('节点正在停止：等待短时间在飞任务收尾');
      if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
      if (this.sampleTimer) clearInterval(this.sampleTimer);
      this.governor.stop();
      await this.pool.close({drain: drain === null ? this.localState !== 'stopped' : drain, timeoutMs});
      const reportPromises = [...this.runningTasks.values()].map((entry) => entry.promise).filter(Boolean);
      if (reportPromises.length) {
        await Promise.race([
          Promise.allSettled(reportPromises),
          sleep(reportWaitMs),
        ]);
      }
      if (this.uiServer) await this.uiServer.stop().catch(() => {});
      this.emitUi('state', this.publicState());
    })();
    return this._stopPromise;
  }
}

// ---------------------------------------------------------------- main

function help() {
  console.log(`Cricket Arena 计算节点 ${AGENT_VERSION}

用法：
  node agent.mjs [选项]

连接：
  --config FILE         配置文件（默认 ./config.json，缺失时 config.example.json）
  --coordinator URL     中心地址（ env CRICKET_COORDINATOR ）
  --secret SECRET       节点口令（ env CRICKET_NODE_SECRET ）
  --name NAME           节点名
  --tracks a,b,c        启用赛道（默认六赛道）

资源：
  --preset NAME         auto / i7-12700h / i7-12500h / i5-9400 / i3-9100t / linux-server
  --mode MODE           auto / half / fixed
  --priority PRI        low / below_normal / normal
  --concurrency N       maxConcurrency

界面/运行：
  --ui                  启用本地 HUD（默认 127.0.0.1:18810/ui）
  --ui-port PORT        HUD 端口；0 表示禁用
  --headless            Linux/无头模式（配 --ui-port 0 完全无本地 HTTP）
  --once                跑完当前一轮后退出
  --dry-run             只注册/心跳，不执行对局
  --verbose             调试日志`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    help();
    return;
  }
  let resolved;
  try {
    resolved = readConfig(opts.config);
  } catch (error) {
    console.error(String((error && error.message) || error));
    process.exitCode = 2;
    return;
  }
  const overridden = applyCliOverrides(resolved.config, resolved.raw, opts);
  const log = new Log(overridden.config.logFile, opts.verbose);
  const agent = new CricketNodeAgent({
    config: overridden.config,
    rawConfig: overridden.raw,
    configFile: resolved.file,
    opts,
    log,
  });

  process.on('SIGINT', () => agent.stop());
  process.on('SIGTERM', () => agent.stop());
  process.on('unhandledRejection', (reason) => {
    log.error('未处理的异步错误：' + String(reason && (reason.stack || reason.message) || reason));
  });

  await agent.start();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error('节点启动失败：' + String((error && error.stack) || error));
    process.exitCode = 1;
  });
}
