'use strict';

const path = require('node:path');
const {Worker} = require('node:worker_threads');

class BotFault extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

// Based on v1.2 engine/runtime.mjs BotSlot. The evaluator stops an erroneous
// match at the first fault, preserving the partial replay and diagnostics.
class BotSlot {
  constructor(file, workerData) {
    this.worker = new Worker(path.join(__dirname, file), {
      workerData, execArgv: [], resourceLimits: {maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16},
    });
    this.id = 0;
    this.pending = null;
    this.fault = null;
    this.worker.on('message', reply => {
      if (!this.pending || reply?.id !== this.pending.id) return;
      if (Object.hasOwn(reply, 'error')) {
        const kind = /Script execution timed out/.test(reply.error) ? 'timeout' : (reply.kind || 'exception');
        this.finish(new BotFault(kind, reply.error));
      } else this.finish(null, reply);
    });
    this.worker.on('error', error => this.fail(new BotFault('exception', error.message)));
    this.worker.on('exit', code => this.fail(new BotFault('exit', 'Worker exited (' + code + ')')));
  }

  finish(error, reply) {
    if (!this.pending) return;
    const {timer, resolve, reject} = this.pending;
    this.pending = null;
    clearTimeout(timer);
    if (error) reject(error);
    else resolve(reply);
  }

  fail(error) {
    this.fault ??= error;
    this.finish(this.fault);
  }

  request(data, timeout) {
    if (this.fault) return Promise.reject(this.fault);
    if (this.pending) throw new Error('One request per player at a time');
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => {
        this.fail(new BotFault('timeout', 'Worker request timed out (' + timeout + ' ms)'));
        this.worker.terminate();
      }, timeout);
      this.pending = {id, timer, resolve, reject};
      try { this.worker.postMessage({...data, id}); }
      catch (error) { this.fail(new BotFault('exception', error.message)); }
    });
  }

  async close() {
    this.fail(new BotFault('exit', 'Worker closed'));
    await this.worker.terminate();
  }
}

module.exports = {BotSlot, BotFault};
