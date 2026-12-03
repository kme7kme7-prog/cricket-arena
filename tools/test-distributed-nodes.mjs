#!/usr/bin/env node
// Real-process distributed-nodes torture test.
// Uses isolated ARENA_STORE / NODE_STATE_DIR / node state+outbox directories and
// never writes to the production artifacts/arena tree.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import {spawn, execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {Worker} from 'node:worker_threads';
import {createRequire} from 'node:module';
import {ResourceGovernor} from '../node-kit/lib/governor.mjs';

const require = createRequire(import.meta.url);
const {
  analyzeDuelGrid,
  duelMapForSeed,
  generatedGridValid,
  gridHash,
  sizeForSeed,
} = require('../node-kit/lib/duel-map-gen.cjs');

const execFileP = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TRACKS = ['duel-standard', 'duel-supply', 'ffa', 'tank-brawl', 'maze-duel', 'maze-ffa'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nowIso = () => new Date().toISOString();

const args = new Set(process.argv.slice(2));
const selected = (name) => args.size === 0 || args.has(name) || args.has('--' + name.toLowerCase());

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cricket-dist-torture-'));
const procs = new Set();
const failures = [];
const checks = [];
const evidence = {tempRoot, startedAt: nowIso(), tests: {}};
let shuttingDown = false;

function ringPush(ring, chunk) {
  ring.text += chunk;
  if (ring.text.length > 24000) ring.text = ring.text.slice(-24000);
}

class Proc {
  constructor(name, command, argv, opts = {}) {
    this.name = name;
    this.command = command;
    this.argv = argv;
    this.stdout = {text: ''};
    this.stderr = {text: ''};
    this.exit = null;
    this.child = spawn(command, argv, {
      cwd: opts.cwd || ROOT,
      env: {...process.env, ...(opts.env || {})},
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child.stdout.on('data', (c) => ringPush(this.stdout, String(c)));
    this.child.stderr.on('data', (c) => ringPush(this.stderr, String(c)));
    this.child.once('exit', (code, signal) => { this.exit = {code, signal}; });
    procs.add(this);
  }
  async stop({force = false, timeoutMs = 2500} = {}) {
    if (!this.child || this.exit) return;
    if (force) {
      if (process.platform === 'win32') {
        try { await execFileP('taskkill.exe', ['/T', '/F', '/PID', String(this.child.pid)], {timeout: 3000}); } catch {}
      } else {
        try { this.child.kill('SIGKILL'); } catch {}
      }
    } else {
      try { this.child.kill('SIGTERM'); } catch {}
    }
    const deadline = Date.now() + timeoutMs;
    while (!this.exit && Date.now() < deadline) await sleep(50);
    if (!this.exit) {
      if (process.platform === 'win32') {
        try { await execFileP('taskkill.exe', ['/T', '/F', '/PID', String(this.child.pid)], {timeout: 3000}); } catch {}
      } else {
        try { this.child.kill('SIGKILL'); } catch {}
      }
    }
    const hardDeadline = Date.now() + 1500;
    while (!this.exit && Date.now() < hardDeadline) await sleep(50);
    procs.delete(this);
  }
  logs() {
    return {stdout: this.stdout.text.slice(-5000), stderr: this.stderr.text.slice(-5000), exit: this.exit};
  }
}

async function cleanup() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const proc of [...procs].reverse()) await proc.stop({force: true}).catch(() => {});
  try { fs.rmSync(tempRoot, {recursive: true, force: true}); } catch {}
}
process.on('SIGINT', async () => { await cleanup(); process.exit(130); });
process.on('SIGTERM', async () => { await cleanup(); process.exit(143); });

function check(cond, id, message, details = undefined) {
  const row = {id, ok: Boolean(cond), message, ...(details === undefined ? {} : {details})};
  checks.push(row);
  if (!cond) failures.push(row);
  console.log((cond ? 'PASS ' : 'FAIL ') + id + ' - ' + message + (details === undefined ? '' : ' :: ' + safeJson(details)));
  return cond;
}
function safeJson(x) {
  try { return JSON.stringify(x); } catch { return String(x); }
}
function assertOrThrow(cond, message) {
  if (!cond) throw new Error(message);
}
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function request(method, url, body, {timeoutMs = 10000} = {}) {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? {} : {'content-type': 'application/json; charset=utf-8'},
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return {status: response.status, ok: response.ok, json, text};
}
const getJson = (url, opts) => request('GET', url, undefined, opts);
const postJson = (url, body, opts) => request('POST', url, body, opts);

async function waitFor(label, fn, {timeoutMs = 30000, intervalMs = 100, quiet = false} = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  let lastError;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  const suffix = lastError ? '；最后错误 ' + String(lastError.message || lastError) : (last !== undefined ? '；最后值 ' + safeJson(last) : '');
  if (!quiet) console.log('TIMEOUT waiting for ' + label + suffix);
  throw new Error('等待超时：' + label + suffix);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

async function startHub(label, {secret = '', queueTarget = 18, port: fixedPort = 0, dir: fixedDir = ''} = {}) {
  const port = fixedPort || await freePort();
  const dir = fixedDir || path.join(tempRoot, label);
  const storeDir = path.join(dir, 'arena-store');
  const nodeStateDir = path.join(dir, 'nodes-state');
  fs.mkdirSync(storeDir, {recursive: true});
  fs.mkdirSync(nodeStateDir, {recursive: true});
  const env = {
    PORT: String(port),
    HOST: '127.0.0.1',
    ARENA_STORE: storeDir,
    NODE_STATE_DIR: nodeStateDir,
    NODE_SKIP_PROBES: '1',
    MAZE_AUTOSEED: '0',
    NODE_QUEUE_TARGET: String(queueTarget),
  };
  if (secret) env.CRICKET_NODE_SECRET = secret;
  const proc = new Proc(label, process.execPath, [path.join(ROOT, 'tools', 'arena.cjs')], {env});
  const base = 'http://127.0.0.1:' + port;
  await waitFor(label + ' hub /api/nodes/overview', async () => {
    const r = await getJson(base + '/api/nodes/overview', {timeoutMs: 1000}).catch(() => null);
    return r && r.status === 200 && r.json && r.json.ok ? r.json : null;
  }, {timeoutMs: 15000, intervalMs: 150});
  return {label, port, base, dir, storeDir, nodeStateDir, stateFile: path.join(nodeStateDir, 'state.json'), settledFile: path.join(nodeStateDir, 'settled.json'), proc, secret};
}
async function stopHub(hub) {
  if (!hub) return;
  await hub.proc.stop({force: true});
}
function hubState(hub) {
  return readJson(hub.stateFile);
}
async function configureScheduler(hub, {targetQueue = 16, enabledTracks = TRACKS, pumpNow = true} = {}) {
  const tracks = {};
  for (const track of TRACKS) tracks[track] = {enabled: enabledTracks.includes(track), weight: track === 'tank-brawl' ? 2 : 1};
  const r = await postJson(hub.base + '/api/nodes/scheduler', {targetQueue, tracks, pumpNow}, {timeoutMs: 10000});
  assertOrThrow(r.status === 200 && r.json && r.json.ok, 'scheduler configure failed: ' + r.text.slice(0, 300));
  return r.json;
}
async function overview(hub) {
  const r = await getJson(hub.base + '/api/nodes/overview', {timeoutMs: 5000});
  assertOrThrow(r.status === 200 && r.json && r.json.ok, 'overview failed: ' + r.text.slice(0, 200));
  return r.json;
}

function writeWorkerConfig(dir, hub, name, uiPort, {concurrency = 2, secret = '', tracks = TRACKS} = {}) {
  fs.mkdirSync(dir, {recursive: true});
  const cfg = {
    coordinator: hub.base,
    name,
    secret,
    preset: 'auto',
    resourceMode: 'fixed',
    mode: 'fixed',
    priority: 'low',
    maxConcurrency: concurrency,
    minConcurrency: 0,
    yieldConcurrency: 0,
    tracks,
    uiPort,
    stateFile: path.join(dir, '.node-state.json'),
    queueFile: path.join(dir, '.node-queue.json'),
    logFile: path.join(dir, 'node.log'),
    outboxDir: path.join(dir, 'outbox'),
  };
  const file = path.join(dir, 'config.json');
  writeJsonAtomic(file, cfg);
  return {file, cfg, dir};
}
async function startWorker(label, hub, name, {concurrency = 2, secret = '', ui = true, tracks = TRACKS, cwd = path.join(ROOT, 'node-kit'), configFile = null} = {}) {
  const uiPort = ui ? await freePort() : 0;
  const dir = path.join(tempRoot, label);
  let made;
  if (configFile) {
    const existing = readJson(configFile);
    existing.uiPort = uiPort;
    writeJsonAtomic(configFile, existing);
    made = {file: configFile, dir, cfg: existing};
  } else {
    made = writeWorkerConfig(dir, hub, name, uiPort, {concurrency, secret, tracks});
  }
  const agentPath = path.join(cwd, 'agent.mjs');
  const argv = [agentPath];
  if (ui) argv.push('--ui', '--ui-port', String(uiPort));
  else argv.push('--headless', '--ui-port', '0');
  argv.push('--config', made.file);
  const proc = new Proc(label, process.execPath, argv, {cwd});
  const api = uiPort ? 'http://127.0.0.1:' + uiPort : null;
  const cfg = made.cfg || readJson(made.file);
  return {label, proc, configFile: made.file, dir: made.dir, api, uiPort, name, outboxDir: cfg.outboxDir || path.join(made.dir, 'outbox'), stateFile: cfg.stateFile || path.join(made.dir, '.node-state.json')};
}
async function waitWorkerOnline(worker, timeoutMs = 15000) {
  assertOrThrow(worker.api, 'worker has no local UI API');
  return waitFor(worker.label + ' online', async () => {
    const r = await getJson(worker.api + '/api/state', {timeoutMs: 1000}).catch(() => null);
    if (!r || r.status !== 200) return null;
    return ['ONLINE', 'FLUSHING'].includes(r.json.state) || (r.json.hub && r.json.hub.online) ? r.json : null;
  }, {timeoutMs, intervalMs: 150});
}
async function workerState(worker) {
  const r = await getJson(worker.api + '/api/state', {timeoutMs: 2000});
  assertOrThrow(r.status === 200, 'worker state HTTP ' + r.status);
  return r.json;
}
function outboxEntries(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort().map((name) => {
    const file = path.join(dir, name);
    return {name, file, record: readJson(file)};
  });
}
async function stopWorker(worker, force = false) {
  if (worker) await worker.proc.stop({force, timeoutMs: force ? 2500 : 5000});
}
function trackPlayedMap(ov) {
  const out = {};
  for (const track of TRACKS) out[track] = ov.tracks && ov.tracks[track] && Number.isFinite(ov.tracks[track].played) ? ov.tracks[track].played : 0;
  return out;
}
async function extractZip(zip, dest) {
  fs.mkdirSync(dest, {recursive: true});
  try {
    await execFileP('tar', ['-xf', zip, '-C', dest], {timeout: 20000});
  } catch (tarError) {
    await execFileP('unzip', ['-q', zip, '-d', dest], {timeout: 20000});
  }
}

function readRequestJson(req) {
  return new Promise((resolve, reject) => {
    let text = '';
    req.on('data', (chunk) => {
      text += chunk;
      if (text.length > 2 << 20) reject(new Error('refill probe request too large'));
    });
    req.on('end', () => {
      try { resolve(text ? JSON.parse(text) : {}); } catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

function sendProbeJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text)});
  res.end(text);
}

function refillProbeTask(index) {
  const code = 'function act() { return null; }';
  const a = {id: 'refill-a', name: 'refill-a', code};
  const b = {id: 'refill-b', name: 'refill-b', code};
  return {
    taskId: 'refill-fast-' + index,
    track: 'duel-standard',
    game: 'generals',
    mode: 'standard',
    seed: 12010 + (index % 3),
    maxTurns: 1,
    rotation: 0,
    seats: [a.id, b.id],
    seatNames: [a.name, b.name],
    sources: [a, b],
  };
}

async function startRefillProbeHub(label, {slots = 4, taskCount = 12} = {}) {
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const tasks = Array.from({length: taskCount}, (_, i) => refillProbeTask(i + 1));
  const leased = new Set();
  const completions = new Map();
  const heartbeats = [];
  const assignments = [];
  const control = {desiredState: 'running', concurrencyOverride: null, tracksOverride: null, schedulerEnabled: true};
  const server = http.createServer((req, res) => {
    (async () => {
      const url = new URL(req.url, base);
      if (req.method === 'POST' && url.pathname === '/api/nodes/register') {
        await readRequestJson(req);
        sendProbeJson(res, 200, {ok: true, nodeId: label + '-node', token: label + '-token', heartbeatMs: 3000, reconnected: false, control});
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/nodes/heartbeat') {
        const body = await readRequestJson(req);
        heartbeats.push({at: Date.now(), activeTasks: body.activeTasks ?? null, inflight: Array.isArray(body.inflight) ? body.inflight.length : 0});
        const available = Math.max(0, slots - leased.size);
        const out = [];
        for (const task of tasks) {
          if (out.length >= available) break;
          if (completions.has(task.taskId) || leased.has(task.taskId)) continue;
          leased.add(task.taskId);
          out.push(task);
          assignments.push({taskId: task.taskId, at: Date.now()});
        }
        sendProbeJson(res, 200, {
          ok: true,
          tasks: out,
          cancel: [],
          heartbeatMs: 3000,
          queue: tasks.length - completions.size - leased.size,
          inflight: leased.size,
          slots,
          availableSlots: Math.max(0, slots - leased.size),
          control,
          serverTime: new Date().toISOString(),
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/nodes/result') {
        const body = await readRequestJson(req);
        if (body && typeof body.taskId === 'string') {
          if (!completions.has(body.taskId)) completions.set(body.taskId, Date.now());
          leased.delete(body.taskId);
        }
        sendProbeJson(res, 200, {ok: true});
        return;
      }
      sendProbeJson(res, 404, {error: 'not found'});
    })().catch((error) => {
      sendProbeJson(res, 500, {error: String((error && error.message) || error)});
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    label,
    port,
    base,
    tasks,
    leased,
    completions,
    heartbeats,
    assignments,
    server,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
function duelMapPoolRegression() {
  const curatedRows = JSON.parse(fs.readFileSync(path.join(ROOT, 'node-kit', 'engines', 'duel', 'maps.json'), 'utf8')).maps || [];
  const curatedSeeds = new Set(curatedRows.map((m) => m.seed));
  const hashes = new Map();
  const repeatMismatches = [];
  const disconnected = [];
  const invalidSpawns = [];
  const asymmetric = [];
  const cityAsymmetric = [];
  const wrongSize = [];
  const distanceBad = [];
  const invalidFallback = [];
  const curatedInvalid = [];
  const sizeCounts = {};
  for (let seed = 12000; seed < 13000; seed++) {
    const grid = duelMapForSeed(seed, curatedRows);
    const analysis = analyzeDuelGrid(grid);
    const hash = gridHash(grid);
    if (hashes.has(hash)) repeatMismatches.push({seed, other: hashes.get(hash), type: 'duplicate-hash'});
    hashes.set(hash, seed);
    if (gridHash(duelMapForSeed(seed, curatedRows)) !== hash) repeatMismatches.push({seed, type: 'nondeterministic'});
    sizeCounts[grid.length] = (sizeCounts[grid.length] || 0) + 1;
    const curated = curatedSeeds.has(seed);
    if (!analysis.connected) disconnected.push(seed);
    if (!analysis.validSpawns) invalidSpawns.push(seed);
    if (curated) {
      if (!analysis.connected || !analysis.validSpawns) curatedInvalid.push(seed);
      continue;
    }
    if (!generatedGridValid(grid)) invalidFallback.push(seed);
    if (!analysis.symmetric) asymmetric.push(seed);
    if (analysis.cityMismatches) cityAsymmetric.push(seed);
    if (grid.length !== sizeForSeed(seed)) wrongSize.push(seed);
    if (!analysis.distanceOk) distanceBad.push(seed);
  }
  return {
    total: 1000,
    distinctHashes: hashes.size,
    sizeCounts,
    disconnected,
    invalidSpawns,
    asymmetric,
    cityAsymmetric,
    wrongSize,
    distanceBad,
    invalidFallback,
    curatedInvalid,
    repeatMismatches,
  };
}

async function atomicWriteStressRegression() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cricket-atomic-stress-'));
  const target = path.join(dir, 'shared-state.json');
  const modulePath = path.join(ROOT, 'tools', 'atomic-file.cjs');
  const workerCount = 20;
  const writesPerWorker = 20;
  const workerSource = `
const {parentPort, workerData} = require('node:worker_threads');
const {writeFileAtomicSync} = require(workerData.modulePath);
try {
  for (let i = 0; i < workerData.writes; i++) {
    writeFileAtomicSync(workerData.target, JSON.stringify({workerId: workerData.workerId, writeIndex: i, at: Date.now(), pad: 'x'}) + '\\n');
  }
  parentPort.postMessage({ok: true});
} catch (error) {
  parentPort.postMessage({ok: false, error: String((error && (error.stack || error.message)) || error)});
}
`;
  try {
    const jobs = [];
    for (let workerId = 0; workerId < workerCount; workerId++) {
      jobs.push(new Promise((resolve) => {
        let settled = false;
        const finish = (row) => {
          if (settled) return;
          settled = true;
          resolve(row);
        };
        const worker = new Worker(workerSource, {eval: true, workerData: {workerId, writes: writesPerWorker, target, modulePath}});
        worker.once('message', (msg) => finish({workerId, ok: Boolean(msg && msg.ok), error: msg && msg.error}));
        worker.once('error', (error) => finish({workerId, ok: false, error: String((error && error.message) || error)}));
        worker.once('exit', (code) => finish({workerId, ok: false, error: 'worker exited before result, code ' + code}));
      }));
    }
    const results = await Promise.all(jobs);
    const errors = results.filter((x) => !x.ok);
    let finalJson = null;
    let parseError = null;
    try { finalJson = JSON.parse(fs.readFileSync(target, 'utf8')); } catch (error) { parseError = String((error && error.message) || error); }
    const leftoverTmp = fs.readdirSync(dir).filter((name) => name.includes('.tmp'));
    return {
      workers: workerCount,
      writesPerWorker,
      attemptedWrites: workerCount * writesPerWorker,
      successfulWorkers: results.length - errors.length,
      errors,
      validFinalJson: Boolean(finalJson && Number.isInteger(finalJson.workerId) && Number.isInteger(finalJson.writeIndex)),
      parseError,
      leftoverTmp,
    };
  } finally {
    try { fs.rmSync(dir, {recursive: true, force: true}); } catch {}
  }
}

async function unicodeYieldRegression() {
  if (process.platform !== 'win32') return {skipped: true, platform: process.platform, matched: []};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cricket-unicode-yield-'));
  const exeName = '\u6d4b\u8bd5\u6e38\u620f.exe';
  const exe = path.join(dir, exeName);
  fs.copyFileSync(process.execPath, exe);
  const child = spawn(exe, ['-e', 'setInterval(()=>{},1000)'], {stdio: 'ignore', windowsHide: true});
  let governor = null;
  try {
    await sleep(400);
    governor = new ResourceGovernor({preset: 'i7-12500h', priority: 'normal', yieldProcesses: [exeName]});
    governor.scanYieldProcesses({force: true});
    let matched = [];
    for (let n = 0; n < 40; n++) {
      await sleep(100);
      matched = governor.metrics.matchedYieldProcesses || [];
      if (matched.length) break;
      if (n > 4) governor.scanYieldProcesses({force: true});
    }
    return {skipped: false, exeName, matched, wanted: exeName.replace(/\.exe$/i, '').toLowerCase()};
  } finally {
    if (governor) governor.stop();
    try { child.kill(); } catch {}
    await sleep(150);
    try { fs.rmSync(dir, {recursive: true, force: true}); } catch {}
  }
}

async function runTest(name, fn) {
  console.log('\n=== ' + name + ' ===');
  const started = Date.now();
  try {
    const out = await fn();
    evidence.tests[name] = {ok: true, elapsedMs: Date.now() - started, ...(out || {})};
    console.log('=== ' + name + ' done in ' + (Date.now() - started) + 'ms ===');
  } catch (error) {
    const detail = String((error && error.stack) || error);
    evidence.tests[name] = {ok: false, elapsedMs: Date.now() - started, error: detail};
    check(false, name + '.fatal', 'test threw', detail.split('\n').slice(0, 5).join(' | '));
    console.log('=== ' + name + ' failed in ' + (Date.now() - started) + 'ms ===');
  }
}

async function T0() {
  const out = {};
  const maps = duelMapPoolRegression();
  out.duelMaps = {
    total: maps.total,
    distinctHashes: maps.distinctHashes,
    sizeCounts: maps.sizeCounts,
    failures: {
      disconnected: maps.disconnected.length,
      invalidSpawns: maps.invalidSpawns.length,
      asymmetric: maps.asymmetric.length,
      cityAsymmetric: maps.cityAsymmetric.length,
      wrongSize: maps.wrongSize.length,
      distanceBad: maps.distanceBad.length,
      invalidFallback: maps.invalidFallback.length,
      curatedInvalid: maps.curatedInvalid.length,
      repeatMismatches: maps.repeatMismatches.length,
    },
  };
  check(maps.disconnected.length === 0, 'T0.duelMaps.connected', 'all 1000 seeds in 12000..12999 have one connected passable region', {count: maps.disconnected.length, sample: maps.disconnected.slice(0, 8)});
  check(maps.invalidSpawns.length === 0, 'T0.duelMaps.validSpawns', 'all 1000 seeds have valid two-exit generals', {count: maps.invalidSpawns.length, sample: maps.invalidSpawns.slice(0, 8)});
  check(maps.asymmetric.length === 0 && maps.cityAsymmetric.length === 0, 'T0.duelMaps.rotationalSymmetry', 'all fallback boards have exact 180-degree terrain and neutral-city army symmetry', {asymmetric: maps.asymmetric.length, cityAsymmetric: maps.cityAsymmetric.length, sample: [...maps.asymmetric, ...maps.cityAsymmetric].slice(0, 8)});
  check(maps.wrongSize.length === 0 && maps.distanceBad.length === 0 && maps.invalidFallback.length === 0, 'T0.duelMaps.generatedInvariants', 'all fallback boards cycle official sizes and satisfy distance/connectivity invariants', {wrongSize: maps.wrongSize.length, distanceBad: maps.distanceBad.length, invalidFallback: maps.invalidFallback.length});
  check(maps.distinctHashes === 1000 && maps.repeatMismatches.length === 0, 'T0.duelMaps.distinct deterministic hashes', 'all 1000 seeds produce 1000 distinct deterministic board hashes', {distinctHashes: maps.distinctHashes, repeatMismatches: maps.repeatMismatches.slice(0, 4)});
  check(maps.curatedInvalid.length === 0, 'T0.duelMaps.curatedPlayable', 'curated seeds 12010..12012 remain connected with valid spawns', {curatedInvalid: maps.curatedInvalid});

  const atomic = await atomicWriteStressRegression();
  out.atomicStress = {...atomic, errors: atomic.errors.slice(0, 4), leftoverTmp: atomic.leftoverTmp.slice(0, 8)};
  check(atomic.errors.length === 0 && atomic.successfulWorkers === atomic.workers, 'T0.atomicFile.concurrentWorkers', '20 workers complete 20 same-target atomic writes each with zero errors', {attemptedWrites: atomic.attemptedWrites, successfulWorkers: atomic.successfulWorkers, errors: atomic.errors.slice(0, 3)});
  check(atomic.validFinalJson, 'T0.atomicFile.validJson', 'final same-target file is valid JSON after 400 concurrent writes', {parseError: atomic.parseError});
  check(atomic.leftoverTmp.length === 0, 'T0.atomicFile.noTempLeftovers', 'no .tmp files remain after concurrent atomic writes', {leftoverTmp: atomic.leftoverTmp.slice(0, 8)});

  const unicode = await unicodeYieldRegression();
  out.unicodeYield = unicode;
  if (unicode.skipped) check(true, 'T0.unicodeYield.skipped', 'Unicode Windows process-yield regression skipped on non-Windows', unicode);
  else check(unicode.matched.includes(unicode.wanted), 'T0.unicodeYield.chineseProcessName', 'governor scanner matches a running Chinese-named executable on Windows', unicode);
  return out;
}

async function T1() {
  const secret = 'torture-secret';
  const hub = await startHub('t1-hub', {secret, queueTarget: 24});
  const out = {hubBase: hub.base};
  try {
    const wrong = await postJson(hub.base + '/api/nodes/register', {name: 'wrong-secret', concurrency: 1, secret: 'wrong'});
    check(wrong.status === 403, 'T1.secret.wrong', 'wrong CRICKET_NODE_SECRET is rejected with 403', {status: wrong.status, body: wrong.json});
    const right = await postJson(hub.base + '/api/nodes/register', {name: 'manual-secret-probe', concurrency: 1, secret});
    check(right.status === 200 && right.json && right.json.ok, 'T1.secret.right', 'correct CRICKET_NODE_SECRET registers with 200', {status: right.status});
    check(right.json && right.json.control && ['desiredState', 'concurrencyOverride', 'tracksOverride', 'schedulerEnabled'].every((k) => Object.hasOwn(right.json.control, k)), 'T1.control.schema', 'register response control object has the four contract fields', right.json && right.json.control);

    await configureScheduler(hub, {targetQueue: 24, enabledTracks: TRACKS, pumpNow: true});
    const w1 = await startWorker('t1-worker-a', hub, 't1-worker-a', {concurrency: 4, secret});
    const w2 = await startWorker('t1-worker-b', hub, 't1-worker-b', {concurrency: 4, secret});
    try {
      await waitWorkerOnline(w1);
      await waitWorkerOnline(w2);
      const finalOv = await waitFor('all six tracks record at least one match', async () => {
        const ov = await overview(hub);
        const played = trackPlayedMap(ov);
        return TRACKS.every((tr) => played[tr] >= 1) ? ov : null;
      }, {timeoutMs: 120000, intervalMs: 500});
      out.played = trackPlayedMap(finalOv);
      check(true, 'T1.allTracks', 'all six tracks recorded at least one real match', out.played);

      const node = (finalOv.nodes || []).find((n) => n.name === 't1-worker-a') || (finalOv.nodes || [])[0];
      const telemetryKeys = ['cpuPct', 'selfCpuPct', 'foreignCpuPct', 'memUsedMb', 'memTotalMb', 'governorState', 'resourceMode', 'priority', 'effectiveConcurrency', 'maxConcurrency', 'yieldReason', 'localState', 'outboxCount', 'activeTasks', 'supportedTracks', 'enabledTracks', 'radminIp', 'matchesPerMin', 'avgMatchMs', 'preset'];
      const missing = telemetryKeys.filter((key) => !Object.hasOwn(node || {}, key));
      check(node && missing.length === 0, 'T1.telemetry.fields', 'hub overview exposes every v2.1 telemetry field', {node: node && node.name, missing});

      const endpoints = {};
      const eloS = await getJson(hub.base + '/api/elo?rules=standard');
      const eloP = await getJson(hub.base + '/api/elo?rules=supply');
      const ffa = await getJson(hub.base + '/api/ffa');
      const tanks = await getJson(hub.base + '/api/tanks/brawl/state');
      const mazeD = await getJson(hub.base + '/api/maze/duel/state');
      const mazeF = await getJson(hub.base + '/api/maze/ffa/state');
      endpoints.eloStandard = {status: eloS.status, standings: eloS.json && eloS.json.standings ? eloS.json.standings.length : 0};
      endpoints.eloSupply = {status: eloP.status, standings: eloP.json && eloP.json.standings ? eloP.json.standings.length : 0};
      endpoints.ffa = {status: ffa.status, standings: ffa.json && ffa.json.standings ? ffa.json.standings.length : 0, recorded: ffa.json && ffa.json.recorded};
      endpoints.tankBrawl = {status: tanks.status, standings: tanks.json && tanks.json.standings ? tanks.json.standings.length : 0};
      endpoints.mazeDuel = {status: mazeD.status, matches: mazeD.json && mazeD.json.totals ? mazeD.json.totals.matches : 0};
      endpoints.mazeFfa = {status: mazeF.status, matches: mazeF.json && mazeF.json.totals ? mazeF.json.totals.matches : 0};
      out.endpoints = endpoints;
      check(eloS.status === 200 && endpoints.eloStandard.standings > 0, 'T1.leaderboard.duelStandard', 'duel-standard leaderboard has standings', endpoints.eloStandard);
      check(eloP.status === 200 && endpoints.eloSupply.standings > 0, 'T1.leaderboard.duelSupply', 'duel-supply leaderboard has standings', endpoints.eloSupply);
      check(ffa.status === 200 && endpoints.ffa.standings > 0, 'T1.leaderboard.ffa', 'ffa leaderboard has standings', endpoints.ffa);
      check(tanks.status === 200 && endpoints.tankBrawl.standings > 0, 'T1.leaderboard.tankBrawl', 'tank-brawl leaderboard has standings', endpoints.tankBrawl);
      check(mazeD.status === 200 && endpoints.mazeDuel.matches > 0, 'T1.leaderboard.mazeDuel', 'maze-duel state has recorded matches', endpoints.mazeDuel);
      check(mazeF.status === 200 && endpoints.mazeFfa.matches > 0, 'T1.leaderboard.mazeFfa', 'maze-ffa state has recorded matches', endpoints.mazeFfa);

      const recent = finalOv.recent || [];
      const replayChecks = {};
      for (const track of TRACKS) {
        const row = recent.find((x) => x.track === track && x.matchId);
        if (!row) {
          replayChecks[track] = {status: 0, error: 'no recent matchId'};
          check(false, 'T1.replay.' + track, track + ' has a retrievable replay', replayChecks[track]);
          continue;
        }
        const ep = track === 'ffa' ? '/api/ffa/replay?id=' : track === 'tank-brawl' ? '/api/tanks/brawl/replay?id=' : track.startsWith('maze') ? '/api/maze/replay?id=' : '/api/elo/replay?id=';
        const rr = await getJson(hub.base + ep + encodeURIComponent(row.matchId), {timeoutMs: 10000});
        const body = rr.json || {};
        const playable = rr.status === 200 && (Array.isArray(body.frames) ? body.frames.length > 0 : Boolean(body.replay));
        replayChecks[track] = {status: rr.status, matchId: row.matchId, playable, keys: body && typeof body === 'object' ? Object.keys(body).slice(0, 10) : []};
        check(playable, 'T1.replay.' + track, track + ' replay endpoint returns playable replay', replayChecks[track]);
      }
      out.replays = replayChecks;
    } finally {
      await stopWorker(w1, true);
      await stopWorker(w2, true);
    }
  } finally {
    out.hubLog = hub.proc.logs();
    await stopHub(hub);
  }
  return out;
}

async function T2() {
  const hub = await startHub('t2-hub', {queueTarget: 0});
  const out = {};
  let wa = null;
  let wb = null;
  try {
    await configureScheduler(hub, {targetQueue: 4, enabledTracks: ['maze-ffa'], pumpNow: true});
    // The first readiness overview necessarily ran before this test could narrow
    // the scheduler. Clear those initial all-track queued rows and pump again;
    // this is test-state surgery in the isolated temp state file, not a mock.
    const initial = hubState(hub);
    initial.tasks = initial.tasks.filter((t) => t.status !== 'queued');
    writeJsonAtomic(hub.stateFile, initial);
    await postJson(hub.base + '/api/nodes/scheduler', {pumpNow: true});
    wa = await startWorker('t2-worker-a', hub, 't2-worker-a', {concurrency: 1});
    await waitWorkerOnline(wa);
    const active = await waitFor('worker A starts a real maze-ffa task', async () => {
      const st = await workerState(wa).catch(() => null);
      return st && Array.isArray(st.activeTasks) && st.activeTasks.length ? st.activeTasks[0] : null;
    }, {timeoutMs: 15000, intervalMs: 10});
    out.leasedTask = {id: active.taskId, track: active.track, elapsedMsAtKill: active.elapsedMs, workerId: active.workerId};
    await stopWorker(wa, true);
    wa = null;

    // 中心持久化现在是 800ms 上限的合并写。硬杀 worker 不等于硬杀 hub，
    // 所以租约本身仍在 hub 内存里；这里等它落到测试正在手术的 state.json，
    // 而不是把异步持久化误当成租约丢失。
    const st0 = await waitFor('hard-killed worker lease reaches hub state.json', async () => {
      let st = null;
      try { st = hubState(hub); } catch { return null; }
      const row = st && Array.isArray(st.tasks) ? st.tasks.find((t) => t.id === active.taskId) : null;
      return row && row.status === 'leased' ? st : null;
    }, {timeoutMs: 3000, intervalMs: 25});
    const victim = st0.tasks.find((t) => t.id === active.taskId);
    const victimBrief = victim && {id: victim.id, track: victim.track, status: victim.status, attempts: victim.attempts, leasedTo: victim.leasedTo, error: victim.error || null};
    assertOrThrow(victim && victim.status === 'leased', 'victim task did not remain leased after hard kill: ' + safeJson(victimBrief));
    victim.leaseUntil = Date.now() - 1000;
    writeJsonAtomic(hub.stateFile, st0);
    out.forceExpiredLease = {taskId: victim.id, leaseUntil: victim.leaseUntil};

    wb = await startWorker('t2-worker-b', hub, 't2-worker-b', {concurrency: 1});
    const doneState = await waitFor('worker B completes failover task', async () => {
      const st = hubState(hub);
      const t = st.tasks.find((x) => x.id === active.taskId);
      return t && t.status === 'done' ? st : null;
    }, {timeoutMs: 30000, intervalMs: 250});
    const task = doneState.tasks.find((x) => x.id === active.taskId);
    out.finalTask = {id: task.id, status: task.status, attempts: task.attempts, nodeId: task.nodeId, matchId: task.matchId, error: task.error || null};
    check(task.status === 'done' && task.matchId, 'T2.failover.done', 'killed worker lease is reissued and completed by second worker', out.finalTask);
    check((doneState.tasks || []).filter((t) => t.id === active.taskId && t.status === 'failed').length === 0, 'T2.failover.notFailed', 'failover task is not marked failed/lost', out.finalTask);
    let parsed = null;
    try { parsed = hubState(hub); } catch {}
    check(Boolean(parsed && Array.isArray(parsed.tasks)), 'T2.state.valid', 'hub state.json remains valid after crash failover', {tasks: parsed && parsed.tasks.length});
    const maze = await getJson(hub.base + '/api/maze/ffa/state');
    check(maze.status === 200 && maze.json && maze.json.totals && maze.json.totals.matches > 0, 'T2.leaderboard', 'failover match is visible in maze-ffa leaderboard state', {status: maze.status, matches: maze.json && maze.json.totals && maze.json.totals.matches});
  } finally {
    await stopWorker(wa, true);
    await stopWorker(wb, true);
    out.workerA = wa && wa.proc.logs();
    out.workerB = wb && wb.proc.logs();
    out.hubLog = hub.proc.logs();
    await stopHub(hub);
  }
  return out;
}

async function T3() {
  const hub = await startHub('t3-hub', {queueTarget: 16});
  const out = {};
  let worker = null;
  let worker2 = null;
  let hub2 = null;
  try {
    await configureScheduler(hub, {targetQueue: 16, enabledTracks: TRACKS, pumpNow: true});
    worker = await startWorker('t3-worker', hub, 't3-worker', {concurrency: 5});
    await waitWorkerOnline(worker);
    const leased = await waitFor('at least two tasks leased before hub crash', async () => {
      if (!fs.existsSync(hub.stateFile)) return null;
      const st = hubState(hub);
      const rows = st.tasks.filter((t) => t.status === 'leased');
      return rows.length >= 2 ? rows : null;
    }, {timeoutMs: 15000, intervalMs: 30});
    out.leasedBeforeCrash = leased.map((t) => t.id);
    await stopHub(hub);

    const withOutbox = await waitFor('worker finishes inflight work into outbox after hub crash', async () => {
      const entries = outboxEntries(worker.outboxDir);
      return entries.length ? entries : null;
    }, {timeoutMs: 25000, intervalMs: 150});
    out.outboxBeforeRestart = withOutbox.map((x) => ({name: x.name, taskId: x.record.taskId, ok: x.record.payload && x.record.payload.ok, hasMeta: Boolean(x.record.payload && x.record.payload.taskMeta), replayed: x.record.payload && x.record.payload.replayed}));
    check(withOutbox.every((x) => x.record.payload && x.record.payload.taskMeta && x.record.payload.replayed === true), 'T3.outbox.schema', 'spooled results contain taskMeta and replayed:true', out.outboxBeforeRestart);
    const standby = await waitFor('worker enters STANDBY while hub is down', async () => {
      const st = await workerState(worker).catch(() => null);
      return st && st.state === 'STANDBY' ? st : null;
    }, {timeoutMs: 30000, intervalMs: 250});
    check(standby.state === 'STANDBY', 'T3.standby', 'worker transitions to STANDBY during hub outage', {state: standby.state, hub: standby.hub});

    const beforeIds = withOutbox.map((x) => x.record.taskId);
    const payloadCopies = new Map(withOutbox.map((x) => [x.record.taskId, x.record.payload]));
    const settledBefore = fs.existsSync(hub.settledFile) ? readJson(hub.settledFile) : {};
    out.settledBeforeRestart = beforeIds.filter((id) => settledBefore[id]);
    out.unsettledBeforeRestart = beforeIds.filter((id) => !settledBefore[id]);
    check(out.unsettledBeforeRestart.length > 0, 'T3.outbox.hasUnflushedSpool', 'at least one spooled task still needs replay after restart; already-settled rows are crash-boundary duplicate uploads', {settledBeforeRestart: out.settledBeforeRestart, unsettledBeforeRestart: out.unsettledBeforeRestart});

    await stopWorker(worker, true);
    worker = null;
    const staleTmp = path.join(tempRoot, 't3-worker', 'outbox', 'orphan.json.tmp-stale');
    fs.writeFileSync(staleTmp, '{partial');
    const oldTime = new Date(Date.now() - 6 * 60 * 1000);
    fs.utimesSync(staleTmp, oldTime, oldTime);
    const configFile = path.join(tempRoot, 't3-worker', 'config.json');
    worker2 = await startWorker('t3-worker-restart', hub, 't3-worker', {configFile});
    await sleep(2500);
    check(!fs.existsSync(staleTmp), 'T3.outbox.staleTmpCleanup', 'worker startup/listing removes stale .tmp-* outbox files older than five minutes', {staleTmp: path.basename(staleTmp)});
    const entriesAfterRestart = outboxEntries(path.join(tempRoot, 't3-worker', 'outbox'));
    const restartIds = entriesAfterRestart.map((x) => x.record.taskId);
    const missingAfterWorkerRestart = beforeIds.filter((id) => !restartIds.includes(id));
    check(missingAfterWorkerRestart.length === 0, 'T3.outbox.survivesWorkerRestart', 'outbox files survive worker restart while hub is still down', {before: withOutbox.length, after: entriesAfterRestart.length, missing: missingAfterWorkerRestart});

    // Restart the hub on the exact same port with the exact same persistent
    // ARENA_STORE/NODE_STATE_DIR. This is the realistic outage-recovery case.
    hub2 = await startHub('t3-hub-restarted', {queueTarget: 16, port: hub.port, dir: hub.dir});

    await waitFor('worker reconnects and flushes outbox', async () => {
      const entries = outboxEntries(path.join(tempRoot, 't3-worker', 'outbox'));
      return entries.length === 0 ? true : null;
    }, {timeoutMs: 60000, intervalMs: 400});
    check(true, 'T3.flush.emptyOutbox', 'worker reconnects, enters flush path, and empties outbox', {flushed: beforeIds.length});
    const settledAfter = readJson(hub.settledFile);
    const expectedFlushIds = [...new Set([...beforeIds, ...restartIds])];
    const missing = expectedFlushIds.filter((id) => !settledAfter[id]);
    check(missing.length === 0, 'T3.flush.settled', 'every spooled taskId is now in settled.json', {missing, uploaded: expectedFlushIds.length});

    let duplicateProbe = null;
    const identity = readJson(path.join(tempRoot, 't3-worker', '.node-state.json'));
    const first = beforeIds[0];
    const payload = {...payloadCopies.get(first), nodeId: identity.nodeId, token: identity.token};
    const dup = await postJson(hub.base + '/api/nodes/result', payload, {timeoutMs: 20000});
    duplicateProbe = {status: dup.status, body: dup.json};
    check(dup.status === 200 && dup.json && dup.json.duplicate === true, 'T3.flush.idempotentDuplicate', 'replaying an already flushed payload returns duplicate:true', duplicateProbe);
    const batchDup = await postJson(hub.base + '/api/nodes/results/batch', {nodeId: identity.nodeId, token: identity.token, items: [payloadCopies.get(first)]}, {timeoutMs: 20000});
    const batchRow = batchDup.json && Array.isArray(batchDup.json.results) ? batchDup.json.results[0] : null;
    out.batchDuplicateProbe = {status: batchDup.status, row: batchRow};
    check(batchDup.status === 200 && batchRow && batchRow.duplicate === true, 'T3.batch.duplicateRow', 'results/batch returns per-row duplicate:true for an already settled taskMeta payload', out.batchDuplicateProbe);
    const ov = await overview(hub);
    out.recentAfterFlush = (ov.recent || []).filter((x) => beforeIds.includes(x.taskId)).map((x) => ({taskId: x.taskId, track: x.track, matchId: x.matchId}));
    check(out.recentAfterFlush.length > 0, 'T3.flush.leaderboardVisible', 'flushed matches are visible in hub recent-settlement overview', out.recentAfterFlush);
    out.duplicateProbe = duplicateProbe;
    out.hubRestartLog = hub2.proc.logs();
  } finally {
    await stopWorker(worker, true);
    await stopWorker(worker2, true);
    out.workerLog = worker && worker.proc.logs();
    out.workerRestartLog = worker2 && worker2.proc.logs();
    out.hubLog = hub.proc.logs();
    await stopHub(hub2);
    await stopHub(hub);
  }
  return out;
}

async function T4() {
  const hub = await startHub('t4-hub', {queueTarget: 6});
  const out = {};
  let worker = null;
  try {
    await configureScheduler(hub, {targetQueue: 6, enabledTracks: TRACKS, pumpNow: true});
    worker = await startWorker('t4-worker', hub, 't4-worker', {concurrency: 1});
    await waitWorkerOnline(worker);
    const controlProbe = await postJson(worker.api + '/api/control', {action: 'pause'});
    out.localControlProbe = {status: controlProbe.status, body: controlProbe.json || controlProbe.text.slice(0, 120)};
    check(controlProbe.status === 200 && controlProbe.json && controlProbe.json.ok === true, 'T4.localControl.endpoint', 'worker exposes a working POST /api/control local control endpoint', out.localControlProbe);
    await postJson(worker.api + '/api/control', {action: 'resume'});

    const ov0 = await overview(hub);
    const node = (ov0.nodes || []).find((n) => n.name === 't4-worker');
    assertOrThrow(node, 'worker node missing from overview');
    const nodeId = node.id;
    out.nodeId = nodeId;

    await postJson(hub.base + '/api/nodes/control', {nodeId, action: 'pause'});
    let st = await waitFor('hub pause reaches worker', async () => {
      const x = await workerState(worker);
      return x.control && x.control.remote && x.control.remote.desiredState === 'paused' ? x : null;
    }, {timeoutMs: 10000, intervalMs: 200});
    check(st.acceptingWork === false, 'T4.hub.pause', 'hub pause stops worker accepting work', {state: st.state, remote: st.control.remote, acceptingWork: st.acceptingWork});

    await postJson(hub.base + '/api/nodes/control', {nodeId, action: 'resume'});
    st = await waitFor('hub resume reaches worker', async () => {
      const x = await workerState(worker);
      return x.control && x.control.remote && x.control.remote.desiredState === 'running' ? x : null;
    }, {timeoutMs: 10000, intervalMs: 200});
    check(st.acceptingWork === true, 'T4.hub.resume', 'hub resume restores worker accepting work when local state is running', {state: st.state, acceptingWork: st.acceptingWork});

    await postJson(hub.base + '/api/nodes/control', {nodeId, action: 'drain'});
    st = await waitFor('hub drain reaches worker', async () => {
      const x = await workerState(worker);
      return x.control && x.control.remote && x.control.remote.desiredState === 'draining' ? x : null;
    }, {timeoutMs: 10000, intervalMs: 200});
    check(st.acceptingWork === false && st.state === 'DRAINING', 'T4.hub.drain', 'hub drain stops new leases but leaves inflight work to finish', {state: st.state, remote: st.control.remote, acceptingWork: st.acceptingWork});

    await postJson(hub.base + '/api/nodes/control', {nodeId, action: 'resume'});
    await waitFor('hub resume after drain', async () => {
      const x = await workerState(worker);
      return x.control && x.control.remote && x.control.remote.desiredState === 'running' ? x : null;
    }, {timeoutMs: 10000, intervalMs: 200});

    await postJson(hub.base + '/api/nodes/control', {nodeId, action: 'setConfig', concurrencyOverride: 0});
    st = await waitFor('concurrencyOverride 0 reaches worker', async () => {
      const x = await workerState(worker);
      return x.control && x.control.remote && x.control.remote.concurrencyOverride === 0 ? x : null;
    }, {timeoutMs: 10000, intervalMs: 200});
    check(st.pool && st.pool.desiredConcurrency === 0, 'T4.setConfig.concurrency0', 'hub concurrencyOverride=0 clamps worker pool to zero', {desired: st.pool && st.pool.desiredConcurrency, remote: st.control.remote});

    await postJson(hub.base + '/api/nodes/control', {nodeId, action: 'setConfig', concurrencyOverride: null, tracksOverride: ['duel-standard']});
    st = await waitFor('tracksOverride reaches worker', async () => {
      const x = await workerState(worker);
      return x.enabledTracks && x.enabledTracks.length === 1 && x.enabledTracks[0] === 'duel-standard' ? x : null;
    }, {timeoutMs: 10000, intervalMs: 200});
    check(true, 'T4.setConfig.tracksOne', 'hub tracksOverride can narrow worker to duel-standard', {enabledTracks: st.enabledTracks});

    await postJson(hub.base + '/api/nodes/control', {nodeId, action: 'setConfig', tracksOverride: []});
    st = await waitFor('empty tracksOverride reaches worker', async () => {
      const x = await workerState(worker);
      return x.control && x.control.remote && Array.isArray(x.control.remote.tracksOverride) && x.control.remote.tracksOverride.length === 0 ? x : null;
    }, {timeoutMs: 10000, intervalMs: 200});
    check(st.enabledTracks.length === 0, 'T4.setConfig.tracksEmpty', 'empty tracksOverride disables all tracks instead of re-enabling every track', {enabledTracks: st.enabledTracks, remote: st.control.remote});

    await postJson(hub.base + '/api/nodes/control', {nodeId, action: 'setConfig', tracksOverride: null});
    await postJson(worker.api + '/api/pause', {paused: true});
    await postJson(hub.base + '/api/nodes/control', {nodeId, action: 'resume'});
    await sleep(3600);
    st = await workerState(worker);
    check(st.localState === 'paused' && st.acceptingWork === false, 'T4.localPause.precedence', 'hub resume does not override local PAUSED', {localState: st.localState, acceptingWork: st.acceptingWork, remote: st.control.remote});

    await postJson(worker.api + '/api/resume', {});
    await postJson(worker.api + '/api/stop', {active: true});
    await postJson(hub.base + '/api/nodes/control', {nodeId, action: 'resume'});
    await sleep(3600);
    st = await workerState(worker);
    check(st.localState === 'stopped' && st.acceptingWork === false, 'T4.localStop.precedence', 'hub resume does not override local STOPPED', {localState: st.localState, acceptingWork: st.acceptingWork, remote: st.control.remote});
    await postJson(worker.api + '/api/stop', {active: false});

    const rm = await postJson(hub.base + '/api/nodes/control', {nodeId, action: 'remove'});
    check(rm.status === 200 && rm.json && rm.json.ok && rm.json.removed === true, 'T4.remove.api', 'hub remove endpoint removes node registration', {status: rm.status, body: rm.json && {removed: rm.json.removed}});
    await sleep(4200);
    const ovAfterRemove = await overview(hub);
    const rejoined = (ovAfterRemove.nodes || []).find((n) => n.name === 't4-worker');
    out.rejoinAfterRemove = rejoined ? {id: rejoined.id, status: rejoined.status} : null;
    check(!rejoined, 'T4.remove.staysRemoved', 'a live worker does not silently rejoin after explicit hub remove', out.rejoinAfterRemove);
    st = await waitFor('revoked tombstone reaches worker', async () => {
      const x = await workerState(worker).catch(() => null);
      return x && x.control && x.control.revoked === true ? x : null;
    }, {timeoutMs: 10000, intervalMs: 250});
    check(st.state === 'STOPPED' && st.acceptingWork === false, 'T4.remove.workerStopped', 'revoked worker enters STOPPED and stops automatic rejoin', {state: st.state, localState: st.localState, revoked: st.control.revoked});
    await postJson(worker.api + '/api/control', {action: 'reconnect'});
    const rejoinedIntentional = await waitFor('manual reconnect joins with a fresh identity', async () => {
      const ov = await overview(hub);
      const n = (ov.nodes || []).find((x) => x.name === 't4-worker');
      return n && n.id !== nodeId ? n : null;
    }, {timeoutMs: 12000, intervalMs: 300});
    check(Boolean(rejoinedIntentional), 'T4.remove.manualReconnectNewIdentity', 'manual local reconnect clears revoked identity and intentionally rejoins with a fresh nodeId', {oldNodeId: nodeId, newNodeId: rejoinedIntentional.id});
  } finally {
    await stopWorker(worker, true);
    out.workerLog = worker && worker.proc.logs();
    out.hubLog = hub.proc.logs();
    await stopHub(hub);
  }
  return out;
}

async function T5() {
  const hub = await startHub('t5-hub', {queueTarget: 24});
  const out = {};
  const workers = [];
  try {
    await configureScheduler(hub, {targetQueue: 24, enabledTracks: TRACKS, pumpNow: true});
    const zips = [
      {zip: path.join(ROOT, 'artifacts', 'CricketNode_Portable.zip'), label: 'portable'},
      {zip: path.join(ROOT, 'artifacts', 'fleet', 'CricketNode_i7-12700h.zip'), label: 'i7'},
    ];
    for (const row of zips) {
      row.dir = path.join(tempRoot, 'zip-' + row.label);
      await extractZip(row.zip, row.dir);
      const cfgFile = path.join(row.dir, 'config.json');
      const cfg = readJson(cfgFile);
      cfg.coordinator = hub.base;
      cfg.secret = '';
      cfg.resourceMode = 'fixed';
      cfg.mode = 'fixed';
      cfg.maxConcurrency = 2;
      cfg.uiPort = 0;
      writeJsonAtomic(cfgFile, cfg);
      row.config = cfg;
      const sh = fs.readFileSync(path.join(row.dir, 'start-headless.sh'));
      row.startHeadlessCRLF = sh.includes(Buffer.from('\r\n'));
      const ps1 = fs.readFileSync(path.join(row.dir, 'tray_launcher.ps1'));
      row.ps1HasUtf8Bom = ps1.length >= 3 && ps1[0] === 0xef && ps1[1] === 0xbb && ps1[2] === 0xbf;
      check(!row.startHeadlessCRLF, 'T5.' + row.label + '.linuxLineEndings', 'start-headless.sh inside portable ZIP uses LF, not CRLF', {crlf: row.startHeadlessCRLF});
      check(row.ps1HasUtf8Bom, 'T5.' + row.label + '.ps1Bom', 'tray_launcher.ps1 inside portable ZIP has UTF-8 BOM for PowerShell 5.1 Chinese strings', {bom: row.ps1HasUtf8Bom});
      const proc = new Proc('t5-' + row.label, process.execPath, [path.join(row.dir, 'agent.mjs'), '--headless', '--ui-port', '0'], {cwd: row.dir});
      workers.push({...row, proc});
    }

    const ov = await waitFor('both unpacked portable workers register and complete work', async () => {
      const cur = await overview(hub);
      const portable = (cur.nodes || []).find((n) => n.name === 'portable-node');
      const i7 = (cur.nodes || []).find((n) => n.name === 'i7-12700h-laptop');
      return portable && i7 && (portable.tasksDone > 0 || portable.tasksFailed > 0) && (i7.tasksDone > 0 || i7.tasksFailed > 0) ? cur : null;
    }, {timeoutMs: 90000, intervalMs: 500});
    out.nodes = (ov.nodes || []).filter((n) => ['portable-node', 'i7-12700h-laptop'].includes(n.name)).map((n) => ({name: n.name, tasksDone: n.tasksDone, tasksFailed: n.tasksFailed, status: n.status}));
    for (const row of workers) {
      const logs = row.proc.logs();
      row.logTail = logs;
      const missingFile = /Cannot find module|ENOENT|Missing agent|engines-manifest|无法找到|系统找不到/i.test(logs.stdout + '\n' + logs.stderr);
      check(!missingFile, 'T5.' + row.label + '.noMissingFiles', row.label + ' unpacked ZIP runs headless without missing-file/parent-import errors', {exit: logs.exit, stderr: logs.stderr.slice(-500)});
    }
    const doneCount = out.nodes.reduce((n, x) => n + (x.tasksDone || 0), 0);
    check(doneCount >= 2, 'T5.realMatchesUpload', 'both out-of-repo portable nodes execute and upload real matches', out.nodes);
  } finally {
    for (const w of workers) await w.proc.stop({force: true}).catch(() => {});
    out.workerZips = workers.map((w) => ({label: w.label, dir: w.dir, logTail: w.proc.logs()}));
    out.hubLog = hub.proc.logs();
    await stopHub(hub);
  }
  return out;
}

async function T6() {
  const out = {};
  let direct = null;
  let control = null;
  const startStandalone = async (label) => {
    const dir = path.join(tempRoot, label);
    fs.mkdirSync(dir, {recursive: true});
    const uiPort = await freePort();
    const configFile = path.join(dir, 'config.json');
    writeJsonAtomic(configFile, {
      coordinator: 'http://127.0.0.1:9',
      name: label,
      preset: 'i3-9100t',
      uiPort,
      stateFile: path.join(dir, '.node-state.json'),
      queueFile: path.join(dir, '.node-queue.json'),
      logFile: path.join(dir, 'node.log'),
      outboxDir: path.join(dir, 'outbox'),
    });
    const proc = new Proc(label, process.execPath, [path.join(ROOT, 'node-kit', 'agent.mjs'), '--ui', '--ui-port', String(uiPort), '--config', configFile], {cwd: path.join(ROOT, 'node-kit')});
    const api = 'http://127.0.0.1:' + uiPort;
    const firstState = await waitFor(label + ' local HUD state', async () => {
      const r = await getJson(api + '/api/state', {timeoutMs: 1000}).catch(() => null);
      return r && r.status === 200 ? r.json : null;
    }, {timeoutMs: 10000, intervalMs: 120});
    return {label, dir, uiPort, api, configFile, proc, firstState};
  };
  const stateOf = async (worker) => {
    const r = await getJson(worker.api + '/api/state', {timeoutMs: 1500});
    assertOrThrow(r.status === 200, 'standalone worker state HTTP ' + r.status);
    return r.json;
  };
  const exitedCleanly = async (worker) => {
    await waitFor(worker.label + ' clean process exit', async () => worker.proc.exit || null, {timeoutMs: 5000, intervalMs: 100, quiet: true});
    return worker.proc.exit;
  };

  try {
    direct = await startStandalone('t6-direct-shutdown');
    let st = direct.firstState;
    out.initialPreset = {preset: st.governor.preset, maxConcurrency: st.governor.maxConcurrency};
    check(st.governor.preset === 'i3-9100t' && st.governor.maxConcurrency === 3, 'T6.preset.initialI3', 'standalone i3-9100t node starts with maxConcurrency 3', out.initialPreset);
    check(st.presets && st.presets['i7-12700h'] && st.presets['i7-12700h'].maxConcurrency === 14 && st.presets['i7-12700h'].targetCpuHigh === 88 && st.presets['i7-12500h'] && st.presets['i7-12500h'].maxConcurrency === 10 && st.presets['i3-9100t'].maxConcurrency === 3, 'T6.preset.stateMap', '/api/state exposes canonical MACHINE_PRESETS-derived preset map', {presets: Object.keys(st.presets || {}), i7: st.presets && st.presets['i7-12700h'], legacyI7: st.presets && st.presets['i7-12500h']});

    let resp = await postJson(direct.api + '/api/governor', {preset: 'i7-12700h', applyPresetOnly: true});
    st = await stateOf(direct);
    let cfg = readJson(direct.configFile);
    out.i7_12700HotApply = {
      status: resp.status,
      governor: {preset: st.governor.preset, maxConcurrency: st.governor.maxConcurrency, yieldConcurrency: st.governor.yieldConcurrency, priority: st.governor.priority, targetCpuHigh: st.governor.thresholds.targetCpuHigh, targetCpuLow: st.governor.thresholds.targetCpuLow},
      config: {preset: cfg.preset, maxConcurrency: cfg.maxConcurrency, yieldConcurrency: cfg.yieldConcurrency, priority: cfg.priority, targetCpuHigh: cfg.targetCpuHigh, targetCpuLow: cfg.targetCpuLow},
    };
    check(resp.status === 200 && st.governor.maxConcurrency === 14 && st.governor.yieldConcurrency === 0 && st.governor.priority === 'low' && st.governor.thresholds.targetCpuHigh === 88 && st.governor.thresholds.targetCpuLow === 72 && cfg.maxConcurrency === 14 && cfg.targetCpuHigh === 88 && cfg.targetCpuLow === 72, 'T6.preset.hotI7_12700', 'hot switch to i7-12700h applies the 14-slot high-utilization preset', out.i7_12700HotApply);

    resp = await postJson(direct.api + '/api/governor', {preset: 'i7-12500h', applyPresetOnly: true});
    st = await stateOf(direct);
    cfg = readJson(direct.configFile);
    out.i7HotApply = {
      status: resp.status,
      applyPresetOnly: resp.json && resp.json.applyPresetOnly,
      governor: {
        preset: st.governor.preset,
        maxConcurrency: st.governor.maxConcurrency,
        yieldConcurrency: st.governor.yieldConcurrency,
        priority: st.governor.priority,
        foreignHighPct: st.governor.thresholds.foreignHighPct,
        foreignSeverePct: st.governor.thresholds.foreignSeverePct,
        foreignResumePct: st.governor.thresholds.foreignResumePct,
      },
      config: {
        preset: cfg.preset,
        maxConcurrency: cfg.maxConcurrency,
        yieldConcurrency: cfg.yieldConcurrency,
        priority: cfg.priority,
        foreignHighPct: cfg.foreignHighPct,
        foreignSeverePct: cfg.foreignSeverePct,
        foreignResumePct: cfg.foreignResumePct,
      },
    };
    check(resp.status === 200 && st.governor.maxConcurrency === 10 && st.governor.yieldConcurrency === 0 && st.governor.priority === 'low' && st.governor.thresholds.foreignHighPct === 25 && st.governor.thresholds.targetCpuHigh === 86 && st.governor.thresholds.targetCpuLow === 72, 'T6.preset.hotI7Memory', 'hot switch to i7-12500h applies exact in-memory preset parameters', out.i7HotApply);
    check(cfg.maxConcurrency === 10 && cfg.yieldConcurrency === 0 && cfg.priority === 'low' && cfg.foreignHighPct === 25 && cfg.foreignSeverePct === 45 && cfg.foreignResumePct === 15 && cfg.targetCpuHigh === 86 && cfg.targetCpuLow === 72, 'T6.preset.hotI7Persisted', 'hot switch to i7-12500h persists exact parameters to config.json', out.i7HotApply.config);

    resp = await postJson(direct.api + '/api/governor', {preset: 'i3-9100t', applyPresetOnly: true});
    st = await stateOf(direct);
    cfg = readJson(direct.configFile);
    out.i3HotApply = {status: resp.status, memory: {preset: st.governor.preset, maxConcurrency: st.governor.maxConcurrency}, config: {preset: cfg.preset, maxConcurrency: cfg.maxConcurrency}};
    check(st.governor.preset === 'i3-9100t' && st.governor.maxConcurrency === 3 && cfg.maxConcurrency === 3, 'T6.preset.hotI3RoundTrip', 'hot switch back to i3-9100t restores maxConcurrency 3 in memory and config.json', out.i3HotApply);

    await postJson(direct.api + '/api/stop', {active: true});
    const latchRows = [];
    for (const row of [
      ['pause', '/api/pause', {paused: true}],
      ['resume', '/api/resume', {}],
    ]) {
      await postJson(direct.api + row[1], row[2]);
      const cur = await stateOf(direct);
      latchRows.push({action: row[0], localState: cur.localState, preservedStopped: cur.control && cur.control.localState});
    }
    out.stoppedLatch = latchRows;
    check(latchRows.every((x) => x.localState === 'stopped'), 'T6.stoppedLatch.pauseResumeNoop', 'setPaused(true/false) is a no-op while emergency STOPPED is latched', latchRows);
    await postJson(direct.api + '/api/stop', {active: false});
    st = await stateOf(direct);
    check(st.localState === 'running', 'T6.stoppedLatch.explicitClear', 'explicit /api/stop active:false clears the emergency STOPPED latch', {localState: st.localState});

    const shutdown = await postJson(direct.api + '/api/shutdown', {});
    out.directShutdown = {status: shutdown.status, body: shutdown.json};
    check(shutdown.status === 200 && shutdown.json && shutdown.json.ok === true && shutdown.json.shuttingDown === true, 'T6.shutdown.endpointResponse', 'POST /api/shutdown immediately returns ok/shuttingDown', out.directShutdown);
    const directExit = await exitedCleanly(direct);
    out.directShutdown.exit = directExit;
    check(directExit && directExit.code === 0, 'T6.shutdown.cleanExit', 'POST /api/shutdown closes HUD/pool and exits process with code 0 within 5s', directExit);

    control = await startStandalone('t6-control-shutdown');
    const controlShutdown = await postJson(control.api + '/api/control', {action: 'shutdown'});
    out.controlShutdown = {status: controlShutdown.status, body: controlShutdown.json};
    check(controlShutdown.status === 200 && controlShutdown.json && controlShutdown.json.ok === true && controlShutdown.json.shuttingDown === true, 'T6.shutdown.controlActionResponse', 'POST /api/control action:shutdown immediately returns ok/shuttingDown', out.controlShutdown);
    const controlExit = await exitedCleanly(control);
    out.controlShutdown.exit = controlExit;
    check(controlExit && controlExit.code === 0, 'T6.shutdown.controlCleanExit', 'action:shutdown closes HUD/pool and exits process with code 0 within 5s', controlExit);
  } finally {
    await stopWorker(direct, true);
    await stopWorker(control, true);
    out.directLog = direct && direct.proc.logs();
    out.controlLog = control && control.proc.logs();
  }
  return out;
}

async function T7() {
  const hub = await startRefillProbeHub('t7-refill-hub', {slots: 4, taskCount: 12});
  const out = {};
  let worker = null;
  try {
    worker = await startWorker('t7-worker', hub, 't7-worker', {concurrency: 4, tracks: ['duel-standard']});
    await waitWorkerOnline(worker);
    const rows = await waitFor('eight fast duel results through event-driven refill', async () => {
      if (hub.completions.size < 8) return null;
      return [...hub.completions.entries()].map(([taskId, at]) => ({taskId, at})).sort((a, b) => a.at - b.at);
    }, {timeoutMs: 10000, intervalMs: 20});
    const firstAt = rows[0].at;
    const eighthAt = rows[7].at;
    const refillWindowMs = eighthAt - firstAt;
    const heartbeatTimes = hub.heartbeats.map((x) => x.at);
    const heartbeatGaps = heartbeatTimes.slice(1).map((at, i) => at - heartbeatTimes[i]);
    out.throughput = {
      completions: hub.completions.size,
      firstAt,
      eighthAt,
      refillWindowMs,
      heartbeatCount: heartbeatTimes.length,
      heartbeatGaps,
      assignments: hub.assignments.slice(0, 12),
    };
    check(hub.completions.size >= 8 && refillWindowMs < 2500, 'T7.refill.throughput', '4-slot worker completes at least 8 fast duel tasks in under 2.5 seconds', out.throughput);
    check(heartbeatTimes.length >= 2 && heartbeatGaps.every((gap) => gap < 3000), 'T7.refill.noIdleHeartbeatGap', 'continuous fast work never waits for the old 3000ms heartbeat gap', {heartbeatCount: heartbeatTimes.length, heartbeatGaps});
    check(heartbeatGaps.every((gap) => gap >= 60), 'T7.refill.debounced', 'event-driven refills remain debounced instead of flooding the hub', {heartbeatGaps});
  } finally {
    await stopWorker(worker, true);
    out.workerLog = worker && worker.proc.logs();
    await hub.close();
  }
  return out;
}

async function T8() {
  const hub = await startHub('t8-hub', {queueTarget: 2});
  const out = {};
  let worker = null;
  try {
    await configureScheduler(hub, {targetQueue: 2, enabledTracks: ['maze-ffa'], pumpNow: true});
    const initial = hubState(hub);
    initial.tasks = initial.tasks.filter((t) => t.status !== 'queued');
    writeJsonAtomic(hub.stateFile, initial);
    await postJson(hub.base + '/api/nodes/scheduler', {pumpNow: true});
    worker = await startWorker('t8-worker', hub, 't8-worker', {concurrency: 4, tracks: ['maze-ffa']});
    await waitWorkerOnline(worker);
    const snapshot = await waitFor('dynamic central queue buffer covers two times online slots', async () => {
      const st = hubState(hub);
      const rows = st.tasks.filter((t) => t.status === 'queued' || t.status === 'leased');
      const brief = {
        queued: rows.filter((t) => t.status === 'queued').length,
        leased: rows.filter((t) => t.status === 'leased').length,
        total: rows.length,
      };
      return brief.leased >= 4 && brief.queued >= 4 ? brief : null;
    }, {timeoutMs: 8000, intervalMs: 50});
    out.buffer = snapshot;
    check(snapshot.leased >= 4 && snapshot.queued >= 4, 'T8.queue.dynamicBuffer', 'targetQueue=2 expands to at least 2x the four online effective slots instead of starving fast workers', snapshot);
  } finally {
    await stopWorker(worker, true);
    out.workerLog = worker && worker.proc.logs();
    out.hubLog = hub.proc.logs();
    await stopHub(hub);
  }
  return out;
}


async function T9() {
  const dir = path.join(tempRoot, 't9-hub');
  const nodeStateDir = path.join(dir, 'nodes-state');
  fs.mkdirSync(nodeStateDir, {recursive: true});
  const stateFile = path.join(nodeStateDir, 'state.json');
  const heavyCode = 'x'.repeat(48 * 1024);
  const tasks = [];
  for (let i = 0; i < 60; i++) {
    const seatIds = ['regression-a-' + i, 'regression-b-' + i];
    const hashes = seatIds.map((x, j) => (String(i * 2 + j + 1).padStart(64, '0')).slice(-64));
    const sources = seatIds.map((id, j) => ({id, name: id, api: 'native', sha256: hashes[j], bytes: heavyCode.length, code: heavyCode}));
    tasks.push({
      id: 't9-heavy-' + i,
      track: 'duel-standard', game: 'generals', mode: 'standard', seed: 20000 + i,
      maxTurns: 1200, seatIds, seatNames: seatIds, sourceHashes: hashes, anchorId: seatIds[0], rotation: 0,
      sources,
      status: 'done', attempts: 1, createdAt: Date.now() - 600000 + i, leasedAt: Date.now() - 590000 + i,
      finishedAt: Date.now() - 580000 + i, nodeId: 'n-t9', matchId: 't9match' + String(i).padStart(8, '0'),
      result: {result: 'regression fixture', turns: 10, elapsedMs: 1}, leasedTo: null, leaseUntil: null,
    });
  }
  writeJsonAtomic(stateFile, {
    version: 2, nodes: {}, tasks, results: {}, revoked: {},
    scheduler: {enabled: true, targetQueue: 0},
    counter: {seq: tasks.length, track: 0, duelSeed: 0, ffaSeed: 0, duelPair: {}, ffaRotation: 0, seeds: {}, rotations: {}, pairFlip: {}},
  });
  const originalBytes = fs.statSync(stateFile).size;

  const hub = await startHub('t9-hub', {queueTarget: 0, dir});
  const out = {originalBytes};
  try {
    const slimRaw = await waitFor('migrated state.json is rewritten without sources', async () => {
      if (!fs.existsSync(stateFile)) return null;
      const raw = fs.readFileSync(stateFile, 'utf8');
      return raw.includes('"sources":') ? null : raw;
    }, {timeoutMs: 8000, intervalMs: 100});
    const slimBytes = Buffer.byteLength(slimRaw, 'utf8');
    const parsed = JSON.parse(slimRaw);
    out.slim = {
      bytes: slimBytes,
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks.length : -1,
      explicitSourceFields: (parsed.tasks || []).filter((t) => Object.prototype.hasOwnProperty.call(t, 'sources')).length,
      reductionX: Math.round((originalBytes / Math.max(1, slimBytes)) * 10) / 10,
    };
    check(out.slim.tasks === 60 && out.slim.explicitSourceFields === 0, 'T9.state.noSources', '60 settled legacy tasks migrate with zero persisted sources fields', out.slim);
    check(slimBytes < 200 * 1024, 'T9.state.under200k', 'state.json with 60 settled tasks stays below 200 KiB', out.slim);
    check(!slimRaw.includes('\n  "tasks"'), 'T9.state.compactJson', 'state.json is compact JSON rather than pretty-printed', {bytes: slimBytes});

    const zr = await fetch(hub.base + '/_cluster/download/CricketNode_i7-12700h.zip');
    const zip = Buffer.from(await zr.arrayBuffer());
    out.zip = {status: zr.status, bytes: zip.length, magic: zip.subarray(0, 4).toString('hex'), contentType: zr.headers.get('content-type')};
    check(zr.status === 200 && zip.length > 100000 && zip.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])), 'T9.download.zipBytes', 'fleet ZIP endpoint streams valid ZIP bytes', out.zip);

    const pr = await fetch(hub.base + '/_cluster/update.ps1?preset=i7-12700h');
    const script = await pr.text();
    out.updater = {
      status: pr.status,
      bytes: Buffer.byteLength(script, 'utf8'),
      hasOrigin: script.includes('http://127.0.0.1:' + hub.port),
      hasProxyBypass: script.includes('$request.Proxy = $null'),
      hasShutdown: script.includes('127.0.0.1:18810/api/shutdown') && script.includes('tray_launcher'),
      hasKeepConfig: script.includes('param([switch]$KeepConfig)') && script.includes('if ($KeepConfig -and $oldConfigBackup)'),
      preservesOutbox: script.includes('outbox') && script.includes('.node-state.json'),
      startsUi: script.includes('start_node_ui.bat'),
    };
    check(pr.status === 200 && out.updater.hasOrigin && out.updater.hasProxyBypass && out.updater.hasShutdown && out.updater.hasKeepConfig && out.updater.preservesOutbox && out.updater.startsUi, 'T9.updater.content', 'PowerShell updater is host-aware, proxy-safe, shutdown-aware, config-aware, state-preserving, and self-starting', out.updater);
    if (process.platform === 'win32') {
      const psFile = path.join(tempRoot, 't9-update.ps1');
      fs.writeFileSync(psFile, script, 'utf8');
      const quoted = psFile.replace(/'/g, "''");
      const command = "$errs=$null; [void][System.Management.Automation.PSParser]::Tokenize([System.IO.File]::ReadAllText('" + quoted + "'), [ref]$errs); if ($errs.Count) { exit 1 }";
      let parseOk = false;
      let parseError = '';
      try { await execFileP('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {timeout: 10000}); parseOk = true; }
      catch (error) { parseError = String((error && error.message) || error).slice(0, 500); }
      check(parseOk, 'T9.updater.parse', 'PowerShell parser accepts updater script with zero syntax errors', {parseError});
    }
  } finally {
    out.hubLog = hub.proc.logs();
    await stopHub(hub);
  }
  return out;
}

async function main() {
  console.log('cricket distributed-nodes torture test');
  console.log('tempRoot=' + tempRoot);
  if (selected('T0')) await runTest('T0', T0);
  if (selected('T1')) await runTest('T1', T1);
  if (selected('T2')) await runTest('T2', T2);
  if (selected('T3')) await runTest('T3', T3);
  if (selected('T4')) await runTest('T4', T4);
  if (selected('T5')) await runTest('T5', T5);
  if (selected('T6')) await runTest('T6', T6);
  if (selected('T7')) await runTest('T7', T7);
  if (selected('T8')) await runTest('T8', T8);
  if (selected('T9')) await runTest('T9', T9);

  evidence.finishedAt = nowIso();
  evidence.passCount = checks.filter((x) => x.ok).length;
  evidence.failCount = failures.length;
  evidence.failures = failures.map((x) => ({id: x.id, message: x.message, details: x.details}));
  evidence.checks = checks;
  console.log('\n=== TORTURE SUMMARY ===');
  console.log(JSON.stringify({pass: evidence.passCount, fail: evidence.failCount, failures: evidence.failures, tests: Object.fromEntries(Object.entries(evidence.tests).map(([k, v]) => [k, {ok: v.ok, elapsedMs: v.elapsedMs, error: v.error}]))}, null, 2));
  await cleanup();
  process.exitCode = failures.length ? 1 : 0;
}
main().catch(async (error) => {
  console.error('fatal test harness error:', error && error.stack || error);
  await cleanup();
  process.exitCode = 2;
});
