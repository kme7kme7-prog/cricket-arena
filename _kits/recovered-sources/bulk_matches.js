'use strict';

// Trusted local bots only: worker threads are cancellation boundaries, not a sandbox.
const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const {performance} = require('node:perf_hooks');
const {Worker} = require('node:worker_threads');
const {sha, fileHash, identity} = require('./bulk_backend.cjs');

const workerFile = path.join(__dirname, 'bulk_worker.js');
const mismatch = 'manifest mismatch (backend, mode, frozen code or inputs differ; use original frozen runner or new output)';
const executionMismatch = 'manifest execution differs for unfinished output; use the original frozen runner or new output';

function options(argv) {
  const args = Object.fromEntries(argv.map(s => {
    const i = s.indexOf('=');
    if (i < 0) throw Error('use --name=value');
    return [s.slice(0, i), s.slice(i + 1)];
  }));
  const {
    '--maps': maps, '--out': out, '--games': games = '100', '--workers': workers = '1',
    '--timeout-ms': timeout = '30000', '--warmup': warmup = '0',
    '--mode': mode = 'standard', '--backend': backend = 'js',
    '--bot-a': a = 'starter/bot.js',
    '--bot-b': b = 'artifacts/pilot-20261119/entrants/deepseek-v41-1017/standard/bot.js',
  } = args;
  const n = Number(games), concurrency = Number(workers), timeoutMs = Number(timeout);
  if (!maps || !out || !Number.isInteger(n) || n < 2 || n % 2 ||
      !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32 ||
      !Number.isFinite(timeoutMs) || timeoutMs < 1) {
    throw Error('require --maps= --out= --games=even --workers=1..32');
  }
  if (!['0', '1'].includes(warmup)) throw Error('warmup must be 0 or 1 (one untimed match per worker)');
  return {maps, out, n, concurrency, timeoutMs, warmup: warmup === '1', mode, backend, a, b};
}

function scheduleMatches(old, current) {
  if (![1, 2].includes(old.schema)) return false;
  const mode = old.mode ?? (old.schema === 1 ? 'standard' : undefined);
  const backend = old.schema === 1 && !('backend' in old) ? 'js' : old.backend;
  return mode === current.mode && backend === current.backend && old.max_turns === current.max_turns &&
    old.maps_sha256 === current.maps_sha256 && isDeepStrictEqual(old.bot_sha256, current.bot_sha256) &&
    old.games === current.games;
}

function previous(out, manifest) {
  const file = out + '.manifest.json';
  let stored = manifest;
  if (fs.existsSync(file)) {
    stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!scheduleMatches(stored, manifest)) throw Error(mismatch);
  } else {
    if (fs.existsSync(out)) throw Error('results exist without manifest');
    fs.writeFileSync(file, JSON.stringify(manifest), {flag: 'wx'});
  }
  const ids = new Set();
  const bytes = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  if (bytes && !bytes.endsWith('\n')) throw Error('incomplete result line: repair before resuming');
  for (const line of bytes.split('\n').filter(Boolean)) {
    const row = JSON.parse(line);
    const mode = row.mode ?? (stored.schema === 1 && manifest.mode === 'standard' ? 'standard' : undefined);
    if (mode !== manifest.mode) throw Error('result mode differs from manifest');
    if ((row.backend ?? 'js') !== manifest.backend) throw Error('result backend differs from manifest');
    if (!Number.isInteger(row.id) || ids.has(row.id) || row.id < 0 || row.id >= manifest.games) {
      throw Error('invalid/duplicate id');
    }
    ids.add(row.id);
  }
  const archived = !isDeepStrictEqual(stored, manifest);
  if (archived && ids.size !== manifest.games) throw Error(executionMismatch);
  return {done: ids, archived};
}

async function matches(opts, doc, sources, done, file) {
  const {out, n, mode, backend, concurrency, timeoutMs, warmup} = opts;
  const pending = [];
  const jobAt = id => {
    const {seed, grid} = doc.maps[Math.floor(id / 2) % doc.maps.length];
    return {id, seed, grid, side: id % 2};
  };
  for (let id = 0; id < n; id++) if (!done.has(id)) pending.push(id);
  const count = Math.min(concurrency, pending.length);
  const threads = new Set(), loadMilliseconds = [];
  let cursor = 0, completed = 0, failed = 0, turns = 0, captures = 0, truncated = 0;
  let serializeMs = 0, writeMs = 0, warmRemaining = warmup ? count : 0, aborted = false;
  const start = performance.now(), rssStart = process.memoryUsage().rss;
  let timedStart = start, peak = rssStart;
  const sample = () => { peak = Math.max(peak, process.memoryUsage().rss); };
  const sampling = setInterval(sample, 50);
  sampling.unref();
  try {
    await new Promise((resolve, reject) => {
      function stop(thread) {
        clearTimeout(thread.timer);
        thread.dead = true;
        thread.worker.terminate().then(() => {
          threads.delete(thread);
          if (!threads.size) resolve();
        }, reject);
      }

      function assign(thread, id, warming) {
        thread.job = jobAt(id);
        thread.warming = warming;
        thread.timer = setTimeout(() => fail(thread, 'timeout'), timeoutMs);
        thread.worker.postMessage(thread.job);
      }

      function next(thread) {
        if (cursor < pending.length) assign(thread, pending[cursor++], false);
        else stop(thread);
      }

      function fail(thread, error) {
        if (thread.dead || aborted) return;
        failed++;
        const {id, seed, side} = thread.job;
        if (thread.warming) {
          aborted = true;
          console.error(`warm-up failed id=${id} ${error}`);
          for (const active of threads) if (!active.dead) stop(active);
          return;
        }
        fs.appendFileSync(out + '.errors.jsonl', JSON.stringify({id, seed, side, faults: 1, error}) + '\n');
        console.error(error === 'timeout' ? `timeout id=${id}` : `failed id=${id} ${error}`);
        stop(thread);
        if (cursor < pending.length) launch();
      }

      function launch(warmId) {
        const worker = new Worker(workerFile, {workerData: {sources, mode, backend}});
        const thread = {worker, dead: false};
        threads.add(thread);
        worker.on('error', error => {
          try { fail(thread, String(error)); }
          catch (err) { reject(err); }
        });
        worker.on('message', row => {
          if (thread.dead || aborted) return;
          if (row.ready) {
            loadMilliseconds.push(row.core_load_ms);
            return;
          }
          clearTimeout(thread.timer);
          try {
            if (row.error) return fail(thread, row.error);
            sample();
            if (thread.warming) {
              thread.warming = false;
              if (--warmRemaining === 0) {
                timedStart = performance.now();
                for (const active of threads) next(active);
              }
              return;
            }
            const beforeSerialize = performance.now();
            const line = JSON.stringify(backend === 'js' ? row : {...row, backend}) + '\n';
            const beforeWrite = performance.now();
            fs.writeSync(file, line);
            serializeMs += beforeWrite - beforeSerialize;
            writeMs += performance.now() - beforeWrite;
            completed++; turns += row.turns;
            captures += row.reason === 'capture'; truncated += row.reason === 'truncation';
            next(thread);
          } catch (error) { reject(error); }
        });
        if (warmId === undefined) next(thread);
        else assign(thread, warmId, true);
      }

      if (!count) resolve();
      for (let i = 0; i < count; i++) launch(warmup ? i : undefined);
    });
  } finally {
    clearInterval(sampling);
    for (const thread of threads) {
      clearTimeout(thread.timer);
      await thread.worker.terminate();
    }
  }
  const seconds = (performance.now() - timedStart) / 1000;
  return {
    scheduled: n, resumed: done.size, completed, failed, seconds, games_per_second: completed / seconds,
    turns, captures, truncated, rss_start: rssStart, rss_end: process.memoryUsage().rss, peak_rss_sampled: peak,
    peak_rss_os: process.resourceUsage().maxRSS * 1024, workers: concurrency, seeds: doc.maps.length, backend,
    warmup_matches: warmup ? count - warmRemaining : 0, warmup_seconds: (timedStart - start) / 1000,
    core_load_ms: loadMilliseconds, results_serialize_ms: serializeMs, results_write_ms: writeMs,
  };
}

async function main(argv) {
  const opts = options(argv);
  const {out, maps, n, mode, backend, a, b} = opts;
  const mapBytes = fs.readFileSync(maps), doc = JSON.parse(mapBytes);
  if (!Array.isArray(doc.maps) || !doc.maps.length) throw Error('maps file contains no maps');
  const sources = [fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8')];
  const {hash, files} = identity(mode, backend);
  const workerHash = sha(JSON.stringify([fileHash(workerFile), fileHash(path.join(__dirname, 'bulk_backend.cjs'))]));
  const manifest = {
    schema: 2, mode, backend, max_turns: 600, maps_sha256: sha(mapBytes), bot_sha256: sources.map(sha),
    core_sha256: hash, core_files: files, worker_sha256: workerHash, runner_sha256: fileHash(__filename), games: n,
  };
  const lock = out + '.lock';
  fs.writeFileSync(lock, String(process.pid), {flag: 'wx'});
  try {
    const {done, archived} = previous(out, manifest);
    const fd = done.size < n ? fs.openSync(out, 'a') : null;
    let report;
    try { report = await matches(opts, doc, sources, done, fd); }
    finally { if (fd !== null) fs.closeSync(fd); }
    console.log(JSON.stringify({...report, archived}));
    if (report.failed) process.exitCode = 1;
  } finally {
    fs.unlinkSync(lock);
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
