#!/usr/bin/env node
// Run many matches in parallel (worker_threads) for data generation / ratings.
//   node batch.mjs bots/hunter.mjs bots/ricochet.mjs --games 1000 --workers 4
// Options:
//   --games N          number of matches (default 100)
//   --workers W        worker threads (default: CPU count - 1; more causes timing jitter)
//   --rounds R         rounds per match (default 7)
//   --seed-prefix S    match i uses seed "S-i" (default "batch")
//   --swap             rotate seat order every match (bot k sits in seat (k+i) % n)
//   --out file.jsonl   one JSON result per line (default: none)
//   --replays dir      also write every replay into this directory
//   --step-ms ms       act() time limit (default 50)
//   --isolate          each bot in its own worker with a hard kill timeout (untrusted bots)
//   --no-time-limit    measure bot time but never discard actions (bit-exact reproducible data)
//   --act-every k      ask bots for a decision only every k-th tick (default 1; ~k times faster with heavy bots)
// Results do not depend on the worker count: every match is independent and
// fully determined by its seed and bot files.

import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RECYCLE_AFTER = 300; // fresh worker after this many matches (bounded module cache growth)

if (isMainThread) {
  const argv = process.argv.slice(2);
  const o = { bots: [], games: 100, workers: Math.max(1, (os.availableParallelism ? os.availableParallelism() : os.cpus().length) - 1), rounds: undefined, prefix: 'batch', swap: false, out: null, replays: null, stepMs: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--games') o.games = Number(argv[++i]);
    else if (a === '--workers') o.workers = Number(argv[++i]);
    else if (a === '--rounds') o.rounds = Number(argv[++i]);
    else if (a === '--seed-prefix') o.prefix = argv[++i];
    else if (a === '--swap') o.swap = true;
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--replays') o.replays = argv[++i];
    else if (a === '--step-ms') o.stepMs = Number(argv[++i]);
    else if (a === '--no-time-limit') o.noLimit = true;
    else if (a === '--isolate') o.isolate = true;
    else if (a === '--act-every') o.actEvery = Number(argv[++i]);
    else if (a.startsWith('--')) { console.error(`unknown option ${a}`); process.exit(1); }
    else o.bots.push(path.resolve(a));
  }
  if (o.bots.length < 2) { console.error('usage: node batch.mjs botA.mjs botB.mjs [...] --games N [--workers W] [--swap] [--out f.jsonl]'); process.exit(1); }
  if (o.replays) fs.mkdirSync(o.replays, { recursive: true });
  const outStream = o.out ? fs.createWriteStream(o.out) : null;
  const n = o.bots.length;
  const names = o.bots.map((b) => path.basename(b).replace(/\.m?js$/, ''));
  const tally = names.map(() => ({ wins: 0, points: 0, timeouts: 0, errors: 0, ms: 0, calls: 0 }));
  let draws = 0, done = 0, next = 0, ticks = 0, crashed = 0;
  const t0 = performance.now();
  const workers = Math.max(1, Math.min(o.workers, o.games));
  let lastPrint = 0;

  function task(i) {
    const seats = new Array(n);
    for (let k = 0; k < n; k++) seats[o.swap ? (k + i) % n : k] = k;
    return { i, seed: `${o.prefix}-${i}`, files: seats.map((k) => o.bots[k]), botIdx: seats, rounds: o.rounds, stepMs: o.stepMs, noLimit: !!o.noLimit, isolate: !!o.isolate, replays: o.replays, actEvery: o.actEvery || 1 };
  }

  await new Promise((resolve) => {
    let active = 0;
    const spawn = () => {
      if (next >= o.games) { if (active === 0) resolve(); return; }
      active++;
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { recycle: RECYCLE_AFTER } });
      let handled = 0;
      let inFlight = -1; // match index this worker is playing (-1 = none)
      const feed = () => {
        if (next < o.games && handled < RECYCLE_AFTER) { inFlight = next; w.postMessage(task(next++)); return true; }
        inFlight = -1; w.postMessage(null); return false;
      };
      w.on('message', (m) => {
        handled++;
        done++;
        inFlight = -1;
        if (m.error) { crashed++; console.error(`match ${m.i} failed: ${m.error}`); }
        else {
          const r = m.result;
          ticks += r.ticks;
          if (r.winner === null) draws++; else tally[m.botIdx[r.winner]].wins++;
          r.scores.forEach((s, seat) => {
            const b = tally[m.botIdx[seat]];
            b.points += s; b.timeouts += r.botStats[seat].timeouts; b.errors += r.botStats[seat].errors;
            b.ms += r.botStats[seat].avgMs * r.botStats[seat].calls; b.calls += r.botStats[seat].calls;
          });
          if (outStream) outStream.write(JSON.stringify({ match: m.i, ...r }) + '\n');
        }
        const now = performance.now();
        if (now - lastPrint > 2000) { lastPrint = now; process.stderr.write(`\r${done}/${o.games} matches  ${(done / ((now - t0) / 1000)).toFixed(1)}/s   `); }
        feed();
      });
      w.on('error', (e) => {
        // uncaught error inside the worker (e.g. a bot throwing from a timer): the
        // match it was playing is lost; count it as failed instead of dropping it
        console.error(`worker error${inFlight >= 0 ? ` (match ${inFlight} lost)` : ''}: ${e && e.stack || e}`);
        if (inFlight >= 0) { crashed++; done++; inFlight = -1; }
      });
      w.on('exit', () => { active--; spawn(); });
      feed();
    };
    for (let k = 0; k < workers; k++) spawn();
  });
  if (outStream) await new Promise((r) => outStream.end(r));
  const secs = (performance.now() - t0) / 1000;
  process.stderr.write('\r' + ' '.repeat(60) + '\r');
  console.log(`${done} matches in ${secs.toFixed(1)} s  =  ${(done / secs).toFixed(2)} matches/s  (${workers} workers, ${Math.round(ticks / secs)} ticks/s, ${crashed} failed)`);
  const played = done - crashed;
  for (let k = 0; k < n; k++) {
    const t = tally[k];
    const p = t.wins / Math.max(1, played);
    const ci = 196 * Math.sqrt(p * (1 - p) / Math.max(1, played)); // 95% interval, in percent
    console.log(`  ${names[k].padEnd(12)} wins ${String(t.wins).padStart(6)} (${(100 * p).toFixed(1)}% ±${ci.toFixed(1)})  round points ${t.points}  avg ${(t.ms / Math.max(1, t.calls)).toFixed(3)} ms/act  timeouts ${t.timeouts}  errors ${t.errors}`);
  }
  console.log(`  draws        ${draws}${o.actEvery > 1 ? `   (bots decided every ${o.actEvery} ticks)` : ''}`);
  console.log('  (±x = 95% confidence interval of the match win rate; overlapping intervals = not a clear difference)');
  process.exit(crashed ? 1 : 0);
} else {
  const { runMatch } = await import('./runner/runner.js');
  const { loadBot } = await import('./runner/node-loader.mjs');
  const { loadIsolatedBots } = await import('./runner/isolated.mjs');
  parentPort.on('message', async (t) => {
    if (t === null) { process.exit(0); }
    try {
      let bots = [];
      if (t.isolate) bots = await loadIsolatedBots(t.files, t.seed);
      else for (let s = 0; s < t.files.length; s++) bots.push(await loadBot(t.files[s], s));
      const { result, replay } = runMatch({ config: { seed: t.seed, players: bots.length, rounds: t.rounds }, bots, limits: { ...(t.stepMs ? { stepMs: t.stepMs } : {}), ...(t.noLimit ? { enforce: false } : {}) }, record: !!t.replays, checkpointEvery: t.replays ? 500 : 0, actEvery: t.actEvery });
      for (const b of bots) if (b.bot.close) b.bot.close();
      if (t.replays) fs.writeFileSync(path.join(t.replays, `${t.seed}.json`), JSON.stringify(replay));
      parentPort.postMessage({ i: t.i, botIdx: t.botIdx, result });
    } catch (e) {
      parentPort.postMessage({ i: t.i, botIdx: t.botIdx, error: String(e && e.stack || e) });
    }
  });
}
