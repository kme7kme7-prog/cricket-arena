import { BOT_BUDGET_MS, BOT_STARTUP_MS, BOT_WATCHDOG_MS } from '../core/constants.js';
import { checkBotSource } from './sandbox-check.js';

function botError(message, code = 'error') {
  return Object.assign(new Error(message), { code });
}

// 计时和消息协议留在引擎闭包里。只跨 Worker 传输规范化的离散动作。
function workerMain(source, budget) {
  const send = self.postMessage.bind(self);
  const now = performance.now.bind(performance);
  self.postMessage = () => { throw new Error('bot 不能自行发送消息'); };
  Object.defineProperty(self, 'Promise', {value:undefined,writable:false,configurable:false});
  Object.defineProperty(self, 'queueMicrotask', {value:undefined,writable:false,configurable:false});
  const choose = new Function(`${source}\nreturn decide;`)();
  const moves = new Set(['up', 'right', 'down', 'left', 'stay']);
  self.onmessage = ({ data }) => {
    const { id, state } = data;
    const start = now();
    try {
      const raw = choose(state);
      const object = raw !== null && typeof raw === 'object';
      const move = object && moves.has(raw.move) ? raw.move : 'stay';
      const fire = object && typeof raw.fire === 'boolean' ? raw.fire : false;
      const intent = object && ['advance','flank','hold','pursue','retreat','resupply','defend','siege'].includes(raw.intent) ? raw.intent : null;
      const elapsed = now() - start;
      if (elapsed > budget) send({ id, error: 'timeout', message: `决策超过 ${budget}ms` });
      else send({ id, action: { move, fire, ...(intent?{intent}:{}) } });
    } catch (error) {
      send({ id, error: 'error', message: String(error && error.message || error).slice(0, 240) });
    }
  };
  send({ ready: true });
}

export function createWorkerAdapter(src) {
  const check = checkBotSource(src);
  if (!check.ok) throw botError(check.error);
  const body = `(${workerMain.toString()})(${JSON.stringify(src)},${BOT_BUDGET_MS});`;
  const url = URL.createObjectURL(new Blob([body], { type: 'text/javascript' }));
  const worker = new Worker(url);
  let pending = null;
  let failure = null;
  let serial = 0;
  let disposed = false;
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  // 装载错误可能早于第一次 decide；保留错误给调用方，同时避免未处理拒绝。
  ready.catch(() => {});
  let timer = setTimeout(() => fail(botError('bot 初始化超时', 'timeout')), BOT_STARTUP_MS);

  function fail(error) {
    if (failure) return;
    failure = error;
    clearTimeout(timer);
    worker.terminate();
    URL.revokeObjectURL(url);
    rejectReady(error);
    if (pending) { pending.reject(error); pending = null; }
  }
  worker.addEventListener('error', (ev) => {
    ev.preventDefault();
    fail(botError(ev.message || 'bot 异常'));
  });
  worker.addEventListener('messageerror', () => fail(botError('bot 消息无法解析')));
  worker.addEventListener('message', ({ data }) => {
    if (disposed || failure) return;
    if (data && data.ready === true) {
      clearTimeout(timer);
      resolveReady();
      return;
    }
    if (!pending || !data || data.id !== pending.id) return;
    clearTimeout(timer);
    if (data.error) { fail(botError(data.message, data.error)); return; }
    const request = pending;
    pending = null;
    request.resolve(data.action);
  });
  return {
    ready,
    async decide(state) {
      await ready;
      if (failure) throw failure;
      if (disposed) throw botError('对局已取消', 'cancelled');
      if (pending) throw botError('同一 bot 不能并发决策');
      return new Promise((resolve, reject) => {
        const id = ++serial;
        pending = { id, resolve, reject };
        timer = setTimeout(() => fail(botError('bot 未响应，已终止', 'timeout')), BOT_WATCHDOG_MS);
        try { worker.postMessage({ id, state }); }
        catch (error) { fail(botError(error.message)); }
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      fail(botError('对局已取消', 'cancelled'));
    },
  };
}
