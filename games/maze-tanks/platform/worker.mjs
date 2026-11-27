// Platform match worker: runs maze-tanks matches off the arena's main thread.
// Input (workerData): { jobs: [{ seed, mode, players, rounds, files: [absPath...], names: [...] }] }
// Posts one message per finished job: { ok, job, result, replay } or { ok:false, job, error }.
// The arena is a long-lived HTTP server, so a heavy bot must never block it.

import { parentPort, workerData } from 'node:worker_threads';
import { runMatch } from '../runner/runner.js';
import { loadBot } from '../runner/node-loader.mjs';

for (const job of workerData.jobs) {
  try {
    const bots = [];
    for (let s = 0; s < job.files.length; s++) {
      const b = await loadBot(job.files[s], s);
      bots.push({ name: job.names[s] || b.name, bot: b.bot });
    }
    const { result, replay } = runMatch({
      config: { seed: job.seed, players: job.players, rounds: job.rounds },
      bots,
      // platform matches use the normal per-call limit (fair), and keep checkpoints
      // so the browser can verify the replay while it re-simulates it
      checkpointEvery: 500,
    });
    parentPort.postMessage({ ok: true, job, result, replay });
  } catch (error) {
    parentPort.postMessage({ ok: false, job, error: String((error && error.stack) || error).slice(0, 800) });
  }
}
