#!/usr/bin/env node
// Isolated season-1 distributed E2E verification.
//
// This harness never touches artifacts/arena: it creates a temporary store and
// node-state directory, injects a deterministic coverage matrix of real tasks,
// starts the normal central hub plus the real node-kit worker, then checks the
// recorded matches and public leaderboard endpoints.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const seasonRoster = require('./season-roster.cjs');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TRACKS = ['duel-standard', 'duel-supply', 'ffa', 'tank-brawl', 'maze-duel', 'maze-ffa'];
const MINIMAX_ID = 'minimax-m78-max';
const IDS = ['gemini-4-hydrogen-xhigh', 'swe-2.1-max', 'swe-2-max', 'deepseek-v4.1-flash-1017', 'grok-4.7-xhigh', 'swe-2-flash-max', MINIMAX_ID];
const NAMES = new Map(IDS.map((id) => [id, seasonRoster.sourcesForTrack('ffa').find((x) => x.id === id)?.name || id]));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function getJson(url, timeoutMs = 5000) {
  const res = await fetch(url, {signal: AbortSignal.timeout(timeoutMs)});
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return {status: res.status, ok: res.ok, json, text};
}
async function waitFor(label, fn, timeoutMs = 30000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; } catch (error) { lastError = error; }
    await sleep(intervalMs);
  }
  throw new Error('等待超时：' + label + (lastError ? '；' + lastError.message : ''));
}
class Proc {
  constructor(name, argv, opts = {}) {
    this.name = name;
    this.stdout = '';
    this.stderr = '';
    this.exit = null;
    this.child = spawn(process.execPath, argv, {cwd: opts.cwd || ROOT, env: {...process.env, ...(opts.env || {})}, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true});
    this.child.stdout.on('data', (x) => { this.stdout += String(x); this.stdout = this.stdout.slice(-20000); });
    this.child.stderr.on('data', (x) => { this.stderr += String(x); this.stderr = this.stderr.slice(-20000); });
    this.child.once('exit', (code, signal) => { this.exit = {code, signal}; });
  }
  async stop() {
    if (this.exit) return;
    try { this.child.kill('SIGTERM'); } catch {}
    const deadline = Date.now() + 2500;
    while (!this.exit && Date.now() < deadline) await sleep(50);
    if (!this.exit) {
      if (process.platform === 'win32') spawn('taskkill.exe', ['/T', '/F', '/PID', String(this.child.pid)], {stdio: 'ignore'});
      else try { this.child.kill('SIGKILL'); } catch {}
    }
    await sleep(150);
  }
  logs() { return {stdout: this.stdout.slice(-3000), stderr: this.stderr.slice(-3000), exit: this.exit}; }
}

function apiFor(track) {
  if (track === 'ffa') return 'modern';
  if (track === 'tank-brawl') return 'tank';
  if (track.startsWith('maze')) return 'maze';
  return 'native';
}
function sourceFor(track, id) {
  const row = seasonRoster.sourcesForTrack(track).find((x) => x.id === id);
  if (!row) throw new Error('missing season source: ' + track + ' / ' + id);
  return {id: row.id, name: row.name, api: apiFor(track), sha256: row.sha256, bytes: row.bytes, code: row.code};
}
function lineup(indexes) { return indexes.map((i) => IDS[i]); }
function pairs() { return [[0, 1], [2, 3], [4, 5], [6, 0]].map(lineup); }
function quads() { return [[0, 1, 2, 3], [4, 5, 6, 0]].map(lineup); }
function taskSpec(track, lineup, ordinal) {
  const mode = track === 'duel-supply' ? 'supply' : track === 'maze-ffa' ? 'ffa' : track === 'maze-duel' ? 'duel' : track === 'ffa' ? 'ffa' : track === 'tank-brawl' ? 'brawl' : 'standard';
  const game = track.startsWith('maze') ? 'maze' : track === 'tank-brawl' ? 'tanks' : 'generals';
  const seed = track.startsWith('maze') ? 'season1-' + track + '-' + ordinal : track === 'ffa' ? 311 + ordinal : track === 'tank-brawl' ? 701 + ordinal : 14000 + ordinal + (track === 'duel-supply' ? 100 : 0);
  const sources = lineup.map((id) => sourceFor(track, id));
  const task = {
    id: 'verify-' + track + '-' + ordinal,
    track, game, mode, seed,
    maxTurns: track.startsWith('maze') ? undefined : track.startsWith('duel') ? 1200 : 600,
    rounds: track.startsWith('maze') ? 7 : undefined,
    rotation: 0,
    seatIds: lineup,
    seatNames: sources.map((x) => x.name),
    anchorId: lineup[0],
    sources,
    status: 'queued', attempts: 0, createdAt: Date.now(), leaseUntil: null, leasedTo: null,
  };
  task.taskMeta = {
    taskId: task.id, track, game, mode, seed,
    maxTurns: task.maxTurns, rounds: task.rounds, rotation: 0,
    seats: [...lineup], seatNames: task.seatNames, sourceHashes: sources.map((x) => x.sha256),
  };
  return task;
}
function buildTasks() {
  const out = [];
  for (const track of ['duel-standard', 'duel-supply', 'maze-duel']) pairs().forEach((lineup, i) => out.push(taskSpec(track, lineup, i + 1)));
  for (const track of ['ffa', 'tank-brawl', 'maze-ffa']) quads().forEach((lineup, i) => out.push(taskSpec(track, lineup, i + 1)));
  return out;
}

async function main() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cricket-season1-e2e-'));
  const storeDir = path.join(tempRoot, 'arena-store');
  const nodeStateDir = path.join(tempRoot, 'nodes-state');
  fs.mkdirSync(storeDir, {recursive: true});
  fs.mkdirSync(nodeStateDir, {recursive: true});
  const tasks = buildTasks();
  const stateFile = path.join(nodeStateDir, 'state.json');
  writeJsonAtomic(stateFile, {
    version: 2, nodes: {}, tasks, results: {}, revoked: {},
    scheduler: {enabled: true, targetQueue: 0},
    counter: {seq: tasks.length, track: 0, duelSeed: 0, ffaSeed: 0, duelPair: {}, ffaRotation: 0, seeds: {}, rotations: {}, pairFlip: {}},
  });

  const hubPort = await freePort();
  const hub = new Proc('hub', [path.join(ROOT, 'tools', 'arena.cjs')], {env: {
    PORT: String(hubPort), HOST: '127.0.0.1', ARENA_STORE: storeDir, NODE_STATE_DIR: nodeStateDir,
    NODE_SKIP_PROBES: '1', MAZE_AUTOSEED: '0', NODE_QUEUE_TARGET: '0',
  }});
  const base = 'http://127.0.0.1:' + hubPort;
  const worker = {proc: null};
  try {
    await waitFor('hub', async () => (await getJson(base + '/api/nodes/overview', 1000)).ok, 15000);
    const workerDir = path.join(tempRoot, 'worker');
    fs.mkdirSync(workerDir, {recursive: true});
    const workerConfig = path.join(workerDir, 'config.json');
    writeJsonAtomic(workerConfig, {
      coordinator: base, name: 'season1-verify-worker', preset: 'auto', resourceMode: 'fixed', mode: 'fixed', priority: 'low',
      maxConcurrency: 4, minConcurrency: 0, yieldConcurrency: 0, tracks: TRACKS,
      uiPort: 0, stateFile: path.join(workerDir, '.node-state.json'), queueFile: path.join(workerDir, '.node-queue.json'),
      logFile: path.join(workerDir, 'node.log'), outboxDir: path.join(workerDir, 'outbox'),
    });
    worker.proc = new Proc('worker', [path.join(ROOT, 'node-kit', 'agent.mjs'), '--headless', '--ui-port', '0', '--config', workerConfig], {cwd: path.join(ROOT, 'node-kit')});

    const deadlineMs = Number(process.env.SEASON1_E2E_TIMEOUT_MS || 10 * 60 * 1000);
    const started = Date.now();
    let lastLine = '';
    await waitFor(tasks.length + ' verification matches', () => {
      const state = readJson(stateFile);
      const done = state.tasks.filter((t) => t.status === 'done').length;
      const failed = state.tasks.filter((t) => t.status === 'failed').length;
      const leased = state.tasks.filter((t) => t.status === 'leased').length;
      const line = 'done=' + done + ' leased=' + leased + ' failed=' + failed;
      if (line !== lastLine) { console.log('[verify] ' + line); lastLine = line; }
      return done + failed === tasks.length ? {done, failed} : null;
    }, deadlineMs, 1000);

    // MazeStore intentionally writes shortly after recordExternalMatch; give that
    // scheduled atomic write time to land before reading evidence files.
    await sleep(700);
    const state = readJson(stateFile);
    const failures = [];
    const failedTasks = state.tasks.filter((t) => t.status !== 'done');
    if (failedTasks.length) failures.push({kind: 'tasks', rows: failedTasks.map((t) => ({id: t.id, status: t.status, error: t.error}))});

    const endpoints = {
      'duel-standard': '/api/generals/standard/state',
      'duel-supply': '/api/generals/supply/state',
      ffa: '/api/generals/ffa/state',
      'tank-brawl': '/api/tanks/brawl/state',
      'maze-duel': '/api/maze/duel/state',
      'maze-ffa': '/api/maze/ffa/state',
    };
    const standings = {};
    for (const [track, endpoint] of Object.entries(endpoints)) {
      const r = await getJson(base + endpoint, 10000);
      const rows = r.json && Array.isArray(r.json.standings) ? r.json.standings : [];
      standings[track] = rows.map((x) => x.name);
      const missing = IDS.map((id) => NAMES.get(id)).filter((name) => !standings[track].includes(name));
      if (r.status !== 200 || missing.length) failures.push({kind: 'standings', track, status: r.status, missing});
    }

    const ndjsonFile = path.join(storeDir, 'matches.ndjson');
    const matchRows = fs.existsSync(ndjsonFile)
      ? fs.readFileSync(ndjsonFile, 'utf8').trim().split('\n').filter(Boolean).map((line) => {
        try { return JSON.parse(line); } catch { return null; }
      }).filter(Boolean)
      : (fs.existsSync(path.join(storeDir, 'matches.json')) ? readJson(path.join(storeDir, 'matches.json')) : []);
    const mazeRows = fs.existsSync(path.join(storeDir, 'maze-matches.json')) ? (readJson(path.join(storeDir, 'maze-matches.json')).matches || []) : [];
    const perTrack = {};
    for (const task of state.tasks) {
      const targetSeat = Array.isArray(task.seatIds) ? task.seatIds.indexOf(MINIMAX_ID) : -1;
      const row = {matchId: task.matchId, seats: task.seatIds};
      if (task.track.startsWith('maze')) {
        const match = mazeRows.find((m) => m.id === task.matchId);
        row.seatStats = match ? match.seats.map((s) => ({bot: s.bot, calls: s.calls, errors: s.errors, timeouts: s.timeouts, disabled: s.disabled})) : null;
        if (targetSeat >= 0) row.target = row.seatStats ? row.seatStats[targetSeat] : null;
        if (!match || row.seatStats.some((s) => s.errors || s.timeouts || s.disabled || !(s.calls > 0))) failures.push({kind: 'maze-match', track: task.track, taskId: task.id, stats: row.seatStats});
        if (targetSeat >= 0 && (!row.target || row.target.errors !== 0 || row.target.timeouts !== 0 || row.target.disabled || !(row.target.calls > 0))) {
          failures.push({kind: 'target-maze-match', track: task.track, taskId: task.id, stats: row.target});
        }
      } else {
        const match = matchRows.find((m) => m.id === task.matchId);
        row.faults = match && Array.isArray(match.faults) ? match.faults : (match && match.seats || []).map((s) => s.faults || 0);
        row.acted = match && Array.isArray(match.acted) ? match.acted : (match && match.seats || []).map((s) => s.acted || 0);
        row.result = match ? match.result : null;
        row.turns = match ? (match.turns ?? match.ticks ?? null) : null;
        if (targetSeat >= 0) row.target = {faults: row.faults[targetSeat], acted: task.track === 'tank-brawl' ? null : row.acted[targetSeat] || 0, turns: row.turns};
        if (!match) failures.push({kind: 'missing-match', track: task.track, taskId: task.id});
        else {
          if ((match.faults || row.faults || []).some((x) => x !== 0)) failures.push({kind: 'faults', track: task.track, taskId: task.id, faults: match.faults || row.faults});
          if (task.track !== 'tank-brawl' && row.acted.some((x) => !(x > 0))) failures.push({kind: 'no-action', track: task.track, taskId: task.id, acted: row.acted});
          if (targetSeat >= 0 && (row.target.faults !== 0 || !(row.target.turns > 0) || (task.track !== 'tank-brawl' && !(row.target.acted > 0)))) {
            failures.push({kind: 'target-match', track: task.track, taskId: task.id, target: row.target});
          }
        }
      }
      (perTrack[task.track] ||= []).push(row);
    }

    const targetCoverage = {};
    for (const track of TRACKS) {
      const rows = (perTrack[track] || []).filter((row) => Array.isArray(row.seats) && row.seats.includes(MINIMAX_ID));
      targetCoverage[track] = rows.map((row) => ({matchId: row.matchId, target: row.target || null}));
      if (!rows.length) failures.push({kind: 'target-coverage', track, id: MINIMAX_ID});
      if (!(standings[track] || []).includes(NAMES.get(MINIMAX_ID))) failures.push({kind: 'target-leaderboard', track, id: MINIMAX_ID, name: NAMES.get(MINIMAX_ID)});
    }

    const summary = {
      ok: failures.length === 0,
      tempRoot,
      matches: state.tasks.filter((t) => t.status === 'done').length,
      failedTasks: state.tasks.filter((t) => t.status === 'failed').length,
      elapsedSec: Math.round((Date.now() - started) / 1000),
      perTrack,
      minimax: {id: MINIMAX_ID, coverage: targetCoverage},
      standings,
      failures,
    };
    console.log(JSON.stringify(summary, null, 2));
    if (!summary.ok) {
      console.error('hub logs', JSON.stringify(hub.logs(), null, 2));
      console.error('worker logs', JSON.stringify(worker.proc ? worker.proc.logs() : null, null, 2));
      process.exitCode = 1;
    }
  } finally {
    if (worker.proc) await worker.proc.stop();
    await hub.stop();
  }
}

main().catch((error) => {
  console.error('verify-season-1-e2e failed: ' + String((error && error.stack) || error));
  process.exit(1);
});
