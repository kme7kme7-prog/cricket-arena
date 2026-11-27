import fs from 'node:fs';
import zlib from 'node:zlib';
import {validateReplay} from './engine/engine/replay.js';

// Engine-only self test plus a replay checker. It never loads bot.js; the live
// run path is the separate evaluate/holdout pipeline.
const argv = process.argv.slice(2);
const file = argv[0] === '--replay' ? argv[1] : argv.length === 1 ? argv[0] : null;
if (!file || argv.length > 2 || (argv[0] === '--replay' && argv.length !== 2)) {
  console.error('用法: node verify.mjs <replay.json|replay.json.gz> 或 node verify.mjs --replay <replay.json|replay.json.gz>');
  process.exit(1);
}
try {
  const bytes = fs.readFileSync(file);
  const text = file.endsWith('.gz') ? zlib.gunzipSync(bytes).toString('utf8') : bytes.toString('utf8');
  const replay = validateReplay(JSON.parse(text));
  console.log(JSON.stringify({turns: replay.meta.turns, winner: replay.meta.winner,
    reason: replay.meta.reason, frames: replay.frames.length}));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
