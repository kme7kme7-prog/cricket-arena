// 沙箱：每个席位一个常驻 Worker，稿件只编译一次。
//
// 稿件是不可信代码：没有文件系统、没有网络、没有定时器，控制台被静音。
// 每个动作有 2 秒硬截止，超时就 terminate 掉整个线程，下一回合重新拉起 ——
// 挂死的稿子既不能拖住比赛，也不能继续跑。
//
// 一个席位一个线程而不是"每步一个新线程"：后者每回合要多付 20 ms 线程启动，
// 600 回合的两席就是几十秒，几乎全部花在等线程上。

import {Worker} from 'node:worker_threads';

const WORKER_SOURCE = `
const {parentPort, workerData} = require('node:worker_threads');
const vm = require('node:vm');
const noop = () => {};
const module = {exports: {}};
const sandbox = {
  module,
  exports: module.exports,
  console: {log: noop, error: noop, warn: noop, info: noop, debug: noop},
  Math, JSON, Date, Array, Object, String, Number, Boolean, Map, Set, RegExp,
  Error, TypeError, RangeError, isNaN, isFinite, parseInt, parseFloat,
  ArrayBuffer, DataView, Uint8Array, Uint8ClampedArray,
  Int8Array, Uint16Array, Int16Array, Int32Array, Uint32Array,
  Float32Array, Float64Array,
};
try {
  vm.createContext(sandbox);
  vm.runInContext(workerData.code, sandbox, {timeout: workerData.compileMs, filename: 'bot.js'});
  let api = null;
  if (module.exports && typeof module.exports.act === 'function') api = module.exports;
  else if (typeof sandbox.act === 'function') api = {act: sandbox.act, reset: sandbox.reset};
  if (!api) throw new Error('bot 必须导出 act(observation)');
  if (typeof api.reset === 'function') {
    try { api.reset(); } catch (error) { /* reset 坏了不该阻塞对局 */ }
  }
  parentPort.on('message', (observation) => {
    try {
      const action = api.act(observation);
      if (action && typeof action.then === 'function') throw new Error('act 必须同步返回');
      parentPort.postMessage({ok: true, action: action === undefined ? null : action});
    } catch (error) {
      parentPort.postMessage({ok: false, error: String((error && error.message) || error)});
    }
  });
  parentPort.postMessage({ok: true, ready: true});
} catch (error) {
  parentPort.postMessage({ok: false, error: String((error && error.message) || error), ready: true});
}
`;

export class SeatRunner {
  constructor(label, code, {actionTimeoutMs = 2000, memoryMb = 128} = {}) {
    this.label = label;
    this.code = code;
    this.actionTimeoutMs = actionTimeoutMs;
    this.memoryMb = memoryMb;
    this.worker = null;
    this.ready = false;
    this.faults = 0;
    this.lastError = null;
  }

  spawn() {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {code: this.code, compileMs: this.actionTimeoutMs},
      resourceLimits: {maxOldGenerationSizeMb: this.memoryMb},
    });
    this.worker = worker;
    this.ready = false;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        this.kill();
        finish({ok: false, error: '加载超时'});
      }, this.actionTimeoutMs * 4);
      const onMessage = (msg) => {
        if (msg && msg.ready) {
          this.ready = Boolean(msg.ok);
          worker.off('message', onMessage);
          finish(msg.ok ? {ok: true} : {ok: false, error: msg.error});
        }
      };
      worker.on('message', onMessage);
      worker.once('error', (err) => {
        this.kill();
        finish({ok: false, error: String((err && err.message) || err)});
      });
      worker.once('exit', () => {
        if (this.worker === worker) {
          this.worker = null;
          this.ready = false;
        }
        finish({ok: false, error: 'worker 提前退出'});
      });
    });
  }

  kill() {
    const w = this.worker;
    this.worker = null;
    this.ready = false;
    if (w) {
      w.removeAllListeners('message');
      w.removeAllListeners('error');
      w.removeAllListeners('exit');
      w.terminate().catch(() => {});
    }
  }

  async ensure() {
    if (this.worker && this.ready) return {ok: true};
    this.kill();
    return this.spawn();
  }

  async ask(observation) {
    const started = await this.ensure();
    if (!started.ok) {
      this.fault('加载失败：' + started.error);
      return {ok: false, error: '加载失败：' + started.error};
    }
    const worker = this.worker;
    if (!worker) {
      this.fault('worker 不可用');
      return {ok: false, error: 'worker 不可用'};
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        resolve(result);
      };
      const timer = setTimeout(() => {
        this.kill();
        finish({ok: false, error: '动作超时'});
      }, this.actionTimeoutMs);
      const onMessage = (msg) => {
        if (msg && msg.ready) return;
        finish(msg);
      };
      const onError = (err) => {
        this.kill();
        finish({ok: false, error: String((err && err.message) || err)});
      };
      worker.on('message', onMessage);
      worker.once('error', onError);
      worker.postMessage(observation);
    });
  }

  fault(message) {
    this.faults++;
    if (!this.lastError && message) this.lastError = message;
  }
}

// 一次性把一组席位线程收干净，异常路径也一样。
export function killAll(runners) {
  for (const runner of runners) {
    try {
      runner.kill();
    } catch {}
  }
}
