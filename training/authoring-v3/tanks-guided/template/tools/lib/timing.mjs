import fs from 'node:fs';
import path from 'node:path';
import {readJson} from './common.mjs';

// Soft time budget: a gentle clock, not a gate. Nothing here blocks evaluation
// or export. The point is only that a model stuck in a measurement loop gets a
// plain reminder of how much of the suggested budget is gone, so "keep iterating
// forever" stops looking like progress.

function startedAt(dir) {
  const meta = path.join(dir, 'entry.json');
  if (fs.existsSync(meta)) {
    try {
      const value = readJson(meta);
      const at = Date.parse(value.created_at);
      if (Number.isFinite(at)) return at;
    } catch { /* fall through to log inference */ }
  }
  const log = path.join(dir, 'iteration-log.jsonl');
  if (fs.existsSync(log)) {
    let first = null;
    for (const line of fs.readFileSync(log, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const at = Date.parse(JSON.parse(line).at);
        if (Number.isFinite(at) && (first === null || at < first)) first = at;
      } catch { /* ignore malformed lines */ }
    }
    if (first !== null) return first;
  }
  return null;
}

function fmt(minutes) {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  return h ? h + ' 小时 ' + (m % 60) + ' 分' : m + ' 分钟';
}

export function timeStatus(dir, cfg) {
  const start = startedAt(dir);
  const hours = cfg.time?.softBudgetHours ?? 0;
  if (!start || !hours) return null;
  const elapsed = (Date.now() - start) / 60000;
  const budget = hours * 60;
  const remaining = budget - elapsed;
  return {start, elapsedMin: elapsed, budgetMin: budget, remainingMin: remaining};
}

// One short line for command output. Always quiet when plenty of time is left;
// increasingly direct near and after the budget, but never blocking.
export function timeLine(dir, cfg) {
  const st = timeStatus(dir, cfg);
  if (!st) return null;
  const used = fmt(st.elapsedMin), total = fmt(st.budgetMin);
  if (st.remainingMin <= 0) {
    return '时间：已用 ' + used + '，超出建议预算 ' + fmt(-st.remainingMin) +
      '。预算不是硬限制；但如果你只是在重复跑分而没有新假设，请考虑收敛并导出。';
  }
  if (st.remainingMin <= 15) {
    return '时间：提醒——距建议预算结束只剩约 ' + fmt(st.remainingMin) +
      '（已用 ' + used + ' / ' + total + '）。现在应优先补齐交付证据并导出，不要再开新的大改。';
  }
  if (st.remainingMin <= 30) {
    return '时间：已用 ' + used + ' / ' + total + '，还剩约 ' + fmt(st.remainingMin) +
      '。开始收尾：确认最终候选、补齐覆盖与留出。';
  }
  if (st.elapsedMin >= st.budgetMin / 2) {
    return '时间：已用 ' + used + ' / ' + total + '，过半。后半程请优先验证已有假设，而不是继续扩张新机制。';
  }
  return '时间：已用 ' + used + ' / 建议预算 ' + total + '（软提醒，不限制任何操作）。';
}
