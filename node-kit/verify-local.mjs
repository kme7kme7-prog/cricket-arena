// 本地端到端验证：六赛道真实执行、Governor 滞回、Outbox 批量补交、HUD HTTP。
// 此文件是开发验证工具，便携包运行节点不需要它。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import crypto from 'node:crypto';
import {FastMatchPool} from './lib/fast-pool.mjs';
import {ResourceGovernor} from './lib/governor.mjs';
import {Outbox} from './lib/outbox.mjs';
import {expandDeltaFrames} from './lib/delta-frames.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const fail = (msg) => { throw new Error(msg); };
const assert = (cond, msg) => { if (!cond) fail(msg); };

function source(file, id, api) {
  const code = fs.readFileSync(file, 'utf8');
  return {id, name: id, api, sha256: sha(code), bytes: Buffer.byteLength(code), code};
}

function task(track, sources, extra = {}) {
  const mode = track === 'duel-standard' ? 'standard' : track === 'duel-supply' ? 'supply' : track === 'ffa' ? 'ffa' : track === 'tank-brawl' ? 'brawl' : track === 'maze-ffa' ? 'ffa' : 'duel';
  return {
    taskId: 'verify-' + track,
    track,
    game: track.startsWith('maze') ? 'maze' : track === 'tank-brawl' ? 'tanks' : 'generals',
    mode,
    seed: track.startsWith('maze') ? 'verify-' + track : track === 'ffa' ? 11 : track === 'tank-brawl' ? 2 : 12010,
    maxTurns: track === 'tank-brawl' ? 600 : track === 'ffa' ? 600 : 1200,
    rounds: 7,
    rotation: 0,
    seats: sources.map((s) => s.id),
    seatNames: sources.map((s) => s.name),
    sources,
    ...extra,
  };
}

async function verifyPool() {
  const duelA = source(path.join(ROOT, 'starter-standard', 'bot.js'), 'starter-standard', 'native');
  const duelB = source(path.join(ROOT, 'starter-standard', 'coaches', 'luna.js'), 'luna', 'native');
  const ffaBot = source(path.join(ROOT, 'starter-ffa', 'bot.js'), 'ffa-basic', 'modern');
  const ffaSeats = ['a', 'b', 'c', 'd'].map((x) => ({...ffaBot, id: 'ffa-' + x, name: 'ffa-' + x}));
  const tankIds = ['tank26', 'harrier', 'vector', 'kestrel-fable'];
  const tankSeats = tankIds.map((id) => source(path.join(ROOT, 'games', 'tanks', 'bots', id + '.js'), id, 'tank'));
  const mazeIds = ['random', 'hunter', 'iron-guard', 'ricochet'];
  const mazeSeats = mazeIds.map((id) => source(path.join(ROOT, 'games', 'maze-tanks', 'bots', id + '.mjs'), id, 'maze'));

  const tasks = [
    task('duel-standard', [duelA, duelB]),
    task('duel-supply', [duelA, duelB]),
    task('ffa', ffaSeats),
    task('tank-brawl', tankSeats),
    task('maze-duel', mazeSeats.slice(0, 2)),
    task('maze-ffa', mazeSeats),
  ];
  const pool = new FastMatchPool({concurrency: 6, priority: 'low'});
  const started = Date.now();
  const results = await Promise.all(tasks.map((t) => pool.submit(t)));
  const wallMs = Date.now() - started;
  await pool.close();

  const byTrack = {};
  for (const outcome of results) {
    assert(outcome.ok, outcome.error || 'match failed');
    const t = tasks.find((x) => x.taskId === outcome.taskId).track;
    const r = outcome.result;
    if (t.startsWith('duel')) {
      assert(r.frameEncoding === 'delta-v1' && r.frameCount > 2 && r.stride === 1 && r.sampled === false, t + ' missing delta-v1 frames');
      const expanded = expandDeltaFrames(r.frameBase, r.frameDeltas);
      assert(expanded.length === r.frameCount && Array.isArray(expanded[0].cells), t + ' delta-v1 expansion schema');
      assert(Array.isArray(r.seats) && r.seats.length === 2, t + ' seat schema');
      assert(r.rules.includes('duel'), t + ' rules');
    } else if (t === 'ffa') {
      assert(r.seats.length === 4 && r.seats.every((s) => Number.isInteger(s.rank)), 'ffa rank schema');
      assert(r.frameEncoding === 'delta-v1' && r.frameCount === r.frameDeltas.length + 1, 'ffa delta-v1 schema');
      assert(Array.isArray(expandDeltaFrames(r.frameBase, r.frameDeltas)[0].cells), 'ffa delta expansion schema');
    } else if (t === 'tank-brawl') {
      assert(r.width === 26 && r.seats.length === 4, 'tank schema');
      assert(r.frames.some((f) => !f.map), 'tank sparse frames expected');
    } else {
      assert(r.replay && r.replay.format === 'maze-tanks-replay', t + ' replay schema');
      assert(r.result && Array.isArray(r.result.roundResults), t + ' result schema');
      assert(r.seats.length === (t === 'maze-ffa' ? 4 : 2), t + ' seats');
    }
    const srcTask = tasks.find((x) => x.taskId === outcome.taskId);
    if (t.startsWith('maze')) {
      assert(String(r.result.seed) === String(srcTask.seed), t + ' result seed != taskMeta seed');
      assert(r.result.players === srcTask.seats.length, t + ' players != taskMeta seats');
      assert(r.result.rounds === srcTask.rounds, t + ' rounds != taskMeta rounds');
      assert(String(r.replay.config.seed) === String(srcTask.seed), t + ' replay seed != taskMeta seed');
      assert(r.replay.config.rounds === srcTask.rounds, t + ' replay rounds != taskMeta rounds');
    } else {
      assert(r.seed === srcTask.seed, t + ' seed != taskMeta seed');
      assert(r.seats.length === srcTask.seats.length, t + ' seats != taskMeta seats');
      for (let i = 0; i < srcTask.seats.length; i++) {
        assert(!r.seats[i].id || r.seats[i].id === srcTask.seats[i], t + ' seat id mismatch');
        assert(!r.seats[i].name || r.seats[i].name === srcTask.seatNames[i], t + ' seat name mismatch');
      }
      if (Number.isInteger(r.rotation) && Number.isInteger(srcTask.rotation)) assert(r.rotation === srcTask.rotation, t + ' rotation mismatch');
    }
    byTrack[t] = {ok: true, elapsedMs: outcome.elapsedMs, engineMs: r.elapsedMs, turns: r.turns || r.ticks || (r.result && r.result.ticks), frames: r.frameCount || (r.frames ? r.frames.length : 0)};
  }
  return {wallMs, tracks: byTrack, pool: pool.stats()};
}

function metric(foreign, total, memFree = 50) {
  const self = Math.max(0, total - foreign);
  return {totalCpuPct: total, selfCpuPct: self, foreignCpuPct: foreign, memFreePct: memFree, memTotalMb: 32768, memFreeMb: Math.round(32768 * memFree / 100)};
}

function verifyGovernor() {
  const g = new ResourceGovernor({preset: 'i7-12500h', yieldProcesses: ['game']});
  const seq = [];
  assert(g.effectiveConcurrency === 1, 'auto preset should start conservative at minConcurrency');
  let at = 100000;
  for (let n = 0; n < 22; n++) {
    at += 1000;
    Object.assign(g.metrics, metric(2, 10, 60), {matchedYieldProcesses: []});
    g.evaluate(1000, at);
  }
  seq.push({phase: 'idle-ramp', effective: g.effectiveConcurrency, state: g.governorState});
  assert(g.effectiveConcurrency > 1, 'idle cooldown should ramp up');

  for (let n = 0; n < 2; n++) {
    at += 1000;
    Object.assign(g.metrics, metric(30, 45, 60), {matchedYieldProcesses: []});
    g.evaluate(1000, at);
  }
  seq.push({phase: 'foreign-high', effective: g.effectiveConcurrency, state: g.governorState});
  assert(g.effectiveConcurrency < seq[0].effective, 'foreign high should step down');

  for (let n = 0; n < 2; n++) {
    at += 1000;
    Object.assign(g.metrics, metric(55, 70, 60), {matchedYieldProcesses: []});
    g.evaluate(1000, at);
  }
  seq.push({phase: 'foreign-severe', effective: g.effectiveConcurrency, state: g.governorState, reason: g.yieldReason});
  assert(g.effectiveConcurrency === 0 && g.governorState === 'YIELDING', 'foreign severe should yield to 0');

  Object.assign(g.metrics, metric(5, 10, 60), {matchedYieldProcesses: ['game']});
  at += 1000;
  g.evaluate(1000, at);
  seq.push({phase: 'process-yield', effective: g.effectiveConcurrency, state: g.governorState, reason: g.yieldReason});
  assert(g.effectiveConcurrency === 0 && g.yieldReason.includes('game'), 'watched process should yield immediately');

  Object.assign(g.metrics, metric(2, 8, 60), {matchedYieldProcesses: []});
  for (let n = 0; n < 22; n++) {
    at += 1000;
    g.evaluate(1000, at);
  }
  seq.push({phase: 'cooldown-recovery', effective: g.effectiveConcurrency, state: g.governorState});
  assert(g.effectiveConcurrency > 0, 'cooldown should recover after process exits');
  return seq;
}

async function verifyOutbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cricket-outbox-'));
  const outbox = new Outbox(dir);
  for (const id of ['a', 'b', 'c']) {
    outbox.save({taskId: 'task/' + id, ok: true, result: {ok: id}, taskMeta: {taskId: 'task/' + id, track: 'duel-standard'}, summary: {track: 'duel-standard'}});
  }
  assert(outbox.count() === 3, 'outbox count');
  for (const entry of outbox.list()) {
    assert(entry.payload.replayed === true && entry.payload.taskMeta, 'outbox payload schema');
    assert(fs.existsSync(entry.file), 'atomic spool file missing');
  }

  const batchCalls = [];
  const stats = await outbox.flush(async (entries) => {
    batchCalls.push(entries.length);
    return {ok: true, results: entries.map((e) => ({taskId: e.taskId, ok: true}))};
  }, async () => fail('single fallback should not be used'));
  assert(stats.uploaded === 3 && outbox.count() === 0, 'batch flush should upload and delete');
  assert(batchCalls.length === 1 && batchCalls[0] === 3, 'batch size grouping');

  outbox.save({taskId: 'fallback', ok: true, result: {x: 1}, taskMeta: {taskId: 'fallback'}});
  const err = new Error('missing');
  err.status = 404;
  const stats2 = await outbox.flush(async () => { throw err; }, async (entry) => ({ok: true, duplicate: true, taskId: entry.taskId}));
  assert(stats2.uploaded === 1 && stats2.duplicates === 1 && outbox.count() === 0, '404 batch fallback single dedupe cleanup');
  fs.rmSync(dir, {recursive: true, force: true});
  return {batchCalls, uploaded: 4, fallback: true};
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        try { resolve({status: res.statusCode, body: JSON.parse(text)}); }
        catch (error) { reject(error); }
      });
    }).on('error', reject);
  });
}

async function verifyHud() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cricket-node-agent-'));
  const cfg = {
    coordinator: 'http://127.0.0.1:9',
    name: 'verify-node',
    preset: 'i3-9100t',
    uiPort: 18811,
    stateFile: path.join(dir, 'state.json'),
    queueFile: path.join(dir, 'queue.json'),
    logFile: path.join(dir, 'node.log'),
    outboxDir: path.join(dir, 'outbox'),
  };
  const cfgFile = path.join(dir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify(cfg), 'utf8');
  const child = spawn(process.execPath, [path.join(HERE, 'agent.mjs'), '--ui', '--config', cfgFile], {stdio: 'ignore'});
  try {
    let state = null;
    for (let n = 0; n < 80; n++) {
      try {
        const r = await getJson('http://127.0.0.1:18811/api/state');
        if (r.status === 200) { state = r.body; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert(state, 'agent /api/state did not return 200');
    const ui = await new Promise((resolve, reject) => {
      http.get('http://127.0.0.1:18811/ui', (res) => {
        let n = 0;
        res.on('data', (c) => { n += c.length; });
        res.on('end', () => resolve({status: res.statusCode, bytes: n}));
      }).on('error', reject);
    });
    const doctor = await getJson('http://127.0.0.1:18811/api/doctor');
    assert(ui.status === 200 && ui.bytes > 10000, '/ui did not return full HTML');
    assert(doctor.status === 200 && Array.isArray(doctor.body.checks), '/api/doctor schema');
    return {uiStatus: ui.status, stateStatus: 200, doctorStatus: doctor.status, doctorChecks: doctor.body.checks.length, nodeState: state.state};
  } finally {
    child.kill();
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 1500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

const summary = {};
summary.pool = await verifyPool();
summary.governor = verifyGovernor();
summary.outbox = await verifyOutbox();
summary.hud = await verifyHud();
console.log(JSON.stringify(summary, null, 2));
