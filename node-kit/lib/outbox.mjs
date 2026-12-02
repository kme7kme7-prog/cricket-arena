// 持久化离线补交 Outbox。
// 文件先写 tmp 再 rename；中心掉线、节点重启、断电 halfway 都不会留下半个 JSON。

import fs from 'node:fs';
import path from 'node:path';

const MAX_BATCH_ITEMS = 10;
const MAX_BATCH_BYTES = 16 * 1024 * 1024;

function safeTaskId(taskId) {
  return String(taskId || '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 160) || 'unknown';
}

function byteLen(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function confirmed(body) {
  return Boolean(body && (body.ok === true || body.duplicate === true || body.ignored === true));
}

function batchConfirmations(body, entries) {
  const ids = new Set();
  if (!body || body.ok !== true) return ids;
  const rows = Array.isArray(body.results) ? body.results : Array.isArray(body.items) ? body.items : null;
  if (!rows) {
    // 批量接口整体 ok 即视为中心已确认这一批；细化结果存在时则严格按行确认。
    for (const entry of entries) ids.add(entry.taskId);
    return ids;
  }
  for (const row of rows) {
    if (!row) continue;
    const id = row.taskId || row.id;
    if (id && (row.ok === true || row.duplicate === true || row.ignored === true)) ids.add(id);
  }
  return ids;
}

export class Outbox {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(this.dir, {recursive: true});
  }

  fileFor(taskId) {
    return path.join(this.dir, safeTaskId(taskId) + '.json');
  }

  save({taskId, ok, result = null, error = null, taskMeta = null, summary = null}) {
    if (!taskId) throw new Error('outbox 缺 taskId');
    const record = {
      taskId,
      savedAt: new Date().toISOString(),
      payload: {
        taskId,
        ok: Boolean(ok),
        result: result ?? null,
        error: error ? String(error).slice(0, 1200) : null,
        taskMeta: taskMeta || null,
        replayed: true,
      },
      summary: summary || {
        track: taskMeta && taskMeta.track,
        mode: taskMeta && taskMeta.mode,
        seed: taskMeta && taskMeta.seed,
        savedAt: new Date().toISOString(),
      },
    };
    const file = this.fileFor(taskId);
    const tmp = file + '.tmp-' + process.pid + '-' + Date.now().toString(36);
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
    return file;
  }

  list() {
    this.cleanStaleTmp();
    let names = [];
    try {
      names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.json') && !n.includes('.tmp-'));
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      const file = path.join(this.dir, name);
      try {
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!record || typeof record.taskId !== 'string' || !record.payload) continue;
        out.push({...record, file, bytes: fs.statSync(file).size});
      } catch {
        // 坏文件不删、不冒充已上传；体检会把它报出来，人工保留证据。
      }
    }
    return out.sort((a, b) => String(a.savedAt).localeCompare(String(b.savedAt)));
  }

  cleanStaleTmp(now = Date.now()) {
    // save() 先写 .tmp-* 再 rename；进程在 rename 前崩溃会留下孤儿临时文件。
    // 超过 5 分钟的 tmp 不可能再被原进程接管，启动/列举时清掉，避免无限积累。
    try {
      for (const name of fs.readdirSync(this.dir)) {
        if (!name.includes('.tmp-')) continue;
        const full = path.join(this.dir, name);
        try {
          const st = fs.statSync(full);
          if (now - st.mtimeMs > 5 * 60 * 1000) fs.rmSync(full, {force: true});
        } catch {}
      }
    } catch {}
  }

  count() {
    return this.list().length;
  }

  remove(taskId) {
    try {
      fs.rmSync(this.fileFor(taskId), {force: true});
      return true;
    } catch {
      return false;
    }
  }

  batches(entries) {
    const batches = [];
    let cur = [];
    let bytes = 2;
    for (const entry of entries) {
      const cost = byteLen(entry.payload) + 1;
      if (cur.length && (cur.length >= MAX_BATCH_ITEMS || bytes + cost > MAX_BATCH_BYTES)) {
        batches.push(cur);
        cur = [];
        bytes = 2;
      }
      cur.push(entry);
      bytes += cost;
    }
    if (cur.length) batches.push(cur);
    return batches;
  }

  /**
   * sendBatchFn(entries) -> hub /api/nodes/results/batch response
   * sendSingleFn(entry)   -> hub /api/nodes/result response
   * 只有中心明确 ok / duplicate / ignored 才删除本地文件。
   */
  async flush(sendBatchFn, sendSingleFn, {maxBatches = 0} = {}) {
    const entries = this.list();
    const stats = {scanned: entries.length, uploaded: 0, duplicates: 0, ignored: 0, remaining: entries.length, errors: [], batches: 0};
    if (!entries.length) return stats;

    for (const batch of this.batches(entries)) {
      if (maxBatches && stats.batches >= maxBatches) break;
      stats.batches++;
      let batchUnsupported = false;
      let batchBody = null;
      try {
        batchBody = await sendBatchFn(batch);
      } catch (error) {
        const status = error && error.status;
        if (status === 404 || status === 405) batchUnsupported = true;
        else {
          stats.errors.push(String((error && error.message) || error).slice(0, 240));
          break; // 网络/中心仍不可用：保留后续全部文件
        }
      }

      const pending = [];
      if (!batchUnsupported) {
        const confirmedIds = batchConfirmations(batchBody, batch);
        for (const entry of batch) {
          if (confirmedIds.has(entry.taskId)) {
            this.remove(entry.taskId);
            stats.uploaded++;
            if (batchBody && batchBody.duplicate) stats.duplicates++;
          } else pending.push(entry);
        }
        // 批量接口返回部分失败时，逐条补一次，让中心给出更准确的幂等状态。
      } else {
        pending.push(...batch);
      }

      for (const entry of pending) {
        try {
          const body = await sendSingleFn(entry);
          if (confirmed(body)) {
            this.remove(entry.taskId);
            stats.uploaded++;
            if (body.duplicate) stats.duplicates++;
            if (body.ignored) stats.ignored++;
          } else {
            stats.errors.push('中心未确认 ' + entry.taskId + '：' + JSON.stringify(body).slice(0, 160));
          }
        } catch (error) {
          stats.errors.push(String((error && error.message) || error).slice(0, 240));
          stats.remaining = this.count();
          return stats; // 网络又断了：停止本轮，文件全部保留
        }
      }
    }

    stats.remaining = this.count();
    return stats;
  }
}
