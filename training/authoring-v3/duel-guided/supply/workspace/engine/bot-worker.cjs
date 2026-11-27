'use strict';
const {parentPort, workerData} = require('node:worker_threads');
const Module = require('node:module');
let randomState = workerData.seed >>> 0;
Math.random = () => {
  randomState = (randomState + 0x6d2b79f5) | 0;
  let x = Math.imul(randomState ^ (randomState >>> 15), 1 | randomState);
  x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};
function failReady(error) { parentPort.postMessage({ready: false, error: String(error?.message || error).slice(0, 500)}); }
try {
  const mod = new Module(workerData.filename);
  mod.filename = workerData.filename;
  mod.paths = Module._nodeModulePaths(workerData.dirname);
  mod._compile(workerData.source, workerData.filename);
  if (typeof mod.exports.act !== 'function') throw new Error('bot must export act');
  if (typeof mod.exports.reset === 'function') mod.exports.reset();
  parentPort.postMessage({ready: true});
  parentPort.on('message', msg => {
    if (!msg || msg.type !== 'act') return;
    try {
      const started = performance.now();
      const raw = mod.exports.act(msg.view);
      if (raw && typeof raw.then === 'function') throw new Error('act must be synchronous');
      let action = null;
      if (msg.api === 'legacy') {
        if (raw === null || raw === undefined) action = [1,0,0,0,0];
        else if (Array.isArray(raw) && raw.length === 4 && raw.slice(0,3).every(Number.isInteger)) {
          action = [0, raw[0], raw[1], raw[2], raw[3] ? 1 : 0];
        }
      } else if (Array.isArray(raw) && raw.length === 5 && raw.every(Number.isInteger)) action = raw;
      if (!action) throw new Error(msg.api === 'legacy' ? 'legacy action must be null or [row,col,direction,split]' : 'action must be five integers');
      parentPort.postMessage({id: msg.id, action, ms: performance.now() - started});
    } catch (error) {
      parentPort.postMessage({id: msg.id, error: String(error?.message || error).slice(0, 500)});
    }
  });
} catch (error) { failReady(error); }
