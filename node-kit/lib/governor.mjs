// OS 低优先级 + 外来 CPU 感知自适应算力节流器。
//
// 关键区分：
//   totalCpuPct    全机 CPU
//   selfCpuPct     本节点进程（Node 在 Windows/Linux 会把 worker_threads 算进来）
//   foreignCpuPct  其他程序真正吃掉的 CPU = total - self
//
// 状态机带滞回：高压连续 2 拍才降载，低压连续 recoveryCooldownSec 才缓慢回血，
// 避免在边界附近每秒上下跳。

import os from 'node:os';
import fs from 'node:fs';
import {execFile} from 'node:child_process';
import {EventEmitter} from 'node:events';

export const PRESET_OWNED_KEYS = Object.freeze([
  'priority',
  'resourceMode',
  'maxConcurrency',
  'minConcurrency',
  'yieldConcurrency',
  'foreignHighPct',
  'foreignSeverePct',
  'foreignResumePct',
  'targetCpuHigh',
  'targetCpuLow',
]);

export const PRIORITY_CONSTANTS = Object.freeze({
  low: os.constants.priority.PRIORITY_LOW,
  below_normal: os.constants.priority.PRIORITY_BELOW_NORMAL,
  normal: os.constants.priority.PRIORITY_NORMAL,
});

export function priorityConstant(name) {
  return PRIORITY_CONSTANTS[String(name || 'below_normal').toLowerCase()] ?? PRIORITY_CONSTANTS.below_normal;
}

export function applyOsPriority(name) {
  const wanted = String(name || 'below_normal').toLowerCase();
  try {
    os.setPriority(0, priorityConstant(wanted));
    return {ok: true, priority: wanted};
  } catch (error) {
    // Linux 容器/受限 systemd 里 EPERM 很常见：降级只是不能降权，不是节点死亡。
    return {ok: false, priority: wanted, error: String((error && error.message) || error)};
  }
}

export function hardwarePresets(logicalCores = os.cpus().length || 1) {
  return {
    auto: {
      preset: 'auto', priority: 'below_normal', resourceMode: 'auto',
      maxConcurrency: Math.max(1, Math.min(12, logicalCores - 1)), minConcurrency: 1, yieldConcurrency: 1,
      foreignHighPct: 30, foreignSeverePct: 45, foreignResumePct: 15,
    },
    'i7-12700h': {
      preset: 'i7-12700h', priority: 'low', resourceMode: 'auto',
      maxConcurrency: 14, minConcurrency: 1, yieldConcurrency: 0, foreignHighPct: 25,
      foreignSeverePct: 45, foreignResumePct: 15, targetCpuHigh: 88, targetCpuLow: 72,
    },
    'i7-12500h': {
      preset: 'i7-12500h', priority: 'low', resourceMode: 'auto',
      maxConcurrency: 10, minConcurrency: 1, yieldConcurrency: 0, foreignHighPct: 25,
      foreignSeverePct: 45, foreignResumePct: 15,
    },
    'i5-9400': {
      preset: 'i5-9400', priority: 'below_normal', resourceMode: 'auto',
      maxConcurrency: 5, minConcurrency: 1, yieldConcurrency: 1, foreignHighPct: 28,
      foreignSeverePct: 45, foreignResumePct: 15,
    },
    'i3-9100t': {
      preset: 'i3-9100t', priority: 'below_normal', resourceMode: 'auto',
      maxConcurrency: 3, minConcurrency: 1, yieldConcurrency: 1, foreignHighPct: 30,
      foreignSeverePct: 45, foreignResumePct: 15,
    },
    'linux-server': {
      preset: 'linux-server', priority: 'below_normal', resourceMode: 'auto',
      maxConcurrency: Math.max(1, logicalCores - 1), minConcurrency: 1, yieldConcurrency: 1,
      foreignHighPct: 35, foreignSeverePct: 55, foreignResumePct: 18,
    },
  };
}

const DEFAULTS = Object.freeze({
  preset: 'auto',
  resourceMode: 'auto',
  priority: 'below_normal',
  minConcurrency: 1,
  yieldConcurrency: 1,
  targetCpuHigh: 86,
  targetCpuLow: 72,
  foreignSeverePct: 45,
  foreignResumePct: 15,
  memFloorPct: 10,
  memResumePct: 18,
  recoveryCooldownSec: 20,
  rampUpStepSec: 12,
  yieldProcesses: [],
  quietHours: [],
});

function clampInt(value, min, max) {
  const n = Number.isFinite(Number(value)) ? Math.round(Number(value)) : min;
  return Math.max(min, Math.min(max, n));
}

function parseHm(value) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function quietCapAt(date, quietHours) {
  if (!Array.isArray(quietHours) || !quietHours.length) return null;
  const minute = date.getHours() * 60 + date.getMinutes();
  let cap = null;
  for (const row of quietHours) {
    const start = parseHm(row && row.start);
    const end = parseHm(row && row.end);
    const max = Number.isInteger(row && row.maxConcurrency) ? row.maxConcurrency : null;
    if (start === null || end === null || max === null) continue;
    const active = start <= end ? (minute >= start && minute < end) : (minute >= start || minute < end);
    if (active) cap = cap === null ? max : Math.min(cap, max);
  }
  return cap;
}

function cpuSnapshot() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }
  return {idle, total};
}

function normalizeNames(list) {
  if (typeof list === 'string') list = list.split(',');
  if (!Array.isArray(list)) return [];
  return list.map((x) => String(x || '').trim().toLowerCase().replace(/\.exe$/, '')).filter(Boolean);
}

export class ResourceGovernor extends EventEmitter {
  constructor(options = {}) {
    super();
    const cores = Math.max(1, os.cpus().length || 1);
    this.logicalCores = cores;
    const presets = hardwarePresets(cores);
    const presetName = presets[options.preset] ? options.preset : 'auto';
    this.config = {
      ...DEFAULTS,
      ...presets[presetName],
      ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)),
      preset: presetName,
    };
    if (!Number.isInteger(this.config.maxConcurrency) || this.config.maxConcurrency < 1) {
      this.config.maxConcurrency = presets[presetName].maxConcurrency;
    }
    this.config.maxConcurrency = clampInt(this.config.maxConcurrency, 1, 32);
    this.config.minConcurrency = clampInt(this.config.minConcurrency, 0, this.config.maxConcurrency);
    this.config.yieldConcurrency = clampInt(this.config.yieldConcurrency, 0, this.config.maxConcurrency);
    this.config.yieldProcesses = normalizeNames(this.config.yieldProcesses);

    this.mode = ['auto', 'half', 'fixed'].includes(this.config.resourceMode) ? this.config.resourceMode : 'auto';
    this.effectiveConcurrency = this.mode === 'auto' ? this.config.minConcurrency : this.staticCap();
    this.governorState = this.mode === 'fixed' ? 'FIXED' : 'SCALING';
    this.yieldReason = '';
    this.metrics = {
      totalCpuPct: 0,
      selfCpuPct: 0,
      foreignCpuPct: 0,
      memFreePct: 100,
      memTotalMb: Math.round(os.totalmem() / 1048576),
      memFreeMb: Math.round(os.freemem() / 1048576),
      matchedYieldProcesses: [],
    };

    this._lastCpu = null;
    this._lastUsage = null;
    this._highTicks = 0;
    this._severeTicks = 0;
    this._recoveryMs = 0;
    this._lastRampAt = 0;
    this._lastTickAt = 0;
    this._scanInFlight = false;
    this._lastScanAt = 0;
    this._timer = null;
    this.priorityResult = applyOsPriority(this.config.priority);
  }

  static presets() {
    return hardwarePresets(os.cpus().length || 1);
  }

  staticCap() {
    if (this.mode === 'fixed') return this.config.maxConcurrency;
    if (this.mode === 'half') return Math.min(this.config.maxConcurrency, Math.max(1, Math.ceil(this.logicalCores / 2)));
    return this.config.maxConcurrency;
  }

  start() {
    if (this._timer) return;
    this._lastTickAt = Date.now();
    this.tick();
    this._timer = setInterval(() => this.tick(), 1000);
    this._timer.unref?.();
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  update(patch = {}) {
    const oldPriority = this.config.priority;
    const oldMode = this.mode;
    const presets = hardwarePresets(this.logicalCores);
    const presetName = patch.preset !== undefined && presets[patch.preset] ? patch.preset : null;
    const overrideKeys = Object.keys(patch).filter((key) => patch[key] !== undefined && key !== 'preset' && key !== 'applyPresetOnly');
    const applyPresetOnly = patch.applyPresetOnly === true || (presetName && overrideKeys.length === 0);
    if (presetName && (applyPresetOnly || presetName !== this.config.preset)) {
      this.config.targetCpuHigh = DEFAULTS.targetCpuHigh;
      this.config.targetCpuLow = DEFAULTS.targetCpuLow;
      Object.assign(this.config, presets[presetName]);
    }
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'preset' || k === 'applyPresetOnly') continue;
      if (applyPresetOnly) continue;
      if (v !== undefined) this.config[k] = v;
    }
    this.config.maxConcurrency = clampInt(this.config.maxConcurrency, 1, 32);
    this.config.minConcurrency = clampInt(this.config.minConcurrency, 0, this.config.maxConcurrency);
    this.config.yieldConcurrency = clampInt(this.config.yieldConcurrency, 0, this.config.maxConcurrency);
    this.config.yieldProcesses = normalizeNames(this.config.yieldProcesses);
    this.mode = ['auto', 'half', 'fixed'].includes(this.config.resourceMode) ? this.config.resourceMode : 'auto';
    if (this.mode !== 'auto') this.effectiveConcurrency = Math.min(this.effectiveConcurrency, this.staticCap());
    if (oldMode !== this.mode) {
      this.effectiveConcurrency = this.mode === 'auto'
        ? Math.min(this.effectiveConcurrency, this.config.maxConcurrency)
        : this.staticCap();
      this._recoveryMs = 0;
      this._highTicks = 0;
      this._severeTicks = 0;
    }
    if (this.config.priority !== oldPriority) this.priorityResult = applyOsPriority(this.config.priority);
    this.evaluate(1000);
    this.emitChange();
  }

  emitChange() {
    this.emit('change', this.state());
  }

  sampleHostMetrics() {
    const nowUs = Number(process.hrtime.bigint()) / 1000;
    const cpu = cpuSnapshot();
    const usage = process.cpuUsage();
    let totalCpuPct = 0;
    let selfCpuPct = 0;
    if (this._lastCpu && this._lastUsage) {
      const totalDiff = Math.max(1, cpu.total - this._lastCpu.total);
      const idleDiff = Math.max(0, cpu.idle - this._lastCpu.idle);
      totalCpuPct = Math.max(0, Math.min(100, (1 - idleDiff / totalDiff) * 100));
      const elapsedUs = Math.max(1, nowUs - this._lastUsage.atUs);
      const selfUs = Math.max(0, (usage.user - this._lastUsage.user) + (usage.system - this._lastUsage.system));
      selfCpuPct = Math.max(0, (selfUs / (elapsedUs * this.logicalCores)) * 100);
    }
    this._lastCpu = cpu;
    this._lastUsage = {user: usage.user, system: usage.system, atUs: nowUs};
    const memFreePct = (os.freemem() / os.totalmem()) * 100;
    selfCpuPct = Math.min(selfCpuPct, totalCpuPct || selfCpuPct);
    const foreignCpuPct = Math.max(0, totalCpuPct - selfCpuPct);
    return {
      totalCpuPct,
      selfCpuPct,
      foreignCpuPct,
      memFreePct,
      memTotalMb: Math.round(os.totalmem() / 1048576),
      memFreeMb: Math.round(os.freemem() / 1048576),
      matchedYieldProcesses: this.metrics.matchedYieldProcesses || [],
    };
  }

  scanYieldProcesses({force = false} = {}) {
    if (!this.config.yieldProcesses.length || this._scanInFlight) return;
    if (!force && Date.now() - this._lastScanAt < 10000) return;
    this._lastScanAt = Date.now();
    this._scanInFlight = true;
    const wanted = new Set(this.config.yieldProcesses);
    const finish = (names) => {
      this._scanInFlight = false;
      const matched = [...new Set((names || []).map((n) => String(n).toLowerCase().replace(/\.exe$/, '')).filter((n) => wanted.has(n)))];
      const before = (this.metrics.matchedYieldProcesses || []).join(',');
      this.metrics.matchedYieldProcesses = matched;
      if (before !== matched.join(',')) this.evaluate(0);
    };

    if (process.platform === 'win32') {
      execFile(
        'cmd.exe',
        ['/d', '/s', '/c', 'chcp 65001>nul & tasklist.exe /FO CSV /NH'],
        {timeout: 2500, windowsHide: true, maxBuffer: 4 << 20, encoding: 'utf8'},
        (error, stdout) => {
          if (error) {
            this._scanInFlight = false;
            return;
          }
          const names = [];
          for (const line of String(stdout || '').split(/\r?\n/)) {
            const m = /^"((?:[^"]|"")*)",/.exec(line.trim());
            if (m) names.push(m[1].replace(/""/g, '"'));
          }
          finish(names);
        }
      );
      return;
    }

    (async () => {
      const names = [];
      try {
        const entries = await fs.promises.readdir('/proc', {withFileTypes: true});
        for (const ent of entries.slice(0, 4096)) {
          if (!ent.isDirectory() || !/^\d+$/.test(ent.name)) continue;
          try {
            names.push(await fs.promises.readFile(`/proc/${ent.name}/comm`, 'utf8'));
          } catch {}
        }
      } catch {}
      finish(names.map((x) => x.trim()).filter(Boolean));
    })().catch(() => {
      this._scanInFlight = false;
    });
  }

  tick(overrideMetrics = null) {
    const now = Date.now();
    const elapsed = this._lastTickAt ? Math.max(0, now - this._lastTickAt) : 1000;
    this._lastTickAt = now;
    const sampled = overrideMetrics || this.sampleHostMetrics();
    this.metrics = {
      ...this.metrics,
      ...sampled,
      matchedYieldProcesses: overrideMetrics && overrideMetrics.processMatched !== undefined
        ? normalizeNames(overrideMetrics.processMatched)
        : (sampled.matchedYieldProcesses || this.metrics.matchedYieldProcesses || []),
    };
    this.scanYieldProcesses();
    this.evaluate(elapsed, now);
    this.emitChange();
  }

  evaluate(elapsedMs = 1000, atMs = Date.now()) {
    const m = this.metrics;
    const cfg = this.config;
    const quietCap = quietCapAt(new Date(atMs), cfg.quietHours);
    const procMatches = normalizeNames(m.matchedYieldProcesses).filter((n) => cfg.yieldProcesses.includes(n));
    const procHit = procMatches.length > 0;
    const memCritical = m.memFreePct < cfg.memFloorPct;
    const severe = m.foreignCpuPct >= cfg.foreignSeverePct;
    const high = m.foreignCpuPct >= cfg.foreignHighPct || m.totalCpuPct >= cfg.targetCpuHigh;

    this._severeTicks = severe ? this._severeTicks + 1 : 0;
    this._highTicks = high ? this._highTicks + 1 : 0;

    let target = this.effectiveConcurrency;
    let yieldReason = '';

    if (this.mode === 'fixed') {
      target = cfg.maxConcurrency;
      this.governorState = 'FIXED';
    } else if (this.mode === 'half') {
      target = this.staticCap();
    } else {
      if (procHit) yieldReason = '命中避让进程：' + procMatches.join(', ');
      else if (memCritical) yieldReason = `系统剩余内存 ${m.memFreePct.toFixed(1)}% < ${cfg.memFloorPct}%`;
      else if (this._severeTicks >= 2) yieldReason = `外来 CPU ${m.foreignCpuPct.toFixed(1)}% ≥ ${cfg.foreignSeverePct}%`;

      if (yieldReason) {
        target = cfg.yieldConcurrency;
        this._recoveryMs = 0;
      } else if (this._highTicks >= 2) {
        target = Math.max(cfg.minConcurrency, target - 1);
        this._highTicks = 0;
        this._recoveryMs = 0;
      } else {
        const cool = !procHit
          && m.foreignCpuPct <= cfg.foreignResumePct
          && m.totalCpuPct <= cfg.targetCpuLow
          && m.memFreePct >= cfg.memResumePct;
        if (cool) {
          this._recoveryMs += elapsedMs;
          if (this._recoveryMs >= cfg.recoveryCooldownSec * 1000 && target < cfg.maxConcurrency) {
            if (!this._lastRampAt || atMs - this._lastRampAt >= cfg.rampUpStepSec * 1000) {
              target += 1;
              this._lastRampAt = atMs;
            }
          }
        } else {
          this._recoveryMs = 0;
          this._lastRampAt = 0;
        }
      }
    }

    target = Math.max(0, Math.min(cfg.maxConcurrency, Math.round(target)));
    let quietBinding = false;
    if (quietCap !== null && target > quietCap) {
      target = Math.max(0, quietCap);
      quietBinding = true;
    }

    const changed = target !== this.effectiveConcurrency || yieldReason !== this.yieldReason;
    this.effectiveConcurrency = target;
    this.yieldReason = yieldReason;

    if (this.mode === 'fixed') this.governorState = 'FIXED';
    else if (yieldReason || (target <= cfg.yieldConcurrency && (procHit || memCritical || this._severeTicks >= 2))) this.governorState = 'YIELDING';
    else if (quietBinding) this.governorState = 'QUIET';
    else if (target >= (this.mode === 'half' ? this.staticCap() : cfg.maxConcurrency)) this.governorState = 'FULL';
    else this.governorState = 'SCALING';

    if (changed) this.emit('concurrency', this.state());
  }

  state() {
    return {
      preset: this.config.preset,
      resourceMode: this.mode,
      priority: this.config.priority,
      priorityApplied: Boolean(this.priorityResult && this.priorityResult.ok),
      priorityError: this.priorityResult && this.priorityResult.error ? this.priorityResult.error : null,
      governorState: this.governorState,
      effectiveConcurrency: this.effectiveConcurrency,
      maxConcurrency: this.config.maxConcurrency,
      minConcurrency: this.config.minConcurrency,
      yieldConcurrency: this.config.yieldConcurrency,
      logicalCores: this.logicalCores,
      yieldReason: this.yieldReason,
      yieldProcesses: [...this.config.yieldProcesses],
      quietHours: Array.isArray(this.config.quietHours) ? this.config.quietHours.map((x) => ({...x})) : [],
      thresholds: {
        targetCpuHigh: this.config.targetCpuHigh,
        targetCpuLow: this.config.targetCpuLow,
        foreignHighPct: this.config.foreignHighPct,
        foreignSeverePct: this.config.foreignSeverePct,
        foreignResumePct: this.config.foreignResumePct,
        memFloorPct: this.config.memFloorPct,
        memResumePct: this.config.memResumePct,
        recoveryCooldownSec: this.config.recoveryCooldownSec,
        rampUpStepSec: this.config.rampUpStepSec,
      },
      metrics: {...this.metrics, matchedYieldProcesses: [...(this.metrics.matchedYieldProcesses || [])]},
    };
  }
}
