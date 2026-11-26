import path from 'node:path';
import {spawnSync,spawn} from 'node:child_process';
import fs from 'node:fs';
import {root, hash, readJson} from './common.mjs';

export function invoke(args, expected = 0) {
  const env = {...process.env};
  delete env.NODE_OPTIONS;
  delete env.ARENA_PRACTICE_SEED;
  const result = spawnSync(process.execPath, [path.join(root, 'engine/ffa.mjs'), ...args],
    {cwd: root, env, windowsHide: true, encoding: 'utf8'});
  if (result.error) throw result.error;
  if (result.status !== expected) throw new Error((result.stderr || result.stdout || 'host failed').trim());
  return result;
}

// Async variants let one process run several batches concurrently. The event
// loop stays single-threaded, so iteration-log appends in the parent can never
// interleave the way multi-process manual parallelism corrupted them.
export function invokeAsync(args, expected = 0) {
  const env = {...process.env};
  delete env.NODE_OPTIONS;
  delete env.ARENA_PRACTICE_SEED;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'engine/ffa.mjs'), ...args],
      {cwd: root, env, windowsHide: true});
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.once('close', code => {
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
