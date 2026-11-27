// Node-only: run a bot inside its own worker thread with a HARD time limit.
//
// The in-process runner can only measure how long act() took; an infinite
// loop would hang the match. Here every act() call is shipped to a worker and
// the main thread blocks (Atomics.wait) for at most `hardMs`. If the worker
// does not answer in time it is terminated and the bot is disabled for the
// rest of the match. From the runner's point of view an IsolatedBot looks like
// any other bot ({ act, reset }) — act() is still synchronous.
//
// Cost: ~20-60 us extra per call (JSON round trip). Use it for untrusted bots
// (match.mjs --isolate / batch.mjs --isolate); trusted bots run faster in-process.

import { Worker, isMainThread, workerData } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const BUF_BYTES = 4 << 20; // 4 MB message buffer each way
const IDLE = 0, REQUEST = 1, RESPONSE = 2;

function fatal(msg) { const e = new Error(msg); e.fatal = true; return e; }

export class IsolatedBot {
  /** Spawn the worker and wait until the bot module is loaded. */
  static async create(file, seat, seed, { hardMs = 1000 } = {}) {
    const sab = new SharedArrayBuffer(8 + BUF_BYTES);
    const abs = path.resolve(file);
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { sab, url: pathToFileURL(abs).href, seat, seed } });
    const info = await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (c) => reject(new Error(`bot worker exited (${c}) while loading ${file}`)));
    });
    if (info.error) { await worker.terminate(); throw new Error(`${file}: ${info.error}`); }
    worker.removeAllListeners('exit');
    worker.removeAllListeners('error');
    worker.on('error', () => {});
    worker.unref();
    return new IsolatedBot(worker, sab, info, hardMs);
  }

  constructor(worker, sab, info, hardMs) {
    this.worker = worker;
    this.ctrl = new Int32Array(sab, 0, 2);
    this.buf = new Uint8Array(sab, 8);
    this.name = info.name;
    this.hasReset = info.hasReset;
    this.hardMs = hardMs;
    this.dead = null;
    this.lastMaze = null;
    this.enc = new TextEncoder();
    this.dec = new TextDecoder();
    this.act = (view, seat) => this.call('act', { view: this.pack(view), seat });
    this.reset = (info) => (this.hasReset ? this.call('reset', { info: { ...info, rules: undefined } }) : undefined);
  }

  pack(view) {
    const out = { ...view, rules: undefined };
    if (view.maze !== this.lastMaze) {
      const m = view.maze;
      out.maze = { cols: m.cols, rows: m.rows, cell: m.cell, t: m.wallThickness, sym: m.symmetry, v: m.v, h: m.h, walls: m.walls };
      this.lastMaze = view.maze;
    } else out.maze = null; // unchanged since last call
    return out;
  }

  call(op, payload) {
    if (this.dead) throw fatal(this.dead);
    const bytes = this.enc.encode(JSON.stringify({ op, ...payload }));
    if (bytes.length > BUF_BYTES) throw fatal('view too large');
    this.buf.set(bytes);
    Atomics.store(this.ctrl, 1, bytes.length);
    Atomics.store(this.ctrl, 0, REQUEST);
    Atomics.notify(this.ctrl, 0);
    const res = Atomics.wait(this.ctrl, 0, REQUEST, this.hardMs);
    if (res === 'timed-out' && Atomics.load(this.ctrl, 0) !== RESPONSE) {
      this.kill(`hard timeout: act() did not return within ${this.hardMs} ms`);
      throw fatal(this.dead);
    }
    const len = Atomics.load(this.ctrl, 1);
    const msg = JSON.parse(this.dec.decode(this.buf.slice(0, len)));
    Atomics.store(this.ctrl, 0, IDLE);
    if (msg.error) throw new Error(msg.error);
    return msg.value;
  }

  kill(why) {
    this.dead = why;
    this.worker.terminate();
  }

  close() { if (!this.dead) this.kill('closed'); }
}

/** Load bots for a match, isolated (each seat gets its own worker). */
export async function loadIsolatedBots(files, seed, opts) {
  const out = [];
  for (let i = 0; i < files.length; i++) {
    const b = await IsolatedBot.create(files[i], i, seed, opts);
    out.push({ name: b.name, bot: b });
  }
  return out;
}

// ------------------------------------------------------------ worker side --

if (!isMainThread && workerData && workerData.sab) {
  const { parentPort } = await import('node:worker_threads');
  const { mazeView, RULES } = await import('../engine/engine.js');
  const { makeRandomFn } = await import('../engine/rng.js');
  const { sab, url, seat, seed } = workerData;
  const ctrl = new Int32Array(sab, 0, 2);
  const buf = new Uint8Array(sab, 8);
  // same per-seat seeded Math.random as the in-process runner
  Math.random = makeRandomFn(seed, 1000 + seat);
  let mod;
  try {
    mod = await import(`${url}?seat=${seat}`);
    if (typeof mod.act !== 'function') throw new Error('bot must export function act(view, seat)');
  } catch (e) {
    parentPort.postMessage({ error: String(e && e.message || e) });
    process.exit(1);
  }
  parentPort.postMessage({ name: typeof mod.name === 'string' ? mod.name : path.basename(fileURLToPath(url)).replace(/\.m?js$/, ''), hasReset: typeof mod.reset === 'function' });
  const enc = new TextEncoder(), dec = new TextDecoder();
  let maze = null;
  for (;;) {
    Atomics.wait(ctrl, 0, IDLE);
    if (Atomics.load(ctrl, 0) !== REQUEST) continue;
    const len = Atomics.load(ctrl, 1);
    const msg = JSON.parse(dec.decode(buf.slice(0, len)));
    let reply;
    try {
      if (msg.op === 'reset') {
        mod.reset({ ...msg.info, rules: RULES });
        reply = { value: null };
      } else {
        const view = msg.view;
        if (view.maze) maze = mazeView(view.maze);
        view.maze = maze;
        view.rules = RULES;
        view.me = view.tanks[view.seat];
        reply = { value: mod.act(view, msg.seat) };
      }
    } catch (e) {
      reply = { error: String(e && e.message || e).slice(0, 200) };
    }
    let out;
    try { out = enc.encode(JSON.stringify(reply)); } catch { out = enc.encode('{"error":"unserializable action"}'); }
    if (out.length > BUF_BYTES) out = enc.encode('{"error":"action too large"}');
    buf.set(out);
    Atomics.store(ctrl, 1, out.length);
    Atomics.store(ctrl, 0, RESPONSE);
    Atomics.notify(ctrl, 0);
  }
}
