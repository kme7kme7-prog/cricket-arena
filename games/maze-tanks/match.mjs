#!/usr/bin/env node
// Headless match: node match.mjs <botA.mjs> <botB.mjs> [botC] [botD] [options]
//   --seed <s>       match seed (default 1)
//   --rounds <n>     rounds to play (default 7)
//   --out <file>     write the replay JSON here (default: replays/<seed>.json)
//   --no-replay      do not write a replay file
//   --step-ms <ms>   per-call time limit for act() (default 50)
//   --no-time-limit  measure bot time but never discard actions
//   --isolate        run each bot in its own worker thread with a hard kill
//                    timeout (protects against infinite loops; slower)
//   --hard-ms <ms>   hard kill timeout in --isolate mode (default 1000)
//   --act-every <k>  ask bots for a decision only every k-th tick (default 1;
//                    movement keys are held in between, fire is not repeated)
//   --json           print the result as JSON only
// Verify a replay:   node match.mjs --verify <replay.json>

import fs from 'node:fs';
import path from 'node:path';
import { loadBots } from './runner/node-loader.mjs';
import { runMatch, replayMatch } from './runner/runner.js';
import { loadIsolatedBots } from './runner/isolated.mjs';

function parseArgs(argv) {
  const o = { bots: [], seed: '1', rounds: undefined, out: null, replay: true, stepMs: undefined, json: false, verify: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seed') o.seed = argv[++i];
    else if (a === '--rounds') o.rounds = Number(argv[++i]);
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--no-replay') o.replay = false;
    else if (a === '--step-ms') o.stepMs = Number(argv[++i]);
    else if (a === '--no-time-limit') o.noLimit = true;
    else if (a === '--json') o.json = true;
    else if (a === '--isolate') o.isolate = true;
    else if (a === '--hard-ms') o.hardMs = Number(argv[++i]);
    else if (a === '--act-every') o.actEvery = Number(argv[++i]);
    else if (a === '--verify') o.verify = argv[++i];
    else if (a === '-h' || a === '--help') o.help = true;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else o.bots.push(a);
  }
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help || (!o.verify && o.bots.length < 2)) {
    console.log('usage: node match.mjs bots/hunter.mjs bots/ricochet.mjs [--seed S] [--rounds N] [--out file] [--json]\n       node match.mjs --verify replay.json');
    process.exit(o.help ? 0 : 1);
  }
  if (o.verify) {
    const rep = JSON.parse(fs.readFileSync(o.verify, 'utf8'));
    const t0 = performance.now();
    const r = replayMatch(rep);
    console.log(JSON.stringify({ ok: r.ok, reason: r.reason, ticks: rep.ticks, ms: Math.round(performance.now() - t0), scores: r.state && r.state.scores }));
    process.exit(r.ok ? 0 : 2);
  }
  const seed = /^-?\d+$/.test(o.seed) ? Number(o.seed) : o.seed;
  const bots = o.isolate ? await loadIsolatedBots(o.bots, seed, { hardMs: o.hardMs || 1000 }) : await loadBots(o.bots);
  const t0 = performance.now();
  const { result, replay } = runMatch({
    config: { seed, players: bots.length, rounds: o.rounds },
    bots,
    limits: { ...(o.stepMs ? { stepMs: o.stepMs } : {}), ...(o.noLimit ? { enforce: false } : {}) },
    record: o.replay,
    checkpointEvery: 500,
    actEvery: o.actEvery || 1,
  });
  const ms = performance.now() - t0;
  let file = null;
  if (o.replay) {
    file = o.out || path.join('replays', `${String(o.seed).replace(/[^\w.-]/g, '_')}-${bots.map((b) => b.name).join('-vs-')}.json`);
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(replay));
  }
  if (o.json) { console.log(JSON.stringify({ ...result, wallMs: Math.round(ms), replayFile: file })); return; }
  console.log(`seed ${result.seed}  rounds ${result.rounds}  ticks ${result.ticks}  (${(ms / 1000).toFixed(2)} s wall)`);
  for (let i = 0; i < result.bots.length; i++) {
    const st = result.botStats[i];
    console.log(`  seat ${i}  ${result.bots[i].padEnd(12)} score ${result.scores[i]}   avg ${st.avgMs.toFixed(3)} ms/act  max ${st.maxMs} ms  timeouts ${st.timeouts}  errors ${st.errors}${st.disabled ? '  DISABLED' : ''}`);
  }
  console.log(`  winner: ${result.winner === null ? 'draw' : `seat ${result.winner} (${result.bots[result.winner]})`}`);
  console.log(`  rounds: ${result.roundResults.map((r) => (r.winner === null ? (r.reason === 'timeout' ? 'T' : '=') : r.winner)).join(' ')}   (T = timeout draw, = = both died)`);
  console.log(`  final hash ${result.finalHash}${file ? `   replay -> ${file}` : ''}`);
}

main().then(() => process.exit(0), (e) => { console.error(e.stack || String(e)); process.exit(1); });
