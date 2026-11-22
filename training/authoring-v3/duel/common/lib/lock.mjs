import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
export async function exclusiveLock(directory, run) {
  mkdirSync(directory, {recursive: true});
  const lock = join(directory, '.running');
  mkdirSync(lock);
  writeFileSync(join(lock, 'pid'), String(process.pid));
  try { return await run(); } finally { rmSync(lock, {recursive: true, force: true}); }
}
export function assertNotRunning(directory) {
  const lock = join(directory, '.running');
  try {
    const pid = Number(readFileSync(join(lock, 'pid'), 'utf8'));
    if (Number.isInteger(pid) && pid > 0) throw new Error(`???????????????PID ${pid}?`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
