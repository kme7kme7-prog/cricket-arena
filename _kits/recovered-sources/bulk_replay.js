'use strict';

const fs = require('node:fs');
const readline = require('node:readline');
const {isDeepStrictEqual} = require('node:util');
const {sha, identity, load, terminal, release} = require('./bulk_backend.cjs');

async function replay([mapFile, results, ...flags]) {
  if (!mapFile || !results) throw Error('use: bulk_replay.js maps.json results.jsonl [ids] [--mode=…] [--backend=…]');
  const manifest = JSON.parse(fs.readFileSync(results + '.manifest.json', 'utf8'));
  if (![1, 2].includes(manifest.schema)) throw Error('unsupported manifest schema');
  const mode = manifest.mode ?? (manifest.schema === 1 ? 'standard' : undefined);
  const backend = flags.find(arg => arg.startsWith('--backend='))?.slice(10) ?? 'js';
  const requestedMode = flags.find(arg => arg.startsWith('--mode='))?.slice(7) ?? mode;
  if (requestedMode !== mode) throw Error('replay mode differs from manifest');
  if (backend !== (manifest.schema === 1 ? 'js' : manifest.backend)) throw Error('replay backend differs from manifest');
  const groups = flags.filter(arg => !arg.startsWith('--mode=') && !arg.startsWith('--backend='));
  if (groups.length > 1 || groups[0] && !/^\d+(,\d+)*$/.test(groups[0])) throw Error('sample ids must be comma-separated integers');
  const targets = new Set(groups.length ? groups[0].split(',').map(Number) :
    Array.from({length: Math.min(20, manifest.games)}, (_, i) => i));
  const current = identity(mode, backend);
  if (current.hash !== manifest.core_sha256 ||
      (manifest.schema === 2 && !isDeepStrictEqual(current.files, manifest.core_files))) {
    throw Error('replay core differs from manifest');
  }
  const mapBytes = fs.readFileSync(mapFile);
  if (sha(mapBytes) !== manifest.maps_sha256) throw Error('replay maps differ from manifest');
  const {maps} = JSON.parse(mapBytes);
  const core = load(mode, backend);
  const seen = new Set();
  const stream = fs.createReadStream(results);
  try {
    for await (const line of readline.createInterface({input: stream, crlfDelay: Infinity})) {
      const row = JSON.parse(line);
      if (!targets.has(row.id)) continue;
      if (seen.has(row.id)) throw Error('duplicate sample id=' + row.id);
      const recordMode = row.mode ?? (manifest.schema === 1 && mode === 'standard' ? mode : undefined);
      if (recordMode !== mode) throw Error('record mode mismatch id=' + row.id);
      if ((row.backend ?? 'js') !== backend) throw Error('record backend mismatch id=' + row.id);
      const map = maps[Math.floor(row.id / 2) % maps.length];
      if (!map || map.seed !== row.seed) throw Error('map not found for id=' + row.id);
      const state = core.createGame(map.grid);
      try {
        for (const actions of row.actions) core.step(state, actions);
        if (terminal(state) !== row.terminal_sha256 || state.turn !== row.turns || state.winner !== row.winner) {
          throw Error('mismatch id=' + row.id);
        }
      } finally {
        release(core, state);
      }
      seen.add(row.id);
    }
  } finally {
    stream.destroy();
  }
  if (seen.size !== targets.size) throw Error('missing sample ids');
  console.log('PASS ' + seen.size + ' action replays ids=' + [...seen].sort((a, b) => a - b).join(','));
}

replay(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
