'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LIMIT = 32;
// Completed configurations and successful drafts have their own limits. The
// extra attempts allow recovery without making faulting retries unbounded.
const ATTEMPT_LIMIT = 2 * LIMIT;
const HASH = /^[a-f0-9]{64}$/;

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function writeJson(file, data) { fs.writeFileSync(file, JSON.stringify(data) + '\n', {flag: 'wx'}); }

function atomicJson(file, data, beforePublish, exclusive = false) {
  const stage = fs.mkdtempSync(path.join(path.dirname(file), '.record-'));
  const temp = path.join(stage, 'data.json');
  try {
    writeJson(temp, data);
    beforePublish?.();
    if (exclusive) fs.linkSync(temp, file);
    else fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
    fs.rmdirSync(stage);
  }
}

function records(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => name.endsWith('.json') && HASH.test(name.slice(0, -5)))
    .map(name => readJson(path.join(dir, name)))
    .sort((a, b) => a.index - b.index);
}

async function locked(dir, execute) {
  fs.mkdirSync(dir, {recursive: true});
  const lock = path.join(dir, '.running');
  const pidFile = path.join(lock, 'pid');
  try { fs.mkdirSync(lock); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let owner = '未知';
    try { owner = fs.readFileSync(pidFile, 'utf8'); }
    catch (readError) { if (readError.code !== 'ENOENT') throw readError; }
    throw new Error(`该轮已有练习或选稿正在写记录（进程 ${owner}）。中断恢复见 README.md。`);
  }
  function release() {
    if (fs.existsSync(pidFile)) fs.unlinkSync(pidFile);
    fs.rmdirSync(lock);
  }
  process.once('exit', release);
  try {
    fs.writeFileSync(pidFile, String(process.pid), {flag: 'wx'});
    return await execute();
  } finally {
    process.removeListener('exit', release);
    release();
  }
}

function matchingReport(attempt) {
  try {
    const report = readJson(path.join(attempt.out, 'report.json'));
    return report.schema === 'cricket-arena/legacy-practice/1' &&
      report.batchKey === attempt.key && report.sha256 === attempt.sha256 &&
      report.games?.length === attempt.games && report.counts?.fault === 0 &&
      report.games.every(game => typeof game.replay === 'string' &&
        path.basename(game.replay) === game.replay && fs.existsSync(path.join(attempt.out, game.replay)));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return false;
    throw error;
  }
}

function readBudget(practice, phase, rules) {
  const file = path.join(phase, 'legacy.json');
  const attempts = fs.existsSync(file) ? readJson(file) : [];
  const drafts = new Set();
  const fixed = new Map();
  if (fs.existsSync(practice)) {
    for (const dir of fs.readdirSync(practice, {withFileTypes: true})) {
      if (!dir.isDirectory() || !HASH.test(dir.name)) continue;
      for (const rec of records(path.join(practice, dir.name))) {
        if (rec.schema === 1 && rec.rules === rules && rec.suite === dir.name &&
            HASH.test(rec.sha256) && rec.games?.length === 6) {
          drafts.add(rec.sha256);
          fixed.set(rec.sha256, rec);
        }
      }
    }
  }
  const legacy = new Map();
  const failures = new Map();
  let recovered = false;
  for (const attempt of attempts) {
    // A process can be stopped after the last replay and report were written.
    if (attempt.status === 'pending' && matchingReport(attempt)) {
      attempt.status = 'complete';
      recovered = true;
    }
    if (attempt.status === 'complete') {
      drafts.add(attempt.sha256);
      legacy.set(attempt.key, attempt);
    }
    if (attempt.status === 'failed') failures.set(attempt.key, attempt);
  }
  return {file, drafts, fixed, legacy, failures, attempts, recovered};
}

function reserveDraft(book, hash) {
  if (!book.drafts.has(hash) && book.drafts.size >= LIMIT) {
    throw new Error(`已达到 ${LIMIT} 个练习版本上限，请从已测版本选稿`);
  }
}

function checkLegacyBudget(book) {
  if (book.legacy.size >= LIMIT) throw new Error(`可选陪练已完成 ${LIMIT} 个配置，请复用已有结果`);
  if (book.attempts.length >= ATTEMPT_LIMIT) {
    throw new Error(`可选陪练已启动 ${ATTEMPT_LIMIT} 次（含中断和故障），本轮计算预算已用完`);
  }
}

function startLegacy(book, attempt, source) {
  fs.mkdirSync(attempt.out);
  attempt.status = 'pending';
  book.attempts.push(attempt);
  try {
    const snapshots = path.join(path.dirname(book.file), 'sources');
    fs.mkdirSync(snapshots, {recursive: true});
    const file = path.join(snapshots, attempt.sha256 + '.js');
    if (!fs.existsSync(file) || !fs.readFileSync(file).equals(source)) fs.writeFileSync(file, source);
    atomicJson(book.file, book.attempts);
  }
  catch (error) { fs.rmdirSync(attempt.out); throw error; }
}

function finishLegacy(book, attempt, succeeded) {
  attempt.status = succeeded ? 'complete' : 'failed';
  atomicJson(book.file, book.attempts);
}

module.exports = {LIMIT, ATTEMPT_LIMIT, readJson, writeJson, atomicJson, records, locked,
  readBudget, reserveDraft, checkLegacyBudget, startLegacy, finishLegacy, matchingReport};
