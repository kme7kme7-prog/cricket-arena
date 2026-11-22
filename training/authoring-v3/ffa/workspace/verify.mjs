import fs from 'node:fs';
import {validateReplay} from './lib/engine/replay.js';

// Engine-only self test plus a replay checker. It never loads bot.js; the live
// run path is the separate evaluate/holdout pipeline.
const [flag, file] = process.argv.slice(2);
if (flag !== '--replay' || !file) {
  console.error('用法: node verify.mjs --replay <replay.json>');
  process.exit(1);
}
try {
  const replay = JSON.parse(fs.readFileSync(file, 'utf8'));
  validateReplay(replay);
  console.log(JSON.stringify({turns: replay.meta.turns, winner: replay.meta.winner,
    reason: replay.meta.reason, frames: replay.frames.length}));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
