// 节点本地遥测、实时事件流与体检工具。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';

function pushRing(arr, value, max = 120) {
  arr.push(value);
  if (arr.length > max) arr.splice(0, arr.length - max);
}

function fmtTime(ts = Date.now()) {
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

export class Telemetry extends EventEmitter {
  constructor() {
    super();
    this.startedAt = Date.now();
    this.cpuHist = [];
    this.foreignCpuHist = [];
    this.throughputHist = [];
    this.events = [];
    this.completedAt = [];
    this.completed = 0;
    this.failed = 0;
    this.cancelled = 0;
    this.lastHubRttMs = null;
    this.lastHubError = null;
    this.lastFlush = null;
  }

  note(category, summary, {status = 'ok', detail = '', durationMs = null, kind = 'SYS'} = {}) {
    const ev = {
      time: fmtTime(),
      at: new Date().toISOString(),
      category: String(category || kind || 'SYS').slice(0, 12),
      kind,
      summary: String(summary || '').slice(0, 500),
      status,
      detail: String(detail || '').slice(0, 4000),
      duration_ms: durationMs,
    };
    this.events.push(ev);
    if (this.events.length > 160) this.events.splice(0, this.events.length - 160);
    this.emit('feed', ev);
    return ev;
  }

  recordSample(governorState, poolStats, outboxCount) {
    const m = governorState.metrics || {};
    pushRing(this.cpuHist, Number(m.totalCpuPct || 0));
    pushRing(this.foreignCpuHist, Number(m.foreignCpuPct || 0));
    pushRing(this.throughputHist, this.matchesPerMinute());
    this.lastSample = {
      at: Date.now(),
      totalCpuPct: Number(m.totalCpuPct || 0),
      selfCpuPct: Number(m.selfCpuPct || 0),
      foreignCpuPct: Number(m.foreignCpuPct || 0),
      memFreePct: Number(m.memFreePct || 0),
      memTotalMb: Number(m.memTotalMb || 0),
      memFreeMb: Number(m.memFreeMb || 0),
      active: poolStats.active || 0,
      queued: poolStats.queued || 0,
      workers: poolStats.workers || 0,
      outboxCount,
    };
  }

  recordOutcome(outcome, task = null) {
    if (outcome && outcome.ok) {
      this.completed++;
      this.completedAt.push(Date.now());
    } else if (outcome && outcome.cancelled) this.cancelled++;
    else this.failed++;
    const cutoff = Date.now() - 10 * 60 * 1000;
    this.completedAt = this.completedAt.filter((x) => x >= cutoff);
    const label = task ? `${task.track || task.mode || 'match'} ${task.taskId || ''}` : (outcome && outcome.taskId) || 'match';
    this.note('MATCH', `${label} · ${outcome && outcome.ok ? '完成' : '失败'} · ${outcome && outcome.elapsedMs}ms`, {
      status: outcome && outcome.ok ? 'ok' : 'error',
      detail: outcome && outcome.ok ? '' : (outcome && outcome.error) || '',
      durationMs: outcome && outcome.elapsedMs,
      kind: 'MATCH',
    });
  }

  matchesPerMinute() {
    const cutoff = Date.now() - 60 * 1000;
    return this.completedAt.filter((x) => x >= cutoff).length;
  }

  avgMatchMs(poolStats = null) {
    if (poolStats && poolStats.avgMatchMs) return poolStats.avgMatchMs;
    return 0;
  }

  snapshot({governor, pool, outboxCount, agentState}) {
    this.recordSample(governor, pool, outboxCount);
    const memTotalMb = this.lastSample.memTotalMb || Math.round(os.totalmem() / 1048576);
    const memFreeMb = this.lastSample.memFreeMb || Math.round(os.freemem() / 1048576);
    const memUsedMb = Math.max(0, memTotalMb - memFreeMb);
    return {
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
      cpuPct: this.lastSample.totalCpuPct,
      selfCpuPct: this.lastSample.selfCpuPct,
      foreignCpuPct: this.lastSample.foreignCpuPct,
      cpuHist: [...this.cpuHist],
      foreignCpuHist: [...this.foreignCpuHist],
      throughputHist: [...this.throughputHist],
      memUsedMb,
      memTotalMb,
      memFreeMb,
      memFreePct: this.lastSample.memFreePct,
      matchesPerMin: this.matchesPerMinute(),
      avgMatchMs: pool.avgMatchMs || 0,
      completed: this.completed,
      errors: this.failed,
      cancelled: this.cancelled,
      active: pool.active || 0,
      queued: pool.queued || 0,
      workers: pool.workers || 0,
      outboxCount,
      effectiveConcurrency: governor.effectiveConcurrency,
      maxConcurrency: governor.maxConcurrency,
      governorState: governor.governorState,
      resourceMode: governor.resourceMode,
      priority: governor.priority,
      yieldReason: governor.yieldReason,
      localState: agentState.localState,
      hubState: agentState.hubState,
      nodeState: agentState.nodeState,
      lastHubRttMs: this.lastHubRttMs,
      lastHubError: this.lastHubError,
      lastFlush: this.lastFlush,
    };
  }
}

export function radminAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const [name, rows] of Object.entries(nets)) {
    for (const row of rows || []) {
      if (row.family === 'IPv4' || row.family === 4) {
        out.push({name, address: row.address, internal: row.internal, radmin: /^26\./.test(row.address)});
      }
    }
  }
  return out;
}

export function engineManifestStatus(nodeKitDir) {
  const file = path.join(nodeKitDir, 'engines', 'engines-manifest.json');
  if (!fs.existsSync(file)) return {ok: false, error: '缺少 engines/engines-manifest.json，先运行 node tools/pack-node-kit.mjs', file};
  try {
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    const bad = (manifest.files || []).filter((f) => !/^[a-f0-9]{64}$/.test(f.sha256 || ''));
    return {
      ok: !bad.length && (manifest.files || []).length >= 20,
      file,
      files: (manifest.files || []).length,
      generatedAt: manifest.generatedAt,
      bad: bad.length,
      tracks: ['duel', 'ffa', 'tanks', 'maze'].filter((name) => (manifest.files || []).some((f) => f.path.startsWith(name + '/'))),
    };
  } catch (error) {
    return {ok: false, error: String((error && error.message) || error), file};
  }
}

export function doctorReport({nodeKitDir, configFile, config, governorState, outboxEntries, hub}) {
  const checks = [];
  const add = (group, name, status, version, detail = '', fix = '') => checks.push({group, name, status, version, path: detail, fix});

  const major = Number(process.versions.node.split('.')[0]);
  add('runtime', 'Node.js', major >= 22 ? 'ok' : 'error', process.version, process.execPath, major >= 22 ? '' : '需要 Node 22+');
  add('runtime', 'OS / CPU', 'ok', `${process.platform}/${process.arch} · ${os.cpus().length} threads`, os.hostname());
  add('runtime', 'OS priority', governorState.priorityApplied ? 'ok' : 'warn', governorState.priority, governorState.priorityError || '已请求降权', governorState.priorityApplied ? '' : 'Linux 受限环境可能拒绝 setPriority；节点仍可运行');

  const manifest = engineManifestStatus(nodeKitDir);
  add('engines', 'Frozen engine bundle', manifest.ok ? 'ok' : 'error', manifest.ok ? `${manifest.files} files` : 'missing/invalid', manifest.file, manifest.ok ? '' : (manifest.error || '运行 node tools/pack-node-kit.mjs'));
  add('engines', 'Track coverage', manifest.tracks && manifest.tracks.length === 4 ? 'ok' : 'error', (manifest.tracks || []).join(',') || 'none', 'duel / ffa / tanks / maze');

  const nets = radminAddresses();
  const radmin = nets.filter((n) => n.radmin);
  add('network', 'Radmin IPv4', radmin.length ? 'ok' : 'warn', radmin.map((n) => n.address).join(', ') || 'not found', radmin.map((n) => n.name).join(', '), radmin.length ? '' : '未检测到 26.x.x.x 网卡；若直连 LAN 可忽略');
  add('network', 'Coordinator', /^https?:\/\//i.test(config.coordinator || '') ? 'ok' : 'error', config.coordinator || 'missing', hub && hub.rttMs != null ? `RTT ${hub.rttMs}ms` : '', hub && hub.error ? hub.error : '');

  try {
    fs.mkdirSync(path.join(nodeKitDir, 'outbox'), {recursive: true});
    fs.accessSync(path.join(nodeKitDir, 'outbox'), fs.constants.W_OK);
    add('storage', 'Outbox writable', 'ok', `${outboxEntries.length} pending`, path.join(nodeKitDir, 'outbox'));
  } catch (error) {
    add('storage', 'Outbox writable', 'error', 'not writable', path.join(nodeKitDir, 'outbox'), String((error && error.message) || error));
  }
  try {
    fs.accessSync(path.dirname(configFile), fs.constants.W_OK);
    add('storage', 'Config location', 'ok', path.basename(configFile), configFile);
  } catch (error) {
    add('storage', 'Config location', 'warn', 'not writable', configFile, String((error && error.message) || error));
  }

  const errors = checks.filter((x) => x.status === 'error').length;
  const warnings = checks.filter((x) => x.status === 'warn').length;
  return {ok: errors === 0, errors, warnings, checks, generatedAt: new Date().toISOString()};
}
