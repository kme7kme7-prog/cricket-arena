'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {Worker} = require('node:worker_threads');
const {sha, fileHash, identity, load, terminal, release} = require('../bulk_backend.cjs');
const {profile, readProfile, keyFrom, rngSeeds} = require('./profile.cjs');
const ROOT = path.resolve(__dirname, '../..');
const WORKER = path.join(__dirname, 'worker.cjs');
const RUN_FILES = ['tools/bulk_backend.cjs', 'tools/duel_profile/index.cjs',
  'tools/duel_profile/worker.cjs', 'tools/duel_profile/profile.cjs'];

function options(argv) {
  const opts = {};
  for (const arg of argv) {
    const i = arg.indexOf('=');
    if (!arg.startsWith('--') || i < 3 || !arg.slice(i + 1)) throw Error('use --name=value');
    const key = arg.slice(2, i);
    if (Object.hasOwn(opts, key)) throw Error('duplicate option: ' + key);
    opts[key] = arg.slice(i + 1);
  }
  return opts;
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data) + '\n', {flag: 'wx'});
}

function external(file) {
  const absolute = path.resolve(file);
  const target = fs.existsSync(absolute) ? fs.realpathSync(absolute)
    : path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute));
  const relative = path.relative(fs.realpathSync(ROOT), target);
  if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
    throw Error('private RNG keys and holdout paths must be outside this runtime tree');
  }
}

function readMaps(file, value) {
  const bytes = fs.readFileSync(file);
  const doc = JSON.parse(bytes);
  if (doc.generator !== value.map_generator || !['practice', 'diagnostic', 'holdout'].includes(doc.pool) ||
      !Array.isArray(doc.maps) || !doc.maps.length) throw Error('map pool is incompatible with this profile');
  if (doc.pool === 'holdout') external(file);
  const seeds = new Set();
  for (const {seed, size, terrain, grid} of doc.maps) {
    if (!Number.isInteger(seed) || seed < (doc.pool === 'holdout' ? 2 ** 31 : 0) ||
        seed > 0xffffffff || seeds.has(seed) || ![14, 18, 22].includes(size) ||
        !['plain', 'hills', 'twin-valley', 'mountain-pass', 'city-cluster', 'massif'].includes(terrain) ||
        !Array.isArray(grid) || grid.length !== size ||
        !grid.every(row => Array.isArray(row) && row.length === size)) throw Error('invalid scheduled map');
    const cells = grid.flat();
    if (cells.filter(cell => cell === 1).length !== 1 || cells.filter(cell => cell === 2).length !== 1 ||
        !cells.every(cell => Number.isInteger(cell) && (cell === -2 || cell >= 0))) {
      throw Error('invalid explicit map encoding');
    }
    seeds.add(seed);
  }
  return {doc, bytes};
}

function request(worker, payload, timeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(Error('match timeout')), timeout);
    const answer = row => finish(null, row);
    const exit = code => finish(Error('worker exited: ' + code));
    function finish(error, row) {
      clearTimeout(timer);
      worker.off('message', answer);
      worker.off('error', finish);
      worker.off('exit', exit);
      if (error) reject(error); else resolve(row);
    }
    worker.once('message', answer);
    worker.once('error', finish);
    worker.once('exit', exit);
    try { worker.postMessage(payload); } catch (error) { finish(error); }
  });
}

function checkRow(row, manifest, doc) {
  if (!Number.isInteger(row.id) || row.id < 0 || row.id >= manifest.games || row.side !== row.id % 2 ||
      row.mode !== manifest.mode || row.backend !== manifest.backend ||
      row.profile !== manifest.profile || row.max_turns !== manifest.max_turns) {
    throw Error('result identity differs from manifest');
  }
  const map = doc.maps[Math.floor(row.id / 2)];
  if (row.seed !== map.seed || row.terrain !== map.terrain || row.size !== map.size ||
      !Array.isArray(row.actions) || row.actions.length !== row.turns || row.turns > manifest.max_turns ||
      (row.reason === 'truncation' ? row.turns !== manifest.max_turns || row.winner !== -1 :
        row.reason !== 'capture' || ![0, 1].includes(row.winner))) throw Error('result differs from paired schedule or cap');
  return map;
}

function results(file, manifest, doc) {
  const bytes = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (bytes && !bytes.endsWith('\n')) throw Error('partial result line; restore the last complete line before retry');
  const entries = new Map();
  for (const line of bytes.trimEnd().split('\n').filter(Boolean)) {
    const row = JSON.parse(line);
    checkRow(row, manifest, doc);
    if (entries.has(row.id)) throw Error('duplicate scheduled match');
    entries.set(row.id, row);
  }
  return entries;
}

async function run(opts) {
  const {mode, backend = 'js', out, 'rng-key': keyPath} = opts;
  if (!out || !keyPath || !opts.profile || !opts.maps || !opts['bot-a'] || !opts['bot-b']) {
    throw Error('required --profile --maps --mode --bot-a --bot-b --rng-key --out');
  }
  const workers = Number(opts.workers ?? 1), timeout = Number(opts['timeout-ms'] ?? 60000);
  if (!Number.isInteger(workers) || workers < 1 || workers > 32 || !Number.isInteger(timeout) || timeout < 1000) {
    throw Error('workers must be 1..32 and timeout-ms must be at least 1000');
  }
  const {bytes: profileBytes, value} = readProfile(opts.profile);
  const cap = value.caps[mode];
  const runtime = identity(mode, backend);
  const {doc, bytes: mapBytes} = readMaps(opts.maps, value);
  if (doc.pool === 'holdout') external(out);
  external(keyPath);
  const key = keyFrom(keyPath);
  const sourceBytes = [opts['bot-a'], opts['bot-b']].map(file => fs.readFileSync(file));
  const sources = sourceBytes.map(bytes => new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  const manifest = {
    schema: 3, profile: value.id, profile_sha256: sha(profileBytes), map_generator: value.map_generator,
    pool: doc.pool, mode, backend, max_turns: cap, maps_sha256: sha(mapBytes),
    bot_sha256: sourceBytes.map(sha), rng: value.rng, rng_key_sha256: sha(key),
    core_sha256: runtime.hash, core_files: runtime.files,
    execution: Object.fromEntries(RUN_FILES.map(file => [file, fileHash(path.join(ROOT, file))])),
    node: process.version, timeout_ms: timeout, games: doc.maps.length * 2,
  };
  const lock = out + '.lock';
  fs.writeFileSync(lock, String(process.pid), {flag: 'wx'});
  try {
    const name = out + '.manifest.json';
    if (fs.existsSync(name)) {
      const stored = JSON.parse(fs.readFileSync(name));
      if (!isDeepStrictEqual(stored, manifest)) throw Error('profile run manifest mismatch; use a fresh output');
    } else {
      if (fs.existsSync(out)) throw Error('results exist without manifest');
      writeJson(name, manifest);
    }
    const old = results(out, manifest, doc);
    const jobs = Array.from({length: manifest.games}, (_, i) => i).filter(id => !old.has(id));
    let cursor = 0, completed = 0, failed = 0;
    async function startThread() {
      let worker;
      try {
        while (cursor < jobs.length) {
          const id = jobs[cursor++];
          const pair = Math.floor(id / 2), side = id % 2;
          const {grid, seed, terrain, size} = doc.maps[pair];
          worker ??= new Worker(WORKER, {workerData: {mode, backend, cap, sources}, execArgv: []});
          let row;
          try { row = await request(worker, {grid, side, seeds: rngSeeds(key, mode, pair)}, timeout); }
          catch (error) {
            row = {error: error.message, fault_kind: error.message === 'match timeout' ? 'timeout' : 'worker'};
            await worker.terminate();
            worker = null;
          }
          const datum = {id, side, seed, terrain, size, mode, backend, profile: value.id, max_turns: cap, ...row};
          if (row.error !== undefined) {
            failed++;
            fs.appendFileSync(out + '.errors.jsonl', JSON.stringify(datum) + '\n');
          } else {
            checkRow(datum, manifest, doc);
            fs.appendFileSync(out, JSON.stringify(datum) + '\n');
            completed++;
          }
        }
      } finally { await worker?.terminate(); }
    }
    const threads = await Promise.allSettled(Array.from({length: Math.min(workers, jobs.length)}, startThread));
    const stopped = threads.find(result => result.status === 'rejected');
    if (stopped) throw stopped.reason;
    console.log(JSON.stringify({mode, cap, scheduled: manifest.games, resumed: old.size, completed, failed}));
    if (failed) process.exitCode = 1;
  } finally {
    fs.unlinkSync(lock);
  }
}

function replay(opts) {
  if (!opts.results || !opts.maps || !opts.profile) throw Error('required --results --maps --profile');
  const manifest = JSON.parse(fs.readFileSync(opts.results + '.manifest.json'));
  const {mode, backend} = manifest;
  const {bytes: profileBytes, value} = readProfile(opts.profile);
  const {doc, bytes: mapBytes} = readMaps(opts.maps, value);
  const runtime = identity(mode, backend);
  if (manifest.schema !== 3 || manifest.profile !== value.id || manifest.profile_sha256 !== sha(profileBytes) ||
      manifest.max_turns !== value.caps[mode] || manifest.maps_sha256 !== sha(mapBytes) ||
      manifest.games !== doc.maps.length * 2 || runtime.hash !== manifest.core_sha256 ||
      !isDeepStrictEqual(runtime.files, manifest.core_files)) throw Error('replay inputs differ from manifest');
  if (doc.pool === 'holdout') {
    external(opts.results);
    if (opts.viewer) external(opts.viewer);
  }
  const entries = results(opts.results, manifest, doc);
  if (opts.ids && !/^\d+(,\d+)*$/.test(opts.ids)) throw Error('ids must be comma-separated integers');
  const ids = opts.ids ? [...new Set(opts.ids.split(',').map(Number))] : Array.from(entries.keys());
  if (!ids.length || opts.viewer && ids.length !== 1) throw Error('viewer output requires exactly one selected id');
  const stride = Number(opts['frame-stride'] ?? 1);
  if (!Number.isInteger(stride) || stride < 1 || (opts['frame-stride'] && !opts.viewer)) {
    throw Error('frame-stride requires viewer output and a positive integer');
  }
  const core = load(mode, backend);
  for (const id of ids) {
    const row = entries.get(id);
    if (!row) throw Error('record not found: ' + id);
    const map = checkRow(row, manifest, doc);
    const state = core.createGame(map.grid);
    try {
      const frames = opts.viewer ? [core.frame(state)] : null;
      for (const pair of row.actions) {
        core.step(state, pair);
        if (frames && (state.turn % stride === 0 || state.turn === row.turns)) frames.push(core.frame(state));
      }
      if (state.turn !== row.turns || state.winner !== row.winner || terminal(state) !== row.terminal_sha256) {
        throw Error('terminal fingerprint mismatch id=' + id);
      }
      if (frames) {
        const data = JSON.stringify({title: 'Duel profile · ' + mode + ' · ' + id, rules: mode,
          width: state.W, height: state.H, frames, result: row.reason, profile: value.id, frame_stride: stride});
        if (Buffer.byteLength(data) + 1 > 64 * 1024 * 1024) {
          throw Error('verified replay exceeds viewer limit; export with a larger --frame-stride');
        }
        fs.writeFileSync(opts.viewer, data + '\n', {flag: 'wx'});
      }
    } finally { release(core, state); }
  }
  console.log('PASS ' + ids.length + ' profile action replays');
}

function freeze(opts) {
  if (!opts.out || !opts.profile) throw Error('required --out --profile');
  const {bytes, value} = readProfile(opts.profile);
  const backend = opts.backend ?? 'js';
  const files = new Set(RUN_FILES);
  for (const mode of ['standard', 'supply']) {
    for (const file of Object.keys(identity(mode, backend).files)) files.add(file);
  }
  files.add('training/core/LICENSE-JAX.txt');
  files.add('artifacts/rules-trial-03/map_lab.py');
  fs.mkdirSync(opts.out);
  const hashes = {};
  for (const name of [...files].sort()) {
    const dest = path.join(opts.out, name);
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.copyFileSync(path.join(ROOT, name), dest, fs.constants.COPYFILE_EXCL);
    hashes[name] = fileHash(dest);
  }
  fs.writeFileSync(path.join(opts.out, 'profile.json'), bytes, {flag: 'wx'});
  writeJson(path.join(opts.out, 'freeze.json'), {profile: value.id, profile_sha256: sha(bytes),
    backend, files: hashes, node: process.version});
  console.log('PASS runtime frozen in ' + opts.out);
}

async function main([command, ...args]) {
  const opts = options(args);
  if (command === 'config') writeJson(opts.out, profile(Number(opts['standard-cap']), Number(opts['supply-cap'])));
  else if (command === 'keygen') {
    external(opts.out);
    fs.writeFileSync(opts.out, randomBytes(32).toString('hex') + '\n', {flag: 'wx', mode: 0o600});
  } else if (command === 'run') await run(opts);
  else if (command === 'replay') replay(opts);
  else if (command === 'freeze') freeze(opts);
  else throw Error('use config, keygen, freeze, run or replay');
}

main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
