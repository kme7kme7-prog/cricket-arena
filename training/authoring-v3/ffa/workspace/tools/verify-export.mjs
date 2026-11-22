import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Host-side intake: accept a submission ZIP or an exported directory, unpack it in a
// scratch area, then run the package's own verify-export. It never imports bot.js.

function safeMember(name) {
  if (!name || name.includes('\\') || name.includes('\0')) throw new Error('unsafe archive path: ' + name);
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw new Error('absolute archive path: ' + name);
  const parts = name.split('/');
  if (parts.some(part => part === '..' || part === '.' || part === '')) throw new Error('path traversal in archive: ' + name);
}

export function extract(zipFile, destination) {
  const data = fs.readFileSync(zipFile);
  const root = fs.mkdtempSync(path.join(destination, 'unzip-'));
  let pos = 0, count = 0;
  while (pos + 4 <= data.length && data.readUInt32LE(pos) === 0x04034b50) {
    const method = data.readUInt16LE(pos + 8);
    const compressed = data.readUInt32LE(pos + 18), size = data.readUInt32LE(pos + 22);
    const nameLen = data.readUInt16LE(pos + 26), extra = data.readUInt16LE(pos + 28);
    const name = data.slice(pos + 30, pos + 30 + nameLen).toString('utf8');
    safeMember(name);
    const start = pos + 30 + nameLen + extra;
    let bytes;
    if (method === 0) bytes = data.subarray(start, start + size);
    else if (method === 8) bytes = zlib.inflateRawSync(data.subarray(start, start + compressed));
    else throw new Error('unsupported compression method ' + method);
    if (bytes.length !== size) throw new Error('archive member size differs: ' + name);
    const target = path.join(root, ...name.split('/'));
    const rel = path.relative(root, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('archive path escapes destination: ' + name);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, bytes, {flag: 'wx'});
    pos = start + compressed;
    count++;
  }
  if (!count) throw new Error('empty or malformed ZIP');
  return root;
}

function main() {
  const input = path.resolve(process.argv[2] || '');
  if (!input) throw new Error('verify-export needs a submission ZIP or directory');
  if (!fs.existsSync(input)) throw new Error('not found: ' + input);
  const scratch = fs.mkdtempSync(path.join(process.env.TEMP || process.cwd(), 'a3ffa-verify-'));
  try {
    const dir = fs.statSync(input).isFile() ? extract(input, scratch) : input;
    const verify = path.join(dir, 'verify-export.mjs');
    if (!fs.existsSync(verify)) throw new Error('submission lacks verify-export.mjs');
    const result = spawnSync(process.execPath, [verify], {cwd: dir, encoding: 'utf8', windowsHide: true});
    process.stdout.write(result.stdout || '');
    if (result.status !== 0) throw new Error((result.stderr || 'export verify failed').trim());
    console.log('PASS host intake: verified ' + path.basename(dir));
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
