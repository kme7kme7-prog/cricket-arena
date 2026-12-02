'use strict';
// Windows 上 rename 偶发 EPERM/EBUSY（杀毒软件、索引器、另一个进程刚打开目标）。
// 所有需要“tmp -> rename”的 JSON 状态写都共用这个小重试器，避免瞬态错误丢状态。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

let counter = 0;

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

function retryableRename(error) {
  return error && ['EPERM', 'EBUSY', 'EACCES'].includes(error.code);
}

function renameSyncRetry(src, dest, {retries = 24, baseDelayMs = 8} = {}) {
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (error) {
      last = error;
      if (!retryableRename(error) || attempt === retries) break;
      const linear = Math.min(80, baseDelayMs * (attempt + 1));
      sleepSync(linear + crypto.randomInt(0, 17));
    }
  }
  throw last;
}

function writeFileAtomicSync(file, data, {encoding = 'utf8', retries = 24, baseDelayMs = 8} = {}) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now().toString(36) + '-' + (counter++).toString(36) + '-' + crypto.randomUUID();
  try {
    fs.writeFileSync(tmp, data, encoding);
    renameSyncRetry(tmp, file, {retries, baseDelayMs});
  } catch (error) {
    try { fs.rmSync(tmp, {force: true}); } catch {}
    throw error;
  }
}

module.exports = {
  renameSyncRetry,
  writeFileAtomicSync,
};
