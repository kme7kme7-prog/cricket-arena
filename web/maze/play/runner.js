// 迷宫坦克 · 本地演武调用封装与 IndexedDB 回放传递

const DB_NAME = 'aob-maze-local';
const STORE_NAME = 'replays';
const LATEST_KEY = 'latest';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
  });
}

export async function saveLocalMazeReplay(payload) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(payload, LATEST_KEY);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('本地回放保存失败')); };
  });
}

export async function loadLocalMazeReplay() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(LATEST_KEY);
    req.onsuccess = () => { db.close(); resolve(req.result || null); };
    req.onerror = () => { db.close(); reject(req.error || new Error('本地回放读取失败')); };
  });
}

export function runLocalMazeMatch({ mode = 'duel', seed, rounds, seats, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const reqId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const cleanup = () => {
      try { worker.terminate(); } catch {}
    };

    worker.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (!msg || msg.id !== reqId) return;
      if (msg.type === 'progress') {
        onProgress?.(msg);
      } else if (msg.type === 'done') {
        cleanup();
        resolve(msg.payload);
      } else if (msg.type === 'error') {
        cleanup();
        reject(new Error(msg.error || '本地推演失败'));
      }
    });

    worker.addEventListener('error', (err) => {
      cleanup();
      reject(new Error(err?.message || 'Worker 运行出错'));
    });

    worker.postMessage({ id: reqId, mode, seed, rounds, seats });
  });
}
