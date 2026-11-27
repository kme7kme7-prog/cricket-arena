import path from 'node:path';
import {spawnSync,spawn} from 'node:child_process';
import {AsyncLocalStorage} from 'node:async_hooks';
import fs from 'node:fs';
import {root, hash, readJson} from './common.mjs';

const invokeProgressContext = new AsyncLocalStorage();

// Run a batch call with scoped progress options without changing batch.mjs.
// AsyncLocalStorage keeps the scope attached to this async operation only, so
// concurrent evaluations in the same process do not inherit another label.
export function withInvokeProgress(options, fn) {
  return invokeProgressContext.run(options || {}, fn);
}

export function invoke(args, expected = 0) {
  const env = {...process.env};
  delete env.NODE_OPTIONS;
  delete env.ARENA_PRACTICE_SEED;
  const result = spawnSync(process.execPath, [path.join(root, 'engine/duel.mjs'), ...args],
    {cwd: root, env, windowsHide: true, encoding: 'utf8'});
  if (result.error) throw result.error;
  if (result.status !== expected) throw new Error((result.stderr || result.stdout || 'host failed').trim());
  return result;
}

// Async variants let one process run several batches concurrently. The event
// loop stays single-threaded, so iteration-log appends in the parent can never
// interleave the way multi-process manual parallelism corrupted them.
export function invokeAsync(args, expected = 0, options = {}) {
  if (expected && typeof expected === 'object') {
    options = expected;
    expected = 0;
  }
  const inherited = invokeProgressContext.getStore() || {};
  const progress = {...inherited, ...options};
  const heartbeatMs = progress.heartbeatMs ?? 15000;
  const heartbeatEnabled = Number.isFinite(heartbeatMs) && heartbeatMs > 0 &&
    (progress.label || typeof progress.onProgress === 'function');
  const env = {...process.env};
  delete env.NODE_OPTIONS;
  delete env.ARENA_PRACTICE_SEED;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'engine/duel.mjs'), ...args],
      {cwd: root, env, windowsHide: true});
    let out = '', err = '', timer = null;
    const started = performance.now();
    if (heartbeatEnabled) {
      timer = setInterval(() => {
        const elapsedMs = performance.now() - started;
        const event = {label: progress.label || 'host', elapsedMs};
        if (typeof progress.onProgress === 'function') progress.onProgress(event);
        else console.error('[' + event.label + '] running... ' + Math.floor(elapsedMs / 1000) + 's elapsed');
      }, heartbeatMs);
      timer.unref?.();
    }
    const stopHeartbeat = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', error => { stopHeartbeat(); reject(error); });
    child.once('close', code => {
      stopHeartbeat();
      if (code !== expected) reject(new Error((err || out || 'host failed').trim()));
      else resolve({status: code, stdout: out, stderr: err});
    });
  });
}

export function inspectAsync(runDir, digest) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'tools/lib/inspect.mjs'), runDir, digest],
      {cwd: root, windowsHide: true});
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.once('close', code => {
      if (code !== 0) reject(new Error((err || 'inspect failed').trim()));
      else { try { resolve(JSON.parse(out)); } catch (error) { reject(error); } }
    });
  });
}

export function inspect(runDir, digest) {
  const result = spawnSync(process.execPath, [path.join(root, 'tools/lib/inspect.mjs'), runDir, digest],
    {cwd: root, windowsHide: true, encoding: 'utf8'});
  if (result.status !== 0) throw new Error((result.stderr || 'inspect failed').trim());
  return JSON.parse(result.stdout);
}

export function view(runDir, id, turn) {
  const result = spawnSync(process.execPath, [path.join(root, 'tools/lib/view.mjs'), runDir, id, String(turn)],
    {cwd: root, windowsHide: true, encoding: 'utf8'});
  if (result.status !== 0) throw new Error((result.stderr || 'view failed').trim());
  return JSON.parse(result.stdout);
}

export function runtime() {
  const manifest = readJson(path.join(root, 'engine/manifest.json'));
  const files = {};
  for (const name of manifest.runtime_files) files[name] = hash(fs.readFileSync(path.join(root, 'engine', name)));
  return {rules: manifest.version, runtime_sha256: manifest.runtime_sha256,
    core_sha256: manifest.core_sha256, files};
}
