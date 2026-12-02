// 性能优先常驻 Match Worker 池。
//
// - 没有每席位 Worker、没有 vm context、没有逐回合 IPC；
// - 一条 worker 一次跑完整局，跑完立即复用；
// - 扩容按需懒启动，缩容只退休空闲槽，绝不强杀在飞对局；
// - 单局 45s / 迷宫 60s 硬看门狗，超时只杀该槽并补一个干净 replacement。

import path from 'node:path';
import {EventEmitter} from 'node:events';
import {Worker} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {normalizeTrack} from './direct-match.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER_FILE = path.join(HERE, 'match-worker.mjs');

export function watchdogMsFor(task) {
  const track = normalizeTrack(task || {});
  return track === 'maze-duel' || track === 'maze-ffa' ? 60000 : 45000;
}

let nextSlotId = 1;

export class FastMatchPool extends EventEmitter {
  constructor({priority = 'below_normal', concurrency = 1, memoryMb = 512, workerFile = WORKER_FILE} = {}) {
    super();
    this.priority = priority;
    this.memoryMb = memoryMb;
    this.workerFile = workerFile;
    this.desiredConcurrency = Math.max(0, Math.min(32, Math.round(concurrency)));
    this.workers = new Set();
    this.waiting = [];
    this.running = new Map(); // taskId -> slot
    this.completed = 0;
    this.failed = 0;
    this.cancelled = 0;
    this.startedAt = Date.now();
    this.matchDurations = [];
    this.closed = false;
  }

  get activeCount() {
    return this.running.size;
  }

  get queuedCount() {
    return this.waiting.length;
  }

  get workerCount() {
    return this.workers.size;
  }

  stats() {
    const durations = this.matchDurations.slice(-60);
    return {
      desiredConcurrency: this.desiredConcurrency,
      workers: this.workerCount,
      active: this.activeCount,
      queued: this.queuedCount,
      completed: this.completed,
      failed: this.failed,
      cancelled: this.cancelled,
      avgMatchMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0,
      activeTasks: [...this.running.values()].map((slot) => ({
        taskId: slot.task.taskId,
        track: normalizeTrack(slot.task),
        mode: slot.task.mode,
        seed: slot.task.seed,
        startedAt: slot.startedAt,
        elapsedMs: Date.now() - slot.startedAt,
        workerId: slot.id,
      })),
    };
  }

  setConcurrency(n) {
    const next = Math.max(0, Math.min(32, Math.round(Number(n) || 0)));
    if (next === this.desiredConcurrency) return;
    this.desiredConcurrency = next;
    this.retireExcessIdleWorkers();
    this.pump();
    this.emit('slots', this.stats());
  }

  setPriority(priority) {
    this.priority = priority || this.priority;
    // 已在跑的线程不能跨线程改 nice/优先级；新补的 worker 会使用新值。
  }

  submit(task) {
    if (this.closed) return Promise.reject(new Error('执行池已关闭'));
    if (!task || typeof task.taskId !== 'string' || !task.taskId) return Promise.reject(new Error('任务缺少 taskId'));
    if (this.running.has(task.taskId) || this.waiting.some((x) => x.task.taskId === task.taskId)) {
      return Promise.reject(new Error('任务已在本地队列：' + task.taskId));
    }
    return new Promise((resolve, reject) => {
      this.waiting.push({task, resolve, reject, enqueuedAt: Date.now(), settled: false});
      this.pump();
    });
  }

  capacityAvailable() {
    // busy 槽仍占额度；ready/starting 槽可复用。desired=0 时不领新局。
    return Math.max(0, this.desiredConcurrency - this.activeCount);
  }

  pump() {
    if (this.closed) return;
    while (this.waiting.length && this.capacityAvailable() > 0) {
      const slot = this.findReusableSlot() || (this.workers.size < this.desiredConcurrency ? this.spawnWorker() : null);
      if (!slot) return;
      if (!slot.ready) return; // 所有候选都在启动，ready 后会重新 pump
      const item = this.waiting.shift();
      this.assign(slot, item);
    }
  }

  findReusableSlot() {
    for (const slot of this.workers) {
      if (!slot.busy && !slot.retire) return slot;
    }
    return null;
  }

  spawnWorker() {
    const slot = {
      id: nextSlotId++,
      worker: null,
      ready: false,
      busy: false,
      retire: false,
      task: null,
      item: null,
      timer: null,
      startedAt: 0,
      settled: false,
    };
    const worker = new Worker(this.workerFile, {
      workerData: {priority: this.priority},
      execArgv: [],
      resourceLimits: {maxOldGenerationSizeMb: this.memoryMb},
    });
    slot.worker = worker;
    this.workers.add(slot);

    worker.on('message', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ready') {
        slot.ready = true;
        this.emit('worker-ready', {workerId: slot.id, priority: msg.priority, priorityApplied: msg.priorityApplied});
        this.pump();
        return;
      }
      if (msg.type === 'result') this.finishTask(slot, msg, null);
      else if (msg.type === 'error') this.finishTask(slot, {ok: false, error: msg.error || 'worker 错误'}, null);
    });
    worker.once('error', (error) => {
      this.finishTask(slot, {ok: false, error: String((error && error.message) || error)}, error);
    });
    worker.once('exit', (code) => {
      const wasBusy = slot.busy;
      this.removeSlot(slot);
      if (wasBusy) {
        this.finishTask(slot, {ok: false, error: 'worker 提前退出（exit code ' + code + '）'}, null, {alreadyRemoved: true});
      }
      this.pump();
    });
    this.emit('worker-spawn', {workerId: slot.id});
    return slot;
  }

  assign(slot, item) {
    slot.busy = true;
    slot.task = item.task;
    slot.item = item;
    slot.startedAt = Date.now();
    slot.settled = false;
    this.running.set(item.task.taskId, slot);
    const timeoutMs = watchdogMsFor(item.task);
    slot.timer = setTimeout(() => {
      this.finishTask(slot, {ok: false, error: '单局硬看门狗超时（' + Math.round(timeoutMs / 1000) + 's）', timeout: true}, null, {terminate: true});
    }, timeoutMs);
    slot.timer.unref?.();
    this.emit('task-start', {task: item.task, workerId: slot.id, startedAt: slot.startedAt});
    try {
      slot.worker.postMessage({type: 'run', task: item.task});
    } catch (error) {
      this.finishTask(slot, {ok: false, error: String((error && error.message) || error)}, error);
    }
  }

  settleItem(slot, outcome) {
    const item = slot.item;
    if (!item || item.settled) return;
    item.settled = true;
    if (outcome.ok) item.resolve(outcome);
    else item.reject(Object.assign(new Error(outcome.error || '任务执行失败'), {taskId: item.task.taskId, outcome}));
  }

  finishTask(slot, msg, workerError = null, opts = {}) {
    if (!slot) return;
    if (slot.timer) clearTimeout(slot.timer);
    slot.timer = null;

    const task = slot.task;
    const item = slot.item;
    const elapsedMs = slot.startedAt ? Date.now() - slot.startedAt : (msg.elapsedMs || 0);
    const outcome = {
      taskId: task ? task.taskId : msg.taskId,
      ok: Boolean(msg.ok),
      result: msg.ok ? msg.result : undefined,
      error: msg.ok ? undefined : String(msg.error || (workerError && workerError.message) || '任务执行失败'),
      elapsedMs,
      workerId: slot.id,
      timeout: Boolean(msg.timeout),
    };

    if (task) this.running.delete(task.taskId);
    if (item) {
      if (outcome.ok) {
        this.completed++;
        this.matchDurations.push(elapsedMs);
        if (this.matchDurations.length > 240) this.matchDurations.splice(0, this.matchDurations.length - 240);
      } else {
        this.failed++;
      }
      this.settleItem(slot, outcome);
    }

    slot.busy = false;
    slot.task = null;
    slot.item = null;
    slot.startedAt = 0;

    if (opts.terminate || workerError || msg.timeout) this.removeSlot(slot, true);
    else if (slot.retire || this.workers.size > this.desiredConcurrency) this.removeSlot(slot, true);

    this.emit('task-complete', outcome);
    this.emit('slots', this.stats());
    this.pump();
  }

  removeSlot(slot, terminate = false) {
    if (!slot || !this.workers.has(slot)) return;
    this.workers.delete(slot);
    if (slot.timer) clearTimeout(slot.timer);
    if (terminate && slot.worker) slot.worker.terminate().catch(() => {});
    slot.worker = null;
  }

  retireExcessIdleWorkers() {
    let excess = this.workers.size - this.desiredConcurrency;
    if (excess <= 0) return;
    for (const slot of [...this.workers]) {
      if (excess <= 0) break;
      if (slot.busy) {
        slot.retire = true;
        excess--; // 这个槽跑完就退，不占未来额度
        continue;
      }
      this.removeSlot(slot, true);
      excess--;
    }
  }

  abortTask(taskId) {
    const waitingIndex = this.waiting.findIndex((x) => x.task.taskId === taskId);
    if (waitingIndex >= 0) {
      const [item] = this.waiting.splice(waitingIndex, 1);
      item.settled = true;
      this.cancelled++;
      item.reject(Object.assign(new Error('任务已取消'), {taskId}));
      this.emit('task-complete', {taskId, ok: false, cancelled: true, error: '任务已取消', elapsedMs: 0});
      return true;
    }
    const slot = this.running.get(taskId);
    if (!slot) return false;
    this.cancelled++;
    this.finishTask(slot, {ok: false, error: '任务被立即取消', cancelled: true}, null, {terminate: true});
    return true;
  }

  killAllInflight(reason = '紧急停止') {
    const ids = [...this.running.keys()];
    for (const item of this.waiting.splice(0)) {
      item.settled = true;
      this.cancelled++;
      item.reject(Object.assign(new Error(reason), {taskId: item.task.taskId}));
    }
    for (const taskId of ids) {
      const slot = this.running.get(taskId);
      if (slot) {
        this.cancelled++;
        this.finishTask(slot, {ok: false, error: reason, cancelled: true}, null, {terminate: true});
      }
    }
    // 急停连空闲槽也一起回收，确保没有后台 worker 继续占内存。
    for (const slot of [...this.workers]) this.removeSlot(slot, true);
    return ids.length;
  }

  async close({drain = false, timeoutMs = 10000} = {}) {
    this.closed = true;
    if (!drain) {
      this.killAllInflight('执行池关闭');
      return;
    }
    const deadline = Date.now() + timeoutMs;
    while (this.running.size && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    for (const item of this.waiting.splice(0)) {
      item.settled = true;
      item.reject(new Error('执行池关闭，排队任务未开始'));
    }
    for (const slot of [...this.workers]) this.removeSlot(slot, true);
  }
}
