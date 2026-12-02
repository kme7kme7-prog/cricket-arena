// 常驻 Match Worker：一条线程一次只跑一整局，局内不做任何 postMessage IPC。
// 父进程只看最终结果；若 bot 死循环，父进程的硬看门狗只 terminate 这一条 worker。

import {parentPort, workerData} from 'node:worker_threads';
import {applyOsPriority} from './governor.mjs';
import {runMatchTask, engineManifest} from './direct-match.mjs';

const priority = workerData && workerData.priority ? workerData.priority : 'below_normal';
const priorityResult = applyOsPriority(priority);
let busy = false;

parentPort.postMessage({
  type: 'ready',
  priority,
  priorityApplied: priorityResult.ok,
  priorityError: priorityResult.error || null,
  engines: engineManifest() ? engineManifest().files.length : 0,
});

parentPort.on('message', async (msg) => {
  if (!msg || msg.type !== 'run' || !msg.task) return;
  if (busy) {
    parentPort.postMessage({type: 'error', taskId: msg.task.taskId || null, error: 'worker 正忙，拒绝并发复用'});
    return;
  }
  busy = true;
  const started = Date.now();
  try {
    const result = await runMatchTask(msg.task);
    parentPort.postMessage({
      type: 'result',
      taskId: msg.task.taskId,
      ok: true,
      result,
      elapsedMs: Date.now() - started,
    });
  } catch (error) {
    parentPort.postMessage({
      type: 'result',
      taskId: msg.task.taskId,
      ok: false,
      error: String((error && error.stack) || (error && error.message) || error).slice(0, 1200),
      elapsedMs: Date.now() - started,
    });
  } finally {
    busy = false;
  }
});
