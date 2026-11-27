import { MAX_BOT_BYTES } from '../core/constants.js';

export function checkSynchronousSource(src) {
  const match = /\b(async|await|Promise|queueMicrotask)\b/.exec(src);
  return match ? { ok: false, error: `bot 只允许同步决策，不允许 ${match[1]}` } : { ok: true };
}

const BANNED = [
  { name: 'import', re: /\bimport\b/ },
  { name: 'importScripts', re: /\bimportScripts\b/ },
  { name: 'fetch', re: /\bfetch\b/ },
  { name: 'XMLHttpRequest', re: /\bXMLHttpRequest\b/ },
  { name: 'WebSocket', re: /\bWebSocket\b/ },
  { name: 'localStorage', re: /\blocalStorage\b/ },
  { name: 'indexedDB', re: /\bindexedDB\b/ },
  { name: 'eval', re: /\beval\b/ },
  { name: 'Date.now', re: /\bDate\.now\b/ },
  { name: 'performance', re: /\bperformance\b/ },
  { name: 'Math.random', re: /\bMath\.random\b/ },
  { name: 'setTimeout', re: /\bsetTimeout\b/ },
  { name: 'setInterval', re: /\bsetInterval\b/ },
  { name: 'new Date', re: /\bnew\s+Date\b/ },
];

function hasTopLevelDecide(src) {
  let i = 0;
  let depth = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      i += 1;
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\') i += 2;
        else i += 1;
      }
      i += 1;
      continue;
    }
    if (c === '{') {
      depth += 1;
      i += 1;
      continue;
    }
    if (c === '}') {
      if (depth > 0) depth -= 1;
      i += 1;
      continue;
    }
    if (depth === 0 && src.startsWith('function', i)) {
      const boundaryBefore = i === 0 || /[^A-Za-z0-9_$]/.test(src[i - 1]);
      if (boundaryBefore) {
        let j = i + 8;
        while (j < n && /\s/.test(src[j])) j += 1;
        if (src.startsWith('decide', j)) {
          const after = j + 6;
          const boundaryAfter = after >= n || /[^A-Za-z0-9_$]/.test(src[after]);
          if (boundaryAfter) {
            let k = after;
            while (k < n && /\s/.test(src[k])) k += 1;
            if (src[k] === '(') return true;
          }
        }
      }
    }
    i += 1;
  }
  return false;
}

export function checkBotSource(src) {
  if (typeof src !== 'string') {
    return { ok: false, error: 'bot 源码必须是字符串' };
  }
  const bytes = new TextEncoder().encode(src).length;
  if (bytes > MAX_BOT_BYTES) {
    return { ok: false, error: `bot 源码超过 ${MAX_BOT_BYTES} 字节（当前 ${bytes}）` };
  }
  const synchronous = checkSynchronousSource(src);
  if (!synchronous.ok) return synchronous;
  for (let i = 0; i < BANNED.length; i += 1) {
    if (BANNED[i].re.test(src)) {
      return { ok: false, error: `bot 源码不允许使用 ${BANNED[i].name}` };
    }
  }
  if (!hasTopLevelDecide(src)) {
    return { ok: false, error: '缺少顶层 function decide(...)' };
  }
  return { ok: true };
}
