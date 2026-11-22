'use strict';

const {parentPort, workerData} = require('node:worker_threads');
const {mulberry32} = require('./upstream/core.cjs');
let bot;

parentPort.on('message', ({id, type, observation}) => {
  try {
    if (type === 'init') {
      Math.random = mulberry32(workerData.seed);
      bot = require(workerData.filename);
      if (typeof bot.act !== 'function') throw new Error('bot.js must export act(observation)');
      if (typeof bot.reset === 'function') bot.reset();
      parentPort.postMessage({id, ready: true});
    } else {
      const action = bot.act(observation);
      if (action && typeof action.then === 'function') throw new Error('act must return synchronously');
      if (!Array.isArray(action) || action.length !== 5 || !Array.from(action).every(Number.isInteger)) {
        parentPort.postMessage({id, kind: 'invalid_action', error: 'Expected five integer action fields'});
        return;
      }
      parentPort.postMessage({id, action});
    }
  } catch (error) {
    parentPort.postMessage({id, kind: 'exception', error: String(error?.message ?? error).slice(0, 240)});
  }
});
