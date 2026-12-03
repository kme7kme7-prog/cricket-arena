// 浏览器本地演武调度器与 IndexedDB 临时缓存（零服务器通信）

const DB_NAME = 'aob-tanks-local';
const STORE_NAME = 'replays';
const LAST_KEY = 'latest';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveLocalReplay(replay) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(replay, LAST_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {}
}

export async function loadLocalReplay() {
  try {
    const db = await openDb();
    const val = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(LAST_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return val;
  } catch {
    return null;
  }
}

export function runLocalTankMatch({mode = 'brawl', mapId = 'crossroads', seed, seats, onProgress}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/tanks/local/worker.js', {type: 'module'});
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error('本地推演超时（超过 25 秒）'));
    }, 25000);
    worker.onmessage = (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'progress') {
        onProgress?.(msg.tick, msg.total);
      } else if (msg.type === 'done') {
        clearTimeout(timer);
        worker.terminate();
        resolve(msg.replay);
      } else if (msg.type === 'error') {
        clearTimeout(timer);
        worker.terminate();
        reject(new Error(msg.error || '本地推演失败'));
      }
    };
    worker.onerror = (err) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(err?.message || '演武线程异常'));
    };
    worker.postMessage({type: 'run', mode, mapId, seed, seats});
  });
}
