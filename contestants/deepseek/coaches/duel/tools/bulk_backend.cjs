'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');

const root = path.resolve(__dirname, '..');
const sha = data => createHash('sha256').update(data).digest('hex');
const fileHash = file => sha(fs.readFileSync(file));

function entry(mode, backend) {
  if (!['standard', 'supply'].includes(mode)) throw Error('mode must be standard or supply');
  if (backend === 'js') return path.join(root, 'training', 'core', mode + '.js');
  if (backend === 'rust-wasm') return path.join(root, 'rust-engine', mode + '.cjs');
  throw Error('backend must be js or rust-wasm');
}

function identity(mode, backend) {
  const main = entry(mode, backend);
  if (backend === 'js') {
    const internal = path.join(path.dirname(main), 'internal.js');
    return {hash: fileHash(internal) + fileHash(main), files: fingerprints([internal, main])};
  }
  const files = [main, path.join(path.dirname(main), 'adapter.cjs'), path.join(path.dirname(main), mode + '.wasm')];
  for (const file of files) {
    if (!fs.existsSync(file)) throw Error(`rust-wasm runtime file missing: ${file}; build the Rust backend first`);
  }
  const hashes = fingerprints(files);
  return {hash: sha(JSON.stringify(hashes)), files: hashes};
}

function fingerprints(files) {
  return Object.fromEntries(files.sort().map(file => [
    path.relative(root, file).split(path.sep).join('/'), fileHash(file),
  ]));
}

function load(mode, backend) {
  return require(entry(mode, backend));
}

function observation(core, state, seat) {
  const obs = core.observe(state, seat);
  for (const [key, value] of Object.entries(obs)) {
    if (Array.isArray(value) && value.length && ArrayBuffer.isView(value[0])) {
      obs[key] = value.map(row => Array.from(row, key === 'armies' ? Number : Boolean));
    }
  }
  return obs;
}

function terminal(state) {
  return sha(JSON.stringify({
    owner: Array.from(state.owner), army: Array.from(state.army), turn: state.turn, winner: state.winner,
  }));
}

function release(core, state) {
  if (typeof core.dispose === 'function') core.dispose(state);
  else state.dispose?.();
}

module.exports = {sha, fileHash, identity, load, observation, terminal, release};
