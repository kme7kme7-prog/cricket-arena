'use strict';

const vm = require('node:vm');
const {parentPort, workerData} = require('node:worker_threads');
const {load, observation, terminal, release} = require('../bulk_backend.cjs');

const {mode, backend, cap, sources} = workerData;
const core = load(mode, backend);
const options = {timeout: 2000};
const ready = `
  if (typeof module.exports.act !== 'function') throw Error('missing act()');
  if (typeof module.exports.reset === 'function') module.exports.reset();
`;
const scripts = sources.map(code => new vm.Script(code + '\n;\n' + ready));
const act = new vm.Script('__hostReadAction(__hostInput)');
const bootstrap = new vm.Script(`
  globalThis.module = {exports: {}};
  globalThis.process = Object.freeze({env: Object.freeze({})});
  globalThis.console = Object.freeze({log() {}, error() {}});
  globalThis.Date = undefined;
  globalThis.Temporal = undefined;
  Intl.DateTimeFormat = undefined;
  Object.defineProperty(globalThis, '__hostInput', {value: '', writable: true});
  Object.defineProperty(globalThis, '__hostReadAction', {value: (() => {
    const {parse, stringify} = JSON;
    const isArray = Array.isArray;
    const isInteger = Number.isInteger;
    return input => {
      const action = module.exports.act(parse(input));
      if (!isArray(action) || action.length !== 5) throw Error('expected five-field synchronous action');
      const [pass, row, col, dir, half] = [action[0], action[1], action[2], action[3], action[4]];
      if (!isInteger(pass) || !isInteger(row) || !isInteger(col) || !isInteger(dir) || !isInteger(half)) {
        throw Error('invalid action encoding');
      }
      return stringify([pass, row, col, dir, half]);
    };
  })()});
`);

function entrant(script, rngSeed) {
  const context = vm.createContext(Object.create(null), {
    codeGeneration: {strings: false, wasm: false},
    microtaskMode: 'afterEvaluate',
  });
  bootstrap.runInContext(context, options);
  new vm.Script(`
    Math.random = (() => {
      let a = ${rngSeed};
      return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    })();
  `).runInContext(context, options);
  script.runInContext(context, options);
  return context;
}

function validate(encoded, h, w) {
  const fields = JSON.parse(encoded);
  if (!Array.isArray(fields) || fields.length !== 5 || !fields.every(Number.isInteger)) {
    throw Error('invalid action encoding');
  }
  const [pass, row, col, dir, half] = fields;
  if (![0, 1].includes(pass) || ![0, 1].includes(half) || row < 0 || row >= h ||
      col < 0 || col >= w || dir < 0 || dir > 3) {
    throw Error('invalid action encoding or board coordinate');
  }
  return fields;
}

parentPort.on('message', ({grid, side, seeds}) => {
  const state = core.createGame(grid);
  const actions = [];
  const nanos = [0n, 0n];
  let seat = null;
  try {
    const contestants = (side ? [1, 0] : [0, 1]).map((index, p) => {
      seat = p;
      return entrant(scripts[index], seeds[index]);
    });
    while (state.winner < 0 && state.turn < cap) {
      const snapshots = contestants.map((_, p) => observation(core, state, p));
      const pair = contestants.map((context, p) => {
        seat = p;
        context.__hostInput = JSON.stringify(snapshots[p]);
        const start = process.hrtime.bigint();
        const encoded = act.runInContext(context, options);
        nanos[p] += process.hrtime.bigint() - start;
        return validate(encoded, state.H, state.W);
      });
      seat = null;
      core.step(state, pair);
      actions.push(pair);
    }
    parentPort.postMessage({winner: state.winner, turns: state.turn,
      reason: state.winner < 0 ? 'truncation' : 'capture', terminal_sha256: terminal(state),
      act_ns: nanos.map(Number), act_calls: [state.turn, state.turn], actions});
  } catch (error) {
    parentPort.postMessage({error: error.message, fault_kind: error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'timeout' : 'error',
      seat, turns: state.turn});
  } finally {
    release(core, state);
  }
});
