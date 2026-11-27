import { createContext, Script } from 'node:vm';
import { BOT_BUDGET_MS, BOT_STARTUP_MS } from '../core/constants.js';
import {checkSynchronousSource} from '../sandbox/sandbox-check.js';

function botError(error) {
  const timeout = error && error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
  return Object.assign(new Error(timeout ? 'bot 超时' : String(error && error.message || error)), {
    code: timeout ? 'timeout' : 'error',
  });
}

// 用于本地回归。VM 能中断同步死循环，但不是运行不可信代码的安全边界。
export function createLocalAdapter(src) {
  const synchronous = checkSynchronousSource(src);
  if (!synchronous.ok) throw botError(new Error(synchronous.error));
  const context = createContext({}, {
    codeGeneration: { strings: false, wasm: false },
  });
  try {
    // 同步合同不允许在 VM 的计时范围外排入任务。
    new Script('Object.defineProperty(globalThis,"Promise",{value:undefined,writable:false,configurable:false});')
      .runInContext(context, { timeout: BOT_STARTUP_MS });
    new Script(`${src}\nif (typeof decide !== 'function') throw new Error('缺少 decide');`)
      .runInContext(context, { timeout: BOT_STARTUP_MS });
  } catch (error) { throw botError(error); }
  const step = new Script(`{
    const raw = decide(JSON.parse(__state));
    const obj = raw !== null && typeof raw === 'object';
    const move = obj && ['up','right','down','left','stay'].includes(raw.move) ? raw.move : 'stay';
    const fire = obj && typeof raw.fire === 'boolean' ? raw.fire : false;
    const intent = obj && ['advance','flank','hold','pursue','retreat','resupply','defend','siege'].includes(raw.intent) ? raw.intent : null;
    __action = JSON.stringify({move,fire,...(intent?{intent}:{})});
  }`);
  return {
    decide(state) {
      context.__state = JSON.stringify(state);
      try { step.runInContext(context, { timeout: BOT_BUDGET_MS }); }
      catch (error) { throw botError(error); }
      return JSON.parse(context.__action);
    },
    dispose() {},
  };
}
